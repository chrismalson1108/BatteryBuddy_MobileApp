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
