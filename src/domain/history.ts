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
 * ⚠️ THE COUNT IS AN ESTIMATE BETWEEN RE-ANCHORS, AND THOSE CAN BE DAYS APART.
 * The firmware re-anchors its count whenever it PUBLISHES a resting reading
 * (main.cpp: setSoc on every OCV-method change). On a car that wakes itself
 * (733a wakes at about +0.5, +5.0, +7.0 and +9.5 h after key-off, and each
 * wake of 0.5 A or more restarts the board's rest clock) it rarely does: on Lukesmobile the count ran 91.7 h without one, and 12-hour
 * readings then corrected it by -14.1 to +7.6 points (data review 2026-10-20
 * 2.1). So the line carries a band that widens with the time since the last
 * re-anchor the phone knows of, sized from the current-channel offset - and
 * no "drift" figure is printed between line and dots, because the gap beside
 * a reading the board itself anchored to is not drift.
 *
 * ⚠️ AND A 4-HOUR READING STILL READS HIGH. The voltage is still falling at 12
 * h (2026-10-20 3.3), so dots are drawn two ways: filled at 12 h or more,
 * hollow at 4-12 h.
 *
 * ⚠️ A READING WHOSE TEMPERATURE WAS NOT MEASURED IS NOT DRAWN AT ALL (plan
 * B1.6, D6). It used to be a hollow dot converted at an assumed 25 C - the
 * 10-19 12-hour reading on 733a, taken while its sensor was stuck at
 * 19.625 C, among them. Now it gets no dot, and the caption counts it.
 *
 * Pure; __tests__/history.test.ts.
 */
import { isChemistry } from './chemistry';
import { currentCaveat, isZeroed } from './currentCaveat';
import { CURRENT_OFFSET_WORST_CASE_A } from './parasitic';
import { TRUE_REST_S } from './restClock';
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
  /**
   * The board's coulomb count, percent, one point per hour it logged one;
   * lo/hi the band a worst-case current offset could have carried it since
   * the last re-anchor the phone knows of (absent once the channel is zeroed,
   * or with no rated capacity).
   */
  counted: { t: number; v: number; lo?: number; hi?: number }[];
  /**
   * Resting readings (4 h+) on the chemistry curve, percent; `settled` at 12 h
   * or more. Only readings at a MEASURED temperature: one whose temperature
   * is missing, stuck (tempFrozen) or annotated has no dot (notPlotted).
   * `frozen` is never set any more; it stays optional for old callers.
   */
  rested: { t: number; v: number; volts: number; settled: boolean; frozen?: boolean }[];
  /** Resting readings in the window left out because their temperature was not measured (B1.6). */
  notPlotted?: number;
  /** The longest stretch, in hours, the count ran without a re-anchor the phone knows of; null without one. */
  longestUnanchoredH: number | null;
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
  anchors: RestedAnchor[];
  chemistry: unknown;
  sinceS: number;
  /** When the board published a resting reading - each one re-anchors its count (DB.listBoardOcv epochs). */
  reanchorsS?: number[];
  ratedAh?: number | null;
  zeroed?: number | boolean | null;
}): SocHistory {
  const byHour = new Map<number, number>();
  // Rollups first, so an hour that still has its raw samples is read from those.
  for (const r of a.rollups) {
    if (r.soc_avg != null && Number.isFinite(r.soc_avg) && r.hour_s >= a.sinceS) byHour.set(r.hour_s, r.soc_avg);
  }
  for (const r of a.raw) {
    if (Number.isFinite(r.soc) && r.hour_s >= a.sinceS) byHour.set(r.hour_s, r.soc);
  }
  const pts = [...byHour.entries()]
    .filter(([, s]) => s >= 0 && s <= 1)
    .sort((x, y) => x[0] - y[0]);
  // Re-anchors, ascending. Before the first one the phone knows of, the time
  // since the window's first counted hour is a LOWER bound on the true age.
  const re = (a.reanchorsS ?? []).filter(Number.isFinite).sort((x, y) => x - y);
  const firstT = pts.length ? pts[0][0] : 0;
  const lastAnchorAt = (t: number) => {
    let at: number | null = null;
    for (const x of re) { if (x <= t) at = x; else break; }
    return at ?? firstT;
  };
  const band = !isZeroed(a.zeroed) && a.ratedAh != null && a.ratedAh > 0;
  const counted: SocHistory['counted'] = pts.map(([t, s]) => {
    const v = Math.round(s * 1000) / 10;
    if (!band) return { t, v };
    const mid = t + 1800;   // hour_s is the hour's start
    const hours = Math.max(0, (mid - lastAnchorAt(mid)) / 3600);
    const w = (CURRENT_OFFSET_WORST_CASE_A * hours / a.ratedAh!) * 100;
    return { t, v, lo: Math.max(0, Math.round((v - w) * 10) / 10), hi: Math.min(100, Math.round((v + w) * 10) / 10) };
  });
  let longest: number | null = null;
  if (re.length && pts.length) {
    const inWin = [firstT, ...re.filter((x) => x > firstT && x <= pts[pts.length - 1][0]), pts[pts.length - 1][0] + 3600];
    for (let i = 1; i < inWin.length; i++) longest = Math.max(longest ?? 0, (inWin[i] - inWin[i - 1]) / 3600);
  }

  const seen = new Set<number>();
  const rested: SocHistory['rested'] = [];
  const unmeasured = new Set<number>();
  const chemOk = isChemistry(a.chemistry);
  for (const x of a.anchors) {
    if (!(x.epochS >= a.sinceS) || !Number.isFinite(x.volts) || seen.has(x.epochS)) continue;
    const pct = impliedSocPct(x.volts, a.chemistry, x.tempC ?? null, !x.tempFrozen);
    if (pct == null) {
      // An unknown chemistry has no curve for any reading; only a known one
      // can say the TEMPERATURE was the reason.
      if (chemOk) unmeasured.add(x.epochS);
      continue;
    }
    seen.add(x.epochS);
    rested.push({ t: x.epochS, v: pct, volts: x.volts, settled: (x.restedS ?? 0) >= TRUE_REST_S });
  }
  for (const t of seen) unmeasured.delete(t);
  rested.sort((x, y) => x.t - y.t);
  return {
    counted, rested, longestUnanchoredH: longest == null ? null : Math.round(longest),
    ...(unmeasured.size ? { notPlotted: unmeasured.size } : {}),
  };
}

