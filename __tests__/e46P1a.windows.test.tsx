/**
 * E46 P1a (spec A.3.2, A.8.2, C.3 "P1a acceptance", D.1): the vehicle screen at the QA widths.
 *
 * - every vehicle testID the screen had before E46 still resolves at 390 and at 1032 (layout never drops content);
 * - at 1032 the hero is one row (`vehicle-hero-row`) and the rows below the charts are two columns (`vehicle-columns`),
 *   the State of charge chart is 920 x 280, the gauges 200, and Technical details' resistance chart 902 wide; at 910
 *   (expanded, but content 846 < 960) the hero is not a row and the gauges are 200; at 390 and 834 neither testID, and
 *   at 390 the charts are 326 x 180 and the gauges 150, in the compact order;
 * - a telemetry frame re-renders no chart: TrendChart renders 0 times across 5 frames after the first (HistoryCard is
 *   a React.memo fed only stable values; Jest runs no React Compiler, so this is React.memo alone);
 * - the hook order holds across a resize (the same element tree at every width, spec A.3.1).
 *
 * ⚠️ A RENDER IN JEST IS NOT THE SCREEN ON AN iPAD. There is no layout engine here: the charts render at their estimate
 * (L.innerWidth), which is exact for a single-column card. Overflow and clipping are spec D.2's simulator captures.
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
import { CONTENT_MAX, layoutFor, MEASURE } from '../src/ui/layout';
import * as Charts from '../src/ui/charts';
import { ResistanceChart } from '../src/ui/ResistanceChart';
import { FIX, fixtureStore, fixtureTelemetry, resetFixture, seedDatabase } from '../test-utils/storeFixture';
import { QA_WIDTHS, setWindow, WINDOWS } from '../test-utils/window';
import { openVehicleDisclosures } from '../test-utils/vehicleDisclosures';

const setParams = (p: Record<string, string>) => { require('expo-router').__params.current = p; };
const HEIGHT: Record<number, number> = { 390: 844, 744: 1133, 834: 1194, 910: 1376, 1032: 1376, 1376: 1032 };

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
async function render(el: React.ReactElement, { open = true } = {}): Promise<ReactTestRenderer> {
  await unmountAll();
  let tree: ReactTestRenderer | null = null;
  await act(async () => { tree = TestRenderer.create(el); });
  mounted.add(tree!);
  await settle();
  if (open) { await openVehicleDisclosures(tree!); await settle(); }
  expect(tree!.toJSON()).not.toBeNull();
  return tree!;
}

const ids = (tree: ReactTestRenderer) => new Set(tree.root.findAll((n) => typeof n.props?.testID === 'string').map((n) => n.props.testID as string));
const has = (tree: ReactTestRenderer, id: string) => tree.root.findAll((n) => n.props?.testID === id).length > 0;
const composite = (tree: ReactTestRenderer, id: string) => tree.root.findAll((n) => n.props?.testID === id && typeof n.type !== 'string')[0];
const flatStyle = (s: unknown) => (StyleSheet.flatten(s as any) ?? {}) as Record<string, any>;

/**
 * The testIDs the vehicle screen carried before E46 (at 4e6092a), on this fixture, fully opened. Each must still
 * resolve at every width. (vehicle-moved-board, the newer-rest line and gauge-health-words need other data - this
 * fixture has no health figure, so neither before nor after E46 does it print health words; e46VehicleHonesty renders
 * them at every width.)
 */
/** E52: removed on purpose with the Parked current row; must resolve at no width. */
const E52_GONE_IDS = ['vehicle-parked-toggle'];
/**
 * E56 (OPEN_WORK.md, Chris 2026-12-09: "Get rid of the wide range part"): this fixture's charge is past the Rough bar
 * (E40: its number with its range beside it), and a figure like that has no words under it now - they read "Well
 * charged (wide range)". So gauge-charge-words resolves at no width on this fixture; screens.smoke pins it, and its
 * words, under a charge figure that is not wide.
 */
