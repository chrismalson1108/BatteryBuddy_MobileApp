/**
 * The 6-hour projection of the 12-hour voltage (plan B3.1, OCV-2; study
 * 2026-10-20 section 4; amendments C19, C36).
 *
 *   V12_hat = EMA(stop + 6 h) + 6 h x S60,  S60 = EMA(6 h) - EMA(5 h) per hour
 *
 * A straight line through the last hour of the 10-minute average, read at
 * 12 h after the engine stopped. Nothing is fitted: the multiplier is the
 * time left to 12 h. Raw terminal volts - not 25 °C, not the settled OCV.
 *
 * ⚠️ IT IS NEVER PRIMARY, NEVER A PERCENTAGE, AND NEVER FEEDS ANYTHING THAT
 * COUNTS. Not a seed, an anchor, the SoC gate, a history dot or a headline
 * (C19/C20/C36 and the plan's refusals). __tests__/ocvProjection.test.ts scans
 * socEstimation, sohEstimation, store, restReadings, history, alerts,
 * crankAnchors, fleetCharge, fleetHealth, methodsSoc and parasitic and fails
 * if any of them imports this module. The one place it appears is the
 * comparison panel (methodsRest.restVoltageMethods), as a non-primary row.
 *
 * ⚠️ AND IT SHOWS A VALUE ONLY WHEN THIS BATTERY HAS EARNED IT. The study's
 * fixed domain (slope -19..-11 mV/h, 12.64-12.75 V, 32.5-43.5 °C) was
 * 733a's. Instead the projection is checked, rest by rest, against this
 * battery's own earlier rests that look like this one (same disturbance
 * class, board temperature within 5 °C, slope within 4 mV/h, voltage within
 * 40 mV): at least 5 of them, every one within 23 mV of its own measured
 * 12-hour voltage. Only then is the value shown, with a band from their RMS
 * (one-sided 95 % chi-square upper bound, floor 23 mV). A car without the
 * +5 h wake ('clean') is validated separately; 733a has none today.
 *
 * Where each number comes from (plan B3.1 Derivation):
 *  - 6 h horizon, 60-minute window, 90-minute age guard: chosen on the same
 *    10 rests the projection was scored on (disclosed).
 *  - 300 s pause position: the validated +5 h pauses start 5.001-5.018 h
 *    after the stop, rounded up to 5 minutes. The pause rule cut the
 *    position sweep from 110 to 31 accepted cases of 170 (study domain
 *    guard) and the worst error from 47.3 to 37.3 mV.
 *  - Neighbour limits (5 °C, 4 mV/h, 40 mV): design choices, about 1/6, 1/2
 *    and 2/5 of the validated spans.
 *  - 23 mV floor: 2 x the 11.4 mV bootstrap upper bound of the RMS.
 *  - Slope sanity [-30, -5] mV/h: a rising, flat or collapsing slope is a
 *    disturbance or warming, not relaxation.
 *
 * Pure. Every number is recomputed from the log.
 */
import { REST } from './chemistry';
import { DQ_POLICY, boundaries, isDqKind, type DqAnnotation, type DqKind } from './dataQuality';
import { frozenRuns, ocvTempValid, type TempRow } from './frozenTemp';
import { measured12h, type RestPoint } from './ocvFit';
import { emaAt, ocvEma } from './ocvEma';
import { voltsTerms } from './bands';
import { qualify, type Cap, type DomainContext, type Qualified, type Term } from './qualifier';
import { TRUE_REST_S } from './restClock';

/* ------------------------------------------------------------ constants (ratchet-pinned) */

