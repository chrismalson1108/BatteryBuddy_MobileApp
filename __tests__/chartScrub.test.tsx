/**
 * E46 spec A.5 "Touch and scrub" / "Accessibility", A.4.5 haptics and C.5 items 1-2: the interactive charts' scrub.
 *
 * - A horizontal drag selects what a tap at the same place selects, with the same readout.
 * - A vertical drag (or one under 6 pt, or a diagonal that is more down than across) never claims the touch, so the
 *   page still scrolls; once scrubbing, the touch is not handed over.
 * - A chart without `interactive` is as before: with no battery labels, no responder and no -plot at all; with them,
 *   the tap only (today's rule), still no scrub.
 * - TrendPlot (the paths) does not re-render while the selection moves.
 * - VoiceOver: role "adjustable", the hint, increment / decrement by resting reading, marker and day.
 *
 * The gestures are driven through the real PanResponder handlers with RN's touchHistory shape. SYNTHETIC inputs.
 */
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { TrendChart, type TrendPoint } from '../src/ui/charts';
import {
  CHART_TOUCH_PROMPT, HAPTIC_SPACING_MS, MIN_TOUCH_PT, accessibilitySteps, crossedStop, dayBoundaries, isHorizontalScrub,
  readoutHitSlop, stepFrom,
} from '../src/ui/chartScrub';
import { CrankWaveformChart } from '../src/ui/charts';
import { ResistanceChart } from '../src/ui/ResistanceChart';
import type { ResistanceChartPoint } from '../src/domain/history';
import { setWindow } from '../test-utils/window';

let mockPathRenders = 0;
jest.mock('react-native-svg', () => {
  const actual = jest.requireActual('react-native-svg');
  const R = jest.requireActual('react');
  const Path = (p: object) => { mockPathRenders += 1; return R.createElement(actual.Path, p); };
  return { ...actual, __esModule: true, default: actual.default, Path };
});
const mockSelection = jest.fn(() => Promise.resolve());
jest.mock('expo-haptics', () => ({ selectionAsync: () => mockSelection(), notificationAsync: jest.fn(), NotificationFeedbackType: { Success: 0 } }));

const H = 3600;
const DAY = 86_400;
// 06:00 Chicago (the suite's TZ), so day boundaries fall inside the data, not on its first point.
const T0 = Date.UTC(2026, 9, 1, 11) / 1000;

const mounted: TestRenderer.ReactTestRenderer[] = [];
const render = (el: React.ReactElement) => {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => { tree = TestRenderer.create(el); });
  mounted.push(tree);
  return tree;
};
afterEach(() => { act(() => { mounted.splice(0).forEach((tr) => tr.unmount()); }); mockSelection.mockClear(); });

const flat = (node: unknown): string => {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(flat).join(' ');
  return flat((node as { children?: unknown }).children ?? null);
};
const byTestID = (tree: TestRenderer.ReactTestRenderer, id: string) => tree.root.findAll((n) => n.props?.testID === id);
const said = (tree: TestRenderer.ReactTestRenderer, id: string) => flat(byTestID(tree, id)[0].props.children);
/** The View carrying the pan handlers (the chart's root when interactive). */
const panRoot = (tree: TestRenderer.ReactTestRenderer) => tree.root.findAll((n) => typeof n.props?.onMoveShouldSetResponder === 'function'
  && typeof n.props?.onResponderGrant === 'function' && typeof n.type === 'string');
const plotOf = (tree: TestRenderer.ReactTestRenderer, id: string) => tree.root.findAll((n) => n.props.testID === id && typeof n.props.onPress === 'function')[0];

/** RN's touch history for one finger that went down at (x0, y0) and has moved from (px, py) to (x, y). */
const history = (x0: number, y0: number, px: number, py: number, x: number, y: number, prevTs: number, ts: number) => ({
  numberActiveTouches: 1, indexOfSingleActiveTouch: 0, mostRecentTimeStamp: ts,
  touchBank: [{
    touchActive: true, startPageX: x0, startPageY: y0, startTimeStamp: 0,
    currentPageX: x, currentPageY: y, currentTimeStamp: ts, previousPageX: px, previousPageY: py, previousTimeStamp: prevTs,
  }],
});

