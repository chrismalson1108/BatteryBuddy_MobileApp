/// <reference types="node" />
/**
 * The WiFi uplink's cloud half (supabase/migrations/20261022120000_wifi_uplink.sql,
 * supabase/functions/device-ingest and device-uplink-token), from the app's gate.
 *
 * ⚠️ NOTHING ELSE IN CI SEES THESE FILES. jest never connects to Postgres and
 * the Deno tests beside the functions (`deno test supabase/functions`) are not
 * in app-test.yml, so three things are pinned here:
 *
 *  1. the migration's safety properties, as text (privilegeHygiene.test.ts's
 *     method: comments stripped, so a rule only DESCRIBED in a comment does not
 *     pass) - the token table is reachable by no client role, the live table is
 *     owner-read-only, the functions are service_role-only, the channel CHECK
 *     is a superset;
 *  2. config.toml: device-ingest without the gateway's JWT check, the minting
 *     function with it;
 *  3. the edge function's Telemetry decoder against src/device/codec.ts, on
 *     the firmware's own golden body. The function stores the frames and
 *     decodes Telemetry into convenience columns; the app decodes the stored
 *     frames itself. If the two decoders disagreed, the same snapshot would
 *     read differently in a query and on the phone.
 */
import fs from 'fs';
import path from 'path';
import {
  base64ToBytes, crc16 as appCrc16, decodeRawState, decodeStatus, decodeTelemetry as appDecodeTelemetry,
} from '../src/device/codec';
import { CONTRACT_VERSION, MIN_CONTRACT_VERSION, SIZE, TFlag } from '../src/device/contract';
import {
  crc16, decodeTelemetry, FRAME_BYTES, KNOWN_TELEMETRY_VERSIONS, TEL_SOC_VALID, TEL_SOH_VALID, validatePayload,
} from '../supabase/functions/_shared/uplink';
import { GOLDEN_DEVICE_ID, TELEMETRY_PARKED_HEX, UPLINK_JSON } from '../supabase/functions/_shared/uplink_golden';

const ROOT = process.cwd();
const MIGRATIONS = path.join(ROOT, 'supabase/migrations');
const FILE = '20261022120000_wifi_uplink.sql';
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** A migration's SQL, `--` comments removed, whitespace collapsed, lower-cased. */
const normalise = (raw: string) => raw.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').toLowerCase();
const sqlOf = (file: string) => normalise(fs.readFileSync(path.join(MIGRATIONS, file), 'utf8'));
const sql = () => sqlOf(FILE);
const allMigrations = () => fs.readdirSync(MIGRATIONS).filter((f: string) => f.endsWith('.sql')).sort().map(sqlOf).join(' ');

/** The roles of every `<verb> <what> on <object> from|to <roles>;` in `s`. */
function rolesOn(s: string, verb: 'revoke' | 'grant', object: string): { what: string; roles: string[] }[] {
  const esc = object.replace(/[.()]/g, (c) => `\\${c}`);
  const re = new RegExp(`${verb} ([a-z, ]+?) on ${esc} ${verb === 'revoke' ? 'from' : 'to'} ([a-z_, ]+);`, 'g');
  return [...s.matchAll(re)].map((m) => ({ what: m[1].trim(), roles: m[2].split(',').map((r) => r.trim()) }));
}

/** Column names of `create table if not exists public.<t> ( ... );`, in order. */
function tableColumns(s: string, table: string): string[] {
  const m = s.match(new RegExp(`create table if not exists public\\.${table} \\((.*?)\\);`));
  if (!m) throw new Error(`no create table for ${table}`);
  let depth = 0, cur = '';
  const parts: string[] = [];
  for (const ch of m[1]) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; } else cur += ch;
  }
  parts.push(cur);
  return parts.map((p) => p.trim().match(/^([a-z_][a-z0-9_]*) [a-z]/)?.[1])
    .filter((c): c is string => !!c && !/^(primary|foreign|unique|check|constraint)$/.test(c));
}

