/**
 * The backtest harness itself (plan B1.2): the metric library on hand-computed arrays, the truths
 * (amendment C20), the rests and replays against the independently built Python dataset, the registry's
 * labelling rules, and the exclusions table against plan 4.2.
 *
 * Labels: every real-data number pinned here is an IN-SAMPLE REGRESSION PIN - it reproduces an
 * independent computation (the analysis2 Python dataset, or the plan's own replay) so the harness cannot
 * silently drift from it. None is an accuracy claim.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ABSENT_TEXT, REPO_ROOT, baselineMode, entry, exported, need, tryModule } from '../../test-support/backtest/adapters';
import {
  constantModel, constantV12, lastTruth, offsetBaseline, runningMeanOfEarlierTruths, type HorizonItem,
} from '../../test-support/backtest/baselines';
import {
  ALGORITHMS, ALGORITHM_PURPOSES, BIT_KINDS, FAULT_PURPOSES, exclusionsTable, excludedFor, purposeMask, recordExclusionsTable,
  treatmentOf, type FaultKind,
} from '../../test-support/backtest/exclusions';
import { loadFixture } from '../../test-support/backtest/load';
import {
  BOOTSTRAP_DRAWS, bias, bootstrap, clusterBootstrap, coverage, finite, loo, mae, mean, median, normalQuantile, pairedDiff,
  pearson, percentileCi, rms, summarize, timeOrdered, utcDay, wilsonLower, worst,
} from '../../test-support/backtest/metrics';
import { DEFAULT_SEED, mulberry32 } from '../../test-support/backtest/prng';
import {
  METRIC_ID, assertMetric, assertable, labelOf, metric, metricNA, registeredMetrics, resetRegistry,
} from '../../test-support/backtest/registry';
import { RESULTS_FILE, appendRecord, reportDir, stableStringify } from '../../test-support/backtest/report';
import {
  boardJumps, counterBlindSpans, counterSteps, crankTime, headlineEntries, replayAt, replayChargeHourly, replayCounter, replaySohAtEachCrank,
  PHONE_LOG_RETAIN_S, capacityFactorFirmware, firmwareTempBand,
} from '../../test-support/backtest/replay';
import { clockReliable, harnessRows, primaryRestsReaching, restsOf, type HarnessRest } from '../../test-support/backtest/rests';
import {
  TRUTH_FALLBACK_FOR_BASELINE, horizonValue, socTruth, socTruthDetail, truthWindow, v12Truth, v12TruthDetail,
  type TruthRest, type TruthRow,
} from '../../test-support/backtest/truth';
import { DQ_BITS } from '../../test-support/backtest/types';
import { MAX_OCV_SEED_AGE_S, displaySoh } from '../../src/domain/estimation';
import { Chemistry } from '../../src/device/contract';

const F733 = '441d644f733a_20260929_20261020';
const F7402 = '441d644f7402_20260925_20261002';

/* ================================================================ metrics */

