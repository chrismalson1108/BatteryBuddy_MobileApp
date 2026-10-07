/// <reference types="node" />
/**
 * R1 (field data 2026-10-06): connectInner called connectToDevice immediately,
 * with no wait for the adapter to report PoweredOn, unlike BleScanner.start.
 * A BleManager built on a background relaunch (the geofence/location task
 * waking the app) reports 'Unknown' for a moment, connectToDevice failed
 * "BluetoothLE is in unknown state", and autoConnectNearby swallowed it
 * silently - 6 times since 10-03, once losing the next drive too.
 *
 * Fake is deliberately separate from bleTransportRecovery.test.ts's (same
 * reason noted there: jest.mock factories cannot import a shared one), with
 * onStateChange support that one did not need.
 */
jest.mock('react-native-ble-plx', () => {
  class FakeDevice {
    id: any;
    constructor(id: any) { this.id = id; }
    async requestMTU() { return this; }
    async discoverAllServicesAndCharacteristics() { return this; }
    onDisconnected() { return { remove: () => {} }; }
    monitorCharacteristicForService() { return { remove: () => {} }; }
  }
  const devices = new Map();
  class BleManager {
    async connectToDevice(id: any) { const d = new FakeDevice(id); devices.set(id, d); return d; }
    cancelDeviceConnection() { return Promise.resolve(); }
    async state() { return (global as any).__bleState ?? 'PoweredOn'; }
    onStateChange(cb: (s: string) => void, emitCurrent: boolean) {
      (global as any).__stateListeners ??= [];
      (global as any).__stateListeners.push(cb);
      // ble-plx emits the current state asynchronously when requested.
      if (emitCurrent) Promise.resolve().then(() => {
        if ((global as any).__stateListeners?.includes(cb)) cb((global as any).__bleState);
      });
      return { remove: () => {
        const l = (global as any).__stateListeners;
        const i = l.indexOf(cb); if (i >= 0) l.splice(i, 1);
      } };
    }
  }
  return { BleManager, __devices: devices };
});

import { BleTransport } from '../src/device/bleTransport';

const mock = () => jest.requireMock('react-native-ble-plx') as any;
const emitState = (s: string) => {
  (global as any).__bleState = s;
  for (const cb of (global as any).__stateListeners ?? []) cb(s);
};

describe('connectInner waits (bounded) for PoweredOn before connectToDevice', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    (global as any).__bleState = 'PoweredOn';
    (global as any).__stateListeners = [];
    mock().__devices.clear();
  });
  afterEach(() => {
    jest.useRealTimers();
    expect((global as any).__stateListeners).toHaveLength(0);
    delete (global as any).__bleState;
    delete (global as any).__stateListeners;
  });

  it('connects immediately when already PoweredOn (no change for the common case)', async () => {
    const t = new BleTransport('d1');
    await t.connect();
    expect(mock().__devices.has('d1')).toBe(true);
  });

  it('a transient Unknown at a background relaunch resolves once the adapter catches up', async () => {
    (global as any).__bleState = 'Unknown';
    const t = new BleTransport('d2');
    const p = t.connect();
    await Promise.resolve();
    expect(mock().__devices.has('d2')).toBe(false);   // not yet - waiting on PoweredOn
    emitState('PoweredOn');
    await p;
    expect(mock().__devices.has('d2')).toBe(true);
  });

  it('gives up after the bound rather than hanging forever on a radio that never comes up', async () => {
    (global as any).__bleState = 'Unknown';
    const t = new BleTransport('d3');
    const p = t.connect();
    p.catch(() => {});
    await jest.advanceTimersByTimeAsync(5_000);
    await expect(p).rejects.toThrow(/unknown state/i);
    expect(mock().__devices.has('d3')).toBe(false);
  });

  it('Bluetooth turned off fails immediately, not after the bound', async () => {
    (global as any).__bleState = 'PoweredOff';
    const t = new BleTransport('d4');
    await expect(t.connect()).rejects.toThrow(/turned off/);
    expect(mock().__devices.has('d4')).toBe(false);
  });

  it('Resetting recovers without connecting early', async () => {
    (global as any).__bleState = 'Resetting';
    const t = new BleTransport('resetting');
    const p = t.connect();
    await jest.advanceTimersByTimeAsync(4_000);
    expect(mock().__devices.has('resetting')).toBe(false);
    emitState('PoweredOn');
    await p;
    expect(mock().__devices.has('resetting')).toBe(true);
  });

  it.each(['PoweredOff', 'Unsupported', 'Unauthorized'])('terminal transition %s cleans up the wait', async (s) => {
    (global as any).__bleState = 'Unknown';
    const t = new BleTransport('terminal');
    const p = t.connect(); p.catch(() => {});
    await jest.advanceTimersByTimeAsync(1);
    emitState(s);
    await expect(p).rejects.toThrow();
    expect(mock().__devices.has('terminal')).toBe(false);
  });

  it('an expired wait never connects late, but a new attempt can connect', async () => {
    (global as any).__bleState = 'Unknown';
    const t = new BleTransport('retry');
    const p = t.connect(); p.catch(() => {});
    await jest.advanceTimersByTimeAsync(5_000);
    await expect(p).rejects.toThrow();
    emitState('PoweredOn');
    await jest.advanceTimersByTimeAsync(1);
    expect(mock().__devices.has('retry')).toBe(false);
    await t.connect();
    expect(mock().__devices.has('retry')).toBe(true);
  });

  it('Unauthorized fails immediately with a permission message', async () => {
    (global as any).__bleState = 'Unauthorized';
    const t = new BleTransport('d5');
    await expect(t.connect()).rejects.toThrow(/permission/);
  });
});
