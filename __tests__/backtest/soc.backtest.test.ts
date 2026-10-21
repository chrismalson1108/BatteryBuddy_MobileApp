/**
 * State-of-charge and coulomb-counter backtests on the real fixtures (plan B2.1: SOC-1 pins, SOC-9 fusion).
 *
 * ⚠️ THE TRUTH IS socTruth (test-support/backtest/truth.ts): socFromOcv(V12, chemistry, T12), refused on any
 * row without a valid temperature (D6: never assume 25 °C) and on the C20 refusals. On 733a that leaves 10
 * truths (#33-#82). The plan's "n = 13, RMS 5.90" read the three frozen rests (#91, #95, #102) at 25 °C and
 * #91 with no quiet-before rule; the binding truth refuses all three, so every pin is restated on n = 10 and
 * the old figures are reproduced once, for audit, below.
 *
 * ⚠️ LABELS. The published count, its replays and the running mean are causal (nothing is fitted to the truths),
 * but they are pinned as in-sample regressions; a PAIRED comparison of two causal predictors on the same truths
 * is time-ordered evidence. Only evidence rows may be quoted as accuracy.
 *
 * ⚠️ GROUND TEST (D20, provisional [2026-10-18T02:50Z, 2026-10-20T05:00Z)) IS ITS OWN MEASUREMENT SETUP. No
 * current or charge metric is scored inside it: the 10 truths all lie before it, the counter's integration
 * steps exclude it (plan 4.2 'charge' purpose), and the two truths the plan's "rail removed 9.1" rested on
 * (#91, #95) lie inside it and are temperature-invalid anyway.
 *
 * Universality: only 733a has truths. The Falcon (7402, CLOCK_UNRELIABLE) has no primary rest, so no SoC figure
 * is scored on it; that refusal is pinned. Every figure is given in the battery's own points and in mV of OCV
 * (8 mV per point on 733a's flooded table above 75 %).
 */
import * as fs from 'fs';
import { baselineMode, need, needValue } from '../../test-support/backtest/adapters';
import { runningMeanOfEarlierTruths } from '../../test-support/backtest/baselines';
import { loadFixture } from '../../test-support/backtest/load';
import { bias, finite, mean, pairedDiff, pearson, rms, wilsonLower } from '../../test-support/backtest/metrics';
import { assertMetric, metric, metricNA } from '../../test-support/backtest/registry';
import { recordNeedsNewData, recordNote } from '../../test-support/backtest/report';
import {
  boardJumps, counterBlindSpans, counterSteps, replayCounter, type CounterStep,
} from '../../test-support/backtest/replay';
import { boardOcvOf, clockReliable, harnessRows, primaryRestsReaching, restsOf } from '../../test-support/backtest/rests';
import {
  ADOPTION_MIN_TRUTHS, adoptionRule, runFusion, type FusionTruth,
} from '../../test-support/backtest/socFusionEval';
import { socTruth, v12Truth } from '../../test-support/backtest/truth';
import { OCV_TABLE, socFromOcv } from '../../src/domain/chemistry';

const F733 = '441d644f733a_20260929_20261020';
const F7402 = '441d644f7402_20260925_20261002';
const D733A = '441d644f733a';
const GT_FROM = Date.UTC(2026, 9, 18, 2, 50) / 1000;
const GT_TO = Date.UTC(2026, 9, 20, 5, 0) / 1000;
const DUMP = process.env.B21_DUMP_SOC;
const dump: Record<string, unknown> = {};

const fx = loadFixture(F733);
const f2 = loadFixture(F7402);
const chem = fx.header.battery.chemistry;
const capAh = fx.header.battery.rated_ah;
const MV_PER_POINT = ((OCV_TABLE[chem][4] - OCV_TABLE[chem][3]) * 1000) / 25;
const rows = harnessRows(fx);

/** samples.soc (the board's published count) at the last kept row at or before t, in points. */
function publishedAt(t: number): number | null {
  let lo = 0;
  let hi = rows.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (rows[m].epoch_s <= t) lo = m; else hi = m - 1; }
  return rows[lo].epoch_s <= t && rows[lo].soc != null ? rows[lo].soc! * 100 : null;
}

