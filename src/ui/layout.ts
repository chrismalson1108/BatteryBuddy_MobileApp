/**
 * The layout system (E46 spec A.3, B.1). One pure function, layoutFor(width, height), decides every size on every
 * screen; it is the only place a breakpoint number appears.
 *
 * ⚠️ WIDTH IS THE LAYOUT, NEVER THE DEVICE. There is no Platform.isPad here or anywhere a layout is decided: build 11
 * rotates and resizes (Stage Manager, Slide Over), so an iPad can be 320 pt wide and a phone is never 744.
 *
 * ⚠️ COMPACT KEEPS TODAY'S GEOMETRY. At 390 pt the page pad is 16, a card's inner width is 326 (the old `width - 64`)
 * and the gauge is min(150, floor((W - 76) / 2)), exactly the old vehicle screen's formula.
 */
import React, { createContext, useContext, useState } from 'react';
import { useWindowDimensions, View, type LayoutChangeEvent, type ViewStyle } from 'react-native';

export type SizeClass = 'compact' | 'medium' | 'expanded';
export type ContentKind = 'reading' | 'detail' | 'dashboard';

export const BREAKPOINT_MEDIUM = 600;
export const BREAKPOINT_EXPANDED = 900;
export const CONTENT_MAX: Readonly<Record<ContentKind, number>> = { reading: 680, detail: 960, dashboard: 1120 };
export const MODAL_CONTENT_MAX = 560;
/** The reading measure for prose blocks on every screen (about 70 characters at 16 pt, 88 at 13 pt). */
export const MEASURE = 560;
export const FLEET_CARD_MIN = 340;
/** At or above this dashboard content width, the vehicle hero is one row (true at 1024, 1032 and every iPad landscape). */
export const HERO_ROW_MIN = 960;
/** The width each tab item gets when the bar's items are grouped rather than spread (A.2.1). */
const TAB_ITEM_W = 150;
const TAB_COUNT = 4;
/** The live 60-s trace is drawn on compact only from this window width up. */
const LIVE_TRACE_MIN_W = 360;

export interface ChartSizes {
  trend: number; resistance: number;
  crankVoltage: number; crankCurrent: number; crankGap: number;
  restCurve: number; driveTrace: number; sparkline: number; liveTrace: number | null; // null: not drawn (compact < 360)
  tickFont: number; labelFont: number; minTickSpacing: number;
}

export interface Layout {
  readonly width: number;
  readonly height: number;
  readonly sizeClass: SizeClass;
  /** width > height. Informational only: never branch a layout on it. */
  readonly isLandscape: boolean;
  readonly pad: number;        // 16 | 24 | 32
  readonly gap: number;        // 12 | 16 | 20
  readonly cardPad: number;    // 16 | 20 | 24
  readonly cardRadius: number; // 16 | 20 | 20
  readonly sectionGap: number; // 24 | 28 | 32
  /** min(width - 2*pad, CONTENT_MAX[kind]), floored, never negative. */
  contentWidth(kind: ContentKind): number;
  /** floor((contentWidth(kind) - gap*(columns-1)) / columns). */
  columnWidth(kind: ContentKind, columns: number): number;
  /** columnWidth(kind, columns) - 2*cardPad - inset: the width a chart gets inside a card. The ESTIMATE for useContainerWidth. */
  innerWidth(kind: ContentKind, columns?: number, inset?: number): number;
  /** compact 1; else clamp(floor((contentWidth('dashboard') + gap) / (FLEET_CARD_MIN + gap)), 1, 3). Callers use min(fleetColumns, fleet.length). */
  readonly fleetColumns: 1 | 2 | 3;
  /** Drive cards per row: 2 at expanded, else 1. (Engine starts is always one column.) */
  readonly listColumns: 1 | 2;
  /** Vehicle sections, drive details, the engine-start sections: true at expanded. */
  readonly twoColumn: boolean;
  /** expanded && contentWidth('dashboard') >= HERO_ROW_MIN. */
  readonly heroRow: boolean;
  /** compact: size = min(150, floor((contentWidth('dashboard') - 2*cardPad - 12) / 2)); medium 180; expanded 200. */
  readonly gauge: { size: number; stroke: number };
  readonly chart: ChartSizes;
  readonly map: { drive: number };
  readonly type: { figure: number; status: number };
  /** sidePad: compact 0; else max(0, floor((width - 4*150) / 2)). */
  readonly tabBar: { labelPosition: 'below-icon' | 'beside-icon'; labelSize: number; sidePad: number };
}