describe('metrics: hand-computed arrays', () => {
  it('rms, bias, mae, worst, median drop non-finite values', () => {
    expect(rms([3, -4])).toBeCloseTo(Math.sqrt(12.5), 12);
    expect(rms([3, null, -4, NaN, undefined])).toBeCloseTo(Math.sqrt(12.5), 12);
    expect(bias([1, 2, 3, -6])).toBe(0);
    expect(mae([1, -2, 3])).toBe(2);
    expect(worst([1, -5, 4, 5])).toBe(-5);
    expect(worst([])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeNull();
    expect(mean([])).toBeNull();
    expect(finite([1, null, NaN, Infinity, 2])).toEqual([1, 2]);
  });

  it('n < 3 is insufficient', () => {
    expect(summarize([1, 2])).toEqual({ n: 2, rms: Math.sqrt(2.5), bias: 1.5, worst: 2, status: 'insufficient' });
    expect(summarize([1, 2, -3]).status).toBe('ok');
  });

  it('wilsonLower(9, 10) is 0.596 (plan B1.2 acceptance)', () => {
    expect(wilsonLower(9, 10)).toBeCloseTo(0.596, 3);
    expect(wilsonLower(9, 10)).toBeCloseTo(0.5958499729, 9);
    expect(wilsonLower(10, 10)).toBeCloseTo(0.7224672, 6);
    expect(wilsonLower(0, 10)).toBe(0);
    expect(wilsonLower(0, 0)).toBeNull();
    expect(wilsonLower(11, 10)).toBeNull();
    expect(normalQuantile(0.975)).toBeCloseTo(1.959963985, 8);
    expect(normalQuantile(0.5)).toBeCloseTo(0, 12);
    expect(normalQuantile(0.001)).toBeCloseTo(-3.090232306, 6);
  });

  it('coverage counts inclusive bands and skips incomplete items', () => {
    const c = coverage([
      { lo: 1, hi: 2, truth: 1 }, { lo: 1, hi: 2, truth: 2 }, { lo: 1, hi: 2, truth: 2.01 }, { lo: null, hi: 2, truth: 1.5 },
    ]);
    expect(c).toEqual({ k: 2, n: 3, frac: 2 / 3, wilsonLower: wilsonLower(2, 3) });
  });

  it('the percentile interval takes draw 50 and draw 1949 of 2,000', () => {
    const draws = Array.from({ length: BOOTSTRAP_DRAWS }, (_, i) => i);
    expect(percentileCi(draws)).toEqual({ lo: 50, hi: 1949 });
    expect(percentileCi([])).toBeNull();
  });

  it('mulberry32 is the reference generator and is byte-deterministic', () => {
    // mulberry32(1)'s published first outputs.
    const r1 = mulberry32(1);
    expect([r1(), r1(), r1()]).toEqual([0.6270739405881613, 0.002735721180215478, 0.5274470399599522]);
    const r = mulberry32(DEFAULT_SEED);
    expect([r(), r(), r()]).toEqual([0.264247833751142, 0.23858783044852316, 0.8627477055415511]);
  });

  it('the seeded bootstrap is byte-deterministic (pinned literals)', () => {
    const xs = [1, -2, 3, -4, 5, 0.5, -1.5];
    const a = bootstrap(xs, rms);
    expect(JSON.stringify(a)).toBe(JSON.stringify(bootstrap(xs, rms)));
    expect(a).toEqual({ point: 2.866057521105554, ci: { lo: 1.6035674514745464, hi: 3.8591264740685998 }, n: 7, draws: 2000, seed: 20261020 });
    expect(bootstrap(xs, mean).ci).toEqual({ lo: -1.7142857142857142, hi: 2.2857142857142856 });
    expect(bootstrap([1, 2], rms).ci).toBeNull();
    expect(bootstrap(xs, rms, { seed: 7 }).ci).not.toEqual(a.ci);
  });

  it('pairedDiff resamples pairs jointly and drops incomplete pairs', () => {
    const p = pairedDiff([1, 2, 3, 4, 5], [0.5, 2.5, 2, 3, 6]);
    expect(p).toEqual({
      n: 5, a: 3.3166247903554, b: 3.331666249791536, diff: -0.015041459436136329,
      ci: { lo: -0.6819249625842465, hi: 0.9024560370563424 }, stat: 'rms', draws: 2000, seed: 20261020,
    });
    const q = pairedDiff([1, null, 3, 5], [0, 2, NaN, 4], { stat: 'mean' });
    expect([q.n, q.a, q.b, q.diff]).toEqual([2, 3, 2, 1]);
    expect(() => pairedDiff([1], [1, 2])).toThrow(RangeError);
  });

  it('loo and timeOrdered hold items out correctly', () => {
    const items = [{ t: 1, truth: 1 }, { t: 2, truth: 2 }, { t: 3, truth: 3 }, { t: 4, truth: 6 }];
    expect(loo(items, constantModel)).toEqual([11 / 3, 10 / 3, 3, 2]);
    expect(timeOrdered(items, constantModel)).toEqual([null, null, null, 2]);
    expect(timeOrdered(items, constantModel, 1)).toEqual([null, 1, 1.5, 2]);
    expect(() => timeOrdered([{ t: 2, truth: 1 }, { t: 1, truth: 1 }], constantModel, 1, (x) => x.t)).toThrow(RangeError);
  });

  it('clusterBootstrap resamples whole days and needs 3 clusters', () => {
    const xs = [{ d: 'a', e: 1 }, { d: 'a', e: 2 }, { d: 'b', e: -1 }, { d: 'c', e: 3 }, { d: 'd', e: 0 }];
    const c = clusterBootstrap(xs, (x) => x.d, (s) => mean(s.map((x) => x.e)));
    expect(c).toEqual({ point: 1, ci: { lo: -0.5, hi: 2.25 }, n: 5, draws: 2000, seed: 20261020, clusters: 4 });
    expect(clusterBootstrap(xs.slice(0, 3), (x) => x.d, (s) => mean(s.map((x) => x.e))).ci).toBeNull();
    expect(utcDay(1792022098)).toBe('2026-10-14');
    expect(utcDay(1792022098 + 400)).toBe('2026-10-15');
  });

  it('pearson', () => {
    expect(pearson([1, 2, 3], [2, 4, 6])).toBeCloseTo(1, 12);
    expect(pearson([1, 2, 3], [3, 2, 1])).toBeCloseTo(-1, 12);
    expect(pearson([1, 2], [1, 2])).toBeNull();
    expect(pearson([1, 1, 1], [1, 2, 3])).toBeNull();
  });
});

describe('baselines are causal', () => {
  const items = [{ t: 1, truth: 10 }, { t: 2, truth: 20 }, { t: 3, truth: null }, { t: 4, truth: 40 }];
  it('running mean and last value see only earlier truths', () => {
    expect(runningMeanOfEarlierTruths(items)).toEqual([null, 10, 15, 15]);
    expect(lastTruth(items)).toEqual([null, 10, 20, 20]);
    expect(constantV12(items)).toEqual([null, 10, 15, 15]);
    expect(constantV12(items, 'loo')).toEqual([30, 25, 70 / 3, 15]);
    expect(() => runningMeanOfEarlierTruths([{ t: 2, truth: 1 }, { t: 1, truth: 1 }])).toThrow(RangeError);
  });

  it('the offset baseline subtracts the mean training slide', () => {
    const h: HorizonItem[] = [{ t: 1, truth: 12.5, vh: 12.7 }, { t: 2, truth: 12.6, vh: 12.9 }, { t: 3, truth: 12.4, vh: null }, { t: 4, truth: 12.55, vh: 12.8 }];
    const m = offsetBaseline(4 * 3600);
    expect(m.horizonS).toBe(14400);
    const p = loo(h, m);
    expect(p[0]).toBeCloseTo(12.7 - (0.3 + 0.25) / 2, 12);
    expect(p[2]).toBeNull();
    expect(timeOrdered(h, m, 1)[1]).toBeCloseTo(12.9 - 0.2, 12);
  });
});

/* ================================================================ registry and report */

describe('registry: every metric is labelled, unique and never asserted on noise', () => {
  // These are the registry's own probes, not results: keep them out of a report run.
  const savedDir = process.env.BACKTEST_REPORT_DIR;
  beforeAll(() => { delete process.env.BACKTEST_REPORT_DIR; });
  beforeEach(() => resetRegistry());
  afterAll(() => {
    resetRegistry();
    if (savedDir != null) process.env.BACKTEST_REPORT_DIR = savedDir;
  });
  const base = { algorithm: 'harness', unit: 'mV', direction: 'lower-is-better' as const, baselineKey: 'k' };

  it('labels in-sample pins and evidence', () => {
    expect(labelOf({ inSample: true })).toBe('regression pin (in-sample)');
    expect(labelOf({ inSample: false, evidence: 'loo' })).toBe('evidence (loo)');
    expect(labelOf({ inSample: false, evidence: 'time-ordered' })).toBe('evidence (time-ordered)');
    expect(labelOf({ inSample: false, evidence: 'cross-board' })).toBe('evidence (cross-board)');
    expect(labelOf({ inSample: false, evidence: 'synthetic' })).toBe('synthetic, model-conditional');
    // B5.3: a qualitative cross-board check says it is not evidence.
    expect(labelOf({ inSample: false, evidence: 'qualitative' })).toBe('qualitative check (cross-board, not evidence)');
    expect(labelOf({ inSample: false, evidence: 'qualitative' })).not.toMatch(/^evidence/);
  });

  it('refuses an unlabelled out-of-sample metric, a mixed label, a bad id and a duplicate', () => {
    expect(() => metric('harness.a', { ...base, value: 1, n: 5, inSample: false })).toThrow(/must say which evidence/);
    expect(() => metric('harness.b', { ...base, value: 1, n: 5, inSample: true, evidence: 'loo' })).toThrow(/cannot also claim/);
    expect(() => metric('Harness.c', { ...base, value: 1, n: 5, inSample: true })).toThrow(/does not match/);
    expect(() => metric('harness', { ...base, value: 1, n: 5, inSample: true })).toThrow(/does not match/);
    expect(() => metric('harness.d', { ...base, value: NaN, n: 5, inSample: true })).toThrow(/finite/);
    expect(() => metric('harness.r', { ...base, value: 0, n: 5, inSample: true, role: 'refusal' })).toThrow(/held/);
    metric('harness.e', { ...base, value: 1, n: 5, inSample: true });
    expect(() => metric('harness.e', { ...base, value: 1, n: 5, inSample: true })).toThrow(/twice/);
    expect(METRIC_ID.test('ocv.settlingKnotCoverage')).toBe(true);
    expect(METRIC_ID.test('soc.published.rms65m')).toBe(true);
  });

  it('n < 3 is insufficient and cannot be asserted; thresholds pass only on ok metrics', () => {
    const few = metric('harness.few', { ...base, value: 2, n: 2, inSample: true, threshold: { op: '<=', value: 5 } });
    expect([few.status, few.pass, assertable(few)]).toEqual(['insufficient', null, false]);
    expect(() => assertMetric(few)).toThrow(/insufficient/);
    const ok = metric('harness.ok', { ...base, value: 6, n: 3, inSample: false, evidence: 'loo', threshold: { op: '<=', value: 5 } });
    expect([ok.status, ok.pass, ok.label, assertMetric(ok)]).toEqual(['ok', false, 'evidence (loo)', 6]);
    const na = metricNA('harness.na', { ...base, inSample: true });
    expect([na.status, na.value, na.reason, assertable(na)]).toEqual(['n/a', null, ABSENT_TEXT, false]);
    expect(registeredMetrics().map((m) => m.id)).toEqual(['harness.few', 'harness.ok', 'harness.na']);
  });

  it('a refusal pin whose entry point is absent is n/a, with no held claim (C21)', () => {
    const na = metricNA('harness.refusalNa', { ...base, inSample: true, role: 'refusal' });
    expect([na.status, na.held, na.role, assertable(na)]).toEqual(['n/a', undefined, 'refusal', false]);
    const naFalse = metricNA('harness.refusalNaF', { ...base, inSample: true, role: 'refusal', held: false });
    expect(naFalse.status).toBe('n/a');
    // An absent pin has not held: it cannot say so.
    expect(() => metricNA('harness.refusalNaT', { ...base, inSample: true, role: 'refusal', held: true })).toThrow(/cannot claim a refusal held/);
    // A present refusal pin still has to say whether it held.
    expect(() => metric('harness.refusalOk', { ...base, value: 1, n: 5, inSample: true, role: 'refusal' })).toThrow(/held/);
  });
});

describe('report: JSONL only when BACKTEST_REPORT_DIR is set', () => {
  const saved = process.env.BACKTEST_REPORT_DIR;
  afterEach(() => { if (saved == null) delete process.env.BACKTEST_REPORT_DIR; else process.env.BACKTEST_REPORT_DIR = saved; });

  it('writes nothing without the variable', () => {
    delete process.env.BACKTEST_REPORT_DIR;
    expect(reportDir()).toBeNull();
    expect(appendRecord('note', { id: 'harness.x', algorithm: 'harness', text: 'x' })).toBe(false);
  });

  it('appends stable, key-sorted lines with the variable', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-report-'));
    process.env.BACKTEST_REPORT_DIR = dir;
    expect(appendRecord('note', { text: 't', id: 'harness.n', algorithm: 'harness', x: NaN, z: { b: 1, a: 2 } })).toBe(true);
    expect(fs.readFileSync(path.join(dir, RESULTS_FILE), 'utf8'))
      .toBe('{"algorithm":"harness","id":"harness.n","text":"t","type":"note","x":null,"z":{"a":2,"b":1}}\n');
    expect(stableStringify({ b: [Infinity, { d: 1, c: undefined }], a: 1 })).toBe('{"a":1,"b":[null,{"d":1}]}');
  });
});

