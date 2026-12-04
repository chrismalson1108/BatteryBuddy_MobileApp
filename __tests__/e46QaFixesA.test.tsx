/**
 * E46 visual QA (2026-12-03, /Users/claw/bb-work/e46/qa/final/REPORT.md), the fixes to My vehicles, the vehicle screen
 * and the shared pieces, and E49's entry point for renaming a vehicle (Chris, 2026-12-03).
 *
 * Jest has no layout engine, so these pin the STYLE that makes each capture right, not the pixels; the simulator
 * re-capture is the check of the pixels. Defect numbers are the report's.
 *   3  Stat's row wraps, so its number is never squeezed to nothing by "about" and "mi" at the largest text size.
 *   5  the chart's readout ("Touch the chart to read a point.") is capped at 2.0 like every shared text.
 *   6  the gauge's number box keeps clear of the ring at the height of the glyphs.
 *   7  a section header's title shrinks with a gap to its action; a figure and its unit never split in KeyValue.
 *   10 at the top of a column, Battery and monitor's header is the card's first line (the card tops line up).
 *   11 the wide fleet card's footer follows the status (no blank gap beside the dials).
 *   12 the fleet card's edge bar lies over the padding, so a card with a verdict is not inset 5 pt more.
 *   19 a battery's age reads "17 days" / "5 months", never "0.0 years".
 *   21 the chart shading has its own dark-mode opacity, and the data line stays at 3:1 over it.
 *   22 from medium up the hero's dials are a centred pair of gauge + 24, not two flex halves.
 *   E49 Manage this vehicle > Edit vehicle details opens Set up's vehicle step; the battery's Edit is unchanged.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import TestRenderer, { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';

jest.setTimeout(120_000);

jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));
jest.mock('../src/state/store', () => require('../test-utils/storeFixture').storeModule);
jest.mock('../src/lib/supabase', () => ({
  supabase: () => null,
  isCloudConfigured: () => false,
  signOutCloud: async () => {},
  ensureSession: async () => null,
}));
jest.mock('../src/lib/sync', () => ({
  fetchCloudWaveform: jest.fn(async () => null),
  syncToCloud: jest.fn(async () => ({ skipped: 'not configured' })),
  isTransportFailure: () => false,
}));
jest.mock('../src/lib/firmwareUpdate', () => ({
  ...jest.requireActual('../src/lib/firmwareUpdate'),
  checkForUpdate: jest.fn(async () => ({ state: 'no_releases' })),
}));
jest.mock('expo-router', () => {
  const R = require('react');
  const params: { current: Record<string, string> } = { current: {} };
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
  return {
    __params: params,
    __router: router,
    useLocalSearchParams: () => params.current,
    useRouter: () => router,
    useNavigation: () => ({ setOptions: () => {} }),
    useFocusEffect: (cb: () => void | (() => void)) => R.useEffect(cb, [cb]),
    Stack: Object.assign(({ children }: any) => children ?? null, { Screen: () => null }),
    Link: ({ children }: any) => children ?? null,
  };
});
jest.mock('expo-device', () => ({ isDevice: false }));
jest.mock('react-native-ble-plx', () => ({ BleManager: jest.fn() }));
jest.mock('expo-location', () => ({}));
jest.mock('react-native-maps', () => ({}));
jest.mock('expo-camera', () => ({}));
jest.mock('expo-file-system', () => ({}));
jest.mock('expo-sharing', () => ({}));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

import * as DB from '../src/db';
import * as SE from '../src/domain/sohEstimation';
import { TrendChart } from '../src/ui/charts';
import {
  ArcGauge, Card, gaugeLabelWidth, isFigureWithUnit, KeyValue, MAX_FONT_SCALE, SectionHeader, Stat,
} from '../src/ui/components';
import { layoutFor } from '../src/ui/layout';
import { darkTheme, lightTheme, space } from '../src/ui/theme';
import { BatteryAndMonitor, batteryAgeText } from '../src/ui/vehicle/BatteryAndMonitor';
import type { VehicleSummary } from '../src/state/store';
import { FIX, fixtureStore, resetFixture, seedDatabase } from '../test-utils/storeFixture';
import { openVehicleDisclosures } from '../test-utils/vehicleDisclosures';
import { setWindow } from '../test-utils/window';

const flat = (s: unknown) => (StyleSheet.flatten(typeof s === 'function' ? (s as any)({ pressed: false }) : s as any) ?? {}) as Record<string, any>;
const host = (tree: ReactTestRenderer, id: string) => tree.root.findAll((n) => n.props?.testID === id && typeof n.type === 'string');
const textOf = (n: ReactTestInstance | string): string => (typeof n === 'string' ? n : n.children.map(textOf).join(''));
const router = () => require('expo-router').__router as Record<'push' | 'replace' | 'back', jest.Mock>;
const setParams = (p: Record<string, string>) => { require('expo-router').__params.current = p; };
const NOW = () => Math.floor(Date.now() / 1000);
const HEIGHT: Record<number, number> = { 390: 844, 744: 1133, 834: 1194, 1032: 1376, 1376: 1032 };

async function settle() {
  for (let i = 0; i < 8; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise((r) => setImmediate(r)); });
  }
}
const mounted = new Set<ReactTestRenderer>();
async function unmountAll() {
  for (const r of [...mounted]) {
    mounted.delete(r);
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { r.unmount(); });
  }
}
async function render(el: React.ReactElement): Promise<ReactTestRenderer> {
  await unmountAll();
  let tree: ReactTestRenderer | null = null;
  await act(async () => { tree = TestRenderer.create(el); });
  mounted.add(tree!);
  await settle();
  return tree!;
}
/** The nearest host View above an element. */
const viewAbove = (n: ReactTestInstance): ReactTestInstance => {
  let p = n.parent;
  while (p && (p.type as unknown) !== 'View') p = p.parent;
  return p!;
};
/** WCAG relative luminance and contrast, for the shading check. */
const lum = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
/** `fg` at `alpha` over `bg`, as an opaque hex. */
const over = (fg: string, alpha: number, bg: string) => `#${[1, 3, 5].map((i) => Math.round(alpha * parseInt(fg.slice(i, i + 2), 16)
  + (1 - alpha) * parseInt(bg.slice(i, i + 2), 16)).toString(16).padStart(2, '0')).join('')}`;

