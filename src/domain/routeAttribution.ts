/**
 * Whose route is this? A phone's GPS fixes are stored under a BOARD, and a fix
 * is that car's only when the board says its engine ran (OPEN_WORK E45, the
 * ghost Corolla routes found by the E44 audit).
 *
 * ⚠️ THE PHONE IS NOT THE CAR. A route that began at a car's geofence was kept
 * under the car's board on speed alone (routeSession, build 46: "a bus, a taxi
 * or a friend's car"). Chris, 2026-11-20: "I was connected to the Corolla and
 * then I went on a drive, but the Corolla never went anywhere." The link armed
 * the Corolla's geofence at its parking spot (E42/E43), he left in another car,
 * the Exit started a Corolla session, two fixes at 5 m/s confirmed it, and
 * 4,928 fixes (~223 km, up to 133 km/h) over 10 sessions went into
 * location_points under 1c8f5733ce4a, uploaded and exported, while the board
 * logged 12.44-12.75 V and |I| <= 0.9 A the whole time. An 11th (11-20 00:22,
 * 536 fixes) followed before this was built.
 *
 * The rules here, all pure:
 *   - sessionVerdict: a window of fixes is the car's ('car') only when the
 *     board's own log shows the engine running across it - a run the trips
 *     derivation accepts (>= CHARGING_VOLTS sustained for MIN_DRIVE_S); it is
 *     NOT the car's ('not-car') only when the log brackets the whole window
 *     with no gap over LOG_COVER_GAP_S, never reaches CHARGING_VOLTS, never
 *     draws PARKED_MAX_AMPS, holds no crank record and no row the evidence had
 *     to leave out; anything else is 'pending'.
 *   - attributeFixes: the read-side filter for fixes already stored (the cloud
 *     holds every ghost uploaded before this build, and a phone still on an
 *     older build keeps adding them): a cluster of fixes whose verdict is
 *     'not-car', a known ghost window, anything after the board was retired,
 *     and anything under a board that has never started an engine are left
 *     out. Rows are never deleted - they are not shown as the car's.
 *   - routeEligibility: which boards may have a geofence or a route session
 *     at all. A bench board and a retired board may not.
 *
 * ⚠️ 'pending' IS SHOWN ON READ AND HELD ON RECORD - deliberately different. A
 * fix that reached location_points came from an engine session or from an
 * older build; hiding every such fix whose board log has not synced (or was
 * pruned to rollups) would hide real drives. A NEW geofence session with no
 * engine evidence never reaches location_points until its verdict is 'car'
 * (src/lib/routeHolds.ts), so what is pending on read is old data or a live
 * engine session, never a fresh guess.
 */
import { CHARGING_VOLTS } from '../device/contract';
import { exclusionIndex, trueEpoch, type DqAnnotation } from './dataQuality';
import { CONFIRM_FIXES, DRIVING_MPS, metres, speedOf, type FixIn } from './routeSession';
import { deriveTrips, MAX_GAP_S } from './trips';

/* ---- the evidence --------------------------------------------------------- */

export interface LogRow { epoch_s: number; volts: number; amps: number }
export interface HourRow { hour_s: number; v_max: number | null; n: number }

export type RouteVerdict = 'car' | 'not-car' | 'pending';

/**
 * A fix this far either side of a run of the engine still belongs to it: the
 * geofence fires after the car has gone 150 m, the board's last charging row
 * can trail the engine-off fix, and the log's clock runs up to ~1 min fast
 * between syncs (E44).
 */
export const EVIDENCE_MARGIN_S = 120;
/**
 * The log covers a window only with no gap wider than this. The board logs
 * every 60 s parked and every 10 s running (E44: max gap 61 s over every
 * Corolla session), so a five-minute hole is a board that was not logging -
 * a drive could hide in it. The trips derivation closes a run at the same gap.
 */
export const LOG_COVER_GAP_S = MAX_GAP_S;
/** An hourly rollup covers its hour only with at least this many rows (one per 5 min). */
export const ROLLUP_MIN_ROWS = 12;
/** Fixes further apart than this are separate sessions (a session ends after 5 min without driving). */
export const SESSION_GAP_S = 600;

/**
 * A row counts as evidence, either way, only at a plausible battery voltage. A
 * 0 V row (the board on USB, an ADC reading nothing) or a rail is not a parked
 * car (R-A1 review). Well below any lead-acid battery that can crank.
 */
export const MIN_EVIDENCE_VOLTS = 10;

/** The engine's runs in this log, as the trips derivation finds them. */
export function engineRuns(log: readonly LogRow[]): { fromS: number; toS: number }[] {
  const rows = log.filter((r) => Number.isFinite(r.volts) && r.volts >= MIN_EVIDENCE_VOLTS)
    .map((r) => ({ epoch_s: r.epoch_s, volts: r.volts, amps: r.amps, temp_c: null, soc: null }));
  return deriveTrips('', rows, []).map((t) => ({ fromS: t.startedAt, toS: t.endedAt }));
}

/**
 * The board's evidence, prepared once and judged many times (R-A1 review: the
 * trips were re-derived for every cluster - 11 s over Luke's 39,566 fixes).
 *
 * ⚠️ ON THE TRUE CLOCK, AND NOT AT ALL WHERE THE CLOCK IS NOT KNOWN. A row under
 * a CLOCK_SHIFTED annotation with an offset is re-timed (dataQuality.trueEpoch);
 * a row under any other annotation that excludes 'time' (INTERLEAVED,
 * CLOCK_UNRELIABLE, BENCH, an offset-less shift) is dropped - a hole, so the
 * window it falls in cannot be called covered. A firmware <= 0.46 power-loss
 * boot stamps rows from a stale clock floor until SetTime (E44): read at face
 * value, the drive after it can look like a parked car.
 */
