/**
 * Resting-voltage (OCV) backtests on the real fixtures (plan B2.1, PRE-8): every method at every horizon,
 * scored against the ONE 12-hour truth (test-support/backtest/truth.ts, amendment C20).
 *
 * ⚠️ WHAT THESE NUMBERS ARE. Plan section 1: every number asserted here is labelled.
 *   - "regression pin (in-sample)" - today's behaviour on today's data. It guards against drift and is
 *     never quoted as accuracy. That includes the methods with nothing fitted across rests (raw, EMA,
 *     CDR, the app's curve fits, the projection prototype): their error has no training set to leak
 *     into, but their constants and guards were chosen by people who had seen this car, so they are
 *     pinned, not claimed.
 *   - "evidence (loo | time-ordered | cross-board)" - a fitted baseline (constant, offset) scored on rests
 *     it did not see, that baseline's paired difference against the leave-one-out constant, or a check on
 *     the Falcon. An unfitted method's paired difference against the constant is an in-sample pin like its
 *     RMS: one side of the difference is in-sample, so the difference is too.
 *   A batch-3 change may move a pin only under the D44 acceptance rule (plan batch-2 preamble), with its
 *   before/after numbers in the PR.
 *
 * ⚠️ RESTATED ON THE BINDING TRUTH (C20 + D6). The plan's figures were measured on analysis2's truth (the
 * median within ±300 s of 12 h, no quiet-before rule, frozen temperatures read as 25 °C). Under C20 rest
 * #91 is refused (a 0.5 A wake at 11.55 h), so the 12-hour truth set is 12, not 13; under D6 the 25 °C
 * truth exists only on the 10 rests whose temperature is a measurement. Every pin below is on that truth;
 * the plan's own numbers are reproduced once, on the legacy truth, so the restatement can be audited.
 *
 * Universality: 733a is the only board with a reliable clock, so every accuracy pin is 733a only. The
 * Falcon (7402, CLOCK_UNRELIABLE) is refused for accuracy and checked qualitatively against the settling
 * bound.
 */
import * as fs from 'fs';
import { entry, need, needValue } from '../../test-support/backtest/adapters';
import { constantV12, offsetBaseline, type HorizonItem, type TruthItem } from '../../test-support/backtest/baselines';
import { loadFixture } from '../../test-support/backtest/load';
import {
  bias, bootstrap, finite, loo, pairedDiff, rms, timeOrdered, wilsonLower, worst, type Ci,
} from '../../test-support/backtest/metrics';
import { assertMetric, metric, metricNA, type RegisteredMetric } from '../../test-support/backtest/registry';
import { recordNote, stableStringify } from '../../test-support/backtest/report';
import {
  boardOcvOf, clockReliable, primaryRestsReaching, restsOf, type HarnessRest,
} from '../../test-support/backtest/rests';
import { horizonValue, truthWindow, v12Truth, v12TruthDetail, type V12Truth } from '../../test-support/backtest/truth';
import { OCV_TABLE } from '../../src/domain/chemistry';
import { emaAt, ocvEma } from '../../src/domain/ocvEma';
import { cdrWorkings, ocvEstimates, type RestPoint } from '../../src/domain/ocvFit';
import { boardVerdict, logWindows } from '../../src/domain/restReadings';

const F733 = '441d644f733a_20260929_20261020';
const F7402 = '441d644f7402_20260925_20261002';
const DUMP = process.env.B21_DUMP_OCV;
const dump: Record<string, unknown> = {};

const HORIZONS = [
  { h: 65 / 60, k: '65m' }, { h: 2, k: '2h' }, { h: 4, k: '4h' }, { h: 6, k: '6h' }, { h: 8, k: '8h' }, { h: 10, k: '10h' }, { h: 11, k: '11h' },
] as const;
/** The app's curve fits are scored at every horizon, like every other method (plan B2.1). */
const FIT_HORIZONS = HORIZONS;
const LOAD_A = 0.5;
const isLoad = (amps: number) => Number.isFinite(amps) && Math.abs(amps) >= LOAD_A;

const fx = loadFixture(F733);
const f2 = loadFixture(F7402);
const chem = fx.header.battery.chemistry;
/** The battery's own millivolts per SoC point where every truth sits (the table's top segment, 75-100 %). */
const MV_PER_POINT = ((OCV_TABLE[chem][4] - OCV_TABLE[chem][3]) * 1000) / 25;
const pts = (mv: number | null) => (mv == null ? null : mv / MV_PER_POINT);

interface Item {
  rest: HarnessRest;
  idx: number;
  stopS: number;
  truth: V12Truth | null;
  v12: number | null;
  v25: number | null;
}

const p12 = primaryRestsReaching(fx, 12);
const items: Item[] = p12.map((r) => {
  const t = v12Truth(r);
  return { rest: r, idx: r.idx, stopS: r.engineStopS!, truth: t, v12: t?.volts ?? null, v25: t?.volts25 ?? null };
});

/**
 * B2.1's points: the rest's logged rows up to h hours after the stop (minutes, valid temperature only), with NO
 * current, so a wake and its recovery stay in every window and fit. Kept for the legacy side of the method-error
 * derivations (the ratchet lets those constants only rise) and the plan's legacy figures; every scored CDR and fit
 * cell uses appPoints (B3.1 review round 1, finding 2).
 */
function restPoints(r: HarnessRest, hours: number): RestPoint[] {
  const stop = r.engineStopS!;
  return r.rows.filter((x) => x.epoch_s <= stop + hours * 3600).map((x) => ({ t: (x.epoch_s - stop) / 60, volts: x.volts, tempC: x.tempValidC }));
}
const allTempValid = (p: RestPoint[]) => p.length > 0 && p.every((x) => x.tempC != null && Number.isFinite(x.tempC));
/**
 * The points the screens fit (B3.1 review round 1, finding 2): restPointsFrom on the rest's rows up to h hours
 * after the stop, with the current (loads and the 30 minutes after each left out, the car's own shutdown draw
 * exempt after the observed stop), each temperature judged on the whole rest's rows (frozen runs) and on the
 * fixture's own validity (tempValidC: annotations). rest/[id].tsx passes the same rows with
 * stopObserved = rest.engineOff and stopGapS = rest.stopGapS; every primary rest's stop is observed, its gap 10 s.
 */
type AppRow = { epoch_s: number; volts: number; temp_c: number | null; amps: number | null };
type PointsFrom = (rows: readonly AppRow[], t0S: number, opts?: {
  judgeRows?: readonly AppRow[]; tempInvalidAt?: (epochS: number, tempC: number | null) => boolean; stopObserved?: boolean;
  stopGapS?: number | null;
}) => RestPoint[];
/** ocvFit.restPointsFrom (B3.1). Absent on main 5fb267f: there, in baseline mode only, the cells keep B2.1's points. */
const restPointsFromFn = need<PointsFrom>('src/domain/ocvFit', 'restPointsFrom', 'the app\'s points');
function appPoints(r: HarnessRest, hours: number): RestPoint[] {
  if (!restPointsFromFn) return restPoints(r, hours);
  const stop = r.engineStopS!;
  const all = r.rows.map((x) => ({ epoch_s: x.epoch_s, volts: x.volts, temp_c: x.temp_c, amps: Number.isFinite(x.amps) ? x.amps : null }));
  const bad = new Set(r.rows.filter((x) => x.tempValidC == null).map((x) => x.epoch_s));
  return restPointsFromFn(all.filter((x) => x.epoch_s <= stop + hours * 3600), stop, {
    stopObserved: r.rest?.engineOff ?? false, stopGapS: r.rest?.stopGapS ?? null, judgeRows: all, tempInvalidAt: (e) => bad.has(e),
  });
}
/**
 * As restPoints, with the current and each row's temperature validity: what the app's 12-hour truth
 * (ocvFit.measured12h, B3.1) needs to apply the C20 load rule and the D6 temperature rule.
 */
function truthPoints(r: HarnessRest, hours: number): RestPoint[] {
  const stop = r.engineStopS!;
  return r.rows.filter((x) => x.epoch_s <= stop + hours * 3600).map((x) => ({
    t: (x.epoch_s - stop) / 60, volts: x.volts, tempC: x.tempValidC,
    amps: Number.isFinite(x.amps) ? x.amps : null, tempValid: x.tempValidC != null,
  }));
}
/**
 * B3.1's two truth rows ('measured-12h' raw, 'measured-12h-25c'). Absent on a checkout without
 * ocvFit.measured12h (main 5fb267f in baseline mode): the old single row (the mean of everything from
 * 12 h on, at 25 °C) is scored there instead, under the same metric id.
 */