/** Evaluated once, at 6 h after the engine stop. */
export const PROJECTION_AT_S = 21600;
/** The slope window: EMA(6 h) - EMA(5 h). */
export const PROJECTION_WINDOW_S = 3600;
/** The straight line runs this far: to 12 h. Nothing fitted. */
export const PROJECTION_K_S = TRUE_REST_S - PROJECTION_AT_S;
/** A restarted EMA run must be this old at 6 h: the 60-minute window plus the 30-minute recovery. Lower is looser. */
export const PROJECTION_MIN_RUN_S = PROJECTION_WINDOW_S + REST.minSeconds;
/** The engine stop must be known to this. Higher is looser. */
export const PROJECTION_MAX_STOP_GAP_S = 30;
/** No hole in the log longer than this up to 6 h. Higher is looser. */
export const PROJECTION_MAX_LOG_GAP_S = 300;
/** A logged current at or above this is the front end at its rail, not a load. Higher is looser. */
export const PROJECTION_RAIL_A = 1000;
/** A disturbance in [t5 - this, t6] must start in [t5, t5 + PROJECTION_PAUSE_START_MAX_S]. Lower is looser. */
export const PROJECTION_PAUSE_GUARD_S = 1800;
/** The validated pauses start 5.001-5.018 h after the stop: rounded up to 5 minutes. Higher is looser. */
export const PROJECTION_PAUSE_START_MAX_S = 300;
/** S60 must lie in this range (V/h). Wider is looser. */
export const PROJECTION_SLOPE_SANE_V_PER_H = [-0.030, -0.005] as const;
/** Neighbours needed before a value is shown. Lower is looser. */
export const PROJECTION_NB_MIN = 5;
/** Neighbour box: board temperature at 6 h (°C), slope (V/h), EMA at 6 h (V). Larger is looser. */
export const PROJECTION_NB_DT_C = 5;
export const PROJECTION_NB_DS_V_PER_H = 0.004;
export const PROJECTION_NB_DV = 0.040;
/** Every neighbour within this of its own 12-hour voltage, and the band's floor. Higher is looser. */
export const PROJECTION_BAND_FLOOR_V = 0.023;
/**
 * Lower 2.5 % quantiles of chi-square with n degrees of freedom, linear
 * between keys (standard tables). sqrt(n / q) is the one-sided 95 % upper
 * bound factor on an RMS from n errors. Beyond the last key the last key's
 * factor is used (larger than the true one, so the band only widens).
 */
export const CHI2_025: Readonly<Record<number, number>> = {
  5: 0.831, 6: 1.237, 7: 1.690, 8: 2.180, 9: 2.700, 10: 3.247, 12: 4.404, 15: 6.262, 20: 9.591, 30: 16.791,
};

/* ------------------------------------------------------------ types */

export type ProjectionRefusal =
  // 1. the stop
  | 'no-stop' | 'stop-gap'
  // 2. age
  | 'too-early'
  // 3. the log up to 6 h
  | 'log-gap' | 'rail' | 'wake-at-6h'
  // 4. the EMA
  | 'no-ema' | 'window-broken' | 'run-too-young'
  // 5. where the disturbances fall
  | 'pause-in-window'
  // 6. the slope
  | 'slope-not-falling'
  // 7. the temperature
  | 'temp-invalid'
  // 8. this battery's comparable earlier rests
  | 'too-few-comparable' | 'comparable-outside-band';

/** 'start-pause': one logged disturbance starting in [t5, t5 + 5 min] (733a's +5 h wake). 'clean': none near the window. */
export type DisturbanceClass = 'clean' | 'start-pause';

/** What a rest gives the projection: buildRests' Rest satisfies it. */
export interface ProjectionRest {
  startS: number;
  engineOff: boolean;
  stopGapS?: number | null;
  rows: ReadonlyArray<{ epoch_s: number; volts: number; amps: number; temp_c: number | null }>;
}

/** Steps 1-7: everything that depends on this rest alone. */
export interface ProjectionInputs {
  /** The engine stop (rest.startS) when it was observed, else null. */
  stopS: number | null;
  /** stop + 6 h. */
  atS: number | null;
  emaAtH: number | null;
  emaBack: number | null;
  slopeVPerH: number | null;
  tempAtH: number | null;
  disturbanceClass: DisturbanceClass | null;
  /** EMA6 + 6 h x S60, set from step 5 on: shown only for refusals 7-8 (C19), never a value. */
  formulaVolts: number | null;
  /** The first of steps 1-7 that refused, or null when all passed. */
  refusal: ProjectionRefusal | null;
}