export interface Evidence {
  /** Valid rows, on the true clock, ascending. */
  rows: readonly LogRow[];
  /** Board epochs of the rows left out (implausible volts, or a time the annotations cannot correct), ascending. */
  dropped: readonly number[];
  /** The board's stored crank records' epochs, ascending. */
  cranks: readonly number[];
  runs: readonly { fromS: number; toS: number }[];
  hours: ReadonlyMap<number, HourRow>;
}

/**
 * Above this, a parked car is not drawing: its parked draw is tens of mA, a
 * module wake ~1 A (E44), while a car driving on a dead alternator draws ~20 A
 * from its battery at 12.x V - which a voltage-only rule called parked (R-FINAL).
 */
export const PARKED_MAX_AMPS = 5;

export function prepareEvidence(
  log: readonly LogRow[], hours: readonly HourRow[] = [],
  annotations: readonly DqAnnotation[] = [], deviceId = '', crankEpochs: readonly (number | null)[] = [],
): Evidence {
  const anns = annotations.filter((a) => a.retracted_at == null && (!deviceId || a.device_id === deviceId));
  const dev = deviceId || anns[0]?.device_id || '';
  const rows: LogRow[] = [];
  const dropped: number[] = [];
  const timeBad = anns.length ? exclusionIndex(anns, dev, 'time') : null;
  for (const r of log) {
    if (!Number.isFinite(r.epoch_s)) continue;
    if (!Number.isFinite(r.volts) || r.volts < MIN_EVIDENCE_VOLTS) { dropped.push(r.epoch_s); continue; }
    if (timeBad && timeBad(r.epoch_s, r.epoch_s)) {
      const t = trueEpoch(anns, dev, r.epoch_s);
      if (t === r.epoch_s) { dropped.push(r.epoch_s); continue; }   // no correction known: a hole
      rows.push({ ...r, epoch_s: t });
    } else rows.push(r);
  }
  rows.sort((a, b) => a.epoch_s - b.epoch_s);
  dropped.sort((a, b) => a - b);
  const cranks = crankEpochs.filter((t): t is number => t != null && Number.isFinite(t)).sort((a, b) => a - b);
  return { rows, dropped, cranks, runs: engineRuns(rows), hours: new Map(hours.map((h) => [h.hour_s, h] as const)) };
}

/** The first index whose epoch_s is >= t. */
function lowerBound(rows: readonly LogRow[], t: number): number {
  let lo = 0, hi = rows.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (rows[m].epoch_s < t) lo = m + 1; else hi = m; }
  return lo;
}

/** Any of the sorted epochs inside [lo, hi]? */
function anyIn(xs: readonly number[], lo: number, hi: number): boolean {
  let a = 0, b = xs.length;
  while (a < b) { const m = (a + b) >> 1; if (xs[m] < lo) a = m + 1; else b = m; }
  return a < xs.length && xs[a] <= hi;
}

/**
 * Was the window [fromS, toS] (a session's first and last fix) this car
 * driving? From the board's prepared evidence; the hourly rollups only when
 * the raw log has no row in the window (pruned after SAMPLE_RETENTION_S, 30 days since E46).
 *
 * ⚠️ 'not-car' NEEDS POSITIVE COVERAGE. No row is not "no engine": a board
 * that was not logging, not synced yet, or pruned says nothing. And any row at
 * or above CHARGING_VOLTS that is not a sustained run leaves it 'pending' -
 * an alternator that came up for less than two minutes is not proof either way.
 */
export function verdictOn(ev: Evidence, fromS: number, toS: number): RouteVerdict {
  const lo = fromS - EVIDENCE_MARGIN_S, hi = toS + EVIDENCE_MARGIN_S;
  if (ev.runs.some((r) => r.fromS <= hi && r.toS >= lo)) return 'car';
  // ⚠️ R-FINAL: a crank record in the window, or a row the evidence had to leave out (implausible volts, a time
  // the annotations cannot correct), and the window cannot be called parked - nor may the rollups, which never
  // saw the annotations, be asked instead.
  if (anyIn(ev.cranks, lo, hi) || anyIn(ev.dropped, lo, hi)) return 'pending';
  const rows = ev.rows;
  const first = lowerBound(rows, lo);
  if (first < rows.length && rows[first].epoch_s <= hi) {
    // ⚠️ BRACKETED, NOT MERELY TOUCHED: a row at or before the window's start and one at or after its end, and
    // every gap between them inside LOG_COVER_GAP_S. One row in the window of an hourly log says nothing about
    // the hour around it.
    const a = rows[first].epoch_s === lo ? first : first - 1;
    const b = lowerBound(rows, hi);
    if (a < 0 || b >= rows.length) return 'pending';
    for (let i = a; i <= b; i++) {
      if (rows[i].volts >= CHARGING_VOLTS) return 'pending';
      // A dead alternator: 12.x V, but the battery feeding a running car (R-FINAL). Parked draws far less.
      if (!Number.isFinite(rows[i].amps) || Math.abs(rows[i].amps) >= PARKED_MAX_AMPS) return 'pending';
      if (i > a && rows[i].epoch_s - rows[i - 1].epoch_s > LOG_COVER_GAP_S) return 'pending';
    }
    return 'not-car';
  }
  // Pruned: every hour the window touches must be summarised, and never charging.
  for (let h = Math.floor(lo / 3600) * 3600; h <= hi; h += 3600) {
    const r = ev.hours.get(h);
    if (!r || !(r.n >= ROLLUP_MIN_ROWS) || r.v_max == null || !Number.isFinite(r.v_max)) return 'pending';
    if (r.v_max >= CHARGING_VOLTS) return 'pending';
  }
  return 'not-car';
}