const HAS_B31_TRUTH = entry('src/domain/ocvFit', 'measured12h') != null;
/** The pre-B3.1 panel truth, recomputed here for the before/after table: mean of every row from 720 min on, 25 °C where measured, raw otherwise (the old at25C). */
function legacyPanelTruth(r: HarnessRest): number | null {
  const stop = r.engineStopS!;
  const late = r.rows.filter((x) => x.epoch_s - stop >= 720 * 60);
  if (!late.length) return null;
  return late.reduce((s2, x) => s2 + (x.tempValidC == null ? x.volts : x.volts - 0.0013 * (x.tempValidC - 25)), 0) / late.length;
}

/* ------------------------------------------------------------ the methods */

type Space = 'raw' | '25c';
interface MethodRow { method: string; k: string; space: Space; preds: (number | null)[]; fitted: false | 'loo' | 'time-ordered' }

/**
 * Every method's prediction for every primary 12-hour rest (null = refused), in the space it predicts:
 * raw terminal volts (scored against V12) or 25 °C volts (scored against V12 at 25 °C, D6: only where
 * every row the method and the truth used has a valid temperature; never an assumed 25 °C).
 */
function methodTable(list: readonly Item[], opts: { fits?: boolean; points?: (r: HarnessRest, h: number) => RestPoint[] } = {}): MethodRow[] {
  const pointsOf = opts.points ?? appPoints;
  const legacy = pointsOf === restPoints || !restPointsFromFn;
  const out: MethodRow[] = [];
  for (const { h, k } of HORIZONS) {
    out.push({ method: 'raw', k, space: 'raw', preds: list.map((it) => horizonValue(it.rest, h, 'raw')), fitted: false });
    out.push({ method: 'ema', k, space: 'raw', preds: list.map((it) => horizonValue(it.rest, h, 'ema')), fitted: false });
    const hi: HorizonItem[] = list.map((it) => ({ t: it.stopS, truth: it.v12, vh: horizonValue(it.rest, h, 'ema') }));
    out.push({ method: 'offsetLoo', k, space: 'raw', preds: loo(hi, offsetBaseline(h * 3600)), fitted: 'loo' });
    out.push({ method: 'offsetTime', k, space: 'raw', preds: timeOrdered(hi, offsetBaseline(h * 3600), 3, (x) => x.t), fitted: 'time-ordered' });
  }
  // The CDR and the fits on the app's own points; the 25 °C rows refuse a missing temperature themselves. B2.1's
  // points (legacy) had no temperature validity, so there the 25 °C cells are gated on every row being valid (D6).
  const c65 = list.map((it) => pointsOf(it.rest, 65 / 60));
  out.push({ method: 'cdrRaw', k: '65m', space: 'raw', preds: c65.map((p) => cdrWorkings(p, false).volts), fitted: false });
  out.push({ method: 'cdr25', k: '65m', space: '25c', preds: c65.map((p) => (!legacy || allTempValid(p) ? cdrWorkings(p, true).volts : null)), fitted: false });
  for (const { h, k } of opts.fits === false ? [] : FIT_HORIZONS) {
    const est = list.map((it) => {
      const p = pointsOf(it.rest, h);
      return !legacy || allTempValid(p) ? ocvEstimates(p) : null;
    });
    for (const [method, id] of [['power25', 'power-25c'], ['stretched25', 'stretched-25c'], ['exp25', 'exp-25c']] as const) {
      out.push({ method, k, space: '25c', preds: est.map((e) => e?.find((x) => x.id === id)?.volts ?? null), fitted: false });
    }
  }
  if (HAS_B31_TRUTH) {
    // B3.1 (OCV-3, C20): the panel's truth rows ARE the harness truth, each in its own space.
    out.push({
      method: 'measured12h', k: 'full', space: 'raw', fitted: false,
      preds: list.map((it) => ocvEstimates(truthPoints(it.rest, 13)).find((x) => x.id === 'measured-12h')!.volts),
    });
    out.push({
      method: 'measured12h25', k: 'full', space: '25c', fitted: false,
      preds: list.map((it) => ocvEstimates(truthPoints(it.rest, 13)).find((x) => x.id === 'measured-12h-25c')!.volts),
    });
  } else {
    out.push({
      method: 'measured12h', k: 'full', space: '25c', fitted: false,
      preds: list.map((it) => {
        const p = restPoints(it.rest, 1e6);
        return allTempValid(p) ? ocvEstimates(p).find((x) => x.id === 'measured-12h')!.volts : null;
      }),
    });
  }
  const ti: TruthItem[] = list.map((it) => ({ t: it.stopS, truth: it.v12 }));
  out.push({ method: 'constantLoo', k: 'any', space: 'raw', preds: constantV12(ti, 'loo'), fitted: 'loo' });
  out.push({ method: 'constantTime', k: 'any', space: 'raw', preds: timeOrdered(ti, { fit: (tr) => { const f = finite(tr.map((x) => x.truth)); return f.length ? f.reduce((s, x) => s + x, 0) / f.length : null; }, predict: (m) => m }, 3, (x) => x.t), fitted: 'time-ordered' });
  return out;
}

interface Scored {
  method: string; k: string; space: Space; answered: number; refused: number; n: number;
  rmsMv: number | null; ci: Ci | null; biasMv: number | null; worstMv: number | null;
  errsMv: (number | null)[];
  vsConstant: { n: number; diffMv: number | null; ci: Ci | null } | null;
  fitted: MethodRow['fitted'];
}

function score(list: readonly Item[], rows: readonly MethodRow[]): Scored[] {
  const constErr = rows.find((r) => r.method === 'constantLoo')!.preds.map((p, i) => (p != null && list[i].v12 != null ? (p - list[i].v12!) * 1000 : null));
  // A 25 °C-space method is paired against the leave-one-out constant built in the same space: the mean of the
  // OTHER rests' 25 °C truths, scored against this rest's 25 °C truth (valid temperature only, D6).
  const const25 = constantV12(list.map((it) => ({ t: it.stopS, truth: it.v25 })), 'loo');
  const constErr25 = const25.map((p, i) => (p != null && list[i].v25 != null ? (p - list[i].v25!) * 1000 : null));
  return rows.map((r) => {
    const errsMv = r.preds.map((p, i) => {
      const t = r.space === 'raw' ? list[i].v12 : list[i].v25;
      return p != null && t != null ? (p - t) * 1000 : null;
    });
    const f = finite(errsMv);
    const boot = bootstrap(f, rms);
    const vc = r.method === 'constantLoo' ? null : pairedDiff(errsMv, r.space === 'raw' ? constErr : constErr25);
    return {
      method: r.method, k: r.k, space: r.space, fitted: r.fitted,
      answered: r.preds.filter((p) => p != null).length, refused: r.preds.filter((p) => p == null).length,
      n: f.length, rmsMv: rms(f), ci: boot.ci, biasMv: bias(f), worstMv: worst(f), errsMv,
      vsConstant: vc ? { n: vc.n, diffMv: vc.diff, ci: vc.ci } : null,
    };
  });
}

const TABLE = methodTable(items);
const SCORED = score(items, TABLE);
/** The same cells on B2.1's points (no current): only the legacy side of the B3.1 method-error derivations reads it. */
const LEGACY_SCORED = score(items, methodTable(items, { points: restPoints }));
const legacyRow = (method: string, k: string) => LEGACY_SCORED.find((s) => s.method === method && s.k === k)!;
const row = (method: string, k: string) => SCORED.find((s) => s.method === method && s.k === k)!;
dump.scored = SCORED.map(({ errsMv, ...s }) => ({ ...s, errsMv }));

/* ------------------------------------------------------------ helpers */

function reg(id: string, s: Scored, what: string): RegisteredMetric {
  const evidence = s.fitted === 'loo' ? 'loo' : s.fitted === 'time-ordered' ? 'time-ordered' : undefined;
  return metric(id, {
    algorithm: 'ocv', unit: 'mV RMS', value: s.rmsMv, ci: s.ci, n: s.n, direction: 'lower-is-better',
    inSample: evidence == null, ...(evidence ? { evidence } : {}), baselineKey: id, role: 'accuracy', fixture: F733,
    note: `${what}. Answered ${s.answered} of ${items.length} primary 12-hour rests, scored on ${s.n} against the C20 truth`
      + ` (${s.space === 'raw' ? 'raw volts' : '25 °C volts, valid temperature only'}). Bias ${s.biasMv?.toFixed(1)} mV, worst ${s.worstMv?.toFixed(1)} mV;`
      + ` ${pts(s.rmsMv)?.toFixed(2)} SoC points RMS at ${MV_PER_POINT} mV/point (733a, flooded).`
      + (evidence ? '' : ' Nothing is fitted across rests; pinned as a regression, not claimed as accuracy.'),
  });
}

