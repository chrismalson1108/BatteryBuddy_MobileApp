/// <reference types="node" />
/**
 * W1-075, the pull's half: a crank from before a battery swap must not be
 * adopted into the new battery by the next sync.
 *
 * ⚠️ THE CONNECT PATH LEARNED THE BOUNDARY AND THE PULL NEVER DID. store.ts
 * adopts orphans with attributionStart() - only cranks timed at or after the
 * previous battery's removal - but the pull ran
 * `adoptOrphanCranks(id, bat.id)` with no boundary on every sync, so the old
 * battery's last starts (downloaded after the swap, stored NULL by
 * insertCranks' own boundary) became the NEW battery's on the next sync and
 * fed its permanent baseline. The verifier proved it with exactly this probe
 * (gaps_r1.json W1-075).
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import { FakeSupabase, supabaseModule } from '../test-utils/fakeSupabase';
import type { CrankEvent } from '../src/device/contract';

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

const OWNER = 'owner-1';
const DEV = '441d644f733a';
const T = 1_790_000_000;

function crank(seq: number, epochS: number): CrankEvent {
  return {
    seq, uptimeMs: 1000 * seq, epochS, vRest: 12.6, vMin: 9.9, iPeak: -400, durationMs: 800,
    rInt: 0.005, ccaEst: 500, tempC: 20, sampleCount: 3000, flags: 0, bucketMs: 0.256, prePoints: 312,
    vMax: 14.2, iMax: 40, iAtVmin: -390, tVminMs: 60, tIpeakMs: 45, tRecoverMs: 700, tCatchMs: 650,
  };
}

let nowSpy: jest.SpyInstance<number, []>;
beforeEach(() => { nowSpy = jest.spyOn(Date, 'now').mockReturnValue(T * 1000); });
afterEach(() => nowSpy.mockRestore());

test('a pre-swap crank stored NULL stays NULL through syncToCloud; a post-swap one is the new battery\'s', async () => {
  const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
  const { sync, DB } = load(cloud);

  const vid = await DB.createVehicle({ name: 'Civic' });
  await DB.upsertDevice({ device_id: DEV, vehicle_id: vid, transport: 'ble', firmware: '0.25.0' });
  const oldBat = await DB.createBattery({ vehicle_id: vid, chemistry: 0, rated_cca: 600 });
  const newBat = await DB.replaceBattery(vid, { chemistry: 0, rated_cca: 650 });   // removed_at = T
  const start = await DB.attributionStart(newBat, vid);
  expect(start).toBe(T);

  // Downloaded AFTER the swap was recorded: one start from ten minutes before
  // it (the old battery's) and one from a minute after (the new one's).
  await DB.insertCranks(DEV, { id: newBat, startEpoch: start }, [crank(1, T - 600), crank(2, T + 60)]);
  const before = await DB.listCranksForSyncSince(DEV, -1, 100);
  expect(before.find((c) => c.seq === 1)!.batteryId).toBeNull();
  expect(before.find((c) => c.seq === 2)!.batteryId).toBe(newBat);

  const r = await sync.syncToCloud();
  expect(r.skipped).toBeUndefined();

  const after = await DB.listCranksForSyncSince(DEV, -1, 100);
  // ⚠️ THE DEFECT: this read newBat - the old battery's start in the new
  // battery's baseline.
  expect(after.find((c) => c.seq === 1)!.batteryId).toBeNull();
  expect(after.find((c) => c.seq === 2)!.batteryId).toBe(newBat);
  expect(after.some((c) => c.batteryId === oldBat)).toBe(false);
});

test("a vehicle's FIRST battery has no boundary: the pull still adopts every orphan", async () => {
  const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
  const { sync, DB } = load(cloud);
  const vid = await DB.createVehicle({ name: 'Civic' });
  await DB.upsertDevice({ device_id: DEV, vehicle_id: vid, transport: 'ble', firmware: '0.25.0' });
  await DB.insertCranks(DEV, null, [crank(1, T - 86_400)]);
  const bat = await DB.createBattery({ vehicle_id: vid, chemistry: 0, rated_cca: 600 });
  await sync.syncToCloud();
  const [c] = await DB.listCranksForSyncSince(DEV, -1, 100);
  expect(c.batteryId).toBe(bat);
});

/**
 * APP-ID(5): the pull's device loop never restores an advert-suffix row.
 *
 * ⚠️ ALREADY ENFORCED, AND THIS PINS IT. The loop skips any remote device_id
 * that is not a 12-hex id (isDeviceId), which is strictly stronger than
 * "not advert-suffix shaped" - '96AE' fails both. The phantom row it guards
 * against is live in the mirror today (OPEN_WORK "Data cleanup"), so a
 * regression here would restore it, and its crank rows, onto every phone.
 */
test('a ghost "96AE" device row in the mirror is not restored, nor is anything under it', async () => {
  const { isAdvertSuffixShaped } = jest.requireActual('../src/domain/transport');
  const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
  const { sync, DB } = load(cloud);
  const vid = await DB.createVehicle({ name: 'Civic' });
  await DB.upsertDevice({ device_id: DEV, vehicle_id: vid, transport: 'ble', firmware: '0.25.0' });
  await sync.syncToCloud();                                   // the vehicle is now in the mirror

  for (const ghost of ['96AE', '96ae']) {
    expect(isAdvertSuffixShaped(ghost)).toBe(true);
    cloud.seed('devices', [{ owner_id: OWNER, device_id: ghost, vehicle_id: vid, transport: 'ble',
      firmware: '0.25.0', last_seen_at: T + 10, created_at: T }]);
    cloud.seed('crank_events', [{ owner_id: OWNER, device_id: ghost, seq: 1, battery_id: null,
      epoch_s: T - 60, uptime_ms: 1000, v_rest: 12.6, v_min: 9.9, i_peak: -400, duration_ms: 800,
      r_int: 0.005, cca_est: 500, temp_c: 20, sample_count: 3000, flags: 0 }]);
  }
  await sync.syncToCloud();

  const local = (await DB.listDevices()).map((d) => d.device_id);
  expect(local).toEqual([DEV]);
  for (const ghost of ['96AE', '96ae']) {
    expect(await DB.listCranksForSyncSince(ghost, -1, 100)).toEqual([]);
  }
});
