/// <reference types="node" />
/**
 * W1-051: the calibration a measurement was taken under reaches the mirror
 * and the archive, and the device row says which app build wrote it.
 *
 * ⚠️ A CURRENT READING IS ONLY AS GOOD AS THE ZERO UNDER IT. The phone has
 * kept one device_calibration row per Config read since schema v16 - when the
 * channel was zeroed, at what temperature, the trims, and on 0.28 the ADC's
 * CRC and reinit counters - and none of it left the phone. Lose the phone and
 * every amp-hour figure in the mirror loses the one fact that says whether it
 * can be believed. The cloud table (20261001170000) is applied; nothing wrote
 * to it, and devices.js_build had no writer either.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import { FakeSupabase, supabaseModule } from '../test-utils/fakeSupabase';
import { fakeConfig } from '../test-utils/fakeTransport';
import { JS_BUILD } from '../src/version';
import { buildExport, type ExportInput } from '../src/domain/exportBuilder';
import { DEFAULT_SELECTION } from '../src/domain/exportSelection';

type Sync = typeof import('../src/lib/sync');
type Repo = typeof import('../src/db');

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
const H = 3600;

let nowSpy: jest.SpyInstance<number, []>;
beforeEach(() => { nowSpy = jest.spyOn(Date, 'now').mockReturnValue(T * 1000); });
afterEach(() => nowSpy.mockRestore());

const CLOUD_COLS = ['owner_id', 'device_id', 'read_at', 'calibrated_at', 'volts_calibrated', 'zeroed',
  'zero_temp_c', 'shunt_micro_ohm', 'v_gain_ppm', 'v_offset_uv', 'zero_counts', 'crc_proven',
  'crc_enforced', 'crc_bad', 'reinits'].sort();

describe('calibrationRow: an explicit column list, 0/1 converted to boolean', () => {
  const { sync } = load(null);
  const base = {
    device_id: DEV, read_at: T, calibrated_at: 0, volts_calibrated: 1, zeroed: 0, zero_temp_c: 21.5,
    shunt_micro_ohm: 100, v_gain_ppm: -120, v_offset_uv: 35, zero_counts: -726, crc_proven: 1,
    crc_enforced: 0, crc_bad: 5, reinits: 2,
  };

  test('every cloud column, and nothing else', () => {
    expect(Object.keys(sync.calibrationRow(base, OWNER)).sort()).toEqual(CLOUD_COLS);
  });

  test('the four flags are real booleans; 0 is FALSE, not absent', () => {
    expect(sync.calibrationRow(base, OWNER)).toMatchObject({
      owner_id: OWNER, volts_calibrated: true, zeroed: false, crc_proven: true, crc_enforced: false,
      zero_counts: -726, crc_bad: 5, reinits: 2, v_gain_ppm: -120,
    });
  });

  test('a 0.25 board\'s unreported 0.28 fields stay NULL, never false or 0', () => {
    const r = sync.calibrationRow({ ...base, zero_counts: null, crc_proven: null, crc_enforced: null,
      crc_bad: null, reinits: null, zeroed: null }, OWNER);
    expect(r).toMatchObject({ zero_counts: null, crc_proven: null, crc_enforced: null,
      crc_bad: null, reinits: null, zeroed: null });
  });
});

describe('the push', () => {
  async function seed(DB: Repo) {
    const vid = await DB.createVehicle({ name: 'Civic' });
    await DB.upsertDevice({ device_id: DEV, vehicle_id: vid, transport: 'ble', firmware: '0.28.0' });
    // Three Config reads a day apart; the newest from a 0.28 board after `zero`.
    await DB.recordDeviceCalibration(DEV, fakeConfig(), T - 48 * H);
    await DB.recordDeviceCalibration(DEV, fakeConfig(), T - 24 * H);
    await DB.recordDeviceCalibration(DEV, fakeConfig({ zeroed: true, zeroTempC: 19,
      crcProven: true, crcEnforced: true, crcBad: 0, reinits: 1, zeroCounts: -700 } as any), T);
  }

  test('every local row goes up, owner-scoped, and a second run sends only the overlap', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
    const { sync, DB } = load(cloud);
    await seed(DB);

    const r1 = await sync.syncToCloud();
    expect(r1.skipped).toBeUndefined();
    const up = cloud.rows('device_calibration').sort((a, b) => a.read_at - b.read_at);
    expect(up).toHaveLength(3);
    expect(up.every((r) => r.owner_id === OWNER && r.device_id === DEV)).toBe(true);
    expect(up[2]).toMatchObject({ read_at: T, zeroed: true, zero_temp_c: 19, crc_proven: true,
      crc_enforced: true, crc_bad: 0, reinits: 1, zero_counts: -700 });
    // A 0.25-shaped Config: zeroed false is a fact; the ADC fields were not reported.
    expect(up[0]).toMatchObject({ zeroed: false, crc_proven: null, reinits: null });

    const before = cloud.requests.length;
    await sync.syncToCloud();
    const again = cloud.requests.slice(before)
      .filter((r) => r.table === 'device_calibration' && r.op === 'upsert' && !r.error)
      .reduce((n, r) => n + r.rows, 0);
    expect(again).toBe(1);                 // the newest, inside the one-hour overlap
  });

  test('a refused push keeps the rows for the next run (the watermark does not move)', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
    const { sync, DB } = load(cloud);
    await seed(DB);
    cloud.fail('device_calibration', 'upsert', 'relation "public.device_calibration" does not exist');
    await sync.syncToCloud();
    expect(cloud.rows('device_calibration')).toHaveLength(0);
    await sync.syncToCloud();
    expect(cloud.rows('device_calibration')).toHaveLength(3);
  });

  test('the devices row carries js_build from src/version.ts', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
    const { sync, DB } = load(cloud);
    await seed(DB);
    await sync.syncToCloud();
    const [dev] = cloud.rows('devices');
    expect(dev.js_build).toBe(JS_BUILD);
  });
});

describe('the export carries the calibration history', () => {
  const input = (): ExportInput => ({
    generatedAt: new Date('2026-10-01T12:00:00Z'), appVersion: 'test',
    vehicles: [{ id: 'v1', name: 'Civic', make: null, model: null, year: null, vin: null, plate: null, archived_at: null }],
    batteries: [], cranks: {}, waveforms: {}, ocv: {}, samples: {}, rollups: {}, estimator: {}, alerts: [],
    devices: [{ device_id: 'dev1', vehicle_id: 'v1', firmware: '0.28.0', transport: 'ble' }],
    calibration: { dev1: [
      { device_id: 'dev1', read_at: 1_790_000_000, calibrated_at: 0, volts_calibrated: 0, zeroed: 0,
        zero_temp_c: null, shunt_micro_ohm: 100, v_gain_ppm: 0, v_offset_uv: 0, zero_counts: null,
        crc_proven: null, crc_enforced: null, crc_bad: null, reinits: null },
      { device_id: 'dev1', read_at: 1_790_086_400, calibrated_at: 1_790_080_000, volts_calibrated: 1,
        zeroed: 1, zero_temp_c: 19, shunt_micro_ohm: 100, v_gain_ppm: -120, v_offset_uv: 35,
        zero_counts: -726, crc_proven: 1, crc_enforced: 1, crc_bad: 5, reinits: 2 },
    ] },
  } as unknown as ExportInput);

  test('calibration.csv: one row per Config read, oldest first, blanks for "not reported"', () => {
    const es = buildExport({ ...DEFAULT_SELECTION, kinds: ['samples'] }, input());
    const e = es.find((x) => x.name === 'calibration.csv');
    expect(e).toBeDefined();
    const lines = new TextDecoder().decode(e!.data).split('\n');
    expect(lines[0]).toBe('device_id,file_stem,read_at_iso,read_at,calibrated_at_iso,volts_calibrated,zeroed,'
      // E45 F2: temp_trim_C appended (firmware 0.47 Status byte 5); blank = not reported.
      + 'zero_temp_C,shunt_micro_ohm,v_gain_ppm,v_offset_uv,zero_counts,crc_proven,crc_enforced,crc_bad,reinits,temp_trim_C');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toBe('dev1,civic,2026-09-21T14:13:20.000Z,1790000000,,0,0,,100,0,0,,,,,,');
    expect(lines[2]).toBe('dev1,civic,2026-09-22T14:13:20.000Z,1790086400,2026-09-22T12:26:40.000Z,1,1,19,100,-120,35,-726,1,1,5,2,');
  });

  test('the README says what the file is', () => {
    const es = buildExport({ ...DEFAULT_SELECTION, kinds: ['samples'] }, input());
    const readme = new TextDecoder().decode(es.find((x) => x.name === 'README.txt')!.data);
    expect(readme).toMatch(/calibration\.csv/);
  });
});
