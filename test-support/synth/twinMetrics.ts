/**
 * The metrics the synthetic twin is accepted on (plan B2.3 "Validation"), written ONCE and run on BOTH the
 * real 733a fixture and the twin, so the twin is compared with real data through identical code.
 *
 * REST CUT AND TRUTH: B1.2's HARNESS. restsOf is test-support/backtest/rests.ts restsOf (the app's
 * parkedPeriods and buildRests, with B1.2's engine-stop, clock and primary flags), the 12-hour truth is
 * test-support/backtest/truth.ts v12Truth (amendment C20: no load or engine row in [T − 35 min, T + 5 min],
 * no excluded rows, >= 3 quiet rows within ± 5 min), and the EMA at a horizon is truth.ts horizonValue
 * (the app's ocvEma/emaAt). This module adds no truth of its own.
 *
 * ⚠️ INTERIM HOME for the metric definitions. The plan says the twin is validated "through the B2.1/B2.2
 * metric code"; those packages are not merged yet, so the slide, offset slope, crank CV, back-to-back,
 * wakes and heat-soak definitions live here - each the dataset's or the analysis' own (cited per function),
 * built on B1.2 and the app's functions. synthTwin.test.ts first runs each on the real fixture and pins the
 * published real figure (an IN-SAMPLE regression pin of the metric code), then runs it on the twin.
 * Rewire to B2.1/B2.2 once merged, keeping the real-figure pins as the cross-check.
 */
import { CFlag, CHARGING_VOLTS } from '../../src/device/contract';
import { REST } from '../../src/domain/chemistry';
import type { RestLogRow } from '../../src/domain/restReadings';
import { cdrTempFactor } from '../../src/domain/sohEstimation';
import { NOT_KEPT } from '../backtest/bbfxCodec';
import { restsOf as harnessRestsOf, type HarnessRest } from '../backtest/rests';
import { horizonValue, v12Truth } from '../backtest/truth';
import type { Fixture, FixtureSample } from '../backtest/types';
import { RELAX_FIT_DRAIN } from './relax';

/** The fields of a fixture sample these metrics read: a real or synthetic FixtureSample. */
export type MetricSample = Pick<FixtureSample, 'epoch_s' | 'board_epoch_s' | 'volts' | 'amps' | 'temp_c' | 'temp_raw' | 'soc' | 'dq'>;

/** The fields of a fixture crank these metrics read. */
export interface MetricCrank {
  seq: number; vRest: number; vMin: number; iAtVmin: number | null; tempC: number | null; flags: number;
  ctx: { epochTrueS: number; tempFrozen: boolean; railFault: boolean; captureRev?: number | null; soaked?: boolean | null };
}

export interface MetricRest {
  startS: number;
  endS: number;
  /** The first row, when the log shows the engine stopping there (dataset `engine_stop_s`). */
  engineStopS: number | null;
  /** Last engine row to the first parked row (dataset `engine_stop_gap_s`). */
  stopGapS: number | null;
  rows: RestLogRow[];
  /** B1.2's primary set: engine stop known within 30 s, and clock ok. */
  primary: boolean;
  /** B1.2's rest, for its truth functions. */
  harness: HarnessRest;
}

/**
 * Every parked period of the samples, cut by B1.2's restsOf (rests.ts). Several fixtures' samples may be
 * pooled (the twin's six seeds): they are wrapped as one fixture with no board readings, which the cut does
 * not use.
 */
export function restsOf(samples: readonly MetricSample[], device = 'metric-pool'): MetricRest[] {
  const fx = { name: device, header: { device, dq_counts: {} }, samples, estimator: [], ocvReadings: [] } as unknown as Fixture;
  return harnessRestsOf(fx).map((r) => ({
    startS: r.startS, endS: r.endS, engineStopS: r.engineStopS, stopGapS: r.stopGapS, rows: r.rows,
    primary: r.flags.primary, harness: r,
  }));
}

const median = (xs: readonly number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  if (!n) return NaN;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
};
export { median };

