/**
 * E46 P2 at the five QA widths (spec D.1, C.4 acceptance): Engine start, Engine starts, Drives and Drive at
 * 390 / 744 / 834 / 1032 / 1376.
 *   1. each renders, and every testID it has at 390 is present at every width (layout never drops content);
 *   2. the size-class testIDs only where they belong: crank-columns, history-table, trips-columns, trip-top-row;
 *   3. chart and map sizes from layoutFor: the start graph, the resistance chart, the drive's current trace (its
 *      container's estimate, never 340) and the map (L.map.drive);
 *   4. Drives: cards row-major in date order, two per row only at expanded; pull-to-refresh reaches the cloud first;
 *   5. Drive: the E37 order at 390; no trip-top-row and no empty map box without a route (E48's refused route lands
 *      as exactly that: a drive with no fixes);
 *   6. a disclosure opened at one width is still open after the window crosses a breakpoint.
 */
import React from 'react';
import { RefreshControl, StyleSheet } from 'react-native';
import TestRenderer, { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';

jest.setTimeout(120_000);

jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));
jest.mock('../src/state/store', () => require('../test-utils/storeFixture').storeModule);
jest.mock('../src/lib/supabase', () => ({ supabase: () => null, isCloudConfigured: () => false, signOutCloud: async () => {} }));
jest.mock('../src/lib/sync', () => ({
  fetchCloudWaveform: jest.fn(async () => null),
  syncToCloud: jest.fn(async () => ({ skipped: 'not configured' })),
  isTransportFailure: () => false,
}));
jest.mock('expo-router', () => {
  const R = require('react');
  const params: { current: Record<string, string> } = { current: {} };
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
  const nav = { setOptions: jest.fn() };
  return {
    __params: params, __nav: nav,
    useLocalSearchParams: () => params.current,
    useRouter: () => router,
    useNavigation: () => nav,
    useFocusEffect: (cb: () => void | (() => void)) => R.useEffect(cb, [cb]),
  };
});
jest.mock('expo-device', () => ({ isDevice: false }));
jest.mock('react-native-ble-plx', () => ({ BleManager: jest.fn() }));
jest.mock('expo-location', () => ({
  getForegroundPermissionsAsync: async () => ({ status: 'granted', canAskAgain: true }),
  getBackgroundPermissionsAsync: async () => ({ status: 'granted' }),
  requestForegroundPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
  requestBackgroundPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
  hasServicesEnabledAsync: async () => true,
}));
jest.mock('react-native-maps', () => {
  const R = require('react');
  return {
    __esModule: true,
    default: ({ children }: any) => R.createElement('MapView', null, children),
    Polyline: (p: any) => R.createElement('Polyline', { coordinates: p.coordinates, strokeColor: p.strokeColor }),
    Marker: (p: any) => R.createElement('Marker', { title: p.title }),
    PROVIDER_DEFAULT: null,
  };
});
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

import * as DB from '../src/db';
import { FIX, FIXTURE_CRANKS, fixtureStore, resetFixture, seedDatabase } from '../test-utils/storeFixture';
import { openVehicleDisclosures, vehicleToggle } from '../test-utils/vehicleDisclosures';
import { QA_WIDTHS, setWindow, withWindow } from '../test-utils/window';
import { layoutFor } from '../src/ui/layout';
import { CrankWaveformChart } from '../src/ui/charts';
import { ResistanceChart } from '../src/ui/ResistanceChart';
import { RouteMap } from '../src/ui/RouteMap';
import { Pill } from '../src/ui/components';

const NOW = Math.floor(Date.now() / 1000);
const HEIGHT: Record<number, number> = { 390: 844, 744: 1133, 834: 1194, 1032: 1376, 1376: 1032 };
const working = (base: number, s: number) => base + (Math.floor(s / 600) % 2) * 0.0625;

/** Two drives on one day (05:00 and 10:00 three days ago) and one the day after: pairs and day headers. */
const day3 = (() => { const d = new Date((NOW - 3 * 86400) * 1000); d.setHours(10, 0, 0, 0); return Math.floor(d.getTime() / 1000); })();
const tRoute = day3;                 // the drive with a route
const tNoRoute = day3 - 5 * 3600;    // the same day, before any fix (so no pin either): E48's refused route lands as this
const tNext = day3 + 26 * 3600;      // the next day
const FIXES = Array.from({ length: 60 }, (_, i) => ({ epochS: tRoute + 20 * i, lat: 32.9 + i * 0.0004, lng: -96.7 + i * 0.0002 }));