const p12 = primaryRestsReaching(fx, 12);
const truths = p12.map((r) => ({ r, s: socTruth(r, chem), v: v12Truth(r) }))
  .filter((x) => x.s != null)
  .map((x) => ({ idx: x.r.idx, t: x.v!.atS, soc: x.s!.soc * 100, volts: x.s!.volts, tempC: x.s!.tempC }));
const published = truths.map((x) => publishedAt(x.t)! - x.soc);
const runMean = runningMeanOfEarlierTruths(truths.map((x) => ({ t: x.t, truth: x.soc }))).map((p, i) => (p == null ? null : p - truths[i].soc));
/** The same truths, with the first (which has no running mean) dropped from both. */
const pubTail = published.map((e, i) => (i === 0 ? null : e));

const steps = counterSteps(fx);
const blind = counterBlindSpans(fx);

/** Counter re-anchored at truth k-1, run (as-built current, firmware policy, no other anchor) to truth k. */
function counterOnly(st: readonly CounterStep[]) {
  return truths.slice(1).map((b, i) => {
    const a = truths[i];
    const rep = replayCounter(st, [], { capacityAh: capAh, start: { t: a.t, soc: a.soc }, clamp: false });
    const inside = st.filter((s) => s.t0 >= a.t && s.t1 <= b.t);
    return {
      from: a.idx, to: b.idx, secs: b.t - a.t, count: rep.at(b.t)!,
      qChgAs: inside.reduce((s, x) => s + Math.max(0, x.amps) * (x.t1 - x.t0), 0),
      predictedChange: rep.at(b.t)! - a.soc, actualChange: b.soc - a.soc, err: rep.at(b.t)! - b.soc,
    };
  });
}

/* ================================================================ tests */

describe('the truths (733a, socTruth: C20 window, valid temperature only)', () => {
  it('10 truths (#33-#82); none inside the ground-test window; all from the primary set', () => {
    expect(truths.map((x) => x.idx)).toEqual([33, 45, 50, 55, 63, 68, 71, 73, 78, 82]);
    expect(truths.every((x) => x.t < GT_FROM)).toBe(true);
    expect(p12.every((r) => r.flags.primary)).toBe(true);
    // The three rests the plan's n = 13 included are refused: #91 (C20 load, frozen), #95 and #102 (frozen).
    expect(p12.filter((r) => socTruth(r, chem) == null).map((r) => r.idx)).toEqual([91, 95, 102]);
  });
});