const isLoad = (r: RestLogRow) => Number.isFinite(r.amps) && Math.abs(r.amps) >= REST.currentThresholdA;
const isQuiet = (r: RestLogRow) => r.volts < CHARGING_VOLTS && !isLoad(r);

/** The 12-hour truth, B1.2's v12Truth (C20), in volts; null where it refuses. THE truth for scoring. */
export function v12V(rest: MetricRest): number | null {
  return v12Truth(rest.harness)?.volts ?? null;
}

/**
 * ⚠️ NOT A TRUTH. The dataset README's canonical V at a horizon (median of the quiet rows within ± 300 s of
 * stop + h; null if that window holds a load row, has fewer than 3 quiet rows, or lies past the rest's end).
 * It refuses only a load within ± 300 s, not C20's [T − 35 min, T + 5 min], so it is NOT the 12-hour truth
 * any method is scored against - that is v12V (B1.2's v12Truth). It is kept for ONE purpose: the plan's
 * published EMA − V12 figures (174/150/109/77/49 mV over 13 rests, plan 4.5 and the B2.3 twin targets) were
 * computed with it, so reproducing them, and comparing the twin with them like for like, needs the same
 * definition. On 733a the two differ by one rest (1792281988: a −0.5 A wake at 11.55 h, 27 min before 12 h,
 * inside C20's [T − 35, T + 5] min window; C20 refuses it, the ± 300 s horizon does not see it).
 */
export function datasetHorizonV(rest: MetricRest, hS: number): number | null {
  if (rest.engineStopS == null) return null;
  const target = rest.engineStopS + hS;
  if (target > rest.endS) return null;
  const w = rest.rows.filter((r) => Math.abs(r.epoch_s - target) <= 300);
  if (w.some(isLoad)) return null;
  const q = w.filter(isQuiet).map((r) => r.volts);
  return q.length >= 3 ? median(q) : null;
}

/** The app's 10-minute EMA at stop + h (dataset `ema_v`), via B1.2's horizonValue. */
export function emaAtHorizon(rest: MetricRest, hS: number): number | null {
  return horizonValue(rest.harness, hS / 3600, 'ema');
}

export const SLIDE_HORIZONS_S = Object.freeze([65 * 60, 2 * 3600, 4 * 3600, 6 * 3600, 8 * 3600]);

/**
 * EMA(h) − V12 over the primary rests that have a V12 (study 3.1 target (a)). Medians and maxima in mV per
 * horizon. `v12`: 'dataset' (default) reproduces the plan's published figures and is what the twin targets
 * were written against (datasetHorizonV, NOT A TRUTH); 'c20' uses B1.2's v12Truth, the scoring truth.
 */
export function slideToV12(rests: readonly MetricRest[], horizonsS: readonly number[] = SLIDE_HORIZONS_S, v12: 'dataset' | 'c20' = 'dataset') {
  const v12Of = (r: MetricRest) => (v12 === 'c20' ? v12V(r) : datasetHorizonV(r, 12 * 3600));
  const use = rests.filter((r) => r.primary && v12Of(r) != null);
  return {
    n: use.length,
    restStarts: use.map((r) => r.startS),
    byHorizon: horizonsS.map((h) => {
      const d: number[] = [];
      for (const r of use) {
        const e = emaAtHorizon(r, h);
        if (e != null) d.push(1000 * (e - (v12Of(r) as number)));
      }
      return { hS: h, n: d.length, medianMv: median(d), maxMv: d.length ? Math.max(...d) : NaN };
    }),
  };
}

/**
 * Points for a relaxation fit (relax.ts): quiet rows from 5 min to 12 h 5 min after the stop, no load rows,
 * and nothing in the 10 minutes after any load that began more than 10 minutes into the rest.
 *
 * The drain is added back (relax.ts RELAX_FIT_DRAIN): each point's voltage is raised by 16 mV/Ah times the
 * charge drawn since the stop - the assumed base draw for the whole time plus the logged current of every
 * load row - so the fitted shape does not carry a drain that a scenario then draws a second time.
 */