/** verdictOn for one window: prepares the evidence itself. Callers judging many windows prepare once. */
export function sessionVerdict(
  fromS: number, toS: number, log: readonly LogRow[], hours: readonly HourRow[] = [],
  annotations: readonly DqAnnotation[] = [], deviceId = '', crankEpochs: readonly (number | null)[] = [],
): RouteVerdict {
  return verdictOn(prepareEvidence(log, hours, annotations, deviceId, crankEpochs), fromS, toS);
}

/* ---- whose held route is it (E48) ------------------------------------------ */

/**
 * ⚠️ AN ENGINE RUN IN THE WINDOW IS NOT THE PHONE IN THE CAR (E48). On 12-02 Chris's phone left the Corolla's parked
 * spot in ANOTHER car at 19:50Z and was held; someone else started the Corolla at 20:06 and drove it with their own
 * phone linked; verdictOn saw a run overlapping the hold and called 514 fixes - a different car's drive, 3-12 km away -
 * the Corolla's. Over 30 days 4 of the 9 routes released that way were another car's. A held route is now the car's
 * only with positive evidence that THIS phone was in THAT car, judged by judgeHeldRoute:
 *
 *   1. the board's log shows a run of the engine across it at all (verdictOn 'car'; 'not-car' and 'pending' stand);
 *   2. REFUSED if the phone drove while the board's log shows the car parked (DROVE_WHILE_PARKED_*): the car cannot
 *      be moving with its engine off - 12-02 drove 16 min before the Corolla's engine started;
 *   3. REFUSED if, while this phone did NOT hear the board, another phone's fixes under the board were somewhere
 *      else at the same moments (DIVERGED_*): the car was there, not here - the only signal that catches 12-01, where
 *      the engine ran the whole time. Held instead ('contested') when this route's timing matches the run: the other
 *      track may be the wrong one, not yet refused by its own phone;
 *   4. then RELEASED on one of: this phone heard the board while it drove (HEARD_SHARE of its driving fixes) - the
 *      strongest yes, as the live release; or it started driving 0-5 min after the engine started and stopped
 *      driving 0-7 min before it stopped (HELD_*_S), which no route in another car did, once the log has gone past
 *      the run;
 *   5. otherwise REFUSED ("not this car's") once the board's log has gone past the run, and pending until then.
 *   With no run in the log at all (pruned), only rule 3 can refuse, and only a route known not to have heard the board.
 *
 * Tolerances from 30 days of production (E48 investigation B; 33 routes with fixes classified by hand, 6 of them
 * another car's): the phone's first driving fix came -10 to +261 s from the run's first charging row on every right
 * route that was not a pick-up, and its last one 1-370 s before the last on every right session that lasted the
 * drive (five ended early and are released only as heard); the wrong ones were +303 to +1,368 s or -981 s at the
 * start and -584 to -3,469 s or +1,002 s at the end. Every wrong route also fails a rule other than its start.
 */
/** The first driving fix may come this long before the run's first charging row (the log's clock, E44). */
export const HELD_START_EARLY_S = EVIDENCE_MARGIN_S;
/** ...and this long after it: warm-up and the 150 m to the geofence's edge (+261 s at most seen). */
export const HELD_START_LATE_S = 300;
/**
 * The last driving fix may come this long before the run's last charging row: idling where it parked (370 s seen),
 * plus the minute the board's clock may run fast between syncs (E44).
 */
export const HELD_END_EARLY_S = 420;
/** ...and this long after it (the log's clock, as the start). */
export const HELD_END_LATE_S = EVIDENCE_MARGIN_S;
/**
 * Driving this long, over at least this many fixes, while the log shows the car parked is a phone in another car.
 * Right routes: none outside EVIDENCE_MARGIN_S of a run. Wrong ones: 9-17 min, 27-354 fixes.
 */
export const DROVE_WHILE_PARKED_S = 60;
export const DROVE_WHILE_PARKED_FIXES = 3;
/**
 * Another phone's fix under the same board within DIVERGED_PAIR_S of one of this route's, further than DIVERGED_M
 * beyond their two accuracies, is "the car was elsewhere". Wrong routes: 1.4-12 km from the linked phone's track
 * (medians 2.9-10 km); two phones in one car: tens of metres; the largest GPS jump seen, 267 m.
 */
export const DIVERGED_M = 1000;
export const DIVERGED_PAIR_S = 10;
export const DIVERGED_MIN_PAIRS = 5;
export const DIVERGED_MIN_S = 60;
/** A fix with no accuracy is taken as this uncertain, for the divergence test only. */
export const DIVERGED_DEFAULT_ACCURACY_M = 50;
/**
 * "This phone heard the board while it drove": its BLE link to the board was up for at least half of its driving
 * fixes (and CONFIRM_FIXES of them). Half, not any: two cars leaving one driveway can hear each other's board for a
 * few seconds. Every right held route was linked from 2-4 s after its geofence exit; no wrong one ever was.
 */
export const HEARD_SHARE = 0.5;

export interface HeldFix {
  epoch_s: number; lat: number; lng: number; accuracy_m?: number | null; speed_mps?: number | null;
}
export interface OtherFix { epoch_s: number; lat: number; lng: number; accuracy_m?: number | null }

/** What the hold's own session knew (route_holds, v27): its driving fixes, and how many were made with the board heard. */
export interface HeldSessionFacts {
  /** null = not recorded (a hold closed before v27): then diaryLinked is all that is known. */
  linkedDrivingFixes: number | null;
  drivingFixes: number | null;
  /**
   * A hold closed before v27: its session's own diary end row, driven_while_linked (lib/routeHolds heardFromDiary) -
   * true = at least CONFIRM_FIXES driving fixes with the board heard, false = fewer, null = no unambiguous row.
   * WEAKER THAN THE COUNTS (E48 review): two linked fixes are not half the drive, so it releases a route nothing
   * contradicts, but it outweighs another phone's track only together with the timing.
   */
  diaryLinked?: boolean | null;
}

