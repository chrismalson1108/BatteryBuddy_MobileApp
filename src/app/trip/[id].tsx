import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, View, Pressable } from 'react-native';
import { useLocalSearchParams, useNavigation } from 'expo-router';
import { useRouter } from '../../ui/nav';
import Svg, { Path, Rect, Line, Text as SvgText } from 'react-native-svg';

import * as DB from '../../db';
import { useApp } from '../../state/store';
import { boardsOf, summaryForBoard } from '../../state/fleetSort';
import { deriveTrips, meanValidChargingTempC, type Trip, type LogPoint } from '../../domain/trips';
import type { CrankEvent } from '../../device/contract';
import { humanDuration, whenLabel } from '../(tabs)/trips';
import { joinRoute, routeDistanceM, type RoutePoint } from '../../domain/route';
import { pairLinkGaps, gapOverlaps, type LinkGap } from '../../domain/link';
import { signSegments, signPathData, currentTicks } from '../../domain/trace';
import { RouteMap } from '../../ui/RouteMap';
import { currentCaveat, fmtChargeAh, zeroDriftCaveat } from '../../domain/currentCaveat';
import { bandText, tripBands, tripCalAt, type TripBands } from '../../domain/tripBands';
import { tripBoardContext } from '../../lib/tripParkData';
import { driveBoardKey, driveInputsKey, driveKey, driveWindowKey, type DriveWindows } from '../../lib/boardInputs';
import { markFrozenTemps } from '../../lib/tempHealth';
import { crankTempText } from '../../domain/history';
import type { DqAnnotation } from '../../domain/dataQuality';
import type { OffsetCal } from '../../domain/bands';
import { tripStory, END_FIX_AFTER_S, PARKED_MAX_AGE_S, type TripStory } from '../../domain/tripStory';
import { routePermission, type RoutePermission } from '../../lib/locationPermission';
import { ALTERNATOR_LOW_NOT_CHARGING_A, tripAlternatorLow, tripAlternatorWatchV } from '../../domain/alerts';
import { Linking } from 'react-native';
import { useLocalDay } from '../../lib/clock';
import { Body, Caption, Card, Divider, Heading, KeyValue, Pill, Row, Screen, SectionHeader, Stat } from '../../ui/components';
import { space, useTheme } from '../../ui/theme';
import { crankName, crankRef } from '../../domain/crankKey';
import { partlyRecorded, PARTLY_RECORDED_TEXT } from '../../domain/sohEstimation';

/*
 * An alternator that AVERAGES below tripAlternatorWatchV over a drive, with
 * the battery not gaining charge, is worth a look (alerts.ts).
 *
 * ⚠️ RENDERED FROM THE FUNCTION, NOT TYPED INTO THE COPY (W2-098 item 3). It
 * is 13.5 V at 25 C, lowered 18 mV/C above that exactly as the alert's floor
 * is: a flat 13.5 V here flagged the hot afternoon drives the alert had
 * already been taught were a smart charging system working (audit #19, R4).
 */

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
/**
 * The current half of the alternator caution, with its band (plan B4.2: "Amps and Ah are shown with the
 * band"). tripAlternatorLow only raises it with a finite mean current; the claim is that no charge INTO the
 * battery can be shown - the mean is not a whole band above ALTERNATOR_LOW_NOT_CHARGING_A - never that the
 * battery took none, which an unzeroed channel cannot say.
 */
function altCurrentClause(meanA: number | null, offsetA: number | null): string {
  const line = `${ALTERNATOR_LOW_NOT_CHARGING_A.toFixed(1)} A`;
  if (meanA == null || !Number.isFinite(meanA)) return 'with no charge into the battery that the current reading shows.';
  const band = offsetA != null && Number.isFinite(offsetA) ? ` ± ${offsetA.toFixed(2)} A (the current channel's offset band)` : '';
  return `with the battery's mean current ${meanA.toFixed(2)} A${band} not clearly above ${line}, so no charge into the battery can be shown.`;
}