/** The p_ parameters of `create or replace function public.<fn>(...)`, in order. */
function functionParams(s: string, fn: string): string[] {
  const m = s.match(new RegExp(`create or replace function public\\.${fn}\\((.*?)\\) returns`));
  if (!m) throw new Error(`no function ${fn}`);
  return m[1].split(',').map((p) => p.trim().split(' ')[0]);
}

/** The body between `create or replace function public.<fn>(` and its closing `$$;`. */
function functionText(s: string, fn: string): string {
  const m = s.match(new RegExp(`create or replace function public\\.${fn}\\((.*?)\\$\\$;`));
  if (!m) throw new Error(`no function ${fn}`);
  return m[1];
}

// ---------------------------------------------------------------------------
// (1) the migration
// ---------------------------------------------------------------------------
describe(`${FILE}: firmware_releases.channel`, () => {
  test('the CHECK is replaced under the name Postgres gave the inline one, NOT VALID then VALIDATEd', () => {
    // 20260925070000 declared it inline on the column, so Postgres named it
    // <table>_<column>_check. Dropping any other name would leave the old CHECK
    // in place, refusing every wifi16 release while the push reported success.
    expect(sqlOf('20260925070000_firmware_releases.sql'))
      .toMatch(/channel text not null default 'stable' check \(channel in \('stable', 'beta'\)\)/);
    const s = sql();
    expect(s).toContain('alter table public.firmware_releases drop constraint if exists firmware_releases_channel_check;');
    expect(s).toContain("alter table public.firmware_releases add constraint firmware_releases_channel_check check (channel in ('stable', 'beta', 'stable-wifi16', 'beta-wifi16')) not valid;");
    expect(s).toContain('alter table public.firmware_releases validate constraint firmware_releases_channel_check;');
    // ...and fails the push if any other CHECK on channel survived.
    expect(s).toMatch(/pg_get_constraintdef\(oid\) like '%channel%'\) <> 1 then raise exception/);
  });

  test('the new channel set is a superset of the old: no published row can fail it', () => {
    const list = (s: string, re: RegExp) => s.match(re)![1].split(',').map((c) => c.trim().replace(/'/g, ''));
    const before = list(sqlOf('20260925070000_firmware_releases.sql'), /check \(channel in \(([^)]*)\)\)/);
    const after = list(sql(), /firmware_releases_channel_check check \(channel in \(([^)]*)\)\)/);
    expect(after).toEqual(expect.arrayContaining(before));
    expect(after.sort()).toEqual(['beta', 'beta-wifi16', 'stable', 'stable-wifi16']);
  });

  test('no other migration constrains channel under a different name', () => {
    const adds = [...allMigrations().matchAll(/add constraint ([a-z0-9_]+) check \(channel /g)].map((m) => m[1]);
    expect(adds).toEqual(['firmware_releases_channel_check']);
  });
});

describe(`${FILE}: device_uplink_tokens is reachable by no client role`, () => {
  test('columns, the hash format, and at most one active token per (owner, board)', () => {
    const s = sql();
    expect(tableColumns(s, 'device_uplink_tokens'))
      .toEqual(['id', 'owner_id', 'device_id', 'token_sha256', 'created_at', 'revoked_at', 'last_used_at']);
    expect(s).toContain('owner_id uuid not null references auth.users(id) on delete cascade');
    expect(s).toContain("token_sha256 text not null unique check (token_sha256 ~ '^[0-9a-f]{64}$')");
    expect(s).toContain("device_id text not null check (device_id ~ '^[0-9a-f]{12}$')");
    expect(s).toContain('create unique index if not exists device_uplink_tokens_one_active on public.device_uplink_tokens (owner_id, device_id) where revoked_at is null;');
  });

  test('RLS on, and NO policy in any migration', () => {
    expect(sql()).toContain('alter table public.device_uplink_tokens enable row level security;');
    expect(allMigrations()).not.toMatch(/create policy [a-z_]+ on public\.device_uplink_tokens/);
  });

  test('every privilege revoked from PUBLIC, anon and authenticated; granted to service_role only', () => {
    const s = allMigrations();
    const revoked = rolesOn(s, 'revoke', 'public.device_uplink_tokens');
    expect(revoked).toEqual([{ what: 'all', roles: ['public', 'anon', 'authenticated'] }]);
    const granted = rolesOn(s, 'grant', 'public.device_uplink_tokens');
    expect(granted.flatMap((g) => g.roles)).toEqual(['service_role']);
  });
});

