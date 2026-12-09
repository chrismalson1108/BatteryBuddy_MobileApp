/**
 * The data-fit constants of plan 4.5, re-derived from the real fixtures (plan B2.1 "Derivations", with
 * amendment C12). A failure here means a constant in src/domain/provenance.ts must change - and the guard
 * ratchet allows it to change only in the stricter direction.
 *
 * ⚠️ C12: THE "<= KNOT" CHECK IS AN IDENTITY. The settling knots were derived from the same 733a rests they
 * are checked on, so "1.25 x max(EMA(h) - V12) <= knot" is labelled an in-sample regression pin: it only stops
 * a knot being lowered below its own derivation. The out-of-sample checks are:
 *   - leave-one-out: refit knot_h = max(1.25 x max over the OTHER rests, the rate bound 25 mV/h x (12 - h))
 *     and test the left-out rest against it;
 *   - time-ordered: refit on the EARLIER rests only (at least 3) and test the next one;
 * each with its Wilson lower bound.
 *
 * ⚠️ RESTATED ON THE BINDING TRUTH. Under C20 the 12-hour truth set is 12 rests, not 13 (#91 is refused for a
 * load at 11.55 h), so "LOO coverage >= 12 of 13" becomes ">= 11 of 12" - the same one miss allowed.
 *
 * ⚠️ GROUND TEST (D20, provisional [2026-10-18T02:50Z, 2026-10-20T05:00Z)) IS A SEPARATE MEASUREMENT SETUP.
 * The current return was moved for that window, so its parked current is never pooled with the normal
 * setup: the offset fit excludes it (and RAIL), and its own hours are reported on their own.
 *
 * Universality: the offset slope is measured on both boards (733a in-sample; the Falcon is the cross-board
 * check). Every OCV derivation rests on 733a alone - the Falcon has no 12-hour truth (CLOCK_UNRELIABLE).
 */
import { baselineMode, need, needValue } from '../../test-support/backtest/adapters';
import { loadFixture } from '../../test-support/backtest/load';
import { clusterBootstrap, finite, pearson, wilsonLower } from '../../test-support/backtest/metrics';
import { assertMetric, metric, metricNA } from '../../test-support/backtest/registry';
import { recordNote } from '../../test-support/backtest/report';
import { counterBlindSpans, counterSteps, headlineEntries, replayCounter } from '../../test-support/backtest/replay';
import { harnessRows, primaryRestsReaching, restsOf, type HarnessRest } from '../../test-support/backtest/rests';
import { horizonValue, socTruth, truthWindow, v12Truth, v12TruthDetail } from '../../test-support/backtest/truth';
import { DQ_BITS, type Fixture } from '../../test-support/backtest/types';
import { backToBackPairs, crankVerdicts, cvPct, median } from '../../test-support/backtest/sohBacktest';

const F733 = '441d644f733a_20260929_20261020';
const F7402 = '441d644f7402_20260925_20261002';
const D733A = '441d644f733a';
const D7402 = '441d644f7402';

const fx = loadFixture(F733);
const f2 = loadFixture(F7402);

/* ------------------------------------------------------------ the B1.5 constants, through adapters (C21) */

type Band = { terms: { lo: number; hi: number; kind: 'bound' | 'sigma'; group?: string }[]; caps: string[] };
interface Api {
  knots: { hours: readonly number[]; mV: readonly number[] };
  rateMvPerH: number;
  horizonH: number;
  factor: number;
  emaLagV: number;
  beyond12hV: number;
  tempcoBox: { kVPerC: { lo: number; hi: number } };
  offsetFits: Record<string, { interceptA: number; slopeAPerC: number }>;
  driftFieldPerC: number;
  driftCiUpper: number;
  currentOffsetBandA: (cal: Record<string, unknown>, tempC: number | null) => { a: number; caps: string[] };
  counterTerms: (x: Record<string, unknown>) => Band;
  combine: (terms: Band['terms']) => { lo: number; hi: number };
  crankRSigma: { repeat: number; condition: number };
  healthTempCurve: number;
}
function api(): Api | null {
  const P = 'src/domain/provenance';
  const knots = needValue<Api['knots']>(P, 'SETTLING_KNOTS', 'derivations');
  if (!knots) return null; // baseline mode only (needValue throws on the branch)
  return {
    knots,
    rateMvPerH: needValue<number>(P, 'SETTLING_RATE_MV_PER_H')!,
    horizonH: needValue<number>(P, 'SETTLING_HORIZON_H')!,
    factor: needValue<number>(P, 'SETTLING_OWN_FACTOR')!,
    emaLagV: needValue<number>(P, 'EMA_LAG_V')!,
    beyond12hV: needValue<number>(P, 'BEYOND_12H_V')!,
    tempcoBox: needValue<Api['tempcoBox']>(P, 'OCV_TEMPCO_BOX')!,
    offsetFits: needValue<Api['offsetFits']>(P, 'OFFSET_FITS')!,
    driftFieldPerC: needValue<{ driftFieldPerC: number }>(P, 'OFFSET_UV')!.driftFieldPerC,
    driftCiUpper: needValue<number>(P, 'OFFSET_DRIFT_FIT_CI_UPPER_UV_PER_C')!,
    currentOffsetBandA: need<Api['currentOffsetBandA']>('src/domain/bands', 'currentOffsetBandA')!,
    counterTerms: need<Api['counterTerms']>('src/domain/bands', 'counterTerms')!,
    combine: need<Api['combine']>('src/domain/qualifier', 'combine')!,
    crankRSigma: needValue<Api['crankRSigma']>(P, 'CRANK_R_SIGMA')!,
    healthTempCurve: needValue<number>(P, 'HEALTH_TEMP_CURVE_FRACTION')!,
  };
}
const A = api();
const withApi = A ? it : it.skip;
const naOnly = A ? it.skip : it;

/* ------------------------------------------------------------ settling (C12) */

const HORIZONS = [65 / 60, 2, 4, 6, 8, 10, 11] as const;
const HK = ['65m', '2h', '4h', '6h', '8h', '10h', '11h'] as const;
const p12 = primaryRestsReaching(fx, 12);
const truthRests = p12.filter((r) => v12Truth(r) != null);
/** EMA(h) - V12 per rest, volts, in time order. */
const slides = HORIZONS.map((h) => truthRests.map((r) => horizonValue(r, h, 'ema')! - v12Truth(r)!.volts));

function refitKnotMv(train: readonly number[], h: number, a: Api): number {
  return Math.max(a.factor * Math.max(...train) * 1000, a.rateMvPerH * (a.horizonH - h));
}
function knotMv(a: Api, h: number): number {
  const i = a.knots.hours.findIndex((x) => Math.abs(x - h) < 1e-9);
  return a.knots.mV[i];
}