beforeAll(async () => {
  require('../src/app/vehicle/[id]'); require('../src/app/(tabs)/index');
  resetFixture();
  await seedDatabase(DB);
});
beforeEach(() => {
  resetFixture(); setParams({});
  for (const f of Object.values(router())) f.mockClear();
});
afterEach(async () => { await unmountAll(); setWindow(390, 844); jest.restoreAllMocks(); });

/* ================================================================== the shared pieces */

describe('Stat (defect 3: the number is never squeezed out)', () => {
  it('its figure row wraps; the prefix and unit keep their width; the number is still printed', async () => {
    const tree = await render(<Stat label="Distance" prefix="about" value="2.5" unit="mi" />);
    const value = tree.root.findAll((n) => (n.type as unknown) === 'Text' && textOf(n) === '2.5')[0];
    expect(value).toBeDefined();
    const row = flat(viewAbove(value).props.style);
    expect(row).toMatchObject({ flexDirection: 'row', flexWrap: 'wrap' });
    const prefix = tree.root.findAll((n) => (n.type as unknown) === 'Text' && textOf(n) === 'about')[0];
    const unit = tree.root.findAll((n) => (n.type as unknown) === 'Text' && textOf(n) === 'mi')[0];
    expect(flat(prefix.props.style).flexShrink).toBe(0);
    expect(flat(unit.props.style).flexShrink).toBe(0);
    // The number still scales its glyphs when it alone is wider than the line (the -100.2453 A case).
    expect(value.props.adjustsFontSizeToFit).toBe(true);
  });
});