/**
 * One finger on the chart, as the responder system calls an ancestor View: down at page (x0, y0) over the plot at
 * locationX `lx0`; each `move(dx, dy)` is relative to the start. Returns whether the pan handlers claimed it.
 */
function finger(root: TestRenderer.ReactTestInstance, x0: number, y0: number, lx0: number) {
  const offset = x0 - lx0;
  let ts = 0;
  let last = [x0, y0];
  let granted = false;
  const p = root.props;
  act(() => {
    p.onStartShouldSetResponderCapture({ nativeEvent: { touches: [{}], pageX: x0, locationX: lx0, timestamp: ts }, touchHistory: history(x0, y0, x0, y0, x0, y0, 0, ts) });
    expect(p.onStartShouldSetResponder({ nativeEvent: { touches: [{}] }, touchHistory: history(x0, y0, x0, y0, x0, y0, 0, ts) })).toBe(false);
  });
  const move = (dx: number, dy: number, stepMs = 16) => {
    const prev = last;
    const prevTs = ts;
    ts += stepMs;
    last = [x0 + dx, y0 + dy];
    const ev = { nativeEvent: { touches: [{}], pageX: last[0], pageY: last[1], locationX: last[0] - offset, timestamp: ts }, touchHistory: history(x0, y0, prev[0], prev[1], last[0], last[1], prevTs, ts) };
    act(() => {
      if (!granted) {
        p.onMoveShouldSetResponderCapture(ev);
        if (p.onMoveShouldSetResponder(ev)) { granted = true; p.onResponderGrant(ev); }
      } else {
        p.onResponderMove(ev);
      }
    });
    return granted;
  };
  const release = () => act(() => { if (granted) p.onResponderRelease({ nativeEvent: { touches: [] }, touchHistory: history(x0, y0, last[0], last[1], last[0], last[1], ts, ts + 1) }); });
  return { move, release, granted: () => granted, terminationRequest: () => p.onResponderTerminationRequest({ touchHistory: history(x0, y0, last[0], last[1], last[0], last[1], ts, ts) }) };
}

const data: TrendPoint[] = Array.from({ length: 48 }, (_, i) => ({ t: T0 + i * 3 * H, v: 40 + (i % 10) * 5, detail: `Count ${40 + (i % 10) * 5} % (Rough)` }));
const rest = [{ t: T0 + 20 * 3 * H + 600, v: 77, color: '#000', fill: '#000', detail: 'Resting reading 77 % at 12.600 V (70-85 %, Good)' }];
const chart = (over: Record<string, unknown> = {}) => (
  <TrendChart testID="c" data={data} marks={rest} width={326} height={180} unit="%" yMin={0} yMax={100} interactive {...over} />
);