describe('settling to 12 h: the knots of plan 4.5 (C12)', () => {
  it('12 truths, every slide is positive (the voltage is still falling at every horizon)', () => {
    expect(truthRests.map((r) => r.idx)).toEqual([33, 45, 50, 55, 63, 68, 71, 73, 78, 82, 95, 102]);
    for (const s of slides) expect(s.every((x) => x > 0)).toBe(true);
  });

  withApi('[IN-SAMPLE REGRESSION PIN, an identity under C12] 1.25 x max(EMA(h) - V12) <= the knot at every horizon', () => {
    const rows = HORIZONS.map((h, j) => ({ k: HK[j], maxMv: Math.max(...slides[j]) * 1000, need: A!.factor * Math.max(...slides[j]) * 1000, knot: knotMv(A!, h) }));
    for (const r of rows) expect([r.k, r.need <= r.knot]).toEqual([r.k, true]);
    // The maxima the knots were rounded up from (B1.5): 250.2 / 225.3 / 169.5 / 113.7 / 76.6 mV, and on the EMA
    // 36.9 mV at 10 h and 21.3 mV at 11 h - the 11 h knot was raised 25 -> 27 mV by B2.1 for that (1.25 x 21.33 = 26.7).
    expect(rows.map((r) => Math.round(r.maxMv * 10) / 10)).toEqual([250.2, 225.3, 169.5, 113.7, 76.6, 36.9, 21.3]);
    metric('ocv.settlingKnotHeadroomMin', {
      algorithm: 'ocv', unit: 'mV (knot - 1.25 x max slide, smallest over horizons)', value: Math.min(...rows.map((r) => r.knot - r.need)),
      n: truthRests.length, direction: 'none', inSample: true, baselineKey: 'ocv.settlingKnotHeadroomMin', role: 'derivation', fixture: F733,
      note: 'C12: the knots were derived from these rests, so this is an identity check, not evidence.',
    });
  });

  withApi('leave-one-out (C12: the knot refitted without the left-out rest) covers 12 of 12 at every horizon (>= 11 required)', () => {
    const per = HORIZONS.map((h, j) => {
      const d = slides[j];
      const k = d.filter((x, i) => x * 1000 <= refitKnotMv(d.filter((_, m) => m !== i), h, A!)).length;
      return { k, n: d.length, wl: wilsonLower(k, d.length)! };
    });
    for (let j = 0; j < per.length; j++) expect([HK[j], per[j].k >= per[j].n - 1]).toEqual([HK[j], true]);
    expect(per.map((p) => p.k)).toEqual([12, 12, 12, 12, 12, 12, 12]);
    const worst = per.reduce((a, b) => (b.k / b.n < a.k / a.n ? b : a));
    const m = metric('ocv.settlingKnotCoverage', {
      algorithm: 'ocv', unit: 'fraction covered (worst horizon)', value: worst.k / worst.n, n: worst.n, direction: 'higher-is-better',
      inSample: false, evidence: 'loo', baselineKey: 'ocv.settlingKnotCoverage', role: 'coverage', fixture: F733,
      threshold: { op: '>=', value: 11 / 12 },
      note: `LOO, knot refitted on the other 11 rests: ${per.map((p, j) => `${HK[j]} ${p.k}/${p.n} (Wilson ${p.wl.toFixed(3)})`).join(', ')}. 733a only.`,
    });
    expect(m.pass).toBe(true);
  });

  withApi('time-ordered (refit on earlier rests only, >= 3) is reported with its Wilson lower bound', () => {
    const per = HORIZONS.map((h, j) => {
      const d = slides[j];
      let k = 0;
      let n = 0;
      for (let i = 3; i < d.length; i++) { n++; if (d[i] * 1000 <= refitKnotMv(d.slice(0, i), h, A!)) k++; }
      return { k, n, wl: wilsonLower(k, n)! };
    });
    expect(per.every((p) => p.n === 9)).toBe(true);
    expect(per.map((p) => p.k)).toEqual([9, 9, 9, 9, 9, 9, 9]);
    const worst = per.reduce((a, b) => (b.k < a.k ? b : a));
    metric('ocv.settlingKnotCoverageTimeOrdered', {
      algorithm: 'ocv', unit: 'fraction covered (worst horizon)', value: worst.k / worst.n, n: worst.n, direction: 'higher-is-better',
      inSample: false, evidence: 'time-ordered', baselineKey: 'ocv.settlingKnotCoverageTimeOrdered', role: 'coverage', fixture: F733,
      note: `Refit on earlier rests only: ${per.map((p, j) => `${HK[j]} ${p.k}/${p.n} (Wilson ${p.wl.toFixed(3)})`).join(', ')}. 733a only.`,
    });
  });

  withApi('the EMA lag (EMA(12 h) - V12): 1.25 x max <= EMA_LAG_V (in-sample); leave-one-out covers 11 of 12', () => {
    const lag = truthRests.map((r) => horizonValue(r, 12, 'ema')! - v12Truth(r)!.volts);
    const mx = Math.max(...lag);
    expect(A!.factor * mx).toBeLessThanOrEqual(A!.emaLagV);
    const k = lag.filter((x, i) => x <= A!.factor * Math.max(...lag.filter((_, m) => m !== i))).length;
    const m = metric('ocv.emaLagV', {
      algorithm: 'ocv', unit: 'V (max EMA(12 h) - V12)', value: mx, n: lag.length, direction: 'none', inSample: true,
      baselineKey: 'ocv.emaLagV', role: 'derivation', fixture: F733,
      note: `Provenance ema-lag: 1.25 x ${(mx * 1000).toFixed(2)} mV <= ${(A!.emaLagV * 1000).toFixed(1)} mV. LOO (refit without the rest) covers ${k}/${lag.length} (Wilson ${wilsonLower(k, lag.length)!.toFixed(3)}).`,
    });
    expect(assertMetric(m) * 1000).toBeCloseTo(3.24, 1);
    expect(k).toBe(11);
  });
});

/* ------------------------------------------------------------ the settling correction (E52) */

/**
 * E52 (Chris, 2026-12-05): the voltage tier's value is the reading less the TYPICAL settling still to come by 12 h
 * (provenance SETTLING_TYPICAL_KNOTS: the median slide of 47 in-car rests on three batteries). ⚠️ THOSE 47 INCLUDE
 * THIS FIXTURE'S RESTS, so everything here is an IN-SAMPLE regression pin, not evidence: it stops the table drifting
 * from the committed data. The out-of-sample figures (leave-one-battery-out) were measured on fixtures that are not
 * in the repository; the registry entry says where.
 *
 * The reading at h is the newest row in the 10 min up to stop + h that is quiet (|I| < REST.currentThresholdA, the
 * rest definition), 11.0 <= V < 13.0 and has a measured temperature; at 25 °C, less the
 * 12-hour truth at 25 °C (the derivation's own space: the tier subtracts the correction from the reading and then
 * converts at the reading's temperature, which is the same thing).
 */