describe('the chart readout (defect 5)', () => {
  it('is capped at MAX_FONT_SCALE (2.0), as readoutReserve assumes', async () => {
    const t0 = NOW() - 86400;
    const tree = await render(
      <TrendChart testID="c" data={[{ t: t0, v: 50 }, { t: t0 + 3600, v: 60 }]} width={326} height={180} color={lightTheme.chartSeries}
        unit="%" yMin={0} yMax={100} readout="top" interactive />,
    );
    const said = host(tree, 'c-selected')[0];
    expect(textOf(said)).toBe('Touch the chart to read a point.');
    expect(said.props.maxFontSizeMultiplier).toBe(MAX_FONT_SCALE);
  });
});

describe('ArcGauge (defect 6: the number keeps clear of the ring)', () => {
  it.each([[122, 12], [150, 12], [180, 14], [200, 16]])('at %i / stroke %i the number box fits inside the hole with clearance at the glyphs\' cap line', (size, stroke) => {
    const w = gaugeLabelWidth(size, stroke);
    const hole = size / 2 - stroke;
    const halfCap = 0.36 * Math.round(size * 0.24) * 1.2;
    // The corner of the box at the cap line is at least 8 pt inside the ring.
    expect(hole - Math.hypot(w / 2, halfCap)).toBeGreaterThanOrEqual(8 - 0.5);
    // Narrower than the old box (the hole's width at its centre less 8), which let "100%" touch the ring.
    expect(w).toBeLessThan(size - 2 * stroke - 8);
  });
  it('"100%" at its default size still fits the phone and iPad gauges without shrinking (0.62 em a digit, 0.9 em for %)', () => {
    for (const [size, stroke] of [[150, 12], [180, 14], [200, 16]]) {
      const fs = Math.round(size * 0.24);
      expect(3 * 0.62 * fs + 0.9 * fs).toBeLessThanOrEqual(gaugeLabelWidth(size, stroke));
    }
  });
  it('the gauge draws its number in that box', async () => {
    const tree = await render(<ArcGauge value={1} label="100%" color={lightTheme.good} size={150} stroke={12} />);
    const label = tree.root.findAll((n) => (n.type as unknown) === 'Text' && textOf(n) === '100%')[0];
    expect(flat(viewAbove(label).props.style).width).toBe(gaugeLabelWidth(150, 12));
  });
});

describe('section headers and KeyValue (defect 7)', () => {
  it('the header title shrinks and keeps a gap to its action', async () => {
    const tree = await render(<SectionHeader title="Battery and monitor" action={<></>} />);
    const title = tree.root.findAll((n) => (n.type as unknown) === 'Text' && textOf(n) === 'Battery and monitor')[0];
    expect(flat(title.props.style).flexShrink).toBe(1);
    expect(flat(viewAbove(title).props.style).gap).toBe(space.md);
  });
  it('a figure and its unit keep their width; a longer value still shares the deficit with its key', async () => {
    for (const [v, whole] of [['640 A', true], ['50 Ah', true], ['12.61 V', true], ['-420 mA', true], ['35', false],
      ['Flooded / wet cell', false], ['Nov 16, 2026', false], ['v0.46.0  ›', false], ['17 days', false]] as const) {
      expect([v, isFigureWithUnit(v)]).toEqual([v, whole]);
      // eslint-disable-next-line no-await-in-loop
      const tree = await render(<KeyValue k="Rated cold cranking amps" v={v} />);
      const value = tree.root.findAll((n) => (n.type as unknown) === 'Text' && textOf(n) === v)[0];
      expect([v, flat(value.props.style).flexShrink]).toEqual([v, whole ? 0 : 1]);
    }
  });
});

