/**
 * The screens with a start a renumbered board recorded under a number the
 * phone already held (src/domain/crankKey.ts): the detail route opens it by
 * its re-key, names it by its time and the board's own number, and asks the
 * connected board for its trace by the BOARD's seq - while the older start
 * that first had that number is never handed the newer one's trace. And the
 * recovery action sits on the car screen, usable only while connected.
 */
import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';

jest.setTimeout(60_000);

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
import { NUMBER_REUSED_NOTE } from '../src/lib/crankTrace';
import { rekeyedSeq } from '../src/domain/crankKey';
import { FIX, FIXTURE_CRANKS, fixtureStore, fixtureTransport, resetFixture, seedDatabase } from '../test-utils/storeFixture';
import { openVehicleDisclosures } from '../test-utils/vehicleDisclosures';

const setParams = (p: Record<string, string>) => { require('expo-router').__params.current = p; };

function textOf(node: any): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  return textOf(node.children ?? null);
}
async function settle() {
  for (let i = 0; i < 10; i++) {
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
async function render(el: React.ReactElement, disclose = false): Promise<string> {
  await unmountAll();
  let tree: ReactTestRenderer | null = null;
  await act(async () => { tree = TestRenderer.create(el); });
  const r = tree as ReactTestRenderer | null;
  if (r) mounted.add(r);
  await settle();
  if (r && disclose) { await openVehicleDisclosures(r); await settle(); }
  const json = r ? r.toJSON() : null;
  expect(json).not.toBeNull();
  return textOf(json).replace(/\s+/g, ' ');
}

const NOW = Math.floor(Date.now() / 1000);
/** The board renumbered: its new #1, two days ago, long after the phone's #1. */
const RENUMBERED_1 = { ...FIXTURE_CRANKS[0], epochS: NOW - 2 * 86400, uptimeMs: 123_456, vMin: 9.4 };
const KEY = rekeyedSeq(RENUMBERED_1.epochS, 1)!;
const TRACE = [{ tMs: 0, volts: 12.6, amps: 0 }, { tMs: 0.256, volts: 9.4, amps: -560 }];

beforeAll(async () => {
  for (const m of ['../src/app/crank/[id]', '../src/app/vehicle/[id]']) require(m);
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  resetFixture();
  await seedDatabase(DB);
  const r = await DB.placeCranks(FIX.deviceId, { id: FIX.batteryId, startEpoch: null }, [RENUMBERED_1]);
  expect(r.inserted.map((i) => i.key)).toEqual([KEY]);
}, 180_000);
beforeEach(() => { resetFixture(); setParams({}); });
afterEach(async () => { await unmountAll(); jest.clearAllTimers(); });
afterAll(() => { jest.useRealTimers(); });

describe('crank/[id] with a re-keyed start', () => {
  const Crank = () => require('../src/app/crank/[id]').default;

  it('opens by its re-key, is named by its time and the board\'s number, and its trace is asked for by board seq 1', async () => {
    const t = fixtureTransport();
    const getWaveform = jest.fn(async () => TRACE);
    (t as any).getWaveform = getWaveform;
    setParams({ id: `${FIX.deviceId}:${KEY}` });
    fixtureStore.setState({ transport: t });
    const C = Crank();
    const text = await render(<C />, true);   // E46 A.8.3: the crank screen's sections are closed rows; read it opened
    expect(text).toContain('Board #1 after the monitor restarted its numbering');
    expect(text).not.toMatch(/Event #\s*-/);
    expect(text).not.toContain(String(KEY));
    expect(getWaveform).toHaveBeenCalledTimes(1);
    expect((getWaveform.mock.calls[0] as unknown[])[0]).toBe(1);
    // Saved under the re-key, not under the phone's #1.
    expect((await DB.getWaveform(FIX.deviceId, KEY))!.map((p) => p.volts)).toEqual([12.6, 9.4]);
    expect(await DB.getWaveform(FIX.deviceId, 1)).toBeNull();
  });

  it('the older #1 is never handed the newer start\'s trace: the board is not asked, and the screen says why', async () => {
    const t = fixtureTransport();
    const getWaveform = jest.fn(async () => TRACE);
    (t as any).getWaveform = getWaveform;
    setParams({ id: `${FIX.deviceId}:1` });
    fixtureStore.setState({ transport: t });
    const C = Crank();
    const text = await render(<C />, true);   // E46 A.8.3: the crank screen's sections are closed rows; read it opened
    expect(getWaveform).not.toHaveBeenCalled();
    expect(text).toContain(NUMBER_REUSED_NOTE);
    expect(text).toMatch(/Event #\s*1/);
  });
});

describe('vehicle/[id]: Recover missing starts from the monitor', () => {
  const Vehicle = () => require('../src/app/vehicle/[id]').default;

  it('is offered while this car\'s monitor is connected', async () => {
    setParams({ id: FIX.vehicleId });
    const V = Vehicle();
    const text = await render(<V />, true);
    expect(text).toContain('Recover missing starts from the monitor');
    expect(text).toContain('Re-reads every start the monitor still holds');
  });

  it('says why it is unavailable when the monitor is not connected', async () => {
    setParams({ id: FIX.vehicleId });
    fixtureStore.setState({ transport: null, activeDeviceId: null, connection: { phase: 'disconnected' } });
    const V = Vehicle();
    const text = await render(<V />, true);
    expect(text).toContain('Recover missing starts from the monitor');
    expect(text).toContain('Connect to this car\'s monitor to recover starts');
  });
});
