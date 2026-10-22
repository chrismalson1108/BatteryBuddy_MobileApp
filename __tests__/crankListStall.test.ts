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
    // Strictly later: the pass spans the 15 s stall, so a stamp moves the second-resolution value.
    expect(await h.DB.syncWatermark('device:sync_ok_at', DEV)).toBeGreaterThan(okBefore);

    const ev = await events(h);
    const restarted = ev.filter((e) => e.code === CRANK_RESTART_OK);
    expect(restarted).toHaveLength(1);
    expect(restarted[0].severity).toBe('info');
    expect(restarted[0].message).toMatch(/1 new crank event\b/);
    expect(restarted[0].message).toMatch(/^The crank list \(newer than seq 3\) stalled;/);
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
    // Worded from the first error: a first-frame timeout is not called a stall.
    const restarted = (await events(h)).filter((e) => e.code === CRANK_RESTART_OK);
    expect(restarted.map((e) => e.message)).toEqual([expect.stringMatching(/^The crank list \(newer than seq 3\) timed out before its first frame;/)]);
  });

  test('a GATT write timeout on the request is not treated as a stall: no restart, and the cause is what sync.failed names', async () => {
    const fake = await connectedWithHistory();
    const gatt = 'write 0000ff12-0000-1000-8000-00805f9b34fb timed out after 5000 ms';
    fake.on('listCranks', new Error(gatt));
    const { err } = await syncThrough(h);
    expect(fake.calls.listCranks.map((a) => a[0])).toEqual([3]);
    expect((err as Error)?.name).toBe('CrankListFailedError');
    expect((err as Error).message.startsWith(gatt)).toBe(true);
    const ev = await events(h);
    expect(ev.filter((e) => e.code === CRANK_RESTART_FAILED || e.code === CRANK_RESTART_OK)).toEqual([]);
    expect(ev.filter((e) => e.code === 'sync.failed').map((e) => e.message))
      .toEqual([expect.stringMatching(/^Downloading from the board failed: write 0000ff12/)]);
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

  test('a missed trace of a crank the phone already holds is still retried while the list fails', async () => {
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1' }));
    await h.useApp.getState().connectTo(BLE, null);
    await settle();
    fake.cranks = [crank(1), crank(2), crank(3)];
    fake.waveforms = new Map([[1, trace()], [2, trace()]]);     // crank 3's trace is missed
    const first = await h.useApp.getState().sync();
    expect(first.waveformsMissed).toBe(1);
    expect(acks(fake)).toEqual([]);
    expect(await h.DB.waveformSeqs(DEV)).not.toContain(3);
    fake.calls.getWaveform.length = 0;
    fake.calls.sendCommand.length = 0;

    // The board now has it, but the crank list stalls both ways (crank 4 waits on the board).
    fake.waveforms.set(3, trace());
    fake.cranks.push(crank(4));
    fake.waveforms.set(4, trace());
    fake.on('listCranks', new Error(STALLED));
    const { err } = await syncThrough(h);
    expect((err as Error)?.name).toBe('CrankListFailedError');
    expect(fake.calls.getWaveform.map((a) => a[0])).toEqual([3]);   // the held crank's retry; never 4
    expect(await h.DB.waveformSeqs(DEV)).toContain(3);
    expect(await h.DB.maxCrankSeq(DEV)).toBe(3);
    expect(acks(fake)).toEqual([]);
  });

  test('a later step that fails too: the one sync.failed row names the crank failure as well', async () => {
    const fake = await connectedWithHistory();
    fake.on('listCranks', new Error(STALLED));
    fake.on('getSamples', new Error('Reading the log: missing chunk 2'));
    const { err } = await syncThrough(h);
    expect((err as Error).message).toBe('Reading the log: missing chunk 2');
    const failed = (await events(h)).filter((e) => e.code === 'sync.failed');
    expect(failed).toHaveLength(1);
    expect(failed[0].message).toBe('Downloading from the board failed: Reading the log: missing chunk 2');
    expect(failed[0].detail).toContain(`The crank list had also failed: ${STALLED}`);
  });

  test('the crank-list mark cannot be written: the pass fails at the list, as before C1, and stores no sample', async () => {
    const fake = await connectedWithHistory();
    fake.on('listCranks', new Error(STALLED));
    fake.samples = samplesEndingNow(5);
    const real = h.DB.setSyncWatermark;
    const spy = jest.spyOn(h.DB, 'setSyncWatermark').mockImplementation(async (scope, id, w) => {
      if (scope === 'device:crank_list_incomplete') throw new Error('disk full');
      return real(scope, id, w);
    });
    try {
      const { err } = await syncThrough(h);
      expect((err as Error).message).toBe(STALLED);
      expect(fake.calls.getSamples).toEqual([]);
    } finally { spy.mockRestore(); }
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

/* ---- C5's count-gap check waits for the crank list (C1 review, block) ---- *
 * recheckCountGap refuses a connect count when the gap it rests on shows a
 * drive, a charge or a CRANK, and reads the cranks from the phone's table. A
 * stall proves the board holds a crank the phone does not, so judging the gap
 * in that pass would clear the gap-unverified mark over a gap with a crank in
 * it, and no later sync would look again. Synthetic: the socCountGapRecheck
 * setup (a 12-hour-seed count persisted at T0 - 10 h, a quiet parked log),
 * with one crank at T0 - 5 h that only the board holds. */
describe('B: the count\'s gap check is not judged without the gap\'s cranks', () => {
  const T0 = 1_800_000_000;
  const H = 3600;
  type Sample = LogSample & { flags: number };
  // The temperature moves by +/-0.125 C (C1 review round 2, note): a constant 21.5 C is a frozen run, and
  // every temperature-gated figure on the fleet path would be withheld for that reason alone.
  const quietLog = (): Sample[] => {
    const out: Sample[] = [];
    for (let t = T0 - 10 * H, i = 0; t <= T0 + 300; t += 600, i++) {
      out.push({ epochS: t, volts: 12.6, amps: -0.05, tempC: 21.5 + 0.125 * Math.sin(i / 3), soc: 0.9, flags: 0 });
    }
    return out;
  };

  async function persistedCountThenConnect(listFails: boolean): Promise<{ fake: FakeTransport; anchor: number | null }> {
    jest.setSystemTime((T0 - 10 * H) * 1000);
    const vid = await h.DB.createVehicle({ name: 'Car' });
    await h.DB.createBattery({ vehicle_id: vid, chemistry: 0, rated_ah: 50, rated_cca: 640 });
    await h.DB.upsertDevice({ device_id: DEV, vehicle_id: vid, transport: 'ble', peripheral_id: 'p1' });
    const est = require('../src/domain/estimation') as typeof import('../src/domain/estimation');
    const persist = require('../src/state/socPersist') as typeof import('../src/state/socPersist');
    const contract = require('../src/device/contract') as typeof import('../src/device/contract');
    const seeded = est.seedSocFromOcv({ epoch_s: T0 - 10 * H - 600, volts: 12.6, temp_c: 21.5, rested_s: 12 * H }, contract.Chemistry.Flooded, T0 - 10 * H)!;
    expect(seeded.count!.anchored).toBe(true);
    await persist.persistSocState(DEV, seeded, T0 - 10 * H);

    jest.setSystemTime(T0 * 1000);
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1', samples: quietLog() as never }));
    fake.cranks = [crank(1, { epochS: T0 - 5 * H })];
    fake.waveforms = new Map([[1, trace()]]);
    if (listFails) fake.on('listCranks', new Error(STALLED));
    await h.useApp.getState().connectTo(BLE, vid);
    await settle();
    // (connectTo's own first sync may already have run by here; with a working
    // list it has judged the gap, so the pre-check state is asserted only when
    // the list fails.)
    const c = h.useApp.getState().liveSoc!.count!;
    if (listFails) {
      expect(c.anchored).toBe(true);
      expect(c.gapUnverifiedFromS).toBe(T0 - 10 * H);   // installed, not shown before its check
    }
    return { fake, anchor: c.anchorEpochS };
  }

  test('control: the crank list lands, and the crank in the gap drops the count', async () => {
    await persistedCountThenConnect(false);
    const { err } = await syncThrough(h);
    expect(err).toBeNull();
    expect(await h.DB.maxCrankSeq(DEV)).toBe(1);
    expect(h.useApp.getState().liveSoc!.count!.anchored).toBe(false);
  });

  test('the list fails: the count stays withheld (mark kept); the next sync lands the crank and drops it', async () => {
    const persist = require('../src/state/socPersist') as typeof import('../src/state/socPersist');
    const { fake, anchor } = await persistedCountThenConnect(true);
    const r1 = await syncThrough(h);
    expect((r1.err as Error)?.name).toBe('CrankListFailedError');
    // The quiet log landed, but the gap was NOT judged on it.
    const c1 = h.useApp.getState().liveSoc!.count!;
    expect(c1.anchored).toBe(true);
    expect(c1.gapUnverifiedFromS).toBe(T0 - 10 * H);
    expect(await persist.loadGapUnverified(DEV, anchor)).toBe(T0 - 10 * H);

    // The board recovers: the crank lands, and the check that follows sees it.
    fake.on('listCranks', (since = 0) => fake.cranks.filter((c) => c.seq > since));
    const r2 = await syncThrough(h);
    expect(r2.err).toBeNull();
    expect(await h.DB.maxCrankSeq(DEV)).toBe(1);
    expect(h.useApp.getState().liveSoc!.count!.anchored).toBe(false);
  });
});


/* ---- The fleet path waits for the crank list too (C1 review round 2, block) ---- *
 * fleetCharge judges the persisted count's gap (and the 12-hour seed's, and the
 * engine stop) from the phone's crank table over the log, on every refresh -
 * the home card and the alert context read it. A pass whose list failed still
 * stores the log, so without the crank-list mark a quiet log read as "covered,
 * quiet, no crank" and the home card showed the count as measured over a crank
 * only the board held. Synthetic: a 12-hour-seed count persisted at T0 - 1 h
 * (short enough for the count to be shown at all), a quiet parked log whose
 * temperature moves (not a frozen run), and - in the stall cases - one crank at
 * T0 - 30 min that only the board holds. The home card is computed exactly as
 * VehicleCard computes it. */
describe('B: the home card\'s count is not judged without the gap\'s cranks either', () => {
  const T0 = 1_800_000_000;
  const H = 3600;
  type Sample = LogSample & { flags: number };
  const parkedLog = (): Sample[] => {
    const out: Sample[] = [];
    for (let t = T0 - 3 * H, i = 0; t <= T0 + 300; t += 600, i++) {
      out.push({ epochS: t, volts: 12.6, amps: -0.05, tempC: 21.5 + 0.125 * Math.sin(i / 3), soc: 0.9, flags: 0 });
    }
    return out;
  };

  async function oneHourCountThenConnect(o: { crankOnBoard: boolean; listFails: boolean }): Promise<FakeTransport> {
    jest.setSystemTime((T0 - H) * 1000);
    const vid = await h.DB.createVehicle({ name: 'Car' });
    await h.DB.createBattery({ vehicle_id: vid, chemistry: 0, rated_ah: 50, rated_cca: 640 });
    await h.DB.upsertDevice({ device_id: DEV, vehicle_id: vid, transport: 'ble', peripheral_id: 'p1' });
    const est = require('../src/domain/estimation') as typeof import('../src/domain/estimation');
    const persist = require('../src/state/socPersist') as typeof import('../src/state/socPersist');
    const contract = require('../src/device/contract') as typeof import('../src/device/contract');
    const seeded = est.seedSocFromOcv({ epoch_s: T0 - H - 600, volts: 12.6, temp_c: 21.5, rested_s: 12 * H }, contract.Chemistry.Flooded, T0 - H)!;
    expect(seeded.count!.anchored).toBe(true);
    await persist.persistSocState(DEV, seeded, T0 - H);

    jest.setSystemTime(T0 * 1000);
    const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1', samples: parkedLog() as never }));
    fake.cranks = o.crankOnBoard ? [crank(1, { epochS: T0 - 30 * 60 })] : [];
    fake.waveforms = new Map([[1, trace()]]);
    if (o.listFails) fake.on('listCranks', new Error(STALLED));
    await h.useApp.getState().connectTo(BLE, vid);
    await settle();
    return fake;
  }

  /** The home card's figure for this board, as VehicleCard builds it, from the fleet summary. */
  function homeCard() {
    const est = require('../src/domain/estimation') as typeof import('../src/domain/estimation');
    const soc = require('../src/domain/socCharge') as typeof import('../src/domain/socCharge');
    const contract = require('../src/device/contract') as typeof import('../src/device/contract');
    const s = h.useApp.getState().fleet.find((f) => f.device?.device_id === DEV)!;
    expect(s).toBeTruthy();
    const nowS2 = Math.floor(Date.now() / 1000);
    const ci = s.chargeInputs ?? null;
    const ls = s.lastSample;
    const fig = est.chargeFigure({
      socState: s.socState,
      reading: ls ? { epochS: ls.epoch_s, volts: ls.volts, amps: ls.amps, tempC: ls.temp_c, tempValid: s.tempValid !== false } : null,
      stopS: ls ? soc.stopForReading(ci?.stop, ls.epoch_s) : null,
      board: ci?.board ?? null,
      lastRest: s.lastRest
        ? { volts: s.lastRest.volts, tempC: s.lastRest.tempC, ageS: nowS2 - s.lastRest.epochS,
            restedS: s.lastRest.restedS ?? null, drivenSince: s.lastRest.drivenSince === true }
        : null,
      chemistry: s.battery?.chemistry ?? contract.Chemistry.Flooded,
      nowS: nowS2,
      battery: s.battery,
      cal: ci?.cal ?? (s.device ? { deviceId: s.device.device_id } : null),
    });
    return { fig, count: s.socState?.count ?? null, stop: ci?.stop ?? null };
  }

  test('control: no crank anywhere and the list lands - the fixture CAN show the count as measured', async () => {
    await oneHourCountThenConnect({ crankOnBoard: false, listFails: false });
    const { err } = await syncThrough(h);
    expect(err).toBeNull();
    const { fig, count } = homeCard();
    expect(count!.anchored).toBe(true);
    expect(fig.kind).toBe('measured');
    expect(fig.source).toBe('phone');
  });

  test('control: the crank list lands, and the crank in the gap drops the count from the home card', async () => {
    await oneHourCountThenConnect({ crankOnBoard: true, listFails: false });
    const { err } = await syncThrough(h);
    expect(err).toBeNull();
    expect(await h.DB.maxCrankSeq(DEV)).toBe(1);
    const { fig, count } = homeCard();
    expect(count?.anchored ?? false).toBe(false);
    expect(fig.kind).not.toBe('measured');
  });

  test('the list fails: the home card does not show the count over the crank only the board holds; the next sync drops it', async () => {
    const mark = require('../src/state/crankListMark') as typeof import('../src/state/crankListMark');
    const fake = await oneHourCountThenConnect({ crankOnBoard: true, listFails: true });
    const r1 = await syncThrough(h);
    expect((r1.err as Error)?.name).toBe('CrankListFailedError');
    expect(await h.DB.maxCrankSeq(DEV)).toBe(0);
    // The quiet log landed (the gap reads covered and quiet), yet:
    expect(await h.DB.countSamples(DEV, T0 - H, T0 + 600)).toBeGreaterThan(0);
    expect(await mark.crankTableCompleteTo(DEV)).not.toBeNull();
    const a = homeCard();
    expect(a.count?.anchored ?? false).toBe(false);
    expect(a.fig.kind).not.toBe('measured');
    // The engine stop is unknown while the table is incomplete (the 65-minute bound).
    expect(a.stop).toEqual({ stopS: null, asOfS: null });
    // A later refresh (the home screen on its own, a relaunch) still refuses.
    await h.useApp.getState().refreshFleet();
    expect(homeCard().fig.kind).not.toBe('measured');

    // The board recovers: the crank lands, the mark clears, and the count stays dropped.
    fake.on('listCranks', (since = 0) => fake.cranks.filter((c) => c.seq > since));
    const r2 = await syncThrough(h);
    expect(r2.err).toBeNull();
    expect(await h.DB.maxCrankSeq(DEV)).toBe(1);
    expect(await mark.crankTableCompleteTo(DEV)).toBeNull();
    const b = homeCard();
    expect(b.count?.anchored ?? false).toBe(false);
    expect(b.fig.kind).not.toBe('measured');
    expect(b.stop?.stopS).not.toBeNull();
  });

  test('the list fails with no crank on the board: still withheld (the stall alone says the table is incomplete), shown once a list lands', async () => {
    const fake = await oneHourCountThenConnect({ crankOnBoard: false, listFails: true });
    const r1 = await syncThrough(h);
    expect((r1.err as Error)?.name).toBe('CrankListFailedError');
    expect(homeCard().fig.kind).not.toBe('measured');
    fake.on('listCranks', (since = 0) => fake.cranks.filter((c) => c.seq > since));
    const r2 = await syncThrough(h);
    expect(r2.err).toBeNull();
    const { fig, count } = homeCard();
    expect(count!.anchored).toBe(true);
    expect(fig.kind).toBe('measured');
  });
});