/** [lowest, highest] of one neighbour coordinate. */
export type Span = readonly [number, number];

/**
 * The comparable earlier rests and their errors. `span`: the range the
 * neighbours' own T6 / S60 / EMA6 cover (null with none). An accepted rest
 * lies within 5 °C / 4 mV/h / 40 mV of EACH neighbour, but may still lie
 * beyond the range they span together; qualifiedProjection then adds
 * `outside-validated-domain` (plan B3.1: "outside the neighbour box").
 */
export interface ProjectionNeighbours {
  n: number; rmsV: number; maxAbsV: number;
  span?: { tempC: Span; slopeVPerH: Span; emaV: Span } | null;
}

export interface Projection12h extends Omit<ProjectionInputs, 'refusal'> {
  /**
   * Data-quality kinds excluding 'current' that overlap [stop, 6 h] (the
   * 2026-10-18 GROUND_TEST window, RAIL, BOOT_BURST, INSTALL_CHANGE): the
   * projection judged loads on that current channel, so the row says so.
   * Empty when none, or when no annotations were given.
   */
  currentFlags: DqKind[];
  /** The projected raw volts at 12 h. NULL ON EVERY REFUSAL; formulaVolts never reaches it. */
  volts: number | null;
  /** The comparable earlier rests and their errors (null before step 8). */
  neighbours: ProjectionNeighbours | null;
  /** max(23 mV, 2 x RMS x sqrt(n / chi2_0.025(n))), only on an accepted value. */
  bandV: number | null;
  refusal: ProjectionRefusal | null;
}

const isLoad = (a: number) => Number.isFinite(a) && Math.abs(a) >= REST.currentThresholdA;
const median = (xs: readonly number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
};

/* ------------------------------------------------------------ steps 1-7 */

/**
 * Steps 1-7 of the projection guard; the first that fires is the refusal.
 *  1. The engine stop was observed and stopGapS <= 30 s ('no-stop', 'stop-gap').
 *  2. Rows exist at or after t6 = stop + 6 h ('too-early').
 *  3. Up to t6: no row gap over 300 s ('log-gap'); no |I| >= 1000 A ('rail');
 *     the last row at or before t6 is quiet ('wake-at-6h').
 *  4. The EMA, causal on rows <= t6: emaAt(t6) exists ('no-ema'); emaAt(t5)
 *     exists in the same run ('window-broken' - a wake or a hole restarted
 *     the average inside the hour, so there is no unbroken window; the plan's
 *     "both exist, else no-ema" would call that 'no-ema', and its own pins
 *     (#33, #95 / crank #89) call it 'window-broken'); a restarted run began
 *     at or before t6 - 5400 s ('run-too-young').
 *  5. Every logged disturbance (a run of |I| >= 0.5 A rows) starting in
 *     [t5 - 1800 s, t6] starts in [t5, t5 + 300 s] ('pause-in-window').
 *     formulaVolts is set from here on.
 *  6. S60 in [-30, -5] mV/h ('slope-not-falling').
 *  7. The board temperature at t6 - the median of the quiet rows in
 *     (t6 - 600 s, t6] - is a measurement per frozenTemp.ocvTempValid: every
 *     such row valid, none frozen, the board's stuck flag clear
 *     ('temp-invalid').
 *
 * @param stopGapS  the rest's stop gap (Rest.stopGapS by default)
 * @param tempRows  the log the frozen-run rules judge (default: the rest's own rows up to t6)
 * @param tempStuck the board's TEMP_STUCK flag at the time
 */