const E56_WIDE_NO_WORDS_IDS = ['gauge-charge-words'];

const PRE_E46_IDS = [
  'gauge-charge', 'gauge-health',
  'vehicle-gauge-details-toggle', 'vehicle-gauge-details',
  'vehicle-history-card', 'vehicle-soc-history', 'vehicle-soh-history', 'vehicle-soc-chart', 'vehicle-soh-chart',
  'vehicle-soc-history-about-toggle', 'vehicle-soh-history-about-toggle',
  // E52 (OPEN_WORK.md, Chris 2026-12-05): 'vehicle-parked-toggle' went with the Parked current row (see E52_GONE_IDS).
  'vehicle-cranking-toggle', 'vehicle-technical-toggle', 'vehicle-technical',
  'vehicle-resting-toggle', 'vehicle-health-toggle', 'vehicle-resistance-history-toggle', 'vehicle-resistance-history-about-toggle',
  'vehicle-voltage-history-toggle', 'vehicle-voltage-history-about-toggle', 'vehicle-how-calculated-toggle',
  'vehicle-battery', 'vehicle-manage-toggle', 'recover-starts', 'recover-starts-note',
];

beforeAll(async () => {
  require('../src/app/vehicle/[id]');
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  resetFixture();
  await seedDatabase(DB);
  // Enough history for both charts and Technical details' resistance and voltage charts: three more starts with a
  // temperature, and the board's coulomb count logged for six hours (the seed of screens.smoke's history test).
  const nowS = Math.floor(Date.now() / 1000);
  const base = {
    uptimeMs: 1, vRest: 12.62, vMin: 9.9, iPeak: -560, iAtVmin: -560, durationMs: 900, rInt: 0.0049, ccaEst: 600,
    tempC: 18, sampleCount: 3500, flags: 0, bucketMs: 0.256, prePoints: 40, vMax: 14.1, iMax: 0, tVminMs: 0, tIpeakMs: 0,
    tRecoverMs: null, tCatchMs: 300,
  };
  await DB.insertCranks(FIX.deviceId, { id: FIX.batteryId, startEpoch: null }, [101, 102, 103].map((seq, i) => ({
    ...base, seq, epochS: nowS - (3 - i) * 86400, vMin: 9.9 - i * 0.05,
  })) as any);
  const rows: { epochS: number; volts: number; amps: number; tempC: number | null; soc: number | null }[] = [];
  for (let s = 0; s <= 6 * 3600; s += 600) rows.push({ epochS: nowS - 8 * 3600 + s, volts: 12.6 - s / 3600 * 0.01, amps: -0.05, tempC: 20, soc: 0.9 - s / 3600 * 0.002 });
  await DB.insertSamples(FIX.deviceId, rows as any);
}, 180_000);

let markSpy: jest.SpyInstance | null = null;
beforeEach(() => {
  resetFixture();
  setParams({ id: FIX.vehicleId });
  setWindow(WINDOWS.phone[0], WINDOWS.phone[1]);
  // As screens.smoke's history test: the marks of a board whose history is known (capture rev 1, a logged 8 h rest
  // before each start), so the health and resistance charts have points to draw.
  const th = require('../src/lib/tempHealth');
  markSpy = jest.spyOn(th, 'markCrankContext').mockImplementation(async (_d: any, cs: any) =>
    cs.map((c: any) => ({ ...c, dqKinds: [], restClass: 'rested', captureRev: 1 })));
});
afterEach(async () => {
  await unmountAll();
  markSpy?.mockRestore();
  jest.clearAllTimers();
  setWindow(WINDOWS.phone[0], WINDOWS.phone[1]);
});
afterAll(() => { jest.useRealTimers(); });

const V = () => require('../src/app/vehicle/[id]').default;

async function at(width: number, opts?: { open?: boolean }) {
  setWindow(width, HEIGHT[width] ?? 1376);
  const Screen = V();
  return render(<Screen />, opts);
}

