/**
 * E46 spec A.5 "Engine-start graph", A.8.3 and C.5 item 3: CrankWaveformChart layout="stacked" (CrankStackedChart).
 *
 * - The same-instant label's numbers are `sameInstant`'s exactly, and its dots sit at sameInstant.tMs, ON the traces.
 * - With sameInstant null - including a v1-shaped event, whose iAtVmin and tVminMs are null, given its vMin and iPeak -
 *   there is no line, no pair of dots and no "same instant" words; noLineReason is the caption instead.
 * - The voltage panel's 9.6 V line is there, dashed in `bad`, labelled "9.6 V minimum" (from CRANK_FLOOR_V).
 * - The judged bracket's label is avgV; the first INRUSH_MS after the dip is labelled as not judged.
 * - The current panel plots current DRAWN, positive up; one scrub cursor reads "212 ms · 7.67 V · 871 A drawn".
 * SYNTHETIC trace, shaped like a normal start (a dip under 9.6 V that is not judged, then ~10.2 V while cranking).
 */
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { CRANK_FLOOR_V } from '../src/domain/chemistry';
import { INRUSH_MS } from '../src/domain/crankQuality';
import type { WaveformPoint } from '../src/device/contract';
import { CrankWaveformChart } from '../src/ui/charts';
import { CrankStackedChart, crankPointText, drawnText, INRUSH_CHUNKS, INRUSH_TEXT, niceTicks, sameInstantText, stepDecimals, wrapLabel } from '../src/ui/CrankStackedChart';
import { labelW } from '../src/ui/TrendPlot';
import { lightTheme as t } from '../src/ui/theme';

let mockPathRenders = 0;
jest.mock('react-native-svg', () => {
  const actual = jest.requireActual('react-native-svg');
  const R = jest.requireActual('react');
  const Path = (p: object) => { mockPathRenders += 1; return R.createElement(actual.Path, p); };
  return { ...actual, __esModule: true, default: actual.default, Path };
});
jest.mock('expo-haptics', () => ({ selectionAsync: () => Promise.resolve(), notificationAsync: jest.fn(), NotificationFeedbackType: { Success: 0 } }));

const mounted: TestRenderer.ReactTestRenderer[] = [];
const render = (el: React.ReactElement) => {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => { tree = TestRenderer.create(el); });
  mounted.push(tree);
  return tree;
};
afterEach(() => { act(() => { mounted.splice(0).forEach((tr) => tr.unmount()); }); });

const flat = (node: unknown): string => {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(flat).join(' ');
  return flat((node as { children?: unknown }).children ?? null);
};
const byTestID = (tree: TestRenderer.ReactTestRenderer, id: string) => tree.root.findAll((n) => n.props?.testID === id);
const one = (tree: TestRenderer.ReactTestRenderer, id: string) => byTestID(tree, id)[0];
/** Every string the chart shows: SVG text and RN Text. */
const allText = (tree: TestRenderer.ReactTestRenderer) => tree.root.findAll((n) => n.props?.children != null
  && (typeof n.props.children === 'string' || typeof n.props.children === 'number' || Array.isArray(n.props.children)))
  .map((n) => [n.props.children].flat(Infinity).map((c) => (typeof c === 'string' || typeof c === 'number' ? String(c) : '')).join('')).join(' | ');
/** The stroked paths, voltage then current (one per `d`: the render tree holds each SVG element at several levels). */
const svgPaths = (tree: TestRenderer.ReactTestRenderer) => tree.root.findAll((n) => typeof n.props?.d === 'string' && n.props.fill === 'none')
  .filter((n, i, a) => a.findIndex((m) => m.props.d === n.props.d) === i);
/** Host nodes only, for counting. */
const hostsByTestID = (tree: TestRenderer.ReactTestRenderer, id: string) => byTestID(tree, id).filter((n) => typeof n.type === 'string');
/** An SVG text's string ({a} V minimum is two children). */
const svgString = (n: TestRenderer.ReactTestInstance) => [n.props.children].flat().join('');
/** The SvgText elements (not their host copies) carrying a testID, e.g. the inrush label's lines. */
const svgTexts = (tree: TestRenderer.ReactTestRenderer, id: string) => byTestID(tree, id).filter((n) => typeof n.type !== 'string' && typeof n.props.children === 'string');
const vertices = (d: string) => [...d.matchAll(/[ML] (-?[\d.]+) (-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])] as const);