export function relaxFitPoints(rest: MetricRest): { tS: number; v: number }[] {
  if (rest.engineStopS == null) return [];
  const stop = rest.engineStopS;
  const loadEnds: number[] = [];
  let inLoad = false, loadStart = 0, lastLoadRow = 0;
  // Cumulative logged load charge (Ah) at each row, forward rectangles over gaps of 120 s or less.
  const loadAh = new Map<number, number>();
  let ah = 0;
  let prev: RestLogRow | null = null;
  for (const r of rest.rows) {
    // A rail row (|I| >= 1000 A below 13.2 V, dataset fault 2) is the front end at its limit, not a load:
    // excluded from every amp-hour integral, as the dataset does.
    if (prev && isLoad(prev) && Math.abs(prev.amps) < 1000 && r.epoch_s - prev.epoch_s <= 120) {
      ah += (Math.abs(prev.amps) * (r.epoch_s - prev.epoch_s)) / 3600;
    }
    loadAh.set(r.epoch_s, ah);
    prev = r;
    if (isLoad(r)) {
      if (!inLoad) { inLoad = true; loadStart = r.epoch_s; }
      lastLoadRow = r.epoch_s;
    } else if (inLoad) {
      inLoad = false;
      if (loadStart - stop > 600) loadEnds.push(lastLoadRow);
    }
  }
  const { baseDrawA, vPerAh } = RELAX_FIT_DRAIN;
  return rest.rows
    .filter((r) => r.epoch_s - stop >= 300 && r.epoch_s - stop <= 12 * 3600 + 300 && isQuiet(r))
    .filter((r) => !loadEnds.some((e) => r.epoch_s >= e && r.epoch_s - e < 600))
    .map((r) => {
      const drawnAh = (baseDrawA * (r.epoch_s - stop)) / 3600 + (loadAh.get(r.epoch_s) ?? 0);
      return { tS: r.epoch_s - stop, v: r.volts + vPerAh * drawnAh };
    });
}

/**
 * Offset slope: analysis2/coulomb/scripts/offset_temp.py method A. Hours from (rest start + 2 h) in steps
 * of 1 h inside rests of 3 h or more; an hour counts with >= 50 rows, no |I| > 0.45 A and a valid
 * temperature on every row. OLS of mean current (mA) on mean board temperature.
 */
export function offsetSlope(samples: readonly MetricSample[], rests: readonly MetricRest[]) {
  const kept = samples.filter((s) => (s.dq & NOT_KEPT) === 0).slice().sort((a, b) => a.epoch_s - b.epoch_s);
  const ts = kept.map((s) => s.epoch_s);
  const lowerBound = (x: number) => { let lo = 0, hi = ts.length; while (lo < hi) { const m = (lo + hi) >> 1; if (ts[m] < x) lo = m + 1; else hi = m; } return lo; };
  const hours: { T: number; I: number }[] = [];
  for (const r of rests) {
    if (r.endS - r.startS < 3 * 3600) continue;
    for (let t0 = r.startS + 2 * 3600; t0 + 3600 <= r.endS; t0 += 3600) {
      const rows = kept.slice(lowerBound(t0), lowerBound(t0 + 3600));
      if (rows.length < 50) continue;
      if (rows.some((x) => x.amps == null || Math.abs(x.amps) > 0.45)) continue;
      if (rows.some((x) => x.temp_c == null)) continue;
      hours.push({
        T: rows.reduce((s, x) => s + (x.temp_c as number), 0) / rows.length,
        I: 1000 * rows.reduce((s, x) => s + (x.amps as number), 0) / rows.length,
      });
    }
  }
  const n = hours.length;
  if (n < 3) return { n, aMa: NaN, bMaPerC: NaN, r: NaN };
  const mx = hours.reduce((s, h) => s + h.T, 0) / n;
  const my = hours.reduce((s, h) => s + h.I, 0) / n;
  let sxx = 0, sxy = 0, syy = 0;
  for (const h of hours) { sxx += (h.T - mx) ** 2; sxy += (h.T - mx) * (h.I - my); syy += (h.I - my) ** 2; }
  const b = sxy / sxx;
  return { n, aMa: my - b * mx, bMaPerC: b, r: sxy / Math.sqrt(sxx * syy) };
}

