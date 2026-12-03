/// <reference types="node" />
/**
 * OPEN_WORK E46 (A): a fresh install's restore keeps the cloud's timestamps, and its first push rewrites none of them.
 *
 * ⚠️ JS 81 HAD THIS BUG, NOT ONLY THE OCTOBER BUNDLE. pullEverything created every vehicle with createVehicle (stamped
 * now), archived the archived ones with archiveVehicle (stamped now again), and upserted every board with upsertDevice
 * (created_at now); the next push sent created_at, updated_at and archived_at for every vehicle and created_at for
 * every board. On 2026-12-02 a fresh install signing in rewrote all 8 of Chris's vehicles to 17:52:00Z. Reproduced on
 * that day's rows through the real sync.ts at 3f57e5b: 73 columns differed from the cloud after restore and push;
 * after this fix, none. archived_at is not only a label: it is a route-attribution boundary (routeAttribution.ts).
 *
 * Synthetic rows only (the real ones are a user's location history).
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
const T = 1_796_233_920;   // "now": the minute the iPad signed in
const DEV = '1c8f5733aaaa';
const DEV2 = '1c8f5733bbbb';

/** The cloud as a phone that has been using the account left it. */
function seeded(): FakeSupabase {
  const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000, primaryKeys: { devices: 'device_id' } });
  cloud.seed('vehicles', [
    { id: 'veh-live', owner_id: OWNER, name: 'Camry', make: null, model: null, year: null, vin: null, plate: null, color: null,
      created_at: 1_793_301_280, updated_at: 1_794_500_000, archived_at: null, deleted_at: null },
    { id: 'veh-old', owner_id: OWNER, name: 'Old car', make: null, model: null, year: null, vin: null, plate: null, color: null,
      created_at: 1_790_309_879, updated_at: 1_793_809_063, archived_at: 1_793_809_063, deleted_at: null },
  ]);
  cloud.seed('devices', [
    { device_id: DEV, owner_id: OWNER, vehicle_id: 'veh-live', label: null, firmware: '0.47.0', hardware: null,
      transport: 'ble', last_seen_at: T - 600, created_at: 1_793_213_616 },
    { device_id: DEV2, owner_id: OWNER, vehicle_id: 'veh-old', label: null, firmware: '0.25.0', hardware: null,
      transport: 'ble', last_seen_at: 1_793_000_000, created_at: 1_790_309_900 },
  ]);
  cloud.seed('batteries', [
    { id: 'bat-old', owner_id: OWNER, vehicle_id: 'veh-live', device_id: DEV, chemistry: 0, rated_cca: 600, rated_ah: 60,
      reserve_capacity_min: null, group_size: '24F', brand: 'X', part_number: null, barcode_raw: null, date_code: null,
      manufactured_at: null, installed_at: 1_685_638_800, removed_at: 1_794_855_362, baseline_resistance: 0.005,
      baseline_source: 'first-cranks', notes: null, created_at: 1_793_301_281, updated_at: 1_794_855_362,
      rated_cca_source: 'user', rating_standard: null },
    { id: 'bat-new', owner_id: OWNER, vehicle_id: 'veh-live', device_id: DEV, chemistry: 0, rated_cca: 650, rated_ah: 60,
      reserve_capacity_min: null, group_size: '24F', brand: 'Y', part_number: null, barcode_raw: null, date_code: null,
      manufactured_at: null, installed_at: 1_794_855_327, removed_at: null, baseline_resistance: null,
      baseline_source: null, notes: null, created_at: 1_794_855_658, updated_at: 1_794_873_488,
      rated_cca_source: 'label', rating_standard: 'SAE' },
  ]);
  return cloud;
}

let nowSpy: jest.SpyInstance<number, []>;
beforeEach(() => { nowSpy = jest.spyOn(Date, 'now').mockReturnValue(T * 1000); });
afterEach(() => nowSpy.mockRestore());