describe('the published count against the truths (in-sample regression pins)', () => {
  it('n = 10: RMS 5.70 points (45.6 mV), mean +4.19 points', () => {
    const m = metric('soc.publishedRms', {
      algorithm: 'soc', unit: 'SoC points RMS', value: rms(published), n: published.length, direction: 'lower-is-better', inSample: true,
      baselineKey: 'soc.publishedRms', role: 'accuracy', fixture: F733,
      note: `samples.soc at engine stop + 12 h against socTruth. Mean ${bias(published)!.toFixed(2)} points; ${(rms(published)! * MV_PER_POINT).toFixed(1)} mV of OCV at ${MV_PER_POINT} mV/point. The plan's n = 13 / 5.90 / +1.92 read three frozen truths at 25 °C (refused under D6).`,
    });
    expect(assertMetric(m)).toBeCloseTo(5.7018, 3);
    expect(bias(published)!).toBeCloseTo(4.1931, 3);
    dump.published = published;
  });

  it('running mean of earlier truths (no counting at all): n = 9, RMS 4.93 points; the count is no better: +0.99 [-3.04, +5.04] (paired, time-ordered)', () => {
    const rmM = metric('soc.runningMeanRms', {
      algorithm: 'soc', unit: 'SoC points RMS', value: rms(runMean), n: finite(runMean).length, direction: 'lower-is-better',
      inSample: false, evidence: 'time-ordered', baselineKey: 'soc.runningMeanRms', role: 'accuracy', fixture: F733,
      note: 'Each truth predicted by the mean of the truths before it: the no-information baseline every counter must beat.',
    });
    const pd = pairedDiff(pubTail, runMean);
    const pdM = metric('soc.publishedVsRunningMean', {
      algorithm: 'soc', unit: 'SoC points (RMS difference)', value: pd.diff, ci: pd.ci, n: pd.n, direction: 'lower-is-better',
      inSample: false, evidence: 'time-ordered', baselineKey: 'soc.publishedVsRunningMean', role: 'accuracy', fixture: F733,
      note: 'RMS(published) - RMS(running mean) on the same 9 truths; both causal; bootstrap over truths. Negative would mean the count has skill.',
    });
    dump.runMean = { rms: rms(runMean), pd };
    expect(rmM.n).toBe(9);
    expect(assertMetric(rmM)).toBeCloseTo(4.928, 2);
    expect(assertMetric(pdM)).toBeCloseTo(0.992, 2);
    expect(pd.ci!.lo).toBeCloseTo(-3.04, 1);
    expect(pd.ci!.hi).toBeCloseTo(5.04, 1);
    // counterHasSkill: the paired interval against the running mean lies wholly below 0. It does not.
    const counterHasSkill = pd.ci != null && pd.ci.hi < 0;
    expect(counterHasSkill).toBe(false);
    // And B1.5's provenance agrees: no skill demonstrated, so the no-skill cap stays on the count.
    const demonstrated = needValue<boolean>('src/domain/provenance', 'COUNTER_SKILL_DEMONSTRATED', 'soc skill');
    if (!baselineMode()) expect(demonstrated).toBe(false);
  });

  it('day-to-day: the counter\'s predicted change between truths correlates r = -0.25 with the truth\'s change (9 intervals)', () => {
    const co = counterOnly(steps);
    const r = pearson(co.map((c) => c.predictedChange), co.map((c) => c.actualChange))!;
    const m = metric('soc.dayToDayCorrelation', {
      algorithm: 'soc', unit: 'Pearson r', value: r, n: co.length, direction: 'higher-is-better', inSample: true,
      baselineKey: 'soc.dayToDayCorrelation', role: 'accuracy', fixture: F733,
      note: 'Counter re-anchored at each truth and run to the next (as-built current, firmware policy, no other anchor). The plan\'s +0.12 was on 12 intervals of the pre-D6 truth.',
    });
    dump.counterOnly = co;
    expect(assertMetric(m)).toBeCloseTo(-0.247, 2);
    // Counter-only drift between truths, in points (733a, as-built current, unzeroed).
    expect(co.map((c) => Math.round(c.err * 10) / 10)).toEqual([-4.1, -8.8, 10.2, -2.2, 3.2, 4.4, -13.3, 5.4, 6.7]);
  });

  it('the rail fault, removed: the as-built replay scores the same 5.7 points on the scorable truths, because the fault comes after all of them', () => {
    const start = rows.find((r) => r.soc != null && r.epoch_s > truths[0].t - 6 * 3600)!;
    const anchors = boardJumps(fx).filter((j) => !j.railOrBurst);
    const asBuilt = replayCounter(counterSteps(fx, { tempSource: 'logged' }), anchors, { capacityAh: capAh, start: { t: start.epoch_s, soc: start.soc! * 100 } });
    const e = truths.map((x) => asBuilt.at(x.t)! - x.soc);
    const m = metric('soc.railRemovedReplayRms', {
      algorithm: 'soc', unit: 'SoC points RMS', value: rms(e), n: e.length, direction: 'lower-is-better', inSample: true,
      baselineKey: 'soc.railRemovedReplayRms', role: 'accuracy', fixture: F733,
      note: 'Firmware counter replayed from the 0.1 A logged rows (charge-purpose rows, RAIL and GROUND_TEST among them, contribute nothing) with the board\'s own visible anchors, the rail/boot-burst jumps dropped. The plan\'s 9.1 came from #91 and #95, which are temperature-invalid and inside the ground-test window: not scorable.',
    });
    dump.railRemoved = e;
    expect(Math.abs(assertMetric(m) - rms(published)!)).toBeLessThan(0.5);
    const gt = metric('soc.groundTestScored', {
      algorithm: 'soc', unit: 'truths scored inside GROUND_TEST', value: truths.filter((x) => x.t >= GT_FROM && x.t < GT_TO).length, n: truths.length,
      direction: 'none', inSample: true, baselineKey: 'soc.groundTestScored', role: 'refusal',
      held: truths.every((x) => x.t < GT_FROM || x.t >= GT_TO) && steps.every((s) => !(s.t0 >= GT_FROM && s.t0 < GT_TO)),
      fixture: F733, note: 'No current or charge metric inside D20\'s window: a separate measurement setup.',
    });
    expect(gt.held).toBe(true);
    expect(assertMetric(gt)).toBe(0);
  });
});

