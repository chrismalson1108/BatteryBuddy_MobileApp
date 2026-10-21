/**
 * State-of-health backtests on the real fixtures (plan B2.2, PRE-9 / SOH-0 pins; amendments C35, C17).
 *
 * What is pinned: the headline replay of today's code (fleetHealth.ts mirrored crank by crank), the
 * reproduction of the data review's 6.1 replay on the review-era path, the C35 split and the harmonised flip
 * bar, the headline-rule candidates scored across that split, and how often today's headline median pools
 * capture segments (C17).
 *
 * ⚠️ LABELS. Every real-data number here is an IN-SAMPLE REGRESSION PIN, not an accuracy figure. The
 * headline-rule comparison is in-sample too, and says why: C35 asks that a rule be chosen on the cranks
 * before 10-08 and scored after, but before 10-08 every candidate changes band 0 times, so the split cannot
 * choose between them on this fixture. D13's choice therefore stays an in-sample choice until new data.
 */
import { loadFixture } from '../../test-support/backtest/load';
import { assertMetric, metric } from '../../test-support/backtest/registry';
import { recordNote } from '../../test-support/backtest/report';
import { headlineEntries, replaySohAtEachCrank, type SohReplayPoint } from '../../test-support/backtest/replay';
import {
  APP_R_SEGMENT_DEFAULT, B22_ACCEPTANCE, C35_SPLIT_S, appSegment, crankVerdicts, flipBar, flipSplit, maxFlipsIn30Days,
  type BandPoint,
} from '../../test-support/backtest/sohBacktest';
import { HEADLINE_CRANK_WINDOW, displaySoh } from '../../src/domain/estimation';

const F733 = '441d644f733a_20260929_20261020';
const F7402 = '441d644f7402_20260925_20261002';
const DAY = 86400;

const fx = loadFixture(F733);
/**
 * B3.3 on this checkout? The replay then mirrors B3.3's fleetHealth (rested starts, 45 days, newest 10, one
 * capture segment, the interval band; replay.ts header). In baseline mode on main it mirrors batch-2 code and
 * B2.2's pins read as recorded. Every B3.3 restatement names the B2.2 pin it supersedes.
 */
const B33 = headlineEntries() != null;
/** 733a's TEMP_FROZEN annotation start, true clock (10-18 11:12:37Z; TEMP_INVALID runs from 10:58:26Z before it). */
const FREEZE_START_S = fx.annotations.find((a) => a.kind === 'TEMP_FROZEN')!.from_s;
const bands = (pts: readonly SohReplayPoint[]): BandPoint[] => pts.map((p) => ({ seq: p.seq, tS: p.tS, band: p.soh.band }));
const known = (pts: readonly SohReplayPoint[]) => pts.filter((p) => p.soh.band !== 'unknown');
let todayCache: SohReplayPoint[] | null = null;
/** Today's headline replay over the whole 733a fixture, computed once for the file. */
const today = (): SohReplayPoint[] => (todayCache ??= replaySohAtEachCrank(fx));

describe('the acceptance bars batch-3 SoH PRs are held to (plan B2.2, C35 harmonised)', () => {
  it('are the plan\'s numbers, in one exported object, and the flip bar is one rule', () => {
    expect(B22_ACCEPTANCE).toEqual({
      refusalHoldFrac: 1, repeatMedianPctMax: 1.5, repeatWorstPctMax: 4.0, cdrCvAdmittedPctMax: 2.8,
      flipsPer30DaysMax: 1, flipsTotalMax: 3, eolWithheldFrac: 1,
      excludedWindows: [
        'GROUND_TEST', 'RAIL', 'CLOCK_UNRELIABLE', 'BOOT_BURST', 'TEMP_INVALID',
        'TEMP_STUCK_REPORTED', 'TEMP_ABSENT', 'BENCH', 'INSTALL_CHANGE', 'INTERLEAVED', 'TEMP_FROZEN',
      ],
    });
    // B2.2 said "<= 1 per 30 days", B3.3 "<= 3": one rule, at least as strict as both wherever they disagree.
    expect([flipBar(0), flipBar(12 * DAY), flipBar(30 * DAY), flipBar(31 * DAY), flipBar(61 * DAY), flipBar(400 * DAY)]).toEqual([1, 1, 1, 2, 3, 3]);
    expect(new Date(FREEZE_START_S * 1000).toISOString()).toBe('2026-10-18T11:12:37.000Z');
    expect(new Date(C35_SPLIT_S * 1000).toISOString()).toBe('2026-10-08T00:00:00.000Z');
    // C17: rev 4 is its own segment C until a later change cites a passing post-flash check.
    expect(APP_R_SEGMENT_DEFAULT).toEqual({ 1: 'A', 2: 'B', 3: 'B', 4: 'C' });
  });
});