// A normal start, 4-ms samples from -100 ms: rest, a fall to the dip at 212 ms (7.67 V, 871 A drawn), the starter
// kicking in, ~10.2 V while cranking, then the engine catches at 800 ms and the alternator charges.
const wave: WaveformPoint[] = [];
for (let ms = -100; ms <= 1000; ms += 4) {
  let volts: number; let amps: number;
  if (ms < 0) { volts = 12.45; amps = -2; }
  else if (ms <= 212) { volts = 12.45 - (4.78 * ms) / 212; amps = -2 - (869 * ms) / 212; }
  else if (ms <= 262) { volts = 7.67 + ((ms - 212) / 50) * 2.4; amps = -871 + ((ms - 212) / 50) * 500; }
  else if (ms <= 800) { volts = 10.21 + 0.05 * Math.sin(ms / 9); amps = -300 - 20 * Math.sin(ms / 9); }
  else { volts = 14.1; amps = 40; }
  wave.push({ tMs: ms, volts: Math.round(volts * 1000) / 1000, amps: Math.round(amps * 10) / 10 });
}
const DIP = wave.find((p) => p.tMs === 212)!;
const SAME = { volts: 7.67, amps: 871, tMs: 212 };
const JUDGED = { fromMs: 212 + INRUSH_MS, toMs: 800, avgV: 10.21 };
const PANELS = { voltage: 150, current: 100, gap: 8 };
const stacked = (over: Record<string, unknown> = {}) => (
  <CrankWaveformChart points={wave} width={326} floorV={CRANK_FLOOR_V} axisFont={11} layout="stacked" panelHeights={PANELS}
    sameInstant={SAME} judged={JUDGED} noLineReason={null} {...over} />
);
const V1_REASON = 'This monitor\'s firmware did not save the current at the lowest voltage, so no same-instant pair is shown.';

test('the trace really has its dip where sameInstant says (the fixture is honest)', () => {
  expect(DIP.volts).toBe(7.67);
  expect(DIP.amps).toBe(-871);
});

