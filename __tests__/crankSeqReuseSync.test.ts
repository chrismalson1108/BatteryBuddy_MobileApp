/**
 * The store's half of the renumbered-board fix (src/domain/crankKey.ts): the
 * sync, its watermark and its traces, and "Recover missing starts from the
 * monitor" - over the REAL store, the REAL repository on the SQLite shim, and a
 * FakeTransport standing in for the board. The fixture is the real case
 * (crankSeqReuse.test.ts says how it was built); the last block is a synthetic
 * board with two numbering resets and nothing in common with it.
 */
import fixture from './fixtures/crank_seq_reuse_1c8f5733cfae.json';
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';
import { FakeTransport } from '../test-utils/fakeTransport';
import { Command, type CrankEvent, type Telemetry, type WaveformPoint } from '../src/device/contract';
import { ALL_CRANKS_SINCE, boardSeqOf, rekeyedSeq } from '../src/domain/crankKey';
import { BulkRefusedError } from '../src/device/bulkAssembler';

const tick = () => new Promise<void>((r) => setImmediate(r));
async function settle(n = 20) { for (let i = 0; i < n; i++) await tick(); }

/* ------------------------------------------------------------------ fixture */

type CloudRow = (typeof fixture.rows)[number];
const fromCloud = (r: CloudRow): CrankEvent => ({
  seq: r.seq, uptimeMs: r.uptime_ms, epochS: r.epoch_s, vRest: r.v_rest, vMin: r.v_min, iPeak: r.i_peak,
  durationMs: r.duration_ms, rInt: r.r_int, ccaEst: r.cca_est ?? 0, tempC: r.temp_c, sampleCount: r.sample_count,
  flags: r.flags, bucketMs: r.bucket_ms, prePoints: r.pre_points ?? 0, vMax: r.v_max, iMax: r.i_max,
  iAtVmin: r.i_at_vmin, tVminMs: r.t_vmin_ms, tIpeakMs: r.t_ipeak_ms, tRecoverMs: r.t_recover_ms, tCatchMs: r.t_catch_ms,
});
const OLD = fixture.rows.filter((r) => r.seq <= 11).map(fromCloud);
const LATER = fixture.rows.filter((r) => r.seq >= 12).map(fromCloud);
const BOOT_S = LATER[0].epochS! - Math.floor(LATER[0].uptimeMs / 1000);
const NEW_EPOCHS = [
  1793916960, 1793920200, 1793955600, 1793963400, 1793988000, 1794000000,
  1794042000, 1794060000, 1794078000, 1794128400, 1794150000,
];
const NEW: CrankEvent[] = NEW_EPOCHS.map((e, i) => ({
  ...OLD[i], seq: i + 1, epochS: e, uptimeMs: (e - BOOT_S) * 1000 + 417,
  vMin: +(OLD[i].vMin + 0.031).toFixed(3), iPeak: +(OLD[i].iPeak - 4.5).toFixed(1),
}));
const BOARD = [...NEW, ...LATER];
const DEV = fixture.device_id;
const rk = (c: CrankEvent) => rekeyedSeq(c.epochS, c.seq)!;

/** A distinct trace per BOARD seq, so a test can tell whose trace was saved. */
const traceOf = (boardSeq: number, era = 0): WaveformPoint[] =>
  [{ tMs: 0, volts: 12 + boardSeq / 1000 + era / 10, amps: 0 }, { tMs: 2, volts: 8 + boardSeq / 1000, amps: -800 }];
/** The board's flash ring keeps the newest twelve traces; asking for any other is FRAME_ERROR 1. */
function boardTraces(fake: FakeTransport, seqs: number[], era = 0) {
  fake.waveforms = new Map(seqs.map((s) => [s, traceOf(s, era)]));
  fake.on('getWaveform', (seq: number) => {
    const w = fake.waveforms.get(seq);
    if (!w) throw new BulkRefusedError(1, 'Downloading waveform');
    return w;
  });
}
const asked = (fake: FakeTransport) => fake.calls.getWaveform.map((a) => a[0] as number);
const listedFrom = (fake: FakeTransport) => fake.calls.listCranks.map((a) => a[0] as number);
const acks = (fake: FakeTransport) => fake.calls.sendCommand
  .filter((a) => a[0] === Command.SetAckedSeq)
  .map((a) => new DataView((a[1] as Uint8Array).buffer).getUint32(0, true));

let h: StoreHarness;
beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  FakeTransport.reset();
  h = loadStore();
});
afterEach(async () => { await h.dispose(); jest.useRealTimers(); });

const BLE = { id: 'p1', deviceId: null, name: 'BBUD-733A', rssi: null, kind: 'ble' as const };

