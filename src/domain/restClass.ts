/**
 * Was a crank a RESTED start - 8 h or more since the engine last ran - or a
 * restart after a drive? (plan B3.3, SOH-7; amendment C16.)
 *
 * WHY IT MATTERS. A battery that has just been charged by the alternator
 * carries surface charge and a warm, polarised plate, and reads a different
 * resistance from one that sat overnight: on 733a soaked starts read +4.6 %
 * above warm restarts (B2.2, compliant set). The CDR's resistance condition is
 * a rest of more than 8 hours, and the health headline is taken over rested
 * starts only (D13), with restarts kept as a labelled comparison row.
 *
 * THE RULE, in order (t = the crank, window W = [t - 8 h, t - 120 s]):
 *   1. The record's own REST_8H bit (firmware 0.34.0+, read through
 *      rest8hFromFlags) set -> 'rested', UNLESS rule 2 finds restart evidence
 *      in W: then 'unknown' (the bit and the log disagree; C16's app rule
 *      still holds). Clear is NOT "rested less than 8 h" (it is also an
 *      unsynced clock), so a clear bit only forbids 'rested' from the log
 *      below; it never makes a restart by itself.
 *   2. Any evidence the engine ran in W -> 'restart':
 *        - another crank record in W (a drive starts with a crank);
 *        - a logged row at CHARGING_VOLTS (13.2 V) or above;
 *        - a logged row with |I| >= RESTART_AMPS (5 A).
 *      ⚠️ THE 5 A RULE IS C16. A smart-alternator car runs at 12.8-13.0 V and
 *      never crosses 13.2 V, so a voltage-only test classed its warm restarts
 *      as rested and fed them into the headline: a guard loosening on a
 *      vehicle class this data does not contain. Parked wake-ups on 733a draw
 *      0.5-1.6 A (dataset README); a running engine charges or draws far more.
 *   3. Rows covering all of W with no gap over REST_MAX_GAP_S (1200 s, the
 *      rest clock's LOG_GAP_S) and none of the evidence above -> 'rested'.
 *   4. Otherwise 'unknown'. A crank whose window overlaps an annotation that
 *      excludes 'time' (INTERLEAVED, BENCH, CLOCK_UNRELIABLE - not
 *      CLOCK_SHIFTED, a known constant offset) is 'unknown' too: its rows'
 *      times cannot say what happened when.
 *
 * ROLLUP FALLBACK (raw rows are pruned after 14 days; the headline window is
 * 45). From hourly rollups: a full hour inside W with v_max >= 13.2 V or
 * |a| >= 5 A is a restart. 'rested' needs every hour that overlaps W present,
 * at the parked cadence (ROLLUP_PARKED_N: 51-66 rows; 237 of 733a's ~260
 * all-parked hours hold exactly 60) - so no gap inside an hour, or across an
 * hour boundary, can exceed 9 x 60 + 9 x 60 = 1080 s < 1200 s - and with no
 * evidence in the full hours and the hour W starts in. The hour holding the
 * crank also holds the crank and the drive after it, so it cannot speak; an
 * engine run inside its pre-crank part needs either a crank record there
 * (checked, rule 2) or an engine already running at the hour's start, which
 * the hour before shows.
 *
 * ENGINE_RUNNING telemetry flags are not logged on the phone (the samples
 * table carries volts, amps, temperature and the count only), so C16's flag
 * rule reaches the app through the firmware's REST_8H (B4.7) instead.
 */
import { CHARGING_VOLTS } from '../device/contract';
import { DQ_POLICY, isDqKind, type DqAnnotation } from './dataQuality';
import { rest8hFromFlags } from '../device/codec';
import { LOG_GAP_S } from './restClock';

export type RestClass = 'rested' | 'restart' | 'unknown';

