/**
 * E46 spec A.5 and B.4: chart gutters follow the text actually drawn.
 *
 * With fs = font x min(PixelRatio.getFontScale(), 1.3): padL = ceil(0.62 x fs x maxTickChars) + 6, padB = ceil(1.4 x fs)
 * + 6, MARKER_ROW_H = ceil(1.35 x labelFs) + 2, tick baselines y + 0.35 x fs, marker baselines rowTop + 0.95 x labelFs.
 * A fixed 34-pt gutter would put a 12-pt "100 %" at x = -6.
 *
 * ⚠️ WITH NO axisFont EVERY CONSTANT IS TODAY'S (charts.tsx 34 / 20 / 3.5 / 12 / 9, ResistanceChart 36 / 20 / 9 / 22, the
 * crank chart 38 / 42 / 24, the rest curve 46 / 10 / 22), so a chart no screen has migrated draws exactly as before.
 */
import React from 'react';
import { Dimensions, PixelRatio } from 'react-native';
import { Line, Text as SvgText } from 'react-native-svg';
import TestRenderer, { act } from 'react-test-renderer';

import {
  CrankWaveformChart, LEGACY_CHART_FONT, MARKER_ROW_H, RestCurveChart, TrendChart, axisText, chartFontScale, labelText,
  markerRowFor, placeXLabels, tickTextW, xGutterFor, yGutterFor,
} from '../src/ui/charts';
import { RESISTANCE_CHART_PAD_T, RESISTANCE_CHART_UNIT_Y, ResistanceChart, resistanceHeader } from '../src/ui/ResistanceChart';
import type { ResistanceChartPoint } from '../src/domain/history';

const H = 3600;
const DAY = 86_400;
// Luke v2.2's span: Oct 1 to Dec 2, 2026. T0 is 06:00 CDT, NOT local midnight: at midnight the Oct 1 tick fell inside
// the span by coincidence and hid a 55-day ResistanceChart that drew a single date (dateTicksFor's 1-month step).
const T0 = Date.UTC(2026, 9, 1, 11) / 1000;
const T1 = Date.UTC(2026, 11, 2, 15) / 1000;

const mounted: TestRenderer.ReactTestRenderer[] = [];
const render = (el: React.ReactElement) => {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => { tree = TestRenderer.create(el); });
  mounted.push(tree);
  return tree;
};
// A mounted chart follows the window, so a window change after its test would be an update outside act.
afterEach(() => { act(() => { mounted.splice(0).forEach((tree) => tree.unmount()); }); });
const e = React.createElement;

type Txt = { x: number; y: number; fs: number; fontSize: unknown; anchor: string; label: string };
const texts = (tree: TestRenderer.ReactTestRenderer): Txt[] => tree.root.findAllByType(SvgText).map((n) => {
  const c = n.props.children;
  const label = Array.isArray(c) ? c.map(String).join('') : String(c);
  return { x: Number(n.props.x), y: Number(n.props.y), fs: Number(n.props.fontSize), fontSize: n.props.fontSize, anchor: n.props.textAnchor ?? 'start', label };
});
const lines = (tree: TestRenderer.ReactTestRenderer) => tree.root.findAllByType(Line).map((n) => n.props as { x1: number; x2: number; y1: number; y2: number; stroke: string; testID?: string });
/** The gridlines run from padL to padL + w; the first one gives padL. */
const gridLeft = (tree: TestRenderer.ReactTestRenderer) => lines(tree).filter((l) => l.y1 === l.y2 && l.x1 !== l.x2)[0].x1;
const leftEdge = (k: Txt) => (k.anchor === 'end' ? k.x - tickTextW(k.label, k.fs) : k.anchor === 'middle' ? k.x - tickTextW(k.label, k.fs) / 2 : k.x);
const rightEdge = (k: Txt) => leftEdge(k) + tickTextW(k.label, k.fs);

const pctData = Array.from({ length: 62 }, (_, i) => ({ t: T0 + i * DAY, v: 40 + (i % 50) }));
const pctChart = (axisFont: number | undefined, extra: Record<string, unknown> = {}) =>
  e(TrendChart, { data: pctData, width: 326, height: 180, unit: '%', yMin: 0, yMax: 100, yTicks: [0, 50, 100], axisFont, ...extra });

