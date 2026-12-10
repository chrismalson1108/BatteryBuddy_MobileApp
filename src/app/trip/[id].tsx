import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PixelRatio, ScrollView, View, Pressable, useWindowDimensions } from 'react-native';
import { useLocalSearchParams, useNavigation } from 'expo-router';
import { useRouter } from '../../ui/nav';
import Svg, { Path, Rect, Line, Text as SvgText } from 'react-native-svg';

import { attributedLocations } from '../../lib/routeHolds';
import * as DB from '../../db';
import { useApp } from '../../state/store';
import { boardsOf, summaryForBoard } from '../../state/fleetSort';
import { deriveTrips, MAX_GAP_S, meanValidChargingTempC, type Trip, type LogPoint } from '../../domain/trips';
import type { CrankEvent } from '../../device/contract';
import { humanDuration, whenLabel } from '../(tabs)/trips';
import { joinRoute, routeDistanceM, type RoutePoint } from '../../domain/route';
import { pairLinkGaps, gapOverlaps, type LinkGap } from '../../domain/link';
import { signSegments, signPathData, currentTicks } from '../../domain/trace';
import { mapsAvailable, RouteMap } from '../../ui/RouteMap';
import { currentCaveat, fmtChargeAh, zeroDriftCaveat } from '../../domain/currentCaveat';
import { bandText, tripBands, type TripBands } from '../../domain/tripBands';
import { tripBoardContext } from '../../lib/tripParkData';
import { driveBoardKey, driveInputsKey, driveKey, driveWindowKey, type DriveWindows } from '../../lib/boardInputs';
import { markFrozenTemps } from '../../lib/tempHealth';
import { crankTempText } from '../../domain/history';
import type { DqAnnotation } from '../../domain/dataQuality';
import type { OffsetCal } from '../../domain/bands';
import { tripStory, END_FIX_AFTER_S, PARKED_MAX_AGE_S, type TripStory } from '../../domain/tripStory';
import { driveEndWords, LIVE_ENGINE_S, rowsAfter, type DriveEnd } from '../../domain/driveEnd';
import { driveEndsFor } from '../../lib/driveEndData';
import { driveMotion, driveMotionWords, LINK_LOOKBACK_S, type DriveMotion } from '../../domain/driveMotion';
import { enablePermission, readPermission, type Access } from '../../lib/permissions';
import { ALTERNATOR_LOW_NOT_CHARGING_A, tripAlternatorLow, tripAlternatorWatchV } from '../../domain/alerts';
import { useLocalDay, useOnResume } from '../../lib/clock';
import { Body, Caption, Card, Columns, Divider, KeyValue, MoreText, Pill, Row, Screen, SectionHeader, SectionRow, Stat, Title } from '../../ui/components';
import { contentStyle, useLayout } from '../../ui/layout';
import { MeasuredWidth } from '../../ui/measure';
import { chartFontScale, tickTextW } from '../../ui/charts';
import { ChartLegend } from '../../ui/ChartFrame';
import { driveExcludedText, driveNetColor, driveNetVerdict, driveSummaryWords } from '../../ui/driveVerdict';
import { statFigureWidth } from '../../ui/drive/summaryStats';
import { space, textOn, useTheme } from '../../ui/theme';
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
 * What the Route row says about the phone's location setting, and what a tap on it does (E41: enablePermission - the
 * prompt when iOS has not asked, Settings when it has and the answer was no, "Always" after "While Using"). null when
 * the setting lets a whole drive record, or before it has been read.
 */
export function routeLocationWords(perm: Access | null): { summary: string; caption: string; a11y: string } | null {
  switch (perm) {
    case null:
    case 'always':
    case 'granted':
      return null;
    case 'while-using':
      return {
        summary: 'Location is set to "While Using"',
        caption: 'Location is set to "While Using", so the route stops whenever the phone is locked. Allow "Always" for BatteryBuddy to record whole drives - tap here.',
        a11y: 'Allow location Always',
      };
    case 'undetermined':
      return {
        summary: 'Location not allowed yet',
        caption: 'BatteryBuddy has not asked for location on this phone yet, so no route can be recorded. Tap here to allow it.',
        a11y: 'Allow location for drive routes',
      };
    case 'unavailable':
      return {
        summary: 'Location Services is off',
        caption: 'Location Services is off for the whole phone, so no route can be recorded. Turn it on in Settings › Privacy & Security › Location Services - tap here.',
        a11y: 'Open Settings to turn on Location Services',
      };
    case 'unknown':
      return {
        summary: 'Location setting not read',
        caption: 'The phone did not say whether BatteryBuddy may use location, so a route may not be recorded. Check it in Settings - tap here.',
        a11y: 'Open Settings to check location',
      };
    default:
      return {
        summary: 'Location is off for BatteryBuddy',
        caption: 'Location is off for BatteryBuddy, so no route can be recorded. Allow it in Settings - tap here.',
        a11y: 'Open Settings to allow location',
      };
  }
}

/**
 * The route's length as the map's caption has always given it (miles from a mile up, else feet), as a figure and its
 * unit for the summary's Distance tile (E37). The caption's "about 2.5 mi" is built from the same parts, so the tile
 * and the caption cannot disagree.
 */
function distanceParts(metres: number): { value: string; unit: string } {
  return metres >= 1609
    ? { value: (metres / 1609.34).toFixed(1), unit: 'mi' }
    : { value: String(Math.round(metres * 3.28084)), unit: 'ft' };
}

/** humanDuration's words as the Duration tile's figure and unit: "7" min, "45" s, "5 h 43" min (E37). */
function durationParts(s: number): { value: string; unit: string } {
  const text = humanDuration(s);
  const cut = text.lastIndexOf(' ');
  return { value: text.slice(0, cut), unit: text.slice(cut + 1) };
}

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
  /** E47: how the drive ended (domain/driveEnd.ts) - every word on this screen about its end follows it. */
  end: DriveEnd | null;
  // Plan B4.2 (TEM-5, SOC-8): the board's calibration and each figure's band.
  bands: TripBands | null;
  cal: OffsetCal | null;
  tempNow: number | null;
  chgTempC: number | null;
  gaps: LinkGap[];
  vehicleName: string;
  /**
   * E48: the only route in the drive's window was a phone's that was in another car, refused (routeAttribution
   * 'another-car'): the map says there is no route, never draws that one, and never says no phone recorded one.
   */
  routeRefused: boolean;
  /**
   * E60: the drive's proven idles (domain/driveMotion.ts), from the same fixes and link events the Drives list gives
   * it; null when there are none. Shown only once the drive's end is settled.
   */
  motion: DriveMotion | null;
}

