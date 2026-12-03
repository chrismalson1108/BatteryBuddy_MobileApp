/**
 * E46 spec B.4 and A.9 rows 29-34: the props F0 adds to the existing charts, each defaulting to today's behaviour, and
 * the in-chart copy. (The interactive scrub, the stacked engine-start graph and the judged bracket are package P3's;
 * F0 declares their props only. The text-driven gutters are __tests__/chartGutters.test.ts.)
 */
import React from 'react';
import { Path, Rect, Text as SvgText } from 'react-native-svg';
import TestRenderer, { act } from 'react-test-renderer';

import { CHART_TOUCH_PROMPT, CrankWaveformChart, RestCurveChart, TrendChart, readoutReserve } from '../src/ui/charts';
import { ResistanceChart } from '../src/ui/ResistanceChart';
import { lightTheme as t } from '../src/ui/theme';
import { setWindow } from '../test-utils/window';
import type { ResistanceChartPoint } from '../src/domain/history';

const e = React.createElement;
const DAY = 86_400;
const T0 = Date.UTC(2026, 9, 1, 5) / 1000;
const mounted: TestRenderer.ReactTestRenderer[] = [];
const render = (el: React.ReactElement) => {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => { tree = TestRenderer.create(el); });
  mounted.push(tree);
  return tree;
};
// A mounted chart follows the window; the window goes back to 390 x 844 before the next test, inside act.
afterEach(() => {
  act(() => {
    mounted.splice(0).forEach((tree) => tree.unmount());
    setWindow(390, 844);
  });
});
const flat = (node: unknown): string => {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(flat).join(' ');
  return flat((node as { children?: unknown }).children ?? null);
};
const svgTexts = (tree: TestRenderer.ReactTestRenderer) => tree.root.findAllByType(SvgText).map((n) => ({
  label: Array.isArray(n.props.children) ? n.props.children.map(String).join('') : String(n.props.children), props: n.props,
}));
const byTestID = (tree: TestRenderer.ReactTestRenderer, id: string) => tree.root.findAll((n) => n.props?.testID === id);

const data = Array.from({ length: 20 }, (_, i) => ({ t: T0 + i * DAY, v: 50 + i }));
const pts: ResistanceChartPoint[] = [0, 1, 2, 3].map((k) => ({
  t: T0 + k * DAY, v: 5 + k / 10, u: 0, segment: 'D', restClass: null, seq: k, whisker: 0.1, breakBefore: false, rested: false,
} as ResistanceChartPoint));

describe('in-chart copy (A.9 rows 29-34)', () => {
  // Rows 29 / 30 wrote "Touch and drag to read the chart."; P3 acceptance 7 and the spec's §E.4 tap-only fallback take
  // the drag out, because on iOS 26 a rightward drag on a pushed screen pops it (src/ui/chartScrub.ts).
  it('row 29 / 30: one prompt, "Touch the chart to read a point.", on every chart that scrubs - never a drag', () => {
    expect(CHART_TOUCH_PROMPT).toBe('Touch the chart to read a point.');
    const trend = render(e(TrendChart, { testID: 'c', data, width: 326, interactive: true }));
    expect(flat(byTestID(trend, 'c-selected')[0].props.children)).toBe('Touch the chart to read a point.');
    const res = render(e(ResistanceChart, { points: pts, width: 326, interactive: true }));
    expect(flat(byTestID(res, 'resistance-chart-selected')[0].props.children)).toBe('Touch the chart to read a point.');
    for (const tree of [trend, res]) expect(flat(tree.toJSON())).not.toContain('Tap the chart');
    for (const tree of [trend, res]) expect(flat(tree.toJSON())).not.toMatch(/drag/i);
  });
  it('row 31: "Not enough readings to draw yet"', () => {
    const tree = render(e(TrendChart, { data: data.slice(0, 1), width: 326 }));
    expect(flat(tree.toJSON())).toBe('Not enough readings to draw yet');
    expect(flat(tree.toJSON())).not.toContain('Not enough history yet');
  });
  it('row 32: "9.6 V minimum", never "floor"', () => {
    const wave = Array.from({ length: 20 }, (_, i) => ({ tMs: i * 10, volts: i === 5 ? 8 : 12.5, amps: i === 5 ? -600 : -10 }));
    const tree = render(e(CrankWaveformChart, { points: wave, width: 326, floorV: 9.6 }));
    const labels = svgTexts(tree).map((k) => k.label);
    expect(labels).toContain('9.6 V minimum');
    expect(labels.join(' ')).not.toMatch(/floor/);
  });
  it('row 33: "No start graph saved for this start"', () => {
    const tree = render(e(CrankWaveformChart, { points: [], width: 326 }));
    expect(flat(tree.toJSON())).toBe('No start graph saved for this start');
    expect(flat(tree.toJSON())).not.toMatch(/waveform/i);
  });
  it('row 34: the engine-start legend says "Battery voltage"; the rest curve keeps "Terminal voltage"', () => {
    const wave = Array.from({ length: 20 }, (_, i) => ({ tMs: i * 10, volts: 12.5 - (i === 5 ? 4 : 0), amps: -10 }));
    const crank = flat(render(e(CrankWaveformChart, { points: wave, width: 326 })).toJSON());
    expect(crank).toContain('Battery voltage');
    expect(crank).not.toContain('Terminal voltage');
    const rest = flat(render(e(RestCurveChart, {
      points: [{ x: 0, v: 12.6 }, { x: 60, v: 12.63 }], width: 326, xUnit: 'min' as const, lines: [{ v: 12.62, color: '#f00', label: 'Prediction' }],
    })).toJSON());
    expect(rest).toContain('Terminal voltage');
  });
});