describe('the same instant: drawn from sameInstant only', () => {
  test('the label\'s numbers are sameInstant\'s exactly', () => {
    const tree = render(stacked());
    const label = flat(one(tree, 'crank-same-instant').props.children);
    expect(label).toBe('7.67 V · 871 A at the same instant');
    expect(label).toBe(sameInstantText(SAME));
    const [v, a] = label.match(/^([\d.]+) V · (\d+) A at the same instant$/)!.slice(1).map(Number);
    expect(v).toBe(SAME.volts);
    expect(a).toBe(SAME.amps);
    // The text scan the absence tests below rely on does see these words when they are drawn.
    expect(allText(tree)).toMatch(/same instant/i);
    expect(allText(tree)).toMatch(/871 A/);
  });

  test('one vertical line through both panels, and a dot on each trace, at tMs', () => {
    const tree = render(stacked());
    const line = one(tree, 'crank-same-instant-line');
    const dv = one(tree, 'crank-same-instant-volts');
    const da = one(tree, 'crank-same-instant-amps');
    expect(line.props.x1).toBe(line.props.x2);
    expect(dv.props.cx).toBe(line.props.x1);
    expect(da.props.cx).toBe(line.props.x1);
    // Painted UNDER the traces, so it never hides the dip it marks (simulator); the dots are painted over them.
    const order = tree.root.findAll((n) => typeof n.type !== 'string' && (n.props?.testID === 'crank-same-instant-line' || n.props?.testID === 'crank-same-instant-volts'
      || (typeof n.props?.d === 'string' && n.props.fill === 'none')));
    const idx = (pred: (n: TestRenderer.ReactTestInstance) => boolean) => order.findIndex(pred);
    expect(idx((n) => n.props.testID === 'crank-same-instant-line')).toBeLessThan(idx((n) => typeof n.props.d === 'string'));
    expect(idx((n) => n.props.testID === 'crank-same-instant-volts')).toBeGreaterThan(idx((n) => typeof n.props.d === 'string'));
    // Through both panels: from the voltage plot down past the current dot.
    expect(line.props.y1).toBeLessThan(dv.props.cy);
    expect(line.props.y2).toBeGreaterThan(da.props.cy);
    // At tMs and ON the traces: the sample at 212 ms is the vertex the dots sit on (paths print one decimal).
    const [pv, pc] = svgPaths(tree).map((p) => vertices(p.props.d));
    const i = wave.indexOf(DIP);
    expect(Math.abs(pv[i][0] - dv.props.cx)).toBeLessThan(0.06);
    expect(Math.abs(pv[i][1] - dv.props.cy)).toBeLessThan(0.06);
    expect(Math.abs(pc[i][0] - da.props.cx)).toBeLessThan(0.06);
    expect(Math.abs(pc[i][1] - da.props.cy)).toBeLessThan(0.06);
    // The voltage dot is the lowest point of the voltage trace; the current dot is near the top of its panel.
    expect(dv.props.cy).toBeGreaterThan(Math.max(...pv.map((q) => q[1])) - 0.06);
  });

  test('a moved tMs moves the line and the dots with it (they are not pinned to the trace\'s minimum)', () => {
    const a = one(render(stacked()), 'crank-same-instant-line').props.x1 as number;
    const b = one(render(stacked({ sameInstant: { ...SAME, tMs: 300 } })), 'crank-same-instant-line').props.x1 as number;
    expect(b).toBeGreaterThan(a);
  });

  test.each([
    ['null, with the reason', { sameInstant: null, noLineReason: V1_REASON }],
    ['undefined', { sameInstant: undefined }],
    ['not finite', { sameInstant: { volts: NaN, amps: 871, tMs: 212 } }],
  ])('%s: no line, no pair of dots, no "same instant" words', (_n, over) => {
    const tree = render(stacked(over));
    expect(byTestID(tree, 'crank-same-instant-line')).toHaveLength(0);
    expect(byTestID(tree, 'crank-same-instant-volts')).toHaveLength(0);
    expect(byTestID(tree, 'crank-same-instant-amps')).toHaveLength(0);
    expect(byTestID(tree, 'crank-same-instant')).toHaveLength(0);
    expect(allText(tree)).not.toMatch(/same instant/i);
  });

  test('null: the caption says why', () => {
    const tree = render(stacked({ sameInstant: null, noLineReason: V1_REASON }));
    expect(flat(one(tree, 'crank-no-line-reason').props.children)).toBe(V1_REASON);
  });

  test('⚠️ a v1-shaped event (iAtVmin and tVminMs null): even given its vMin and its PEAK current, no pair is made up', () => {
    // What a screen has for a v1 start: vMin, vRest and iPeak, but no same-conversion current. crankFormula's atDipA
    // would be iPeak here (crankShown.ts:194); a "same instant" label from it would be a lie.
    const v1 = { vMin: DIP.volts, vRest: 12.45, iPeak: -871, iAtVmin: null, tVminMs: null };
    const tree = render(
      <CrankWaveformChart points={wave} width={326} floorV={CRANK_FLOOR_V} layout="stacked" vMin={v1.vMin} vRest={v1.vRest} iPeak={v1.iPeak}
        sameInstant={null} judged={null} noLineReason={V1_REASON} />,
    );
    expect(byTestID(tree, 'crank-same-instant-line')).toHaveLength(0);
    expect(byTestID(tree, 'crank-same-instant-amps')).toHaveLength(0);
    expect(allText(tree)).not.toMatch(/same instant/i);
    expect(allText(tree)).not.toMatch(/871 A/);
    // The trace's own lowest sample is still marked - a point of the trace, with no current beside it.
    expect(hostsByTestID(tree, 'crank-lowest')).toHaveLength(1);
    expect(flat(one(tree, 'crank-no-line-reason').props.children)).toBe(V1_REASON);
  });
});