interface ClassValues {
  pad: number; gap: number; cardPad: number; cardRadius: number; sectionGap: number;
  gaugeStroke: number;
  chart: Omit<ChartSizes, 'liveTrace'> & { liveTrace: number };
  mapDrive: number;
  type: { figure: number; status: number };
  tabLabelSize: number;
}

/** The B.1 values table, one row per size class. */
const VALUES: Readonly<Record<SizeClass, ClassValues>> = {
  compact: {
    pad: 16, gap: 12, cardPad: 16, cardRadius: 16, sectionGap: 24, gaugeStroke: 12,
    chart: {
      trend: 180, resistance: 200, crankVoltage: 150, crankCurrent: 100, crankGap: 8, restCurve: 200,
      driveTrace: 150, sparkline: 44, liveTrace: 72, tickFont: 11, labelFont: 12, minTickSpacing: 90,
    },
    mapDrive: 300, type: { figure: 30, status: 20 }, tabLabelSize: 11,
  },
  medium: {
    pad: 24, gap: 16, cardPad: 20, cardRadius: 20, sectionGap: 28, gaugeStroke: 14,
    chart: {
      trend: 240, resistance: 240, crankVoltage: 220, crankCurrent: 140, crankGap: 8, restCurve: 260,
      driveTrace: 180, sparkline: 56, liveTrace: 96, tickFont: 12, labelFont: 13, minTickSpacing: 90,
    },
    mapDrive: 380, type: { figure: 34, status: 22 }, tabLabelSize: 13,
  },
  expanded: {
    pad: 32, gap: 20, cardPad: 24, cardRadius: 20, sectionGap: 32, gaugeStroke: 16,
    chart: {
      trend: 280, resistance: 260, crankVoltage: 260, crankCurrent: 170, crankGap: 8, restCurve: 280,
      driveTrace: 200, sparkline: 56, liveTrace: 110, tickFont: 12, labelFont: 13, minTickSpacing: 90,
    },
    mapDrive: 440, type: { figure: 36, status: 24 }, tabLabelSize: 13,
  },
};

