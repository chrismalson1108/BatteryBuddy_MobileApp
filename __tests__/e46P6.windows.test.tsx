/**
 * E46 P6 (spec A.8.12, C.8, D.1): the expert screens at the five QA widths.
 *
 * For each screen P6 owns it checks that the screen renders at 390, 744, 834, 1032 and 1376, that every testID it has
 * at 390 is still there at every other width (layout never drops content), that its content column is capped at its
 * kind (reading 680 + 2 x pad; detail 960 + 2 x pad), and that each chart's width and height are the layout's
 * estimate for that width (Jest never fires onLayout, so a measured chart renders at L.innerWidth(...)).
 *
 * ⚠️ A RENDER IN JEST IS NOT THE SCREEN ON AN iPAD. There is no layout engine here: overflow, clipping and the
 * measured width on a device are spec D.2's simulator captures, not this file's.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';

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
  downloadFirmware: jest.fn(async () => { throw new Error('must not download in a render test'); }),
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
import { decodeWifiLink } from '../src/device/codec';
import { trendSummary } from '../src/ui/chartA11y';
import { CONTENT_MAX, layoutFor, MEASURE, type ContentKind } from '../src/ui/layout';
import { RestCurveChart, TrendChart, CHART_TOUCH_PROMPT } from '../src/ui/charts';
import { Sparkline } from '../src/ui/components';
import { forgetBoardWifi } from '../src/state/boardWifi';
import { resetPushGuard } from '../src/ui/nav';
import { FIX, fixtureStore, fixtureTransport, resetFixture, seedDatabase } from '../test-utils/storeFixture';
import { fakeRawState } from '../test-utils/fakeTransport';
import { QA_WIDTHS, setWindow, WINDOWS } from '../test-utils/window';
import { openVehicleDisclosures } from '../test-utils/vehicleDisclosures';
import FW from './fixtures/firmware_vectors.json';

const unhex = (h: string) => Uint8Array.from((h.match(/../g) ?? []).map((x) => parseInt(x, 16)));
const WIFI16 = decodeWifiLink(unhex((FW.vectors as any).wifiLinkOk.hex));
const setParams = (p: Record<string, string>) => { require('expo-router').__params.current = p; };

/** The window height each QA width is drawn at (portrait, as the iPads are at the booth; 1376 is the 13" landscape). */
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
  expect(tree!.toJSON()).not.toBeNull();
  return tree!;
}

function textOf(node: any): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return textOf(node.props?.children ?? node.children ?? null);
}

const flat = (s: unknown) => (StyleSheet.flatten(s as any) ?? {}) as Record<string, any>;
const testIDs = (tree: ReactTestRenderer) => new Set(tree.root.findAll((n) => typeof n.props?.testID === 'string')
  .map((n) => n.props.testID as string));
/** The screen's scroll container: the first node carrying a contentContainerStyle. */
const container = (tree: ReactTestRenderer) => {
  const hits = tree.root.findAll((n) => n.props?.contentContainerStyle != null);
  if (!hits.length) throw new Error('no scroll container');
  return flat(hits[0].props.contentContainerStyle);
};

/** The fixture board, as a wifi16 build. */
function connectWifiBoard() {
  const t = fixtureTransport({ firmware: '0.35.0' });
  t.wifiLink = WIFI16;
  t.info = { ...t.info, flashMb: 16 };
  fixtureStore.setState({ transport: t });
}

/**
 * A drive, then `hours` parked, with the board's own 65-minute reading recorded as a sync would (the helper of
 * screens.smoke's build-47 tests). Returns when the rest began.
 */
async function seedRest(t0: number, hours: number, offsetV = 0): Promise<number> {
  const rows: { epochS: number; volts: number; amps: number; tempC: number | null; soc: number | null }[] = [];
  for (let s = 0; s <= 20 * 60; s += 10) rows.push({ epochS: t0 + s, volts: 14.1, amps: 18, tempC: 30, soc: null });
  const rest0 = t0 + 20 * 60 + 10;
  const v = (s: number) => 12.62 + offsetV + 0.04 * Math.exp(-s / 900) - 0.002 * (s / 3600);
  for (let s = 0; s <= hours * 3600; s += s < 70 * 60 ? 10 : 60) {
    rows.push({ epochS: rest0 + s, volts: +v(s).toFixed(3), amps: -0.05, tempC: 28, soc: null });
  }
  await DB.insertSamples(FIX.deviceId, rows as any);
  const mean = (a: number, b: number) => { let n = 0, sum = 0; for (let s = a * 60; s < b * 60; s += 10) { sum += v(s); n++; } return sum / n; };
  const v0 = mean(5, 25), v1 = mean(25, 45), v2 = mean(45, 65);
  const ext = (v0 * v2 - v1 * v1) / (v0 - 2 * v1 + v2);
  await DB.recordEstimatorState(FIX.deviceId, fakeRawState({
    lastOcvEpoch: rest0 + 3900, lastOcvVolts: ext, lastOcvTempC: 28, lastOcvRestedS: 3900,
    ocvMethod: 1 as any, ocvV0: v0, ocvV1: v1, ocvV2: v2, ocvExtrapolated: ext, reboots: 7,
  }), rest0 + 3900 + 120);
  return rest0;
}

