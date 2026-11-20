/// <reference types="node" />
/**
 * Schema v22 and its cloud twin, supabase/migrations/20261021000000_accuracy_batch.sql
 * (plan 2026-10-20 section 4.4, package B1.3).
 *
 * The local half runs: v22 applied on a real v21 database must add its tables
 * and columns and rewrite no existing row. The cloud half is pinned as text,
 * because nothing executes it before `supabase db push` reaches the live
 * project (see privilegeHygiene.test.ts for why that matters): additive only,
 * owner RLS with select/insert/update and NO delete, every new column NULL by
 * default and documented.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import fs from 'fs';
import path from 'path';
import { MIGRATIONS, CONNECTION_PRAGMAS } from '../src/db/schema';
import { fakeRawState } from '../test-utils/fakeTransport';
import { DQ_SCOPED_WRITERS } from '../src/domain/dataQuality';

type Repo = typeof import('../src/db');
function fresh(): Repo {
  let DB!: Repo;
  jest.isolateModules(() => { DB = require('../src/db'); });
  return DB;
}

const DEV = '441d644f733a';
const T = 1_792_300_000;
const V22 = 21;   // index of the v22 entry

describe('local v22 over a v21 database', () => {
  // RE-PINNED by F1 (v23 fleet_cache): pinned to v22's INDEX rather than to "the last entry", as dbShim's v21
  // test is, so every later migration also runs over the rows below and must keep them unchanged.
  test('v22 is entry 21, and the list only grew', () => {
    expect(MIGRATIONS.length).toBeGreaterThanOrEqual(V22 + 1);
    expect(MIGRATIONS[V22]).toMatch(/CREATE TABLE IF NOT EXISTS data_annotations/);
  });

  test('applies, adds every table and column, and rewrites no existing row', async () => {
    const { openDatabaseAsync } = require('expo-sqlite');
    const { runMigrations } = require('../src/db/index');
    const d = await openDatabaseAsync('v21-to-v22');
    await d.execAsync(CONNECTION_PRAGMAS);
    for (let v = 0; v < V22; v++) await d.execAsync(MIGRATIONS[v]);
    await d.execAsync(`PRAGMA user_version = ${V22}`);
    // One row in every table v22 touches, as a v21 phone holds them.
    await d.runAsync("INSERT INTO vehicles (id,name,created_at,updated_at) VALUES ('v1','Camry',1,1)");
    await d.runAsync("INSERT INTO batteries (id,vehicle_id,chemistry,rated_cca,created_at,updated_at) VALUES ('b1','v1',0,640,1,1)");
    await d.runAsync(`INSERT INTO crank_events (device_id,seq,epoch_s,uptime_ms,v_rest,v_min,i_peak,flags) VALUES ('${DEV}',79,${T},1,12.6,9.9,-400,6)`);
    await d.runAsync(`INSERT INTO ocv_readings (device_id,epoch_s,volts,rested_s,soc_method) VALUES ('${DEV}',${T},12.61,43200,'bci-v1')`);
    await d.runAsync(`INSERT INTO estimator_state (device_id,read_at,anchored,flags) VALUES ('${DEV}',${T},1,3)`);
    await d.runAsync(`INSERT INTO device_calibration (device_id,read_at,zeroed,shunt_micro_ohm) VALUES ('${DEV}',${T},0,100)`);
    await d.runAsync(`INSERT INTO soc_state (device_id,soc,confidence,updated_at,anchored) VALUES ('${DEV}',0.8,0.5,${T},1)`);
    const tables = ['batteries', 'crank_events', 'ocv_readings', 'estimator_state', 'device_calibration', 'soc_state'];
    const before: Record<string, unknown> = {};
    for (const t of tables) before[t] = await d.getAllAsync(`SELECT * FROM ${t}`);

    await runMigrations(d);
    expect((await d.getFirstAsync('PRAGMA user_version') as { user_version: number }).user_version).toBe(MIGRATIONS.length);

    const cols = async (t: string) => (await d.getAllAsync(`PRAGMA table_info(${t})`)).map((c: any) => c.name);
    expect(await cols('data_annotations')).toEqual(['id', 'device_id', 'kind', 'from_s', 'to_s', 'source', 'detector',
      'detector_version', 'params', 'note', 'retracted_at', 'created_at', 'updated_at']);
    expect(await cols('temp_references')).toEqual(['device_id', 'epoch_s', 'case_c', 'method', 'note', 'updated_at', 'pushed_at']);
    expect(await cols('crank_events')).toEqual(expect.arrayContaining(['capture_rev', 'capture_rev_source']));
    expect(await cols('ocv_readings')).toContain('firmware');
    expect(await cols('estimator_state')).toEqual(expect.arrayContaining(['anchor_byte', 'firmware']));
    expect(await cols('device_calibration')).toEqual(expect.arrayContaining(['itc_counts_per_c', 'shunt_verified', 'zero_forced', 'self_current_set']));
    expect(await cols('batteries')).toEqual(expect.arrayContaining(['rated_cca_source', 'rating_standard']));
    expect(await cols('soc_state')).toEqual(expect.arrayContaining(['anchor_kind', 'anchor_epoch_s', 'anchor_parked_s',
      'anchor_temp_c', 'anchor_temp_valid', 'anchor_volts_cal']));

    // Every pre-existing value is unchanged, and every new column is NULL.
    const NEW = new Set(['capture_rev', 'capture_rev_source', 'firmware', 'anchor_byte', 'itc_counts_per_c', 'shunt_verified',
      'zero_forced', 'self_current_set', 'rated_cca_source', 'rating_standard', 'anchor_kind', 'anchor_epoch_s',
      'anchor_parked_s', 'anchor_temp_c', 'anchor_temp_valid', 'anchor_volts_cal',
      // v25 (OPEN_WORK E45 F2) runs too, since runMigrations goes to the latest: its column is NULL as well.
      'temp_trim_c']);
    for (const t of tables) {
      const after = await d.getAllAsync(`SELECT * FROM ${t}`) as Record<string, unknown>[];
      expect(after).toHaveLength((before[t] as unknown[]).length);
      after.forEach((row, i) => {
        const old = (before[t] as Record<string, unknown>[])[i];
        for (const [k, v] of Object.entries(row)) {
          if (NEW.has(k)) expect([t, k, v]).toEqual([t, k, null]);
          else expect([t, k, v]).toEqual([t, k, old[k]]);
        }
      });
    }
    expect((await d.getFirstAsync('SELECT COUNT(*) n FROM data_annotations') as { n: number }).n).toBe(0);
  });

  test('the local table refuses an interval that ends before it starts', async () => {
    const d = await fresh().db();
    await expect(d.runAsync(
      "INSERT INTO data_annotations (id,device_id,kind,from_s,to_s,source,created_at,updated_at) VALUES ('x','d','RAIL',10,9,'detector',1,1)",
    )).rejects.toThrow(/CHECK/i);
  });
});

describe('the v22 repository columns', () => {
  test('setCaptureRev stamps a crank and moves the crank push mark back to it; the pull adopts only where none', async () => {
    const DB = fresh();
    await DB.insertCranks(DEV, null, [1, 2, 3].map((seq) => ({
      seq, uptimeMs: seq, epochS: T + seq, vRest: 12.6, vMin: 10, iPeak: -300, durationMs: 500, rInt: 0.005,
      ccaEst: 600, tempC: 20, sampleCount: 100, flags: 6, bucketMs: null, prePoints: 0, vMax: null, iMax: null,
      iAtVmin: null, tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null,
    })));
    await DB.setSyncWatermark('cranks', DEV, 3);
    expect(await DB.setCaptureRev(DEV, 2, 3, 'timeline')).toBe(true);
    expect(await DB.syncWatermark('cranks', DEV)).toBe(1);
    expect(await DB.setCaptureRev(DEV, 2, 3, 'timeline')).toBe(false);        // unchanged: no write, no mark move
    const rows = await DB.listCranksForSyncSince(DEV, 0, 10);
    expect(rows.map((r) => [r.seq, r.captureRev, r.captureRevSource])).toEqual([[1, null, null], [2, 3, 'timeline'], [3, null, null]]);
    await expect(DB.setCaptureRev(DEV, 1, 16, 'record')).rejects.toThrow();
    await expect(DB.setCaptureRev(DEV, 1, 2, 'guess' as any)).rejects.toThrow();
    await expect(DB.setCaptureRev(DEV, 1, 2, null)).rejects.toThrow();
    // Pulled: local wins.
    expect(await DB.adoptPulledCaptureRevs(DEV, [{ seq: 2, capture_rev: 9, capture_rev_source: 'record' },
      { seq: 3, capture_rev: 4, capture_rev_source: 'record' }, { seq: 1, capture_rev: 2, capture_rev_source: 'bogus' }])).toBe(1);
    expect((await DB.listCranksForSyncSince(DEV, 0, 10)).map((r) => r.captureRev)).toEqual([null, 3, 4]);
  });

  test('recordEstimatorState keeps byte 1 as decoded and the firmware of the day; never a default 0', async () => {
    const DB = fresh();
    await DB.upsertDevice({ device_id: DEV, transport: 'ble', firmware: '0.34.0' });
    await DB.recordEstimatorState(DEV, { ...fakeRawState({}), anchorByte: 0x0f } as any, T);
    await DB.upsertDevice({ device_id: DEV, transport: 'ble', firmware: '0.31.2' });
    await DB.recordEstimatorState(DEV, { ...fakeRawState({}), anchorByte: undefined } as any, T + 1);
    const rows = await DB.listEstimatorState(DEV);
    expect(rows.map((r) => [r.anchor_byte, r.firmware])).toEqual([[0x0f, '0.34.0'], [null, '0.31.2']]);
  });

  test('recordOcv stamps the board\'s firmware unless told the firmware is unknown', async () => {
    const DB = fresh();
    await DB.upsertDevice({ device_id: DEV, transport: 'ble', firmware: '0.31.2' });
    await DB.recordOcv(DEV, { epochS: T, volts: 12.6, tempC: 20, soc: 0.8, restedS: 43200, socMethod: 'bci-v1' }, 0);
    await DB.recordOcv(DEV, { epochS: T + 7200, volts: 12.6, tempC: 20, soc: 0.8, restedS: 43200, firmware: null }, 0);
    expect((await DB.listOcv(DEV)).map((o) => [o.epoch_s, o.firmware])).toEqual([[T + 7200, null], [T, '0.31.2']]);
  });

  test('device_calibration keeps the 0.34.0 Config fields, NULL when not reported', async () => {
    const DB = fresh();
    const cfg = { ratedCca: 640, calibratedAt: 0, voltsCalibrated: false, zeroed: true, zeroTempC: 21, shuntMicroOhm: 100,
      vGainPpm: 0, vOffsetUv: 0 };
    await DB.recordDeviceCalibration(DEV, { ...cfg, itcCountsPerC: 77, shuntVerified: true, zeroForced: false, selfCurrentSet: true } as any, T);
    await DB.recordDeviceCalibration(DEV, cfg as any, T + 1);
    const rows = await DB.listDeviceCalibration(DEV);
    expect(rows.map((r) => [r.itc_counts_per_c, r.shunt_verified, r.zero_forced, r.self_current_set]))
      .toEqual([[77, 1, 0, 1], [null, null, null, null]]);
    // And the mirror's copy restores without overwriting a local read.
    expect(await DB.insertCloudCalibrations([
      { device_id: DEV, read_at: T, zeroed: false, itc_counts_per_c: 1 },
      { device_id: DEV, read_at: T + 5, zeroed: true, shunt_micro_ohm: 100, itc_counts_per_c: 7.5, shunt_verified: false },
    ])).toBe(1);
    const all = await DB.listDeviceCalibration(DEV);
    expect(all.map((r) => [r.read_at, r.zeroed, r.itc_counts_per_c, r.shunt_verified, r.zero_forced]))
      .toEqual([[T, 1, 77, 1, 0], [T + 1, 1, null, null, null], [T + 5, 1, 7.5, 0, null]]);
  });

  test('batteries: the rating source and standard round-trip, and a value outside the set is refused', async () => {
    const DB = fresh();
    const vid = await DB.createVehicle({ name: 'Camry' });
    const id = await DB.createBattery({ vehicle_id: vid, rated_cca: 640, rated_cca_source: 'label', rating_standard: 'SAE' });
    expect(await DB.currentBattery(vid)).toMatchObject({ rated_cca_source: 'label', rating_standard: 'SAE' });
    await DB.updateBattery(id, { rating_standard: 'EN' });
    expect((await DB.currentBattery(vid))!.rating_standard).toBe('EN');
    await expect(DB.updateBattery(id, { rating_standard: 'ISO' as any })).rejects.toThrow(/rating_standard/);
    await expect(DB.createBattery({ vehicle_id: vid, rated_cca_source: 'guess' as any })).rejects.toThrow(/rated_cca_source/);
    const legacy = await DB.createBattery({ vehicle_id: vid });
    expect((await DB.batteryHistory(vid)).find((b) => b.id === legacy)).toMatchObject({ rated_cca_source: null, rating_standard: null });
  });

  test('soc_state anchor columns: written beside the state, never erased by saveSocState', async () => {
    const DB = fresh();
    const anchor = { kind: 'rested12h', epochS: T, parkedS: 43_200, tempC: 18.5, tempValid: true, voltsCalibrated: false };
    expect(await DB.saveSocAnchor(DEV, anchor)).toBe(false);       // no state row yet: refused
    expect(await DB.loadSocAnchor(DEV)).toBeNull();
    const state = { soc: 0.8, confidence: 0.6, restedSeconds: 0, secondsSinceAnchor: 0, driftAh: 0, anchored: true };
    await DB.saveSocState(DEV, state);
    expect(await DB.loadSocAnchor(DEV)).toEqual({ kind: null, epochS: null, parkedS: null, tempC: null, tempValid: null, voltsCalibrated: null });
    expect(await DB.saveSocAnchor(DEV, anchor)).toBe(true);
    await DB.saveSocState(DEV, { ...state, soc: 0.75 });
    expect(await DB.loadSocAnchor(DEV)).toEqual(anchor);
  });
});

/* ------------------------------------------------------------------------ */

