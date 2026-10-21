/// <reference types="node" />
/**
 * Cranks stay with the battery they were taken on across a replacement, and
 * the new battery's baseline cannot adopt the old battery's cranks.
 *
 * ⚠️ W1-075. The board holds twelve cranks and the phone may have been away.
 * The user fits a new battery and taps "Replaced the battery"; replaceBattery
 * retires the old row and creates a new one with baseline_resistance NULL.
 * They then connect and sync: insertCranks stamped the OLD battery's unsynced
 * cranks with the NEW battery's id, installedRecently was true, and
 * baselineFromCranks took the dying battery's resistance as the new one's
 * "when new" anchor - permanently, since the baseline is written once. Every
 * later reading divides by it, and a failing battery reads healthy for life.
 *
 * The boundary is batteries.removed_at - the moment the user recorded the swap
 * on the phone's clock - NOT installed_at, which is a user-picked date at day
 * granularity that can sit in the past. A crank with no epoch after a
 * replacement stays unattributed: visible on screens (listCranks keeps its
 * IS NULL clause) and excluded from the baseline. Conservative in every case.
 *
 * Run against the REAL db/index.ts through the shim.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import type { CrankEvent } from '../src/device/contract';

type Repo = typeof import('../src/db');

function fresh(): Repo {
  let DB!: Repo;
  jest.isolateModules(() => { DB = require('../src/db'); });
  return DB;
}

const DEV = '441d644f733a';
const OTHER_DEV = '441d645096ae';
const T0 = 1_790_000_000;          // the old battery's life
const SWAP = T0 + 30 * 86400;      // when the user recorded the replacement

let nowSpy: jest.SpyInstance<number, []>;
const setNow = (s: number) => nowSpy.mockReturnValue(s * 1000);
beforeEach(() => { nowSpy = jest.spyOn(Date, 'now').mockReturnValue(T0 * 1000); });
afterEach(() => nowSpy.mockRestore());

function crank(seq: number, epochS: number | null): CrankEvent {
  return {
    seq, uptimeMs: seq * 1000, epochS, vRest: 12.6, vMin: 9.8, iPeak: -300, durationMs: 800,
    rInt: 0.005, ccaEst: 500, tempC: 20, sampleCount: 100, flags: 0, bucketMs: 0.256, prePoints: 1,
    vMax: 14, iMax: 10, iAtVmin: -290, tVminMs: 40, tIpeakMs: 30, tRecoverMs: 600, tCatchMs: 700,
  };
}

/** A vehicle with a board, a first battery A, and three cranks downloaded before any battery existed. */
async function fleetWithOrphans(DB: Repo) {
  const vehicleId = await DB.createVehicle({ name: 'Ute' });
  await DB.upsertDevice({ device_id: DEV, vehicle_id: vehicleId, transport: 'ble' });
  const otherVehicle = await DB.createVehicle({ name: 'Van' });
  await DB.upsertDevice({ device_id: OTHER_DEV, vehicle_id: otherVehicle, transport: 'ble' });
  const a = await DB.createBattery({ vehicle_id: vehicleId, installed_at: T0 - 86400 });
  await DB.insertCranks(DEV, null, [crank(1, T0 + 100), crank(2, T0 + 200), crank(3, null)]);
  await DB.insertCranks(OTHER_DEV, null, [crank(1, T0 + 150)]);
  return { vehicleId, otherVehicle, a };
}

const batteryOf = async (DB: Repo, dev: string, seq: number) =>
  (await (await DB.db()).getFirstAsync<{ battery_id: string | null }>(
    'SELECT battery_id FROM crank_events WHERE device_id = ? AND seq = ?', [dev, seq]))!.battery_id;

describe('attributeCrank (pure)', () => {
  test('truth table', async () => {
    const { attributeCrank } = fresh();
    // No boundary - the vehicle's first battery - takes everything, timed or not.
    expect(attributeCrank(T0, 'B', null)).toBe('B');
    expect(attributeCrank(null, 'B', null)).toBe('B');
    expect(attributeCrank(0, 'B', null)).toBe('B');
    // With a boundary, only a crank timed at or after it belongs to B.
    expect(attributeCrank(SWAP, 'B', SWAP)).toBe('B');
    expect(attributeCrank(SWAP + 1, 'B', SWAP)).toBe('B');
    expect(attributeCrank(SWAP - 1, 'B', SWAP)).toBeNull();
    // No time, or the board's "no clock" zero, is not evidence of either side.
    expect(attributeCrank(null, 'B', SWAP)).toBeNull();
    expect(attributeCrank(undefined, 'B', SWAP)).toBeNull();
    expect(attributeCrank(0, 'B', SWAP)).toBeNull();
  });
});

