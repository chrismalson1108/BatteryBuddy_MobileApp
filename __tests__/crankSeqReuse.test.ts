/// <reference types="node" />
/**
 * A board that restarts its crank numbering must never have a start dropped
 * because the phone already holds that number (src/domain/crankKey.ts).
 *
 * THE REAL CASE (fixtures/crank_seq_reuse_1c8f5733cfae.json): board
 * 1c8f5733cfae ("Luke v2.2") was USB-flashed on 2026-11-05 with a build that
 * moved and formatted LittleFS, so its numbering restarted at #1. The phone
 * and the cloud already held its #1-#11 (11-03 19:23Z to 11-05 16:39Z). The
 * board then recorded a NEW #1-#11 (11-05 22:16Z to 11-08), every one dropped
 * by INSERT OR IGNORE on (device_id, seq), and from #12 (11-08 18:58Z) the
 * numbers stopped colliding. The cloud's #1-#11 and #12-#20 are the real rows;
 * the lost #1-#11 never reached the cloud, so their times are modelled from
 * #12's uptime (the board booted at about 11-05 22:13:43Z) and the drives
 * between; their measurements are the old rows', lightly moved.
 *
 * Nothing here is specific to that board: the synthetic two-reset board at
 * the end runs the same code with no device id or seq in common.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import fixture from './fixtures/crank_seq_reuse_1c8f5733cfae.json';
import type { CrankEvent, WaveformPoint } from '../src/device/contract';
import {
  ALL_CRANKS_SINCE, SAME_CRANK_TOLERANCE_S, boardSeqOf, crankIdentityText, crankLabel, crankName, crankRef,
  currentKeyByBoardSeq, isRekeyed, placeCrank, rekeyEpochOf, rekeyedSeq, sameCrank,
} from '../src/domain/crankKey';
import { wantedWaveformKeys } from '../src/domain/waveformRetry';
import { recoverUnavailableReason, recoveryMessage } from '../src/domain/recoverStarts';
import { FakeSupabase, supabaseModule } from '../test-utils/fakeSupabase';

type Repo = typeof import('../src/db');

/* ------------------------------------------------------------------ fixture */

type CloudRow = (typeof fixture.rows)[number];
const fromCloud = (r: CloudRow): CrankEvent => ({
  seq: r.seq, uptimeMs: r.uptime_ms, epochS: r.epoch_s, vRest: r.v_rest, vMin: r.v_min, iPeak: r.i_peak,
  durationMs: r.duration_ms, rInt: r.r_int, ccaEst: r.cca_est ?? 0, tempC: r.temp_c, sampleCount: r.sample_count,
  flags: r.flags, bucketMs: r.bucket_ms, prePoints: r.pre_points ?? 0, vMax: r.v_max, iMax: r.i_max,
  iAtVmin: r.i_at_vmin, tVminMs: r.t_vmin_ms, tIpeakMs: r.t_ipeak_ms, tRecoverMs: r.t_recover_ms, tCatchMs: r.t_catch_ms,
});

/** The phone's #1-#11: the board's numbering before the flash, as the cloud holds them. */
const OLD = fixture.rows.filter((r) => r.seq <= 11).map(fromCloud);
/** #12-#20, after the flash, as the cloud holds them. */
const LATER = fixture.rows.filter((r) => r.seq >= 12).map(fromCloud);
/** #12's epoch less its uptime: when the board booted after the flash. */
const BOOT_S = LATER[0].epochS! - Math.floor(LATER[0].uptimeMs / 1000);
/** The lost starts, 11-05 22:16Z to 11-08 15:00Z: before #12, after the boot. */
const NEW_EPOCHS = [
  1793916960, 1793920200, 1793955600, 1793963400, 1793988000, 1794000000,
  1794042000, 1794060000, 1794078000, 1794128400, 1794150000,
];
const NEW: CrankEvent[] = NEW_EPOCHS.map((e, i) => ({
  ...OLD[i], seq: i + 1, epochS: e, uptimeMs: (e - BOOT_S) * 1000 + 417,
  vMin: +(OLD[i].vMin + 0.031).toFixed(3), iPeak: +(OLD[i].iPeak - 4.5).toFixed(1),
}));
/** What the board lists now: its whole ring, oldest first. */
const BOARD = [...NEW, ...LATER];
const DEV = fixture.device_id;