/** Dynamic Type at `s`: the window's fontScale (what a chart reads, through useWindowDimensions) and PixelRatio's. */
const withFontScale = (s: number, fn: () => void) => {
  const w = { width: 390, height: 844, scale: 2, fontScale: s };
  act(() => { Dimensions.set({ window: w, screen: w }); });
  try {
    expect(PixelRatio.getFontScale()).toBe(s);
    fn();
  } finally {
    const d = { ...w, fontScale: 1 };
    // The charts rendered inside fn are still mounted and follow the window, so this is a React update.
    act(() => { Dimensions.set({ window: d, screen: d }); });
  }
};

describe('padL for "100 %" (A.5), at 11 and 12 pt, x1 and x1.3', () => {
  const CASES: [number, number, number][] = [
    // [font, fontScale, padL]: ceil(0.62 x fs x 5) + 6
    [11, 1, 41], [12, 1, 44], [11, 1.3, 51], [12, 1.3, 55],
  ];
  it.each(CASES)('%i pt x %f: padL %i', (font, scale, padL) => {
    expect(axisText(font, { padL: 34, padB: 20, tickDy: 3.5, xLabelInset: 5 }, 5, Math.min(scale, 1.3)).padL).toBe(padL);
    expect(yGutterFor(Math.round(font * scale * 10) / 10, 5)).toBe(padL);
    withFontScale(scale, () => {
      const tree = render(pctChart(font));
      expect(gridLeft(tree)).toBe(padL);
      const top = texts(tree).find((k) => k.label === '100 %');
      expect(top).toBeDefined();
      expect(top!.fs).toBeCloseTo(font * scale, 5);
    });
  });

  it('Dynamic Type past 1.3 is capped: x2 draws as x1.3', () => {
    withFontScale(2, () => {
      expect(chartFontScale()).toBe(1.3);
      expect(gridLeft(render(pctChart(12)))).toBe(55);
    });
  });

  it('today\'s 34-pt gutter would have put a 12-pt "100 %" off the left edge', () => {
    expect(34 - 5 - tickTextW('100 %', 12)).toBeLessThan(0);
  });
});

describe('no y label\'s left edge is below 0, and no x label crosses padL or the right edge', () => {
  const resPts: ResistanceChartPoint[] = Array.from({ length: 12 }, (_, k) => ({
    t: T0 + k * 5 * DAY, v: 5.88 - k * 0.01, u: 0, segment: 'D', restClass: null, seq: k, whisker: 0.13, breakBefore: false, rested: k % 2 === 0,
  } as ResistanceChartPoint));
  const wave = Array.from({ length: 80 }, (_, i) => ({ tMs: i * 4, volts: i > 4 && i < 30 ? 7.65 : 12.634, amps: i > 4 && i < 30 ? -871 : -12 }));
  const rest = Array.from({ length: 40 }, (_, i) => ({ x: i * 2, v: 12.634 + 0.03 * Math.exp(-i / 9) }));

  const charts: [string, (f: number) => React.ReactElement][] = [
    ['TrendChart %, ends', (f) => pctChart(f)],
    ['TrendChart %, auto ticks at 326', (f) => pctChart(f, { dateTicks: 'auto' })],
    ['TrendChart %, auto ticks at 920', (f) => pctChart(f, { dateTicks: 'auto', width: 920, height: 280 })],
    ['TrendChart V, 2 hours, auto ticks', (f) => e(TrendChart, {
      data: Array.from({ length: 30 }, (_, i) => ({ t: T1 - 2 * H + i * 240, v: 12.6 + i / 300 })), width: 326, unit: 'V', axisFont: f, dateTicks: 'auto',
    })],
    ['ResistanceChart, ends', (f) => e(ResistanceChart, { points: resPts, width: 326, height: 200, axisFont: f })],
    ['ResistanceChart, auto ticks', (f) => e(ResistanceChart, { points: resPts, width: 326, height: 200, axisFont: f, dateTicks: 'auto' })],
    ['CrankWaveformChart', (f) => e(CrankWaveformChart, { points: wave, width: 326, floorV: 9.6, axisFont: f })],
    ['RestCurveChart', (f) => e(RestCurveChart, { points: rest, width: 326, xUnit: 'min' as const, axisFont: f })],
  ];

  for (const [name, make] of charts) {
    for (const [font, scale] of [[11, 1], [12, 1], [11, 1.3], [12, 1.3]] as const) {
      it(`${name} at ${font} pt x ${scale}`, () => {
        withFontScale(scale, () => {
          const tree = render(make(font));
          const padL = gridLeft(tree);
          const all = texts(tree).filter((k) => k.fontSize !== '9');
          expect(all.length).toBeGreaterThan(3);
          // y labels: right-aligned into the left gutter.
          const yLabels = all.filter((k) => k.anchor === 'end' && k.x < padL);
          expect(yLabels.length).toBeGreaterThanOrEqual(3);
          for (const k of yLabels) expect(leftEdge(k)).toBeGreaterThanOrEqual(0);
          // x labels: the row under the plot.
          const svgH = Number(tree.root.findAll((n) => n.props?.height != null && n.props?.width != null && typeof n.props.width === 'number')[0].props.height);
          const svgW = Number(tree.root.findAll((n) => n.props?.height != null && n.props?.width != null && typeof n.props.width === 'number')[0].props.width);
          // (The bottom y label's baseline also sits under the plot; it is a y label, checked above.)
          const xLabels = all.filter((k) => !yLabels.includes(k) && k.y > svgH - xGutterFor(k.fs));
          expect(xLabels.length).toBeGreaterThanOrEqual(2);
          for (const k of xLabels) {
            expect(leftEdge(k)).toBeGreaterThanOrEqual(padL - 1e-9);
            expect(rightEdge(k)).toBeLessThanOrEqual(svgW + 1e-9);
          }
        });
      });
    }
  }

  it('placeXLabels centres a label on its tick, and anchors one that would cross padL or the right edge', () => {
    const fs = 12;
    const placed = placeXLabels([{ x: 46, label: 'Oct 1' }, { x: 160, label: 'Nov 1' }, { x: 318, label: 'Dec 1' }], fs, 44, 320);
    expect(placed.map((p) => p.anchor)).toEqual(['start', 'middle', 'end']);
    for (const p of placed) {
      expect(p.left).toBeGreaterThanOrEqual(44);
      expect(p.right).toBeLessThanOrEqual(320);
    }
    expect(placed[1].left).toBeCloseTo(160 - tickTextW('Nov 1', fs) / 2, 9);
  });
});

