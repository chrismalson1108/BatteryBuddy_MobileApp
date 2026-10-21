/**
 * Estimating the 12-hour rested open-circuit voltage without waiting 12 hours,
 * several ways at once, so they can be argued with.
 *
 * ⚠️ NOTHING HERE PICKS A WINNER. Chris, 2026-09-27: "include many different
 * methods that we could read for the open circuit voltage, since we're just now
 * testing... we can then compare and contrast all of the different algorithms
 * to see which one is more accurate." The app already does this for SoC, SoH
 * and temperature normalisation; OCV is the one that most needed it, because
 * the shipped method is provably the wrong model and was still the only number
 * on screen.
 *
 * ⚠️ AND NOTHING IS STORED. Every estimate is recomputed from `samples`, which
 * are already logged every 10 s through a rest and already synced. That means a
 * method added later can be scored against rests recorded BEFORE it existed -
 * which is the whole point of a comparison you intend to settle with data. A
 * table of frozen estimates would only ever score the methods that were
 * implemented on the day.
 */

import { OCV_TEMPCO_V_PER_C, REST } from './chemistry';
import { frozenRuns, ocvTempValid } from './frozenTemp';
import { MIN_PLAUSIBLE_VOLTS } from './plausibility';
import { CHARGING_VOLTS } from '../device/contract';

/**
 * One logged sample during a rest. `t` is MINUTES since the engine stopped.
 *
 * `amps` (plan B3.1, OCV-3): the logged current, or null/absent when the row
 * has none (counted as quiet, as restReadings' isLoad does). A row with
 * |amps| >= REST.currentThresholdA, and every row within REST.minSeconds
 * after one, is left out of every window and fit (quietPoints).
 *
 * `tempValid` (plan B1.6/B3.1): false when tempC is not a measurement (a
 * frozen run, a stuck flag, a temperature annotation). Absent means "valid
 * if finite". A row whose temperature is not valid has no 25 °C value
 * (at25C returns null) and is left out of every 25 °C computation.
 */
export interface RestPoint {
  t: number;
  volts: number;
  tempC: number | null;
  amps?: number | null;
  tempValid?: boolean;
  /**
   * A load row that is the car SHUTTING DOWN after an observed engine stop
   * known to 30 s: a row of the first load event, if it begins within 60 s
   * of the stop, under 5 min (OCV_SHUTDOWN_START_MAX_S,
   * OCV_SHUTDOWN_EXEMPT_END_S). Set only by restPointsFrom with
   * `stopObserved` and `stopGapS`. The row itself is still left out of
   * every window and fit, but it does not start the 30-minute recovery
   * exclusion (quietPoints), because the CDR windows run from the engine stop
   * with the shutdown in them (plan D5, D46: no restart after the shutdown
   * steps).
   */
  shutdown?: boolean;
}

export interface OcvEstimate {
  id: string;
  label: string;
  /**
   * The 12-hour value this row gives, in the space `space` names: 25 °C for
   * the fits and 'cdr-aitken-25c' and 'measured-12h-25c'; raw terminal volts
   * for 'cdr-aitken-raw' (the board's method) and 'measured-12h'.
   */
  volts: number | null;
  /**
   * 'raw' (terminal volts) or '25c' (normalised with the point tempco). A raw
   * row is only ever compared with the raw truth, a 25 °C row with the 25 °C
   * truth (plan B3.1). Named `space`, not `basis` as the plan sketch has it:
   * `basis` is already this row's one-line description.
   */
  space: 'raw' | '25c';
  /** 'method' predicts the 12-hour value; 'truth' is the measured 12-hour value the methods are compared with. */
  role: 'method' | 'truth';
  /** Why the row has no value when the reason is not simply "too early": 'temperature-invalid', or a truth refusal. */
  refusal?: string | null;
  basis: string;
  caveat: string;
  /** Rest needed before this method will answer at all, in minutes. */
  needsMinutes: number;
  /** RMS of the fit residual in mV, where the method fits a curve. */
  fitRmsMv?: number | null;
  /** The CDR rows only: the window averages it computed, and why it refused. */
  cdr?: CdrWorkings;
  /**
   * A 25 °C row with a value only: the measured temperatures its points were
   * corrected from (B3.1 review round 1, finding 3). methodsRest turns it
   * into the OCV tempco term (bands.tempcoTerm), which every 25 °C row
   * carries.
   */
  tempSpan?: TempSpan | null;
}

/**
 * The range of measured temperatures a 25 °C value was corrected from, and
 * the earliest of its points in hours since the stop (which picks the
 * battery-board gap box: the early one is the wider). The tempco term is
 * linear in the temperature, so its extremes over the points lie at minC and
 * maxC.
 */
export interface TempSpan { minC: number; maxC: number; fromH: number }

/** TempSpan of the points with a measured temperature, or null when there are none. */
function tempSpanOf(pts: readonly RestPoint[]): TempSpan | null {
  let minC = Infinity;
  let maxC = -Infinity;
  let fromT = Infinity;
  for (const p of pts) {
    if (!tempOk(p)) continue;
    const c = p.tempC as number;
    if (c < minC) minC = c;
    if (c > maxC) maxC = c;
    if (p.t < fromT) fromT = p.t;
  }
  return Number.isFinite(minC) ? { minC, maxC, fromH: fromT / 60 } : null;
}

/** The horizon every method is asked to predict. The CDR's own target. */
export const OCV_TARGET_MINUTES = 12 * 60;

/**
 * The 12-hour TRUTH's window, ONE definition for the app and the backtest
 * harness (plan 2026-10-20 amendment C20). The truth is the median of the
 * quiet readings within OCV_TRUTH_HALF_WINDOW_MIN of OCV_TARGET_MINUTES after
 * the engine stopped, and it is refused when any load lies in
 * [T - OCV_TRUTH_QUIET_BEFORE_MIN - OCV_TRUTH_HALF_WINDOW_MIN, T + OCV_TRUTH_HALF_WINDOW_MIN]
 * or fewer than OCV_TRUTH_MIN_ROWS quiet readings are in the window.
 *
 * ⚠️ WHY THE QUIET-BEFORE RULE. A wake-up pulls the terminal down 70-90 mV
 * and it takes tens of minutes to come back (REST.minSeconds); a truth taken
 * inside that recovery scores every method against the wake-up, not the
 * battery. test-support/backtest/truth.ts imports these, so the harness can
 * never score against a truth the app itself would refuse.
 */
export const OCV_TRUTH_HALF_WINDOW_MIN = 5;
export const OCV_TRUTH_QUIET_BEFORE_MIN = 30;
export const OCV_TRUTH_MIN_ROWS = 3;

/**
 * 25 °C computations (window averages, the curve fits, the 25 °C truth) leave
 * out every point whose temperature is not a measurement, and REFUSE
 * ('temperature-invalid') when more than this fraction of a window's points,
 * or of a fit's, had to be left out (plan B3.1). Higher is looser.
 */
export const OCV_25C_MAX_EXCLUDED_FRACTION = 0.10;
/** A curve fit needs this many points (at t >= 5 min) after every exclusion. Lower is looser. */
export const OCV_FIT_MIN_POINTS = 20;

/** Is this point's temperature a measurement (finite, and not marked invalid)? */
export function tempOk(p: Pick<RestPoint, 'tempC' | 'tempValid'>): boolean {
  return p.tempValid !== false && p.tempC != null && Number.isFinite(p.tempC);
}

const isLoadPoint = (p: RestPoint) => p.amps != null && Number.isFinite(p.amps) && Math.abs(p.amps) >= REST.currentThresholdA;

