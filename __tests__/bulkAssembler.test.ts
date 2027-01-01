/**
 * appA:APP-12 / cross:X-12. The first tests of decodeBulkFrame's consumer.
 *
 * The bulk channel is one NOTIFY characteristic shared by every transfer, and
 * the board finishes whatever it was streaming before it starts the next
 * request. So when the app abandons a transfer (a decode throw, a failed
 * request write, a stall) the NEXT subscriber receives the old transfer's tail
 * first - chunks 47..91 and an End, each with a valid CRC - and used to be
 * told "incomplete - missing chunk 0 of 45" about a transfer that was never
 * at fault. Capturing the xferId from "the first frame" is not enough, because
 * the first frame IS the stale one; the rules under test here are what
 * handles it (W1-022, W1-064).
 */
import {
  BulkAssembler, BulkRefusedError, bulkRefusalMessage,
} from '../src/device/bulkAssembler';
import { decodeBulkFrame, encodeBulkFrame, type BulkFrame } from '../src/device/codec';
import { BulkFrameType } from '../src/device/contract';

const F = (type: number, xferId: number, chunkIndex: number, totalChunks: number, payload: number[] = []): BulkFrame =>
  decodeBulkFrame(encodeBulkFrame({ type, xferId, chunkIndex, totalChunks, payload: new Uint8Array(payload) }));
const header = (x: number, total: number) => F(BulkFrameType.Header, x, 0, total);
const chunk = (x: number, i: number, bytes: number[]) => F(BulkFrameType.Chunk, x, i, 0, bytes);
const end = (x: number, total: number) => F(BulkFrameType.End, x, total, total);
const error = (x: number, code: number) => F(BulkFrameType.Error, x, 0, 0, [code]);

