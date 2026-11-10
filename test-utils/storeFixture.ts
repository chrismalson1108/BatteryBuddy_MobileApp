/// <reference types="node" />
/**
 * A populated app, for rendering screens in a test.
 *
 * ⚠️ THE STORE IS A STAND-IN, NOT THE REAL ONE. src/state/store.ts pulls in
 * the BLE stack, the cloud client, background location and a 2 Hz telemetry
 * loop; rendering a screen needs none of that, only the STATE a screen reads.
 * So `storeModule` replaces the module with a plain zustand store holding the
 * fixture below and no-op actions (jest.fn, so a test can see a button call
 * one). It is self-contained on purpose: nothing here depends on how the real
 * store computes its fields, so a store change cannot break a screen test and
 * a screen test cannot pass because of one.
 *
 * ⚠️ THE DATABASE IS REAL. Screens read SQLite directly (cranks, OCV rows,
 * estimator state), so the test mocks expo-sqlite with the node:sqlite shim
 * and seeds it through src/db's own writers with `seedDatabase` - the same
 * code paths the app writes with, not hand-built rows.
 *
 * The fixture is the case the risky screens get wrong: one vehicle, a 625 CCA
 * flooded battery, a board on firmware 0.25.0 whose current channel has never
 * been zeroed, parked and resting for two hours with 97 mA flowing, a STATUS
 * that reports reset code 6 (which 0.25.0 cannot actually report), and three
 * cranks - the third with no temperature.
 *
 * Usage, in a test file:
 *   jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));
 *   jest.mock('../src/state/store', () => require('../test-utils/storeFixture').storeModule);
 *   ...
 *   const { fixtureStore, resetFixture, seedDatabase } = require('../test-utils/storeFixture');
 */
import { create } from 'zustand';

import type { CrankEvent, Telemetry } from '../src/device/contract';
import { Chemistry, TFlag } from '../src/device/contract';
import type { SocState } from '../src/domain/estimation';
import { FakeTransport, fakeConfig, fakeRawState, fakeStatus } from './fakeTransport';

export const FIX = {
  vehicleId: 'veh-fixture-1',
  vehicleName: 'Test Falcon',
  batteryId: 'bat-fixture-1',
  deviceId: '441d645096ae',
  firmware: '0.25.0',
  ratedCca: 625,
} as const;

const NOW_S = Math.floor(Date.now() / 1000);

/** Three cranks a week apart; #3 was recorded with no temperature. */
export const FIXTURE_CRANKS: CrankEvent[] = [1, 2, 3].map((seq) => ({
  seq,
  uptimeMs: 10_000 * seq,
  epochS: NOW_S - (4 - seq) * 7 * 86400,
  vRest: 12.62,
  vMin: 9.9,
  iPeak: -560,
  durationMs: 900,
  rInt: 0.0049,
  ccaEst: 600,
  tempC: seq === 3 ? null : 18,
  sampleCount: 3500,
  flags: 0,
  bucketMs: 0.256,
  prePoints: 40,
  vMax: 14.1,
  iMax: 40,
  iAtVmin: -540,
  tVminMs: 12,
  tIpeakMs: 10,
  tRecoverMs: 600,
  tCatchMs: 850,
}));

/** Parked: AT_REST, 97 mA out of the battery. */
export function fixtureTelemetry(over: Partial<Telemetry> = {}): Telemetry {
  return {
    uptimeMs: 7_200_000,
    volts: 12.61,
    amps: -0.097,
    tempC: 19.5,
    soc: null,
    soh: null,
    netAh: -0.19,
    crankCount: 3,
    flags: TFlag.AT_REST,
    receivedAt: Date.now(),
    ...over,
  };
}

/** Rested two hours - past MIN_QUIESCENT_S, so only `zeroed` stands between 97 mA and a warning. */
export function fixtureLiveSoc(over: Partial<SocState> = {}): SocState {
  return {
    soc: 0.78, confidence: 0.6, restedSeconds: 7200, secondsSinceAnchor: 7200, driftAh: -0.19, anchored: true,
    ...over,
  } as SocState;
}

/** The connected board, answering what diagnostics reads. */
export function fixtureTransport(opts: { firmware?: string; lastErrorCode?: number } = {}): FakeTransport {
  const t = new FakeTransport({
    id: 'peripheral-fixture',
    info: { deviceId: FIX.deviceId, firmware: opts.firmware ?? FIX.firmware },
  });
  t.status = fakeStatus({ lastErrorCode: opts.lastErrorCode ?? 6, uptimeMs: 7_200_000 });
  t.config = fakeConfig({ ratedCca: FIX.ratedCca, zeroed: false });
  t.rawState = fakeRawState({ anchored: true, reboots: 14, ratedCca: FIX.ratedCca, resting: true, restedS: 7200 });
  return t;
}

const noop = () => jest.fn(async () => {});