describe('chart shading in dark mode (defect 21)', () => {
  it('dark mode shades more strongly than light, and the data line stays at 3:1 over the shading in both', () => {
    expect(darkTheme.chartRibbon).toBeGreaterThan(lightTheme.chartRibbon);
    for (const t of [lightTheme, darkTheme]) {
      for (const a of [t.chartRibbon, t.chartRibbonInner]) {
        expect(ratio(t.chartSeries, over(t.chartSeries, a, t.surface))).toBeGreaterThanOrEqual(3);
      }
    }
    // The dark shading stands off its card more than the light one does off its own.
    const dark = ratio(over(darkTheme.chartSeries, darkTheme.chartRibbon, darkTheme.surface), darkTheme.surface);
    const light = ratio(over(lightTheme.chartSeries, lightTheme.chartRibbon, lightTheme.surface), lightTheme.surface);
    expect(dark).toBeGreaterThanOrEqual(1.4);
    expect(dark).toBeGreaterThan(light);
  });
  it('the plot draws the band at the theme\'s opacity', async () => {
    jest.spyOn(require('../src/ui/theme'), 'useTheme').mockReturnValue(darkTheme);
    const t0 = NOW() - 86400;
    const tree = await render(
      <TrendChart testID="c" data={[{ t: t0, v: 50, lo: 40, hi: 60 }, { t: t0 + 3600, v: 60, lo: 50, hi: 70 }]} width={326} height={180}
        color={darkTheme.chartSeries} unit="%" yMin={0} yMax={100} />,
    );
    // The shading is the only filled path in the series colour (the line is stroked).
    const opacities = tree.root.findAll((n) => typeof n.type !== 'string' && typeof n.props?.d === 'string' && n.props.fill === darkTheme.chartSeries)
      .map((n) => n.props.opacity);
    expect(opacities).toContain(darkTheme.chartRibbon);
  });
});

/* ================================================================== Battery and monitor */

describe('Battery and monitor', () => {
  const battery = { chemistry: 0, rated_cca: 640, rated_ah: 50, group_size: '35', brand: null, installed_at: 0 };
  const el = (atColumnTop: boolean, ageS: number) => (
    <BatteryAndMonitor t={lightTheme} battery={{ ...battery, installed_at: 1_800_000_000 - ageS }} firmware="0.46.0" updateVersion={null}
      isLive={false} nowS={1_800_000_000} onEdit={() => {}} onFirmware={() => {}} onDisconnect={() => {}} atColumnTop={atColumnTop} />
  );
  const headerInCard = (tree: ReactTestRenderer) => {
    const title = tree.root.findAll((n) => (n.type as unknown) === 'Text' && textOf(n) === 'Battery and monitor')[0];
    let p: ReactTestInstance | null = title.parent;
    while (p && p.type !== Card) p = p.parent;
    return p != null;
  };

  it('defect 10: at the top of a column the header is the card\'s first line; stacked, it heads the card from above', async () => {
    expect(headerInCard(await render(el(true, 17 * 86400)))).toBe(true);
    expect(headerInCard(await render(el(false, 17 * 86400)))).toBe(false);
  });

  it('defect 19: the age reads in days, then months, then years with one decimal; never "0.0 years"', async () => {
    expect(batteryAgeText(17 * 86400)).toBe('17 days');
    expect(batteryAgeText(1 * 86400 + 5)).toBe('1 day');
    expect(batteryAgeText(-3600)).toBe('0 days');
    expect(batteryAgeText(59 * 86400)).toBe('59 days');
    expect(batteryAgeText(73 * 86400)).toBe('2 months');
    expect(batteryAgeText(700 * 86400)).toBe('22 months');
    expect(batteryAgeText(3.4 * 365.25 * 86400)).toBe('3.4 years');
    const tree = await render(el(false, 17 * 86400));
    const text = tree.root.findAll((n) => (n.type as unknown) === 'Text').map(textOf);
    expect(text).toContain('17 days');
    expect(text.some((x) => /0\.0 years/.test(x))).toBe(false);
  });
});

/* ================================================================== My vehicles */

/** computeSoh over ten rested starts of a battery at LINEAR health h (e46FleetHonesty's sohAt). */
function sohAt(h: number, newestS: number): SE.SohResult {
  const r25 = SE.expectedNewResistance(FIX.ratedCca, 0) * (2 - h);
  const cranks = Array.from({ length: 10 }, (_, i) => {
    const T = [21, 30, 45, 60, 25][i % 5];
    const r = r25 * SE.cdrTempFactor(T);
    return {
      seq: 900 - i, uptimeMs: 0, epochS: newestS - i * 86400, vRest: 12.65, vMin: 12.65 - 600 * r, iPeak: -600, iAtVmin: -600,
      durationMs: 900, rInt: r, ccaEst: 0, tempC: T, sampleCount: 4000, flags: 4, bucketMs: 0.256,
      prePoints: 250, vMax: null, iMax: null, tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null,
      restClass: 'rested', captureRev: 3,
    } as any;
  });
  return SE.computeSoh({ cranks, ratedCca: FIX.ratedCca, chemistry: 0, ratedAh: 60, deviceId: FIX.deviceId, now: newestS + 60 });
}