describe('the harmonised flip bar binds over the whole replay, on a sliding 30-day window (synthetic series)', () => {
  // Synthetic band series (no real data): the bar's semantics, which B3.3 imports.
  const S = C35_SPLIT_S;
  const series = (bandsAt: [number, string][]): BandPoint[] => bandsAt.map(([d, band], i) => ({ seq: i + 1, tS: S + d * DAY, band }));

  it('flips before the split count: two pre-split flips fail although none follows the split', () => {
    const s = flipSplit(series([[-20, 'good'], [-15, 'watch'], [-10, 'good'], [1, 'good'], [12, 'good']]));
    expect([s.before.length, s.after.length, s.bar, s.maxIn30Days, s.passes]).toEqual([2, 0, 1, 2, false]);
  });

  it('a sliding window: two flips one day apart fail on a 31-60-day span, which "per started 30 days" allowed', () => {
    const s = flipSplit(series([[0, 'good'], [40, 'good'], [41, 'watch'], [42, 'replace'], [45, 'replace']]));
    expect([s.after.length, s.bar, s.maxIn30Days, s.passes]).toEqual([2, 2, 2, false]);
    // Spaced more than 30 days apart, the same two flips pass.
    const ok = flipSplit(series([[0, 'good'], [5, 'watch'], [36, 'replace'], [45, 'replace']]));
    expect([ok.after.length, ok.bar, ok.maxIn30Days, ok.passes]).toEqual([2, 2, 1, true]);
  });

  it('a closed window: two flips exactly 30 days apart fail; never more than 3 in all', () => {
    expect(maxFlipsIn30Days([0, 30 * DAY])).toBe(2);
    expect(maxFlipsIn30Days([0, 30 * DAY + 1])).toBe(1);
    const four = flipSplit(series([[0, 'good'], [1, 'watch'], [40, 'good'], [80, 'watch'], [120, 'good'], [125, 'good']]));
    expect([four.flips.length, four.maxIn30Days, four.wholeBar, four.passes]).toEqual([4, 1, 3, false]);
  });

  it('the whole-replay cap alone: 4 flips over 35-day gaps, 3 before the split, 1 after (<= bar) still fails (B3.3)', () => {
    // Every other rule passes here - no 30-day window holds 2, and the after-split count is within its bar - so
    // only `flips.length <= wholeBar` fails it. Without that conjunct this series would pass.
    const s = flipSplit(series([[-130, 'good'], [-95, 'watch'], [-60, 'good'], [-25, 'watch'], [10, 'good'], [45, 'good']]));
    expect([s.before.length, s.after.length, s.bar, s.maxIn30Days, s.flips.length, s.wholeBar]).toEqual([3, 1, 2, 1, 4, 3]);
    expect(s.after.length).toBeLessThanOrEqual(s.bar);
    expect(s.passes).toBe(false);
  });
});

