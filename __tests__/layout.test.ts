/**
 * E46 spec A.3.1, A.3.3 and B.1: layoutFor pinned at every width the spec names. Every field, at every width, so a
 * change to any breakpoint, size or formula fails here first.
 */
import React from 'react';
import { Text } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import {
  BREAKPOINT_EXPANDED, BREAKPOINT_MEDIUM, CONTENT_MAX, FLEET_CARD_MIN, HERO_ROW_MIN, LayoutRoot, MEASURE, MODAL_CONTENT_MAX,
  contentStyle, layoutFor, useLayout, type Layout,
} from '../src/ui/layout';
import { setWindow } from '../test-utils/window';

type Row = {
  w: number; cls: Layout['sizeClass'];
  pad: number; gap: number; cardPad: number; cardRadius: number; sectionGap: number;
  reading: number; detail: number; dashboard: number; col2: number; inner: number;
  fleet: 1 | 2 | 3; list: 1 | 2; two: boolean; hero: boolean;
  gauge: number; stroke: number; liveTrace: number | null; sidePad: number;
};

// The worked widths of A.3.1 and the B.1 values table, by hand.
const ROWS: Row[] = [
  { w: 320, cls: 'compact', pad: 16, gap: 12, cardPad: 16, cardRadius: 16, sectionGap: 24, reading: 288, detail: 288, dashboard: 288, col2: 138, inner: 256, fleet: 1, list: 1, two: false, hero: false, gauge: 122, stroke: 12, liveTrace: null, sidePad: 0 },
  { w: 390, cls: 'compact', pad: 16, gap: 12, cardPad: 16, cardRadius: 16, sectionGap: 24, reading: 358, detail: 358, dashboard: 358, col2: 173, inner: 326, fleet: 1, list: 1, two: false, hero: false, gauge: 150, stroke: 12, liveTrace: 72, sidePad: 0 },
  { w: 402, cls: 'compact', pad: 16, gap: 12, cardPad: 16, cardRadius: 16, sectionGap: 24, reading: 370, detail: 370, dashboard: 370, col2: 179, inner: 338, fleet: 1, list: 1, two: false, hero: false, gauge: 150, stroke: 12, liveTrace: 72, sidePad: 0 },
  { w: 599, cls: 'compact', pad: 16, gap: 12, cardPad: 16, cardRadius: 16, sectionGap: 24, reading: 567, detail: 567, dashboard: 567, col2: 277, inner: 535, fleet: 1, list: 1, two: false, hero: false, gauge: 150, stroke: 12, liveTrace: 72, sidePad: 0 },
  { w: 600, cls: 'medium', pad: 24, gap: 16, cardPad: 20, cardRadius: 20, sectionGap: 28, reading: 552, detail: 552, dashboard: 552, col2: 268, inner: 512, fleet: 1, list: 1, two: false, hero: false, gauge: 180, stroke: 14, liveTrace: 96, sidePad: 0 },
  { w: 744, cls: 'medium', pad: 24, gap: 16, cardPad: 20, cardRadius: 20, sectionGap: 28, reading: 680, detail: 696, dashboard: 696, col2: 340, inner: 656, fleet: 2, list: 1, two: false, hero: false, gauge: 180, stroke: 14, liveTrace: 96, sidePad: 72 },
  { w: 834, cls: 'medium', pad: 24, gap: 16, cardPad: 20, cardRadius: 20, sectionGap: 28, reading: 680, detail: 786, dashboard: 786, col2: 385, inner: 746, fleet: 2, list: 1, two: false, hero: false, gauge: 180, stroke: 14, liveTrace: 96, sidePad: 117 },
  { w: 899, cls: 'medium', pad: 24, gap: 16, cardPad: 20, cardRadius: 20, sectionGap: 28, reading: 680, detail: 851, dashboard: 851, col2: 417, inner: 811, fleet: 2, list: 1, two: false, hero: false, gauge: 180, stroke: 14, liveTrace: 96, sidePad: 149 },
  { w: 900, cls: 'expanded', pad: 32, gap: 20, cardPad: 24, cardRadius: 20, sectionGap: 32, reading: 680, detail: 836, dashboard: 836, col2: 408, inner: 788, fleet: 2, list: 2, two: true, hero: false, gauge: 200, stroke: 16, liveTrace: 110, sidePad: 150 },
  { w: 910, cls: 'expanded', pad: 32, gap: 20, cardPad: 24, cardRadius: 20, sectionGap: 32, reading: 680, detail: 846, dashboard: 846, col2: 413, inner: 798, fleet: 2, list: 2, two: true, hero: false, gauge: 200, stroke: 16, liveTrace: 110, sidePad: 155 },
  { w: 1024, cls: 'expanded', pad: 32, gap: 20, cardPad: 24, cardRadius: 20, sectionGap: 32, reading: 680, detail: 960, dashboard: 960, col2: 470, inner: 912, fleet: 2, list: 2, two: true, hero: true, gauge: 200, stroke: 16, liveTrace: 110, sidePad: 212 },
  { w: 1032, cls: 'expanded', pad: 32, gap: 20, cardPad: 24, cardRadius: 20, sectionGap: 32, reading: 680, detail: 960, dashboard: 968, col2: 474, inner: 920, fleet: 2, list: 2, two: true, hero: true, gauge: 200, stroke: 16, liveTrace: 110, sidePad: 216 },
  { w: 1199, cls: 'expanded', pad: 32, gap: 20, cardPad: 24, cardRadius: 20, sectionGap: 32, reading: 680, detail: 960, dashboard: 1120, col2: 550, inner: 1072, fleet: 3, list: 2, two: true, hero: true, gauge: 200, stroke: 16, liveTrace: 110, sidePad: 299 },
  { w: 1200, cls: 'expanded', pad: 32, gap: 20, cardPad: 24, cardRadius: 20, sectionGap: 32, reading: 680, detail: 960, dashboard: 1120, col2: 550, inner: 1072, fleet: 3, list: 2, two: true, hero: true, gauge: 200, stroke: 16, liveTrace: 110, sidePad: 300 },
  { w: 1376, cls: 'expanded', pad: 32, gap: 20, cardPad: 24, cardRadius: 20, sectionGap: 32, reading: 680, detail: 960, dashboard: 1120, col2: 550, inner: 1072, fleet: 3, list: 2, two: true, hero: true, gauge: 200, stroke: 16, liveTrace: 110, sidePad: 388 },
];

