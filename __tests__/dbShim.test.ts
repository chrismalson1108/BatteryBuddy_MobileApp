/// <reference types="node" />
/**
 * Proves the expo-sqlite shim, not the app: the REAL db() opens, the REAL
 * migrations apply on a fresh install, parameters bind the way the repository
 * passes them, and a transaction actually rolls back.
 *
 * ⚠️ IF THIS FAILS, EVERY REPOSITORY TEST IS SUSPECT, which is why it is kept
 * apart from them. A shim that mis-binds a parameter or swallows a rollback
 * makes a real query pass for the wrong reason - the failure mode of every
 * test harness - and this is where that would show first.
 *
 * A fresh-install migration bug was missed once already (build 32 could not
 * open a new database; migrationSafety.test.ts records it). Running every
 * migration here on a fresh :memory: database is the test that would have
 * caught it.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import { MIGRATIONS } from '../src/db/schema';

type Repo = typeof import('../src/db');
type Shim = typeof import('../test-utils/expoSqliteShim');

/** A fresh module registry, so db()'s cached dbPromise starts empty. */
function fresh(): { DB: Repo; shim: Shim } {
  let DB!: Repo;
  let shim!: Shim;
  jest.isolateModules(() => {
    DB = require('../src/db');
    shim = require('expo-sqlite');
  });
  return { DB, shim };
}

const tablesInSchema = () =>
  [...MIGRATIONS.join('\n').matchAll(/CREATE TABLE IF NOT EXISTS\s+(\w+)/gi)].map((m) => m[1]);