export type HeldRouteWhy =
  | 'parked'              // not-car: the log shows the car parked throughout (verdictOn)
  | 'no-run'              // pending: no run of the engine near it, and the log cannot say parked
  | 'drove-while-parked'  // not-car: the phone drove while the log showed the car parked
  | 'elsewhere'           // not-car: another phone under this board was elsewhere at the same moments
  | 'heard'               // car: this phone heard the board while it drove
  | 'timing'              // car: it drove when the engine ran, from start to stop
  | 'mistimed'            // not-car: an engine run, but not this phone's drive's
  | 'unsettled'           // pending: the log has not gone past the run yet, or its timing is in doubt
  | 'contested';          // pending: another phone was elsewhere, but this one's timing matches the run

export interface HeldJudgement {
  verdict: RouteVerdict;
  why: HeldRouteWhy;
  /** Figures for the diary: offsets, counts, distances. */
  detail: string;
}

/** Was the board parked at `t` by its log: two rows bracketing it, close together, neither charging nor drawing? */
function parkedAt(ev: Evidence, t: number): boolean {
  const rows = ev.rows;
  const i = lowerBound(rows, t);
  const a = i < rows.length && rows[i].epoch_s === t ? i : i - 1;
  const b = i;
  if (a < 0 || b >= rows.length) return false;
  if (rows[b].epoch_s - rows[a].epoch_s > LOG_COVER_GAP_S) return false;
  for (const r of [rows[a], rows[b]]) {
    if (r.volts >= CHARGING_VOLTS || !Number.isFinite(r.amps) || Math.abs(r.amps) >= PARKED_MAX_AMPS) return false;
  }
  return !anyIn(ev.cranks, t - EVIDENCE_MARGIN_S, t + EVIDENCE_MARGIN_S)
    && !anyIn(ev.dropped, t - EVIDENCE_MARGIN_S, t + EVIDENCE_MARGIN_S);
}

const inAnyRun = (ev: Evidence, t: number, margin: number) => ev.runs.some((r) => t >= r.fromS - margin && t <= r.toS + margin);

/**
 * The driving fixes (drivingFixesOf, of ONE phone's track) made while the board's log shows the car parked, outside
 * every run by EVIDENCE_MARGIN_S - or null when they are fewer than DROVE_WHILE_PARKED_FIXES or span less than
 * DROVE_WHILE_PARKED_S.
 */
export function droveWhileParked(ev: Evidence, driving: readonly HeldFix[]): { fixes: number; spanS: number } | null {
  const off = driving.filter((f) => !inAnyRun(ev, f.epoch_s, EVIDENCE_MARGIN_S) && parkedAt(ev, f.epoch_s));
  const spanS = off.length ? off[off.length - 1].epoch_s - off[0].epoch_s : 0;
  return off.length >= DROVE_WHILE_PARKED_FIXES && spanS >= DROVE_WHILE_PARKED_S ? { fixes: off.length, spanS } : null;
}

/** The route's fixes at driving speed, by the session's own measure (routeSession.speedOf, DRIVING_MPS). */
export function drivingFixesOf<F extends HeldFix>(fixes: readonly F[]): F[] {
  const out: F[] = [];
  let prev: FixIn | null = null;
  for (const f of fixes) {
    const fix: FixIn = {
      epochS: f.epoch_s, lat: f.lat, lng: f.lng, accuracyM: f.accuracy_m ?? null, speedMps: f.speed_mps ?? null, altitudeM: null,
    };
    const v = speedOf(prev, fix);
    if (v != null && v >= DRIVING_MPS) out.push(f);
    prev = fix;
  }
  return out;
}

/** Same second, same place: one stored fix is the other (a released hold's own copy in location_points). */
export const sameFix = (a: { epoch_s: number; lat: number; lng: number }, b: { epoch_s: number; lat: number; lng: number }) =>
  a.epoch_s === b.epoch_s && Math.abs(a.lat - b.lat) < 1e-7 && Math.abs(a.lng - b.lng) < 1e-7;

/**
 * Was another phone under this board elsewhere while this route drove? Per fix of the route that has another phone's
 * fix within DIVERGED_PAIR_S: "with" when any such fix is within DIVERGED_M (beyond the two accuracies), "apart" when
 * none is. Elsewhere: DIVERGED_MIN_PAIRS apart over DIVERGED_MIN_S, and more apart than with (a third phone in the
 * same car outweighs a wrong route still on the board).
 */
export function divergence(fixes: readonly HeldFix[], others: readonly OtherFix[]):
    { apart: number; with: number; spanS: number; medianM: number | null } {
  const o = [...others].sort((x, y) => x.epoch_s - y.epoch_s);
  const ts = o.map((x) => x.epoch_s);
  const lb = (t: number) => { let lo = 0, hi = ts.length; while (lo < hi) { const m = (lo + hi) >> 1; if (ts[m] < t) lo = m + 1; else hi = m; } return lo; };
  let apart = 0, withN = 0, first = Infinity, last = -Infinity;
  const ds: number[] = [];
  for (const f of fixes) {
    let near = false, any = false, best = Infinity;
    for (let j = lb(f.epoch_s - DIVERGED_PAIR_S); j < o.length && o[j].epoch_s <= f.epoch_s + DIVERGED_PAIR_S; j++) {
      any = true;
      const d = metres(f, o[j]);
      const slack = (f.accuracy_m ?? DIVERGED_DEFAULT_ACCURACY_M) + (o[j].accuracy_m ?? DIVERGED_DEFAULT_ACCURACY_M);
      best = Math.min(best, d);
      if (d - slack <= DIVERGED_M) { near = true; break; }
    }
    if (!any) continue;
    if (near) { withN++; continue; }
    apart++; ds.push(best);
    first = Math.min(first, f.epoch_s); last = Math.max(last, f.epoch_s);
  }
  ds.sort((a, b) => a - b);
  return { apart, with: withN, spanS: apart ? last - first : 0, medianM: ds.length ? Math.round(ds[ds.length >> 1]) : null };
}

