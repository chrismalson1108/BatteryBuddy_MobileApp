/**
 * A waveform that failed once is asked for again while the board still holds
 * it, and a miss is reported rather than looking like nothing to fetch.
 *
 * ⚠️ THE LOSS WAS INVISIBLE. The wanted list came from the current batch, the
 * per-waveform catch said nothing, and vehicle/[id].tsx's alert mentions
 * waveforms only when the count is non-zero - so "no trace to fetch" and "the
 * 32 KB transfer dropped" rendered identically, and twelve cranks later the
 * trace was overwritten on the board (appA:APP-11, W2-059).
 */
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { FakeTransport, FAKE_DEVICE_ID } from '../test-utils/fakeTransport';
import { DEVICE_WAVEFORM_RING, wantedWaveforms } from '../src/domain/waveformRetry';
import type { CrankEvent, WaveformPoint } from '../src/device/contract';

describe('wantedWaveforms', () => {
  const seqs = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => from - i);

  test('the newest twelve, minus held, minus refused, oldest first', () => {
    expect(wantedWaveforms(seqs(20, 9), new Set([20, 19]), new Set([9])))
      .toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18]);
  });

  test('seqs beyond the ring are never requested, whatever order they arrive in', () => {
    // Twenty held cranks: only the newest twelve can still be on the board.
    const want = wantedWaveforms(seqs(30, 11).reverse(), new Set(), new Set());
    expect(want).toEqual(seqs(30, 19).reverse());
    expect(want.length).toBe(DEVICE_WAVEFORM_RING);
    expect(want).not.toContain(18);
  });

  test('nothing wanted when every trace is held', () => {
    expect(wantedWaveforms([3, 2, 1], new Set([1, 2, 3]), new Set())).toEqual([]);
  });

  test('the ring size is the firmware constant', () => {
    expect(DEVICE_WAVEFORM_RING).toBe(12);
  });
});

/* ---------------------------------------------------------------------- */

const tick = () => new Promise<void>((r) => setImmediate(r));
async function settle(n = 20) { for (let i = 0; i < n; i++) await tick(); }
const BLE = { id: 'p1', deviceId: null, name: 'BBUD-733A', rssi: null, kind: 'ble' as const };

function crank(seq: number): CrankEvent {
  return {
    seq, epochS: 1_790_000_000 + seq, uptimeMs: 1000 * seq, vRest: 12.5, vMin: 10.2, iPeak: -420,
    durationMs: 900, rInt: 0.0052, ccaEst: 500, tempC: 20, sampleCount: 400, flags: 0,
    bucketMs: 2, prePoints: 50, vMax: 14.0, iMax: 10, iAtVmin: -400, tVminMs: 100,
    tIpeakMs: 90, tRecoverMs: 400, tCatchMs: 300,
  } as CrankEvent;
}
const trace = (): WaveformPoint[] => [{ tMs: 0, volts: 12.5, amps: 0 }, { tMs: 2, volts: 10.2, amps: -400 }];

let h: StoreHarness;

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  FakeTransport.reset();
  h = loadStore();
});

afterEach(async () => {
  await h.dispose();
  jest.useRealTimers();
});

describe('sync() and the traces it asks for', () => {
  test('a trace whose download failed is requested again on the next sync, with no new cranks', async () => {
    // Connect against an empty board so the connect's own first sync has
    // nothing to fetch; the cranks appear afterwards.
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    await h.useApp.getState().connectTo(BLE, null);
    await settle();
    fake.cranks = [crank(17), crank(18)];
    fake.waveforms = new Map([[17, trace()], [18, trace()]]);
    let stall18 = true;
    fake.on('getWaveform', (seq) => {
      if (seq === 18 && stall18) throw new Error('Downloading waveform stalled');
      return fake.waveforms.get(seq)!;
    });

    // Sync 1: both summaries land, 17's trace lands, 18's transfer drops.
    fake.calls.getWaveform.length = 0;
    const r1 = await h.useApp.getState().sync();
    expect(fake.calls.getWaveform.map((a) => a[0])).toEqual([17, 18]);
    expect(r1.cranks).toBe(2);
    expect(r1.waveforms).toBe(1);
    expect(r1.waveformsMissed).toBe(1);
    // Re-pinned: the store now says "trace(s)", the word the vehicle screen's alert uses.
    expect(h.useApp.getState().autoSyncError ?? '').toMatch(/1 trace\(s\) could not be downloaded/);

    // Sync 2: no new cranks, but 18 is still missing on the phone and still
    // inside the board's ring - so it is asked for again. Before: the wanted
    // list came from this batch (empty), so 18 was never asked for again.
    stall18 = false;
    fake.calls.getWaveform.length = 0;
    const r2 = await h.useApp.getState().sync();
    expect(fake.calls.getWaveform.map((a) => a[0])).toEqual([18]);
    expect(r2.cranks).toBe(0);
    expect(r2.waveforms).toBe(1);
    expect(r2.waveformsMissed).toBe(0);
    expect((await h.DB.waveformSeqs(FAKE_DEVICE_ID)).has(18)).toBe(true);
  });

  test("a refusal with code 1 ('no crank with that seq') is not retried and not counted as missed", async () => {
    const { BulkRefusedError } = require('../src/device/bulkAssembler');
    const fake = h.fakes.queueTransport(new FakeTransport({
      id: 'p1',
      cranks: [crank(5), crank(6)],
      waveforms: new Map([[6, trace()]]),
    }));
    // 5 has rotated out of the board's ring: every request is refused.
    fake.on('getWaveform', (seq) => {
      if (seq === 5) throw new BulkRefusedError(1, 'waveform');
      return fake.waveforms.get(seq)!;
    });
    await h.useApp.getState().connectTo(BLE, null);
    await settle();

    fake.calls.getWaveform.length = 0;
    const r = await h.useApp.getState().sync();
    expect(r.waveformsMissed).toBe(0);
    expect(h.useApp.getState().autoSyncError).toBeNull();

    fake.calls.getWaveform.length = 0;
    await h.useApp.getState().sync();
    expect(fake.calls.getWaveform.map((a) => a[0])).not.toContain(5);
  });
});