describe('the voltage panel', () => {
  test('the 9.6 V line is there, dashed in bad, and labelled "9.6 V minimum" from the constant', () => {
    const tree = render(stacked());
    const line = one(tree, 'crank-floor-line');
    expect(line.props.stroke).toBe(t.bad);
    expect(line.props.strokeDasharray).toBeTruthy();
    expect(line.props.y1).toBe(line.props.y2);
    expect(svgString(one(tree, 'crank-floor-label'))).toBe(`${CRANK_FLOOR_V.toFixed(1)} V minimum`);
    expect(svgString(one(tree, 'crank-floor-label'))).toBe('9.6 V minimum');
    expect(one(tree, 'crank-floor-label').props.fill).toBe(t.badText);
    // One text run: two runs under textAnchor="end" overprinted on the simulator ("V mi9.6mum").
    expect(typeof one(tree, 'crank-floor-label').props.children).toBe('string');
    // Inside the voltage panel, above the dip dot (9.6 V is above 7.67 V).
    expect(line.props.y1).toBeLessThan(one(tree, 'crank-same-instant-volts').props.cy);
    expect(line.props.y1).toBeLessThan(PANELS.voltage);
  });

  test('the panel titles carry the units', () => {
    const text = allText(render(stacked()));
    expect(text).toContain('Voltage, V');
    expect(text).toContain('Current drawn, A');
  });

  test('the judged bracket\'s label is avgV; the inrush is labelled as not judged', () => {
    const tree = render(stacked());
    const label = flat(one(tree, 'crank-judged-label').props.children);
    expect(label).toBe('Judged here: average 10.21 V');
    expect(Number(label.match(/average ([\d.]+) V$/)![1])).toBe(JUDGED.avgV);
    const bracket = one(tree, 'crank-judged-bracket');
    // It starts INRUSH_MS after the dip (262 ms, between the 260 and 264 ms samples) and runs to the catch (800 ms).
    const pv = vertices(svgPaths(tree)[0].props.d);
    const xAt = (ms: number) => pv[wave.findIndex((p) => p.tMs === ms)][0];
    expect(bracket.props.x).toBeGreaterThan(xAt(260) - 0.06);
    expect(bracket.props.x).toBeLessThan(xAt(264) + 0.06);
    expect(Math.abs(bracket.props.x + bracket.props.width - xAt(800))).toBeLessThan(0.06);
    expect(bracket.props.x).toBeGreaterThan(one(tree, 'crank-same-instant-line').props.x1);
    expect(bracket.props.fill).toBe(t.surfaceAlt);
    // The words sit in the row ABOVE the bar, so the bar's end caps never cut them (simulator, start #82); they start
    // no further left than the bar.
    const words = one(tree, 'crank-judged-label');
    expect(words.props.y).toBeLessThanOrEqual(bracket.props.y);
    expect(words.props.x).toBeGreaterThanOrEqual(bracket.props.x);
    // RE-PINNED by E46 QA defect 4 (was `allText(tree).toContain('Starter kicking in (not judged)')`): the words may
    // now wrap, at "Starter kicking in" / "(not judged)" only, so they are read line by line and joined.
    const inrush = svgTexts(tree, 'crank-inrush-label');
    expect(inrush.map(svgString).join(' ')).toBe(INRUSH_TEXT);
    // They END just left of the dashed inrush mark, so none of them sits under the judged bar (QA: "Starter kicking in
    // (not judged)" sat under the long grey bar and read as its caption).
    for (const n of inrush) {
      expect(n.props.textAnchor).toBe('end');
      expect(n.props.x).toBeLessThanOrEqual(bracket.props.x);
    }
    // Nothing judged: no bracket, no inrush words.
    const none = render(stacked({ judged: null }));
    expect(byTestID(none, 'crank-judged-bracket')).toHaveLength(0);
    expect(allText(none)).not.toMatch(/Judged here|not judged/);
  });
});

/** The words of a legend entry (its RN Text strings). */
const legendWords = (n: TestRenderer.ReactTestInstance) => n.findAll((m) => typeof m.props?.children === 'string').map((m) => m.props.children as string).join(' ');

