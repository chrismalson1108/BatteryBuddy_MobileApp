/// <reference types="node" />
/**
 * The Supabase migrations that are written here but applied by Chris.
 *
 * ⚠️ NOTHING ELSE CAN SEE THESE FILES BEFORE THEY REACH PRODUCTION. tsc does not
 * read SQL, jest never connects to Postgres, and `supabase db push` is the first
 * thing that executes them - against the live project, which shares an account
 * with a payments app. So the properties that matter are pinned here as text:
 * the ones where a plausible-looking edit is a security hole (revoking EXECUTE
 * from `authenticated` breaks every SELECT on six tables; a view without
 * security_invoker reads every owner's rows) or a silent drift (the catalog
 * CHECK bounds and the client's parser bounds are the same rule written twice).
 *
 * Read off disk, comments stripped, so a rule that is only DESCRIBED in a
 * comment does not satisfy the test.
 */
import fs from 'fs';
import path from 'path';
import { Chemistry } from '../src/device/contract';

// ⚠️ THE reference DIRECTIVE ABOVE IS LOAD-BEARING, for the reason given in
// cloudSchemaDrift.test.ts: tsconfig does not list @types/node.
const ROOT = process.cwd();
const MIGRATIONS = path.join(ROOT, 'supabase/migrations');

