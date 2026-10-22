/**
 * State-of-charge and coulomb-counter backtests on the real fixtures (plan B2.1: SOC-1 pins, SOC-9 fusion).
 *
 * ⚠️ THE TRUTH IS socTruth (test-support/backtest/truth.ts): socFromOcv(V12, chemistry, T12), refused on any
 * row without a valid temperature (D6: never assume 25 °C) and on the C20 refusals. On 733a that leaves 10
 * truths (#33-#82). The plan's "n = 13, RMS 5.90" read the three frozen rests (#91, #95, #102) at 25 °C and
 * #91 with no quiet-before rule; the binding truth refuses all three, so every pin is restated on n = 10 and
 * the old figures are reproduced once, for audit, below.
 *
 * ⚠️ LABELS (the OCV file's rule, applied the same way here). The published count, its replays and the running mean
 * are causal (nothing is fitted to the truths). The running mean has no constant anyone chose, so it is time-ordered
 * evidence. The count's constants (gains, capacity factor, the 1.2 µV/°C drift the fusion reads) were chosen by
 * people who had seen this car, so the count, its replays and the fusion are in-sample pins, and so is any PAIRED
 * difference with one of them on one side: one side is in-sample, so the difference is too. Only evidence rows may
 * be quoted as accuracy.
 *
 * ⚠️ TRUTH SATURATION. socFromOcv clamps at the table's ends, so a truth at exactly 0 or 100 % is a bound, not a
 * value. On 733a one truth is clamped: #73 (V12 at 25 °C above the flooded table's top point), so its error is a
 * bound (the published -1.3 is at most -1.3). Every SoC metric note names it (soc.truthSaturation).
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
import { bias, finite, INSUFFICIENT_N, mean, pairedDiff, pearson, rms, wilsonLower } from '../../test-support/backtest/metrics';
import { assertMetric, metric, metricNA } from '../../test-support/backtest/registry';
import { recordNeedsNewData, recordNote } from '../../test-support/backtest/report';
import {
  boardJumps, counterBlindSpans, counterSteps, replayCounter, type CounterStep,
} from '../../test-support/backtest/replay';
import { boardOcvOf, clockReliable, harnessRows, primaryRestsReaching, restsOf } from '../../test-support/backtest/rests';
import {
  ADOPTION_MIN_TRUTHS, adoptionRule, runFusion, type FusionInputs, type FusionTruth,
} from '../../test-support/backtest/socFusionEval';
import { socTruth, v12Truth } from '../../test-support/backtest/truth';
import { OCV_TABLE, socFromOcv } from '../../src/domain/chemistry';

const F733 = '441d644f733a_20260929_20261020';
const F7402 = '441d644f7402_20260925_20261002';
const D733A = '441d644f733a';
const DUMP = process.env.B21_DUMP_SOC;
const dump: Record<string, unknown> = {};

const fx = loadFixture(F733);
/** D20's ground-test window, read from the fixture's own GROUND_TEST annotation (provisional; to_s exclusive). */
const GT = fx.annotations.filter((a) => a.kind === 'GROUND_TEST');
const GT_FROM = GT[0].from_s;
const GT_TO = GT[0].to_s ?? Infinity;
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
/** Truths clamped at the table's 0 % or 100 % end: bounds, not values (header, TRUTH SATURATION). */
const SATURATED = truths.filter((x) => x.soc >= 100 - 1e-9 || x.soc <= 1e-9).map((x) => x.idx);
const SAT_NOTE = `Truth${SATURATED.length === 1 ? '' : 's'} clamped at a table end (a bound, not a value): ${SATURATED.map((i) => `#${i}`).join(', ') || 'none'}.`;
const mv = (pts: number | null | undefined) => (pts == null ? 'n/a' : `${(pts * MV_PER_POINT).toFixed(1)} mV`);
const published = truths.map((x) => publishedAt(x.t)! - x.soc);
const runMean = runningMeanOfEarlierTruths(truths.map((x) => ({ t: x.t, truth: x.soc }))).map((p, i) => (p == null ? null : p - truths[i].soc));
/** The same truths, with the first (which has no running mean) dropped from both. */
const pubTail = published.map((e, i) => (i === 0 ? null : e));

const steps = counterSteps(fx);
const blind = counterBlindSpans(fx);

/** How far either side of a blind span the logged steps are averaged to size it, s. */
const BLIND_SIZE_WINDOW_S = 300;
/**
 * The blind spans (counterBlindSpans) inside [a, b], each with the current the counter saw around it (the
 * time-weighted mean of the steps within BLIND_SIZE_WINDOW_S before and after, A; a running engine swings
 * -30..+20 A between 10 s rows, so one row either side is not a size) and the charge that current would carry
 * across the span, in points of capacity: the size of what the held count missed, as far as the rows can say.
 */
function blindInside(a: number, b: number) {
  return blind.filter((x) => x.t0 < b && x.t1 > a).map((x) => {
    const near = steps.filter((s) => (s.t1 <= x.t0 && s.t0 >= x.t0 - BLIND_SIZE_WINDOW_S) || (s.t0 >= x.t1 && s.t1 <= x.t1 + BLIND_SIZE_WINDOW_S));
    const w = near.reduce((q, s) => q + (s.t1 - s.t0), 0);
    const amps = near.reduce((q, s) => q + s.amps * (s.t1 - s.t0), 0) / w;
    const secs = Math.min(b, x.t1) - Math.max(a, x.t0);
    // The upper reading: the row at the span's start held for the whole span (one 10 s row of a running engine).
    const ampsStart = rows.find((r) => r.epoch_s === x.t0)?.amps ?? null;
    return {
      t0: x.t0, secs, amps, pts: (amps * secs) / 3600 / capAh * 100,
      ampsStart, ptsStart: ampsStart == null ? null : (ampsStart * secs) / 3600 / capAh * 100,
    };
  });
}

