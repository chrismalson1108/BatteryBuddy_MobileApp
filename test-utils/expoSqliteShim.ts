/// <reference types="node" />
/**
 * expo-sqlite's async surface over node:sqlite, so the REAL repository and the
 * REAL migrations run under jest.
 *
 * ⚠️ WHY THIS EXISTS. src/db/index.ts (every SQL query the app runs) and the
 * migration runner were verified only by text greps. Removing the transaction
 * wrapper from the runner passed 608/608; swapping two columns in a mapper
 * passed 608/608. alertLifecycle.test.ts already ran the alert SQL constants
 * on node:sqlite directly; this lets the whole module run that way, through
 * the same call sites the app uses, with
 *
 *   jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));
 *
 * plus jest.isolateModules so db()'s module-level dbPromise is fresh per test.
 *
 * ⚠️ KEEP IT THIN. A shim that papers over a difference makes a repository
 * test pass for the wrong reason. Known differences from the real module,
 * each handled deliberately rather than smoothed:
 *   - node:sqlite rejects `undefined` and booleans as bind parameters, where
 *     expo-sqlite coerces them. They are normalised here (undefined -> null,
 *     boolean -> 1/0) because src/db/index.ts relies on that coercion in a
 *     few places (`b.notes ?? null` is the norm, but not universal).
 *   - getFirstAsync returns null on no row; node:sqlite's get() returns
 *     undefined. The repository tests `if (!r)` so both work, but the real
 *     module's contract is null and that is what callers may compare against.
 *   - runAsync returns {changes, lastInsertRowId}; node:sqlite's run() gives
 *     {changes, lastInsertRowid} with possibly-bigint values. Converted.
 *   - `PRAGMA journal_mode = WAL` on :memory: answers 'memory'. Harmless: it
 *     is a connection setting and the migrations never depend on its answer.
 *   - node:sqlite ENABLES FOREIGN KEYS BY DEFAULT; expo-sqlite does not (no
 *     SQLITE_DEFAULT_FOREIGN_KEYS in its podspec/gradle flags, no runtime
 *     PRAGMA). The shim opens with enableForeignKeyConstraints: false so the
 *     schema's ON DELETE CASCADE / SET NULL clauses are as inert here as they
 *     are on the phone - a test that relied on them would pass here and fail
 *     on a device.
 *   - A DatabaseSync is synchronous; the async wrappers resolve immediately.
 *     Interleaving between two awaited calls is therefore impossible here and
 *     possible on a phone, so this cannot prove the absence of a race.
 */
import type { DatabaseSync as DatabaseSyncType, SQLInputValue } from 'node:sqlite';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { DatabaseSync } = require('node:sqlite') as { DatabaseSync: typeof DatabaseSyncType };

export interface ShimRunResult { changes: number; lastInsertRowId: number }

export interface ShimDatabase {
  execAsync(sql: string): Promise<void>;
  runAsync(sql: string, ...params: unknown[]): Promise<ShimRunResult>;
  getFirstAsync<T>(sql: string, ...params: unknown[]): Promise<T | null>;
  getAllAsync<T>(sql: string, ...params: unknown[]): Promise<T[]>;
  withTransactionAsync(fn: () => Promise<void>): Promise<void>;
  closeAsync(): Promise<void>;
  /** The underlying node:sqlite handle, for a test that needs raw PRAGMA/EXPLAIN access. */
  __raw: DatabaseSyncType;
}

/**
 * Accept both `runAsync(sql, [a, b])` and `runAsync(sql, a, b)`, which is what
 * expo-sqlite accepts and what src/db/index.ts uses (the array form, almost
 * everywhere). Then normalise each value to something node:sqlite binds.
 */
function bind(params: unknown[]): SQLInputValue[] {
  const flat = params.length === 1 && Array.isArray(params[0]) ? (params[0] as unknown[]) : params;
  return flat.map((v) => {
    if (v === undefined) return null;
    if (typeof v === 'boolean') return v ? 1 : 0;
    return v as SQLInputValue;
  });
}

let failNextOpen: Error | null = null;
let lastOpened: DatabaseSyncType | null = null;

/** Make the next openDatabaseAsync reject with `err`, once. For the db() retry test. */
export function __failNextOpen(err: Error): void {
  failNextOpen = err;
}

/** The most recently opened database, for a test that holds no handle. */
export function __lastOpened(): DatabaseSyncType | null {
  return lastOpened;
}

export async function openDatabaseAsync(_name: string): Promise<ShimDatabase> {
  if (failNextOpen) {
    const e = failNextOpen;
    failNextOpen = null;
    throw e;
  }
  const raw = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
  lastOpened = raw;
  return {
    __raw: raw,
    async execAsync(sql) { raw.exec(sql); },
    async runAsync(sql, ...params) {
      const r = raw.prepare(sql).run(...bind(params));
      return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) };
    },
    async getFirstAsync<T>(sql: string, ...params: unknown[]) {
      return (raw.prepare(sql).get(...bind(params)) as T | undefined) ?? null;
    },
    async getAllAsync<T>(sql: string, ...params: unknown[]) {
      return raw.prepare(sql).all(...bind(params)) as T[];
    },
    async withTransactionAsync(fn) {
      raw.exec('BEGIN');
      try {
        await fn();
        raw.exec('COMMIT');
      } catch (e) {
        raw.exec('ROLLBACK');
        throw e;
      }
    },
    async closeAsync() { raw.close(); },
  };
}