async function fleetAt(w: number, over: Partial<VehicleSummary>) {
  const base = fixtureStore.getState().fleet[0] as VehicleSummary;
  fixtureStore.setState({ fleet: [{ ...base, ...over }] });
  setWindow(w, HEIGHT[w]);
  const F = require('../src/app/(tabs)/index').default;
  return render(React.createElement(F));
}
/** The View that holds "Updated …" and the toggle: the nearest ancestor with the footer's paddingBottom. */
function footerOf(tree: ReactTestRenderer) {
  const updated = host(tree, 'fleet-card-updated')[0];
  let p: ReactTestInstance | null = updated.parent;
  while (p && !((p.type as unknown) === 'View' && 'marginTop' in flat(p.props.style) && 'paddingBottom' in flat(p.props.style))) p = p.parent;
  return flat(p!.props.style);
}

describe('the fleet card', () => {
  it.each([390, 1032])('defect 12 at %i: the edge bar lies over the card\'s padding, so the content is not pushed right', async (w) => {
    const tree = await fleetAt(w, { soh: sohAt(1.0, NOW() - 3600), sohProvisional: null });
    const edge = host(tree, 'fleet-card-edge');
    expect(edge).toHaveLength(1);
    expect(flat(edge[0].props.style)).toMatchObject({ position: 'absolute', left: 0, top: 0, bottom: 0, width: 5 });
  });

  it('defect 11: the wide card\'s footer follows the status; the grid card keeps its footer at the bottom (equal heights)', async () => {
    const soh = sohAt(1.0, NOW() - 3600);
    expect(layoutFor(1032, 1376).sizeClass).toBe('expanded');
    const wide = await fleetAt(1032, { soh, sohProvisional: null });
    expect(host(wide, 'fleet-card-wide-row')).toHaveLength(1);
    expect(footerOf(wide).marginTop).toBe(0);
    const grid = await fleetAt(834, { soh, sohProvisional: null });
    expect(host(grid, 'fleet-card-wide-row')).toHaveLength(0);
    expect(footerOf(grid).marginTop).toBe('auto');
  });

  it('QA pass 2: the wide card\'s left column flows top-down (nothing grows into the dials\' height); the pill sits with the health figure', async () => {
    const soh = sohAt(1.0, NOW() - 3600);
    const wide = await fleetAt(1032, { soh, sohProvisional: null });
    // The defect-11 fix pinned the footer's margin, but the open-the-vehicle Pressable above it still had flexGrow 1
    // and took the column's stretched height, pushing "Updated" to the card's bottom (ipad13-light-fleet-1).
    const open = host(wide, 'fleet-card-open');
    expect(open).toHaveLength(1);
    expect(flat(open[0].props.style).flexGrow ?? 0).toBe(0);
    // Between the footer and the wide row, nothing pushes it down: no 'auto' margin, no growth on a sibling above it,
    // no space-between / flex-end on the column.
    expect(footerOf(wide).marginTop).toBe(0);
    const row = host(wide, 'fleet-card-wide-row')[0];
    let col: ReactTestInstance | null = host(wide, 'fleet-card-updated')[0].parent;
    while (col && col.parent !== row) col = col.parent;
    expect(col).not.toBeNull();
    // `col` is the left column's element; its host View holds the Pressable and the footer.
    const colHost = typeof col!.type === 'string' ? col! : col!.findAll((n) => typeof n.type === 'string')[0];
    expect(['space-between', 'space-around', 'space-evenly', 'flex-end']).not.toContain(flat(colHost.props.style).justifyContent);
    const kids = colHost.children as ReactTestInstance[];
    expect(kids.length).toBe(2);
    for (const child of kids) {
      expect(flat(child.props.style).flexGrow ?? 0).toBe(0);
      expect(flat(child.props.style).flex ?? 0).toBe(0);
    }
    // A.8.1: the pill goes with the health figure it coarsens, not under the State of charge dial.
    const pill = host(wide, 'fleet-card-health-pill');
    expect(pill).toHaveLength(1);
    const within = (n: ReactTestInstance, id: string) => { for (let p = n.parent; p; p = p.parent) if (p.props?.testID === id) return true; return false; };
    expect(within(pill[0], 'fleet-card-health')).toBe(true);
    expect(within(pill[0], 'fleet-card-charge')).toBe(false);
    // The grid card is unchanged: its Pressable still grows (equal heights, no dead zone), the pill on its own line.
    const grid = await fleetAt(834, { soh, sohProvisional: null });
    expect(flat(host(grid, 'fleet-card-open')[0].props.style).flexGrow).toBe(1);
    expect(within(host(grid, 'fleet-card-health-pill')[0], 'fleet-card-health')).toBe(false);
  });
});