/* ================================================================ tests */

describe('the scored set (733a primary rests that reach 12 h, C20 truth)', () => {
  it('13 rests reach 12 h; 12 have a truth (#91 refused for a load at 11.55 h); 10 have a 25 °C truth', () => {
    expect(items.map((i) => i.idx)).toEqual([33, 45, 50, 55, 63, 68, 71, 73, 78, 82, 91, 95, 102]);
    expect(items.filter((i) => i.truth == null).map((i) => i.idx)).toEqual([91]);
    expect(v12TruthDetail(items.find((i) => i.idx === 91)!.rest).refusal).toBe('load-near-12h');
    expect(items.filter((i) => i.v25 != null).map((i) => i.idx)).toEqual([33, 45, 50, 55, 63, 68, 71, 73, 78, 82]);
    // No scoring outside the primary set (plan B2.1 refusals).
    expect(items.every((i) => i.rest.flags.primary)).toBe(true);
  });
});

describe('every method at every horizon (in-sample regression pins; LOO / time-ordered for the fitted baselines)', () => {
  it('registers RMS, its bootstrap interval and the paired difference against the leave-one-out constant for each cell', () => {
    for (const s of SCORED) {
      const sfx = s.k === 'any' || s.k === 'full' ? '' : s.k;
      reg(`ocv.${s.method}.rms${sfx}`, s, `${s.method} at ${s.k}`);
      if (s.vsConstant) {
        const id = `ocv.${s.method}.vsConstant${sfx}`;
        // Evidence only when BOTH sides are scored out of sample: a fitted baseline (LOO or time-ordered) against the LOO
        // constant. A method with nothing fitted across rests has an in-sample error (header), so its difference
        // against the constant is pinned as a regression too, not claimed.
        const evidence = s.fitted === 'time-ordered' ? 'time-ordered' as const : s.fitted === 'loo' ? 'loo' as const : undefined;
        metric(id, {
          algorithm: 'ocv', unit: 'mV (RMS difference)', value: s.vsConstant.diffMv, ci: s.vsConstant.ci, n: s.vsConstant.n,
          direction: 'lower-is-better', inSample: evidence == null, ...(evidence ? { evidence } : {}), baselineKey: id,
          role: 'accuracy', fixture: F733,
          note: `RMS(${s.method}) - RMS(constant, leave-one-out${s.space === '25c' ? ', built from the other rests\' 25 °C truths' : ''}), paired over the rests both answer; negative is better. Bootstrap over rests, 2,000 draws.${evidence ? '' : ' In-sample: the method\'s own error is a regression pin.'}`,
        });
      }
    }
    // Every cell is either answered or refused on every rest; nothing is silently dropped.
    for (const s of SCORED) expect(s.answered + s.refused).toBe(items.length);
  });

  it('EMA against V12, RMS: 173.7 / 155.9 / 121.4 / 85.3 / 55.0 mV at 65 min / 2 / 4 / 6 / 8 h (n = 12)', () => {
    const want: Record<string, number> = { '65m': 173.7, '2h': 155.9, '4h': 121.4, '6h': 85.3, '8h': 55.0, '10h': 23.5, '11h': 14.7 };
    for (const [k, v] of Object.entries(want)) {
      const s = row('ema', k);
      expect([k, s.n]).toEqual([k, 12]);
      expect([k, Math.abs(s.rmsMv! - v) <= 1]).toEqual([k, true]);
      // Every horizon reads high: the EMA is a reading, not a forecast.
      expect([k, s.biasMv! > 0]).toEqual([k, true]);
    }
  });

  it('constant guess (this battery\'s mean V12, leave-one-out): 40.7 mV on the C20 truth (the plan\'s 39 is the legacy truth); time-ordered 40.3 mV', () => {
    const s = row('constantLoo', 'any');
    expect(s.n).toBe(12);
    expect(s.rmsMv!).toBeCloseTo(40.7, 1);
    const t = row('constantTime', 'any');
    expect(t.n).toBe(9);
    expect(t.rmsMv!).toBeCloseTo(40.3, 1);
    dump.constant = { loo: s.rmsMv, time: t.rmsMv };
  });

  it('CDR on the app\'s points answers 0 of 13 rests, raw or 25 °C: 8 refused by the board\'s own guard, 5 load-excluded (wakes inside a window); never "no logged readings"', () => {
    const raw = row('cdrRaw', '65m');
    const c25 = row('cdr25', '65m');
    const ans = (s: Scored) => TABLE.find((t) => t.method === s.method && t.k === s.k)!.preds
      .map((p, i) => (p != null ? items[i].idx : null)).filter((x) => x != null);
    const appSide = restPointsFromFn != null;
    if (!appSide) {
      // Baseline mode on main 5fb267f (C21): no restPointsFrom, so the cells are B2.1's points (#78; #50, #78).
      expect(ans(raw)).toEqual([78]);
      expect(ans(c25)).toEqual([50, 78]);
    } else {
      expect(ans(raw)).toEqual([]);
      expect(ans(c25)).toEqual([]);
      // Per rest, through restPointsFrom with the current (the screens' points). REGRESSION PIN (in-sample).
      const c65 = items.map((it) => appPoints(it.rest, 65 / 60));
      const why = (corrected: boolean) => Object.fromEntries(items.map((it, i) => [it.idx, cdrWorkings(c65[i], corrected).refusal]));
      expect(why(false)).toEqual({
        33: 'not-slowing', 45: 'not-slowing', 50: 'load-excluded', 55: 'not-slowing', 63: 'first-step', 68: 'first-step', 71: 'first-step',
        73: 'not-slowing', 78: 'load-excluded', 82: 'not-slowing', 91: 'load-excluded', 95: 'load-excluded', 102: 'load-excluded',
      });
      expect(why(true)).toEqual({
        33: 'not-slowing', 45: 'not-slowing', 50: 'load-excluded', 55: 'not-slowing', 63: 'not-slowing', 68: 'first-step', 71: 'first-step',
        73: 'not-slowing', 78: 'load-excluded', 82: 'not-slowing', 91: 'load-excluded', 95: 'temperature-invalid', 102: 'temperature-invalid',
      });
      // The wakes behind 'load-excluded': #78 at 6.62 min (window 0), #50 #91 #95 #102 at about 30.4 min (window 1).
      // Every window still has its readings logged, and every refused raw row shows its formula value (Chris, 2026-10-07).
      for (const [i, it] of items.entries()) {
        const w = cdrWorkings(c65[i], false);
        expect([it.idx, w.refusal === 'missing']).toEqual([it.idx, false]);
        expect([it.idx, w.formulaVolts != null]).toEqual([it.idx, true]);
      }
      const wakeMin = (it: Item) => {
        const pts = c65[items.indexOf(it)];
        return pts.filter((p) => p.amps != null && Math.abs(p.amps) >= 0.5 && !p.shutdown).map((p) => Number(p.t.toFixed(2)));
      };
      expect(Object.fromEntries(items.filter((it) => wakeMin(it).length).map((it) => [it.idx, wakeMin(it)])))
        .toEqual({ 50: [30.37, 30.53], 78: [6.62], 91: [30.48], 95: [30.48], 102: [30.25] });
      // The car's own shutdown draw is exempt on every rest; it is the first load event (peak 1.9-16.8 A, its last row
      // 0.17-1.85 min after the stop).
      for (const [i, it] of items.entries()) {
        const shut = c65[i].filter((p) => p.shutdown);
        expect([it.idx, shut.length > 0, shut.every((p) => p.t < 2)]).toEqual([it.idx, true, true]);
      }
      // B2.1's points (no current) answered #78 raw and #50, #78 at 25 °C - from the windows those wakes sit in.
      const legacyAns = (m: string) => {
        const s2 = legacyRow(m, '65m');
        return s2.errsMv.map((e, i) => (e != null ? items[i].idx : null)).filter((x) => x != null);
      };
      expect(legacyAns('cdrRaw')).toEqual([78]);
      expect(legacyAns('cdr25')).toEqual([50, 78]);
    }
    const rawM = metric('ocv.cdrRawAnswered', {
      algorithm: 'ocv', unit: 'rests answered', value: raw.answered, n: items.length, direction: 'none', inSample: true,
      baselineKey: 'ocv.cdrRawAnswered', role: 'count', fixture: F733, note: 'CDR three windows on the raw terminal voltage (cdrWorkings, guarded by looksLikeRelaxation), on the app\'s points since B3.1 fix round 1 (with the current; B2.1\'s points answered #78 from a window with a wake in it).',
    });
    const m25 = metric('ocv.cdr25Answered', {
      algorithm: 'ocv', unit: 'rests answered', value: c25.answered, n: items.length, direction: 'none', inSample: true,
      baselineKey: 'ocv.cdr25Answered', role: 'count', fixture: F733, note: 'CDR at 25 °C on the app\'s points; #95 and #102 refused for temperature (D6), #50 #78 #91 load-excluded, the rest by the board\'s guard.',
    });
    expect(assertMetric(rawM)).toBe(appSide ? 0 : 1);
    expect(assertMetric(m25)).toBe(appSide ? 0 : 2);
  });

  (restPointsFromFn != null ? it : it.skip)('B3.1 review round 2, fix 1: #78 with its shutdown draw\'s current set under 0.5 A still refuses both CDR rows \'load-excluded\' - the 6.62-min wake is never taken for the shutdown (IN-SAMPLE MUTATION PIN)', () => {
    // A car that logs no shutdown draw (the Falcon: none on either long observed-stop rest) must not have its first
    // wake exempted. Mutation: only #78's draw rows (|I| >= 0.5 A in the first 2 min) are set to 0.1 A. Before the
    // 60-s start bound (OCV_SHUTDOWN_START_MAX_S) the 6.62-min wake became the 'shutdown' and both rows ANSWERED,
    // raw +130.3 mV and 25 °C +105.2 mV above the 12-hour truth.
    const it78 = items.find((x) => x.idx === 78)!;
    const stop = it78.stopS;
    const isDraw = (x: { epoch_s: number; amps: number }) => isLoad(x.amps) && x.epoch_s - stop < 120;
    expect(it78.rest.rows.filter(isDraw).length).toBeGreaterThan(0);
    const mutated: HarnessRest = { ...it78.rest, rows: it78.rest.rows.map((x) => (isDraw(x) ? { ...x, amps: 0.1 } : x)) };
    const pts = appPoints(mutated, 65 / 60);
    expect(pts.some((p) => p.shutdown)).toBe(false);
    expect(pts.filter((p) => p.amps != null && Math.abs(p.amps) >= LOAD_A).map((p) => Number(p.t.toFixed(2)))).toEqual([6.62]);
    expect(cdrWorkings(pts, false).refusal).toBe('load-excluded');
    expect(cdrWorkings(pts, true).refusal).toBe('load-excluded');
    // And on the unmutated rest the draw is still the shutdown (it begins at 0 s) and the rows refuse for the wake.
    const orig = appPoints(it78.rest, 65 / 60);
    expect(orig.filter((p) => p.shutdown).every((p) => p.t < 1)).toBe(true);
    expect(orig.some((p) => p.shutdown)).toBe(true);
  });

  (HAS_B31_TRUTH ? it.skip : it)('baseline mode: the old panel truth ("Measured after 12 hours", ocvEstimates) reads 9.5-91.0 mV below V12 at 25 °C (n = 10)', () => {
    const s = row('measured12h', 'full');
    const e = finite(s.errsMv);
    expect(s.n).toBe(10);
    expect(e.every((x) => x < 0)).toBe(true);
    expect(Math.min(...e.map(Math.abs))).toBeCloseTo(9.5, 1);
    expect(Math.max(...e.map(Math.abs))).toBeCloseTo(91.0, 1);
    dump.measured12h = e;
  });

  (HAS_B31_TRUTH ? it : it.skip)('B3.1 (OCV-3, C20): the panel\'s truth rows equal the harness truth on every rest, raw (n = 12) and at 25 °C (n = 10)', () => {
    const raw = row('measured12h', 'full');
    const c25 = row('measured12h25', 'full');
    expect(raw.n).toBe(12);
    expect(c25.n).toBe(10);
    for (const e of [...finite(raw.errsMv), ...finite(c25.errsMv)]) expect(Math.abs(e)).toBeLessThan(1e-6);
    // Refused exactly where the harness truth is: #91 (load at 11.55 h) both; #95 and #102 at 25 °C only.
    const ans = (m: string) => TABLE.find((t) => t.method === m && t.k === 'full')!.preds.map((p, i) => (p == null ? items[i].idx : null)).filter((x) => x != null);
    expect(ans('measured12h')).toEqual([91]);
    expect(ans('measured12h25')).toEqual([91, 95, 102]);
    dump.measured12h = { raw: raw.errsMv, c25: c25.errsMv };
  });

  (HAS_B31_TRUTH ? it : it.skip)('B3.1 before/after: the old panel truth against the new, per rest, and every method\'s RMS against each (in-sample, for the PR table)', () => {
    // The old truth (mean of everything from 12 h, at 25 °C where measured) read LOW: like for like at 25 °C the
    // new truth is 9.5-91.0 mV higher on the 10 rests with a measured temperature; against the raw new truth the
    // change is 11.5-102.7 mV on the 12 rests with a truth. Every method therefore looks better against the new truth.
    const rows = items.map((it) => {
      const old = legacyPanelTruth(it.rest);
      return { idx: it.idx, old, newRaw: it.v12, new25: it.v25 };
    });
    const d25 = finite(rows.map((x) => (x.old != null && x.new25 != null ? (x.new25 - x.old) * 1000 : null)));
    const dRaw = finite(rows.map((x) => (x.old != null && x.newRaw != null ? (x.newRaw - x.old) * 1000 : null)));
    expect(d25.length).toBe(10);
    expect(Math.min(...d25)).toBeCloseTo(9.5, 1);
    expect(Math.max(...d25)).toBeCloseTo(91.0, 1);
    expect(dRaw.length).toBe(12);
    expect(Math.min(...dRaw)).toBeCloseTo(11.5, 1);
    expect(Math.max(...dRaw)).toBeCloseTo(102.7, 1);
    // Every 25 °C method, scored against the old truth and the new 25 °C truth (same rests).
    // (The CDR at 25 °C answers no rest on the app's points since B3.1 fix round 1, so it has no row here.)
    const methods = SCORED.filter((x) => x.space === '25c' && !x.method.startsWith('measured') && x.n > 0);
    const table = methods.map((m) => {
      const preds = TABLE.find((t) => t.method === m.method && t.k === m.k)!.preds;
      const eOld = finite(preds.map((p, i) => (p != null && items[i].v25 != null && rows[i].old != null ? (p - rows[i].old!) * 1000 : null)));
      return { cell: `${m.method}@${m.k}`, n: m.n, rmsOld: rms(eOld), rmsNew: m.rmsMv };
    });
    for (const t of table) {
      expect(t.rmsNew!).toBeLessThan(t.rmsOld!);
    }
    recordNote({
      id: 'ocv.truthBeforeAfter', algorithm: 'ocv',
      text: `B3.1 replaced the panel truth (mean of every reading from 12 h, at 25 °C) with the C20 quiet median at 12 h, raw and 25 °C. Per rest (old 25 °C mean -> new raw / new 25 °C, V): ${rows.map((x) => `#${x.idx} ${x.old?.toFixed(4) ?? '-'} -> ${x.newRaw?.toFixed(3) ?? 'refused'} / ${x.new25?.toFixed(4) ?? 'refused'}`).join('; ')}. `
        + `Change like for like at 25 °C: +${Math.min(...d25).toFixed(1)}..+${Math.max(...d25).toFixed(1)} mV (n = ${d25.length}). Method RMS against old -> new 25 °C truth (mV): ${table.map((t) => `${t.cell} ${t.rmsOld!.toFixed(1)} -> ${t.rmsNew!.toFixed(1)}`).join(', ')}.`,
    });
    dump.truthBeforeAfter = { rows, table };
  });
});

