/// <reference types="node" />
/**
 * OPEN_WORK E46 (B and C): a database an older build restored, opened by this one.
 *
 * TestFlight build 11 runs its built-in October bundle (JS 50) for its first session. A user who signs in then gets
 * a database restored with October rules: every battery removed_at NULL with a NEWER updated_at than the cloud's (so
 * Luke's battery d836d453, removed 2026-11-16, is "current" again), and every column JS 50 did not know - or wrote
 * NULL - left NULL behind pull marks that never look back. On 2026-12-02's real rows, JS 81 opening that database
 * showed Luke v2.2's health at 70 % Watch (100 % Good on a clean restore), drew 95 hours on his charge chart that a
 * clean restore refuses, and its first sync set d836d453's removed_at back to NULL in the cloud stand-in. With this
 * fix the same database converges after one sync to a clean restore's figures (chart digests identical).
 *
 * Synthetic rows reproducing that shape.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import { FakeSupabase, supabaseModule } from '../test-utils/fakeSupabase';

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
const DEV = '1c8f5733cfae';
const VEH = 'veh-luke';
const REMOVED = 1_794_855_362;

function seeded(): FakeSupabase {
  const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000, primaryKeys: { devices: 'device_id' } });
  cloud.seed('vehicles', [{ id: VEH, owner_id: OWNER, name: 'Luke v2.2', make: null, model: null, year: null, vin: null,
    plate: null, color: null, created_at: 1_793_301_280, updated_at: 1_793_301_280, archived_at: null, deleted_at: null }]);
  cloud.seed('devices', [{ device_id: DEV, owner_id: OWNER, vehicle_id: VEH, label: null, firmware: '0.47.0', hardware: null,
    transport: 'ble', last_seen_at: T - 600, created_at: 1_793_213_616 }]);
  const bat = { owner_id: OWNER, vehicle_id: VEH, device_id: DEV, chemistry: 0, rated_ah: 60, reserve_capacity_min: null,
    group_size: '24F', brand: null, part_number: null, barcode_raw: null, date_code: null, manufactured_at: null,
    baseline_resistance: null, baseline_source: null, notes: null, rating_standard: 'SAE' };
  cloud.seed('batteries', [
    { ...bat, id: 'bat-old', rated_cca: 600, installed_at: 1_685_638_800, removed_at: REMOVED,
      created_at: 1_793_301_281, updated_at: REMOVED, rated_cca_source: 'user' },
    { ...bat, id: 'bat-new', rated_cca: 650, installed_at: 1_794_855_327, removed_at: null,
      created_at: 1_794_855_658, updated_at: 1_794_873_488, rated_cca_source: 'label' },
  ]);
  const crank = (seq: number, epoch: number, battery: string) => ({ owner_id: OWNER, device_id: DEV, seq, battery_id: battery,
    epoch_s: epoch, uptime_ms: 1000, v_rest: 12.6, v_min: 9.9, i_peak: -400, duration_ms: 800, r_int: 0.005,
    cca_est: 500, temp_c: 20, sample_count: 3000, flags: 0, bucket_ms: 0.256, pre_points: 312, v_max: 14.2, i_max: 40,
    i_at_vmin: -390, t_vmin_ms: 60, t_ipeak_ms: 45, t_recover_ms: 700, t_catch_ms: 650,
    capture_rev: 3, capture_rev_source: 'timeline', synced_at: new Date((epoch + 60) * 1000).toISOString() });
  cloud.seed('crank_events', [crank(40, REMOVED - 3600, 'bat-old'), crank(41, REMOVED + 7200, 'bat-new'), crank(42, T - 7200, 'bat-new')]);
  cloud.seed('estimator_state', [T - 7200, T - 3600].map((read_at, i) => ({ owner_id: OWNER, device_id: DEV, read_at,
    anchored: true, trip_chg_as: 0, trip_dsg_as: 0, gains_chg: 1, gains_dsg: 1, last_ocv_volts: 12.6, last_ocv_temp_c: 20,
    last_ocv_epoch: T - 9000, last_ocv_rested_s: 40_000, state_saved_at: read_at, reboots: 3, rated_cca: 650,
    ocv_method: 2, ocv_v0: null, ocv_v1: null, ocv_v2: null, ocv_extrapolated: null,
    flags: 0x11 + i, anchor_byte: 0x0f, firmware: '0.47.0' })));
  cloud.seed('ocv_readings', [{ owner_id: OWNER, device_id: DEV, epoch_s: T - 9000, volts: 12.61, temp_c: 19, soc: 0.86,
    rested_s: 43_200, soc_method: 'bci-v1', firmware: '0.47.0', synced_at: new Date((T - 8900) * 1000).toISOString() }]);
  return cloud;
}

/** A database as JS 50's restore left it: pull marks past every row, the columns it did not know NULL, stamps of "now". */
async function js50Restored(DB: Repo, at = T - 1200) {
  const d = await DB.db();
  await DB.createVehicle({ id: VEH, name: 'Luke v2.2', created_at: at, updated_at: at });
  await DB.upsertDevice({ device_id: DEV, vehicle_id: VEH, transport: 'ble', firmware: '0.47.0', last_seen_at: T - 600, created_at: at });
  for (const [id, cca, inst] of [['bat-old', 600, 1_685_638_800], ['bat-new', 650, 1_794_855_327]] as const) {
    await DB.createBattery({ id, vehicle_id: VEH, device_id: DEV, chemistry: 0, rated_cca: cca, rated_ah: 60, group_size: '24F',
      installed_at: inst, removed_at: null, created_at: at, updated_at: at });   // removed_at NULL, newer stamp, no rating provenance
  }
  const c = (seq: number, epochS: number) => ({ seq, uptimeMs: 1000, epochS, vRest: 12.6, vMin: 9.9, iPeak: -400, durationMs: 800,
    rInt: 0.005, ccaEst: 500, tempC: 20, sampleCount: 3000, flags: 0, bucketMs: 0.256, prePoints: 312, vMax: 14.2, iMax: 40,
    iAtVmin: -390, tVminMs: 60, tIpeakMs: 45, tRecoverMs: 700, tCatchMs: 650 });
  await DB.insertCranks(DEV, { id: 'bat-old', startEpoch: null }, [c(40, REMOVED - 3600)]);
  await DB.insertCranks(DEV, { id: 'bat-new', startEpoch: null }, [c(41, REMOVED + 7200), c(42, T - 7200)]);
  for (const read_at of [T - 7200, T - 3600]) {
    await d.runAsync(`INSERT INTO estimator_state (device_id,read_at,anchored,trip_chg_as,trip_dsg_as,gains_chg,gains_dsg,
      last_ocv_volts,last_ocv_temp_c,last_ocv_epoch,last_ocv_rested_s,state_saved_at,reboots,rated_cca)
      VALUES (?,?,1,0,0,1,1,12.6,20,?,40000,?,3,650)`, [DEV, read_at, T - 9000, read_at]);
  }
  await d.runAsync(`INSERT INTO ocv_readings (device_id,epoch_s,volts,temp_c,soc,rested_s,soc_method,firmware)
    VALUES (?,?,12.61,19,0.86,43200,NULL,NULL)`, [DEV, T - 9000]);
  // JS 50's pull marks, past every row; the owner it synced for.
  await DB.setSyncOwner(OWNER);
  for (const s of ['pull:crank_events', 'pull:ocv_readings', 'pull:samples', 'pull:sample_rollups', 'pull:link_events']) {
    await DB.setSyncWatermark(s, DEV, T - 600);
  }
  await DB.setSyncWatermark('pull:estimator', DEV, T - 3600);
  await DB.setSyncWatermark('pull:locations', DEV, T - 600);
}