describe('the other gutters follow the font', () => {
  it('padB = ceil(1.4 x fs) + 6; MARKER_ROW_H = ceil(1.35 x labelFs) + 2', () => {
    expect([xGutterFor(11), xGutterFor(12), xGutterFor(15.6)]).toEqual([22, 23, 28]);
    expect([markerRowFor(12), markerRowFor(13), markerRowFor(16.9)]).toEqual([19, 20, 25]);
    const lt = labelText(13, 1);
    expect([lt.rowH, lt.labelDy, lt.charW]).toEqual([20, 0.95 * 13, 0.56 * 13]);
  });

  it('a tick label\'s baseline is 0.35 x fs under its gridline; a marker label\'s is 0.95 x labelFs under its row top', () => {
    const tree = render(e(TrendChart, {
      data: pctData, width: 326, unit: '%', yMin: 0, yMax: 100, yTicks: [0, 50, 100], axisFont: 12, labelFont: 13,
      markers: [{ t: T0 + 30 * DAY, label: 'New battery · Nov 1' }],
    }));
    const grid = lines(tree).filter((l) => l.y1 === l.y2 && l.x1 !== l.x2);
    const top = texts(tree).find((k) => k.label === '100 %')!;
    expect(top.y - Math.min(...grid.map((l) => l.y1))).toBeCloseTo(0.35 * 12, 9);
    const marker = texts(tree).find((k) => k.label === 'New battery · Nov 1')!;
    const markerLine = lines(tree).find((l) => l.testID === 'chart-battery-marker')!;
    expect(marker.y - markerLine.y1).toBeCloseTo(0.95 * 13, 9);
    expect(marker.fs).toBe(13);
    // The plot starts under one marker row of ceil(1.35 x 13) + 2 = 20.
    expect(Math.min(...grid.map((l) => l.y1))).toBe(10 + 20);
  });

  it('the resistance chart\'s header row grows with the font, and the "mΩ" never overprints the top tick (B5.4)', () => {
    for (const fs of [9, 11, 12, 15.6]) {
      const { unitY, padT } = resistanceHeader(false, fs);
      // The B5.4 rule (uiFixesB54.test.ts) at every font: the top tick's baseline is a full line under the unit's.
      expect(padT + 0.35 * fs - unitY).toBeGreaterThanOrEqual(fs + 2);
    }
    expect(resistanceHeader(true, 9)).toEqual({ unitY: RESISTANCE_CHART_UNIT_Y, padT: RESISTANCE_CHART_PAD_T });
  });
});

