/**
 * The truths every resting-voltage and state-of-charge method is scored against (plan B1.2, amendment C20).
 *
 * ⚠️ ONE TRUTH, SHARED WITH THE APP. The window constants come from src/domain/ocvFit.ts
 * (OCV_TRUTH_HALF_WINDOW_MIN, OCV_TRUTH_QUIET_BEFORE_MIN, OCV_TRUTH_MIN_ROWS, OCV_TARGET_MINUTES), the
 * same ones B3.1's measured12h uses, so a method can never be scored against a truth the app itself would
 * refuse. harnessCore.test.ts asserts the two truths are equal on 733a's 13 primary 12-hour rests and both
 * null on a synthetic load at 11 h 40 min, once measured12h exists.
 *
 * v12Truth: the median of the quiet rows (|I| < 0.5 A or no current reading, V < 13.2 V) within ±5 min of
 * engine stop + 12 h. It is NULL - never a guess - when:
 *   - the engine stop is unknown, or known to worse than 30 s (stopGapS > 30);
 *   - the rest does not reach the end of the window (it ended, by the engine or a log hole, before
 *     T + 5 min: the engine's crank would be in the window, or the log says nothing);
 *   - any load row (|I| >= 0.5 A) or engine row (V >= 13.2 V) lies in [T - 35 min, T + 5 min]: the
 *     terminal is still recovering from it (C20);
 *   - any row in that span carries a data-quality bit that excludes the 'ocv' purpose (plan 4.2:
 *     BOOT_BURST, INTERLEAVED, BENCH, MULTISTREAM_WINDOW, CLOCK_UNRELIABLE);
 *   - fewer than 3 quiet rows are within ±5 min.
 * socTruth additionally needs a valid temperature on EVERY row used (D6: never assume 25 °C).
 *
 * Inputs are on the fixture's TRUE clock (rests.ts builds them from keptSamples).
 */
import { REST, ocvAt25C, socFromOcv, isChemistry } from '../../src/domain/chemistry';
import { OCV_TARGET_MINUTES } from '../../src/domain/ocvFit';
import { emaAt, ocvEma, type EmaSegment } from '../../src/domain/ocvEma';
import { CHARGING_VOLTS, type Chemistry } from '../../src/device/contract';
import { baselineMode, needValue } from './adapters';
import { excludedFor } from './exclusions';
import { median } from './metrics';

/**
 * The truth window, ONLY for a baseline-mode run on a checkout that predates amendment C20 (main
 * 5fb267f has no OCV_TRUTH_* exports). harnessCore.test.ts pins these equal to ocvFit's exports, so
 * the "before" and "after" columns are scored against the identical truth.
 */
export const TRUTH_FALLBACK_FOR_BASELINE = { halfWindowMin: 5, quietBeforeMin: 30, minRows: 3 } as const;

/** Engine stop known to within this, or no truth (plan B1.2 refusals). */
export const STOP_MAX_UNCERTAINTY_S = 30;

export interface TruthWindow { targetS: number; halfS: number; quietBeforeS: number; minRows: number }

/** The window in seconds, from ocvFit (or, in baseline mode only, the pinned fallback). */
export function truthWindow(): TruthWindow {
  const half = needValue<number>('src/domain/ocvFit', 'OCV_TRUTH_HALF_WINDOW_MIN', 'truth window');
  const quiet = needValue<number>('src/domain/ocvFit', 'OCV_TRUTH_QUIET_BEFORE_MIN', 'truth window');
  const minRows = needValue<number>('src/domain/ocvFit', 'OCV_TRUTH_MIN_ROWS', 'truth window');
  const fb = baselineMode() ? TRUTH_FALLBACK_FOR_BASELINE : null;
  const h = half ?? fb?.halfWindowMin;
  const q = quiet ?? fb?.quietBeforeMin;
  const m = minRows ?? fb?.minRows;
  if (h == null || q == null || m == null) throw new Error('truth window constants missing');
  return { targetS: OCV_TARGET_MINUTES * 60, halfS: h * 60, quietBeforeS: q * 60, minRows: m };
}

/** One logged row as the truth reads it (rests.ts HarnessRow satisfies this). */
export interface TruthRow {
  epoch_s: number;
  volts: number;
  /** NaN when the row had no current reading (counted as quiet, as the app's isLoad does). */
  amps: number;
  /** The temperature only where it is a measurement (the fixture's temp_c); null otherwise. */
  tempValidC: number | null;
  dq: number;
}

/** What the truth needs to know about a rest. */
export interface TruthRest {
  engineStopS: number | null;
  /** Seconds from the last engine row to the first rest row: the uncertainty on the stop. */
  stopGapS: number | null;
  endedByEngine: boolean;
  /** The rest's rows, ascending. */
  rows: TruthRow[];
}

export type TruthRefusal =
  | 'stop-unknown' | 'stop-uncertain' | 'rest-ends-in-window' | 'load-near-12h' | 'excluded-rows' | 'too-few-rows';

