/**
 * State of charge and state of health OVER TIME, for the vehicle screen's two
 * history charts (Chris, 2026-10-20).
 *
 * ⚠️ NEITHER IS A NEW ESTIMATE. Each point is a figure the app already
 * computes, re-run as of an earlier moment, so a chart can never show a number
 * the headline would have refused:
 *
 *   SoH - computeSoh() over the HEADLINE_CRANK_WINDOW cranks up to and
 *         including each crank that enters its median - the window
 *         store.ts gives the headline. A point exists only where computeSoh
 *         would have given a band (displaySoh not null). The newest point IS
 *         the headline when fed the same cranks and anchors
 *         (store.historyAnchors).
 *   SoC - the BOARD'S coulomb-counted state of charge as it logged it
 *         (samples.soc, hourly), and beside it every settled resting reading
 *         turned into a charge on the chemistry curve at its own temperature.
 *         The rested readings are drawn as separate dots, never blended in.
 *
 * ⚠️ NO "DRIFT" FIGURE BETWEEN THE LINE AND THE DOTS. The firmware resets its
 * count to its own 65-minute reading at every rest, and again at a 12-hour
 * one (main.cpp: setSoc on every OCV-method change) - so the count beside a
 * settled reading has just been re-anchored to that same rest, and the gap
 * measures the 65-minute reading against the later one, not drift. A version
 * of this file printed that gap as drift; review caught it.
 *
 * Pure; __tests__/history.test.ts.
 */
import { currentCaveat } from './currentCaveat';
import {
  computeSoh, CRANK_R_UNCERTAINTY, HEADLINE_CRANK_WINDOW, impliedSocPct, internalResistance, isMeasurementGrade,
  MONTHS_REMAINING_MIN_SPAN_DAYS, restedVoltsBefore, WEAR_TREND_MIN_DAYS, type RestedAnchor, type SohInput, type SohResult,
} from './estimation';

/* ---------------------------------------------------------------- SoH */

export interface SohHistoryPoint {
  /** The crank's time: the moment this figure became the headline. */
  t: number;
  /** 0..1, CDR temperature curve - what the headline shows. */
  soh: number;
  /** 0..1 on the Arrhenius curve, or null: the spread is the curve choice. */
  sohArrhenius: number | null;
  band: SohResult['band'];
  /** How many cranks the median behind this point used (at most 10). */
  cranksUsed: number;
}

/**
 * The headline state of health as it stood after each measurement-grade crank,
 * oldest first.
 *
 * `cranks` in any order; ones without a time are left out (they cannot be
 * placed on a time axis, and the headline orders by time too).
 */
export function sohHistory(input: Omit<SohInput, 'now'>): SohHistoryPoint[] {
  const sorted = input.cranks
    .filter((c) => c.epochS != null && Number.isFinite(c.epochS) && c.epochS > 0)
    .sort((a, b) => (a.epochS! - b.epochS!) || (a.seq - b.seq));
  const out: SohHistoryPoint[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const c = sorted[i];
    // A point per crank that ENTERS the median: admitted by the gate and with
    // a resistance computeSoh can use (the gate does not test dI itself).
    if (!isMeasurementGrade(c, input.chemistry, restedVoltsBefore(input.restedOcv ?? [], c.epochS))) continue;
    const r = internalResistance(c);
    if (r == null || !(r > 0)) continue;
    // The headline's window as it stood then, newest first: computeSoh only
    // ever sees listCranks(..., HEADLINE_CRANK_WINDOW). Also what keeps this
    // linear in the number of cranks.
    const window = sorted.slice(Math.max(0, i + 1 - HEADLINE_CRANK_WINDOW), i + 1).reverse();
    const s = computeSoh({ ...input, cranks: window, now: c.epochS! });
    if (s.band === 'unknown') continue;
    out.push({
      t: c.epochS!, soh: s.soh, sohArrhenius: s.sohByArrhenius, band: s.band,
      cranksUsed: Math.min(s.cranksUsable, 10),
    });
  }
  return out;
}

/* ---------------------------------------------------------------- SoC */

/** One hour of the board's logged state of charge (fraction 0..1). */
export interface HourlySoc { hour_s: number; soc: number }

export interface SocHistory {
  /** The board's coulomb count, percent, one point per hour it logged one. */
  counted: { t: number; v: number }[];
  /** Settled resting readings on the chemistry curve, percent. */
  rested: { t: number; v: number; volts: number }[];
}

