/// <reference types="node" />
/**
 * Every column the app pushes must exist in a migration.
 *
 * ⚠️ THIS IS THE GUARD FOR A FAILURE THAT REACHED A USER. BLE contract v2 added
 * nine columns to crank_events. src/db/schema.ts added them to the phone,
 * sync.ts began pushing them, and no migration ever added them to Postgres, so
 * every crank upsert was refused with "Could not find the 'bucket_ms' column of
 * 'crank_events' in the schema cache". Nothing caught it: tsc cannot see into a
 * PostgREST payload, the object literal is untyped, and the error only appears
 * against a real database. Two hundred cranks stayed on one phone for a day.
 *
 * Parsed off disk from both sides, so neither can drift without failing here.
 */
import fs from 'fs';
import path from 'path';

// ⚠️ THE reference DIRECTIVE ABOVE IS LOAD-BEARING. @types/node is installed
// but tsconfig's `types` field does not list it, so fs, path and process are
// unresolved names to tsc while jest supplies them happily at runtime — the
// test passes and the typecheck fails, which is the worst of both. Scoped to
// this file rather than widened in tsconfig, because no source file should
// start resolving node built-ins by accident.
const ROOT = process.cwd();
const SYNC = fs.readFileSync(path.join(ROOT, 'src/lib/sync.ts'), 'utf8');
const SCHEMA = fs.readFileSync(path.join(ROOT, 'src/db/schema.ts'), 'utf8');

/** Columns the app writes, per table, read out of the upsert payloads. */
function braceBody(from: number): string {
  let depth = 0, begin = -1, i = from;
  for (; i < SYNC.length; i++) {
    if (SYNC[i] === '{') { if (depth === 0) begin = i; depth++; }
    else if (SYNC[i] === '}') { depth--; if (depth === 0) break; }
  }
  return begin === -1 ? '' : SYNC.slice(begin + 1, i);
}

function keysOf(body: string): string[] {
  const clean = body.replace(/\/\/[^\n]*/g, '');
  return [...clean.matchAll(/(?:^|[,{])\s*([a-z_][a-z0-9_]*)\s*:/gm)].map((m) => m[1]);
}

function pushedColumns(): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const calls = [...SYNC.matchAll(/upsertChunked\('([a-z_]+)',\s*([A-Za-z_][A-Za-z0-9_]*)?/g)];
  calls.forEach((m, idx) => {
    const table = m[1];
    const nextCall = idx + 1 < calls.length ? calls[idx + 1].index! : SYNC.length;
    let keys: string[] = [];

    // Pattern A: an inline `<rows>.map((x) => ({ ... }))`.
    const arrow = SYNC.indexOf('=> ({', m.index!);
    if (arrow !== -1 && arrow < nextCall) {
      keys = keysOf(braceBody(arrow + 4));
    } else if (m[2]) {
      // ⚠️ PATTERN B: A PREBUILT ARRAY, AND MISSING IT IS SILENT. waveforms is
      // assembled in a loop (`waveRows.push({...})`) rather than mapped, so a
      // forward search for `=> ({` runs straight past it into the NEXT call's
      // payload and attributes ocv_readings' columns to waveforms — which both
      // hides waveforms' real columns and invents ones it never sends.
      const push = SYNC.indexOf(`${m[2]}.push({`, 0);
      if (push !== -1) keys = keysOf(braceBody(push + m[2].length + 5));
    }
    if (!out.has(table)) out.set(table, new Set());
    keys.forEach((k) => out.get(table)!.add(k));
  });
  return out;
}

/** Columns the migrations create, per table. */
function migratedColumns(): Map<string, Set<string>> {
  const dir = path.join(ROOT, 'supabase/migrations');
  const sql = fs.readdirSync(dir).filter((f: string) => f.endsWith('.sql')).sort()
    .map((f: string) => fs.readFileSync(path.join(dir, f), 'utf8'))
    .join('\n')
    .replace(/--[^\n]*/g, '');
  const out = new Map<string, Set<string>>();
  const add = (t: string, c: string) => {
    if (!out.has(t)) out.set(t, new Set());
    out.get(t)!.add(c);
  };

  for (const m of sql.matchAll(/create table (?:if not exists )?public\.([a-z_]+)\s*\(([\s\S]*?)\n\);/g)) {
    const table = m[1];
    // ⚠️ SPLIT ON COMMAS AT DEPTH 0, NOT ON NEWLINES. The init migration
    // declares several columns per line ("v_min double precision, v_max
    // double precision, v_avg double precision,"), so a line-based reader sees
    // only the first of each and reports the rest as missing — a drift guard
    // that cries wolf is one people switch off. Depth tracking keeps
    // check (...) and numeric(10,2) from being split mid-expression.
    let depth = 0, cur = '';
    const parts: string[] = [];
    for (const ch of m[2]) {
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; } else cur += ch;
    }
    parts.push(cur);
    for (const part of parts) {
      const col = part.trim().match(/^([a-z_][a-z0-9_]*)\s+[a-z]/);
      // Table-level constraints sit in the same comma list as columns.
      if (col && !/^(primary|foreign|unique|check|constraint|exclude|like)$/.test(col[1])) add(table, col[1]);
    }
  }
  for (const m of sql.matchAll(/alter table (?:only )?public\.([a-z_]+)([\s\S]*?);/g)) {
    for (const a of m[2].matchAll(/add column (?:if not exists )?([a-z_][a-z0-9_]*)/g)) add(m[1], a[1]);
  }
  return out;
}

const pushed = pushedColumns();
const migrated = migratedColumns();