describe('headline replay (frozen cranks refused)', () => {
  const pts = today();
  const k = known(pts);

  it(B33 ? 'B3.3: 71 updates, 0 band changes, every one "threshold"; final 64.06 % [63.01-66.14] on 10 rested starts' : '91 updates, 5 band flips (#54, 56, 60, 61, 73), 26 replace, 65 watch, final 64.8 %', () => {
    // ⚠️ SUPERSEDES B2.2's pin "91 updates, 5 flips (#54, 56, 60, 61, 73), 26 replace, 65 watch, final 64.8 %"
    // (today's code: newest 10 of the 30 newest records, any rest, point band) with plan B3.3 SOH-7/SOH-8
    // "Rested only: 75 updates, 1 band change (mean step 0.03 points), 64.1 % [63.0-66.1], threshold". On this
    // fixture: 67 rested updates plus 4 C2 updates "from restarts after a drive" (#18, #24-26, where fewer than 3
    // rested starts existed and the measurement-grade starts straddle the replace line); 0 band changes; final
    // 64.06 % [63.01-66.14], 'threshold' (the interval spans 65 %). The plan's 75 counted updates this mirror
    // leaves unknown: before #29 the segment holds fewer than 3 rested starts, and #14-#20 sit in the 0.28/0.29
    // ambiguity window, which is never pooled (C17). [IN-SAMPLE REGRESSION PIN; D13 was chosen on this replay.]
    const s = flipSplit(bands(pts));
    const m = metric('soh.replayFlips', {
      algorithm: 'soh', unit: 'band changes', value: s.flips.length, n: k.length, direction: 'lower-is-better', inSample: true,
      baselineKey: 'soh.replayFlips', fixture: F733,
      note: B33 ? 'B3.3 headline (rested, 45 d, newest 10, one segment, interval band): 71 updates, 0 flips, all threshold, final 64.06 % [63.01-66.14].'
        : 'Plan B2.2 headline replay: 91 updates, 5 flips, 26 replace, 65 watch, final 64.8 %.',
    });
    const fin = metric('soh.replayFinal', {
      algorithm: 'soh', unit: '% health', value: displaySoh(pts[pts.length - 1].soh)! * 100, n: 1, direction: 'none', inSample: true,
      baselineKey: 'soh.replayFinal', fixture: F733,
    });
    expect(fin.status).toBe('insufficient'); // one value: reported, never asserted as a metric...
    if (!B33) {
      expect([pts.length, k.length, assertMetric(m)]).toEqual([95, 91, 5]);
      expect(s.flips).toEqual([54, 56, 60, 61, 73]);
      expect(k.filter((p) => p.soh.band === 'replace').length).toBe(26);
      expect(k.filter((p) => p.soh.band === 'watch').length).toBe(65);
      expect(displaySoh(pts[pts.length - 1].soh)! * 100).toBeCloseTo(64.78, 2); // ...but pinned as a regression value.
      expect(Math.min(...k.map((p) => p.soh.soh)) * 100).toBeCloseTo(64.78, 2);
      expect(Math.max(...k.map((p) => p.soh.soh)) * 100).toBeCloseTo(68.75, 2);
      return;
    }
    expect([pts.length, k.length, assertMetric(m)]).toEqual([95, 71, 0]);
    expect(k.every((p) => p.soh.band === 'threshold')).toBe(true);
    expect(pts.filter((p) => p.soh.headlineSet === 'rested').length).toBe(67);
    expect(pts.filter((p) => p.soh.headlineSet === 'all-grade').map((p) => p.seq)).toEqual([18, 24, 25, 26]);
    expect(pts.filter((p) => p.soh.headlineSet === 'all-grade').every((p) => p.soh.caption === 'from restarts after a drive')).toBe(true);
    const last = pts[pts.length - 1].soh;
    expect([last.headlineSet, last.band, last.subsets.rested.n]).toEqual(['rested', 'threshold', 10]);
    expect(last.soh * 100).toBeCloseTo(64.06, 2);
    expect(last.precisionLo! * 100).toBeCloseTo(63.01, 2);
    expect(last.precisionHi! * 100).toBeCloseTo(66.14, 2);
    // SOH-7's comparison rows at the same moment (plan: all 64.8 [63.6-66.6], restarts 64.9 [64.1-66.6]; here the
    // newest segment only and #71 refused, so they differ by -0.2 and +0.8 points; recorded, not tuned).
    expect([+(last.subsets.all.soh! * 100).toFixed(2), +(last.subsets.all.precisionLo! * 100).toFixed(2), +(last.subsets.all.precisionHi! * 100).toFixed(2)])
      .toEqual([64.56, 63.44, 66.57]);
    expect([+(last.subsets.restarts.soh! * 100).toFixed(2), +(last.subsets.restarts.precisionLo! * 100).toFixed(2), +(last.subsets.restarts.precisionHi! * 100).toFixed(2)])
      .toEqual([65.69, 64.1, 66.82]);
    // SOH-8 acceptance: no update labelled 'replace' while its interval reaches 65 %.
    expect(k.filter((p) => p.soh.band === 'replace' && p.soh.precisionHi! >= 0.65)).toEqual([]);
    // The Qualified figure: rated basis (derate + temperature curve + precision), capped Estimated.
    expect(last.q!.tier).toBe('estimated');
  });

  it(B33 ? 'B3.3 forward check: the next update\'s median R25 lies inside the current rank interval (overlapping windows, in-sample)' : 'forward check (B3.3 only)', () => {
    if (!B33) return;
    // Plan SOH-8 "forward coverage >= 44 of 48" (nominal 97.9 %). Here: every pair of consecutive rested updates;
    // consecutive windows share up to 9 of 10 cranks, so this is a stability check, not independent coverage.
    const r = k.filter((p) => p.soh.headlineSet === 'rested');
    let inside = 0;
    for (let i = 0; i + 1 < r.length; i++) {
      const cur = r[i].soh.subsets.rested;
      const next = r[i + 1].soh.subsets.rested.r25!;
      if (next >= cur.r25Lo! && next <= cur.r25Hi!) inside++;
    }
    const m = metric('soh.forwardCoverage', {
      algorithm: 'soh', unit: 'fraction of updates', value: inside / (r.length - 1), n: r.length - 1, direction: 'higher-is-better',
      inSample: true, threshold: { op: '>=', value: 44 / 48 }, baselineKey: 'soh.forwardCoverage', fixture: F733,
      note: 'Next rested update\'s median inside the current rank interval; overlapping windows (not independent).',
    });
    expect(assertMetric(m)).toBeGreaterThanOrEqual(44 / 48);
    expect([inside, r.length - 1]).toEqual([66, 66]);
  });

  it('the frozen check marks nothing before the freeze and exactly the 11 cranks the fixture found frozen', () => {
    expect(pts.filter((p) => p.tS < FREEZE_START_S).every((p) => p.frozenMarked === 0)).toBe(true);
    expect(pts[pts.length - 1].frozenMarked).toBe(11);
    // The same 11 crankVerdicts refuses (fixture ctx = the app's judgement since B1.6): as temp-frozen on batch-2
    // code; on B3.3 as dq-temperature through the seeded TEMP_FROZEN annotation, which comes first (TEM-1).
    const frozenSeqs = crankVerdicts(fx).filter((v) => v.app.tempFrozen).map((v) => v.seq);
    expect(frozenSeqs).toEqual([85, 86, 87, 88, 89, 90, 91, 92, 93, 94, 95]);
    expect(crankVerdicts(fx).filter((v) => frozenSeqs.includes(v.seq)).every((v) => v.refusal?.reason === (B33 ? 'dq-temperature' : 'temp-frozen'))).toBe(true);
  });

  it('EOL is withheld at every point, and no headline ever came from fewer than 3 usable cranks', () => {
    expect(pts.every((p) => p.soh.monthsRemaining == null)).toBe(true);
    expect(k.every((p) => p.soh.cranksUsable >= 3)).toBe(true);
    if (B33) expect(k.every((p) => (p.soh.headlineSet === 'rested' ? p.soh.subsets.rested.n : p.soh.subsets.all.n) >= 3)).toBe(true);
  });

  it('7402: no headline band at any point (every crank refused); B3.3: no provisional figure either (hard refusals)', () => {
    const p2 = replaySohAtEachCrank(loadFixture(F7402));
    expect(p2.length).toBe(10);
    expect(p2.every((p) => p.soh.band === 'unknown' && displaySoh(p.soh) == null)).toBe(true);
    const last = p2[p2.length - 1];
    if (!B33) {
      // D53 / B3.3 own the provisional figure's cap and caption; here only that it is never a band.
      expect(last.provisional != null).toBe(true);
      expect(last.provisional!.reason).toMatch(/charge/);
      return;
    }
    // ⚠️ SUPERSEDES B2.2's "a provisional figure only (/charge/)": TEM-1 refuses the Falcon's starts for a
    // data-quality reason (its temperatures come from two interleaved streams), and SOH-12 never reads a figure
    // from a hard refusal. C18/D53's narrow 37.8 % [37.1-39.8] is therefore not shown at all.
    expect(p2.every((p) => p.provisional == null)).toBe(true);
  });
});

