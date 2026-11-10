/**
 * A temperature sensor that has stopped reading, told from the log.
 *
 * ⚠️ FIELD FINDING, 2026-10-20 DATA REVIEW. Board 441d644f733a's P3T1755 has
 * returned exactly 19.625 C since 2026-10-18 11:08Z - 55 h and counting,
 * more than 1,000 samples with the engine running - and the board still
 * flags every one TEMP_VALID. Cranks #85 onward carry that value, and the
 * health headline normalised them with it: nine of the ten cranks behind it
 * were at a temperature nobody measured. Before the freeze the longest natural
 * run of one value was 16 minutes (70 s while charging); an engine bay does
 * not hold a hundredth of a degree through a drive.
 *
 * So a crank's temperature is refused when it sits inside a run of the SAME
 * logged temperature that (a) spans FROZEN_RUN_MIN_S and (b) contains at least
 * FROZEN_ENGINE_MIN_S of the engine running. Refusing tightens the health gate
 * (measurementRefusal 'temp-frozen'); it never invents a temperature.
 *
 * ⚠️ THE ENGINE IS REQUIRED, NOT JUST TIME. A parked car in a heated garage can
 * hold a working sensor inside one 0.0625 C step for hours; a drive cannot.
 * Every crank is followed by its own drive, so a frozen crank's run gains
 * engine time as soon as that drive is in the log.
 *
 * Pure; __tests__/frozenTemp.test.ts. The log is read by lib/tempHealth.ts.
 */
import { CHARGING_VOLTS } from '../device/contract';
import { DQ_POLICY, DQ_SPIKE_C, isDqKind, spanIndex, type DqAnnotation, type DqKind } from './dataQuality';

/** A run must last at least this long to count as frozen. */
export const FROZEN_RUN_MIN_S = 2 * 3600;
/** ...with the engine running for at least this long inside it. */
export const FROZEN_ENGINE_MIN_S = 10 * 60;
/** Two logged temperatures are "the same" within this (samples keep 2 decimals; the sensor LSB is 0.0625 C). */
export const SAME_TEMP_C = 0.02;
/**
 * How far either side of a crank the log is read. The run (and its engine
 * time) can only be seen inside this window, so it is a day each way: a
 * frozen crank whose own drive was short still meets another drive.
 */
export const FROZEN_LOOK_S = 24 * 3600;

export interface TempRow { epoch_s: number; temp_c: number | null; volts: number }

export interface FrozenRun { fromS: number; toS: number; tempC: number; engineS: number }

/**
 * The run of identical logged temperatures around `atS` whose value is `tempC`,
 * if it qualifies as frozen; null otherwise. Rows with no temperature are
 * skipped, not run-breakers (the stuck board logged nulls mid-freeze).
 */
export function frozenRunAround(rows: TempRow[], atS: number, tempC: number): FrozenRun | null {
  if (!Number.isFinite(atS) || !Number.isFinite(tempC)) return null;
  const xs = rows.filter((r) => r.temp_c != null && Number.isFinite(r.temp_c) && Number.isFinite(r.epoch_s));
  if (!xs.length) return null;
  // F1: the log arrives sorted (DB.listSamples, judge's slices), so it is sorted here only when it is not -
  // a stable sort leaves a non-decreasing array as it is, so the order is the same either way.
  let ordered = true;
  for (let k = 1; k < xs.length; k++) if (xs[k].epoch_s < xs[k - 1].epoch_s) { ordered = false; break; }
  if (!ordered) xs.sort((a, b) => a.epoch_s - b.epoch_s);
  const same = (r: TempRow) => Math.abs(r.temp_c! - tempC) <= SAME_TEMP_C;
  // The logged row nearest the crank must itself carry the crank's value: the FIRST row at the smallest
  // distance, as a scan from the start keeps it. F1: by binary search - in a sorted log that row is the
  // first one at or after atS, or the first one carrying the epoch just before atS, whichever is nearer
  // (the earlier on a tie), instead of a scan of every row for every crank.
  let lo0 = 0;
  let hi0 = xs.length;
  while (lo0 < hi0) { const m = (lo0 + hi0) >> 1; if (xs[m].epoch_s < atS) lo0 = m + 1; else hi0 = m; }
  let i: number;
  if (lo0 === 0) i = 0;
  else {
    let left = lo0 - 1;
    while (left > 0 && xs[left - 1].epoch_s === xs[left].epoch_s) left--;
    i = lo0 < xs.length && xs[lo0].epoch_s - atS < atS - xs[left].epoch_s ? lo0 : left;
  }
  if (!same(xs[i])) return null;
  let lo = i;
  let hi = i;
  while (lo > 0 && same(xs[lo - 1])) lo--;
  while (hi < xs.length - 1 && same(xs[hi + 1])) hi++;
  const fromS = xs[lo].epoch_s;
  const toS = xs[hi].epoch_s;
  // Engine time inside the run: the gaps that follow a charging-voltage row.
  let engineS = 0;
  for (let k = lo; k < hi; k++) {
    if (xs[k].volts >= CHARGING_VOLTS) engineS += Math.min(xs[k + 1].epoch_s - xs[k].epoch_s, 5 * 60);
  }
  return toS - fromS >= FROZEN_RUN_MIN_S && engineS >= FROZEN_ENGINE_MIN_S ? { fromS, toS, tempC, engineS } : null;
}