describe('B3.1: the comparison rows\' method errors hold the worst observed (in-sample regression pins: the bounds were set from these cells)', () => {
  const cdrErr = needValue<number>('src/domain/ocvQuality', 'CDR_METHOD_ERROR_V', 'cdr method error');
  const fitTable = needValue<Record<'power' | 'stretched' | 'exp', { lo: readonly number[]; hi: readonly number[] }>>('src/domain/ocvQuality', 'FIT_METHOD_ERROR_MV', 'fit method error');
  const fitHours = needValue<readonly number[]>('src/domain/ocvQuality', 'FIT_METHOD_ERROR_HOURS', 'fit method error');

  (cdrErr != null ? it : it.skip)('CDR rows: CDR_METHOD_ERROR_V = max over B2.1\'s points (+130.3 mV, #78 raw, a contaminated window) and the app\'s points (no answer), rounded up', () => {
    const legacy = [...finite(legacyRow('cdrRaw', '65m').errsMv), ...finite(legacyRow('cdr25', '65m').errsMv)];
    const app = [...finite(row('cdrRaw', '65m').errsMv), ...finite(row('cdr25', '65m').errsMv)];
    expect(legacy.length).toBe(3);
    expect(Math.max(...legacy)).toBeCloseTo(130.3, 1);
    // On the app's points the CDR rows answer nothing (the test above): no accepted answer has an observed error.
    expect(app.length).toBe(0);
    const worstMv = Math.max(...legacy, ...app);
    const m = metric('ocv.cdrMethodErrorMax', {
      algorithm: 'ocv', unit: 'mV (max, prediction - V12)', value: worstMv, n: legacy.length + app.length, direction: 'none', inSample: true,
      baselineKey: 'ocv.cdrMethodErrorMax', role: 'derivation', fixture: F733,
      note: `The CDR rows' worst error above the truth. On B2.1's points (no current) they answered 3 times (raw #78; 25 °C #50, #78), all high, and all from windows with a wake in them (#78 at 6.62 min in window 0, #50 at 30.4 min in window 1). On the app's points they answer none of the 13 (8 refused by the board's guard, 5 load-excluded). ocvQuality.CDR_METHOD_ERROR_V = ${(cdrErr! * 1000).toFixed(0)} mV is the larger worst, rounded up (the ratchet allows only a rise); the cap single-observation keeps the row Rough whatever the bound.`,
    });
    // The table is exactly the derivation it cites, so it cannot drift from the computation.
    expect(Math.round(cdrErr! * 1000)).toBe(Math.max(Math.ceil(Math.max(...legacy)), ...app.map((e) => Math.ceil(e))));
    expect(cdrErr! * 1000).toBeGreaterThanOrEqual(assertMetric(m)!);
    // One-sided: no CDR answer read below its truth.
    expect(Math.min(...legacy, ...app)).toBeGreaterThan(0);
  });

  (fitTable != null ? it : it.skip)('fits: FIT_METHOD_ERROR_MV = max(ceil 1.25 x the worst on the app\'s points, the same on B2.1\'s points), above (lo) and below (hi) the 25 °C truth, at every horizon', () => {
    const models = [['power', 'power25'], ['stretched', 'stretched25'], ['exp', 'exp25']] as const;
    let tightest = Infinity;
    let worstAll = 0;
    const cells: string[] = [];
    for (const [model, method] of models) {
      HORIZONS.forEach(({ k, h }, i) => {
        expect(Math.abs(fitHours![i] - h) < 1e-9).toBe(true);
        const e = finite(row(method, k).errsMv);
        const eL = finite(legacyRow(method, k).errsMv);
        expect([model, k, e.length, eL.length]).toEqual([model, k, 10, 10]);
        const need = (xs: number[], side: 1 | -1) => Math.ceil(1.25 * Math.max(0, ...xs.map((x) => side * x)));
        const above = Math.max(0, ...e);
        worstAll = Math.max(worstAll, above, ...eL);
        // Exactly the larger of the two derivations: the ratchet lets a cell only rise, so B2.1's value stays where it is larger.
        expect([model, k, 'lo', fitTable![model].lo[i]]).toEqual([model, k, 'lo', Math.max(need(e, 1), need(eL, 1))]);
        expect([model, k, 'hi', fitTable![model].hi[i]]).toEqual([model, k, 'hi', Math.max(need(e, -1), need(eL, -1))]);
        tightest = Math.min(tightest, fitTable![model].lo[i] - 1.25 * above);
        cells.push(`${model}@${k} ${Math.max(...e).toFixed(1)}/${Math.max(...eL).toFixed(1)}`);
      });
    }
    // Every app cell sits inside its bound (the in-sample claim the term makes).
    expect(tightest).toBeGreaterThanOrEqual(0);
    const m = metric('ocv.fitMethodErrorMax', {
      algorithm: 'ocv', unit: 'mV (max, fit - V12 at 25 °C)', value: worstAll, n: 10, direction: 'none', inSample: true,
      baselineKey: 'ocv.fitMethodErrorMax', role: 'derivation', fixture: F733,
      note: `The largest amount any fit read above the 25 °C 12-hour truth, over 3 models x 7 horizons on 10 rests, on the app's points and on B2.1's (worst app/B2.1 per cell, mV: ${cells.join(', ')}). ocvQuality.FIT_METHOD_ERROR_MV holds the larger of 1.25 x each cell's worst on either, rounded up (smallest headroom on the app's points ${tightest.toFixed(2)} mV). Every fit row is Rough or withheld (cap single-observation), asserted on these rests at every horizon below.`,
    });
    expect(assertMetric(m)).toBeCloseTo(205.5, 1);
  });

  type QRow = { tier: string; caps: string[]; terms: { id: string; lo: number; hi: number }[] };
  const qualifyRow = needValue<(e: ReturnType<typeof ocvEstimates>[number], dataMin: number, ctx: { voltsCalibrated?: boolean | null }) => QRow>(
    'src/domain/methods', 'qualifyOcvRow', 'row tiers');

  (fitTable != null && qualifyRow != null ? it : it.skip)('row tiers on the 13 rests at 65 min / 2 / 4 / 6 / 8 / 10 / 11 / 12 h, calibrated and not: every fit row Rough or withheld (cap single-observation); every 25 °C row with a value carries the OCV tempco term; the 25 °C truth is never Confirmed', () => {
    const H = [65 / 60, 2, 4, 6, 8, 10, 11, 12, 13];
    const FITS = ['power-25c', 'stretched-25c', 'exp-25c'];
    const tally: Record<string, Record<string, number>> = {};
    let fitRows = 0;
    let truth25 = 0;
    for (const it of items) {
      for (const h of H) {
        const pts = appPoints(it.rest, h);
        const dataMin = Math.max(...pts.map((p) => p.t));
        const est = ocvEstimates(pts);
        for (const cal of [false, true]) {
          for (const e of est) {
            const q = qualifyRow!(e, dataMin, { voltsCalibrated: cal });
            const key = `${e.id}${cal ? ' (calibrated)' : ''}`;
            (tally[key] ??= {})[q.tier] = ((tally[key] ??= {})[q.tier] ?? 0) + 1;
            if (FITS.includes(e.id)) {
              fitRows += 1;
              expect([it.idx, h, cal, e.id, ['rough', 'withheld'].includes(q.tier)]).toEqual([it.idx, h, cal, e.id, true]);
              expect([it.idx, h, e.id, q.caps.includes('single-observation')]).toEqual([it.idx, h, e.id, true]);
            }
            if (e.space === '25c' && e.volts != null) {
              expect([it.idx, h, e.id, q.terms.some((t) => t.id === 'ocv-tempco')]).toEqual([it.idx, h, e.id, true]);
            }
            if (e.id === 'measured-12h-25c' && e.volts != null) {
              truth25 += 1;
              expect([it.idx, cal, q.tier === 'confirmed']).toEqual([it.idx, cal, false]);
            }
          }
        }
      }
    }
    expect(fitRows).toBe(items.length * H.length * 2 * FITS.length);
    // The 25 °C truth answers on the 10 rests with a measured temperature, at 13 h of data, both ways.
    expect(truth25).toBe(20);
    recordNote({
      id: 'ocv.rowTiers', algorithm: 'ocv',
      text: `B3.1 fix round 1: OCV comparison-row tiers on 733a's 13 primary rests through the app's points at 65 min / 2 / 4 / 6 / 8 / 10 / 11 / 12 / 13 h of data, uncalibrated and calibrated (count per tier): ${Object.entries(tally).map(([k, v]) => `${k} ${Object.entries(v).map(([t, n]) => `${t} ${n}`).join(', ')}`).join('; ')}. Every fit row is Rough or withheld (cap single-observation), every 25 °C row with a value carries the OCV tempco term, and the 25 °C truth is never Confirmed.`,
    });
    dump.rowTiers = tally;
  }, 600000);

  (fitTable != null ? it : it.skip)('B3.1 fix, D44 disclosure: each fit cell on the app\'s points (loads and the 30 min after each left out) against B2.1\'s points (no current), paired RMS (in-sample)', () => {
    const models = [['power', 'power25'], ['stretched', 'stretched25'], ['exp', 'exp25']] as const;
    const cells: { cell: string; app: number; b21: number; diff: number; half: number; worse: boolean }[] = [];
    for (const [model, method] of models) {
      for (const { k } of HORIZONS) {
        const a = row(method, k).errsMv;
        const b = legacyRow(method, k).errsMv;
        const d = pairedDiff(a, b);
        expect([model, k, d.n]).toEqual([model, k, 10]);
        const half = d.ci ? (d.ci.hi - d.ci.lo) / 2 : Infinity;
        // D44 rule 2: worse by more than max(paired-CI half-width, 1 mV).
        const worse = d.diff! > Math.max(half, 1);
        cells.push({ cell: `${model}@${k}`, app: d.a!, b21: d.b!, diff: d.diff!, half, worse });
      }
    }
    // IN-SAMPLE REGRESSION PIN (a disclosure, not a claim): 65 min-4 h are no worse (power and stretched -0.7..-1.5 mV,
    // exp -0.3..-6.8 mV); from 6 h on every model reads worse, power +7.2/+6.4/+5.3/+2.4 mV at 6/8/10/11 h.
    expect(cells.filter((c) => c.worse).map((c) => c.cell)).toEqual(['power', 'stretched', 'exp'].flatMap((m) => ['6h', '8h', '10h', '11h'].map((k) => `${m}@${k}`)));
    expect(cells.find((c) => c.cell === 'power@6h')!.diff).toBeCloseTo(7.2, 1);
    expect(Math.max(...cells.map((c) => c.diff))).toBeCloseTo(7.2, 1);
    recordNote({
      id: 'ocv.fitLoadExclusionD44', algorithm: 'ocv',
      text: `B3.1 fix round 1 (D44 disclosure): every fit cell's RMS against the 25 °C truth on the app's points (restPointsFrom with the current: loads and the 30 minutes after each left out, the car's shutdown draw exempt) and on B2.1's points (no current), paired over the same 10 rests (mV, app / B2.1 / diff [CI half-width]): ${cells.map((c) => `${c.cell} ${c.app.toFixed(1)} / ${c.b21.toFixed(1)} / ${c.diff >= 0 ? '+' : ''}${c.diff.toFixed(1)} [${c.half.toFixed(1)}]`).join('; ')}. Worse than D44 rule 2 allows: ${cells.filter((c) => c.worse).map((c) => c.cell).join(', ') || 'none'}. The cause is the plan's own load-exclusion rule (B3.1: both screens leave out loads and the 30 minutes after each): the +5, +7 and +9.5 h wakes' recovery dips no longer pull the fits down, so they read higher. No guard was loosened; the method-error table holds the larger of the two derivations.`,
    });
    dump.fitLoadExclusion = cells;
  });

  (cdrErr != null && fitTable != null ? it.skip : it)('baseline mode: the B3.1 method-error constants are absent on this checkout (n/a)', () => {
    // The same ids as the branch metrics above; joined so each literal id appears once (harnessCore's uniqueness scan).
    for (const name of ['cdrMethodErrorMax', 'fitMethodErrorMax']) {
      const id = ['ocv', name].join('.');
      metricNA(id, { algorithm: 'ocv', unit: 'mV', direction: 'none', inSample: true, baselineKey: id, role: 'derivation', fixture: F733 });
    }
  });
});

