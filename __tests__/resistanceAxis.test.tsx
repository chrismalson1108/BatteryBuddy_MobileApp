/**
 * E46 QA defect 17 (Engine starts, the resistance chart): the y ticks were the data's own lo / mid / hi ("3.93 / 4.87 /
 * 5.81"), which read as readings, and the dashed capture-change lines carried no label. Pinned here: round ticks that
 * enclose every point and whisker, and one label for each capture change, faint like its line.
 */
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import type { ResistanceChartPoint } from '../src/domain/history';
import { CAPTURE_CHANGE_LABEL, ResistanceChart, resistanceAxis } from '../src/ui/ResistanceChart';
import { lightTheme as t } from '../src/ui/theme';

const DAY = 86400;
const T0 = 1_790_000_000;
const mounted: TestRenderer.ReactTestRenderer[] = [];
const render = (el: React.ReactElement) => {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => { tree = TestRenderer.create(el); });
  mounted.push(tree);
  return tree;
};
afterEach(() => { act(() => { mounted.splice(0).forEach((tr) => tr.unmount()); }); });
const svgTexts = (tree: TestRenderer.ReactTestRenderer) => tree.root.findAll((n) => typeof n.type !== 'string'
  && n.props?.textAnchor !== undefined && (typeof n.props.children === 'string' || typeof n.props.children === 'number'));

describe('resistanceAxis', () => {
  it('the capture\'s range (3.93 to 5.81 mΩ): round ticks that enclose it, never the data\'s own ends', () => {
    const a = resistanceAxis(3.93, 5.81);
    expect(a.ticks).toEqual([3, 4, 5, 6]);
    expect([a.lo, a.hi]).toEqual([3, 6]);
    expect(a.decimals).toBe(0);
  });

  it('a narrow range takes a finer round step, still at most four ticks, and the labels print the step exactly', () => {
    const a = resistanceAxis(5.64, 6.01);
    expect(a.ticks).toEqual([5.6, 5.8, 6, 6.2]);
    expect(a.decimals).toBe(1);
    expect(resistanceAxis(4.42, 4.48).ticks.length).toBeLessThanOrEqual(4);
  });

  it('for many ranges: 2 to 4 ticks, a constant step of 1, 2, 2.5 or 5 x 10^k, enclosing lo and hi', () => {
    for (const [lo, hi] of [[3.93, 5.81], [4.1, 4.2], [2.2, 9.7], [11, 12.5], [0.8, 1.05], [5, 5]] as const) {
      const a = resistanceAxis(lo, hi);
      expect(a.ticks.length).toBeGreaterThanOrEqual(2);
      expect(a.ticks.length).toBeLessThanOrEqual(4);
      expect(a.lo).toBeLessThanOrEqual(lo);
      expect(a.hi).toBeGreaterThanOrEqual(hi);
      const step = a.ticks[1] - a.ticks[0];
      const m = step / 10 ** Math.floor(Math.log10(step) + 1e-9);
      expect([1, 2, 2.5, 5].some((x) => Math.abs(m - x) < 1e-6)).toBe(true);
      for (let i = 1; i < a.ticks.length; i++) expect(a.ticks[i] - a.ticks[i - 1]).toBeCloseTo(step, 9);
    }
  });
});

describe('the chart', () => {
  // Two capture segments, the second starting a week in; one battery.
  const pts: ResistanceChartPoint[] = Array.from({ length: 12 }, (_, k) => ({
    t: T0 + k * 2 * DAY, v: k < 4 ? 5.1 + k * 0.05 : 5.6 - k * 0.04, u: 0, segment: k < 4 ? 'A' : 'B', restClass: null, seq: k,
    whisker: 0.13, breakBefore: k === 4, rested: k % 3 === 0,
  } as ResistanceChartPoint));

  it('prints round y ticks, and every point sits between the lowest and highest tick', () => {
    const tree = render(<ResistanceChart points={pts} width={326} height={200} axisFont={11} labelFont={11} dateTicks="auto" />);
    const yLabels = svgTexts(tree).filter((n) => n.props.textAnchor === 'end' && /^\d+(\.\d+)?$/.test(String(n.props.children)));
    const vals = yLabels.map((n) => Number(n.props.children));
    expect(vals.length).toBeGreaterThanOrEqual(2);
    for (const v of vals) expect(String(v)).toMatch(/^\d+(\.\d)?$/);
    expect(Math.min(...vals)).toBeLessThanOrEqual(Math.min(...pts.map((p) => p.v - p.whisker)));
    expect(Math.max(...vals)).toBeGreaterThanOrEqual(Math.max(...pts.map((p) => p.v + p.whisker)));
  });

  it('labels the capture change, faint, and keeps the battery marker\'s own style', () => {
    const tree = render(<ResistanceChart points={pts} width={326} height={200} axisFont={11} labelFont={11} dateTicks="auto"
      markers={[{ t: T0 + 20 * DAY, label: 'New battery · Nov 16' }]} />);
    const cap = tree.root.findAll((n) => n.props?.testID === 'resistance-capture-label' && typeof n.type !== 'string'
      && n.parent?.props?.testID !== 'resistance-capture-label');
    expect(cap).toHaveLength(1);
    expect(cap[0].props.children).toBe(CAPTURE_CHANGE_LABEL);
    expect(cap[0].props.fill).toBe(t.textDim);
    // The battery marker is still one dark dashed line with its label.
    expect(tree.root.findAll((n) => n.props?.testID === 'chart-battery-marker' && typeof n.type !== 'string'
      && n.parent?.props?.testID !== 'chart-battery-marker')).toHaveLength(1);
    expect(svgTexts(tree).some((n) => n.props.children === 'New battery · Nov 16')).toBe(true);
  });

  it('no capture change, no label', () => {
    const one = pts.map((p) => ({ ...p, segment: 'A', breakBefore: false }));
    const tree = render(<ResistanceChart points={one} width={326} height={200} axisFont={11} labelFont={11} />);
    expect(tree.root.findAll((n) => n.props?.testID === 'resistance-capture-label')).toHaveLength(0);
  });
});
