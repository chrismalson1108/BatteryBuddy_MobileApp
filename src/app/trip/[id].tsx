import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, View, Pressable } from 'react-native';
import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import Svg, { Path, Rect, Line, Text as SvgText } from 'react-native-svg';

import * as DB from '../../db';
import { useApp } from '../../state/store';
import { deriveTrips, type Trip, type LogPoint, CHARGING_VOLTS } from '../../domain/trips';
import type { CrankEvent } from '../../device/contract';
import { humanDuration, whenLabel } from '../(tabs)/trips';
import { joinRoute, routeDistanceM, type RoutePoint } from '../../domain/route';
import { pairLinkGaps, gapOverlaps, type LinkGap } from '../../domain/link';
import { signSegments, currentTicks } from '../../domain/trace';
import { RouteMap } from '../../ui/RouteMap';
import { currentCaveat, fmtChargeAh } from '../../domain/currentCaveat';
import { Body, Caption, Card, Divider, Heading, KeyValue, Row, Screen, SectionHeader, Stat } from '../../ui/components';
import { space, useTheme } from '../../ui/theme';

/**
 * An alternator that AVERAGES below this over a whole drive is worth a look.
 *
 * ⚠️ RENDERED FROM HERE, NOT TYPED INTO THE COPY. The caption said "13.5 V"
 * while the test beside it was CHARGING_VOLTS + 0.3, so changing either one
 * would have made the screen state a threshold it does not apply (W2-098
 * item 3). It is deliberately not ALTERNATOR_OK.min (13.6 V): that is the
 * alert's instantaneous floor for a running engine, and this is a mean over a
 * drive that includes idle, which sits lower on a healthy car.
 */
const ALTERNATOR_AVG_WATCH_V = CHARGING_VOLTS + 0.3;

/** Wall-clock time of day, in the phone's own zone. */
const clockLabel = (epochS: number) =>
  new Date(epochS * 1000).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

/**
 * Current over the drive, coloured by direction.
 *
 * ⚠️ THIS IS THE MAP'S DATA AGAINST TIME, AND IT STAYS EVEN THOUGH THE MAP NOW
 * EXISTS. The route is drawn only when the phone recorded fixes - a bench
 * crank in the driveway, a drive taken without the phone, or a build with no
 * location permission all have none. This trace is derived from the log alone,
 * so it is the half that is always there, and it reads the crossings more
 * precisely than a line over a road ever will.
 */