type TypicalKnots = { hours: readonly number[]; mV: readonly number[] };
const TYPICAL = needValue<TypicalKnots>('src/domain/provenance', 'SETTLING_TYPICAL_KNOTS', 'derivations');
const withTypical = TYPICAL ? it : it.skip;
const naTypical = TYPICAL ? it.skip : it;
const TYP_QUIET_A = 0.5; // REST.currentThresholdA (chemistry.ts), the one definition of a load
const SETTLING_MIN_H_DERIV = 65 / 60; // provenance SETTLING_MIN_H: the first hour a voltage figure is shown
/**
 * 733a's falls against the settling bound, quarter-hourly from 65 min (the regression pin below): the one nearest the
 * bound (near 12 h, where both are a few mV) and the largest.
 */
const WORST_FALL_733A = { nearest: { ratio: 0.82, h: 11.83, mv: 4 }, largest: { ratio: 0.7, h: 1.08, mv: 220 } };
const TYP_OCV_TEMPCO = needValue<number>('src/domain/chemistry', 'OCV_TEMPCO_V_PER_C', 'derivations');

function typicalMv(k: TypicalKnots, h: number): number {
  const { hours: xs, mV: ys } = k;
  if (h <= xs[0]) return ys[0];
  for (let i = 1; i < xs.length; i++) if (h <= xs[i]) return ys[i - 1] + ((ys[i] - ys[i - 1]) * (h - xs[i - 1])) / (xs[i] - xs[i - 1]);
  return 0;
}
/**
 * E52 (reviews 3 and 4): the tier corrects a reading only when the run of quiet rows that ends at it began this long
 * before it (socCharge SETTLING_QUIET_S, the knots' own load-free window, truth.ts RAW_HORIZON_WINDOW_S), the run
 * broken by a load, an unknown current, an engine row or a hole longer than socCharge QUIET_RUN_GAP_S.
 */
const TYP_QUIET_S = needValue<number>('src/domain/socCharge', 'SETTLING_QUIET_S', 'derivations');
const TYP_QUIET_GAP_S = needValue<number>('src/domain/socCharge', 'QUIET_RUN_GAP_S', 'derivations');
const TYP_ENGINE_V = needValue<number>('src/device/contract', 'CHARGING_VOLTS', 'derivations');
/**
 * The reading at h: the index of the newest row in the 10 min up to stop + h that is quiet, 11.0 <= V < 13.0 and has
 * a measured temperature, or null.
 */
function readingIndexAt(r: HarnessRest, h: number): number | null {
  if (r.engineStopS == null) return null;
  const tH = r.engineStopS + h * 3600;
  for (let i = r.rows.length - 1; i >= 0; i--) {
    const x = r.rows[i];
    if (x.epoch_s > tH) continue;
    if (tH - x.epoch_s > 600) return null;
    if (!Number.isFinite(x.volts) || !(x.volts >= 11.0 && x.volts < 13.0)) continue;
    if (Number.isFinite(x.amps) && Math.abs(x.amps) >= TYP_QUIET_A) continue;
    if (x.tempValidC == null || !Number.isFinite(x.tempValidC)) continue;
    return i;
  }
  return null;
}
/**
 * E52 (review round 5): the newest row at or before stop + h, if it is within the 10 min before it, else null. The tier
 * reads the newest row: it does not look back past a newer one for an older reading it could correct.
 */
function newestRowIndexAt(r: HarnessRest, h: number): number | null {
  if (r.engineStopS == null) return null;
  const tH = r.engineStopS + h * 3600;
  for (let i = r.rows.length - 1; i >= 0; i--) {
    if (r.rows[i].epoch_s > tH) continue;
    return tH - r.rows[i].epoch_s > 600 ? null : i;
  }
  return null;
}
/** Would the tier correct the reading at row i: socCharge quietRunStart's rule on the rows up to it. */
function quietLongEnough(r: HarnessRest, i: number): boolean {
  const quiet = (x: (typeof r.rows)[number]) => Number.isFinite(x.amps) && Math.abs(x.amps) < TYP_QUIET_A
    && !(Number.isFinite(x.volts) && x.volts >= TYP_ENGINE_V!);
  if (!quiet(r.rows[i])) return false;
  let k = i;
  while (k > 0 && quiet(r.rows[k - 1]) && r.rows[k].epoch_s - r.rows[k - 1].epoch_s <= TYP_QUIET_GAP_S!) k--;
  return r.rows[i].epoch_s - r.rows[k].epoch_s >= TYP_QUIET_S!;
}
/**
 * The slide at h in mV at 25 °C (reading at h - 12-hour truth), or null. 'every': the newest usable reading in the
 * 10 min up to h (readingIndexAt; the settling bound holds every reading the range is built on). 'corrected': the
 * newest row only (newestRowIndexAt, round 5), and only when the tier would correct it (quietLongEnough) and it can be
 * scored at 25 °C (11.0 <= V < 13.0, a measured temperature); otherwise no point at h.
 */
function slide25Mv(r: HarnessRest, h: number, which: 'every' | 'corrected'): number | null {
  const t = v12Truth(r);
  if (!t || t.volts25 == null) return null;
  const i = which === 'every' ? readingIndexAt(r, h) : newestRowIndexAt(r, h);
  if (i == null) return null;
  if (which === 'corrected') {
    const y = r.rows[i];
    if (!Number.isFinite(y.volts) || !(y.volts >= 11.0 && y.volts < 13.0)) return null;
    if (y.tempValidC == null || !Number.isFinite(y.tempValidC)) return null;
    if (!quietLongEnough(r, i)) return null;
  }
  const x = r.rows[i];
  return (x.volts - TYP_OCV_TEMPCO! * (x.tempValidC! - 25) - t.volts25) * 1000;
}