/**
 * THE CAR'S OWN SHUTDOWN DRAW (B3.1 review round 1, finding 1). After an
 * OBSERVED engine stop the car draws current for a minute or two: on every
 * one of 733a's 13 primary rests a peak of 1.9-16.8 A, its last row at or
 * above 0.5 A 0.17-1.85 min after the stop. That draw is the load the
 * CDR's windows are timed from ("minutes since the load came off", the first
 * five discarded as the settle), and plan D5 / D46 keep the CDR's t = 0 at
 * the engine stop with no restart after it (restarting was measured as a
 * loosening: 3 rests published 118-175 mV high). So its rows are left out of
 * every window and fit, but they do NOT start the 30-minute recovery
 * exclusion a wake does (quietPoints). Treating it as a wake emptied the
 * 5-25 min window on all 13 primary rests, and both CDR rows refused on every
 * one of them.
 *
 * ⚠️ ONLY THE FIRST LOAD EVENT, ONLY WHEN IT BEGINS AT THE STOP, ONLY AFTER
 * A STOP KNOWN TO 30 s, AND ONLY ITS ROWS IN THE DISCARDED SETTLE (B3.1
 * review round 2, fix 1). The shutdown is the first load event after the
 * stop (load rows merged while each is within OCV_LOAD_MERGE_S of the last,
 * as restReadings merges them), provided
 *   - the stop is known to OCV_SHUTDOWN_MAX_STOP_GAP_S (30 s, the
 *     projection's known-stop rule): with a wider gap t = 0 is only the first
 *     row, and a load "at 0 s" may be minutes after the real stop;
 *   - the event begins within OCV_SHUTDOWN_START_MAX_S (60 s) of the stop:
 *     on 733a every observed-stop draw begins at 0 s but one (#3, 20 s), so
 *     a first event that begins later is not this draw. The Falcon logs no
 *     draw at all after its stops (its first loads come 94-104 min later):
 *     on a car like that a wake in the first minutes would otherwise be
 *     taken for the shutdown, and its recovery let into the 5-25 min window
 *     (probe: 733a #78 with its draw's current under 0.5 A answered both CDR
 *     rows, +130 mV raw and +105 mV at 25 °C above the 12-hour truth);
 *   - and only its rows before the end of the CDR's discarded settle
 *     (OCV_SHUTDOWN_EXEMPT_END_S = OCV_WINDOWS_MIN[0][0], 5 min) are exempt.
 * Its rows from 5 min on, and EVERY later event however early, start the
 * recovery exclusion like any wake. #78's 2.8 A step at 6.62 min, 5.8 min
 * after its shutdown draw ended, is a wake inside the 5-25 min window: its
 * CDR rows are refused 'load-excluded'.
 *
 * OCV_SHUTDOWN_S (10 min) is kept for restReadings' wake NOTE ("something
 * drew current N times"), which leaves out every load that begins in the
 * first 10 minutes: that note counts wakes for a sentence, while the bounds
 * above decide which readings a 12-hour value may use, so they are the
 * stricter reading. restReadings' SHUTDOWN_S reads this constant. Higher is
 * looser (more loads escape the wake note).
 */
export const OCV_SHUTDOWN_S = 10 * 60;

/**
 * The first load event is the car's shutdown draw only if it begins this
 * soon after the stop (B3.1 review round 2, fix 1). 733a's observed-stop
 * draws all begin at 0 s, #3 at 20 s; the Falcon logs none. Higher is looser
 * (a wake in the first minutes is taken for the shutdown).
 */
export const OCV_SHUTDOWN_START_MAX_S = 60;

/**
 * The stop must be known to this many seconds (last charging row to the
 * rest's first row) before any draw is exempt: ocvProjection's
 * PROJECTION_MAX_STOP_GAP_S and the harness's engineStopKnown (30 s), written
 * out here because ocvProjection imports this module; ocvCdrWorkings.test
 * pins the equality. Every primary 733a rest's gap is 10 s. Higher is looser.
 */
export const OCV_SHUTDOWN_MAX_STOP_GAP_S = 30;

/**
 * The shutdown draw's rows are exempt only before the end of the CDR's
 * discarded settle, OCV_WINDOWS_MIN[0][0] (5 min): that is the rationale for
 * the exemption (the draw lies in the first five minutes, which no window
 * uses). A draw that runs on into the 5-25 min window is a load inside it,
 * and from 5 min on its rows start the 30-minute recovery exclusion (733a
 * #88 to 7.4 min, #92 to 9.2 min). Higher is looser.
 */
export const OCV_SHUTDOWN_EXEMPT_END_S = 5 * 60;

/**
 * Load rows this close together are one load event: restReadings'
 * LOAD_MERGE_S, which reads this constant (a wake lasts a minute or two and
 * the log can miss a row of it). Used here only to find where the shutdown
 * draw ends (OCV_SHUTDOWN_EXEMPT_END_S). Higher is looser (a later load can join the
 * shutdown event).
 */
export const OCV_LOAD_MERGE_S = 120;

/**
 * The longest gap between the last charging row and the rest's first row for
 * the engine stop to count as observed: restClock.LOG_GAP_S (20 min), the
 * same rule as restReadings.parkedPeriods' engineOff. Written out here
 * because restClock imports this module; ocvTruth.test pins the equality.
 * Higher is looser.
 */
export const OCV_STOP_OBSERVED_MAX_GAP_S = 20 * 60;

/**
 * A CDR window that lost more than this fraction of its logged readings to
 * loads is refused 'load-excluded': every load row inside the window counts
 * as lost (a shutdown-draw row included - the exemption only spares the rows
 * AFTER the draw from the recovery rule), and so does every row within 30
 * minutes after a wake. On a relaxing curve a part-window mean is biased, and
 * the formula needs three 20-minute means of a resting battery. The same 10 %
 * the 25 °C rule allows. Higher is looser.
 */
export const OCV_WINDOW_MAX_LOAD_EXCLUDED_FRACTION = 0.10;

/** A shutdown row honoured only while its own t is under OCV_SHUTDOWN_EXEMPT_END_S (5 min), whoever marked it. */
const isShutdownPoint = (p: RestPoint) => p.shutdown === true && p.t >= 0 && p.t * 60 < OCV_SHUTDOWN_EXEMPT_END_S;

/**
 * The points a window or a fit may use: not a load (|I| >= 0.5 A), and not
 * within REST.minSeconds (30 min) after one - a wake-up pulls the terminal
 * down 70-90 mV and it takes tens of minutes to come back. t is still
 * measured from the engine stop. Points with no current reading count as
 * quiet (plan B3.1: "both screens exclude rows with |I| >= 0.5 A, and rows
 * within REST.minSeconds after one, from fits and windows").
 *
 * ⚠️ EXCEPT THE CAR'S OWN SHUTDOWN DRAW. A row marked `shutdown` (only
 * restPointsFrom with `stopObserved` and a stop gap of at most 30 s marks
 * one: the first load event, if it begins within 60 s of the stop, its rows
 * under 5 min) is left out itself but starts no recovery exclusion
 * (plan D5, D46). With the stop unknown nothing is marked and the literal
 * rule applies to every load.
 */
export function quietPoints(rest: readonly RestPoint[]): RestPoint[] {
  const asc = [...rest].sort((a, b) => a.t - b.t);
  const out: RestPoint[] = [];
  let lastLoadT: number | null = null;
  for (const p of asc) {
    if (isLoadPoint(p)) { if (!isShutdownPoint(p)) lastLoadT = p.t; continue; }
    if (lastLoadT != null && (p.t - lastLoadT) * 60 < REST.minSeconds) continue;
    out.push(p);
  }
  return out;
}