/** Device row as the fleet carries it. `zeroed` 0 = never zeroed. */
export function fixtureDevice(over: Record<string, unknown> = {}) {
  return {
    device_id: FIX.deviceId, vehicle_id: FIX.vehicleId, label: null, firmware: FIX.firmware, hardware: 'V1',
    transport: 'ble', peripheral_id: 'peripheral-fixture', last_seen_at: NOW_S, clock_epoch_s: NOW_S,
    clock_uptime_ms: 7_200_000, free_heap: 120_000, last_error_code: 6, created_at: NOW_S - 90 * 86400,
    zeroed: 0, replaced_at: null, last_raw_state_error: null,
    ...over,
  };
}

function initialState(): Record<string, unknown> {
  const transport = fixtureTransport();
  return {
    ready: true,
    fleet: [{
      vehicle: {
        id: FIX.vehicleId, name: FIX.vehicleName, make: 'Ford', model: 'Falcon', year: 2009, vin: null,
        plate: null, color: null, created_at: NOW_S - 90 * 86400, updated_at: NOW_S, archived_at: null,
      },
      battery: {
        id: FIX.batteryId, vehicle_id: FIX.vehicleId, device_id: FIX.deviceId, chemistry: Chemistry.Flooded,
        rated_cca: FIX.ratedCca, rated_ah: 60, reserve_capacity_min: null, group_size: null, brand: null,
        part_number: null, barcode_raw: null, date_code: null, manufactured_at: null,
        installed_at: NOW_S - 90 * 86400, removed_at: null, baseline_resistance: null, baseline_source: null,
        notes: null, created_at: NOW_S - 90 * 86400, updated_at: NOW_S,
      },
      device: fixtureDevice(),
      soh: null,
      socState: fixtureLiveSoc(),
      lastSample: null,
      openAlerts: 0,
      worstSeverity: null,
    }],
    alerts: [],
    transport,
    connection: { phase: 'ready' },
    telemetry: fixtureTelemetry(),
    liveSoc: fixtureLiveSoc(),
    activeDeviceId: FIX.deviceId,
    activeVehicleId: FIX.vehicleId,
    syncProgress: null,
    lastError: null,
    autoSyncError: null,
    cloudError: null,
    cloudSyncedAt: null,
    cloudPending: false,
    cloudPushing: false,
    userDisconnected: false,
    reconnecting: false,
    reconnectAttempts: 0,
    nextRetryAt: null,
    pushToCloud: noop(),
    init: noop(),
    refreshFleet: noop(),
    connectTo: noop(),
    autoConnectNearby: noop(),
    reconnectIfIdle: noop(),
    disconnectByUser: noop(),
    stopReconnecting: jest.fn(),
    retryNow: noop(),
    disconnect: noop(),
    sync: jest.fn(async () => ({ cranks: 0, samples: 0, waveforms: 0 })),
    recoverMissingCranks: jest.fn(async () => ({
      status: 'done', message: 'Nothing missing.', found: 0, withTraces: 0, newer: 0, unplaceable: 0,
    })),
    syncIfNeeded: noop(),
    sendCommand: noop(),
    archiveVehicle: noop(),
    simStartEngine: jest.fn(),
    simSetScenario: jest.fn(),
    simAdvanceHours: jest.fn(),
    simSetTimeScale: jest.fn(),
  };
}

/** The store every screen sees. Mutate with fixtureStore.setState(...). */
export const fixtureStore = create<Record<string, any>>(() => initialState());

/** Back to the default fixture (replacing every field, fresh jest.fns). */
export function resetFixture(): void {
  fixtureStore.setState(initialState(), true);
}

/** Point the fleet's device row at different values (e.g. `{ zeroed: 1 }`). */
export function patchFixtureDevice(over: Record<string, unknown>): void {
  const s = fixtureStore.getState();
  fixtureStore.setState({
    fleet: s.fleet.map((f: any) => ({ ...f, device: { ...f.device, ...over } })),
  });
}

/** What `jest.mock('../src/state/store', ...)` returns. */
export const storeModule = { useApp: fixtureStore };

/**
 * Write the fixture into SQLite through src/db's own writers. Pass the src/db
 * module the test imported (it is bound to that test's shim instance).
 */
export async function seedDatabase(DB: typeof import('../src/db')): Promise<void> {
  const s = fixtureStore.getState();
  const f = s.fleet[0];
  await DB.createVehicle({ id: FIX.vehicleId, name: FIX.vehicleName, make: 'Ford', model: 'Falcon', year: 2009 });
  await DB.createBattery({
    id: FIX.batteryId, vehicle_id: FIX.vehicleId, device_id: FIX.deviceId, chemistry: Chemistry.Flooded,
    rated_cca: FIX.ratedCca, rated_ah: 60, installed_at: f.battery.installed_at,
  });
  await DB.upsertDevice({
    device_id: FIX.deviceId, vehicle_id: FIX.vehicleId, firmware: FIX.firmware, hardware: 'V1',
    transport: 'ble', peripheral_id: 'peripheral-fixture', last_seen_at: NOW_S, last_error_code: 6, zeroed: 0,
  });
  await DB.insertCranks(FIX.deviceId, { id: FIX.batteryId, startEpoch: null }, FIXTURE_CRANKS);
}