const CHART = {
  compact: { trend: 180, resistance: 200, crankVoltage: 150, crankCurrent: 100, crankGap: 8, restCurve: 200, driveTrace: 150, sparkline: 44, tickFont: 11, labelFont: 12, minTickSpacing: 90 },
  medium: { trend: 240, resistance: 240, crankVoltage: 220, crankCurrent: 140, crankGap: 8, restCurve: 260, driveTrace: 180, sparkline: 56, tickFont: 12, labelFont: 13, minTickSpacing: 90 },
  expanded: { trend: 280, resistance: 260, crankVoltage: 260, crankCurrent: 170, crankGap: 8, restCurve: 280, driveTrace: 200, sparkline: 56, tickFont: 12, labelFont: 13, minTickSpacing: 90 },
} as const;
const MAP = { compact: 300, medium: 380, expanded: 440 } as const;
const TYPE = { compact: { figure: 30, status: 20 }, medium: { figure: 34, status: 22 }, expanded: { figure: 36, status: 24 } } as const;
const TAB = { compact: ['below-icon', 11], medium: ['beside-icon', 13], expanded: ['beside-icon', 13] } as const;

describe('layoutFor: every field at every named width', () => {
  it.each(ROWS)('$w pt', (r) => {
    const L = layoutFor(r.w, 1000);
    expect(L.width).toBe(r.w);
    expect(L.height).toBe(1000);
    expect(L.isLandscape).toBe(r.w > 1000);
    expect(L.sizeClass).toBe(r.cls);
    expect([L.pad, L.gap, L.cardPad, L.cardRadius, L.sectionGap]).toEqual([r.pad, r.gap, r.cardPad, r.cardRadius, r.sectionGap]);
    expect(L.contentWidth('reading')).toBe(r.reading);
    expect(L.contentWidth('detail')).toBe(r.detail);
    expect(L.contentWidth('dashboard')).toBe(r.dashboard);
    expect(L.columnWidth('dashboard', 1)).toBe(r.dashboard);
    expect(L.columnWidth('dashboard', 2)).toBe(r.col2);
    expect(L.innerWidth('dashboard')).toBe(r.inner);
    expect(L.innerWidth('dashboard', 1, 0)).toBe(r.inner);
    expect(L.innerWidth('dashboard', 2)).toBe(r.col2 - 2 * r.cardPad);
    expect(L.fleetColumns).toBe(r.fleet);
    expect(L.listColumns).toBe(r.list);
    expect(L.twoColumn).toBe(r.two);
    expect(L.heroRow).toBe(r.hero);
    expect(L.gauge).toEqual({ size: r.gauge, stroke: r.stroke });
    expect(L.chart).toEqual({ ...CHART[r.cls], liveTrace: r.liveTrace });
    expect(L.map).toEqual({ drive: MAP[r.cls] });
    expect(L.type).toEqual(TYPE[r.cls]);
    expect(L.tabBar).toEqual({ labelPosition: TAB[r.cls][0], labelSize: TAB[r.cls][1], sidePad: r.sidePad });
  });
});

