/// <reference types="node" />
/**
 * Load the REAL src/state/store.ts, over the REAL src/db, with everything
 * that needs a phone replaced:
 *
 *   expo-sqlite             -> test-utils/expoSqliteShim (node:sqlite, :memory:)
 *   ../src/lib/supabase     -> cloud not configured, or a FakeSupabase
 *   ../src/lib/sync         -> syncToCloud is a jest.fn; isTransportFailure is
 *                              the real one from src/domain/transport
 *                              (or the real sync.ts with `realSync: true`)
 *   ../src/lib/tripTracker  -> jest.fn stubs (expo-location has no node build),
 *                              or the REAL tracker with `realTripTracker`
 *                              (test-utils/fakeLocation for expo-location and
 *                              expo-task-manager, AsyncStorage's jest mock)
 *   expo-network            -> offline unless `online: true`
 *   ../src/device/bleTransport -> BleTransport constructs the next queued
 *                              FakeTransport, or a fresh default one - or,
 *                              with `ble`, the REAL BleTransport over a fake
 *                              iOS (test-utils/fakeBlePlx) as react-native-ble-plx
 *
 * Usage:
 *   const h = loadStore();
 *   const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
 *   await h.useApp.getState().connectTo({ id: 'p1', deviceId: null, name: 'x', rssi: null, kind: 'ble' }, null);
 *
 * ⚠️ EVERY CALL IS A FRESH APP. loadStore() runs jest.resetModules() first, so
 * the store, src/db's cached dbPromise and the shim's in-memory database are
 * all new - module-level state (the reconnect timer, the push mutex, the
 * autosync flag) cannot leak from one test into the next. Do NOT import
 * src/state/store or src/db at the top of a test file that uses this: that
 * copy belongs to a different registry and talks to a different database.
 * Use the `useApp` and `DB` this returns.
 *
 * ⚠️ TIMERS ARE REAL UNLESS THE TEST SAYS OTHERWISE. connectTo arms a 120 s
 * autosync interval and init() a 60 s network poll; with real timers they
 * outlive the test and jest reports an open handle. Call
 * `jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] })`
 * before loadStore() in any test that runs connectTo or init, and finish with
 * `await h.dispose()`.
 *
 * ⚠️ THE SHIM IS OWNED BY ANOTHER FILE AND REFERENCED BY PATH ONLY. The
 * factory below requires '../test-utils/expoSqliteShim' when expo-sqlite is
 * first loaded, not when this module is, so this file compiles and imports
 * without it. Its known differences from expo-sqlite are documented there.
 */

import { isTransportFailure } from '../src/domain/transport';
import { FakeTransport } from './fakeTransport';
import { FakeSupabase, supabaseModule } from './fakeSupabase';
import type { FakeLocation } from './fakeLocation';
import type { FakeIos } from './fakeBlePlx';

export interface StoreHarnessOptions {
  /** A FakeSupabase to serve supabase(); default null = cloud not configured. */
  cloud?: FakeSupabase | null;
  /** Use the real src/lib/sync.ts (against `cloud`) instead of a jest.fn. */
  realSync?: boolean;
  /** expo-network's isInternetReachable. Default false, so pushToCloud is a no-op. */
  online?: boolean;
  /**
   * Run the REAL src/lib/tripTracker against this fake iOS location stack
   * instead of the jest.fn stubs, so a store-level test sees what the phone
   * would: telemetry -> tracker -> geofence -> the next departure (E42). The
   * real module is `fakes.realTripTracker`, its storage `fakes.asyncStorage`.
   */
  realTripTracker?: FakeLocation;
  /**
   * E43: run the REAL src/device/bleTransport (and bleWatch) over this fake
   * iOS, which stands in for react-native-ble-plx and outlives the process -
   * so a test can terminate the app, relaunch it, and see what the phone
   * would. `fakes.transports` stays empty in this mode.
   */
  ble?: FakeIos;
  /**
   * AsyncStorage as it stood when the process started (`realTripTracker` or
   * `ble`): a relaunch carries the previous process's storage across, as the
   * phone does. Seeded before the store module loads.
   */
  storage?: Record<string, string>;
  /**
   * react-native's AppState.currentState as the process starts ('background'
   * for a launch iOS makes in the background). Set before the store loads.
   */
  appState?: 'active' | 'background' | 'inactive';
}