describe('the plan\'s figures, reproduced on the legacy truth (audit only, not a score)', () => {
  /** analysis2/dataset rests.json horizons['12h'].v: the ±300 s median with no quiet-before rule (pre-C20). */
  const LEGACY_V12: Record<number, number> = {
    33: 12.552, 45: 12.569, 50: 12.637, 55: 12.557, 63: 12.592, 68: 12.587, 71: 12.565, 73: 12.688, 78: 12.618, 82: 12.61,
    91: 12.578, 95: 12.61, 102: 12.623,
  };
  it('EMA RMS 174 / 155 / 120 / 84 / 54 mV and constant 39 mV on 13 rests: the plan\'s pins came from this truth', () => {
    const want = [174, 155, 120, 84, 54];
    HORIZONS.slice(0, 5).forEach(({ h, k }, j) => {
      const e = items.map((it) => (horizonValue(it.rest, h, 'ema')! - LEGACY_V12[it.idx]) * 1000);
      expect([k, Math.abs(rms(e)! - want[j]) <= 1]).toEqual([k, true]);
    });
    const ti = items.map((it) => ({ t: it.stopS, truth: LEGACY_V12[it.idx] }));
    const c = constantV12(ti, 'loo').map((p, i) => (p! - ti[i].truth) * 1000);
    expect(Math.abs(rms(c)! - 39) <= 1).toBe(true);
    recordNote({
      id: 'ocv.legacyTruthRestatement', algorithm: 'ocv',
      text: 'The plan B2.1 OCV pins (EMA 174/155/120/84/54 mV, constant 39 mV, n = 13) reproduce to ±1 mV on analysis2\'s pre-C20 truth. On the binding C20 truth #91 is refused (load at 11.55 h), n = 12, and the EMA pins become 173.7/155.9/121.4/85.3/55.0 mV.',
    });
  });
});

