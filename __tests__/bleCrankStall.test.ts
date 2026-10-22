/// <reference types="node" />
/**
 * C1 CRANK-STALL, at the real transport: BleTransport against a fake
 * react-native-ble-plx, with the board doing what 441d644f733a did on
 * 2026-10-22 - ListCranks(since > 0) sends its Header and then nothing while it
 * walks the summary ring, and ListCranks(0) streams.
 *
 *  - The real bulkTransfer fails that shape with the words crankListFetch's
 *    isCrankListStall recognises (pinned here, so a reworded error cannot
 *    silently disable the restart), after BULK_TIMEOUT_MS, and sends Abort.
 *  - listCranksRestartingOnStall then asks from 0; the aborted transfer's late
 *    frames are ignored, and the result is filtered back to seq > since.
 *
 * The BLE fake is bleTransportRecovery.test.ts's, copied because jest.mock
 * factories cannot import. Behaviour test; no real-data pin.
 */
jest.mock('react-native-ble-plx', () => {
  const sub = () => ({ remove: () => {} });
  class FakeDevice {
    monitors = new Map();
    writes: any[] = [];
    id: any;
    constructor(id: any) { this.id = id; }
    async requestMTU() { return this; }
    async discoverAllServicesAndCharacteristics() { return this; }
    onDisconnected() { return { remove: () => {} }; }
    monitorCharacteristicForService(_s: any, uuid: any, cb: any) {
      this.monitors.set(String(uuid).toLowerCase(), cb);
      return sub();
    }
    async writeCharacteristicWithResponseForService(_s: any, uuid: any, b64: any) {
      this.writes.push({ uuid: String(uuid).toLowerCase(), bytes: Array.from(Buffer.from(b64, 'base64')), resp: true });
      return {};
    }
    async writeCharacteristicWithoutResponseForService(_s: any, uuid: any, b64: any) {
      this.writes.push({ uuid: String(uuid).toLowerCase(), bytes: Array.from(Buffer.from(b64, 'base64')), resp: false });
      return {};
    }
    async readCharacteristicForService() { return { value: null }; }
    async characteristicsForService() { return []; }
    async cancelConnection() {}
  }
  const devices = new Map();
  class BleManager {
    async connectToDevice(id: any) { const d = new FakeDevice(id); devices.set(id, d); return d; }
    cancelDeviceConnection() { return Promise.resolve(); }
    async state() { return 'PoweredOn'; }
  }
  return { BleManager, __devices: devices };
});
jest.mock('../src/lib/eventLog', () => {
  const actual = jest.requireActual('../src/lib/eventLog');
  return { ...actual, logEvent: jest.fn(), logError: jest.fn() };
});

import FW from './fixtures/firmware_vectors.json';
import { BleTransport } from '../src/device/bleTransport';
import { BulkOp, GATT, SIZE } from '../src/device/contract';
import { crc16, encodeBulkFrame } from '../src/device/codec';
import { logEvent } from '../src/lib/eventLog';
import { CRANK_RESTART_OK, isCrankListStall, listCranksRestartingOnStall } from '../src/state/crankListFetch';

const mock = () => jest.requireMock('react-native-ble-plx') as any;
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
const unhex = (s: string) => (s.match(/../g) ?? []).map((h) => parseInt(h, 16));
const frame = (type: number, xferId: number, chunkIndex: number, totalChunks: number, payload: number[] = []) =>
  b64(encodeBulkFrame({ type, xferId, chunkIndex, totalChunks, payload: new Uint8Array(payload) }));
const bulkCtrl = (dev: any) => dev.writes.filter((w: any) => w.uuid === GATT.BULK_CTRL.toLowerCase());
const tick = async (n = 6) => { for (let i = 0; i < n; i++) await Promise.resolve(); };

/** The firmware's own crank record (firmware_vectors.json), re-numbered, CRC recomputed. */
function record(seq: number): number[] {
  const b = new Uint8Array(unhex(FW.vectors.crankRecord2.hex));
  expect(b.length).toBe(SIZE.CRANK_RECORD);
  const dv = new DataView(b.buffer);
  dv.setUint32(0, seq, true);
  dv.setUint16(b.length - 2, crc16(b, 0, b.length - 2), true);
  return Array.from(b);
}

async function connected(id: string) {
  const t = new BleTransport(id);
  await t.connect();
  t.contractVersion = 2;
  const dev = mock().__devices.get(id);
  const feed = async (...frames: string[]) => {
    for (const f of frames) dev.monitors.get(GATT.BULK_DATA.toLowerCase())!(null, { value: f });
    await tick();
  };
  return { t, dev, feed };
}

beforeEach(() => { jest.useFakeTimers(); (logEvent as jest.Mock).mockClear(); });
afterEach(() => { jest.useRealTimers(); });

test('header then 15 s of silence: "Reading crank events stalled", recognised as a stall, and the board is told to abort', async () => {
  const { t, dev, feed } = await connected('cs-1');
  const p = t.listCranks(100); p.catch(() => {});
  await tick();
  await feed(frame(1, 8, 0, 1));                 // Header: one chunk to come, then the silent walk
  await jest.advanceTimersByTimeAsync(14_999);
  expect(bulkCtrl(dev)).toHaveLength(1);
  await jest.advanceTimersByTimeAsync(1);
  let err: unknown = null;
  await p.catch((e) => { err = e; });
  expect((err as Error).message).toBe('Reading crank events stalled');
  expect(isCrankListStall(err)).toBe(true);
  const w = bulkCtrl(dev);
  expect(w).toHaveLength(2);
  expect(w[0].bytes[0]).toBe(BulkOp.ListCranks);
  expect(w[1].bytes[0]).toBe(BulkOp.Abort);
});

test('the restart from 0 streams, ignores the aborted transfer\'s tail, and keeps only seq > since', async () => {
  const { t, dev, feed } = await connected('cs-2');
  const p = listCranksRestartingOnStall((s, pr) => t.listCranks(s, pr), 100, 'dev');
  p.catch(() => {});
  await tick();
  await feed(frame(1, 8, 0, 1));
  await jest.advanceTimersByTimeAsync(15_000);   // the stall
  await jest.advanceTimersByTimeAsync(1_000);    // the restart pause
  await tick();
  const w = bulkCtrl(dev);
  expect(w.map((x: any) => x.bytes[0])).toEqual([BulkOp.ListCranks, BulkOp.Abort, BulkOp.ListCranks]);
  // The request args: since = 100, then since = 0 (u32 LE after the op byte).
  expect(new DataView(new Uint8Array(w[0].bytes).buffer).getUint32(1, true)).toBe(100);
  expect(new DataView(new Uint8Array(w[2].bytes).buffer).getUint32(1, true)).toBe(0);

  // The abandoned transfer's late chunk arrives first, then the full list
  // (99, 100 already held; 101 new) in two chunks.
  const all = [...record(99), ...record(100), ...record(101)];
  await feed(
    frame(2, 8, 0, 1, record(101)),
    frame(1, 9, 0, 2),
    frame(2, 9, 0, 2, all.slice(0, 128)),
    frame(2, 9, 1, 2, all.slice(128)),
    frame(3, 9, 2, 2),
  );
  const cranks = await p;
  expect(cranks.map((c) => c.seq)).toEqual([101]);
  expect((logEvent as jest.Mock).mock.calls.map((c) => c[0].code)).toEqual([CRANK_RESTART_OK]);
});
