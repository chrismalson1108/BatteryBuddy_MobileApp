/**
 * The wear trend: is the battery's 25 °C resistance rising, and if so how
 * many months until it reaches the condemn line? (plan B3.3, SOH-11; C4,
 * C17, C29; D12.)
 *
 * WHAT IT REPLACES. projectMonthsRemaining fitted a per-crank OLS line across
 * capture breaks on a 30-record window: same-day cranks counted as
 * independent, the 0.29 capture step (+4.6 %) read as wear, and a cold week
 * read as decay. It is gone (SohResult.monthsRemaining is always null, C4).
 *
 * THE METHOD.
 *  - Data: every crank of the battery that is measurement-grade, a RESTED
 *    start (restClass.ts), not a LOADED start (E34; PR #118 review 118-3), of the NEWEST capture segment (C17: rev 4 is its
 *    own segment until a cited check joins it to B), and after the newest
 *    trend boundary (plan 4.2: EARLY_FW_ERA, GROUND_TEST, INSTALL_CHANGE,
 *    CALIBRATION_CHANGE, CAPTURE_CHANGE - fits split there).
 *  - One point per local day: the mean of ln(CDR R25) and of the board
 *    temperature, so same-day cranks are not counted as independent.
 *  - Fit: if at least WEAR_COVARIATE.minColdDays day means are colder than
 *    25 °C and min(0, T_day - 25) spans WEAR_COVARIATE.minSpanC or more,
 *    ln R = b0 + b1 t + b2 min(0, T - 25) (the cold curve's error is fitted,
 *    not trusted); otherwise day means under 21 °C are dropped and
 *    ln R = b0 + b1 t. OLS, slope SE from the residuals; t in years.
 *  - Published only if: nDays >= WEAR_MIN_DAYS (20), span >= WEAR_MIN_SPAN_DAYS
 *    (90), slope > 0 and t >= WEAR_MIN_T (2.0).
 *  - Months to the condemn line: R_now = exp(fit at the last day, at 25 °C);
 *    R_cond(d) = (baseline ?? 5.4 d / CCA) / 0.65;
 *    months(s, d) = 12 ln(R_cond(d) / R_now) / s;
 *    mid (s, 0.42), lo (s + 2 SE, 0.35), hi (s - 2 SE, 0.50; open when
 *    s - 2 SE <= 0). atThresholdNow = R_now >= R_cond(0.42).
 *
 * DERIVATION (plan, eol_mc.py, 4,000 seeds; MODEL-CONDITIONAL): false publish
 * 1.8 / 2.6 / 2.1 % at 90 / 120 / 180 days; power at 10 %/yr over 120 days
 * 99.8 %; a 50 %-wrong cold curve from autumn into winter: false publish 100 %
 * without the covariate, 2.9 % with it. Re-checked on B2.3's generator in
 * __tests__/wearTrend.test.ts.
 *
 * WHAT IT REFUSES. Under 20 day means or a 90-day span, a flat or falling
 * slope, t < 2, an unknown or ambiguous segment, no reference. No date from
 * two points or one crank.
 */
import { Chemistry } from '../device/contract';
import { isChemistry } from './chemistry';
import {
  CCA_DERATE, CCA_DERATE_PLAUSIBLE, SOH_REPLACE_BELOW, crankSegmentKey, ratioFromSoh, expectedNewResistance, internalResistance,
  isMeasurementGrade, loadedStart, resistanceAt25C_Cdr, restedAnchorBefore, type GradedCrank, type RestedAnchor,
} from './sohEstimation';

/** Day means a trend needs before it may be published (supersedes MONTHS_REMAINING_MIN_CRANKS, C4). */
export const WEAR_MIN_DAYS = 20;
/** First to last day mean, days (supersedes MONTHS_REMAINING_MIN_SPAN_DAYS, C4). */
export const WEAR_MIN_SPAN_DAYS = 90;
/** slope / SE at or above this. */
export const WEAR_MIN_T = 2.0;
/** The cold covariate is fitted only with this many day means under coldBelowC spanning minSpanC of min(0, T - 25). */
export const WEAR_COVARIATE = Object.freeze({ minColdDays: 10, coldBelowC: 25, minSpanC: 8 });
/** Without the covariate, day means under this (the CDR curve's checked floor) are dropped. */
export const WEAR_WARM_FLOOR_C = 21;

