/// <reference types="node" />
/**
 * R6 (field data 2026-10-06): three uploads refused "JWT expired" after the
 * app sat in the background, and one "No cloud session" - nothing lost, but
 * late: one item reached the cloud five hours after this refusal.
 *
 * syncToCloud now retries the whole pass once, after a refresh, when any
 * table push failed with a JWT-expired error - see isAuthExpiredFailure
 * (domain/transport.ts) and the wrapper around syncOnce (lib/sync.ts).
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import { FakeSupabase, supabaseModule } from '../test-utils/fakeSupabase';
import { isAuthExpiredFailure, isTransportFailure } from '../src/domain/transport';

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

async function seedOneVehicle(DB: Repo) {
  await DB.createVehicle({ name: 'Civic' });
}

describe('isAuthExpiredFailure', () => {
  it('matches the literal field-data text, and PGRST301, not an ordinary network failure', () => {
    expect(isAuthExpiredFailure('JWT expired')).toBe(true);
    expect(isAuthExpiredFailure('vehicles: JWT expired')).toBe(true);
    expect(isAuthExpiredFailure('PGRST301')).toBe(true);
    expect(isAuthExpiredFailure('fetch failed: cancelled')).toBe(false);
    expect(isTransportFailure('JWT expired')).toBe(false);   // the two classes do not overlap
  });
});

describe('syncToCloud retries once, after a refresh, on a JWT-expired failure', () => {
  test('a push refused once with JWT expired succeeds on the automatic retry', async () => {
    const cloud = new FakeSupabase({ userId: OWNER });
    const { sync, DB } = load(cloud);
    await seedOneVehicle(DB);

    const refresh = jest.spyOn(cloud.auth, 'refreshSession');
    cloud.fail('vehicles', 'upsert', 'JWT expired');   // times: 1 (default) - only the first attempt fails

    const r = await sync.syncToCloud();

    expect(refresh).toHaveBeenCalledTimes(1);
    // The retry succeeded: no failure reached the caller, and the row landed.
    expect(r.skipped).toBeUndefined();
    expect(r.pushed.vehicles).toBe(1);
    expect(cloud.rows('vehicles')).toHaveLength(1);
  });

  test('a real (non-auth) rejection is reported as usual, with no retry', async () => {
    const cloud = new FakeSupabase({ userId: OWNER });
    const { sync, DB } = load(cloud);
    await seedOneVehicle(DB);

    const refresh = jest.spyOn(cloud.auth, 'refreshSession');
    cloud.fail('vehicles', 'upsert', { message: 'duplicate key value violates unique constraint', code: '23505' });

    const r = await sync.syncToCloud();

    expect(refresh).not.toHaveBeenCalled();
    expect(r.skipped).toMatch(/did not sync/);
    expect(cloud.rows('vehicles')).toHaveLength(0);
  });

  test('a JWT expiry that still fails after the refresh is reported, not retried a second time', async () => {
    const cloud = new FakeSupabase({ userId: OWNER });
    const { sync, DB } = load(cloud);
    await seedOneVehicle(DB);

    const refresh = jest.spyOn(cloud.auth, 'refreshSession');
    cloud.fail('vehicles', 'upsert', 'JWT expired', 2);   // fails both attempts

    const r = await sync.syncToCloud();

    expect(refresh).toHaveBeenCalledTimes(1);   // still only one retry, not a loop
    expect(r.skipped).toMatch(/did not sync/);
    expect(cloud.rows('vehicles')).toHaveLength(0);
  });

  test('no session at all is reported as "No cloud session", not retried', async () => {
    const cloud = new FakeSupabase({ userId: null });
    const { sync, DB } = load(cloud);
    await seedOneVehicle(DB);

    const refresh = jest.spyOn(cloud.auth, 'refreshSession');
    const r = await sync.syncToCloud();

    expect(refresh).not.toHaveBeenCalled();
    expect(r.skipped).toBe('No cloud session');
  });
});


describe('JWT retry includes pending deletion tombstones', () => {
  async function pendingDelete() {
    const cloud = new FakeSupabase({ userId: OWNER });
    const { sync, DB } = load(cloud);
    cloud.seed('vehicles', [{ id: 'deleted-car', owner_id: OWNER, name: 'Deleted', deleted_at: null }]);
    await DB.setSyncOwner(OWNER);
    await DB.tombstoneVehicle('deleted-car');
    return { cloud, sync, DB };
  }

  test('an expired deletion retries once and clears the tombstone only on acceptance', async () => {
    const { cloud, sync, DB } = await pendingDelete();
    const refresh = jest.spyOn(cloud.auth, 'refreshSession');
    cloud.fail('vehicles', 'update', 'JWT expired');
    const r = await sync.syncToCloud();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(cloud.log('vehicles', 'update')).toHaveLength(2);
    expect(r.skipped).toBeUndefined();
    expect(await DB.pendingTombstones()).toEqual([]);
    expect(cloud.rows('vehicles')[0].deleted_at).not.toBeNull();
    expect(await DB.listAllVehicles()).toEqual([]);
  });

  test.each(['JWT expired', 'new row violates row-level security policy'])('%s stays pending, reported, and never resurrected', async (message) => {
    const { cloud, sync, DB } = await pendingDelete();
    const refresh = jest.spyOn(cloud.auth, 'refreshSession');
    cloud.fail('vehicles', 'update', message, 3);
    const r = await sync.syncToCloud();
    expect(refresh).toHaveBeenCalledTimes(message === 'JWT expired' ? 1 : 0);
    expect(cloud.log('vehicles', 'update')).toHaveLength(message === 'JWT expired' ? 2 : 1);
    expect(r.skipped).toContain(message);
    expect(await DB.pendingTombstones()).toEqual(['deleted-car']);
    expect(await DB.listAllVehicles()).toEqual([]);
  });

  test('a refresh failure does not loop or acknowledge a refused deletion', async () => {
    const { cloud, sync, DB } = await pendingDelete();
    const refresh = jest.spyOn(cloud.auth, 'refreshSession').mockRejectedValue(new Error('network unavailable'));
    cloud.fail('vehicles', 'update', 'JWT expired', 3);
    const r = await sync.syncToCloud();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(r.skipped).toContain('JWT expired');
    expect(await DB.pendingTombstones()).toEqual(['deleted-car']);
  });
});
