/**
 * B3.2 review round 4: the vehicle screen's "How this is calculated > State of
 * charge" panel had ONE coulomb row and preferred the board's, so with a
 * connected 0.34.0+ board the phone's SOC-7 count appeared nowhere on the
 * screen (B3.2 Risk: "Both sources are shown in the methods panel with their
 * basis"; section 1 rule 2). Rendered: the real vehicle screen over the
 * fixture store and the SQLite shim (as vehicleTempValidity.test.tsx), asserting
 * on the methods the screen hands MethodComparison. Synthetic state; not
 * real-data evidence.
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

import { openVehicleDisclosures } from '../test-utils/vehicleDisclosures';
import * as DB from '../src/db';
import { FIX, fixtureLiveSoc, fixtureStore, fixtureTelemetry, resetFixture, seedDatabase } from '../test-utils/storeFixture';
import type { MethodResult } from '../src/domain/methodsCore';
import { Chemistry } from '../src/device/contract';
import { seedSocFromOcv, stepSoc, type SocState } from '../src/domain/socEstimation';

const REAL_NOW = Date.now();
let rendered: ReactTestRenderer | null = null;

beforeAll(async () => {
  require('../src/app/vehicle/[id]');
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  resetFixture();
  await seedDatabase(DB);
}, 180_000);

beforeEach(() => {
  resetFixture();
  require('expo-router').__params.current = { id: FIX.vehicleId };
});

afterEach(async () => {
  if (rendered) { const r = rendered; rendered = null; await act(async () => { r.unmount(); }); }
  jest.clearAllTimers();
  jest.setSystemTime(REAL_NOW);
});

afterAll(() => { jest.useRealTimers(); });


/** A phone count anchored on a 12 h reading 10 min before `nowS`, then 30 min at -0.5 A. */
function anchoredPhone(nowS: number): SocState {
  let s = seedSocFromOcv({ epoch_s: nowS - 2400, volts: 12.6, temp_c: 25, rested_s: 43200 }, Chemistry.Flooded, nowS - 1800)!;
  for (let i = 0; i < 30; i++) {
    s = stepSoc(s, {
      volts: 12.55, amps: -0.5, tempC: 25, tempValid: true, dtSeconds: 60, chemistry: Chemistry.Flooded,
      capacityAh: 60, counterCapacityAh: 60, nowS: nowS - 1800 + 60 * (i + 1),
    });
  }
  return s;
}

async function socRowsShown(nowMs: number, boardSoc: number | null, liveSoc: SocState): Promise<MethodResult[]> {
  jest.setSystemTime(nowMs);
  fixtureStore.setState({
    telemetry: fixtureTelemetry({ volts: 12.55, amps: -0.5, tempC: 25, soc: boardSoc, receivedAt: nowMs }),
    liveSoc,
  });
  const V = require('../src/app/vehicle/[id]').default;
  await act(async () => { rendered = TestRenderer.create(<V />); });
  for (let i = 0; i < 10; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise((r) => setImmediate(r)); });
  }
  await openVehicleDisclosures(rendered!);
  const panel = rendered!.root.findAll((n) => n.props?.title === 'State of charge' && Array.isArray(n.props?.methods))[0];
  expect(panel).toBeDefined();
  return panel.props.methods as MethodResult[];
}

describe('the State of charge panel shows the monitor\'s count AND the phone\'s', () => {
  test('a live board count and an anchored phone count: both rows, each with its own label and qualifier', async () => {
    const nowMs = REAL_NOW + 2 * 86400 * 1000;
    const phone = anchoredPhone(Math.floor(nowMs / 1000));
    expect(phone.count!.anchored).toBe(true);
    const rows = await socRowsShown(nowMs, 0.81, phone);
    const coulomb = rows.filter((r) => r.id.startsWith('coulomb'));
    expect(coulomb.map((r) => r.id)).toEqual(['coulomb', 'coulomb-phone']);
    expect(coulomb[0].label).toBe('Coulomb counting (monitor)');
    expect(coulomb[0].value).toBeCloseTo(81, 9);
    expect(coulomb[1].label).toBe('Coulomb counting (phone)');
    expect(coulomb[1].value).toBeCloseTo(phone.count!.soc * 100, 9);
    expect(coulomb[1].qualified).toBeDefined();
    expect(coulomb[1].qualified).not.toBe(coulomb[0].qualified);
  });

  test('control: no board count - the phone\'s count is the one coulomb row', async () => {
    const nowMs = REAL_NOW + 4 * 86400 * 1000;
    const phone = anchoredPhone(Math.floor(nowMs / 1000));
    const rows = await socRowsShown(nowMs, null, phone);
    const coulomb = rows.filter((r) => r.id.startsWith('coulomb'));
    expect(coulomb.map((r) => r.id)).toEqual(['coulomb']);
    expect(coulomb[0].label).toBe('Coulomb counting (phone)');
    expect(coulomb[0].value).toBeCloseTo(phone.count!.soc * 100, 9);
  });

  test('control: a board count and no phone count - the monitor\'s row alone', async () => {
    const nowMs = REAL_NOW + 6 * 86400 * 1000;
    const rows = await socRowsShown(nowMs, 0.81, fixtureLiveSoc());
    const coulomb = rows.filter((r) => r.id.startsWith('coulomb'));
    expect(coulomb.map((r) => r.id)).toEqual(['coulomb']);
    expect(coulomb[0].label).toBe('Coulomb counting (monitor)');
  });
});