describe('interactive and readout', () => {
  it('interactive: true makes a chart with no battery labels readable, through the same -plot / -selected testIDs', () => {
    const off = render(e(TrendChart, { testID: 'c', data, width: 326 }));
    expect(byTestID(off, 'c-plot')).toHaveLength(0);
    const on = render(e(TrendChart, { testID: 'c', data, width: 326, interactive: true }));
    const plot = on.root.findAll((n) => n.props.testID === 'c-plot' && typeof n.props.onPress === 'function')[0];
    act(() => { plot.props.onPress({ nativeEvent: { locationX: 34 } }); });
    expect(flat(byTestID(on, 'c-selected')[0].props.children)).toMatch(/ · 50\.0 \(tap here to clear\)$/);
    const res = render(e(ResistanceChart, { points: pts, width: 326, interactive: true }));
    expect(res.root.findAll((n) => n.props.testID === 'resistance-chart-plot' && typeof n.props.onPress === 'function')).toHaveLength(1);
  });
  it('interactive: false turns today\'s rule off', () => {
    const tree = render(e(TrendChart, { testID: 'c', data: data.map((d) => ({ ...d, label: 'Battery 1' })), width: 326, interactive: false }));
    expect(byTestID(tree, 'c-plot')).toHaveLength(0);
  });
  it('readout="top" puts the -selected text above the plot and reserves 2 lines compact, 1 from medium', () => {
    // The readout Text sits inside its 44-pt clear target, `${id}-hit` (P3, A.5 "Readout line": hitSlop up to 44 pt), so
    // the order reads through that wrapper to the -selected Text it holds - and fails if the wrapper holds anything else.
    type J = { props: { testID?: string }; children?: J[] | null };
    const order = (tree: TestRenderer.ReactTestRenderer) => (tree.toJSON() as J).children!.map((c) => {
      if (!/-selected-hit$/.test(c.props.testID ?? '')) return c.props.testID;
      expect(c.children).toHaveLength(1);
      expect(`${c.children![0].props.testID}-hit`).toBe(c.props.testID);
      return c.children![0].props.testID;
    });
    const top = render(e(TrendChart, { testID: 'c', data, width: 326, interactive: true, readout: 'top' }));
    expect(order(top)).toEqual(['c-selected', 'c-plot']);
    expect(byTestID(top, 'c-selected')[0].props.style[1].minHeight).toBe(2 * 18);
    expect(readoutReserve(true)).toBe(36);
    expect(readoutReserve(false)).toBe(18);
    expect(readoutReserve(true, 1.5)).toBe(54);
    expect(readoutReserve(false, 3)).toBe(36);
    // Widening the window to an iPad re-renders the mounted chart with one reserved line.
    act(() => { setWindow(1032, 1376); });
    expect(byTestID(top, 'c-selected')[0].props.style[1].minHeight).toBe(18);
    const wide = render(e(TrendChart, { testID: 'c', data, width: 920, interactive: true, readout: 'top' }));
    expect(byTestID(wide, 'c-selected')[0].props.style[1].minHeight).toBe(18);
    const bottom = render(e(TrendChart, { testID: 'c', data, width: 326, interactive: true }));
    expect(order(bottom)).toEqual(['c-plot', 'c-selected']);
    const res = render(e(ResistanceChart, { points: pts, width: 326, interactive: true, readout: 'top' }));
    expect(order(res)).toEqual(['resistance-chart-selected', 'resistance-chart-plot']);
  });
});