/** A distinct trace per BOARD seq, so a test can tell whose trace was saved. */
const traceOf = (boardSeq: number): WaveformPoint[] =>
  [{ tMs: 0, volts: 12 + boardSeq / 1000, amps: 0 }, { tMs: 2, volts: 8 + boardSeq / 1000, amps: -800 }];

function freshRepo(): Repo {
  let DB!: Repo;
  jest.isolateModules(() => { DB = require('../src/db'); });
  return DB;
}

/* ------------------------------------------------------------- the rule */

describe('crankKey: the same-crank rule and the key', () => {
  test('the fixture is what the report says: 11 collisions, then 9 that do not', () => {
    expect(OLD.map((c) => c.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(LATER.map((c) => c.seq)).toEqual([12, 13, 14, 15, 16, 17, 18, 19, 20]);
    expect(new Date(OLD[10].epochS! * 1000).toISOString()).toBe('2026-11-05T16:39:59.000Z');
    expect(new Date(LATER[0].epochS! * 1000).toISOString()).toBe('2026-11-08T18:58:31.000Z');
    expect(new Date(NEW[0].epochS! * 1000).toISOString()).toBe('2026-11-05T22:16:00.000Z');
    expect(NEW_EPOCHS.every((e) => e > BOOT_S && e < LATER[0].epochS!)).toBe(true);
  });

  test('the key round-trips, is negative, and is exact in a JS number', () => {
    const k = rekeyedSeq(NEW[10].epochS, 11)!;
    expect(k).toBe(-(1794150000 * 1_000_000 + 11));
    expect(isRekeyed(k)).toBe(true);
    expect(boardSeqOf(k)).toBe(11);
    expect(rekeyEpochOf(k)).toBe(1794150000);
    expect(Number.isSafeInteger(k)).toBe(true);
    // The largest a u32 epoch can make it is still exact.
    expect(Number.isSafeInteger(rekeyedSeq(0xffffffff, 999_999)!)).toBe(true);
    expect(boardSeqOf(12)).toBe(12);
    expect(rekeyEpochOf(12)).toBeNull();
  });

  test('no key without a wall-clock time or for a board seq too large to encode', () => {
    expect(rekeyedSeq(null, 3)).toBeNull();
    expect(rekeyedSeq(0, 3)).toBeNull();
    expect(rekeyedSeq(5000, 3)).toBeNull();            // an uptime, not an epoch
    expect(rekeyedSeq(1_794_000_000, 1_000_000)).toBeNull();
    expect(rekeyedSeq(1_794_000_000.5, 3)).toBeNull();
  });

  test(`the tolerance is ${SAME_CRANK_TOLERANCE_S} s either way; uptime decides a re-stamp of any size`, () => {
    const a = { seq: 4, epochS: 1_794_000_000, uptimeMs: 1000 };
    expect(sameCrank(a, { seq: 4, epochS: a.epochS + SAME_CRANK_TOLERANCE_S, uptimeMs: 9 })).toBe('same');
    expect(sameCrank(a, { seq: 4, epochS: a.epochS - SAME_CRANK_TOLERANCE_S, uptimeMs: 9 })).toBe('same');
    expect(sameCrank(a, { seq: 4, epochS: a.epochS + SAME_CRANK_TOLERANCE_S + 1, uptimeMs: 9 })).toBe('different');
    // Firmware that stamped the transfer time: days apart, same capture uptime.
    expect(sameCrank(a, { seq: 4, epochS: a.epochS + 3 * 86400, uptimeMs: 1000 })).toBe('same');
    // No time on one side: the uptime says it.
    expect(sameCrank(a, { seq: 4, epochS: null, uptimeMs: 2000 })).toBe('different');
    expect(sameCrank(a, { seq: 4, epochS: null, uptimeMs: 1000 })).toBe('same');
    // Nothing to compare: unknown (kept as before, but counted).
    expect(sameCrank({ seq: 4, epochS: null, uptimeMs: 0 }, { seq: 4, epochS: null, uptimeMs: 5 })).toBe('unknown');
  });

  test('placeCrank: held, own slot, re-key, a mirror re-key kept, and the unplaceable reported', () => {
    const held = [{ seq: 1, epochS: OLD[0].epochS, uptimeMs: OLD[0].uptimeMs }];
    expect(placeCrank(OLD[0], held)).toEqual({ action: 'held', key: 1, unverified: false });
    expect(placeCrank(NEW[0], held)).toEqual({ action: 'insert', key: rekeyedSeq(NEW[0].epochS, 1), rekeyed: true });
    expect(placeCrank(NEW[1], held)).toEqual({ action: 'insert', key: 2, rekeyed: false });   // slot 2 is free
    const k = rekeyedSeq(NEW[0].epochS, 1)!;
    expect(placeCrank({ ...NEW[0], seq: k }, held)).toEqual({ action: 'insert', key: k, rekeyed: true });
    expect(placeCrank({ ...NEW[0], seq: k }, [...held, { seq: k, epochS: NEW[0].epochS, uptimeMs: NEW[0].uptimeMs }]))
      .toEqual({ action: 'held', key: k, unverified: false });
    expect(placeCrank({ seq: 1, epochS: null, uptimeMs: 77 }, held).action).toBe('unplaceable');
  });

  test('the crank a board seq currently means is the newest start sharing it', () => {
    const k1 = rekeyedSeq(NEW[0].epochS, 1)!;
    const m = currentKeyByBoardSeq([
      { seq: 1, epochS: OLD[0].epochS }, { seq: k1, epochS: NEW[0].epochS }, { seq: 12, epochS: LATER[0].epochS },
    ]);
    expect(m.get(1)).toBe(k1);
    expect(m.get(12)).toBe(12);
    // A re-key beats a plain row with no time: it was stored because that slot was taken.
    expect(currentKeyByBoardSeq([{ seq: 3, epochS: null }, { seq: -(1_794_000_000 * 1e6 + 3), epochS: 1_794_000_000 }]).get(3))
      .toBe(-(1_794_000_000 * 1e6 + 3));
  });

  test('screens and sentences: a plain crank keeps its number; a re-key is named by its time', () => {
    expect(crankLabel({ seq: 12, epochS: 1 })).toBe('#12');
    expect(crankName({ seq: 12, epochS: 1 })).toBe('12');
    expect(crankRef({ seq: 12 })).toBe('crank #12');
    expect(crankIdentityText({ seq: 12 })).toBe('Event #12');
    const k = rekeyedSeq(NEW[2].epochS, 3)!;
    expect(crankLabel({ seq: k, epochS: NEW[2].epochS })).not.toMatch(/#|-/);
    expect(crankLabel({ seq: k, epochS: NEW[2].epochS })).toBe(
      new Date(NEW[2].epochS! * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }));
    expect(crankRef({ seq: k, epochS: NEW[2].epochS })).toMatch(/^the crank of /);
    expect(crankIdentityText({ seq: k })).toBe('Board #3 after the monitor restarted its numbering');
  });

  test('wanted traces: oldest start first, never a numeric sort on a negative key', () => {
    const k9 = rekeyedSeq(NEW[8].epochS, 9)!;
    const got = wantedWaveformKeys([
      { key: 20, boardSeq: 20, epochS: LATER[8].epochS },
      { key: k9, boardSeq: 9, epochS: NEW[8].epochS },
      { key: 12, boardSeq: 12, epochS: LATER[0].epochS },
    ], new Set([12]), new Set());
    expect(got.map((c) => c.key)).toEqual([k9, 20]);
  });
});

/* ------------------------------------------------------ the repository */

describe('DB.placeCranks on the real case', () => {
  async function phoneWithOld(): Promise<Repo> {
    const DB = freshRepo();
    expect(await DB.insertCranks(DEV, null, OLD)).toBe(11);
    return DB;
  }
  const rows = async (DB: Repo) => DB.listCranksForSyncSince(DEV, ALL_CRANKS_SINCE, 1000);

  test('the old 11 are untouched, the new 11 are re-keyed, #12-#20 are stored as they are, the watermark is 20', async () => {
    const DB = await phoneWithOld();
    const before = await rows(DB);
    const r = await DB.placeCranks(DEV, null, BOARD);
    expect(r.inserted).toHaveLength(20);
    expect(r.held).toHaveLength(0);
    expect(r.unplaceable).toEqual([]);

    const after = await rows(DB);
    expect(after).toHaveLength(31);
    for (const o of before) expect(after.find((c) => c.seq === o.seq)).toEqual(o);   // byte for byte
    const rekeyed = after.filter((c) => c.seq < 0);
    expect(rekeyed.map((c) => boardSeqOf(c.seq)).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    for (const n of NEW) {
      const c = after.find((x) => x.seq === rekeyedSeq(n.epochS, n.seq))!;
      expect(c.epochS).toBe(n.epochS);
      expect(c.vMin).toBe(n.vMin);
    }
    expect(after.filter((c) => c.seq >= 12).map((c) => c.seq)).toEqual([12, 13, 14, 15, 16, 17, 18, 19, 20]);
    expect(await DB.maxCrankSeq(DEV)).toBe(20);
  });

  test('re-listing everything again changes nothing', async () => {
    const DB = await phoneWithOld();
    await DB.placeCranks(DEV, null, BOARD);
    const once = await rows(DB);
    const again = await DB.placeCranks(DEV, null, [...OLD, ...BOARD]);
    expect(again.inserted).toEqual([]);
    expect(again.held).toHaveLength(31);
    expect(again.unverified).toBe(0);
    expect(await rows(DB)).toEqual(once);
  });

  test('a second phone derives the identical keys', async () => {
    const a = await phoneWithOld();
    const b = await phoneWithOld();
    await a.placeCranks(DEV, null, BOARD);
    // The second phone hears the board in another order and in two batches.
    await b.placeCranks(DEV, null, [...BOARD].reverse().slice(0, 7));
    await b.placeCranks(DEV, null, BOARD);
    expect((await rows(b)).map((c) => c.seq)).toEqual((await rows(a)).map((c) => c.seq));
  });

  test('a re-listed crank whose stamp moved within the tolerance is not duplicated; one past it is a different start', async () => {
    const DB = await phoneWithOld();
    await DB.placeCranks(DEV, null, BOARD);
    const moved = { ...NEW[4], epochS: NEW[4].epochS! + 90, uptimeMs: NEW[4].uptimeMs + 5 };
    const r = await DB.placeCranks(DEV, null, [moved, { ...OLD[4], epochS: OLD[4].epochS! - SAME_CRANK_TOLERANCE_S }]);
    expect(r.inserted).toEqual([]);
    expect(r.held.map((h) => h.key)).toEqual([rekeyedSeq(NEW[4].epochS, 5), 5]);
    // Past the tolerance with a different uptime: a third start that also used #5.
    const third = { ...NEW[4], epochS: NEW[4].epochS! + SAME_CRANK_TOLERANCE_S + 1, uptimeMs: 1 };
    const r2 = await DB.placeCranks(DEV, null, [third]);
    expect(r2.inserted.map((i) => i.key)).toEqual([rekeyedSeq(third.epochS, 5)]);
  });

  test('re-keyed cranks reach the screens\' reads, the export\'s read and the trace candidates', async () => {
    const DB = await phoneWithOld();
    await DB.placeCranks(DEV, null, BOARD);
    expect((await DB.listCranks(DEV, 100)).length).toBe(31);
    // Newest first by time: the lost starts sit between the old #11 and #12.
    const byTime = (await DB.listCranks(DEV, 100)).map((c) => c.epochS!);
    expect(byTime).toEqual([...byTime].sort((x, y) => y - x));
    // The newest twelve the board holds traces for are its #9-#20: the re-keyed #9-#11 and #12-#20.
    const cands = await DB.waveformCandidates(DEV, 12);
    const k = (n: number) => rekeyedSeq(NEW[n - 1].epochS, n)!;
    expect(cands.filter((c) => c.key < 0).map((c) => c.boardSeq).slice(0, 3)).toEqual([11, 10, 9]);
    // The old #1-#11 are not candidates: the board's numbers now mean the new starts.
    expect(cands.some((c) => c.key > 0 && c.key <= 11)).toBe(false);
    expect(await DB.traceBoardSeq(DEV, k(9))).toBe(9);
    expect(await DB.traceBoardSeq(DEV, 9)).toBeNull();
    expect(await DB.traceBoardSeq(DEV, 15)).toBe(15);
    // A trace saved under the re-key reads back under it.
    await DB.saveWaveform(DEV, k(9), traceOf(9));
    expect((await DB.getWaveform(DEV, k(9)))!.map((p) => p.volts)).toEqual([12.009, 8.009]);
    expect(await DB.waveformSeqs(DEV)).toEqual(new Set([k(9)]));
  });

  test('a different start with no time is reported, not silently dropped', async () => {
    const DB = await phoneWithOld();
    const r = await DB.placeCranks(DEV, null, [{ ...NEW[0], epochS: null }]);
    expect(r.inserted).toEqual([]);
    expect(r.unplaceable).toEqual([{ boardSeq: 1, epochS: null, reason: expect.stringMatching(/no time/) }]);
  });
});

/* ---------------------------------------------------- the cloud, two phones */

describe('the cloud round trip: push re-keys, a second phone pulls them, nothing doubles', () => {
  type Sync = typeof import('../src/lib/sync');
  const OWNER = 'owner-1';
  const NOW = 1_794_340_000;
  function phone(cloud: FakeSupabase): { sync: Sync; DB: Repo } {
    let sync!: Sync; let DB!: Repo;
    jest.isolateModules(() => {
      jest.doMock('../src/lib/supabase', () => supabaseModule(cloud));
      jest.doMock('../src/state/store', () => ({ useApp: { getState: () => ({ transport: null, activeDeviceId: null }) } }));
      DB = require('../src/db');
      sync = require('../src/lib/sync');
    });
    return { sync, DB };
  }
  let nowSpy: jest.SpyInstance<number, []>;
  beforeEach(() => { nowSpy = jest.spyOn(Date, 'now').mockReturnValue(NOW * 1000); });
  afterEach(() => nowSpy.mockRestore());

  test('phone A pushes the re-keyed starts; phone B restores the same 31 keys; a second round trip adds nothing', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => NOW * 1000 });
    const A = phone(cloud);
    const vid = await A.DB.createVehicle({ name: 'Luke' });
    await A.DB.upsertDevice({ device_id: DEV, vehicle_id: vid, transport: 'ble', firmware: '0.45.0' });
    await A.DB.insertCranks(DEV, null, OLD);
    await A.DB.placeCranks(DEV, null, BOARD);
    const k10 = rekeyedSeq(NEW[9].epochS, 10)!;
    await A.DB.saveWaveform(DEV, k10, traceOf(10));
    const r1 = await A.sync.syncToCloud();
    expect(r1.skipped).toBeUndefined();

    const cloudKeys = cloud.rows('crank_events').filter((r) => r.device_id === DEV).map((r) => Number(r.seq)).sort((a, b) => a - b);
    const local = (await A.DB.listCranksForSyncSince(DEV, ALL_CRANKS_SINCE, 1000)).map((c) => c.seq);
    expect(cloudKeys).toEqual(local);
    expect(cloud.rows('waveforms').map((w) => Number(w.seq))).toEqual([k10]);

    const B = phone(cloud);
    await B.sync.syncToCloud();
    const onB = (await B.DB.listCranksForSyncSince(DEV, ALL_CRANKS_SINCE, 1000)).map((c) => c.seq);
    expect(onB).toEqual(local);

    // Phone B then hears the board itself: every record is already held.
    const heard = await B.DB.placeCranks(DEV, null, [...OLD, ...BOARD]);
    expect(heard.inserted).toEqual([]);
    // And both push again: the mirror still holds one row per start.
    await B.sync.syncToCloud();
    await A.sync.syncToCloud();
    expect(cloud.rows('crank_events').filter((r) => r.device_id === DEV)).toHaveLength(31);
  });
});

