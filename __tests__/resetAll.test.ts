/// <reference types="node" />
/**
 * resetAll() empties EVERY table the schema creates, and removeDemoData()
 * removes everything a sim device owns and nothing a real one does.
 *
 * ⚠️ THE LIST WAS WRITTEN BY HAND AND THREE TABLES WERE MISSING. estimator_state
 * (v8), location_points (v10) and link_events (v12) were added after resetAll's
 * DELETE list was, and nobody went back. location_points is a GPS trace of
 * where the car has been - the personal data a "delete all local data" exists
 * to remove - and it survived the wipe. The table list here is parsed out of
 * MIGRATIONS, so the next table added is covered without anyone remembering.
 *
 * removeDemoData runs on every launch, so its deletes must be keyed strictly
 * to sim device ids; the second test plants a real device beside the sim one
 * and requires every one of its rows to survive.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import { MIGRATIONS } from '../src/db/schema';

type Repo = typeof import('../src/db');
type Conn = Awaited<ReturnType<Repo['db']>>;

function fresh(): Repo {
  let DB!: Repo;
  jest.isolateModules(() => { DB = require('../src/db'); });
  return DB;
}

const TABLES = [...new Set(
  [...MIGRATIONS.join('\n').matchAll(/CREATE TABLE IF NOT EXISTS\s+(\w+)/gi)].map((m) => m[1]))];

/**
 * One row into a table, with a value for every column, derived from
 * PRAGMA table_info so a new column cannot break the seed. Foreign keys are
 * not enforced by default in SQLite, so parents need not exist.
 */
async function seedOne(d: Conn, table: string, overrides: Record<string, unknown> = {}) {
  const cols = await d.getAllAsync<{ name: string; type: string }>(`PRAGMA table_info(${table})`);
  const names = cols.map((c) => c.name);
  const vals = cols.map((c) => c.name in overrides
    ? overrides[c.name]
    : (/INT|REAL/i.test(c.type) ? 1 : 'x'));
  await d.runAsync(
    `INSERT OR REPLACE INTO ${table} (${names.join(',')}) VALUES (${names.map(() => '?').join(',')})`,
    vals as any);
}

const count = async (d: Conn, table: string, where = '', params: unknown[] = []) =>
  (await d.getFirstAsync<{ n: number }>(`SELECT COUNT(*) n FROM ${table} ${where}`, params as any))!.n;

test('the parser found the schema', () => {
  expect(TABLES.length).toBeGreaterThanOrEqual(13);
  for (const t of ['estimator_state', 'location_points', 'link_events', 'device_calibration']) {
    expect(TABLES).toContain(t);
  }
});

describe('resetAll', () => {
  test('empties every table the schema creates', async () => {
    const DB = fresh();
    const d = await DB.db();
    for (const t of TABLES) {
      await seedOne(d, t);
      expect(await count(d, t)).toBe(1);
    }
    await DB.resetAll();
    const leftBehind: string[] = [];
    for (const t of TABLES) if ((await count(d, t)) !== 0) leftBehind.push(t);
    // Before the fix: ['estimator_state', 'location_points', 'link_events'].
    expect(leftBehind).toEqual([]);
  });
});

