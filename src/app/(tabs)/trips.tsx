import React, { useCallback, useMemo, useRef, useState } from 'react';
import { ScrollView, View, Pressable, RefreshControl } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useRouter } from '../../ui/nav';

import * as DB from '../../db';
import { useApp } from '../../state/store';
import { boardsOf } from '../../state/fleetSort';
import { dqKindsAt, partlyRecorded } from '../../domain/sohEstimation';
import { deriveTrips, cranksWithoutTrip, type Trip } from '../../domain/trips';
import type { CrankEvent } from '../../device/contract';
import { currentCaveat, fmtChargeAh, zeroDriftCaveat } from '../../domain/currentCaveat';
import { currentMeasuredTempC } from '../../domain/measuredTemp';
import { bandText, tripBands, type TripBands } from '../../domain/tripBands';
import { offsetCalFrom } from '../../lib/tripParkData';
import type { TripCal } from '../../domain/tripBands';
import type { DqAnnotation } from '../../domain/dataQuality';
import { tempInvalidAtFor } from '../../lib/tempHealth';
import { looseCrankVerdict, looseStartsCaption, NOT_STARTS_CAPTION, type LooseVerdict } from '../../domain/looseStarts';
import { Body, Caption, Card, Divider, Heading, Pill, Row, Screen, SectionHeader, MoreText } from '../../ui/components';
import { space, useTheme } from '../../ui/theme';
import { crankName } from '../../domain/crankKey';