/** When this route drove against the run it overlaps: its first and last driving fix less the run's first and last row. */
function timingOf(ev: Evidence, driving: readonly HeldFix[]): { startOff: number; endOff: number; runEndS: number; ok: boolean } | null {
  if (driving.length < CONFIRM_FIXES) return null;
  const dep = driving[0].epoch_s, arr = driving[driving.length - 1].epoch_s;
  const near = ev.runs.filter((r) => r.fromS <= arr + EVIDENCE_MARGIN_S && r.toS >= dep - EVIDENCE_MARGIN_S);
  if (!near.length) return null;
  const startOff = dep - near[0].fromS, endOff = arr - near[near.length - 1].toS;
  const ok = startOff >= -HELD_START_EARLY_S && startOff <= HELD_START_LATE_S && endOff >= -HELD_END_EARLY_S && endOff <= HELD_END_LATE_S;
  return { startOff, endOff, runEndS: near[near.length - 1].toS, ok };
}

/**
 * Is this held route the car's? `fixes`: the hold's own, ascending. `others`: every OTHER fix stored under the board
 * around it (another phone's route, synced) - never this hold's own copies (sameFix), nor fixes already refused.
 * `facts`: what the session knew. Pure; see the section header for the rule and where each number comes from.
 *
 * ⚠️ "ELSEWHERE" IS SYMMETRIC (E48 review). Each of two tracks kilometres apart is elsewhere from the other, and the
 * other may be a wrong route its own phone has not refused yet (11-30: the right 19:39 route beside the wrong 19:45
 * one). So it refuses only a route with nothing for it: not heard by the counts, and not timed to the run. A route
 * timed to the run is 'contested' - held, or left as it was - until the other track is refused or the log changes.
 * No wrong route in 30 days passed the timing.
 *
 * ⚠️ WITH NO RUN IN THE LOG (pruned to rollups after 14 days, or rows the annotations leave out) the timing cannot be
 * read, so the only refusal left is another phone's track against a route KNOWN not to have heard the board (counts
 * below the share, or its diary row saying driven_while_linked=false): without it a release made before E48 could
 * never be repaired once the log was pruned.
 */
export function judgeHeldRoute(
  ev: Evidence, fixes: readonly HeldFix[], others: readonly OtherFix[], facts: HeldSessionFacts,
): HeldJudgement {
  if (!fixes.length) return { verdict: 'pending', why: 'no-run', detail: 'no fixes' };
  const from = fixes[0].epoch_s, to = fixes[fixes.length - 1].epoch_s;
  const base = verdictOn(ev, from, to);
  if (base === 'not-car') return { verdict: 'not-car', why: 'parked', detail: '' };

  const driving = drivingFixesOf(fixes);
  const linked = facts.linkedDrivingFixes;
  const ofAll = Math.max(facts.drivingFixes ?? 0, driving.length);
  const heardCounted = linked != null && linked >= CONFIRM_FIXES && linked >= HEARD_SHARE * ofAll;
  const heardDiary = linked == null && facts.diaryLinked === true;
  const knownUnheard = linked != null ? !heardCounted : facts.diaryLinked === false;
  const heardDetail = linked != null ? `linked_driving_fixes=${linked}/${ofAll}` : `diary_driven_while_linked=${facts.diaryLinked ?? 'unknown'}`;
  // Another phone, under this board, elsewhere at the same moments.
  const dv = divergence(fixes, others);
  const elsewhere = dv.apart >= DIVERGED_MIN_PAIRS && dv.spanS >= DIVERGED_MIN_S && dv.apart > dv.with;
  const dvDetail = `apart=${dv.apart} with=${dv.with} median_m=${dv.medianM}`;

  if (base === 'pending') {
    if (elsewhere && knownUnheard) return { verdict: 'not-car', why: 'elsewhere', detail: `${dvDetail} ${heardDetail} no_run_in_log` };
    return { verdict: 'pending', why: 'no-run', detail: '' };
  }

  // ⚠️ R-FINAL, AS verdictOn: a crank record or a row the evidence had to leave out near the route, and the log's
  // timing around it is not trusted to refuse on - a stale-clock boot can stamp a real drive's rows 40 min away and
  // leave parked-looking rows where it drove. Then only another phone's track can refuse it; else it waits.
  const doubt = anyIn(ev.cranks, from - EVIDENCE_MARGIN_S, to + EVIDENCE_MARGIN_S)
    || anyIn(ev.dropped, from - EVIDENCE_MARGIN_S, to + EVIDENCE_MARGIN_S);
  // 2. Driving while the car was parked.
  const off = doubt ? null : droveWhileParked(ev, driving);
  if (off) return { verdict: 'not-car', why: 'drove-while-parked', detail: `drove_while_parked_s=${off.spanS} fixes=${off.fixes}` };
  const t = timingOf(ev, driving);
  const timingDetail = t ? `start_offset_s=${t.startOff} end_offset_s=${t.endOff}` : '';
  // 3. Another phone elsewhere: refused unless this phone heard the board while it drove (its route is preferred), or
  // its diary says so and its timing agrees; contested when only its timing speaks for it.
  if (elsewhere && !heardCounted) {
    if (heardDiary && t?.ok) return { verdict: 'car', why: 'heard', detail: `${heardDetail} ${timingDetail}` };
    if (t?.ok) return { verdict: 'pending', why: 'contested', detail: `${dvDetail} ${timingDetail}` };
    return { verdict: 'not-car', why: 'elsewhere', detail: dvDetail };
  }
  // 4. Positive evidence.
  if (heardCounted || heardDiary) return { verdict: 'car', why: 'heard', detail: heardDetail };
  if (driving.length < CONFIRM_FIXES) return settledOr(ev, to, doubt, { verdict: 'not-car', why: 'mistimed', detail: 'never drove' });
  if (!t) return settledOr(ev, to, doubt, { verdict: 'not-car', why: 'mistimed', detail: 'drove outside every run' });
  if (t.ok) {
    // A release is one-way: on timing only once the log has gone past the run (until then its end may still move).
    return settled(ev, t.runEndS) ? { verdict: 'car', why: 'timing', detail: timingDetail }
      : { verdict: 'pending', why: 'unsettled', detail: timingDetail };
  }
  return settledOr(ev, Math.max(to, t.runEndS), doubt, { verdict: 'not-car', why: 'mistimed', detail: timingDetail });
}