let restIds: number[] = [];

beforeAll(async () => {
  for (const m of ['../src/app/diagnostics', '../src/app/developer', '../src/app/firmware', '../src/app/wifi',
    '../src/app/problems', '../src/app/rests/[id]', '../src/app/rest/[id]']) require(m);
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  resetFixture();
  await seedDatabase(DB);
  const now = Math.floor(Date.now() / 1000);
  // Three rests, so the rests screen draws its chart (it needs three readings that counted).
  restIds = [await seedRest(now - 7 * 86400, 5, 0.03), await seedRest(now - 5 * 86400, 5, 0.015), await seedRest(now - 3 * 86400, 5)];
}, 180_000);

beforeEach(() => { resetFixture(); setParams({}); forgetBoardWifi(); resetPushGuard(); });
afterEach(async () => { await unmountAll(); setWindow(WINDOWS.phone[0], WINDOWS.phone[1]); jest.clearAllTimers(); });
afterAll(() => { jest.useRealTimers(); });

interface ScreenCase {
  name: string;
  kind: ContentKind;
  route: string;
  setup?: () => void;
}

const CASES: ScreenCase[] = [
  { name: 'Diagnostics', kind: 'reading', route: '../src/app/diagnostics' },
  { name: 'Firmware', kind: 'reading', route: '../src/app/firmware', setup: () => setParams({ deviceId: FIX.deviceId }) },
  { name: 'WiFi', kind: 'reading', route: '../src/app/wifi', setup: connectWifiBoard },
  { name: 'Problems', kind: 'reading', route: '../src/app/problems' },
  { name: 'Rests', kind: 'detail', route: '../src/app/rests/[id]', setup: () => setParams({ id: FIX.vehicleId }) },
  { name: 'Rest', kind: 'detail', route: '../src/app/rest/[id]', setup: () => setParams({ id: `${FIX.deviceId}:${restIds[2]}` }) },
];

async function renderAt(c: ScreenCase, width: number): Promise<ReactTestRenderer> {
  // The window and the store change only with nothing mounted, so no earlier screen re-renders outside act().
  await unmountAll();
  setWindow(width, HEIGHT[width]);
  resetFixture();
  c.setup?.();
  const S = require(c.route).default;
  return render(<S />);
}

describe.each(CASES)('$name at the five QA widths', (c) => {
  test('renders at every width, keeps every testID it has at 390, and caps its column at its kind', async () => {
    const at390 = testIDs(await renderAt(c, 390));
    for (const w of QA_WIDTHS) {
      // eslint-disable-next-line no-await-in-loop
      const tree = await renderAt(c, w);
      const L = layoutFor(w, HEIGHT[w]);
      const ids = testIDs(tree);
      expect([w, [...at390].filter((id) => !ids.has(id))]).toEqual([w, []]);
      const box = container(tree);
      expect([w, box.maxWidth, box.paddingHorizontal, box.alignSelf]).toEqual([w, CONTENT_MAX[c.kind] + 2 * L.pad, L.pad, 'center']);
    }
  });
});