/* ================================================================ adapters */

describe('adapters: feature detection, absent only in baseline mode', () => {
  const saved = process.env.BACKTEST_BASELINE_MODE;
  afterEach(() => { if (saved == null) delete process.env.BACKTEST_BASELINE_MODE; else process.env.BACKTEST_BASELINE_MODE = saved; });

  it('finds present entry points and reports absent ones', () => {
    expect(REPO_ROOT).toBe(path.resolve(__dirname, '..', '..'));
    expect(typeof entry('src/domain/restReadings', 'buildRests')).toBe('function');
    expect(entry('src/domain/restReadings', 'noSuchFunction')).toBeNull();
    expect(tryModule('src/domain/noSuchModuleForTheHarness')).toBeNull();
    expect(exported<number>('src/domain/ocvFit', 'OCV_TARGET_MINUTES')).toBe(720);
  });

  it('need() throws outside baseline mode and returns null in it (C21)', () => {
    delete process.env.BACKTEST_BASELINE_MODE;
    expect(baselineMode()).toBe(false);
    expect(() => need('src/domain/noSuchModuleForTheHarness', 'f', 'test')).toThrow(/fails the gate/);
    process.env.BACKTEST_BASELINE_MODE = '1';
    expect(baselineMode()).toBe(true);
    expect(need('src/domain/noSuchModuleForTheHarness', 'f')).toBeNull();
  });

  it('a module that throws while loading is not "absent"', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bb-adapter-')), 'throwing.js');
    fs.writeFileSync(file, 'throw new Error("boom while loading");\n');
    const rel = path.relative(REPO_ROOT, file.replace(/\.js$/, ''));
    expect(() => tryModule(rel)).toThrow(/boom while loading/);
  });
});

/* ================================================================ truth (C20) */

const STOP = 1_800_000_000;

/** A synthetic rest: one row a minute from the stop, a slow slide, optional loads and faults. */
function synthRest(o: {
  stop?: number | null; gap?: number | null; endMin?: number; everyS?: number; endedByEngine?: boolean;
  loadAtMin?: number[]; dq?: { atMin: number; bits: number }[]; tempNullAtMin?: number[];
} = {}): TruthRest {
  const stop = o.stop === undefined ? STOP : o.stop;
  const t0 = stop ?? STOP;
  const every = o.everyS ?? 60;
  const rows: TruthRow[] = [];
  for (let s = 0; s <= (o.endMin ?? 780) * 60; s += every) {
    const min = s / 60;
    rows.push({
      epoch_s: t0 + s,
      volts: 12.7 - 0.0001 * min,
      amps: (o.loadAtMin ?? []).includes(min) ? -1.0 : 0.0,
      tempValidC: (o.tempNullAtMin ?? []).includes(min) ? null : 20,
      dq: (o.dq ?? []).filter((d) => d.atMin === min).reduce((m, d) => m | d.bits, 0),
    });
  }
  return { engineStopS: stop, stopGapS: o.gap === undefined ? 10 : o.gap, endedByEngine: o.endedByEngine ?? true, rows };
}

/** The app's measured12h (B3.1), normalised; null when this checkout has none. */
const appMeasured12h = entry<(rest: unknown[], corrected: boolean) => unknown>('src/domain/ocvFit', 'measured12h');
function appTruth(r: TruthRest): number | null {
  const pts = r.rows.map((x) => ({
    t: (x.epoch_s - r.engineStopS!) / 60, volts: x.volts, tempC: x.tempValidC,
    amps: Number.isFinite(x.amps) ? x.amps : null, tempValid: x.tempValidC != null,
  }));
  const v = appMeasured12h!(pts, false) as unknown;
  if (v == null || typeof v === 'number') return (v as number | null) ?? null;
  const o = v as { volts?: number | null };
  return o.volts ?? null;
}