describe('every pre-E46 vehicle testID resolves at 390 and 1032', () => {
  it.each([390, 1032])('%i pt', async (w) => {
    const tree = await at(w);
    const shown = ids(tree);
    const missing = PRE_E46_IDS.filter((id) => !shown.has(id));
    expect(missing).toEqual([]);
    expect(E52_GONE_IDS.filter((id) => shown.has(id))).toEqual([]);
    expect(E56_WIDE_NO_WORDS_IDS.filter((id) => shown.has(id))).toEqual([]);
  });
});

describe('the grid (spec A.3.2)', () => {
  it('1032: the hero is one row, the rows are two columns, the charts 920 x 280, the gauges 200, Technical charts 902', async () => {
    const L = layoutFor(1032, 1376);
    expect([L.heroRow, L.twoColumn, L.gauge.size]).toEqual([true, true, 200]);
    const tree = await at(1032);
    expect(has(tree, 'vehicle-hero-row')).toBe(true);
    expect(has(tree, 'vehicle-columns')).toBe(true);
    const soc = composite(tree, 'vehicle-soc-chart');
    expect([soc.props.width, soc.props.height]).toEqual([920, 280]);
    const soh = composite(tree, 'vehicle-soh-chart');
    expect([soh.props.width, soh.props.height]).toEqual([920, 280]);
    expect(composite(tree, 'gauge-charge').props.size).toBe(200);
    expect(composite(tree, 'gauge-health').props.size).toBe(200);
    const res = tree.root.findAllByType(ResistanceChart);
    expect(res.length).toBe(1);
    expect(res[0].props.width).toBe(902);
    // The content column is the dashboard's: 1120 + 2 x 32 at most, centred.
    const scroll = tree.root.findAll((n) => n.props?.contentContainerStyle != null)[0];
    expect(flatStyle(scroll.props.contentContainerStyle)).toMatchObject({ maxWidth: CONTENT_MAX.dashboard + 2 * L.pad, alignSelf: 'center', paddingHorizontal: L.pad });
  });

  it('910: expanded, but the content (846) is under 960 - the hero is not a row; the gauges are 200', async () => {
    expect(layoutFor(910, 1376).heroRow).toBe(false);
    const tree = await at(910);
    expect(has(tree, 'vehicle-hero-row')).toBe(false);
    expect(has(tree, 'vehicle-columns')).toBe(true);
    expect(composite(tree, 'gauge-charge').props.size).toBe(200);
  });

  it.each([390, 834])('%i: neither the hero row nor the columns', async (w) => {
    const tree = await at(w);
    expect(has(tree, 'vehicle-hero-row')).toBe(false);
    expect(has(tree, 'vehicle-columns')).toBe(false);
  });

  it('390: charts 326 x 180, gauges 150, and the compact order', async () => {
    fixtureStore.setState({ telemetry: fixtureTelemetry() });
    const tree = await at(390);
    const soc = composite(tree, 'vehicle-soc-chart');
    expect([soc.props.width, soc.props.height]).toEqual([326, 180]);
    const soh = composite(tree, 'vehicle-soh-chart');
    expect([soh.props.width, soh.props.height]).toEqual([326, 180]);
    expect(composite(tree, 'gauge-charge').props.size).toBe(150);
    expect(composite(tree, 'gauge-health').props.size).toBe(150);
    // Technical details' charts keep today's width at 390 (width - 64 - its inset).
    expect(tree.root.findAllByType(ResistanceChart)[0].props.width).toBe(326 - 18);
    // hero -> (notices) -> charts -> live -> rows -> Battery and monitor -> actions -> Manage, in tree order.
    const order = tree.root.findAll((n) => typeof n.props?.testID === 'string' && typeof n.type === 'string')
      .map((n) => n.props.testID as string);
    const pos = (id: string) => order.indexOf(id);
    const seq = ['vehicle-hero', 'vehicle-history-card', 'vehicle-live', 'vehicle-cranking-toggle',
      'vehicle-technical-toggle', 'vehicle-battery', 'vehicle-live-actions', 'vehicle-manage-toggle'];
    for (const id of seq) expect(pos(id)).toBeGreaterThanOrEqual(0);
    for (let i = 1; i < seq.length; i++) expect(pos(seq[i - 1])).toBeLessThan(pos(seq[i]));
  });

  it('1032: live full width, then the columns (left the rows, right Battery and monitor and the actions), then Technical details, then Manage', async () => {
    const tree = await at(1032);
    const columns = tree.root.findAll((n) => n.props?.testID === 'vehicle-columns' && typeof n.type === 'string')[0];
    const [left, right] = columns.children as any[];
    const inside = (node: any, id: string) => node.findAll((n: any) => n.props?.testID === id).length > 0;
    for (const id of ['vehicle-cranking-toggle']) expect(inside(left, id)).toBe(true);
    expect(inside(columns, 'vehicle-parked-toggle')).toBe(false);   // E52: no Parked current row
    for (const id of ['vehicle-battery', 'vehicle-live-actions']) expect(inside(right, id)).toBe(true);
    expect(inside(columns, 'vehicle-technical-toggle')).toBe(false);
    expect(inside(columns, 'vehicle-manage-toggle')).toBe(false);
    expect(inside(columns, 'vehicle-live')).toBe(false);
    const order = tree.root.findAll((n) => typeof n.props?.testID === 'string' && typeof n.type === 'string').map((n) => n.props.testID as string);
    expect(order.indexOf('vehicle-live')).toBeLessThan(order.indexOf('vehicle-columns'));
    expect(order.indexOf('vehicle-columns')).toBeLessThan(order.indexOf('vehicle-technical-toggle'));
    expect(order.indexOf('vehicle-technical-toggle')).toBeLessThan(order.indexOf('vehicle-manage-toggle'));
  });

  it.each(QA_WIDTHS)('%i: renders, with the pre-E46 testIDs and the chart at the layout estimate', async (w) => {
    const L = layoutFor(w, HEIGHT[w]);
    const tree = await at(w);
    const shown = ids(tree);
    expect(PRE_E46_IDS.filter((id) => !shown.has(id))).toEqual([]);
    expect(E52_GONE_IDS.filter((id) => shown.has(id))).toEqual([]);
    expect(E56_WIDE_NO_WORDS_IDS.filter((id) => shown.has(id))).toEqual([]);
    const soc = composite(tree, 'vehicle-soc-chart');
    expect([soc.props.width, soc.props.height]).toEqual([L.innerWidth('dashboard'), L.chart.trend]);
    expect(composite(tree, 'gauge-charge').props.size).toBe(L.gauge.size);
    expect(has(tree, 'vehicle-hero-row')).toBe(L.heroRow);
  });
});

