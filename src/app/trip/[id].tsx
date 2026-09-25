import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, View, Pressable } from 'react-native';
import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import Svg, { Path, Rect, Line } from 'react-native-svg';

import * as DB from '../../db';
import { useApp } from '../../state/store';
import { deriveTrips, type Trip, type LogPoint, CHARGING_VOLTS } from '../../domain/trips';
import type { CrankEvent } from '../../device/contract';
import { humanDuration, whenLabel } from '../(tabs)/trips';
import { Body, Caption, Card, Divider, Heading, KeyValue, Row, Screen, SectionHeader, Stat } from '../../ui/components';
import { space, useTheme } from '../../ui/theme';

/**
 * Current over the drive, coloured by direction.
 *
 * ⚠️ THIS IS THE MAP, MINUS THE MAP. Chris wants a route coloured green where
 * the battery was charging and red where it was being drawn down - the shape a
 * running app draws over a course. The route needs GPS, which needs a native
 * build (see the note on the screen). The COLOURING is the interesting half and
 * it needs no location at all: the same series against time instead of
 * distance, and every point of it already recorded.
 *
 * When GPS lands, this data is what gets draped over the line.
 */
function CurrentTrace({ points, t0, t1 }: { points: LogPoint[]; t0: number; t1: number }) {
  const t = useTheme();
  const W = 340, H = 120, PAD = 4;
  if (points.length < 2) return null;

  const amps = points.map((p) => p.amps).filter(Number.isFinite);
  const lo = Math.min(0, ...amps), hi = Math.max(0, ...amps);
  const span = (hi - lo) || 1;
  const span_t = (t1 - t0) || 1;
  const x = (e: number) => PAD + ((e - t0) / span_t) * (W - PAD * 2);
  const y = (a: number) => PAD + (1 - (a - lo) / span) * (H - PAD * 2);
  const zero = y(0);

  // ⚠️ ONE SEGMENT PER PAIR, COLOURED BY SIGN, rather than two whole polylines
  // clipped at zero. Clipping leaves a vertical jump at every crossing and the
  // colour lands on the wrong side of it.
  const segs = points.slice(1).map((p, i) => {
    const prev = points[i];
    const charging = (p.amps + prev.amps) / 2 >= 0;
    return { d: `M${x(prev.epoch_s).toFixed(1)} ${y(prev.amps).toFixed(1)} L${x(p.epoch_s).toFixed(1)} ${y(p.amps).toFixed(1)}`, charging };
  });

  return (
    <View>
      <Svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`}>
        <Rect width={W} height={H} fill="transparent" />
        <Line x1={PAD} y1={zero} x2={W - PAD} y2={zero} stroke={t.border} strokeWidth={1} />
        {segs.map((s, i) => (
          <Path key={i} d={s.d} stroke={s.charging ? t.good : t.bad} strokeWidth={1.8} fill="none" />
        ))}
      </Svg>
      <Row style={{ justifyContent: 'space-between' }}>
        <Caption style={{ color: t.good }}>▲ charging  {hi.toFixed(0)} A</Caption>
        <Caption style={{ color: t.bad }}>▼ drawing  {lo.toFixed(0)} A</Caption>
      </Row>
    </View>
  );
}

export default function TripScreen() {
  const t = useTheme();
  const nav = useNavigation();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const fleet = useApp((s) => s.fleet);

  const [trip, setTrip] = useState<Trip | null>(null);
  const [points, setPoints] = useState<LogPoint[]>([]);
  const [cranks, setCranks] = useState<CrankEvent[]>([]);
  const [vehicleName, setVehicleName] = useState<string>('');

  useEffect(() => { nav.setOptions({ title: 'Drive' }); }, [nav]);

  const load = useCallback(async () => {
    // The id is deviceId:startedAt — stable across recomputation, because the
    // trip is derived rather than stored and a row id would not survive.
    const raw = decodeURIComponent(String(id ?? ''));
    const sep = raw.lastIndexOf(':');
    if (sep < 0) return;
    const deviceId = raw.slice(0, sep);
    const startedAt = Number(raw.slice(sep + 1));

    const log = await DB.listSamples(deviceId, 0);
    const all = await DB.listCranks(deviceId, 500, null);
    const found = deriveTrips(deviceId, log, all).find((x) => x.startedAt === startedAt) ?? null;
    setTrip(found);
    if (found) {
      setPoints(log.filter((p) => p.epoch_s >= found.startedAt && p.epoch_s <= found.endedAt));
      setCranks(all.filter((c) => found.crankSeqs.includes(c.seq)));
    }
    setVehicleName(fleet.find((f) => f.device?.device_id === deviceId)?.vehicle.name ?? deviceId);
  }, [id, fleet]);

  useEffect(() => { void load(); }, [load]);

  if (!trip) {
    return (
      <Screen>
        <ScrollView contentContainerStyle={{ padding: space.lg }}>
          <Card><Body dim>This drive is no longer in the recorded history.</Body></Card>
        </ScrollView>
      </Screen>
    );
  }

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: 60 }}>
        <Card>
          <Heading>{whenLabel(trip.startedAt)}</Heading>
          <Caption>{vehicleName} · {humanDuration(trip.durationS)}</Caption>
          <Divider />
          <Row style={{ justifyContent: 'space-between' }}>
            <Stat label="Net charge" value={`${trip.netAh >= 0 ? '+' : ''}${trip.netAh.toFixed(2)}`} unit="Ah"
              color={trip.netAh >= 0 ? t.good : t.bad} />
            <Stat label="Put in" value={(trip.chargeAs / 3600).toFixed(2)} unit="Ah" />
            <Stat label="Taken out" value={(Math.abs(trip.dischargeAs) / 3600).toFixed(2)} unit="Ah" />
          </Row>
          <Caption>
            {trip.netAh >= 0
              ? 'The alternator replaced more than the drive used, which is what a healthy charging system does.'
              : 'The drive took out more than the alternator put back. Short trips do this; a long one that does is worth watching.'}
          </Caption>
        </Card>

        <Card>
          <SectionHeader title="Current through the drive" />
          <CurrentTrace points={points} t0={trip.startedAt} t1={trip.endedAt} />
          <Caption>
            {points.length} readings. Green is charge going in, red is current being drawn.
          </Caption>
          <Divider />
          {/* ⚠️ SAY WHAT IS MISSING AND WHY, rather than leaving a map-shaped
              hole. The route needs the phone's GPS, which is a native module -
              adding it changes the Expo runtime, so it arrives with the next
              installed build rather than over the air. The colouring above is
              the same data that will be draped over the line. */}
          <Caption>
            The route map is not here yet: it needs the phone's location services, which only
            arrive with a new installed build rather than an over-the-air update. This is the same
            charge data that will colour the line when it does.
          </Caption>
        </Card>

        <Card>
          <SectionHeader title="Electrical" />
          <KeyValue k="Alternator, average" v={trip.meanChargingVolts != null ? `${trip.meanChargingVolts.toFixed(2)} V` : '—'} />
          <KeyValue k="Highest" v={`${trip.maxVolts.toFixed(2)} V`} />
          <KeyValue k="Lowest" v={`${trip.minVolts.toFixed(2)} V`} />
          <KeyValue k="Peak charge current" v={`${trip.peakChargeA.toFixed(0)} A`} />
          {trip.meanChargingVolts != null && trip.meanChargingVolts < CHARGING_VOLTS + 0.3 ? (
            <Caption style={{ color: t.watch }}>
              The alternator averaged below 13.5 V. That is low for a running engine and is worth a
              look if it repeats across drives.
            </Caption>
          ) : null}
        </Card>

        <SectionHeader title={cranks.length ? `${cranks.length} start${cranks.length === 1 ? '' : 's'}` : 'Starts'} />
        {cranks.length === 0 ? (
          <Card>
            <Caption>
              No crank was recorded for this drive. The engine may have been running before the
              monitor was, or the crank rolled out of the device's history before it synced.
            </Caption>
          </Card>
        ) : cranks.map((c) => (
          <Pressable key={c.seq} onPress={() => router.push(`/crank/${trip.deviceId}:${c.seq}`)}
            accessibilityRole="button"
            accessibilityLabel={`Start ${c.seq}, dipped to ${c.vMin.toFixed(2)} volts`}>
            <Card>
              <Row style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
                <Body>{c.epochS ? whenLabel(c.epochS) : `Crank ${c.seq}`}</Body>
                <Caption>›</Caption>
              </Row>
              <Row style={{ justifyContent: 'space-between' }}>
                <Caption>dip {c.vMin.toFixed(2)} V</Caption>
                <Caption>{c.iPeak.toFixed(0)} A</Caption>
                <Caption>{c.durationMs} ms</Caption>
                <Caption>{c.tempC != null ? `${c.tempC.toFixed(0)} °C` : '—'}</Caption>
              </Row>
            </Card>
          </Pressable>
        ))}
      </ScrollView>
    </Screen>
  );
}