const FILE = '20261021000000_accuracy_batch.sql';
const raw = () => fs.readFileSync(path.join(process.cwd(), 'supabase/migrations', FILE), 'utf8');
const sql = () => raw().replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').toLowerCase();

describe(`cloud: ${FILE}`, () => {
  test('is additive: no drop, no delete, no update, no truncate, no column made NOT NULL on an existing table', () => {
    const s = sql();
    expect(s).not.toMatch(/\bdrop (table|column|index)\b/);
    expect(s).not.toMatch(/\bdelete from\b/);
    expect(s).not.toMatch(/\bupdate public\./);
    expect(s).not.toMatch(/\btruncate\b/);
    expect(s).not.toMatch(/alter column/);
    for (const m of s.matchAll(/alter table public\.[a-z_]+ add column if not exists [a-z_]+ ([a-z ]+?);/g)) {
      expect(m[1]).not.toMatch(/not null|default/);
    }
  });

  test('both new tables: owner-scoped RLS, select/insert/update policies, NO delete policy, DELETE revoked', () => {
    const s = sql();
    for (const t of ['data_annotations', 'temp_references']) {
      expect(s).toContain(`alter table public.${t} enable row level security;`);
      for (const verb of ['select', 'insert', 'update']) {
        expect(s).toMatch(new RegExp(`create policy ${t}_${verb} on public\\.${t} for ${verb} to authenticated`));
      }
      expect(s).not.toMatch(new RegExp(`on public\\.${t} for (delete|all)\\b`));
      expect(s).toContain(`revoke delete on public.${t} from anon, authenticated;`);
      expect(s).toMatch(new RegExp(`create table if not exists public\\.${t} \\( owner_id uuid not null references auth\\.users\\(id\\)`));
    }
    expect(s).toContain('using (owner_id = auth.uid())');
  });

  test('data_annotations: the deterministic id, the source CHECK, and the guard trigger', () => {
    const s = sql();
    expect(s).toContain("source text not null check (source in ('detector', 'owner', 'analysis'))");
    expect(s).toContain('primary key (owner_id, id)');
    // B4.6: the plain id, or a scoped writer's id (DQ_SCOPED_WRITERS, its detector name appended).
    expect(s).toContain("check (id = device_id || ':' || kind || ':' || from_s::text"
      + " or (source = 'detector' and detector is not null and detector in ('markcrankcontext')"
      + " and id = device_id || ':' || kind || ':' || from_s::text || ':' || detector))");
    const scoped = s.match(/and detector in \(([^)]*)\)/);
    expect(scoped).not.toBeNull();
    expect(scoped![1].split(',').map((x) => x.trim().replace(/'/g, '')).sort())
      .toEqual(DQ_SCOPED_WRITERS.map((w) => w.toLowerCase()).sort());
    expect(s).toContain('check (to_s is null or to_s >= from_s)');
    const fn = s.match(/create or replace function public\.guard_annotation_update\(\)(.*?)\$\$;/);
    expect(fn).not.toBeNull();
    expect(fn![1]).toContain('new.retracted_at := least(old.retracted_at, new.retracted_at);');
    // Same source only; last write wins on updated_at, except that an analysis
    // row's seed version decides first, so an older app's seed never rolls a
    // correction back (review note, 2026-10-20).
    // The CASE must be parenthesised: PL/pgSQL ends an IF condition at the
    // first THEN, so the unparenthesised form failed in Postgres with "syntax
    // error at end of input" (production carries the parenthesised version).
    expect(fn![1]).toContain('if new.source is distinct from old.source or (case when old.source = \'analysis\''
      + ' and coalesce(new.detector_version, 0) <> coalesce(old.detector_version, 0)'
      + ' then coalesce(new.detector_version, 0) < coalesce(old.detector_version, 0)'
      + ' else new.updated_at < old.updated_at end) then');
    expect(fn![1]).toContain('new.changed_at := now();');
    expect(s).toContain('create trigger trg_guard_annotation before update on public.data_annotations for each row execute function public.guard_annotation_update();');
  });

  test('temp_references: last write wins on updated_at, and changed_at carries a correction to every phone', () => {
    const s = sql();
    expect(s).toMatch(/create table if not exists public\.temp_references \(.*? updated_at bigint not null,.*? changed_at timestamptz not null default now\(\),/);
    const fn = s.match(/create or replace function public\.guard_temp_reference_update\(\)(.*?)\$\$;/);
    expect(fn).not.toBeNull();
    expect(fn![1]).toContain('if new.updated_at < old.updated_at then new.case_c := old.case_c;');
    expect(fn![1]).toContain('new.updated_at := old.updated_at;');
    expect(fn![1]).toContain('new.changed_at := now();');
    expect(s).toContain('create trigger trg_guard_temp_reference before update on public.temp_references for each row execute function public.guard_temp_reference_update();');
    expect(s).toContain('on public.temp_references (owner_id, changed_at);');
  });

  test('every CHECK added to an existing table is NOT VALID and then VALIDATEd', () => {
    const s = sql();
    const added = [...s.matchAll(/add constraint ([a-z0-9_]+) check /g)].map((m) => m[1]);
    expect(added.sort()).toEqual(['batteries_rated_cca_source_check', 'batteries_rating_standard_check',
      'crank_events_capture_rev_range', 'crank_events_capture_rev_source_check', 'estimator_state_anchor_byte_range']);
    for (const n of added) {
      expect(s).toMatch(new RegExp(`add constraint ${n} check \\(.*?\\) not valid;`));
      expect(s).toContain(`validate constraint ${n};`);
    }
    // The enum sets are the repository's, exactly.
    const DB = require('../src/db') as Repo;
    expect(s).toContain(`rated_cca_source in (${DB.RATED_CCA_SOURCES.map((x) => `'${x.toLowerCase()}'`).join(', ')})`);
    expect(s).toContain(`rating_standard in (${DB.RATING_STANDARDS.map((x) => `'${x.toLowerCase()}'`).join(', ')})`);
  });

  test('the plan 4.4 columns, each with its type and a comment', () => {
    const s = sql();
    const want: Record<string, string> = {
      'crank_events.capture_rev': 'integer', 'crank_events.capture_rev_source': 'text',
      'ocv_readings.soc_method': 'text', 'ocv_readings.firmware': 'text',
      'estimator_state.flags': 'integer', 'estimator_state.anchor_byte': 'integer', 'estimator_state.firmware': 'text',
      'device_calibration.itc_counts_per_c': 'double precision', 'device_calibration.shunt_verified': 'boolean',
      'device_calibration.zero_forced': 'boolean', 'device_calibration.self_current_set': 'boolean',
      'batteries.rated_cca_source': 'text', 'batteries.rating_standard': 'text',
    };
    for (const [tc, type] of Object.entries(want)) {
      const [t, c] = tc.split('.');
      expect([tc, s.includes(`alter table public.${t} add column if not exists ${c} ${type};`)]).toEqual([tc, true]);
      expect([tc, new RegExp(`comment on column public\\.${t}\\.${c} is '`).test(s)]).toEqual([tc, true]);
    }
    expect(s).toMatch(/comment on column public\.device_calibration\.itc_counts_per_c is '[^']*null = not reported, never 0/);
  });

  test('soc_state stays local: the cloud file does not create it', () => {
    expect(sql()).not.toContain('soc_state');
  });
});