describe('the plan\'s n = 13 figures, reproduced on the pre-D6 truth (audit only, not a score)', () => {
  /** analysis2 coulomb align.json truth_T12: V12 (±300 s median) and T12, with frozen T read as 25 °C - which D6 forbids. */
  const LEGACY: Record<number, [number, number | null]> = {
    33: [12.552, 26.56], 45: [12.569, 25.56], 50: [12.637, 25.81], 55: [12.557, 28.56], 63: [12.592, 30.25], 68: [12.587, 33.81],
    71: [12.565, 30.88], 73: [12.688, 29.88], 78: [12.618, 34.81], 82: [12.61, 34.03], 91: [12.578, null], 95: [12.61, null], 102: [12.623, null],
  };
  it('RMS 5.90, mean +1.92 (n = 13); running mean 4.53 (n = 12): the three frozen rests read at 25 °C carry the difference', () => {
    const t = p12.map((r) => ({ t: r.engineStopS! + 12 * 3600, soc: 100 * socFromOcv(LEGACY[r.idx][0], chem, LEGACY[r.idx][1] ?? 25) }));
    const e = t.map((x) => publishedAt(x.t)! - x.soc);
    expect(rms(e)!).toBeCloseTo(5.90, 1);
    expect(mean(e)!).toBeCloseTo(1.92, 1);
    const rmn = runningMeanOfEarlierTruths(t.map((x) => ({ t: x.t, truth: x.soc }))).map((p, i) => (p == null ? null : p - t[i].soc));
    expect(rms(rmn)!).toBeCloseTo(4.53, 1);
    recordNote({
      id: 'soc.legacyTruthRestatement', algorithm: 'soc',
      text: `Plan B2.1's SoC pins (published n = 13, RMS 5.90, mean +1.92; running mean 4.52) reproduce on analysis2's truth, which read #91, #95 and #102 at 25 °C. Under D6 and C20 those are refused: n = 10, published RMS ${rms(published)!.toFixed(2)}, mean ${mean(published)!.toFixed(2)}; running mean ${rms(runMean)!.toFixed(2)} (n = 9).`,
    });
  });
});