describe('the settling correction (E52, provenance settling-correction)', () => {
  const rms = (xs: readonly number[]) => Math.sqrt(xs.reduce((s, x) => s + x * x, 0) / xs.length);

  withTypical('[IN-SAMPLE REGRESSION PIN] on 733a the correction lowers the error against the 12-hour truth at every horizon, and the bands still hold every rest', () => {
    // The truths with a 25 °C value: 10 of the 12 (two fall where the temperature was not measured).
    const truth25 = truthRests.filter((r) => v12Truth(r)!.volts25 != null);
    expect(truth25.length).toBe(10);
    const hours = TYPICAL!.hours.filter((h) => h < 12);
    const per = hours.map((h) => {
      const s = truth25.map((r) => slide25Mv(r, h, 'corrected')).filter((x): x is number => x != null);
      const typ = typicalMv(TYPICAL!, h);
      return { h, n: s.length, raw: rms(s), corr: rms(s.map((x) => x - typ)), min: Math.min(...s), max: Math.max(...s), typ, bound: A ? settlingBoundMv(A, h) : null };
    });
    // Every one of them has a reading the tier would correct at every horizon but 7 h. The tier reads the newest row
    // (round 5): there one rest's newest row is a 0.5 A load, which is not quiet and not corrected, so it gives no point
    // (round 4 looked back to a quiet row 60 s older).
    expect(per.map((p) => [p.h, p.n])).toEqual(hours.map((h) => [h, h === 7 ? truth25.length - 1 : truth25.length]));
    for (const p of per) {
      // Better than the uncorrected reading at every horizon...
      expect([p.h, p.corr < p.raw]).toEqual([p.h, true]);
      // ...and inside the corrected band on both sides: the slide is positive (the high side, typ, covers it) and
      // within the settling bound (the low side, bound - typ, covers it).
      expect([p.h, p.min >= 0]).toEqual([p.h, true]);
      if (p.bound != null) expect([p.h, p.max <= p.bound]).toEqual([p.h, true]);
    }
    const all = per.flatMap((p) => truth25.map((r) => slide25Mv(r, p.h, 'corrected')).filter((x): x is number => x != null).map((x) => ({ raw: x, corr: x - p.typ })));
    const m = metric('ocv.settlingCorrectionRms', {
      algorithm: 'ocv', unit: 'mV RMS (reading less typical settling - 12-hour truth, at 25 °C, all horizons pooled)', value: rms(all.map((x) => x.corr)),
      n: truth25.length, direction: 'lower-is-better', inSample: true, baselineKey: 'ocv.settlingCorrectionRms', role: 'derivation', fixture: F733,
      note: `E52: 733a's 10 truth rests with a 25 °C value are among the 47 the table came from, so this is an identity-like pin, not evidence. Per horizon, uncorrected -> corrected RMS: ${per.map((p) => `${p.h < 1.1 ? '65m' : `${p.h}h`} ${p.raw.toFixed(0)}->${p.corr.toFixed(0)}`).join(', ')} mV. Pooled uncorrected ${rms(all.map((x) => x.raw)).toFixed(1)} mV.`,
    });
    // Round 5: 94.1 and 35.4 when the 7 h point was the older quiet row; the newest-row rule drops it.
    expect(all.length).toBe(119);
    expect(+rms(all.map((x) => x.raw)).toFixed(1)).toBe(94.4);
    expect(+assertMetric(m).toFixed(1)).toBe(35.5);
  });

  withTypical('[IN-SAMPLE REGRESSION PIN] every quarter hour from 65 min to 12 h, every fall on 733a is inside the settling bound the range reaches', () => {
    // E52's detail says the range "still reaches past the largest fall seen": the corrected figure's low edge is at
    // least the bound below the reading (bands.settlingCorrectedTerm, pinned in e52SettlingCorrection.test.ts), so a
    // fall within the bound is inside the range. Here between the knots too. The 49 in-car rests on three batteries
    // that E52 scored are not all in the repository; this is the one fixture that is (its largest fall is pinned below).
    expect(A).not.toBeNull();
    const truth25 = truthRests.filter((r) => v12Truth(r)!.volts25 != null);
    let n = 0;
    let worst = { ratio: -Infinity, h: 0, mv: 0 };
    let largest = { ratio: 0, h: 0, mv: -Infinity };
    for (let q = 0; SETTLING_MIN_H_DERIV + q * 0.25 < 12; q++) {
      const h = SETTLING_MIN_H_DERIV + q * 0.25;
      const bound = settlingBoundMv(A!, h);
      for (const r of truth25) {
        const s = slide25Mv(r, h, 'every');
        if (s == null) continue;
        n++;
        expect([h, s <= bound]).toEqual([h, true]);
        if (s / bound > worst.ratio) worst = { ratio: s / bound, h, mv: s };
        if (s > largest.mv) largest = { ratio: s / bound, h, mv: s };
      }
    }
    expect(n).toBeGreaterThan(400);
    expect(+worst.ratio.toFixed(2)).toBeLessThan(1);
    const pin = (x: typeof worst) => ({ ratio: +x.ratio.toFixed(2), h: +x.h.toFixed(2), mv: Math.round(x.mv) });
    expect({ nearest: pin(worst), largest: pin(largest) }).toEqual(WORST_FALL_733A);
  });

  naTypical('the settling correction is absent on this checkout: its pin is n/a', () => {
    expect(baselineMode()).toBe(true);
    // (Through a list, as the B1.5 block above: the source rule counts each literal metric(...) registration once.)
    for (const id of ['ocv.settlingCorrectionRms']) {
      metricNA(id, { algorithm: 'ocv', unit: 'n/a', direction: 'none', inSample: true, baselineKey: id, role: 'derivation', fixture: F733 });
    }
  });
});

/** The settling bound at h in mV, from the knots and the rate bound (bands.settlingBoundV without its own-battery factor). */
function settlingBoundMv(a: Api, h: number): number {
  const { hours: xs, mV: ys } = a.knots;
  let k = 0;
  if (h <= xs[0]) k = ys[0];
  else for (let i = 1; i < xs.length; i++) if (h <= xs[i]) { k = ys[i - 1] + ((ys[i] - ys[i - 1]) * (h - xs[i - 1])) / (xs[i] - xs[i - 1]); break; }
  return Math.max(k, a.rateMvPerH * (a.horizonH - h));
}

/* ------------------------------------------------------------ beyond 12 h and the late-park tempco */

/** The 12-hour truth's rule, moved to another horizon (36 h): same window, same refusals. */
function truthAt(r: HarnessRest, hours: number) {
  const w = { ...truthWindow(), targetS: hours * 3600 };
  return v12TruthDetail(r, w).truth;
}