export function projectionInputs(
  rest: ProjectionRest, stopGapS?: number | null, tempRows?: readonly TempRow[] | null, tempStuck?: boolean | null,
): ProjectionInputs {
  const out: ProjectionInputs = {
    stopS: null, atS: null, emaAtH: null, emaBack: null, slopeVPerH: null, tempAtH: null,
    disturbanceClass: null, formulaVolts: null, refusal: null,
  };
  const no = (refusal: ProjectionRefusal): ProjectionInputs => ({ ...out, refusal });
  const gap = stopGapS !== undefined ? stopGapS : rest.stopGapS ?? null;
  // 1. the stop
  if (!rest.engineOff || gap == null || !Number.isFinite(gap)) return no('no-stop');
  if (gap > PROJECTION_MAX_STOP_GAP_S) return no('stop-gap');
  const stop = rest.startS;
  const t6 = stop + PROJECTION_AT_S;
  const t5 = t6 - PROJECTION_WINDOW_S;
  out.stopS = stop;
  out.atS = t6;
  // 2. age
  const rows = [...rest.rows].filter((r) => Number.isFinite(r.epoch_s) && Number.isFinite(r.volts))
    .sort((a, b) => a.epoch_s - b.epoch_s);
  if (!rows.some((r) => r.epoch_s >= t6)) return no('too-early');
  // 3. the log up to t6 (causal from here on)
  const upto = rows.filter((r) => r.epoch_s >= stop && r.epoch_s <= t6);
  if (!upto.length) return no('too-early');
  for (let i = 1; i < upto.length; i++) if (upto[i].epoch_s - upto[i - 1].epoch_s > PROJECTION_MAX_LOG_GAP_S) return no('log-gap');
  if (upto[0].epoch_s - stop > PROJECTION_MAX_LOG_GAP_S) return no('log-gap');
  if (upto.some((r) => Number.isFinite(r.amps) && Math.abs(r.amps) >= PROJECTION_RAIL_A)) return no('rail');
  if (isLoad(upto[upto.length - 1].amps)) return no('wake-at-6h');
  // 4. the EMA
  const segs = ocvEma(upto.map((r) => ({ epochS: r.epoch_s, volts: r.volts, amps: r.amps })));
  const e6 = emaAt(segs, t6);
  const e5 = emaAt(segs, t5);
  if (!e6) return no('no-ema');
  if (!e5 || e6.segment !== e5.segment) return no('window-broken');
  if (segs.indexOf(e6.segment) > 0 && e6.segment.startS > t6 - PROJECTION_MIN_RUN_S) return no('run-too-young');
  out.emaAtH = e6.volts;
  out.emaBack = e5.volts;
  out.slopeVPerH = (e6.volts - e5.volts) / (PROJECTION_WINDOW_S / 3600);
  // 5. where the disturbances fall
  const starts: number[] = [];
  let inLoad = false;
  for (const r of upto) {
    const l = isLoad(r.amps);
    if (l && !inLoad) starts.push(r.epoch_s);
    inLoad = l;
  }
  const near = starts.filter((s) => s >= t5 - PROJECTION_PAUSE_GUARD_S && s <= t6);
  out.formulaVolts = e6.volts + (PROJECTION_K_S / 3600) * out.slopeVPerH;
  if (near.some((s) => s < t5 || s > t5 + PROJECTION_PAUSE_START_MAX_S)) return no('pause-in-window');
  out.disturbanceClass = near.length ? 'start-pause' : 'clean';
  // 6. the slope
  const [sLo, sHi] = PROJECTION_SLOPE_SANE_V_PER_H;
  if (!(out.slopeVPerH >= sLo && out.slopeVPerH <= sHi)) return no('slope-not-falling');
  // 7. the temperature at 6 h
  const judge = (tempRows ?? upto).filter((r) => r.epoch_s <= t6)
    .map((r) => ({ epoch_s: r.epoch_s, temp_c: r.temp_c, volts: r.volts }));
  const runs = frozenRuns(judge);
  const win = upto.filter((r) => r.epoch_s > t6 - 600 && r.epoch_s <= t6 && !isLoad(r.amps));
  const ok = win.length > 0 && win.every((r) => ocvTempValid({ tempC: r.temp_c, atS: r.epoch_s, runs, tempStuck }).valid);
  if (!ok) return no('temp-invalid');
  const t6c = median(win.map((r) => r.temp_c as number));
  if (!ocvTempValid({ tempC: t6c, atS: t6, runs, tempStuck }).valid) return no('temp-invalid');
  out.tempAtH = t6c;
  return out;
}

/* ------------------------------------------------------------ step 8 */