/* ---------------------------------------------------------- recovery UI */

test('the recovery result reads plainly', () => {
  expect(recoveryMessage({ found: 11, withTraces: 3, newer: 0, unplaceable: 0 }))
    .toBe("Found 11 starts this phone didn't have; 3 with full traces.");
  expect(recoveryMessage({ found: 0, withTraces: 0, newer: 0, unplaceable: 0 })).toBe('Nothing missing.');
  expect(recoveryMessage({ found: 1, withTraces: 0, newer: 2, unplaceable: 1 })).toBe(
    "Found 1 start this phone didn't have; 0 with full traces. 1 more could not be stored: the monitor recorded no time for it. 2 newer starts will come in with the next sync.");
});

test('the recovery button says why it is unavailable', () => {
  expect(recoverUnavailableReason({ deviceId: null, activeDeviceId: null, phase: 'disconnected', syncing: false }))
    .toMatch(/No monitor/);
  expect(recoverUnavailableReason({ deviceId: DEV, activeDeviceId: null, phase: 'disconnected', syncing: false }))
    .toMatch(/^Connect to this car's monitor/);
  expect(recoverUnavailableReason({ deviceId: DEV, activeDeviceId: 'aaaaaaaaaaaa', phase: 'ready', syncing: false }))
    .toMatch(/^Connect to this car's monitor/);
  expect(recoverUnavailableReason({ deviceId: DEV, activeDeviceId: DEV, phase: 'ready', syncing: true })).toMatch(/sync is running/);
  expect(recoverUnavailableReason({ deviceId: DEV, activeDeviceId: DEV, phase: 'ready', syncing: false })).toBeNull();
});

