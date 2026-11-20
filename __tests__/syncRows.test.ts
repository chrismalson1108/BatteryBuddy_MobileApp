/// <reference types="node" />
/**
 * The cloud row mappers, run rather than grepped.
 *
 * ⚠️ TWO FAULTS THESE EXIST FOR, BOTH SILENT ON A GREEN SUITE. (1) A mapper
 * that swaps v_rest and v_min, or sends the current battery's id instead of
 * the crank's own, builds, passes every text pin and mirrors wrong numbers.
 * (2) PostgREST declares one bulk upsert's column list as the UNION of every
 * row's keys and writes NULL for a key a row lacks - and it refuses the whole
 * request when any column is unknown. So a row spread (`...r`) that carried a
 * LOCAL-ONLY column (estimator_state.flags) would have failed every estimator
 * push against the live schema, and a 0.28 board's capacity_ah in the same
 * request as a 0.25 board's rows would write NULL over nothing. The mappers
 * are explicit lists, keys the schema may not have yet are present only when
 * non-null, and upsertChunked sends each key set as its own request (B03).
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import { FakeSupabase, supabaseModule } from '../test-utils/fakeSupabase';
import { fakeRawState } from '../test-utils/fakeTransport';
import type { CrankEvent } from '../src/device/contract';

type Sync = typeof import('../src/lib/sync');
type Repo = typeof import('../src/db');

/** A fresh sync module and repository over `cloud`, with the store stubbed out. */
function load(cloud: FakeSupabase | null): { sync: Sync; DB: Repo } {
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

function crank(seq: number, over: Partial<CrankEvent & { batteryId: string | null }> = {}): CrankEvent & { batteryId: string | null } {
  return {
    seq, uptimeMs: 1000 * seq, epochS: T + seq, vRest: 12.61, vMin: 9.87, iPeak: -412.5,
    durationMs: 812, rInt: 0.0051, ccaEst: 512, tempC: 21.5, sampleCount: 3172, flags: 0x20,
    bucketMs: 0.256, prePoints: 312, vMax: 14.21, iMax: 48.2, iAtVmin: -398.1,
    tVminMs: 61, tIpeakMs: 44, tRecoverMs: 702, tCatchMs: 655, batteryId: 'bat-old',
    ...over,
  };
}

describe('crankRow', () => {
  const { sync } = load(null);

  test('every column, with distinct values, so a swapped pair cannot pass', () => {
    expect(sync.crankRow(crank(7), DEV, OWNER)).toEqual({
      owner_id: OWNER, device_id: DEV, seq: 7, battery_id: 'bat-old',
      epoch_s: T + 7, uptime_ms: 7000,
      v_rest: 12.61, v_min: 9.87, i_peak: -412.5,
      duration_ms: 812, r_int: 0.0051, cca_est: 512,
      temp_c: 21.5, sample_count: 3172, flags: 0x20,
      bucket_ms: 0.256, pre_points: 312,
      v_max: 14.21, i_max: 48.2, i_at_vmin: -398.1,
      t_vmin_ms: 61, t_ipeak_ms: 44, t_recover_ms: 702, t_catch_ms: 655,
    });
  });

  test('the crank\'s OWN battery, and null when it had none - never a fallback to today\'s battery', () => {
    // appB:APP-BATT item 6. `?? current?.id` re-attributed every unassigned
    // crank to whichever battery is current at push time, so a replacement
    // inherited the worn battery's history in the mirror.
    // E45 (review R-A2): none is sent as NO battery_id key, not as NULL, so a crank re-sent after its push mark moved
    // back cannot wipe an attribution the mirror's copy carries; an insert still takes the column's NULL default.
    const none = sync.crankRow(crank(1, { batteryId: null }), DEV, OWNER);
    expect('battery_id' in none).toBe(false);
    expect(none.battery_id ?? null).toBeNull();
    expect(sync.crankRow(crank(1, { batteryId: 'bat-old' }), DEV, OWNER).battery_id).toBe('bat-old');
  });

  test('v1 nulls stay null: 0 A of peak charge is a reading, not a default', () => {
    const r = sync.crankRow(crank(1, { bucketMs: null, vMax: null, iMax: null, iAtVmin: null,
      tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null, tempC: null }), DEV, OWNER);
    expect([r.bucket_ms, r.v_max, r.i_max, r.i_at_vmin, r.t_vmin_ms, r.t_ipeak_ms, r.t_recover_ms, r.t_catch_ms, r.temp_c])
      .toEqual([null, null, null, null, null, null, null, null, null]);
  });
});

describe('estimatorRow', () => {
  const { sync } = load(null);
  const base = {
    device_id: DEV, read_at: T, anchored: 1, trip_chg_as: 120.5, trip_dsg_as: -80.25,
    gains_chg: '[1,2]', gains_dsg: '[3,4]', last_ocv_volts: 12.63, last_ocv_temp_c: 19.5,
    last_ocv_epoch: T - 7200, last_ocv_rested_s: 18000, state_saved_at: T - 60, reboots: 4,
    rated_cca: 625, ocv_method: 2, ocv_v0: 12.70, ocv_v1: 12.66, ocv_v2: 12.64, ocv_extrapolated: 12.63,
    park_as: -300.5, park_seconds: 3600, park_rest_as: -90.25, park_rest_seconds: 1800, park_open: 1,
    capacity_ah: null, park_rest_net: null, flags: 0, min_free_heap: null,
  };

  test('a 0.22-0.27 board\'s row: the pre-0.28 column list exactly, no flags, no 0.28 keys', () => {
    const row = sync.estimatorRow(base, OWNER);
    expect(Object.keys(row).sort()).toEqual([
      'anchored', 'device_id', 'gains_chg', 'gains_dsg', 'last_ocv_epoch', 'last_ocv_rested_s',
      'last_ocv_temp_c', 'last_ocv_volts', 'ocv_extrapolated', 'ocv_method', 'ocv_v0', 'ocv_v1', 'ocv_v2',
      'owner_id', 'park_as', 'park_open', 'park_rest_as', 'park_rest_seconds', 'park_seconds',
      'rated_cca', 'read_at', 'reboots', 'state_saved_at', 'trip_chg_as', 'trip_dsg_as',
    ]);
    expect(row).toMatchObject({
      owner_id: OWNER, device_id: DEV, read_at: T, anchored: true,
      trip_chg_as: 120.5, trip_dsg_as: -80.25, gains_chg: '[1,2]', gains_dsg: '[3,4]',
      last_ocv_volts: 12.63, last_ocv_temp_c: 19.5, last_ocv_epoch: T - 7200, last_ocv_rested_s: 18000,
      state_saved_at: T - 60, reboots: 4, rated_cca: 625,
      ocv_method: 2, ocv_v0: 12.70, ocv_v1: 12.66, ocv_v2: 12.64, ocv_extrapolated: 12.63,
      park_as: -300.5, park_seconds: 3600, park_rest_as: -90.25, park_rest_seconds: 1800,
      park_open: true,
    });
    expect('flags' in row).toBe(false);
  });

  test('a 0.28 board\'s row carries capacity_ah, park_rest_net (as a boolean) and min_free_heap', () => {
    const row = sync.estimatorRow({ ...base, capacity_ah: 64, park_rest_net: 1, flags: 3, min_free_heap: 123456 }, OWNER);
    expect(row).toMatchObject({ capacity_ah: 64, park_rest_net: true, min_free_heap: 123456 });
    expect('flags' in row).toBe(false);
  });

  test('park_rest_net 0 is FALSE, not absent: "rectified" and "unknown" are different facts', () => {
    expect(sync.estimatorRow({ ...base, park_rest_net: 0 }, OWNER).park_rest_net).toBe(false);
    expect('park_rest_net' in sync.estimatorRow(base, OWNER)).toBe(false);
  });

  test('park_open and anchored cross the SQLite integer -> Postgres boolean boundary explicitly', () => {
    expect(sync.estimatorRow({ ...base, park_open: 0, anchored: 0 }, OWNER)).toMatchObject({ park_open: false, anchored: false });
    expect(sync.estimatorRow({ ...base, park_open: null }, OWNER).park_open).toBeNull();
  });
});

describe('linkEventRow', () => {
  const { sync } = load(null);

  test('an up with the boot evidence carries reset_reason and uptime_ms', () => {
    expect(sync.linkEventRow({ device_id: DEV, epoch_s: T, event: 'up', reason: 'boot', reset_reason: 6, uptime_ms: 12_300 }, OWNER))
      .toEqual({ owner_id: OWNER, device_id: DEV, epoch_s: T, event: 'up', reason: 'boot', reset_reason: 6, uptime_ms: 12_300 });
  });

  test('a down, or an up from a board that reported nothing, has NEITHER key', () => {
    // Present-with-null would be refused by a project whose migration is not
    // applied yet, and would NULL the column on a merge. Absent is "unknown".
    const down = sync.linkEventRow({ device_id: DEV, epoch_s: T, event: 'down', reason: 'ble-error 6', reset_reason: null, uptime_ms: null }, OWNER);
    expect(Object.keys(down).sort()).toEqual(['device_id', 'epoch_s', 'event', 'owner_id', 'reason']);
    // uptime known, reason not (firmware < 0.26 sends 0 -> null): only uptime goes.
    const up = sync.linkEventRow({ device_id: DEV, epoch_s: T, event: 'up', reason: null, reset_reason: null, uptime_ms: 400_000 }, OWNER);
    expect('reset_reason' in up).toBe(false);
    expect(up.uptime_ms).toBe(400_000);
  });
});

describe('deviceRow', () => {
  const { sync } = load(null);
  const dev = {
    device_id: DEV, vehicle_id: 'veh-1', label: 'Civic', firmware: '0.25.0', hardware: 'v1',
    transport: 'ble', peripheral_id: 'ios-uuid', last_seen_at: T, clock_epoch_s: T - 1, clock_uptime_ms: 5000,
    free_heap: 90_000, last_error_code: 1, created_at: T - 86400, zeroed: 1, replaced_at: null,
    last_raw_state_error: 'frame too short',
  };

  test('never peripheral_id (per-install), zeroed (no cloud column) or last_raw_state_error (local only)', () => {
    const row = sync.deviceRow(dev, OWNER);
    expect(row).toEqual({
      device_id: DEV, owner_id: OWNER, vehicle_id: 'veh-1', label: 'Civic', firmware: '0.25.0',
      hardware: 'v1', transport: 'ble', last_seen_at: T, created_at: T - 86400,
      clock_epoch_s: T - 1, clock_uptime_ms: 5000, free_heap: 90_000, last_error_code: 1,
    });
  });

  test('a health column this phone has never observed is ABSENT, so the mirror keeps another phone\'s value', () => {
    // appA:APP-02: upsertDevice COALESCEs locally for the same reason; a null
    // sent to the cloud would erase what a phone that did read STATUS wrote.
    const row = sync.deviceRow({ ...dev, clock_epoch_s: null, clock_uptime_ms: null, free_heap: null, last_error_code: null }, OWNER);
    expect(Object.keys(row).sort()).toEqual([
      'created_at', 'device_id', 'firmware', 'hardware', 'label', 'last_seen_at', 'owner_id', 'transport', 'vehicle_id',
    ]);
    const partial = sync.deviceRow({ ...dev, free_heap: null }, OWNER);
    expect('free_heap' in partial).toBe(false);
    expect(partial.last_error_code).toBe(1);
  });
});

describe('ocvRow, sampleRow, rollupRow, waveformRow', () => {
  const { sync } = load(null);

  test('ocvRow sends the reading and never the local-only soc_method', () => {
    expect(sync.ocvRow({ device_id: DEV, epoch_s: T, volts: 12.58, temp_c: 18.25, soc: 87.5, rested_s: 14_400, soc_method: 'bci-v1' }, OWNER))
      .toEqual({ owner_id: OWNER, device_id: DEV, epoch_s: T, volts: 12.58, temp_c: 18.25, soc: 87.5, rested_s: 14_400 });
  });

  test('sampleRow keeps a null temperature null (0.28 "no sensor"), not 0', () => {
    expect(sync.sampleRow({ epoch_s: T, volts: 12.71, amps: -0.3, temp_c: null, soc: 91.25 }, DEV, OWNER))
      .toEqual({ owner_id: OWNER, device_id: DEV, epoch_s: T, volts: 12.71, amps: -0.3, temp_c: null, soc: 91.25 });
  });

  test('rollupRow sends the real n and the current envelope', () => {
    expect(sync.rollupRow({ hour_s: T - (T % 3600), v_min: 12.1, v_max: 14.3, v_avg: 12.9, a_min: -300.5, a_max: 45.5, a_avg: -1.25,
      temp_avg: 20.5, soc_avg: 88.75, n: 57 }, DEV, OWNER))
      .toEqual({ owner_id: OWNER, device_id: DEV, hour_s: T - (T % 3600), v_min: 12.1, v_max: 14.3, v_avg: 12.9,
        a_min: -300.5, a_max: 45.5, a_avg: -1.25, temp_avg: 20.5, soc_avg: 88.75, n: 57 });
  });

  test('waveformRow packs [tMs, volts, amps] with the axis as given, to three decimals', () => {
    const row = sync.waveformRow(OWNER, DEV, 9, [
      { tMs: -0.256, volts: 12.6, amps: 0 }, { tMs: 0, volts: 12.5, amps: -50 }, { tMs: 0.2559999, volts: 12.4, amps: -100 },
    ]);
    expect(row).toEqual({ owner_id: OWNER, device_id: DEV, seq: 9, n_points: 3,
      points: [[-0.256, 12.6, 0], [0, 12.5, -50], [0.256, 12.4, -100]] });
  });
});

describe('partitionByKeys and chunkRows', () => {
  const { sync } = load(null);

  test('rows with different key sets go in different groups; order within a group is kept', () => {
    const a1 = { k: 1, x: 1 }, b1 = { k: 2 }, a2 = { k: 3, x: null }, b2 = { k: 4 };
    expect(sync.partitionByKeys([a1, b1, a2, b2])).toEqual([[a1, a2], [b1, b2]]);
    // Key ORDER is not a key set.
    expect(sync.partitionByKeys([{ a: 1, b: 2 }, { b: 3, a: 4 }])).toHaveLength(1);
  });

  test('chunkRows bounds both the row count and the serialized bytes', () => {
    const rows = Array.from({ length: 1200 }, (_, i) => ({ i }));
    expect(sync.chunkRows(rows, 500, 2_000_000).map((c) => c.length)).toEqual([500, 500, 200]);
    const big = Array.from({ length: 5 }, (_, i) => ({ i, p: 'x'.repeat(400_000) }));
    const chunks = sync.chunkRows(big, 500, 1_000_000);
    expect(chunks.map((c) => c.length)).toEqual([2, 2, 1]);
    for (const c of chunks) expect(JSON.stringify(c).length).toBeLessThanOrEqual(1_000_000 + 20);
  });

  test('a single row larger than the byte cap goes alone rather than never', () => {
    const huge = { p: 'x'.repeat(3_000_000) };
    expect(sync.chunkRows([{ a: 1 }, huge, { b: 2 }], 500, 1_000_000)).toEqual([[{ a: 1 }], [huge], [{ b: 2 }]]);
  });
});

describe('pushableDevices', () => {
  const { sync } = load(null);

  test('a simulated board and a 4-hex ghost row never leave the phone; a real id does', () => {
    const devs = [
      { device_id: DEV, transport: 'ble' },
      { device_id: 'aabbcc010203', transport: 'sim' },
      { device_id: '96AE', transport: 'ble' },
    ];
    expect(sync.pushableDevices(devs).map((d) => d.device_id)).toEqual([DEV]);
  });
});

describe('through the fake cloud: one request per key set, and no local-only column ever leaves', () => {
  let nowSpy: jest.SpyInstance<number, []>;
  beforeEach(() => { nowSpy = jest.spyOn(Date, 'now').mockReturnValue(T * 1000); });
  afterEach(() => nowSpy.mockRestore());

  test('a 0.25 row and a 0.28 row of estimator_state go up separately, flags in neither', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
    // A project WITHOUT 20261021000000 (the fake accepts every table, so say
    // so): flags has no cloud column there and must never be sent. With the
    // migration it is mirrored - __tests__/syncAccuracySchema.test.ts.
    cloud.fail('data_annotations', 'select', { message: 'relation "public.data_annotations" does not exist', code: '42P01' }, Infinity);
    const { sync, DB } = load(cloud);
    const vid = await DB.createVehicle({ name: 'Civic' });
    await DB.upsertDevice({ device_id: DEV, vehicle_id: vid, transport: 'ble', firmware: '0.25.0' });
    // Chris's board: byte 2 == 0, nothing new reported.
    await DB.recordEstimatorState(DEV, fakeRawState({ capacityAh: null, parkRestIsNet: null, flags: 0, minFreeHeap: null }), T - 120);
    // A 0.28 board.
    await DB.recordEstimatorState(DEV, fakeRawState({ capacityAh: 64, parkRestIsNet: true, flags: 3, minFreeHeap: 123456 }), T - 60);

    const r = await sync.syncToCloud();
    expect(r.skipped).toBeUndefined();

    const reqs = cloud.log('estimator_state', 'upsert');
    expect(reqs).toHaveLength(2);
    const cols = reqs.map((q) => q.columns!.split(',').sort());
    const old = cols.find((c) => !c.includes('capacity_ah'))!;
    const neu = cols.find((c) => c.includes('capacity_ah'))!;
    expect(old).toBeDefined();
    expect(neu).toEqual(expect.arrayContaining(['capacity_ah', 'park_rest_net', 'min_free_heap']));
    for (const c of cols) expect(c).not.toContain('flags');

    const stored = cloud.rows('estimator_state').sort((a, b) => a.read_at - b.read_at);
    expect('capacity_ah' in stored[0]).toBe(false);          // not NULLed by the union of keys
    expect(stored[1]).toMatchObject({ capacity_ah: 64, park_rest_net: true, min_free_heap: 123456 });
  });

  test('link_events: downs and reportless ups share a request; an up with uptime goes in its own', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
    const { sync, DB } = load(cloud);
    const vid = await DB.createVehicle({ name: 'Civic' });
    await DB.upsertDevice({ device_id: DEV, vehicle_id: vid, transport: 'ble' });
    await DB.recordLinkEvent(DEV, 'down', 'ble-error 6', T - 300);
    await DB.recordLinkEvent(DEV, 'up', null, T - 290);
    await DB.recordLinkEvent(DEV, 'up', 'boot=TASK_WDT', T - 100, { resetReason: 6, uptimeMs: 12_300 });

    await sync.syncToCloud();
    const reqs = cloud.log('link_events', 'upsert');
    expect(reqs).toHaveLength(2);
    const byRows = [...reqs].sort((a, b) => b.rows - a.rows);
    expect(byRows[0].rows).toBe(2);
    expect(byRows[0].columns!.split(',').sort()).toEqual(['device_id', 'epoch_s', 'event', 'owner_id', 'reason']);
    expect(byRows[1].columns!.split(',').sort()).toEqual(['device_id', 'epoch_s', 'event', 'owner_id', 'reason', 'reset_reason', 'uptime_ms']);
    expect(cloud.rows('link_events').find((r) => r.epoch_s === T - 100)).toMatchObject({ reset_reason: 6, uptime_ms: 12_300 });
  });

  test('devices: the row goes up in its own request before estimator_state, and a sim device not at all', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
    const { sync, DB } = load(cloud);
    const vid = await DB.createVehicle({ name: 'Civic' });
    await DB.upsertDevice({ device_id: DEV, vehicle_id: vid, transport: 'ble' });
    await DB.upsertDevice({ device_id: 'aabbcc010203', vehicle_id: null, transport: 'sim' });
    await DB.recordEstimatorState(DEV, fakeRawState({}), T - 60);
    // appA:APP-02: an estimator_state refusal (new columns, migration not applied)
    // must not take the devices upsert down with it.
    cloud.fail('estimator_state', 'upsert', 'Could not find the \'capacity_ah\' column of \'estimator_state\' in the schema cache', Infinity);

    const r = await sync.syncToCloud();
    expect(r.skipped).toMatch(/capacity_ah/);
    expect(cloud.rows('devices').map((d) => d.device_id)).toEqual([DEV]);
    const order = cloud.requests.filter((q) => q.op === 'upsert').map((q) => q.table);
    expect(order.indexOf('devices')).toBeLessThan(order.indexOf('estimator_state'));
  });
});