describe('beyond 12 h (provenance relax-beyond-12h) and the late-park tempco (ocv-tempco)', () => {
  const long = restsOf(fx).filter((r) => r.flags.primary && r.engineStopS != null && r.endS >= r.engineStopS + 36 * 3600);

  it('3 parks reach 36 h (#71, #78, #82); their 12-to-36 h falls at 25 °C are 72.0 / 106.1 / 147.5 mV', () => {
    expect(long.map((r) => r.idx)).toEqual([71, 78, 82]);
    const falls = long.map((r) => (truthAt(r, 12)!.volts25! - truthAt(r, 36)!.volts25!) * 1000);
    expect(falls.map((x) => Math.round(x * 10) / 10)).toEqual([72.0, 106.1, 147.5]);
    const m = metric('ocv.beyond12hFall', {
      algorithm: 'ocv', unit: 'mV (largest 12-to-36 h fall at 25 °C)', value: Math.max(...falls), n: falls.length, direction: 'none',
      inSample: true, baselineKey: 'ocv.beyond12hFall', role: 'derivation', fixture: F733,
      note: '3 parks, 733a only. Drain and relaxation cannot be separated before the zero (unresolved term).',
    });
    expect(assertMetric(m)).toBeLessThanOrEqual(148);
    if (A) expect(1.25 * (Math.max(...falls) - 19) / 1000).toBeLessThanOrEqual(A.beyond12hV);
  });

  it('voltage on time and temperature from 24 h to the end of each park: K = 2.06 / 3.92 / 2.53 mV/°C, all inside the [0, 4.3] box', () => {
    const fits = long.map((r) => {
      const stop = r.engineStopS!;
      const rows = r.rows.filter((x) => x.epoch_s >= stop + 24 * 3600 && !(Number.isFinite(x.amps) && Math.abs(x.amps) >= 0.5) && x.tempValidC != null);
      return ols3(rows.map((x) => [(x.epoch_s - stop) / 3600, x.tempValidC!]), rows.map((x) => x.volts));
    });
    const K = fits.map((f) => f[2] * 1000);
    const slope = fits.map((f) => f[1] * 1000);
    expect(K.map((x) => Math.round(x * 100) / 100)).toEqual([2.06, 3.92, 2.53]);
    expect(slope.every((s) => s < 0)).toBe(true);
    const m = metric('ocv.tempcoLatePark', {
      algorithm: 'ocv', unit: 'mV/°C (largest late-park K)', value: Math.max(...K), n: K.length, direction: 'none', inSample: true,
      baselineKey: 'ocv.tempcoLatePark', role: 'derivation', fixture: F733,
      note: `V = a + b t + K T over quiet valid-temperature rows from 24 h to the end of the park; b = ${slope.map((s) => s.toFixed(2)).join(' / ')} mV/h. Board air, not the battery: confounded by lag. 733a only.`,
    });
    if (A) expect(assertMetric(m) / 1000).toBeLessThanOrEqual(A.tempcoBox.kVPerC.hi);
  });
});

/** Least squares y = c0 + c1 x0 + c2 x1 (normal equations, 3 x 3). */
function ols3(X: number[][], y: number[]): [number, number, number] {
  const Z = X.map((x) => [1, x[0], x[1]]);
  const M = [0, 1, 2].map((i) => [0, 1, 2].map((j) => Z.reduce((s, z) => s + z[i] * z[j], 0)).concat(Z.reduce((s, z, k) => s + z[i] * y[k], 0)));
  for (let i = 0; i < 3; i++) {
    let p = i;
    for (let r = i + 1; r < 3; r++) if (Math.abs(M[r][i]) > Math.abs(M[p][i])) p = r;
    [M[i], M[p]] = [M[p], M[i]];
    for (let r = 0; r < 3; r++) {
      if (r === i) continue;
      const f = M[r][i] / M[i][i];
      for (let c = i; c < 4; c++) M[r][c] -= f * M[i][c];
    }
  }
  return [M[0][3] / M[0][0], M[1][3] / M[1][1], M[2][3] / M[2][2]];
}

/* ------------------------------------------------------------ the parked current offset */

interface Hour { idx: number; t: number; T: number | null; I: number; groundTest: boolean; rail: boolean }

/**
 * Hourly quiet parked current (study offset_temp.py method A): whole hours from 2 h into each rest of 3 h or
 * more, at least `minRows` kept rows, no logged |I| > 0.45 A. T is the mean measured temperature, or null when
 * any row's temperature is not a measurement (D6).
 */
function quietHours(f: Fixture, minRows: number): Hour[] {
  const rows = harnessRows(f);
  const ts = rows.map((r) => r.epoch_s);
  const lb = (t: number) => { let lo = 0; let hi = ts.length; while (lo < hi) { const m = (lo + hi) >> 1; if (ts[m] < t) lo = m + 1; else hi = m; } return lo; };
  const out: Hour[] = [];
  for (const r of restsOf(f)) {
    if (r.endS - r.startS < 3 * 3600) continue;
    for (let t0 = r.startS + 7200; t0 + 3600 <= r.endS; t0 += 3600) {
      const sl = rows.slice(lb(t0), lb(t0 + 3600));
      if (sl.length < minRows || sl.some((x) => !Number.isFinite(x.amps) || Math.abs(x.amps) > 0.45)) continue;
      const valid = sl.every((x) => x.tempValidC != null);
      out.push({
        idx: r.idx, t: t0 + 1800, T: valid ? sl.reduce((s, x) => s + x.tempValidC!, 0) / sl.length : null,
        I: sl.reduce((s, x) => s + x.amps, 0) / sl.length,
        groundTest: sl.some((x) => (x.dq & DQ_BITS.GROUND_TEST) !== 0), rail: sl.some((x) => (x.dq & DQ_BITS.RAIL) !== 0),
      });
    }
  }
  return out;
}

interface LineFit { a: number; b: number; r: number; sd: number; n: number }
function line(xs: number[], ys: number[]): LineFit {
  const n = xs.length;
  const mx = xs.reduce((s, x) => s + x, 0) / n;
  const my = ys.reduce((s, y) => s + y, 0) / n;
  let sxx = 0; let sxy = 0;
  for (let i = 0; i < n; i++) { sxx += (xs[i] - mx) ** 2; sxy += (xs[i] - mx) * (ys[i] - my); }
  const b = sxy / sxx;
  const a = my - b * mx;
  const sd = Math.sqrt(xs.reduce((s, x, i) => s + (ys[i] - a - b * x) ** 2, 0) / n);
  return { a, b, r: pearson(xs, ys)!, sd, n };
}

const H733 = quietHours(fx, 50);
const H7402 = quietHours(f2, 30);
const normal733 = H733.filter((h) => h.T != null && !h.groundTest && !h.rail);
const FIT733 = line(normal733.map((h) => h.T!), normal733.map((h) => h.I * 1000));
const valid7402 = H7402.filter((h) => h.T != null && !h.groundTest && !h.rail);
const FIT7402 = line(valid7402.map((h) => h.T!), valid7402.map((h) => h.I * 1000));

