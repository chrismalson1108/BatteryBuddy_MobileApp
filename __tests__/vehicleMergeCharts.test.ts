/**
 * OPEN_WORK E18: the merged vehicle's charts span every board. Each board's series is built from its own rows, on the
 * real 733a fixture here, and joined with a break, so no line runs through two rulers.
 */
import { joinBoardPoints, joinSocHistory, boardResistancePoints, resistanceChartSeries } from '../src/domain/history';
import { terminalTrend } from '../src/domain/terminalTrend';
import { earlierBoardsText } from '../src/domain/vehicleView';

const bench = (from_s: number, to_s: number) => ({
  id: `d:BENCH:${from_s}`, device_id: 'd', kind: 'BENCH', from_s, to_s, source: 'owner', detector: null, detector_version: null,
  params: null, note: null, retracted_at: null, created_at: 0, updated_at: 0,
}) as any;

describe('joinBoardPoints', () => {
  const pt = (t: number) => ({ t, v: t });
  it('runs oldest to newest and breaks at each new board', () => {
    const out = joinBoardPoints<{ t: number; v: number; breakBefore?: boolean }>([[pt(30), pt(40)], [pt(10), pt(20)]]);
    expect(out.map((p) => p.t)).toEqual([10, 20, 30, 40]);
    expect(out.map((p) => !!p.breakBefore)).toEqual([false, false, true, false]);
  });
  it('stays in time order where two boards overlap, with a break at every hand-over', () => {
    const out = joinBoardPoints<{ t: number; v: number; breakBefore?: boolean }>([[pt(10), pt(20), pt(40)], [pt(30)]]);
    expect(out.map((p) => p.t)).toEqual([10, 20, 30, 40]);
    expect(out.map((p) => !!p.breakBefore)).toEqual([false, false, true, true]);
  });
  it('keeps a break a board already has, and skips an empty board', () => {
    const out = joinBoardPoints<{ t: number; v: number; breakBefore?: boolean }>([[], [pt(10), { ...pt(20), breakBefore: true }]]);
    expect(out.map((p) => !!p.breakBefore)).toEqual([false, true]);
  });
});

describe('joinSocHistory', () => {
  const series = (t: number, longest: number | null) => ({
    counted: [{ t, v: 80 }], rested: [{ t: t + 1, v: 80, volts: 12.6, settled: true }], notPlotted: 1, withheld: 2, excludedOcv: 3, longestUnanchoredH: longest,
  }) as any;
  it('keeps the live board\'s caveats and every board\'s points, with a break and the counts summed', () => {
    const own = { ...series(100, 5), caveats: { zeroedNow: false } };
    const out = joinSocHistory([series(10, 40)], own);
    expect(out.counted.map((p) => p.t)).toEqual([10, 100]);
    expect(out.counted[1].breakBefore).toBe(true);
    expect(out.rested.map((p) => p.t)).toEqual([11, 101]);
    expect([out.notPlotted, out.withheld, out.excludedOcv]).toEqual([2, 4, 6]);
    expect(out.longestUnanchoredH).toBe(40);
    expect(out.caveats).toEqual({ zeroedNow: false });
  });
  it('has no longest stretch when no board knows one', () => {
    expect(joinSocHistory([series(10, null)], series(100, null)).longestUnanchoredH).toBeNull();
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

describe('resistance points', () => {
  it('break between boards even inside one capture', () => {
    const crank = (seq: number, epochS: number) => ({
      seq, epochS, vRest: 12.6, vMin: 8.2, iPeak: -850, iAtVmin: -840, rInt: 0.0052, tempC: 30, flags: 0, restClass: 'rested', captureRev: 4,
    }) as any;
    const points = [...boardResistancePoints('old', [crank(1, 1_790_000_000)], 0 as any, []), ...boardResistancePoints('new', [crank(1, 1_790_100_000)], 0 as any, [])];
    const { points: chart } = resistanceChartSeries(points);
    expect(chart).toHaveLength(2);
    expect(chart[1].breakBefore).toBe(true);
  });
});

test('earlierBoardsText keeps working from the same fields', () => {
  expect(earlierBoardsText([{ firstCrankS: Date.UTC(2026, 8, 15, 12) / 1000, lastCrankS: Date.UTC(2026, 9, 20, 12) / 1000 }])).toContain('Sep 15 to Oct 20');
});
