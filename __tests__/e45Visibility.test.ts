/// <reference types="node" />
/**
 * Firmware 0.47.0's Status bytes 4-23 through the app (OPEN_WORK E45 F2): the
 * `cal temp` trim, the heap's largest block and low-water mark, and the
 * pre-sync row counts - decoded (contractVectors.test.ts pins the bytes),
 * stored on the phone, and sent to the cloud only once the
 * 20261120120000_e45_visibility migration is there.
 *
 * ⚠️ THE MIGRATION IS NOT APPLIED WHEN THIS SHIPS. An unknown column refuses a
 * whole calibration or devices upsert, so "without the migration" must send
 * exactly today's payloads and report no failure. The fake accepts every
 * column, so the missing column is said by refusing the probe as PostgREST
 * would (42703).
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import { FakeSupabase, supabaseModule } from '../test-utils/fakeSupabase';
import { decodeStatus } from '../src/device/codec';
import { formatTrim, heapFragmentation, statusExt, statusExtText, trimLabel } from '../src/domain/statusExt';
import FW from './fixtures/firmware_vectors.json';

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

const unhex = (h: string) => Uint8Array.from(h.match(/../g)!.map((x) => parseInt(x, 16)));
const FWV = (FW as any).vectors;
const OWNER = 'owner-1';
const DEV = '1c8f5733cfae';
const T = 1_795_000_000;
const NO_COLUMN = { message: 'column device_calibration.temp_trim_c does not exist', code: '42703' };
/** A project without the migration: only a request that NAMES temp_trim_c is refused (select('*') is not). */
const withoutMigration = (cloud: FakeSupabase, times = Infinity) => cloud.inject({
  table: 'device_calibration', op: 'select', times, error: NO_COLUMN, when: (q) => (q.columns ?? '').includes('temp_trim_c'),
});

let clock: jest.SpyInstance<number, []>;
beforeEach(() => { clock = jest.spyOn(Date, 'now').mockReturnValue(T * 1000); });
afterEach(() => clock.mockRestore());

const CFG = {
  ratedCca: 640, calibratedAt: 0, voltsCalibrated: false, zeroed: true, zeroTempC: 16, shuntMicroOhm: 100,
  vGainPpm: 0, vOffsetUv: 0, itcCountsPerC: 0, shuntVerified: false, zeroForced: true, selfCurrentSet: false,
} as any;

/** A board on 0.47.0 whose Status said what statusExt047 says (cfae's ~-7 C trim). */
async function phone(cloud: FakeSupabase) {
  const p = load(cloud);
  const { DB } = p;
  const vid = await DB.createVehicle({ name: 'Camry' });
  await DB.upsertDevice({ device_id: DEV, vehicle_id: vid, transport: 'ble', firmware: '0.47.0' });
  const st = decodeStatus(unhex(FWV.statusExt047.hex));
  await DB.setDeviceHealth(DEV, st.uptimeMs, st.freeHeap, st.lastErrorCode, statusExt(st));
  await DB.recordDeviceCalibration(DEV, CFG, T - 100, st.tempTrimC ?? null);
  return { ...p, vid };
}

const columnsOf = (cloud: FakeSupabase, table: string) =>
  [...new Set(cloud.log(table, 'upsert').filter((r) => !r.error).flatMap((r) => r.columns!.split(',')))].sort();

describe('statusExt: the words and numbers the app makes of Status bytes 4-23', () => {
  test('a 0.47 status: the three device columns, and the link_events text', () => {
    const st = decodeStatus(unhex(FWV.statusExt047.hex));
    expect(statusExt(st)).toEqual({ tempTrimC: -7.1, largestFreeBlock: 10228, minFreeHeap: 5900 });
    expect(statusExtText(st)).toBe(' block=10228 minheap=5900 trim=-7.1C presync=3/0 unsynced=2');
    const h = decodeStatus(unhex(FWV.statusExt047Holding.hex));
    expect(statusExtText(h)).toBe(' minheap=52000 trim=0.0C presync=0/65535H unsynced=65535');
  });
  test('a status from firmware before 0.47: nothing invented, the link_events reason unchanged', () => {
    const st = decodeStatus(unhex(FWV.statusReset6.hex));
    expect(statusExt(st)).toEqual({ tempTrimC: null, largestFreeBlock: null, minFreeHeap: null });
    expect(statusExtText(st)).toBe('');
  });
  test('the trim label says when the trim cannot be known, and that it is already in the reading', () => {
    expect(trimLabel(null)).toBe('not reported (firmware before 0.47.0)');
    expect(trimLabel(0)).toBe('none');
    expect(trimLabel(0.04)).toBe('none');
    expect(trimLabel(-7.1)).toBe('-7.1 C (cal temp), already in the reading');
    expect(formatTrim(2)).toBe('+2.0 C');
    // Not "firmware before 0.47.0" before the first Status read, nor for the simulator.
    expect(trimLabel(null, { statusRead: false })).toBe('reading…');
    expect(trimLabel(null, { statusRead: true, simulated: true })).toBe('not reported (simulator)');
    expect(trimLabel(null, { statusRead: true })).toBe('not reported (firmware before 0.47.0)');
  });
  test('fragmentation is free minus the largest block, and only when both are known', () => {
    expect(heapFragmentation(14848, 10228)).toBe(4620);
    expect(heapFragmentation(14848, null)).toBeNull();
    expect(heapFragmentation(null, 10228)).toBeNull();
  });
});