/** sqrt(n / chi2_0.025(n)), linear in the table between keys; the last key's factor beyond it. */
export function chi2UpperFactor(n: number): number {
  const keys = Object.keys(CHI2_025).map(Number).sort((a, b) => a - b);
  if (n < keys[0]) return Infinity;
  if (n >= keys[keys.length - 1]) return Math.sqrt(keys[keys.length - 1] / CHI2_025[keys[keys.length - 1]]);
  let i = 0;
  while (n > keys[i + 1]) i++;
  const [a, b] = [keys[i], keys[i + 1]];
  const q = CHI2_025[a] + (CHI2_025[b] - CHI2_025[a]) * (n - a) / (b - a);
  return Math.sqrt(n / q);
}

/**
 * One earlier rest, as step 8 reads it: its steps 1-7, its own measured
 * 12-hour voltage (raw), and the trend segment it lies in (null when a trend
 * boundary falls inside it; such a rest is no neighbour).
 */
export interface EarlierRest { inputs: ProjectionInputs; v12: number | null; segment?: number | null }

/**
 * Step 8, self-validation against this battery's comparable earlier rests.
 * A neighbour passed steps 1-7, has the same disturbance class, a valid
 * temperature at 6 h, a measured raw 12-hour voltage that was already
 * available when this rest reached 6 h (its stop + 12 h 5 min <= this t6),
 * and lies within 5 °C, 4 mV/h and 40 mV of this rest. Then: fewer than 5 ->
 * 'too-few-comparable'; any neighbour with |error| > 23 mV ->
 * 'comparable-outside-band'; otherwise the value is formulaVolts and the band
 * max(23 mV, 2 x RMS x sqrt(n / chi2_0.025(n))).
 */
export function projection12h(cur: ProjectionInputs, earlier: readonly EarlierRest[], curSegment?: number | null): Projection12h {
  const base: Projection12h = { ...cur, currentFlags: [], volts: null, neighbours: null, bandV: null, refusal: cur.refusal };
  if (cur.refusal != null) return base;
  const doneBy = cur.atS!;
  const nb = earlier.filter((e) => {
    const i = e.inputs;
    // ⚠️ NEVER ACROSS A TREND BOUNDARY (plan 4.2: fits must split there): a firmware era, a calibration
    // change, an install change or the ground test makes an earlier rest no evidence about this one.
    const sameSegment = curSegment === undefined || (curSegment != null && e.segment === curSegment);
    return sameSegment && i.refusal == null && i.stopS != null && i.stopS !== cur.stopS
      && i.stopS + TRUE_REST_S + 300 <= doneBy
      && i.disturbanceClass === cur.disturbanceClass && i.tempAtH != null && e.v12 != null && Number.isFinite(e.v12)
      && Math.abs(i.tempAtH - cur.tempAtH!) <= PROJECTION_NB_DT_C
      && Math.abs(i.slopeVPerH! - cur.slopeVPerH!) <= PROJECTION_NB_DS_V_PER_H
      && Math.abs(i.emaAtH! - cur.emaAtH!) <= PROJECTION_NB_DV;
  });
  const errs = nb.map((e) => e.inputs.formulaVolts! - (e.v12 as number));
  const n = errs.length;
  const rmsV = n ? Math.sqrt(errs.reduce((s, x) => s + x * x, 0) / n) : 0;
  const maxAbsV = n ? Math.max(...errs.map(Math.abs)) : 0;
  const range = (xs: number[]): Span => [Math.min(...xs), Math.max(...xs)];
  const span = n ? {
    tempC: range(nb.map((e) => e.inputs.tempAtH!)),
    slopeVPerH: range(nb.map((e) => e.inputs.slopeVPerH!)),
    emaV: range(nb.map((e) => e.inputs.emaAtH!)),
  } : null;
  const neighbours = { n, rmsV, maxAbsV, span };
  if (n < PROJECTION_NB_MIN) return { ...base, neighbours, refusal: 'too-few-comparable' };
  if (maxAbsV > PROJECTION_BAND_FLOOR_V) return { ...base, neighbours, refusal: 'comparable-outside-band' };
  const bandV = Math.max(PROJECTION_BAND_FLOOR_V, 2 * rmsV * chi2UpperFactor(n));
  return { ...base, volts: cur.formulaVolts, neighbours, bandV, refusal: null };
}