describe('layoutFor: the spot checks of B.1', () => {
  it('390 keeps today\'s phone geometry: inner 326 (the old width - 64), gauge 150, pad 16', () => {
    const L = layoutFor(390, 844);
    expect(L.innerWidth('dashboard')).toBe(326);
    expect(L.innerWidth('dashboard')).toBe(390 - 64);
    expect(L.gauge.size).toBe(150);
    expect(L.pad).toBe(16);
  });
  it('320: gauge 122 (today\'s floor((W - 76) / 2)) and no live trace', () => {
    const L = layoutFor(320, 1000);
    expect(L.gauge.size).toBe(122);
    expect(L.gauge.size).toBe(Math.floor((320 - 76) / 2));
    expect(L.chart.liveTrace).toBeNull();
    expect(layoutFor(359, 800).chart.liveTrace).toBeNull();
    expect(layoutFor(360, 800).chart.liveTrace).toBe(72);
  });
  it('the compact gauge is today\'s min(150, floor((W - 76) / 2)) at every phone width', () => {
    for (let w = 300; w < 600; w += 1) expect(layoutFor(w, 800).gauge.size).toBe(Math.min(150, Math.floor((w - 76) / 2)));
  });
  it('1032: content 968, two columns of 474, hero row, Technical charts 902', () => {
    const L = layoutFor(1032, 1376);
    expect(L.contentWidth('dashboard')).toBe(968);
    expect(L.columnWidth('dashboard', 2)).toBe(474);
    expect(L.heroRow).toBe(true);
    expect(L.innerWidth('dashboard', 1, 18)).toBe(902);
  });
  it('910 is expanded but too narrow for the hero row (content 846)', () => {
    const L = layoutFor(910, 1376);
    expect(L.sizeClass).toBe('expanded');
    expect(L.contentWidth('dashboard')).toBe(846);
    expect(L.heroRow).toBe(false);
  });
  it('1376: three fleet columns of 360, Technical charts 1054', () => {
    const L = layoutFor(1376, 1032);
    expect(L.fleetColumns).toBe(3);
    expect(L.columnWidth('dashboard', 3)).toBe(360);
    expect(L.innerWidth('dashboard', 1, 18)).toBe(1054);
    expect(L.isLandscape).toBe(true);
  });
  it('the breakpoints sit at 600 and 900 and nowhere else', () => {
    expect([BREAKPOINT_MEDIUM, BREAKPOINT_EXPANDED]).toEqual([600, 900]);
    expect(layoutFor(599.5, 800).sizeClass).toBe('compact');
    expect(layoutFor(899.5, 800).sizeClass).toBe('medium');
  });
  it('the constants', () => {
    expect(CONTENT_MAX).toEqual({ reading: 680, detail: 960, dashboard: 1120 });
    expect([MODAL_CONTENT_MAX, MEASURE, FLEET_CARD_MIN, HERO_ROW_MIN]).toEqual([560, 560, 340, 960]);
  });
  it('no width is ever negative, even in a window narrower than its padding', () => {
    const L = layoutFor(20, 100);
    expect(L.contentWidth('dashboard')).toBe(0);
    expect(L.columnWidth('dashboard', 2)).toBe(0);
    expect(L.innerWidth('dashboard', 1, 18)).toBe(0);
    expect(L.gauge.size).toBeGreaterThanOrEqual(0);
    expect(layoutFor(Number.NaN, Number.NaN).contentWidth('reading')).toBe(0);
  });
});

