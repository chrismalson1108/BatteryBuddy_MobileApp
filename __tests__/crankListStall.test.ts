/**
 * C1 CRANK-STALL (live fault 2026-10-22, 441d644f733a): a stalled crank-list
 * download must not stop the board sync.
 *
 * The board's ListCranks(since) goes silent after its Header while it walks
 * the whole summary ring a second time, skipping everything at or below
 * `since` (Ble.cpp pumpBulk, 0.30.2-0.34.0). Past bleTransport's 15 s
 * between-frame limit the transfer fails "Reading crank events stalled", and
 * sync() used to throw there - before waveforms, estimator state, status,
 * samples, OCV and the ack. Now:
 *   A. a stall with since > 0 is re-listed ONCE from seq 0 and filtered back to
 *      seq > since (frames flow all the way when every summary is in the window);
 *   B. if the list still fails, the rest of the pass runs, the waveform pass, the
 *      ack and SYNC_OK are skipped, and the pass throws at its end.
 *
 * These are behaviour tests on fakes (FakeTransport for the store, a fake
 * react-native-ble-plx for the transport); no real-data pin.
 */
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { FAKE_DEVICE_ID, FakeTransport, fakeRawState } from '../test-utils/fakeTransport';
import { Command, type CrankEvent, type LogSample, type WaveformPoint } from '../src/device/contract';
// ⚠️ NO TOP-LEVEL IMPORT OF src/state or src/db (storeHarness's rule): that copy
// would belong to another module registry and another database. The helpers'
// own tests are in crankListFetch.test.ts; the codes are spelled out here.
const CRANK_RESTART_OK = 'sync.cranks_restarted';
const CRANK_RESTART_FAILED = 'sync.cranks_restart_failed';

const tick = () => new Promise<void>((r) => setImmediate(r));
async function settle(n = 20) { for (let i = 0; i < n; i++) await tick(); }
const BLE = { id: 'p1', deviceId: null, name: 'BBUD-733A', rssi: null, kind: 'ble' as const };
const DEV = FAKE_DEVICE_ID;
const STALLED = 'Reading crank events stalled';

function crank(seq: number, over: Partial<CrankEvent> = {}): CrankEvent {
  return {
    seq, epochS: 1_790_000_000 + seq, uptimeMs: 1000 * seq, vRest: 12.5, vMin: 10.2, iPeak: -420,
    durationMs: 900, rInt: 0.0052, ccaEst: 500, tempC: 20, sampleCount: 400, flags: 0,
    bucketMs: 2, prePoints: 50, vMax: 14.0, iMax: 10, iAtVmin: -400, tVminMs: 100,
    tIpeakMs: 90, tRecoverMs: 400, tCatchMs: 300, ...over,
  } as CrankEvent;
}
const trace = (): WaveformPoint[] => [{ tMs: 0, volts: 12.5, amps: 0 }, { tMs: 2, volts: 10.2, amps: -400 }];
const acks = (fake: FakeTransport) => fake.calls.sendCommand
  .filter((a) => a[0] === Command.SetAckedSeq)
  .map((a) => new DataView((a[1] as Uint8Array).buffer).getUint32(0, true));
const nowS = () => Math.floor(Date.now() / 1000);
function samplesEndingNow(n: number, stepS = 60): LogSample[] {
  const end = nowS() - 30;
  return Array.from({ length: n }, (_, i) => ({ epochS: end - (n - 1 - i) * stepS, volts: 12.6, amps: 0, tempC: 18, soc: null }));
}
/** The board goes quiet after its Header: the transport's own stall, 15 s later. */
const silentAfterHeader = () => new Promise<CrankEvent[]>((_, rej) => {
  setTimeout(() => rej(new Error(STALLED)), 15_000);
});
async function events(h: StoreHarness) {
  await settle();
  return h.DB.listAppEvents();
}
/** Run a sync to completion while fake time passes (the 15 s stall, the 1 s restart pause). */
type SyncOut = { cranks: number; samples: number; waveforms: number; waveformsMissed: number };
async function syncThrough(h: StoreHarness, ms = 40_000): Promise<{ ok: SyncOut | null; err: unknown }> {
  let result: SyncOut | null = null; let err: unknown = null; let done = false;
  const p = h.useApp.getState().sync().then((r) => { result = r; }, (e) => { err = e; }).finally(() => { done = true; });
  for (let t = 0; t < ms && !done; t += 1000) { await jest.advanceTimersByTimeAsync(1000); await settle(4); }
  await p;
  return { ok: result, err };
}