/**
 * ⚠️ CORRECT TO 25 C BEFORE FITTING, NOT AFTER. The board cools by 13 C
 * across the first two hours of a rest, so an uncorrected curve is a
 * relaxation with a thermal ramp laid over it, and no relaxation model fits
 * that cleanly.
 *
 * ⚠️ THE SIGN OF THE COEFFICIENT CHANGED UNDER THIS FUNCTION (D1, 2026-10-01).
 * The 4.7 mV out-of-sample improvement measured on the 2026-09-27 rest was
 * obtained with the old NEGATIVE coefficient (-0.0022 V/C), and that one
 * fixture does empirically favour it - which is what a board-air sensor
 * lagging the electrolyte looks like, not evidence about the electrolyte.
 * The fact-checked research value is +0.0013 V/C (chemistry.ts), chosen
 * pending a two-temperature measurement on one battery. Every method here
 * inherits it, so the corrected-curve rows move together and stay comparable.
 */
export function at25C(p: Pick<RestPoint, 'volts' | 'tempC' | 'tempValid'>): number | null {
  // ⚠️ NO 25 °C VALUE WITHOUT A MEASURED TEMPERATURE (plan B1.6 D6, B3.1).
  // This used to return the raw volts for a null temperature, so a row with
  // no temperature was averaged into a "25 °C" figure as if it were at 25 °C.
  if (!tempOk(p)) return null;
  return p.volts - OCV_TEMPCO_V_PER_C * ((p.tempC as number) - 25);
}

/** One window over the quiet points in [a, b) minutes. */
interface WindowResult { volts: number | null; n: number; tempRefused: boolean }

/**
 * Mean of the quiet points in [a, b) minutes (raw), or of their 25 °C values
 * (corrected). Corrected: points without a measured temperature are left out,
 * and the window is refused (tempRefused) when more than
 * OCV_25C_MAX_EXCLUDED_FRACTION of its points had to be.
 */
function window(rest: readonly RestPoint[], a: number, b: number, corrected: boolean): WindowResult {
  const pts = rest.filter((p) => p.t >= a && p.t < b);
  if (!corrected) {
    return { volts: pts.length ? pts.reduce((s, p) => s + p.volts, 0) / pts.length : null, n: pts.length, tempRefused: false };
  }
  const vs = pts.map(at25C).filter((v): v is number => v != null);
  const excluded = pts.length - vs.length;
  const tempRefused = pts.length > 0 && excluded > OCV_25C_MAX_EXCLUDED_FRACTION * pts.length;
  return { volts: !tempRefused && vs.length ? vs.reduce((s, v) => s + v, 0) / vs.length : null, n: vs.length, tempRefused };
}

/**
 * The CDR's three-window extrapolation.
 *
 * ⚠️ THIS IS AITKEN'S DELTA-SQUARED, WHICH IS THE ASYMPTOTE OF A SINGLE
 * EXPONENTIAL. Lead-acid relaxation is not one - on the 2026-09-27 rest the
 * ratio of successive window drops ROSE (0.368 then 0.511) where a single
 * exponential holds it constant, and a single exponential leaves a 2.79 mV RMS
 * residual against a power law's 0.46 mV. So it returns the asymptote of the
 * FAST component and sits above the truth: it predicted 12.2762 V and the
 * battery went through that at 78 minutes.
 *
 * ⚠️ ITS DENOMINATOR IS A SECOND DIFFERENCE OF A FLATTENING CURVE, so it gets
 * LESS stable the longer you rest. Windows at 45/65/85/105 min on that same
 * rest returned 12.3705 V - above every window it was built from. That is what
 * looksLikeRelaxation() exists to refuse, and it is a property of the method
 * rather than of a bad reading.
 */
/**
 * The CDR's three windows, in minutes since the load came off: V0, V1, V2.
 * Mirrors OcvWindows.h kSettleMs / kW0EndMs / kW1EndMs / kW2EndMs - the first
 * five minutes are discarded, and the third window closing is the 65-minute
 * reading.
 */
export const OCV_WINDOWS_MIN: readonly (readonly [number, number])[] = [[5, 25], [25, 45], [45, 65]];
/** 4 mV across the first twenty minutes: below this the windows are noise. Mirrors OcvWindows.h kMinFirstStepV. */
export const OCV_MIN_FIRST_STEP_V = 0.004;
/**
 * The settled branch's allowance: both steps under the floor, and the second
 * no more than half a millivolt bigger than the first. Mirrors OcvWindows.h
 * kSettledGrowthV (cross:X-10).
 */
export const OCV_SETTLED_GROWTH_V = 0.0005;
/**
 * Step 2 must be meaningfully smaller than step 1. Mirrors OcvWindows.h
 * kMaxDecayRatio (0.70 since X-10). The remaining travel past V2 is
 * d2*k/(1-k), so a ratio near 1 puts the asymptote arbitrarily far away on
 * evidence that cannot support it.
 */
export const OCV_MAX_DECAY_RATIO = 0.70;
/** Beyond this the app refuses a fit however well-shaped: its own extra bound, not the firmware's. */
export const OCV_MAX_TRAVEL_PAST_V2 = 0.5;

/**
 * Do these three windows actually describe a battery relaxing, and is the
 * fit on the side of V2 the relaxation is travelling towards?
 *
 * ⚠️ THIS MUST MIRROR OcvWindows.h looksLikeRelaxation IN THE FIRMWARE, PLUS
 * Estimate.h ocvExtrapolate's 10.5-13.5 V band. The board and the app judge
 * the same three windows; if one accepts a fit the other refuses, the vehicle
 * screen prints a Device OCV with a dash beside it, or the reverse, and
 * nothing says why. Vectors are shared with test/ocvwindows_vectors.cpp.
 *
 * ⚠️ DIRECTION-AWARE, NOT DIRECTION-BLIND. The old bound `v > max(V0,V1,V2)`
 * refused every RISING relaxation - a battery recovering after a crank or a
 * discharge - including the CDR slide's own worked example (12.262 / 12.298 /
 * 12.3085 -> 12.3128 V), which the firmware published while the app's row
 * showed a dash. A rising asymptote sits above V2 by construction. The
 * monotonicity and decay-ratio checks were missing here altogether, so this is
 * a loosening for rising rests the firmware already accepts and a tightening
 * for falling ones.
 *
 * The app keeps one extra bound of its own: |fit - V2| <= 0.5 V.
 */
export function looksLikeRelaxation(v0: number, v1: number, v2: number, fit: number): boolean {
  if (![v0, v1, v2, fit].every(Number.isFinite)) return false;
  if (fit < 10.5 || fit > 13.5) return false;                 // Estimate.h plausibility band
  const d1 = v1 - v0;
  const d2 = v2 - v1;
  if (Math.abs(d1) < OCV_MIN_FIRST_STEP_V) return false;      // nothing but noise
  if ((d1 > 0) !== (d2 > 0)) return false;                    // not monotonic
  const k = Math.abs(d2) / Math.abs(d1);
  if (!(k < OCV_MAX_DECAY_RATIO)) return false;               // flat or accelerating
  if (Math.abs(fit - v2) > OCV_MAX_TRAVEL_PAST_V2) return false; // the app's own bound
  // The asymptote lies BEYOND the last window, in the direction of travel.
  return d1 > 0 ? fit >= v2 : fit <= v2;
}

/**
 * Which of aitken()'s gates turned a window set down, first hit first.
 * 'temperature-invalid' is the 25 °C row's only: more than 10 % of a window's
 * points had no measured temperature (plan B3.1), so there is no 25 °C window.
 */
export type CdrRefusal =
  | 'missing' | 'load-excluded' | 'temperature-invalid' | 'flat-curvature' | 'band' | 'first-step' | 'turned' | 'not-slowing' | 'too-far'
  | 'wrong-side';

/**
 * Why the CDR row is blank, in the same register as restReadings' REFUSAL_TEXT.
 * Screens read it through cdrRefusalText, which adds the raw row's first-step note.
 */