describe('truth: one 12-hour definition, shared with the app (C20)', () => {
  const ocvFitHasC20 = exported('src/domain/ocvFit', 'OCV_TRUTH_QUIET_BEFORE_MIN') !== undefined;
  const branch = !ocvFitHasC20 && baselineMode() ? it.skip : it;

  branch('the window comes from ocvFit, and the baseline-mode fallback equals it exactly', () => {
    expect({
      halfWindowMin: exported('src/domain/ocvFit', 'OCV_TRUTH_HALF_WINDOW_MIN'),
      quietBeforeMin: exported('src/domain/ocvFit', 'OCV_TRUTH_QUIET_BEFORE_MIN'),
      minRows: exported('src/domain/ocvFit', 'OCV_TRUTH_MIN_ROWS'),
    }).toEqual(TRUTH_FALLBACK_FOR_BASELINE);
    expect(truthWindow()).toEqual({ targetS: 43200, halfS: 300, quietBeforeS: 1800, minRows: 3 });
  });

  it('the median of the quiet rows within 5 min of stop + 12 h', () => {
    const d = v12TruthDetail(synthRest());
    expect(d.refusal).toBeNull();
    expect(d.truth!.volts).toBeCloseTo(12.7 - 0.072, 12);
    expect(d.truth!.n).toBe(11);
    expect(d.truth!.atS).toBe(STOP + 43200);
    expect(d.truth!.tempValid).toBe(true);
    expect(d.truth!.volts25).toBeCloseTo(12.628 - 0.0013 * (20 - 25), 9);
  });

  it('a load at 11 h 40 min refuses the truth (C20); the boundary is exactly T - 35 min', () => {
    expect(v12TruthDetail(synthRest({ loadAtMin: [700] })).refusal).toBe('load-near-12h');
    expect(v12TruthDetail(synthRest({ loadAtMin: [685] })).refusal).toBe('load-near-12h');
    expect(v12TruthDetail(synthRest({ loadAtMin: [684] })).refusal).toBeNull();
    expect(v12TruthDetail(synthRest({ loadAtMin: [725] })).refusal).toBe('load-near-12h');
    expect(v12TruthDetail(synthRest({ loadAtMin: [726] })).refusal).toBeNull();
  });

  it('refuses an unknown or uncertain stop, a rest that ends in the window, excluded rows and thin windows', () => {
    expect(v12TruthDetail(synthRest({ stop: null })).refusal).toBe('stop-unknown');
    expect(v12TruthDetail(synthRest({ gap: 31 })).refusal).toBe('stop-uncertain');
    expect(v12TruthDetail(synthRest({ gap: null })).refusal).toBe('stop-uncertain');
    expect(v12TruthDetail(synthRest({ gap: 30 })).refusal).toBeNull();
    expect(v12TruthDetail(synthRest({ endMin: 724 })).refusal).toBe('rest-ends-in-window');
    expect(v12TruthDetail(synthRest({ endMin: 724, endedByEngine: false })).refusal).toBe('rest-ends-in-window');
    expect(v12TruthDetail(synthRest({ dq: [{ atMin: 690, bits: DQ_BITS.MULTISTREAM_WINDOW }] })).refusal).toBe('excluded-rows');
    expect(v12TruthDetail(synthRest({ dq: [{ atMin: 720, bits: DQ_BITS.CLOCK_UNRELIABLE }] })).refusal).toBe('excluded-rows');
    // GROUND_TEST does not exclude 'ocv' (plan 4.2), so it does not refuse a voltage truth.
    expect(v12TruthDetail(synthRest({ dq: [{ atMin: 720, bits: DQ_BITS.GROUND_TEST }] })).refusal).toBeNull();
    expect(v12TruthDetail(synthRest({ everyS: 600 })).refusal).toBe('too-few-rows');
    expect(v12TruthDetail(synthRest({ everyS: 300 })).truth!.n).toBe(3);
  });

  it('socTruth needs a valid temperature on every row used (D6: never 25 °C by assumption)', () => {
    const ok = socTruth(synthRest(), Chemistry.Flooded);
    expect(ok).not.toBeNull();
    const bad = synthRest({ tempNullAtMin: [721] });
    expect(v12Truth(bad)).not.toBeNull();
    expect(v12Truth(bad)!.tempValid).toBe(false);
    expect(v12Truth(bad)!.volts25).toBeNull();
    expect(socTruthDetail(bad, Chemistry.Flooded)).toEqual({ truth: null, refusal: 'temperature-invalid' });
    expect(socTruthDetail(synthRest(), 9 as Chemistry).refusal).toBe('no-chemistry');
  });

  it('horizonValue: causal raw median and the app EMA', () => {
    const r = synthRest();
    expect(horizonValue(r, 4, 'raw')).toBeCloseTo(12.7 - 0.0001 * 235.5, 9);
    expect(horizonValue(synthRest({ loadAtMin: [236] }), 4, 'raw')).toBeNull();
    expect(horizonValue(r, 14, 'raw')).toBeNull();
    expect(horizonValue(synthRest({ stop: null }), 4, 'ema')).toBeNull();
    const e = horizonValue(r, 4, 'ema')!;
    // A slow linear slide sampled every 60 s: the discrete EMA lags by slope x dt x e^-0.1 / (1 - e^-0.1).
    expect(e - (12.7 - 0.024)).toBeCloseTo(0.0001 * Math.exp(-0.1) / (1 - Math.exp(-0.1)), 7);
  });

  (appMeasured12h ? it : it.skip)('C20: the app measured12h equals v12Truth on the synthetic cases', () => {
    for (const r of [synthRest(), synthRest({ loadAtMin: [700] }), synthRest({ loadAtMin: [684] }), synthRest({ everyS: 600 })]) {
      const h = v12Truth(r);
      const a = appTruth(r);
      if (h == null) expect(a).toBeNull();
      else expect(a).toBeCloseTo(h.volts, 9);
    }
  });
});

/* ================================================================ rests and truths on the real data */

describe('rests: the app cut reproduces the independent dataset (733a, 7402)', () => {
  const fx = loadFixture(F733);
  const rests = restsOf(fx);

  it('103 rests, 71 primary, 44 primary of an hour or more; horizon reach 27/19/16/3/3', () => {
    expect(rests.length).toBe(103);
    expect(rests.filter((r) => r.flags.primary).length).toBe(71);
    expect(rests.filter((r) => r.flags.primary && r.endS - r.startS >= 3600).length).toBe(44);
    expect([4, 8, 12, 24, 36].map((h) => rests.filter((r) => r.engineStopS != null && r.endS >= r.engineStopS + h * 3600).length))
      .toEqual([27, 19, 16, 3, 3]);
    expect(rests.every((r, i) => r.idx === i && r.id === `441d644f733a-${r.startS}`)).toBe(true);
    // Every rest with readings has buildRests' view attached; it is the same rest.
    for (const r of rests) if (r.rest) expect(r.rest.startS).toBe(r.startS);
  });

  it('the 13 primary 12-hour rests are the dataset\'s, and 3 of them carry the frozen temperature', () => {
    const p12 = primaryRestsReaching(fx, 12);
    expect(p12.map((r) => r.idx)).toEqual([33, 45, 50, 55, 63, 68, 71, 73, 78, 82, 91, 95, 102]);
    expect(p12.filter((r) => !r.flags.tempOk).map((r) => r.idx)).toEqual([91, 95, 102]);
    expect(p12.every((r) => r.stopGapS === 10)).toBe(true);
  });

  it('7402 (CLOCK_UNRELIABLE): 13 rests, none primary, no truth; excluded from accuracy', () => {
    const f2 = loadFixture(F7402);
    const r2 = restsOf(f2);
    expect(r2.length).toBe(13);
    expect(r2.filter((r) => r.flags.primary).length).toBe(0);
    expect(clockReliable(f2)).toBe(false);
    expect(clockReliable(fx)).toBe(true);
    expect(r2.map((r) => v12Truth(r)).filter((t) => t != null)).toEqual([]);
  });
});