/** Has the log gone a cover gap past `t` (so a run ending before it cannot still grow)? */
function settled(ev: Evidence, t: number): boolean {
  const last = ev.rows.length ? ev.rows[ev.rows.length - 1].epoch_s : -Infinity;
  return last >= t + LOG_COVER_GAP_S;
}

/**
 * A refusal on timing stands only once the log has gone a cover gap past the run (until then the run may still grow),
 * and never on a log whose timing is in doubt there (R-FINAL): either way the route stays held, pending.
 */
function settledOr(ev: Evidence, t: number, doubt: boolean, j: HeldJudgement): HeldJudgement {
  return settled(ev, t) && !doubt ? j : { verdict: 'pending', why: 'unsettled', detail: j.detail };
}

/* ---- another car's route, named fix by fix (E48) --------------------------- */

/**
 * The record that a route released under this board was another car's, for EVERY phone: a data_annotations row of
 * this kind (not a data-quality kind - it excludes no board row, isDqKind is false, and every data-quality reader
 * ignores it), written by the phone that held the route when it re-judges a release (lib/routeHolds), synced as any
 * annotation is. from_s / to_s are the route's first and last fix, on the phone's clock. Never deleted; retracting it
 * shows the fixes again. Two shapes:
 *
 *   - params.fixes = [[epoch_s, fixKey], ...]: the fixes one by one. Another phone's fixes of the real drive are
 *     interleaved in the same seconds and must stay (E48: 142 switches between the two phones in 15 min).
 *   - params.window = true, no fixes: EVERY fix stored under the board in [from_s, to_s] - for a route stored before
 *     holds existed (build 80), where no phone knows which interleaved fixes were whose. The car's own fixes in that
 *     span go too: when in doubt, no route, never another car's. Written by hand ('analysis' or 'owner'), never here.
 *
 * ⚠️ NO POSITION IN THE ANNOTATION (E48 review). An annotation is not location data: annotations.csv is in every
 * export, and the default export leaves the routes out on purpose (exportSelection). A fix is named by its second
 * and fixKey, a hash of its position to 1e-7 degree - enough to match the stored fix, not to draw it. It is not a
 * secret either: someone who guesses the area could search it. The export leaves the list out entirely.
 */
export const ROUTE_REFUSAL_KIND = 'ROUTE_NOT_THIS_CAR';
export const ROUTE_REFUSAL_DETECTOR = 'judgeHeldRoute';

/**
 * A stored fix's position as an integer key: a 53-bit hash (cyrb53) of its latitude and longitude rounded to 1e-7
 * degree. The same double always gives the same key, and a fix round-trips location_points exactly (double precision
 * in the cloud, REAL here), so every phone computes the key the writer did.
 */
