/**
 * Migrations run inside a transaction, and not everything can.
 *
 * ⚠️ THIS EXISTS BECAUSE THE FIX FOR ONE BRICKED-DATABASE BUG SHIPPED ANOTHER.
 * JS build 32 wrapped each migration in a transaction so a partial ALTER could
 * roll back instead of replaying into "duplicate column name". But migration v1
 * began `PRAGMA journal_mode = WAL`, and SQLite refuses that inside a
 * transaction — "cannot change into wal mode from within a transaction". So the
 * FIRST migration threw on every fresh install, db() rejected, and the app
 * could never open its database at all.
 *
 * It was invisible to the whole suite and to `tsc`, and invisible on every
 * existing phone, because they are past v1 and never re-run it. It was caught
 * by opening the app on a clean iPhone 16e simulator, which is the only place
 * a first install actually happens.
 */
import { MIGRATIONS, CONNECTION_PRAGMAS } from '../src/db/schema';

/**
 * PRAGMAs SQLite will not accept inside a transaction. Not exhaustive — it is
 * the set this project could plausibly reach for.
 */
const TRANSACTION_HOSTILE = [
  'journal_mode',     // the one that shipped broken
  'locking_mode',
  'page_size',
  'auto_vacuum',
  'foreign_keys',     // silently a no-op inside a transaction, which is worse
];

describe('nothing in a migration may be illegal inside a transaction', () => {
  it.each(TRANSACTION_HOSTILE)('no migration sets %s', (pragma) => {
    const offenders = MIGRATIONS
      .map((m, i) => [i + 1, m] as const)
      .filter(([, m]) => new RegExp(`pragma\\s+${pragma}`, 'i').test(m));
    expect(offenders.map(([v]) => `v${v}`)).toEqual([]);
  });

  it('the WAL pragma still happens — it moved, it was not dropped', () => {
    // Deleting it would have made the test pass and the database slower and
    // more lock-prone, which is the wrong way to go green.
    expect(CONNECTION_PRAGMAS).toMatch(/journal_mode\s*=\s*WAL/i);
  });

  it('every migration is a non-empty string', () => {
    for (const [i, m] of MIGRATIONS.entries()) {
      expect(typeof m).toBe('string');
      expect(m.trim().length).toBeGreaterThan(0);
    }
  });

  it('the list only ever grows, so v1 is still the schema root', () => {
    // A renumber would re-run applied migrations on every existing phone.
    expect(MIGRATIONS[0]).toMatch(/CREATE TABLE IF NOT EXISTS vehicles/);
  });
});