describe('post-drive CDR refusals: the first quiet stretch after every engine stop (733a, all eras)', () => {
  /**
   * The verifier's rule (analysis/ocv-verify-b rests.py), on the app's own cut: the stretch starts after any
   * shutdown load that begins within 10 min of the stop and ends at the next load (|I| >= 0.5 A, merged within
   * 120 s) or the end of the rest; it needs 65 min. The board's verdict is boardVerdict on logWindows.
   */
  const first = restsOf(fx).filter((r) => r.engineStopS != null && r.endS - r.startS >= 3600).map((r) => {
    const t0 = r.startS;
    const loads: [number, number][] = [];
    for (const x of r.rows) {
      if (!isLoad(x.amps)) continue;
      const l = loads[loads.length - 1];
      if (l && x.epoch_s - l[1] <= 120) l[1] = x.epoch_s; else loads.push([x.epoch_s, x.epoch_s]);
    }
    let q0 = t0;
    for (const [a, b] of loads) if (a - t0 <= 600) q0 = Math.max(q0, b + 1);
    const next = Math.min(...loads.filter(([a]) => a > q0).map(([a]) => a), r.endS + 1);
    const w = next - q0 >= 3900 ? logWindows(r.rows.filter((x) => x.epoch_s < next), q0) : null;
    const verdict = w ? boardVerdict(...w.v) : null;
    const den = w ? w.v[0] - 2 * w.v[1] + w.v[2] : NaN;
    const formula = w && Math.abs(den) > 1e-12 ? (w.v[0] * w.v[2] - w.v[1] ** 2) / den : null;
    const t = v12Truth(r);
    return { idx: r.idx, primary: r.flags.primary, verdict, formula, v2: w ? w.v[2] : null, v12: t?.volts ?? null };
  }).filter((x) => x.verdict != null);

  it('39 stretches qualify; 37 are refused and 2 fitted (#31, #81); on the 9 primary rests with a truth the refused values sit 129.8-396.9 mV above V12', () => {
    const refused = first.filter((x) => x.verdict!.kind === 'refused');
    expect(first.length).toBe(39);
    expect(refused.length).toBe(37);
    expect(first.filter((x) => x.verdict!.kind !== 'refused').map((x) => x.idx)).toEqual([31, 81]);
    const vsTruth = refused.filter((x) => x.v12 != null && x.formula != null);
    // No scoring outside the primary set (plan B2.1 refusals): only primary rests are compared with the 12-hour truth.
    const prim = vsTruth.filter((x) => x.primary);
    const above12 = prim.map((x) => (x.formula! - x.v12!) * 1000);
    expect(prim.map((x) => x.idx)).toEqual([33, 45, 55, 63, 68, 71, 73, 78, 82]);
    expect(above12.every((d) => d > 0)).toBe(true);
    expect(Math.min(...above12)).toBeCloseTo(129.8, 1);
    expect(Math.max(...above12)).toBeCloseTo(396.9, 1);
    // Three more refused stretches (#1, #9, #21) have a 12-hour value but sit outside the primary set (clock not
    // reliable then): reported as a separate audit line, never in the pin.
    const outside = vsTruth.filter((x) => !x.primary);
    expect(outside.map((x) => x.idx)).toEqual([1, 9, 21]);
    recordNote({
      id: 'ocv.postDriveOutsidePrimary', algorithm: 'ocv',
      text: `Audit only, not scored: refused post-drive stretches on rests outside the primary set (clock not reliable) that still have a 12-hour value: ${outside.map((x) => `#${x.idx} ${((x.formula! - x.v12!) * 1000).toFixed(1)} mV`).join(', ')} above it.`,
    });
    // The formula lands above V2 (the wrong side of a falling curve) on 33 of the 37. The other 4 are refused as
    // 'not-slowing' (the second step is not enough smaller than the first), with the formula below V2.
    const aboveV2 = refused.filter((x) => x.formula != null && x.formula > x.v2!);
    expect(aboveV2.length).toBe(33);
    const rest4 = refused.filter((x) => !(x.formula != null && x.formula > x.v2!));
    expect(rest4.map((x) => x.idx)).toEqual([37, 69, 79, 80]);
    expect(rest4.map((x) => (x.verdict as { why?: string }).why)).toEqual(['not-slowing', 'not-slowing', 'not-slowing', 'not-slowing']);
    expect(rest4.every((x) => x.formula != null && x.formula < x.v2!)).toBe(true);
    const m = metric('ocv.postDriveRefused', {
      algorithm: 'ocv', unit: 'stretches refused', value: refused.length, n: first.length, direction: 'none', inSample: true,
      baselineKey: 'ocv.postDriveRefused', role: 'refusal', held: refused.length === 37, fixture: F733,
      note: `First quiet stretch after each engine stop, 733a all eras: ${refused.length} of ${first.length} refused by today's board rules; on the ${above12.length} primary rests with a 12-hour truth the refused formula values sit ${Math.min(...above12).toFixed(1)}-${Math.max(...above12).toFixed(1)} mV above V12 (the plan's 130-397 mV). The plan's "35 of 37" counted stretches with the verifier's own cut; this port counts on the app's rest cut and today's boardVerdict, which qualifies 39.`,
    });
    expect(assertMetric(m)).toBe(37);
    dump.firstStretches = first;
  });
});

