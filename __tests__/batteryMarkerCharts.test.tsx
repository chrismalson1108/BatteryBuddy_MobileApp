/**
 * OPEN_WORK E45 A3: the chart components across a battery change - the "New battery" marker is drawn with its label,
 * the two batteries are two strokes (never joined), a new battery with nothing to show still widens the axis to its
 * marker, and a tap names the battery a point belongs to with the figure's range and tier. SYNTHETIC inputs; the
 * real-row composition is __tests__/historyAcrossBatteries.test.ts and the screens batterySwapCharts.screens.test.tsx.
 */

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { CHART_TOUCH_PROMPT, TrendChart, type TrendPoint } from '../src/ui/charts';
import { ResistanceChart } from '../src/ui/ResistanceChart';
import type { ResistanceChartPoint } from '../src/domain/history';

const H = 3600;
const SWAP = 1794855362;
const MARKER = { t: SWAP, label: 'New battery · Nov 16, 2026' };

const byName = (tree: TestRenderer.ReactTestRenderer, name: string) => tree.root
  .findAll((n) => (n.type as unknown) === name || (typeof n.type === 'function' && (n.type as any).name === name), { deep: true })
  .filter((n, i, a) => a.findIndex((m) => m.props === n.props) === i);
const textOf = (node: any): string => {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf(node.children ?? null);
};
/** The strings drawn as SVG text (react-native-svg's Text, which the test renderer does not flatten into toJSON). */
const svgTexts = (tree: TestRenderer.ReactTestRenderer): string[] => tree.root
  .findAll((n) => typeof n.props?.children === 'string' && n.props?.fontSize != null).map((n) => n.props.children as string);
const moves = (d: string) => (d.match(/M /g) ?? []).length;
const render = (el: React.ReactElement) => {
  let tree: TestRenderer.ReactTestRenderer;
  act(() => { tree = TestRenderer.create(el); });
  return tree!;
};