describe('axes', () => {
  it('yTicks draws exactly the given gridlines (values outside the range are not drawn)', () => {
    const tree = render(e(TrendChart, { data, width: 326, unit: '%', yMin: 0, yMax: 100, yTicks: [0, 50, 100, 150] }));
    expect(svgTexts(tree).map((k) => k.label).filter((l) => /^\d+$/.test(l))).toEqual(['0', '50', '100']);
  });
  it('with an axisFont the unit is printed once, on the top tick ("100 %")', () => {
    const tree = render(e(TrendChart, { data, width: 326, unit: '%', yMin: 0, yMax: 100, yTicks: [0, 50, 100], axisFont: 11 }));
    expect(svgTexts(tree).map((k) => k.label).slice(0, 3)).toEqual(['0', '50', '100 %']);
  });
  it('xDomain widens the time axis (never narrows it), so two charts can share one', () => {
    const x0 = (tree: TestRenderer.ReactTestRenderer) => Number((tree.root.findAll((n) => n.props?.d && n.props?.fill === 'none')[0].props.d as string).split(' ')[1]);
    const own = render(e(TrendChart, { data, width: 326 }));
    const shared = render(e(TrendChart, { data, width: 326, xDomain: [T0 - 10 * DAY, T0 + 19 * DAY] }));
    const narrower = render(e(TrendChart, { data, width: 326, xDomain: [T0 + 5 * DAY, T0 + 6 * DAY] }));
    expect(x0(own)).toBe(34);
    expect(x0(shared)).toBeGreaterThan(34);
    expect(x0(narrower)).toBe(34);
  });
  it('windowStartS shades the shared axis before the chart\'s own window and says so in words', () => {
    const tree = render(e(TrendChart, { data, width: 326, xDomain: [T0 - 30 * DAY, T0 + 19 * DAY], windowStartS: T0 }));
    expect(tree.root.findAllByType(Rect).some((r) => r.props.fill === t.surfaceAlt && r.props.x === 34 && r.props.width > 0)).toBe(true);
    expect(svgTexts(tree).map((k) => k.label).some((l) => /^State of charge shown from [A-Z][a-z]{2} \d+$/.test(l))).toBe(true);
    // Nothing to shade when the window starts at the axis.
    const none = render(e(TrendChart, { data, width: 326, windowStartS: T0 }));
    expect(svgTexts(none).some((k) => k.label.startsWith('State of charge shown from'))).toBe(false);
  });
  it('the windowStartS words stay inside the shaded stretch and under the data (labelFont 12, 62- and 40-day axes)', () => {
    // Luke v2.2's shape: a 62-day health axis and a 30-day charge window, at 96 % so the line runs along the top.
    const T1 = T0 + 62 * DAY;
    const charge = Array.from({ length: 30 * 24 + 1 }, (_, i) => ({ t: T1 - 30 * DAY + i * 3600, v: 96 }));
    const shown: string[] = [];
    for (const [axisDays, labelFont] of [[62, undefined], [62, 12], [40, 12], [40, undefined], [120, undefined]] as const) {
      const tree = render(e(TrendChart, {
        data: charge, width: 326, height: 180, unit: '%', yMin: 0, yMax: 100, labelFont,
        xDomain: [T1 - axisDays * DAY, T1], windowStartS: T1 - 30 * DAY,
      }));
      // Tree order is paint order.
      const all = tree.root.findAll((n) => n.type === Rect || n.type === Path || n.type === SvgText);
      const rects = tree.root.findAllByType(Rect).filter((r) => r.props.fill === t.surfaceAlt);
      const shade = rects.find((r) => r.props.x === 34);
      expect(shade).toBeDefined();
      const shadeRight = 34 + Number(shade!.props.width);
      const backing = rects.find((r) => r.props.x === 36);
      const words = svgTexts(tree).find((k) => /^(State of charge shown from|From) [A-Z][a-z]{2} \d+$/.test(k.label));
      // Words and backing come together or not at all.
      expect(backing == null).toBe(words == null);
      if (backing && words) {
        shown.push(`${axisDays}d/${labelFont ?? 9}: ${words.label.replace(/ [A-Z][a-z]{2} \d+$/, '')}`);
        const boxL = Number(backing.props.x);
        const boxR = boxL + Number(backing.props.width);
        const boxT = Number(backing.props.y);
        const boxB = boxT + Number(backing.props.height);
        expect(boxR).toBeLessThanOrEqual(shadeRight);
        // The text's own estimated width fits the backing too (0.56 em a character, 5 px at 9 pt).
        const charW = labelFont == null ? 5 : 0.56 * labelFont;
        expect(Number(words.props.x) + words.label.length * charW).toBeLessThanOrEqual(shadeRight);
        // No plotted point inside the box.
        const line = tree.root.findAllByType(Path).filter((n) => n.props.fill === 'none')[0];
        const coords = [...String(line.props.d).matchAll(/[ML] ([\d.]+) ([\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
        expect(coords.length).toBeGreaterThan(100);
        expect(coords.filter(([px, py]) => px >= boxL && px <= boxR && py >= boxT && py <= boxB)).toEqual([]);
        // Painted before the data line, so a partial overlap could never hide data.
        expect(all.indexOf(line)).toBeGreaterThan(-1);
        expect(all.indexOf(backing)).toBeGreaterThan(-1);
        expect(all.indexOf(backing)).toBeLessThan(all.indexOf(line));
        const wordsNode = tree.root.findAllByType(SvgText).find((n) => n.props.children === words.label || [n.props.children].flat().join('') === words.label);
        expect(all.indexOf(wordsNode!)).toBeGreaterThan(all.indexOf(backing));
        expect(all.indexOf(wordsNode!)).toBeLessThan(all.indexOf(line));
      }
    }
    // The long form where it fits (a 90-day shaded stretch), the short form where only it fits (the 62-day axis at 9 pt:
    // the long form's 164-pt box ran 18 pt past the 147-pt shade), and no words where neither does (40 days at 12 pt).
    expect(shown).toEqual(['62d/9: From', '62d/12: From', '40d/9: From', '120d/9: State of charge shown from']);
  });
  it('dateTicks="auto" gives equal-step date ticks instead of the first and last day', () => {
    const luke = Array.from({ length: 62 }, (_, i) => ({ t: T0 + i * DAY, v: 50 + (i % 7) }));
    const ends = render(e(TrendChart, { data: luke, width: 326 }));
    expect(svgTexts(ends).map((k) => k.label).filter((l) => /^\d+\/\d+$/.test(l))).toHaveLength(2);
    const auto = render(e(TrendChart, { data: luke, width: 326, dateTicks: 'auto' }));
    expect(svgTexts(auto).map((k) => k.label).filter((l) => /^[A-Z][a-z]{2} \d+/.test(l)).length).toBeGreaterThanOrEqual(2);
  });
});

describe('zones (bands[].label)', () => {
  const zoneChart = (labelFont?: number, h = 180) => e(TrendChart, {
    data: data.map((d) => ({ ...d, v: 80 })), width: 326, height: h, unit: '%', yMin: 0, yMax: 100, labelFont,
    bands: [{ from: 0, to: 46.2, color: t.bad, label: 'Replace below 46.2 %' }, { from: 46.2, to: 65, color: t.watch, label: 'Wearing below 65 %' }],
  });
  it('drawn inside the zone at its right end, in the zone\'s text shade, on a zone-coloured backing', () => {
    const tree = render(zoneChart(12));
    const rep = svgTexts(tree).find((k) => k.label === 'Replace below 46.2 %')!;
    expect(rep.props.fill).toBe(t.badText);
    expect(rep.props.textAnchor).toBe('end');
    expect(rep.props.x).toBe(326 - 8 - 4);
    const wear = svgTexts(tree).find((k) => k.label === 'Wearing below 65 %')!;
    expect(wear.props.fill).toBe(t.watchText);
    const rects = tree.root.findAllByType(Rect).map((r) => r.props);
    expect(rects.some((r) => r.fill === t.chartBandBad)).toBe(true);
    expect(rects.some((r) => r.fill === t.chartBandWatch)).toBe(true);
    // Inside the zone: the replace zone runs from y(46.2) down to y(0).
    const plotTop = 10;
    const plotH = 180 - plotTop - 20;
    const zoneTop = plotTop + plotH - (46.2 / 100) * plotH;
    expect(rep.props.y).toBeGreaterThan(zoneTop);
    expect(rep.props.y).toBeLessThan(plotTop + plotH);
  });
  it('hidden when the zone is shorter than 1.4 x the label font', () => {
    // 60 pt tall: the watch zone (46.2-65 %) is 7 pt, under 1.4 x 12.
    const tree = render(zoneChart(12, 90));
    const labels = svgTexts(tree).map((k) => k.label);
    expect(labels).not.toContain('Wearing below 65 %');
    expect(labels).toContain('Replace below 46.2 %');
  });
  it('a band with no label draws exactly the zone it drew before', () => {
    const tree = render(e(TrendChart, { data, width: 326, unit: '%', yMin: 0, yMax: 100, bands: [{ from: 0, to: 46.2, color: t.bad }] }));
    expect(tree.root.findAllByType(Rect).map((r) => r.props.fill)).toEqual([t.bad]);
  });
});

describe('accessibilityLabel and the declared engine-start props', () => {
  it('with an accessibilityLabel the plot is one accessible image; without, nothing changes', () => {
    const labelled = render(e(TrendChart, { testID: 'c', data, width: 326, accessibilityLabel: 'State of charge, 50 to 69 %' }));
    expect(labelled.root.findAll((n) => n.props.accessible === true && n.props.accessibilityRole === 'image'
      && n.props.accessibilityLabel === 'State of charge, 50 to 69 %').length).toBeGreaterThan(0);
    const wave = Array.from({ length: 20 }, (_, i) => ({ tMs: i * 10, volts: 12.5 - (i === 5 ? 4 : 0), amps: -10 }));
    for (const el of [
      e(CrankWaveformChart, { points: wave, width: 326, accessibilityLabel: 'Start graph' }),
      e(RestCurveChart, { points: [{ x: 0, v: 12.6 }, { x: 60, v: 12.63 }], width: 326, xUnit: 'min' as const, accessibilityLabel: 'Start graph' }),
      e(ResistanceChart, { points: pts, width: 326, accessibilityLabel: 'Start graph' }),
    ]) {
      const tree = render(el);
      expect(tree.root.findAll((n) => n.props.accessible === true && n.props.accessibilityLabel === 'Start graph').length).toBeGreaterThan(0);
    }
    expect(render(e(TrendChart, { data, width: 326 })).root.findAll((n) => n.props.accessible === true)).toHaveLength(0);
  });
  // P3 built layout="stacked" (spec B.4: "'stacked' is built by P3; until then it renders overlay"), so the pin that the
  // declared props drew today's overlay now holds for the DEFAULT layout: without layout="stacked" they change nothing.
  // The stacked graph itself is __tests__/crankStacked.test.tsx.
  it('panelHeights, sameInstant, judged and noLineReason without layout="stacked" draw today\'s overlay', () => {
    const wave = Array.from({ length: 20 }, (_, i) => ({ tMs: i * 10, volts: 12.5 - (i === 5 ? 4 : 0), amps: i === 5 ? -871 : -10 }));
    const today = render(e(CrankWaveformChart, { points: wave, width: 326 }));
    const declared = render(e(CrankWaveformChart, {
      points: wave, width: 326, panelHeights: { voltage: 150, current: 100, gap: 8 },
      sameInstant: { volts: 8.5, amps: 871, tMs: 50 }, judged: { fromMs: 66, toMs: 190, avgV: 10.2 }, noLineReason: null,
    }));
    expect(JSON.stringify(declared.toJSON())).toBe(JSON.stringify(today.toJSON()));
    const overlay = render(e(CrankWaveformChart, { points: wave, width: 326, layout: 'overlay', sameInstant: { volts: 8.5, amps: 871, tMs: 50 } }));
    expect(JSON.stringify(overlay.toJSON())).toBe(JSON.stringify(today.toJSON()));
    expect(flat(overlay.toJSON())).not.toMatch(/same instant/);
    // layout="stacked" is no longer the overlay.
    const stacked = render(e(CrankWaveformChart, { points: wave, width: 326, layout: 'stacked' }));
    expect(JSON.stringify(stacked.toJSON())).not.toBe(JSON.stringify(today.toJSON()));
  });
});