describe('the caps at 1032 (the 13" iPad Pro, portrait)', () => {
  test.each(CASES)('$name: reading 680 + 2 x 32 = 744, detail 960 + 2 x 32 = 1024', async (c) => {
    const box = container(await renderAt(c, 1032));
    expect(box.maxWidth).toBe(c.kind === 'reading' ? 744 : 1024);
    expect(box.paddingHorizontal).toBe(32);
  });

  test('Developer: the status strip and calibration panel keep to the detail width; the terminal is full width', async () => {
    const DEV: ScreenCase = { name: 'Developer', kind: 'detail', route: '../src/app/developer' };
    const at390 = testIDs(await renderAt(DEV, 390));
    expect(at390.size).toBeGreaterThan(0);
    for (const w of QA_WIDTHS) {
      // eslint-disable-next-line no-await-in-loop
      const tree = await renderAt(DEV, w);
      const L = layoutFor(w, HEIGHT[w]);
      // D.1 item 1: every testID it has at 390 is still there at this width.
      const ids = testIDs(tree);
      expect([w, [...at390].filter((id) => !ids.has(id))]).toEqual([w, []]);
      const strip = flat(tree.root.findAll((n) => n.props?.testID === 'dev-status')[0].props.style);
      // The strip's bar spans the window; its content is the detail column, centred.
      expect([w, w - 2 * strip.paddingHorizontal]).toEqual([w, L.contentWidth('detail')]);
      const cal = flat(tree.root.findAll((n) => n.props?.testID === 'dev-cal')[0].props.contentContainerStyle);
      expect([w, cal.paddingHorizontal]).toEqual([w, strip.paddingHorizontal]);
      // The terminal: no cap and no side padding beyond its own.
      const log = tree.root.findAll((n) => n.props?.testID === 'term-log')[0];
      expect(flat(log.props.style).maxWidth).toBeUndefined();
      expect(flat(log.props.contentContainerStyle).maxWidth).toBeUndefined();
    }
    // At 1032 the strip's content is exactly 960 wide (36 pt each side).
    const tree = await renderAt({ name: 'Developer', kind: 'detail', route: '../src/app/developer' }, 1032);
    expect(flat(tree.root.findAll((n) => n.props?.testID === 'dev-status')[0].props.style).paddingHorizontal).toBe(36);
  });

  test('the guard screens are capped too: WiFi and Diagnostics with no monitor connected', async () => {
    for (const route of ['../src/app/wifi', '../src/app/diagnostics']) {
      // eslint-disable-next-line no-await-in-loop
      await unmountAll();
      setWindow(1032, 1376);
      resetFixture();
      fixtureStore.setState({ connection: { phase: 'disconnected' }, transport: null });
      const S = require(route).default;
      // eslint-disable-next-line no-await-in-loop
      const tree = await render(<S />);
      // D.1 item 5: 680 + 2 x pad, with the pad never below today's 24 (so 744 at 1032, where the pad is 32).
      const gp = Math.max(24, layoutFor(1032, 1376).pad);
      expect(CONTENT_MAX.reading + 2 * gp).toBe(744);
      const capped = tree.root.findAll((n) => flat(n.props?.style).maxWidth === CONTENT_MAX.reading + 2 * gp
        && flat(n.props?.style).padding === gp);
      expect([route, capped.length > 0]).toEqual([route, true]);
    }
  });
});