describe('prose is held to MEASURE (spec A.3.1, A.8.2, D.1 item 5)', () => {
  it.each([...QA_WIDTHS, 910])('%i: each "How sure is this?" group, Why this status and the MoreText bodies are at most 560 wide', async (w) => {
    const tree = await at(w);
    const details = tree.root.findAll((n) => n.props?.testID === 'vehicle-gauge-details' && typeof n.type === 'string')[0];
    expect(details).toBeDefined();
    for (const id of ['vehicle-gauge-details-charge', 'vehicle-gauge-details-health', 'vehicle-status-why']) {
      const g = details.findAll((n) => n.props?.testID === id && typeof n.type === 'string')[0];
      expect(g).toBeDefined();
      expect(flatStyle(g.props.style).maxWidth).toBeLessThanOrEqual(MEASURE);
    }
    // Every View in "How sure is this?" that holds prose sits inside one of those, or is itself capped.
    const capped = (n: any): boolean => {
      for (let p = n; p && p !== details; p = p.parent) {
        if (typeof p.type === 'string' && flatStyle(p.props?.style).maxWidth != null && flatStyle(p.props.style).maxWidth <= MEASURE) return true;
      }
      return false;
    };
    const texts = details.findAll((n) => (n.type as unknown) === 'Text' && n.children.some((c: unknown) => typeof c === 'string' && c.length > 40));
    expect(texts.length).toBeGreaterThan(0);
    for (const tx of texts) expect(capped(tx)).toBe(true);
  });
});

