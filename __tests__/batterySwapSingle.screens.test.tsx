/**
 * OPEN_WORK E45 A3 review: a vehicle with ONE battery renders as it did before the across-batteries change (the
 * reviewer's probe compared the rendered trees of main and the PR; this pins the same outcome structurally): no marker,
 * no battery tag or label on any point, no tap layer, no battery note, no battery on any history row.
 * Luke v2.2's real rows with the new battery's row and starts removed and the old battery never removed.
 */

import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';

jest.setTimeout(240_000);
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));
jest.mock('../src/state/store', () => require('../test-utils/storeFixture').storeModule);
jest.mock('../src/lib/supabase', () => ({
  supabase: () => null,
  isCloudConfigured: () => false,
  signOutCloud: async () => {},
}));
jest.mock('../src/lib/sync', () => ({
  fetchCloudWaveform: jest.fn(async () => null),
  syncToCloud: jest.fn(async () => ({ skipped: 'not configured' })),
  isTransportFailure: () => false,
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
import { openVehicleDisclosures } from '../test-utils/vehicleDisclosures';
import { vehicleHealth } from '../src/state/fleetHealth';
import { batteryChargeFromS } from '../src/domain/shownCharge';
import { ResistanceChart } from '../src/ui/ResistanceChart';
import { TrendChart } from '../src/ui/charts';
import { fixtureStore, resetFixture } from '../test-utils/storeFixture';
import { LUKE, loadLukeSwap, seedLukeSwap } from '../test-utils/lukeSwap';
// Dates in labels are the phone's local dates (review N4): the expected words are built the same way, so these pass in any zone.
const DAY = (t: number) => new Date(t * 1000).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });


const NOW_S = 1795186800; // 2026-11-20 15:00Z, the pull
const setParams = (p: Record<string, string>) => { require('expo-router').__params.current = p; };
function textOf(node: any): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf(node.children ?? null);
}
async function settle() {
  for (let i = 0; i < 40; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise<void>((r) => setImmediate(r)); });
  }
}
let tree: ReactTestRenderer | null = null;
async function mount(el: React.ReactElement): Promise<ReactTestRenderer> {
  if (tree) { const t = tree; await act(async () => { t.unmount(); }); }
  await act(async () => { tree = TestRenderer.create(el); });
  await settle();
  return tree as unknown as ReactTestRenderer;
}
const R = (m: string) => require(m).default;

async function show() {
  const vehicle = (await DB.getVehicle(LUKE.vehicle))!;
  const battery = await DB.currentBattery(LUKE.vehicle);
  const device = (await DB.getDeviceForVehicle(LUKE.vehicle))!;
  const earlierBoards = await DB.earlierBoardsForVehicle(LUKE.vehicle);
  const health = await vehicleHealth({ vehicle, battery, device });
  const base = fixtureStore.getState().fleet[0];
  fixtureStore.setState({
    fleet: [{ ...base, vehicle, battery, device, soh: health.soh, socState: null, lastSample: null, crankAnchors: health.crankAnchors,
      // As refreshFleet carries them (store.ts): the headline's learned reference, the withheld end-of-life reason, the charge boundary.
      learnedReference: health.learnedReference, eolWithheld: health.eolWithheld,
      chargeFromS: battery ? batteryChargeFromS(battery.installed_at, await DB.attributionStart(battery.id, vehicle.id)) : null,
      earlierBoards: earlierBoards.length ? earlierBoards : undefined }] as any,
    activeDeviceId: null, transport: null,
  } as any);
  setParams({ id: LUKE.vehicle });
}


beforeAll(async () => {
  for (const m of ['../src/app/vehicle/[id]', '../src/app/history/[id]']) require(m);
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  jest.setSystemTime(NOW_S * 1000);
  resetFixture();
  const fx = loadLukeSwap();
  fx.batteries = fx.batteries.filter((b: any) => b.id !== LUKE.newBattery).map((b: any) => (b.id === LUKE.oldBattery ? { ...b, removed_at: null } : b));
  fx[`cranks_${LUKE.board}`] = fx[`cranks_${LUKE.board}`].filter((c: any) => c.battery_id !== LUKE.newBattery);
  await seedLukeSwap(DB, fx);
}, 240_000);
afterEach(async () => { if (tree) { const t = tree; tree = null; await act(async () => { t.unmount(); }); } jest.clearAllTimers(); });
afterAll(() => { jest.useRealTimers(); });