/**
 * The raw 12-hour voltage of a rest: the shared truth (ocvFit.measured12h,
 * amendment C20) on its rows from the engine stop. Null without a stop.
 */
export function restV12(rest: ProjectionRest): number | null {
  if (!rest.engineOff) return null;
  const pts: RestPoint[] = rest.rows.map((r) => ({
    t: (r.epoch_s - rest.startS) / 60, volts: r.volts, tempC: r.temp_c, amps: Number.isFinite(r.amps) ? r.amps : null,
  }));
  return measured12h(pts, false).volts;
}

/**
 * The projection for every rest of one battery, prequentially: each rest is
 * checked only against the rests whose 12-hour voltage was measured before it
 * reached 6 h. Returned in the order given.
 *
 * With `annotations` (the phone's data-quality annotations for this device):
 *  - neighbours never cross a trend boundary (dataQuality.boundaries: the
 *    early-firmware era, a calibration or install change, the ground test);
 *    a rest with a boundary inside [stop, stop + 12 h 5 min] is nobody's
 *    neighbour, and one with a boundary before its 6 h has none;
 *  - each result lists the kinds excluding 'current' that overlap its first
 *    6 h (currentFlags), so the 2026-10-18 ground test is flagged wherever
 *    the projection judged loads on that current channel.
 */
export function projectionsForRests(
  rests: readonly ProjectionRest[],
  opts: { tempRows?: readonly TempRow[] | null; annotations?: readonly DqAnnotation[] | null; deviceId?: string } = {},
): Projection12h[] {
  const inputs = rests.map((r) => projectionInputs(r, undefined, opts.tempRows ?? null));
  const anns = opts.annotations ?? null;
  const devId = opts.deviceId ?? anns?.[0]?.device_id ?? '';
  const bs = anns ? boundaries(anns, devId) : null;
  const segOf = (fromS: number, toS: number): number | null => {
    if (!bs) return 0;
    const i = bs.filter((b) => b <= fromS).length;
    return bs.some((b) => b > fromS && b <= toS) ? null : i;
  };
  const earlier: EarlierRest[] = rests.map((r, i) => ({
    inputs: inputs[i],
    v12: inputs[i].refusal == null ? restV12(r) : null,
    segment: inputs[i].stopS == null ? null : segOf(inputs[i].stopS!, inputs[i].stopS! + TRUE_REST_S + 300),
  }));
  return inputs.map((cur) => {
    const seg = cur.stopS == null ? null : segOf(cur.stopS, cur.atS!);
    const p = projection12h(cur, earlier, bs ? seg : undefined);
    if (!anns || cur.stopS == null) return p;
    const flags = [...new Set(anns.filter((a) => a.device_id === devId && a.retracted_at == null && isDqKind(a.kind)
      && DQ_POLICY[a.kind].purposes.includes('current')
      && a.from_s <= cur.atS! && (a.to_s == null || a.to_s >= cur.stopS!)).map((a) => a.kind as DqKind))];
    return { ...p, currentFlags: flags };
  });
}

/* ------------------------------------------------------------ display */

/** The refusals after which the formula value may be SHOWN, marked not accepted (C19: 7 and 8 only, never 6). */
export const PROJECTION_SHOW_FORMULA_ON: readonly ProjectionRefusal[] = ['temp-invalid', 'too-few-comparable', 'comparable-outside-band'];