/** One migration's SQL, `--` comments removed, whitespace collapsed, lower-cased. */
function sqlOf(file: string): string {
  return fs.readFileSync(path.join(MIGRATIONS, file), 'utf8')
    .replace(/--[^\n]*/g, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/** The role list of every `<verb> ... on function <fn> from|to <roles>;`. */
function rolesFor(sql: string, verb: 'revoke' | 'grant', what: string, fn: string): string[][] {
  const esc = fn.replace(/[.()]/g, (c) => `\\${c}`);
  const prep = verb === 'revoke' ? 'from' : 'to';
  const re = new RegExp(`${verb} ${what} on function ${esc} ${prep} ([a-z_, ]+);`, 'g');
  return [...sql.matchAll(re)].map((m) => m[1].split(',').map((r) => r.trim()));
}

/**
 * The client's plausibility bounds, read from the source rather than copied.
 *
 * ⚠️ PARSED, NOT IMPORTED, because BOUNDS is module-private in productLookup.ts
 * and this lane does not own that file. The parse is strict - it must find all
 * three keys or the test fails - so a refactor that renames or moves BOUNDS
 * breaks this loudly instead of letting the two rules drift apart.
 */
function clientBounds(): Record<'cca' | 'ah' | 'rc', [number, number]> {
  const src = fs.readFileSync(path.join(ROOT, 'src/domain/productLookup.ts'), 'utf8');
  const block = src.match(/const BOUNDS = \{([\s\S]*?)\}/);
  if (!block) throw new Error('BOUNDS not found in src/domain/productLookup.ts');
  const out: Partial<Record<'cca' | 'ah' | 'rc', [number, number]>> = {};
  for (const m of block[1].matchAll(/(cca|ah|rc):\s*\[\s*(\d+)\s*,\s*(\d+)\s*\]/g)) {
    out[m[1] as 'cca' | 'ah' | 'rc'] = [Number(m[2]), Number(m[3])];
  }
  if (!out.cca || !out.ah || !out.rc) throw new Error('BOUNDS is missing cca, ah or rc');
  return out as Record<'cca' | 'ah' | 'rc', [number, number]>;
}

/** Every `add constraint <name> check (...) not valid` must be followed by `validate constraint <name>`. */
function checksAreValidated(sql: string): { added: string[]; unvalidated: string[]; notNotValid: string[] } {
  const added = [...sql.matchAll(/add constraint ([a-z0-9_]+) check /g)].map((m) => m[1]);
  const notNotValid = added.filter((n) =>
    !new RegExp(`add constraint ${n} check \\(.*?\\) not valid;`).test(sql));
  const unvalidated = added.filter((n) => !sql.includes(`validate constraint ${n};`));
  return { added, unvalidated, notNotValid };
}

// ---------------------------------------------------------------------------
// appA:DB-01 - least-privilege EXECUTE, no TRUNCATE, bounded catalog writes
// ---------------------------------------------------------------------------
describe('20261001110000_privilege_hygiene.sql', () => {
  const FILE = '20261001110000_privilege_hygiene.sql';
  const sql = () => sqlOf(FILE);

  test('can_read_vehicle loses EXECUTE for PUBLIC and anon', () => {
    const revoked = rolesFor(sql(), 'revoke', 'execute', 'public.can_read_vehicle(uuid)').flat();
    expect(revoked).toEqual(expect.arrayContaining(['public', 'anon']));
  });

  test('can_read_vehicle is NEVER revoked from authenticated, and is granted back to it', () => {
    // ⚠️ SIX SELECT POLICIES CALL THIS FUNCTION. Revoking it from authenticated
    // turns every read of vehicles, devices, batteries, crank_events, alerts
    // and waveforms into "permission denied for function can_read_vehicle" -
    // for the owner, not just for a sharer.
    const s = sql();
    const revoked = rolesFor(s, 'revoke', 'execute', 'public.can_read_vehicle(uuid)').flat();
    expect(revoked).not.toContain('authenticated');
    expect(s).not.toMatch(/revoke [a-z, ]*execute[a-z, ]* on all functions/);
    const granted = rolesFor(s, 'grant', 'execute', 'public.can_read_vehicle(uuid)').flat();
    expect(granted).toEqual(expect.arrayContaining(['authenticated', 'service_role']));
  });

  test('purge_old_samples is revoked from PUBLIC as well as anon and authenticated', () => {
    // Revoking from the two named roles alone leaves the inherited PUBLIC grant
    // in place, and has_function_privilege still answers true for both.
    const revoked = rolesFor(sql(), 'revoke', 'execute', 'public.purge_old_samples(int)').flat();
    expect(revoked).toEqual(expect.arrayContaining(['public', 'anon', 'authenticated']));
    const granted = rolesFor(sql(), 'grant', 'execute', 'public.purge_old_samples(int)').flat();
    expect(granted).toEqual(['service_role']);
  });

  test('purge_old_samples stays SECURITY INVOKER and clamps keep_days to at least one day', () => {
    const s = sql();
    const fn = s.match(/create or replace function public\.purge_old_samples\(keep_days int default 30\)([\s\S]*?)\$\$;/);
    expect(fn).not.toBeNull();
    expect(fn![1]).toContain('security invoker');
    expect(fn![1]).not.toContain('security definer');
    expect(fn![1]).toContain('keep_days := greatest(coalesce(keep_days, 30), 1);');
  });

  test('TRUNCATE is revoked from the API roles, now and for tables created later', () => {
    const s = sql();
    expect(s).toContain('revoke truncate on all tables in schema public from anon, authenticated;');
    expect(s).toContain(
      'alter default privileges for role postgres in schema public revoke truncate on tables from anon, authenticated;');
  });

  test('the catalog CHECK bounds are the client parser\'s BOUNDS, exactly', () => {
    const b = clientBounds();
    const s = sql();
    const range = (col: string) => {
      const m = s.match(new RegExp(`check \\(${col} is null or ${col} between (\\d+) and (\\d+)\\) not valid;`));
      return m ? [Number(m[1]), Number(m[2])] : null;
    };
    expect(range('rated_cca')).toEqual(b.cca);
    expect(range('rated_ah')).toEqual(b.ah);
    expect(range('reserve_min')).toEqual(b.rc);
  });

  test('every CHECK it adds is NOT VALID and then VALIDATEd', () => {
    const r = checksAreValidated(sql());
    expect(r.added.length).toBe(3);
    expect(r.notNotValid).toEqual([]);
    expect(r.unvalidated).toEqual([]);
  });

  test('synced_at is documented as first-mirrored on all nine tables, with no trigger', () => {
    const s = sql();
    for (const t of ['vehicles', 'devices', 'batteries', 'crank_events', 'sample_rollups',
      'alerts', 'waveforms', 'samples', 'ocv_readings']) {
      expect(s).toMatch(new RegExp(`comment on column public\\.${t}\\.synced_at is '[^']*first mirrored`));
    }
    // A BEFORE UPDATE trigger would make it "last re-sent", which is not
    // "last changed" either - sync re-sends whole windows every run.
    expect(s).not.toContain('create trigger');
  });
});

/** `table.column -> type` for every `alter table public.<t> add column [if not exists] <c> <type>;`. */
function addedColumns(sql: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of sql.matchAll(/alter table public\.([a-z_]+) add column (?:if not exists )?([a-z_][a-z0-9_]*) ([a-z ]+?);/g)) {
    out[`${m[1]}.${m[2]}`] = m[3].trim();
  }
  return out;
}

// ---------------------------------------------------------------------------
// appA:APP-02 (cloud half) - the reset cause on every 'up'
// ---------------------------------------------------------------------------
describe('20261001120000_link_events_reset_reason.sql', () => {
  const sql = () => sqlOf('20261001120000_link_events_reset_reason.sql');

  test('link_events gains reset_reason integer and uptime_ms bigint, nullable', () => {
    const cols = addedColumns(sql());
    expect(cols['link_events.reset_reason']).toBe('integer');
    // millis() is u32: 4.29e9 does not fit a signed integer after 24.8 days.
    expect(cols['link_events.uptime_ms']).toBe('bigint');
    expect(sql()).not.toMatch(/link_events[^;]*not null/);
  });

  test('both columns and devices.last_error_code say what the number is', () => {
    const s = sql();
    expect(s).toMatch(/comment on column public\.link_events\.reset_reason is '[^']*esp_reset_reason/);
    expect(s).toMatch(/comment on column public\.link_events\.uptime_ms is '[^']*millis/);
    expect(s).toMatch(/comment on column public\.devices\.last_error_code is '[^']*esp_reset_reason[^']*status byte 28[^']*0\.26/);
  });
});