let h: StoreHarness;
beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  FakeTransport.reset();
  h = loadStore();
});
afterEach(async () => { await h.dispose(); jest.useRealTimers(); });

async function connectedWithHistory(): Promise<FakeTransport> {
  const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
  await h.useApp.getState().connectTo(BLE, null);
  await settle();
  fake.cranks = [crank(1), crank(2), crank(3)];
  fake.waveforms = new Map([[1, trace()], [2, trace()], [3, trace()]]);
  await h.useApp.getState().sync();
  expect(await h.DB.maxCrankSeq(DEV)).toBe(3);
  fake.calls.listCranks.length = 0;
  fake.calls.getWaveform.length = 0;
  fake.calls.sendCommand.length = 0;
  fake.calls.getSamples.length = 0;
  fake.calls.readStatus.length = 0;
  return fake;
}

describe('A: a stalled crank list is re-listed once from the start', () => {
  test('silent > 15 s after the header from seq 3, streaming from 0: the new crank is stored once and the sync completes', async () => {
    const fake = await connectedWithHistory();
    // Crank 4 waits at the END of the ring. A changed copy of crank 2 in the
    // full list proves an already-held record is never rewritten.
    fake.cranks = [crank(1), crank(2, { vMin: 9.0 }), crank(3), crank(4)];
    fake.waveforms.set(4, trace());
    fake.on('listCranks', (since = 0) => (since > 0 ? silentAfterHeader() : fake.cranks.filter((c) => c.seq > since)));
    const okBefore = await h.DB.syncWatermark('device:sync_ok_at', DEV);

    const { ok, err } = await syncThrough(h);
    expect(err).toBeNull();
    expect(ok!.cranks).toBe(1);
    expect(fake.calls.listCranks.map((a) => a[0])).toEqual([3, 0]);

    const held = await h.DB.listCranks(DEV, 100, null);
    expect(held.map((c) => c.seq).sort((a, b) => a - b)).toEqual([1, 2, 3, 4]);
    expect(held.find((c) => c.seq === 2)!.vMin).toBe(10.2);       // not rewritten
    // The new crank's trace was fetched (only its own: 1-3 are held), and the ack went.
    expect(fake.calls.getWaveform.map((a) => a[0])).toEqual([4]);
    expect(acks(fake)).toEqual([4]);
    expect(await h.DB.syncWatermark('device:sync_ok_at', DEV)).toBeGreaterThanOrEqual(okBefore);

    const ev = await events(h);
    const restarted = ev.filter((e) => e.code === CRANK_RESTART_OK);
    expect(restarted).toHaveLength(1);
    expect(restarted[0].severity).toBe('info');
    expect(restarted[0].message).toMatch(/1 new crank event\b/);
    expect(ev.filter((e) => e.code === 'sync.failed' || e.code === CRANK_RESTART_FAILED)).toEqual([]);
  });

  test('the first-frame timeout is restarted the same way', async () => {
    const fake = await connectedWithHistory();
    fake.cranks.push(crank(4));
    fake.waveforms.set(4, trace());
    fake.once('listCranks', new Error('Reading crank events timed out'));
    const { err } = await syncThrough(h);
    expect(err).toBeNull();
    expect(fake.calls.listCranks.map((a) => a[0])).toEqual([3, 0]);
    expect(await h.DB.maxCrankSeq(DEV)).toBe(4);
  });

  test('a first sync (since 0) is not restarted: there is nothing to skip', async () => {
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    await h.useApp.getState().connectTo(BLE, null);
    await settle();
    fake.calls.listCranks.length = 0;
    fake.on('listCranks', new Error(STALLED));
    const { err } = await syncThrough(h);
    expect((err as Error)?.name).toBe('CrankListFailedError');
    expect(fake.calls.listCranks.map((a) => a[0])).toEqual([0]);
  });
});