/** Why the projection gave no value, in words. */
export const PROJECTION_REFUSAL_TEXT: Readonly<Record<ProjectionRefusal, string>> = {
  'no-stop': 'the engine stop was not seen in the log',
  'stop-gap': 'the engine stop is not known to within 30 s',
  'too-early': 'not yet 6 h since the engine stopped',
  'log-gap': 'the log has a hole of more than 5 minutes before 6 h',
  'rail': 'the current channel hit its rail before 6 h',
  'wake-at-6h': 'something was drawing current at 6 h',
  'no-ema': 'there is no 10-minute average at 6 h (a wake-up or a hole in the log ended it)',
  'window-broken': 'a wake-up restarted the 10-minute average inside the last hour before 6 h',
  'run-too-young': 'the 10-minute average restarted less than 90 minutes before 6 h',
  'pause-in-window': 'something drew current in the 90 minutes before 6 h, outside the first 5 minutes of the hour',
  'slope-not-falling': 'the voltage was not falling at a relaxing rate (5-30 mV/h) over the last hour',
  'temp-invalid': 'the board temperature at 6 h was not measured',
  'too-few-comparable': 'fewer than 5 earlier rests of this battery like this one have been checked against their 12-hour reading',
  'comparable-outside-band': 'an earlier rest of this battery like this one missed its 12-hour reading by more than 23 mV',
};

/**
 * The projection's comparison-panel caveat (plan B3.1). The band is the one
 * this rest earned (±{bandV} mV), or the floor when it has none.
 */
export function projectionCaveat(p: Pick<Projection12h, 'bandV'> | null): string {
  const band = Math.round(((p?.bandV ?? PROJECTION_BAND_FLOOR_V) * 1000));
  return 'Straight line through the last hour of the 10-minute average, read at 12 h after the engine stopped. '
    + 'Shown only when at least 5 earlier rests of this battery like this one (board temperature ±5 °C, slope ±4 mV/h, '
    + `voltage ±40 mV) were checked against their 12-hour reading and all fell within ±23 mV; band ±${band} mV. `
    + 'Developed on one car (2015 Camry, short wake at +5 h), October 2026. Raw volts at 12 h - not the settled OCV, '
    + 'which keeps falling - and the voltage channel has not been checked against a meter (±31-63 mV possible).';
}

/**
 * Does an accepted projection lie beyond the range its neighbours span, in
 * board temperature, slope or EMA at 6 h? Then the band was validated on
 * rests all on one side of it: an extrapolation of the validation, not an
 * interpolation. False with no value or no span.
 */
export function outsideNeighbourSpan(p: Pick<Projection12h, 'volts' | 'neighbours' | 'tempAtH' | 'slopeVPerH' | 'emaAtH'>): boolean {
  const sp = p.neighbours?.span;
  if (p.volts == null || !sp) return false;
  const out = (x: number | null, [lo, hi]: Span) => x == null || !Number.isFinite(x) || x < lo || x > hi;
  return out(p.tempAtH, sp.tempC) || out(p.slopeVPerH, sp.slopeVPerH) || out(p.emaAtH, sp.emaV);
}

/**
 * The accepted projection, qualified as rest_volts (plan B3.1 PRE-5): the
 * method error ± bandV (provenance 'projection-method-error') and the
 * voltage gain, cap `projection` (Estimated at best), and
 * `outside-validated-domain` (Rough) when the rest lies beyond the range its
 * neighbours span (outsideNeighbourSpan: the plan's "outside the neighbour
 * box") or, when the caller gives a domain, outside the box the projection
 * was developed on. Withheld when there is no value. NEVER A PERCENTAGE.
 */
export function qualifiedProjection(p: Projection12h, ctx: { voltsCalibrated: boolean; domain?: DomainContext }): Qualified {
  const caps: Cap[] = ['projection'];
  const terms: Term[] = [];
  if (outsideNeighbourSpan(p)) caps.push('outside-validated-domain');
  if (p.volts != null && p.bandV != null) {
    terms.push({ id: 'projection-method-error', label: 'Projection error on this battery\'s comparable rests', kind: 'bound', lo: p.bandV, hi: p.bandV, resolved: true });
    const vt = voltsTerms({ voltsCalibrated: ctx.voltsCalibrated, volts: p.volts, isEma: false });
    terms.push(...vt.terms);
    caps.push(...vt.caps);
  }
  const q = qualify('rest_volts', p.volts, terms, caps, ctx.domain ? { domain: ctx.domain } : undefined);
  return p.volts == null && p.refusal ? { ...q, reason: PROJECTION_REFUSAL_TEXT[p.refusal] } : q;
}