describe(`${FILE}: device_live is owner-read, service-written`, () => {
  test('one row per (owner, board), frames NOT NULL', () => {
    const s = sql();
    expect(s).toMatch(/create table if not exists public\.device_live \(.*primary key \(owner_id, device_id\) \);/);
    for (const f of ['telemetry_b64', 'raw_state_b64', 'status_b64']) expect(s).toContain(`${f} text not null`);
    expect(s).toContain('received_at timestamptz not null default now()');
    // free_heap is the firmware's u32 (uplink heap): bigint, as devices.free_heap and estimator_state.min_free_heap.
    expect(s).toContain('free_heap bigint');
  });

  test('RLS on; exactly one policy, SELECT for authenticated on owner_id = auth.uid()', () => {
    const s = allMigrations();
    expect(s).toContain('alter table public.device_live enable row level security;');
    const policies = [...s.matchAll(/create policy ([a-z_]+) on public\.device_live (.*?);/g)];
    expect(policies.map((p) => p[1])).toEqual(['device_live_select']);
    expect(policies[0][2]).toBe('for select to authenticated using (owner_id = auth.uid())');
  });

  test('anon has nothing; authenticated may only select; only service_role writes', () => {
    const s = allMigrations();
    const revoked = rolesOn(s, 'revoke', 'public.device_live');
    expect(revoked).toEqual([
      { what: 'all', roles: ['public', 'anon'] },
      { what: 'insert, update, delete, truncate, references, trigger', roles: ['authenticated'] },
    ]);
    const granted = rolesOn(s, 'grant', 'public.device_live');
    expect(granted).toEqual([
      { what: 'select', roles: ['authenticated'] },
      { what: 'select, insert, update, delete', roles: ['service_role'] },
    ]);
  });

  test('device_live is NOT in the realtime publication (the app polls it)', () => {
    expect(allMigrations()).not.toMatch(/publication[^;]*device_live/);
    expect(sqlOf('20260925050000_realtime_publication.sql')).not.toContain('device_live');
  });

  test('the row device-ingest writes is the table: LiveRow\'s keys are its columns, in order, minus received_at', () => {
    // Parsed, not imported: handler.ts is Deno code (its imports end in .ts).
    const src = read('supabase/functions/device-ingest/handler.ts');
    const body = src.match(/export interface LiveRow \{([\s\S]*?)\n\}/);
    expect(body).not.toBeNull();
    const keys = [...body![1].matchAll(/^\s+([a-z_0-9]+):/gm)].map((m) => m[1]);
    expect(keys.length).toBe(22);
    expect(tableColumns(sql(), 'device_live').filter((c) => c !== 'received_at')).toEqual(keys);
    // ...and index.ts passes each as p_<column> to device_live_ingest.
    expect(functionParams(sql(), 'device_live_ingest')).toEqual(keys.map((k) => `p_${k}`));
    expect(read('supabase/functions/device-ingest/index.ts')).toMatch(/\[`p_\$\{k\}`, v\]/);
  });
});