/**
 * @param raw     hourly averages of the raw samples still on the phone (DB.listHourlySoc)
 * @param rollups hourly rollups for the hours whose raw samples were pruned (DB.listRollups)
 * @param anchors settled resting readings - the SAME anchors the SoH gate uses
 *                (qualifiedRestedAnchors, plus the store's pre-crank log anchors)
 */
export function socHistory(a: {
  raw: HourlySoc[];
  rollups: { hour_s: number; soc_avg: number | null }[];
  anchors: (RestedAnchor & { tempC?: number | null })[];
  chemistry: unknown;
  sinceS: number;
}): SocHistory {
  const byHour = new Map<number, number>();
  // Rollups first, so an hour that still has its raw samples is read from those.
  for (const r of a.rollups) {
    if (r.soc_avg != null && Number.isFinite(r.soc_avg) && r.hour_s >= a.sinceS) byHour.set(r.hour_s, r.soc_avg);
  }
  for (const r of a.raw) {
    if (Number.isFinite(r.soc) && r.hour_s >= a.sinceS) byHour.set(r.hour_s, r.soc);
  }
  const counted = [...byHour.entries()]
    .filter(([, s]) => s >= 0 && s <= 1)
    .sort((x, y) => x[0] - y[0])
    .map(([t, s]) => ({ t, v: Math.round(s * 1000) / 10 }));

  const seen = new Set<number>();
  const rested: SocHistory['rested'] = [];
  for (const x of a.anchors) {
    if (!(x.epochS >= a.sinceS) || !Number.isFinite(x.volts) || seen.has(x.epochS)) continue;
    const pct = impliedSocPct(x.volts, a.chemistry, x.tempC ?? null);
    if (pct == null) continue;
    seen.add(x.epochS);
    rested.push({ t: x.epochS, v: pct, volts: x.volts });
  }
  rested.sort((x, y) => x.t - y.t);
  return { counted, rested };
}

/* ------------------------------------------------------------ captions */

const day = (t: number) => new Date(t * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' });

/**
 * Under the charge chart: what the line and the dots are, why the line steps,
 * and the current-channel caveat.
 */
export function socHistoryCaption(h: SocHistory, zeroed: number | boolean | null | undefined): string {
  const parts: string[] = [];
  parts.push(h.counted.length
    ? "The line is the monitor's own coulomb count, averaged per hour; it breaks where nothing was logged. "
      + 'The monitor resets it to its own 65-minute resting reading at every rest - a reading the app does not use as an anchor because it reads high - so the line steps at each rest.'
    : 'The monitor logged no charge count in this window - it counts only once a resting reading has anchored it.');
  parts.push(h.rested.length
    ? `The ${h.rested.length === 1 ? 'dot is the settled resting reading' : `dots are the ${h.rested.length} settled resting readings`} (4 h or more after the engine stopped) on the chemistry curve at ${h.rested.length === 1 ? 'its' : 'their'} own temperature. Where the line and the dots disagree, trust the dots.`
    : 'No settled resting reading (4 h or more after the engine stopped) in this window to check the count against.');
  const caveat = currentCaveat(zeroed);
  if (caveat && h.counted.length) parts.push(caveat);
  return parts.join(' ');
}

/**
 * Under the health chart: what each point is, the temperature-curve spread,
 * and - the part that matters - whether the span is long enough for the line
 * to mean wear at all.
 */
export function sohHistoryCaption(series: SohHistoryPoint[]): string {
  if (!series.length) return '';
  const first = series[0];
  const last = series[series.length - 1];
  const spanDays = (last.t - first.t) / 86400;
  const parts = [
    `Health as the headline stood after each usable crank: ${series.length} points, ${day(first.t)} to ${day(last.t)}, each the median of up to ten cranks.`,
    'The shaded spread is the two temperature curves (the line is the CDR curve the headline uses, the other edge Arrhenius) - both fed engine-bay air, not the electrolyte.',
  ];
  if (spanDays < WEAR_TREND_MIN_DAYS) {
    const n = Math.max(1, Math.round(spanDays));
    parts.push(`${spanDays < 1 ? 'Under a day' : `${n} day${n === 1 ? '' : 's'}`} of cranks is too short for this line to show wear: one crank's resistance scatters about ${Math.round(CRANK_R_UNCERTAINTY * 100)} %, more than a healthy battery ages in a year.`);
  } else if (spanDays < MONTHS_REMAINING_MIN_SPAN_DAYS) {
    parts.push(`${Math.round(spanDays)} days of cranks: a real slope needs about ${MONTHS_REMAINING_MIN_SPAN_DAYS}, which is also what the months-of-service-left figure waits for.`);
  }
  return parts.join(' ');
}