/**
 * Counter re-anchored at truth k-1, run (as-built current, firmware policy, no other anchor) to truth k.
 *
 * ⚠️ AS-BUILT EMULATION, NOT B1.2's SCORER CONTRACT. counterBlindSpans says a scorer skips the counter from a blind
 * span's start until the next accepted anchor. This function deliberately counts straight through them (the count
 * is held across a span, as the firmware's is), because it emulates the board. Each interval's blind spans are
 * reported (blindSpans, blindPts); on 733a three intervals hold one 6-7 minute span each while charging, and the
 * contract-following figures (those intervals skipped) are reported beside every pin built on this (see
 * soc.counterBlindSpans).
 */
function counterOnly(st: readonly CounterStep[]) {
  return truths.slice(1).map((b, i) => {
    const a = truths[i];
    const rep = replayCounter(st, [], { capacityAh: capAh, start: { t: a.t, soc: a.soc }, clamp: false });
    const inside = st.filter((s) => s.t0 >= a.t && s.t1 <= b.t);
    const bl = blindInside(a.t, b.t);
    return {
      from: a.idx, to: b.idx, secs: b.t - a.t, count: rep.at(b.t)!,
      qChgAs: inside.reduce((s, x) => s + Math.max(0, x.amps) * (x.t1 - x.t0), 0),
      predictedChange: rep.at(b.t)! - a.soc, actualChange: b.soc - a.soc, err: rep.at(b.t)! - b.soc,
      blindSpans: bl, blindPts: bl.reduce((s, x) => s + x.pts, 0),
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
    // Saturation: #73 alone sits at the table's 100 % end; its V12 at 25 °C is above the top point.
    expect(SATURATED).toEqual([73]);
    const t73 = truths.find((x) => x.idx === 73)!;
    expect(t73.soc).toBe(100);
    expect(published[truths.indexOf(t73)]).toBeCloseTo(-1.3, 1);
    recordNote({
      id: 'soc.truthSaturation', algorithm: 'soc',
      text: `${SAT_NOTE} socTruth = socFromOcv(V12, ${chem}, T12) clamps at the table's ends, so #73's truth is "at least 100 %" and the published error there (${published[truths.indexOf(t73)].toFixed(2)}) is an upper bound on the error. Every SoC RMS on 733a includes it. For B3.2: a truth at a table end should carry a one-sided flag rather than a value.`,
    });
  });
});