/* ================================================================== the vehicle screen */

async function vehicleAt(w: number) {
  setWindow(w, HEIGHT[w]);
  setParams({ id: FIX.vehicleId });
  const V = require('../src/app/vehicle/[id]').default;
  const tree = await render(React.createElement(V));
  await openVehicleDisclosures(tree); await settle();
  return tree;
}

describe('the vehicle screen', () => {
  it('defect 22: from medium up the dials are a centred pair of gauge + 24; compact keeps two halves', async () => {
    for (const w of [390, 834, 1032]) {
      // eslint-disable-next-line no-await-in-loop
      const tree = await vehicleAt(w);
      const L = layoutFor(w, HEIGHT[w]);
      const gauge = tree.root.findAll((n) => n.props?.testID === 'gauge-charge' && n.type === ArcGauge)[0];
      const col = viewAbove(gauge);
      const pair = flat(viewAbove(col).props.style);
      if (L.sizeClass === 'compact') {
        expect([w, flat(col.props.style).flex, pair.justifyContent]).toEqual([w, 1, 'space-around']);
      } else {
        expect([w, flat(col.props.style).width]).toEqual([w, L.gauge.size + 24]);
        if (!L.heroRow) expect([w, pair.justifyContent]).toEqual([w, 'center']);
      }
    }
  });

  it('E49: Manage this vehicle > Edit vehicle details opens Set up at the vehicle step; the battery\'s Edit is unchanged', async () => {
    const tree = await vehicleAt(390);
    const edit = tree.root.findAll((n) => n.props?.testID === 'vehicle-edit-details' && typeof n.props.onPress === 'function')[0];
    expect(edit).toBeDefined();
    expect(edit.props.label).toBe('Edit vehicle details');
    await act(async () => { edit.props.onPress(); });
    expect(router().push).toHaveBeenLastCalledWith({ pathname: '/commission', params: { vehicleId: FIX.vehicleId, step: 'vehicle' } });
    // It is in Manage, before "Replaced the battery" (spec A.8.2 order).
    const labels = tree.root.findAll((n) => typeof n.props?.label === 'string' && typeof n.props.onPress === 'function' && n.props.variant === 'ghost')
      .map((n) => n.props.label as string);
    expect(labels.indexOf('Edit vehicle details')).toBeGreaterThanOrEqual(0);
    expect(labels.indexOf('Edit vehicle details')).toBeLessThan(labels.indexOf('Replaced the battery'));
    // The battery's own Edit still opens Set up at the battery (no step).
    const batteryEdit = tree.root.findAll((n) => n.props?.accessibilityLabel === 'Edit the battery' && typeof n.props.onPress === 'function')[0];
    await act(async () => { batteryEdit.props.onPress(); });
    expect(router().push).toHaveBeenLastCalledWith({ pathname: '/commission', params: { vehicleId: FIX.vehicleId } });
  });

  it('E49: the Manage row says it renames', async () => {
    const tree = await vehicleAt(390);
    const row = tree.root.findAll((n) => n.props?.testID === 'vehicle-manage-toggle' && typeof n.props.summary === 'string')[0];
    expect(row.props.summary).toMatch(/^Rename/);
  });
});