describe('replaceBattery', () => {
  test('stamps the old battery onto this vehicle\'s unassigned cranks first, then retires it', async () => {
    const DB = fresh();
    const { vehicleId, a } = await fleetWithOrphans(DB);
    setNow(SWAP);
    const b = await DB.replaceBattery(vehicleId, { chemistry: 1 });

    // Before the fix: the three stayed NULL and were adopted by B on the next sync.
    expect(await batteryOf(DB, DEV, 1)).toBe(a);
    expect(await batteryOf(DB, DEV, 2)).toBe(a);
    expect(await batteryOf(DB, DEV, 3)).toBe(a);        // untimed, but captured before the swap was recorded
    // Another vehicle's orphan is not this vehicle's business.
    expect(await batteryOf(DB, OTHER_DEV, 1)).toBeNull();

    const hist = await DB.batteryHistory(vehicleId);
    expect(hist.find((x) => x.id === a)!.removed_at).toBe(SWAP);
    expect((await DB.currentBattery(vehicleId))!.id).toBe(b);
  });

  test('B4.4 review round 1: the retired battery\'s open health alerts resolve with it; other kinds and other vehicles are untouched', async () => {
    const DB = fresh();
    const { vehicleId } = await fleetWithOrphans(DB);
    const other = await DB.createVehicle({ name: 'Other' });
    for (const kind of ['soh_replace', 'soh_watch', 'soc_low'] as const) {
      await DB.raiseAlert({ vehicle_id: vehicleId, device_id: DEV, kind, severity: 'warn', title: 't', body: 'b' });
    }
    await DB.raiseAlert({ vehicle_id: other, device_id: OTHER_DEV, kind: 'soh_replace', severity: 'critical', title: 't', body: 'b' });
    setNow(SWAP);
    await DB.replaceBattery(vehicleId, {});
    expect((await DB.listOpenAlertKinds(vehicleId)).sort()).toEqual(['soc_low']);
    expect(await DB.listOpenAlertKinds(other)).toEqual(['soh_replace']);
  });

  test('with no current battery it just creates one and stamps nothing', async () => {
    const DB = fresh();
    const vehicleId = await DB.createVehicle({ name: 'Ute' });
    await DB.upsertDevice({ device_id: DEV, vehicle_id: vehicleId, transport: 'ble' });
    await DB.insertCranks(DEV, null, [crank(1, T0)]);
    const b = await DB.replaceBattery(vehicleId, {});
    expect((await DB.currentBattery(vehicleId))!.id).toBe(b);
    expect(await batteryOf(DB, DEV, 1)).toBeNull();
  });
});

describe('attributionStart', () => {
  test('is the previous battery\'s removed_at, and null for a vehicle\'s first battery', async () => {
    const DB = fresh();
    const { vehicleId, a } = await fleetWithOrphans(DB);
    expect(await DB.attributionStart(a, vehicleId)).toBeNull();
    setNow(SWAP);
    const b = await DB.replaceBattery(vehicleId, {});
    expect(await DB.attributionStart(b, vehicleId)).toBe(SWAP);
    expect(await DB.attributionStart(a, vehicleId)).toBeNull();   // A had no predecessor
    // A third battery: the boundary is the SECOND one's removal, not the first's.
    setNow(SWAP + 86400);
    const c = await DB.replaceBattery(vehicleId, {});
    expect(await DB.attributionStart(c, vehicleId)).toBe(SWAP + 86400);
    expect(await DB.attributionStart(b, vehicleId)).toBe(SWAP);
  });
});