/** The CDR's resistance condition: a rest of more than 8 hours. */
export const REST_8H_S = 8 * 3600;
/** The crank's own key-on and cranking rows are not evidence about the rest before it. */
export const REST_PRE_CRANK_S = 120;
/** C16: |I| at or above this in the window means the engine ran (smart-alternator cars stay under 13.2 V). */
export const RESTART_AMPS = 5;
/** A gap longer than this breaks coverage (the rest clock's LOG_GAP_S). */
export const REST_MAX_GAP_S = LOG_GAP_S;
/** Rows an hourly rollup holds at the 60 s parked cadence with at most 9 missing (see the header). */
export const ROLLUP_PARKED_N = Object.freeze({ min: 51, max: 66 });

export interface RestLogRow { epoch_s: number; volts: number | null; amps: number | null }
export interface RestHour { hour_s: number; v_max: number | null; a_min: number | null; a_max: number | null; n: number }

export interface RestClassContext {
  /** Every crank record of the device (any battery): a crank in the window is a drive. */
  cranks?: readonly { seq: number; epochS: number | null }[];
  /** Hourly rollups, for a window the raw log no longer covers. */
  hours?: readonly RestHour[];
  /** Intervals [fromS, toS] (toS null = open) of annotations that exclude 'time' (not CLOCK_SHIFTED). */
  timeFaults?: readonly { fromS: number; toS: number | null }[];
}

const engineRow = (r: RestLogRow) =>
  (r.volts != null && Number.isFinite(r.volts) && r.volts >= CHARGING_VOLTS)
  || (r.amps != null && Number.isFinite(r.amps) && Math.abs(r.amps) >= RESTART_AMPS);

const engineHour = (h: RestHour) =>
  (h.v_max != null && Number.isFinite(h.v_max) && h.v_max >= CHARGING_VOLTS)
  || (h.a_min != null && Number.isFinite(h.a_min) && Math.abs(h.a_min) >= RESTART_AMPS)
  || (h.a_max != null && Number.isFinite(h.a_max) && Math.abs(h.a_max) >= RESTART_AMPS);

/**
 * The log's verdict alone (rules 2-3 on raw rows, then the rollup fallback),
 * ignoring the record's REST_8H bit. Rows need not be sorted.
 */
export function restFromLog(
  c: { seq: number; epochS: number | null }, rows: readonly RestLogRow[], ctx: RestClassContext = {},
): RestClass {
  const t = c.epochS;
  if (t == null || !Number.isFinite(t) || t <= 0) return 'unknown';
  const a = t - REST_8H_S;
  const b = t - REST_PRE_CRANK_S;
  for (const f of ctx.timeFaults ?? []) {
    if (f.fromS <= t && (f.toS == null || f.toS >= a)) return 'unknown';
  }
  for (const k of ctx.cranks ?? []) {
    if (k.seq === c.seq || k.epochS == null || !Number.isFinite(k.epochS)) continue;
    if (k.epochS >= a && k.epochS <= b) return 'restart';
  }
  const sorted = rows.filter((r) => Number.isFinite(r.epoch_s) && r.epoch_s <= t).slice().sort((x, y) => x.epoch_s - y.epoch_s);
  if (sorted.some((r) => r.epoch_s >= a && r.epoch_s <= b && engineRow(r))) return 'restart';
  // Coverage on raw rows: the last row at or before a, the first at or after b, no gap over the limit between.
  let i0 = -1;
  let i1 = -1;
  for (let i = 0; i < sorted.length; i++) {
    if (sorted[i].epoch_s <= a) i0 = i;
    if (i1 < 0 && sorted[i].epoch_s >= b) i1 = i;
  }
  if (i0 >= 0 && i1 >= 0) {
    for (let i = i0 + 1; i <= i1; i++) if (sorted[i].epoch_s - sorted[i - 1].epoch_s > REST_MAX_GAP_S) return 'unknown';
    return 'rested';
  }
  // The raw log does not reach across the window (pruned at one end): hourly
  // rollups for the pruned hours, and the same summary of the raw rows for the
  // hours not yet rolled up (prune is floored to whole hours).
  const merged = new Map<number, RestHour>();
  for (const h of hoursOf(sorted)) merged.set(h.hour_s, h);
  for (const h of ctx.hours ?? []) merged.set(h.hour_s, h);
  return restFromRollups(t, [...merged.values()]);
}