export interface StoreFakes {
  /** Every transport the store constructed through BleTransport, in order. */
  transports: FakeTransport[];
  /** The next `new BleTransport(id)` returns `t`. Returns `t`. */
  queueTransport(t: FakeTransport): FakeTransport;
  /** The BleTransport constructor mock; `.mock.calls[i][0]` is the peripheral id. */
  BleTransport: jest.Mock;
  /** src/lib/sync's syncToCloud (a jest.fn unless realSync). */
  syncToCloud: jest.Mock;
  /** The real tracker module when `realTripTracker` was given, else null. */
  realTripTracker: typeof import('../src/lib/tripTracker') | null;
  /** AsyncStorage's jest mock as the real tracker sees it (`realTripTracker` only), else null. */
  asyncStorage: {
    getItem(k: string): Promise<string | null>; setItem(k: string, v: string): Promise<void>;
    /** The mock's whole store, to carry into the next process (`storage`). */
    __INTERNAL_MOCK_STORAGE__?: Record<string, string>;
  } | null;
  tripTracker: {
    startTracking: jest.Mock; stopTracking: jest.Mock; tracking: jest.Mock;
    noteLinkLost: jest.Mock; noteLinkUp: jest.Mock;
    endDrive: jest.Mock; setReconnectHook: jest.Mock; forgetDevice: jest.Mock;
    /** E42: a live link to a parked board (AT_REST) - the tracker may move that car's geofence. */
    noteParkedLink: jest.Mock;
    /** E43: the cars this phone has armed a parked spot for (the standing request's target), and the session's board. */
    armedParkedEpochs: jest.Mock;
    sessionDeviceId: jest.Mock;
  };
  network: { getNetworkStateAsync: jest.Mock; online: boolean };
  /** The FakeSupabase behind supabase(), or null. */
  cloud: FakeSupabase | null;
  /**
   * The shim instance src/db opened, for `__failNextOpen(err)`. Typed loosely
   * because the shim module lives in another lane's file.
   */
  sqlite: any;
}

export interface StoreHarness {
  useApp: typeof import('../src/state/store').useApp;
  store: typeof import('../src/state/store');
  DB: typeof import('../src/db');
  fakes: StoreFakes;
  /** Disconnect, clear any fake timers, and release the transport. Never throws. */
  dispose(): Promise<void>;
}

/** The SyncResult the real syncToCloud returns when the cloud is not configured. */
const NOT_CONFIGURED = {
  pushed: { vehicles: 0, batteries: 0, cranks: 0, rollups: 0, alerts: 0, waveforms: 0, samples: 0, ocv: 0 },
  pulled: { vehicles: 0, cranks: 0, waveforms: 0, ocv: 0 },
  skipped: 'Cloud sync is not configured',
};

/** Did the last loadStore() register the realTripTracker location mocks? See loadStore. */
let harnessMockedLocation = false;
/** ...and the AsyncStorage mock (realTripTracker or ble)? */
let harnessMockedStorage = false;
/** ...and the fake ble-plx (ble)? */
let harnessMockedBle = false;