describe('removeDemoData', () => {
  const SIM = 'aabbcc010203';
  const REAL = '441d644f733a';
  const SIM_V = 'sim-vehicle';
  const REAL_V = 'real-vehicle';

  /** Tables keyed by device_id, i.e. everything a monitor writes or that is written about one. */
  async function deviceKeyed(d: Conn): Promise<string[]> {
    const out: string[] = [];
    for (const t of TABLES) {
      if (t === 'devices') continue;
      const cols = (await d.getAllAsync<{ name: string }>(`PRAGMA table_info(${t})`)).map((c) => c.name);
      if (cols.includes('device_id')) out.push(t);
    }
    return out;
  }

  async function seedFleet(DB: Repo) {
    const d = await DB.db();
    for (const [dev, veh, transport] of [[SIM, SIM_V, 'sim'], [REAL, REAL_V, 'ble']] as const) {
      await seedOne(d, 'vehicles', { id: veh, name: veh });
      await seedOne(d, 'devices', { device_id: dev, vehicle_id: veh, transport });
      await seedOne(d, 'batteries', { id: `bat-${dev}`, vehicle_id: veh, device_id: dev });
      await seedOne(d, 'alerts', { id: `alert-${dev}`, vehicle_id: veh, device_id: dev });
      for (const t of await deviceKeyed(d)) {
        if (t === 'alerts' || t === 'batteries') continue;
        // A distinct `id` per device: app_events (v19) is the first device-keyed
        // table whose primary key is `id`, and the default 'x' made the second
        // device's row REPLACE the first, so the fixture seeded one row, not two.
        // route_held_fixes (v25, E45) is keyed (hold_id, epoch_s): the same, or the real device's row replaced the sim's.
        await seedOne(d, t, { device_id: dev, scope: 'samples', id: `${t}-${dev}`, hold_id: `${t}-${dev}` });
      }
    }
    return d;
  }

  test('removes every row the sim device owns, in every device-keyed table', async () => {
    const DB = fresh();
    const d = await seedFleet(DB);
    const tables = await deviceKeyed(d);
    expect(tables).toEqual(expect.arrayContaining(
      ['ocv_readings', 'estimator_state', 'location_points', 'link_events', 'sync_state', 'device_calibration']));

    expect(await DB.removeDemoData()).toBe(1);

    const simLeft: string[] = [];
    for (const t of tables) if ((await count(d, t, 'WHERE device_id = ?', [SIM])) !== 0) simLeft.push(t);
    // Before the fix: ocv_readings, estimator_state, location_points,
    // link_events, sync_state (and device_calibration, new in v16).
    expect(simLeft).toEqual([]);
    expect(await count(d, 'devices', 'WHERE device_id = ?', [SIM])).toBe(0);
    expect(await count(d, 'vehicles', 'WHERE id = ?', [SIM_V])).toBe(0);
    expect(await count(d, 'batteries', 'WHERE vehicle_id = ?', [SIM_V])).toBe(0);
    expect(await count(d, 'alerts', 'WHERE vehicle_id = ?', [SIM_V])).toBe(0);
  });

  test('touches nothing the real device owns', async () => {
    const DB = fresh();
    const d = await seedFleet(DB);
    const before: Record<string, number> = {};
    for (const t of TABLES) before[t] = await count(d, t, 'WHERE 1', []);

    await DB.removeDemoData();

    for (const t of await deviceKeyed(d)) {
      expect(await count(d, t, 'WHERE device_id = ?', [REAL])).toBe(1);
    }
    expect(await count(d, 'devices', 'WHERE device_id = ?', [REAL])).toBe(1);
    expect(await count(d, 'vehicles', 'WHERE id = ?', [REAL_V])).toBe(1);
    expect(await count(d, 'batteries', 'WHERE vehicle_id = ?', [REAL_V])).toBe(1);
    expect(await count(d, 'alerts', 'WHERE vehicle_id = ?', [REAL_V])).toBe(1);
    // And exactly one row per table went: the sim's. fleet_cache (v23, F1) is the one table that holds
    // no row of any device - it is the derived fleet, rebuilt by every refresh, which seedFleet does not
    // seed - so it is held to "unchanged" instead (a cache naming the sim vehicle no longer matches the
    // phone's vehicles and is ignored at launch: src/state/fleetCache.ts cacheMatches).
    for (const t of TABLES) {
      expect(await count(d, t, 'WHERE 1', [])).toBe(t === 'fleet_cache' ? before[t] : before[t] - 1);
    }
  });

  test('is a no-op with no sim devices', async () => {
    const DB = fresh();
    expect(await DB.removeDemoData()).toBe(0);
  });
});