function CurrentTrace({ points, t0, t1 }: { points: LogPoint[]; t0: number; t1: number }) {
  const t = useTheme();
  // ⚠️ A LEFT GUTTER, BECAUSE THE PLOT HAD NO AXIS AT ALL. It drew a bare zero
  // rule and put the extremes in a caption underneath, so nothing on the chart
  // said what any height meant - you could see the shape of a drive and not
  // read a single value off it.
  const W = 340, H = 130, PAD = 4, GUTTER = 34;
  if (points.length < 2) return null;

  const amps = points.map((p) => p.amps).filter(Number.isFinite);
  const lo = Math.min(0, ...amps), hi = Math.max(0, ...amps);
  const span = (hi - lo) || 1;
  const span_t = (t1 - t0) || 1;
  const x = (e: number) => GUTTER + ((e - t0) / span_t) * (W - GUTTER - PAD);
  const y = (a: number) => PAD + (1 - (a - lo) / span) * (H - PAD * 2);
  const zero = y(0);

  /* ---- one segment per pair, SPLIT WHERE IT CROSSES ZERO ---------------- *
   * ⚠️ THE COLOUR USED TO BE CHOSEN BY THE MEAN OF THE TWO ENDPOINTS, which
   * gives a segment running from +5 A to -5 A a mean of 0 and paints the whole
   * thing as charging - so half of it is drawn green BELOW the zero line.
   * That is Chris's "red and green lines extended past divider": not a scaling
   * problem, a segment that spans both sides and is only allowed one colour.
   * Splitting at the crossing gives each piece its own side and its own colour,
   * and the divider becomes a real boundary rather than a line things cross. */
  const segs = signSegments(points).map((g) => ({
    d: `M${x(g.x1).toFixed(1)} ${y(g.y1).toFixed(1)} L${x(g.x2).toFixed(1)} ${y(g.y2).toFixed(1)}`,
    charging: g.charging,
  }));

  // Ticks the reader can actually use: the two extremes and zero. Zero is
  // always present because lo/hi are clamped through it above.
  const ticks = currentTicks(amps)
    .map((v) => ({ v, yy: y(v) }))
    .filter((k) => Number.isFinite(k.yy));

  return (
    <View>
      <Svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`}>
        <Rect width={W} height={H} fill="transparent" />
        {ticks.map((k, i) => (
          <React.Fragment key={i}>
            <Line
              x1={GUTTER} y1={k.yy} x2={W - PAD} y2={k.yy}
              stroke={k.v === 0 ? t.textFaint : t.border}
              strokeWidth={k.v === 0 ? 1.2 : 0.5}
              strokeDasharray={k.v === 0 ? undefined : '3 3'}
            />
            <SvgText
              x={GUTTER - 5} y={k.yy + 3.5} fontSize={9}
              fill={t.textFaint} textAnchor="end"
            >{`${k.v.toFixed(0)}`}</SvgText>
          </React.Fragment>
        ))}
        {segs.map((s, i) => (
          <Path key={i} d={s.d} stroke={s.charging ? t.good : t.bad} strokeWidth={1.8} fill="none" />
        ))}
        <SvgText x={2} y={11} fontSize={9} fill={t.textFaint}>A</SvgText>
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
  const [gaps, setGaps] = useState<LinkGap[]>([]);
  const [points, setPoints] = useState<LogPoint[]>([]);
  const [cranks, setCranks] = useState<CrankEvent[]>([]);
  const [vehicleName, setVehicleName] = useState<string>('');
  const [route, setRoute] = useState<RoutePoint[]>([]);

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
      const inTrip = log.filter((p) => p.epoch_s >= found.startedAt && p.epoch_s <= found.endedAt);
      setPoints(inTrip);
      setCranks(all.filter((c) => found.crankSeqs.includes(c.seq)));
      // The route is matched to the log by TIME, not by index - the two streams
      // run at different rates (see domain/route.ts).
      const fixes = await DB.listLocations(deviceId, found.startedAt, found.endedAt);
      setRoute(joinRoute(fixes, inTrip));

      // ⚠️ LOOK PAST THE END OF THE DRIVE, because the end of the drive is the
      // thing in doubt. A trip is derived from the log, so when the link drops
      // mid-drive the derived end is just where the data stopped - it reads as
      // an arrival. The reconnect that proves otherwise lands after that
      // apparent end, so a window clipped to the trip would never see it.
      const events = await DB.listLinkEvents(deviceId, found.startedAt - 60, found.endedAt + 6 * 3600);
      setGaps(pairLinkGaps(events).filter((g) => gapOverlaps(g, found.startedAt, found.endedAt + 60)));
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

  // A crank's pin is the nearest recorded fix to the moment it happened; a
  // crank with no fix within the window gets no pin rather than one at the
  // start of the route.
  const startPins = cranks.flatMap((c) => {
    if (!c.epochS || route.length === 0) return [];
    let best = route[0];
    for (const p of route) {
      if (Math.abs(p.epoch_s - c.epochS) < Math.abs(best.epoch_s - c.epochS)) best = p;
    }
    if (Math.abs(best.epoch_s - c.epochS) > 120) return [];
    return [{ lat: best.lat, lng: best.lng, label: `Start · dipped to ${c.vMin.toFixed(2)} V` }];
  });
  const metres = routeDistanceM(route);
  // 100 m covers GPS wander on a stationary vehicle without swallowing a real
  // trip round the block.
  const wentNowhere = route.length >= 2 && metres < 100;
  // This trip's board, for the current channel's zero (appB:APP-CURRENT). A
  // board not in the fleet is unknown, which reads as unzeroed.
  const zeroed = fleet.find((f) => f.device?.device_id === trip.deviceId)?.device?.zeroed ?? null;
  const caveat = currentCaveat(zeroed);
  const distanceLabel = metres >= 1609
    ? `${(metres / 1609.34).toFixed(1)} mi`
    : `${Math.round(metres * 3.28084)} ft`;

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: 60 }}>
        {/* ---------------- the monitor stopped being heard ---------------- *
         * ⚠️ FIRST ON THE SCREEN, ABOVE THE NUMBERS IT UNDERMINES. Everything
         * below is derived from the log, and a drive the phone stopped hearing
         * part-way through produces a complete-looking set of figures that are
         * simply the first few minutes: a short duration, a small net charge,
         * a route that ends at a junction. On 2026-09-27 that rendered as a
         * finished drive. A caveat printed under the totals would be read
         * after they had already been believed. */}
        {gaps.length ? (
          <Card style={{ borderColor: t.watch + '55', borderWidth: 1 }}>
            <Row style={{ justifyContent: 'space-between' }}>
              <Heading>Monitor disconnected</Heading>
            </Row>
            {gaps.map((g, i) => (
              <Caption key={i} style={{ marginTop: 4 }}>
                {g.upAt == null
                  ? `Lost the monitor at ${clockLabel(g.downAt)} and did not get it back during this drive.`
                  : `Lost the monitor at ${clockLabel(g.downAt)}, back at ${clockLabel(g.upAt)} (${humanDuration(g.upAt - g.downAt)}).`}
              </Caption>
            ))}
            <Divider />
            <Caption>
              {gaps.some((g) => g.upAt == null)
                ? 'This drive may have continued past the last reading. The totals and the route cover only what the phone heard, so treat the end of this drive as unknown rather than as where the car stopped.'
                : 'The board kept recording while it was out of contact and the gap is filled in from its own log, so the totals are complete. The route is not: the phone records position, and only the part it was connected for is drawn.'}
            </Caption>
          </Card>
        ) : null}

        <Card>
          <Heading>{whenLabel(trip.startedAt)}</Heading>
          <Caption>{vehicleName} · {humanDuration(trip.durationS)}</Caption>
          <Divider />
          <Row style={{ justifyContent: 'space-between' }}>
            <Stat label="Net charge" value={`${trip.netAh >= 0 ? '+' : ''}${fmtChargeAh(trip.netAh, zeroed)}`} unit="Ah"
              color={trip.netAh >= 0 ? t.good : t.bad} />
            <Stat label="Put in" value={fmtChargeAh(trip.chargeAs / 3600, zeroed)} unit="Ah" />
            <Stat label="Taken out" value={fmtChargeAh(Math.abs(trip.dischargeAs) / 3600, zeroed)} unit="Ah" />
          </Row>
          {/* ⚠️ THE CAVEAT COMES FIRST, BEFORE THE VERDICT IT QUALIFIES. An
              unzeroed channel can be out by 200 mA either way, which over an
              hour is 0.2 Ah - enough to flip a small net charge's sign. */}
          {caveat ? <Caption style={{ color: t.watch }}>{caveat}</Caption> : null}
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
          <RouteMap points={route} starts={startPins} />
          <Caption>
            {route.length < 2
              ? 'The route is drawn here when the phone recorded locations during the drive.'
              : wentNowhere
                /* !! A DRIVE IS DERIVED FROM THE CURRENT LOG, WHICH CANNOT SEE
                   MOVEMENT. Two minutes of idling in a driveway looks exactly
                   like two minutes of driving to the alternator, so it is
                   listed as a drive. Requiring movement to call it one is not
                   available - a real drive taken without the phone has no
                   route at all, and would be deleted by that rule. Saying so
                   is what is available. */
                ? `The vehicle barely moved: ${distanceLabel} over ${humanDuration(trip.durationS)}. This is what an idle or a bench test looks like — it is listed as a drive because that is decided from the charging current, which cannot tell idling from driving.`
                : `${route.length} location fixes · about ${distanceLabel} travelled. The line is green where the alternator was charging and red where the battery was being drawn down.`}
          </Caption>
        </Card>

        <Card>
          <SectionHeader title="Electrical" />
          <KeyValue k="Alternator, average" v={trip.meanChargingVolts != null ? `${trip.meanChargingVolts.toFixed(2)} V` : '—'} />
          <KeyValue k="Highest" v={`${trip.maxVolts.toFixed(2)} V`} />
          <KeyValue k="Lowest" v={`${trip.minVolts.toFixed(2)} V`} />
          <KeyValue k="Peak charge current" v={`${trip.peakChargeA.toFixed(0)} A`} />
          {trip.meanChargingVolts != null && trip.meanChargingVolts < ALTERNATOR_AVG_WATCH_V ? (
            <Caption style={{ color: t.watch }}>
              The alternator averaged below {ALTERNATOR_AVG_WATCH_V.toFixed(1)} V. That is low for a running engine
              and is worth a look if it repeats across drives.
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