/* ------------------------------------------------------------ captions */

const day = (t: number) => new Date(t * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' });

/**
 * Under the charge chart: what the line, its band and the dots are, and the
 * current-channel caveat.
 */
export function socHistoryCaption(h: SocHistory, zeroed: number | boolean | null | undefined): string {
  const parts: string[] = [];
  if (h.counted.length) {
    parts.push("The line is the monitor's own coulomb count, averaged per hour - an estimate. It jumps when the monitor "
      + 'anchors it to a resting reading of its own and drifts in between'
      + (h.longestUnanchoredH != null && h.longestUnanchoredH >= 24
        ? `; the longest stretch without one here was ${h.longestUnanchoredH} h.` : '.'));
    if (h.counted.some((p) => p.lo != null)) {
      // ⚠️ NOT "THIS BOARD'S MEASURED OFFSET" (review of build 58, F3): no
      // board has a measured offset - none has been zeroed. What the data
      // review found is that the apparent parked current moves with board
      // temperature far more steeply than the firmware assumes, so the
      // datasheet figure is a floor for the error, not a ceiling.
      parts.push(`The shaded band is how far a ${Math.round(CURRENT_OFFSET_WORST_CASE_A * 1000)} mA current offset `
        + "(the amplifier's datasheet figure) could have carried it since the last re-anchor this phone knows of. "
        + 'The offset drifts with temperature, so the real error can be larger; zeroing the current channel '
        + '(vehicle cable off the busbar) is what shrinks it.');
    }
  } else {
    parts.push('The monitor logged no charge count in this window - it counts only once a resting reading has anchored it.');
  }
  const filled = h.rested.filter((r) => r.settled).length;
  const hollow = h.rested.length - filled;
  const left = h.notPlotted ?? 0;
  if (h.rested.length) {
    parts.push([
      filled ? `Filled dots: ${filled} resting reading${filled === 1 ? '' : 's'} 12 h or more after the engine stopped - the best measure of charge here.` : '',
      hollow ? `Hollow dots: ${hollow} at 4-12 h, which still read high.` : '',
      'Each is on the chemistry curve at its own temperature. Where the line and the dots disagree, trust the dots.',
    ].filter(Boolean).join(' '));
  } else if (!left) {
    parts.push('No resting reading (4 h or more after the engine stopped) in this window to check the count against.');
  }
  // ⚠️ COUNTED, NOT DRAWN (plan B1.6): a reading at a temperature nobody
  // measured would be a dot converted at an assumed 25 °C.
  if (left) {
    parts.push(`${left} resting reading${left === 1 ? '' : 's'} not plotted: ${left === 1 ? 'its' : 'their'} temperature was not measured.`);
  }
  // The band sentence already says what the unzeroed channel does; the
  // generic caveat's "up to 200 mA" would contradict "can be larger".
  const caveat = currentCaveat(zeroed);
  if (caveat && h.counted.length && !h.counted.some((p) => p.lo != null)) parts.push(caveat);
  return parts.join(' ');
}

/**
 * Under the health chart: what each point is, the temperature-curve spread,
 * and - the part that matters - whether the span is long enough for the line
 * to mean wear at all.
 */
export function sohHistoryCaption(series: SohHistoryPoint[], o: { frozenLeftOut?: number } = {}): string {
  if (!series.length) return '';
  const first = series[0];
  const last = series[series.length - 1];
  const spanDays = (last.t - first.t) / 86400;
  // ⚠️ NO ARRHENIUS SPREAD (data review 2026-10-20 4.4): on board temperature
  // its scatter was 13.9 % against 2.6 % for the CDR curve, so drawing it as a
  // plausible edge of the health figure was drawing noise.
  const parts = [
    `Health as the headline stood after each usable crank: ${series.length} points, ${day(first.t)} to ${day(last.t)}, each the median of up to ten cranks on the CDR temperature curve, fed the monitor's board temperature (engine-bay air), not the battery's.`,
    'Firmware 0.29 changed how starts are captured and moved readings about 5 %: a step across that update is not wear.',
  ];
  if (o.frozenLeftOut) {
    parts.push(`${o.frozenLeftOut} start${o.frozenLeftOut === 1 ? ' is' : 's are'} left out: the monitor's temperature reading was stuck, so ${o.frozenLeftOut === 1 ? 'it' : 'they'} cannot be corrected to 25 °C.`);
  }
  if (spanDays < WEAR_TREND_MIN_DAYS) {
    const n = Math.max(1, Math.round(spanDays));
    parts.push(`${spanDays < 1 ? 'Under a day' : `${n} day${n === 1 ? '' : 's'}`} of cranks is too short for this line to show wear: one crank's resistance scatters about ${Math.round(CRANK_R_UNCERTAINTY * 100)} %, more than a healthy battery ages in a year.`);
  } else if (spanDays < MONTHS_REMAINING_MIN_SPAN_DAYS) {
    parts.push(`${Math.round(spanDays)} days of cranks: a real slope needs about ${MONTHS_REMAINING_MIN_SPAN_DAYS}, which is also what the months-of-service-left figure waits for.`);
  }
  return parts.join(' ');
}