describe('"How sure is this?" sits in the status column at L.heroRow (spec A.8.2 expanded wireframe, A.3.2 hero budget)', () => {
  const statusColumnHasToggle = (tree: ReactTestRenderer) => {
    const status = tree.root.findAll((n) => n.props?.testID === 'vehicle-status' && typeof n.type !== 'string')[0];
    // The status column is the View holding the status line and the connection row.
    let col: any = status.parent;
    while (col && !col.findAll((n: any) => n.props?.testID === 'vehicle-connection').length) col = col.parent;
    return col.findAll((n: any) => n.props?.testID === 'vehicle-gauge-details-toggle').length > 0;
  };
  it.each([1032, 1376])('%i: the toggle is the last line of the status column, beside the dials', async (w) => {
    const tree = await at(w, { open: false });
    expect(has(tree, 'vehicle-hero-row')).toBe(true);
    const row = tree.root.findAll((n) => n.props?.testID === 'vehicle-hero-row' && typeof n.type === 'string')[0];
    expect(row.findAll((n) => n.props?.testID === 'vehicle-gauge-details-toggle').length).toBeGreaterThan(0);
    expect(statusColumnHasToggle(tree)).toBe(true);
  });
  it.each([390, 834, 910])('%i: below the dials, as before', async (w) => {
    const tree = await at(w, { open: false });
    expect(statusColumnHasToggle(tree)).toBe(false);
    const order = tree.root.findAll((n) => typeof n.props?.testID === 'string').map((n) => n.props.testID as string);
    expect(order.indexOf('gauge-health')).toBeLessThan(order.indexOf('vehicle-gauge-details-toggle'));
  });
});

describe('Battery and monitor', () => {
  it.each([390, 1032])('%i: "Edit" is at least 44 pt wide; the rating reads in amps; Brand before Group size', async (w) => {
    fixtureStore.setState({
      fleet: (fixtureStore.getState().fleet as any[]).map((f) => ({ ...f, battery: { ...f.battery, brand: 'Interstate', group_size: '94R' } })),
    });
    const tree = await at(w, { open: false });
    const edit = tree.root.findAll((n) => n.props?.accessibilityLabel === 'Edit the battery' && typeof n.props?.onPress === 'function')[0];
    const style = typeof edit.props.style === 'function' ? edit.props.style({ pressed: false }) : edit.props.style;
    expect(flatStyle(style).minWidth).toBeGreaterThanOrEqual(44);
    const card = tree.root.findAll((n) => n.props?.testID === 'vehicle-battery' && typeof n.type === 'string')[0];
    const text = card.findAll((n) => (n.type as unknown) === 'Text').map((n) => n.children.filter((c: unknown) => typeof c === 'string').join('')).join(' | ');
    expect(text).toMatch(/Rated cold cranking amps \| \d+ A\b/);
    expect(text).not.toMatch(/\d+ CCA/);
    expect(text.indexOf('Brand')).toBeLessThan(text.indexOf('Group size'));
    expect(text.indexOf('Brand')).toBeGreaterThan(text.indexOf('Capacity'));
  });
});