describe('reproduction of the data review\'s 6.1 replay (review-era path: no frozen-sensor refusal)', () => {
  it(B33 ? 'B3.3: with the log check off the seeded annotations still refuse the frozen cranks (TEM-1); batch-2 reproduction in baseline mode' : 'truncated at seq 90: 6 flips (#54, 56, 60, 61, 73, 88) and "replace" on 18 of 86; first replace #54 at 10-08 18:48Z', () => {
    const pts = replaySohAtEachCrank(fx, { untilSeq: 90, frozenCheck: false });
    if (B33) {
      // The review-era path IS batch-2 code (no frozen-sensor refusal, point band); it is reproduced in baseline
      // mode, where the replay mirrors main. On B3.3 the frozen refusal no longer rests on the log check alone:
      // the TEMP_FROZEN annotation refuses #85-90 first, so the span is the same with the check off as on.
      const on = replaySohAtEachCrank(fx, { untilSeq: 90 });
      expect(bands(pts)).toEqual(bands(on));
      expect(flipSplit(bands(pts)).flips).toEqual([]);
      expect(pts[pts.length - 1].soh.band).toBe('threshold');
      return;
    }
    const k = known(pts);
    const s = flipSplit(bands(pts));
    const m = metric('soh.reviewReplayFlips', {
      algorithm: 'soh', unit: 'band changes', value: s.flips.length, n: k.length, direction: 'none', inSample: true,
      baselineKey: 'soh.reviewReplayFlips', fixture: F733,
      note: 'Data review 6.1, reproduced: 6 flips, replace on 18 of 86, today 66.6 % watch (the frozen restarts in the median).',
    });
    expect([k.length, assertMetric(m)]).toEqual([86, 6]);
    expect(s.flips).toEqual([54, 56, 60, 61, 73, 88]);
    expect(k.filter((p) => p.soh.band === 'replace').length).toBe(18);
    const first = k.find((p) => p.soh.band === 'replace')!;
    expect([first.seq, new Date(first.tS * 1000).toISOString().slice(0, 16)]).toEqual([54, '2026-10-08T18:48']);
    expect(pts[pts.length - 1].soh.soh * 100).toBeCloseTo(66.57, 2);
    expect(pts[pts.length - 1].soh.band).toBe('watch');
    // With the frozen check on (today), the same span ends "replace" and the #88 flip is gone.
    const today = replaySohAtEachCrank(fx, { untilSeq: 90 });
    expect(flipSplit(bands(today)).flips).toEqual([54, 56, 60, 61, 73]);
    expect(today[today.length - 1].soh.band).toBe('replace');
  });
});