describe('TrendChart across a battery change', () => {
  const old: TrendPoint[] = [-30, -20, -10].map((k) => ({ t: SWAP + k * H, v: 80 + k / 10, label: 'Battery 1', detail: 'Count 77 % (70–90 %, Rough)' }));
  const fresh: TrendPoint[] = [10, 20].map((k, i) => ({ t: SWAP + k * H, v: 95, label: 'Current battery', ...(i === 0 ? { breakBefore: true } : {}) }));

  test('the marker is drawn, dashed, with its label, between the two batteries', () => {
    const tree = render(<TrendChart data={[...old, ...fresh]} width={300} color="#00f" markers={[MARKER]} />);
    const lines = byName(tree, 'Line').filter((l) => l.props.testID === 'chart-battery-marker');
    expect(lines).toHaveLength(1);
    // Distinct from a capture-change break (1 px, '3 3', faint): heavier, longer dashes, the text colour (review N1).
    expect(lines[0].props.strokeDasharray).toBe('6 3');
    expect(lines[0].props.strokeWidth).toBeGreaterThan(1.5);
    expect(svgTexts(tree)).toContain('New battery · Nov 16, 2026');
    // Between the batteries: right of the last old point, left of the first new one.
    const x = lines[0].props.x1 as number;
    const xs = (byName(tree, 'Path').find((p) => p.props.fill === 'none')!.props.d as string).match(/[ML] (-?\d+\.\d)/g)!.map((m) => Number(m.slice(2)));
    expect(x).toBeGreaterThan(xs[2]);
    expect(x).toBeLessThan(xs[3]);
  });

  test('two strokes, no segment joining the last old point to the first new one', () => {
    const tree = render(<TrendChart data={[...old, ...fresh]} width={300} color="#00f" markers={[MARKER]} />);
    const line = byName(tree, 'Path').find((p) => p.props.fill === 'none')!.props.d as string;
    expect(moves(line)).toBe(2);
    // Without the break it would be one stroke: the break, not a time gap, does it (gapS is not set here).
    const joined = render(<TrendChart data={[...old, ...fresh.map(({ breakBefore: _b, ...p }) => p)]} width={300} color="#00f" />);
    expect(moves(byName(joined, 'Path').find((p) => p.props.fill === 'none')!.props.d)).toBe(1);
  });

  test('a new battery with nothing to show yet: the axis reaches its marker, so the marker is on the chart', () => {
    const tree = render(<TrendChart data={old} width={300} color="#00f" markers={[MARKER]} />);
    expect(byName(tree, 'Line').filter((l) => l.props.testID === 'chart-battery-marker')).toHaveLength(1);
    // A marker before the first point is off this chart's window and is not drawn.
    const before = render(<TrendChart data={old} width={300} color="#00f" markers={[{ t: SWAP - 100 * H, label: 'New battery' }]} />);
    expect(byName(before, 'Line').filter((l) => l.props.testID === 'chart-battery-marker')).toHaveLength(0);
  });

  test('a tap names the nearest point, its figure with range and tier, and its battery', () => {
    const tree = render(<TrendChart testID="c" data={[...old, ...fresh]} width={300} color="#00f" markers={[MARKER]} />);
    const plot = tree.root.findAll((n) => n.props.testID === 'c-plot' && typeof n.props.onPress === 'function')[0];
    const said = () => textOf(tree.root.findAll((n) => n.props.testID === 'c-selected')[0].props.children);
    expect(said()).toContain('Tap the chart to see a point and which battery it belongs to.');
    act(() => { plot.props.onPress({ nativeEvent: { locationX: 34 } }); });
    expect(said()).toMatch(/· Count 77 % \(70–90 %, Rough\) · Battery 1 \(tap here to clear\)$/);
    act(() => { plot.props.onPress({ nativeEvent: { locationX: 292 } }); });
    expect(said()).toMatch(/· 95\.0 · Current battery \(tap here to clear\)$/);
    // Tapping the line clears it (review N7).
    const line = tree.root.findAll((n) => n.props.testID === 'c-selected' && typeof n.props.onPress === 'function')[0];
    act(() => { line.props.onPress(); });
    expect(said()).toContain('Tap the chart to see a point and which battery it belongs to.');
  });

  test('a resting-reading dot wins a tap over the count line at nearly the same place (review N7)', () => {
    const dot = { t: old[2].t + 600, v: 85, color: '#000', label: 'Battery 1', detail: 'Resting reading 85 % at 12.600 V (80–90 %, Estimated)' };
    const tree = render(<TrendChart testID="d" data={[...old, ...fresh]} width={300} color="#00f" markers={[MARKER]} marks={[dot]} />);
    const plot = tree.root.findAll((n) => n.props.testID === 'd-plot' && typeof n.props.onPress === 'function')[0];
    const xs = (byName(tree, 'Path').find((p) => p.props.fill === 'none')!.props.d as string).match(/[ML] (-?\d+\.\d)/g)!.map((m) => Number(m.slice(2)));
    act(() => { plot.props.onPress({ nativeEvent: { locationX: xs[2] } }); });
    expect(textOf(tree.root.findAll((n) => n.props.testID === 'd-selected')[0].props.children)).toContain('Resting reading 85 %');
  });

  test('⚠️ the marker labels sit in a band ABOVE the plot, not over the data (review S5); close labels take two rows', () => {
    const top = render(<TrendChart data={[...old, ...fresh].map((p) => ({ ...p, v: 100 }))} width={300} color="#00f" yMin={0} yMax={100} markers={[MARKER]} />);
    const label = top.root.findAll((n) => n.props?.children === 'New battery · Nov 16, 2026' && n.props?.fontSize != null)[0];
    const line = byName(top, 'Path').find((p) => p.props.fill === 'none')!.props.d as string;
    const plotTop = Math.min(...line.match(/[ML] -?\d+\.\d (-?\d+\.\d)/g)!.map((m) => Number(m.split(' ')[2])));
    expect(label.props.y).toBeLessThan(plotTop - 2);
    // Without markers the plot starts where it always did.
    const plain = render(<TrendChart data={[...old, ...fresh].map((p) => ({ ...p, v: 100 }))} width={300} color="#00f" yMin={0} yMax={100} />);
    const plainTop = Math.min(...(byName(plain, 'Path').find((p) => p.props.fill === 'none')!.props.d as string).match(/[ML] -?\d+\.\d (-?\d+\.\d)/g)!.map((m) => Number(m.split(' ')[2])));
    expect(plainTop).toBe(10);
    // Two markers a few hours apart: two rows.
    const two = render(<TrendChart data={[...old, ...fresh]} width={300} color="#00f" markers={[MARKER, { t: SWAP + 3 * H, label: 'New battery · Nov 16, 2026' }]} />);
    const ys = two.root.findAll((n) => n.props?.children === 'New battery · Nov 16, 2026' && n.props?.fontSize != null).map((n) => n.props.y as number);
    expect(new Set(ys).size).toBe(2);
  });

  test('untilS runs the axis on to today, so a battery with nothing yet shows how long it has been fitted (review N2)', () => {
    const tree = render(<TrendChart data={old} width={300} color="#00f" markers={[MARKER]} untilS={SWAP + 100 * H} />);
    const mx = byName(tree, 'Line').filter((l) => l.props.testID === 'chart-battery-marker')[0].props.x1 as number;
    // The marker is no longer at the right edge (x = 34 + 258).
    expect(mx).toBeLessThan(200);
  });

  test('a chart with no markers and no labels is exactly as before: no tap layer, no caption', () => {
    const tree = render(<TrendChart data={old.map(({ label: _l, detail: _d, ...p }) => p)} width={300} color="#00f" />);
    expect(tree.root.findAll((n) => typeof n.props.onPress === 'function')).toHaveLength(0);
    expect(textOf(tree.toJSON())).not.toContain('Tap the chart');
    expect(textOf(tree.toJSON())).not.toContain('Touch and drag');
    expect(textOf(tree.toJSON())).not.toContain(CHART_TOUCH_PROMPT);
  });

  // A.5 / A.9 row 29: the touch prompt "only when `interactive`". A chart selectable by today's rule (markers or labels)
  // but not interactive has no scrub, so it keeps 3f57e5b's tap line and never offers a drag.
  test('a labelled chart without interactive keeps the tap line; only an interactive one shows the touch prompt', () => {
    const tapOnly = render(<TrendChart testID="c" data={[...old, ...fresh]} width={300} color="#00f" markers={[MARKER]} />);
    expect(textOf(tapOnly.toJSON())).toContain('Tap the chart to see a point and which battery it belongs to.');
    expect(textOf(tapOnly.toJSON())).not.toMatch(/drag/i);
    expect(textOf(tapOnly.toJSON())).not.toContain(CHART_TOUCH_PROMPT);
    const scrubs = render(<TrendChart testID="c" data={[...old, ...fresh]} width={300} color="#00f" markers={[MARKER]} interactive />);
    expect(textOf(scrubs.root.findAll((n) => n.props.testID === 'c-selected')[0].props.children)).toBe(CHART_TOUCH_PROMPT);
    expect(textOf(scrubs.toJSON())).not.toContain('Tap the chart');
    expect(textOf(scrubs.toJSON())).not.toMatch(/drag/i);
  });
});