/** One hourly rollup, for cranks whose raw samples the phone has already pruned. */
export interface TempHour { hour_s: number; temp_avg: number | null; v_max: number; n: number }

/**
 * The same test on hourly rollups: the crank's hour and its neighbours all
 * averaging the crank's temperature for FROZEN_RUN_MIN_S or more with the
 * engine running in at least one of them (an hourly AVERAGE of a working
 * sensor never repeats to a hundredth through a drive).
 */
export function frozenHoursAround(hours: TempHour[], atS: number, tempC: number): FrozenRun | null {
  const xs = hours
    .filter((h) => h.temp_avg != null && Number.isFinite(h.temp_avg) && h.n > 0)
    .sort((a, b) => a.hour_s - b.hour_s);
  const at = Math.floor(atS / 3600) * 3600;
  const i = xs.findIndex((h) => h.hour_s === at);
  if (i < 0) return null;
  const same = (h: TempHour) => Math.abs(h.temp_avg! - tempC) <= SAME_TEMP_C;
  if (!same(xs[i])) return null;
  let lo = i;
  let hi = i;
  while (lo > 0 && xs[lo - 1].hour_s === xs[lo].hour_s - 3600 && same(xs[lo - 1])) lo--;
  while (hi < xs.length - 1 && xs[hi + 1].hour_s === xs[hi].hour_s + 3600 && same(xs[hi + 1])) hi++;
  const span = xs[hi].hour_s + 3600 - xs[lo].hour_s;
  const engine = xs.slice(lo, hi + 1).some((h) => h.v_max >= CHARGING_VOLTS);
  return span >= FROZEN_RUN_MIN_S && engine ? { fromS: xs[lo].hour_s, toS: xs[hi].hour_s + 3600, tempC, engineS: 3600 } : null;
}

/* ------------------------------------------------------------------ *
 * B1.6 TEMPV: the parked rule, runs as intervals, and one validity test
 * ------------------------------------------------------------------ */

/**
 * A run of one logged temperature this long OR LONGER, in ANY engine state, is
 * a stuck sensor: the firmware's own threshold, tempstuck::kAnyStuckMs = 3 h
 * (firmware src/TempStuck.h). About 11 times the longest natural constant run
 * on 733a before the freeze (16 min).
 *
 * ⚠️ ">=", NOT THE FIRMWARE'S ">" (B1.6 review note). The firmware fires on
 * `d.runMs > kAnyStuckMs`; the plan says "3 h or longer". A run of exactly
 * 10,800 s is therefore refused here one sample before the board would flag
 * it - the stricter reading, and the app never accepts what the board refuses.
 *
 * ⚠️ WHY A SECOND RULE. The engine rule above needs 10 minutes of the engine
 * running INSIDE the run, so a sensor that froze during the current rest is
 * invisible until the next drive - and a 12-hour resting reading taken in
 * that rest would be converted with the stuck value. A garage-parked car whose
 * working sensor really holds one LSB for more than 3 h gets volts with no
 * percentage: a false refusal, the safe direction.
 */
export const FROZEN_PARKED_RUN_S = 10800;

/** Which rule a run qualified under. 'engine' wins when both do (it is the older, field-proven rule). */
export type FrozenRule = 'engine' | 'parked';

export interface FrozenInterval extends FrozenRun {
  rule: FrozenRule;
  /** The run reaches the newest row with a temperature: it may still be going on (to_s null in an annotation). */
  open: boolean;
}

const finiteTemp = (r: TempRow) => r.temp_c != null && Number.isFinite(r.temp_c) && Number.isFinite(r.epoch_s);