/**
 * B3.2 review round 5: `telemetry` is the CONNECTED board's frame, whichever
 * vehicle the screen shows, and reconnectIfIdle does nothing while another
 * board is connected. Connected to board A and viewing vehicle B, B's panel
 * printed A's count as "Coulomb counting (monitor)" (and the terminal row
 * converted A's voltage). Synthetic state; not real-data evidence.
 */
async function rowsWhileConnectedTo(nowMs: number, activeDeviceId: string, phone: SocState): Promise<MethodResult[]> {
  jest.setSystemTime(nowMs);
  const s = fixtureStore.getState();
  fixtureStore.setState({
    activeDeviceId,
    activeVehicleId: activeDeviceId === FIX.deviceId ? FIX.vehicleId : 'vehicle-of-the-other-board',
    connection: { phase: 'ready' },
    telemetry: fixtureTelemetry({ volts: 12.55, amps: -0.5, tempC: 25, soc: 0.42, receivedAt: nowMs }),
    // Offline, the screen's phone count is the fleet summary's; live, the store's liveSoc.
    liveSoc: phone,
    fleet: s.fleet.map((f: any) => (f.vehicle.id === FIX.vehicleId ? { ...f, socState: phone } : f)),
  });
  const V = require('../src/app/vehicle/[id]').default;
  await act(async () => { rendered = TestRenderer.create(<V />); });
  for (let i = 0; i < 10; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise((r) => setImmediate(r)); });
  }
  await openVehicleDisclosures(rendered!);
  const panel = rendered!.root.findAll((n) => n.props?.title === 'State of charge' && Array.isArray(n.props?.methods))[0];
  expect(panel).toBeDefined();
  return panel.props.methods as MethodResult[];
}

describe('another vehicle\'s connected board never reaches this vehicle\'s panel', () => {
  test('connected to another board: no monitor row with its count; the phone\'s count is the one coulomb row; no terminal value', async () => {
    const nowMs = REAL_NOW + 8 * 86400 * 1000;
    const phone = anchoredPhone(Math.floor(nowMs / 1000));
    const rows = await rowsWhileConnectedTo(nowMs, 'ffffffffffff', phone);
    const coulomb = rows.filter((r) => r.id.startsWith('coulomb'));
    expect(coulomb.map((r) => r.id)).toEqual(['coulomb']);
    expect(coulomb[0].label).toBe('Coulomb counting (phone)');
    expect(coulomb[0].value).toBeCloseTo(phone.count!.soc * 100, 9);
    expect(rows.some((r) => r.label === 'Coulomb counting (monitor)')).toBe(false);
    expect(rows.some((r) => r.value != null && Math.abs(r.value - 42) < 1e-9)).toBe(false);
    const terminal = rows.find((r) => r.id === 'terminal')!;
    expect(terminal.value).toBeNull();
    // The other board's voltage alone must not reach the row either: with a voltage and no temperature the
    // caveat switches to "the temperature is not being measured", a claim about this vehicle's sensor.
    expect(terminal.caveat).toMatch(/^Reads low under any load/);
  });

  test('control: the same frame from THIS vehicle\'s board is shown, beside the phone\'s count', async () => {
    const nowMs = REAL_NOW + 10 * 86400 * 1000;
    const phone = anchoredPhone(Math.floor(nowMs / 1000));
    const rows = await rowsWhileConnectedTo(nowMs, FIX.deviceId, phone);
    const coulomb = rows.filter((r) => r.id.startsWith('coulomb'));
    expect(coulomb.map((r) => r.id)).toEqual(['coulomb', 'coulomb-phone']);
    expect(coulomb[0].label).toBe('Coulomb counting (monitor)');
    expect(coulomb[0].value).toBeCloseTo(42, 9);
    expect(rows.find((r) => r.id === 'terminal')!.value).not.toBeNull();
  });
});