describe('a horizontal drag scrubs, and reads exactly what a tap reads', () => {
  test('the nearest point is selected, with the tap path\'s readout, and kept on release', () => {
    const tree = render(chart());
    const [root] = panRoot(tree);
    expect(root).toBeDefined();
    expect(said(tree, 'c-selected')).toBe(CHART_TOUCH_PROMPT);
    // Down at plot x 60 (page x 100), drag 8 pt right: past the 6-pt slop and across, so it claims.
    const f = finger(root, 100, 400, 60);
    expect(f.move(8, 1)).toBe(true);
    for (let k = 1; k <= 10; k++) f.move(8 + k * 15, 2);
    const scrubbed = said(tree, 'c-selected');
    expect(scrubbed).toMatch(/ · Count \d+ % \(Rough\) \(tap here to clear\)$/);
    // Once scrubbing, the touch is not handed to a scroll view.
    expect(f.terminationRequest()).toBe(false);
    f.release();
    expect(said(tree, 'c-selected')).toBe(scrubbed);

    // The tap path at the same plot x (60 + 158 = 218) on a fresh chart.
    const tapped = render(chart());
    act(() => { plotOf(tapped, 'c-plot').props.onPress({ nativeEvent: { locationX: 60 + 8 + 150 } }); });
    expect(said(tapped, 'c-selected')).toBe(scrubbed);
  });

  test('a resting-reading dot wins over the count line near it, as on a tap (review N7)', () => {
    const tree = render(chart());
    const [root] = panRoot(tree);
    const geoX = (t: number) => 34 + ((t - data[0].t) / (data[data.length - 1].t - data[0].t)) * (326 - 34 - 8);
    const f = finger(root, 50, 300, 10);
    f.move(10, 0);
    f.move(geoX(rest[0].t) + 2 - 10, 0);
    expect(said(tree, 'c-selected')).toContain('Resting reading 77 %');
  });

  test('ResistanceChart: the same contract, through resistance-chart-plot / -selected', () => {
    const pts: ResistanceChartPoint[] = [0, 1, 2, 3, 4, 5].map((k) => ({
      t: T0 + k * DAY, v: 5 + k / 10, u: 0, segment: 'D', restClass: null, seq: k, whisker: 0.1, breakBefore: false, rested: k % 2 === 0,
    } as ResistanceChartPoint));
    const tree = render(<ResistanceChart points={pts} width={326} interactive />);
    const [root] = panRoot(tree);
    const f = finger(root, 40, 300, 36);
    expect(f.move(10, 2)).toBe(true);
    f.move(200, 3);
    const scrubbed = said(tree, 'resistance-chart-selected');
    expect(scrubbed).toMatch(/ ± 0\.10 mΩ at 25 °C/);
    f.release();
    const tapped = render(<ResistanceChart points={pts} width={326} interactive />);
    act(() => { plotOf(tapped, 'resistance-chart-plot').props.onPress({ nativeEvent: { locationX: 36 + 200 } }); });
    expect(said(tapped, 'resistance-chart-selected')).toBe(scrubbed);
    // Vertical: never.
    const v = finger(panRoot(render(<ResistanceChart points={pts} width={326} interactive />))[0], 40, 300, 36);
    expect(v.move(1, 30)).toBe(false);
  });
});

describe('a vertical drag never claims the touch (the page scrolls)', () => {
  test.each([
    ['straight down', [[0, 8], [0, 40], [1, 120]]],
    ['straight up', [[0, -10], [-2, -60]]],
    ['more down than across', [[5, 7], [20, 25], [40, 41]]],
    ['under the 6-pt slop', [[3, 0], [5, 1]]],
  ] as const)('%s', (_name, moves) => {
    const tree = render(chart());
    const f = finger(panRoot(tree)[0], 100, 400, 60);
    for (const [dx, dy] of moves) expect(f.move(dx, dy)).toBe(false);
    expect(said(tree, 'c-selected')).toBe(CHART_TOUCH_PROMPT);
  });

  test('isHorizontalScrub: 6 pt and more across than up or down', () => {
    expect(isHorizontalScrub(6, 0)).toBe(true);
    expect(isHorizontalScrub(-7, 2)).toBe(true);
    expect(isHorizontalScrub(5, 0)).toBe(false);
    expect(isHorizontalScrub(10, 10)).toBe(false);
    expect(isHorizontalScrub(0, 30)).toBe(false);
    expect(isHorizontalScrub(NaN, 0)).toBe(false);
  });
});

describe('without interactive, the old default', () => {
  test('no battery labels and no markers: no responder and no -plot', () => {
    const tree = render(<TrendChart testID="c" data={data} width={326} />);
    expect(panRoot(tree)).toHaveLength(0);
    expect(byTestID(tree, 'c-plot')).toHaveLength(0);
    expect(tree.root.findAll((n) => typeof n.props.onPress === 'function')).toHaveLength(0);
    const res = render(<ResistanceChart points={[0, 1, 2].map((k) => ({
      t: T0 + k * DAY, v: 5, u: 0, segment: 'D', restClass: null, seq: k, whisker: 0.1, breakBefore: false, rested: false,
    } as ResistanceChartPoint))} width={326} />);
    expect(panRoot(res)).toHaveLength(0);
    expect(byTestID(res, 'resistance-chart-plot')).toHaveLength(0);
  });

  test('battery labels (today\'s rule): the tap only - no scrub, no adjustable role', () => {
    const tree = render(<TrendChart testID="c" data={data.map((d) => ({ ...d, label: 'Battery 1' }))} width={326} />);
    expect(plotOf(tree, 'c-plot')).toBeDefined();
    expect(panRoot(tree)).toHaveLength(0);
    expect(tree.root.findAll((n) => n.props.accessibilityRole === 'adjustable')).toHaveLength(0);
  });

  test('interactive={false} with labels: nothing', () => {
    const tree = render(<TrendChart testID="c" data={data.map((d) => ({ ...d, label: 'Battery 1' }))} width={326} interactive={false} />);
    expect(panRoot(tree)).toHaveLength(0);
    expect(byTestID(tree, 'c-plot')).toHaveLength(0);
  });
});