describe('the real db() over the shim', () => {
  test('opens and applies every migration on a fresh install', async () => {
    const { DB } = fresh();
    const d = await DB.db();
    const row = await d.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
    expect(row?.user_version).toBe(MIGRATIONS.length);
  });

  test('every table the schema creates exists afterwards', async () => {
    const { DB } = fresh();
    const d = await DB.db();
    const names = (await d.getAllAsync<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table'")).map((r) => r.name);
    const expected = tablesInSchema();
    expect(expected.length).toBeGreaterThanOrEqual(11); // the parser found the schema
    for (const t of expected) expect(names).toContain(t);
  });

  test('the 0.28 contract columns and the calibration table exist on a fresh install', async () => {
    // Pinned by name so a renumbered or dropped entry fails here and not on a
    // phone. The cloud side of each is a migration FILE in supabase/migrations
    // (app-db-migrations lane); estimator_state.flags, devices.last_raw_state_error
    // and ocv_readings.soc_method are local only (shared contract B03).
    const { DB } = fresh();
    const d = await DB.db();
    const cols = async (t: string) =>
      (await d.getAllAsync<{ name: string }>(`PRAGMA table_info(${t})`)).map((c) => c.name);
    expect(await cols('link_events')).toEqual(expect.arrayContaining(['reset_reason', 'uptime_ms']));
    expect(await cols('estimator_state')).toEqual(
      expect.arrayContaining(['capacity_ah', 'park_rest_net', 'flags', 'min_free_heap']));
    expect(await cols('ocv_readings')).toContain('soc_method');
    expect(await cols('devices')).toContain('last_raw_state_error');
    expect(await cols('device_calibration')).toEqual([
      'device_id', 'read_at', 'calibrated_at', 'volts_calibrated', 'zeroed', 'zero_temp_c',
      'shunt_micro_ohm', 'v_gain_ppm', 'v_offset_uv', 'zero_counts', 'crc_proven', 'crc_enforced',
      'crc_bad', 'reinits',
      // v22 (accuracy batch, B1.3): the 0.34.0 Config fields, appended.
      'itc_counts_per_c', 'shunt_verified', 'zero_forced', 'self_current_set',
      // v25 (OPEN_WORK E45 F2): the `cal temp` trim from firmware 0.47.0 Status byte 5, appended.
      'temp_trim_c']);
    expect(await cols('devices')).toEqual(expect.arrayContaining(['temp_trim_c', 'largest_free_block', 'min_free_heap']));
  });

  test('a second db() call returns the same connection, not a second migration run', async () => {
    const { DB } = fresh();
    const a = await DB.db();
    const b = await DB.db();
    expect(a).toBe(b);
  });
});

describe('APP-15: a failed open is retried, not cached', () => {
  test('the first db() rejects and the second resolves', async () => {
    const { DB, shim } = fresh();
    shim.__failNextOpen(new Error('disk I/O error'));
    await expect(DB.db()).rejects.toThrow('disk I/O error');
    // Before the fix: the module kept the rejected promise and every later
    // call awaited it - a blank fleet for ever, with no way back but a
    // reinstall. A transient failure at launch must be retryable.
    const d = await DB.db();
    expect((await d.getFirstAsync<{ user_version: number }>('PRAGMA user_version'))?.user_version).toBe(MIGRATIONS.length);
  });

  test('a failed migration run is retried too, and does not leave a half-open connection cached', async () => {
    const { DB, shim } = fresh();
    // No hook for this in the shim, so make the connection pragma throw once by
    // poisoning the open with a database that refuses the first exec. `shim` is
    // the instance src/db imported (same isolated registry), so patching it is
    // seen by db()'s `SQLite.openDatabaseAsync(...)` at call time.
    const real = shim;
    const open = real.openDatabaseAsync;
    let poisoned = true;
    (real as any).openDatabaseAsync = async (name: string) => {
      const d = await open(name);
      if (!poisoned) return d;
      poisoned = false;
      return { ...d, async execAsync(sql: string) { throw new Error(`boom: ${sql.slice(0, 20)}`); } };
    };
    try {
      await expect(DB.db()).rejects.toThrow('boom');
      const d = await DB.db();
      expect((await d.getFirstAsync<{ user_version: number }>('PRAGMA user_version'))?.user_version).toBe(MIGRATIONS.length);
    } finally {
      (real as any).openDatabaseAsync = open;
    }
  });
});

describe('the shim binds parameters the way the repository passes them', () => {
  test('array form, spread form, undefined and booleans', async () => {
    const { DB } = fresh();
    const d = await DB.db();
    await d.execAsync('CREATE TABLE t (a, b, c, d)');
    // `undefined as any`: expo-sqlite's TYPES refuse undefined but its runtime
    // coerces it, and the repository does reach it (a Partial<> field read raw).
    await d.runAsync('INSERT INTO t VALUES (?,?,?,?)', [1, 'two', undefined as any, true]);
    await d.runAsync('INSERT INTO t VALUES (?,?,?,?)', 2, 'two', null, false);
    const rows = await d.getAllAsync<{ a: number; b: string; c: unknown; d: number }>(
      'SELECT * FROM t ORDER BY a');
    expect(rows).toEqual([
      { a: 1, b: 'two', c: null, d: 1 },
      { a: 2, b: 'two', c: null, d: 0 },
    ]);
  });

  test('getFirstAsync is null on no row, and runAsync reports changes', async () => {
    const { DB } = fresh();
    const d = await DB.db();
    expect(await d.getFirstAsync('SELECT * FROM vehicles WHERE id = ?', ['nope'])).toBeNull();
    const r = await d.runAsync('UPDATE vehicles SET name = ? WHERE id = ?', ['x', 'nope']);
    expect(r.changes).toBe(0);
    const ins = await d.runAsync(
      'INSERT INTO vehicles (id,name,created_at,updated_at) VALUES (?,?,?,?)', ['v1', 'Car', 1, 1]);
    expect(ins.changes).toBe(1);
  });
});

test('foreign keys are OFF, as they are in expo-sqlite', async () => {
  // node:sqlite turns them on by default. The schema declares ON DELETE
  // CASCADE / SET NULL, and on the phone those clauses do nothing; a shim
  // that enforced them would make a cascade-dependent query pass here only.
  const { DB } = fresh();
  const d = await DB.db();
  expect((await d.getFirstAsync<{ foreign_keys: number }>('PRAGMA foreign_keys'))?.foreign_keys).toBe(0);
});

describe('withTransactionAsync', () => {
  test('commits when the callback resolves', async () => {
    const { DB } = fresh();
    const d = await DB.db();
    await d.withTransactionAsync(async () => {
      await d.runAsync('INSERT INTO vehicles (id,name,created_at,updated_at) VALUES (?,?,?,?)', ['v1', 'Car', 1, 1]);
    });
    expect((await d.getFirstAsync<{ n: number }>('SELECT COUNT(*) n FROM vehicles'))?.n).toBe(1);
  });

  test('rolls back everything when the callback throws, and rethrows', async () => {
    const { DB } = fresh();
    const d = await DB.db();
    await expect(d.withTransactionAsync(async () => {
      await d.runAsync('INSERT INTO vehicles (id,name,created_at,updated_at) VALUES (?,?,?,?)', ['v1', 'Car', 1, 1]);
      await d.runAsync('INSERT INTO vehicles (id,name,created_at,updated_at) VALUES (?,?,?,?)', ['v2', 'Van', 1, 1]);
      throw new Error('storage full');
    })).rejects.toThrow('storage full');
    expect((await d.getFirstAsync<{ n: number }>('SELECT COUNT(*) n FROM vehicles'))?.n).toBe(0);
    // And the connection is usable afterwards - a half-open transaction would
    // make the next BEGIN throw.
    await d.withTransactionAsync(async () => {
      await d.runAsync('INSERT INTO vehicles (id,name,created_at,updated_at) VALUES (?,?,?,?)', ['v3', 'Ute', 1, 1]);
    });
    expect((await d.getFirstAsync<{ n: number }>('SELECT COUNT(*) n FROM vehicles'))?.n).toBe(1);
  });
});

describe('the repository round-trips through the shim', () => {
  test('insertCranks then listCranks, and listOcv comes back newest first', async () => {
    const { DB } = fresh();
    await DB.insertCranks('441d644f733a', null, [
      { seq: 1, uptimeMs: 1000, epochS: 1_760_000_000, vRest: 12.6, vMin: 9.1, iPeak: -310,
        durationMs: 800, rInt: 0.0051, ccaEst: 500, tempC: 21, sampleCount: 100, flags: 0,
        bucketMs: 0.256, prePoints: 1, vMax: 14.1, iMax: 20, iAtVmin: -300,
        tVminMs: 40, tIpeakMs: 30, tRecoverMs: 600, tCatchMs: 700 },
    ]);
    const rows = await DB.listCranks('441d644f733a');
    expect(rows).toHaveLength(1);
    expect(rows[0].vRest).toBe(12.6);
    expect(rows[0].vMin).toBe(9.1);
    expect(rows[0].bucketMs).toBe(0.256);

    // Ascending on write: recordOcv rate-limits against the newest stored row,
    // so an out-of-order reading is refused (that is the repository, not the
    // shim, and it is deliberate).
    for (const t of [100, 200, 300]) {
      expect(await DB.recordOcv('441d644f733a', { epochS: t * 3600, volts: 12.5, tempC: 20, soc: 0.8, restedS: 4000 }, 0)).toBe(true);
    }
    expect((await DB.listOcv('441d644f733a')).map((r) => r.epoch_s)).toEqual([300 * 3600, 200 * 3600, 100 * 3600]);
  });
});

describe('transactions are queued (field 2026-10-02: a board sync and a restore failed together)', () => {
  const insert = (d: any, id: string) =>
    d.runAsync('INSERT INTO vehicles (id,name,created_at,updated_at) VALUES (?,?,?,?)', [id, id, 1, 1]);
  const tick = () => new Promise((r) => setTimeout(r, 5));

  test('two raw withTransactionAsync calls at once collide - the failure inTransaction exists for', async () => {
    const { DB } = fresh();
    const d = await DB.db();
    const results = await Promise.allSettled([
      d.withTransactionAsync(async () => { await insert(d, 'a'); await tick(); await insert(d, 'b'); }),
      d.withTransactionAsync(async () => { await insert(d, 'c'); }),
    ]);
    expect(results.some((r) => r.status === 'rejected')).toBe(true);
  });

  test('two inTransaction calls at once both commit, in order', async () => {
    const { DB } = fresh();
    const d = await DB.db();
    await Promise.all([
      DB.inTransaction(async () => { await insert(d, 'a'); await tick(); await insert(d, 'b'); }),
      DB.inTransaction(async () => { await insert(d, 'c'); }),
    ]);
    const ids = (await d.getAllAsync<{ id: string }>('SELECT id FROM vehicles ORDER BY rowid')).map((r) => r.id);
    expect(ids).toEqual(['a', 'b', 'c']);
  });

  test('a failed transaction rolls back alone and does not block the next one', async () => {
    const { DB } = fresh();
    const d = await DB.db();
    const results = await Promise.allSettled([
      DB.inTransaction(async () => { await insert(d, 'x'); await tick(); throw new Error('boom'); }),
      DB.inTransaction(async () => { await insert(d, 'y'); }),
    ]);
    expect(results[0].status).toBe('rejected');
    expect(results[1].status).toBe('fulfilled');
    const ids = (await d.getAllAsync<{ id: string }>('SELECT id FROM vehicles')).map((r) => r.id);
    expect(ids).toEqual(['y']);
  });

  test('no repository function calls withTransactionAsync directly except the migration runner', () => {
    const fs = require('fs');
    const src = fs.readFileSync(require.resolve('../src/db/index.ts'), 'utf8') as string;
    const sync = fs.readFileSync(require.resolve('../src/lib/sync.ts'), 'utf8') as string;
    const direct = (src.match(/\.withTransactionAsync\(/g) ?? []).length;
    // runMigrations (inside db()) and inTransaction itself.
    expect(direct).toBe(2);
    expect(sync).not.toMatch(/\.withTransactionAsync\(/);
  });
});

describe('v21 removes the four simulator rows and nothing else', () => {
  test('the seeded rows go, the real PANIC report and real readings stay', async () => {
    const { openDatabaseAsync } = require('expo-sqlite');
    const { MIGRATIONS, CONNECTION_PRAGMAS } = require('../src/db/schema');
    const { runMigrations } = require('../src/db/index');
    const d = await openDatabaseAsync('v21');
    await d.execAsync(CONNECTION_PRAGMAS);
    // v21 is entry index 20. Pinned to it rather than to "the last entry", so
    // later migrations (v22, B1.3) also run over these rows and must keep them.
    const prev = 20;
    expect(MIGRATIONS[prev]).toMatch(/DELETE FROM app_events WHERE id = 'seed-st-1'/);
    for (let v = 0; v < prev; v++) await d.execAsync(MIGRATIONS[v]);
    await d.execAsync(`PRAGMA user_version = ${prev}`);
    const D = '441d644f733a';
    // Fake: the copied PANIC row (no reason), two bare reboot readings, the storage event.
    await d.runAsync("INSERT INTO link_events (device_id,epoch_s,event,reason,uptime_ms,crash_flags) VALUES (?,1790903328,'up',NULL,383291,135)", [D]);
    await d.runAsync('INSERT INTO estimator_state (device_id,read_at,anchored,reboots) VALUES (?,1790899728,1,424)', [D]);
    await d.runAsync('INSERT INTO estimator_state (device_id,read_at,anchored,reboots) VALUES (?,1790904528,1,437)', [D]);
    await d.runAsync("INSERT INTO app_events (id,epoch_ms,category,severity,code,message) VALUES ('seed-st-1',1,'board','error','board.save_refused','x')");
    // Real: Luke's PANIC report 36 s earlier, and a real reading with heap.
    await d.runAsync("INSERT INTO link_events (device_id,epoch_s,event,reason,uptime_ms,crash_flags) VALUES (?,1790903292,'up','boot=PANIC uptime=383.3s',383291,135)", [D]);
    await d.runAsync('INSERT INTO estimator_state (device_id,read_at,anchored,reboots,min_free_heap) VALUES (?,1790903325,1,441,57676)', [D]);

    await runMigrations(d as any);

    expect((await d.getAllAsync('SELECT reason FROM link_events')).map((r: any) => r.reason)).toEqual(['boot=PANIC uptime=383.3s']);
    expect((await d.getAllAsync('SELECT reboots FROM estimator_state')).map((r: any) => r.reboots)).toEqual([441]);
    expect((await d.getFirstAsync('SELECT COUNT(*) n FROM app_events') as { n: number }).n).toBe(0);
  });
});
