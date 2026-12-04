/**
 * E46 QA pass 2 (fix-c): chart geometry that the simulator found and Jest did not pin.
 *
 * Marker labels and lines never cross. A marker's dashed line runs from its own label's row down to the plot, so it
 * crosses every row under its label. On Luke v2.2's Engine starts chart the second "Recording changed" line ran
 * through the word "battery" of "New battery · Nov 16, 2026" (iphone17-light-starts-luke-1).
 *  1. markerLayout avoids the crossing wherever a layout exists (a label may take a new row);
 *  2. where none exists, every line is drawn before every label, and each label sits on a halo of the card's colour,
 *     so no line is ever drawn through a label's words.
 */
import React from 'react';
import { Line, Rect, Text as SvgText } from 'react-native-svg';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import type { ResistanceChartPoint } from '../src/domain/history';
import { ResistanceChart } from '../src/ui/ResistanceChart';
import { labelW, markerLayout, type ChartMarker } from '../src/ui/TrendPlot';
import { darkTheme, lightTheme } from '../src/ui/theme';

type Placed = ReturnType<typeof markerLayout>['placed'][number];
const extentOf = (p: Placed, charW: number) => (p.toLeft
  ? { x0: p.mx - 3 - labelW(p.m.label, charW), x1: p.mx }
  : { x0: p.mx, x1: p.mx + 3 + labelW(p.m.label, charW) });

/** Every (line, label) pair where a marker's line runs through a label in a lower row. */
function crossings(placed: Placed[], charW: number): string[] {
  const out: string[] = [];
  for (const line of placed) {
    for (const lab of placed) {
      if (line === lab || line.row >= lab.row) continue;
      const e = extentOf(lab, charW);
      if (line.mx > e.x0 - 3 && line.mx < e.x1 + 3) out.push(`${line.m.label}@${line.mx} through ${lab.m.label}`);
    }
  }
  return out;
}
function rowOverlaps(placed: Placed[], charW: number): number {
  let n = 0;
  for (const a of placed) for (const b of placed) {
    if (a === b || a.row !== b.row) continue;
    const ea = extentOf(a, charW); const eb = extentOf(b, charW);
    if (!(ea.x1 + 4 < eb.x0 || ea.x0 > eb.x1 + 4)) n++;
  }
  return n;
}

const charW = 12 * 0.56;   // the compact marker label (12 pt, A.3.3)
const RC = 'Recording changed';
const NB = 'New battery · Nov 16, 2026';

describe('markerLayout: no line through a label below it, where a layout exists', () => {
  it('a new battery just right of a capture change\'s label takes a new row instead of sitting above it', () => {
    // Today's rule put the new battery's label in row 0 (it overlaps no label there), and its line then ran down
    // through the second "Recording changed" in row 1.
    const L = markerLayout([{ t: 60, label: RC }, { t: 160, label: RC }, { t: 280, label: NB }], (t) => t, 45, 600, charW);
    expect(crossings(L.placed, charW)).toEqual([]);
    expect(rowOverlaps(L.placed, charW)).toBe(0);
    expect(L.placed.map((p) => [p.m.label, p.row])).toEqual([[RC, 0], [RC, 1], [NB, 2]]);
  });

  it('labels that did not collide keep today\'s placement (first row, side with room)', () => {
    const L = markerLayout([{ t: 60, label: 'New battery' }, { t: 330, label: 'New battery' }], (t) => t, 45, 355, charW);
    expect(L.rows).toBe(1);
    expect(L.placed.map((p) => [p.row, p.toLeft])).toEqual([[0, false], [0, true]]);
  });

  it('at many widths and positions: labels in a row never overlap, every label stays on the chart, rows run from 0', () => {
    for (const right of [300, 360, 560, 900]) {
      for (let seed = 1; seed <= 40; seed++) {
        let s = seed;
        const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
        const n = 2 + Math.floor(rnd() * 3);
        const ms: ChartMarker[] = [];
        for (let i = 0; i < n; i++) ms.push({ t: 45 + rnd() * (right - 45), label: rnd() < 0.5 ? RC : NB });
        const L = markerLayout(ms, (t) => t, 45, right, charW);
        expect(L.placed).toHaveLength(n);
        expect([right, seed, rowOverlaps(L.placed, charW)]).toEqual([right, seed, 0]);
        expect(new Set(L.placed.map((p) => p.row)).size).toBe(L.rows);
      }
    }
  });
});