// ---------------------------------------------------------------------------
// cross:X-03 / cross:X-09 / fw:FW-03 (cloud half) - RawState's new spare-byte fields
// ---------------------------------------------------------------------------
describe('20261001121000_estimator_capacity_ah.sql', () => {
  const sql = () => sqlOf('20261001121000_estimator_capacity_ah.sql');

  test('estimator_state gains capacity_ah, park_rest_net and min_free_heap with their types', () => {
    const cols = addedColumns(sql());
    expect(cols['estimator_state.capacity_ah']).toBe('integer');
    expect(cols['estimator_state.park_rest_net']).toBe('boolean');
    // esp_get_minimum_free_heap_size() is u32.
    expect(cols['estimator_state.min_free_heap']).toBe('bigint');
  });

  test('RawState flags stay local: no cloud column is added for them (B03)', () => {
    expect(Object.keys(addedColumns(sql()))).not.toContain('estimator_state.flags');
  });

  test('park_rest_as is re-documented as sign-dependent on park_rest_net', () => {
    // The 0.21 comment says "negative"; from 0.28 it is a signed NET integral,
    // and a reader who trusts the old comment misreads every 0.28 row.
    expect(sql()).toMatch(/comment on column public\.estimator_state\.park_rest_as is '[^']*park_rest_net/);
    expect(sql()).toMatch(/comment on column public\.estimator_state\.capacity_ah is '[^']*cca\s*\/\s*10/);
  });

  test('only TRUE means net: FALSE is documented as the rectified upper bound too (B02)', () => {
    // B02 decodes bit 1 whenever byte 2 is non-zero, so a frame with other
    // flags set and bit 1 clear stores FALSE. That is the old rectified sum,
    // and a comment that names only NULL lets a reader take FALSE as net.
    for (const col of ['park_rest_net', 'park_rest_as']) {
      const m = sql().match(new RegExp(`comment on column public\\.estimator_state\\.${col} is '([^']*)'`));
      expect(m).not.toBeNull();
      expect(m![1]).toMatch(/null or false/i);
    }
  });
});