describe('truths on 733a (in-sample regression pins, reproducing analysis2/dataset)', () => {
  const fx = loadFixture(F733);
  const p12 = primaryRestsReaching(fx, 12);
  /** analysis2/dataset rests.json horizons['12h'].v (median of quiet rows within ±300 s, no load in the window). */
  const DATASET_V12: Record<number, number> = {
    33: 12.552, 45: 12.569, 50: 12.637, 55: 12.557, 63: 12.592, 68: 12.587, 71: 12.565, 73: 12.688, 78: 12.618, 82: 12.61,
    91: 12.578, 95: 12.61, 102: 12.623,
  };
  /** rests.json horizons[h].ema_v at 65 min, 2, 4, 6, 8 h (an independent Python port of ocvEma). */
  const DATASET_EMA: Record<number, number[]> = {
    33: [12.80223, 12.77726, 12.72148, 12.63644, 12.58851], 45: [12.74253, 12.71375, 12.6755, 12.64585, 12.61878],
    50: [12.75986, 12.74952, 12.7253, 12.70097, 12.67886], 55: [12.7571, 12.73947, 12.70584, 12.66889, 12.63356],
    63: [12.77157, 12.75178, 12.71917, 12.68765, 12.65812], 68: [12.76647, 12.75584, 12.72546, 12.6916, 12.65839],
    71: [12.77169, 12.75272, 12.71536, 12.67874, 12.63917], 73: [12.8161, 12.79702, 12.76828, 12.74483, 12.72379],
    78: [12.74756, 12.73667, 12.70998, 12.68377, 12.65932], 82: [12.78318, 12.75993, 12.71904, 12.68626, 12.65937],
    91: [12.75503, 12.71436, 12.67217, 12.6457, 12.6197], 95: [12.7752, 12.76089, 12.72867, 12.69392, 12.66172],
    102: [12.75207, 12.73984, 12.71304, 12.68836, 12.66511],
  };

  it('v12Truth equals the dataset value on 12 rests; #91 is refused by C20 (a 0.5 A wake at 11.55 h)', () => {
    const got = Object.fromEntries(p12.map((r) => [r.idx, v12TruthDetail(r)]));
    for (const r of p12) {
      if (r.idx === 91) continue;
      expect([r.idx, got[r.idx].truth!.volts]).toEqual([r.idx, DATASET_V12[r.idx]]);
    }
    expect(got[91]).toEqual({ truth: null, refusal: 'load-near-12h' });
    const wake = p12.find((r) => r.idx === 91)!.rows.filter((x) => Math.abs(x.amps) >= 0.5 && x.epoch_s >= 1792281988 + 11 * 3600 && x.epoch_s <= 1792281988 + 12 * 3600);
    expect(wake.map((x) => [(x.epoch_s - 1792281988) / 3600, x.amps])).toEqual([[41580 / 3600, -0.5]]);
  });

  it('the EMA at each horizon equals the dataset\'s independent port (65 values, within 5 µV)', () => {
    for (const r of p12) {
      const got = [65 / 60, 2, 4, 6, 8].map((h) => horizonValue(r, h, 'ema'));
      got.forEach((v, i) => expect([r.idx, i, Math.abs(v! - DATASET_EMA[r.idx][i]) <= 5e-6]).toEqual([r.idx, i, true]));
    }
  });

  it('the board\'s published count against the valid-temperature truths: n = 10, RMS 5.70 (plan B2.1)', () => {
    const rows = harnessRows(fx);
    const socAt = (t: number) => {
      let lo = 0;
      let hi = rows.length - 1;
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (rows[m].epoch_s <= t) lo = m; else hi = m - 1; }
      return rows[lo].soc;
    };
    const errs: number[] = [];
    for (const r of p12) {
      const s = socTruth(r, fx.header.battery.chemistry);
      if (s) errs.push(socAt(v12Truth(r)!.atS)! * 100 - s.soc * 100);
    }
    const m = metric('harness.truthCheckPublishedRms', {
      algorithm: 'harness', unit: 'SoC points', value: rms(errs), n: errs.length, direction: 'lower-is-better', inSample: true,
      baselineKey: 'harness.truthCheckPublishedRms', fixture: F733,
      note: 'Reproduces plan B2.1 "valid temperature only: n = 10, RMS 5.7" through the harness truth; a check of the truth, not an accuracy claim.',
    });
    expect(m.n).toBe(10);
    expect(assertMetric(m)).toBeCloseTo(5.7018, 3);
    expect(mean(errs)).toBeCloseTo(4.1931, 3);
  });

  (appMeasured12h ? it : it.skip)('C20: the app measured12h equals v12Truth on all 13 rests', () => {
    for (const r of p12) {
      const h = v12Truth(r);
      const rel = { ...r, rows: r.rows.filter((x) => x.epoch_s <= r.engineStopS! + 13 * 3600) };
      const a = appTruth(rel);
      if (h == null) expect([r.idx, a]).toEqual([r.idx, null]);
      else expect([r.idx, a != null && Math.abs(a - h.volts) < 1e-9]).toEqual([r.idx, true]);
    }
  });
});

/* ================================================================ replays */

describe('replayAt: the phone never sees the future', () => {
  const fx = loadFixture(F733);
  it('holds only what was logged, cranked, read or stored by tS, and 14 days of raw log', () => {
    const tS = 1792022098 + 6 * 3600;
    const v = replayAt(fx, tS);
    expect(v.log.every((r) => r.epoch_s <= tS && r.epoch_s >= tS - PHONE_LOG_RETAIN_S)).toBe(true);
    expect(v.history.every((r) => r.epoch_s <= tS)).toBe(true);
    expect(v.history.length).toBeGreaterThan(v.log.length);
    expect(v.cranks.every((c) => crankTime(c)! <= tS)).toBe(true);
    expect(v.cranks.length).toBeGreaterThan(0);
    for (let i = 1; i < v.cranks.length; i++) expect(crankTime(v.cranks[i - 1])! >= crankTime(v.cranks[i])!).toBe(true);
    expect(v.estimator.every((r) => r.read_at <= tS)).toBe(true);
    expect(v.stored.every((r) => r.epoch_s <= tS)).toBe(true);
    expect(v.calibration.every((r) => r.read_at <= tS)).toBe(true);
    expect(v.board.every((b) => v.estimator.some((r) => (r.last_ocv_epoch_true_s ?? r.last_ocv_epoch) === b.epoch_s))).toBe(true);
  });
});