describe('plot isolation (C.5 item 1)', () => {
  test('TrendPlot does not re-render while the selection moves; it does when its own inputs change', () => {
    const tree = render(chart());
    const [root] = panRoot(tree);
    const before = mockPathRenders;
    expect(before).toBeGreaterThan(0);
    const f = finger(root, 100, 400, 60);
    f.move(8, 0);
    const seen = new Set<string>();
    for (let k = 1; k <= 12; k++) { f.move(8 + k * 17, 0); seen.add(said(tree, 'c-selected')); }
    f.release();
    // The selection really moved (the readout changed many times), and the plot's paths were not rebuilt once.
    expect(seen.size).toBeGreaterThan(5);
    expect(mockPathRenders).toBe(before);
    // A tap and a clear: still not.
    act(() => { plotOf(tree, 'c-plot').props.onPress({ nativeEvent: { locationX: 100 } }); });
    act(() => { tree.root.findAll((n) => n.props.testID === 'c-selected' && typeof n.props.onPress === 'function')[0].props.onPress(); });
    expect(mockPathRenders).toBe(before);
    // Control: a new width is a new plot.
    act(() => { tree.update(chart({ width: 300 })); });
    expect(mockPathRenders).toBeGreaterThan(before);
  });

  test('the cursor is drawn in its own layer over the plot, not inside it', () => {
    const tree = render(chart());
    act(() => { plotOf(tree, 'c-plot').props.onPress({ nativeEvent: { locationX: 100 } }); });
    const plot = plotOf(tree, 'c-plot');
    const overlay = plot.findAll((n) => n.props.pointerEvents === 'none' && typeof n.type === 'string');
    expect(overlay.length).toBeGreaterThan(0);
  });
});

describe('the readout while a finger is down (A.5)', () => {
  test('readout="top": limited to its reserved lines during the scrub, the full text on release', () => {
    const tree = render(chart({ readout: 'top' }));
    const lines = () => byTestID(tree, 'c-selected')[0].props.numberOfLines;
    expect(lines()).toBeUndefined();
    const f = finger(panRoot(tree)[0], 100, 400, 60);
    f.move(10, 0);
    f.move(60, 0);
    expect(lines()).toBe(2);
    f.release();
    expect(lines()).toBeUndefined();
    expect(said(tree, 'c-selected')).toMatch(/\(tap here to clear\)$/);
  });

  test('from medium up, one reserved line', () => {
    act(() => { setWindow(1032, 1376); });
    try {
      const tree = render(chart({ readout: 'top', width: 920 }));
      const f = finger(panRoot(tree)[0], 100, 400, 60);
      f.move(10, 0);
      expect(byTestID(tree, 'c-selected')[0].props.numberOfLines).toBe(1);
      f.release();
      expect(byTestID(tree, 'c-selected')[0].props.numberOfLines).toBeUndefined();
    } finally {
      act(() => { mounted.splice(0).forEach((tr) => tr.unmount()); setWindow(390, 844); });
    }
  });
});

