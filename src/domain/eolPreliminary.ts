/**
 * The preliminary end-of-life card (OPEN_WORK E19): where the battery stands against the replace line now, and the
 * resistance trend so far with its range. It never gives a date. A date still needs wearTrend's 20 days of rested
 * starts over 90 days, because weeks of wear are smaller than the scatter between starts.
 *
 * Pure.
 */
import type { Chemistry } from '../device/contract';
import { crankSegmentKey, internalResistance, isMeasurementGrade, resistanceAt25C_Cdr, restedAnchorBefore, SOH_REPLACE_RATIO, CRANK_R_UNCERTAINTY, type GradedCrank, type RestedAnchor } from './estimation';
import { CCA_DERATE, CCA_DERATE_PLAUSIBLE } from './sohReference';
import { condemnResistance, olsFit, WEAR_MIN_DAYS, WEAR_MIN_SPAN_DAYS } from './wearTrend';

/** Fewer than this says nothing about a slope, even with its range beside it. */
export const PRELIM_TREND_MIN_DAYS = 8;
export const PRELIM_TREND_MIN_SPAN_DAYS = 14;

export interface PrelimTrend {
  /** Percent a year, with its 2-standard-error range. */
  slopePctPerYr: number; lo: number; hi: number;
  nStarts: number; spanDays: number;
}

export interface PreliminaryEol {
  rNowOhm: number;
  /** What a new battery should read: the measured baseline, or the rule of thumb. */
  rNewOhm: number;
  rLineOhm: number;
  /** Where the rule of thumb's range puts the line. Absent with a measured baseline. */
  rLineLoOhm: number | null; rLineHiOhm: number | null;
  /** Inside the measurement's own uncertainty of the line, it is at the line. */
  position: 'past' | 'at' | 'below';
  /** rNow as a percent of the line. */
  pctOfLine: number;
  ratedCca: number | null;
  impliedCca: number | null;
  lineCca: number | null;
  trend: PrelimTrend | null;
}

export function preliminaryEol(i: {
  rNowOhm: number | null | undefined; rRef: number | null | undefined; ratedCca: number | null | undefined; chemistry: Chemistry;
  cranks: readonly GradedCrank[]; anchors: readonly RestedAnchor[];
  /** The fit splits here (dataQuality.setupBoundaries): a calibration or setup change is a step, not wear. */
  boundaries?: readonly number[];
  /** The headline's band: a figure whose precision straddles the line is at it, wherever its median falls. */
  band?: string;
}): PreliminaryEol | null {
  const rNow = i.rNowOhm;
  if (rNow == null || !Number.isFinite(rNow) || rNow <= 0) return null;
  const rated = i.ratedCca != null && Number.isFinite(i.ratedCca) && i.ratedCca > 0 ? i.ratedCca : null;
  const baseline = i.rRef != null && Number.isFinite(i.rRef) && i.rRef > 0 ? i.rRef : null;
  const rLine = condemnResistance(baseline, rated, i.chemistry, CCA_DERATE);
  if (rLine == null) return null;
  const rNew = rLine * SOH_REPLACE_RATIO;
  const ratio = rNow / rLine;
  return {
    rNowOhm: rNow, rNewOhm: rNew, rLineOhm: rLine,
    rLineLoOhm: baseline ? null : condemnResistance(null, rated, i.chemistry, CCA_DERATE_PLAUSIBLE.lo),
    rLineHiOhm: baseline ? null : condemnResistance(null, rated, i.chemistry, CCA_DERATE_PLAUSIBLE.hi),
    position: ratio > 1 + CRANK_R_UNCERTAINTY ? 'past' : ratio < 1 - CRANK_R_UNCERTAINTY && i.band !== 'threshold' ? 'below' : 'at',
    pctOfLine: ratio * 100,
    ratedCca: rated,
    impliedCca: rated != null ? rated * (rNew / rNow) : null,
    lineCca: rated != null ? rated * SOH_REPLACE_RATIO : null,
    trend: resistanceTrendSoFar(i.cranks, i.chemistry, i.anchors, i.boundaries),
  };
}

/**
 * ln R25 per year over day means, so same-day starts do not count as independent. One offset per capture segment and
 * per stretch between setup changes, because a capture, calibration or setup change steps the reading and is not wear;
 * a term for rested starts, which read higher than restarts; and one for temperature.
 *
 * ⚠️ UTC DAYS, NOT THE PHONE'S. The same starts must give the same trend on every phone and in the final report, and a
 * local day would move it with the phone's time zone (found in CI: +39 % a year in Chicago, +42 % in UTC).
 */