describe('E46 QA defect 4: the inrush words label the inrush mark, not the judged bar', () => {
  test('wrapLabel breaks only between "Starter", "kicking in" and "(not judged)", in the fewest lines that fit', () => {
    const cw = 6;
    expect(wrapLabel(INRUSH_CHUNKS, labelW(INRUSH_TEXT, cw), cw)).toEqual([INRUSH_TEXT]);
    expect(wrapLabel(INRUSH_CHUNKS, labelW('Starter kicking in', cw), cw)).toEqual(['Starter kicking in', '(not judged)']);
    expect(wrapLabel(INRUSH_CHUNKS, labelW('(not judged)', cw), cw)).toEqual(['Starter', 'kicking in', '(not judged)']);
    expect(wrapLabel(INRUSH_CHUNKS, labelW('(not judged)', cw) - 1, cw)).toBeNull();
    expect(INRUSH_CHUNKS.join(' ')).toBe(INRUSH_TEXT);
  });

  test('at every width and text size the words end left of the bar, or (no room at all) move to the legend', () => {
    for (const width of [256, 326, 548, 912]) {
      for (const axisFont of [11, 14]) {
        const tree = render(stacked({ width, axisFont }));
        const bar = one(tree, 'crank-judged-bracket');
        const words = svgTexts(tree, 'crank-inrush-label');
        const legend = byTestID(tree, 'crank-inrush-legend');
        // RE-PINNED by E46 QA pass 2 (was: the last resort is one SVG line on a row of its own under the bar's row,
        // which is exactly where it read as the bar's caption on Silverback Corolla start #66). Now exactly one of the
        // two places carries the words: beside the mark, every line ending left of the bar; or the legend, with no
        // inrush words anywhere in the plot.
        if (words.length) {
          expect(legend).toHaveLength(0);
          expect(words.map(svgString).join(' ')).toBe(INRUSH_TEXT);
          for (const n of words) { expect(n.props.textAnchor).toBe('end'); expect(n.props.x).toBeLessThanOrEqual(bar.props.x); }
        } else {
          expect(legend.length).toBeGreaterThan(0);
          expect(legendWords(legend[0])).toContain(INRUSH_TEXT);
        }
      }
    }
  });

  test('the dip at the very start of the trace leaves no room: the words go to the legend, never under the judged bar', () => {
    // Silverback Corolla start #66 (QA pass 2): the judged window starts so near the left edge that even
    // "(not judged)" does not fit left of the dashed mark.
    const early = wave.filter((p) => p.tMs >= 200);
    const tree = render(stacked({ points: early }));
    const bar = one(tree, 'crank-judged-bracket');
    // No inrush words inside the plot at all - so none can sit under or inside the judged bar.
    expect(svgTexts(tree, 'crank-inrush-label')).toHaveLength(0);
    const svgStrings = tree.root.findAll((n) => typeof n.type !== 'string' && typeof n.props?.children === 'string'
      && n.props.fontSize != null).map(svgString);
    expect(svgStrings.join(' | ')).toMatch(/Judged here: average 10\.21 V/);   // the search does see the plot's words
    expect(svgStrings.join(' | ')).not.toMatch(/not judged|kicking in/);
    // The legend names the dashed line, with the same words, drawn as the plot draws the mark.
    const legend = byTestID(tree, 'crank-inrush-legend');
    expect(legend.length).toBeGreaterThan(0);
    expect(legendWords(legend[0])).toContain(INRUSH_TEXT);
    const dash = legend[0].findAll((n) => n.props?.strokeDasharray != null);
    expect(dash.length).toBeGreaterThan(0);
    expect(dash[0].props.strokeDasharray).toBe('2 2');
    // The dashed mark itself is still drawn, ending at the bar's left edge, and the plot gives up no header row for it:
    // the voltage plot starts right under the bar's row.
    const marks = tree.root.findAll((n) => typeof n.type !== 'string' && n.props?.strokeDasharray === '2 2' && n.props.x2 != null);
    expect(marks.length).toBeGreaterThan(0);
    expect(marks[0].props.x2).toBeLessThanOrEqual(bar.props.x);
    // With room, there is no legend entry: the words are beside the mark instead (no duplicate).
    expect(byTestID(render(stacked()), 'crank-inrush-legend')).toHaveLength(0);
  });
});

describe('the current panel and the shared axis', () => {
  test('current drawn plots upward; current into the battery plots below zero', () => {
    const tree = render(stacked());
    const pc = vertices(svgPaths(tree)[1].props.d);
    const at = (ms: number) => pc[wave.findIndex((p) => p.tMs === ms)][1];
    // 871 A drawn is higher on the screen (smaller y) than 2 A drawn; 40 A charging is lower than both.
    expect(at(212)).toBeLessThan(at(-100));
    expect(at(1000)).toBeGreaterThan(at(-100));
  });

  test('ms ticks at a nice step on one shared axis, the last one with its unit', () => {
    const text = allText(render(stacked()));
    expect(text).toMatch(/\b1000 ms\b/);
    expect(niceTicks(-100, 1000, 4)).toEqual({ ticks: [0, 500, 1000], step: 500 });
    expect(niceTicks(0, 750, 4).ticks).toEqual([0, 200, 400, 600]);
    expect(niceTicks(7.27, 12.75, 3)).toEqual({ ticks: [8, 10, 12], step: 2 });
    // A 2.5 V step prints 12.5, never "13" (simulator, Luke v2.2 start #82).
    expect([stepDecimals(2.5), stepDecimals(2), stepDecimals(0.25), stepDecimals(500)]).toEqual([1, 0, 2, 0]);
    const tall = render(stacked({ points: wave.map((p) => (p.tMs > 800 ? { ...p, volts: 14.4 } : p)) }));
    const vTicks = tall.root.findAll((n) => n.props?.textAnchor === 'end' && typeof n.props?.children === 'string' && /^\d+(\.\d)?$/.test(n.props.children) && typeof n.type !== 'string')
      .map((n) => n.props.children as string);
    expect(vTicks).toEqual(expect.arrayContaining(["7.5", "10.0", "12.5"]));
  });
});