// ---------------------------------------------------------------------------
// fw:FW-11 / cross:FW-04 (cloud half) - a release without a checksum cannot be published
// ---------------------------------------------------------------------------
describe('20261001130000_firmware_crc32_not_null.sql', () => {
  const sql = () => sqlOf('20261001130000_firmware_crc32_not_null.sql');

  test('firmware_releases requires a non-zero crc32', () => {
    // 0 is refused as well as NULL: firmware before 0.28 read an expected CRC
    // of 0 as "do not verify", so a zero row turns the integrity check off.
    expect(sql()).toMatch(
      /add constraint firmware_releases_crc32_present check \(crc32 is not null and crc32 <> 0\) not valid;/);
  });

  test('the CHECK is NOT VALID and then VALIDATEd', () => {
    const r = checksAreValidated(sql());
    expect(r.added).toEqual(['firmware_releases_crc32_present']);
    expect(r.notNotValid).toEqual([]);
    expect(r.unvalidated).toEqual([]);
  });
});

/** Every migration before `beforeFile`, in apply order, as one normalised string. */
function migrationsBefore(beforeFile: string): string {
  return fs.readdirSync(MIGRATIONS).filter((f: string) => f.endsWith('.sql') && f < beforeFile).sort()
    .map(sqlOf).join(' ');
}

const colsOf = (list: string) => list.split(',').map((c) => c.trim().replace(/\s+(asc|desc)$/, ''));

// ---------------------------------------------------------------------------
// appA:APP-18 (cloud half) - indexes that duplicate a primary key
// ---------------------------------------------------------------------------
describe('20261001140000_drop_duplicate_indexes.sql', () => {
  const FILE = '20261001140000_drop_duplicate_indexes.sql';
  const sql = () => sqlOf(FILE);
  const DROPPED = ['idx_samples_owner_time', 'idx_ocv_owner_time', 'idx_estimator_state_device',
    'idx_location_points_device', 'idx_link_events_device', 'idx_waveforms_owner'];

  test('drops exactly the six, each IF EXISTS', () => {
    const drops = [...sql().matchAll(/drop index (if exists )?public\.([a-z0-9_]+);/g)];
    expect(drops.map((m) => m[2]).sort()).toEqual([...DROPPED].sort());
    expect(drops.every((m) => m[1] === 'if exists ')).toBe(true);
  });

  test('each dropped index is a leading prefix of its table\'s primary key, so the PK serves it', () => {
    // The proof is computed from the earlier migrations, not asserted: a b-tree
    // is scanned in either direction, so (a, b, c DESC) adds nothing to a
    // primary key that begins (a, b, c). An index that is partial, or that is
    // NOT a prefix, is not a duplicate and must not be in the list.
    const before = migrationsBefore(FILE);
    const pk = new Map<string, string[]>();
    for (const m of before.matchAll(/create table if not exists public\.([a-z_]+) \(([\s\S]*?)\);/g)) {
      const p = m[2].match(/primary key \(([^)]*)\)/);
      if (p) pk.set(m[1], colsOf(p[1]));
    }
    for (const m of before.matchAll(/alter table public\.([a-z_]+) add primary key \(([^)]*)\);/g)) {
      pk.set(m[1], colsOf(m[2]));
    }
    for (const name of DROPPED) {
      const def = before.match(new RegExp(`create index if not exists ${name} on public\\.([a-z_]+) ?\\(([^)]*)\\)( where)?`));
      expect([name, def != null]).toEqual([name, true]);
      const [, table, cols, partial] = def!;
      expect([name, partial ?? null]).toEqual([name, null]);
      const key = pk.get(table);
      expect([name, key != null]).toEqual([name, true]);
      expect([name, key!.slice(0, colsOf(cols).length)]).toEqual([name, colsOf(cols)]);
    }
  });
});

