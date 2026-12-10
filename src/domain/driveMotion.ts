/**
 * E60 (Chris, 2026-12-09: "Why are these trips saying so long. Fix these. Not just these, many trips"): how long a
 * drive's car stood still with its engine running, so the drive shows the time it moved and says the rest was idling.
 *
 * A drive is a run of charging rows (domain/trips.ts), so its duration is ENGINE-ON time - all the board can measure,
 * because an alternator charges the same at a kerb as on a road. On 1c8f5733cfae's 12-09 11:20 AM drive the engine
 * ran 2 h 47 min and the car moved for six of them: the board was right, the car idled, and both screens said
 * "2 h 47 min" for 2.2 miles. Over that board's three weeks to 12-09, six of 57 drives had a proven idle of ten
 * minutes or more; 1c8f5733ce4a's 44 had none.
 *
 * ⚠️ ONLY WHAT THE EVIDENCE PROVES IS TAKEN OFF (the honesty rule). The fixes alone cannot tell a stopped car from a
 * phone that stopped recording (the Drive screen's note on average speed), and on the 12-09 drive the phone recorded
 * nothing for 145 minutes of the idle. So a stretch counts as standing still only when ALL of these hold:
 *  - it lasts at least STILL_MIN_S: a traffic light or a drive-through is driving;
 *  - the phone put the car in one spot at both ends of it, and every fix in it is within STILL_RADIUS_M of that spot.
 *    Two fixes are a move only when they are further apart than MOVE_MIN_M, than both fixes' error added together
 *    (a 67 m fix at 19:59 on 12-09 was jitter, not a drive) and than walking pace allows;
 *  - at the drive's start or end, a fix within EDGE_S of the engine start or stop puts the car there;
 *  - the board's link was held throughout: the last link event at or before its start (looking back no further than
 *    LINK_LOOKBACK_S before the drive) is an 'up', and there is no event inside it. Held, the phone was in Bluetooth
 *    range of the board, so its fixes are the car's; and a linked route session keeps location updates running
 *    (lib/tripTracker.ts: pausesUpdatesAutomatically false), so a car that drove off would have left fixes. An 'up'
 *    with no 'down' before it - the app relaunched, or the drop went unrecorded - is a span nobody can account for,
 *    and refuses the stretch (two of the eight candidates on 1c8f5733cfae).
 * Short of all of that, the drive shows its engine-on time, exactly as before.
 *
 * ⚠️ THE DRIVE'S END IS NOT DECIDED HERE (E47, domain/driveEnd.ts: never the phone's GPS). The drive keeps its
 * start, end, engine-on time and totals; this only splits the time it SHOWS, and the callers apply it only to a drive
 * whose end is settled (ended, not provisional).
 *
 * ⚠️ ONE RULE, BOTH SCREENS. The Drives list (lib/tripsData.ts) and the Drive screen (app/trip/[id].tsx) each call
 * driveMotion with the same inputs - the fixes that are this car's (lib/routeHolds attributedLocations) and the
 * board's link events - so the list never shows a time the drive's own screen contradicts.
 */
import { metresBetween } from './route';

/** The shortest stretch counted as idling. Shorter stops - lights, queues, a drive-through - are driving. */
export const STILL_MIN_S = 600;
/** How far apart the fixes of one idle may lie: the route tracker's parked-spot geofence (lib/tripTracker.ts). */
export const STILL_RADIUS_M = 150;
/** The route tracker's distance filter (lib/tripTracker.ts DISTANCE_M): fixes closer than this are not a move. */
export const MOVE_MIN_M = 25;
/** Faster than a brisk walk: a phone carried round an idling car is not the car moving. */
export const MOVE_MIN_MPS = 2;
/** Two fixes further apart in time than this say nothing about whether the car moved between them. */
export const MOVE_PAIR_MAX_S = 120;
/** How near the engine start or stop a fix must be to put the car there, and the tolerance on the link's edges. */
export const EDGE_S = 180;
/** How far before a drive its link's last 'up' is looked for: the Drive screen's link window after the end. */
export const LINK_LOOKBACK_S = 6 * 3600;

