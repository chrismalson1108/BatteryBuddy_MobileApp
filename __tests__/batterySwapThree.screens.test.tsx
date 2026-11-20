/**
 * OPEN_WORK E45 A3 review S4: three batteries. Luke v2.2's real rows with the old battery split at 2026-10-23 into
 * battery A (2023-06-01 .. 10-23) and B (10-23 .. 11-16), B's own starts re-stamped. Each earlier battery is read cut to
 * its span (lib/pastBatteries): a start is counted once in the left-out and frozen-gap captions, not once per battery.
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

const MID = 1792800000; // 2026-10-23 06:40Z
const MIDB = 'b0000000-0000-4000-8000-000000000002';
beforeAll(async () => {
  for (const m of ['../src/app/vehicle/[id]', '../src/app/history/[id]']) require(m);
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  jest.setSystemTime(NOW_S * 1000);
  resetFixture();
  const fx = loadLukeSwap();
  const old = fx.batteries.find((b: any) => b.id === LUKE.oldBattery);
  fx.batteries = [...fx.batteries.map((b: any) => (b.id === LUKE.oldBattery ? { ...b, removed_at: MID } : b)),
    { ...old, id: MIDB, installed_at: MID, removed_at: LUKE.removedS, created_at: MID }];
  fx[`cranks_${LUKE.board}`] = fx[`cranks_${LUKE.board}`].map((c: any) => (c.battery_id === LUKE.oldBattery && c.epoch_s >= MID ? { ...c, battery_id: MIDB } : c));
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

describe('three batteries', () => {
  it('two markers; every start in exactly one battery; the captions count each start once', async () => {
    const t = await screen('../src/app/vehicle/[id]');
    const soh = t.root.findAllByType(TrendChart).find((c) => c.props.testID === 'vehicle-soh-chart')!;
    expect((soh.props.markers as any[]).map((m) => m.t)).toEqual([MID, LUKE.removedS]);
    const r = t.root.findAllByType(ResistanceChart)[0];
    const pts = r.props.points as any[];
    const by = (id: string) => pts.filter((p) => p.batteryId === id);
    expect(by(LUKE.oldBattery).every((p) => p.t < MID)).toBe(true);
    expect(by(MIDB).every((p) => p.t >= MID && p.t < LUKE.installedS)).toBe(true);
    expect(by(LUKE.newBattery).every((p) => p.t >= LUKE.removedS)).toBe(true);
    expect(by(LUKE.oldBattery).length + by(MIDB).length + by(LUKE.newBattery).length).toBe(pts.length);
    expect(by(LUKE.oldBattery).length).toBeGreaterThan(20);
    expect(by(MIDB).length).toBeGreaterThan(20);
    expect(pts.filter((p) => p.batteryBreak)).toHaveLength(2);
    const text = flatText(t);
    // The two-battery screen says "20 starts are left out" and lists each gap once; split three ways it must too
    // (before the fix: 40, and every gap twice).
    expect(text).toContain('20 starts are left out');
    const gaps = text.match(/Marked gaps?: [^-]*-/)?.[0] ?? '';
    // Two gaps on these rows (1 start, then 23): each listed once.
    expect(gaps.split('(23 starts)').length - 1).toBe(1);
    expect(gaps.split('(1 start)').length - 1).toBe(1);
    expect(text).toContain(`This car has had 3 batteries; the dashed lines mark new batteries fitted ${DAY(MID)}, ${DAY(LUKE.removedS)}.`);
  });

  it('the start history labels each earlier battery\'s rows with its own battery', async () => {
    const t = await screen('../src/app/history/[id]');
    const { FlatList } = require('react-native');
    const rows = t.root.findByType(FlatList).props.data as any[];
    expect(rows.filter((c) => c.batteryId === MIDB).length).toBeGreaterThan(20);
    expect(rows.filter((c) => c.batteryId === MIDB).every((c) => c.epochS >= MID && c.epochS < LUKE.installedS)).toBe(true);
    expect(rows.filter((c) => c.batteryId === LUKE.oldBattery).every((c) => c.epochS < MID)).toBe(true);
    expect((t.root.findAllByType(ResistanceChart)[0].props.markers as any[]).map((m) => m.t)).toEqual([MID, LUKE.removedS]);
  });
});

describe('E45 B1: an earlier battery keeps the learned reference it had while it was current', () => {
  it('battery B\'s chart input carries exactly what fleetHealth learned for it when it was the current battery', async () => {
    const H = require('../src/domain/history') as typeof import('../src/domain/history');
    const spy = jest.spyOn(H, 'batterySohInput');
    try {
      await screen('../src/app/vehicle/[id]');
      const vehicle = (await DB.getVehicle(LUKE.vehicle))!;
      const device = (await DB.getDeviceForVehicle(LUKE.vehicle))!;
      const b = (await DB.batteryById(MIDB))!;
      // fleetHealth with B as the battery: attributionStart(B) is A's removal (the new battery is not removed).
      const asCurrent = (await vehicleHealth({ vehicle, battery: b, device })).learnedReference;
      expect(asCurrent).not.toBeNull();
      const inputs = spy.mock.calls.filter(([x]) => x.id === MIDB).map(([, a]) => a.learnedReference ?? null);
      expect(inputs.length).toBeGreaterThan(0);
      for (const l of inputs) expect(l).toEqual(asCurrent);
      // A, the vehicle's first battery, has no predecessor: nothing learned.
      for (const [, a] of spy.mock.calls.filter(([x]) => x.id === LUKE.oldBattery)) expect(a.learnedReference ?? null).toBeNull();
    } finally { spy.mockRestore(); }
  });
});