export function resistanceTrendSoFar(
  cranks: readonly GradedCrank[], chemistry: Chemistry, anchors: readonly RestedAnchor[], boundaries: readonly number[] = [],
): PrelimTrend | null {
  const groups = new Map<string, { day: number; seg: string; rest: 'rested' | 'restart' | 'unknown'; lnR: number[]; T: number[] }>();
  let nStarts = 0;
  for (const c of cranks) {
    if (c.epochS == null || c.tempC == null || !isMeasurementGrade(c, chemistry, restedAnchorBefore(anchors, c.epochS))) continue;
    const r = internalResistance(c);
    if (r == null || !(r > 0)) continue;
    nStarts += 1;
    const day = Math.floor(c.epochS / 86400);
    const seg = `${crankSegmentKey(c)}|${boundaries.filter((b) => b <= c.epochS!).length}`;
    // ⚠️ UNKNOWN IS NOT RESTART. A phone that has pruned the raw log around an old start cannot classify it, and counting
    // those as restarts read the same battery -8 % a year on one phone and +29 % on another.
    const rest = c.restClass === 'rested' ? 'rested' : c.restClass === 'restart' ? 'restart' : 'unknown';
    const key = `${day}|${seg}|${rest}`;
    const g = groups.get(key) ?? { day, seg, rest, lnR: [], T: [] };
    g.lnR.push(Math.log(resistanceAt25C_Cdr(r, c.tempC)));
    g.T.push(c.tempC);
    groups.set(key, g);
  }
  const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
  const pts = [...groups.values()].map((g) => ({ ...g, y: mean(g.lnR), t: mean(g.T) }));
  const days = new Set(pts.map((p) => p.day));
  if (days.size < PRELIM_TREND_MIN_DAYS) return null;
  const d0 = Math.min(...days);
  const spanDays = Math.max(...days) - d0;
  if (spanDays < PRELIM_TREND_MIN_SPAN_DAYS) return null;
  const segs = [...new Set(pts.map((p) => p.seg))].slice(1);
  const hasRested = pts.some((p) => p.rest === 'rested') && pts.some((p) => p.rest !== 'rested');
  // A segment that is all unknown already has its own offset, so this term would be the same column.
  const unknownSegs = new Set(pts.filter((p) => p.rest === 'unknown').map((p) => p.seg));
  const hasUnknown = [...unknownSegs].some((seg) => pts.some((p) => p.seg === seg && p.rest !== 'unknown'));
  // A temperature term needs temperatures that differ, or it cannot be told from the intercept.
  const temps = pts.map((p) => p.t);
  const useTemp = Math.max(...temps) - Math.min(...temps) >= 3;
  // olsFit reads the slope and its standard error from column 1.
  const X = pts.map((p) => [1, (p.day - d0) / 365, ...segs.map((s) => (p.seg === s ? 1 : 0)), ...(hasRested ? [p.rest === 'rested' ? 1 : 0] : []), ...(hasUnknown ? [p.rest === 'unknown' ? 1 : 0] : []), ...(useTemp ? [p.t - 30] : [])]);
  if (X.length - X[0].length < 3) return null;
  const fit = olsFit(X, pts.map((p) => p.y));
  if (!fit || !Number.isFinite(fit.seSlope)) return null;
  const s = fit.b[1] * 100;
  const se = fit.seSlope * 100;
  return { slopePctPerYr: s, lo: s - 2 * se, hi: s + 2 * se, nStarts, spanDays };
}

const mOhm = (r: number) => (r * 1000).toFixed(2);
const signed = (x: number) => `${x > 0 ? '+' : ''}${Math.round(x)}`;

/** The card's heading, and the closed row's summary. */
export function eolHeading(e: PreliminaryEol): string {
  if (e.position === 'past') return 'Past the replace line';
  if (e.position === 'at') return 'At the replace line';
  return `${Math.round(100 - e.pctOfLine)} % below the replace line`;
}

export function eolStrengthText(e: PreliminaryEol): string {
  const now = `Now ${mOhm(e.rNowOhm)} mΩ. Replace at ${mOhm(e.rLineOhm)} mΩ.`;
  if (e.impliedCca == null || e.lineCca == null || e.ratedCca == null) return now;
  return `${now} It cranks like about ${Math.round(e.impliedCca)} CCA. The line is ${Math.round(e.lineCca)} CCA, ${Math.round(SOH_REPLACE_RATIO * 100)} % of its ${Math.round(e.ratedCca)} rating.`;
}

export function eolTrendText(t: PrelimTrend | null, datePublished = false): string {
  const dateNote = datePublished ? '' : ` A replacement date takes ${WEAR_MIN_DAYS} days of overnight starts over ${WEAR_MIN_SPAN_DAYS} days.`;
  if (!t) return `Not enough starts for a trend yet.${dateNote}`;
  // ⚠️ THE RANGE, NOT A POINT, WHILE THE RANGE INCLUDES NO CHANGE. Over weeks the point moves with how the same starts are
  // grouped; only the range is a fair statement of what they show.
  if (t.lo <= 0 && t.hi >= 0) {
    return `No clear change in resistance yet: somewhere between ${signed(t.lo)} and ${signed(t.hi)} % a year, from ${t.nStarts} starts over ${t.spanDays} days.${dateNote}`;
  }
  // ⚠️ NEVER "WEAR" ON WEEKS. Season and soak move R25 by more than weeks of wear do (OPEN_WORK E19), so a range clear of
  // zero over a short span says the reading moved, not why.
  return `Resistance so far: ${signed(t.slopePctPerYr)} % a year, range ${signed(t.lo)} to ${signed(t.hi)}, from ${t.nStarts} starts over ${t.spanDays} days. Over weeks that can be the season rather than wear.${dateNote}`;
}

export function eolAboutText(e: PreliminaryEol): string {
  const pct = Math.round(SOH_REPLACE_RATIO * 100);
  const line = `The replace line is the resistance at which a battery can deliver only ${pct} % of its rated cranking amps, about ${(1 / SOH_REPLACE_RATIO).toFixed(2)} times what a new one reads.`;
  if (e.rLineLoOhm == null || e.rLineHiOhm == null) return `${line} This battery's own measured baseline sets it.`;
  return `${line} A new battery's reading has not been measured on this hardware, so it comes from a rule of thumb. That rule could put the line anywhere from ${mOhm(e.rLineLoOhm)} to ${mOhm(e.rLineHiOhm)} mΩ, the shaded band.`;
}