const VEH_COLS = ['created_at', 'updated_at', 'archived_at'] as const;
const BAT_COLS = ['vehicle_id', 'device_id', 'chemistry', 'rated_cca', 'rated_ah', 'reserve_capacity_min', 'group_size',
  'brand', 'part_number', 'barcode_raw', 'date_code', 'manufactured_at', 'installed_at', 'removed_at',
  'baseline_resistance', 'baseline_source', 'notes', 'created_at', 'updated_at', 'rated_cca_source', 'rating_standard'];
const pick = (r: Record<string, any> | undefined, cols: readonly string[]) =>
  Object.fromEntries(cols.map((c) => [c, r?.[c] ?? null]));

describe('E46 (A): the restore keeps the cloud\'s stamps', () => {
  test('BEFORE (JS 81\'s restore calls, reproduced): createVehicle and archiveVehicle stamp the restoring phone\'s clock', async () => {
    const { DB } = load(seeded());
    // What pullEverything did at 3f57e5b for an archived vehicle it did not hold.
    await DB.createVehicle({ id: 'veh-old', name: 'Old car' });
    await DB.archiveVehicle('veh-old');
    expect(pick((await DB.getVehicle('veh-old'))!, VEH_COLS)).toEqual({ created_at: T, updated_at: T, archived_at: T });
  });

  test('AFTER: a fresh install holds exactly the cloud\'s vehicle, device and battery stamps', async () => {
    const cloud = seeded();
    const seed = { v: cloud.rows('vehicles'), d: cloud.rows('devices'), b: cloud.rows('batteries') };
    const { sync, DB } = load(cloud);
    const r = await sync.syncToCloud();
    expect(r.skipped).toBeUndefined();
    for (const v of seed.v) expect([v.id, pick((await DB.getVehicle(v.id))!, VEH_COLS)]).toEqual([v.id, pick(v, VEH_COLS)]);
    const devs = await DB.listDevices();
    for (const d of seed.d) expect([d.device_id, devs.find((x) => x.device_id === d.device_id)?.created_at]).toEqual([d.device_id, d.created_at]);
    for (const b of seed.b) expect([b.id, pick((await DB.batteryById(b.id))!, BAT_COLS)]).toEqual([b.id, pick(b, BAT_COLS)]);
  });

  test('AFTER: restore, then push - the cloud rows are byte-identical on every one of those columns', async () => {
    const cloud = seeded();
    const seed = { v: cloud.rows('vehicles'), d: cloud.rows('devices'), b: cloud.rows('batteries') };
    const { sync } = load(cloud);
    await sync.syncToCloud();   // restore
    await sync.syncToCloud();   // the push that used to send the restore's clock back
    nowSpy.mockReturnValue((T + 3600) * 1000);
    await sync.syncToCloud();   // and a later one
    for (const v of seed.v) {
      expect([v.id, pick(cloud.rows('vehicles').find((x) => x.id === v.id), VEH_COLS)]).toEqual([v.id, pick(v, VEH_COLS)]);
    }
    for (const d of seed.d) {
      expect([d.device_id, cloud.rows('devices').find((x) => x.device_id === d.device_id)?.created_at]).toEqual([d.device_id, d.created_at]);
    }
    for (const b of seed.b) {
      expect([b.id, pick(cloud.rows('batteries').find((x) => x.id === b.id), BAT_COLS)]).toEqual([b.id, pick(b, BAT_COLS)]);
    }
  });

  test('a newer cloud edit brings its own archived_at, and an earlier created_at repairs a restore\'s stamp', async () => {
    const cloud = seeded();
    const { sync, DB } = load(cloud);
    // This phone holds the vehicle as an older build's restore left it: everything stamped at the restore.
    await DB.createVehicle({ id: 'veh-old', name: 'Old car', created_at: T - 100, updated_at: T - 100, archived_at: T - 100 });
    // The cloud's copy is a newer edit (a data fix, say) carrying the original stamps.
    cloud.seed('vehicles', [{ ...cloud.rows('vehicles').find((x) => x.id === 'veh-old'), updated_at: T + 10 }]);
    nowSpy.mockReturnValue((T + 20) * 1000);
    await sync.syncToCloud();
    expect(pick((await DB.getVehicle('veh-old'))!, VEH_COLS)).toEqual({ created_at: 1_790_309_879, updated_at: T + 10, archived_at: 1_793_809_063 });
  });

  test('created_at only ever moves earlier: a cloud row holding a restore\'s later stamp never replaces a device\'s original', async () => {
    const cloud = seeded();
    const { sync, DB } = load(cloud);
    await DB.createVehicle({ id: 'veh-live', name: 'Camry', created_at: 1_793_301_280, updated_at: 1_794_500_000 });
    await DB.upsertDevice({ device_id: DEV, vehicle_id: 'veh-live', transport: 'ble', created_at: 1_793_213_616 });
    // The cloud as the iPad's push left it: created_at stamped at the restore, the same updated_at.
    cloud.seed('vehicles', [{ ...cloud.rows('vehicles').find((x) => x.id === 'veh-live'), created_at: T }]);
    cloud.seed('devices', [{ ...cloud.rows('devices').find((x) => x.device_id === DEV), created_at: T }]);
    await sync.syncToCloud();
    expect((await DB.getVehicle('veh-live'))!.created_at).toBe(1_793_301_280);
    expect((await DB.listDevices()).find((d) => d.device_id === DEV)!.created_at).toBe(1_793_213_616);
    // ...and the device's own push puts the original back.
    expect(cloud.rows('devices').find((x) => x.device_id === DEV)!.created_at).toBe(1_793_213_616);
  });
});