const flatText = (t: ReactTestRenderer) => textOf(t.toJSON()).replace(/\s+/g, ' ');
async function screen(route: string): Promise<ReactTestRenderer> {
  resetFixture();
  await show();
  const t = await mount(React.createElement(R(route)));
  await openVehicleDisclosures(t);
  await settle();
  return t;
}

describe('one battery: the charts are as they were', () => {
  it('the vehicle screen: no marker, no battery tags, no tap layer, no battery note', async () => {
    expect((await DB.batteryHistory(LUKE.vehicle)).length).toBe(1);
    const t = await screen('../src/app/vehicle/[id]');
    const trend = t.root.findAllByType(TrendChart);
    const res = t.root.findAllByType(ResistanceChart);
    expect(trend.length).toBeGreaterThanOrEqual(3);
    expect(res.length).toBe(1);
    for (const c of trend) {
      expect(c.props.markers ?? []).toEqual([]);
      expect(c.props.untilS).toBeUndefined();
      for (const p of c.props.data as any[]) {
        expect(p.label).toBeUndefined();
        expect(p.batteryId).toBeUndefined();
        expect(p.batteryBreak).toBeUndefined();
      }
      for (const m of (c.props.marks ?? []) as any[]) expect(m.label).toBeUndefined();
    }
    for (const p of res[0].props.points as any[]) {
      expect(p.batteryId).toBeUndefined();
      expect(p.batteryLabel).toBeUndefined();
    }
    expect(res[0].props.markers ?? []).toEqual([]);
    expect(t.root.findAll((n) => n.props?.testID === 'chart-battery-marker')).toHaveLength(0);
    // RE-PINNED by E46 P1a (spec A.5 "Touch and scrub", C.1.2): the vehicle's two history charts pass `interactive`, so
    // they have a tap layer (`-plot`) on one battery too. This was "no -plot": the layer existed only to name a battery.
    // What it guarded is pinned directly: on one battery, no readout ever names a battery, wherever the chart is tapped.
    const plots = new Map<string, any>();
    for (const n of t.root.findAll((x) => /-plot$/.test(x.props?.testID ?? '') && typeof x.props?.onPress === 'function')) {
      if (!plots.has(n.props.testID)) plots.set(n.props.testID, n);
    }
    expect([...plots.keys()]).toEqual(expect.arrayContaining(['vehicle-soc-chart-plot', 'vehicle-soh-chart-plot']));
    for (const [plotID, plot] of plots) {
      const id = plotID.replace(/-plot$/, '');
      const chart = trend.find((c) => c.props.testID === id);
      expect(chart).toBeDefined();
      const w = chart!.props.width as number;
      for (const f of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1]) {
        await act(async () => { plot.props.onPress({ nativeEvent: { locationX: f * w } }); });
        const said = t.root.findAll((n) => n.props?.testID === `${id}-selected` && typeof n.props?.children === 'string')[0];
        expect(said.props.children).toMatch(/\(tap here to clear\)$/);
        expect(said.props.children).not.toMatch(/Current battery|Battery \d|New battery/);
      }
    }
    const text = flatText(t);
    expect(text).not.toContain('Tap the chart');
    expect(text).not.toContain('This car has had');
    expect(text).not.toContain('earlier batteries could not be read');
    // The one battery's health line is there, as before (53 points on these rows).
    expect((trend.find((c) => c.props.testID === 'vehicle-soh-chart')!.props.data as any[]).length).toBe(53);
  });

  it('the start history: no battery on any row, no marker', async () => {
    const t = await screen('../src/app/history/[id]');
    const { FlatList } = require('react-native');
    const rows = t.root.findByType(FlatList).props.data as any[];
    expect(rows.length).toBeGreaterThan(100);
    expect(rows.every((c) => c.batteryId === undefined)).toBe(true);
    const r = t.root.findAllByType(ResistanceChart)[0];
    expect(r.props.markers).toEqual([]);
    expect((r.props.points as any[]).every((p) => p.batteryId === undefined)).toBe(true);
    expect(flatText(t)).not.toContain('This car has had');
    expect(t.root.findAll((n) => n.props?.testID === 'history-row-past-battery')).toHaveLength(0);
  });
});