/** Connected, with the phone holding `held` (synced from the board as it was), and every call log cleared. */
async function phoneHolding(held: CrankEvent[], deviceId = DEV): Promise<FakeTransport> {
  const fake = h.fakes.queueTransport(new FakeTransport({ id: 'p1', info: { deviceId } as any }));
  await h.useApp.getState().connectTo(BLE, null);
  await settle();
  expect(h.useApp.getState().activeDeviceId).toBe(deviceId);
  expect(h.useApp.getState().connection.phase).toBe('ready');
  fake.cranks = held;
  boardTraces(fake, held.map((c) => c.seq));
  await h.useApp.getState().sync();
  expect(await h.DB.maxCrankSeq(deviceId)).toBe(Math.max(...held.map((c) => c.seq)));
  for (const k of ['listCranks', 'getWaveform', 'sendCommand'] as const) fake.calls[k].length = 0;
  return fake;
}
/** The board's counter, without a telemetry frame (which would start an autosync of its own). */
const counter = (n: number) => h.useApp.setState({ telemetry: { ...(h.useApp.getState().telemetry ?? {}), crankCount: n } as Telemetry });
const all = async (dev = DEV) => h.DB.listCranksForSyncSince(dev, ALL_CRANKS_SINCE, 1000);

/* ---------------------------------------------------------------- sync */