describe('charge efficiency (critic gap): re-fit on the board\'s full-rate trip totals - recorded, not gated', () => {
  it('the joint (offset, efficiency) fit, logged rows against trip totals', () => {
    const co = counterOnly(steps);
    // The board's trip charge totals (trip_chg_as, full rate): one total per trip (a trip ends at a reset or a
    // reboot), taken at its last read, attributed to the interval holding that read. Trips no phone read are missed.
    const est = [...fx.estimator].sort((a, b) => a.read_at - b.read_at);
    const trips: { t: number; as: number }[] = [];
    for (let i = 0; i < est.length; i++) {
      const e = est[i];
      const nx = est[i + 1];
      if (e.trip_chg_as == null) continue;
      const ends = !nx || nx.trip_chg_as == null || nx.trip_chg_as < e.trip_chg_as - 1e-6 || nx.reboots !== e.reboots;
      if (ends) trips.push({ t: e.read_at, as: e.trip_chg_as });
    }
    const qTrip = co.map((c) => {
      const a = truths.find((x) => x.idx === c.from)!.t;
      const b = truths.find((x) => x.idx === c.to)!.t;
      return trips.filter((x) => x.t > a && x.t <= b).reduce((s, x) => s + x.as, 0);
    });
    const fit = (q: number[]) => {
      // r_j = c secs/1800 + d q/1800 (no intercept), d = eta0 - eta; eta0 0.88 (study 6.5).
      const X = co.map((c, j) => [c.secs / 1800, q[j] / 1800]);
      const y = co.map((c) => c.err);
      const s11 = X.reduce((s, x) => s + x[0] * x[0], 0); const s22 = X.reduce((s, x) => s + x[1] * x[1], 0); const s12 = X.reduce((s, x) => s + x[0] * x[1], 0);
      const b1 = X.reduce((s, x, j) => s + x[0] * y[j], 0); const b2 = X.reduce((s, x, j) => s + x[1] * y[j], 0);
      const det = s11 * s22 - s12 * s12;
      const c = (s22 * b1 - s12 * b2) / det;
      const d = (s11 * b2 - s12 * b1) / det;
      const res = y.map((v, j) => v - c * X[j][0] - d * X[j][1]);
      const s2 = res.reduce((s, v) => s + v * v, 0) / (y.length - 2);
      return { cMa: c * 1000, eta: 0.88 - d, seEta: Math.sqrt((s2 * s11) / det), corr: -s12 / Math.sqrt(s11 * s22) };
    };
    const logged = fit(co.map((c) => c.qChgAs));
    const trip = fit(qTrip);
    dump.eta = { logged, trip, qTrip, qLogged: co.map((c) => c.qChgAs) };
    for (const [id, f, what] of [['soc.etaFitLoggedRows', logged, 'logged 0.1 A rows'], ['soc.etaFitTripTotals', trip, 'board full-rate trip totals']] as const) {
      metric(id, {
        algorithm: 'soc', unit: 'charge efficiency', value: f.eta, n: co.length, direction: 'none', inSample: true, baselineKey: id,
        role: 'derivation', fixture: F733,
        note: `Not gated. Joint fit of the 9 counter-only interval errors on (time, charge from ${what}): efficiency ${f.eta.toFixed(2)} ± ${f.seEta.toFixed(2)}, constant offset ${f.cMa.toFixed(0)} mA, parameter correlation ${f.corr.toFixed(2)}. The study's 1.53 ± 0.62 was on 12 intervals of the pre-D6 truth; unidentifiable either way.`,
      });
      expect(Number.isFinite(f.eta)).toBe(true);
    }
    recordNeedsNewData({ id: 'soc.etaIdentifiable', algorithm: 'soc', text: 'Charge efficiency is not identifiable from these intervals (offset and efficiency correlate near -1). It needs matched rest-drive-rest pairs after the current zero (study 6.5).' });
  });
});

describe('refusals', () => {
  it('no 7402 SoC accuracy: no primary rest, no truth', () => {
    const r2 = restsOf(f2);
    const n = r2.map((r) => socTruth(r, f2.header.battery.chemistry)).filter((t) => t != null).length;
    const m = metric('soc.falconAccuracyRefused', {
      algorithm: 'soc', unit: 'truths scored', value: n, n: r2.length, direction: 'none', inSample: true,
      baselineKey: 'soc.falconAccuracyRefused', role: 'refusal', held: n === 0 && !clockReliable(f2), fixture: F7402,
      note: 'CLOCK_UNRELIABLE: its 12-hour readings cannot be placed in time. Only 733a supports any SoC figure here.',
    });
    expect(m.held).toBe(true);
  });

  it('no scoring outside temp_ok: every truth used has a valid temperature on every row', () => {
    expect(truths.every((x) => x.tempC != null && Number.isFinite(x.tempC))).toBe(true);
    expect(p12.filter((r) => !r.flags.tempOk).map((r) => r.idx)).toEqual([91, 95, 102]);
  });
});

/* ------------------------------------------------------------ SOC-9 fusion (evaluation only) */