describe('replaySohAtEachCrank mirrors fleetHealth.ts', () => {
  const fx = loadFixture(F733);

  it('the source it mirrors still makes the same calls in the same order', () => {
    const p = path.join(REPO_ROOT, 'src', 'state', 'fleetHealth.ts');
    // Before B0.2 (main 5fb267f) the same block lived inline in store.ts refreshFleet.
    const src = fs.readFileSync(fs.existsSync(p) ? p : path.join(REPO_ROOT, 'src', 'state', 'store.ts'), 'utf8');
    // B3.3 (ALG-SOH) rewired fleetHealth; the mirror follows it when B3.3's entry points exist (replay.ts header).
    const b33 = headlineEntries() != null;
    const orderB33 = [
      /DB\.listOcv\(device\.device_id, 0, 50\)/,
      /qualifiedRestedAnchors\(ocv, batteryStartS\)/,
      /DB\.listCranksForBattery\(device\.device_id, battery\.id, 100_000\)/,
      /markFrozenAnchors\(device\.device_id, \[\.\.\.restedOcv, \.\.\.\(battery\s*\? await preCrankLogAnchors\(device\.device_id, all, chem, restedOcv, Infinity\)/,
      /markCrankContext\(device\.device_id,\s*await markFrozenTemps\(device\.device_id, all\), \{ timeline, deviceCranks \}\)/,
      /headlineWindow\(marked, nowS\)/,
      /ratedCca: battery\.rated_cca,/,
      // E46 D1: fleetHealth adds isWeakCrank's verdicts for the factor "Cranking voltage" only. They move no figure
      // (crankingVoltageFactor.test.ts: soh, band, q and every other factor are identical), so the replay, which reads
      // figures and never factors, still mirrors it without them.
      /computeSoh\(\{ \.\.\.sohInput, crankVerdictOf \}\)/,
      /provisionalSoh\(sohInput, soh\)/,
    ];
    const orderB22 = [
      /markFrozenTemps\(device\.device_id,\s*await DB\.listCranks\(device\.device_id, HEADLINE_CRANK_WINDOW, battery\?\.id \?\? null\)\)/,
      /DB\.listOcv\(device\.device_id, 0, 50\)/,
      /qualifiedRestedAnchors\(ocv, batteryStartS\)/,
      /preCrankLogAnchors\(\s*device\.device_id, await DB\.listCranks\(device\.device_id, 40, battery\?\.id \?\? null\), chem, restedOcv,/,
      /ratedCca: battery\.rated_cca \?\? 600/,
      /computeSoh\(sohInput\)/,
      /provisionalSoh\(sohInput, soh\)/,
    ];
    let at = 0;
    for (const re of b33 ? orderB33 : orderB22) {
      const m = re.exec(src.slice(at));
      expect([String(re), m != null]).toEqual([String(re), true]);
      at += m!.index + m![0].length;
    }
    const th = fs.readFileSync(path.join(REPO_ROOT, 'src', 'lib', 'tempHealth.ts'), 'utf8');
    expect(th).toMatch(/const RAW_COVERS_S = 15 \* 60;/);
    expect(th).toMatch(/const EDGE_S = 20 \* 60;/);
    const ca = fs.readFileSync(path.join(REPO_ROOT, 'src', 'lib', 'crankAnchors.ts'), 'utf8');
    expect(ca).toMatch(/- \(14 \* 86400 \+ 26 \* 3600\)/);
    expect(ca).toMatch(/DB\.listSamples\(deviceId, c\.epochS - 26 \* 3600, c\.epochS - 1\)/);
    expect(ca).toMatch(b33
      // E34 (OPEN_WORK E34, Chris 2026-11-11): a loaded start refused 'loaded-no-anchor' reads its log too; replay.ts follows.
      ? /measurementRefusal\(c, chem, restedAnchorBefore\(have, c\.epochS\)\)\?\.reason;\s*if \(why !== 'below-soc-gate' && why !== 'loaded-no-anchor'\) continue;/
      : /measurementRefusal\(c, chem, restedVoltsBefore\(have, c\.epochS\)\)\?\.reason !== 'below-soc-gate'/);
  });

  it('reproduces the headline replay the mirrored fleetHealth gives (B2.2 on batch-2 code; B3.3 on this branch)', () => {
    // In-sample regression pin of the mirror. ⚠️ SUPERSEDED ON THE BRANCH (B3.3): B2.2's "91 updates, 5 flips,
    // 26 replace, 65 watch, final 64.8 %" is batch-2 code (baseline mode); B3.3's headline gives 70 updates,
    // 0 flips, all 'threshold', final 64.06 % (soh.backtest.test.ts, which owns the SoH pins). ⚠️ SUPERSEDES
    // the builder's 71: B3.3 review round 2 gives no band from the ambiguity window, so #18 is no longer an update.
    const b33 = headlineEntries() != null;
    const pts = replaySohAtEachCrank(fx);
    expect(pts.length).toBe(95);
    const known = pts.filter((p) => p.soh.band !== 'unknown');
    let flips = 0;
    for (let i = 1; i < known.length; i++) if (known[i].soh.band !== known[i - 1].soh.band) flips++;
    const m = metric('harness.sohReplayFlips', {
      algorithm: 'harness', unit: 'band changes', value: flips, n: known.length, direction: 'none', inSample: true,
      baselineKey: 'harness.sohReplayFlips', fixture: F733,
      note: b33 ? 'The fleetHealth mirror on B3.3 (70 updates, 0 flips).' : 'The fleetHealth mirror against plan B2.2 (91 updates, 5 flips).',
    });
    if (b33) {
      expect([known.length, assertMetric(m)]).toEqual([70, 0]);
      expect(known.every((p) => p.soh.band === 'threshold')).toBe(true);
      // E8 (firmware 0.40.0): the same median on the linear scale, 2 - 1/0.6406 (was 0.6406 as the D3 ratio).
      expect(displaySoh(pts[pts.length - 1].soh)).toBeCloseTo(2 - 1 / 0.6406, 3);
    } else {
      expect([known.length, assertMetric(m)]).toEqual([91, 5]);
      expect(known.filter((p) => p.soh.band === 'replace').length).toBe(26);
      expect(known.filter((p) => p.soh.band === 'watch').length).toBe(65);
      expect(displaySoh(pts[pts.length - 1].soh)).toBeCloseTo(0.648, 3);
    }
    // The frozen check marks nothing before the freeze (10-18 11:12Z), and the 11 frozen cranks by the end.
    const freeze = 1792321696;
    expect(pts.filter((p) => p.tS < freeze).every((p) => p.frozenMarked === 0)).toBe(true);
    expect(pts[pts.length - 1].frozenMarked).toBe(11);
    expect(replaySohAtEachCrank(fx, { untilSeq: 10 }).map((p) => p.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });
});

describe('replayChargeHourly', () => {
  const fx = loadFixture(F733);
  const conn = replayChargeHourly(fx, 'connected');
  const disc = replayChargeHourly(fx, 'disconnected');

  it('one point per hour on the hour, both modes', () => {
    expect(conn.length).toBe(disc.length);
    expect(conn.length).toBeGreaterThan(500);
    expect(conn.every((h, i) => h.t % 3600 === 0 && (i === 0 || h.t - conn[i - 1].t === 3600))).toBe(true);
    expect(conn.map((h) => h.t)).toEqual(disc.map((h) => h.t));
  });

  it('a disconnected phone never shows a measured figure from a seed older than MAX_OCV_SEED_AGE_S', () => {
    for (const h of disc) if (h.figure.kind === 'measured') expect(h.state!.secondsSinceAnchor).toBeLessThanOrEqual(MAX_OCV_SEED_AGE_S);
    expect(disc.some((h) => h.figure.kind === 'measured')).toBe(true);
  });

  it('a figure is a percentage or withheld, and the board count is carried beside it', () => {
    for (const h of [...conn, ...disc]) {
      if (h.figure.pct != null) expect(h.figure.pct >= 0 && h.figure.pct <= 100).toBe(true);
      else expect(h.figure.kind).toBe('none');
    }
    // Early firmware logged no soc; from 0.30 on every hour carries the board's count.
    expect(conn.filter((h) => h.boardSocPct != null).length).toBeGreaterThan(400);
    expect(conn.filter((h) => h.t > 1791001133 && h.boardSocPct == null).length).toBe(0);
  });

  it('is deterministic', () => {
    expect(JSON.stringify(replayChargeHourly(fx, 'disconnected', { fromS: disc[100].t, toS: disc[140].t })))
      .toBe(JSON.stringify(disc.slice(100, 141)));
  });
});

describe('replayCounter (SOC-1)', () => {
  const fx = loadFixture(F733);

  it('the firmware counter constants (Soc.h) as the default policy', () => {
    expect([capacityFactorFirmware(-30), capacityFactorFirmware(-20), capacityFactorFirmware(0), capacityFactorFirmware(25), capacityFactorFirmware(40), capacityFactorFirmware(60)])
      .toEqual([0.6, 0.6, 0.8, 1, 1.02, 1.02]);
    expect(capacityFactorFirmware(19.625)).toBeCloseTo(0.957, 3);
    expect([-10, -9.9, 10, 10.1, 32, 32.1].map(firmwareTempBand)).toEqual([0, 1, 1, 2, 2, 3]);
  });

  it('integrates by hand on a synthetic step list', () => {
    // 1 A for an hour into a 50 Ah battery at 25 °C (band 2, charge gain 0.90, capacityFactor 1.00): +1.8 points;
    // then 2 A out for an hour with no valid temperature (NaN as 25 °C, discharge gain 1.0): -4 points.
    const steps = [{ t0: 0, t1: 3600, amps: 1, tempC: 25 }, { t0: 3600, t1: 7200, amps: -2, tempC: null }];
    const r = replayCounter(steps, [], { capacityAh: 50, start: { t: 0, soc: 50 } });
    expect(r.at(3600)).toBeCloseTo(50 + 0.9 * 1 * 3600 / (3600 * 50) * 100, 9);
    expect(r.at(7200)).toBeCloseTo(51.8 - 2 * 3600 / (3600 * 50) * 100, 9);
    expect(r.at(-1)).toBeNull();
    const a = replayCounter(steps, [{ t: 3600, soc: 80, kind: 'x' }, { t: 5000, soc: 10, kind: 'y' }],
      { capacityAh: 50, start: { t: 0, soc: 50 }, accept: (x) => x.kind === 'x', events: [{ t: 7000, deltaPts: 30 }] });
    expect(a.accepted.map((x) => x.kind)).toEqual(['x']);
    // The +30 event at 7000 falls inside the 3600-7200 step, so it splits it: 3400 s of -2 A, then +30
    // (clamped to 100), then the last 200 s of -2 A from there. (Before the B1.2 review fix the event was
    // applied after the whole step, which gave min(100, 76 + 30) = 100 - the ordering bug itself.)
    expect(a.at(7000)).toBe(100);
    expect(a.at(7200)).toBeCloseTo(Math.min(100, 80 - 2 * 3400 / (3600 * 50) * 100 + 30) - 2 * 200 / (3600 * 50) * 100, 9);
    const clamp = replayCounter([{ t0: 0, t1: 360000, amps: 10, tempC: 25 }], [], { capacityAh: 50, start: { t: 0, soc: 90 } });
    expect(clamp.at(360000)).toBe(100);
  });

  it('fed the board\'s own anchors, it tracks the board\'s published count (in-sample self-check)', () => {
    const rows = harnessRows(fx);
    const steps = counterSteps(fx, { excludeMask: 0 });
    const jumps = boardJumps(fx);
    expect(jumps.length).toBe(16);
    expect(jumps.filter((j) => j.railOrBurst).map((j) => j.t)).toEqual([1792292275, 1792292335]);
    const start = rows.find((r) => r.soc != null && r.epoch_s > 1790982301)!;
    const rep = replayCounter(steps, jumps, { capacityAh: fx.header.battery.rated_ah, start: { t: start.epoch_s, soc: start.soc! * 100 } });
    const d: number[] = [];
    for (const r of rows) {
      if (r.epoch_s < start.epoch_s || r.soc == null || (r.dq & DQ_BITS.BOOT_BURST)) continue;
      d.push(Math.abs(rep.at(r.epoch_s)! - r.soc * 100));
    }
    d.sort((a, b) => a - b);
    const p95 = d[Math.floor(d.length * 0.95)];
    const m = metric('harness.counterReplayP95', {
      algorithm: 'harness', unit: 'SoC points', value: p95, n: d.length, direction: 'lower-is-better', inSample: true,
      baselineKey: 'harness.counterReplayP95', fixture: F733,
      note: 'replayCounter (firmware policy, 0.1 A logged rows, the board\'s own visible anchors) against samples.soc, boot burst excluded.',
    });
    expect(assertMetric(m)).toBeLessThan(1.0);
    expect(d[Math.floor(d.length * 0.5)]).toBeLessThan(0.2);
    expect(d[d.length - 1]).toBeLessThan(3.5);
  });

  it('an anchor strictly inside a step splits it: points stay in time order and at(anchor.t) is the anchor', () => {
    // 10 s steps from t = 900; 0 A until 1005 is irrelevant, so use a real current to see the remainder integrate.
    const steps = Array.from({ length: 12 }, (_, k) => ({ t0: 900 + 10 * k, t1: 910 + 10 * k, amps: 0, tempC: 25 }));
    const r = replayCounter(steps, [{ t: 1005, soc: 80, kind: 'mid' }], { capacityAh: 50, start: { t: 900, soc: 50 } });
    for (let k = 1; k < r.points.length; k++) expect(r.points[k].t).toBeGreaterThanOrEqual(r.points[k - 1].t);
    expect([r.at(1004), r.at(1005), r.at(1006), r.at(1009), r.at(1010)]).toEqual([50, 80, 80, 80, 80]);
    // 5 A charge in 1000-1010 into 50 Ah at 25 °C (gain 0.90, factor 1.00): 1000-1005 before the anchor is
    // overwritten; 1005-1010 (5 s) integrates after it: +0.9 * 5 * 5 / (3600 * 50) * 100 points.
    const lit = steps.map((s) => (s.t0 === 1000 ? { ...s, amps: 5 } : s));
    const q = replayCounter(lit, [{ t: 1005, soc: 80, kind: 'mid' }], { capacityAh: 50, start: { t: 900, soc: 50 } });
    expect(q.at(1005)).toBe(80);
    expect(q.at(1010)).toBeCloseTo(80 + (0.9 * 5 * 5) / (3600 * 50) * 100, 12);
    for (let k = 1; k < q.points.length; k++) expect(q.points[k].t).toBeGreaterThanOrEqual(q.points[k - 1].t);
    // A delta event inside a step splits it the same way, and a rejected anchor leaves the step whole.
    const d = replayCounter(lit, [], { capacityAh: 50, start: { t: 900, soc: 50 }, events: [{ t: 1003, deltaPts: 10 }] });
    expect(d.at(1003)).toBeCloseTo(50 + (0.9 * 5 * 3) / (3600 * 50) * 100 + 10, 12);
    expect(d.at(1010)).toBeCloseTo(60 + (0.9 * 5 * 10) / (3600 * 50) * 100, 12);
    const rej = replayCounter(lit, [{ t: 1005, soc: 80, kind: 'mid' }], { capacityAh: 50, start: { t: 900, soc: 50 }, accept: () => false });
    expect(rej.at(1010)).toBeCloseTo(50 + (0.9 * 5 * 10) / (3600 * 50) * 100, 12);
    expect(rej.at(1005)).toBe(50);
  });

  it('tempSource \'logged\' gives the board\'s stuck reading where \'valid\' gives null', () => {
    const valid = counterSteps(fx);
    const logged = counterSteps(fx, { tempSource: 'logged' });
    expect(logged.map((s) => [s.t0, s.t1, s.amps])).toEqual(valid.map((s) => [s.t0, s.t1, s.amps]));
    const differ = logged.filter((s, k) => s.tempC !== valid[k].tempC);
    expect(differ.length).toBeGreaterThan(0);
    // Where a measured temperature exists the two agree; they differ only where temp_c is null.
    expect(valid.every((s, k) => s.tempC == null || logged[k].tempC === s.tempC)).toBe(true);
    expect(differ.every((s) => s.tempC != null)).toBe(true);
    // During the 733a freeze the board logged its stuck 19.63 °C (temp_raw) where temp_c is null.
    expect(differ.some((s) => Math.abs(s.tempC! - 19.625) < 0.01)).toBe(true);
  });

  it('counterBlindSpans is exactly the complement of the steps', () => {
    const rows = harnessRows(fx);
    const steps = counterSteps(fx);
    const blind = counterBlindSpans(fx);
    // Covered + blind = the whole span, with no overlap.
    const covered = steps.reduce((s, x) => s + (x.t1 - x.t0), 0);
    const holes = blind.reduce((s, x) => s + (x.t1 - x.t0), 0);
    expect(covered + holes).toBe(rows[rows.length - 1].epoch_s - rows[0].epoch_s);
    for (let k = 1; k < blind.length; k++) expect(blind[k].t0).toBeGreaterThan(blind[k - 1].t1);
    for (const b of blind) expect(steps.some((s) => s.t0 < b.t1 && s.t1 > b.t0)).toBe(false);
    // The ground-test rows are excluded for 'charge', so some blind span covers each of them.
    const gt = rows.filter((r) => r.dq & DQ_BITS.GROUND_TEST).map((r) => r.epoch_s);
    expect(gt.length).toBeGreaterThan(0);
    expect(gt.every((t) => blind.some((b) => b.t0 <= t && t <= b.t1))).toBe(true);
  });

  it('counterSteps excludes the charge-purpose rows by default and never bridges a gap', () => {
    const all = counterSteps(fx, { excludeMask: 0 });
    const def = counterSteps(fx);
    expect(def.length).toBeLessThan(all.length);
    expect(all.every((s) => s.t1 - s.t0 > 0 && s.t1 - s.t0 <= 120)).toBe(true);
    const rail = harnessRows(fx).filter((r) => r.dq & DQ_BITS.RAIL).map((r) => r.epoch_s);
    expect(rail.length).toBe(2);
    expect(def.some((s) => rail.includes(s.t0))).toBe(false);
  });
});

/* ================================================================ exclusions */

describe('exclusions: one table, plan 4.2 plus the 0.29 capture step', () => {
  it('mirrors plan 4.2 bits and purposes', () => {
    expect(BIT_KINDS.map((k) => DQ_BITS[k])).toEqual([1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 2048, 4096, 8192]);
    expect(FAULT_PURPOSES.GROUND_TEST).toEqual(['current', 'charge', 'crank_r', 'trend_boundary']);
    expect(purposeMask('ocv')).toBe(DQ_BITS.BOOT_BURST | DQ_BITS.INTERLEAVED | DQ_BITS.BENCH | DQ_BITS.MULTISTREAM_WINDOW | DQ_BITS.CLOCK_UNRELIABLE);
    expect(purposeMask('trend_boundary')).toBe(DQ_BITS.BENCH | DQ_BITS.GROUND_TEST | DQ_BITS.INSTALL_CHANGE | DQ_BITS.EARLY_FW_ERA);
    expect(excludedFor(DQ_BITS.TEMP_FROZEN, 'temperature')).toBe(true);
    expect(excludedFor(DQ_BITS.TEMP_FROZEN, 'ocv')).toBe(false);
  });

  const dq = path.join(REPO_ROOT, 'src', 'domain', 'dataQuality.ts');
  (fs.existsSync(dq) ? it : it.skip)('agrees with src/domain/dataQuality.ts DQ_POLICY exactly (B1.3)', () => {
    const pol = (tryModule('src/domain/dataQuality') as { DQ_POLICY: Record<string, { bit: number | null; purposes: readonly string[] }> }).DQ_POLICY;
    const kinds = (Object.keys(FAULT_PURPOSES) as FaultKind[]).filter((k) => k !== 'CAPTURE_STEP_029');
    expect(Object.keys(pol).sort()).toEqual([...kinds].sort());
    for (const k of kinds) {
      expect([k, pol[k].bit]).toEqual([k, k in DQ_BITS ? DQ_BITS[k as keyof typeof DQ_BITS] : null]);
      expect([k, [...pol[k].purposes].sort()]).toEqual([k, [...FAULT_PURPOSES[k]].sort()]);
    }
  });

  it('every treatment follows the one rule', () => {
    const t = exclusionsTable();
    expect(t.length).toBe(17);
    for (const row of t) {
      for (const a of ALGORITHMS) {
        const hit = row.purposes.filter((p) => ALGORITHM_PURPOSES[a].includes(p));
        expect([row.kind, a, row.treatment[a] === 'irrelevant']).toEqual([row.kind, a, hit.length === 0]);
      }
    }
    expect(treatmentOf('TEMP_FROZEN', 'soh')).toBe('withheld-expected');
    expect(treatmentOf('TEMP_FROZEN', 'soc')).toBe('withheld-expected');
    expect(treatmentOf('TEMP_FROZEN', 'counter')).toBe('excluded');
    expect(treatmentOf('GROUND_TEST', 'crank')).toBe('excluded');
    expect(treatmentOf('GROUND_TEST', 'ocv')).toBe('irrelevant');
    expect(treatmentOf('CLOCK_SHIFTED', 'ocv')).toBe('flagged');
    expect(treatmentOf('CAPTURE_STEP_029', 'soh')).toBe('flagged');
    expect(treatmentOf('CAPTURE_STEP_029', 'soc')).toBe('irrelevant');
    expect(treatmentOf('CLOCK_UNRELIABLE', 'soc')).toBe('excluded');
    expect(treatmentOf('BENCH', 'parked')).toBe('excluded');
    recordExclusionsTable();
  });
});

/* ================================================================ source rules */

describe('source rules', () => {
  const walk = (d: string, re: RegExp): string[] => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(d, e.name);
    return e.isDirectory() ? walk(p, re) : re.test(e.name) ? [p] : [];
  }) : []);

  it('nothing in src/ imports test-support', () => {
    const bad = walk(path.join(REPO_ROOT, 'src'), /\.(ts|tsx|js)$/).filter((f) => /from ['"][^'"]*test-support/.test(fs.readFileSync(f, 'utf8')));
    expect(bad).toEqual([]);
  });

  it('metric ids are unique across every backtest file', () => {
    const ids: string[] = [];
    for (const f of walk(path.join(REPO_ROOT, '__tests__', 'backtest'), /\.(ts|tsx)$/)) {
      for (const m of fs.readFileSync(f, 'utf8').matchAll(/\bmetric(?:NA)?\(\s*'([^']+)'/g)) ids.push(m[1]);
    }
    const real = ids.filter((id) => METRIC_ID.test(id) && !/^harness\.(a|b|d|e|r|few|ok|na)$/.test(id));
    expect(real.length).toBeGreaterThan(0);
    expect(real.filter((id, i) => real.indexOf(id) !== i)).toEqual([]);
  });
});