describe('the parked current offset against board temperature (GROUND_TEST and RAIL excluded)', () => {
  it('733a: -460.6 + 10.83 mA/°C, r 0.950, n = 266 hours, residual sd 24.4 mA (the plan\'s 11.0 ± 0.2 and -468 ± 10 hold)', () => {
    expect(FIT733.n).toBe(266);
    expect(FIT733.b).toBeCloseTo(10.834, 2);
    expect(FIT733.a).toBeCloseTo(-460.61, 1);
    expect(Math.abs(FIT733.b - 11.0)).toBeLessThanOrEqual(0.2);
    expect(Math.abs(FIT733.a - -468)).toBeLessThanOrEqual(10);
    expect(FIT733.r).toBeGreaterThanOrEqual(0.94);
    expect(FIT733.sd).toBeLessThanOrEqual(25);
    // Slope CI resampling whole rests (hours inside one park are correlated).
    const ci = clusterBootstrap(normal733, (h) => h.idx, (s) => line(s.map((h) => h.T!), s.map((h) => h.I * 1000)).b).ci!;
    const m = metric('counter.offsetTempSlope', {
      algorithm: 'counter', unit: 'mA/°C', value: FIT733.b, ci, n: FIT733.n, direction: 'none', inSample: true,
      baselineKey: 'counter.offsetTempSlope', role: 'derivation', fixture: F733,
      note: `Hourly quiet parked current, unzeroed: I = ${FIT733.a.toFixed(1)} + ${FIT733.b.toFixed(2)} x T mA (r ${FIT733.r.toFixed(3)}, residual sd ${FIT733.sd.toFixed(1)} mA, ${new Set(normal733.map((h) => h.idx)).size} rests, T ${Math.min(...normal733.map((h) => h.T!)).toFixed(1)}-${Math.max(...normal733.map((h) => h.T!)).toFixed(1)} °C). Slope CI by rest-cluster bootstrap. Provenance offset-drift-field takes the CI upper end; in-sample for 733a.`,
    });
    expect(assertMetric(m)).toBeCloseTo(10.83, 1);
    // The field drift the bands use (1.2 µV/°C = 12 mA/°C at 100 µΩ) is at or above this CI's upper end.
    if (A) expect(A.driftFieldPerC * 10).toBeGreaterThanOrEqual(ci.hi);
    // And the CI upper end provenance records (OFFSET_DRIFT_FIT_CI_UPPER_UV_PER_C, 1.18 µV/°C = 11.8 mA/°C at
    // 100 µΩ, the study's pooled fit) still bounds this re-derivation's cluster-bootstrap upper end.
    if (A) expect(A.driftCiUpper * 10).toBeGreaterThanOrEqual(ci.hi);
    // OFFSET_FITS (entered by B1.5 from the study) agrees with the recomputed fit within the plan's tolerances.
    if (A) {
      expect(Math.abs(A.offsetFits[D733A].slopeAPerC * 1000 - FIT733.b)).toBeLessThanOrEqual(0.2);
      expect(Math.abs(A.offsetFits[D733A].interceptA * 1000 - FIT733.a)).toBeLessThanOrEqual(10);
    }
    recordNote({
      id: 'counter.offsetFitRestatement', algorithm: 'counter',
      text: `The study's fit (-468.4 + 11.03 mA/°C, n = 272) included 6 hours inside the ground-test window; with GROUND_TEST and RAIL excluded, as plan B2.1 requires, it is ${FIT733.a.toFixed(1)} + ${FIT733.b.toFixed(2)} mA/°C on n = ${FIT733.n}. Slope CI ${ci.lo.toFixed(2)}-${ci.hi.toFixed(2)} mA/°C.`,
    });
  });

  it('reproduces the study\'s pooled fit exactly when the ground-test hours are put back (-468.4 + 11.03, n = 272): audit only', () => {
    const pooled = H733.filter((h) => h.T != null);
    const f = line(pooled.map((h) => h.T!), pooled.map((h) => h.I * 1000));
    expect(f.n).toBe(272);
    expect(f.b).toBeCloseTo(11.031, 2);
    expect(f.a).toBeCloseTo(-468.39, 1);
  });

  it('ground test, a separate setup: its 6 valid quiet hours read 37-57 mA more negative than the normal-setup fit', () => {
    const gt = H733.filter((h) => h.groundTest && h.T != null);
    expect(gt.length).toBe(6);
    expect(H733.filter((h) => h.groundTest).length).toBe(29);
    const res = gt.map((h) => h.I * 1000 - (FIT733.a + FIT733.b * h.T!));
    expect(res.every((x) => x < -35 && x > -60)).toBe(true);
    // Plan B2.1 refusal: "No current metric inside GROUND_TEST". So this is a NOTE, never a registered metric or a
    // baseline value: it only shows why the window is kept out of the fit. D20's window is provisional, so some of
    // these 6 hours may fall after the ground was restored.
    recordNote({
      id: 'counter.groundTestOffsetResidual', algorithm: 'counter',
      text: `Not a metric (no current metric inside GROUND_TEST). D20 window (provisional, so some hours may postdate the restored ground): the current return was moved, so these hours are a different measurement setup and are never pooled. 23 of its 29 quiet hours have no valid temperature (the freeze). The 6 valid hours read ${(res.reduce((s, x) => s + x, 0) / res.length).toFixed(1)} mA (mean) from the normal-setup fit: residuals ${res.map((x) => x.toFixed(0)).join(', ')} mA at ${gt.map((h) => h.T!.toFixed(1)).join(', ')} °C.`,
    });
  });

  it('the Falcon (cross-board): -371.0 + 9.40 mA/°C, r 0.976, n = 36 hours; slope <= 12 mA/°C', () => {
    // Integrator (after B5.3): a qualitative check, not evidence - its own note says so (unreliable clock, few rests),
    // as B5.3 relabelled ocv.falconSettlingCoverage. baseline.json keeps the old label until a re-record Chris accepts.
    expect(FIT7402.n).toBe(36);
    expect(FIT7402.b).toBeCloseTo(9.40, 2);
    expect(FIT7402.a).toBeCloseTo(-371.0, 1);
    const m = metric('counter.offsetTempSlopeFalcon', {
      algorithm: 'counter', unit: 'mA/°C', value: FIT7402.b, n: FIT7402.n, direction: 'none', inSample: false, evidence: 'qualitative',
      baselineKey: 'counter.offsetTempSlopeFalcon', role: 'derivation', fixture: F7402, threshold: { op: '<=', value: 12 },
      note: `Qualitative: 7402's clock is unreliable and only ${new Set(valid7402.map((h) => h.idx)).size} rests give quiet hours (T ${Math.min(...valid7402.map((h) => h.T!)).toFixed(1)}-${Math.max(...valid7402.map((h) => h.T!)).toFixed(1)} °C). Same sign and size as 733a: a property of the design, on the two boards there are.`,
    });
    expect(m.pass).toBe(true);
    if (A) expect(Math.abs(A.offsetFits[D7402].slopeAPerC * 1000 - FIT7402.b)).toBeLessThanOrEqual(0.2);
  });

  withApi('the unzeroed offset band holds each board\'s own fit over that board\'s observed temperature range', () => {
    for (const [dev, f, hs, fit] of [[D733A, fx, normal733, FIT733], [D7402, f2, valid7402, FIT7402]] as const) {
      const cal = { zeroed: false, shuntMicroOhm: f.calibration.find((c) => c.shunt_micro_ohm != null)?.shunt_micro_ohm ?? null, deviceId: dev };
      const lo = Math.min(...hs.map((h) => h.T!));
      const hi = Math.max(...hs.map((h) => h.T!));
      let worst = Infinity;
      for (let T = lo; T <= hi + 1e-9; T += 0.1) worst = Math.min(worst, A!.currentOffsetBandA(cal, T).a * 1000 - Math.abs(fit.a + fit.b * T));
      expect([dev, worst > 0]).toEqual([dev, true]);
    }
  });
});