describe('the readout\'s tap-to-clear target reaches 44 pt (A.5 "Readout line")', () => {
  const hit = (tree: TestRenderer.ReactTestRenderer, id: string) => tree.root.findAll((n) => n.props.testID === id && 'hitSlop' in n.props)[0];
  const tall = (box: number, s: { top: number; bottom: number }) => box + s.top + s.bottom;

  test('readoutHitSlop: the whole shortfall, on the side away from the plot', () => {
    expect(readoutHitSlop(18, 'above')).toEqual({ top: 0, bottom: 26 });
    expect(readoutHitSlop(18, 'below')).toEqual({ top: 26, bottom: 0 });
    expect(readoutHitSlop(36, 'below')).toEqual({ top: 8, bottom: 0 });
    expect(readoutHitSlop(60, 'above')).toEqual({ top: 0, bottom: 0 });
    expect(readoutHitSlop(NaN, 'above')).toEqual({ top: 0, bottom: MIN_TOUCH_PT });
  });

  test.each([
    ['bottom', 18, 'bottom'],
    ['top', 36, 'top'],
  ] as const)('TrendChart readout="%s": no slop while idle; with a point picked, >= 44 pt, none over the plot', (readout, box, away) => {
    const tree = render(chart({ readout }));
    expect(hit(tree, 'c-selected-hit').props.hitSlop).toBeUndefined();
    expect(hit(tree, 'c-selected-hit').props.disabled).toBe(true);
    act(() => { plotOf(tree, 'c-plot').props.onPress({ nativeEvent: { locationX: 120 } }); });
    const h = hit(tree, 'c-selected-hit');
    expect(tall(box, h.props.hitSlop)).toBeGreaterThanOrEqual(MIN_TOUCH_PT);
    expect(h.props.hitSlop[away === 'top' ? 'bottom' : 'top']).toBe(0);
    expect(h.props.accessible).toBe(false);
    // It clears exactly as the line's own onPress does, which the Text keeps.
    act(() => { h.props.onPress(); });
    expect(said(tree, 'c-selected')).toBe(CHART_TOUCH_PROMPT);
    expect(hit(tree, 'c-selected-hit').props.hitSlop).toBeUndefined();
    expect(plotOf(tree, 'c-selected')).toBeUndefined();
  });

  test('ResistanceChart and the stacked engine-start graph: the same', () => {
    const res = render(<ResistanceChart points={[0, 1, 2].map((k) => ({
      t: T0 + k * DAY, v: 5, u: 0, segment: 'D', restClass: null, seq: k, whisker: 0.1, breakBefore: false, rested: false,
    } as ResistanceChartPoint))} width={326} interactive />);
    expect(hit(res, 'resistance-chart-selected-hit').props.hitSlop).toBeUndefined();
    act(() => { plotOf(res, 'resistance-chart-plot').props.onPress({ nativeEvent: { locationX: 150 } }); });
    expect(tall(18, hit(res, 'resistance-chart-selected-hit').props.hitSlop)).toBeGreaterThanOrEqual(MIN_TOUCH_PT);
    expect(hit(res, 'resistance-chart-selected-hit').props.hitSlop.top).toBe(0);

    const wave = Array.from({ length: 40 }, (_, i) => ({ tMs: i * 10, volts: i === 10 ? 8 : 12.4, amps: i === 10 ? -700 : -20 }));
    const crank = render(<CrankWaveformChart points={wave} width={326} layout="stacked" />);
    expect(hit(crank, 'crank-chart-selected-hit').props.hitSlop).toBeUndefined();
    act(() => { plotOf(crank, 'crank-chart-plot').props.onPress({ nativeEvent: { locationX: 150 } }); });
    expect(tall(18, hit(crank, 'crank-chart-selected-hit').props.hitSlop)).toBeGreaterThanOrEqual(MIN_TOUCH_PT);
    expect(hit(crank, 'crank-chart-selected-hit').props.hitSlop.top).toBe(0);
  });
});