const emptyView = (id: string): DriveView => ({
  id, trip: null, points: [], cranks: [], route: [], story: null, end: null, bands: null, cal: null,
  tempNow: null, chgTempC: null, gaps: [], vehicleName: '', routeRefused: false, motion: null,
});

/** What the map and the Route row say when the drive's only route was another car's (E48). */
const ROUTE_REFUSED_TEXT = 'No route recorded for this drive';
const ROUTE_REFUSED_CAPTION = `${ROUTE_REFUSED_TEXT}. A phone's route from this time was another car's, so it is not shown here.`;

/** What a load of the drive read, as the reload check needs it (lib/boardInputs.ts). */
interface DriveLoad {
  deviceId: string;
  /** The inputs key, stamped before the load read them; null = unreadable, so the next republish reloads. */
  key: string | null;
  /** The windows the fixes and link events were read over; null when the drive was not found. */
  windows: DriveWindows | null;
  /** The drive's end can change without its stored inputs changing (driveEnd): it reloads on every republish. */
  inProgress: boolean;
}

/**
 * The route, rendered again only when its fixes or pins change (E37). The drive screen now renders again whenever a
 * drop-down opens or closes, and every render of the map rebuilt each run's coordinates - 867 runs over 14,403 fixes
 * on 1c8f5733cfae's 5 h 43 min drive (PR #108). The view's route and the memoized pins are the same objects between
 * loads, so a toggle leaves the map alone. What is drawn is RouteMap's own, unchanged.
 */
const DriveMap = React.memo(RouteMap);

/**
 * Where the drive started and where the car was left (the story's fixes), as the map's pins. E47: the end pin says
 * "Parked" only when the drive ended (driveEnd); otherwise it is the last reading, not where the car was left.
 */
function pinsOf(story: TripStory | null, end: DriveEnd | null) {
  return [
    ...(story?.start.place ? [{
      lat: story.start.place.lat, lng: story.start.place.lng, kind: 'start' as const,
      label: `Start · ${clockLabel(story.start.epochS)}`,
    }] : []),
    ...(story?.end.place ? [{
      lat: story.end.place.lat, lng: story.end.place.lng, kind: 'end' as const,
      label: end ? driveEndWords(end).pinLabel(clockLabel(story.end.epochS)) : `Last reading · ${clockLabel(story.end.epochS)}`,
    }] : []),
  ];
}

// Only while open, and only again when its points or its size change: a drop-down elsewhere opening does not redraw it.
// E46 A.8.6: drawn at its container's measured width (it was a fixed 340 x 130 viewBox scaled to fit, so the iPad
// enlarged a phone drawing), L.chart.driveTrace tall, its axis text at L.chart.tickFont; the gutter follows the text.
const CurrentTrace = React.memo(function CurrentTrace({ points, t0, t1, width, height, tickFont }: {
  points: LogPoint[]; t0: number; t1: number; width: number; height: number; tickFont: number;
}) {
  const t = useTheme();
  const { fontScale } = useWindowDimensions();
  // ⚠️ A LEFT GUTTER, BECAUSE THE PLOT HAD NO AXIS AT ALL. It drew a bare zero
  // rule and put the extremes in a caption underneath, so nothing on the chart
  // said what any height meant - you could see the shape of a drive and not
  // read a single value off it.
  const W = Math.max(80, Math.floor(width)), H = height, PAD = 4;
  const fs = tickFont * chartFontScale(fontScale);
  if (points.length < 2) return null;

  const amps = points.map((p) => p.amps).filter(Number.isFinite);
  const lo = Math.min(0, ...amps), hi = Math.max(0, ...amps);
  const span = (hi - lo) || 1;
  const span_t = (t1 - t0) || 1;
  // The gutter holds the widest tick label and the unit beside it, at the font drawn (34 at today's 9 pt).
  const tickLabels = currentTicks(amps).map((v) => v.toFixed(0));
  const GUTTER = Math.max(34, Math.ceil(Math.max(...tickLabels.map((l) => tickTextW(l, fs)), 0) + tickTextW('A', fs) + 12));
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
      <Svg width={W} height={H}>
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
              x={GUTTER - 5} y={k.yy + 0.35 * fs} fontSize={fs}
              fill={t.textDim} textAnchor="end"
            >{`${k.v.toFixed(0)}`}</SvgText>
          </React.Fragment>
        ))}
        {paths.drawing ? <Path d={paths.drawing} stroke={t.bad} strokeWidth={1.8} fill="none" /> : null}
        {paths.charging ? <Path d={paths.charging} stroke={t.good} strokeWidth={1.8} fill="none" /> : null}
        <SvgText x={2} y={Math.ceil(fs) + 2} fontSize={fs} fill={t.textDim}>A</SvgText>
      </Svg>
      <Row style={{ justifyContent: 'space-between' }}>
        <Caption style={{ color: textOn(t, t.good) }}>▲ charging  {hi.toFixed(0)} A</Caption>
        <Caption style={{ color: textOn(t, t.bad) }}>▼ drawing  {lo.toFixed(0)} A</Caption>
      </Row>
    </View>
  );
});