describe('B: a crank list that still fails does not cost the rest of the sync', () => {
  test('samples, estimator state and the OCV reading land; waveforms, the ack and SYNC_OK do not; next good sync stores nothing twice', async () => {
    const fake = await connectedWithHistory();
    fake.cranks.push(crank(4));
    fake.waveforms.set(4, trace());
    fake.samples = samplesEndingNow(30);
    const ocvAt = nowS() - 600;
    fake.rawState = fakeRawState({
      reboots: 3, stateSavedAt: ocvAt, lastOcvEpoch: ocvAt, lastOcvVolts: 12.62, lastOcvTempC: 18, lastOcvRestedS: 43200,
    });
    fake.on('listCranks', new Error(STALLED));
    const okBefore = await h.DB.syncWatermark('device:sync_ok_at', DEV);
    const samplesBefore = await h.DB.countSamples(DEV, 0, nowS() + 60);

    const { err } = await syncThrough(h);
    expect((err as Error)?.name).toBe('CrankListFailedError');
    expect((err as Error).message).toMatch(/^Reading crank events stalled \(crank list only/);
    expect(fake.calls.listCranks.map((a) => a[0])).toEqual([3, 0]);   // the one restart, then give up

    // Stored: what does not depend on the crank list.
    expect(await h.DB.countSamples(DEV, 0, nowS() + 60)).toBe(samplesBefore + 30);
    const est = await h.DB.latestEstimatorState(DEV);
    expect(est?.reboots).toBe(3);
    expect((await h.DB.listOcv(DEV)).map((r) => r.epoch_s)).toEqual([ocvAt]);
    expect(fake.calls.readStatus.length).toBeGreaterThan(0);
    // Skipped: what does.
    expect(await h.DB.maxCrankSeq(DEV)).toBe(3);
    expect(fake.calls.getWaveform).toEqual([]);
    expect(acks(fake)).toEqual([]);
    expect(await h.DB.syncWatermark('device:sync_ok_at', DEV)).toBe(okBefore);
    expect(await h.DB.syncWatermark('device:sync_failed_at', DEV)).toBeGreaterThan(0);
    // Logged once each: the sync's failure and the restart's.
    const ev = await events(h);
    expect(ev.filter((e) => e.code === 'sync.failed')).toHaveLength(1);
    expect(ev.find((e) => e.code === 'sync.failed')!.message).toMatch(/^Downloading from the board failed: Reading crank events stalled/);
    expect(ev.filter((e) => e.code === CRANK_RESTART_FAILED)).toHaveLength(1);
    expect(ev.filter((e) => e.code === CRANK_RESTART_OK)).toEqual([]);

    // The board recovers: the next sync stores the crank once, no sample or OCV row twice.
    fake.on('listCranks', (since = 0) => fake.cranks.filter((c) => c.seq > since));
    await jest.advanceTimersByTimeAsync(2000);
    const r2 = await syncThrough(h);
    expect(r2.err).toBeNull();
    expect(r2.ok!.cranks).toBe(1);
    expect(r2.ok!.samples).toBe(0);
    expect(await h.DB.countSamples(DEV, 0, nowS() + 60)).toBe(samplesBefore + 30);
    expect((await h.DB.listOcv(DEV)).map((r) => r.epoch_s)).toEqual([ocvAt]);
    expect((await h.DB.listCranks(DEV, 100, null)).map((c) => c.seq).sort((a, b) => a - b)).toEqual([1, 2, 3, 4]);
    expect(fake.calls.getWaveform.map((a) => a[0])).toEqual([4]);
    expect(acks(fake)).toEqual([4]);
    expect(await h.DB.syncWatermark('device:sync_ok_at', DEV)).toBeGreaterThan(0);
  });

  test('a dropped link during the crank list still fails the sync there, as before', async () => {
    const fake = await connectedWithHistory();
    fake.on('listCranks', new Error('Not connected'));
    const { err } = await syncThrough(h);
    expect((err as Error).message).toBe('Not connected');
    expect(fake.calls.listCranks.map((a) => a[0])).toEqual([3]);   // a link loss is not a stall
    expect(fake.calls.getSamples).toEqual([]);
  });

  test('a refusal (FRAME_ERROR) is not restarted, and the rest of the sync still runs', async () => {
    const fake = await connectedWithHistory();
    fake.on('listCranks', Object.assign(new Error('Reading crank events: the board refused (code 2)'), { name: 'BulkRefusedError', code: 2 }));
    fake.samples = samplesEndingNow(5);
    const { err } = await syncThrough(h);
    expect((err as Error)?.name).toBe('CrankListFailedError');
    expect(fake.calls.listCranks.map((a) => a[0])).toEqual([3]);
    expect(fake.calls.getSamples.length).toBe(1);
  });
});