describe('ResistanceChart across a battery change', () => {
  const pt = (k: number, v: number, batteryId: string, batteryLabel: string, over: Partial<ResistanceChartPoint> = {}): ResistanceChartPoint => ({
    t: SWAP + k * H, v, u: 0, segment: 'D', restClass: null, seq: k, whisker: 0.13, breakBefore: false, rested: false, batteryId, batteryLabel, ...over,
  });
  const pts = [pt(-30, 5.4, 'old', 'Battery 1'), pt(-20, 5.35, 'old', 'Battery 1'), pt(10, 4.7, 'new', 'Current battery', { breakBefore: true, batteryBreak: true }), pt(20, 4.72, 'new', 'Current battery')];

  test('the marker with its label, two strokes, and no capture-change dash for the battery break', () => {
    const tree = render(<ResistanceChart points={pts} width={300} markers={[MARKER]} />);
    const line = byName(tree, 'Path')[0].props.d as string;
    expect(moves(line)).toBe(2);
    const markerLines = byName(tree, 'Line').filter((l) => l.props.testID === 'chart-battery-marker');
    expect(markerLines).toHaveLength(1);
    expect(byName(tree, 'Line').filter((l) => l.props.strokeDasharray === '3 3')).toHaveLength(0);
    expect(svgTexts(tree)).toContain('New battery · Nov 16, 2026');
  });

  test('the break survives when the new battery\'s first start is dropped (no finite whisker)', () => {
    const dropped = [pts[0], pts[1], { ...pts[2], whisker: Infinity }, { ...pts[3], breakBefore: false, batteryBreak: false }];
    const tree = render(<ResistanceChart points={dropped} width={300} markers={[MARKER]} />);
    expect(moves(byName(tree, 'Path')[0].props.d)).toBe(2);
  });

  test('a tap names the start\'s battery', () => {
    const tree = render(<ResistanceChart points={pts} width={300} markers={[MARKER]} />);
    const plot = tree.root.findAll((n) => n.props.testID === 'resistance-chart-plot' && typeof n.props.onPress === 'function')[0];
    act(() => { plot.props.onPress({ nativeEvent: { locationX: 290 } }); });
    const said = textOf(tree.root.findAll((n) => n.props.testID === 'resistance-chart-selected')[0].props.children);
    // With the whisker the chart draws (review S6).
    expect(said).toMatch(/4\.72 ± 0\.13 mΩ at 25 °C · Current battery \(tap here to clear\)$/);
  });

  test('without interactive it keeps the tap line and never offers a drag (A.5, A.9 row 30); interactive shows the touch prompt', () => {
    const tapOnly = render(<ResistanceChart points={pts} width={300} markers={[MARKER]} />);
    expect(textOf(tapOnly.toJSON())).toContain('Tap the chart to see a start and which battery it belongs to.');
    expect(textOf(tapOnly.toJSON())).not.toMatch(/drag/i);
    expect(textOf(tapOnly.toJSON())).not.toContain(CHART_TOUCH_PROMPT);
    const scrubs = render(<ResistanceChart points={pts} width={300} markers={[MARKER]} interactive />);
    expect(textOf(scrubs.root.findAll((n) => n.props.testID === 'resistance-chart-selected')[0].props.children)).toBe(CHART_TOUCH_PROMPT);
    expect(textOf(scrubs.toJSON())).not.toMatch(/drag/i);
  });
});
