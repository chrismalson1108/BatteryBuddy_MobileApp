/**
 * E46 spec A.5 "Zones", C.5 item 4: a zone's label sits at the left or right end of its zone, whichever end's label
 * box covers fewer plotted points and marks; on a tie, the right (F0 drew it at the right always). It stays on its
 * zone-coloured backing, and hidden when the zone is shorter than 1.4 x the label font (pinned in e46F0ChartProps).
 * SYNTHETIC inputs.
 */
import React from 'react';
import { Rect, Text as SvgText } from 'react-native-svg';
import TestRenderer, { act } from 'react-test-renderer';

import { TrendChart, labelText, zonePlacement } from '../src/ui/charts';
import { lightTheme as t } from '../src/ui/theme';

const DAY = 86_400;
const T0 = Date.UTC(2026, 9, 1, 11) / 1000;
const mounted: TestRenderer.ReactTestRenderer[] = [];
const render = (el: React.ReactElement) => {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => { tree = TestRenderer.create(el); });
  mounted.push(tree);
  return tree;
};
afterEach(() => { act(() => { mounted.splice(0).forEach((tr) => tr.unmount()); }); });

const BANDS = [
  { from: 0, to: 46.2, color: t.bad, label: 'Replace below 46.2 %' },
  { from: 46.2, to: 65, color: t.watch, label: 'Wearing below 65 %' },
];
const chart = (vs: number[], marks?: { t: number; v: number; color: string }[]) => (
  <TrendChart data={vs.map((v, i) => ({ t: T0 + i * DAY, v }))} marks={marks} width={326} height={180} unit="%" yMin={0} yMax={100}
    labelFont={12} bands={BANDS} />
);
const label = (tree: TestRenderer.ReactTestRenderer, s: string) => tree.root.findAllByType(SvgText).find((n) => n.props.children === s)!;
const backing = (tree: TestRenderer.ReactTestRenderer, fill: string) => tree.root.findAllByType(Rect).find((r) => r.props.fill === fill)!;

describe('zone labels go to the end that hides less data', () => {
  test('the readings run along the top of the watch zone at the right: its label moves to the left end', () => {
    const vs = [...Array(14).fill(80), ...Array(6).fill(63.5)];
    const tree = render(chart(vs));
    const wear = label(tree, 'Wearing below 65 %');
    expect(wear.props.textAnchor).toBe('start');
    expect(wear.props.x).toBe(34 + 4);
    expect(backing(tree, t.chartBandWatch).props.x).toBe(34 + 2);
    // The other zone has nothing in either box: a tie, so the right end.
    expect(label(tree, 'Replace below 46.2 %').props.textAnchor).toBe('end');
  });

  test('the readings at the left end: the label stays at the right', () => {
    const vs = [...Array(6).fill(63.5), ...Array(14).fill(80)];
    const tree = render(chart(vs));
    expect(label(tree, 'Wearing below 65 %').props.textAnchor).toBe('end');
    expect(label(tree, 'Wearing below 65 %').props.x).toBe(326 - 8 - 4);
  });

  test('resting-reading dots count too', () => {
    const vs = Array(20).fill(80);
    const dots = [15, 16, 17, 18, 19].map((i) => ({ t: T0 + i * DAY, v: 63.5, color: '#000' }));
    const tree = render(chart(vs, dots));
    expect(label(tree, 'Wearing below 65 %').props.textAnchor).toBe('start');
  });

  test('zonePlacement: fewer covered wins, a tie goes right, a thin zone has no label', () => {
    const lt = labelText(12, 1);
    const right = 318;
    const w = 'Wearing below 65 %'.length * lt.charW + 4;
    const inLeft = [[40, 15]] as const;
    const inRight = [[right - 10, 15]] as const;
    expect(zonePlacement('Wearing below 65 %', 10, 60, 34, right, lt, inRight)?.side).toBe('left');
    expect(zonePlacement('Wearing below 65 %', 10, 60, 34, right, lt, inLeft)?.side).toBe('right');
    expect(zonePlacement('Wearing below 65 %', 10, 60, 34, right, lt, [])?.side).toBe('right');
    expect(zonePlacement('Wearing below 65 %', 10, 60, 34, right, lt, [...inLeft, ...inRight])?.side).toBe('right');
    expect(zonePlacement('Wearing below 65 %', 10, 10 + 1.4 * 12 - 0.1, 34, right, lt, [])).toBeNull();
    expect(zonePlacement('Wearing below 65 %', 10, 60, 34, right, lt, [])?.boxW).toBeCloseTo(w);
  });

  test('a marker line through the right-end box sends the label left; one at the left, or at neither end, does not', () => {
    const lt = labelText(12, 1);
    const at = (xs: number[]) => zonePlacement('Wearing below 65 %', 10, 60, 34, 318, lt, [], xs)?.side;
    expect(at([300])).toBe('left');
    expect(at([40])).toBe('right');
    expect(at([170])).toBe('right');
    // On the chart: nothing plotted in either box, a "New battery" marker near the right end.
    const tree = render(
      <TrendChart data={Array(20).fill(80).map((v, i) => ({ t: T0 + i * DAY, v }))} width={326} height={180} unit="%" yMin={0} yMax={100}
        labelFont={12} bands={BANDS} markers={[{ t: T0 + 16 * DAY, label: 'New battery' }]} />);
    expect(label(tree, 'Wearing below 65 %').props.textAnchor).toBe('start');
    expect(label(tree, 'Replace below 46.2 %').props.textAnchor).toBe('start');
  });
});