export const CDR_REFUSAL_TEXT: Record<CdrRefusal, string> = {
  'missing': 'a window had no logged readings',
  'load-excluded': `something drew current inside a window, or woke the car in the 30 minutes before it, so more than ${Math.round(OCV_WINDOW_MAX_LOAD_EXCLUDED_FRACTION * 100)} % of that window's readings are left out`,
  'temperature-invalid': 'more than 10 % of a window\'s readings have no measured temperature, so there is no 25 °C value',
  'flat-curvature': 'the two steps were almost exactly equal, so the formula divides by nearly zero',
  'band': 'the formula gave a voltage no 12 V battery rests at',
  'first-step': 'the first 20 minutes moved less than 4 mV, so there was nothing to fit',
  'turned': 'the voltage changed direction between the windows',
  'not-slowing': `the second step was not under ${OCV_MAX_DECAY_RATIO.toFixed(2)} of the first, so it was not settling`,
  'too-far': `the formula put the answer more than ${OCV_MAX_TRAVEL_PAST_V2} V past the last window`,
  'wrong-side': 'the formula landed on the wrong side of the last window',
};

/**
 * The board's settled branch (OcvWindows.h evaluate(), cross:X-10): both
 * steps under OCV_MIN_FIRST_STEP_V, the same sign (or one of them zero), and
 * the second no more than OCV_SETTLED_GROWTH_V bigger than the first (not
 * accelerating). On such windows the board publishes V2 as a settled reading
 * instead of refusing. restReadings.boardVerdict uses this same predicate.
 */
export function boardSettledBranch(v0: number, v1: number, v2: number): boolean {
  if (![v0, v1, v2].every(Number.isFinite)) return false;
  const d1 = v1 - v0;
  const d2 = v2 - v1;
  if (!(Math.abs(d1) < OCV_MIN_FIRST_STEP_V && Math.abs(d2) < OCV_MIN_FIRST_STEP_V)) return false;
  const sameSign = d1 === 0 || d2 === 0 || (d1 > 0) === (d2 > 0);
  return sameSign && Math.abs(d2) <= Math.abs(d1) + OCV_SETTLED_GROWTH_V;
}

/**
 * The raw CDR row's refusal also says this when the board's own settled
 * branch would have published V2 on the same windows (plan B1.7 item 6, keyed
 * on the firmware's condition by B3.1): the board can then show a 65-minute
 * reading where this row shows a refusal. Near-equal sub-floor steps reach
 * the app as 'flat-curvature' before 'first-step', so the note follows the
 * windows, not the refusal label. The 25 °C row's windows are not the
 * board's, so it never carries the note.
 */
export const CDR_RAW_FIRST_STEP_NOTE = "(the board's own settled branch may still publish V2 here - see the 65-minute row)";

/**
 * The refusal text a CDR row shows: CDR_REFUSAL_TEXT, plus, on the raw row
 * only, CDR_RAW_FIRST_STEP_NOTE when `windows` meet the board's settled
 * branch. With no windows there is nothing to judge, and no note.
 */
export function cdrRefusalText(refusal: CdrRefusal, raw: boolean, windows?: readonly CdrWindow[] | null): string {
  const base = CDR_REFUSAL_TEXT[refusal];
  const v = windows?.map((w) => w.volts);
  const settled = raw && v != null && v.length === 3 && v.every((x) => x != null)
    && boardSettledBranch(v[0] as number, v[1] as number, v[2] as number);
  return settled ? `${base} ${CDR_RAW_FIRST_STEP_NOTE}` : base;
}

/** One CDR window: where it sits, what it averaged, and how many samples. */
export interface CdrWindow { fromMin: number; toMin: number; volts: number | null; n: number }

export interface CdrWorkings {
  windows: CdrWindow[];
  /** The CDR's answer; null whenever `refusal` is set. */
  volts: number | null;
  /**
   * What (V0·V2 − V1²) / (V0 − 2·V1 + V2) evaluated to, accepted or not.
   * null only when there is no number at all: a window with no readings, a
   * window every reading of which was left out after a wake, or a second
   * difference too close to zero to divide by (`missing`, `load-excluded`,
   * `flat-curvature`). On `load-excluded` it is the formula on what the
   * windows kept (`windows`), shown with the reason.
   *
   * ⚠️ SHOWN, NEVER USED. This is for the comparison card's CDR row and the
   * export, so a refused rest can still be argued with. Nothing that feeds a
   * state of charge, a score or a headline elsewhere may read it - they read
   * `volts`, which stays null on refusal.
   */
  formulaVolts: number | null;
  refusal: CdrRefusal | null;
}

/**
 * What the CDR method actually computed from one rest: the three window
 * averages and, if it gave no answer, which rule refused them.
 *
 * ⚠️ THE WINDOWS ARE INPUTS, NOT A PREDICTION. A refused rest still has three
 * perfectly good averages - Luke's 2026-10-06 rest, with two current draws in
 * it, is exactly that - and the comparison screen shows them so the method can
 * be argued with. It must never print them as the CDR's answer: `volts` is
 * null whenever `refusal` is set, and the screen says why.
 *
 * `formulaVolts` is the formula's own result on those windows, kept even when
 * refused (Chris, 2026-10-07: "the predicted OCV voltage must be shown, not
 * blank"). The card prints it marked "not accepted" beside the reason; it is
 * never `volts`, so SoC, scoring and the export's prediction column ignore it.
 *
 * aitken() is this function's `volts`, so the reason given is the gate that
 * actually fired, in the order aitken and looksLikeRelaxation check them.
 */
export function cdrWorkings(rest: RestPoint[], corrected: boolean): CdrWorkings {
  // Each window is the mean of its QUIET readings (quietPoints: not a load,
  // not within 30 minutes after a wake; the car's own shutdown draw after a
  // known stop is not a wake, OCV_SHUTDOWN_START_MAX_S). A window that lost more than
  // OCV_WINDOW_MAX_LOAD_EXCLUDED_FRACTION of its logged readings that way is
  // refused 'load-excluded' - never 'missing', which is only for a window with
  // no logged readings at all - and the formula on the part-windows that are
  // left is shown, never used (Chris, 2026-10-07).
  const quiet = quietPoints(rest);
  const inWin = (pts: readonly RestPoint[], a: number, b: number) => pts.filter((p) => p.t >= a && p.t < b).length;
  const ws = OCV_WINDOWS_MIN.map(([a, b]) => {
    const logged = inWin(rest, a, b);
    return { a, b, w: window(quiet, a, b, corrected), logged, lost: logged - inWin(quiet, a, b) };
  });
  const windows: CdrWindow[] = ws.map(({ a, b, w }) => ({ fromMin: a, toMin: b, volts: w.volts, n: w.n }));
  const refuse = (refusal: CdrRefusal, formulaVolts: number | null = null): CdrWorkings =>
    ({ windows, volts: null, formulaVolts, refusal });
  // A 25 °C window more than 10 % of whose points have no measured
  // temperature is no 25 °C window: refused before any formula (plan B3.1).
  if (corrected && ws.some(({ w }) => w.tempRefused)) return refuse('temperature-invalid');
  if (ws.some(({ logged }) => logged === 0)) return refuse('missing');
  const [V0, V1, V2] = windows.map((w) => w.volts);
  if (ws.some(({ logged, lost }) => lost > OCV_WINDOW_MAX_LOAD_EXCLUDED_FRACTION * logged)) {
    const d = V0 != null && V1 != null && V2 != null ? V0 - 2 * V1 + V2 : NaN;
    const f = Math.abs(d) > 1e-4 ? (V0! * V2! - V1! * V1!) / d : NaN;
    return refuse('load-excluded', Number.isFinite(f) ? f : null);
  }
  if (V0 == null || V1 == null || V2 == null) return refuse('missing');
  const den = V0 - 2 * V1 + V2;
  // The guard the CDR method needs: a vanishing second difference makes the
  // quotient arbitrary. Everything else about whether the three numbers are a
  // relaxation at all is looksLikeRelaxation's, shared with the board.
  if (!(Math.abs(den) > 1e-4)) return refuse('flat-curvature');
  const v = (V0 * V2 - V1 * V1) / den;
  if (!looksLikeRelaxation(V0, V1, V2, v)) {
    // looksLikeRelaxation answers yes or no; walk its gates again, in its own
    // order, only to name the one that fired.
    const d1 = V1 - V0;
    const d2 = V2 - V1;
    const raw = Number.isFinite(v) ? v : null;
    if (raw == null || v < 10.5 || v > 13.5) return refuse('band', raw);
    if (Math.abs(d1) < OCV_MIN_FIRST_STEP_V) return refuse('first-step', raw);
    if ((d1 > 0) !== (d2 > 0)) return refuse('turned', raw);
    if (!(Math.abs(d2) / Math.abs(d1) < OCV_MAX_DECAY_RATIO)) return refuse('not-slowing', raw);
    if (Math.abs(v - V2) > OCV_MAX_TRAVEL_PAST_V2) return refuse('too-far', raw);
    return refuse('wrong-side', raw);
  }
  return { windows, volts: v, formulaVolts: v, refusal: null };
}

