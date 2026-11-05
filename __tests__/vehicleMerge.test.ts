/// <reference types="node" />
/**
 * OPEN_WORK E16: one car recorded as several vehicles. The merge is one cloud column, vehicles.merged_into. No row
 * moves, no phone writes it, and clearing it undoes it. These pin that it reaches a phone, that a sync cannot roll
 * it back, and which boards a merged vehicle then reads.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import { FakeSupabase, supabaseModule } from '../test-utils/fakeSupabase';
import type { CrankEvent } from '../src/device/contract';
import { boardsOf, summaryForBoard } from '../src/state/fleetSort';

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
const T = 1_790_000_000;
const crank = (seq: number, epochS: number): CrankEvent => ({
  seq, uptimeMs: 1000 * seq, epochS, vRest: 12.6, vMin: 8.2, iPeak: -850, durationMs: 1100,
  rInt: 0.005, ccaEst: 500, tempC: 30, sampleCount: 4000, flags: 0, bucketMs: 0.256, prePoints: 312,
  vMax: 14.2, iMax: 40, iAtVmin: -840, tVminMs: 0, tIpeakMs: 0, tRecoverMs: 700, tCatchMs: 650,
});

let nowSpy: jest.SpyInstance<number, []>;
beforeEach(() => { nowSpy = jest.spyOn(Date, 'now').mockReturnValue(T * 1000); });
afterEach(() => nowSpy.mockRestore());

describe('the local record of a merge', () => {
  async function car(DB: Repo) {
    const target = await DB.createVehicle({ name: 'New' });
    const old = await DB.createVehicle({ name: 'Old' });
    const other = await DB.createVehicle({ name: 'Other' });
    const newBat = await DB.createBattery({ vehicle_id: target, chemistry: 0, rated_cca: 640 });
    const oldBat = await DB.createBattery({ vehicle_id: old, chemistry: 1, rated_cca: 640 });
    const otherBat = await DB.createBattery({ vehicle_id: other, chemistry: 0, rated_cca: 640 });
    await DB.upsertDevice({ device_id: 'aaaaaaaaaaaa', vehicle_id: target, transport: 'ble' });
    await DB.upsertDevice({ device_id: 'bbbbbbbbbbbb', vehicle_id: old, transport: 'ble' });
    await DB.upsertDevice({ device_id: 'cccccccccccc', vehicle_id: other, transport: 'ble' });
    await DB.insertCranks('aaaaaaaaaaaa', newBat, [crank(1, T)]);
    await DB.insertCranks('bbbbbbbbbbbb', oldBat, [crank(1, T - 900), crank(2, T - 800)]);
    await DB.insertCranks('cccccccccccc', otherBat, [crank(1, T - 700)]);
    return { target, old, other, newBat, oldBat, otherBat };
  }

  test('a merged vehicle leaves both lists and stays in the one sync reads; clearing it brings it back', async () => {
    const { DB } = load(new FakeSupabase({ userId: OWNER, clock: () => T * 1000 }));
    const { target, old } = await car(DB);
    const before = (await DB.getVehicle(old))!.updated_at;
    await DB.setVehicleMergedInto(old, target);
    expect((await DB.listVehicles()).map((v) => v.name)).not.toContain('Old');
    expect((await DB.listAllVehicles()).map((v) => v.name)).toContain('Old');
    await DB.archiveVehicle(old);
    expect((await DB.listArchivedVehicles()).map((v) => v.name)).not.toContain('Old');
    await DB.unarchiveVehicle(old);
    nowSpy.mockReturnValue((T + 500) * 1000);
    await DB.setVehicleMergedInto(old, null);
    expect((await DB.listVehicles()).map((v) => v.name)).toContain('Old');
    expect(before).toBeLessThanOrEqual((await DB.getVehicle(old))!.updated_at);
  });

  test('a merged, unarchived vehicle does not hold its board against pairing under a name nobody can see', async () => {
    const { DB } = load(new FakeSupabase({ userId: OWNER, clock: () => T * 1000 }));
    const { target, old } = await car(DB);
    expect((await DB.activeVehicleForDevice('bbbbbbbbbbbb'))?.id).toBe(old);
    await DB.setVehicleMergedInto(old, target);
    expect(await DB.activeVehicleForDevice('bbbbbbbbbbbb')).toBeNull();
  });

  test('setting it says whether anything changed', async () => {
    const { DB } = load(new FakeSupabase({ userId: OWNER, clock: () => T * 1000 }));
    const { target, old } = await car(DB);
    expect(await DB.setVehicleMergedInto(old, target)).toBe(true);
    expect(await DB.setVehicleMergedInto(old, target)).toBe(false);
    expect(await DB.setVehicleMergedInto(old, null)).toBe(true);
    expect(await DB.setVehicleMergedInto(old, null)).toBe(false);
  });

  test('setting it is not an edit: updated_at does not move, so no phone pushes it back', async () => {
    const { DB } = load(new FakeSupabase({ userId: OWNER, clock: () => T * 1000 }));
    const { target, old } = await car(DB);
    const before = (await DB.getVehicle(old))!.updated_at;
    nowSpy.mockReturnValue((T + 500) * 1000);
    await DB.setVehicleMergedInto(old, target);
    expect((await DB.getVehicle(old))!.updated_at).toBe(before);
  });

  test('the earlier boards are read from the merged vehicles\' starts, and no other vehicle\'s', async () => {
    const { DB } = load(new FakeSupabase({ userId: OWNER, clock: () => T * 1000 }));
    const { target, old, oldBat } = await car(DB);
    expect(await DB.earlierBoardsForVehicle(target)).toEqual([]);
    await DB.setVehicleMergedInto(old, target);
    expect(await DB.earlierBoardsForVehicle(target)).toEqual([{
      deviceId: 'bbbbbbbbbbbb', batteryIds: [oldBat], chemistry: 1, firstCrankS: T - 900, lastCrankS: T - 800, ratedAh: null, untilS: null, zeroed: null,
    }]);
  });

  test('a board now on another car stops at its last start here; one still on a merged vehicle never left', async () => {
    const { DB } = load(new FakeSupabase({ userId: OWNER, clock: () => T * 1000 }));
    const { target, old, other } = await car(DB);
    await DB.setVehicleMergedInto(old, target);
    expect((await DB.earlierBoardsForVehicle(target))[0].untilS).toBeNull();
    await DB.upsertDevice({ device_id: 'bbbbbbbbbbbb', vehicle_id: other, transport: 'ble' });
    expect((await DB.earlierBoardsForVehicle(target))[0].untilS).toBe(T - 800);
  });

  test('one board across two merged vehicles is one board, bounded by its last start on either', async () => {
    const { DB } = load(new FakeSupabase({ userId: OWNER, clock: () => T * 1000 }));
    const { target, old, other, oldBat, otherBat } = await car(DB);
    await DB.insertCranks('bbbbbbbbbbbb', otherBat, [crank(3, T - 100)]);
    await DB.setVehicleMergedInto(old, target);
    await DB.setVehicleMergedInto(other, target);
    const boards = await DB.earlierBoardsForVehicle(target);
    const b = boards.find((x) => x.deviceId === 'bbbbbbbbbbbb')!;
    expect(b.batteryIds.sort()).toEqual([oldBat, otherBat].sort());
    expect(b.firstCrankS).toBe(T - 900);
    expect(b.lastCrankS).toBe(T - 100);
    expect(b.untilS).toBeNull();
    // Now on a car that is not part of this one: it stops at its last start on EITHER merged vehicle.
    const elsewhere = await DB.createVehicle({ name: 'Elsewhere' });
    await DB.upsertDevice({ device_id: 'bbbbbbbbbbbb', vehicle_id: elsewhere, transport: 'ble' });
    expect((await DB.earlierBoardsForVehicle(target)).find((x) => x.deviceId === 'bbbbbbbbbbbb')!.untilS).toBe(T - 100);
    expect(boards.map((x) => x.deviceId).sort()).toEqual(['bbbbbbbbbbbb', 'cccccccccccc']);
    expect((await DB.listCranksForBatteries('bbbbbbbbbbbb', b.batteryIds, 100)).map((c) => c.seq)).toEqual([3, 2, 1]);
    expect(await DB.listCranksForBatteries('bbbbbbbbbbbb', [], 100)).toEqual([]);
  });
});

describe('the boards a vehicle shows', () => {
  const earlier = { deviceId: 'old', untilS: 500, zeroed: 1 };
  test('its own first, then earlier ones with when each stopped counting', () => {
    expect(boardsOf({ device: { device_id: 'now', zeroed: 0 }, earlierBoards: [earlier] })).toEqual([
      { deviceId: 'now', untilS: null, zeroed: 0 },
      { deviceId: 'old', untilS: 500, zeroed: 1 },
    ]);
    expect(boardsOf({ movedBoard: { deviceId: 'gone', lastCrankS: 90, zeroed: null } })).toEqual([{ deviceId: 'gone', untilS: 90, zeroed: null }]);
    expect(boardsOf(null)).toEqual([]);
  });
  test('a board that is also its own is listed once, as its own', () => {
    expect(boardsOf({ device: { device_id: 'old' }, earlierBoards: [earlier] })).toEqual([{ deviceId: 'old', untilS: null, zeroed: null }]);
  });
  test('an earlier board\'s records name the vehicle they show under; the car a board is on still comes first', () => {
    const target = { device: { device_id: 'now' }, earlierBoards: [earlier] };
    const onIt = { device: { device_id: 'old' } };
    expect(summaryForBoard([target], 'old')).toBe(target);
    expect(summaryForBoard([target, onIt], 'old')).toBe(onIt);
    expect(summaryForBoard([target], 'nobody')).toBeUndefined();
  });
});

describe('through a sync', () => {
  const OLD = '11111111-1111-4111-8111-111111111111';
  const NEW = '22222222-2222-4222-8222-222222222222';
  test('the cloud\'s value reaches the phone, a later sync does not roll it back, and clearing it comes through', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
    const { sync, DB } = load(cloud);
    await DB.createVehicle({ id: OLD, name: 'Old' });
    await DB.createVehicle({ id: NEW, name: 'New' });
    await sync.syncToCloud();
    const row = cloud.tableRows('vehicles').find((v: any) => v.id === OLD)!;
    expect(row).toBeDefined();
    // Nothing the phone sends names the column.
    expect('merged_into' in row).toBe(false);

    row.merged_into = NEW;
    const adopted = await sync.syncToCloud();
    expect((await DB.getVehicle(OLD))!.merged_into).toBe(NEW);
    // Counted as pulled, so the store repaints the fleet.
    expect(adopted.pulled?.vehicles).toBeGreaterThan(0);
    expect((await DB.listVehicles()).map((v) => v.id)).not.toContain(OLD);
    expect(cloud.tableRows('vehicles').find((v: any) => v.id === OLD)!.merged_into).toBe(NEW);

    await sync.syncToCloud();
    expect((await DB.getVehicle(OLD))!.merged_into).toBe(NEW);
    expect(cloud.tableRows('vehicles').find((v: any) => v.id === OLD)!.merged_into).toBe(NEW);

    cloud.tableRows('vehicles').find((v: any) => v.id === OLD)!.merged_into = null;
    await sync.syncToCloud();
    expect((await DB.getVehicle(OLD))!.merged_into).toBeNull();
    expect((await DB.listVehicles()).map((v) => v.id)).toContain(OLD);
  });

  test('a soft-deleted row\'s merge does not reach the phone', async () => {
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000 });
    const { sync, DB } = load(cloud);
    await DB.createVehicle({ id: OLD, name: 'Old' });
    await DB.createVehicle({ id: NEW, name: 'New' });
    await sync.syncToCloud();
    const row = cloud.tableRows('vehicles').find((v: any) => v.id === OLD)!;
    row.merged_into = NEW;
    row.deleted_at = T;
    await sync.syncToCloud();
    expect((await DB.getVehicle(OLD))!.merged_into ?? null).toBeNull();
  });
});
