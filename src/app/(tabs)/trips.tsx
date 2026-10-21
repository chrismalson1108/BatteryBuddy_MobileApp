import React, { useCallback, useMemo, useRef, useState } from 'react';
import { ScrollView, View, Pressable, RefreshControl } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';

import * as DB from '../../db';
import { useApp } from '../../state/store';
import { deriveTrips, cranksWithoutTrip, type Trip } from '../../domain/trips';
import type { CrankEvent } from '../../device/contract';
import { currentCaveat, fmtChargeAh, isZeroed, zeroDriftCaveat } from '../../domain/currentCaveat';
import { bandText, tripBands, type TripBands } from '../../domain/tripBands';
import { offsetCalFrom } from '../../lib/tripParkData';
import type { OffsetCal } from '../../domain/bands';
import type { DqAnnotation } from '../../domain/dataQuality';
import { tempInvalidAtFor } from '../../lib/tempHealth';
import { Body, Caption, Card, Divider, Heading, Row, Screen, SectionHeader } from '../../ui/components';
import { space, useTheme } from '../../ui/theme';

/** "14 min", "1 h 22 min" — durations read as words, not as 4920 s. */
export function humanDuration(s: number): string {
  if (s < 90) return `${Math.round(s)} s`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

export function whenLabel(epochS: number): string {
  const d = new Date(epochS * 1000);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return sameDay ? `Today ${time}` : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time}`;
}

/**
 * Every drive the monitor has recorded.
 *
 * ⚠️ DERIVED FROM THE LOG, NOT RECORDED LIVE. Nothing here needed the phone to
 * be present while the car was moving — see src/domain/trips.ts. That also
 * means this page is populated the first time it opens, over history the board
 * recorded before the page existed.
 *
 * ⚠️ AND CRANKS WITHOUT A TRIP GET THEIR OWN SECTION RATHER THAN BEING HIDDEN.
 * During testing that is most of them: a bench crank in a driveway is a real
 * measurement that belongs to no journey, and a page that only showed trips
 * would look empty while the work was going fine.
 */
export default function TripsScreen() {
  const t = useTheme();
  const router = useRouter();
  const fleet = useApp((s) => s.fleet);
  // ⚠️ KEYED ON WHICH BOARDS, NOT ON THE ARRAY (W2-127, appA:APP-08 item 5).
  // The store republishes `fleet` on every refreshFleet - a sync, an estimator
  // row, an alert - and a load keyed on the array re-read fourteen days of log
  // per board each time. What the list depends on is the set of boards; the
  // names and zeroed flags are read through the ref when a load runs.
  const fleetKey = useMemo(() => fleet.map((f) => f.device?.device_id ?? '').join('|'), [fleet]);
  const fleetRef = useRef(fleet);
  fleetRef.current = fleet;
  // ⚠️ ONLY THE NEWEST LOAD MAY WRITE (W2-061). Two loads overlap whenever the
  // fleet changes or the user pulls mid-load, and each awaits SQLite per
  // board - so the older one could finish last and replace the newer list
  // with a stale one. Every load takes a number; a superseded one discards.
  const generation = useRef(0);

  const [trips, setTrips] = useState<Trip[]>([]);
  // ⚠️ THE DEVICE TRAVELS WITH THE CRANK. `seq` is only unique within one
  // monitor, and the crank screen is addressed as deviceId:seq - passing the
  // bare seq navigated to a screen that said "Crank event not found".
  const [loose, setLoose] = useState<{ crank: CrankEvent; deviceId: string }[]>([]);
  // ⚠️ THE SPINNER IS FOR A PULL, NOT FOR EVERY LOAD. A focus or fleet reload
  // showing it looked like the tab refreshing itself for no reason.
  const [pulling, setPulling] = useState(false);
  const [names, setNames] = useState<Record<string, string>>({});
  // devices.zeroed per board, for the precision and the caveat (APP-CURRENT).
  const [zeroedBy, setZeroedBy] = useState<Record<string, number | null>>({});
  // Plan B4.2 (TEM-5, SOC-8): each drive's net with its band, and each board's caveat generated from its own
  // calibration and a VALID board temperature (B3.4 acceptance: no unknown-board figure where the board is known).
  const [bandsBy, setBandsBy] = useState<Record<string, TripBands>>({});
  const [caveatBy, setCaveatBy] = useState<Record<string, string | null>>({});

  const load = useCallback(async (byUser: boolean) => {
    const mine = ++generation.current;
    if (byUser) setPulling(true);
    try {
      const all: Trip[] = [];
      const orphans: { crank: CrankEvent; deviceId: string }[] = [];
      const nameBy: Record<string, string> = {};
      const zeroBy: Record<string, number | null> = {};
      const bandBy: Record<string, TripBands> = {};
      const cavBy: Record<string, string | null> = {};
      for (const f of fleetRef.current) {
        if (!f.device) continue;
        const dev = f.device.device_id;
        nameBy[dev] = f.vehicle.name;
        zeroBy[dev] = f.device.zeroed ?? null;
        // From 0 on purpose: rollupAndPrune keeps raw samples for 14 days (longer
        // only while the cloud mirror has not seen them), so this is bounded.
        const log = await DB.listSamples(dev, 0);
        const cranks = await DB.listCranks(dev, 500, null);
        let cal: OffsetCal = { deviceId: dev };
        try { cal = offsetCalFrom(await DB.listDeviceCalibration(dev), dev).cal; } catch { /* the unknown board's band */ }
        let invalid: ((e: number, t: number | null) => boolean) | null = null;
        try { invalid = await tempInvalidAtFor(dev, log.map((r) => ({ epoch_s: r.epoch_s, temp_c: r.temp_c, volts: r.volts }))); } catch { invalid = null; }
        const tempValidAt = (e: number, t: number | null) => t != null && Number.isFinite(t) && invalid != null && !invalid(e, t);
        const ts = deriveTrips(dev, log, cranks, { shuntMicroOhm: cal.shuntMicroOhm ?? null });
        let anns: DqAnnotation[] = [];
        try { anns = await DB.listAnnotations(dev); } catch { anns = []; }
        for (const tr of ts) bandBy[tr.id] = tripBands(tr, log, cal, { tempValidAt, annotations: anns });
        const lastValid = [...log].reverse().find((r) => tempValidAt(r.epoch_s, r.temp_c));
        const zeroed = f.device.zeroed ?? null;
        cavBy[dev] = currentCaveat(zeroed, { cal, tempC: lastValid?.temp_c ?? null, ratedAh: f.battery?.rated_ah ?? null })
          ?? zeroDriftCaveat({ ...cal, zeroed: cal.zeroed ?? isZeroed(zeroed) }, lastValid?.temp_c ?? null);
        all.push(...ts);
        orphans.push(...cranksWithoutTrip(cranks, ts)
          .map((c) => ({ crank: c, deviceId: f.device!.device_id })));
      }
      if (mine !== generation.current) return;
      setTrips(all.sort((a, b) => b.startedAt - a.startedAt));
      setLoose(orphans.sort((a, b) => (b.crank.epochS ?? 0) - (a.crank.epochS ?? 0)).slice(0, 40));
      setNames(nameBy);
      setZeroedBy(zeroBy);
      setBandsBy(bandBy);
      setCaveatBy(cavBy);
    } finally {
      // A superseded pull still stops its spinner; the newer load's result follows.
      if (byUser) setPulling(false);
    }
    // fleetKey is the dependency by design: see the comment where it is made.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fleetKey]);

  useFocusEffect(useCallback(() => { void load(false); }, [load]));

  return (
    <Screen>
      <ScrollView
        contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: 60 }}
        refreshControl={<RefreshControl refreshing={pulling} onRefresh={() => void load(true)} />}
      >
        {trips.length === 0 && loose.length === 0 ? (
          <Card>
            <Heading>No drives yet</Heading>
            <Body dim>
              A trip appears once the monitor has seen the alternator running for a couple of
              minutes. Bench cranks with the car going nowhere are listed separately, not as trips.
            </Body>
          </Card>
        ) : null}

        {trips.length ? <SectionHeader title={`${trips.length} drive${trips.length === 1 ? '' : 's'}`} /> : null}
        {/* ⚠️ ONE CAVEAT FOR THE LIST, NOT ONE PER ROW. Every net-charge figure
            below comes from a current channel that has not been zeroed, which
            can be out by 200 mA either way - 0.2 Ah over an hour's drive - so
            the figures drop to one decimal and the list says why once
            (appB:APP-CURRENT, W1-079). */}
        {(() => {
          // One caveat per board with drives listed, each from that board's own band.
          const devs = [...new Set(trips.map((tr) => tr.deviceId))].filter((d) => caveatBy[d]);
          if (!devs.length) return null;
          return (
            <Card>
              {devs.map((d, i) => (
                <Caption key={d} style={{ color: t.watch, marginTop: i ? 4 : 0 }}>
                  {devs.length > 1 ? `${names[d] ?? d}: ` : ''}{caveatBy[d]}
                </Caption>
              ))}
            </Card>
          );
        })()}
        {trips.map((trip) => (
          <Pressable key={trip.id} onPress={() => router.push(`/trip/${encodeURIComponent(trip.id)}`)}
            accessibilityRole="button"
            accessibilityLabel={`Drive on ${whenLabel(trip.startedAt)}, ${humanDuration(trip.durationS)}`}>
            <Card>
              <Row style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
                <Heading>{whenLabel(trip.startedAt)}</Heading>
                <Body dim>{humanDuration(trip.durationS)}</Body>
              </Row>
              <Caption>{names[trip.deviceId] ?? trip.deviceId}</Caption>
              <Divider />
              <Row style={{ justifyContent: 'space-between' }}>
                <View>
                  <Caption>Net charge</Caption>
                  <Body style={{ color: bandsBy[trip.id]?.netVerdict === 'unknown' ? t.textDim : trip.netAh >= 0 ? t.good : t.bad }}>
                    {trip.netAh >= 0 ? '+' : ''}{fmtChargeAh(trip.netAh, zeroedBy[trip.deviceId])} Ah
                  </Body>
                  {bandsBy[trip.id] ? <Caption>{bandText(bandsBy[trip.id].net, 'Ah')}</Caption> : null}
                </View>
                <View>
                  <Caption>Alternator</Caption>
                  <Body>{trip.meanChargingVolts != null ? `${trip.meanChargingVolts.toFixed(2)} V` : '—'}</Body>
                </View>
                <View>
                  <Caption>Starts</Caption>
                  <Body>{trip.crankSeqs.length || '—'}</Body>
                </View>
              </Row>
              {bandsBy[trip.id]?.currentExcludedBy.length ? (
                <Caption style={{ marginTop: 4, color: t.watch }}>{`In a window excluded for current (${bandsBy[trip.id].currentExcludedBy.map((k) => k.toLowerCase().replace(/_/g, ' ')).join(', ')}) - not comparable`}</Caption>
              ) : null}
              {trip.flaggedSamples > 0 ? (
                <Caption style={{ marginTop: 4 }}>{`${trip.flaggedSamples} implausible reading${trip.flaggedSamples === 1 ? '' : 's'} excluded`}</Caption>
              ) : null}
            </Card>
          </Pressable>
        ))}

        {loose.length ? (
          <>
            <SectionHeader title={`${loose.length} start${loose.length === 1 ? '' : 's'} with no drive`} />
            <Card>
              <Caption>
                The engine turned over but the alternator did not run for long enough to count as a
                journey — a bench test, or an engine that did not catch. They are full crank
                measurements either way.
              </Caption>
            </Card>
            {loose.map(({ crank: c, deviceId }) => (
              <Pressable key={`${deviceId}:${c.seq}`}
                onPress={() => router.push(`/crank/${deviceId}:${c.seq}`)}
                accessibilityRole="button"
                accessibilityLabel={`Crank ${c.seq}, dipped to ${c.vMin.toFixed(2)} volts`}>
                <Card>
                  <Row style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
                    <Body>{c.epochS ? whenLabel(c.epochS) : `Crank ${c.seq}`}</Body>
                    <Caption>{c.vMin.toFixed(2)} V dip  ›</Caption>
                  </Row>
                </Card>
              </Pressable>
            ))}
          </>
        ) : null}
      </ScrollView>
    </Screen>
  );
}