export function aitken(rest: RestPoint[], corrected: boolean): number | null {
  return cdrWorkings(rest, corrected).volts;
}

interface Fit { vInf: number; a: number; shape: number; rmsMv: number }

/** Why a fit gave nothing: too few points, or too many without a measured temperature (plan B3.1). */
export type FitRefusal = 'too-few-points' | 'temperature-invalid';

/**
 * Least squares over EVERY logged sample, for a model of the form
 * `V(t) = vInf + a * basis(t, shape)`.
 *
 * The shape parameter is grid-searched and the two linear coefficients solved
 * in closed form at each step, which is cheap enough to run on a phone and has
 * no starting-guess problem.
 *
 * ⚠️ 360 SAMPLES, NOT 3 NUMBERS. The board logs every 10 s through a rest and
 * the CDR method collapses all of it into three window means before applying a
 * three-point formula. That is the difference between a fit and an
 * interpolation, and it is most of why this is steadier.
 */
function lsq(rest: RestPoint[], basis: (t: number, s: number) => number,
             grid: number[]): Fit | null {
  return lsqDetail(rest, basis, grid).fit;
}

/** The quiet points at t >= 5 min a fit uses, at 25 °C, or the refusal (plan B3.1). */
function fitPoints(rest: readonly RestPoint[]): { pts: { t: number; v: number }[]; refusal: FitRefusal | null } {
  const cand = quietPoints(rest).filter((p) => p.t >= 5);
  const pts = cand.flatMap((p) => { const v = at25C(p); return v == null ? [] : [{ t: p.t, v }]; });
  const excluded = cand.length - pts.length;
  if (cand.length >= OCV_FIT_MIN_POINTS && excluded > OCV_25C_MAX_EXCLUDED_FRACTION * cand.length) return { pts: [], refusal: 'temperature-invalid' };
  if (pts.length < OCV_FIT_MIN_POINTS) {
    return { pts: [], refusal: cand.length >= OCV_FIT_MIN_POINTS ? 'temperature-invalid' : 'too-few-points' };
  }
  return { pts, refusal: null };
}

function lsqDetail(rest: RestPoint[], basis: (t: number, s: number) => number,
                   grid: number[]): { fit: Fit | null; refusal: FitRefusal | null } {
  const fp = fitPoints(rest);
  if (fp.refusal) return { fit: null, refusal: fp.refusal };
  const pts = fp.pts;
  let best: Fit | null = null;
  for (const s of grid) {
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    const n = pts.length;
    for (const p of pts) {
      const x = basis(p.t, s);
      sx += x; sy += p.v; sxx += x * x; sxy += x * p.v;
    }
    const d = n * sxx - sx * sx;
    if (Math.abs(d) < 1e-12) continue;
    const a = (n * sxy - sx * sy) / d;
    const vInf = (sy - a * sx) / n;
    let e = 0;
    for (const p of pts) { const r = vInf + a * basis(p.t, s) - p.v; e += r * r; }
    const rmsMv = Math.sqrt(e / n) * 1000;
    if (!best || rmsMv < best.rmsMv) best = { vInf, a, shape: s, rmsMv };
  }
  return { fit: best, refusal: best ? null : 'too-few-points' };
}

const range = (lo: number, hi: number, step: number) => {
  const out: number[] = [];
  for (let x = lo; x <= hi; x += step) out.push(Number(x.toFixed(4)));
  return out;
};

/** The three curve models: name, basis function, shape grid. */
const PL_BASIS = (t: number, n: number) => Math.pow(t, -n);
const SE_BASIS = (t: number, b: number) => Math.exp(-Math.pow(t, b));
const EX_BASIS = (t: number, tau: number) => Math.exp(-t / tau);
const PL_GRID = range(0.05, 1.6, 0.01);
const SE_GRID = range(0.1, 1.0, 0.01);
const EX_GRID = range(1, 400, 1);

/**
 * V = vInf + a * t^-n. The closest fit to the first hours, and still high at
 * 12 h on every real rest (the 'power-25c' caveat below).
 */
export function powerLaw(rest: RestPoint[]): Fit | null {
  return lsq(rest, PL_BASIS, PL_GRID);
}
/** V = vInf + a * exp(-(t/tau)^beta), tau pinned at 1 min so beta carries it. */
export function stretched(rest: RestPoint[]): Fit | null {
  return lsq(rest, SE_BASIS, SE_GRID);
}
/** V = vInf + a * exp(-t/tau). The model the CDR method assumes. */
export function singleExponential(rest: RestPoint[]): Fit | null {
  return lsq(rest, EX_BASIS, EX_GRID);
}

/*
 * The stale-text fixes of plan B1.7 (OCV-8 items 3-5), restated by B3.1.
 * Every number is from 733a's 13 primary rests that reached 12 h (2026-10-02
 * to 10-20); __tests__/staleOcvText.test.ts recomputes each one with these
 * very fitters on the backtest fixture. They are in-sample regression pins on
 * one car, not accuracy evidence.
 *
 * - The fit errors: the points the screens fit (restPointsFrom with the
 *   current: loads and the 30 minutes after each left out, the car's own
 *   shutdown draw exempt) from the engine stop up to 65 min (or 4 h), the
 *   prediction at 720 min minus the shared 12-hour truth at 25 °C
 *   (test-support backtest truth.ts volts25). The truth refuses one of the 13
 *   (a load in the 35 minutes before 12 h), and since B3.1 a fit is refused
 *   on the 2 rests whose readings have no measured temperature (at25C no
 *   longer passes raw volts off as 25 °C), so n = 10.
 *   Power law: +76..+205 mV from 65 min, +60..+170 mV from 4 h. Stretched
 *   exponential: +77..+206 mV from 65 min. (B3.1 review round 1 recomputed
 *   them on these points, which leave out #50's +30 min and #78's +6.6 min
 *   wakes and their recovery: the same ranges, since neither rest is an
 *   extreme. Without the shutdown exemption the first 30-61 min of every
 *   rest would have gone and the ranges would read +51..+179 / +47..+141.)
 * - The slope AT 12 h: least squares over the quiet rows from 11.5 to 12.5 h,
 *   raw, on the 12 rests with no load in that hour: -5.2 to -16.8 mV/h. (The
 *   study's 1.9-9.7 mV/h is the average fall from 12 h to the next start,
 *   not the slope at 12 h.)
 * - The fall from 12 h to 24 h: 14, 45 and 71 mV on the 3 primary rests that
 *   reach 24 h (dataset rests.json horizons 12h.v - 24h.v, raw).
 * - The old truth row (the mean of every reading from 12 h on, at 25 °C) read
 *   9.5-91 mV below the 12-hour voltage, more on longer parks (B2.1).
 */