export interface MotionFix { epoch_s: number; lat: number; lng: number; accuracy_m?: number | null }
export interface MotionLink { epoch_s: number; event: 'up' | 'down' }

/** Where in the drive an idle lay: before it moved off, between two moves, after it last stopped, or throughout. */
export type StillWhere = 'start' | 'middle' | 'end' | 'whole';
export interface StillStretch { fromS: number; toS: number; where: StillWhere }

export interface DriveMotion {
  /** The drive's engine-on time (endedAt - startedAt, Trip.durationS). */
  engineOnS: number;
  /** The proven idles, earliest first, inside [startedAt, endedAt], none overlapping. */
  still: StillStretch[];
  /** Their total. */
  stillS: number;
  /** engineOnS - stillS: the time the car may have been moving. */
  movingS: number;
  /** The car never moved: one idle, the whole drive. */
  neverMoved: boolean;
}

const usable = (f: MotionFix) => Number.isFinite(f.epoch_s) && Number.isFinite(f.lat) && Number.isFinite(f.lng);
/** A fix's reported error; none reported is taken as none, which only makes a move easier to see (never an idle). */
const errM = (f: MotionFix) => (typeof f.accuracy_m === 'number' && Number.isFinite(f.accuracy_m) && f.accuracy_m > 0 ? f.accuracy_m : 0);

/** Two consecutive fixes that show the car moving. */
export function isMove(p: MotionFix, q: MotionFix): boolean {
  const dt = q.epoch_s - p.epoch_s;
  if (!(dt > 0 && dt <= MOVE_PAIR_MAX_S)) return false;
  const d = metresBetween(p, q);
  return d >= Math.max(MOVE_MIN_M, errM(p) + errM(q)) && d / dt >= MOVE_MIN_MPS;
}

/**
 * Was the board's link held through [fromS, toS]? The last event at or before fromS + EDGE_S (and at or after
 * sinceS) is an 'up', and no event lies in (fromS + EDGE_S, toS - EDGE_S]. `links` sorted by epoch_s, a 'down'
 * before an 'up' in the same second.
 */
export function linkHeldThrough(links: readonly MotionLink[], fromS: number, toS: number, sinceS: number): boolean {
  let last: MotionLink | null = null;
  for (const e of links) {
    if (e.epoch_s < sinceS) continue;
    if (e.epoch_s <= fromS + EDGE_S) { last = e; continue; }
    if (e.epoch_s <= toS - EDGE_S) return false;
    break;
  }
  return last?.event === 'up';
}

const byTime = (a: MotionLink, b: MotionLink) => a.epoch_s - b.epoch_s || (a.event === b.event ? 0 : a.event === 'down' ? -1 : 1);

/**
 * The drive's proven idles (see the header), or null when there are none - the drive then shows its engine-on time.
 *
 * @param trip   the drive (domain/trips.ts): its first and last charging rows
 * @param fixes  the fixes that are this car's (attributedLocations), covering at least [startedAt - EDGE_S,
 *               endedAt + EDGE_S]; any order, others ignored
 * @param links  the board's link events covering at least [startedAt - LINK_LOOKBACK_S, endedAt]; any order
 */