/** db rollupAndPrune's summary of raw rows, per hour. */
function hoursOf(rows: readonly RestLogRow[]): RestHour[] {
  const by = new Map<number, RestHour>();
  for (const r of rows) {
    const h = Math.floor(r.epoch_s / 3600) * 3600;
    const x = by.get(h) ?? { hour_s: h, v_max: null, a_min: null, a_max: null, n: 0 };
    if (r.volts != null && Number.isFinite(r.volts)) x.v_max = x.v_max == null ? r.volts : Math.max(x.v_max, r.volts);
    if (r.amps != null && Number.isFinite(r.amps)) {
      x.a_min = x.a_min == null ? r.amps : Math.min(x.a_min, r.amps);
      x.a_max = x.a_max == null ? r.amps : Math.max(x.a_max, r.amps);
    }
    x.n++;
    by.set(h, x);
  }
  return [...by.values()];
}

/** The rollup fallback (see the header). */
function restFromRollups(t: number, hours: readonly RestHour[]): RestClass {
  const a = t - REST_8H_S;
  const b = t - REST_PRE_CRANK_S;
  const byHour = new Map<number, RestHour>();
  for (const h of hours) if (Number.isFinite(h.hour_s)) byHour.set(h.hour_s, h);
  const first = Math.floor(a / 3600) * 3600;
  const crankHour = Math.floor(b / 3600) * 3600;
  // Full hours inside the window, and the hour the window starts in, can speak.
  const speaking: number[] = [];
  for (let h = first; h < crankHour; h += 3600) speaking.push(h);
  for (const h of speaking) {
    const r = byHour.get(h);
    if (r && h >= a && h + 3600 <= b && engineHour(r)) return 'restart';
  }
  for (const h of speaking) {
    const r = byHour.get(h);
    if (!r || engineHour(r) || !(r.n >= ROLLUP_PARKED_N.min && r.n <= ROLLUP_PARKED_N.max)) return 'unknown';
  }
  return speaking.length ? 'rested' : 'unknown';
}

/**
 * SOH-7: 'rested' (8 h or more since the engine ran), 'restart' or 'unknown'
 * (see the header). `rows` is the log around the crank; `ctx` the other crank
 * records, the hourly rollups and the time-excluding annotations.
 */
export function restedStart(
  c: { seq: number; epochS: number | null; flags: number }, rows: readonly RestLogRow[], ctx: RestClassContext = {},
): RestClass {
  const bit = rest8hFromFlags(c.flags);
  const log = restFromLog(c, rows, ctx);
  // ⚠️ A STAMPED BIT AND THE LOG THAT DISAGREE: NEITHER IS CLAIMED. A set bit
  // with a crank record or an engine row (13.2 V, 5 A: C16) in the window is
  // evidence the engine ran inside the 8 h the bit vouches for (a bit set
  // across an unsynced clock, a missed wake); a clear bit with a log that
  // says rested is the mirror case. Both are 'unknown', never 'rested'.
  if (bit === true) return log === 'restart' ? 'unknown' : 'rested';
  if (bit === false && log === 'rested') return 'unknown';
  return log;
}