/**
 * One drive.
 *
 * E37 (Chris, 2026-11-11: "update this trip screen, you know, like we have been with the rest of the stuff. The map
 * should, you know, be just as detailed as it was, you know, before, but improve this screen"), revised on his second
 * look the same day: "Do just a clean summary up top, the map, and then below that you could have, you know, the
 * grimy information ... either hidden or whatever you think is best ... We should be following good UI, UX laws."
 *
 * Three tiers, top to bottom:
 *   1. the summary: when, which car, three plain facts (Distance, Duration, Starts) and one battery line in words
 *      (ui/driveVerdict.ts), plus the alternator caution when it fires - no amp-hour figure, so none without its band;
 *   2. the map, every fix of it, with a one-line legend;
 *   3. Details: every other line the screen has ever shown, under closed drop-downs - Charge in and out (the figures,
 *      their bands, the verdict's sentence, the calibration caveat, an excluded window's refusal), Started, Current
 *      through the drive, Route, Ended, Electrical and the starts.
 * Nothing was removed: with every drop-down open the screen shows every string it showed before, bar the header line
 * "car · duration", whose two facts are now the subtitle and the Duration tile.
 */
export default function TripScreen() {
  const t = useTheme();
  // E46: the layout from the measured root; the summary-beside-map row, the map height and the trace width follow it.
  const L = useLayout();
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
  const [perm, setPerm] = useState<Access | null>(null);
  // E41: back from iOS Settings (or a prompt), the Route row says the setting as it is now.
  useOnResume(useCallback(() => { readPermission('location').then(setPerm).catch(() => {}); }, []));
  // E37: every drop-down starts closed, as on the car screen (E13) and the Trips tab (E30). A closed section renders
  // nothing under its row, so the trace and the start rows are not built until someone asks for them. The open set
  // is this screen's own state, so a reload (DriveView) keeps what the reader opened.
  const [openSections, setOpenSections] = useState<ReadonlySet<string>>(() => new Set());
  const isOpen = (key: string) => openSections.has(key);
  const toggleSection = (key: string) => setOpenSections((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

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
    // The board's park reads, calibration, annotations and temperature verdicts (B3.4 hand-off): every amp figure
    // carries its band. E52: no parked draw is shown; the park reads go to driveEnd only.
    const boardOwner = summaryForBoard(fleet, deviceId);
    const ratedAh = boardsOf(boardOwner).find((b) => b.deviceId === deviceId)?.ratedAh ?? boardOwner?.battery?.rated_ah ?? null;
    // This phone's devices.zeroed goes into the board's calibration, where zeroState weighs it against the snapshots
    // (OPEN_WORK E38) - never as a veto on its own: a phone that never connected holds NULL.
    const deviceZeroed = boardsOf(boardOwner).find((b) => b.deviceId === deviceId)?.zeroed ?? null;
    const board = await tripBoardContext(deviceId, ratedAh, log.map((r) => ({ epoch_s: r.epoch_s, temp_c: r.temp_c, volts: r.volts })), deviceZeroed);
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
      try { b = tripBands(found, inTrip, board.cal, { tempValidAt: board.tempValidAt, annotations: board.annotations }); } catch { b = null; }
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
      // The link-event window runs past the drive's end on purpose (see its read below), and from LINK_LOOKBACK_S
      // before its start for the idles (E60: the link's last 'up' before the drive).
      windows = { fixes: [Math.floor(from), Math.floor(to)], links: [found.startedAt - LINK_LOOKBACK_S, found.endedAt + 6 * 3600] };
      windowKey = await driveWindowKey(deviceId, windows);   // before the two reads, as boardKey
      // E45: only the fixes that are this car's - a phone that left the parked spot in another car is not this drive's
      // start or end (lib/routeHolds attributedLocations; the board's own log decides).
      const att = await attributedLocations(deviceId, windows.fixes[0], windows.fixes[1], { log });
      const fixes = att.fixes;
      // The route is matched to the log by TIME, not by index - the two streams
      // run at different rates (see domain/route.ts).
      const lo = found.startedAt - 120, hi = found.endedAt + 120;
      next.route = joinRoute(fixes.filter((f) => f.epoch_s >= lo && f.epoch_s <= hi), inTrip);
      // E48: another car's route was here and is not shown - say there is no route, not that no phone recorded one.
      next.routeRefused = next.route.length < 2 && att.excluded.some((x) => x.why === 'another-car' && x.toS >= lo && x.fromS <= hi);
      const first = tripCranks.find((c) => c.seq === found.startCrankSeq) ?? null;
      const st = tripStory(found, log, first ? { seq: first.seq, vMin: first.vMin, epochS: first.epochS ?? null } : null,
        fixes, prevEnd, nextStart);
      next.story = st;
      // E47: the drive's end from the evidence (domain/driveEnd.ts): the board's next row, a phone hearing the
      // engine stop, the park accumulator, the links, this phone's live frames and when it last checked for data.
      // The fixes only add a reason; they never decide it.
      const nowS = Math.floor(Date.now() / 1000);
      const checked = useApp.getState().cloudSyncedAt;
      // The Drives list's own loader (lib/driveEndData.ts), so the two never disagree about the state.
      next.end = (await driveEndsFor(deviceId, [found], { [found.id]: rowsAfter(log, found.endedAt) }, {
        nowS, checkedAtS: checked != null ? Math.floor(checked / 1000) : null, parkReads: board.park.reads,
        fixesBy: { [found.id]: fixes },
      }))[found.id];
      // In progress, or within the window where this phone hearing the engine would make it so (driveEnd: MAX_GAP_S
      // after the last reading, heard within LIVE_ENGINE_S): the end then follows this phone's live frames and its last
      // check for data, which the inputs key does not cover, so it reloads on every republish. Past that, only stored
      // rows can change it, and the key covers those (the log, the link and engine events).
      inProgress = next.end.state === 'in-progress' || nowS - found.endedAt <= MAX_GAP_S + LIVE_ENGINE_S;
      // The caption's temperature: the drive's newest logged one that is a measurement (else unknown: the wider band).
      const lastValid = [...inTrip].reverse().find((p) => board.tempValidAt(p.epoch_s, p.temp_c));
      next.tempNow = lastValid?.temp_c ?? null;
      readPermission('location').then(setPerm).catch(() => setPerm(null));

      // ⚠️ LOOK PAST THE END OF THE DRIVE, because the end of the drive is the
      // thing in doubt. A trip is derived from the log, so when the link drops
      // mid-drive the derived end is just where the data stopped - it reads as
      // an arrival. The reconnect that proves otherwise lands after that
      // apparent end, so a window clipped to the trip would never see it.
      const events = await DB.listLinkEvents(deviceId, windows.links[0], windows.links[1]);
      // The gaps from a minute before the start, as they always were: the longer window is for the idles only.
      next.gaps = pairLinkGaps(events.filter((e) => e.epoch_s >= found.startedAt - 60))
        .filter((g) => gapOverlaps(g, found.startedAt, found.endedAt + 60));
      // E60: the time it stood still with the engine running, proven by the fixes and the held link; never the end.
      next.motion = driveMotion(found, fixes, events);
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
        readPermission('location').then(setPerm).catch(() => setPerm(null));
        return;
      }
      lastLoad.current = null;   // a load that throws keeps nothing: the next republish loads again
      const done = await load();
      lastLoad.current = done ? { ...done, load } : null;
    }).catch(() => { /* already cleared */ });
  }, [load, fleet]);

  // Worked out once per load, not on every render (E37): a drop-down opening renders the screen again, and the
  // largest drive's route is 14,403 fixes. The pins keep their identity between loads, so the map is not redrawn.
  const startPins = useMemo(() => pinsOf(view?.story ?? null, view?.end ?? null), [view]);
  const metres = useMemo(() => routeDistanceM(view?.route ?? []), [view]);
  const locWords = routeLocationWords(perm);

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
  const { trip, points, cranks, route, story, end, bands, cal, tempNow, chgTempC, gaps, vehicleName, routeRefused, motion } = view;
  if (!trip) {
    return (
      <Screen>
        <ScrollView contentContainerStyle={{ padding: space.lg }}>
          <Card><Body dim>This drive is no longer in the recorded history.</Body></Card>
        </ScrollView>
      </Screen>
    );
  }

  // Where the drive started and where the car was left, from the story: the fix at the crank (else the car's last
  // parked spot) and the fix at the stop - startPins (pinsOf), with the route's length (metres), above.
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
  const distance = distanceParts(metres);
  const distanceLabel = `${distance.value} ${distance.unit}`;
  // E46 QA defect 3: in the wrapping row each Stat's basis is the width its figure row needs (ui/drive/summaryStats),
  // so at the largest text size the row wraps before a number is squeezed to nothing ("Distance about mi"). Beside
  // the map the Stats already stack, one per row, and take no basis. Not a hook: the font scale is read, not watched;
  // a text-size change re-renders the screen through its window dimensions. The cell is a row, so Stat's own flex: 1
  // still runs along the width, as it did when the Stats sat directly in the row.
  const statFontScale = PixelRatio.getFontScale();
  const statCell = (key: string, figure: { prefix?: string; value: string; unit?: string }, node: React.ReactElement) => {
    // One tree at every width (the testIDs resolve at every size): beside the map the cell is a full-width row.
    if (side) return <View key={key} testID={`trip-summary-stat-${key}`} style={{ flexDirection: 'row', alignSelf: 'stretch' }}>{node}</View>;
    const w = statFigureWidth(figure, statFontScale);
    return <View key={key} testID={`trip-summary-stat-${key}`} style={{ flexDirection: 'row', flexGrow: 1, flexBasis: w, maxWidth: '100%' }}>{node}</View>;
  };
  // E47: the end's words - none on an ended drive; "so far", "at least" and "last reading" on an open one.
  const endWords = end ? driveEndWords(end) : null;
  const ended = end?.state === 'ended';
  // E60 (Chris, 2026-12-09: "Why are these trips saying so long"): on a drive whose end is settled, the time it moved,
  // with its proven idling beside it - never on one still open, whose engine-on time is itself "so far".
  const idle = motion && ended && !end?.provisional ? driveMotionWords(motion, humanDuration) : null;
  const duration = durationParts(idle ? idle.shownS : trip.durationS);
  const soFar = endWords?.soFar ?? '';
  // E37: the drive's direction in words and its colour, from ONE verdict (ui/driveVerdict.ts, the Trips tab's): the
  // pill on the summary and the net figure under "Charge in and out" never disagree, and both follow the printed
  // number - a net that prints 0.0 is not a gain or a loss. A drive in an excluded window says only that its charge
  // is not judged; so does the closed "Charge in and out" row, and its refusal in full is the first line inside it.
  const netVerdict = driveNetVerdict(trip, bands);
  const netColor = driveNetColor(t, netVerdict);
  const summaryWords = `${driveSummaryWords(netVerdict)}${soFar}`;
  const excluded = driveExcludedText(bands) != null;
  // The Started section's "Start" line, also its closed row's summary, so the two never disagree.
  // A partly recorded start's lowest voltage is not its dip (sohEstimation.partlyRecorded).
  const startPartial = !!story?.start.crank && cranks.some((c) => c.seq === story.start.crank!.seq && partlyRecorded(c));
  // E46 QA defect 15 (A.2.4, one word per concept): "start", never the retired "crank"; sentence case, as every other
  // closed row's summary on this screen.
  const startRef = story?.start.crank ? crankRef(story.start.crank, 'start') : '';
  const startedText = story?.start.crank
    ? (startPartial
      ? `${startRef.charAt(0).toUpperCase()}${startRef.slice(1)}, partly recorded - no dip measured`
      : `${startRef.charAt(0).toUpperCase()}${startRef.slice(1)}, dipped to ${story.start.crank.vMin.toFixed(2)} V`)
    : 'No start recorded';
  // B4.4 hand-off: the mean current is judged with its offset band, as alternator_low judges it - an inconclusive
  // current no longer clears the drive. No bands (none computed): today's point rule.
  const altLow = tripAlternatorLow({ ...trip, meanChargingTempC: chgTempC, meanChargingOffsetA: bands?.chargingOffsetA ?? null });
  const partialStarts = cranks.filter((c) => partlyRecorded(c)).length;
  // The car screen's inset for what sits inside a drop-down (vehicle/[id].tsx, vehicle-technical): a rule down the left.
  const inset = { gap: space.md, marginLeft: space.xs, paddingLeft: space.md, borderLeftWidth: 2, borderLeftColor: t.border } as const;
  // The inset's own width (marginLeft + paddingLeft + the rule), so the trace's estimate is exact inside it.
  const insetW = space.xs + space.md + 2;
  // E46 A.8.6: a route to draw - a line of two fixes or a pin - on a build that can draw maps.
  const hasRoute = mapsAvailable() && (route.length >= 2 || startPins.length > 0);
  const side = L.twoColumn && hasRoute;

  // ---------------- current through the drive ----------------
  // ⚠️ ONE ELEMENT, TWO PLACES, ONE OPEN STATE: under Started in the single column (the E37 phone order: charge,
  // started, current, route, ...) and full width below the columns at expanded (A.8.6). Its open state is the screen's
  // openSections ('current'), so crossing the breakpoint moves it without closing it.
  const currentSection = (
    <>
      <SectionRow testID="trip-current-toggle" title="Current through the drive"
        summary={`${points.length} readings`}
        open={isOpen('current')} onToggle={() => toggleSection('current')} />
      {isOpen('current') ? (
      <View testID="trip-current" style={inset}>
      <Card>
        {/* Measured: the estimate is exact for this full-width card inside its inset (A.8.6, L.innerWidth). */}
        <MeasuredWidth estimate={L.innerWidth('detail', 1, insetW)}>
          {(w) => <CurrentTrace points={points} t0={trip.startedAt} t1={trip.endedAt} width={w} height={L.chart.driveTrace} tickFont={L.chart.tickFont} />}
        </MeasuredWidth>
        <Caption>
          {points.length} readings. Green is charge going in, red is current being drawn.
        </Caption>
      </Card>
      </View>
      ) : null}
    </>
  );

  return (
    <Screen>
      <ScrollView contentContainerStyle={[contentStyle(L, 'detail'), { paddingTop: L.pad, gap: L.gap, paddingBottom: 60 }]}>
        {/* E47 (Chris, 2026-12-02: "Can you just remove the warnings period"): no card above the summary. A drive
            still going or cut short says so in its own figures - "so far", "at least", "last reading" - and its
            reason is in Details under the end's row (domain/driveEnd.ts). */}
        {/* ---------------- 1. the summary ---------------- *
         * E37, Chris 2026-11-11: "Do just a clean summary up top ... you could do miles traveled, time, etc." When,
         * which car, three plain facts and one line in words - the Trips tab's card, with the facts a drive has.
         * ⚠️ NO AMP-HOUR FIGURE HERE, SO NONE WITHOUT ITS BAND, and no sentence: the words are the verdict
         * (ui/driveVerdict.ts) and say no more than the figures under "Charge in and out" support.
         * ⚠️ NO AVERAGE SPEED. The route is the phone's, joined by time, and it often does not span the drive: on the
         * 2026-11-11 pull (37 drives) the first fix came over a minute after the start on 19 of the 34 with a route,
         * and on 1c8f5733cfae's 11-07 4:28 PM drive 36 min into 49 - "about 2.2 mi" over 49 min would print 2.7 mph.
         * Nothing here can tell a stopped car from a phone that stopped recording, so a speed would be a wrong number
         * that looks right. */}
        {/* E46 A.8.6: at expanded, the summary (5/12) beside the map (7/12) - only when there is a route to draw;
            otherwise the summary is full width and the map's caption follows it. ONE TREE at every width (an outer
            View and two children), so a resize never remounts the summary; only the map is remounted, on purpose. */}
        <View testID={side ? 'trip-top-row' : undefined}
          style={side ? { flexDirection: 'row', alignItems: 'stretch', gap: L.gap } : { flexDirection: 'column', gap: L.gap }}>
        <View style={side ? { flex: 5, minWidth: 0 } : undefined}>
        <Card testID="trip-summary" style={side ? { flex: 1 } : undefined}>
          <Title>{whenLabel(trip.startedAt, today)}</Title>
          <Body dim style={{ marginTop: 2 }}>{vehicleName}</Body>
          {/* The three Stats wrap rather than clip (Slide Over, Dynamic Type); beside the map they stack, one per row. */}
          <View testID="trip-summary-stats" style={side
            ? { flexDirection: 'column', gap: space.md, marginTop: space.lg, alignItems: 'flex-start' }
            : { flexDirection: 'row', flexWrap: 'wrap', columnGap: L.width < 360 ? space.md : space.lg, rowGap: space.md, marginTop: space.lg, alignItems: 'flex-start' }}>
            {/* The route's length as its caption under Details > Route says it: "about", or that the car barely
                moved; none without a route (RouteMap says why). */}
            {statCell('distance', route.length < 2
              ? { value: '—' }
              : wentNowhere ? { value: distance.value, unit: distance.unit } : { prefix: 'about', value: distance.value, unit: distance.unit },
            route.length < 2
              ? <Stat label="Distance" value="—" hint="no route recorded" />
              : wentNowhere
                ? <Stat label="Distance" value={distance.value} unit={distance.unit} hint={`barely moved${soFar}`} />
                : <Stat label="Distance" prefix="about" value={distance.value} unit={distance.unit} hint={soFar ? 'so far' : undefined} />)}
            {statCell('duration', { prefix: endWords?.durationPrefix, value: duration.value, unit: duration.unit },
              <Stat label={idle ? idle.label : 'Duration'} value={duration.value} unit={duration.unit}
                prefix={endWords?.durationPrefix} hint={idle ? idle.hint : endWords?.durationHint} />)}
            {/* None recorded is not none: the engine started, the monitor did not catch it ("No start was recorded"). */}
            {statCell('starts', { value: cranks.length ? String(cranks.length) : '—' }, cranks.length
              ? <Stat label="Starts" value={String(cranks.length)} hint={soFar ? 'so far' : undefined} />
              : <Stat label="Starts" value="—" hint={`none recorded${soFar}`} />)}
          </View>
          <Divider />
          {/* Beside the map, the pills sit at the card's foot, with the open end's line directly under them. */}
          <Row gap={space.sm} style={{ flexWrap: 'wrap', marginTop: side ? 'auto' : space.xs }}>
            {endWords?.status ? <Pill label={endWords.status} color={t.textDim} /> : null}
            <Pill label={summaryWords} color={netColor} />
            {/* The Electrical section's caution, as the code already judges it (altLow: the mean charging voltage
                below tripAlternatorWatchV for its temperature, with no charge into the battery shown). No caution is
                not called "normal": the code raises only the low caution and judges nothing else. */}
            {altLow ? <Pill label="Charging voltage was low" color={t.watch} /> : null}
          </Row>
          {/* E47: an open end names its last reading; the reason is one tap away (Details > the end's row). */}
          {story && endWords && !ended ? (
            <Pressable testID="trip-summary-end" accessibilityRole="button" accessibilityLabel={`${endWords.endLine(clockLabel(story.end.epochS))}. Show why`}
              onPress={() => setOpenSections((prev) => new Set(prev).add('ended'))} style={{ marginTop: space.sm }}>
              <Caption>{`${endWords.endLine(clockLabel(story.end.epochS))} · details below`}</Caption>
            </Pressable>
          ) : null}
          {/* SOC-8: the words are worked out without the refused rows, so their count stays beside them (the Trips
              tab's line); in full beside the figures under "Charge in and out". */}
          {trip.flaggedSamples > 0 ? (
            <Caption style={{ marginTop: space.sm }}>{`${trip.flaggedSamples} implausible reading${trip.flaggedSamples === 1 ? '' : 's'} excluded`}</Caption>
          ) : null}
        </Card>
        </View>

        {/* ---------------- 2. the map ---------------- *
         * ⚠️ THE SAME MAP (E37): every recorded fix in the drive's window, the same colour runs (routeRuns), the same
         * pins, 300 pt, memoized (DriveMap). Route density is set at capture (lib/tripTracker.ts), untouched here.
         * Edge to edge in its card; its caption is the legend under it, and the caption in full is under Route. */}
        <View style={side ? { flex: 7, minWidth: 0 } : undefined}>
        <Card testID="trip-map" style={{ padding: 0, overflow: 'hidden' }}>
          {/* key: RouteMap fits the route once (initialRegion), so a size-class change remounts it once to refit. */}
          <DriveMap key={L.sizeClass} points={route} starts={startPins} height={L.map.drive}
            emptyText={routeRefused ? ROUTE_REFUSED_CAPTION : undefined} />
          {route.length >= 2 && mapsAvailable() ? (
            // E46 A.5: the one ChartLegend, its swatches drawn as the route's own line. The direction colours stay (A.4.2).
            // None on a build that cannot draw the map: a legend for lines nobody can see.
            <View style={{ paddingHorizontal: space.lg, paddingVertical: space.md }}>
              <ChartLegend testID="trip-map-legend" items={[
                { kind: 'line', color: t.good, label: 'Alternator charging' },
                { kind: 'line', color: t.bad, label: 'Battery drawn down' },
              ]} />
            </View>
          ) : null}
        </Card>
        </View>
        </View>

        {/* ---------------- 3. details ---------------- *
         * Chris: "put all that like unnecessary information that's not pleasing to the consumer down below
         * everything ... so that ... if they want to see more information, then they can." Every row closed, as on the
         * car screen (E13) and the Trips tab (E30). ⚠️ A CLOSED ROW STILL SAYS THE BAD NEWS (the car screen's rule):
         * an excluded window, a location setting that cuts the route short, a partly recorded start and the
         * alternator caution ride on their row's summary in the watch colour. */}
        <SectionHeader title="Details" />
        {/* E46 A.8.6: the detail rows in two columns at expanded (left Charge in and out, Started; right Route, Ended,
            Electrical, Starts) with "Current through the drive" full width below them; one column otherwise, in the
            shipped E37 order (current after Started). */}
        <Columns testID="trip-details" splitTestID="trip-columns"
          left={(
            <>
            <SectionRow testID="trip-charge-toggle" title="Charge in and out"
              // ⚠️ NO WARNING ON THE CLOSED ROW (Chris, 2026-12-02: "Can you just remove the warnings period"; QA pass 2):
              // it read, in amber, "In a window excluded for current (interleaved, boot burst) - not comparable". Now the
              // Drives list's neutral phrase, in the dim colour; the reason in full is the first line inside the row.
              summary={excluded ? driveSummaryWords('excluded') : (bands ? 'Net, put in and taken out, each with its band' : 'Net, put in and taken out')}
              open={isOpen('charge')} onToggle={() => toggleSection('charge')} />
            {isOpen('charge') ? (
              <View testID="trip-charge" style={inset}>
                <Card>
                  <Row style={{ justifyContent: 'space-between' }}>
                    {/* The net in the words' colour (driveNetColor): the same verdict, so the two never disagree. */}
                    <Stat label={`Net charge${soFar}`} value={`${trip.netAh >= 0 ? '+' : ''}${fmtChargeAh(trip.netAh, zeroed)}`} unit="Ah"
                      color={textOn(t, netColor)}
                      hint={bands ? bandText(bands.net, 'Ah') : undefined} />
                    <Stat label={`Put in${soFar}`} value={fmtChargeAh(trip.chargeAs / 3600, zeroed)} unit="Ah"
                      hint={bands ? bandText(bands.charge, 'Ah') : undefined} />
                    <Stat label={`Taken out${soFar}`} value={fmtChargeAh(Math.abs(trip.dischargeAs) / 3600, zeroed)} unit="Ah"
                      hint={bands ? bandText(bands.discharge, 'Ah') : undefined} />
                  </Row>
                  {/* D20: a drive inside a window excluded for current (the 10-18 ground test) is from another setup. Its
                      refusal in full, beside the figures it refuses; the summary and the closed row say only "Charge not
                      judged". A plain caption, not an amber one (QA pass 2, as the Drives list's Details line): it is the
                      reason, said in full, and nothing on it is weakened - the figures still get no direction below. */}
                  {bands && bands.currentExcludedBy.length ? (
                    <Caption testID="trip-charge-excluded" style={{ marginTop: space.sm }}>{`This drive falls in a window excluded for current (${bands.currentExcludedBy.map((k) => k.toLowerCase().replace(/_/g, ' ')).join(', ')}): its amps and amp-hours come from a different measurement setup and are not comparable with other drives.`}</Caption>
                  ) : null}
                  {/* SOC-8: a refused row's current is left out of every amp-hour, and the drive says how many. */}
                  {trip.flaggedSamples > 0 ? (
                    <Caption style={{ marginTop: space.sm }}>{`${trip.flaggedSamples} implausible reading${trip.flaggedSamples === 1 ? '' : 's'} excluded: the current guard refused ${trip.flaggedSamples === 1 ? 'it' : 'them'}, so ${trip.flaggedSamples === 1 ? 'its' : 'their'} current is not in these figures.`}</Caption>
                  ) : null}
                  <Caption style={{ marginTop: space.sm, color: t.textDim }}>
                    {/* ⚠️ A NET WHOSE BAND SPANS ZERO HAS NO DIRECTION (tripBands.netVerdict): no verdict is read off it. */}
                    {/* ⚠️ NO BAND, NO DIRECTION (review round 3): the bare sign of the net is never the verdict. */}
                    {!bands
                      ? 'No direction is read off this drive until its band is worked out.'
                      : bands.netVerdict === 'unknown'
                      ? `The net is within its band (${bandText(bands.net, 'Ah')}) of zero, so this drive cannot say whether the alternator put back more than it used.`
                      // ⚠️ NO DIRECTION FROM ANOTHER MEASUREMENT SETUP (B4.2 review round 2): a drive inside a window
                      // excluded for current (the 10-18 ground test) gets no in/out verdict, only the refusal above.
                      : bands.currentExcludedBy.length
                        ? 'No direction is read off this drive: its current was measured under a different setup.'
                        : bands.netVerdict === 'in'
                        ? 'The alternator replaced more than the drive used, which is what a healthy charging system does.'
                        : 'The drive took out more than the alternator put back. Short trips do this; a long one that does is worth watching.'}
                  </Caption>
                  {/* The calibration caveat explains the bands above; said in full on a tap. E47: a plain line, not an amber
                      one - the figures carry their "about" and their band, and the caveat is one tap away. */}
                  {caveat ? (
                    <MoreText testID="trip-caveat-toggle" title="About these numbers" style={{ marginTop: space.sm }}>
                      <Caption>{caveat}</Caption>
                    </MoreText>
                  ) : null}
                </Card>
              </View>
            ) : null}

            {/* ---------------- started ---------------- */}
            {story ? (
              <>
              <SectionRow testID="trip-started-toggle" title="Started" summary={startedText}
                summaryColor={startPartial ? textOn(t, t.watch) : undefined}
                open={isOpen('started')} onToggle={() => toggleSection('started')} />
              {isOpen('started') ? (
              <View testID="trip-started" style={inset}>
              <Card>
                {/* One-word labels against values that can run long: the label keeps its width, the value wraps
                    (KeyValue fixedKey - "Start" broke as "Star / t"). */}
                <KeyValue fixedKey k="When" v={whenLabel(story.start.epochS, today)} />
                {/* A partly recorded start's lowest voltage is not its dip (startedText). */}
                <KeyValue fixedKey k="Start" v={startedText} />
                <Caption>
                  {story.start.placeSource === 'at-start'
                    ? 'Pinned on the map from the phone\'s location as the engine started.'
                    : story.start.placeSource === 'parked-before'
                      ? 'Pinned where the car was last left, at ' + clockLabel(story.start.place!.epoch_s) + ' - the phone had no location at the start itself.'
                      : 'No location for the start: the phone was not recording then.'}
                </Caption>
              </Card>
              </View>
              ) : null}
              </>
            ) : null}

            {L.twoColumn ? null : currentSection}
            </>
          )}
          right={(
            <>
            {/* ---------------- route ---------------- *
             * The map's caption in full and the location setting, under the map's own row. Closed, the row still says a
             * setting that cuts the route short, in its colour: the map above is missing what it did not record. */}
            <SectionRow testID="trip-route-toggle" title="Route"
              summary={locWords ? locWords.summary
                : route.length >= 2 ? `${route.length} location fixes` : routeRefused ? ROUTE_REFUSED_TEXT : 'No route recorded'}
              summaryColor={locWords ? textOn(t, t.watch) : undefined}
              open={isOpen('route')} onToggle={() => toggleSection('route')} />
            {isOpen('route') ? (
            <View testID="trip-route" style={inset}>
            <Card>
              {/* ⚠️ E41: THROUGH enablePermission, NOT Linking.openSettings. On a phone that had never been asked, Settings
                  had no Location row for BatteryBuddy, so this tap opened a page with nothing on it to switch on. A setting
                  iOS has not asked about gets the system prompt; a refused one gets Settings, where the row now is. */}
              {locWords ? (
                <Pressable testID="trip-route-location" onPress={() => { void enablePermission('location').then(setPerm).catch(() => {}); }}
                  accessibilityRole="button" accessibilityLabel={locWords.a11y} style={{ marginBottom: space.sm }}>
                  <Caption style={{ color: textOn(t, t.watch) }}>{locWords.caption}</Caption>
                </Pressable>
              ) : null}
              <Caption>
                {route.length < 2
                  ? (routeRefused ? ROUTE_REFUSED_CAPTION : 'The route is drawn here when the phone recorded locations during the drive.')
                  : wentNowhere
                    /* !! A DRIVE IS DERIVED FROM THE CURRENT LOG, WHICH CANNOT SEE
                       MOVEMENT. Two minutes of idling in a driveway looks exactly
                       like two minutes of driving to the alternator, so it is
                       listed as a drive. Requiring movement to call it one is not
                       available - a real drive taken without the phone has no
                       route at all, and would be deleted by that rule. Saying so
                       is what is available. */
                    ? `The vehicle barely moved: ${distanceLabel} over ${endWords ? endWords.duration(humanDuration(trip.durationS)) : humanDuration(trip.durationS)}. This is what an idle or a bench test looks like — it is listed as a drive because that is decided from the charging current, which cannot tell idling from driving.`
                    : `${route.length} location fixes · about ${distanceLabel} travelled${soFar}. The line is green where the alternator was charging and red where the battery was being drawn down.`}
              </Caption>
            </Card>
            </View>
            ) : null}

            {/* ---------------- ended, and how it rested ---------------- */}
            {story ? (
              <>
              <SectionRow testID="trip-ended-toggle" title={ended ? 'Ended' : 'Last reading'}
                summary={endWords ? endWords.endLine(whenLabel(story.end.epochS, today)) : `Last reading ${whenLabel(story.end.epochS, today)}`}
                open={isOpen('ended')} onToggle={() => toggleSection('ended')} />
              {isOpen('ended') ? (
              <View testID="trip-ended" style={inset}>
              <Card>
                <KeyValue k={endWords?.endName ?? 'Last reading'} v={whenLabel(story.end.epochS, today)} />
                {/* E47: why the end is open or provisional, said here rather than in a card above the summary. */}
                {endWords && endWords.explain(clockLabel) ? (
                  <Caption testID="trip-end-explain">{endWords.explain(clockLabel)}</Caption>
                ) : null}
                <Caption>
                  {story.end.place
                    ? (ended ? 'Where the car was left is pinned on the map.' : 'Where the phone was at the last reading is pinned on the map.')
                    : 'No location for the end: the phone was not recording then.'}
                </Caption>
                {/* A phone that dropped mid-drive is not a gap in the drive: the board kept recording (tripStory). Said only
                    when the log shows it (E47: a stop the phone heard has no rows after the drop to show it). */}
                {end?.endedBy === 'engine-off-row' && gaps.length ? (
                  <Caption style={{ marginTop: 4 }}>
                    The phone lost contact at {clockLabel(gaps[0].downAt)}; the board kept recording on its own, so
                    this drive is complete.
                  </Caption>
                ) : null}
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
                    {/* E52: no parked draw - the parked current cannot be measured (domain/tripStory.ts). */}
                  </>
                ) : ended ? (
                  <Caption>The board's readings after the stop have not been downloaded yet.</Caption>
                ) : null}
              </Card>
              </View>
              ) : null}
              </>
            ) : null}

            {/* ---------------- electrical ---------------- *
             * Closed, the row still gives the caution's first words in its colour (altLow, judged as alternator_low is). */}
            <SectionRow testID="trip-electrical-toggle" title="Electrical"
              summary={altLow
                ? `The alternator averaged below ${tripAlternatorWatchV(chgTempC).toFixed(2)} V`
                : trip.meanChargingVolts != null
                  ? `Alternator, average ${trip.meanChargingVolts.toFixed(2)} V`
                  : 'Highest and lowest voltage, peak charge current'}
              summaryColor={altLow ? textOn(t, t.watch) : undefined}
              open={isOpen('electrical')} onToggle={() => toggleSection('electrical')} />
            {isOpen('electrical') ? (
            <View testID="trip-electrical" style={inset}>
            <Card>
              <KeyValue k="Alternator, average" v={trip.meanChargingVolts != null ? `${trip.meanChargingVolts.toFixed(2)} V` : '—'} />
              <KeyValue k="Highest" v={`${trip.maxVolts.toFixed(2)} V`} />
              <KeyValue k="Lowest" v={`${trip.minVolts.toFixed(2)} V`} />
              <KeyValue k="Peak charge current" v={`${trip.peakChargeA.toFixed(0)} A${bands?.peakCharge ? ` ${bandText(bands.peakCharge, 'A')}` : ''}`} />
              {/* B4.4 hand-off: the mean current is judged with its offset band (altLow, above). */}
              {altLow ? (
                <Caption style={{ color: textOn(t, t.watch) }}>
                  The alternator averaged below {tripAlternatorWatchV(chgTempC).toFixed(2)} V
                  {chgTempC != null && chgTempC > 25 ? ` (the floor for ${chgTempC.toFixed(0)} °C)` : ''}
                  {' '}{altCurrentClause(trip.meanChargingAmps, bands?.chargingOffsetA ?? null)} That is low for a running engine
                  and is worth a look if it repeats across drives.
                </Caption>
              ) : null}
            </Card>
            </View>
            ) : null}

            {/* ---------------- the starts ---------------- *
             * Each row as it was (a partly recorded start keeps its pill and its reason); closed, the row names how many
             * are partly recorded, in the pill's colour. */}
            <SectionRow testID="trip-starts-toggle"
              title={cranks.length ? `${cranks.length} start${cranks.length === 1 ? '' : 's'}${soFar}` : 'Starts'}
              summary={cranks.length === 0 ? 'No start was recorded for this drive'
                : partialStarts ? `${partialStarts} of ${cranks.length} partly recorded`
                : 'Each start\'s dip, draw, length and temperature'}
              summaryColor={partialStarts ? textOn(t, t.watch) : undefined}
              open={isOpen('starts')} onToggle={() => toggleSection('starts')} />
            {isOpen('starts') ? (
            <View testID="trip-starts" style={inset}>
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
                    <Body>{c.epochS ? whenLabel(c.epochS, today) : `Start ${crankName(c)}`}</Body>
                    {partial ? <Row gap={6}><Pill label="Partly recorded" color={t.watch} /><Caption>›</Caption></Row> : <Caption>›</Caption>}
                  </Row>
                  <Row style={{ justifyContent: 'space-between' }}>
                    <Caption>{partial ? 'dip —' : `dip ${c.vMin.toFixed(2)} V`}</Caption>
                    <Caption>{partial ? '— A' : `${c.iPeak.toFixed(0)} A`}</Caption>
                    <Caption>{c.durationMs}{partial ? ' ms recorded' : ' ms'}</Caption>
                    <Caption>{crankTemps.get(`${trip.deviceId}:${c.seq}`) ?? '—'}</Caption>
                  </Row>
                  {partial ? <Caption style={{ marginTop: 4, color: textOn(t, t.watch) }}>{PARTLY_RECORDED_TEXT}</Caption> : null}
                </Card>
              </Pressable>
              );
            })}
            </View>
            ) : null}
            </>
          )}
        />

        {/* At expanded, "Current through the drive" runs full width below the two columns (A.8.6). */}
        {L.twoColumn ? currentSection : null}

      </ScrollView>
    </Screen>
  );
}