describe('the published count against the truths (in-sample regression pins)', () => {
  it('n = 10: RMS 5.70 points (45.6 mV), mean +4.19 points', () => {
    const m = metric('soc.publishedRms', {
      algorithm: 'soc', unit: 'SoC points RMS', value: rms(published), n: published.length, direction: 'lower-is-better', inSample: true,
      baselineKey: 'soc.publishedRms', role: 'accuracy', fixture: F733,
      note: `samples.soc at engine stop + 12 h against socTruth. Mean ${bias(published)!.toFixed(2)} points; ${(rms(published)! * MV_PER_POINT).toFixed(1)} mV of OCV at ${MV_PER_POINT} mV/point. ${SAT_NOTE} The plan's n = 13 / 5.90 / +1.92 read three frozen truths at 25 °C (refused under D6).`,
    });
    expect(assertMetric(m)).toBeCloseTo(5.7018, 3);
    expect(bias(published)!).toBeCloseTo(4.1931, 3);
    dump.published = published;
  });

  it('running mean of earlier truths (no counting at all): n = 9, RMS 4.93 points; the count is no better: +0.99 [-3.04, +5.04] (paired; an in-sample pin, as the count is)', () => {
    const rmM = metric('soc.runningMeanRms', {
      algorithm: 'soc', unit: 'SoC points RMS', value: rms(runMean), n: finite(runMean).length, direction: 'lower-is-better',
      inSample: false, evidence: 'time-ordered', baselineKey: 'soc.runningMeanRms', role: 'accuracy', fixture: F733,
      note: `Each truth predicted by the mean of the truths before it: the no-information baseline every counter must beat. ${mv(rms(runMean))} of OCV at ${MV_PER_POINT} mV/point. ${SAT_NOTE}`,
    });
    const pd = pairedDiff(pubTail, runMean);
    const pdM = metric('soc.publishedVsRunningMean', {
      algorithm: 'soc', unit: 'SoC points (RMS difference)', value: pd.diff, ci: pd.ci, n: pd.n, direction: 'lower-is-better',
      inSample: true, baselineKey: 'soc.publishedVsRunningMean', role: 'accuracy', fixture: F733,
      note: `RMS(published) - RMS(running mean) on the same 9 truths (${mv(pd.diff)}; interval ${mv(pd.ci?.lo)} to ${mv(pd.ci?.hi)}); both causal; bootstrap over truths. Negative would mean the count has skill. In-sample: the count's constants were chosen on this car, so the difference is a pin like the count's RMS (the OCV file's rule). ${SAT_NOTE}`,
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
    const clean = co.filter((c) => c.blindSpans.length === 0);
    const rClean = pearson(clean.map((c) => c.predictedChange), clean.map((c) => c.actualChange))!;
    const m = metric('soc.dayToDayCorrelation', {
      algorithm: 'soc', unit: 'Pearson r', value: r, n: co.length, direction: 'higher-is-better', inSample: true,
      baselineKey: 'soc.dayToDayCorrelation', role: 'accuracy', fixture: F733,
      note: `Counter re-anchored at each truth and run to the next (as-built current, firmware policy, no other anchor). As-built: the count is held through ${co.length - clean.length} blind spans rather than those intervals being skipped; on the ${clean.length} blind-free intervals r = ${rClean.toFixed(2)} (soc.counterBlindSpans). The plan's +0.12 was on 12 intervals of the pre-D6 truth.`,
    });
    dump.counterOnly = co;
    expect(assertMetric(m)).toBeCloseTo(-0.247, 2);
    // Counter-only drift between truths, in points (733a, as-built current, unzeroed).
    expect(co.map((c) => Math.round(c.err * 10) / 10)).toEqual([-4.1, -8.8, 10.2, -2.2, 3.2, 4.4, -13.3, 5.4, 6.7]);

    // ⚠️ BLIND SPANS (counterOnly's header). The as-built emulation counts through them; B1.2's scorer contract
    // would skip those intervals. Exactly three intervals hold one, each a single 6-7 minute span while charging:
    // 2026-10-03T18:35Z, 2026-10-05T16:29Z and 2026-10-11T20:05Z (the 0.31.0 OTA).
    const withBlind = co.filter((c) => c.blindSpans.length > 0);
    expect(withBlind.map((c) => `${c.from}-${c.to}`)).toEqual(['33-45', '45-50', '71-73']);
    expect(withBlind.map((c) => c.blindSpans.length)).toEqual([1, 1, 1]);
    expect(withBlind.map((c) => new Date(c.blindSpans[0].t0 * 1000).toISOString().slice(0, 16))).toEqual(['2026-10-03T18:35', '2026-10-05T16:29', '2026-10-11T20:05']);
    expect(withBlind.map((c) => c.blindSpans[0].secs)).toEqual([425, 434, 386]);
    // What the held count missed: 0.01-0.31 point at the 5-minute mean current around each span, at most 0.5, 1.6
    // and 2.6 points if the span-start row's current (2.1, 6.5, 11.9 A) had flowed throughout. Either way smaller
    // than each interval's drift (-4.1, -8.8, -13.3).
    expect(withBlind.map((c) => +c.blindPts.toFixed(2))).toEqual([0.01, 0.09, 0.31]);
    expect(withBlind.map((c) => +c.blindSpans[0].ptsStart!.toFixed(1))).toEqual([0.5, 1.6, 2.6]);
    expect(withBlind.every((c) => Math.abs(c.blindSpans[0].ptsStart!) < Math.abs(c.err))).toBe(true);
    // Contract-following sensitivity: those three intervals skipped.
    expect(clean.length).toBe(6);
    // The sign flips: r = +0.56 on the 6 blind-free intervals against -0.25 on all 9. On n = 6 the Fisher 95 %
    // interval is about [-0.47, +0.94], so it is no evidence of skill either way; but the 9-interval r is not robust
    // to the contract, and the note says so.
    expect(rClean).toBeCloseTo(0.555, 2);
    const z = Math.atanh(rClean);
    const zHalf = 1.96 / Math.sqrt(clean.length - 3);
    const rCi = [Math.tanh(z - zHalf), Math.tanh(z + zHalf)];
    expect(rCi[0]).toBeLessThan(0);
    dump.counterOnlyClean = { r: rClean, rCi, from: clean.map((c) => c.from) };
    recordNote({
      id: 'soc.counterBlindSpans', algorithm: 'soc',
      text: `Counter-only intervals are an as-built emulation: the count is held through counterBlindSpans rather than the interval being skipped (B1.2's scorer contract). Three of 9 hold one span each: ${withBlind.map((c) => `#${c.from}->#${c.to} ${new Date(c.blindSpans[0].t0 * 1000).toISOString().slice(0, 16)}Z ${c.blindSpans[0].secs} s (${c.blindPts.toFixed(2)} point at the 5-minute mean ${c.blindSpans[0].amps.toFixed(2)} A; ${c.blindSpans[0].ptsStart!.toFixed(1)} points if the span-start ${c.blindSpans[0].ampsStart!.toFixed(1)} A flowed throughout; drift ${c.err.toFixed(1)})`).join('; ')}. Following the contract (those skipped), n = ${clean.length}: day-to-day r ${rClean.toFixed(2)} (Fisher 95 % ${rCi[0].toFixed(2)} to ${rCi[1].toFixed(2)}; against ${r.toFixed(2)} on 9: the sign is not robust to the contract, and neither is evidence of skill), drift ${clean.map((c) => c.err.toFixed(1)).join(', ')} points (x ${MV_PER_POINT} mV/point). In-sample.`,
    });
  });

  it('the rail fault, removed: the as-built replay scores the same 5.7 points on the scorable truths, because the fault comes after all of them', () => {
    const start = rows.find((r) => r.soc != null && r.epoch_s > truths[0].t - 6 * 3600)!;
    const anchors = boardJumps(fx).filter((j) => !j.railOrBurst);
    const asBuilt = replayCounter(counterSteps(fx, { tempSource: 'logged' }), anchors, { capacityAh: capAh, start: { t: start.epoch_s, soc: start.soc! * 100 } });
    const e = truths.map((x) => asBuilt.at(x.t)! - x.soc);
    const m = metric('soc.railRemovedReplayRms', {
      algorithm: 'soc', unit: 'SoC points RMS', value: rms(e), n: e.length, direction: 'lower-is-better', inSample: true,
      baselineKey: 'soc.railRemovedReplayRms', role: 'accuracy', fixture: F733,
      note: `Firmware counter replayed from the 0.1 A logged rows (charge-purpose rows, RAIL and GROUND_TEST among them, contribute nothing) with the board's own visible anchors, the rail/boot-burst jumps dropped. ${mv(rms(e))} of OCV at ${MV_PER_POINT} mV/point. ${SAT_NOTE} The plan's 9.1 came from #91 and #95, which are temperature-invalid and inside the ground-test window: not scorable.`,
    });
    dump.railRemoved = e;
    expect(Math.abs(assertMetric(m) - rms(published)!)).toBeLessThan(0.5);
    // The claim itself, checked directly: every rail/boot-burst jump the replay drops comes after the last truth,
    // so dropping them cannot move any scored figure (the identical RMS above is the consequence, not the proof).
    const dropped = boardJumps(fx).filter((j) => j.railOrBurst);
    expect(dropped.length).toBeGreaterThan(0);
    expect(dropped.every((j) => j.t > truths[truths.length - 1].t)).toBe(true);
    // The window is the fixture's one GROUND_TEST annotation: 2026-10-18T02:50Z to 2026-10-20T05:00Z (D20, provisional).
    expect(GT.length).toBe(1);
    expect([GT_FROM, GT_TO]).toEqual([Date.UTC(2026, 9, 18, 2, 50) / 1000, Date.UTC(2026, 9, 20, 5, 0) / 1000]);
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

/* ------------------------------------------------------------ charge in each interval from the board's trip totals */

/**
 * An interval's trip coverage is complete when the charge the trip reads could not see or could not place is at
 * most this fraction of the charge they did place. The logged rows are only a proxy for where charge happened:
 * over the five unbroken 0.30.x read gaps longer than 3 h carrying more than 3,000 A.s they agree with the trip
 * increments to 1.5 % in total (50,348 vs 49,623 A.s; individually 0.2-10 %). The 5 % was chosen by B2.1's fixer
 * AFTER seeing the data, so its sensitivity is reported beside the verdict (soc.etaFitTripTotalsRefused).
 */
const TRIP_COVERAGE_TOL = 0.05;
/** A gap whose unseen charge is estimated from the logged rows may hold at most this much time with no logged row. */
const TRIP_MAX_BLIND_S = 120;

interface TripCoverage {
  from: number; to: number;
  /** Charge (A.s) the trip reads place in this interval: per-read increments, the first read after a reset in full. */
  chargeAs: number;
  /** Charge (A.s, from the logged rows) the reads could not see (before a reset) or could not place (a gap across a truth). */
  unplacedAs: number;
  blindS: number;
  /** Gaps that span more than one truth: the intervals inside them have no trip read at all. */
  spanned: boolean;
  complete: boolean;
}

/**
 * The firmware's trip accumulator (Soc.h sample()) integrates every positive full-rate amp into trip_chg_as and is
 * zeroed only by resetTrip() - at learn() on a settled rest, at startTrip() when no trip is open, and by a reboot -
 * never at a 12-hour truth. So a trip total is NOT the charge of one interval: one trip ran from 2026-10-07T16:39Z
 * to 2026-10-10T00:41Z across three intervals. Each read's INCREMENT over the previous read of the same trip
 * (same reboot count, both totals non-decreasing in size) is given to the interval in which it was read; the first
 * read after a reset contributes its whole value. What the reads cannot account for is estimated from the logged
 * rows (positive current only, as the trip integrates it):
 *   - across a reset: the charge between the last read and the reset is never read. Estimated as the gap's logged
 *     charge less the new trip's first read (on the earlier side of a truth, all of the gap's logged charge there);
 *   - a continuing gap across a truth: the increment goes to the side holding more logged charge, and the smaller
 *     side's logged charge counts as unplaced on both intervals.
 * An interval is complete when unplaced <= TRIP_COVERAGE_TOL x placed, the unseen gaps hold <= TRIP_MAX_BLIND_S of
 * time with no logged row, and no read gap spans it entirely.
 */
function tripCoverage(): TripCoverage[] {
  const tl = truths.map((x) => x.t);
  const iv = (t: number) => tl.filter((x) => x < t).length; // interval k is (tl[k-1], tl[k]]
  const pos = steps.filter((x) => x.amps > 0);
  const logged = (a: number, b: number) => pos.reduce((s, x) => s + x.amps * Math.max(0, Math.min(b, x.t1) - Math.max(a, x.t0)), 0);
  const blindIn = (a: number, b: number) => blind.reduce((s, x) => s + Math.max(0, Math.min(b, x.t1) - Math.max(a, x.t0)), 0);
  const n = tl.length + 1;
  const charge = new Array<number>(n).fill(0);
  const unplaced = new Array<number>(n).fill(0);
  const blindS = new Array<number>(n).fill(0);
  const spanned = new Array<boolean>(n).fill(false);
  const reads = [...fx.estimator].filter((e) => e.trip_chg_as != null && e.trip_dsg_as != null).sort((x, y) => x.read_at - y.read_at);
  for (let i = 1; i < reads.length; i++) {
    const p = reads[i - 1];
    const q = reads[i];
    const a = p.read_at;
    const b = q.read_at;
    const cont = q.reboots === p.reboots && q.trip_chg_as! >= p.trip_chg_as! - 1e-6 && q.trip_dsg_as! <= p.trip_dsg_as! + 1e-6;
    const cross = tl.filter((t) => t > a && t <= b);
    if (cross.length > 1) { for (let k = iv(a); k <= iv(b); k++) spanned[k] = true; continue; }
    if (cont) {
      const inc = q.trip_chg_as! - p.trip_chg_as!;
      if (cross.length === 0) { charge[iv(b)] += inc; continue; }
      const t = cross[0];
      const lb = logged(a, t);
      const la = logged(t, b);
      charge[la >= lb ? iv(b) : iv(a)] += inc;
      for (const k of [iv(a), iv(b)]) { unplaced[k] += Math.min(lb, la); blindS[k] += blindIn(a, b); }
    } else {
      charge[iv(b)] += q.trip_chg_as!;
      if (cross.length === 0) {
        unplaced[iv(b)] += Math.max(0, logged(a, b) - q.trip_chg_as!);
        blindS[iv(b)] += blindIn(a, b);
      } else {
        const t = cross[0];
        unplaced[iv(a)] += logged(a, t);
        unplaced[iv(b)] += Math.max(0, logged(t, b) - q.trip_chg_as!);
        for (const k of [iv(a), iv(b)]) blindS[k] += blindIn(a, b);
      }
    }
  }
  return truths.slice(1).map((x, j) => {
    const k = j + 1;
    const complete = !spanned[k] && charge[k] > 0 && unplaced[k] <= TRIP_COVERAGE_TOL * charge[k] && blindS[k] <= TRIP_MAX_BLIND_S;
    return { from: truths[j].idx, to: x.idx, chargeAs: charge[k], unplacedAs: unplaced[k], blindS: blindS[k], spanned: spanned[k], complete };
  });
}

/** r_j = c secs/1800 + d q/1800 (no intercept), d = eta0 - eta; eta0 0.88 (study 6.5). */
function etaFit(co: readonly { secs: number; err: number }[], q: readonly number[]) {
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
}
/** A two-parameter fit is recorded only with INSUFFICIENT_N (3) residual degrees of freedom: n - 2 >= 3. */
const ETA_MIN_INTERVALS = INSUFFICIENT_N + 2;

describe('charge efficiency (critic gap): re-fit on the board\'s full-rate trip totals - recorded, not gated', () => {
  const co = counterOnly(steps);
  const cov = tripCoverage();

  it('trip charge is placed per read, not per trip: the 10-07..10-10 trip is split over its three intervals', () => {
    expect(cov.map((c) => `${c.from}-${c.to}`)).toEqual(co.map((c) => `${c.from}-${c.to}`));
    // Every interval has trip reads (no read gap spans a whole interval).
    expect(cov.every((c) => !c.spanned && c.chargeAs > 0)).toBe(true);
    // The trip that ran without a reset from 2026-10-07T16:39Z to 2026-10-10T00:41Z (74,160 A.s in all) now lands in
    // #55->#63, #63->#68 and #68->#71 by its reads, each within 12 % of that interval's logged charge.
    const byKey = (f: number) => cov.find((c) => c.from === f)!;
    for (const [f, q] of [[55, co[3].qChgAs], [63, co[4].qChgAs], [68, co[5].qChgAs]] as const) {
      expect([f, Math.abs(byKey(f).chargeAs / q - 1) < 0.12]).toEqual([f, true]);
    }
    // The coverage rule (TRIP_MAX_BLIND_S, and TRIP_COVERAGE_TOL - chosen AFTER seeing the data, as its header
    // says, so its sensitivity is reported in soc.etaFitTripTotalsRefused): 4 of the 9 intervals are complete.
    expect(cov.filter((c) => c.complete).map((c) => c.from)).toEqual([33, 45, 50, 55]);
    recordNote({
      id: 'soc.tripCoverage', algorithm: 'soc',
      text: `Trip charge per interval (A.s), placed by per-read increments, with the charge the reads could not see or place (estimated from the logged rows): ${cov.map((c) => `#${c.from}->#${c.to} ${c.chargeAs.toFixed(0)} (unplaced ${c.unplacedAs.toFixed(0)}, ${c.complete ? 'complete' : 'INCOMPLETE'})`).join('; ')}. From 0.31.0 (#71 on; firmware c5f5789, audit #18) trip_chg_as integrates the full-rate current mean rather than one conversion per pass, and reads well below the logged rows: a different quantity from the 0.30.x totals.`,
    });
    dump.tripCoverage = cov;
  });

  it('the joint (offset, efficiency) fit: logged rows on all 9 intervals; trip totals refused (n/a) for too few complete intervals', () => {
    const logged = etaFit(co, co.map((c) => c.qChgAs));
    // B1.2's blind-span contract: the same fit on the 6 intervals with no blind span (counterOnly's header).
    const cleanCo = co.filter((c) => c.blindSpans.length === 0);
    const loggedClean = etaFit(cleanCo, cleanCo.map((c) => c.qChgAs));
    const m = metric('soc.etaFitLoggedRows', {
      algorithm: 'soc', unit: 'charge efficiency', value: logged.eta, n: co.length, direction: 'none', inSample: true, baselineKey: 'soc.etaFitLoggedRows',
      role: 'derivation', fixture: F733,
      note: `Not gated. Joint fit of the 9 counter-only interval errors on (time, charge from the logged 0.1 A rows): efficiency ${logged.eta.toFixed(2)} ± ${logged.seEta.toFixed(2)}, constant offset ${logged.cMa.toFixed(0)} mA, parameter correlation ${logged.corr.toFixed(2)}. As-built: 3 intervals count through a blind span; on the ${cleanCo.length} without one, ${loggedClean.eta.toFixed(2)} ± ${loggedClean.seEta.toFixed(2)} (correlation ${loggedClean.corr.toFixed(2)}). The study's 1.53 ± 0.62 was on 12 intervals of the pre-D6 truth; unidentifiable either way.`,
    });
    dump.etaClean = loggedClean;
    expect(loggedClean.corr).toBeLessThan(-0.9);  // still unidentifiable without the blind-span intervals
    expect(Number.isFinite(assertMetric(m))).toBe(true);
    const ok = cov.map((c, j) => (c.complete ? j : -1)).filter((j) => j >= 0);
    const sub = ok.map((j) => co[j]);
    const trip = etaFit(sub, ok.map((j) => cov[j].chargeAs));
    const loggedSub = etaFit(sub, sub.map((c) => c.qChgAs));
    // Sensitivity: at twice the tolerance, which intervals would count, and what would that fit say?
    const ok2 = cov.map((c, j) => (!c.spanned && c.blindS <= TRIP_MAX_BLIND_S && c.unplacedAs <= 2 * TRIP_COVERAGE_TOL * c.chargeAs ? j : -1)).filter((j) => j >= 0);
    const trip2 = etaFit(ok2.map((j) => co[j]), ok2.map((j) => cov[j].chargeAs));
    expect(ok2.map((j) => co[j].from)).toEqual([33, 45, 50, 55, 63]);
    dump.eta = { logged, trip, loggedSub, ok, cov, ok2, trip2 };
    expect(ok.length).toBeLessThan(ETA_MIN_INTERVALS);
    // Refused: only 4 complete intervals, under the 5 a two-parameter fit needs. Recorded with no value
    // ('insufficient') and the reason. B2.5: not metricNA - n/a means an entry point absent at the main
    // commit (C21), and record-baseline refuses n/a in any non-main column, so the batch1 column could not
    // be recorded. The value stays withheld either way; no figure is published.
    const reason = `only ${ok.length} of ${cov.length} intervals have complete trip coverage (TRIP_COVERAGE_TOL ${TRIP_COVERAGE_TOL}); a two-parameter fit needs ${ETA_MIN_INTERVALS}`;
    const withheld = metric('soc.etaFitTripTotals', {
      algorithm: 'soc', unit: 'charge efficiency', value: null, n: ok.length, direction: 'none', inSample: true, baselineKey: 'soc.etaFitTripTotals',
      role: 'derivation', fixture: F733, note: `withheld: ${reason}`,
    });
    expect([withheld.status, withheld.value]).toEqual(['insufficient', null]);
    recordNote({
      id: 'soc.etaFitTripTotalsRefused', algorithm: 'soc',
      text: `soc.etaFitTripTotals is withheld: ${reason}. For audit only, not a figure: on those ${ok.length} intervals (#${sub.map((c) => `${c.from}->#${c.to}`).join(', #')}) the trip totals give ${trip.eta.toFixed(2)} ± ${trip.seEta.toFixed(2)} and the logged rows ${loggedSub.eta.toFixed(2)} ± ${loggedSub.seEta.toFixed(2)}. Sensitivity: at ${2 * TRIP_COVERAGE_TOL} #63->#68 (unplaced ${(100 * cov[4].unplacedAs / cov[4].chargeAs).toFixed(1)} %) would join, and the ${ok2.length}-interval trip fit would read ${trip2.eta.toFixed(2)} ± ${trip2.seEta.toFixed(2)} (parameter correlation ${trip2.corr.toFixed(2)}): unidentifiable either way. The earlier 0.77 ± 0.23 attributed each whole trip to the interval of its last read (74,160 A.s to #68->#71 and none to #55->#63 or #63->#68): an artefact, withdrawn.`,
    });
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
    const base: FusionInputs = {
      steps, blind, truths: fTruths, readings65: r65, capacityAh: capAh,
      offsetBandA: (t) => B!.offsetBand(cal, t).a, driftAPerC: (B!.offsetUv.driftFieldPerC * 1e-6) / shuntOhm, gainFraction: B!.gain.unverified,
    };
    const res = runFusion(base);
    expect(res.predictions.length).toBe(9);
    const eF = res.predictions.map((p) => p.soc - p.truth);
    const covered = res.predictions.filter((p) => Math.abs(p.soc - p.truth) <= 2 * p.sd).length;
    // Zeroed reads on 733a: none, so no truth is post-zero.
    const zeroedFrom = fx.calibration.filter((c) => c.zeroed).map((c) => c.read_at).sort((a, b) => a - b)[0] ?? null;
    // Every evaluated truth goes in, pre-zero ones included; the rule filters to the post-zero subset itself.
    const pubT = pubTail.slice(1);
    const rmT = runMean.slice(1);
    const v = adoptionRule({
      zeroedFrom,
      truths: res.predictions.map((p, i) => ({
        t: p.t, fusionErr: eF[i], publishedErr: pubT[i], runningMeanErr: rmT[i], covered: Math.abs(p.soc - p.truth) <= 2 * p.sd,
      })),
    });
    const postZero = v.postZeroTruths;
    const all = v.allTruths;
    dump.fusion = { eF, sd: res.predictions.map((p) => p.sd), offset: res.predictions.map((p) => p.offsetA), v, final: res.final, fTruths, r65: r65.length };
    const m = metric('soc.fusionRms', {
      algorithm: 'soc', unit: 'SoC points RMS', value: rms(eF), n: eF.length, direction: 'lower-is-better', inSample: true,
      baselineKey: 'soc.fusionRms', role: 'accuracy', fixture: F733,
      note: `${mv(rms(eF))} of OCV at ${MV_PER_POINT} mV/point. ${SAT_NOTE} In-sample although prequential: its drift noise is B1.5's 1.2 µV/°C, fitted on this board, and it integrates the count's firmware constants. Prequential: each truth predicted before it is assimilated. On all ${all.n} (pre-zero) truths, for information: against the published count ${all.vsPublished.diff?.toFixed(2)} [${all.vsPublished.ci?.lo.toFixed(2)}, ${all.vsPublished.ci?.hi.toFixed(2)}], against the running mean ${all.vsRunningMean.diff?.toFixed(2)} [${all.vsRunningMean.ci?.lo.toFixed(2)}, ${all.vsRunningMean.ci?.hi.toFixed(2)}]; ±2 sd band covers ${covered}/${eF.length} (Wilson ${wilsonLower(covered, eF.length)!.toFixed(3)}). Evaluation only; never shown.`,
    });
    metric('soc.fusionAdoptionMet', {
      algorithm: 'soc', unit: 'rule met (1) or not (0)', value: v.met ? 1 : 0, n: eF.length, direction: 'none', inSample: true,
      baselineKey: 'soc.fusionAdoptionMet', role: 'refusal', held: !v.met, fixture: F733, note: `Pre-registered (D27): ${v.reasons.join('; ')}.`,
    });
    expect(assertMetric(m)).toBeCloseTo(8.83, 1);
    // On all 9 (pre-zero) truths, information only: no better than the count, and worse than the running mean with
    // an interval excluding 0 - but ONLY UNDER THIS NOISE MODEL (gain and drift added in quadrature per step). The
    // lower bound is +0.04 points; with the drift tied to each interval's temperature range it includes 0 (the
    // sensitivity below). So the 'excluding 0' is a property of the evaluated model, not a finding about fusion.
    expect(all.n).toBe(9);
    expect(all.vsPublished.n).toBe(9);
    expect(all.vsRunningMean.n).toBe(9);
    expect(all.covered).toBe(covered);
    expect(all.vsRunningMean.ci!.lo).toBeGreaterThan(0);  // model-specific (per-step quadrature), see above
    expect(all.vsPublished.ci!.lo).toBeLessThan(0);
    // The rule itself sees no truth at all: none is post-zero, so every clause fails.
    expect(v.met).toBe(false);
    expect(postZero).toBe(0);
    expect(v.n).toBe(0);
    expect(v.reasons[0]).toBe(`only 0 post-zero 12-hour truths (needs ${ADOPTION_MIN_TRUTHS})`);
    expect(v.reasons.length).toBe(4);

    // ⚠️ NOISE-MODEL SENSITIVITY (socFusionEval header, "the per-step quadrature"). The evaluated filter adds the gain
    // and drift sigmas in quadrature per step; B1.5's bounds are linear in throughput and in the temperature range.
    // The same filter with each term tied to its interval instead:
    const effFraction = needValue<number>('src/domain/provenance', 'CHARGE_EFF_FRACTION')!;
    const variant = (extra: Partial<FusionInputs>) => {
      const r = runFusion({ ...base, ...extra });
      const e = r.predictions.map((p) => p.soc - p.truth);
      const vr = pairedDiff(e, rmT);
      const vp = pairedDiff(e, pubT);
      return {
        rms: rms(e)!, covered: r.predictions.filter((p) => Math.abs(p.soc - p.truth) <= 2 * p.sd).length,
        sdMedian: [...r.predictions.map((p) => p.sd)].sort((a, b) => a - b)[4],
        vsRunningMean: { diff: vr.diff!, lo: vr.ci!.lo, hi: vr.ci!.hi }, vsPublished: { diff: vp.diff!, lo: vp.ci!.lo, hi: vp.ci!.hi },
      };
    };
    const sens = {
      evaluated: variant({}),
      effPerStep: variant({ efficiency: { fraction: effFraction, model: 'per-step' } }),
      effSinceTruth: variant({ efficiency: { fraction: effFraction, model: 'since-truth' } }),
      rangeDrift: variant({ driftModel: 'range-since-truth' }),
      allSinceTruth: variant({ driftModel: 'range-since-truth', gainModel: 'since-truth', efficiency: { fraction: effFraction, model: 'since-truth' } }),
    };
    // The two treatments of each term, per inter-truth interval (1 sigma; a bound read as 2 sigma): quadrature over
    // the steps against the linear bound over the interval.
    const termsPerInterval = fTruths.slice(1).map((b, i) => {
      const a = fTruths[i];
      const ins = steps.filter((x) => x.t0 >= a.t && x.t1 <= b.t);
      const temps = ins.filter((x) => x.tempC != null && Number.isFinite(x.tempC));
      let sqDrift = 0;
      for (let k = 1; k < temps.length; k++) sqDrift += ((base.driftAPerC * Math.abs(temps[k].tempC! - temps[k - 1].tempC!)) / 2) ** 2;
      const range = temps.length ? Math.max(...temps.map((x) => x.tempC!)) - Math.min(...temps.map((x) => x.tempC!)) : 0;
      const ptsOf = (ah: number) => ((effFraction * ah) / capAh * 100) / 2;
      const chg = ins.map((x) => (Math.max(0, x.amps) * (x.t1 - x.t0)) / 3600);
      return {
        driftQuadMa: 1000 * Math.sqrt(sqDrift), driftLinearMa: (1000 * base.driftAPerC * range) / 2, rangeC: range,
        effQuadPts: Math.sqrt(chg.reduce((q, c) => q + ptsOf(c) ** 2, 0)), effLinearPts: ptsOf(chg.reduce((q, c) => q + c, 0)),
      };
    });
    dump.fusionTerms = termsPerInterval;
    const span = (k: keyof (typeof termsPerInterval)[number]) => [Math.min(...termsPerInterval.map((x) => x[k])), Math.max(...termsPerInterval.map((x) => x[k]))];
    expect(span('driftQuadMa').map(Math.round)).toEqual([54, 91]);
    expect(span('driftLinearMa').map(Math.round)).toEqual([184, 249]);
    expect(span('rangeC').map(Math.round)).toEqual([31, 41]);
    expect(span('effQuadPts').map((x) => +x.toFixed(2))).toEqual([0.03, 0.05]);
    expect(span('effLinearPts').map((x) => +x.toFixed(1))).toEqual([0.5, 0.9]);
    dump.fusionSensitivity = sens;
    expect(sens.evaluated.rms).toBeCloseTo(assertMetric(m)!, 9);
    // Efficiency (B1.5 ±0.10 of charge Ah, 2 sigma): per step in quadrature it vanishes (the header's old
    // "8.8277 both ways"); tied to each interval's charge it is still negligible here, because the drift dominates.
    expect(sens.effPerStep.rms).toBeCloseTo(8.8277, 3);
    expect(sens.effSinceTruth.rms).toBeCloseTo(8.8214, 3);
    // Drift tied to the interval's temperature range (B1.5's linear |dT| bound): RMS 9.22, and the comparison with
    // the running mean, +4.30 [-0.93, +7.61], no longer excludes 0.
    expect(sens.rangeDrift.rms).toBeCloseTo(9.2247, 3);
    expect(sens.rangeDrift.vsRunningMean.diff).toBeCloseTo(4.296, 2);
    expect(sens.rangeDrift.vsRunningMean.lo).toBeLessThan(0);
    expect(sens.allSinceTruth.vsRunningMean.lo).toBeLessThan(0);
    // Every variant covers 9 of 9, and none beats either baseline on its point estimate.
    for (const x of Object.values(sens)) {
      expect(x.covered).toBe(9);
      expect(x.vsRunningMean.diff).toBeGreaterThan(0);
      expect(x.vsPublished.diff).toBeGreaterThan(0);
    }
    const f = (x: { diff: number; lo: number; hi: number }) => `${x.diff >= 0 ? '+' : ''}${x.diff.toFixed(2)} [${x.lo.toFixed(2)}, ${x.hi.toFixed(2)}]`;
    recordNote({
      id: 'soc.fusionNoiseSensitivity', algorithm: 'soc',
      text: `SOC-9 fusion on 733a's 9 pre-zero truths, process-noise sensitivity (in-sample, evaluation only; points, x ${MV_PER_POINT} mV/point). `
        + Object.entries(sens).map(([k, x]) => `${k}: RMS ${x.rms.toFixed(2)} (${(x.rms * MV_PER_POINT).toFixed(0)} mV), median sd ${x.sdMedian.toFixed(2)}, covers ${x.covered}/9, vs running mean ${f(x.vsRunningMean)}, vs published ${f(x.vsPublished)}`).join('; ')
        + `. Per interval (1 sigma): drift ${span('driftQuadMa').map((x) => x.toFixed(0)).join('-')} mA summed per step against ${span('driftLinearMa').map((x) => x.toFixed(0)).join('-')} mA linear over the ${span('rangeC').map((x) => x.toFixed(0)).join('-')} °C range; efficiency ${span('effQuadPts').map((x) => x.toFixed(2)).join('-')} against ${span('effLinearPts').map((x) => x.toFixed(2)).join('-')} points`
        + '. "evaluated" adds the gain and drift sigmas in quadrature per step (white noise); "since truth" ties gain to throughput, drift to the temperature range and efficiency to charge since the last truth, as B1.5\'s linear bounds do. The evaluated model\'s "worse than the running mean, interval excluding 0" does not survive the range-drift model.',
    });
  });

  (B ? it.skip : it)('baseline mode: the B1.5 bands are absent, fusion is n/a', () => {
    // The same id as the branch metric above; held in a variable so the literal id appears once (harnessCore's uniqueness scan).
    const id = ['soc', 'fusionRms'].join('.');
    metricNA(id, { algorithm: 'soc', unit: 'SoC points RMS', direction: 'lower-is-better', inSample: true, baselineKey: id, role: 'accuracy', fixture: F733 });
    const rule = ['soc', 'fusionAdoptionMet'].join('.');
    metricNA(rule, { algorithm: 'soc', unit: 'rule met (1) or not (0)', direction: 'none', inSample: true, baselineKey: rule, role: 'refusal', fixture: F733 });
  });

  it('the adoption rule refuses on any single failed clause (synthetic, hand-built errors)', () => {
    const Z = 1_000_000;
    /** n truths after the zero (t > Z) with the given errors; covered unless told otherwise. */
    const mk = (n: number, f: number[], p: number[], r: number[], cov = n, t0 = Z + 1) => Array.from({ length: n }, (_, i) => ({
      t: t0 + i, fusionErr: f[i % f.length], publishedErr: p[i % p.length], runningMeanErr: r[i % r.length], covered: i < cov,
    }));
    const good = [0.5, -0.5];
    const bad = [6, -6];
    expect(adoptionRule({ zeroedFrom: Z, truths: mk(25, good, bad, bad) }).met).toBe(true);
    expect(adoptionRule({ zeroedFrom: Z, truths: mk(19, good, bad, bad) }).met).toBe(false);
    expect(adoptionRule({ zeroedFrom: Z, truths: mk(25, good, good, bad) }).met).toBe(false);
    expect(adoptionRule({ zeroedFrom: Z, truths: mk(25, good, bad, good) }).met).toBe(false);
    expect(adoptionRule({ zeroedFrom: Z, truths: mk(25, good, bad, bad, 22) }).met).toBe(false);
    // Never zeroed: no truth is post-zero, whatever the errors.
    expect(adoptionRule({ zeroedFrom: null, truths: mk(25, good, bad, bad) }).met).toBe(false);
  });

  it('every paired comparison needs its own 20 truths (synthetic): a null on the baseline side cannot shrink the comparison unseen', () => {
    const Z = 1_000_000;
    const at = (i: number, p: number | null, r: number | null) => ({
      t: Z + 1 + i, fusionErr: i % 2 ? 0.5 : -0.5, publishedErr: p, runningMeanErr: r, covered: true,
    });
    const win = (i: number) => (i % 2 ? 6 : -6);
    // Control: 20 post-zero truths, fusion winning on every one, every error finite -> met.
    const full = Array.from({ length: 20 }, (_, i) => at(i, win(i), win(i)));
    expect(adoptionRule({ zeroedFrom: Z, truths: full }).met).toBe(true);
    // A running mean restarted after the zero: the first post-zero truth has no running-mean error. 19 pairs.
    const rmGap = full.map((x, i) => (i === 0 ? { ...x, runningMeanErr: null } : x));
    const v = adoptionRule({ zeroedFrom: Z, truths: rmGap });
    expect(v.n).toBe(20);
    expect(v.vsRunningMean.n).toBe(19);
    expect(v.vsRunningMean.ci!.hi).toBeLessThan(0);  // the CI alone would have passed
    expect(v.met).toBe(false);
    expect(v.reasons).toEqual([`the comparison with the running mean rests on only 19 post-zero truths where both are scored (needs ${ADOPTION_MIN_TRUTHS})`]);
    // The published count refused on 15 of the 20: that comparison rests on 5 pairs.
    const pubGap = full.map((x, i) => (i < 15 ? { ...x, publishedErr: null } : x));
    const w = adoptionRule({ zeroedFrom: Z, truths: pubGap });
    expect(w.vsPublished.n).toBe(5);
    expect(w.met).toBe(false);
    expect(w.reasons).toEqual([`the comparison with the published count rests on only 5 post-zero truths where both are scored (needs ${ADOPTION_MIN_TRUTHS})`]);
    // Both at once: both named.
    const both = adoptionRule({ zeroedFrom: Z, truths: full.map((x, i) => (i < 15 ? { ...x, publishedErr: null } : x)).map((x, i) => (i === 0 ? { ...x, runningMeanErr: null } : x)) });
    expect(both.met).toBe(false);
    expect(both.reasons.length).toBe(2);
  });

  it('pre-zero truths cannot tip the rule (synthetic): they are filtered out inside adoptionRule, not by the caller', () => {
    const Z = 1_000_000;
    const at = (t: number, f: number, p: number, r: number, covered = true) => ({ t, fusionErr: f, publishedErr: p, runningMeanErr: r, covered });
    // 20 post-zero truths on which fusion does NOT beat the count (equal errors), plus 30 pre-zero truths on which
    // it beats both by a mile. Pooled, the rule would be met; on the post-zero truths alone it must not be.
    const post = Array.from({ length: 20 }, (_, i) => at(Z + 1 + i, i % 2 ? 1 : -1, i % 2 ? 1 : -1, i % 2 ? 8 : -8));
    const pre = Array.from({ length: 30 }, (_, i) => at(Z - 100 + i, i % 2 ? 0.2 : -0.2, i % 2 ? 9 : -9, i % 2 ? 9 : -9));
    const pooledAsIfPostZero = adoptionRule({ zeroedFrom: Z - 1000, truths: [...pre, ...post] });
    expect(pooledAsIfPostZero.met).toBe(true);
    const v = adoptionRule({ zeroedFrom: Z, truths: [...pre, ...post] });
    expect(v.postZeroTruths).toBe(20);
    expect(v.n).toBe(20);
    expect(v.met).toBe(false);
    expect(v.reasons).toEqual(['does not beat the published count on the post-zero truths (paired CI upper bound not below 0)']);
    // And the coverage clause, too: 20 post-zero truths all uncovered fail, even with 30 covered pre-zero truths.
    const unc = Array.from({ length: 20 }, (_, i) => at(Z + 1 + i, i % 2 ? 0.2 : -0.2, i % 2 ? 9 : -9, i % 2 ? 9 : -9, false));
    const w = adoptionRule({ zeroedFrom: Z, truths: [...pre, ...unc] });
    expect(w.met).toBe(false);
    expect(w.coverage).toBe(0);
    expect(w.allTruths.coverage).toBeCloseTo(30 / 50, 9);
  });
});

afterAll(() => {
  if (DUMP) fs.writeFileSync(DUMP, JSON.stringify(dump, null, 1));
});