/**
 * E45 (c): is an 'unknown' rest class FINAL - one that can never become 'rested'? True only when the record's own
 * REST_8H bit is CLEAR (a stamped record, rest8hFromFlags false) while the log alone says 'rested', and the log on the
 * phone reaches PAST the crank (`newestLogS` > t), so the window W was complete when it was judged.
 *
 * WHY THAT IS FINAL. restedStart returns 'rested' only from a SET bit, or from a log verdict with no bit; a clear bit
 * forbids it outright. No later row, crank record or annotation can set the bit, so the crank can only ever read
 * 'unknown' or (with engine evidence that arrives later) 'restart' - not rested either way. The commissioning baseline
 * takes rested starts only, so such a crank can never displace "the earliest five", and decidedEarliest need not wait
 * for it. 1c8f5733cfae #49 (2026-11-20 14:39:31Z: bit clear, 18.4 h under 5 A in the log) stopped every later crank of
 * the new battery from ever being decided.
 *
 * NOT the mirror case (bit SET, log 'restart'): a time-excluding annotation written later (INTERLEAVED) turns that log
 * 'unknown', and restedStart then returns 'rested' - it can still resolve, so it is left undecided. Pure.
 */
export function restUnknownIsFinal(
  c: { seq: number; epochS: number | null; flags: number }, rows: readonly RestLogRow[], ctx: RestClassContext = {},
  newestLogS: number | null = null,
): boolean {
  const t = c.epochS;
  if (t == null || !Number.isFinite(t) || t <= 0) return false;
  if (newestLogS == null || !Number.isFinite(newestLogS) || newestLogS <= t) return false;
  if (rest8hFromFlags(c.flags) !== false) return false;
  return restFromLog(c, rows, ctx) === 'rested';
}

/** First index whose epoch_s is >= t (lower) or > t (upper), in rows sorted ascending by epoch_s. */
function boundOf(sorted: readonly { epoch_s: number }[], t: number, upper: boolean): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (upper ? sorted[m].epoch_s <= t : sorted[m].epoch_s < t) lo = m + 1; else hi = m;
  }
  return lo;
}

/**
 * The part of a log restFromLog (and so restedStart) can read for a crank at t, cut by binary search out of
 * rows SORTED ascending by epoch_s with finite epochs (as DB.listSamples returns them), so that
 * restedStart(c, restLogRows(rows, c.epochS), ctx) is restedStart(c, rows, ctx) for every such log (F1: the
 * fleet refresh filtered and re-sorted the whole log once per crank). What restFromLog reads, and why the
 * slice keeps it:
 *  - rows at or before t only (its first filter): the slice ends at the last row <= t;
 *  - the engine rows in W = [t - 8 h, t - 120 s] and the coverage from the last row at or before t - 8 h to
 *    the first at or after t - 120 s: the slice starts one row before the hour t - 8 h falls in, so that
 *    last row at or before t - 8 h is the same row (it is either inside that hour or the row just before it);
 *  - hoursOf over the rows, read by restFromRollups only for the hours from floor((t - 8 h) / 1 h) on: every
 *    row of those hours is in the slice (the one extra row before them summarises an hour nobody reads).
 * A crank restFromLog refuses before reading any row (no finite t > 0) gets the rows unchanged.
 * Change this with restFromLog. Pure.
 */
export function restLogRows<R extends RestLogRow>(sorted: readonly R[], t: number | null): readonly R[] {
  if (t == null || !Number.isFinite(t) || t <= 0) return sorted;
  const firstHour = Math.floor((t - REST_8H_S) / 3600) * 3600;
  return sorted.slice(Math.max(0, boundOf(sorted, firstHour, false) - 1), boundOf(sorted, t, true));
}

/**
 * Intervals of the live annotations that exclude 'time', except CLOCK_SHIFTED
 * (a known constant offset, so times inside it are still ordered and spaced
 * right): INTERLEAVED, BENCH, CLOCK_UNRELIABLE. A rest class is not judged
 * across them. Pure.
 */
export function timeFaultsOf(anns: readonly DqAnnotation[], deviceId: string): { fromS: number; toS: number | null }[] {
  return anns.filter((a) => a.device_id === deviceId && a.retracted_at == null && isDqKind(a.kind)
    && a.kind !== 'CLOCK_SHIFTED' && DQ_POLICY[a.kind].purposes.includes('time'))
    .map((a) => ({ fromS: a.from_s, toS: a.to_s }));
}