export type WearStatus =
  | 'published' | 'too-few-days' | 'span' | 'not-rising' | 'not-significant' | 'segment-unknown' | 'no-reference';

export interface WearTrend {
  status: WearStatus;
  /** One sentence: why it is (not) published. */
  reason: string;
  /** b1 x 100: percent per year in ln units (about %/yr for small slopes). */
  slopePctPerYr: number | null;
  sePctPerYr: number | null;
  t: number | null;
  nDays: number;
  spanDays: number;
  usedCovariate: boolean;
  /** Months to the condemn line (see the header); null unless published. monthsHi is Infinity when open. */
  monthsLo: number | null;
  monthsMid: number | null;
  monthsHi: number | null;
  /** R_now >= R_cond(0.42): shown only when the band is 'threshold' or 'replace'. */
  atThresholdNow: boolean;
  /** The fit's 25 °C resistance at the last day, ohms. */
  rNowOhm: number | null;
  /** The capture segment and the boundary the fit starts after. */
  segment: string | null;
  fromS: number | null;
}

export interface WearOpts {
  /** The battery's baseline resistance (ohms at 25 °C), when it has one. */
  rRef?: number | null;
  ratedCca: number | null;
  chemistry: Chemistry;
  anchors?: readonly RestedAnchor[];
  nowS: number;
  /** dataQuality.boundaries(): the fit uses only cranks at or after the newest one at or before nowS. */
  boundaries?: readonly number[];
  /** Seconds east of UTC for the local day; default the phone's own zone at each epoch. */
  tzOffsetS?: number;
  /** TEST ONLY: skip the span gate (to read the significance a short history would have). */
  testSkipSpanGate?: boolean;
}

const DAY_S = 86400;

function localDay(epochS: number, tz: number | undefined): number {
  const off = tz ?? -new Date(epochS * 1000).getTimezoneOffset() * 60;
  return Math.floor((epochS + off) / DAY_S);
}

/** Solve a small symmetric system by Gauss-Jordan; null when singular. */
function solve(a: number[][], b: number[]): number[] | null {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    if (!(Math.abs(m[p][c]) > 1e-12)) return null;
    [m[c], m[p]] = [m[p], m[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = m[r][c] / m[c][c];
      for (let k = c; k <= n; k++) m[r][k] -= f * m[c][k];
    }
  }
  return m.map((row, i) => row[n] / row[i]);
}

/** OLS y = X b with the residual variance; the covariance's slope element (column 1). */
export function olsFit(x: readonly number[][], y: readonly number[]): { b: number[]; seSlope: number } | null {
  const n = y.length;
  const p = x[0]?.length ?? 0;
  if (n <= p) return null;
  const xtx = Array.from({ length: p }, (_, i) => Array.from({ length: p }, (_, j) => x.reduce((s, r) => s + r[i] * r[j], 0)));
  const xty = Array.from({ length: p }, (_, i) => x.reduce((s, r, k) => s + r[i] * y[k], 0));
  const b = solve(xtx, xty);
  if (!b) return null;
  const sse = y.reduce((s, yi, k) => s + (yi - x[k].reduce((t, xi, j) => t + xi * b[j], 0)) ** 2, 0);
  const s2 = sse / (n - p);
  // Column 1 of (X'X)^-1: solve X'X v = e1.
  const e1 = Array.from({ length: p }, (_, i) => (i === 1 ? 1 : 0));
  const v = solve(xtx, e1);
  if (!v) return null;
  return { b, seSlope: Math.sqrt(Math.max(0, s2 * v[1])) };
}