describe('ResistanceChart: every line before every label, each label on a halo', () => {
  // Luke-like: a capture change early, another mid-way, and a new battery whose label (to its left) spans the second.
  const DAY = 86400;
  const pts: ResistanceChartPoint[] = [];
  for (let d = 0; d <= 70; d += 2) {
    pts.push({
      t: 1_790_000_000 + d * DAY, v: d < 48 ? 5.4 : 4.8, u: 0.1, segment: d < 6 ? 'A' : d < 30 ? 'B' : 'C', restClass: 'rested',
      whisker: 0.2, rested: d % 4 === 0, breakBefore: d === 6 || d === 30,
    } as unknown as ResistanceChartPoint);
  }
  const markers: ChartMarker[] = [{ t: 1_790_000_000 + 48 * DAY, label: NB }];

  for (const width of [326, 370, 656, 920]) {
    it(`at ${width} pt`, () => {
      let tree!: TestRenderer.ReactTestRenderer;
      act(() => { tree = TestRenderer.create(<ResistanceChart points={pts} width={width} height={200} markers={markers} labelFont={12} axisFont={11} />); });
      // The SVG's drawing order (findAll walks depth-first, in render order): the dashed lines, the halos, the labels.
      const uniq = tree.root.findAll((n) => (n.type === Line && n.props.strokeDasharray != null)
        || (n.type === Rect && n.props.testID === 'chart-marker-halo')
        || (n.type === SvgText && (n.props.children === RC || n.props.children === NB)));
      const lines = uniq.filter((n) => n.type === Line);
      const labels = uniq.filter((n) => n.type === SvgText);
      const halos = uniq.filter((n) => n.type === Rect);
      expect(labels.map((n) => n.props.children).sort()).toEqual([NB, RC, RC]);
      // Every dashed line is drawn before the first label.
      const idx = (n: ReactTestInstance) => uniq.indexOf(n);
      expect(Math.max(...lines.map(idx))).toBeLessThan(Math.min(...labels.map(idx)));
      // Each label is drawn right after its own halo, in the card's colour.
      expect(halos).toHaveLength(labels.length);
      for (const lab of labels) {
        const halo = uniq[idx(lab) - 1];
        expect(halo.props.testID).toBe('chart-marker-halo');
        expect(halo.props.fill).toBe(lightTheme.surface);
        // The halo is as wide as markerLayout's estimate of the words and lies on their side of the anchor.
        expect(halo.props.width).toBeGreaterThanOrEqual(labelW(lab.props.children, 11 * 0.56));
        const x0 = halo.props.x; const x1 = x0 + halo.props.width;
        if (lab.props.textAnchor === 'end') expect(lab.props.x).toBeGreaterThan(x1 - 4); else expect(lab.props.x).toBeLessThan(x0 + 4);
      }
    });
  }
});

describe('dark-mode State of charge shading (QA pass 2: still faint, about 1.4:1)', () => {
  const lum = (hex: string) => {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const over = (fg: string, alpha: number, bg: string) => `#${[1, 3, 5].map((i) => Math.round(alpha * parseInt(fg.slice(i, i + 2), 16)
    + (1 - alpha) * parseInt(bg.slice(i, i + 2), 16)).toString(16).padStart(2, '0')).join('')}`;
  const t = darkTheme;

  it('is as strong as it can be while the line keeps 3:1 over it', () => {
    const lineOver = (a: number) => ratio(t.chartSeries, over(t.chartSeries, a, t.surface));
    expect(lineOver(t.chartRibbon)).toBeGreaterThanOrEqual(3);
    // One step (0.02) stronger and the line would fall under 3:1: this is the ceiling, not a guess.
    expect(lineOver(t.chartRibbon + 0.02)).toBeLessThan(3);
    // And it is stronger than pass 2 saw (0.26, about 1.43:1 off the card).
    expect(ratio(over(t.chartSeries, t.chartRibbon, t.surface), t.surface)).toBeGreaterThan(ratio(over(t.chartSeries, 0.26, t.surface), t.surface));
  });
});
