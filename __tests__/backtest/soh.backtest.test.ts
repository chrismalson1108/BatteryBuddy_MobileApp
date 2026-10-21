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
import { replaySohAtEachCrank, type SohReplayPoint } from '../../test-support/backtest/replay';
import {
  APP_R_SEGMENT_DEFAULT, B22_ACCEPTANCE, C35_SPLIT_S, appSegment, crankVerdicts, flipBar, flipSplit, maxFlipsIn30Days,
  type BandPoint,
} from '../../test-support/backtest/sohBacktest';
import { HEADLINE_CRANK_WINDOW, displaySoh } from '../../src/domain/estimation';

const F733 = '441d644f733a_20260929_20261020';
const F7402 = '441d644f7402_20260925_20261002';
const DAY = 86400;

const fx = loadFixture(F733);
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
        'TEMP_STUCK_REPORTED', 'TEMP_ABSENT', 'BENCH', 'INSTALL_CHANGE', 'INTERLEAVED',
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
});

describe('headline replay, today\'s code (frozen cranks refused)', () => {
  const pts = today();
  const k = known(pts);

  it('91 updates, 5 band flips (#54, 56, 60, 61, 73), 26 replace, 65 watch, final 64.8 %', () => {
    const s = flipSplit(bands(pts));
    const m = metric('soh.replayFlips', {
      algorithm: 'soh', unit: 'band changes', value: s.flips.length, n: k.length, direction: 'lower-is-better', inSample: true,
      baselineKey: 'soh.replayFlips', fixture: F733, note: 'Plan B2.2 headline replay: 91 updates, 5 flips, 26 replace, 65 watch, final 64.8 %.',
    });
    const fin = metric('soh.replayFinal', {
      algorithm: 'soh', unit: '% health', value: displaySoh(pts[pts.length - 1].soh)! * 100, n: 1, direction: 'none', inSample: true,
      baselineKey: 'soh.replayFinal', fixture: F733,
    });
    expect([pts.length, k.length, assertMetric(m)]).toEqual([95, 91, 5]);
    expect(s.flips).toEqual([54, 56, 60, 61, 73]);
    expect(k.filter((p) => p.soh.band === 'replace').length).toBe(26);
    expect(k.filter((p) => p.soh.band === 'watch').length).toBe(65);
    expect(fin.status).toBe('insufficient'); // one value: reported, never asserted as a metric...
    expect(displaySoh(pts[pts.length - 1].soh)! * 100).toBeCloseTo(64.78, 2); // ...but pinned as a regression value.
    expect(Math.min(...k.map((p) => p.soh.soh)) * 100).toBeCloseTo(64.78, 2);
    expect(Math.max(...k.map((p) => p.soh.soh)) * 100).toBeCloseTo(68.75, 2);
  });

  it('the frozen check marks nothing before the freeze and exactly the 11 cranks the fixture found frozen', () => {
    expect(pts.filter((p) => p.tS < FREEZE_START_S).every((p) => p.frozenMarked === 0)).toBe(true);
    expect(pts[pts.length - 1].frozenMarked).toBe(11);
    // The same 11 crankVerdicts refuses as temp-frozen (fixture ctx = the app's judgement since B1.6).
    expect(crankVerdicts(fx).filter((v) => v.refusal?.reason === 'temp-frozen').length).toBe(11);
  });

  it('EOL is withheld at every point, and no headline ever came from fewer than 3 usable cranks', () => {
    expect(pts.every((p) => p.soh.monthsRemaining == null)).toBe(true);
    expect(k.every((p) => p.soh.cranksUsable >= 3)).toBe(true);
  });

  it('7402: no headline band at any point (every crank refused); a provisional figure only', () => {
    const p2 = replaySohAtEachCrank(loadFixture(F7402));
    expect(p2.length).toBe(10);
    expect(p2.every((p) => p.soh.band === 'unknown' && displaySoh(p.soh) == null)).toBe(true);
    const last = p2[p2.length - 1];
    // D53 / B3.3 own the provisional figure's cap and caption; here only that it is never a band.
    expect(last.provisional != null).toBe(true);
    expect(last.provisional!.reason).toMatch(/charge/);
  });
});

describe('reproduction of the data review\'s 6.1 replay (review-era path: no frozen-sensor refusal)', () => {
  it('truncated at seq 90: 6 flips (#54, 56, 60, 61, 73, 88) and "replace" on 18 of 86; first replace #54 at 10-08 18:48Z', () => {
    const pts = replaySohAtEachCrank(fx, { untilSeq: 90, frozenCheck: false });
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

  it('today\'s code: 0 flips on 47 updates before the split, 5 on 44 after; the bar after the split is 1 (not met today)', () => {
    const s = flipSplit(bands(pts));
    const m = metric('soh.flipsAfterSplit', {
      algorithm: 'soh', unit: 'band changes', value: s.after.length, n: s.nAfter, direction: 'lower-is-better', inSample: true,
      threshold: { op: '<=', value: s.bar }, baselineKey: 'soh.flipsAfterSplit', fixture: F733,
      note: 'C35 harmonised bar: <= 1 band change in any 30-day window, over the whole replay and after the split (<= 3 in all). Applies to batch-3 SoH PRs (after B3.3); today\'s code is the "before".',
    });
    expect([s.before.length, s.nBefore, assertMetric(m), s.nAfter]).toEqual([0, 47, 5, 44]);
    expect(+(s.scoredSpanS / DAY).toFixed(2)).toBe(12.75);
    expect([s.bar, m.pass, s.passes]).toEqual([1, false, false]);
    // The whole replay (under 30 days of known updates): all 5 flips sit inside one 30-day window.
    expect([s.wholeBar, s.maxIn30Days]).toEqual([1, 5]);
  });

  it('headline-set candidates across the split: all 0 flips before 10-08, so the split cannot choose; after it all 5, rested 1, restarts 1', () => {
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
  it('the newest 10 admitted cranks span segments A and B, or hold an ambiguity-window crank, at 14 of 91 updates (#14-27)', () => {
    const vs = crankVerdicts(fx);
    const pts = known(today());
    // Admission by crankVerdicts (pooled R3 anchors, see sohBacktest.ts) over the replay's 30-crank window.
    const mixed = pts.filter((p) => {
      const win = vs.filter((v) => v.t <= p.tS).slice(-HEADLINE_CRANK_WINDOW).reverse().filter((v) => !v.refusal).slice(0, 10);
      const segs = new Set(win.map((v) => appSegment(v.rev) ?? 'null'));
      return segs.size > 1 || segs.has('null');
    });
    const m = metric('soh.headlineMixedSegments', {
      algorithm: 'soh', unit: 'updates', value: mixed.length, n: pts.length, direction: 'lower-is-better', inSample: true,
      baselineKey: 'soh.headlineMixedSegments', fixture: F733,
      note: 'Updates whose 10-crank median pools rev 1 with revs 2-3 or holds a null-revision crank (B3.3 segments it).',
    });
    expect(assertMetric(m)).toBe(14);
    // #14-27: from the first ambiguity-window crank until rev 1 and the null revisions leave the newest 10.
    expect(mixed.map((p) => p.seq)).toEqual([14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27]);
  });
});