export function loadStore(opts: StoreHarnessOptions = {}): StoreHarness {
  jest.resetModules();

  const cloud = opts.cloud ?? null;
  const queued: FakeTransport[] = [];
  const transports: FakeTransport[] = [];

  // ⚠️ doMock, NOT mock. jest.mock is hoisted to the top of the file that
  // calls it and its factory may not close over local variables; these
  // factories must see this call's queue and options, and must be registered
  // after resetModules, so they are the non-hoisted form.
  jest.doMock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

  jest.doMock('../src/lib/supabase', () => supabaseModule(cloud));

  // ⚠️ realSync KEEPS THE SPY. The store calls whatever src/lib/sync exports,
  // so wrapping the real function in the module's own export is the only way
  // `fakes.syncToCloud` sees the calls the store makes. requireActual here
  // re-enters the store <-> sync import cycle the app already has; sync.ts
  // only touches useApp at call time, so the half-loaded store is fine.
  const syncToCloud: jest.Mock = opts.realSync
    ? jest.fn((...a: unknown[]) => (jest.requireActual('../src/lib/sync') as any).syncToCloud(...a))
    : jest.fn(async () => NOT_CONFIGURED);
  jest.doMock('../src/lib/sync', () => (opts.realSync
    ? { ...jest.requireActual('../src/lib/sync'), syncToCloud }
    : {
        isTransportFailure,
        syncToCloud,
        fetchCloudWaveform: jest.fn(async () => null),
      }));

  const tripTracker = {
    LOCATION_TASK: 'batterybuddy-location',
    startTracking: jest.fn(async () => {}),
    stopTracking: jest.fn(async () => {}),
    tracking: jest.fn(() => false),
    noteLinkLost: jest.fn(),
    noteLinkUp: jest.fn(),
    // Build 46: engine off ends the drive (and parks); the store hands the
    // tracker its reconnect for a drive started at the parked spot's geofence.
    endDrive: jest.fn(async () => {}),
    setReconnectHook: jest.fn(),
    forgetDevice: jest.fn(async () => {}),
    noteParkedLink: jest.fn(async () => 'rate-limited'),
    // E45: every frame tells the tracker whether the linked board says parked.
    noteBoardFrame: jest.fn(),
    armedParkedEpochs: jest.fn(async () => ({})),
    sessionDeviceId: jest.fn(() => null),
  };
  // ⚠️ A doMock OUTLIVES jest.resetModules(): it is the module REGISTRY that
  // resets, not the mock registry. So each mode undoes what the other mode
  // registered on an earlier loadStore() in the same file - and only that: a
  // test file's own hoisted jest.mock('expo-location') is left alone.
  const mockStorage = !!(opts.realTripTracker || opts.ble);
  if (opts.realTripTracker) {
    const fake = opts.realTripTracker;
    jest.dontMock('../src/lib/tripTracker');
    jest.doMock('expo-location', () => fake.location);
    jest.doMock('expo-task-manager', () => fake.taskManager);
    harnessMockedLocation = true;
  } else {
    if (harnessMockedLocation) {
      jest.dontMock('expo-location');
      jest.dontMock('expo-task-manager');
      harnessMockedLocation = false;
    }
    jest.doMock('../src/lib/tripTracker', () => tripTracker);
  }
  if (mockStorage) {
    jest.doMock('@react-native-async-storage/async-storage',
      () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
    harnessMockedStorage = true;
  } else if (harnessMockedStorage) {
    jest.dontMock('@react-native-async-storage/async-storage');
    harnessMockedStorage = false;
  }

  const network: StoreFakes['network'] = {
    online: !!opts.online,
    getNetworkStateAsync: jest.fn(async (): Promise<{ isConnected: boolean; isInternetReachable: boolean }> => ({
      isConnected: network.online,
      isInternetReachable: network.online,
    })),
  };
  jest.doMock('expo-network', () => ({ getNetworkStateAsync: network.getNetworkStateAsync }));

  const BleTransport = jest.fn((peripheralId: string) => {
    const t = queued.shift() ?? new FakeTransport({ id: peripheralId });
    transports.push(t);
    return t;
  });
  if (opts.ble) {
    const ios = opts.ble;
    jest.dontMock('../src/device/bleTransport');
    // The fake reads THIS process's AppState, so it can count what reaches a backgrounded app.
    jest.doMock('react-native-ble-plx', () => ios.module(() => {
      try {
        const s = (require('react-native').AppState as { currentState?: unknown }).currentState;
        return typeof s === 'string' ? s : 'active';
      } catch { return 'active'; }
    }));
    harnessMockedBle = true;
  } else {
    if (harnessMockedBle) { jest.dontMock('react-native-ble-plx'); harnessMockedBle = false; }
    jest.doMock('../src/device/bleTransport', () => ({
      BleTransport,
      BleScanner: jest.fn(),
      bleManager: jest.fn(),
    }));
  }
  if (opts.appState) (require('react-native').AppState as { currentState: unknown }).currentState = opts.appState;
  if (mockStorage && opts.storage) {
    const as = require('@react-native-async-storage/async-storage') as { __INTERNAL_MOCK_STORAGE__: Record<string, string> };
    as.__INTERNAL_MOCK_STORAGE__ = { ...opts.storage };
  }

  // Order matters only in that every doMock above precedes the first require.
  const store = require('../src/state/store') as typeof import('../src/state/store');
  const DB = require('../src/db') as typeof import('../src/db');
  const sqlite = require('expo-sqlite');
  const realTripTracker = opts.realTripTracker
    ? require('../src/lib/tripTracker') as typeof import('../src/lib/tripTracker')
    : null;
  const asyncStorage = mockStorage
    ? (require('@react-native-async-storage/async-storage') as any).default ?? require('@react-native-async-storage/async-storage')
    : null;

  const fakes: StoreFakes = {
    transports,
    queueTransport(t) { queued.push(t); return t; },
    BleTransport,
    syncToCloud,
    realTripTracker,
    asyncStorage,
    tripTracker,
    network,
    cloud,
    sqlite,
  };

  return {
    useApp: store.useApp,
    store,
    DB,
    fakes,
    async dispose() {
      // With a fake iOS the standing request would reconnect the moment the link went: let go as a user would,
      // then end the process (force-quit, so nothing is preserved for the next test).
      if (opts.ble) store.useApp.setState({ userDisconnected: true });
      try { await store.useApp.getState().disconnect(); } catch { /* already gone */ }
      if (opts.ble) opts.ble.terminate({ forceQuit: true });
      try { store.useApp.getState().stopReconnecting(); } catch { /* nothing scheduled */ }
      // Only meaningful under fake timers; harmless otherwise.
      try { jest.clearAllTimers(); } catch { /* real timers */ }
    },
  };
}