describe('charts measure their card: the estimate is the layout\'s, at every width', () => {
  test('Rests: the volts chart is L.innerWidth(detail) x L.chart.trend, readout on top, interactive', async () => {
    for (const w of QA_WIDTHS) {
      // eslint-disable-next-line no-await-in-loop
      const tree = await renderAt(CASES[4], w);
      const L = layoutFor(w, HEIGHT[w]);
      const charts = tree.root.findAllByType(TrendChart);
      expect(charts).toHaveLength(1);
      const p = charts[0].props;
      expect([w, p.width, p.height, p.readout, p.interactive, p.axisFont, p.labelFont, p.dateTicks])
        .toEqual([w, L.innerWidth('detail'), L.chart.trend, 'top', true, L.chart.tickFont, L.chart.labelFont, 'auto']);
      // Interactive: the readout row is there before a touch, with the prompt.
      expect(tree.root.findAll((n) => n.props?.testID === 'rests-chart-selected').length).toBeGreaterThan(0);
    }
    const tree = await renderAt(CASES[4], 390);
    const prompt = tree.root.findAll((n) => n.props?.testID === 'rests-chart-selected')[0];
    expect(textOf(prompt.props.children)).toBe(CHART_TOUCH_PROMPT);
  });

  test('Rests: VoiceOver reads the plotted volts (trendSummary), never "whose it is" - the chart is one car\'s one series', async () => {
    const tree = await renderAt(CASES[4], 390);
    const data = tree.root.findByType(TrendChart).props.data as { t: number; v: number }[];
    const plot = tree.root.findAll((n) => n.props?.testID === 'rests-chart-plot' && n.props?.accessibilityLabel != null)[0];
    const want = trendSummary({ title: 'Resting voltage', unit: 'V', points: data, seriesName: 'The reading that counted' });
    expect(want).toMatch(/^Resting voltage, .*The reading that counted between \d+\.\d\d and \d+\.\d\d volts, latest \d+\.\d\d volts /);
    expect(plot.props.accessibilityLabel).toBe(want);
    expect(plot.props.accessibilityLabel).not.toMatch(/whose it is/);
    expect(plot.props.accessibilityHint).toBe(CHART_TOUCH_PROMPT);
  });

  test('Rests: the opened "How this works" body is capped at MEASURE at every width (D.1 item 5; MoreText)', async () => {
    for (const w of QA_WIDTHS) {
      // eslint-disable-next-line no-await-in-loop
      const tree = await renderAt(CASES[4], w);
      const toggle = tree.root.findAll((n) => n.props?.testID === 'rests-how-toggle' && n.props?.accessibilityState)[0];
      // eslint-disable-next-line no-await-in-loop
      await act(async () => { toggle.props.onPress(); });
      const body = tree.root.findAll((n) => typeof n.type === 'string' && n.type !== ('View' as any)
        && /^The monitor predicts the resting voltage/.test(textOf(n.props.children)))[0];
      expect(body).toBeDefined();
      let cap: number | undefined;
      for (let p = body.parent; p && cap == null; p = p.parent) {
        if (typeof p.type === 'string') cap = flat(p.props.style).maxWidth;
      }
      expect([w, cap]).toEqual([w, MEASURE]);
      expect(MEASURE).toBe(560);
    }
  });

  test('Rests: a touched point reads its volts to the millivolt and its own label, never a charge', async () => {
    const tree = await renderAt(CASES[4], 390);
    const data = tree.root.findByType(TrendChart).props.data as { v: number; detail?: string }[];
    expect(data.length).toBeGreaterThanOrEqual(3);
    for (const d of data) {
      expect(d.detail).toMatch(new RegExp(`^${d.v.toFixed(3).replace('.', '\\.')} V · `));
      expect(d.detail).not.toMatch(/%/);
    }
  });

  test('Rest: both curves are L.innerWidth(detail) x L.chart.restCurve, with the layout\'s tick font', async () => {
    for (const w of QA_WIDTHS) {
      // eslint-disable-next-line no-await-in-loop
      const tree = await renderAt(CASES[5], w);
      const L = layoutFor(w, HEIGHT[w]);
      const charts = tree.root.findAllByType(RestCurveChart);
      expect(charts).toHaveLength(2);
      for (const ch of charts) {
        expect([w, ch.props.width, ch.props.height, ch.props.axisFont])
          .toEqual([w, L.innerWidth('detail'), L.chart.restCurve, L.chart.tickFont]);
      }
    }
  });

  test('Diagnostics: both sparklines are L.innerWidth(reading) x L.chart.sparkline', async () => {
    for (const w of QA_WIDTHS) {
      // eslint-disable-next-line no-await-in-loop
      const tree = await renderAt(CASES[0], w);
      const L = layoutFor(w, HEIGHT[w]);
      const sparks = tree.root.findAllByType(Sparkline);
      expect(sparks).toHaveLength(2);
      for (const s of sparks) expect([w, s.props.width, s.props.height]).toEqual([w, L.innerWidth('reading'), L.chart.sparkline]);
    }
    // At 390 the width is the old `width - 64` and the height the old 44 (compact keeps today's geometry).
    const tree = await renderAt(CASES[0], 390);
    expect(tree.root.findAllByType(Sparkline).map((s) => [s.props.width, s.props.height])).toEqual([[326, 44], [326, 44]]);
  });
});

describe('a disclosure stays open across a breakpoint (no remount)', () => {
  test('Diagnostics: Research tools opened at 744 is still open at 1032', async () => {
    const tree = await renderAt(CASES[0], 744);
    await openVehicleDisclosures(tree);
    await settle();
    expect(tree.root.findAll((n) => n.props?.testID === 'setup-from').length).toBeGreaterThan(0);
    await act(async () => { setWindow(1032, 1376); });
    await settle();
    const box = container(tree);
    expect(box.maxWidth).toBe(744);
    expect(tree.root.findAll((n) => n.props?.testID === 'setup-from').length).toBeGreaterThan(0);
    const toggle = tree.root.findAll((n) => n.props?.testID === 'diagnostics-research-toggle' && n.props?.accessibilityState)[0];
    expect(toggle.props.accessibilityState.expanded).toBe(true);
  });

  test('Rests: "How this works" opened at 744 is still open at 1032', async () => {
    const tree = await renderAt(CASES[4], 744);
    const toggle = () => tree.root.findAll((n) => n.props?.testID === 'rests-how-toggle' && n.props?.accessibilityState)[0];
    expect(toggle()).toBeDefined();
    expect(toggle().props.accessibilityState.expanded).toBe(false);
    await act(async () => { toggle().props.onPress(); });
    await settle();
    expect(toggle().props.accessibilityState.expanded).toBe(true);
    await act(async () => { setWindow(1032, 1376); });
    await settle();
    expect(container(tree).maxWidth).toBe(1024);
    expect(toggle().props.accessibilityState.expanded).toBe(true);
    expect(textOf(tree.toJSON())).toContain('The monitor predicts the resting voltage 65 minutes after the car stops.');
  });
});