describe('layoutFor: memoised identity', () => {
  it('the same (width, height) returns the same object, so L can be a React.memo prop', () => {
    expect(layoutFor(390, 844)).toBe(layoutFor(390, 844));
    expect(layoutFor(1032, 1376)).toBe(layoutFor(1032, 1376));
    expect(layoutFor(1032, 1376)).not.toBe(layoutFor(1376, 1032));
  });
  it('it survives a long resize drag (bounded cache, most recent kept)', () => {
    const a = layoutFor(1032, 1376);
    for (let w = 400; w < 480; w += 1) layoutFor(w, 1376);
    const b = layoutFor(1032, 1376);
    // 80 sizes went through a 64-entry cache, so this one was rebuilt: equal in every value, and memoised again.
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect(b.contentWidth('dashboard')).toBe(a.contentWidth('dashboard'));
    expect(layoutFor(1032, 1376)).toBe(b);
  });
  it('it is frozen', () => {
    expect(Object.isFrozen(layoutFor(390, 844))).toBe(true);
    expect(Object.isFrozen(layoutFor(390, 844).chart)).toBe(true);
  });
});

describe('contentStyle', () => {
  it('centres a column capped at the kind\'s maximum plus the page pad', () => {
    expect(contentStyle(layoutFor(1032, 1376), 'dashboard')).toEqual({ width: '100%', maxWidth: 1184, alignSelf: 'center', paddingHorizontal: 32 });
    expect(contentStyle(layoutFor(390, 844), 'reading')).toEqual({ width: '100%', maxWidth: 712, alignSelf: 'center', paddingHorizontal: 16 });
    expect(contentStyle(layoutFor(390, 844), 'reading')).toBe(contentStyle(layoutFor(390, 844), 'reading'));
  });
});

describe('LayoutRoot and useLayout', () => {
  const seen: Layout[] = [];
  function Probe() {
    const L = useLayout();
    seen.push(L);
    return React.createElement(Text, { testID: 'probe' }, `${L.sizeClass} ${L.width}x${L.height}`);
  }
  const text = (tree: ReactTestRenderer) => tree.root.findByProps({ testID: 'probe' }).props.children as string;
  const fireLayout = async (tree: ReactTestRenderer, width: number, height: number) => {
    const root = tree.root.findAll((n) => typeof n.props?.onLayout === 'function')[0];
    await act(async () => { root.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height } } }); });
  };

  it('falls back to the Jest window (390 x 844) before any onLayout', async () => {
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(React.createElement(LayoutRoot, null, React.createElement(Probe))); });
    expect(text(tree)).toBe('compact 390x844');
    await act(async () => { tree.unmount(); });
  });

  it('without LayoutRoot it follows the window, so setWindow drives it', async () => {
    setWindow(744, 1133);
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(React.createElement(Probe)); });
    expect(text(tree)).toBe('medium 744x1133');
    await act(async () => { tree.unmount(); });
  });

  it('is driven by the root view\'s onLayout once it fires, whatever the window says', async () => {
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(React.createElement(LayoutRoot, null, React.createElement(Probe))); });
    await fireLayout(tree, 1032, 1376);
    expect(text(tree)).toBe('expanded 1032x1376');
    seen.length = 0;
    // A sub-point jitter is not a resize: nothing renders again.
    await fireLayout(tree, 1032.2, 1376.1);
    expect(seen).toHaveLength(0);
    // Stage Manager to half and back.
    await fireLayout(tree, 507, 1376);
    expect(text(tree)).toBe('compact 507x1376');
    await fireLayout(tree, 1032, 1376);
    expect(text(tree)).toBe('expanded 1032x1376');
    expect(seen[seen.length - 1]).toBe(layoutFor(1032, 1376));
    // A zero-size layout (a view not yet laid out) is ignored, not taken as a 0-pt window.
    await fireLayout(tree, 0, 0);
    expect(text(tree)).toBe('expanded 1032x1376');
    await act(async () => { tree.unmount(); });
  });
});