let nowSpy: jest.SpyInstance<number, []>;
beforeEach(() => { nowSpy = jest.spyOn(Date, 'now').mockReturnValue(T * 1000); });
afterEach(() => nowSpy.mockRestore());

describe('E46 (B): battery removal is one-way everywhere', () => {
  test('the first sync of a JS-50-restored database never reopens the removed battery in the cloud, and adopts the removal here', async () => {
    const cloud = seeded();
    const { sync, DB } = load(cloud);
    await js50Restored(DB);
    expect((await DB.batteryById('bat-old'))!.removed_at).toBeNull();

    const r = await sync.syncToCloud();
    expect(r.skipped).toBeUndefined();
    // No battery upsert named removed_at = NULL - not this sync, not ever (the key is absent while it is NULL).
    const batteryUpserts = cloud.log('batteries', 'upsert');
    expect(batteryUpserts.length).toBeGreaterThan(0);
    expect(cloud.rows('batteries').find((b) => b.id === 'bat-old')!.removed_at).toBe(REMOVED);
    // ...adopted here, whatever the two updated_at said, and before the push (so the push carried the removal).
    expect((await DB.batteryById('bat-old'))!.removed_at).toBe(REMOVED);
    expect((await DB.currentBattery(VEH))!.id).toBe('bat-new');
    // The battery's created_at is the cloud's (earlier) one, not the restore's, on both sides.
    expect((await DB.batteryById('bat-old'))!.created_at).toBe(1_793_301_281);
    expect(cloud.rows('batteries').find((b) => b.id === 'bat-old')!.created_at).toBe(1_793_301_281);
  });

  test('the battery push never sends removed_at = NULL: a NULL travels as an absent key', async () => {
    const cloud = seeded();
    const sent: Record<string, any>[] = [];
    const from0 = cloud.from.bind(cloud);
    (cloud as any).from = (table: string) => {
      const q: any = from0(table);
      if (table === 'batteries') {
        const up = q.upsert.bind(q);
        q.upsert = (rows: any, opts: any) => { sent.push(...(Array.isArray(rows) ? rows : [rows])); return up(rows, opts); };
      }
      return q;
    };
    const { sync, DB } = load(cloud);
    await js50Restored(DB);
    // The pre-push read fails, so nothing was adopted before the push: the push alone must not reopen anything.
    cloud.fail('batteries', 'select', { message: 'fetch failed' }, 1);
    await sync.syncToCloud();
    expect(sent.some((r) => r.id === 'bat-old')).toBe(true);
    expect(sent.filter((r) => 'removed_at' in r && r.removed_at == null)).toEqual([]);
    expect(sent.find((r) => r.id === 'bat-new')).not.toHaveProperty('removed_at');
    expect(cloud.rows('batteries').find((b) => b.id === 'bat-old')!.removed_at).toBe(REMOVED);
    // And a new battery (no cloud row yet) still goes up and is fitted: the insert takes the column's NULL default.
    await DB.createBattery({ id: 'bat-3', vehicle_id: VEH, device_id: DEV, chemistry: 0, rated_cca: 700 });
    await sync.syncToCloud();
    expect(cloud.rows('batteries').find((b) => b.id === 'bat-3')!.removed_at ?? null).toBeNull();
  });

  test('a pull never un-removes: a newer cloud row with removed_at NULL leaves the local removal', async () => {
    const cloud = seeded();
    const { sync, DB } = load(cloud);
    await sync.syncToCloud();   // clean restore
    expect((await DB.batteryById('bat-old'))!.removed_at).toBe(REMOVED);
    // Another (older) build pushes the battery back to NULL with a newer stamp - only the cloud trigger can stop
    // that (migration 20261120150000, not applied) - and this device pulls it.
    cloud.seed('batteries', [{ ...cloud.rows('batteries').find((b) => b.id === 'bat-old'), removed_at: null, updated_at: T + 50 }]);
    nowSpy.mockReturnValue((T + 60) * 1000);
    await sync.syncToCloud();
    expect((await DB.batteryById('bat-old'))!.removed_at).toBe(REMOVED);
  });
});