describe('insertCranks with a boundary', () => {
  test('stores NULL for a crank timed before the swap, B at or after it, NULL when untimed', async () => {
    const DB = fresh();
    const { vehicleId } = await fleetWithOrphans(DB);
    setNow(SWAP);
    const b = await DB.replaceBattery(vehicleId, {});
    const start = await DB.attributionStart(b, vehicleId);
    await DB.insertCranks(DEV, { id: b, startEpoch: start }, [
      crank(10, SWAP - 3600),   // the old battery's last start, synced late
      crank(11, SWAP),
      crank(12, SWAP + 3600),
      crank(13, null),          // board clock unknown
      crank(14, 0),             // board had no time sync
    ]);
    expect(await batteryOf(DB, DEV, 10)).toBeNull();  // before the fix: B
    expect(await batteryOf(DB, DEV, 11)).toBe(b);
    expect(await batteryOf(DB, DEV, 12)).toBe(b);
    expect(await batteryOf(DB, DEV, 13)).toBeNull();
    expect(await batteryOf(DB, DEV, 14)).toBeNull();
  });

  test('the string form (wave-2 callers) still stamps unconditionally, as a first battery would', async () => {
    const DB = fresh();
    const { a } = await fleetWithOrphans(DB);
    await DB.insertCranks(DEV, a, [crank(20, T0 - 10_000), crank(21, null)]);
    expect(await batteryOf(DB, DEV, 20)).toBe(a);
    expect(await batteryOf(DB, DEV, 21)).toBe(a);
  });

  test('null battery stores NULL', async () => {
    const DB = fresh();
    await fleetWithOrphans(DB);
    await DB.insertCranks(DEV, null, [crank(30, SWAP)]);
    expect(await batteryOf(DB, DEV, 30)).toBeNull();
  });
});

describe('adoptOrphanCranks with a boundary', () => {
  test('adopts only unassigned cranks timed at or after it; without one, adopts them all', async () => {
    const DB = fresh();
    const { vehicleId } = await fleetWithOrphans(DB);
    // Orphans on both sides of the boundary, left there deliberately (as a
    // pre-swap download that the replace flow did not catch would be).
    await DB.insertCranks(DEV, null, [crank(40, SWAP - 1), crank(41, SWAP), crank(42, null)]);
    setNow(SWAP);
    const b = await DB.replaceBattery(vehicleId, {});
    // replaceBattery already stamped everything that was NULL at that moment
    // onto the OLD battery; add fresh orphans after it to test adopt itself.
    await DB.insertCranks(DEV, null, [crank(50, SWAP - 1), crank(51, SWAP), crank(52, null)]);

    expect(await DB.adoptOrphanCranks(DEV, b, SWAP)).toBe(1);
    expect(await batteryOf(DB, DEV, 50)).toBeNull();     // before the fix: adopted by B
    expect(await batteryOf(DB, DEV, 51)).toBe(b);
    expect(await batteryOf(DB, DEV, 52)).toBeNull();     // untimed stays unattributed

    // No boundary (a vehicle's first battery): everything unassigned is adopted.
    expect(await DB.adoptOrphanCranks(DEV, b, null)).toBe(2);
    expect(await batteryOf(DB, DEV, 50)).toBe(b);
    expect(await batteryOf(DB, DEV, 52)).toBe(b);
  });
});

describe('listCranksForBattery', () => {
  test('returns only cranks stamped with that battery - not NULL rows, not the previous battery\'s', async () => {
    const DB = fresh();
    const { vehicleId, a } = await fleetWithOrphans(DB);
    setNow(SWAP);
    const b = await DB.replaceBattery(vehicleId, {});
    await DB.insertCranks(DEV, { id: b, startEpoch: SWAP }, [crank(60, SWAP - 1), crank(61, SWAP + 1), crank(62, SWAP + 2)]);

    const forB = await DB.listCranksForBattery(DEV, b, 100);
    expect(forB.map((c) => c.seq).sort()).toEqual([61, 62]);
    const forA = await DB.listCranksForBattery(DEV, a, 100);
    expect(forA.map((c) => c.seq).sort()).toEqual([1, 2, 3]);
    // The lenient listCranks still shows the unattributed one, by design.
    const shown = await DB.listCranks(DEV, 100, b);
    expect(shown.map((c) => c.seq)).toContain(60);
    // And the limit is honoured newest-first.
    expect((await DB.listCranksForBattery(DEV, b, 1)).map((c) => c.seq)).toEqual([62]);
  });
});