function textOf(node: any): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf(node.children ?? null);
}
const flat = (r: ReactTestRenderer) => textOf(r.toJSON()).replace(/\s+/g, ' ');
async function settle() {
  for (let i = 0; i < 12; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise((r) => setImmediate(r)); });
  }
}
let tree: ReactTestRenderer | null = null;
async function mount(route: string, params: Record<string, string>): Promise<ReactTestRenderer> {
  if (tree) { const r = tree; tree = null; await act(async () => { r.unmount(); }); }
  require('expo-router').__params.current = params;
  const S = require(route).default;
  await act(async () => { tree = TestRenderer.create(<S />); });
  await settle();
  return tree!;
}
/** Host elements carrying a testID (each testID once, however many composites pass it down). */
const hostIDs = (r: ReactTestRenderer) => new Set(r.root.findAll((n) => typeof n.type === 'string' && typeof n.props?.testID === 'string')
  .map((n) => n.props.testID as string));
const hosts = (r: ReactTestRenderer, id: string) => r.root.findAll((n) => typeof n.type === 'string' && n.props?.testID === id);
/** testIDs that exist only at some sizes, by design. */
const SIZE_ONLY = new Set(['crank-columns', 'crank-sections', 'history-table', 'history-list', 'trips-columns', 'trip-top-row', 'trip-columns', 'trip-details']);

const CRANK = '../src/app/crank/[id]';
const HISTORY = '../src/app/history/[id]';
const TRIPS = '../src/app/(tabs)/trips';
const TRIP = '../src/app/trip/[id]';

beforeAll(async () => {
  for (const m of [CRANK, HISTORY, TRIPS, TRIP]) require(m);
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  resetFixture();
  await seedDatabase(DB);
  // Starts for the resistance chart (screensSecondary's shape), and a stored trace for #2, so its row has a verdict.
  // No bucketMs / prePoints: the stored trace keeps its own times (DB.getWaveform re-times a bucketed one).
  await DB.insertCranks(FIX.deviceId, { id: FIX.batteryId, startEpoch: null },
    [80, 81, 82, 83, 84, 85].map((seq, i) => ({ ...FIXTURE_CRANKS[1], seq, epochS: NOW - (12 - i) * 86400, tempC: 26 + i, bucketMs: null, prePoints: null })) as any);
  await DB.saveWaveform(FIX.deviceId, 85, [
    { tMs: -10, volts: 12.6, amps: -1 }, { tMs: 12, volts: 9.9, amps: -540 }, { tMs: 100, volts: 10.4, amps: -400 },
    { tMs: 400, volts: 10.5, amps: -300 }, { tMs: 900, volts: 13.9, amps: 20 },
  ]);
  const rows: { epochS: number; volts: number; amps: number; tempC: number | null; soc: number | null }[] = [];
  const drive = (from: number, mins: number) => {
    for (let s = 0; s <= mins * 60; s += 10) rows.push({ epochS: from + s, volts: 14.1, amps: s >= 300 && s < 360 ? -5 : 18, tempC: working(25, s), soc: null });
    for (let s = 60; s <= 60 * 60; s += 60) rows.push({ epochS: from + mins * 60 + s, volts: 12.62, amps: -0.2, tempC: working(25, s), soc: null });
  };
  drive(tRoute, 20);
  drive(tNoRoute, 20);
  drive(tNext, 15);
  await DB.insertSamples(FIX.deviceId, rows as any);
  for (const f of FIXES) await DB.recordLocation(FIX.deviceId, f);
}, 180_000);

beforeEach(() => { resetFixture(); });
afterEach(async () => {
  if (tree) { const r = tree; tree = null; await act(async () => { r.unmount(); }); }
  jest.clearAllTimers();
});
afterAll(() => { jest.useRealTimers(); });

/* ------------------------------------------------------------------ every screen at every width */