describe('C35: choose before 10-08, score after; the harmonised flip bar', () => {
  const pts = today();

  it(B33 ? 'B3.3: 0 flips before the split, 0 after; the harmonised bar is met (flipSplit().passes)' : 'today\'s code: 0 flips on 47 updates before the split, 5 on 44 after; the bar after the split is 1 (not met today)', () => {
    const s = flipSplit(bands(pts));
    // C35 / B2.2 review: the report's 30-day pass equals flipSplit().passes' window rule.
    const w = metric('soh.flipMaxIn30Days', {
      algorithm: 'soh', unit: 'band changes in any 30 days', value: s.maxIn30Days, n: s.nBefore + s.nAfter, direction: 'lower-is-better',
      inSample: true, threshold: { op: '<=', value: B22_ACCEPTANCE.flipsPer30DaysMax }, baselineKey: 'soh.flipMaxIn30Days', fixture: F733,
      note: 'The most band changes in any closed 30-day window over the whole replay (the harmonised bar\'s sliding-window rule).',
    });
    expect(w.pass).toBe(s.maxIn30Days <= B22_ACCEPTANCE.flipsPer30DaysMax);
    const m = metric('soh.flipsAfterSplit', {
      algorithm: 'soh', unit: 'band changes', value: s.after.length, n: s.nAfter, direction: 'lower-is-better', inSample: true,
      threshold: { op: '<=', value: s.bar }, baselineKey: 'soh.flipsAfterSplit', fixture: F733,
      note: B33 ? 'C35 harmonised bar on B3.3\'s headline: passes (0 before, 0 after).'
        : 'C35 harmonised bar: <= 1 band change in any 30-day window, over the whole replay and after the split (<= 3 in all). Applies to batch-3 SoH PRs (after B3.3); today\'s code is the "before".',
    });
    if (B33) {
      // ⚠️ SUPERSEDES B2.2's "0 flips on 47 before, 5 on 44 after; bar 1, not met" with B3.3's acceptance:
      // flipSplit().passes (whole replay plus after the split, sliding 30-day window, at most 3 in all).
      expect([s.before.length, s.after.length, assertMetric(m), s.maxIn30Days, s.passes]).toEqual([0, 0, 0, 0, true]);
      expect([s.nBefore, s.nAfter]).toEqual([27, 44]);
      return;
    }
    expect([s.before.length, s.nBefore, assertMetric(m), s.nAfter]).toEqual([0, 47, 5, 44]);
    expect(+(s.scoredSpanS / DAY).toFixed(2)).toBe(12.75);
    expect([s.bar, m.pass, s.passes]).toEqual([1, false, false]);
    // The whole replay (under 30 days of known updates): all 5 flips sit inside one 30-day window.
    expect([s.wholeBar, s.maxIn30Days]).toEqual([1, 5]);
  });

  it(B33 ? 'B3.3: the three labelled sets across the split (rested is the headline; all and restarts are comparison rows)' : 'headline-set candidates across the split: all 0 flips before 10-08, so the split cannot choose; after it all 5, rested 1, restarts 1', () => {
    if (B33) {
      // ⚠️ SUPERSEDES B2.2's candidate table (replays of batch-2 code with the other cranks removed) with the
      // same comparison read from B3.3's own subsets at every update - each on the interval band, one segment.
      // C35: before 10-08 the rested set changes band 0 times, all measurement-grade starts 5 and restarts 0;
      // after it 0, 0 and 2. Chosen on the pre-split cranks rested ties restarts, and scored after the split
      // rested wins (0 against 2): the split now agrees with D13, on one battery, so it stays labelled in-sample.
      const series = (pick: (p: SohReplayPoint) => { band: string }) => pts.map((p) => ({ seq: p.seq, tS: p.tS, band: pick(p).band }));
      const row = (name: string, b: BandPoint[]) => { const s = flipSplit(b); return [name, s.before.length, s.after.length, s.passes]; };
      expect([
        row('rested', series((p) => p.soh.subsets.rested)),
        row('all', series((p) => p.soh.subsets.all)),
        row('restarts', series((p) => p.soh.subsets.restarts)),
      ]).toEqual([['rested', 0, 0, true], ['all', 5, 0, false], ['restarts', 0, 2, false]]);
      recordNote({
        id: 'soh.c35SplitUninformative', algorithm: 'soh',
        text: 'C35 split at 10-08 on B3.3 (interval bands, one segment): flips before / after - rested 0 / 0 (passes), all measurement-grade 5 / 0, restarts 0 / 2. Chosen before the split rested ties restarts; scored after, rested wins. In-sample, one battery.',
      });
      return;
    }
    // Candidates replayed through the same mirror on the fixture with the other cranks removed: the headline
    // set holds only that class (an update arrives only with a crank of it; the band is unchanged between).
    const cand = {
      all: () => true,
      rested: (c: (typeof fx.cranks)[number]) => c.ctx.rested8h === true,
      restarts: (c: (typeof fx.cranks)[number]) => c.ctx.rested8h === false,
    };
    const rows = Object.entries(cand).map(([name, keep]) => {
      const p = name === 'all' ? today() : replaySohAtEachCrank({ ...fx, cranks: fx.cranks.filter(keep) });
      const s = flipSplit(bands(p));
      return [name, s.nBefore, s.before.length, s.nAfter, s.after.length, s.after, +(displaySoh(p[p.length - 1].soh)! * 100).toFixed(2), s.passes];
    });
    expect(rows).toEqual([
      ['all', 47, 0, 44, 5, [54, 56, 60, 61, 73], 64.78, false],
      ['rested', 5, 0, 10, 1, [53], 64.06, true],
      ['restarts', 37, 0, 34, 1, [78], 64.90, true],
    ]);
    const rested = rows.find((r) => r[0] === 'rested')!;
    const m = metric('soh.candidateRestedFlipsAfterSplit', {
      algorithm: 'soh', unit: 'band changes', value: rested[4] as number, n: rested[3] as number, direction: 'lower-is-better', inSample: true,
      baselineKey: 'soh.candidateRestedFlipsAfterSplit', fixture: F733,
      note: 'In-sample (C35): every candidate has 0 flips before 10-08, so nothing was chosen on the pre-split cranks; D13 stays an in-sample choice.',
    });
    expect(assertMetric(m)).toBe(1);
    recordNote({
      id: 'soh.c35SplitUninformative', algorithm: 'soh',
      text: 'C35 split at 10-08: all headline-set candidates change band 0 times before it (47 / 5 / 37 updates), so the split cannot select a rule on this fixture. Scored after it: all 5, rested 1, restarts 1 flips. Labelled in-sample.',
    });
  });
});