describe('render isolation (spec A.8.2 "HistoryCard is React.memo")', () => {
  it('TrendChart renders 0 times across 5 telemetry frames after the first', async () => {
    const spy = jest.spyOn(Charts, 'TrendChart');
    try {
      const tree = await at(390, { open: false });
      expect(has(tree, 'vehicle-soc-chart')).toBe(true);
      expect(has(tree, 'vehicle-soh-chart')).toBe(true);
      const first = spy.mock.calls.length;
      expect(first).toBeGreaterThan(0);
      const t0 = Date.now();
      for (let i = 1; i <= 5; i++) {
        // eslint-disable-next-line no-await-in-loop
        await act(async () => { fixtureStore.setState({ telemetry: fixtureTelemetry({ volts: 12.6 + i / 100, amps: -0.09 - i / 1000, receivedAt: t0 + i * 500 }) }); });
      }
      await settle();
      // The frames did reach the screen (the live tile moved) ...
      const volts = tree.root.findAll((n) => n.props?.label === 'Voltage' && typeof n.props?.value === 'string')[0];
      expect(volts.props.value).toBe('12.65');
      // ... and no chart drew again.
      expect(spy.mock.calls.length).toBe(first);
    } finally {
      spy.mockRestore();
    }
  });

  it('744: the 60-s trace buffers the frames in its own component and prints the span it covers', async () => {
    const t0 = Date.now();
    fixtureStore.setState({ telemetry: fixtureTelemetry({ volts: 12.6, receivedAt: t0 }) });
    const tree = await at(744, { open: false });
    for (let i = 1; i <= 4; i++) {
      // eslint-disable-next-line no-await-in-loop
      await act(async () => { fixtureStore.setState({ telemetry: fixtureTelemetry({ volts: 12.6 + (i % 2) / 100, receivedAt: t0 + i * 500 }) }); });
    }
    await settle();
    const caption = tree.root.findAll((n) => n.props?.testID === 'vehicle-live-trace-caption' && typeof n.type === 'string')[0];
    // 2 s of frames between 12.60 and 12.61 V: a 10 mV wobble says it is one.
    expect(caption.props.children).toBe('last 2 s of voltage · 12.60–12.61 V');
  });

  it('390: no trace is drawn; the frames received there are in it when the window grows (spec A.3.1)', async () => {
    const t0 = Date.now();
    fixtureStore.setState({ telemetry: fixtureTelemetry({ volts: 12.6, receivedAt: t0 }) });
    const tree = await at(390, { open: false });
    await act(async () => { fixtureStore.setState({ telemetry: fixtureTelemetry({ volts: 12.62, receivedAt: t0 + 1000 }) }); });
    await settle();
    expect(has(tree, 'vehicle-live')).toBe(true);
    expect(has(tree, 'vehicle-live-trace')).toBe(false);
    await act(async () => { setWindow(1032, 1376); });
    await settle();
    const caption = tree.root.findAll((n) => n.props?.testID === 'vehicle-live-trace-caption' && typeof n.type === 'string')[0];
    expect(caption.props.children).toBe('last 1 s of voltage · 12.60–12.62 V');
  });
});

describe('vehicle/[id].tsx gains only the three hooks of spec A.8.2', () => {
  it('LiveCard calls no state or effect hook (the trace buffer lives in LiveTrace)', () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '../src/app/vehicle/[id].tsx'), 'utf8') as string;
    const liveCard = src.slice(src.indexOf('function LiveCard('), src.indexOf('export function CrankCard('));
    expect(liveCard.length).toBeGreaterThan(0);
    expect(liveCard).not.toMatch(/\buse(State|Effect|Ref|Memo|Callback|Reducer|LayoutEffect)\(/);
  });
});

describe('crossing a breakpoint keeps the hooks and the open disclosures (spec A.3.1)', () => {
  it('899 -> 1032 -> 390 on one mounted screen: no hook-order error, "How sure is this?" stays open', async () => {
    setWindow(899, 1376);
    const Screen = V();
    const tree = await render(<Screen />, { open: false });
    const toggle = tree.root.findAll((n) => n.props?.testID === 'vehicle-gauge-details-toggle' && typeof n.props?.onPress === 'function' && n.props?.accessibilityState != null)[0];
    await act(async () => { toggle.props.onPress(); });
    expect(has(tree, 'vehicle-gauge-details')).toBe(true);
    for (const [w, h] of [[1032, 1376], [390, 844]] as const) {
      // eslint-disable-next-line no-await-in-loop
      await act(async () => { setWindow(w, h); });
      // eslint-disable-next-line no-await-in-loop
      await settle();
      expect(has(tree, 'vehicle-gauge-details')).toBe(true);
      expect(has(tree, 'vehicle-hero-row')).toBe(layoutFor(w, h).heroRow);
    }
  });
});