function engineSecondsIn(xs: TempRow[], lo: number, hi: number): number {
  // The same arithmetic as frozenRunAround: the gaps that follow a
  // charging-voltage row, each at most five minutes.
  let engineS = 0;
  for (let k = lo; k < hi; k++) {
    if (xs[k].volts >= CHARGING_VOLTS) engineS += Math.min(xs[k + 1].epoch_s - xs[k].epoch_s, 5 * 60);
  }
  return engineS;
}

function ruleOf(spanS: number, engineS: number): FrozenRule | null {
  if (spanS >= FROZEN_RUN_MIN_S && engineS >= FROZEN_ENGINE_MIN_S) return 'engine';
  if (spanS >= FROZEN_PARKED_RUN_S) return 'parked';
  return null;
}

/**
 * The rows a run is judged on: finite temperatures, ascending, with every LONE
 * SPIKE dropped - a single row more than DQ_SPIKE_C (5 C) from BOTH of its
 * neighbouring temperatures (lib/dq detectSpike's TEMP_INVALID test, on
 * adjacent rows). A spike neither breaks nor extends a run, like a null.
 *
 * ⚠️ WHY (B1.6 review note). 733a's freeze began 80 s after a 41.25 C garbage
 * read; a stuck sensor that throws one more such read would otherwise split
 * its own run, and the log-only gate would reopen for up to 3 h until the
 * second half re-qualified. Dropping a spike can only join runs whose two
 * sides already carry the same value, so it refuses more, never less; a
 * working sensor toggling one LSB is never 5 C off.
 */
export function judgedRows(rows: readonly TempRow[]): TempRow[] {
  const xs = rows.filter(finiteTemp).sort((a, b) => a.epoch_s - b.epoch_s);
  return xs.filter((r, i) => !(i > 0 && i < xs.length - 1
    && Math.abs(r.temp_c! - xs[i - 1].temp_c!) > DQ_SPIKE_C
    && Math.abs(r.temp_c! - xs[i + 1].temp_c!) > DQ_SPIKE_C));
}

/**
 * The run of one logged temperature (± SAME_TEMP_C of the row nearest `atS`)
 * around `atS`, if it lasts FROZEN_PARKED_RUN_S or longer, in any engine
 * state; null otherwise. Rows with no temperature, and lone spikes
 * (judgedRows), are skipped, not run-breakers.
 */
export function parkedRunAround(rows: TempRow[], atS: number): FrozenRun | null {
  if (!Number.isFinite(atS)) return null;
  const xs = judgedRows(rows);
  if (!xs.length) return null;
  let i = 0;
  for (let k = 1; k < xs.length; k++) if (Math.abs(xs[k].epoch_s - atS) < Math.abs(xs[i].epoch_s - atS)) i = k;
  const tempC = xs[i].temp_c!;
  const same = (r: TempRow) => Math.abs(r.temp_c! - tempC) <= SAME_TEMP_C;
  let lo = i;
  let hi = i;
  while (lo > 0 && same(xs[lo - 1])) lo--;
  while (hi < xs.length - 1 && same(xs[hi + 1])) hi++;
  const fromS = xs[lo].epoch_s;
  const toS = xs[hi].epoch_s;
  return toS - fromS >= FROZEN_PARKED_RUN_S ? { fromS, toS, tempC, engineS: engineSecondsIn(xs, lo, hi) } : null;
}

/**
 * ⚠️ ONE ROW OFF THE VALUE DOES NOT CLOSE A FROZEN RUN; TWO IN A ROW DO (B1.6
 * review round 2). The detector closes a stored open row only on two
 * consecutive moved rows (lib/dq/detectFrozen closingCandidates), but
 * frozenRuns used to close a run at its first moved row - so one stray read
 * (250 min at 19.63 C, one 19.69, 50 more at 19.63) produced a CLOSED
 * candidate that closed the stored row anyway, and the 50 minutes after it
 * were refused by nothing until they were 3 h long again. A garbage NEWEST
 * row (judgedRows cannot test a last row for a spike) closed it the same way.
 *
 * So, once a run QUALIFIES (on its contiguous rows, exactly as before - a
 * 1-LSB toggle or a dither still breaks a run for qualification, so a working
 * sensor is never joined into a freeze), its interval runs on through every
 * single moved row with the value after it, to the last row at the value
 * before the first PAIR of moved rows; with no such pair it is open. A single
 * moved row at the end of the log leaves it open until the next row says
 * whether it moved. Qualification is unchanged, and an interval only gets
 * longer or stays open: it refuses more, never less.
 *
 * From the qualified core [lo..hi]: the interval's last row and whether it
 * may still be going on.
 */