describe(`${FILE}: the two functions`, () => {
  const SIG = {
    device_live_ingest: 'uuid, text, text, smallint, bigint, bigint, bigint, bigint, boolean, smallint, bigint, integer, real, real, real, real, real, smallint, integer, text, text, text',
    rotate_device_uplink_token: 'uuid, text, text',
  } as const;

  test.each(Object.keys(SIG) as (keyof typeof SIG)[])('%s: SECURITY INVOKER, search_path pinned', (fn) => {
    const t = functionText(sql(), fn);
    expect(t).toContain('security invoker');
    expect(t).not.toContain('security definer');
    expect(t).toContain('set search_path = public, pg_temp');
  });

  test.each(Object.keys(SIG) as (keyof typeof SIG)[])('%s: EXECUTE revoked from PUBLIC, anon, authenticated; granted to service_role only', (fn) => {
    // Revoking from the named roles alone leaves the inherited PUBLIC grant (privilege_hygiene).
    const s = allMigrations();
    const object = `function public.${fn}(${SIG[fn]})`;
    expect(rolesOn(s, 'revoke', object)).toEqual([{ what: 'execute', roles: ['public', 'anon', 'authenticated'] }]);
    expect(rolesOn(s, 'grant', object)).toEqual([{ what: 'execute', roles: ['service_role'] }]);
  });

  test('device_live_ingest: the 5 s rate limit is the upsert\'s own WHERE, and received_at is the server\'s clock', () => {
    const t = functionText(sql(), 'device_live_ingest');
    expect(t).toContain('on conflict (owner_id, device_id) do update set received_at = excluded.received_at,');
    expect(t).toMatch(/where d\.received_at <= now\(\) - interval '5 seconds' returning true into written; return coalesce\(written, false\);/);
    expect(t).toMatch(/values \( p_owner_id, p_device_id, now\(\),/);
    // Every column but the key is overwritten, so a snapshot never mixes two posts.
    const set = t.match(/do update set (.*?) where/)![1].split(',').map((a) => a.trim().split(' ')[0]);
    expect(set.sort()).toEqual(tableColumns(sql(), 'device_live').filter((c) => c !== 'owner_id' && c !== 'device_id').sort());
  });

  test('rotate_device_uplink_token: revokes the pair\'s active tokens, then inserts, under a per-pair lock', () => {
    const t = functionText(sql(), 'rotate_device_uplink_token');
    const lock = t.indexOf('pg_advisory_xact_lock(');
    const revoke = t.indexOf('update public.device_uplink_tokens set revoked_at = now() where owner_id = p_owner_id and device_id = p_device_id and revoked_at is null;');
    const insert = t.indexOf('insert into public.device_uplink_tokens (owner_id, device_id, token_sha256) values (p_owner_id, p_device_id, p_token_sha256)');
    expect(lock).toBeGreaterThanOrEqual(0);
    expect(revoke).toBeGreaterThan(lock);
    expect(insert).toBeGreaterThan(revoke);
  });
});

describe('every table in public has row level security enabled (all migrations)', () => {
  test('no create table without its enable row level security', () => {
    const s = allMigrations();
    const tables = [...s.matchAll(/create table (?:if not exists )?public\.([a-z_]+)/g)].map((m) => m[1]);
    expect(tables).toEqual(expect.arrayContaining(['devices', 'device_uplink_tokens', 'device_live']));
    const missing = tables.filter((t) => !s.includes(`alter table public.${t} enable row level security;`));
    expect(missing).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// (2) config.toml and the deploy instructions
// ---------------------------------------------------------------------------
describe('supabase/config.toml and docs/SUPABASE.md', () => {
  const toml = read('supabase/config.toml');
  const section = (name: string) => toml.match(new RegExp(`^\\[functions\\.${name}\\]\\n([^\\[]*)`, 'm'))?.[1] ?? '';

  test('device-ingest runs without the gateway JWT check (the token is its auth); the minting function keeps it', () => {
    expect(section('device-ingest')).toMatch(/^verify_jwt = false$/m);
    expect(section('device-uplink-token')).toMatch(/^verify_jwt = true$/m);
    expect(toml).toMatch(/^project_id = "batterybuddy"$/m);
  });

  test('the deploy instructions match the config, and the stale "never talks to the cloud" line is gone', () => {
    const doc = read('docs/SUPABASE.md');
    expect(doc).toContain('functions deploy device-ingest --no-verify-jwt');
    expect(doc).toContain('functions deploy device-uplink-token');
    expect(doc).not.toContain('functions deploy device-uplink-token --no-verify-jwt');
    expect(doc).not.toContain('The device never talks to the cloud.');
    expect(doc).toContain(FILE);
  });
});

// ---------------------------------------------------------------------------
// (3) the function's decoder and the app's codec agree on the firmware's bytes
// ---------------------------------------------------------------------------
describe('device-ingest decodes the firmware golden exactly as codec.ts does', () => {
  const g = JSON.parse(UPLINK_JSON);

  test('the golden validates, and its frames are the sizes contract.ts declares', () => {
    const v = validatePayload(g);
    expect(v.ok).toBe(true);
    expect(g.dev).toBe(GOLDEN_DEVICE_ID);
    expect(FRAME_BYTES).toEqual({ tel: SIZE.TELEMETRY, raw: SIZE.RAW_STATE, st: SIZE.STATUS });
    expect(Buffer.from(base64ToBytes(g.tel)).toString('hex')).toBe(TELEMETRY_PARKED_HEX);
  });

  test('the same CRC-16 as codec.ts', () => {
    expect(crc16(new TextEncoder().encode('123456789'))).toBe(0x29b1);
    for (let n = 0; n < 64; n++) {
      const b = Uint8Array.from({ length: n * 3 }, (_, i) => (i * 37 + n * 11) & 0xff);
      expect(crc16(b)).toBe(appCrc16(b));
    }
  });

  test('Telemetry: the same numbers, field by field', () => {
    const tel = base64ToBytes(g.tel);
    const app = appDecodeTelemetry(tel, 0);
    const srv = decodeTelemetry(tel);
    expect(srv).toEqual({
      version: 2, flags: 0xd2, uptimeMs: 123456000, volts: 12.61, amps: -0.12, tempC: 18.5,
      socPct: 82.4, sohPct: null, crankCount: 79,
    });
    expect([srv.volts, srv.amps, srv.tempC, srv.flags, srv.crankCount, srv.uptimeMs])
      .toEqual([app.volts, app.amps, app.tempC, app.flags, app.crankCount, app.uptimeMs]);
    expect(srv.socPct).toBeCloseTo(app.soc! * 100, 9);
    expect(app.soh).toBeNull();
  });

  test('Telemetry sentinels: null on both sides', () => {
    const tel = base64ToBytes(g.tel).slice();
    const dv = new DataView(tel.buffer);
    dv.setInt32(6, -0x80000000, true);
    dv.setInt32(10, -0x80000000, true);
    dv.setInt16(14, -0x8000, true);
    dv.setUint8(1, TFlag.AT_REST | TFlag.SOH_VALID);
    dv.setUint16(18, 734, true);
    dv.setUint16(26, appCrc16(tel, 0, 26), true);
    const app = appDecodeTelemetry(tel, 0);
    const srv = decodeTelemetry(tel);
    expect([srv.volts, srv.amps, srv.tempC, srv.socPct]).toEqual([null, null, null, null]);
    expect([app.volts, app.amps, app.tempC, app.soc]).toEqual([null, null, null, null]);
    expect(srv.sohPct).toBeCloseTo(app.soh! * 100, 9);
  });

  test('the flag bits and the versions the function decodes are the app\'s', () => {
    expect(TEL_SOC_VALID).toBe(TFlag.SOC_VALID);
    expect(TEL_SOH_VALID).toBe(TFlag.SOH_VALID);
    // A Telemetry version outside this range is stored but not decoded by the
    // function. If contract.ts widens the range, decide whether bytes 0-27 moved.
    const range = Array.from({ length: CONTRACT_VERSION - MIN_CONTRACT_VERSION + 1 }, (_, i) => MIN_CONTRACT_VERSION + i);
    expect([...KNOWN_TELEMETRY_VERSIONS]).toEqual(range);
  });

  test('RawState and Status, which only the app decodes, pass codec.ts\'s own length and CRC checks', () => {
    expect(() => decodeRawState(base64ToBytes(g.raw), g.fw)).not.toThrow();
    expect(() => decodeStatus(base64ToBytes(g.st))).not.toThrow();
  });
});
