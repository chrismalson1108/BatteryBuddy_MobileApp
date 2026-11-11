/**
 * B1.6 review round 2, fix 1: the vehicle screen's "How this is calculated >
 * State of charge" panel printed a percentage from a temperature that was not
 * measured. The settled rest's Best kept its stuck tempC (Best.tempValid
 * false), the stored-row fallback passed its tempC unjudged, the live row
 * passed telemetry.tempC whatever the gate said, and socMethods hard-coded
 * tempValid true - so a settled Best in a flat 19.63 C run printed 88.4 % in
 * both the 'ocv' and the 'terminal' rows while the gauge withheld it.
 *
 * Rendered: the real vehicle screen over the fixture store and the SQLite
 * shim (as screens.smoke.test.tsx does), asserting on the methods the screen
 * hands MethodComparison. Synthetic rows; each test moves "now" days ahead so
 * the screen's 24 h log holds only its own rows.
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
import { FIX, fixtureStore, fixtureTelemetry, resetFixture, seedDatabase } from '../test-utils/storeFixture';
import type { MethodResult } from '../src/domain/methodsCore';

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

/** Render the vehicle screen at `nowMs` with the fleet's gate verdict; the SoC methods it hands the panel. */
async function socMethodsShown(nowMs: number, tempValid: boolean): Promise<Record<string, MethodResult>> {
  jest.setSystemTime(nowMs);
  const s = fixtureStore.getState();
  // E35: the panel reads the fleet summary's last rest (domain/shownCharge.ts), which the store's charge block builds
  // with the vehicle screen's own loader (state/restInputs.ts loadShownLastRest); the fixture's summary is rebuilt here
  // the same way, on this test's rows, at this test's clock.
  const { loadShownLastRest } = require('../src/state/restInputs');
  const lastRests = await Promise.all(s.fleet.map(async (f: any) => (f.device ? loadShownLastRest(f.device.device_id, {
    nowS: Math.floor(nowMs / 1000), chemistry: f.battery?.chemistry, cal: f.chargeInputs?.cal ?? null,
    annotations: await DB.listAnnotations(f.device.device_id),
  }) : null)));
  fixtureStore.setState({
    fleet: s.fleet.map((f: any, i: number) => ({ ...f, tempValid, lastRest: lastRests[i] })),
    telemetry: fixtureTelemetry({ volts: 12.55, amps: -0.03, tempC: 19.625, receivedAt: nowMs }),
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
  return Object.fromEntries((panel.props.methods as MethodResult[]).map((m) => [m.id, m]));
}

/** A 20-minute drive, then `hours` parked ending a minute before `endS`; temperature flat or stepping 1 LSB / 10 min. */
async function driveThenPark(endS: number, hours: number, tempC: number, frozen: boolean) {
  const t0 = endS - 60 - hours * 3600;
  const rows: { epochS: number; volts: number; amps: number; tempC: number; soc: null }[] = [];
  for (let s = 0; s <= 20 * 60; s += 10) rows.push({ epochS: t0 - 20 * 60 - 10 + s, volts: 14.1, amps: 15, tempC: 30 + (s % 50) * 0.0125, soc: null });
  for (let s = 0; s <= hours * 3600; s += s < 70 * 60 ? 10 : 60) {
    rows.push({
      epochS: t0 + s, volts: +(12.55 + 0.06 * Math.exp(-s / 1800)).toFixed(4), amps: -0.03,
      tempC: frozen ? tempC : tempC + (Math.floor(s / 600) % 2) * 0.0625, soc: null,
    });
  }
  await DB.insertSamples(FIX.deviceId, rows as any);
}

describe('the settled rest in the screen\'s 24 h log', () => {
  test('a Best inside a 6 h flat 19.63 C run, and a closed gate: null ocv and terminal rows, each saying why', async () => {
    const nowMs = REAL_NOW + 3 * 86400 * 1000;
    await driveThenPark(Math.floor(nowMs / 1000), 6, 19.63, true);
    const m = await socMethodsShown(nowMs, false);
    expect(m.ocv.value).toBeNull();
    expect(m.ocv.caveat).toMatch(/temperature was not measured/);
    expect(m.terminal.value).toBeNull();
    expect(m.terminal.caveat).toMatch(/temperature is not being measured right now/);
  });

  test('control: the same rest with a working sensor and an open gate quotes both percentages', async () => {
    const nowMs = REAL_NOW + 6 * 86400 * 1000;
    await driveThenPark(Math.floor(nowMs / 1000), 6, 19.63, false);
    const m = await socMethodsShown(nowMs, true);
    expect(m.ocv.value).not.toBeNull();
    expect(m.terminal.value).not.toBeNull();
  });
});

describe('the stored-row fallback (no rest in the 24 h log)', () => {
  /** A 13 h park ending 27 h ago, and the board's 12-hour reading in it, stored. */
  async function storedNight(nowS: number, frozen: boolean) {
    const endS = nowS - 27 * 3600;
    await driveThenPark(endS, 13, 18, frozen);
    await DB.recordOcv(FIX.deviceId, { epochS: endS - 3600, volts: 12.55, tempC: 18, soc: null, restedS: 43200, socMethod: 'bci-v1' });
  }

  test('a stored 12 h reading inside a parked freeze, judged on the log a day either side of it: null ocv row', async () => {
    const nowMs = REAL_NOW + 9 * 86400 * 1000;
    await storedNight(Math.floor(nowMs / 1000), true);
    const m = await socMethodsShown(nowMs, true);
    expect(m.ocv.value).toBeNull();
    expect(m.ocv.caveat).toMatch(/temperature was not measured/);
  });

  test('control: the same night with a working sensor quotes the stored reading\'s percentage', async () => {
    const nowMs = REAL_NOW + 12 * 86400 * 1000;
    await storedNight(Math.floor(nowMs / 1000), false);
    const m = await socMethodsShown(nowMs, true);
    expect(m.ocv.value).not.toBeNull();
  });
});