function extendRun(xs: readonly TempRow[], hi: number, tempC: number): { end: number; open: boolean } {
  const same = (k: number) => Math.abs(xs[k].temp_c! - tempC) <= SAME_TEMP_C;
  let end = hi;
  let k = hi + 1;
  while (k < xs.length) {
    if (same(k)) { end = k; k++; continue; }
    if (k + 1 >= xs.length || !same(k + 1)) break;   // the last row, or the first of two moved rows
    k++;                                             // one moved row with the value after it
  }
  return { end, open: k >= xs.length - 1 };
}

/**
 * Every run of one logged temperature that qualifies under the engine rule
 * (FROZEN_RUN_MIN_S with FROZEN_ENGINE_MIN_S of the engine inside, unchanged)
 * or the parked rule (FROZEN_PARKED_RUN_S or longer), oldest first.
 *
 * A run is the longest stretch of rows within SAME_TEMP_C of its FIRST row;
 * rows with no temperature, and lone spikes (judgedRows), neither break nor
 * extend it. A run that qualifies then runs on through single moved rows to
 * the first PAIR of moved rows (extendRun), and is `open` when there is no
 * such pair: only two later rows in a row that MOVED close it - never a hole,
 * never the clock, never one stray read (the detector's rule, lib/dq).
 */