export const POWER_LAW_CAVEAT = 'Fits the first hours closely, but fitted to the first 65 minutes it read 76-205 mV above the 12-hour value and fitted to 4 h 60-170 mV (10 rests, one car). Its infinite-time value is not meaningful - a power law never settles.';
export const STRETCHED_HIGH_TEXT = 'Reads high at 12 h like the power law (77-206 mV from 65 minutes).';
/**
 * The basis of both truth rows ('measured-12h' raw and 'measured-12h-25c'),
 * plan B3.1 OCV-3 with the corrected slope (B1.7 review item e: 5-17 mV/h is
 * the slope AT 12 h; 2-10 was the average fall after it).
 */
export const MEASURED_12H_BASIS = 'The quiet terminal voltage 12 h after the engine stopped (median of the readings within 5 minutes). Not the settled OCV: on this car it was still falling 5-17 mV/h at 12 h and fell another 14-71 mV by 24 h (3 rests).';
/**
 * What the truth rows are (B1.7 review item c). Not "the ground truth every
 * method is trying to predict": it is the CDR's 12-hour target, a reading
 * that keeps falling, so it is the yardstick for this panel, not the settled
 * OCV.
 */
export const MEASURED_12H_CAVEAT = 'The yardstick the rows above are compared with: what the battery read 12 h after the engine stopped, the CDR\'s own target. Refused when anything drew current in the 35 minutes before it, or fewer than 3 quiet readings fall within 5 minutes of it. Only available after 12 h 5 min of parking.';
export const MEASURED_12H_25C_CAVEAT = `${MEASURED_12H_CAVEAT} At 25 °C only when every reading used has a measured temperature; otherwise only the raw row is shown.`;

/** Why a fit row has no value, in a sentence. */
const FIT_REFUSED_TEXT = 'Not computed: more than 10 % of its readings have no measured temperature, so there is no 25 °C curve to fit. ';

/** Why the 12-hour truth was refused (the shared C20 rules, plus the 25 °C row's temperature rule). */
export type Measured12hRefusal = 'too-early' | 'rest-ends-in-window' | 'load-near-12h' | 'too-few-rows' | 'temperature-invalid';

export interface Measured12h {
  /** The median of the quiet readings within OCV_TRUTH_HALF_WINDOW_MIN of 12 h (raw or 25 °C); null on refusal. */
  volts: number | null;
  /** Readings the median used. */
  n: number;
  refusal: Measured12hRefusal | null;
}

/**
 * The measured 12-hour value: THE one 12-hour truth, shared with the backtest
 * harness (test-support/backtest/truth.ts v12Truth, amendment C20).
 *
 * T = OCV_TARGET_MINUTES after the engine stop (t = 0). The value is the
 * median of the quiet readings (|I| < 0.5 A or no current reading, and below
 * CHARGING_VOLTS) with t in [T - 5, T + 5] min. Refused when:
 *  - the rest does not reach T + 5 min ('rest-ends-in-window' - still being
 *    collected, or the engine or a hole ended it inside the window; before
 *    T - 5 it is 'too-early');
 *  - any load (|I| >= 0.5 A) or engine row lies in
 *    [T - OCV_TRUTH_QUIET_BEFORE_MIN - 5, T + 5] min ('load-near-12h': the
 *    terminal is still recovering from it);
 *  - fewer than OCV_TRUTH_MIN_ROWS quiet readings are in the window.
 * `corrected` gives the median of at25C over the same readings, and refuses
 * ('temperature-invalid') unless EVERY reading used has a measured
 * temperature.
 *
 * ⚠️ NOT THE SETTLED OCV. The voltage is still falling 5-17 mV/h at 12 h on
 * this car (MEASURED_12H_BASIS). It is the CDR's 12-hour target and the
 * yardstick every method on the panel is compared with.
 */
export function measured12h(rest: readonly RestPoint[], corrected: boolean): Measured12h {
  const no = (refusal: Measured12hRefusal): Measured12h => ({ volts: null, n: 0, refusal });
  const T = OCV_TARGET_MINUTES;
  const half = OCV_TRUTH_HALF_WINDOW_MIN;
  const lastT = rest.length ? Math.max(...rest.map((p) => p.t)) : -Infinity;
  if (lastT < T - half) return no('too-early');
  if (lastT < T + half) return no('rest-ends-in-window');
  const span = rest.filter((p) => p.t >= T - OCV_TRUTH_QUIET_BEFORE_MIN - half && p.t <= T + half);
  if (span.some((p) => isLoadPoint(p) || p.volts >= CHARGING_VOLTS)) return no('load-near-12h');
  const used = span.filter((p) => p.t >= T - half);
  if (used.length < OCV_TRUTH_MIN_ROWS) return no('too-few-rows');
  if (!corrected) return { volts: median(used.map((p) => p.volts)), n: used.length, refusal: null };
  const v25 = used.map(at25C);
  if (v25.some((v) => v == null)) return no('temperature-invalid');
  return { volts: median(v25 as number[]), n: used.length, refusal: null };
}

