/// <reference types="node" />
/**
 * The migration RUNNER, executed for real.
 *
 * ⚠️ MUTATION A6 PASSED 608/608. Removing the withTransactionAsync wrapper
 * around each migration step changed nothing any test could see, although it
 * recreates the permanent failure the runner's own comment describes: a phone
 * killed after the third of v13's six ALTER TABLE statements keeps
 * user_version at 12, replays v13 on the next launch, hits "duplicate column
 * name", and db() rejects for ever. The shipped code was right; nobody would
 * have noticed it regressing. This runs the runner against node:sqlite with an
 * adapter that can fail part-way through one entry.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import { MIGRATIONS, CONNECTION_PRAGMAS } from '../src/db/schema';
import { runMigrations } from '../src/db';
import { openDatabaseAsync, type ShimDatabase } from '../test-utils/expoSqliteShim';

/** v13 is the six-ALTER entry the runner's comment is about. */
const V13 = MIGRATIONS.findIndex((m) => /ADD COLUMN park_as/.test(m));

async function fresh(): Promise<ShimDatabase> {
  const d = await openDatabaseAsync('t');
  await d.execAsync(CONNECTION_PRAGMAS);
  return d;
}

const version = async (d: ShimDatabase) =>
  (await d.getFirstAsync<{ user_version: number }>('PRAGMA user_version'))!.user_version;

/** Apply the first k entries by hand, the way a phone at user_version k would look. */
async function atVersion(k: number): Promise<ShimDatabase> {
  const d = await fresh();
  for (let v = 0; v < k; v++) await d.execAsync(MIGRATIONS[v]);
  await d.execAsync(`PRAGMA user_version = ${k}`);
  return d;
}

/**
 * The interruption: an adapter whose execAsync, when handed the v13 entry,
 * applies its first two statements and then dies - storage full, the app
 * killed, anything. Everything else passes straight through to the database.
 */
function interruptedAtV13(d: ShimDatabase, armed: { on: boolean }) {
  return {
    ...d,
    async execAsync(sql: string) {
      if (armed.on && sql === MIGRATIONS[V13]) {
        armed.on = false;
        const stmts = sql.replace(/--[^\n]*/g, '').split(';').map((s) => s.trim()).filter((s) => s.startsWith('ALTER'));
        expect(stmts.length).toBe(6);
        await d.execAsync(stmts[0] + ';');
        await d.execAsync(stmts[1] + ';');
        throw new Error('database or disk is full');
      }
      return d.execAsync(sql);
    },
  };
}

test('the v13 entry is where the comment says it is', () => {
  expect(V13).toBe(12);
  expect(MIGRATIONS[V13].match(/ALTER TABLE/g)).toHaveLength(6);
});

describe('an interruption inside one entry', () => {
  test('leaves user_version where it was, and the next run succeeds', async () => {
    const d = await atVersion(V13);
    const armed = { on: true };
    await expect(runMigrations(interruptedAtV13(d, armed))).rejects.toThrow('disk is full');

    // Nothing of v13 may have stuck: not the stamp, and not the two ALTERs that
    // ran before the failure. The second is the whole point - without the
    // transaction they persist, and the retry below dies on them.
    expect(await version(d)).toBe(V13);
    const cols = (await d.getAllAsync<{ name: string }>('PRAGMA table_info(estimator_state)')).map((c) => c.name);
    expect(cols).not.toContain('park_as');

    await runMigrations(d);
    expect(await version(d)).toBe(MIGRATIONS.length);
    const after = (await d.getAllAsync<{ name: string }>('PRAGMA table_info(estimator_state)')).map((c) => c.name);
    expect(after).toContain('park_as');
    expect(after).toContain('park_open');
  });
});

describe('from every starting version', () => {
  test.each(Array.from({ length: MIGRATIONS.length + 1 }, (_, k) => k))(
    'a database at user_version %i ends at MIGRATIONS.length, and a second run is a no-op',
    async (k) => {
      const d = await atVersion(k);
      await runMigrations(d);
      expect(await version(d)).toBe(MIGRATIONS.length);

      // A second run must execute nothing: count execAsync calls.
      let execs = 0;
      await runMigrations({ ...d, async execAsync(sql: string) { execs++; return d.execAsync(sql); } });
      expect(execs).toBe(0);
      expect(await version(d)).toBe(MIGRATIONS.length);
    });
});

test('each step is stamped as it succeeds, not all at the end', async () => {
  // Fail on the LAST entry: everything before it must already be stamped, so
  // a retry resumes at the last entry rather than replaying from the start.
  const d = await fresh();
  const last = MIGRATIONS.length - 1;
  let armed = true;
  const failing = {
    ...d,
    async execAsync(sql: string) {
      if (armed && sql === MIGRATIONS[last]) { armed = false; throw new Error('killed'); }
      return d.execAsync(sql);
    },
  };
  await expect(runMigrations(failing)).rejects.toThrow('killed');
  expect(await version(d)).toBe(last);
  await runMigrations(d);
  expect(await version(d)).toBe(MIGRATIONS.length);
});