describe('the board\'s TrueRested (12-hour) readings land late and read low', () => {
  it('6 readings, 20-62 mV below V12 of the rest they belong to (raw volts)', () => {
    const rests = restsOf(fx);
    const tr = boardOcvOf(fx.estimator).filter((b) => b.method === 2).sort((a, b) => a.epoch_s - b.epoch_s);
    expect(tr.length).toBe(6);
    const d = tr.map((b) => {
      const r = rests.find((x) => x.startS <= b.epoch_s && b.epoch_s <= x.endS)!;
      const t = v12Truth(r);
      return { idx: r.idx, hAfterStop: r.engineStopS != null ? (b.epoch_s - r.engineStopS) / 3600 : null, dMv: t ? (b.volts - t.volts) * 1000 : null };
    });
    dump.trueRested = d;
    const dm = finite(d.map((x) => x.dMv));
    expect(dm.length).toBe(6);
    expect(dm.every((x) => x < 0)).toBe(true);
    expect(Math.min(...dm.map(Math.abs))).toBeGreaterThanOrEqual(20);
    expect(Math.max(...dm.map(Math.abs))).toBeLessThanOrEqual(62.5);
    const late = finite(d.map((x) => x.hAfterStop));
    expect(Math.min(...late)).toBeGreaterThan(17);
    metric('ocv.boardTrueRestedVsV12', {
      algorithm: 'ocv', unit: 'mV (mean, reading - V12)', value: dm.reduce((s, x) => s + x, 0) / dm.length, n: dm.length,
      direction: 'closer-to-zero', inSample: true, baselineKey: 'ocv.boardTrueRestedVsV12', role: 'accuracy', fixture: F733,
      note: `Range ${Math.min(...dm).toFixed(1)}..${Math.max(...dm).toFixed(1)} mV; arrives ${Math.min(...late).toFixed(1)}-${Math.max(...late).toFixed(1)} h after the stop because every wake restarts the board's rest clock.`,
    });
  });
});

/* ------------------------------------------------------------ the 6-hour projection (harness port) */

/** The study's 6-hour EMA-slope projection, conditions 1-4 of its guard (study 4.3), plus condition 5 (domain). */
function projection(r: HarnessRest): { volts: number | null; formula: number | null; refusal: string | null; domainRefusal: string | null; slopeMvH: number | null; e6: number | null; tempC: number | null } {
  const none = (refusal: string) => ({ volts: null, formula: null, refusal, domainRefusal: null, slopeMvH: null, e6: null, tempC: null });
  if (r.engineStopS == null) return none('no-stop');
  if (!(r.stopGapS != null && r.stopGapS <= 30)) return none('stop-gap');
  const stop = r.engineStopS;
  const t6 = stop + 6 * 3600;
  if (r.endS < t6) return none('too-early');
  const upto = r.rows.filter((x) => x.epoch_s <= t6);
  for (let i = 1; i < upto.length; i++) if (upto[i].epoch_s - upto[i - 1].epoch_s > 300) return none('log-gap');
  if (upto.some((x) => Number.isFinite(x.amps) && Math.abs(x.amps) >= 1000)) return none('rail');
  const last = upto[upto.length - 1];
  if (isLoad(last.amps)) return none('wake-at-6h');
  const segs = ocvEma(r.rows.map((x) => ({ epochS: x.epoch_s, volts: x.volts, amps: x.amps })));
  const e6 = emaAt(segs, t6);
  const e5 = emaAt(segs, t6 - 3600);
  if (!e6 || !e5) return none('window-broken');
  if (e6.segment !== e5.segment) return none('window-broken');
  if (e6.segment.startS > t6 - 5400) return none('run-too-young');
  const slope = e6.volts - e5.volts;
  const formula = e6.volts + 6 * slope;
  const tempC = last.tempValidC;
  let domainRefusal: string | null = null;
  if (!(slope * 1000 >= -19 && slope * 1000 <= -11)) domainRefusal = 'slope-range';
  else if (!(e6.volts >= 12.64 && e6.volts <= 12.75)) domainRefusal = 'volts-range';
  else if (tempC == null) domainRefusal = 'temp-invalid';
  else if (!(tempC >= 32.5 && tempC <= 43.5)) domainRefusal = 'temp-range';
  return { volts: formula, formula, refusal: null, domainRefusal, slopeMvH: slope * 1000, e6: e6.volts, tempC };
}

describe('the 6-hour EMA-slope projection, prototype (harness port of study 4.2-4.3; not an app method yet)', () => {
  const pr = items.map((it) => ({ it, p: projection(it.rest) }));

  it('refuses 3 of 13: #33 and #95 for a broken slope window (the +5 h wake restarts the EMA), #91 for the 10-18 rail row at +2.8 h', () => {
    expect(pr.filter((x) => x.p.refusal != null).map((x) => [x.it.idx, x.p.refusal])).toEqual([[33, 'window-broken'], [91, 'rail'], [95, 'window-broken']]);
  });

  it('per-rest errors -8.8, -8.0, +1.7, +1.4, +1.6, +4.7, -11.0, -12.1, -16.3, -7.5 mV (each ± 0.2); RMS 8.7, bias -5.4 mV (n = 10)', () => {
    const ok = pr.filter((x) => x.p.refusal == null && x.it.v12 != null);
    expect(ok.map((x) => x.it.idx)).toEqual([45, 50, 55, 63, 68, 71, 73, 78, 82, 102]);
    const e = ok.map((x) => (x.p.volts! - x.it.v12!) * 1000);
    const want = [-8.8, -8.0, 1.7, 1.4, 1.6, 4.7, -11.0, -12.1, -16.3, -7.5];
    e.forEach((v, i) => expect([ok[i].it.idx, Math.abs(v - want[i]) <= 0.2]).toEqual([ok[i].it.idx, true]));
    const boot = bootstrap(e, rms);
    const m = metric('ocv.projectionRms', {
      algorithm: 'ocv', unit: 'mV RMS', value: rms(e), ci: boot.ci, n: e.length, direction: 'lower-is-better', inSample: true,
      baselineKey: 'ocv.projectionRms', role: 'accuracy', fixture: F733,
      note: `V12_hat = EMA(6 h) + 6 h x [EMA(6 h) - EMA(5 h)], guard conditions 1-4. Bias ${bias(e)!.toFixed(1)} mV, worst ${worst(e)!.toFixed(1)} mV, ${pts(rms(e))!.toFixed(2)} points. Nothing is fitted, but the guard was written on these rests: an in-sample pin (provenance projection-method-error cites 8.7 mV).`,
    });
    expect(assertMetric(m)).toBeCloseTo(8.7, 1);
    expect(bias(e)!).toBeCloseTo(-5.4, 1);
    dump.projection = { e, ci: boot.ci };
  });

  // B2.1's request (B3.1 review note): the app's projection reproduces this prototype's per-rest values. The app's
  // steps 1-5 are the prototype's conditions 1-4 (the EMA causal on rows <= 6 h), so its formula equals the
  // prototype's on every rest the prototype answers. Absent on main 5fb267f (baseline mode): skipped there.
  type ProjRow = { epoch_s: number; volts: number; amps: number; temp_c: number | null };
  const projInputsFn = need<(r: { startS: number; engineOff: boolean; stopGapS?: number | null; rows: ProjRow[] }) => { formulaVolts: number | null; refusal: string | null }>(
    'src/domain/ocvProjection', 'projectionInputs', 'the app projection');
  (projInputsFn != null ? it : it.skip)('the app\'s projectionInputs gives the prototype\'s formula value on every rest the prototype answers (to 1e-9 V; in-sample)', () => {
    const both = pr.filter((x) => x.p.refusal == null).map((x) => {
      const r = x.it.rest;
      const a = projInputsFn!({
        startS: r.startS, engineOff: r.engineStopS != null, stopGapS: r.stopGapS,
        rows: r.rows.map((y) => ({ epoch_s: y.epoch_s, volts: y.volts, amps: y.amps, temp_c: y.tempValidC })),
      });
      return { idx: x.it.idx, proto: x.p.formula!, app: a.formulaVolts, refusal: a.refusal };
    });
    expect(both.map((b) => b.idx)).toEqual([45, 50, 55, 63, 68, 71, 73, 78, 82, 102]);
    for (const b of both) expect([b.idx, b.app != null && Math.abs(b.app - b.proto) < 1e-9]).toEqual([b.idx, true]);
    // The app refuses #102 at step 7 (its frozen temperature), still with the same formula value (shown, never used).
    expect(both.filter((b) => b.refusal != null).map((b) => [b.idx, b.refusal])).toEqual([[102, 'temp-invalid']]);
  });

  it('the full guard (condition 5, the validated domain) also refuses #102 for its frozen temperature: n = 9, RMS 8.8 mV', () => {
    const ok = pr.filter((x) => x.p.refusal == null && x.p.domainRefusal == null && x.it.v12 != null);
    expect(pr.filter((x) => x.p.domainRefusal != null).map((x) => [x.it.idx, x.p.domainRefusal])).toEqual([[102, 'temp-invalid']]);
    const e = ok.map((x) => (x.p.volts! - x.it.v12!) * 1000);
    expect(e.length).toBe(9);
    expect(rms(e)!).toBeCloseTo(8.8, 1);
    expect(bias(e)!).toBeCloseTo(-5.2, 1);
  });
});