export interface V12Truth {
  /** Median quiet terminal voltage, raw. */
  volts: number;
  /** Median of each row's 25 °C value (ocvAt25C), or null unless every row used has a valid temperature. */
  volts25: number | null;
  /** Median valid temperature of the rows used, or null unless all are valid. */
  tempC: number | null;
  tempValid: boolean;
  n: number;
  /** engine stop + 12 h. */
  atS: number;
}

const isLoad = (r: { amps: number }) => Number.isFinite(r.amps) && Math.abs(r.amps) >= REST.currentThresholdA;
const isEngine = (r: { volts: number }) => r.volts >= CHARGING_VOLTS;

/** The 12-hour truth with the reason it was refused, if it was. */
export function v12TruthDetail(rest: TruthRest, w: TruthWindow = truthWindow()): { truth: V12Truth | null; refusal: TruthRefusal | null } {
  const no = (refusal: TruthRefusal) => ({ truth: null, refusal });
  if (rest.engineStopS == null) return no('stop-unknown');
  if (rest.stopGapS == null || !(rest.stopGapS <= STOP_MAX_UNCERTAINTY_S)) return no('stop-uncertain');
  const T = rest.engineStopS + w.targetS;
  const lo = T - w.quietBeforeS - w.halfS;
  const hi = T + w.halfS;
  const last = rest.rows.length ? rest.rows[rest.rows.length - 1].epoch_s : -Infinity;
  if (last < hi) return no('rest-ends-in-window');
  const span = rest.rows.filter((r) => r.epoch_s >= lo && r.epoch_s <= hi);
  if (span.some((r) => isLoad(r) || isEngine(r))) return no('load-near-12h');
  if (span.some((r) => excludedFor(r.dq, 'ocv'))) return no('excluded-rows');
  const used = span.filter((r) => r.epoch_s >= T - w.halfS);
  if (used.length < w.minRows) return no('too-few-rows');
  const tempValid = used.every((r) => r.tempValidC != null && Number.isFinite(r.tempValidC));
  return {
    truth: {
      volts: median(used.map((r) => r.volts))!,
      volts25: tempValid ? median(used.map((r) => ocvAt25C(r.volts, r.tempValidC!))) : null,
      tempC: tempValid ? median(used.map((r) => r.tempValidC)) : null,
      tempValid,
      n: used.length,
      atS: T,
    },
    refusal: null,
  };
}

/** The 12-hour truth, or null (see the header for every refusal). */
export function v12Truth(rest: TruthRest): V12Truth | null {
  return v12TruthDetail(rest).truth;
}

export interface SocTruth { soc: number; volts: number; tempC: number }

/**
 * State of charge at the 12-hour truth: socFromOcv(V12, chemistry, T12). Null when there is no V12, when
 * any row used lacks a valid temperature ('temperature-invalid'), or for a chemistry with no curve.
 */
export function socTruthDetail(rest: TruthRest, chem: Chemistry): { truth: SocTruth | null; refusal: TruthRefusal | 'temperature-invalid' | 'no-chemistry' | null } {
  const v = v12TruthDetail(rest);
  if (!v.truth) return { truth: null, refusal: v.refusal };
  if (!isChemistry(chem)) return { truth: null, refusal: 'no-chemistry' };
  if (!v.truth.tempValid || v.truth.tempC == null) return { truth: null, refusal: 'temperature-invalid' };
  return { truth: { soc: socFromOcv(v.truth.volts, chem, v.truth.tempC), volts: v.truth.volts, tempC: v.truth.tempC }, refusal: null };
}

export function socTruth(rest: TruthRest, chem: Chemistry): SocTruth | null {
  return socTruthDetail(rest, chem).truth;
}

/** The causal raw window before a horizon (study features.py: the 10-minute quiet median). */
export const RAW_HORIZON_WINDOW_S = 600;

const emaCache = new WeakMap<TruthRest, EmaSegment[]>();

/**
 * What a method could read at h hours after the engine stopped.
 * - 'raw': the median of the quiet rows in (t_h - 10 min, t_h]; null if any load row is in that window or
 *   fewer than 3 quiet rows (causal: only rows at or before t_h).
 * - 'ema': the app's own 10-minute EMA (ocvEma + emaAt) over the rest's rows, as it stood at t_h.
 * Null without an engine stop, or when the rest's log ends before t_h.
 */
export function horizonValue(rest: TruthRest, h: number, kind: 'raw' | 'ema'): number | null {
  if (rest.engineStopS == null || !Number.isFinite(h)) return null;
  const tH = rest.engineStopS + h * 3600;
  const last = rest.rows.length ? rest.rows[rest.rows.length - 1].epoch_s : -Infinity;
  if (last < tH) return null;
  if (kind === 'raw') {
    const w = rest.rows.filter((r) => r.epoch_s > tH - RAW_HORIZON_WINDOW_S && r.epoch_s <= tH);
    if (w.some((r) => isLoad(r))) return null;
    const q = w.filter((r) => !isEngine(r));
    return q.length >= 3 ? median(q.map((r) => r.volts)) : null;
  }
  let segs = emaCache.get(rest);
  if (!segs) {
    segs = ocvEma(rest.rows.map((r) => ({ epochS: r.epoch_s, volts: r.volts, amps: r.amps })));
    emaCache.set(rest, segs);
  }
  return emaAt(segs, tH)?.volts ?? null;
}