describe('E46 (C): the one-time repair of what an older build restored', () => {
  test('one sync fills every NULL provenance column from the cloud, and never replaces a value this phone holds', async () => {
    const cloud = seeded();
    const { sync, DB } = load(cloud);
    await js50Restored(DB);
    // One value this phone holds that differs from the cloud's: kept.
    await (await DB.db()).runAsync('UPDATE estimator_state SET firmware = ? WHERE device_id = ? AND read_at = ?', ['0.46.0', DEV, T - 3600]);

    const r = await sync.syncToCloud();
    expect(r.skipped).toBeUndefined();
    const cranks = await DB.listCranksForSyncSince(DEV, -1, 100);
    expect(cranks.map((c) => [c.seq, c.captureRev, c.captureRevSource])).toEqual([[40, 3, 'timeline'], [41, 3, 'timeline'], [42, 3, 'timeline']]);
    const est = (await DB.listEstimatorState(DEV)).sort((a, b) => a.read_at - b.read_at);
    expect(est.map((e) => [e.read_at, e.flags, e.anchor_byte, e.firmware])).toEqual([
      [T - 7200, 0x11, 0x0f, '0.47.0'],
      [T - 3600, 0x12, 0x0f, '0.46.0'],   // this phone's firmware stamp is not overwritten
    ]);
    expect((await DB.listOcv(DEV)).map((o) => [o.soc_method, o.firmware])).toEqual([['bci-v1', '0.47.0']]);
    expect([(await DB.batteryById('bat-new'))!.rated_cca_source, (await DB.batteryById('bat-new'))!.rating_standard]).toEqual(['label', 'SAE']);
    expect(await DB.syncWatermark(sync.PROVENANCE_REPAIR_SCOPE, DEV)).toBeGreaterThan(0);
  });

  test('cheap: only the NULL keys are asked for, and only once per install', async () => {
    const cloud = seeded();
    const { sync, DB } = load(cloud);
    await js50Restored(DB);
    await sync.syncToCloud();
    const repairCrankReads = cloud.log('crank_events', 'select').filter((q) => q.columns === 'seq,epoch_s,capture_rev,capture_rev_source');
    expect(repairCrankReads).toHaveLength(1);
    expect(repairCrankReads[0].filters).toContain('seq=in.(40,41,42)');
    expect(cloud.log('estimator_state', 'select').filter((q) => q.columns === 'read_at,flags,anchor_byte,firmware')).toHaveLength(1);

    const mark = cloud.requests.length;
    nowSpy.mockReturnValue((T + 120) * 1000);
    await sync.syncToCloud();
    const again = cloud.requests.slice(mark).filter((q) => q.op === 'select'
      && ['seq,epoch_s,capture_rev,capture_rev_source', 'read_at,flags,anchor_byte,firmware', 'epoch_s,soc_method,firmware'].includes(q.columns ?? ''));
    expect(again).toEqual([]);
  });

  test('runs again when another build has pulled on this install since (an older bundle after a rolled-back update)', async () => {
    const cloud = seeded();
    const { sync, DB } = load(cloud);
    await js50Restored(DB);
    await sync.syncToCloud();
    // The older build pulls later: it moves a pull mark (stamping updated_at) and knows nothing of pull:by_build.
    nowSpy.mockReturnValue((T + 600) * 1000);
    await DB.setSyncWatermark('pull:crank_events', DEV, T + 500);
    await (await DB.db()).runAsync('UPDATE crank_events SET capture_rev = NULL, capture_rev_source = NULL WHERE seq = 42');
    nowSpy.mockReturnValue((T + 900) * 1000);
    await sync.syncToCloud();
    expect((await DB.listCranksForSyncSince(DEV, -1, 100)).find((c) => c.seq === 42)!.captureRev).toBe(3);
  });

  test('a clean restore by this build needs no repair reads beyond the empty NULL check', async () => {
    const cloud = seeded();
    const { sync } = load(cloud);
    await sync.syncToCloud();
    expect(cloud.log('crank_events', 'select').filter((q) => q.columns === 'seq,epoch_s,capture_rev,capture_rev_source')).toEqual([]);
    expect(cloud.log('estimator_state', 'select').filter((q) => q.columns === 'read_at,flags,anchor_byte,firmware')).toEqual([]);
  });
});