/** "14 min", "1 h 22 min" — durations read as words, not as 4920 s. */
export function humanDuration(s: number): string {
  if (s < 90) return `${Math.round(s)} s`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** The first index whose epoch_s is at or after `t` (rows sorted by epoch_s, as DB.listSamples returns them). */
function lowerBound(rows: readonly { epoch_s: number }[], t: number): number {
  let lo = 0, hi = rows.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (rows[m].epoch_s < t) lo = m + 1; else hi = m; }
  return lo;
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
  const fleetKey = useMemo(() => fleet.map((f) => boardsOf(f).map((b) => b.deviceId).join(',')).join('|'), [fleet]);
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
  const [loose, setLoose] = useState<{ crank: CrankEvent; deviceId: string; verdict: LooseVerdict }[]>([]);
  // ⚠️ THE SPINNER IS FOR A PULL, NOT FOR EVERY LOAD. A focus or fleet reload
  // showing it looked like the tab refreshing itself for no reason.
  const [pulling, setPulling] = useState(false);
  const [names, setNames] = useState<Record<string, string>>({});
  // Plan B4.2 (TEM-5, SOC-8): each drive's net with its band, and each board's caveats generated from the
  // calibration each drive was measured under and a VALID board temperature (B3.4 acceptance: no unknown-board
  // figure where the board is known). The precision (APP-CURRENT) follows the drive's own band.
  const [bandsBy, setBandsBy] = useState<Record<string, TripBands>>({});
  const [caveatBy, setCaveatBy] = useState<Record<string, string[]>>({});

  const load = useCallback(async (byUser: boolean) => {
    const mine = ++generation.current;
    if (byUser) setPulling(true);
    try {
      const all: Trip[] = [];
      const orphans: { crank: CrankEvent; deviceId: string; verdict: LooseVerdict }[] = [];
      const nameBy: Record<string, string> = {};
      const bandBy: Record<string, TripBands> = {};
      const cavBy: Record<string, string[]> = {};
      const seenBoards = new Set<string>();
      for (const { f, deviceId: dev, untilS: madeUntil, zeroed, ratedAh: boardAh } of fleetRef.current.flatMap((f) => boardsOf(f).map((b) => ({ f, ...b })))) {
        // A board that moved on still has this vehicle's drives; where its new vehicle is listed too, that one reads them.
        if (seenBoards.has(dev) || (f.device?.device_id !== dev && fleetRef.current.some((o) => o.device?.device_id === dev))) continue;
        seenBoards.add(dev);
        const earlierBoard = f.device?.device_id !== dev && f.movedBoard?.deviceId !== dev;
        nameBy[dev] = f.vehicle.name;
        // From 0 on purpose: rollupAndPrune keeps raw samples for 14 days (longer
        // only while the cloud mirror has not seen them), so this is bounded.
        const log = await DB.listSamples(dev, 0);
        const cranks = await DB.listCranks(dev, 500, null);
        let cal: TripCal = { deviceId: dev };
        try { cal = offsetCalFrom(await DB.listDeviceCalibration(dev), dev).cal; } catch { /* the unknown board's band */ }
        let invalid: ((e: number, t: number | null) => boolean) | null = null;
        try { invalid = await tempInvalidAtFor(dev, log.map((r) => ({ epoch_s: r.epoch_s, temp_c: r.temp_c, volts: r.volts }))); } catch { invalid = null; }
        const tempValidAt = (e: number, t: number | null) => t != null && Number.isFinite(t) && invalid != null && !invalid(e, t);
        let anns: DqAnnotation[] = [];
        let annsFailed = false;
        try { anns = await DB.listAnnotations(dev); } catch { anns = []; annsFailed = true; }
        // The drives this vehicle made: on a board that moved on, none that began after its last start here.
        // None inside a bench session either: a supply's voltage reads as an alternator.
        const ts = deriveTrips(dev, log, cranks, { shuntMicroOhm: cal.shuntMicroOhm ?? null })
          .filter((tr) => (madeUntil == null || tr.startedAt <= madeUntil + 60) && !dqKindsAt(anns, dev, tr.startedAt).includes('BENCH'));
        // ⚠️ EACH DRIVE UNDER THE CALIBRATION IT WAS MEASURED UNDER (tripBands.tripCalAt, B4.2 review): a zero made
        // after a drive does not narrow its band. Each drive gets its own slice of the log (sorted by epoch_s),
        // not the whole log once per drive.
        for (const tr of ts) {
          const lo = lowerBound(log, tr.startedAt);
          const hi = lowerBound(log, tr.endedAt + 1);
          bandBy[tr.id] = tripBands(tr, log.slice(lo, hi), cal, { tempValidAt, annotations: anns, deviceZeroed: zeroed });
        }
        // ⚠️ THE CURRENT TEMPERATURE, OR NONE (B5.4, D11). This walked back to the newest VALID row, so on 733a's
        // stuck sensor it quoted the band "at the current temperature (20 °C)" (439 mA) where the unknown-temperature
        // band is 795 mA, and the Falcon's line cited 30 °C from a log that ended on 10-01. Only the newest row,
        // only when it is a measurement and current (measuredTemp.currentMeasuredTempC); otherwise null, and the
        // caveat gives the invalid-temperature band and says the board temperature is unknown.
        const tempC = currentMeasuredTempC(log, tempValidAt, Math.floor(Date.now() / 1000));
        const ratedAh = boardAh ?? f.battery?.rated_ah ?? null;
        // One caveat per calibration the listed drives were measured under; when there is more than one (drives
        // either side of a zero), each says which drives it covers.
        const groups = new Map<string, { from: number; to: number }>();
        for (const tr of ts) {
          const c = bandBy[tr.id].calApplied;
          const text = currentCaveat(c.zeroed === true, { cal: c, tempC, ratedAh }) ?? zeroDriftCaveat(c, tempC);
          if (!text) continue;
          const g = groups.get(text);
          groups.set(text, g ? { from: Math.min(g.from, tr.startedAt), to: Math.max(g.to, tr.startedAt) } : { from: tr.startedAt, to: tr.startedAt });
        }
        cavBy[dev] = [...groups.entries()].sort((a, b) => a[1].from - b[1].from).map(([text, g]) => (groups.size > 1 || earlierBoard
          ? `Drives ${g.from === g.to ? `on ${whenLabel(g.from)}` : `from ${whenLabel(g.from)} to ${whenLabel(g.to)}`}: ${text}`
          : text));
        all.push(...ts);
        // B5.5 (NEW-2): each judged by the crank screen's rule (looseStarts): a "Not a start" fault or a capture with
        // no battery behind it is listed apart, and a start that is not a full measurement says why.
        // Starts up to madeUntil too: on a board that moved on, a later start is the other car's.
        const madeCranks = madeUntil == null ? cranks : cranks.filter((c) => c.epochS != null && c.epochS <= madeUntil);
        orphans.push(...cranksWithoutTrip(madeCranks, ts)
          .map((c) => ({ crank: c, deviceId: dev, verdict: looseCrankVerdict(c, anns, dev, annsFailed) })));
      }
      if (mine !== generation.current) return;
      setTrips(all.sort((a, b) => b.startedAt - a.startedAt));
      setLoose(orphans.sort((a, b) => (b.crank.epochS ?? 0) - (a.crank.epochS ?? 0)).slice(0, 40));
      setNames(nameBy);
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
  const looseStarts = loose.filter((l) => l.verdict.start);
  const looseNot = loose.filter((l) => !l.verdict.start);
  // A partly recorded start (sohEstimation.partlyRecorded) is still listed - it was a starter-size draw - but its
  // lowest voltage is not the start's dip, so it gets a pill instead; its `why` says it is not a full measurement.
  const looseRow = ({ crank: c, deviceId, verdict }: { crank: CrankEvent; deviceId: string; verdict: LooseVerdict }) => {
    const partial = verdict.start && partlyRecorded(c);
    return (
    <Pressable
      key={`${deviceId}:${c.seq}`}
      onPress={() => router.push(`/crank/${deviceId}:${c.seq}`)}
      accessibilityRole="button"
      accessibilityLabel={partial ? `Crank ${crankName(c)}, partly recorded`
        : `Crank ${crankName(c)}, ${verdict.start ? 'dipped to' : 'lowest'} ${c.vMin.toFixed(2)} volts`}>
      <Card>
        <Row style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
          <Body>{c.epochS ? whenLabel(c.epochS) : `Crank ${crankName(c)}`}</Body>
          {partial
            ? <Row gap={6}><Pill label="Partly recorded" color={t.watch} /><Caption>›</Caption></Row>
            : <Caption>{`${c.vMin.toFixed(2)} V ${verdict.start ? 'dip' : 'lowest'}  ›`}</Caption>}
        </Row>
        {verdict.why ? <Caption style={{ marginTop: 4, color: t.watch }}>{verdict.why}</Caption> : null}
      </Card>
    </Pressable>
    );
  };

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
          const devs = [...new Set(trips.map((tr) => tr.deviceId))].filter((d) => caveatBy[d]?.length);
          if (!devs.length) return null;
          const lines = devs.flatMap((d) => caveatBy[d].map((text, k) => ({ key: `${d}:${k}`, text: `${devs.length > 1 ? `${names[d] ?? d}: ` : ''}${text}` })));
          return (
            <Card style={{ paddingVertical: space.md }}>
              {/* Named in a line, said in full on a tap (E13): it is the same sentence above every list, every time. */}
              <MoreText testID="trips-caveat-toggle" title="Amp-hours are approximate" color={t.watch}>
                {lines.map((l, i) => (
                  <Caption key={l.key} style={{ color: t.watch, marginTop: i ? 4 : 0 }}>{l.text}</Caption>
                ))}
              </MoreText>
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
                  <Body style={{ color: !bandsBy[trip.id] || bandsBy[trip.id].netVerdict === 'unknown' || bandsBy[trip.id].currentExcludedBy.length > 0 ? t.textDim : bandsBy[trip.id].netVerdict === 'in' ? t.good : t.bad }}>
                    {trip.netAh >= 0 ? '+' : ''}{fmtChargeAh(trip.netAh, bandsBy[trip.id]?.calApplied.zeroed === true)} Ah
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

        {/* ⚠️ B5.5 (NEW-2): A FAULT IS NOT A START, AND THE CAPTION CLAIMS ONLY WHAT EVERY ROW BACKS. This list said
            "They are full crank measurements either way" over 733a's six "Not a start" faults and three 0.00 V bench
            captures. The crank screen's rule now sorts them (domain/looseStarts.ts). */}
        {looseStarts.length ? (
          <>
            <SectionHeader title={`${looseStarts.length} start${looseStarts.length === 1 ? '' : 's'} with no drive`} />
            <Card>
              <Caption>{looseStartsCaption(looseStarts.map((l) => l.verdict))}</Caption>
            </Card>
            {looseStarts.map(looseRow)}
          </>
        ) : null}
        {looseNot.length ? (
          <>
            <SectionHeader title={`${looseNot.length} event${looseNot.length === 1 ? '' : 's'} that ${looseNot.length === 1 ? 'was' : 'were'} not a start`} />
            <Card>
              <Caption>{NOT_STARTS_CAPTION}</Caption>
            </Card>
            {looseNot.map(looseRow)}
          </>
        ) : null}
      </ScrollView>
    </Screen>
  );
}