/* ------------------------------------------------------------ refusals and self-tests */

describe('refusals', () => {
  it('no 7402 accuracy: the Falcon\'s clock is unreliable, so it has no primary rest and no truth', () => {
    const r2 = restsOf(f2);
    const truths = r2.map((r) => v12Truth(r)).filter((t) => t != null);
    const held = !clockReliable(f2) && r2.every((r) => !r.flags.primary) && truths.length === 0;
    const m = metric('ocv.falconAccuracyRefused', {
      algorithm: 'ocv', unit: 'truths scored', value: truths.length, n: r2.length, direction: 'none', inSample: true,
      baselineKey: 'ocv.falconAccuracyRefused', role: 'refusal', held, fixture: F7402,
      note: '7402 is CLOCK_UNRELIABLE (its sample times disagree with its own board readings by -100..+168 mV): refusal and qualitative checks only.',
    });
    expect(m.held).toBe(true);
    expect(assertMetric(m)).toBe(0);
  });

  it('truth cannot leak into a guard: +5 mV on every row of every 12-hour truth window moves each truth by exactly 5 mV and changes no verdict', () => {
    const w = truthWindow();
    const bumped: Item[] = items.map((it) => {
      const T = it.stopS + w.targetS;
      const rows = it.rest.rows.map((x) => (Math.abs(x.epoch_s - T) <= w.halfS ? { ...x, volts: x.volts + 0.005 } : x));
      const rest = { ...it.rest, rows };
      const t = v12Truth(rest);
      return { ...it, rest, truth: t, v12: t?.volts ?? null, v25: t?.volts25 ?? null };
    });
    bumped.forEach((b, i) => {
      if (items[i].v12 == null) expect(b.v12).toBeNull();
      else expect([b.idx, Math.abs(b.v12! - items[i].v12! - 0.005) < 1e-9]).toEqual([b.idx, true]);
    });
    const verdicts = (list: Item[]) => list.map((it) => {
      const p = restPoints(it.rest, 65 / 60);
      return [cdrWorkings(p, false).refusal, cdrWorkings(p, true).refusal, projection(it.rest).refusal, projection(it.rest).domainRefusal];
    });
    expect(verdicts(bumped)).toEqual(verdicts(items));
    // Every method still answers exactly the rests it answered before. (The curve fits are left out here only for
    // time: since FIT_HORIZONS = HORIZONS they read rows up to 11 h after the stop, 55 min before the 12 h ± 5 min
    // truth window, so the bump cannot reach them.)
    const cheap = (t: MethodRow) => !t.fitted && !['power25', 'stretched25', 'exp25'].includes(t.method);
    const before = TABLE.filter(cheap).map((t) => t.preds.map((p) => p != null));
    const after = methodTable(bumped, { fits: false }).filter(cheap).map((t) => t.preds.map((p) => p != null));
    expect(after.length).toBe(before.length);
    expect(after).toEqual(before);
  });

  it('determinism: the whole method table, scored twice, is byte-identical', () => {
    const again = score(items, methodTable(items));
    expect(stableStringify(again)).toBe(stableStringify(SCORED));
  });
});

/* ------------------------------------------------------------ universality */

describe('universality: the Falcon checked qualitatively against the settling bound (733a-derived)', () => {
  const settlingBoundV = need<(h: number) => number>('src/domain/bands', 'settlingBoundV', 'ocv falcon');

  (settlingBoundV ? it : it.skip)('every Falcon slide EMA(h) - V(12 h) lies inside the settling bound at every horizon (2 rests reach 12 h)', () => {
    const r2 = restsOf(f2).filter((r) => r.engineStopS != null && r.endS >= r.engineStopS + 12 * 3600);
    expect(r2.map((r) => r.idx)).toEqual([7, 12]);
    const slides: { idx: number; k: string; mv: number; boundMv: number }[] = [];
    for (const r of r2) {
      // Qualitative only: the 12-hour value is the causal raw median, read without the truth's dq refusal (CLOCK_UNRELIABLE).
      const v12 = horizonValue(r, 12, 'raw')!;
      for (const { h, k } of HORIZONS) {
        const e = horizonValue(r, h, 'ema');
        if (e != null) slides.push({ idx: r.idx, k, mv: (e - v12) * 1000, boundMv: settlingBoundV!(h) * 1000 });
      }
    }
    const inside = slides.filter((s) => s.mv <= s.boundMv);
    dump.falconSlides = slides;
    const m = metric('ocv.falconSettlingCoverage', {
      algorithm: 'ocv', unit: 'fraction inside', value: inside.length / slides.length, n: slides.length, direction: 'higher-is-better',
      // B5.3 (B2.1's own wording, the B2.4 review): QUALITATIVE, not evidence - 7402's horizon times are uncertain.
      // baseline.json still holds the old label 'evidence (cross-board)' until Chris accepts a re-record.
      inSample: false, evidence: 'qualitative', baselineKey: 'ocv.falconSettlingCoverage', role: 'coverage', fixture: F7402,
      threshold: { op: '>=', value: 1 },
      note: `Qualitative only: 7402's horizon times are uncertain (CLOCK_UNRELIABLE), so this is not an accuracy figure. Slides ${Math.min(...slides.map((s) => s.mv)).toFixed(1)}..${Math.max(...slides.map((s) => s.mv)).toFixed(1)} mV over 2 rests (Wilson lower ${wilsonLower(inside.length, slides.length)!.toFixed(3)}). Only 733a supports the bound itself.`,
    });
    expect(assertMetric(m)).toBe(1);
    expect(Math.max(...slides.map((s) => s.mv))).toBeLessThan(80);
  });

  (settlingBoundV ? it.skip : it)('baseline mode: settlingBoundV is absent on this checkout (n/a)', () => {
    // The same id as the branch metric above; held in a variable so the literal id appears once (harnessCore's uniqueness scan).
    const id = ['ocv', 'falconSettlingCoverage'].join('.');
    metricNA(id, {
      algorithm: 'ocv', unit: 'fraction inside', direction: 'higher-is-better', inSample: false, evidence: 'qualitative',
      baselineKey: id, role: 'coverage', fixture: F7402,
    });
  });
});

afterAll(() => {
  if (DUMP) fs.writeFileSync(DUMP, JSON.stringify(dump, null, 1));
});