/** months(s, d) = 12 ln(R_cond / R_now) / s, never negative; Infinity for s <= 0. */
export function monthsToCondemn(rNowOhm: number, rCondOhm: number, slopePerYr: number): number {
  if (!(slopePerYr > 0)) return Infinity;
  return Math.max(0, (12 * Math.log(rCondOhm / rNowOhm)) / slopePerYr);
}

/**
 * R_cond(d) = (baseline ?? 5.4 d / CCA) / 0.65, ohms: the resistance at which
 * health reaches SOH_REPLACE_BELOW. On the linear scale (firmware 0.40.0) that
 * is R_ref (2 - SOH_REPLACE_BELOW), the same R_ref / 0.65 as under the ratio.
 */
export function condemnResistance(rRef: number | null | undefined, ratedCca: number | null, chemistry: Chemistry, d: number): number | null {
  const ref = rRef != null && Number.isFinite(rRef) && rRef > 0 ? rRef
    : ratedCca != null && Number.isFinite(ratedCca) && ratedCca > 0 ? expectedNewResistance(ratedCca, chemistry, d) : null;
  return ref == null ? null : ref * ratioFromSoh(SOH_REPLACE_BELOW);
}

export function wearTrend(cranks: readonly GradedCrank[], o: WearOpts): WearTrend {
  const base: WearTrend = {
    status: 'too-few-days', reason: '', slopePctPerYr: null, sePctPerYr: null, t: null, nDays: 0, spanDays: 0,
    usedCovariate: false, monthsLo: null, monthsMid: null, monthsHi: null, atThresholdNow: false, rNowOhm: null,
    segment: null, fromS: null,
  };
  const refuse = (status: WearStatus, reason: string, extra: Partial<WearTrend> = {}): WearTrend => ({ ...base, ...extra, status, reason });
  if (!isChemistry(o.chemistry)) return refuse('no-reference', 'Battery chemistry unknown: no curve to grade a crank against.');
  if (condemnResistance(o.rRef, o.ratedCca, o.chemistry, CCA_DERATE) == null) {
    return refuse('no-reference', "Set the battery's CCA rating: there is no condemn line to project to.");
  }
  const fromS = Math.max(-Infinity, ...(o.boundaries ?? []).filter((b) => Number.isFinite(b) && b <= o.nowS));
  const anchors = o.anchors ?? [];
  const graded = cranks
    .filter((c) => c.epochS != null && Number.isFinite(c.epochS) && c.epochS <= o.nowS && c.epochS >= fromS)
    .filter((c) => c.restClass === 'rested' && isMeasurementGrade(c, o.chemistry, restedAnchorBefore(anchors, c.epochS)))
    // ⚠️ PR #118 REVIEW 118-3: NOT FROM A LOADED START (OPEN_WORK E34), as the commissioning baseline. A loaded start
    // after 8 h parked is 'rested' and passes the gate, and neither the trend nor the months eolMethods qualifies from
    // it carries the 'loaded-start' cap (Estimated at best) a figure that includes one must.
    .filter((c) => !loadedStart(c))
    .slice().sort((a, b) => (b.epochS! - a.epochS!) || (b.seq - a.seq));
  const segment = graded.length ? crankSegmentKey(graded[0]) : null;
  const ctx = { segment, fromS: Number.isFinite(fromS) ? fromS : null };
  if (segment === '*' || segment === 'null') {
    return refuse('segment-unknown', 'The capture revision of the newest starts is not known, so a trend could pool two capture versions.', ctx);
  }
  const pts = graded.filter((c) => crankSegmentKey(c) === segment).map((c) => {
    const r = internalResistance(c);
    return r != null && r > 0 && c.tempC != null ? { day: localDay(c.epochS!, o.tzOffsetS), lnR: Math.log(resistanceAt25C_Cdr(r, c.tempC)), T: c.tempC } : null;
  }).filter((p): p is { day: number; lnR: number; T: number } => p != null);
  const byDay = new Map<number, { lnR: number[]; T: number[] }>();
  for (const p of pts) {
    const d = byDay.get(p.day) ?? { lnR: [], T: [] };
    d.lnR.push(p.lnR); d.T.push(p.T);
    byDay.set(p.day, d);
  }
  const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
  let days = [...byDay.entries()].sort((a, b) => a[0] - b[0]).map(([day, v]) => ({ day, lnR: mean(v.lnR), T: mean(v.T) }));
  const cold = days.filter((d) => d.T < WEAR_COVARIATE.coldBelowC);
  const cov = days.map((d) => Math.min(0, d.T - WEAR_COVARIATE.coldBelowC));
  const usedCovariate = cold.length >= WEAR_COVARIATE.minColdDays && Math.max(...cov) - Math.min(...cov) >= WEAR_COVARIATE.minSpanC;
  if (!usedCovariate) days = days.filter((d) => d.T >= WEAR_WARM_FLOOR_C);
  const nDays = days.length;
  const spanDays = nDays ? days[nDays - 1].day - days[0].day : 0;
  const shape = { ...ctx, nDays, spanDays, usedCovariate };
  if (nDays < 3) return refuse('too-few-days', `${nDays} day${nDays === 1 ? '' : 's'} of rested starts: a trend needs ${WEAR_MIN_DAYS} over ${WEAR_MIN_SPAN_DAYS} days.`, shape);
  const d0 = days[0].day;
  const X = days.map((d) => (usedCovariate ? [1, (d.day - d0) / 365, Math.min(0, d.T - WEAR_COVARIATE.coldBelowC)] : [1, (d.day - d0) / 365]));
  const fit = olsFit(X, days.map((d) => d.lnR));
  if (!fit) return refuse('too-few-days', 'The day means do not determine a line.', shape);
  const s = fit.b[1];
  const se = fit.seSlope;
  const t = se > 0 ? s / se : (s > 0 ? Infinity : -Infinity);
  const rNow = Math.exp(fit.b[0] + s * ((days[nDays - 1].day - d0) / 365));
  const rCondMid = condemnResistance(o.rRef, o.ratedCca, o.chemistry, CCA_DERATE)!;
  const fitted = { ...shape, slopePctPerYr: s * 100, sePctPerYr: se * 100, t, rNowOhm: rNow, atThresholdNow: rNow >= rCondMid };
  if (!o.testSkipSpanGate && spanDays < WEAR_MIN_SPAN_DAYS) {
    return refuse('span', `${spanDays} days of rested starts: a real slope needs ${WEAR_MIN_SPAN_DAYS}.`, fitted);
  }
  if (!(s > 0)) return refuse('not-rising', 'The resistance is not rising: no end-of-life date.', fitted);
  if (!(t >= WEAR_MIN_T)) return refuse('not-significant', `The rise is not significant (t = ${t.toFixed(2)}, ${WEAR_MIN_T} needed).`, fitted);
  if (nDays < WEAR_MIN_DAYS) return refuse('too-few-days', `${nDays} days of rested starts: a trend needs ${WEAR_MIN_DAYS}.`, fitted);
  const rLo = condemnResistance(o.rRef, o.ratedCca, o.chemistry, CCA_DERATE_PLAUSIBLE.lo)!;
  const rHi = condemnResistance(o.rRef, o.ratedCca, o.chemistry, CCA_DERATE_PLAUSIBLE.hi)!;
  return {
    ...base, ...fitted, status: 'published',
    reason: `Rising ${(s * 100).toFixed(1)} ± ${(se * 100).toFixed(1)} %/yr over ${nDays} days of rested starts.`,
    monthsMid: monthsToCondemn(rNow, rCondMid, s),
    monthsLo: monthsToCondemn(rNow, rLo, s + 2 * se),
    monthsHi: s - 2 * se > 0 ? monthsToCondemn(rNow, rHi, s - 2 * se) : Infinity,
  };
}