describe('SOC-9: the [SoC, offset] fusion filter, prequential beside the count and the running mean', () => {
  const B = (() => {
    const offsetBand = need<(cal: Record<string, unknown>, t: number | null) => { a: number }>('src/domain/bands', 'currentOffsetBandA', 'fusion');
    if (!offsetBand) return null;
    return {
      offsetBand,
      voltsTerms: need<(x: Record<string, unknown>) => { terms: unknown[]; caps: unknown[] }>('src/domain/bands', 'voltsTerms')!,
      settlingTerm: need<(h: number) => { terms: unknown[]; caps: unknown[] }>('src/domain/bands', 'settlingTerm')!,
      beyond12hTerm: need<() => { terms: unknown[]; caps: unknown[] }>('src/domain/bands', 'beyond12hTerm')!,
      tempcoTerm: need<(t: number, h: number) => { terms: unknown[]; caps: unknown[] }>('src/domain/bands', 'tempcoTerm')!,
      socFromVoltsBand: need<(v: number, b: unknown, c: number, t: number) => { terms: { lo: number; hi: number }[] }>('src/domain/bands', 'socFromVoltsBand')!,
      offsetUv: needValue<{ driftFieldPerC: number }>('src/domain/provenance', 'OFFSET_UV')!,
      gain: needValue<{ unverified: number }>('src/domain/provenance', 'CURRENT_GAIN')!,
    };
  })();

  (B ? it : it.skip)('RMS 8.83 points on 9 truths, worse than both baselines; the pre-registered adoption rule is NOT met (no post-zero truths)', () => {
    const shunt = fx.calibration.find((c) => c.shunt_micro_ohm != null)?.shunt_micro_ohm ?? null;
    const cal = { zeroed: false, shuntMicroOhm: shunt, deviceId: D733A };
    const shuntOhm = (shunt ?? 100) * 1e-6;
    const merge = (...bs: { terms: unknown[]; caps: unknown[] }[]) => ({ terms: bs.flatMap((b) => b.terms), caps: bs.flatMap((b) => b.caps) });
    const fTruths: FusionTruth[] = truths.map((x) => {
      const band = merge(B!.voltsTerms({ voltsCalibrated: false, volts: x.volts, isEma: false }), B!.settlingTerm(12), B!.beyond12hTerm(), B!.tempcoTerm(x.tempC, 12));
      const t = B!.socFromVoltsBand(x.volts, band, chem, x.tempC).terms[0];
      return { t: x.t, soc: x.soc, halfWidthPts: (t.lo + t.hi) / 2 };
    });
    // 65-minute readings: the board's Extrapolated (1) and SettledTerminal (3) readings with a measured temperature.
    const frozenAt = new Set(fx.estimator.filter((e) => e.last_ocv_temp_frozen).map((e) => e.last_ocv_epoch_true_s ?? e.last_ocv_epoch));
    const r65 = boardOcvOf(fx.estimator)
      .filter((b) => (b.method === 1 || b.method === 3) && b.temp_c != null && Number.isFinite(b.temp_c) && !frozenAt.has(b.epoch_s))
      .map((b) => ({ t: b.epoch_s, soc: 100 * socFromOcv(b.volts, chem, b.temp_c!) }))
      .sort((a, b) => a.t - b.t);
    const res = runFusion({
      steps, blind, truths: fTruths, readings65: r65, capacityAh: capAh,
      offsetBandA: (t) => B!.offsetBand(cal, t).a, driftAPerC: (B!.offsetUv.driftFieldPerC * 1e-6) / shuntOhm, gainFraction: B!.gain.unverified,
    });
    expect(res.predictions.length).toBe(9);
    const eF = res.predictions.map((p) => p.soc - p.truth);
    const covered = res.predictions.filter((p) => Math.abs(p.soc - p.truth) <= 2 * p.sd).length;
    // Zeroed reads on 733a: none, so no truth is post-zero.
    const zeroedFrom = fx.calibration.filter((c) => c.zeroed).map((c) => c.read_at).sort((a, b) => a - b)[0] ?? null;
    const postZero = zeroedFrom == null ? 0 : truths.slice(1).filter((x) => x.t > zeroedFrom).length;
    const v = adoptionRule({ fusion: eF, published: pubTail.slice(1), runningMean: runMean.slice(1), covered, postZeroTruths: postZero });
    dump.fusion = { eF, sd: res.predictions.map((p) => p.sd), offset: res.predictions.map((p) => p.offsetA), v, final: res.final, fTruths, r65: r65.length };
    const m = metric('soc.fusionRms', {
      algorithm: 'soc', unit: 'SoC points RMS', value: rms(eF), n: eF.length, direction: 'lower-is-better', inSample: false,
      evidence: 'time-ordered', baselineKey: 'soc.fusionRms', role: 'accuracy', fixture: F733,
      note: `Prequential: each truth predicted before it is assimilated. Against the published count ${v.vsPublished.diff?.toFixed(2)} [${v.vsPublished.ci?.lo.toFixed(2)}, ${v.vsPublished.ci?.hi.toFixed(2)}], against the running mean ${v.vsRunningMean.diff?.toFixed(2)} [${v.vsRunningMean.ci?.lo.toFixed(2)}, ${v.vsRunningMean.ci?.hi.toFixed(2)}]; ±2 sd band covers ${covered}/${eF.length} (Wilson ${wilsonLower(covered, eF.length)!.toFixed(3)}). Evaluation only; never shown.`,
    });
    metric('soc.fusionAdoptionMet', {
      algorithm: 'soc', unit: 'rule met (1) or not (0)', value: v.met ? 1 : 0, n: eF.length, direction: 'none', inSample: true,
      baselineKey: 'soc.fusionAdoptionMet', role: 'refusal', held: !v.met, fixture: F733, note: `Pre-registered (D27): ${v.reasons.join('; ')}.`,
    });
    expect(assertMetric(m)).toBeCloseTo(8.83, 1);
    // Worse than the running mean with an interval excluding 0; no better than the count.
    expect(v.vsRunningMean.ci!.lo).toBeGreaterThan(0);
    expect(v.vsPublished.ci!.lo).toBeLessThan(0);
    expect(v.met).toBe(false);
    expect(postZero).toBe(0);
    expect(v.reasons[0]).toBe(`only 0 post-zero 12-hour truths (needs ${ADOPTION_MIN_TRUTHS})`);
  });

  (B ? it.skip : it)('baseline mode: the B1.5 bands are absent, fusion is n/a', () => {
    // The same id as the branch metric above; held in a variable so the literal id appears once (harnessCore's uniqueness scan).
    const id = ['soc', 'fusionRms'].join('.');
    metricNA(id, { algorithm: 'soc', unit: 'SoC points RMS', direction: 'lower-is-better', inSample: false, evidence: 'time-ordered', baselineKey: id, role: 'accuracy', fixture: F733 });
    const rule = ['soc', 'fusionAdoptionMet'].join('.');
    metricNA(rule, { algorithm: 'soc', unit: 'rule met (1) or not (0)', direction: 'none', inSample: true, baselineKey: rule, role: 'refusal', fixture: F733 });
  });

  it('the adoption rule refuses on any single failed clause (synthetic, hand-built errors)', () => {
    const good = Array.from({ length: 25 }, (_, i) => (i % 2 ? 0.5 : -0.5));
    const bad = Array.from({ length: 25 }, (_, i) => (i % 2 ? 6 : -6));
    expect(adoptionRule({ fusion: good, published: bad, runningMean: bad, covered: 25, postZeroTruths: 25 }).met).toBe(true);
    expect(adoptionRule({ fusion: good, published: bad, runningMean: bad, covered: 25, postZeroTruths: 19 }).met).toBe(false);
    expect(adoptionRule({ fusion: good, published: good, runningMean: bad, covered: 25, postZeroTruths: 25 }).met).toBe(false);
    expect(adoptionRule({ fusion: good, published: bad, runningMean: good, covered: 25, postZeroTruths: 25 }).met).toBe(false);
    expect(adoptionRule({ fusion: good, published: bad, runningMean: bad, covered: 22, postZeroTruths: 25 }).met).toBe(false);
  });
});

afterAll(() => {
  if (DUMP) fs.writeFileSync(DUMP, JSON.stringify(dump, null, 1));
});