describe('a clean transfer', () => {
  it('Header, three chunks, End -> the concatenated payload', () => {
    const a = new BulkAssembler('Reading crank events', null);
    expect(a.feed(header(7, 3))).toEqual({ progress: 0 });
    expect(a.lockedXferId).toBe(7);
    expect(a.feed(chunk(7, 0, [1, 2]))?.progress).toBeCloseTo(1 / 3);
    expect(a.feed(chunk(7, 1, [3]))?.progress).toBeCloseTo(2 / 3);
    expect(a.feed(chunk(7, 2, [4, 5, 6]))?.progress).toBeCloseTo(1);
    const r = a.feed(end(7, 3));
    expect(Array.from(r?.done ?? [])).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('chunks may arrive out of order; the End assembles by index', () => {
    const a = new BulkAssembler('x', null);
    a.feed(header(1, 2));
    a.feed(chunk(1, 1, [9]));
    a.feed(chunk(1, 0, [8]));
    expect(Array.from(a.feed(end(1, 2))?.done ?? [])).toEqual([8, 9]);
  });
});

describe("the verifier's scenario: the previous transfer's tail arrives first", () => {
  it('abandoned xferId 6: Chunk(6, 47..91) and End(6) are silence, then xferId 7 assembles', () => {
    const a = new BulkAssembler('Downloading history', 6);
    for (let i = 47; i <= 91; i++) expect(a.feed(chunk(6, i, [i]))).toBeNull();
    // Today's bleTransport resolved/rejected HERE: expected was 0, total became
    // chunks.size = 45, chunks.get(0) was undefined -> 'missing chunk 0 of 45'.
    expect(a.feed(end(6, 92))).toBeNull();
    expect(a.staleFrames).toBe(46);
    expect(a.lockedXferId).toBeNull();

    expect(a.feed(header(7, 3))).toEqual({ progress: 0 });
    a.feed(chunk(7, 0, [10])); a.feed(chunk(7, 1, [11])); a.feed(chunk(7, 2, [12]));
    expect(Array.from(a.feed(end(7, 3))?.done ?? [])).toEqual([10, 11, 12]);
  });

  it('even a stale Header with the abandoned id does not lock', () => {
    const a = new BulkAssembler('x', 6);
    expect(a.feed(header(6, 45))).toBeNull();
    expect(a.lockedXferId).toBeNull();
    expect(a.feed(header(7, 1))).toEqual({ progress: 0 });
  });

  it('after the lock, frames from any other xferId are dropped', () => {
    const a = new BulkAssembler('x', null);
    a.feed(header(7, 1));
    expect(a.feed(chunk(8, 0, [99]))).toBeNull();
    expect(a.feed(end(8, 1))).toBeNull();
    a.feed(chunk(7, 0, [1]));
    expect(Array.from(a.feed(end(7, 1))?.done ?? [])).toEqual([1]);
  });

  it('Chunk and End before any Header are stale and dropped, with no abandoned id at all', () => {
    const a = new BulkAssembler('x', null);
    expect(a.feed(chunk(3, 41, [1]))).toBeNull();
    expect(a.feed(end(3, 42))).toBeNull();
    expect(a.staleFrames).toBe(2);
  });
});

describe('a second Header after the lock', () => {
  it('from another transfer is dropped: it cannot change how many chunks this one waits for', () => {
    const a = new BulkAssembler('x', null);
    a.feed(header(7, 2));
    a.feed(chunk(7, 0, [1]));
    // Taken as ours, this would make one chunk look like the whole record.
    expect(a.feed(header(8, 1))).toBeNull();
    expect([a.lockedXferId, a.expected, a.staleFrames]).toEqual([7, 2, 1]);
    expect(a.feed(end(7, 2))?.error?.message).toMatch(/missing chunk 1 of 2/);
  });

  it('for the same transfer is harmless: the chunks already here stay', () => {
    const a = new BulkAssembler('x', null);
    a.feed(header(7, 2));
    a.feed(chunk(7, 0, [1]));
    expect(a.feed(header(7, 2))).toEqual({ progress: 0 });
    a.feed(chunk(7, 1, [2]));
    expect(Array.from(a.feed(end(7, 2))?.done ?? [])).toEqual([1, 2]);
  });
});

describe('a gap is still a gap', () => {
  it('a missing chunk names the index and the total', () => {
    const a = new BulkAssembler('Downloading waveform', null);
    a.feed(header(2, 3));
    a.feed(chunk(2, 0, [1])); a.feed(chunk(2, 2, [3]));
    const r = a.feed(end(2, 3));
    expect(r?.error?.message).toMatch(/Downloading waveform incomplete .* missing chunk 1 of 3/);
    expect(r?.error).not.toBeInstanceOf(BulkRefusedError);
  });
});

describe('the device refusing a transfer', () => {
  it('Error(x=8, code 1) with no Header -> BulkRefusedError carrying code 1', () => {
    const a = new BulkAssembler('Downloading waveform', null);
    const r = a.feed(error(8, 1));
    expect(r?.error).toBeInstanceOf(BulkRefusedError);
    expect((r?.error as BulkRefusedError).code).toBe(1);
  });

  it('an Error with the abandoned xferId before a Header is stale', () => {
    const a = new BulkAssembler('x', 6);
    expect(a.feed(error(6, 2))).toBeNull();
  });

  it('after the lock, only an Error with the locked xferId counts', () => {
    const a = new BulkAssembler('x', null);
    a.feed(header(7, 2));
    expect(a.feed(error(9, 3))).toBeNull();
    expect((a.feed(error(7, 3))?.error as BulkRefusedError).code).toBe(3);
  });

  it('each code says what the caller may do: 1 and 3 never, 2 later, 4 once, and a code this app predates later', () => {
    // The firmware's Opcodes.h: 1 no such record, 2 no buffer free, 3 corrupt record, 4 the log moved. 9 is no code of its
    // own. That the app may try again later after 2 and 9 is the app's rule.
    expect([1, 2, 3, 4, 9].map((c) => new BulkRefusedError(c, 'x').retry)).toEqual(['never', 'later', 'never', 'once', 'later']);
  });

  it('each FRAME_ERROR code has the message the shared contract gives it', () => {
    // 1: no crank with that seq - a refusal, not a failure; the caller does not retry.
    expect(bulkRefusalMessage(1, 'Downloading waveform')).toMatch(/no crank|no record/i);
    expect(new BulkRefusedError(1, 'x').retry).toBe('never');
    // 2: no scratch buffer.
    expect(bulkRefusalMessage(2, 'x')).toMatch(/scratch/i);
    // 3: the record failed validation.
    expect(bulkRefusalMessage(3, 'x')).toMatch(/refused a corrupt record/i);
    expect(new BulkRefusedError(3, 'x').retry).toBe('never');
    // 4: the log ring moved under the transfer - retry once.
    expect(bulkRefusalMessage(4, 'x')).toMatch(/moved under/i);
    expect(new BulkRefusedError(4, 'x').retry).toBe('once');
    // Anything else: the old generic text, so a newer board's new code still reads.
    expect(bulkRefusalMessage(9, 'x')).toMatch(/code 9/);
  });
});

/* ====================================================================== *
 * bleTransport against a fake react-native-ble-plx device: what it WRITES
 * when a transfer is abandoned, and what it does not write when one succeeds.
 * ====================================================================== */
jest.mock('react-native-ble-plx', () => {
  const sub = () => ({ remove: () => {} });
  // No type annotations in here: babel-plugin-jest-hoist reads the parameter
  // names inside a function TYPE as out-of-scope variables and refuses them.
  class FakeDevice {
    monitors = new Map();
    writes: any[] = [];
    chars: any[] = [];
    reads = new Map();
    id: any;
    constructor(id: any) { this.id = id; }
    async requestMTU() { return this; }
    async discoverAllServicesAndCharacteristics() { return this; }
    onDisconnected() { return sub(); }
    monitorCharacteristicForService(_s: any, uuid: any, cb: any) {
      this.monitors.set(String(uuid).toLowerCase(), cb);
      return sub();
    }
    async writeCharacteristicWithResponseForService(_s: any, uuid: any, b64: any) {
      this.writes.push({ uuid: String(uuid).toLowerCase(), bytes: Array.from(Buffer.from(b64, 'base64')), response: true });
      return {};
    }
    async writeCharacteristicWithoutResponseForService(_s: any, uuid: any, b64: any) {
      this.writes.push({ uuid: String(uuid).toLowerCase(), bytes: Array.from(Buffer.from(b64, 'base64')), response: false });
      return {};
    }
    async readCharacteristicForService(_s: any, uuid: any) {
      const v = this.reads.get(String(uuid).toLowerCase());
      return { value: v ? Buffer.from(v).toString('base64') : null };
    }
    async characteristicsForService() { return this.chars.map((uuid: any) => ({ uuid })); }
    async cancelConnection() {}
  }
  const devices = new Map();
  class BleManager {
    async connectToDevice(id: any) { const d = new FakeDevice(id); devices.set(id, d); return d; }
    cancelDeviceConnection() {}
    async state() { return 'PoweredOn'; }
  }
  return { BleManager, __devices: devices };
});

import { BleTransport } from '../src/device/bleTransport';
import { BulkOp, GATT } from '../src/device/contract';
import { encodeBulkRequest } from '../src/device/codec';

const fakeDevices = (): Map<string, any> => (jest.requireMock('react-native-ble-plx') as any).__devices;
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
const frame = (type: number, xferId: number, chunkIndex: number, totalChunks: number, payload: number[] = []) =>
  b64(encodeBulkFrame({ type, xferId, chunkIndex, totalChunks, payload: new Uint8Array(payload) }));
const ABORT = Array.from(encodeBulkRequest(BulkOp.Abort));
const bulkCtrlWrites = (dev: any) => dev.writes.filter((w: any) => w.uuid === GATT.BULK_CTRL.toLowerCase());
const abortWrites = (dev: any) => bulkCtrlWrites(dev).filter((w: any) => w.bytes.join(',') === ABORT.join(','));
const tick = async (n = 6) => { for (let i = 0; i < n; i++) await Promise.resolve(); };

async function connected() {
  const t = new BleTransport('dev-1');
  await t.connect();
  const dev = fakeDevices().get('dev-1');
  const feed = async (...frames: string[]) => {
    for (const f of frames) dev.monitors.get(GATT.BULK_DATA.toLowerCase())!(null, { value: f });
    await tick();
  };
  return { t, dev, feed };
}

describe('bleTransport bulk transfers and BulkOp.Abort', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it('a successful transfer writes the request and nothing else to BULK_CTRL', async () => {
    const { t, dev, feed } = await connected();
    const p = t.getSamples(0, 100);
    await tick();
    await feed(frame(1, 7, 0, 1), frame(2, 7, 0, 1, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), frame(3, 7, 1, 1));
    const rows = await p;
    expect(rows).toHaveLength(1);
    expect(bulkCtrlWrites(dev)).toHaveLength(1);        // the Samples request
    expect(abortWrites(dev)).toHaveLength(0);
  });

  it("a stall writes Abort exactly once, without tearing the link down", async () => {
    const { t, dev, feed } = await connected();
    const phases: string[] = [];
    t.onConnectionChange((s) => phases.push(s.phase));
    const p = t.getSamples(0, 100); p.catch(() => {});
    await tick();
    await feed(frame(1, 9, 0, 3), frame(2, 9, 0, 3, [1]));
    await jest.advanceTimersByTimeAsync(15_001);
    await expect(p).rejects.toThrow(/stalled/);
    await tick();
    expect(abortWrites(dev)).toHaveLength(1);
    expect(abortWrites(dev)[0].response).toBe(false);   // write-without-response: a lost Abort never drops the link
    expect(phases).not.toContain('error');
  });

  it.each([
    ['crank list', (t: BleTransport) => t.listCranks(0), /Reading crank events timed out/],
    ['history', (t: BleTransport) => t.getSamples(0, 100), /Downloading history timed out/],
  ])('the %s waits 60 s for its first frame while the board counts (audit #4), then times out', async (_n, start, msg) => {
    const { t } = await connected();
    const p = start(t); p.catch(() => {});
    await tick();
    // Silent past the old 15 s budget: still waiting.
    await jest.advanceTimersByTimeAsync(45_000);
    let settled = false; p.then(() => { settled = true; }, () => { settled = true; });
    await tick();
    expect(settled).toBe(false);
    await jest.advanceTimersByTimeAsync(15_001);
    await expect(p).rejects.toThrow(msg);
  });

  it('a crank list that answers after 40 s of counting succeeds', async () => {
    const { t, feed } = await connected();
    const p = t.listCranks(0);
    await tick();
    await jest.advanceTimersByTimeAsync(40_000);
    await feed(frame(1, 4, 0, 0), frame(3, 4, 0, 0));
    await expect(p).resolves.toEqual([]);
  });

  it("the previous transfer's stale tail no longer fails the next one", async () => {
    const { t, dev, feed } = await connected();
    // Transfer A: Header 6 arrives, then a chunk decodes badly -> rejection.
    const a = t.getSamples(0, 100); a.catch(() => {});
    await tick();
    await feed(frame(1, 6, 0, 92));
    dev.monitors.get(GATT.BULK_DATA.toLowerCase())!(null, { value: b64(new Uint8Array([2, 6, 0, 1, 0, 92, 0, 1, 0xaa, 0xff, 0xff])) });
    await expect(a).rejects.toThrow(/CRC/);
    await tick();
    expect(abortWrites(dev)).toHaveLength(1);
    // Transfer B: the board finishes A's stream first (chunks 47..91, End 6),
    // then answers B with xferId 7.
    const b = t.getSamples(0, 100); b.catch(() => {});
    await tick();
    const stale: string[] = [];
    for (let i = 47; i <= 91; i++) stale.push(frame(2, 6, i, 92, [i]));
    stale.push(frame(3, 6, 92, 92));
    await feed(...stale);
    await feed(frame(1, 7, 0, 1), frame(2, 7, 0, 1, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), frame(3, 7, 1, 1));
    const rows = await b;
    expect(rows).toHaveLength(1);
    expect(abortWrites(dev)).toHaveLength(1);           // none added by the success
  });

  it('a device refusal (FRAME_ERROR) is typed and does NOT send Abort - the board already ended it', async () => {
    const { t, dev, feed } = await connected();
    const p = t.getWaveform(44); p.catch(() => {});
    await tick();
    await feed(frame(0xff, 8, 0, 0, [1]));
    await expect(p).rejects.toThrow(BulkRefusedError);
    await expect(p).rejects.toThrow(/no crank|no record/i);
    expect(abortWrites(dev)).toHaveLength(0);
  });

  it('FRAME_ERROR 4 (log moved under the transfer) is retried once, then surfaced', async () => {
    const { t, dev, feed } = await connected();
    const p = t.getSamples(0, 100); p.catch(() => {});
    await tick();
    await feed(frame(0xff, 8, 0, 0, [4]));
    await tick();
    expect(bulkCtrlWrites(dev)).toHaveLength(2);        // the retry's request
    await feed(frame(0xff, 9, 0, 0, [4]));
    await expect(p).rejects.toThrow(/moved under/);
    expect(bulkCtrlWrites(dev)).toHaveLength(2);        // and no third
  });
});

describe('readRawState: absent characteristic vs a frame the app cannot decode', () => {
  it('returns null ONLY when RAW_STATE is not published (firmware before 0.9.0)', async () => {
    const t = new BleTransport('dev-2');
    await t.connect();
    const dev = fakeDevices().get('dev-2');
    dev.chars = [GATT.DEVICE_INFO, GATT.TELEMETRY];
    expect(await t.readRawState()).toBeNull();
  });

  it('lets a ContractError propagate when the characteristic exists but the bytes do not decode', async () => {
    const t = new BleTransport('dev-3');
    await t.connect();
    const dev = fakeDevices().get('dev-3');
    dev.chars = [GATT.RAW_STATE];
    dev.reads.set(GATT.RAW_STATE.toLowerCase(), Array.from(new Uint8Array(124)));   // zero CRC against a zero frame... still fails length? no: CRC of zeros != 0
    await expect(t.readRawState()).rejects.toThrow(/RawState/);
  });
});