describe('sync: a renumbered board\'s starts are stored, the watermark holds, and it stops refetching', () => {
  test('counter below the phone\'s newest: re-listed from 0, re-keyed, traces asked by the BOARD\'s seq', async () => {
    const fake = await phoneHolding(OLD);
    const before = await all();
    // Flashed: the board now holds its new #1-#3 only.
    fake.cranks = NEW.slice(0, 3);
    boardTraces(fake, [1, 2, 3], 1);
    counter(3);
    const r = await h.useApp.getState().sync();
    expect(listedFrom(fake)).toEqual([0]);
    expect(r.cranks).toBe(3);
    expect(await h.DB.maxCrankSeq(DEV)).toBe(11);
    const now = await all();
    for (const o of before) expect(now.find((c) => c.seq === o.seq)).toEqual(o);
    expect(now.filter((c) => c.seq < 0).map((c) => c.seq).sort()).toEqual(NEW.slice(0, 3).map(rk).sort());
    // The board was asked for #1-#3 by its own numbers; the traces sit under the re-keys.
    expect(asked(fake).sort()).toEqual([1, 2, 3]);
    for (const n of NEW.slice(0, 3)) {
      expect((await h.DB.getWaveform(DEV, rk(n)))!.map((p) => p.volts)[0]).toBe(+(12 + n.seq / 1000 + 0.1).toFixed(3));
    }
    // Nothing went under the OLD keys.
    for (const o of OLD.slice(0, 3)) expect((await h.DB.getWaveform(DEV, o.seq))!.map((p) => p.volts)[0]).toBe(+(12 + o.seq / 1000).toFixed(3));
    // Only what this pass listed is acked: 3, never 11.
    expect(acks(fake)).toEqual([3]);

    // The board goes on to #20. The counter is past 11 now; the probe from #10 sees a #11 the phone does not hold.
    fake.calls.listCranks.length = 0; fake.calls.getWaveform.length = 0; fake.calls.sendCommand.length = 0;
    fake.cranks = BOARD;
    boardTraces(fake, BOARD.slice(-12).map((c) => c.seq), 1);
    counter(20);
    const r2 = await h.useApp.getState().sync();
    expect(listedFrom(fake)).toEqual([10, 0]);
    expect(r2.cranks).toBe(17);                        // new #4-#11 and #12-#20
    expect(await h.DB.maxCrankSeq(DEV)).toBe(20);
    expect((await all()).length).toBe(31);
    expect(acks(fake)).toEqual([20]);

    // And then it is an ordinary board again: one summary past the probe, nothing stored, no refetch from 0.
    fake.calls.listCranks.length = 0; fake.calls.getWaveform.length = 0;
    const r3 = await h.useApp.getState().sync();
    expect(listedFrom(fake)).toEqual([19]);
    expect(r3.cranks).toBe(0);
    expect(asked(fake)).toEqual([]);
    expect((await all()).length).toBe(31);
  });

  test('a board that renumbered and recorded PAST the phone\'s newest between syncs is caught by the probe', async () => {
    const fake = await phoneHolding(OLD);
    fake.cranks = BOARD;
    boardTraces(fake, BOARD.slice(-12).map((c) => c.seq), 1);
    counter(20);   // 20 > 11: the backwards test alone would ask for "newer than 11" and lose new #1-#11 for good
    const r = await h.useApp.getState().sync();
    expect(listedFrom(fake)).toEqual([10, 0]);
    expect(r.cranks).toBe(20);
    const now = await all();
    expect(now.filter((c) => c.seq < 0).map((c) => boardSeqOf(c.seq)).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(await h.DB.maxCrankSeq(DEV)).toBe(20);
    // The newest twelve traces: re-keyed #9-#11 and #12-#20, each asked by the board's number.
    expect(asked(fake).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
    for (const n of NEW.slice(8)) expect(await h.DB.getWaveform(DEV, rk(n))).not.toBeNull();
    for (const n of NEW.slice(0, 8)) expect(await h.DB.getWaveform(DEV, rk(n))).toBeNull();   // rotated out: refused, not a miss
    expect(r.waveformsMissed).toBe(0);
  });

  test('an unchanged board: the probe summary is the crank the phone holds, so nothing changes', async () => {
    const fake = await phoneHolding(OLD);
    counter(11);
    const r = await h.useApp.getState().sync();
    expect(listedFrom(fake)).toEqual([10]);
    expect(r.cranks).toBe(0);
    expect((await all()).length).toBe(11);
  });
});

/* ------------------------------------------------------------ recovery */

describe('Recover missing starts from the monitor', () => {
  /** Luke's phone today: the old #1-#11, then #12-#20 synced normally with their traces; the new #1-#11 lost. */
  async function lukesPhone(): Promise<FakeTransport> {
    const fake = await phoneHolding([...OLD, ...LATER]);
    fake.cranks = BOARD;
    boardTraces(fake, BOARD.slice(-12).map((c) => c.seq), 1);   // board #9-#20
    counter(20);
    return fake;
  }

  test('on the real case it brings in exactly the 11 colliding starts, with the 3 traces the board still has', async () => {
    const fake = await lukesPhone();
    const before = await all();
    const markBefore = await h.DB.syncWatermark('cranks', DEV);
    const r = await h.useApp.getState().recoverMissingCranks();
    expect(r).toEqual({
      status: 'done', found: 11, withTraces: 3, newer: 0, unplaceable: 0,
      message: "Found 11 starts this phone didn't have; 3 with full traces.",
    });
    expect(listedFrom(fake)).toEqual([0]);
    const now = await all();
    expect(now).toHaveLength(31);
    for (const o of before) expect(now.find((c) => c.seq === o.seq)).toEqual(o);
    expect(now.filter((c) => !before.some((b) => b.seq === c.seq)).map((c) => c.seq).sort()).toEqual(NEW.map(rk).sort());
    // Traces by the BOARD's numbers, saved under the re-keys, and only the new #9-#11 had one left.
    expect(asked(fake).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    for (const n of NEW.slice(8)) {
      expect((await h.DB.getWaveform(DEV, rk(n)))!.map((p) => p.volts)[0]).toBe(+(12 + n.seq / 1000 + 0.1).toFixed(3));
    }
    // The watermark, the push mark and the board's ack are exactly as they were.
    expect(await h.DB.maxCrankSeq(DEV)).toBe(20);
    expect(await h.DB.syncWatermark('cranks', DEV)).toBe(markBefore);
    expect(acks(fake)).toEqual([]);
    expect(h.useApp.getState().syncProgress).toBeNull();
  });

  test('a second run finds nothing and asks for no trace', async () => {
    const fake = await lukesPhone();
    await h.useApp.getState().recoverMissingCranks();
    fake.calls.getWaveform.length = 0;
    const once = await all();
    const r = await h.useApp.getState().recoverMissingCranks();
    expect(r).toMatchObject({ status: 'done', found: 0, withTraces: 0, message: 'Nothing missing.' });
    expect(asked(fake)).toEqual([]);
    expect(await all()).toEqual(once);
    // And the next ordinary sync is a no-op too.
    fake.calls.listCranks.length = 0;
    const s = await h.useApp.getState().sync();
    expect(listedFrom(fake)).toEqual([19]);
    expect(s.cranks).toBe(0);
  });

  test('records above the phone\'s newest are left to the sync, so the watermark cannot move', async () => {
    const fake = await phoneHolding([...OLD, ...LATER.slice(0, 7)]);   // up to #18
    fake.cranks = BOARD;
    boardTraces(fake, BOARD.slice(-12).map((c) => c.seq), 1);
    const r = await h.useApp.getState().recoverMissingCranks();
    expect(r).toMatchObject({ status: 'done', found: 11, newer: 2 });
    expect(r.message).toBe("Found 11 starts this phone didn't have; 3 with full traces. 2 newer starts will come in with the next sync.");
    expect(await h.DB.maxCrankSeq(DEV)).toBe(18);
  });

  test('refuses cleanly when no monitor is connected', async () => {
    const r = await h.useApp.getState().recoverMissingCranks();
    expect(r).toEqual({ status: 'refused', message: expect.stringMatching(/^Connect to the monitor first/) });
    expect(h.useApp.getState().syncProgress).toBeNull();
  });

  test('refuses while a sync is running, and touches nothing', async () => {
    const fake = await lukesPhone();
    h.useApp.setState({ syncProgress: { fraction: 0.5, label: 'Downloading history' } });
    const r = await h.useApp.getState().recoverMissingCranks();
    expect(r).toEqual({ status: 'refused', message: 'A sync is running. Try again when it finishes.' });
    expect(listedFrom(fake)).toEqual([]);
    h.useApp.setState({ syncProgress: null });
  });

  test('a board that fails mid-list stores nothing and says why', async () => {
    const fake = await lukesPhone();
    fake.on('listCranks', new Error('Reading crank events stalled'));
    const before = await all();
    const r = await h.useApp.getState().recoverMissingCranks();
    expect(r).toEqual({ status: 'refused', message: expect.stringMatching(/^Could not read the monitor's starts: Reading crank events stalled/) });
    expect(await all()).toEqual(before);
    expect(h.useApp.getState().syncProgress).toBeNull();
  });
});

/* -------------------------------------------- a synthetic two-reset board */

describe('any board, any number of resets: a synthetic board renumbered twice without a format', () => {
  const OTHER = '0a1b2c3d4e5f';
  const T0 = 1_795_000_000;
  const mk = (era: number, seq: number): CrankEvent => ({
    ...OLD[0], seq, epochS: T0 + era * 10 * 86400 + seq * 3600, uptimeMs: 50_000 + era * 7_000 + seq * 1_000,
    vMin: 9 + era / 10 + seq / 100,
  });
  const A = [1, 2, 3, 4, 5].map((s) => mk(0, s));
  const B = [1, 2, 3, 4].map((s) => mk(1, s));
  const C = [1, 2, 3, 4, 5, 6].map((s) => mk(2, s));

  test('recovery stores both later eras under distinct keys, leaves #6 to the sync, and never moves the watermark', async () => {
    const fake = await phoneHolding(A, OTHER);
    // The ring still holds all three eras, oldest first; traces only for the current era's numbers.
    fake.cranks = [...A, ...B, ...C];
    boardTraces(fake, C.map((c) => c.seq), 2);
    const r = await h.useApp.getState().recoverMissingCranks();
    expect(r).toMatchObject({ status: 'done', found: 9, newer: 1, withTraces: 5 });
    const keys = (await all(OTHER)).map((c) => c.seq);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.filter((k) => k > 0).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);
    expect(keys.filter((k) => k < 0).sort()).toEqual([...B, ...C.slice(0, 5)].map(rk).sort());
    expect(await h.DB.maxCrankSeq(OTHER)).toBe(5);
    // The board's #1-#5 now mean era C: only C's re-keys were asked for and got a trace (era-2 volts).
    for (const c of C.slice(0, 5)) expect((await h.DB.getWaveform(OTHER, rk(c)))!.map((p) => p.volts)[0]).toBe(+(12 + c.seq / 1000 + 0.2).toFixed(3));
    for (const b of B) expect(await h.DB.getWaveform(OTHER, rk(b))).toBeNull();
    expect(asked(fake).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);

    // Again: nothing. Then the ordinary sync takes #6 and the watermark moves only then.
    expect(await h.useApp.getState().recoverMissingCranks()).toMatchObject({ found: 0, newer: 1 });
    counter(6);
    const s = await h.useApp.getState().sync();
    expect(s.cranks).toBe(1);
    expect(await h.DB.maxCrankSeq(OTHER)).toBe(6);
    expect((await all(OTHER)).length).toBe(15);
    expect(await h.useApp.getState().recoverMissingCranks()).toMatchObject({ found: 0, newer: 0, message: 'Nothing missing.' });
  });

  test('the sync alone, across both resets, also keeps every start', async () => {
    const fake = await phoneHolding(A, OTHER);
    fake.cranks = B.slice(0, 2); boardTraces(fake, [1, 2], 1); counter(2);
    await h.useApp.getState().sync();
    fake.cranks = B; boardTraces(fake, [1, 2, 3, 4], 1); counter(4);
    await h.useApp.getState().sync();
    fake.cranks = C.slice(0, 3); boardTraces(fake, [1, 2, 3], 2); counter(3);
    await h.useApp.getState().sync();
    fake.cranks = C; boardTraces(fake, C.map((c) => c.seq), 2); counter(6);
    await h.useApp.getState().sync();
    const keys = (await all(OTHER)).map((c) => c.seq);
    expect(keys.length).toBe(15);
    expect(new Set(keys).size).toBe(15);
    expect(await h.DB.maxCrankSeq(OTHER)).toBe(6);
    // A last pass changes nothing.
    fake.calls.listCranks.length = 0;
    expect((await h.useApp.getState().sync()).cranks).toBe(0);
    expect(listedFrom(fake)).toEqual([5]);
  });
});
