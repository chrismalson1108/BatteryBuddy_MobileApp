/// <reference types="node" />
/**
 * OPEN_WORK E46 (D): the same raw-log window on every device.
 *
 * A fresh install pulled 14 days of samples while the cloud keeps 30; a phone that had been connecting kept 14 days of
 * its own board (the only one it pruned) and every other board for as long as it had been pulling. The Trips tab and
 * the charts read the raw log, so on 2026-12-02's rows the same cloud showed 67 drives on one device and 138 on
 * another. Now every device pulls SAMPLE_RETENTION_S (30 days) and prunes every board to it after every pull; a
 * device that pulled under the old window reads, once, only the span the old floor left out; a fresh install does not
 * push what it restored back; and the pulls are keyset-paged, because 30 days of
 * 1c8f5733cfae (112,538 rows) is past selectPaged's 100,000-row cap. With the fix, a fresh install, a JS-50-restored
 * iPad and a JS 81 phone that had been connecting showed identical Trips tabs and chart digests on those rows.
 *
 * Synthetic rows only.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import { FakeSupabase, supabaseModule } from '../test-utils/fakeSupabase';
import { selectKeysetDesc, selectPaged } from '../src/lib/paged';
import { LOCATION_PULL_FLOOR_S, SAMPLE_PULL_FLOOR_S, SAMPLE_PUSH_FLOOR_S, SAMPLE_RETENTION_S, SAMPLE_WINDOW_SCOPE } from '../src/domain/syncWindows';
import { hourFloor } from '../src/domain/plausibility';

type Sync = typeof import('../src/lib/sync');
type Repo = typeof import('../src/db');

function load(cloud: FakeSupabase): { sync: Sync; DB: Repo } {
  let sync!: Sync; let DB!: Repo;
  jest.isolateModules(() => {
    jest.doMock('../src/lib/supabase', () => supabaseModule(cloud));
    jest.doMock('../src/state/store', () => ({
      useApp: { getState: () => ({ transport: null, activeDeviceId: null }) },
    }));
    DB = require('../src/db');
    sync = require('../src/lib/sync');
  });
  return { sync, DB };
}

const OWNER = 'owner-e46';
const T = 1_796_235_030;
const D = 86_400;
const A = '1c8f5733aaaa';   // this phone's own board
const B = '1c8f5733bbbb';   // a board this phone only ever pulls

function seeded(): FakeSupabase {
  const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000, primaryKeys: { devices: 'device_id' } });
  cloud.seed('vehicles', ['veh-a', 'veh-b'].map((id) => ({ id, owner_id: OWNER, name: id, make: null, model: null, year: null,
    vin: null, plate: null, color: null, created_at: T - 90 * D, updated_at: T - 90 * D, archived_at: null, deleted_at: null })));
  cloud.seed('devices', [[A, 'veh-a'], [B, 'veh-b']].map(([device_id, vehicle_id]) => ({ device_id, owner_id: OWNER, vehicle_id,
    label: null, firmware: '0.47.0', hardware: null, transport: 'ble', last_seen_at: T - 600, created_at: T - 90 * D })));
  // One sample every 6 hours for 40 days, per board; synced when taken.
  const samples = [];
  for (const dev of [A, B]) {
    for (let t = T - 40 * D; t <= T; t += 6 * 3600) {
      samples.push({ owner_id: OWNER, device_id: dev, epoch_s: t, volts: 12.6, amps: -0.1, temp_c: 18, soc: 80,
        synced_at: new Date((t + 60) * 1000).toISOString() });
    }
  }
  cloud.seed('samples', samples);
  cloud.seed('location_points', [T - 60 * D, T - 32 * D, T - 20 * D, T - D].map((epoch_s) => ({ owner_id: OWNER, device_id: B,
    epoch_s, lat: 41, lng: -81, accuracy_m: 5, speed_mps: 0, altitude_m: null })));
  return cloud;
}

let nowSpy: jest.SpyInstance<number, []>;
beforeEach(() => { nowSpy = jest.spyOn(Date, 'now').mockReturnValue(T * 1000); });
afterEach(() => nowSpy.mockRestore());

const floor = () => hourFloor(T - SAMPLE_RETENTION_S);

test('the window is the cloud\'s 30 days, and the pull floor is exactly the prune\'s', () => {
  expect(SAMPLE_RETENTION_S).toBe(30 * D);
  expect(SAMPLE_PULL_FLOOR_S).toBe(SAMPLE_RETENTION_S);
  // The push floor is its own constant, the mirror's window, and never narrower than what a device keeps.
  expect(SAMPLE_PUSH_FLOOR_S).toBe(30 * D);
  expect(SAMPLE_PUSH_FLOOR_S).toBeGreaterThanOrEqual(SAMPLE_RETENTION_S);
  expect(LOCATION_PULL_FLOOR_S).toBe(31 * D);
});

test('a fresh install holds the same 30 days of every board', async () => {
  const { sync, DB } = load(seeded());
  await sync.syncToCloud();
  for (const dev of [A, B]) {
    const s = await DB.listSamples(dev, 0);
    expect([dev, s[0].epoch_s >= floor(), s[0].epoch_s - floor() < 6 * 3600, s.at(-1)!.epoch_s]).toEqual([dev, true, true, T]);
  }
});

test('a device that kept more of a board it only pulls is pruned to the same window after the pull', async () => {
  const cloud = seeded();
  const { sync, DB } = load(cloud);
  await sync.syncToCloud();
  // As a JS 81 phone holds it: board B pulled for weeks and never pruned - 40 days of it.
  await DB.insertSamples(B, cloud.rows('samples').filter((r) => r.device_id === B)
    .map((r) => ({ epochS: r.epoch_s, volts: r.volts, amps: r.amps, tempC: r.temp_c, soc: r.soc })));
  expect((await DB.listSamples(B, 0))[0].epoch_s).toBe(T - 40 * D);
  nowSpy.mockReturnValue((T + 60) * 1000);
  await sync.syncToCloud();
  const a = (await DB.listSamples(A, 0)).map((r) => r.epoch_s);
  const b = (await DB.listSamples(B, 0)).map((r) => r.epoch_s);
  expect(b).toEqual(a);
  expect(b[0]).toBeGreaterThanOrEqual(floor());
  // The pruned hours are kept as hourly rollups, as for the BLE board.
  expect((await DB.listRollups(B, 0)).some((h) => h.hour_s === hourFloor(T - 40 * D))).toBe(true);
});

test('a device that pulled under the old 14-day window reads the new one once, then goes back to incremental', async () => {
  const cloud = seeded();
  const { sync, DB } = load(cloud);
  // A JS 81 phone: 14 days of board B, its pull mark at the newest row, no window marker.
  await DB.insertSamples(B, cloud.rows('samples').filter((r) => r.device_id === B && r.epoch_s >= T - 14 * D)
    .map((r) => ({ epochS: r.epoch_s, volts: r.volts, amps: r.amps, tempC: r.temp_c, soc: r.soc })));
  await DB.setSyncOwner(OWNER);
  await DB.setSyncWatermark('pull:samples', B, T);
  expect(await DB.syncWatermark(SAMPLE_WINDOW_SCOPE, B)).toBe(0);

  const before = cloud.requests.length;
  await sync.syncToCloud();
  expect((await DB.listSamples(B, 0))[0].epoch_s).toBeLessThan(T - 14 * D);
  expect((await DB.listSamples(B, 0))[0].epoch_s).toBeGreaterThanOrEqual(floor());
  expect(await DB.syncWatermark(SAMPLE_WINDOW_SCOPE, B)).toBe(SAMPLE_RETENTION_S);
  // ⚠️ ONLY THE SPAN THE OLD FLOOR LEFT OUT IS RE-READ (review: the pull marks used to be reset, and the whole 30 days
  // of every board came down again, most of it rows the device held). B's reads this sync: the backfill, bounded
  // above by the old floor and not filtered on synced_at, and the unchanged incremental read.
  const bReads = cloud.requests.slice(before).filter((q) => q.table === 'samples' && q.op === 'select' && q.filters.includes(`device_id=eq.${B}`));
  const backfill = bReads.filter((q) => !q.filters.some((f) => f.startsWith('synced_at=')));
  expect(backfill.length).toBeGreaterThan(0);
  expect(backfill.every((q) => q.filters.includes(`epoch_s=lt.${hourFloor(T - 14 * D)}`))).toBe(true);
  const span = cloud.rows('samples').filter((r) => r.device_id === B && r.epoch_s >= floor() && r.epoch_s < hourFloor(T - 14 * D)).length;
  expect(backfill.reduce((n, q) => n + q.rows, 0)).toBe(span);
  // The incremental read is what it always was: past the pull mark (less its margin), a row or two here.
  const incremental = bReads.filter((q) => q.filters.some((f) => f.startsWith('synced_at=gt.')));
  expect(incremental.reduce((n, q) => n + q.rows, 0)).toBeLessThanOrEqual(2);

  const mark = cloud.requests.length;
  nowSpy.mockReturnValue((T + 60) * 1000);
  await sync.syncToCloud();
  const again = cloud.requests.slice(mark).filter((q) => q.table === 'samples' && q.op === 'select');
  expect(again.length).toBeGreaterThan(0);
  expect(again.every((q) => q.filters.some((f) => f.startsWith('synced_at=gt.')))).toBe(true);
});

test('a board this device never pulled gets the whole window from the ordinary pull, with no second backfill read', async () => {
  const cloud = seeded();
  const { sync } = load(cloud);
  await sync.syncToCloud();
  const reads = cloud.requests.filter((q) => q.table === 'samples' && q.op === 'select');
  expect(reads.some((q) => q.filters.some((f) => f.startsWith('epoch_s=lt.') && !q.filters.some((g) => g.startsWith('synced_at='))))).toBe(false);
});

test('a fresh install does not push the samples it just restored back to the cloud', async () => {
  const cloud = seeded();
  const { sync, DB } = load(cloud);
  await sync.syncToCloud();                                // restore
  const before = cloud.requests.length;
  nowSpy.mockReturnValue((T + 60) * 1000);
  await sync.syncToCloud();                                // used to upload every restored row (mark 0)
  const sent = cloud.requests.slice(before).filter((q) => q.table === 'samples' && q.op === 'upsert').reduce((n, q) => n + q.rows, 0);
  // At most the overlap the push always re-sends (SAMPLE_PUSH_OVERLAP_S, 7 h: two 6-hourly rows per board).
  expect(sent).toBeLessThanOrEqual(2 * 2);
  for (const dev of [A, B]) expect(await DB.syncWatermark('samples', dev)).toBe(T);
});

test('a board download that lands below a pulled push mark lowers it, so those rows are pushed and not pruned', async () => {
  const cloud = seeded();
  const { sync, DB } = load(cloud);
  await sync.syncToCloud();                                // restore: A's push mark is now T
  // A board fetch that began before that pull (on an empty board, so from 0) lands after it, with rows the mirror
  // does not hold: between the 6-hourly rows, 10 days back.
  const missing = [T - 10 * D + 600, T - 10 * D + 1200];
  await DB.insertSamples(A, missing.map((epochS) => ({ epochS, volts: 12.5, amps: 0, tempC: 18, soc: 80 })));
  expect(await DB.syncWatermark('samples', A)).toBe(missing[0]);
  nowSpy.mockReturnValue((T + 60) * 1000);
  await sync.syncToCloud();
  const up = cloud.rows('samples').filter((r) => r.device_id === A).map((r) => r.epoch_s);
  expect(up).toEqual(expect.arrayContaining(missing));
  // A row the overlap already covers changes nothing (the reboot refetch's case).
  const m = await DB.syncWatermark('samples', A);
  await DB.insertSamples(A, [{ epochS: m - 3600 + 7, volts: 12.5, amps: 0, tempC: 18, soc: 80 }]);
  expect(await DB.syncWatermark('samples', A)).toBe(m);
});

test('a first location pull reads the raw-log window (plus a day), not every fix ever', async () => {
  const { sync, DB } = load(seeded());
  await sync.syncToCloud();
  const fixes = (await DB.listLocations(B, 0, T)).map((p) => p.epoch_s);
  expect(fixes).toEqual([T - 20 * D, T - D]);
});

describe('selectKeysetDesc: no row cap inside the window', () => {
  const rows = Array.from({ length: 2_345 }, (_, i) => ({ epoch_s: 10_000 + i }));
  const page = (before: number | null, size: number) => Promise.resolve({
    data: rows.filter((r) => before == null || r.epoch_s < before).sort((x, y) => y.epoch_s - x.epoch_s).slice(0, size),
    error: null,
  });

  test('offset paging stops at its cap and drops the OLDEST rows; the keyset read returns every row, newest first', async () => {
    const capped = await selectPaged((from, to) => Promise.resolve({
      data: [...rows].sort((x, y) => y.epoch_s - x.epoch_s).slice(from, to + 1), error: null,
    }), 100, 1_000);
    expect(capped).toHaveLength(1_000);   // what a 30-day pull of a busy board lost, at 100,000
    const all = await selectKeysetDesc(page, 'epoch_s', 100);
    expect(all).toHaveLength(2_345);
    expect(all[0].epoch_s).toBe(12_344);
    expect(all.at(-1)!.epoch_s).toBe(10_000);
    expect(new Set(all.map((r) => r.epoch_s)).size).toBe(2_345);
  });

  test('a page that does not move the key down ends the read instead of looping', async () => {
    const stuck = (_b: number | null, size: number) => Promise.resolve({ data: Array.from({ length: size }, () => ({ epoch_s: 5 })), error: null });
    expect((await selectKeysetDesc(stuck, 'epoch_s', 10)).length).toBe(20);
  });

  test('an error is thrown, never a short result', async () => {
    await expect(selectKeysetDesc(() => Promise.resolve({ data: null, error: new Error('boom') }), 'epoch_s')).rejects.toThrow('boom');
  });
});