/** The app's resistance, dV / |I at V_min| (plan 4.3: "the app's own resistance ... from zero"). */
export function appR(c: MetricCrank): number | null {
  if (c.iAtVmin == null || !(Math.abs(c.iAtVmin) > 0)) return null;
  const r = (c.vRest - c.vMin) / Math.abs(c.iAtVmin);
  return Number.isFinite(r) && r > 0 ? r : null;
}

const crankOk = (c: MetricCrank) => !c.ctx.railFault && (c.flags & CFlag.NO_START) === 0 && appR(c) != null;

/**
 * Crank CV (data review 4.4 [cranks-3]): population CV of the app's R normalised with the CDR curve at the
 * record's temperature, over cranks with TEMP_VALID, a temperature, not frozen, not a rail fault, not a
 * no-start. Real 733a: 2.61 % over 78.
 */
export function crankCv(cranks: readonly MetricCrank[]) {
  const ok = cranks.filter((c) => crankOk(c) && (c.flags & CFlag.TEMP_VALID) !== 0 && c.tempC != null && !c.ctx.tempFrozen);
  const r = ok.map((c) => (appR(c) as number) / cdrTempFactor(c.tempC as number));
  const n = r.length;
  if (n < 3) return { n, cvPct: NaN };
  const m = r.reduce((s, x) => s + x, 0) / n;
  const sd = Math.sqrt(r.reduce((s, x) => s + (x - m) ** 2, 0) / n);
  return { n, cvPct: (100 * sd) / m };
}

const cvOk = (c: MetricCrank) => crankOk(c) && (c.flags & CFlag.TEMP_VALID) !== 0 && c.tempC != null && !c.ctx.tempFrozen;
const cdrR = (c: MetricCrank) => (appR(c) as number) / cdrTempFactor(c.tempC as number);
const revOrder = (a: number | null, b: number | null) => (a == null ? 1 : b == null ? -1 : a - b);

/**
 * crankCv split by capture revision (plan 4.3; ctx.captureRev, null in an OTA ambiguity window - its own
 * group). The pooled 2.61 % of 733a contains the 0.29 capture step; this is the scatter WITHIN a segment.
 * pooledWithinPct is the root mean square of each crank's deviation from its own revision's mean, as a
 * fraction of that mean (population form, as crankCv).
 */
export function crankCvByRevision(cranks: readonly MetricCrank[]) {
  const ok = cranks.filter(cvOk);
  const revs = [...new Set(ok.map((c) => c.ctx.captureRev ?? null))].sort(revOrder);
  let ss = 0;
  const groups = revs.map((rev) => {
    const r = ok.filter((c) => (c.ctx.captureRev ?? null) === rev).map(cdrR);
    const m = r.reduce((a, x) => a + x, 0) / r.length;
    const sd = Math.sqrt(r.reduce((a, x) => a + (x - m) ** 2, 0) / r.length);
    ss += r.reduce((a, x) => a + ((x - m) / m) ** 2, 0);
    return { rev, n: r.length, cvPct: (100 * sd) / m, medianMOhm: 1000 * median(r) };
  });
  return { n: ok.length, groups, pooledWithinPct: ok.length ? 100 * Math.sqrt(ss / ok.length) : NaN };
}

/**
 * Soaked (ctx.soaked true) against warm (ctx.soaked false) starts, CDR-normalised app R, within each capture
 * revision: the median contrast in %. On 733a: +1.53 % (rev 2) and +0.78 % (rev 3), against the plan's raw-R,
 * all-revision +4.8 %.
 */