describe('the phone keeps what the board said', () => {
  test('devices holds the latest trim and heap figures; device_calibration the trim each snapshot was taken under', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
    const { DB } = await phone(cloud);
    const d = (await DB.listDevices()).find((x) => x.device_id === DEV)!;
    expect([d.temp_trim_c, d.largest_free_block, d.min_free_heap, d.free_heap]).toEqual([-7.1, 10228, 5900, 14848]);
    expect((await DB.latestDeviceCalibration(DEV))?.temp_trim_c).toBe(-7.1);
  });
  test('a later status from older firmware stores NULL - "not reported" - rather than keep a stale trim', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
    const { DB } = await phone(cloud);
    const old = decodeStatus(unhex(FWV.statusReset6.hex));
    await DB.setDeviceHealth(DEV, old.uptimeMs, old.freeHeap, old.lastErrorCode, statusExt(old));
    const d = (await DB.listDevices()).find((x) => x.device_id === DEV)!;
    expect([d.temp_trim_c, d.largest_free_block, d.min_free_heap]).toEqual([null, null, null]);
    await DB.recordDeviceCalibration(DEV, CFG, T - 50, null);
    expect((await DB.latestDeviceCalibration(DEV))?.temp_trim_c).toBeNull();
  });
  test('a setDeviceHealth with no extension leaves the three columns alone', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
    const { DB } = await phone(cloud);
    await DB.setDeviceHealth(DEV, 1000, 20000, 1);
    const d = (await DB.listDevices()).find((x) => x.device_id === DEV)!;
    expect([d.temp_trim_c, d.largest_free_block, d.free_heap]).toEqual([-7.1, 10228, 20000]);
  });
});

describe('a project WITHOUT 20261120120000_e45_visibility', () => {
  test('today\'s column lists exactly, and no failure', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
    withoutMigration(cloud);
    const { sync, DB } = await phone(cloud);
    const r = await sync.syncToCloud();
    expect(r.skipped).toBeUndefined();   // no failure (a failure lands in skipped)
    expect(columnsOf(cloud, 'device_calibration')).not.toContain('temp_trim_c');
    expect(columnsOf(cloud, 'device_calibration').length).toBeGreaterThan(5);
    expect(columnsOf(cloud, 'devices')).not.toContain('largest_free_block');
    expect(columnsOf(cloud, 'devices')).not.toContain('min_free_heap');
    expect(await DB.syncWatermark(sync.VISIBILITY_SCHEMA_SCOPE, '')).toBe(1);
  });

  test('once the migration lands, the next sync sends the trim - the snapshots that went up without it again', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
    withoutMigration(cloud, 1);
    const { sync, DB } = await phone(cloud);
    await sync.syncToCloud();
    expect(columnsOf(cloud, 'device_calibration')).not.toContain('temp_trim_c');
    // The migration is pushed: the probe now answers.
    await sync.syncToCloud();
    expect(cloud.rows('device_calibration').find((x: any) => x.read_at === T - 100)).toMatchObject({ temp_trim_c: -7.1 });
    expect(cloud.rows('devices').find((x: any) => x.device_id === DEV)).toMatchObject({ largest_free_block: 10228, min_free_heap: 5900 });
    expect(await DB.syncWatermark(sync.VISIBILITY_SCHEMA_SCOPE, '')).toBe(2);
  });
});

describe('a project WITH the migration', () => {
  test('the trim and the heap figures go up; a NULL trim is not sent at all', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
    const { sync, DB } = await phone(cloud);
    await DB.recordDeviceCalibration(DEV, CFG, T - 40, null);   // a snapshot without a Status read
    await sync.syncToCloud();
    const rows = cloud.rows('device_calibration');
    expect(rows.find((x: any) => x.read_at === T - 100)).toMatchObject({ temp_trim_c: -7.1 });
    expect(rows.find((x: any) => x.read_at === T - 40)?.temp_trim_c ?? null).toBeNull();
    expect(cloud.rows('devices').find((x: any) => x.device_id === DEV)).toMatchObject({ largest_free_block: 10228 });
    // Confirmed once: no second probe.
    const before = cloud.requests.length;
    await sync.syncToCloud();
    expect(cloud.requests.slice(before).filter((q) => q.table === 'device_calibration' && q.op === 'select'
      && q.columns === 'temp_trim_c')).toEqual([]);
  });
});

describe('sync.isMissingColumn', () => {
  test('42703, PGRST204 and the messages; not other refusals', () => {
    const { sync } = load(new FakeSupabase({ userId: OWNER }));
    expect(sync.isMissingColumn({ code: '42703', message: 'x' })).toBe(true);
    expect(sync.isMissingColumn({ code: 'PGRST204', message: "Could not find the 'temp_trim_c' column of 'device_calibration' in the schema cache" })).toBe(true);
    expect(sync.isMissingColumn({ message: 'column device_calibration.temp_trim_c does not exist' })).toBe(true);
    expect(sync.isMissingColumn({ code: '42501', message: 'permission denied' })).toBe(false);
    expect(sync.isMissingColumn(null)).toBe(false);
  });
});
