/**
 * OPEN_WORK E18, E20: a merged vehicle's charge and voltage series are each board's own, joined in time order as one
 * line. A chart's gapS breaks it at hours nobody logged.
 */
import { joinBoardPoints, joinSocHistory } from '../src/domain/history';
import { terminalTrend } from '../src/domain/terminalTrend';

const bench = (from_s: number, to_s: number) => ({
  id: `d:BENCH:${from_s}`, device_id: 'd', kind: 'BENCH', from_s, to_s, source: 'owner', detector: null, detector_version: null,
  params: null, note: null, retracted_at: null, created_at: 0, updated_at: 0,
}) as any;

describe('joinBoardPoints', () => {
  const pt = (t: number) => ({ t, v: t });
  it('runs oldest to newest as one series, with no break of its own', () => {
    const out = joinBoardPoints<{ t: number; v: number; breakBefore?: boolean }>([[pt(30), pt(40)], [pt(10), pt(20)]]);
    expect(out.map((p) => p.t)).toEqual([10, 20, 30, 40]);
    expect(out.every((p) => !p.breakBefore)).toBe(true);
  });
  it('stays in time order where two boards overlap, and keeps a break a board already has', () => {
    const out = joinBoardPoints<{ t: number; v: number; breakBefore?: boolean }>([[pt(10), pt(20), pt(40)], [], [{ ...pt(30), breakBefore: true }]]);
    expect(out.map((p) => p.t)).toEqual([10, 20, 30, 40]);
    expect(out.map((p) => !!p.breakBefore)).toEqual([false, false, true, false]);
  });
});

describe('joinSocHistory', () => {
  const series = (t: number, longest: number | null) => ({
    counted: [{ t, v: 80 }], rested: [{ t: t + 1, v: 80, volts: 12.6, settled: true }], notPlotted: 1, withheld: 2, excludedOcv: 3, longestUnanchoredH: longest,
    breaks: { noAnchor: 1, fault: 2, reboot: 3, withheld: 4 },
  }) as any;
  it('keeps the live board\'s caveats and every board\'s points, with the counts summed', () => {
    const own = { ...series(100, 5), caveats: { zeroedNow: false } };
    const out = joinSocHistory([series(10, 40)], own);
    expect(out.counted.map((p) => p.t)).toEqual([10, 100]);
    expect(out.rested.map((p) => p.t)).toEqual([11, 101]);
    expect([out.notPlotted, out.withheld, out.excludedOcv]).toEqual([2, 4, 6]);
    expect(out.longestUnanchoredH).toBe(40);
    expect(out.breaks).toEqual({ noAnchor: 2, fault: 4, reboot: 6, withheld: 8 });
    expect(out.caveats).toEqual({ zeroedNow: false });
  });
  it('has no longest stretch when no board knows one', () => {
    expect(joinSocHistory([series(10, null)], series(100, null)).longestUnanchoredH).toBeNull();
  });
});

describe('setupBoundaries', () => {
  const at = (kind: string, from_s: number) => ({ ...bench(from_s, from_s), id: `d:${kind}:${from_s}`, kind, to_s: null }) as any;
  it('keeps calibration and setup changes, and leaves capture changes to the segment offset', () => {
    const { setupBoundaries, boundaries } = require('../src/domain/dataQuality') as typeof import('../src/domain/dataQuality');
    const anns = [at('CAPTURE_CHANGE', 100), at('CALIBRATION_CHANGE', 200)];
    expect(boundaries(anns, 'd')).toEqual([100, 200]);
    expect(setupBoundaries(anns, 'd')).toEqual([200]);
  });
});

describe('the voltage chart leaves a bench session out', () => {
  const H = 3600;
  const T0 = 1_793_000_000 - (1_793_000_000 % H);
  const rollup = (hour_s: number) => ({ hour_s, v_avg: 12.6, v_min: 12.5, v_max: 12.7 });
  it('from the raw log, and from any hourly rollup that touches it', () => {
    const raw = [T0 + 3 * H + 10, T0 + 3 * H + 20].map((epoch_s) => ({ epoch_s, volts: 16 })).concat([{ epoch_s: T0 + 4 * H + 10, volts: 12.7 }]);
    const out = terminalTrend([rollup(T0), rollup(T0 + H)], raw, {
      nowS: T0 + 10 * H, sinceS: T0 - H, deviceId: 'd', annotations: [bench(T0 + H + 1800, T0 + H + 1900), bench(T0 + 3 * H, T0 + 3 * H + 100)],
    });
    expect(out.map((h) => h.t)).toEqual([T0, T0 + 4 * H]);
  });
  it('another board\'s bench session changes nothing', () => {
    const out = terminalTrend([rollup(T0)], [], { nowS: T0 + 10 * H, sinceS: T0 - H, deviceId: 'other', annotations: [bench(T0, T0 + H)] });
    expect(out).toHaveLength(1);
  });
});