export function frozenRuns(rows: readonly TempRow[]): FrozenInterval[] {
  const xs = judgedRows(rows);
  const out: FrozenInterval[] = [];
  let lo = 0;
  while (lo < xs.length) {
    const tempC = xs[lo].temp_c!;
    let hi = lo;
    while (hi < xs.length - 1 && Math.abs(xs[hi + 1].temp_c! - tempC) <= SAME_TEMP_C) hi++;
    const fromS = xs[lo].epoch_s;
    const engineS = engineSecondsIn(xs, lo, hi);
    const rule = ruleOf(xs[hi].epoch_s - fromS, engineS);
    if (!rule) { lo = hi + 1; continue; }
    // Qualified on its contiguous rows; closed only by two moved rows (extendRun).
    const { end, open } = extendRun(xs, hi, tempC);
    out.push({ fromS, toS: xs[end].epoch_s, tempC, engineS, rule, open });
    lo = end + 1;
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * Is this temperature a measurement? (OCV-4, D6: never assume 25 °C)
 * ------------------------------------------------------------------ */

/**
 * The temperature-purpose annotation kinds a crank or reading is refused on
 * (plan B1.6: markFrozenTemps reads these four). ocvTempValid is stricter: it
 * refuses on ANY annotation whose policy excludes 'temperature' (dataQuality
 * DQ_POLICY - which also covers BOOT_BURST, INTERLEAVED and BENCH).
 */
export const TEMP_FAULT_KINDS: readonly DqKind[] = ['TEMP_FROZEN', 'TEMP_STUCK_REPORTED', 'TEMP_INVALID', 'TEMP_ABSENT'];

/**
 * Why a temperature is not a measurement.
 * - 'none': there is no temperature (null, NaN, ±Infinity);
 * - 'stuck-flag': the board itself says the sensor is stuck (RawFlag.TEMP_STUCK, 0.33.0+);
 * - 'frozen-engine' / 'frozen-parked': the log shows one value for a run that
 *   qualifies under frozenRuns' engine or parked rule;
 * - 'annotation': a live data-quality annotation excluding 'temperature' covers the moment.
 * null means valid.
 */
export type TempInvalidReason = 'none' | 'stuck-flag' | 'frozen-engine' | 'frozen-parked' | 'annotation';

export interface TempValidity { valid: boolean; reason: TempInvalidReason | null }

/** Annotations that exclude 'temperature' at `atS` (live, of this device when one is named). */
function annotatedAt(anns: readonly DqAnnotation[] | undefined, atS: number, deviceId?: string): boolean {
  if (!anns?.length || !Number.isFinite(atS)) return false;
  return anns.some((a) => a.retracted_at == null && (deviceId == null || a.device_id === deviceId)
    && isDqKind(a.kind) && DQ_POLICY[a.kind].purposes.includes('temperature')
    && a.from_s <= atS && (a.to_s == null || a.to_s >= atS));
}

/**
 * May the temperature `tempC`, logged at `atS`, correct an OCV (or anything
 * else temperature-normalised)? Invalid when:
 *  - it is null or not finite;
 *  - `tempStuck` is true (the board's own RawFlag.TEMP_STUCK);
 *  - `rows` (the log around atS) holds a qualifying frozen run, engine or
 *    parked, that covers atS at this temperature;
 *  - a live annotation excluding 'temperature' covers atS.
 *
 * ⚠️ NOTHING HERE SUBSTITUTES 25 °C. An invalid temperature yields a refusal
 * and the caller withholds the percentage; the volts are still shown.
 */
export function ocvTempValid(a: {
  tempC: number | null | undefined;
  atS: number;
  rows?: readonly TempRow[] | null;
  tempStuck?: boolean | null;
  annotations?: readonly DqAnnotation[] | null;
  deviceId?: string;
  /** frozenRuns(rows), when the caller has already computed it for many readings. */
  runs?: readonly FrozenInterval[] | null;
}): TempValidity {
  if (a.tempC == null || !Number.isFinite(a.tempC)) return { valid: false, reason: 'none' };
  if (a.tempStuck === true) return { valid: false, reason: 'stuck-flag' };
  const runs = a.runs ?? (a.rows?.length ? frozenRuns(a.rows) : []);
  for (const r of runs) {
    if (Math.abs(r.tempC - a.tempC) > SAME_TEMP_C) continue;
    if (a.atS >= r.fromS && (r.open || a.atS <= r.toS)) {
      return { valid: false, reason: r.rule === 'engine' ? 'frozen-engine' : 'frozen-parked' };
    }
  }
  if (annotatedAt(a.annotations ?? undefined, a.atS, a.deviceId)) return { valid: false, reason: 'annotation' };
  return { valid: true, reason: null };
}

/**
 * ocvTempValid for MANY readings against the same frozen runs and annotations: `(tempC, atS)` returns exactly what
 * `ocvTempValid({ tempC, atS, runs, annotations, deviceId })` returns (pinned by annotationIndex.test.ts).
 *
 * ⚠️ SPEED ONLY (perf/smooth-screens). The per-row form re-filtered every annotation for every row: 31k rows x 185
 * annotations on 1c8f5733cfae, about 0.7 s of node time per Trips tab, drive and fleet refresh, several times that on
 * a phone. Here the live 'temperature' annotations are filtered once and indexed (spanIndex).
 */
export function tempValidityJudge(a: {
  runs: readonly FrozenInterval[];
  annotations?: readonly DqAnnotation[] | null;
  deviceId?: string;
}): (tempC: number | null | undefined, atS: number) => TempValidity {
  const runs = a.runs;
  const annotated = spanIndex((a.annotations ?? [])
    .filter((x) => x.retracted_at == null && (a.deviceId == null || x.device_id === a.deviceId)
      && isDqKind(x.kind) && DQ_POLICY[x.kind].purposes.includes('temperature'))
    .map((x) => ({ from: x.from_s, end: x.to_s == null ? Infinity : x.to_s })));
  return (tempC, atS) => {
    if (tempC == null || !Number.isFinite(tempC)) return { valid: false, reason: 'none' };
    for (const r of runs) {
      if (Math.abs(r.tempC - tempC) > SAME_TEMP_C) continue;
      if (atS >= r.fromS && (r.open || atS <= r.toS)) {
        return { valid: false, reason: r.rule === 'engine' ? 'frozen-engine' : 'frozen-parked' };
      }
    }
    if (Number.isFinite(atS) && annotated(atS, atS)) return { valid: false, reason: 'annotation' };
    return { valid: true, reason: null };
  };
}

/**
 * Each row with `tempValid`: false when its temperature is missing, inside a
 * qualifying frozen run (either rule), or under a live annotation excluding
 * 'temperature'. Rows are never dropped.
 */
export function markRowValidity<T extends TempRow>(
  rows: readonly T[], anns: readonly DqAnnotation[] = [], deviceId?: string,
): (T & { tempValid: boolean })[] {
  const judge = tempValidityJudge({ runs: frozenRuns(rows), annotations: anns, deviceId });
  return rows.map((r) => ({
    ...r,
    tempValid: judge(r.temp_c, r.epoch_s).valid,
  }));
}

/* ------------------------------------------------------------------ *
 * B4.6 INGEST-CLOCK: the freeze detector skips INTERLEAVED rows
 * ------------------------------------------------------------------ */

/**
 * The live INTERLEAVED annotations (any source) of `deviceId` - every device
 * when none is named - as [from, to] board-epoch spans.
 */
function interleavedSpans(anns: readonly DqAnnotation[] | null | undefined, deviceId?: string): [number, number][] {
  return (anns ?? []).filter((a) => a.kind === 'INTERLEAVED' && a.retracted_at == null
    && (deviceId == null || a.device_id === deviceId))
    .map((a) => [a.from_s, a.to_s == null ? Infinity : a.to_s]);
}

/**
 * `rows` without the rows a live INTERLEAVED annotation covers: rows that may
 * belong to a second log stream, written over time already logged with
 * another clock (lib/dq detectInterleave). Rows are never edited; this is a
 * filtered copy (the same array when nothing is covered).
 */
export function withoutInterleaved<T extends TempRow>(
  rows: readonly T[], anns: readonly DqAnnotation[] | null | undefined, deviceId?: string,
): readonly T[] {
  const spans = interleavedSpans(anns, deviceId);
  if (!spans.length) return rows;
  return rows.filter((r) => !spans.some(([lo, hi]) => lo <= r.epoch_s && r.epoch_s <= hi));
}

/**
 * frozenRuns, with INTERLEAVED rows skipped (plan B4.6: "the freeze detector
 * skips INTERLEAVED rows").
 *
 * ⚠️ STRICTLY ADDITIVE: IT CAN ONLY REFUSE MORE, NEVER LESS. A second stream's
 * rows at another temperature break a frozen run, and two of them in a row
 * close it (extendRun), so skipping them can only join or extend runs; but a
 * second stream's rows could also be what carries a run past its threshold,
 * and skipping those would shorten it. So this returns the UNION of
 * frozenRuns(rows) and frozenRuns(rows without the interleaved rows):
 * overlapping runs OF ONE VALUE (within SAME_TEMP_C) merge into one interval
 * [earliest from, latest to], open if either is, rule 'engine' if either
 * qualified under it. Every run frozenRuns(rows) returns is covered by a
 * returned interval. With no INTERLEAVED annotation the result is
 * frozenRuns(rows).
 *
 * ⚠️ ONE VALUE PER INTERVAL (B4.6 review). An interval becomes one
 * TEMP_FROZEN row with one params.temp_c, and the detector closes a stored row
 * on two rows off THAT value. Merging a skip-view run at A with an
 * overlapping all-view run at B labelled the union A while B was still frozen:
 * the row closed, the next run reopened it, and so on at every run. So a
 * skip-view run is cut where an all-view run at ANOTHER value overlaps it (the
 * all-view run is the pre-B4.6 verdict there, and it is kept whole); the
 * pieces either side stay. Still a superset of frozenRuns(rows).
 */
export function frozenRunsSkippingInterleaved(
  rows: readonly TempRow[], anns: readonly DqAnnotation[] | null | undefined, deviceId?: string,
): FrozenInterval[] {
  const all = frozenRuns(rows);
  const kept = withoutInterleaved(rows, anns, deviceId);
  if (kept === rows || kept.length === rows.length) return all;
  const end = (r: FrozenInterval) => (r.open ? Infinity : r.toS);
  const sameValue = (a: FrozenInterval, b: FrozenInterval) => Math.abs(a.tempC - b.tempC) <= SAME_TEMP_C;
  const pieces: FrozenInterval[] = [];
  for (const r of frozenRuns(kept)) {
    let segs: FrozenInterval[] = [{ ...r }];
    for (const a of all) {
      if (sameValue(a, r)) continue;
      segs = segs.flatMap((sg) => {
        if (end(a) < sg.fromS || a.fromS > end(sg)) return [sg];
        const keep: FrozenInterval[] = [];
        if (sg.fromS < a.fromS) keep.push({ ...sg, toS: a.fromS - 1, open: false });
        if (end(a) !== Infinity && end(sg) > end(a)) keep.push({ ...sg, fromS: end(a) + 1 });
        return keep;
      });
    }
    pieces.push(...segs);
  }
  const runs = [...all, ...pieces].sort((a, b) => a.fromS - b.fromS || (a.open ? 1 : 0) - (b.open ? 1 : 0));
  const out: FrozenInterval[] = [];
  for (const r of runs) {
    const last = out[out.length - 1];
    if (last && sameValue(last, r) && (last.open || r.fromS <= last.toS)) {
      last.open = last.open || r.open;
      last.toS = Math.max(last.toS, r.toS);
      last.engineS = Math.max(last.engineS, r.engineS);
      if (r.rule === 'engine') last.rule = 'engine';
      continue;
    }
    out.push({ ...r });
  }
  return out;
}