describe('C17: how often today\'s headline median pools capture segments', () => {
  it(B33 ? 'B3.3 (C17): the headline median never pools capture segments or an ambiguity-window crank (0 updates)' : 'the newest 10 admitted cranks span segments A and B, or hold an ambiguity-window crank, at 14 of 91 updates (#14-27)', () => {
    const pts = known(today());
    const vs = crankVerdicts(fx);
    let mixed: SohReplayPoint[];
    if (B33) {
      // ⚠️ SUPERSEDES B2.2's "14 of 91 updates (#14-27) pool segments" with plan B3.3 / C17: one segment only.
      const segOf = new Map(vs.map((v) => [v.seq, v.app.captureRev === null ? 'null' : appSegment(v.app.captureRev ?? null) ?? 'null']));
      const setOf = (p: SohReplayPoint) => (p.soh.headlineSet === 'rested' ? p.soh.subsets.rested : p.soh.subsets.all);
      mixed = pts.filter((p) => new Set(setOf(p).seqs.map((q) => segOf.get(q))).size > 1);
      // An ambiguity-window crank pools only with others of its kind: the one update taken from that window
      // (#18, from restarts) holds no known revision.
      const fromNull = pts.filter((p) => setOf(p).seqs.some((q) => segOf.get(q) === 'null'));
      expect(fromNull.map((p) => p.seq)).toEqual([18]);
      expect(fromNull.every((p) => setOf(p).seqs.every((q) => segOf.get(q) === 'null'))).toBe(true);
    } else {
      // Admission by crankVerdicts (pooled R3 anchors, see sohBacktest.ts) over the replay's 30-crank window.
      mixed = pts.filter((p) => {
        const win = vs.filter((v) => v.t <= p.tS).slice(-HEADLINE_CRANK_WINDOW).reverse().filter((v) => !v.refusal).slice(0, 10);
        const segs = new Set(win.map((v) => appSegment(v.rev) ?? 'null'));
        return segs.size > 1 || segs.has('null');
      });
    }
    const m = metric('soh.headlineMixedSegments', {
      algorithm: 'soh', unit: 'updates', value: mixed.length, n: pts.length, direction: 'lower-is-better', inSample: true,
      baselineKey: 'soh.headlineMixedSegments', fixture: F733,
      note: B33 ? 'B3.3: the headline is taken over one capture segment (C17).'
        : 'Updates whose 10-crank median pools rev 1 with revs 2-3 or holds a null-revision crank (B3.3 segments it).',
    });
    if (B33) {
      expect(assertMetric(m)).toBe(0);
      return;
    }
    expect(assertMetric(m)).toBe(14);
    // #14-27: from the first ambiguity-window crank until rev 1 and the null revisions leave the newest 10.
    expect(mixed.map((p) => p.seq)).toEqual([14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27]);
  });
});