/**
 * The mirror's guard_stale_row_update (20261002050000) for vehicles and batteries, which the plain fake lacks: an
 * upsert carrying an OLDER updated_at than the row holds is ignored; an equal or newer one is applied.
 */
function withStaleRowGuard(cloud: FakeSupabase): FakeSupabase {
  const from0 = cloud.from.bind(cloud);
  (cloud as any).from = (table: string) => {
    const q: any = from0(table);
    if (table !== 'vehicles' && table !== 'batteries') return q;
    const up0 = q.upsert.bind(q);
    q.upsert = (rows: any, opts: any) => {
      const held = new Map(cloud.tableRows(table).map((r) => [r.id, r]));
      const keep = (Array.isArray(rows) ? rows : [rows])
        .filter((r: any) => !(held.get(r.id) && r.updated_at < held.get(r.id)!.updated_at));
      return up0(keep, opts);
    };
    return q;
  };
  return cloud;
}

describe('E46 (A, review): a stale restore\'s clock in the cloud does not spread to a device that kept the originals', () => {
  const C0 = 1_790_309_879; const A0 = 1_793_809_063;   // the original stamps
  const TR = 1_796_233_920;                              // a JS 50 first session's clock

  test('archived_at: the earlier stamp is kept when both copies are archived, here and then in the cloud', async () => {
    const cloud = withStaleRowGuard(new FakeSupabase({ userId: OWNER, clock: () => T * 1000, primaryKeys: { devices: 'device_id' } }));
    cloud.seed('vehicles', [{ id: 'veh-old', owner_id: OWNER, name: 'Old car', make: null, model: null, year: null, vin: null,
      plate: null, color: null, created_at: C0, updated_at: A0, archived_at: A0, deleted_at: null }]);
    const { sync, DB } = load(cloud);
    await DB.createVehicle({ id: 'veh-old', name: 'Old car', created_at: C0, updated_at: A0, archived_at: A0 });
    await sync.syncToCloud();
    // A new install's JS 50 session restores the vehicle with its own clock and pushes it (created_at, updated_at and
    // archived_at all = TR): the cloud row is now the NEWER one.
    const row = cloud.tableRows('vehicles')[0];
    row.created_at = TR; row.updated_at = TR; row.archived_at = TR;
    nowSpy.mockReturnValue((TR + 60) * 1000);
    await sync.syncToCloud();
    // Relaunched (the first sync after a launch re-sends every row), then synced again.
    sync.forgetPushedRows();
    nowSpy.mockReturnValue((TR + 120) * 1000);
    await sync.syncToCloud();
    nowSpy.mockReturnValue((TR + 180) * 1000);
    await sync.syncToCloud();
    // Before this fix: local and cloud archived_at both ended at TR, for good (updated_at equal from then on).
    expect(pick((await DB.getVehicle('veh-old'))!, VEH_COLS)).toEqual({ created_at: C0, updated_at: TR, archived_at: A0 });
    expect(pick(cloud.rows('vehicles')[0], VEH_COLS)).toEqual({ created_at: C0, updated_at: TR, archived_at: A0 });
  });

  test('a newer edit still changes the archive STATE, both ways, with the edit\'s own stamp when it archives', async () => {
    const cloud = withStaleRowGuard(new FakeSupabase({ userId: OWNER, clock: () => T * 1000, primaryKeys: { devices: 'device_id' } }));
    cloud.seed('vehicles', [{ id: 'veh-a', owner_id: OWNER, name: 'A', make: null, model: null, year: null, vin: null,
      plate: null, color: null, created_at: C0, updated_at: T + 10, archived_at: null, deleted_at: null }]);
    cloud.seed('vehicles', [{ id: 'veh-b', owner_id: OWNER, name: 'B', make: null, model: null, year: null, vin: null,
      plate: null, color: null, created_at: C0, updated_at: T + 10, archived_at: T + 10, deleted_at: null }]);
    const { sync, DB } = load(cloud);
    await DB.createVehicle({ id: 'veh-a', name: 'A', created_at: C0, updated_at: A0, archived_at: A0 });   // un-archived elsewhere
    await DB.createVehicle({ id: 'veh-b', name: 'B', created_at: C0, updated_at: A0 });                    // archived elsewhere
    nowSpy.mockReturnValue((T + 20) * 1000);
    await sync.syncToCloud();
    expect((await DB.getVehicle('veh-a'))!.archived_at).toBeNull();
    expect((await DB.getVehicle('veh-b'))!.archived_at).toBe(T + 10);
  });

  test('devices.created_at: a board row holding a restore\'s later stamp adopts the cloud\'s original BEFORE its push', async () => {
    const D0 = 1_790_309_900; const DQ = 1_794_362_049;
    const cloud = new FakeSupabase({ userId: OWNER, clock: () => T * 1000, primaryKeys: { devices: 'device_id' } });
    cloud.seed('vehicles', [{ id: 'veh-live', owner_id: OWNER, name: 'Camry', make: null, model: null, year: null, vin: null,
      plate: null, color: null, created_at: C0, updated_at: A0, archived_at: null, deleted_at: null }]);
    cloud.seed('devices', [{ device_id: DEV, owner_id: OWNER, vehicle_id: 'veh-live', label: null, firmware: '0.47.0', hardware: null,
      transport: 'ble', last_seen_at: 1_793_900_000, created_at: D0 }]);
    const { sync, DB } = load(cloud);
    await DB.createVehicle({ id: 'veh-live', name: 'Camry', created_at: C0, updated_at: A0 });
    await DB.upsertDevice({ device_id: DEV, vehicle_id: 'veh-live', transport: 'ble', last_seen_at: 1_793_900_000, created_at: DQ });
    // Before this fix the push (which runs before the pull and sends created_at) overwrote D0 with DQ on every sync,
    // so the pull's earliest-wins rule only ever saw this device's own value.
    await sync.syncToCloud();
    expect((await DB.listDevices()).find((d) => d.device_id === DEV)!.created_at).toBe(D0);
    expect(cloud.rows('devices').find((x) => x.device_id === DEV)!.created_at).toBe(D0);
  });
});