export function fixKey(lat: number, lng: number): number {
  const s = `${Math.round(lat * 1e7)},${Math.round(lng * 1e7)}`;
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** The fixes the live route-refusal annotations of one board name: by second, their keys; and whole windows. */
export interface RefusalIndex {
  fixes: Map<number, Set<number>>;
  windows: (readonly [number, number])[];
}

export function refusedFixIndex(annotations: readonly DqAnnotation[], deviceId: string): RefusalIndex {
  const out: RefusalIndex = { fixes: new Map(), windows: [] };
  for (const a of annotations) {
    if ((a.kind as string) !== ROUTE_REFUSAL_KIND || a.retracted_at != null || a.device_id !== deviceId) continue;
    const fs = a.params?.fixes;
    if (Array.isArray(fs)) {
      for (const f of fs) {
        if (!Array.isArray(f) || f.length !== 2 || !f.every((x) => typeof x === 'number' && Number.isFinite(x))) continue;
        const at = out.fixes.get(f[0]);
        if (at) at.add(f[1]); else out.fixes.set(f[0], new Set([f[1]]));
      }
    } else if (a.params?.window === true && a.to_s != null && Number.isFinite(a.from_s) && Number.isFinite(a.to_s)) {
      out.windows.push([a.from_s, a.to_s]);
    }
  }
  return out;
}

export const refusesAny = (idx: RefusalIndex) => idx.fixes.size > 0 || idx.windows.length > 0;

const hasPosition = (f: object): f is { epoch_s: number; lat: number; lng: number } =>
  typeof (f as { lat?: unknown }).lat === 'number' && typeof (f as { lng?: unknown }).lng === 'number';

export function isRefusedFix(idx: RefusalIndex, f: { epoch_s: number; lat: number; lng: number }): boolean {
  if (idx.windows.some(([a, b]) => f.epoch_s >= a && f.epoch_s <= b)) return true;
  const at = idx.fixes.get(f.epoch_s);
  return !!at && at.has(fixKey(f.lat, f.lng));
}

/* ---- the fixes ------------------------------------------------------------- */

export interface FixRow { epoch_s: number }

/** Fixes split into sessions at gaps over SESSION_GAP_S. Input ascending, as listLocations returns them. */
export function clusterFixes<F extends FixRow>(fixes: readonly F[], gapS = SESSION_GAP_S): F[][] {
  const out: F[][] = [];
  for (const f of fixes) {
    const cur = out[out.length - 1];
    if (cur && f.epoch_s - cur[cur.length - 1].epoch_s <= gapS) cur.push(f); else out.push([f]);
  }
  return out;
}

/**
 * Sessions the board's own log shows the car parked through, verified from the
 * production rows by the E44 audit (verify3) and re-derived for E45 from
 * bb-read on 2026-11-20: every one starts at the Corolla's home spot, the board
 * logged 12.44-12.75 V and |I| <= 0.9 A across it, and no engine run is within
 * EVIDENCE_MARGIN_S of it. Fixed here as well as found by sessionVerdict so
 * that every phone leaves them out even where the board's log is not on it.
 * Frozen: __tests__/fixtures/routeAttribution_2026-11-20.json. Board epoch
 * seconds, inclusive.
 */
export const KNOWN_NOT_THIS_CAR: Readonly<Record<string, readonly (readonly [number, number])[]>> = Object.freeze({
  '1c8f5733ce4a': Object.freeze([
    [1794425602, 1794428172],   // 11-11 19:33-20:16Z, 608 fixes
    [1794437641, 1794438363],   // 11-11 22:54-23:06Z, 68
    [1794495316, 1794496022],   // 11-12 14:55-15:07Z, 95
    [1794610790, 1794613738],   // 11-13 22:59-23:48Z, 889
    [1794673536, 1794674179],   // 11-14 16:25-16:36Z, 63
    [1794841753, 1794844351],   // 11-16 15:09-15:52Z, 645
    [1794853763, 1794855014],   // 11-16 18:29-18:50Z, 674
    [1794877869, 1794879930],   // 11-17 01:11-01:45Z, 664
    [1795011858, 1795016251],   // 11-18 14:24-15:37Z, 784
    [1795094256, 1795096300],   // 11-19 13:17-13:51Z, 438
    [1795134121, 1795136014],   // 11-20 00:22-00:53Z, 536 (after the audit; board rows synced since)
  ] as const),
});

export function inKnownNotThisCar(deviceId: string, epochS: number): boolean {
  return (KNOWN_NOT_THIS_CAR[deviceId] ?? []).some(([a, b]) => epochS >= a && epochS <= b);
}

/** 'another-car': a released route its own phone has since judged another car's (E48, ROUTE_REFUSAL_KIND). */
export type ExcludedWhy = 'not-car' | 'known' | 'retired' | 'another-car';

export interface Attribution<F extends FixRow> {
  kept: F[];
  /** Left out, by reason. */
  excluded: { why: ExcludedWhy; fromS: number; toS: number; fixes: number }[];
}

/**
 * The fixes stored under `deviceId` that are this car's, from all of them.
 *
 * ⚠️ A SESSION THE BOARD'S OWN LOG SHOWS DRIVING IS NEVER DROPPED (R-A1 review).
 * Not for a known window (they are all parked), not after the board was
 * retired, and not for a board the fleet calls a bench board: the bench
 * chamber board 1c8f5733ce6a has no stored start, yet its log shows a 20-min
 * drive on 10-29 15:38Z with 380 fixes, from its weeks as the Camry's board.
 * Whether a board may record a NEW route (routeEligibility) is a live
 * question; whose the stored fixes are is the log's.
 *
 * ⚠️ E48: EXCEPT THE FIXES A ROUTE-REFUSAL ANNOTATION NAMES, ONE BY ONE. The log
 * showing the engine running says the car drove, not that every phone under
 * the board was in it: on 12-02 another car's route sat interleaved with the
 * Corolla's real one through the Corolla's own run. Those fixes - and only
 * those, matched on second and position - are left out first ('another-car');
 * the real drive's fixes around them are judged as before. A window refusal
 * (no fix list) leaves out every fix in its window the same way.
 *
 * @param fixes  ascending; read wider than the range shown (a session is judged
 *               whole: its tail alone, after the engine stopped, would look parked)
 * @param log    the board's log over the same span, ascending
 * @param hours  its hourly rollups, for spans the raw log no longer holds
 * @param board  retiredFromS: when the board left the car (replaced, or its
 *               vehicle archived / merged / deleted), or null; annotations: the
 *               board's data annotations (the clock kinds re-time or drop rows)
 */
export function attributeFixes<F extends FixRow>(
  deviceId: string, fixes: readonly F[], log: readonly LogRow[], hours: readonly HourRow[] = [],
  board: { retiredFromS?: number | null; annotations?: readonly DqAnnotation[]; crankEpochs?: readonly (number | null)[] } = {},
): Attribution<F> {
  const kept: F[] = [];
  const excluded: Attribution<F>['excluded'] = [];
  const drop = (why: ExcludedWhy, fs: readonly F[]) => {
    if (fs.length) excluded.push({ why, fromS: fs[0].epoch_s, toS: fs[fs.length - 1].epoch_s, fixes: fs.length });
  };
  const ev = prepareEvidence(log, hours, board.annotations ?? [], deviceId, board.crankEpochs ?? []);
  const retired = board.retiredFromS != null && Number.isFinite(board.retiredFromS) ? board.retiredFromS : null;
  const refused = refusedFixIndex(board.annotations ?? [], deviceId);
  let mine: readonly F[] = fixes;
  if (refusesAny(refused)) {
    const out: F[] = [];
    for (const cluster of clusterFixes(fixes)) {
      const theirs = new Set(cluster.filter((f) => hasPosition(f) && isRefusedFix(refused, f)));
      drop('another-car', cluster.filter((f) => theirs.has(f)));
      out.push(...(theirs.size ? cluster.filter((f) => !theirs.has(f)) : cluster));
    }
    mine = out;
  }
  for (const cluster of clusterFixes(mine)) {
    const v = verdictOn(ev, cluster[0].epoch_s, cluster[cluster.length - 1].epoch_s);
    if (v === 'car') { kept.push(...cluster); continue; }
    const known = cluster.filter((f) => inKnownNotThisCar(deviceId, f.epoch_s));
    drop('known', known);
    let rest = known.length ? cluster.filter((f) => !inKnownNotThisCar(deviceId, f.epoch_s)) : cluster;
    if (retired != null) {
      drop('retired', rest.filter((f) => f.epoch_s >= retired));
      rest = rest.filter((f) => f.epoch_s < retired);
    }
    if (!rest.length) continue;
    const vr = rest.length === cluster.length ? v : verdictOn(ev, rest[0].epoch_s, rest[rest.length - 1].epoch_s);
    if (vr === 'not-car') drop('not-car', rest); else kept.push(...rest);
  }
  return { kept, excluded };
}

/* ---- which boards may have a route at all ---------------------------------- */

export type EligibilityWhy =
  | 'car'            // an active vehicle's current board that has started an engine
  | 'unknown'        // not enough on this phone to say (no device row, its vehicle not synced)
  | 'sim'            // the simulator
  | 'retired'        // replaced, or its vehicle archived, merged or deleted
  | 'no-vehicle'     // on no vehicle
  | 'bench'          // inside an open BENCH annotation
  | 'never-started'; // since its battery went in, no stored start and no engine run in its log: a bench board

export interface Eligibility {
  /** null = unknown: the callers keep what they did before rather than guess. */
  eligible: boolean | null;
  why: EligibilityWhy;
}

export interface EligibilityInput {
  device: { device_id: string; vehicle_id: string | null; transport?: string | null; replaced_at?: number | null } | null;
  vehicle: { id: string; archived_at?: number | null; merged_into?: string | null; deleted_at?: number | null } | null;
  /** The board's stored engine starts' epochs (crank_events.epoch_s; null = unknown time, still a start). */
  startEpochs: readonly (number | null)[];
  annotations: readonly DqAnnotation[];
  nowS: number;
  /** When the vehicle's current battery went in; starts and runs before it do not count. null = unknown: all count. */
  installedFromS?: number | null;
  /** The board's own log shows an engine run (engineRuns) since then. Asked only when no start is stored. */
  engineRunSinceInstall?: boolean;
}

const benchAt = (anns: readonly DqAnnotation[], deviceId: string, t: number) => anns.some((a) =>
  a.device_id === deviceId && a.kind === 'BENCH' && a.retracted_at == null && a.from_s <= t && (a.to_s == null || a.to_s >= t));

/**
 * May this board have a trip-start geofence or a route session?
 *
 * ⚠️ "BENCH" FROM WHAT THE DATA MODEL ALREADY HOLDS. There is no bench flag on
 * a device: the bench chamber board 1c8f5733ce6a sits on an ordinary active
 * vehicle ("Bat test", 2026-11-17) and its lifetime crank COUNTER is non-zero
 * from its weeks on a Camry, so E43's `car` rule (crankCount > 0) gave it a
 * geofence and it recorded speed-confirmed fixes on 11-12 and 11-19. What does
 * say bench (decided by the lead on Chris's delegation, E45 review): an open
 * BENCH annotation; or, since the vehicle's current battery was installed, no
 * engine start stored outside a BENCH window AND no engine run (>= 2 min at
 * >= 13.2 V) in the board's own log. This gates LIVE tracking only - geofence
 * and sessions - never whose the stored fixes are (attributeFixes). Retired is the fleet's
 * own word: devices.replaced_at, or the vehicle archived, merged or deleted
 * (441d644f733a: LukesmobileN16, archived and merged into Luke v2.2 on 11-05,
 * still started probation sessions on 11-16 and 11-19 from a parked spot an
 * old phone kept).
 */
export function routeEligibility(x: EligibilityInput): Eligibility {
  const d = x.device;
  if (!d) return { eligible: null, why: 'unknown' };
  if (d.transport === 'sim') return { eligible: false, why: 'sim' };
  if (d.replaced_at != null) return { eligible: false, why: 'retired' };
  if (!d.vehicle_id) return { eligible: false, why: 'no-vehicle' };
  const v = x.vehicle;
  if (!v) return { eligible: null, why: 'unknown' };
  if (v.archived_at != null || v.merged_into != null || v.deleted_at != null) return { eligible: false, why: 'retired' };
  if (benchAt(x.annotations, d.device_id, x.nowS)) return { eligible: false, why: 'bench' };
  const since = x.installedFromS != null && Number.isFinite(x.installedFromS) ? x.installedFromS : -Infinity;
  const started = x.startEpochs.some((t) => t == null || !Number.isFinite(t)
    || (t >= since && !benchAt(x.annotations, d.device_id, t)));
  if (!started && !x.engineRunSinceInstall) return { eligible: false, why: 'never-started' };
  return { eligible: true, why: 'car' };
}

/** When the board left its car, for attributeFixes: the earliest of replaced, archived, deleted; null while it is on one. */
export function retiredFromS(
  device: { replaced_at?: number | null } | null,
  vehicle: { archived_at?: number | null; deleted_at?: number | null; merged_into?: string | null } | null,
): number | null {
  const ts = [device?.replaced_at, vehicle?.archived_at, vehicle?.deleted_at]
    .filter((t): t is number => t != null && Number.isFinite(t));
  return ts.length ? Math.min(...ts) : null;
}