/**
 * Everything one load of the drive puts on screen, committed as ONE state update when the load has finished.
 *
 * ⚠️ NOTHING IS SHOWN FROM A LOAD THAT HAS NOT FINISHED. Set field by field across the load's awaits, the screen
 * rendered what it had not established yet: "This drive is no longer in the recorded history." before the first
 * read had returned, then a frame with the drive but no route, story or temperature - "No location was recorded
 * for this drive" and the current caveat's unknown-temperature band (2.07 A on 1c8f5733cfae's 2026-11-06 5 h 43 min
 * drive, which settles to 650 mA at 27 °C). Until the first load of THIS id is in, the screen says it is loading;
 * a reload keeps the previous view until the new one is complete, so a refresh never blanks or half-updates it.
 */
interface DriveView {
  /** The decoded route id this load was for: a view of another id is not shown. */
  id: string;
  /** null: the load finished and there is no such drive. */
  trip: Trip | null;
  points: LogPoint[];
  /** The drive's starts, earliest first (Trip.crankSeqs' order). */
  cranks: CrankEvent[];
  route: RoutePoint[];
  story: TripStory | null;
  // Plan B4.2 (TEM-5, SOC-8): the board's calibration and each figure's band.
  bands: TripBands | null;
  cal: OffsetCal | null;
  tempNow: number | null;
  chgTempC: number | null;
  gaps: LinkGap[];
  vehicleName: string;
}

const emptyView = (id: string): DriveView => ({
  id, trip: null, points: [], cranks: [], route: [], story: null, bands: null, cal: null,
  tempNow: null, chgTempC: null, gaps: [], vehicleName: '',
});

