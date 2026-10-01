/// <reference types="node" />
/**
 * BleTransport against a fake react-native-ble-plx: the two recoveries a real
 * radio exercises and the store-level FakeTransport cannot, because it
 * replaces this class wholesale.
 *
 *  1. listCranks retries ONCE on FRAME_ERROR 4. Firmware 0.28+ refuses a
 *     ListCranks when a crank lands mid-listing (Ble.cpp metaRingStillAt),
 *     reusing the code getSamples has always retried. listCranks did not, so
 *     a start during a sync failed that sync's crank fetch outright.
 *  2. connectInner's failure path releases the link BEFORE it reports the
 *     error, as every withTimeout onExpire does (APP-01(e)). It only emitted
 *     'error' and rethrew: the OS link stayed up with a disconnect listener
 *     attached and `device` still set, so the store's drop handler - which
 *     runs on that phase - released a transport whose peripheral was still
 *     connected, and the next attempt raced it.
 *
 * The fake is the same shape as bulkAssembler.test.ts's, copied rather than
 * shared because jest.mock factories cannot import.
 */
jest.mock('react-native-ble-plx', () => {
  const sub = () => ({ remove: () => {} });
  class FakeDevice {
    monitors = new Map();
    writes: any[] = [];
    chars: any[] = [];
    reads = new Map();
    subs = 0;
    id: any;
    constructor(id: any) { this.id = id; }
    async requestMTU() { return this; }
    async discoverAllServicesAndCharacteristics() {
      const fail = (global as any).__discoverFails;
      if (fail) throw fail;
      return this;
    }
    onDisconnected() { this.subs++; return { remove: () => { this.subs--; } }; }
    monitorCharacteristicForService(_s: any, uuid: any, cb: any) {
      const fail = (global as any).__monitorFails;
      if (fail) throw fail;
      this.monitors.set(String(uuid).toLowerCase(), cb);
      return sub();
    }
    async writeCharacteristicWithResponseForService(_s: any, uuid: any, b64: any) {
      this.writes.push({ uuid: String(uuid).toLowerCase(), bytes: Array.from(Buffer.from(b64, 'base64')) });
      return {};
    }
    async writeCharacteristicWithoutResponseForService(_s: any, uuid: any, b64: any) {
      this.writes.push({ uuid: String(uuid).toLowerCase(), bytes: Array.from(Buffer.from(b64, 'base64')) });
      return {};
    }
    async readCharacteristicForService() { return { value: null }; }
    async characteristicsForService() { return []; }
    async cancelConnection() {}
  }
  const devices = new Map();
  const cancelled: any[] = [];
  class BleManager {
    async connectToDevice(id: any) { const d = new FakeDevice(id); devices.set(id, d); return d; }
    cancelDeviceConnection(id: any) { cancelled.push(id); return Promise.resolve(); }
    async state() { return 'PoweredOn'; }
  }
  return { BleManager, __devices: devices, __cancelled: cancelled };
});

import FW from './fixtures/firmware_vectors.json';
import { BleTransport } from '../src/device/bleTransport';
import { BulkRefusedError } from '../src/device/bulkAssembler';
import { GATT } from '../src/device/contract';
import { encodeBulkFrame } from '../src/device/codec';

const mock = () => jest.requireMock('react-native-ble-plx') as any;
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
const unhex = (s: string) => (s.match(/../g) ?? []).map((h) => parseInt(h, 16));
const frame = (type: number, xferId: number, chunkIndex: number, totalChunks: number, payload: number[] = []) =>
  b64(encodeBulkFrame({ type, xferId, chunkIndex, totalChunks, payload: new Uint8Array(payload) }));
const bulkCtrlWrites = (dev: any) => dev.writes.filter((w: any) => w.uuid === GATT.BULK_CTRL.toLowerCase());
const tick = async (n = 6) => { for (let i = 0; i < n; i++) await Promise.resolve(); };

async function connected(id: string) {
  const t = new BleTransport(id);
  await t.connect();
  t.contractVersion = 2;               // as readInfo would set it on a 0.28 board
  const dev = mock().__devices.get(id);
  const feed = async (...frames: string[]) => {
    for (const f of frames) dev.monitors.get(GATT.BULK_DATA.toLowerCase())!(null, { value: f });
    await tick();
  };
  return { t, dev, feed };
}

describe('listCranks: FRAME_ERROR 4 (a crank landed mid-listing) is retried once', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it('the retry succeeds: the list comes back and nothing is surfaced', async () => {
    const { t, dev, feed } = await connected('lc-1');
    const p = t.listCranks(0); p.catch(() => {});
    await tick();
    await feed(frame(0xff, 8, 0, 0, [4]));
    await tick();
    expect(bulkCtrlWrites(dev)).toHaveLength(2);        // the original request and its retry
    const rec = unhex(FW.vectors.crankRecord2.hex);
    await feed(frame(1, 9, 0, 1), frame(2, 9, 0, 1, rec), frame(3, 9, 1, 1));
    const cranks = await p;
    expect(cranks).toHaveLength(1);
    expect(cranks[0].seq).toBe(FW.vectors.crankRecord2.fields.seq);
  });

  it('a second FRAME_ERROR 4 is surfaced, typed, with no third request, and does not say "log"', async () => {
    const { t, dev, feed } = await connected('lc-2');
    const p = t.listCranks(0); p.catch(() => {});
    await tick();
    await feed(frame(0xff, 8, 0, 0, [4]));
    await tick();
    await feed(frame(0xff, 9, 0, 0, [4]));
    await expect(p).rejects.toThrow(BulkRefusedError);
    await expect(p).rejects.toThrow(/crank/i);
    await expect(p).rejects.not.toThrow(/\blog\b/i);
    expect(bulkCtrlWrites(dev)).toHaveLength(2);
  });

  it('a refusal that is not "retry once" (code 2) is NOT retried', async () => {
    const { t, dev, feed } = await connected('lc-3');
    const p = t.listCranks(0); p.catch(() => {});
    await tick();
    await feed(frame(0xff, 8, 0, 0, [2]));
    await expect(p).rejects.toThrow(BulkRefusedError);
    expect(bulkCtrlWrites(dev)).toHaveLength(1);
  });
});

describe('connectInner: a failure after the link is up releases it BEFORE the error phase', () => {
  afterEach(() => { delete (global as any).__monitorFails; delete (global as any).__discoverFails; });

  async function failingConnect(id: string) {
    const t = new BleTransport(id);
    const atError: { cancelled: boolean; device: unknown; subs: number }[] = [];
    t.onConnectionChange((s) => {
      if (s.phase !== 'error') return;
      const dev = mock().__devices.get(id);
      atError.push({
        cancelled: mock().__cancelled.includes(id),
        device: (t as any).device,
        subs: dev ? dev.subs : 0,
      });
    });
    await expect(t.connect()).rejects.toThrow();
    return { t, atError };
  }

  it('startTelemetry throwing (disconnect listener already attached): cancelled, listener removed, device null', async () => {
    (global as any).__monitorFails = new Error('monitor refused');
    const { atError } = await failingConnect('ci-1');
    expect(atError).toHaveLength(1);
    expect(atError[0]).toEqual({ cancelled: true, device: null, subs: 0 });
  });

  it('discovery throwing: the same order', async () => {
    (global as any).__discoverFails = new Error('discovery failed');
    const { atError } = await failingConnect('ci-2');
    expect(atError).toHaveLength(1);
    expect(atError[0]).toMatchObject({ cancelled: true, device: null });
  });
});