/* ------------------------------------------------------------ the band against the counter's own drift */

describe('the counter band (counterTerms, unzeroed offset) against the counter\'s drift between 12-hour truths', () => {
  const chem = fx.header.battery.chemistry;
  const truths = truthRests.map((r) => ({ idx: r.idx, s: socTruth(r, chem) })).filter((x) => x.s != null).map((x) => ({ idx: x.idx, t: v12Truth(truthRests.find((r) => r.idx === x.idx)!)!.atS, soc: x.s!.soc * 100 }));
  const steps = counterSteps(fx);
  const blind = counterBlindSpans(fx);

  // ⚠️ AS-BUILT: like soc.backtest's counterOnly, the count is held through counterBlindSpans instead of the interval
  // being skipped (B1.2's scorer contract). Three intervals hold one 6-7 minute span (soc.counterBlindSpans); they
  // are flagged per row and the coverage without them is pinned beside the 9-interval figure.
  withApi('9 intervals between the 10 valid-temperature truths: counter-only drift is covered on 9 of 9', () => {
    expect(truths.map((x) => x.idx)).toEqual([33, 45, 50, 55, 63, 68, 71, 73, 78, 82]);
    const rows: { from: number; to: number; driftPts: number; lo: number; hi: number; covered: boolean; blindSpan: boolean }[] = [];
    for (let k = 1; k < truths.length; k++) {
      const a = truths[k - 1];
      const b = truths[k];
      const rep = replayCounter(steps, [], { capacityAh: fx.header.battery.rated_ah, start: { t: a.t, soc: a.soc }, clamp: false });
      const count = rep.at(b.t)!;
      const inside = steps.filter((s) => s.t0 >= a.t && s.t1 <= b.t);
      const chargeAh = inside.reduce((s, x) => s + Math.max(0, x.amps) * (x.t1 - x.t0), 0) / 3600;
      const dischargeAh = inside.reduce((s, x) => s + Math.max(0, -x.amps) * (x.t1 - x.t0), 0) / 3600;
      const temps = finite(inside.map((x) => x.tempC));
      const band = A!.counterTerms({
        intervals: inside.map((x) => ({ dtS: x.t1 - x.t0, tC: x.tempC })), chargeAh, dischargeAh, netDeltaPct: count - a.soc,
        ratedAh: fx.header.battery.rated_ah, capacitySource: 'rated', cal: { zeroed: false, deviceId: D733A },
        selfCurrentSet: false, shuntVerified: false, tMinC: temps.length ? Math.min(...temps) : null, faultInWindow: false,
      });
      const { lo, hi } = A!.combine(band.terms);
      // The truth lies inside [count - lo, count + hi].
      rows.push({
        from: a.idx, to: b.idx, driftPts: count - b.soc, lo, hi, covered: b.soc >= count - lo && b.soc <= count + hi,
        blindSpan: blind.some((x) => x.t0 < b.t && x.t1 > a.t),
      });
    }
    const k = rows.filter((r) => r.covered).length;
    const clean = rows.filter((r) => !r.blindSpan);
    expect(rows.filter((r) => r.blindSpan).map((r) => r.from)).toEqual([33, 45, 71]);
    expect([clean.length, clean.filter((r) => r.covered).length]).toEqual([6, 6]);
    const m = metric('counter.offsetBandCoversDrift', {
      algorithm: 'counter', unit: 'fraction of intervals covered', value: k / rows.length, n: rows.length, direction: 'higher-is-better',
      inSample: true, baselineKey: 'counter.offsetBandCoversDrift', role: 'coverage', fixture: F733, threshold: { op: '>=', value: 0.9 },
      note: `Counter re-anchored at each valid-temperature 12-hour truth and run to the next, as-built current from the logged rows (charge-purpose rows excluded), no other anchor: drift ${Math.min(...rows.map((r) => r.driftPts)).toFixed(1)}..${Math.max(...rows.map((r) => r.driftPts)).toFixed(1)} points; band half-widths ${Math.min(...rows.map((r) => r.lo)).toFixed(1)}-${Math.max(...rows.map((r) => r.lo)).toFixed(1)} low. Wilson lower ${wilsonLower(k, rows.length)!.toFixed(3)}. As-built: 3 intervals (#33, #45, #71 on) count through a blind span; without them ${clean.filter((r) => r.covered).length} of ${clean.length} (Wilson lower ${wilsonLower(clean.filter((r) => r.covered).length, clean.length)!.toFixed(3)}). In-sample: the 1.2 µV/°C drift came from this board. 733a only (the Falcon has no truth).`,
    });
    expect(assertMetric(m)).toBe(1);
    recordNote({ id: 'counter.driftIntervals', algorithm: 'counter', text: JSON.stringify(rows.map((r) => ({ ...r, driftPts: +r.driftPts.toFixed(2), lo: +r.lo.toFixed(2), hi: +r.hi.toFixed(2) }))) });
  });
});

/* ------------------------------------------------------------ baseline mode (C21) */

/* ------------------------------------------------------------ crank-condition sigma (provenance r25-condition) */