export function sizeClassFor(width: number): SizeClass {
  if (width >= BREAKPOINT_EXPANDED) return 'expanded';
  return width >= BREAKPOINT_MEDIUM ? 'medium' : 'compact';
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const finiteOr0 = (v: number) => (Number.isFinite(v) ? v : 0);

function build(width: number, height: number): Layout {
  const sizeClass = sizeClassFor(width);
  const v = VALUES[sizeClass];
  const { pad, gap, cardPad } = v;
  const contentWidth = (kind: ContentKind) => Math.max(0, Math.floor(Math.min(width - 2 * pad, CONTENT_MAX[kind])));
  const columnWidth = (kind: ContentKind, columns: number) => {
    const n = Math.max(1, Math.floor(columns));
    return Math.max(0, Math.floor((contentWidth(kind) - gap * (n - 1)) / n));
  };
  const innerWidth = (kind: ContentKind, columns = 1, inset = 0) => Math.max(0, columnWidth(kind, columns) - 2 * cardPad - inset);
  const dash = contentWidth('dashboard');
  const fleetColumns = (sizeClass === 'compact' ? 1 : clamp(Math.floor((dash + gap) / (FLEET_CARD_MIN + gap)), 1, 3)) as 1 | 2 | 3;
  const gaugeSize = sizeClass === 'compact' ? Math.max(0, Math.min(150, Math.floor((dash - 2 * cardPad - 12) / 2)))
    : sizeClass === 'medium' ? 180 : 200;
  const liveTrace = sizeClass === 'compact' && width < LIVE_TRACE_MIN_W ? null : v.chart.liveTrace;
  const L: Layout = {
    width, height, sizeClass,
    isLandscape: width > height,
    pad, gap, cardPad, cardRadius: v.cardRadius, sectionGap: v.sectionGap,
    contentWidth, columnWidth, innerWidth,
    fleetColumns,
    listColumns: sizeClass === 'expanded' ? 2 : 1,
    twoColumn: sizeClass === 'expanded',
    heroRow: sizeClass === 'expanded' && dash >= HERO_ROW_MIN,
    gauge: Object.freeze({ size: gaugeSize, stroke: v.gaugeStroke }),
    chart: Object.freeze({ ...v.chart, liveTrace }),
    map: Object.freeze({ drive: v.mapDrive }),
    type: Object.freeze({ ...v.type }),
    tabBar: Object.freeze({
      labelPosition: sizeClass === 'compact' ? 'below-icon' as const : 'beside-icon' as const,
      labelSize: v.tabLabelSize,
      sidePad: sizeClass === 'compact' ? 0 : Math.max(0, Math.floor((width - TAB_COUNT * TAB_ITEM_W) / 2)),
    }),
  };
  return Object.freeze(L);
}

/**
 * Bounded so a long Stage Manager drag (a new width every frame) cannot grow it without limit; the sizes a screen
 * actually sits at are re-used, so they stay in it.
 */
const CACHE_MAX = 64;
const cache = new Map<string, Layout>();

/** Pure. The only place a breakpoint number appears. Memoised on (width, height): the same inputs return the SAME object,
 *  so `L` can be a React.memo prop. */
export function layoutFor(width: number, height: number): Layout {
  const w = finiteOr0(width);
  const h = finiteOr0(height);
  const key = `${w}x${h}`;
  const hit = cache.get(key);
  if (hit) {
    // Most recently used goes last, so eviction drops the stalest size.
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const L = build(w, h);
  cache.set(key, L);
  if (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return L;
}

type Size = { width: number; height: number };
const LayoutSizeContext = createContext<Size | null>(null);

/**
 * A flex-1 View whose onLayout feeds the context useLayout reads. Added once, inside each SafeAreaProvider of
 * app/_layout.tsx. Why primary, not a contingency: RCTDeviceInfo attaches its resize KVO once to RCTKeyWindow() at init
 * (RCTDeviceInfo.mm:46-51), which can be nil under this app's scene setup (plugins/with-ios-scene-lifecycle.js starts
 * RN in scene(_:willConnectTo:)), and every publish is gated on RCTIsAppActive(); the tab bar already sizes itself from
 * a measured frame (BottomTabBar.js:182).
 */
export function LayoutRoot({ children }: { children: React.ReactNode }) {
  const [size, setSize] = useState<Size | null>(null);
  const onLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    if (!(width > 0) || !(height > 0)) return;
    // Sub-point jitter is not a resize; ignoring it keeps every consumer from rendering again for nothing.
    setSize((cur) => (cur && Math.abs(cur.width - width) < 0.5 && Math.abs(cur.height - height) < 0.5 ? cur : { width, height }));
  };
  return React.createElement(
    LayoutSizeContext.Provider,
    { value: size },
    React.createElement(View, { style: { flex: 1 }, onLayout, testID: 'layout-root' }, children),
  );
}

/**
 * The window size from LayoutRoot's context (the root view's onLayout), falling back to useWindowDimensions() before the
 * first layout and in Jest (which never fires onLayout). Returns layoutFor(w, h). No Platform.isPad, ever.
 */
export function useLayout(): Layout {
  const measured = useContext(LayoutSizeContext);
  const win = useWindowDimensions();
  return measured ? layoutFor(measured.width, measured.height) : layoutFor(win.width, win.height);
}

const styleCache = new WeakMap<Layout, Partial<Record<ContentKind, ViewStyle>>>();

/**
 * The centred content column for a ScrollView/FlatList contentContainerStyle:
 * { width: '100%', maxWidth: CONTENT_MAX[kind] + 2*L.pad, alignSelf: 'center', paddingHorizontal: L.pad }.
 * Callers add their own paddingTop/paddingBottom/gap: [contentStyle(L, 'dashboard'), { paddingTop: L.pad, paddingBottom: 60, gap: L.gap }].
 * The same (L, kind) returns the same object.
 */
export function contentStyle(L: Layout, kind: ContentKind): ViewStyle {
  let byKind = styleCache.get(L);
  if (!byKind) { byKind = {}; styleCache.set(L, byKind); }
  const hit = byKind[kind];
  if (hit) return hit;
  const s: ViewStyle = Object.freeze({
    width: '100%', maxWidth: CONTENT_MAX[kind] + 2 * L.pad, alignSelf: 'center', paddingHorizontal: L.pad,
  }) as ViewStyle;
  byKind[kind] = s;
  return s;
}
