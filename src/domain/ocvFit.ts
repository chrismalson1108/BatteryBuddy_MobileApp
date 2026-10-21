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

import { OCV_TEMPCO_V_PER_C } from './chemistry';
import { MIN_PLAUSIBLE_VOLTS } from './plausibility';
import { CHARGING_VOLTS } from '../device/contract';

/** One logged sample during a rest. `t` is MINUTES since the engine stopped. */
export interface RestPoint { t: number; volts: number; tempC: number | null }

export interface OcvEstimate {
  id: string;
  label: string;
  /**
   * The 12-hour OCV this method predicts: normalised to 25 C for every row
   * except 'cdr-aitken-raw', which is the board's method on the raw terminal.
   */
  volts: number | null;
  basis: string;
  caveat: string;
  /** Rest needed before this method will answer at all, in minutes. */
  needsMinutes: number;
  /** RMS of the fit residual in mV, where the method fits a curve. */
  fitRmsMv?: number | null;
  /** The CDR rows only: the window averages it computed, and why it refused. */
  cdr?: CdrWorkings;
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
export function at25C(p: RestPoint): number {
  return p.tempC == null ? p.volts : p.volts - OCV_TEMPCO_V_PER_C * (p.tempC - 25);
}

/** Mean of the corrected samples in [a, b) minutes, or null if none. */
function window(rest: RestPoint[], a: number, b: number, corrected: boolean): number | null {
  const vs = rest.filter((p) => p.t >= a && p.t < b).map((p) => (corrected ? at25C(p) : p.volts));
  return vs.length ? vs.reduce((s, v) => s + v, 0) / vs.length : null;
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

/** Which of aitken()'s gates turned a window set down, first hit first. */
export type CdrRefusal =
  | 'missing' | 'flat-curvature' | 'band' | 'first-step' | 'turned' | 'not-slowing' | 'too-far' | 'wrong-side';

/**
 * Why the CDR row is blank, in the same register as restReadings' REFUSAL_TEXT.
 * Screens read it through cdrRefusalText, which adds the raw row's first-step note.
 */
export const CDR_REFUSAL_TEXT: Record<CdrRefusal, string> = {
  'missing': 'a window had no logged readings',
  'flat-curvature': 'the two steps were almost exactly equal, so the formula divides by nearly zero',
  'band': 'the formula gave a voltage no 12 V battery rests at',
  'first-step': 'the first 20 minutes moved less than 4 mV, so there was nothing to fit',
  'turned': 'the voltage changed direction between the windows',
  'not-slowing': `the second step was not under ${OCV_MAX_DECAY_RATIO.toFixed(2)} of the first, so it was not settling`,
  'too-far': `the formula put the answer more than ${OCV_MAX_TRAVEL_PAST_V2} V past the last window`,
  'wrong-side': 'the formula landed on the wrong side of the last window',
};

/**
 * The raw CDR row's 'first-step' refusal also says this (plan B1.7 item 6).
 * The app refuses a first step under 4 mV, but the board's own settled branch
 * (OcvWindows.h: both steps under the floor, the second no more than
 * OCV_SETTLED_GROWTH_V bigger) publishes V2 for the same windows - so the
 * board can show a 65-minute reading where this row shows a refusal. The
 * 25 °C row's windows are not the board's, so it does not carry the note.
 */
export const CDR_RAW_FIRST_STEP_NOTE = "(the board's own settled branch may still publish V2 here - see the 65-minute row)";

/** The refusal text a CDR row shows: CDR_REFUSAL_TEXT, plus the raw row's first-step note. */
export function cdrRefusalText(refusal: CdrRefusal, raw: boolean): string {
  const base = CDR_REFUSAL_TEXT[refusal];
  return raw && refusal === 'first-step' ? `${base} ${CDR_RAW_FIRST_STEP_NOTE}` : base;
}

/** One CDR window: where it sits, what it averaged, and how many samples. */
export interface CdrWindow { fromMin: number; toMin: number; volts: number | null; n: number }

export interface CdrWorkings {
  windows: CdrWindow[];
  /** The CDR's answer; null whenever `refusal` is set. */
  volts: number | null;
  /**
   * What (V0·V2 − V1²) / (V0 − 2·V1 + V2) evaluated to, accepted or not.
   * null only when there is no number at all: a window with no readings, or a
   * second difference too close to zero to divide by (`missing`,
   * `flat-curvature`).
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
  const windows: CdrWindow[] = OCV_WINDOWS_MIN.map(([a, b]) => ({
    fromMin: a, toMin: b,
    volts: window(rest, a, b, corrected),
    n: rest.filter((p) => p.t >= a && p.t < b).length,
  }));
  const refuse = (refusal: CdrRefusal, formulaVolts: number | null = null): CdrWorkings =>
    ({ windows, volts: null, formulaVolts, refusal });
  const [V0, V1, V2] = windows.map((w) => w.volts);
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
  const pts = rest.filter((p) => p.t >= 5).map((p) => ({ t: p.t, v: at25C(p) }));
  if (pts.length < 20) return null;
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
  return best;
}

const range = (lo: number, hi: number, step: number) => {
  const out: number[] = [];
  for (let x = lo; x <= hi; x += step) out.push(Number(x.toFixed(4)));
  return out;
};

/**
 * V = vInf + a * t^-n. The closest fit to the first hours, and still high at
 * 12 h on every real rest (the 'power-25c' caveat below).
 */
export function powerLaw(rest: RestPoint[]): Fit | null {
  return lsq(rest, (t, n) => Math.pow(t, -n), range(0.05, 1.6, 0.01));
}
/** V = vInf + a * exp(-(t/tau)^beta), tau pinned at 1 min so beta carries it. */
export function stretched(rest: RestPoint[]): Fit | null {
  return lsq(rest, (t, b) => Math.exp(-Math.pow(t, b)), range(0.1, 1.0, 0.01));
}
/** V = vInf + a * exp(-t/tau). The model the CDR method assumes. */
export function singleExponential(rest: RestPoint[]): Fit | null {
  return lsq(rest, (t, tau) => Math.exp(-t / tau), range(1, 400, 1));
}

/*
 * The stale-text fixes of plan B1.7 (OCV-8 items 3-5). Every number is from
 * 733a's 13 primary rests that reached 12 h (2026-10-02 to 10-20), and
 * __tests__/staleOcvText.test.ts recomputes each one with these very fitters
 * on the backtest fixture. They are in-sample regression pins on one car, not
 * accuracy evidence.
 *
 * - The fit errors: points from the engine stop up to 65 min (or 4 h), the
 *   prediction at 720 min minus the shared 12-hour truth (test-support
 *   backtest truth.ts: quiet median within 5 min of stop + 12 h, at 25 °C
 *   where every row's temperature was measured, raw where it was not). The
 *   truth refuses one of the 13 (a load in the 35 minutes before 12 h), so
 *   n = 12.
 *   Power law: +76..+205 mV from 65 min, +60..+170 mV from 4 h. Stretched
 *   exponential: +77..+206 mV from 65 min.
 * - The slope at 12 h: least squares over the quiet rows from 11.5 to 12.5 h,
 *   raw, on the 12 rests with no load in that hour: -5.2 to -16.8 mV/h.
 *   (The study's 1.9-9.7 mV/h is the average fall from 12 h to the next
 *   start, not the slope at 12 h.) The mean-after-12-h value reads 10-91 mV
 *   below the 12-hour voltage, more on longer parks (study 2026-10-20 2).
 */
export const POWER_LAW_CAVEAT = 'Fits the first hours closely, but fitted to the first 65 minutes it read 76-205 mV above the 12-hour value and fitted to 4 h 60-170 mV (12 rests, one car). Its infinite-time value is not meaningful - a power law never settles.';
export const STRETCHED_HIGH_TEXT = 'Reads high at 12 h like the power law (77-206 mV from 65 minutes).';
export const MEASURED_12H_BASIS = 'The voltage 12 h after the engine stopped; it is still falling 5-17 mV/h then. Shown here as the mean of every reading from 12 h on, at 25 °C, so after a longer park it reads lower.';

const predict = (f: Fit | null, basis: (t: number, s: number) => number, t: number) =>
  f ? f.vInf + f.a * basis(t, f.shape) : null;

/**
 * Every OCV estimate this app can make from one rest, side by side.
 *
 * ⚠️ THEY ARE ALL THE 12-HOUR OCV. Five rows are at 25 °C; the CDR-as-specified
 * row and its truth are raw. So the five are directly comparable, and the raw
 * row is to be scored against the raw 12-hour voltage (test-support backtest
 * truth.ts `volts`, not `volts25`). A method that reported an asymptote at
 * t=infinity instead would not be: a power law never settles, so its infinite-time value
 * is an extrapolation far beyond any data and drifts as more arrives (12.204 V
 * at 45 min of rest, 12.188 V at 136 min on the same curve). 12 hours is the
 * question the CDR actually poses and the one the data can answer.
 */
export function ocvEstimates(rest: RestPoint[]): OcvEstimate[] {
  const T = OCV_TARGET_MINUTES;
  const restedFor = rest.length ? Math.max(...rest.map((p) => p.t)) : 0;
  const pw = powerLaw(rest);
  const st = stretched(rest);
  const ex = singleExponential(rest);
  const cdrRaw = cdrWorkings(rest, false);
  const cdr25 = cdrWorkings(rest, true);

  const settled = restedFor >= T
    ? (() => { const late = rest.filter((p) => p.t >= T); return late.length
        ? late.reduce((s, p) => s + at25C(p), 0) / late.length : null; })()
    : null;

  return [
    {
      id: 'cdr-aitken-raw',
      label: 'CDR three windows, as specified',
      volts: cdrRaw.volts,
      cdr: cdrRaw,
      basis: 'V0·V2 − V1² over V0 − 2V1 + V2, on the raw terminal voltage. The method in the CDR, and what the board reports.',
      caveat: 'Assumes the relaxation is a single exponential, which it is not — it reads high, and the curve can fall through it within the hour.',
      needsMinutes: 65,
    },
    {
      id: 'cdr-aitken-25c',
      label: 'CDR three windows, at 25 °C',
      volts: cdr25.volts,
      cdr: cdr25,
      basis: 'The same formula, with every sample normalised to 25 °C before the windows are averaged.',
      caveat: 'Removes the thermal ramp but keeps the single-exponential assumption, so it still reads high.',
      needsMinutes: 65,
    },
    {
      id: 'power-25c',
      label: 'Power law, every sample',
      volts: predict(pw, (t, n) => Math.pow(t, -n), T),
      basis: 'V = V∞ + A·t⁻ⁿ fitted by least squares to all logged rest samples at 25 °C, evaluated at 12 hours.',
      caveat: POWER_LAW_CAVEAT,
      needsMinutes: 20,
      fitRmsMv: pw?.rmsMv ?? null,
    },
    {
      id: 'stretched-25c',
      label: 'Stretched exponential, every sample',
      volts: predict(st, (t, b) => Math.exp(-Math.pow(t, b)), T),
      basis: 'V = V∞ + A·exp(−t^β) at 25 °C. The usual model for a process with a spread of time constants.',
      caveat: `Fits nearly as well as the power law and does settle, so its asymptote is meaningful where the power law’s is not. ${STRETCHED_HIGH_TEXT}`,
      needsMinutes: 20,
      fitRmsMv: st?.rmsMv ?? null,
    },
    {
      id: 'exp-25c',
      label: 'Single exponential, every sample',
      volts: predict(ex, (t, tau) => Math.exp(-t / tau), T),
      basis: 'V = V∞ + A·exp(−t/τ) at 25 °C — the model the CDR formula assumes, fitted properly instead of from three points.',
      caveat: 'Shown to make the model error visible: its residual is several times the others on the same data. If this one fits best, the assumption was fine after all.',
      needsMinutes: 20,
      fitRmsMv: ex?.rmsMv ?? null,
    },
    {
      id: 'measured-12h',
      label: 'Measured after 12 hours',
      volts: settled,
      basis: MEASURED_12H_BASIS,
      caveat: 'The ground truth every method above is trying to predict. Only available after a long park, which is exactly why they exist.',
      needsMinutes: T,
    },
  ];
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
export function currentRest(
  samples: { epoch_s: number; volts: number; temp_c: number | null }[],
  chargingVolts = CHARGING_VOLTS,
): RestPoint[] {
  if (!samples.length) return [];
  const asc = [...samples].sort((a, b) => a.epoch_s - b.epoch_s);
  // Walk back from the newest sample to the last one that was still charging.
  let startIdx = 0;
  for (let i = asc.length - 1; i >= 0; i--) {
    if (asc[i].volts >= chargingVolts) { startIdx = i + 1; break; }
  }
  const window = asc.slice(startIdx);
  if (!window.length) return [];
  const t0 = window[0].epoch_s;
  return window.filter(plausible).map((s) => ({
    t: (s.epoch_s - t0) / 60,
    volts: s.volts,
    tempC: s.temp_c,
  }));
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
  samples: { epoch_s: number; volts: number; temp_c: number | null }[],
  minMinutes = 20,
  chargingVolts = CHARGING_VOLTS,
): { startedAt: number; points: RestPoint[] }[] {
  const asc = [...samples].sort((a, b) => a.epoch_s - b.epoch_s);
  const out: { startedAt: number; points: RestPoint[] }[] = [];
  let cur: typeof asc = [];
  const flush = () => {
    if (cur.length) {
      const t0 = cur[0].epoch_s;
      // Dead-converter frames are gaps (see plausible); t0 still counts them.
      const pts = cur.filter(plausible).map((s) => ({ t: (s.epoch_s - t0) / 60, volts: s.volts, tempC: s.temp_c }));
      if (pts.length && pts[pts.length - 1].t >= minMinutes) out.push({ startedAt: t0, points: pts });
    }
    cur = [];
  };
  for (const s of asc) {
    if (s.volts >= chargingVolts) flush();          // the engine ran: rest over
    else cur.push(s);
  }
  flush();
  return out;
}