export function soakedContrastByRevision(cranks: readonly MetricCrank[]) {
  const ok = cranks.filter(cvOk);
  const revs = [...new Set(ok.map((c) => c.ctx.captureRev ?? null))].sort(revOrder);
  return revs.map((rev) => {
    const g = ok.filter((c) => (c.ctx.captureRev ?? null) === rev);
    const s = g.filter((c) => c.ctx.soaked === true).map(cdrR);
    const w = g.filter((c) => c.ctx.soaked === false).map(cdrR);
    return { rev, nSoaked: s.length, nWarm: w.length, medianContrastPct: s.length && w.length ? 100 * (median(s) / median(w) - 1) : NaN };
  }).filter((g) => g.nSoaked > 0 && g.nWarm > 0);
}

/**
 * Back-to-back pairs (data review 4.2 [cranks-8]): consecutive cranks 20 min or less apart, both usable and
 * neither frozen; median |ΔR| / mean(R) of the raw app R. Real 733a: 1.08 % over 16 pairs.
 */
export function backToBack(cranks: readonly MetricCrank[]) {
  const s = [...cranks].sort((a, b) => a.ctx.epochTrueS - b.ctx.epochTrueS);
  const d: number[] = [];
  for (let i = 1; i < s.length; i++) {
    const a = s[i - 1], b = s[i];
    if (b.ctx.epochTrueS - a.ctx.epochTrueS > 1200) continue;
    if (!crankOk(a) || !crankOk(b) || a.ctx.tempFrozen || b.ctx.tempFrozen) continue;
    const ra = appR(a) as number, rb = appR(b) as number;
    d.push((100 * Math.abs(rb - ra)) / ((ra + rb) / 2));
  }
  return { n: d.length, medianPct: median(d) };
}

/**
 * Wake-ups per night: in each primary rest of 12 h or more, the app's own wake list (buildRests loads:
 * shutdown and getting-in excluded, loads merged within 120 s) that start in the first 12 h. The loads are
 * B1.2's buildRests entry for the rest (rests.ts), built from the same kept rows.
 */
export function wakesPerNight(rests: readonly MetricRest[]) {
  const counts: number[] = [];
  const slotsH: number[] = [];
  for (const r of rests) {
    if (!r.primary || r.engineStopS == null || r.endS - r.startS < 12 * 3600) continue;
    const a = r.harness.rest;
    if (!a) continue;
    const w = a.loads.filter((l) => l.atS - r.engineStopS! < 12 * 3600);
    counts.push(w.length);
    for (const l of w) slotsH.push((l.atS - r.engineStopS!) / 3600);
  }
  return { n: counts.length, counts, median: median(counts), mean: counts.reduce((s, x) => s + x, 0) / Math.max(1, counts.length), slotsH };
}

/**
 * Heat soak (analysis/temperature/scripts/a5.py): rests of 4 h or more that start at an engine stop; the
 * rise is the highest valid board temperature in the first 90 min minus the first valid one, and the time
 * to that peak.
 */
export function heatSoak(samples: readonly MetricSample[], rests: readonly MetricRest[]) {
  const kept = samples.filter((s) => (s.dq & NOT_KEPT) === 0 && s.temp_c != null).slice().sort((a, b) => a.epoch_s - b.epoch_s);
  const ts = kept.map((s) => s.epoch_s);
  const lb = (x: number) => { let lo = 0, hi = ts.length; while (lo < hi) { const m = (lo + hi) >> 1; if (ts[m] < x) lo = m + 1; else hi = m; } return lo; };
  const rise: number[] = [];
  const tPeakMin: number[] = [];
  for (const r of rests) {
    if (r.engineStopS == null || r.endS - r.startS < 4 * 3600) continue;
    const seg = kept.slice(lb(r.startS), lb(r.endS + 1));
    if (seg.length < 20) continue;
    const f = seg.filter((x) => x.epoch_s - r.startS <= 5400);
    let pk = f[0];
    for (const x of f) if ((x.temp_c as number) > (pk.temp_c as number)) pk = x;
    rise.push((pk.temp_c as number) - (seg[0].temp_c as number));
    tPeakMin.push((pk.epoch_s - r.startS) / 60);
  }
  return { n: rise.length, medianRiseC: median(rise), medianPeakMin: median(tPeakMin) };
}