describe('with no axisFont and no labelFont, every constant is today\'s', () => {
  it('the helpers', () => {
    expect(LEGACY_CHART_FONT).toBe(9);
    expect(MARKER_ROW_H).toBe(12);
    const legacy = { padL: 34, padB: 20, tickDy: 3.5, xLabelInset: 5 };
    expect(axisText(undefined, legacy, 5)).toMatchObject({ legacy: true, fs: 9, fontSize: '9', ...legacy });
    // Even under a large Dynamic Type: an un-migrated chart is pixel-identical.
    withFontScale(1.3, () => expect(axisText(undefined, legacy, 5)).toMatchObject({ fontSize: '9', padL: 34 }));
    expect(labelText(undefined)).toMatchObject({ legacy: true, fontSize: '9', rowH: 12, labelDy: 9, charW: 5 });
  });

  it('TrendChart: padL 34, padR 8, padTop 10 (+12 a marker row), x labels 5 above the bottom, 9-pt text, baselines +3.5 and +9', () => {
    const tree = render(e(TrendChart, { data: pctData, width: 326, height: 160, unit: '%', yMin: 0, yMax: 100, markers: [{ t: T0 + 30 * DAY, label: 'New battery' }] }));
    const grid = lines(tree).filter((l) => l.y1 === l.y2 && l.x1 !== l.x2);
    expect(grid[0].x1).toBe(34);
    expect(grid[0].x2).toBe(326 - 8);
    expect(Math.min(...grid.map((l) => l.y1))).toBe(10 + 12);
    expect(Math.max(...grid.map((l) => l.y1))).toBe(160 - 20);
    const all = texts(tree);
    expect(all.every((k) => k.fontSize === '9')).toBe(true);
    expect(all.find((k) => k.label === '100')!.y).toBe(22 + 3.5);
    expect(all.filter((k) => k.y === 160 - 5)).toHaveLength(2);
    expect(all.find((k) => k.label === 'New battery')!.y).toBe(10 - 2 + 9);
  });

  it('ResistanceChart: padL 36, "mΩ" at y 9, the plot from 22, x labels 5 above the bottom', () => {
    const pts = [0, 1, 2].map((k) => ({ t: T0 + k * DAY, v: 5 + k / 10, u: 0, segment: 'D', restClass: null, seq: k, whisker: 0.1, breakBefore: false, rested: false } as ResistanceChartPoint));
    const tree = render(e(ResistanceChart, { points: pts, width: 326 }));
    const grid = lines(tree).filter((l) => l.y1 === l.y2 && l.x1 !== l.x2);
    expect(grid[0].x1).toBe(36);
    expect(Math.min(...grid.map((l) => l.y1))).toBe(22);
    expect(Math.max(...grid.map((l) => l.y1))).toBe(180 - 20);
    const all = texts(tree);
    expect(all.every((k) => k.fontSize === '9')).toBe(true);
    expect(all.find((k) => k.label === 'mΩ')).toMatchObject({ x: 2, y: 9 });
    expect(all.filter((k) => k.y === 180 - 5)).toHaveLength(2);
  });

  it('CrankWaveformChart: padL 38, padR 42, padT 14, padB 24, time labels 6 above the bottom', () => {
    const wave = Array.from({ length: 20 }, (_, i) => ({ tMs: i * 10, volts: i === 5 ? 8 : 12.5, amps: i === 5 ? -600 : -10 }));
    const tree = render(e(CrankWaveformChart, { points: wave, width: 326 }));
    const grid = lines(tree).filter((l) => l.y1 === l.y2 && l.x1 !== l.x2);
    expect(grid[0].x1).toBe(38);
    expect(grid[0].x2).toBe(326 - 42);
    expect(Math.min(...grid.map((l) => l.y1))).toBe(14);
    expect(Math.max(...grid.map((l) => l.y1))).toBe(220 - 24);
    const all = texts(tree);
    expect(all.every((k) => k.fontSize === '9')).toBe(true);
    expect(all.filter((k) => k.y === 220 - 6)).toHaveLength(2);
  });

  it('RestCurveChart: padL 46, padR 10, padT 12, padB 22, x labels 6 above the bottom', () => {
    const tree = render(e(RestCurveChart, { points: [{ x: 0, v: 12.6 }, { x: 60, v: 12.63 }], width: 326, xUnit: 'min' as const }));
    const grid = lines(tree).filter((l) => l.y1 === l.y2 && l.x1 !== l.x2);
    expect(grid[0].x1).toBe(46);
    expect(grid[0].x2).toBe(326 - 10);
    expect(Math.min(...grid.map((l) => l.y1))).toBe(12);
    expect(Math.max(...grid.map((l) => l.y1))).toBe(200 - 22);
    const all = texts(tree);
    expect(all.every((k) => k.fontSize === '9')).toBe(true);
    expect(all.filter((k) => k.y === 200 - 6)).toHaveLength(2);
  });
});