describe('haptics (A.4.5): the start, then a dot, marker or day crossed, at most once per 150 ms', () => {
  test('one tick when the scrub starts; crossings tick no faster than the spacing; plain moves never', () => {
    const marker = { t: T0 + 50 * H, label: 'New battery · Oct 3' };
    const tree = render(chart({ markers: [marker] }));
    const f = finger(panRoot(tree)[0], 50, 400, 10);
    f.move(8, 0, 16);
    expect(mockSelection).toHaveBeenCalledTimes(1);
    // 1-pt moves inside the first day: nothing to cross.
    for (let k = 9; k < 12; k++) f.move(k, 0, 200);
    expect(mockSelection).toHaveBeenCalledTimes(1);
    // A long sweep crossing many day boundaries in quick 16-ms steps: at most one tick per 150 ms of event time.
    const startCalls = mockSelection.mock.calls.length;
    let elapsed = 0;
    for (let k = 1; k <= 30; k++) { f.move(12 + k * 9, 0, 16); elapsed += 16; }
    const ticks = mockSelection.mock.calls.length - startCalls;
    expect(ticks).toBeGreaterThan(0);
    expect(ticks).toBeLessThanOrEqual(Math.ceil(elapsed / HAPTIC_SPACING_MS) + 1);
    f.release();
  });

  test('crossedStop and dayBoundaries', () => {
    expect(crossedStop(10, 20, [15])).toBe(true);
    expect(crossedStop(20, 10, [15])).toBe(true);
    expect(crossedStop(10, 20, [10])).toBe(false);
    expect(crossedStop(10, 20, [20])).toBe(true);
    expect(crossedStop(10, 20, [25])).toBe(false);
    expect(crossedStop(10, 10, [10])).toBe(false);
    // Three local midnights inside 06:00 Oct 1 .. 06:00 Oct 4 (Chicago); every one of them midnight there.
    const b = dayBoundaries(T0, T0 + 3 * DAY);
    expect(b).toHaveLength(3);
    for (const s of b) expect(new Date(s * 1000).getHours()).toBe(0);
    expect(dayBoundaries(T0, T0)).toEqual([]);
  });
});

describe('VoiceOver (A.5 Accessibility)', () => {
  test('adjustable, with the hint and the readout as its value', () => {
    const tree = render(chart({ accessibilityLabel: 'State of charge, 40 to 85 %' }));
    const plot = plotOf(tree, 'c-plot');
    expect(plot.props.accessibilityRole).toBe('adjustable');
    // A.5 wrote "Touch and drag to read the chart."; P3 acceptance 7 / §E.4 take the drag out (src/ui/chartScrub.ts).
    expect(plot.props.accessibilityHint).toBe('Touch the chart to read a point.');
    expect(plot.props.accessibilityHint).not.toMatch(/drag/i);
    expect(plot.props.accessibilityLabel).toBe('State of charge, 40 to 85 %');
    expect(plot.props.accessibilityValue).toEqual({ text: CHART_TOUCH_PROMPT });
    act(() => { plot.props.onAccessibilityAction({ nativeEvent: { actionName: 'increment' } }); });
    expect(plotOf(tree, 'c-plot').props.accessibilityValue).toEqual({ text: said(tree, 'c-selected') });
  });

  test('increment and decrement step by resting reading, marker and day - never by every point', () => {
    const marker = { t: T0 + 50 * H, label: 'New battery · Oct 3' };
    const tree = render(chart({ markers: [marker] }));
    const step = (actionName: string) => act(() => { plotOf(tree, 'c-plot').props.onAccessibilityAction({ nativeEvent: { actionName } }); });
    const seen: string[] = [];
    for (let k = 0; k < 60; k++) { step('increment'); const s = said(tree, 'c-selected'); if (seen[seen.length - 1] === s) break; seen.push(s); }
    // 48 points over 6 days: one stop per day, plus the dot and the marker's first point - far fewer than 48.
    expect(seen.length).toBeGreaterThanOrEqual(6);
    expect(seen.length).toBeLessThanOrEqual(9);
    expect(seen.some((s) => s.includes('Resting reading 77 %'))).toBe(true);
    step('decrement');
    expect(said(tree, 'c-selected')).toBe(seen[seen.length - 2]);
  });

  test('accessibilitySteps / stepFrom', () => {
    const pts = [{ t: 0 }, { t: 10 }, { t: DAY + 5 }, { t: DAY + 6 }, { t: 2 * DAY + 1 }].map((p) => ({ t: T0 + p.t }));
    const steps = accessibilitySteps(pts, [pts[1]], [T0 + DAY + 6]);
    expect(steps.map((p) => p.t - T0)).toEqual([0, 10, DAY + 5, DAY + 6, 2 * DAY + 1]);
    expect(stepFrom(steps, null, 1)?.t).toBe(T0);
    expect(stepFrom(steps, null, -1)?.t).toBe(T0 + 2 * DAY + 1);
    expect(stepFrom(steps, T0 + 10, 1)?.t).toBe(T0 + DAY + 5);
    expect(stepFrom(steps, T0 + 2 * DAY + 1, 1)).toBeNull();
    expect(stepFrom(steps, T0, -1)).toBeNull();
  });
});