describe('crank-condition sigma (provenance r25-condition, CRANK_R_SIGMA.condition 2.36 %)', () => {
  // B1.5 entered 2.36 % from plan 4.5 without a located derivation. Here it is re-checked on B2.2's crank
  // verdicts: the admitted set's CDR scatter is repeat noise plus crank-to-crank condition, so
  //   sigma_condition = sqrt(CV_CDR^2 - sigma_repeat^2),
  // with sigma_repeat from the compliant back-to-back pairs: dPct = |dR| / pair mean ~ |N(0, sqrt2 x sigma)|,
  // whose median is 0.6745 x sqrt2 x sigma. Compliant pairs only (same known capture revision, no exclusion):
  // no current-derived figure from GROUND_TEST, CLOCK_UNRELIABLE or the frozen window (plan B2.1 refusals).
  // The scatter also carries 19 days of any wear, so this over- rather than under-states condition.
  // ⚠️ IN-SAMPLE (733a, the set the constant describes). It cannot validate 2.36 % out of sample; it only
  // fails if the constant sits BELOW the scatter it stands for, and the fix is then to raise it (stricter).
  const vs733 = crankVerdicts(fx);
  // ⚠️ THE SET THE CONSTANT WAS DERIVED ON: the batch-2 admitted 68. B3.3's gate (SOH-5) refuses #71 as well;
  // its 67 are checked against the same constants below, so the derivation set and today's set both hold.
  const B33 = headlineEntries() != null;
  const admitted = vs733.filter((v) => !v.refusal || (B33 && v.seq === 71));
  const admittedNow = vs733.filter((v) => !v.refusal);
  const cdrCv = cvPct(admitted.map((v) => v.r25Cdr))!;
  const pairs = backToBackPairs(vs733);
  const sigmaRepeat = median(pairs.map((x) => x.dPct))! / (0.6745 * Math.SQRT2);
  const sigmaCondition = Math.sqrt(cdrCv * cdrCv - sigmaRepeat * sigmaRepeat);
  const planPairs = backToBackPairs(vs733, 'plan');
  const sigmaRepeatPlan = median(planPairs.map((x) => x.dPct))! / (0.6745 * Math.SQRT2);

  it('[IN-SAMPLE REGRESSION PIN] 68 admitted, CDR CV 2.477 %, 13 compliant pairs (sigma_repeat 0.988 %): sigma_condition 2.272 %', () => {
    // B3.3 (B2.1 review): the literals were computed from rounded inputs (0.985, 1.216, 2.273 at 2 places);
    // the unrounded figures are 0.98767, 1.21218 and 2.27172, pinned to 3 places.
    expect([admitted.length, pairs.length, planPairs.length]).toEqual([68, 13, 17]);
    expect(cdrCv).toBeCloseTo(2.477, 3);
    expect(sigmaRepeat).toBeCloseTo(0.988, 3);
    // The plan's 17-pair median 1.16 % gives the repeat sigma 1.212 % that provenance r-repeat records as 1.22 %.
    // ⚠️ AUDIT ONLY: those 17 include 4 pairs B2.2 refuses - #15-16, #16-17, #17-18 in the 0.28/0.29 ambiguity
    // window and #93-94 in the provisional GROUND_TEST window.
    expect(sigmaRepeatPlan).toBeCloseTo(1.212, 3);
    expect(planPairs.filter((x) => x.a.rev == null || x.a.exclusions.length > 0).map((x) => [x.a.seq, x.b.seq]))
      .toEqual([[15, 16], [16, 17], [17, 18], [93, 94]]);
    const m = metric('crank.conditionSigma', {
      algorithm: 'crank', unit: '% (1 sigma)', value: sigmaCondition, n: admitted.length, direction: 'none', inSample: true,
      baselineKey: 'crank.conditionSigma', role: 'derivation', fixture: F733,
      note: `sqrt(CV_CDR^2 - sigma_repeat^2) = sqrt(${cdrCv.toFixed(3)}^2 - ${sigmaRepeat.toFixed(3)}^2) on ${admitted.length} admitted cranks; sigma_repeat = median ${median(pairs.map((x) => x.dPct))!.toFixed(3)} % / (0.6745 x sqrt 2) over ${pairs.length} compliant pairs. With the plan's 17 pairs (sigma_repeat ${sigmaRepeatPlan.toFixed(2)} %) it is ${Math.sqrt(cdrCv * cdrCv - sigmaRepeatPlan * sigmaRepeatPlan).toFixed(2)} %. Provenance r25-condition records 2.36 %; in-sample for 733a.`,
    });
    expect(assertMetric(m)).toBeCloseTo(2.272, 3);
  });

  withApi('[IN-SAMPLE] temp-curve: the CDR CV net of the repeat term, sqrt(2.477^2 - 0.988^2) = 2.272 %, is under HEALTH_TEMP_CURVE_FRACTION 2.4 % (B3.3)', () => {
    // HEALTH_TEMP_CURVE_FRACTION (0.024) had no curve-residual check (B2.1 integration). The admitted set's CDR
    // scatter, less the back-to-back repeat noise, is what a curve error plus crank condition can be at most;
    // the term may not sit below it. In-sample (733a, 21-67 °C: the cold end is untested), and on B3.3's 67 too.
    const residual = Math.sqrt(cdrCv * cdrCv - sigmaRepeat * sigmaRepeat);
    const cvNow = cvPct(admittedNow.map((v) => v.r25Cdr))!;
    const residualNow = Math.sqrt(cvNow * cvNow - sigmaRepeat * sigmaRepeat);
    const m = metric('soh.tempCurveResidual', {
      algorithm: 'soh', unit: '% (1 sigma)', value: residual, n: admitted.length, direction: 'none', inSample: true,
      threshold: { op: '<=', value: A!.healthTempCurve * 100 }, baselineKey: 'soh.tempCurveResidual', role: 'derivation', fixture: F733,
      note: `sqrt(CV_CDR^2 - sigma_repeat^2) = sqrt(${cdrCv.toFixed(3)}^2 - ${sigmaRepeat.toFixed(3)}^2) on the 68 the constant was derived on; ${residualNow.toFixed(3)} % on B3.3's ${admittedNow.length}. Provenance temp-curve is 2.4 %.`,
    });
    expect(assertMetric(m)).toBeCloseTo(2.272, 3);
    expect(residual).toBeLessThanOrEqual(A!.healthTempCurve * 100);
    expect(residualNow).toBeLessThanOrEqual(A!.healthTempCurve * 100);
    if (B33) expect([admittedNow.length, +residualNow.toFixed(3)]).toEqual([67, 2.285]);
    // And r25-condition (2.36 %) still covers the condition scatter on B3.3's set.
    expect(A!.crankRSigma.condition * 100).toBeGreaterThanOrEqual(residualNow);
  });

  withApi('[IN-SAMPLE] CRANK_R_SIGMA.condition is not below the recomputed condition scatter, and the two crank terms together cover the admitted CDR CV', () => {
    const c = A!.crankRSigma;
    expect(c.condition * 100).toBeGreaterThanOrEqual(sigmaCondition);
    expect(c.condition * 100).toBeGreaterThanOrEqual(Math.sqrt(cdrCv * cdrCv - sigmaRepeatPlan * sigmaRepeatPlan));
    // r-repeat is the plan-pair figure (1.16 % median -> 1.22 %), which bounds the compliant pairs' 0.99 %.
    expect(c.repeat * 100).toBeGreaterThanOrEqual(sigmaRepeat);
    expect(Math.abs(c.repeat * 100 - sigmaRepeatPlan)).toBeLessThanOrEqual(0.01);
    expect(Math.hypot(c.repeat, c.condition) * 100).toBeGreaterThanOrEqual(cdrCv);
  });
});

describe('baseline mode', () => {
  naOnly('the B1.5 constants are absent on this checkout: their derivations are n/a', () => {
    expect(baselineMode()).toBe(true);
    for (const id of ['ocv.settlingKnotHeadroomMin', 'ocv.settlingKnotCoverage', 'ocv.settlingKnotCoverageTimeOrdered', 'ocv.emaLagV', 'counter.offsetBandCoversDrift']) {
      metricNA(id, {
        algorithm: id.split('.')[0], unit: 'n/a', direction: 'none', inSample: id !== 'ocv.settlingKnotCoverage' && id !== 'ocv.settlingKnotCoverageTimeOrdered',
        ...(id === 'ocv.settlingKnotCoverage' ? { evidence: 'loo' as const } : id === 'ocv.settlingKnotCoverageTimeOrdered' ? { evidence: 'time-ordered' as const } : {}),
        baselineKey: id, role: 'derivation', fixture: F733,
      });
    }
  });
});