// ---------------------------------------------------------------------------
// appB:APP-CHEM (cloud half) - a chemistry the app cannot interpret cannot be stored
// ---------------------------------------------------------------------------
describe('20261001150000_chemistry_check.sql', () => {
  const sql = () => sqlOf('20261001150000_chemistry_check.sql');
  // The wire enum, by value. A fifth chemistry added to contract.ts without
  // widening these CHECKs fails here instead of failing every sync that carries it.
  const values = Object.values(Chemistry).filter((v): v is number => typeof v === 'number');
  const [lo, hi] = [Math.min(...values), Math.max(...values)];

  test('batteries.chemistry is constrained to the Chemistry enum range', () => {
    expect([lo, hi]).toEqual([0, 3]);
    expect(sql()).toContain(
      `add constraint batteries_chemistry_range check (chemistry between ${lo} and ${hi}) not valid;`);
  });

  test('battery_catalog.chemistry may be null (a cached miss) or in the enum range', () => {
    expect(sql()).toContain(
      `add constraint battery_catalog_chemistry_range check (chemistry is null or chemistry between ${lo} and ${hi}) not valid;`);
  });

  test('both CHECKs are NOT VALID and then VALIDATEd', () => {
    const r = checksAreValidated(sql());
    expect(r.added.sort()).toEqual(['batteries_chemistry_range', 'battery_catalog_chemistry_range']);
    expect(r.notNotValid).toEqual([]);
    expect(r.unvalidated).toEqual([]);
  });

  test('the catalog chemistry range is added once, here, not again in privilege_hygiene', () => {
    expect(sqlOf('20261001110000_privilege_hygiene.sql')).not.toMatch(/check \(chemistry/);
  });
});

// ---------------------------------------------------------------------------
// appB:DOC-ARCH (cloud half) - columns that exist but are not (yet) written
// ---------------------------------------------------------------------------
describe('20261001160000_column_comments.sql', () => {
  const sql = () => sqlOf('20261001160000_column_comments.sql');

  test('is comments only: no column is dropped, altered or added', () => {
    const statements = sql().split(/;\s*/).map((s) => s.trim()).filter(Boolean)
      // A semicolon inside a comment string splits it; rejoin by requiring
      // every statement START to be a comment.
      .filter((s) => /^(alter|drop|create|update|delete|insert|grant|revoke|truncate)\b/.test(s));
    expect(statements).toEqual([]);
  });

  test.each([
    'alerts.notified_at', 'alerts.snoozed_until',
    'vehicles.vin', 'vehicles.plate', 'vehicles.color',
    'batteries.part_number', 'batteries.date_code', 'batteries.manufactured_at', 'batteries.notes',
    'sample_rollups.soc_avg', 'samples.soc',
  ])('%s carries a comment', (col) => {
    expect(sql()).toMatch(new RegExp(`comment on column public\\.${col.replace('.', '\\.')} is '`));
  });
});

// ---------------------------------------------------------------------------
// fw:FW-08 (cloud half) - calibration provenance, and the app build that read it
// ---------------------------------------------------------------------------
describe('20261001170000_device_calibration.sql', () => {
  const FILE = '20261001170000_device_calibration.sql';
  const sql = () => sqlOf(FILE);
  // The local table from shared_contracts (schema.ts, app-db-repo lane), plus
  // owner_id - the one column every cloud table adds.
  const LOCAL = ['device_id', 'read_at', 'calibrated_at', 'volts_calibrated', 'zeroed', 'zero_temp_c',
    'shunt_micro_ohm', 'v_gain_ppm', 'v_offset_uv', 'zero_counts', 'crc_proven', 'crc_enforced',
    'crc_bad', 'reinits'];

  /** Column names of `create table if not exists public.<t> (` ... `\n);` - the form cloudSchemaDrift parses. */
  function createdColumns(table: string): string[] {
    const raw = fs.readFileSync(path.join(MIGRATIONS, FILE), 'utf8').replace(/--[^\n]*/g, '');
    const m = raw.match(new RegExp(`create table if not exists public\\.${table} \\(([\\s\\S]*?)\\n\\);`));
    if (!m) return [];
    return m[1].split('\n').map((l) => l.trim().match(/^([a-z_][a-z0-9_]*)\s+[a-z]/)?.[1])
      .filter((c): c is string => !!c && !/^(primary|foreign|unique|check|constraint)$/.test(c));
  }

  test('the cloud table has exactly the local columns plus owner_id', () => {
    expect(createdColumns('device_calibration').sort()).toEqual(['owner_id', ...LOCAL].sort());
  });

  /**
   * Column names of the local `CREATE TABLE [IF NOT EXISTS] device_calibration (`
   * in schema.ts, or null when schema.ts declares no such table.
   *
   * ⚠️ WHY STRIP `--` FIRST AND PARSE PER LINE: the local DDL carries trailing
   * SQL comments, one of which reads `(Config byte 30 bit7 FIELDS_PRESENT);`.
   * A lazy match to the first `);` stopped inside that comment, and a split on
   * `,` put the column after each commented line into a piece starting `--`,
   * so 7 of 14 identical columns vanished and the test reported a cloud/local
   * drift that did not exist. The body now ends on the statement's own
   * closing line and each line is read as one column.
   */
  function localColumns(schemaSrc: string): string[] | null {
    const src = schemaSrc.replace(/--[^\n]*/g, '');
    // Loose: is there a CREATE TABLE for it at all? Strict: can we read it?
    if (!/create\s+table\s+(if\s+not\s+exists\s+)?device_calibration\b/i.test(src)) return null;
    const m = src.match(/create\s+table\s+(?:if\s+not\s+exists\s+)?device_calibration\s*\(([\s\S]*?)\n\s*\)\s*;/i);
    // A table that exists but cannot be parsed is a failure, never a skip -
    // otherwise a parse miss passes silently.
    if (!m) throw new Error('schema.ts creates device_calibration but its body could not be parsed');
    return m[1].split('\n').map((l) => l.trim().match(/^([a-z_][a-z0-9_]*)\s+[a-z]/i)?.[1])
      .filter((c): c is string => !!c && !/^(primary|foreign|unique|check|constraint)$/i.test(c));
  }

  test('if the local table exists, its columns are the same set', () => {
    // Runs against schema.ts once the local half lands (app-db-repo lane);
    // until then the list above (copied from shared_contracts) is the reference.
    const local = localColumns(fs.readFileSync(path.join(ROOT, 'src/db/schema.ts'), 'utf8'));
    if (local === null) return;
    expect(local.sort()).toEqual([...LOCAL].sort());
  });

  // The parser above is only as good as these: pinned against the local DDL
  // exactly as app-db-repo wrote it, comments and all, so the guard cannot
  // be green on this branch and red (or vacuous) after the merge.
  describe('local-table parser', () => {
    const LOCAL_DDL = `
  CREATE TABLE IF NOT EXISTS device_calibration (
    device_id        TEXT NOT NULL,
    read_at          INTEGER NOT NULL,   -- when the PHONE read the Config frame
    calibrated_at    INTEGER,            -- epoch of the last bench calibration; 0 = never
    volts_calibrated INTEGER,
    zeroed           INTEGER,
    zero_temp_c      REAL,
    shunt_micro_ohm  INTEGER,
    v_gain_ppm       INTEGER,
    v_offset_uv      INTEGER,
    -- 0.28+ only (Config byte 30 bit7 FIELDS_PRESENT); NULL from older boards.
    zero_counts      INTEGER,
    crc_proven       INTEGER,
    crc_enforced     INTEGER,
    crc_bad          INTEGER,
    reinits          INTEGER,
    PRIMARY KEY (device_id, read_at)
  );
  \`,`;

    test('reads all 14 columns through trailing and whole-line comments', () => {
      expect(localColumns(LOCAL_DDL)!.sort()).toEqual([...LOCAL].sort());
    });

    test('accepts the bare CREATE TABLE form shared_contracts writes', () => {
      expect(localColumns(LOCAL_DDL.replace('IF NOT EXISTS ', ''))!.sort()).toEqual([...LOCAL].sort());
    });

    test('a column missing on the local side is seen as missing', () => {
      const cols = localColumns(LOCAL_DDL.replace(/\n\s*crc_bad\s+INTEGER,/, ''))!;
      expect(cols).not.toContain('crc_bad');
      expect(cols.sort()).not.toEqual([...LOCAL].sort());
    });

    test('no table is null; a table it cannot read throws rather than skipping', () => {
      expect(localColumns('CREATE TABLE IF NOT EXISTS devices (\n  device_id TEXT\n);')).toBeNull();
      expect(() => localColumns('CREATE TABLE device_calibration (device_id TEXT);')).toThrow(/could not be parsed/);
    });
  });

  test('owner-scoped: RLS on, one policy for authenticated on owner_id = auth.uid()', () => {
    const s = sql();
    expect(s).toContain('primary key (owner_id, device_id, read_at)');
    expect(s).toContain('alter table public.device_calibration enable row level security;');
    expect(s).toMatch(/create policy device_calibration_own on public\.device_calibration for all to authenticated using \(owner_id = auth\.uid\(\)\) with check \(owner_id = auth\.uid\(\)\);/);
  });

  test('devices gains js_build integer', () => {
    expect(addedColumns(sql())['devices.js_build']).toBe('integer');
  });
});

// ---------------------------------------------------------------------------
// appB:DB-SIM (cloud half) - real-measurement views that cannot bypass RLS
// ---------------------------------------------------------------------------
describe('20261001180000_real_measurement_views.sql', () => {
  const sql = () => sqlOf('20261001180000_real_measurement_views.sql');

  test.each([
    ['crank_events_real', 'crank_events'],
    ['samples_real', 'samples'],
  ])('%s is %s minus every row from a transport=sim device, as the invoker', (view, table) => {
    const s = sql();
    const m = s.match(new RegExp(`create or replace view public\\.${view} with \\(security_invoker = true\\) as (.*?);`));
    expect(m).not.toBeNull();
    const body = m![1];
    expect(body).toContain(`from public.${table} `);
    // The devices key is (owner_id, device_id): joining on device_id alone
    // would let another owner's sim board with the same id hide a real row.
    expect(body).toMatch(/join public\.devices d on d\.owner_id = [a-z]+\.owner_id and d\.device_id = [a-z]+\.device_id/);
    expect(body).toContain("where d.transport <> 'sim'");
    expect(s).toMatch(new RegExp(`comment on view public\\.${view} is '`));
  });

  test('anon gets nothing on either view', () => {
    expect(sql()).toMatch(/revoke all on public\.crank_events_real, public\.samples_real from anon/);
  });

  test('EVERY view in the schema is security_invoker, not just these two', () => {
    // ⚠️ A VIEW RUNS AS ITS OWNER BY DEFAULT, and the owner is postgres, which
    // bypasses RLS: a plain `create view` over crank_events would hand every
    // signed-in account every owner's cranks. Checked across all migrations so
    // the next view cannot forget it either.
    const all = fs.readdirSync(MIGRATIONS).filter((f: string) => f.endsWith('.sql')).sort().map(sqlOf).join(' ');
    const views = [...all.matchAll(/create (?:or replace )?view (public\.[a-z_]+)( with \(security_invoker = true\))?/g)];
    expect(views.length).toBeGreaterThanOrEqual(3);
    expect(views.filter((v) => !v[2]).map((v) => v[1])).toEqual([]);
  });
});