describe.each([
  ['Engine start', CRANK, () => ({ id: `${FIX.deviceId}:2` })],
  ['Engine starts', HISTORY, () => ({ id: FIX.vehicleId })],
  ['Drives', TRIPS, () => ({})],
  ['Drive with a route', TRIP, () => ({ id: encodeURIComponent(`${FIX.deviceId}:${tRoute}`) })],
  ['Drive without a route', TRIP, () => ({ id: encodeURIComponent(`${FIX.deviceId}:${tNoRoute}`) })],
])('%s', (_name, route, params) => {
  it('renders at every QA width, opened, with every testID it has at 390', async () => {
    const at390 = await mount(route, params());
    await openVehicleDisclosures(at390);
    await settle();
    const base = [...hostIDs(at390)].filter((id) => !SIZE_ONLY.has(id));
    expect(base.length).toBeGreaterThan(3);
    for (const w of QA_WIDTHS) {
      // eslint-disable-next-line no-await-in-loop
      await withWindow(w, HEIGHT[w], async () => {
        const r = await mount(route, params());
        await openVehicleDisclosures(r);
        await settle();
        const ids = hostIDs(r);
        expect([w, base.filter((id) => !ids.has(id))]).toEqual([w, []]);
      });
    }
  });
});

describe('the size-class layouts', () => {
  it('Engine start: two columns only at expanded; the graph at the detail width and L.chart.crank*', async () => {
    for (const w of QA_WIDTHS) {
      // eslint-disable-next-line no-await-in-loop
      await withWindow(w, HEIGHT[w], async () => {
        const L = layoutFor(w, HEIGHT[w]);
        const r = await mount(CRANK, { id: `${FIX.deviceId}:2` });
        expect([w, hosts(r, 'crank-columns').length]).toEqual([w, L.twoColumn ? 1 : 0]);
        const p = r.root.findAllByType(CrankWaveformChart)[0].props;
        expect([w, p.width, p.panelHeights]).toEqual([w, L.innerWidth('detail'),
          { voltage: L.chart.crankVoltage, current: L.chart.crankCurrent, gap: L.chart.crankGap }]);
        expect(p.axisFont).toBe(L.chart.tickFont);
      });
    }
  });

  it('Engine starts: one column at every width, a table at expanded; the chart measured at the detail width', async () => {
    for (const w of QA_WIDTHS) {
      // eslint-disable-next-line no-await-in-loop
      await withWindow(w, HEIGHT[w], async () => {
        const L = layoutFor(w, HEIGHT[w]);
        const r = await mount(HISTORY, { id: FIX.vehicleId });
        const { FlatList } = require('react-native');
        const list = r.root.findByType(FlatList);
        expect([w, list.props.testID, list.props.numColumns ?? 1]).toEqual([w, L.sizeClass === 'expanded' ? 'history-table' : 'history-list', 1]);
        const chart = r.root.findAllByType(ResistanceChart)[0];
        expect(chart).toBeDefined();
        expect([w, chart.props.width, chart.props.height]).toEqual([w, L.innerWidth('detail'), L.chart.resistance]);
        expect(chart.props.interactive).toBe(true);
        expect(chart.props.readout).toBe('top');
        // The not-plotted line is at Glance (closed screen), in plain words.
        expect(flat(r)).toMatch(/\d+ starts? (isn't|aren't) on the chart because (it|they) couldn't be measured cleanly\. Open one to see why\./);
        expect(flat(r)).toContain('Lower is better. Cold weather and long rests raise it too; wear shows as a rise that lasts for months.');
        expect(flat(r)).toContain(`${FIX.vehicleName} · `);
      });
    }
  });

  it('Engine starts: a row leads with its verdict pill (the stored trace of #85 reads Normal)', async () => {
    const r = await mount(HISTORY, { id: FIX.vehicleId });
    const { FlatList } = require('react-native');
    const list = r.root.findByType(FlatList);
    const item = (list.props.data as any[]).find((c) => c.seq === 85);
    let row!: ReactTestRenderer;
    act(() => { row = TestRenderer.create(list.props.renderItem({ item, index: 0 })); });
    const pills = row.root.findAllByType(Pill).map((p) => p.props.label);
    expect(pills[0]).toBe('Normal');
    act(() => { row.unmount(); });
    expect(require('expo-router').__nav.setOptions).toHaveBeenCalledWith({ title: 'Engine starts' });
  });

  it('Drives: two per row, row-major, only at expanded; the cards in date order; day headers', async () => {
    for (const w of QA_WIDTHS) {
      // eslint-disable-next-line no-await-in-loop
      await withWindow(w, HEIGHT[w], async () => {
        const L = layoutFor(w, HEIGHT[w]);
        const r = await mount(TRIPS, {});
        const rows = hosts(r, 'trips-columns');
        expect([w, rows.length > 0]).toEqual([w, L.listColumns === 2]);
        const cards = r.root.findAll((n) => typeof n.type !== 'string' && n.props?.trip != null && typeof n.props?.onOpen === 'function'
          && n.props?.detailsOpen != null);
        const starts = cards.map((c) => c.props.trip.startedAt as number);
        expect(starts.length).toBeGreaterThanOrEqual(3);
        expect(starts).toEqual([...starts].sort((a, b) => b - a));
        if (L.listColumns === 2) {
          // Row-major: reading the rows left to right, top to bottom, is the date order; at most two per row.
          const inRows = rows.map((row) => row.findAll((n) => typeof n.type !== 'string' && n.props?.trip != null && n.props?.detailsOpen != null)
            .map((c) => c.props.trip.startedAt as number));
          for (const x of inRows) expect(x.length).toBeLessThanOrEqual(2);
          expect(inRows.flat()).toEqual(starts);
          expect(inRows.some((x) => x.length === 2)).toBe(true);
        }
        expect(hosts(r, 'trips-day-header').length).toBeGreaterThanOrEqual(2);
      });
    }
  });

  it('Drives: pull-to-refresh reaches the cloud before the local re-read', async () => {
    const order: string[] = [];
    fixtureStore.setState({ pushToCloud: jest.fn(async () => { order.push('push'); }) });
    const r = await mount(TRIPS, {});
    const tripsData = require('../src/lib/tripsData');
    const spy = jest.spyOn(tripsData, 'boardTrips');
    const real = spy.getMockImplementation();
    spy.mockImplementation(async (...a: unknown[]) => { order.push('load'); return (real ?? jest.requireActual('../src/lib/tripsData').boardTrips)(...a); });
    try {
      const rc = r.root.findAllByType(RefreshControl)[0];
      await act(async () => { await rc.props.onRefresh(); });
      await settle();
      expect(order[0]).toBe('push');
      expect(order).toContain('load');
      expect(order.indexOf('load')).toBeGreaterThan(order.indexOf('push'));
    } finally { spy.mockRestore(); }
  });

  it('Drives: a first load that fails says so, with Try again; the retry loads the list', async () => {
    const tripsData = require('../src/lib/tripsData');
    const spy = jest.spyOn(tripsData, 'boardTrips').mockRejectedValueOnce(new Error('E46 P2 test: no log'));
    try {
      const r = await mount(TRIPS, {});
      expect(flat(r)).toContain("Couldn't load drives.");
      expect(flat(r)).not.toContain('No drives yet');
      const retry = r.root.findAll((n) => n.props?.label === 'Try again' && typeof n.props?.onPress === 'function')[0];
      await act(async () => { retry.props.onPress(); });
      await settle();
      expect(flat(r)).not.toContain("Couldn't load drives.");
      expect(hosts(r, 'trips-day-header').length).toBeGreaterThan(0);
    } finally { spy.mockRestore(); }
  });

  it('Drives: an open Details stays open when the window crosses 900 (the grid regroups; the state does not reset)', async () => {
    await withWindow(1032, 1376, async () => {
      const r = await mount(TRIPS, {});
      const first = r.root.findAll((n) => n.props?.testID === 'trips-drive-details-toggle' && typeof n.props?.onPress === 'function' && n.props?.accessibilityState != null)[0];
      await act(async () => { first.props.onPress(); });
      await settle();
      expect(hosts(r, 'trips-drive-details')).toHaveLength(1);
      await act(async () => { setWindow(834, 1194); });
      await settle();
      expect(hosts(r, 'trips-columns')).toHaveLength(0);
      expect(hosts(r, 'trips-drive-details')).toHaveLength(1);
    });
  });

  it('Drive: summary beside the map only at expanded with a route; the map at L.map.drive; the trace at its estimate', async () => {
    for (const w of QA_WIDTHS) {
      // eslint-disable-next-line no-await-in-loop
      await withWindow(w, HEIGHT[w], async () => {
        const L = layoutFor(w, HEIGHT[w]);
        const r = await mount(TRIP, { id: encodeURIComponent(`${FIX.deviceId}:${tRoute}`) });
        expect([w, hosts(r, 'trip-top-row').length]).toEqual([w, L.twoColumn ? 1 : 0]);
        if (L.twoColumn) {
          const top = hosts(r, 'trip-top-row')[0];
          expect(top.findAll((n) => typeof n.type === 'string' && n.props?.testID === 'trip-summary')).toHaveLength(1);
          expect(top.findAll((n) => typeof n.type === 'string' && n.props?.testID === 'trip-map')).toHaveLength(1);
        }
        const map = r.root.findAllByType(RouteMap)[0];
        expect([w, map.props.height]).toEqual([w, L.map.drive]);
        expect(map.findAll((n) => typeof n.type === 'string' && StyleSheet.flatten(n.props.style)?.height === L.map.drive).length).toBeGreaterThan(0);
        // The current trace: open it, then its width is the container's estimate (not the old 340 viewBox) and its
        // height L.chart.driveTrace; at expanded it sits full width below the two detail columns.
        await act(async () => { vehicleToggle(r, 'trip-current-toggle').props.onPress(); });
        await settle();
        const trace = r.root.findAll((n) => typeof n.type !== 'string' && n.props?.tickFont != null && n.props?.points != null && n.props?.t0 != null)[0];
        const insetW = 4 + 12 + 2;
        expect([w, trace.props.width, trace.props.height]).toEqual([w, L.innerWidth('detail', 1, insetW), L.chart.driveTrace]);
        expect(trace.props.width).not.toBe(340);
        if (L.twoColumn) {
          const cols = hosts(r, 'trip-columns')[0];
          expect(cols).toBeDefined();
          expect(cols.findAll((n) => typeof n.type === 'string' && n.props?.testID === 'trip-current')).toHaveLength(0);
          expect(hosts(r, 'trip-current')).toHaveLength(1);
        }
      });
    }
  });

  it('Drive without a route: no trip-top-row at any width, no map box, the summary full width and the caption after it', async () => {
    for (const w of QA_WIDTHS) {
      // eslint-disable-next-line no-await-in-loop
      await withWindow(w, HEIGHT[w], async () => {
        const r = await mount(TRIP, { id: encodeURIComponent(`${FIX.deviceId}:${tNoRoute}`) });
        expect([w, hosts(r, 'trip-top-row').length]).toEqual([w, 0]);
        expect(r.root.findAll((n) => (n.type as unknown) === 'MapView')).toHaveLength(0);
        const text = flat(r);
        expect(text).toContain('No location was recorded for this drive');
        expect(text.indexOf('No location was recorded for this drive')).toBeGreaterThan(text.indexOf(FIX.vehicleName));
      });
    }
  });

  it('Drive at 390: the E37 order - summary, map, then the closed details', async () => {
    const r = await mount(TRIP, { id: encodeURIComponent(`${FIX.deviceId}:${tRoute}`) });
    const order = r.root.findAll((n) => typeof n.type === 'string'
      && ['trip-summary', 'trip-map', 'trip-charge-toggle', 'trip-route-toggle', 'trip-current-toggle'].includes(n.props?.testID))
      .map((n) => n.props.testID);
    expect(order.filter((x, i) => order.indexOf(x) === i)).toEqual(['trip-summary', 'trip-map', 'trip-charge-toggle', 'trip-route-toggle', 'trip-current-toggle']);
    for (const id of ['trip-charge-toggle', 'trip-current-toggle', 'trip-route-toggle']) {
      expect(vehicleToggle(r, id).props.accessibilityState.expanded).toBe(false);
    }
  });

  it('Drive: an open row stays open across 900, and only the map remounts', async () => {
    await withWindow(1032, 1376, async () => {
      const r = await mount(TRIP, { id: encodeURIComponent(`${FIX.deviceId}:${tRoute}`) });
      await act(async () => { vehicleToggle(r, 'trip-route-toggle').props.onPress(); });
      await settle();
      await act(async () => { setWindow(834, 1194); });
      await settle();
      expect(hosts(r, 'trip-top-row')).toHaveLength(0);
      expect(vehicleToggle(r, 'trip-route-toggle').props.accessibilityState.expanded).toBe(true);
      expect(r.root.findAllByType(RouteMap)[0].props.height).toBe(layoutFor(834, 1194).map.drive);
    });
  });
});