/** What a load of the drive read, as the reload check needs it (lib/boardInputs.ts). */
interface DriveLoad {
  deviceId: string;
  /** The inputs key, stamped before the load read them; null = unreadable, so the next republish reloads. */
  key: string | null;
  /** The windows the fixes and link events were read over; null when the drive was not found. */
  windows: DriveWindows | null;
  /** The drive's end is still open: it reloads on every republish, as before. */
  inProgress: boolean;
}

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
  // One path per colour, each piece its own subpath (signPathData): the same lines as a <Path> per piece, which
  // was 2,000+ native SVG views on a long drive (perf/smooth-screens).
  const paths = signPathData(signSegments(points), x, y);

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
        {paths.drawing ? <Path d={paths.drawing} stroke={t.bad} strokeWidth={1.8} fill="none" /> : null}
        {paths.charging ? <Path d={paths.charging} stroke={t.good} strokeWidth={1.8} fill="none" /> : null}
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
  // E36: "Today" / "Yesterday" in this screen's labels follow the day, not the render it last had (lib/clock).
  const { today } = useLocalDay();
  const nav = useNavigation();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const fleet = useApp((s) => s.fleet);
  // ⚠️ KEYED ON WHAT THIS DRIVE READS, NOT ON THE ARRAY (perf/smooth-screens; the Trips tab's W2-127).
  // The store republishes `fleet` on every refreshFleet, and this screen re-read the board's whole log, re-derived
  // every drive and rebuilt the story, route and bands each time - about 0.5 s of node time on 1c8f5733cfae's
  // 5 h 43 min drive, so a phone stalled on every sync while it was open. From the fleet it reads the board's
  // owner (name, battery size, zeroed flag), here, and its newest sample; the fleet itself is read through the
  // ref when a load runs. Everything it reads from the phone's database is in the inputs key its load stamps
  // (lib/boardInputs.ts), checked on every republish by the effect below. A drive still in progress reloads on
  // every refresh as before, so its "in progress" never outlives the drive.
  const fleetRef = useRef(fleet);
  fleetRef.current = fleet;
  const driveId = useMemo(() => decodeURIComponent(String(id ?? '')), [id]);
  const tripDevice = useMemo(() => {
    const sep = driveId.lastIndexOf(':');
    return sep < 0 ? null : driveId.slice(0, sep);
  }, [driveId]);
  const fleetKey = useMemo(() => {
    const owner = summaryForBoard(fleet, tripDevice);
    const b = boardsOf(owner).find((x) => x.deviceId === tripDevice);
    return JSON.stringify([owner?.vehicle.id ?? null, owner?.vehicle.name ?? null, b?.ratedAh ?? null, owner?.battery?.rated_ah ?? null,
      b?.zeroed ?? null, owner?.lastSample?.epoch_s ?? null]);
  }, [fleet, tripDevice]);

  // The last finished load's view (DriveView): null until the first one is in.
  const [view, setView] = useState<DriveView | null>(null);
  // Each start's temperature words (crankTempText), keyed device:seq; absent until the marks are read - '—'.
  const [crankTemps, setCrankTemps] = useState<Map<string, string>>(new Map());
  const [perm, setPerm] = useState<RoutePermission | null>(null);

  useEffect(() => { nav.setOptions({ title: 'Drive' }); }, [nav]);

  const markTemps = useCallback(async (deviceId: string, list: CrankEvent[], anns: readonly DqAnnotation[]) => {
    let marked: CrankEvent[];
    try { marked = await markFrozenTemps(deviceId, list); } catch { return; }   // fail closed: every row stays '—'
    const m = new Map<string, string>();
    for (const c of marked) m.set(`${deviceId}:${c.seq}`, crankTempText(c, anns, deviceId));
    setCrankTemps(m);
  }, []);

  const load = useCallback(async (): Promise<DriveLoad | null> => {
    // The id is deviceId:startedAt — stable across recomputation, because the
    // trip is derived rather than stored and a row id would not survive.
    const raw = decodeURIComponent(String(id ?? ''));
    const sep = raw.lastIndexOf(':');
    if (sep < 0) { setView(emptyView(raw)); return null; }   // no drive has such an id: a finished load, not found
    const deviceId = raw.slice(0, sep);
    const startedAt = Number(raw.slice(sep + 1));

    // ⚠️ STAMPED BEFORE ANYTHING IS READ (lib/boardInputs.ts): a write that lands while this load runs changes the
    // next check's key and reloads again, rather than being missed by a key taken after the reads.
    const boardKey = await driveBoardKey(deviceId, Math.floor(Date.now() / 1000));
    let windows: DriveWindows | null = null;
    let windowKey: string | null = '-';
    let inProgress = false;
    const log = await DB.listSamples(deviceId, 0);
    const all = await DB.listCranks(deviceId, 500, null);
    const fleet = fleetRef.current;
    // The board's park reads, calibration, annotations and temperature verdicts (B3.4 hand-off): the
    // parked draw comes from its park accumulator through parkedDraw, and every amp figure carries its band.
    const boardOwner = summaryForBoard(fleet, deviceId);
    const ratedAh = boardsOf(boardOwner).find((b) => b.deviceId === deviceId)?.ratedAh ?? boardOwner?.battery?.rated_ah ?? null;
    const board = await tripBoardContext(deviceId, ratedAh, log.map((r) => ({ epoch_s: r.epoch_s, temp_c: r.temp_c, volts: r.volts })));
    const deviceZeroed = boardsOf(boardOwner).find((b) => b.deviceId === deviceId)?.zeroed ?? null;
    const trips = deriveTrips(deviceId, log, all, { shuntMicroOhm: board.cal.shuntMicroOhm ?? null });   // newest first
    const idx = trips.findIndex((x) => x.startedAt === startedAt);
    const found = idx >= 0 ? trips[idx] : null;
    // Built here and committed once, after the last read (DriveView): the trip, its bands, its floor's temperature,
    // its story, route and caption temperature always render together.
    const next = emptyView(raw);
    next.trip = found;
    if (found) {
      const inTrip = log.filter((p) => p.epoch_s >= found.startedAt && p.epoch_s <= found.endedAt);
      next.points = inTrip;
      // B5.4 review round 1: the alternator floor's temperature from measured rows only (a stuck sensor's 39 °C
      // lowered the floor and was printed as "the floor for 39 °C"); none measured: the 25 °C floor. Committed
      // with the trip, so the caption never renders on the wrong floor.
      next.chgTempC = meanValidChargingTempC(inTrip, board.tempValidAt);
      // The bands are committed with the trip (review round 3), so the drive never renders with a verdict read off
      // the bare sign of its net.
      // A band that cannot be worked out is no band: the drive still renders, with no direction and the
      // unzeroed caveat (cal null), never the bare sign of the net.
      let b: TripBands | null = null;
      try { b = tripBands(found, inTrip, board.cal, { tempValidAt: board.tempValidAt, annotations: board.annotations, deviceZeroed }); } catch { b = null; }
      next.bands = b;
      next.cal = b?.calApplied ?? null;
      // ⚠️ IN THE DRIVE'S ORDER, EARLIEST FIRST (Trip.crankSeqs, by start time), not listCranks' newest-first: the
      // list reads as the drive happened, its first row is the start the Started card names, and a re-keyed start's
      // negative key never decides it.
      const bySeq = new Map(all.map((c) => [c.seq, c] as const));
      const tripCranks = found.crankSeqs.map((q) => bySeq.get(q)).filter((c): c is CrankEvent => c != null);
      next.cranks = tripCranks;
      // The board's neighbouring drives bound where this one's start and rest
      // can be read from (domain/tripStory.ts).
      const prevEnd = idx + 1 < trips.length ? trips[idx + 1].endedAt : null;
      const nextStart = idx > 0 ? trips[idx - 1].startedAt : null;
      // From a little BEFORE the previous drive's end: the engine-off fix often
      // precedes the board's last charging sample (second review).
      const from = Math.max((prevEnd ?? -Infinity) - 600, found.startedAt - PARKED_MAX_AGE_S);
      const to = Math.min(nextStart ?? Infinity, found.endedAt + END_FIX_AFTER_S + 300);
      // The link-event window runs past the drive's end on purpose (see its read below).
      windows = { fixes: [Math.floor(from), Math.floor(to)], links: [found.startedAt - 60, found.endedAt + 6 * 3600] };
      windowKey = await driveWindowKey(deviceId, windows);   // before the two reads, as boardKey
      const fixes = await DB.listLocations(deviceId, windows.fixes[0], windows.fixes[1]);
      // The route is matched to the log by TIME, not by index - the two streams
      // run at different rates (see domain/route.ts).
      next.route = joinRoute(fixes.filter((f) => f.epoch_s >= found.startedAt - 120 && f.epoch_s <= found.endedAt + 120), inTrip);
      const first = tripCranks.find((c) => c.seq === found.startCrankSeq) ?? null;
      // LogPoint rows carry volts, so frozenTemp's engine rule applies at the park's edges (B3.4 hand-off).
      // ⚠️ THE CALIBRATION THE DRIVE AND ITS PARK WERE MEASURED UNDER, NOT TODAY'S (B4.2 review): a zero made
      // after the drive does not narrow its band or its park's (tripCalAt; the park from the drive's end, the
      // earlier and so wider side).
      const st = tripStory(found, log, first ? { seq: first.seq, vMin: first.vMin, epochS: first.epochS ?? null } : null,
        fixes, prevEnd, nextStart, undefined, { ...board.park, cal: tripCalAt(board.cal, found.endedAt, deviceZeroed) });
      next.story = st;
      inProgress = st.end.inProgress;
      // The caption's temperature: the drive's newest logged one that is a measurement (else unknown: the wider band).
      const lastValid = [...inTrip].reverse().find((p) => board.tempValidAt(p.epoch_s, p.temp_c));
      next.tempNow = lastValid?.temp_c ?? null;
      routePermission().then(setPerm).catch(() => setPerm(null));

      // ⚠️ LOOK PAST THE END OF THE DRIVE, because the end of the drive is the
      // thing in doubt. A trip is derived from the log, so when the link drops
      // mid-drive the derived end is just where the data stopped - it reads as
      // an arrival. The reconnect that proves otherwise lands after that
      // apparent end, so a window clipped to the trip would never see it.
      const events = await DB.listLinkEvents(deviceId, windows.links[0], windows.links[1]);
      next.gaps = pairLinkGaps(events).filter((g) => gapOverlaps(g, found.startedAt, found.endedAt + 60));
    }
    next.vehicleName = summaryForBoard(fleet, deviceId)?.vehicle.name ?? deviceId;
    // ⚠️ NO RAW TEMPERATURE ON A START ROW (B4.2 review round 5): a stuck sensor (733a #85 on) printed
    // "20 °C" as a measurement. Until the marks are read, and if they cannot be, the row prints '—'. Cleared
    // before the view is replaced, so no start row is ever shown with another load's words.
    if (found) setCrankTemps(new Map());
    // Every read is in: the whole view at once.
    setView(next);
    if (found) void markTemps(deviceId, next.cranks, board.annotations);
    return { deviceId, key: driveKey(boardKey, windowKey), windows, inProgress };
    // fleetKey is the dependency by design: see the comment where it is made.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, fleetKey, markTemps]);

  // ⚠️ ON EVERY FLEET REPUBLISH, RELOADED WHEN ANYTHING THE DRIVE WAS COMPUTED FROM HAS CHANGED (ship-gate review of
  // PR #108: keyed on the newest sample alone, an annotation or a calibration edit with no new sample left the old
  // verdict on screen). A new drive or fleetKey, and a drive still in progress, load as before. Otherwise the key the
  // last load stamped is taken again (aggregate stamps and the board's cranks, calibration and annotations; no log
  // read, no drive derived) and any difference reloads. One at a time, so a check never compares against a load
  // that is still running.
  const lastLoad = useRef<(DriveLoad & { load: typeof load }) | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    queue.current = queue.current.then(async () => {
      if (!mounted.current) return;
      const last = lastLoad.current;
      if (last && last.load === load && !last.inProgress && last.key != null
          && (await driveInputsKey(last.deviceId, last.windows)) === last.key) {
        // Nothing it read has changed. The location permission is the phone's setting, not stored data: it is
        // asked again, as every refresh did before.
        routePermission().then(setPerm).catch(() => setPerm(null));
        return;
      }
      lastLoad.current = null;   // a load that throws keeps nothing: the next republish loads again
      const done = await load();
      lastLoad.current = done ? { ...done, load } : null;
    }).catch(() => { /* already cleared */ });
  }, [load, fleet]);

  // Until a load of THIS drive has finished there is nothing it can say - not that the drive is missing, not a
  // section without the data it reads (DriveView). A reload keeps the last view, so this shows on the first only.
  if (!view || view.id !== driveId) {
    return (
      <Screen>
        <ScrollView contentContainerStyle={{ padding: space.lg }}>
          <Card><Body dim>Loading drive…</Body></Card>
        </ScrollView>
      </Screen>
    );
  }
  const { trip, points, cranks, route, story, bands, cal, tempNow, chgTempC, gaps, vehicleName } = view;
  if (!trip) {
    return (
      <Screen>
        <ScrollView contentContainerStyle={{ padding: space.lg }}>
          <Card><Body dim>This drive is no longer in the recorded history.</Body></Card>
        </ScrollView>
      </Screen>
    );
  }

  // Where the drive started and where the car was left, from the story: the
  // fix at the crank (else the car's last parked spot) and the fix at the stop.
  const startPins = [
    ...(story?.start.place ? [{
      lat: story.start.place.lat, lng: story.start.place.lng, kind: 'start' as const,
      label: `Start · ${clockLabel(story.start.epochS)}`,
    }] : []),
    ...(story?.end.place ? [{
      lat: story.end.place.lat, lng: story.end.place.lng, kind: 'end' as const,
      label: `Parked · ${clockLabel(story.end.epochS)}`,
    }] : []),
  ];
  const metres = routeDistanceM(route);
  // 100 m covers GPS wander on a stationary vehicle without swallowing a real
  // trip round the block.
  const wentNowhere = route.length >= 2 && metres < 100;
  // This drive's zero (appB:APP-CURRENT): the calibration it was banded with (tripBands.calApplied) - zeroed
  // only when the zero took effect before the drive AND the devices row calls the board zeroed. A board not
  // in the fleet, or a drive not banded yet, is unknown, which reads as unzeroed.
  const caveatCal: OffsetCal = cal ?? { deviceId: trip.deviceId, zeroed: false };
  const zeroed = caveatCal.zeroed === true;
  const tripOwner = summaryForBoard(fleet, trip.deviceId);
  const ratedAh = boardsOf(tripOwner).find((b) => b.deviceId === trip.deviceId)?.ratedAh ?? tripOwner?.battery?.rated_ah ?? null;
  // B3.4 acceptance: the caption gets the device, its shunt and a VALID board temperature; a drive measured
  // after the zero gets the drift caveat instead.
  const caveat = currentCaveat(zeroed, { cal: caveatCal, tempC: tempNow, ratedAh }) ?? zeroDriftCaveat(caveatCal, tempNow);
  const distanceLabel = metres >= 1609
    ? `${(metres / 1609.34).toFixed(1)} mi`
    : `${Math.round(metres * 3.28084)} ft`;

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: 60 }}>
        {/* ---------------- the board's own data runs out ---------------- *
         * ⚠️ ONLY WHEN THE BOARD'S READINGS STOP WITH THE ENGINE RUNNING. This
         * used to fire on any phone disconnect during the drive - but the board
         * keeps recording, and once those rows sync the drive is complete
         * (domain/tripStory.ts). FIRST ON THE SCREEN when it does fire, above
         * the totals it undermines. */}
        {story && story.end.inProgress ? (
          <Card>
            <Heading>Drive in progress</Heading>
            <Caption style={{ marginTop: 4 }}>The engine is still running; this page fills in as the board records.</Caption>
          </Card>
        ) : story && !story.end.confirmed ? (
          <Card style={{ borderColor: t.watch + '55', borderWidth: 1 }}>
            <Heading>The rest of this drive is not here yet</Heading>
            <Caption style={{ marginTop: 4 }}>
              The board's readings stop at {clockLabel(trip.endedAt)} with the engine still running. Either
              the rest has not been downloaded yet - it appears once a phone next connects - or the board
              stopped recording there (a restart). Until then the totals and the end are partial.
            </Caption>
          </Card>
        ) : null}

        <Card>
          <Heading>{whenLabel(trip.startedAt, today)}</Heading>
          <Caption>{vehicleName} · {humanDuration(trip.durationS)}</Caption>
          <Divider />
          <Row style={{ justifyContent: 'space-between' }}>
            <Stat label="Net charge" value={`${trip.netAh >= 0 ? '+' : ''}${fmtChargeAh(trip.netAh, zeroed)}`} unit="Ah"
              color={!bands || bands.netVerdict === 'unknown' || bands.currentExcludedBy.length > 0 ? t.textDim : bands.netVerdict === 'in' ? t.good : t.bad}
              hint={bands ? bandText(bands.net, 'Ah') : undefined} />
            <Stat label="Put in" value={fmtChargeAh(trip.chargeAs / 3600, zeroed)} unit="Ah"
              hint={bands ? bandText(bands.charge, 'Ah') : undefined} />
            <Stat label="Taken out" value={fmtChargeAh(Math.abs(trip.dischargeAs) / 3600, zeroed)} unit="Ah"
              hint={bands ? bandText(bands.discharge, 'Ah') : undefined} />
          </Row>
          {/* D20: a drive inside a window excluded for current (the 10-18 ground test) is from another setup. */}
          {bands && bands.currentExcludedBy.length ? (
            <Caption style={{ color: t.watch }}>{`This drive falls in a window excluded for current (${bands.currentExcludedBy.map((k) => k.toLowerCase().replace(/_/g, ' ')).join(', ')}): its amps and amp-hours come from a different measurement setup and are not comparable with other drives.`}</Caption>
          ) : null}
          {/* SOC-8: a refused row's current is left out of every amp-hour, and the drive says how many. */}
          {trip.flaggedSamples > 0 ? (
            <Caption>{`${trip.flaggedSamples} implausible reading${trip.flaggedSamples === 1 ? '' : 's'} excluded: the current guard refused ${trip.flaggedSamples === 1 ? 'it' : 'them'}, so ${trip.flaggedSamples === 1 ? 'its' : 'their'} current is not in these figures.`}</Caption>
          ) : null}
          {/* ⚠️ THE CAVEAT COMES FIRST, BEFORE THE VERDICT IT QUALIFIES. An
              unzeroed channel can be out by 200 mA either way, which over an
              hour is 0.2 Ah - enough to flip a small net charge's sign. */}
          {caveat ? <Caption style={{ color: t.watch }}>{caveat}</Caption> : null}
          <Caption>
            {/* ⚠️ A NET WHOSE BAND SPANS ZERO HAS NO DIRECTION (tripBands.netVerdict): no verdict is read off it. */}
            {/* ⚠️ NO BAND, NO DIRECTION (review round 3): the bare sign of the net is never the verdict. */}
            {!bands
              ? 'No direction is read off this drive until its band is worked out.'
              : bands.netVerdict === 'unknown'
              ? `The net is within its band (${bandText(bands.net, 'Ah')}) of zero, so this drive cannot say whether the alternator put back more than it used.`
              // ⚠️ NO DIRECTION FROM ANOTHER MEASUREMENT SETUP (B4.2 review round 2): a drive inside a window excluded
              // for current (the 10-18 ground test) gets no in/out verdict, only the "not comparable" caption above.
              : bands.currentExcludedBy.length
                ? 'No direction is read off this drive: its current was measured under a different setup.'
                : bands.netVerdict === 'in'
                ? 'The alternator replaced more than the drive used, which is what a healthy charging system does.'
                : 'The drive took out more than the alternator put back. Short trips do this; a long one that does is worth watching.'}
          </Caption>
          {story?.end.confirmed && gaps.length ? (
            <Caption style={{ marginTop: 4 }}>
              The phone lost contact at {clockLabel(gaps[0].downAt)}; the board kept recording on its own, so
              this drive is complete.
            </Caption>
          ) : null}
        </Card>

        {/* ---------------- started ---------------- */}
        {story ? (
          <Card>
            <SectionHeader title="Started" />
            {/* One-word labels against values that can run long: the label keeps its width, the value wraps
                (KeyValue fixedKey - "Start" broke as "Star / t"). */}
            <KeyValue fixedKey k="When" v={whenLabel(story.start.epochS, today)} />
            {/* A partly recorded start's lowest voltage is not its dip (sohEstimation.partlyRecorded). */}
            <KeyValue fixedKey k="Start" v={story.start.crank
              ? (cranks.some((c) => c.seq === story.start.crank!.seq && partlyRecorded(c))
                ? `${crankRef(story.start.crank)}, partly recorded - no dip measured`
                : `${crankRef(story.start.crank)}, dipped to ${story.start.crank.vMin.toFixed(2)} V`)
              : 'no crank recorded'} />
            <Caption>
              {story.start.placeSource === 'at-start'
                ? 'Pinned on the map from the phone\'s location as the engine started.'
                : story.start.placeSource === 'parked-before'
                  ? 'Pinned where the car was last left, at ' + clockLabel(story.start.place!.epoch_s) + ' - the phone had no location at the start itself.'
                  : 'No location for the start: the phone was not recording then.'}
            </Caption>
          </Card>
        ) : null}

        <Card>
          <SectionHeader title="Current through the drive" />
          <CurrentTrace points={points} t0={trip.startedAt} t1={trip.endedAt} />
          <Caption>
            {points.length} readings. Green is charge going in, red is current being drawn.
          </Caption>
          <Divider />
          <RouteMap points={route} starts={startPins} />
          {perm && perm !== 'always' ? (
            <Pressable onPress={() => { void Linking.openSettings(); }} accessibilityRole="button"
              accessibilityLabel="Open Settings to allow location Always">
              <Caption style={{ color: t.watch }}>
                {perm === 'while-using'
                  ? 'Location is set to "While Using", so the route stops whenever the phone is locked. Allow "Always" for BatteryBuddy in Settings to record whole drives - tap here.'
                  : 'Location is off for BatteryBuddy, so no route can be recorded. Allow it in Settings - tap here.'}
              </Caption>
            </Pressable>
          ) : null}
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

        {/* ---------------- ended, and how it rested ---------------- */}
        {story ? (
          <Card>
            <SectionHeader title={story.end.confirmed ? 'Ended' : 'Last reading'} />
            <KeyValue k={story.end.confirmed ? 'Engine off' : 'Readings stop'} v={whenLabel(story.end.epochS, today)} />
            <Caption>
              {story.end.place
                ? 'Where the car was left is pinned on the map.'
                : 'No location for the end: the phone was not recording then.'}
            </Caption>
            {story.rest ? (
              <>
                <Divider />
                {/* Plan B4.2 (SOC-8): terminal voltages, not resting ones - neither is a charge figure. */}
                <KeyValue k="At the stop: terminal voltage (not rested)" v={`${story.rest.voltsAtStop.toFixed(2)} V`} />
                <KeyValue k={`${story.rest.laterAfterMin} min later: terminal voltage (not rested)`} v={`${story.rest.voltsLater.toFixed(2)} V`} />
                <Caption>
                  The terminal voltage after the drive, from the board's own readings. Neither is a resting
                  voltage: the battery keeps settling for many hours after the engine stops (on this kind of
                  battery it still reads high at 12 h), so neither is a measurement of charge. The resting
                  voltage page shows the readings that are.
                </Caption>
                {/* B3.4 (D31): the parked draw comes from the board's park accumulator
                    through parkedDraw, or is "not measured" - never the log's
                    0.1 A median, which printed Math.abs of an unzeroed offset. */}
                <Caption style={{ marginTop: 4 }}>{story.rest.parked.text}</Caption>
              </>
            ) : story.end.confirmed ? (
              <Caption>The board has not logged the rest after this drive yet.</Caption>
            ) : null}
          </Card>
        ) : null}

        <Card>
          <SectionHeader title="Electrical" />
          <KeyValue k="Alternator, average" v={trip.meanChargingVolts != null ? `${trip.meanChargingVolts.toFixed(2)} V` : '—'} />
          <KeyValue k="Highest" v={`${trip.maxVolts.toFixed(2)} V`} />
          <KeyValue k="Lowest" v={`${trip.minVolts.toFixed(2)} V`} />
          <KeyValue k="Peak charge current" v={`${trip.peakChargeA.toFixed(0)} A${bands?.peakCharge ? ` ${bandText(bands.peakCharge, 'A')}` : ''}`} />
          {/* B4.4 hand-off: the mean current is judged with its offset band, as alternator_low judges it - an
              inconclusive current no longer clears the drive. No bands (none computed): today's point rule. */}
          {tripAlternatorLow({ ...trip, meanChargingTempC: chgTempC, meanChargingOffsetA: bands?.chargingOffsetA ?? null }) ? (
            <Caption style={{ color: t.watch }}>
              The alternator averaged below {tripAlternatorWatchV(chgTempC).toFixed(2)} V
              {chgTempC != null && chgTempC > 25 ? ` (the floor for ${chgTempC.toFixed(0)} °C)` : ''}
              {' '}{altCurrentClause(trip.meanChargingAmps, bands?.chargingOffsetA ?? null)} That is low for a running engine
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
        ) : cranks.map((c) => {
          // A partly recorded start (sohEstimation.partlyRecorded): listed, but its lowest voltage and current are
          // not the start's, so neither is printed as its dip or draw; and its length is how long the monitor
          // recorded, not how long the start took (the crank screen's "Total recorded").
          const partial = partlyRecorded(c);
          return (
          <Pressable key={c.seq} onPress={() => router.push(`/crank/${trip.deviceId}:${c.seq}`)}
            accessibilityRole="button"
            accessibilityLabel={partial ? `Start ${crankName(c)}, partly recorded` : `Start ${crankName(c)}, dipped to ${c.vMin.toFixed(2)} volts`}>
            <Card>
              <Row style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
                <Body>{c.epochS ? whenLabel(c.epochS, today) : `Crank ${crankName(c)}`}</Body>
                {partial ? <Row gap={6}><Pill label="Partly recorded" color={t.watch} /><Caption>›</Caption></Row> : <Caption>›</Caption>}
              </Row>
              <Row style={{ justifyContent: 'space-between' }}>
                <Caption>{partial ? 'dip —' : `dip ${c.vMin.toFixed(2)} V`}</Caption>
                <Caption>{partial ? '— A' : `${c.iPeak.toFixed(0)} A`}</Caption>
                <Caption>{c.durationMs}{partial ? ' ms recorded' : ' ms'}</Caption>
                <Caption>{crankTemps.get(`${trip.deviceId}:${c.seq}`) ?? '—'}</Caption>
              </Row>
              {partial ? <Caption style={{ marginTop: 4, color: t.watch }}>{PARTLY_RECORDED_TEXT}</Caption> : null}
            </Card>
          </Pressable>
          );
        })}
      </ScrollView>
    </Screen>
  );
}