test('the parser actually found the payloads', () => {
  // Without this, a regex that matches nothing makes every assertion below
  // pass vacuously — the failure mode of every drift guard.
  expect(pushed.size).toBeGreaterThanOrEqual(8);
  expect(pushed.get('crank_events')?.has('bucket_ms')).toBe(true);
  expect(pushed.get('waveforms')?.has('points')).toBe(true);
  expect(migrated.get('crank_events')?.has('v_rest')).toBe(true);
});

test('the accuracy batch (B1.3): the parser sees every column the payloads now carry', () => {
  // Without this, a mapper that dropped a new column would pass the drift
  // check below vacuously: it only asks about columns it FOUND.
  expect([...(pushed.get('data_annotations') ?? [])].sort()).toEqual(['created_at', 'detector', 'detector_version',
    'device_id', 'from_s', 'id', 'kind', 'note', 'owner_id', 'params', 'retracted_at', 'source', 'to_s', 'updated_at']);
  expect([...(pushed.get('temp_references') ?? [])].sort()).toEqual(['case_c', 'device_id', 'epoch_s', 'method', 'note', 'owner_id', 'updated_at']);
  const has = (t: string, cols: string[]) => expect([t, cols.filter((c) => !pushed.get(t)?.has(c))]).toEqual([t, []]);
  has('estimator_state', ['flags', 'anchor_byte', 'firmware']);
  has('device_calibration', ['itc_counts_per_c', 'shunt_verified', 'zero_forced', 'self_current_set']);
  has('ocv_readings', ['soc_method', 'firmware']);
  has('crank_events', ['capture_rev', 'capture_rev_source']);
  has('batteries', ['rated_cca_source', 'rating_standard']);
  // And the migrations carry them (the loop below checks every one; this names the file's tables).
  expect(migrated.get('data_annotations')?.has('changed_at')).toBe(true);
  expect(migrated.get('temp_references')?.has('case_c')).toBe(true);
  expect(migrated.get('temp_references')?.has('changed_at')).toBe(true);
});

/**
 * ⚠️ THE OTHER DIRECTION, AND IT WAS MISSING FOR A REASON WORTH REMEMBERING.
 * Everything above asks "does every column we PUSH exist in a migration?" - so
 * a local table that is pushed NOWHERE satisfies the whole file vacuously.
 *
 * `link_events` was that table. The app recorded every BLE up and down from
 * schema v12 and shipped none of them, so when Luke reported "it keeps
 * disconnecting from bt" on 2026-09-29 the only copy of the evidence was on his
 * own phone. We answered it by accident, from a reboot counter synced for an
 * unrelated reason. A local table nobody pushes is a diary nobody can read.
 */
const LOCAL_ONLY: Record<string, string> = {
  // Add a table here only with a reason that is true of the DATA, not of the
  // schedule - "not pushed yet" is how link_events stayed invisible for a week.
  meta: 'key/value for the migration runner itself; the server has its own.',
  sync_state: 'per-install cursors. Pushing them would let one phone move another phone\'s watermark.',
  soc_state: 'this phone\'s own SoC filter state, so closing the app does not reset the estimate. '
    + 'Deliberately NOT shared: it is why two phones on one account can show different SoC, '
    + 'and pushing it would let whichever phone synced last overwrite the other\'s filter mid-drive. '
    + 'The shared, device-authored version is estimator_state, which IS pushed.',
  fleet_cache: 'DERIVED, not data: the fleet summaries this phone last computed from its own tables, kept so '
    + 'a launch can show them at once (F1). Every input is pushed in its own table; another phone computes '
    + 'its own. Pushing it would hand a second phone figures computed from data it does not hold.',
  // E45 (v25). TRUE OF THE DATA: a held route is, by definition, not yet known to be the board's, and the whole
  // point of holding it is that it does NOT go up under the board (5,464 fixes of another car went up as the
  // Silverback Corolla's before it existed). The moment a hold is decided 'car' its fixes are copied into
  // location_points, which IS pushed; every decision is written to app_events (trip.route_kept /
  // trip.route_not_this_car), which IS pushed, so the diary is readable without the phone.
  route_holds: 'E45: one row per route held for its board\'s engine evidence; the verdict is pushed as an app_event, '
    + 'and a "car" route\'s fixes as location_points. Pushing the hold itself would put an unconfirmed route in the cloud.',
  route_held_fixes: 'E45: the fixes of a held route - exactly what must not reach the cloud under the board until the '
    + 'board\'s engine (live, or its own log) says they are the car\'s; then they are copied to location_points and pushed.',
  // device_calibration WAS EXCUSED HERE as "provenance for the readings on
  // THIS phone", which is exactly the provenance that is lost with the phone.
  // It is pushed from JS build 38 (W1-051); the excuse is gone with it.
};

describe('every local table is pushed, or excused by name', () => {
  const localTables = [...SCHEMA.matchAll(/CREATE TABLE IF NOT EXISTS\s+(\w+)/gi)]
    .map((m) => m[1].toLowerCase());

  test('the parser actually found the local schema', () => {
    expect(localTables.length).toBeGreaterThanOrEqual(8);
    expect(localTables).toContain('link_events');
  });

  for (const t of localTables) {
    if (LOCAL_ONLY[t]) continue;
    test(`${t} is pushed to the cloud`, () => {
      expect(pushed.has(t)).toBe(true);
    });
  }
});

describe('every pushed column exists in a migration', () => {
  for (const [table, cols] of pushedColumns()) {
    test(`${table}`, () => {
      const have = migrated.get(table);
      expect(have).toBeDefined();
      const missing = [...cols].filter((c) => !have!.has(c)).sort();
      expect(missing).toEqual([]);
    });
  }
});