export function driveMotion(
  trip: { startedAt: number; endedAt: number }, fixes: readonly MotionFix[], links: readonly MotionLink[],
): DriveMotion | null {
  const a = trip.startedAt, b = trip.endedAt;
  if (!Number.isFinite(a) || !Number.isFinite(b) || b - a < STILL_MIN_S) return null;
  const fx = fixes.filter((f) => usable(f) && f.epoch_s >= a - EDGE_S && f.epoch_s <= b + EDGE_S)
    .sort((p, q) => p.epoch_s - q.epoch_s);
  if (!fx.length) return null;
  const ev = links.filter((e) => Number.isFinite(e.epoch_s) && (e.event === 'up' || e.event === 'down')).sort(byTime);
  const held = (s: number, t: number) => linkHeldThrough(ev, s, t, a - LINK_LOOKBACK_S);
  /** Every fix from index i to index j (inclusive) is within the radius of fx[at]. Only the fixes in the span are read. */
  const stayed = (i: number, j: number, at: number) => {
    for (let k = i; k <= j; k++) if (metresBetween(fx[k], fx[at]) > STILL_RADIUS_M) return false;
    return true;
  };
  const fixNear = (t: number) => fx.some((f) => Math.abs(f.epoch_s - t) <= EDGE_S);
  /** Long enough, once clamped to the engine run - checked before any fix is read, so a drive costs one pass. */
  const longEnough = (fromS: number, toS: number) => Math.min(toS, b) - Math.max(fromS, a) >= STILL_MIN_S;

  // Each move as the indices of its two fixes, in order.
  const moves: [number, number][] = [];
  for (let i = 1; i < fx.length; i++) if (isMove(fx[i - 1], fx[i])) moves.push([i - 1, i]);

  const found: StillStretch[] = [];
  const add = (fromS: number, toS: number, where: StillWhere) => {
    // Inside the engine run only: a fix a moment before the first charging row is not engine-on time.
    const s = Math.max(fromS, a), t = Math.min(toS, b);
    if (t - s >= STILL_MIN_S && held(s, t)) found.push({ fromS: s, toS: t, where });
  };
  if (!moves.length) {
    // Never moved: the car was in one spot at the engine start, at the stop, and at every fix in between.
    if (longEnough(a, b) && fixNear(a) && fixNear(b) && stayed(0, fx.length - 1, 0)) add(a, b, 'whole');
  } else {
    // Before it moved off: in one spot from a fix at the engine start until the first move began there.
    const first = moves[0][0];
    if (longEnough(a, fx[first].epoch_s) && fixNear(a) && stayed(0, first, first)) add(a, fx[first].epoch_s, 'start');
    // Between two moves: the first ended where the next began, and nothing in between left that spot.
    for (let k = 1; k < moves.length; k++) {
      const stop = moves[k - 1][1], go = moves[k][0];
      if (longEnough(fx[stop].epoch_s, fx[go].epoch_s) && stayed(stop, go, stop)) add(fx[stop].epoch_s, fx[go].epoch_s, 'middle');
    }
    // After it last stopped: still there at a fix near the engine stop, and at every fix after it.
    const last = moves[moves.length - 1][1];
    if (longEnough(fx[last].epoch_s, b) && fx[fx.length - 1].epoch_s >= b - EDGE_S && stayed(last, fx.length - 1, last)) {
      add(fx[last].epoch_s, b, 'end');
    }
  }
  if (!found.length) return null;
  const engineOnS = b - a;
  const stillS = found.reduce((n, x) => n + (x.toS - x.fromS), 0);
  return {
    engineOnS, still: found, stillS, movingS: Math.max(0, engineOnS - stillS),
    neverMoved: found.length === 1 && found[0].where === 'whole',
  };
}

export interface DriveMotionWords {
  /** The time the drive shows: the time the car moved, or - when it never moved - the engine-on time. */
  shownS: number;
  /** The Drive screen's label over that time. */
  label: 'Driving' | 'Idling';
  /** The Drive screen's line under it. */
  hint: string;
  /** The Drives list's line under the vehicle's name. */
  line: string;
  /** For an accessibility label, after the time: ", plus 2 h 41 min idling". */
  spoken: string;
}

/** The words both screens show for a drive's idles; `fmt` is the screens' duration format (humanDuration). */
export function driveMotionWords(m: DriveMotion, fmt: (s: number) => string): DriveMotionWords {
  if (m.neverMoved) {
    return { shownS: m.engineOnS, label: 'Idling', hint: "didn't move", line: "Idling, didn't move", spoken: " idling, the car didn't move" };
  }
  const idle = fmt(m.stillS);
  return { shownS: m.movingS, label: 'Driving', hint: `+ ${idle} idling`, line: `+ ${idle} idling`, spoken: ` driving, plus ${idle} idling` };
}