describe('one scrub cursor through both panels', () => {
  test('a tap at the dip reads "212 ms · 7.67 V · 871 A drawn"', () => {
    const tree = render(stacked());
    const x = one(tree, 'crank-same-instant-line').props.x1 as number;
    const plot = tree.root.findAll((n) => n.props.testID === 'crank-chart-plot' && typeof n.props.onPress === 'function')[0];
    act(() => { plot.props.onPress({ nativeEvent: { locationX: x } }); });
    expect(flat(one(tree, 'crank-chart-selected').props.children)).toBe('212 ms · 7.67 V · 871 A drawn');
    expect(plot.props.accessibilityRole).toBe('adjustable');
  });

  test('a horizontal drag claims the touch and scrubs; a vertical one never does', () => {
    const tree = render(stacked());
    const root = tree.root.findAll((n) => typeof n.props?.onMoveShouldSetResponder === 'function' && typeof n.type === 'string')[0];
    const th = (x: number, y: number, px: number, py: number, ts: number) => ({
      numberActiveTouches: 1, indexOfSingleActiveTouch: 0, mostRecentTimeStamp: ts,
      touchBank: [{ touchActive: true, startPageX: 100, startPageY: 100, startTimeStamp: 0, currentPageX: x, currentPageY: y, currentTimeStamp: ts, previousPageX: px, previousPageY: py, previousTimeStamp: ts - 16 }],
    });
    act(() => { root.props.onStartShouldSetResponderCapture({ nativeEvent: { touches: [{}] }, touchHistory: th(100, 100, 100, 100, 1) }); });
    const down = { nativeEvent: { touches: [{}], pageX: 100, locationX: 100, timestamp: 17 }, touchHistory: th(100, 130, 100, 100, 17) };
    act(() => { root.props.onMoveShouldSetResponderCapture(down); });
    expect(root.props.onMoveShouldSetResponder(down)).toBe(false);
    act(() => { root.props.onStartShouldSetResponderCapture({ nativeEvent: { touches: [{}] }, touchHistory: th(100, 100, 100, 100, 40) }); });
    const across = { nativeEvent: { touches: [{}], pageX: 120, locationX: 120, timestamp: 56 }, touchHistory: th(120, 101, 100, 100, 56) };
    act(() => { root.props.onMoveShouldSetResponderCapture(across); });
    expect(root.props.onMoveShouldSetResponder(across)).toBe(true);
    act(() => { root.props.onResponderGrant(across); });
    expect(flat(one(tree, 'crank-chart-selected').props.children)).toMatch(/^-?\d+ ms · \d+\.\d\d V · \d+ A (drawn|into the battery)$/);
    expect(root.props.onResponderTerminationRequest({ touchHistory: th(120, 101, 120, 101, 57) })).toBe(false);
  });

  test('drawnText / crankPointText', () => {
    expect(drawnText(-871)).toBe('871 A drawn');
    expect(drawnText(40)).toBe('40 A into the battery');
    expect(drawnText(0.3)).toBe('0 A drawn');
    expect(drawnText(-0.2)).toBe('0 A drawn');
    expect(crankPointText(DIP)).toBe('212 ms · 7.67 V · 871 A drawn');
  });

  test('a screen re-render with equal sameInstant / judged objects does not rebuild the plot', () => {
    const tree = render(stacked());
    const before = mockPathRenders;
    act(() => { tree.update(stacked({ sameInstant: { ...SAME }, judged: { ...JUDGED } })); });
    expect(mockPathRenders).toBe(before);
    act(() => { tree.update(stacked({ judged: { ...JUDGED, avgV: 10.3 } })); });
    expect(mockPathRenders).toBeGreaterThan(before);
  });
});

describe('fewer than two samples', () => {
  test('the stacked chart says there is no graph, as the overlay does', () => {
    const tree = render(<CrankStackedChart points={[]} width={326} sameInstant={SAME} />);
    expect(flat(tree.toJSON())).toBe('No start graph saved for this start');
    expect(byTestID(tree, 'crank-same-instant-line')).toHaveLength(0);
  });
});
