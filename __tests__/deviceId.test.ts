/// <reference types="node" />
/**
 * The ghost-device purge: a devices row whose id is not a real 12-hex device
 * id and that owns no measurement is removed on upgrade.
 *
 * ⚠️ HOW THE GHOSTS GOT THERE. commission.tsx took the device id from the
 * scan's advertised-name fragment ("96AE") when nothing better was to hand,
 * and upsertDevice wrote a row for it. Real ids are MAC-derived, twelve
 * lowercase hex characters, read from DEVICE_INFO; sim ids (aabbcc010203)
 * have the same shape. The fragment rows own nothing - every measurement
 * table is keyed by the real id - but they appear in the fleet, in exports,
 * and in the auto-connect queue as a guaranteed miss.
 *
 * ⚠️ OWNING ANYTHING AT ALL IS A VETO. The migration is allowed to delete a
 * row only when no table holds a measurement, an alert, a rollup or a filter
 * state under that id, so that a short id which somehow did acquire data is
 * kept for a human to look at rather than orphaning what it owns.
 *
 * The pure id validator lives in the transport domain module (another lane);
 * this file tests the migration, through the real runner on node:sqlite.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import { MIGRATIONS, CONNECTION_PRAGMAS } from '../src/db/schema';
import { runMigrations } from '../src/db';
import { openDatabaseAsync, type ShimDatabase } from '../test-utils/expoSqliteShim';

/** The entry that carries the purge, found by content so a renumber cannot silently skip it. */
const PURGE = MIGRATIONS.findIndex((m) => /DELETE FROM devices WHERE length\(device_id\) <> 12/.test(m));

/** A database brought to the version just BEFORE the purge entry, then seeded. */
async function seededBeforePurge(): Promise<ShimDatabase> {
  const d = await openDatabaseAsync('t');
  await d.execAsync(CONNECTION_PRAGMAS);
  for (let v = 0; v < PURGE; v++) await d.execAsync(MIGRATIONS[v]);
  await d.execAsync(`PRAGMA user_version = ${PURGE}`);
  const dev = (id: string) =>
    d.runAsync("INSERT INTO devices (device_id, transport, created_at) VALUES (?, 'ble', 1)", [id]);
  await dev('96AE');          // the fragment: owns nothing -> goes
  await dev('96AF');          // a fragment that owns a sample -> stays
  await dev('C0DE');          // a fragment that owns only an alert -> stays
  await dev('441d645096ae');  // a real id with no data yet -> stays (length 12)
  await dev('aabbcc010203');  // a sim id -> stays
  await d.runAsync('INSERT INTO samples (device_id, epoch_s, volts, amps) VALUES (?,?,?,?)', ['96AF', 1_760_000_000, 12.6, 0]);
  await d.runAsync(
    "INSERT INTO alerts (id, device_id, kind, severity, title, created_at) VALUES ('a1', 'C0DE', 'k', 'warn', 't', 1)");
  // ⚠️ AN ALERT WITH NO DEVICE. alerts.device_id is nullable, and a NULL inside
  // a NOT IN (...) list makes the whole predicate NULL - which would disable
  // the purge entirely while looking like it ran. The seed includes one so a
  // subquery without `IS NOT NULL` fails here.
  await d.runAsync(
    "INSERT INTO alerts (id, device_id, kind, severity, title, created_at) VALUES ('a2', NULL, 'k', 'warn', 't', 1)");
  return d;
}

test('the purge entry exists', () => {
  expect(PURGE).toBeGreaterThan(0);
});

test('a fragment id that owns nothing is deleted; everything that owns anything, or is a real id, stays', async () => {
  const d = await seededBeforePurge();
  await runMigrations(d);
  const ids = (await d.getAllAsync<{ device_id: string }>('SELECT device_id FROM devices ORDER BY device_id'))
    .map((r) => r.device_id);
  expect(ids).not.toContain('96AE');
  expect(ids).toEqual(['441d645096ae', '96AF', 'C0DE', 'aabbcc010203']);
});

test('the purge is idempotent and never touches a 12-character id, even one with no data', async () => {
  const d = await seededBeforePurge();
  await runMigrations(d);
  const before = await d.getAllAsync('SELECT * FROM devices ORDER BY device_id');
  // Running the statement again by hand (a replayed entry) deletes nothing more.
  await d.execAsync(MIGRATIONS[PURGE]);
  expect(await d.getAllAsync('SELECT * FROM devices ORDER BY device_id')).toEqual(before);
});