function median(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

const predict = (f: Fit | null, basis: (t: number, s: number) => number, t: number) =>
  f ? f.vInf + f.a * basis(t, f.shape) : null;

/**
 * Every OCV estimate this app can make from one rest, side by side.
 *
 * ⚠️ THEY ARE ALL THE 12-HOUR VALUE, IN TWO SPACES. The fits and the 25 °C CDR
 * row predict the 12-hour value at 25 °C; the CDR-as-specified row predicts
 * it on the raw terminal voltage. Each has a truth row in its own space
 * ('measured-12h' raw, 'measured-12h-25c'), and a method is only ever
 * compared with the truth in its own space (`space`). A method that reported
 * an asymptote at t=infinity instead would not be comparable: a power law
 * never settles, so its infinite-time value is an extrapolation far beyond
 * any data and drifts as more arrives (12.204 V at 45 min of rest, 12.188 V
 * at 136 min on the same curve). 12 hours is the question the CDR actually
 * poses and the one the data can answer.
 *
 * Points that are loads, or within 30 minutes after one, are left out of
 * every window and fit (quietPoints); points whose temperature is not a
 * measurement are left out of every 25 °C computation, which refuses when
 * more than 10 % of its points had to be.
 */
/**
 * `ongoing`: the rest is still being recorded (no engine row after it yet).
 * Then a truth row whose rest has not yet reached 12 h 5 min is simply not
 * available yet - 'rest-ends-in-window' is a refusal only for a rest that
 * ENDED inside the truth window (B3.1 review note).
 */
export function ocvEstimates(rest: RestPoint[], opts: { ongoing?: boolean } = {}): OcvEstimate[] {
  const T = OCV_TARGET_MINUTES;
  const pw = lsqDetail(rest, PL_BASIS, PL_GRID);
  const st = lsqDetail(rest, SE_BASIS, SE_GRID);
  const ex = lsqDetail(rest, EX_BASIS, EX_GRID);
  const cdrRaw = cdrWorkings(rest, false);
  const cdr25 = cdrWorkings(rest, true);
  const m12 = measured12h(rest, false);
  const m12c = measured12h(rest, true);
  const fitRow = (f: { fit: Fit | null; refusal: FitRefusal | null }) => ({
    refusal: f.refusal === 'temperature-invalid' ? 'temperature-invalid' : null,
    pre: f.refusal === 'temperature-invalid' ? FIT_REFUSED_TEXT : '',
  });
  const truthRefusal = (m: Measured12h) => (m.refusal === 'too-early' || (opts.ongoing === true && m.refusal === 'rest-ends-in-window')
    ? null : m.refusal);
  // The points each 25 °C value was corrected from, for its tempco term.
  const quiet = quietPoints(rest);
  const fitSpan = tempSpanOf(quiet.filter((p) => p.t >= 5));
  const span = (v: number | null, s: TempSpan | null) => (v != null ? s : null);
  const cdrSpan = tempSpanOf(quiet.filter((p) => p.t >= OCV_WINDOWS_MIN[0][0] && p.t < OCV_WINDOWS_MIN[OCV_WINDOWS_MIN.length - 1][1]));
  const truthSpan = tempSpanOf(rest.filter((p) => Math.abs(p.t - T) <= OCV_TRUTH_HALF_WINDOW_MIN));

  return [
    {
      id: 'cdr-aitken-raw',
      label: 'CDR three windows, as specified',
      volts: cdrRaw.volts,
      space: 'raw',
      role: 'method',
      cdr: cdrRaw,
      basis: 'V0·V2 − V1² over V0 − 2V1 + V2, on the raw terminal voltage. The method in the CDR, and what the board reports.',
      caveat: 'Assumes the relaxation is a single exponential, which it is not — it reads high, and the curve can fall through it within the hour.',
      needsMinutes: 65,
    },
    {
      id: 'cdr-aitken-25c',
      label: 'CDR three windows, at 25 °C',
      volts: cdr25.volts,
      space: '25c',
      role: 'method',
      cdr: cdr25,
      tempSpan: span(cdr25.volts, cdrSpan),
      basis: 'The same formula, with every sample normalised to 25 °C before the windows are averaged.',
      caveat: 'Removes the thermal ramp but keeps the single-exponential assumption, so it still reads high.',
      needsMinutes: 65,
    },
    {
      id: 'power-25c',
      label: 'Power law, every sample',
      volts: predict(pw.fit, PL_BASIS, T),
      space: '25c',
      role: 'method',
      refusal: fitRow(pw).refusal,
      basis: 'V = V∞ + A·t⁻ⁿ fitted by least squares to all logged rest samples at 25 °C, evaluated at 12 hours.',
      caveat: `${fitRow(pw).pre}${POWER_LAW_CAVEAT}`,
      needsMinutes: 20,
      fitRmsMv: pw.fit?.rmsMv ?? null,
      tempSpan: span(predict(pw.fit, PL_BASIS, T), fitSpan),
    },
    {
      id: 'stretched-25c',
      label: 'Stretched exponential, every sample',
      volts: predict(st.fit, SE_BASIS, T),
      space: '25c',
      role: 'method',
      refusal: fitRow(st).refusal,
      basis: 'V = V∞ + A·exp(−t^β) at 25 °C. The usual model for a process with a spread of time constants.',
      caveat: `${fitRow(st).pre}Fits nearly as well as the power law and does settle, so its asymptote is meaningful where the power law’s is not. ${STRETCHED_HIGH_TEXT}`,
      needsMinutes: 20,
      fitRmsMv: st.fit?.rmsMv ?? null,
      tempSpan: span(predict(st.fit, SE_BASIS, T), fitSpan),
    },
    {
      id: 'exp-25c',
      label: 'Single exponential, every sample',
      volts: predict(ex.fit, EX_BASIS, T),
      space: '25c',
      role: 'method',
      refusal: fitRow(ex).refusal,
      basis: 'V = V∞ + A·exp(−t/τ) at 25 °C — the model the CDR formula assumes, fitted properly instead of from three points.',
      caveat: `${fitRow(ex).pre}Shown to make the model error visible: its residual is several times the others on the same data. If this one fits best, the assumption was fine after all.`,
      needsMinutes: 20,
      fitRmsMv: ex.fit?.rmsMv ?? null,
      tempSpan: span(predict(ex.fit, EX_BASIS, T), fitSpan),
    },
    {
      id: 'measured-12h',
      label: 'Measured 12 h after the engine stopped (raw)',
      volts: m12.volts,
      space: 'raw',
      role: 'truth',
      refusal: truthRefusal(m12),
      basis: MEASURED_12H_BASIS,
      caveat: MEASURED_12H_CAVEAT,
      needsMinutes: T + OCV_TRUTH_HALF_WINDOW_MIN,
    },
    {
      id: 'measured-12h-25c',
      label: 'Measured 12 h after the engine stopped, at 25 °C',
      volts: m12c.volts,
      space: '25c',
      role: 'truth',
      refusal: truthRefusal(m12c),
      tempSpan: span(m12c.volts, truthSpan),
      basis: MEASURED_12H_BASIS,
      caveat: MEASURED_12H_25C_CAVEAT,
      needsMinutes: T + OCV_TRUTH_HALF_WINDOW_MIN,
    },
  ];
}

/**
 * The truth row a method is compared with: the 'truth' row in the method's
 * own space ('measured-12h' for a raw method, 'measured-12h-25c' for a 25 °C
 * one), or null. ⚠️ THE ONLY WAY A SCORE MAY PAIR A METHOD WITH A TRUTH (plan
 * B3.1): no raw method is ever scored against a 25 °C truth, or the reverse.
 */
export function truthFor(estimates: readonly OcvEstimate[], e: Pick<OcvEstimate, 'space' | 'role'>): OcvEstimate | null {
  if (e.role === 'truth') return null;
  return estimates.find((x) => x.role === 'truth' && x.space === e.space) ?? null;
}

/**
 * Is this logged voltage a reading at all?
 *
 * ⚠️ A DEAD-CONVERTER FRAME IS A GAP, NOT A POINT (W1-060). The ADS131M02
 * duty-cycling into STANDBY logged 0.000 V (and a few at 2-3 mV) with real
 * epochs; fed into a rest window, one such frame drags a 20-minute mean down
 * by tens of millivolts and the three-window extrapolation with it. Below
 * MIN_PLAUSIBLE_VOLTS the frame is SKIPPED - never rewritten, never
 * interpolated - but its timestamp still counts as time the car was at rest,
 * so t = 0 stays where the alternator let go.
 */
function plausible(s: { volts: number }): boolean {
  return s.volts >= MIN_PLAUSIBLE_VOLTS;
}

/**
 * Pull the CURRENT rest out of a plain sample series.
 *
 * ⚠️ THE REST STARTS WHERE THE ALTERNATOR LETS GO, not where the log happens to
 * begin. `CHARGING_VOLTS` is the same 13.2 V threshold the board's own car
 * state machine uses, so the window this returns is the one the board thinks it
 * is resting in - and a disagreement between the two would put the fit's t=0 in
 * a different place from the board's, which is exactly the kind of quiet
 * mismatch that makes two screens report different OCVs for one battery.
 *
 * Returns [] when the engine has run since, or when nothing is logged.
 * Frames below MIN_PLAUSIBLE_VOLTS are left out (see plausible).
 */
/** A logged sample as the rest finders take it (DB.SampleRow satisfies it). */
export interface RestSample { epoch_s: number; volts: number; temp_c: number | null; amps?: number | null }

/**
 * Logged rows to RestPoints, t in minutes since `t0S` (the engine stop),
 * dead-converter frames left out, the current carried so loads and their
 * recovery can be excluded (quietPoints). ⚠️ THE ONE CONVERSION BOTH SCREENS
 * USE (plan B3.1): the vehicle screen through currentRest, the rest screen
 * directly on its rest's rows from rest.startS, so one rest gives identical
 * estimates on both.
 *
 * ⚠️ AND EACH POINT'S TEMPERATURE IS JUDGED (B1.7 review item d). The
 * screens hand over samples.temp_c as stored, a frozen sensor's 19.625 °C
 * included. `tempValid` is ocvTempValid over the frozen runs of `judgeRows`
 * (default: the rows given): a point inside a frozen run, engine or parked
 * rule, has no 25 °C value. `tempInvalidAt` adds the caller's own verdict
 * (annotations, the board's stuck flag).
 */
export function restPointsFrom(
  rows: readonly RestSample[], t0S: number,
  opts: {
    judgeRows?: readonly RestSample[];
    /** frozenRuns(judgeRows), when the caller converts many rests from one series. */
    runs?: ReturnType<typeof frozenRuns>;
    tempInvalidAt?: (epochS: number, tempC: number | null) => boolean;
    /**
     * t0S is an OBSERVED engine stop (a charging row within
     * OCV_STOP_OBSERVED_MAX_GAP_S before it; restReadings' engineOff). Only
     * then, and only with `stopGapS` at most OCV_SHUTDOWN_MAX_STOP_GAP_S, is
     * the car's shutdown draw marked `shutdown` (shutdownEpochs). Default
     * false: an unknown stop never exempts a draw from the recovery rule.
     */
    stopObserved?: boolean;
    /**
     * Seconds from the last charging row to the rest's first row (restReadings'
     * Rest.stopGapS). Absent or null is an unknown gap: no draw is exempt.
     */
    stopGapS?: number | null;
  } = {},
): RestPoint[] {
  const runs = opts.runs ?? frozenRuns((opts.judgeRows ?? rows).map((r) => ({ epoch_s: r.epoch_s, temp_c: r.temp_c, volts: r.volts })));
  const kept = rows.filter(plausible);
  const stopKnown = opts.stopObserved === true && opts.stopGapS != null && Number.isFinite(opts.stopGapS)
    && opts.stopGapS >= 0 && opts.stopGapS <= OCV_SHUTDOWN_MAX_STOP_GAP_S;
  const shutdown = stopKnown ? shutdownEpochs(kept, t0S) : new Set<number>();
  return kept.map((s) => {
    let valid = ocvTempValid({ tempC: s.temp_c, atS: s.epoch_s, runs }).valid;
    if (valid && opts.tempInvalidAt) {
      try { valid = !opts.tempInvalidAt(s.epoch_s, s.temp_c); } catch { valid = false; }
    }
    return {
      t: (s.epoch_s - t0S) / 60,
      volts: s.volts,
      tempC: s.temp_c,
      tempValid: valid,
      ...(s.amps !== undefined ? { amps: s.amps } : {}),
      ...(shutdown.has(s.epoch_s) ? { shutdown: true } : {}),
    };
  });
}

/**
 * The epochs of the car's shutdown draw after a known stop at t0S: the rows
 * of the FIRST load event (load rows each within OCV_LOAD_MERGE_S of the
 * last), if it begins within OCV_SHUTDOWN_START_MAX_S of the stop, cut at
 * OCV_SHUTDOWN_EXEMPT_END_S. Every later load row is a wake.
 */
function shutdownEpochs(rows: readonly RestSample[], t0S: number): Set<number> {
  const out = new Set<number>();
  const isLoadRow = (s: RestSample) => s.amps != null && Number.isFinite(s.amps) && Math.abs(s.amps) >= REST.currentThresholdA;
  const loads = rows.filter((s) => isLoadRow(s) && s.epoch_s >= t0S).map((s) => s.epoch_s).sort((a, b) => a - b);
  if (!loads.length || loads[0] - t0S > OCV_SHUTDOWN_START_MAX_S) return out;
  let last = loads[0];
  for (const e of loads) {
    if (e - last > OCV_LOAD_MERGE_S || e - t0S >= OCV_SHUTDOWN_EXEMPT_END_S) break;
    out.add(e);
    last = e;
  }
  return out;
}

/**
 * Where the current rest begins and whether its engine stop was seen (B4.1:
 * the vehicle screen words its OCV hint from this, as the rest screen does
 * from Rest.engineOff). The same walk-back currentRest makes: from the newest
 * sample to the last one still charging. null with no rest in `samples`.
 */
export function currentRestStop(
  samples: readonly RestSample[], chargingVolts = CHARGING_VOLTS,
): { startS: number; stopGapS: number | null; stopObserved: boolean; startIdx: number; asc: RestSample[] } | null {
  if (!samples.length) return null;
  const asc = [...samples].sort((a, b) => a.epoch_s - b.epoch_s);
  // Walk back from the newest sample to the last one that was still charging.
  let startIdx = 0;
  for (let i = asc.length - 1; i >= 0; i--) {
    if (asc[i].volts >= chargingVolts) { startIdx = i + 1; break; }
  }
  if (startIdx >= asc.length) return null;
  // The stop was observed when a charging row sits just before the rest (restReadings' engineOff rule).
  const stopGapS = startIdx > 0 ? asc[startIdx].epoch_s - asc[startIdx - 1].epoch_s : null;
  const stopObserved = stopGapS != null && stopGapS <= OCV_STOP_OBSERVED_MAX_GAP_S;
  return { startS: asc[startIdx].epoch_s, stopGapS, stopObserved, startIdx, asc };
}

export function currentRest(
  samples: RestSample[],
  chargingVolts = CHARGING_VOLTS,
  tempInvalidAt?: (epochS: number, tempC: number | null) => boolean,
): RestPoint[] {
  const stop = currentRestStop(samples, chargingVolts);
  if (!stop) return [];
  const { asc, startIdx, stopObserved, stopGapS } = stop;
  const window = asc.slice(startIdx);
  // Frozen runs are judged on the whole series handed in: a freeze that began before the stop still counts.
  return restPointsFrom(window, window[0].epoch_s, { judgeRows: asc, tempInvalidAt, stopObserved, stopGapS });
}

/**
 * Every rest in a sample series, oldest first — the scoring table's rows.
 *
 * ⚠️ THIS IS WHAT MAKES THE COMPARISON SETTLEABLE. One rest cannot rank six
 * methods; a season of them can. Because the estimates are recomputed from
 * stored samples rather than frozen when they were made, a rest recorded today
 * scores a method written next month, and changing a fitter re-scores the whole
 * history rather than starting a new series that cannot be compared with the
 * old one.
 *
 * A rest is kept only if it has `minMinutes` of data — below that no method can
 * answer and the row is noise.
 */
export function allRests(
  samples: RestSample[],
  minMinutes = 20,
  chargingVolts = CHARGING_VOLTS,
): { startedAt: number; points: RestPoint[] }[] {
  const asc = [...samples].sort((a, b) => a.epoch_s - b.epoch_s);
  const runs = frozenRuns(asc.map((r) => ({ epoch_s: r.epoch_s, temp_c: r.temp_c, volts: r.volts })));
  const out: { startedAt: number; points: RestPoint[] }[] = [];
  let cur: typeof asc = [];
  let lastChargingS: number | null = null;
  const flush = () => {
    if (cur.length) {
      const t0 = cur[0].epoch_s;
      const stopGapS = lastChargingS != null ? t0 - lastChargingS : null;
      const stopObserved = stopGapS != null && stopGapS <= OCV_STOP_OBSERVED_MAX_GAP_S;
      // Dead-converter frames are gaps (see plausible); t0 still counts them.
      const pts = restPointsFrom(cur, t0, { runs, stopObserved, stopGapS });
      if (pts.length && pts[pts.length - 1].t >= minMinutes) out.push({ startedAt: t0, points: pts });
    }
    cur = [];
  };
  for (const s of asc) {
    if (s.volts >= chargingVolts) { flush(); lastChargingS = s.epoch_s; }   // the engine ran: rest over
    else cur.push(s);
  }
  flush();
  return out;
}
