/**
 * OPEN_WORK E45 A3 review S2: a replacement whose install date is EARLIER than the battery it replaced (reachable
 * through commission.tsx's picker) - Luke v2.2's real rows with the new battery's installed_at set to 2023-05-31. The
 * spans are ordered by removal, so the battery fitted now is still last and current, its points stay on the charts,
 * and the marker and labels name the right battery on both screens.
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

const SWAP = LUKE.removedS;
const MARKER = { t: SWAP, batteryId: LUKE.newBattery, label: `New battery · ${DAY(LUKE.removedS)}` };
beforeAll(async () => {
  for (const m of ['../src/app/vehicle/[id]', '../src/app/history/[id]']) require(m);
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  jest.setSystemTime(NOW_S * 1000);
  resetFixture();
  const fx = loadLukeSwap();
  fx.batteries = fx.batteries.map((b: any) => (b.id === LUKE.newBattery ? { ...b, installed_at: 1685638800 - 86400 } : b));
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

describe('a replacement dated before the battery it replaced', () => {
  it('the start history: the marker at the recorded swap, the current battery\'s rows unlabelled, the old one\'s labelled', async () => {
    const t = await screen('../src/app/history/[id]');
    const r = t.root.findAllByType(ResistanceChart)[0];
    expect(r.props.markers).toEqual([MARKER]);
    const pts = r.props.points as any[];
    expect(pts.filter((p) => p.batteryId === LUKE.newBattery)).toHaveLength(10);
    expect(pts.filter((p) => p.batteryId === LUKE.newBattery).every((p) => p.t >= SWAP)).toBe(true);
    const { FlatList } = require('react-native');
    const list = t.root.findByType(FlatList);
    const rows = list.props.data as any[];
    expect(rows.filter((c) => c.batteryId === LUKE.newBattery)).toHaveLength(12);
    expect(rows.filter((c) => c.batteryId === LUKE.oldBattery).every((c) => c.epochS < SWAP)).toBe(true);
    const rowText = (item: any) => {
      let x: ReactTestRenderer;
      act(() => { x = TestRenderer.create(list.props.renderItem({ item, index: 0 })); });
      const out = flatText(x!);
      act(() => { x!.unmount(); });
      return out;
    };
    expect(rowText(rows.find((c) => c.batteryId === LUKE.newBattery))).not.toContain('Battery');
    expect(rowText(rows.find((c) => c.batteryId === LUKE.oldBattery))).toContain(`Battery 1 (${DAY(1685638800)} to ${DAY(LUKE.removedS)})`);
  });

  it('the vehicle screen: the same, and the note says the install date precedes the recorded swap', async () => {
    const t = await screen('../src/app/vehicle/[id]');
    const r = t.root.findAllByType(ResistanceChart)[0];
    expect(r.props.markers).toEqual([MARKER]);
    expect((r.props.points as any[]).filter((p) => p.batteryId === LUKE.newBattery)).toHaveLength(10);
    expect(flatText(t)).toMatch(new RegExp(`The battery fitted ${DAY(LUKE.removedS)} has an install date \\d+ days before the swap was recorded, too far back to be the swap`));
  });
});
