import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The mapper is now a value (cross:X-11 item 4), so the push-side pins below
// run it as well as reading it. sync.ts reaches for the repository, the
// Supabase client and the store at import; none is touched here.
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));
jest.mock('../src/lib/supabase', () => ({
  supabase: () => null, isCloudConfigured: () => false, ensureSession: async () => null, signOutCloud: async () => {},
}));
jest.mock('../src/state/store', () => ({ useApp: { getState: () => ({ transport: null, activeDeviceId: null }) } }));
import { rollupRow } from '../src/lib/sync';

const read = (...p: string[]) => readFileSync(join(__dirname, '..', ...p), 'utf8');
const dbIndex = read('src', 'db', 'index.ts');
const sync    = read('src', 'lib', 'sync.ts');
const schema  = read('src', 'db', 'schema.ts');
const cloud   = read('supabase', 'migrations', '20260820120000_init.sql');

/**
 * ⚠️ A COLUMN THE MIRROR REQUIRES AND THE READ DOES NOT SELECT IS A SILENT,
 * TOTAL PUSH FAILURE. listRollups selected seven of ten columns; `n` is
 * `not null` on both sides, so the push sent undefined -> null and Postgres
 * refused EVERY rollup. It surfaced only as "2 item(s) did not sync" in
 * Settings, and the long-range chart had no cloud copy at all.
 */
describe('sample_rollups survives the round trip', () => {
  it('is NOT NULL on n in both databases, which is what makes this load-bearing', () => {
    expect(schema).toMatch(/n\s+INTEGER NOT NULL/);
    expect(cloud).toMatch(/n\s+int not null/);
  });

  it('listRollups selects every column the push sends', () => {
    // ⚠️ SLICE THE FUNCTION FIRST. A file-wide /SELECT ... FROM sample_rollups/
    // is greedy and matched from the FIRST select in db/index.ts - hundreds of
    // lines away, in listVehicles - so the assertion was about the wrong query
    // entirely. It failed loudly here; the dangerous version of that mistake
    // passes.
    const fn = dbIndex.slice(dbIndex.indexOf('export async function listRollups'));
    const body = fn.slice(0, fn.indexOf('\n}'));
    const sel = body.match(/SELECT ([\s\S]*?)\s*FROM sample_rollups/);
    expect(sel).not.toBeNull();
    const cols = sel![1].replace(/\s+/g, '').split(',');
    for (const c of ['hour_s', 'v_min', 'v_max', 'v_avg', 'a_min', 'a_max', 'a_avg', 'temp_avg', 'soc_avg', 'n']) {
      expect(cols).toContain(c);
    }
  });

  it('the push sends the real n, never null and never a fabricated constant', () => {
    const push = sync.slice(sync.indexOf("upsertChunked('sample_rollups'"), sync.indexOf("upsertChunked('sample_rollups'") + 1400);
    expect(push).toMatch(/\bn:\s*r\.n\b/);
    expect(push).not.toMatch(/\bn:\s*(null|1|0)\b/);
    expect(push).not.toMatch(/\bn:\s*\(r as any\)/);
  });

  it('the push does not hardcode the current envelope to null', () => {
    const push = sync.slice(sync.indexOf("upsertChunked('sample_rollups'"), sync.indexOf("upsertChunked('sample_rollups'") + 1400);
    expect(push).toMatch(/a_min:\s*r\.a_min/);
    expect(push).toMatch(/a_max:\s*r\.a_max/);
  });

  it('rollupRow, run: the real n and the real envelope, every column named', () => {
    // The two source-text pins above read the mapper; this runs it. A mapper
    // that swapped a_min and a_max, or defaulted n, passes a grep and fails here.
    expect(rollupRow({ hour_s: 1_790_000_400, v_min: 12.1, v_max: 14.3, v_avg: 12.9, a_min: -300.5, a_max: 45.5,
      a_avg: -1.25, temp_avg: 20.5, soc_avg: 88.75, n: 57 }, '441d644f733a', 'owner-1')).toEqual({
      owner_id: 'owner-1', device_id: '441d644f733a', hour_s: 1_790_000_400,
      v_min: 12.1, v_max: 14.3, v_avg: 12.9, a_min: -300.5, a_max: 45.5, a_avg: -1.25,
      temp_avg: 20.5, soc_avg: 88.75, n: 57,
    });
  });

  it('the pull carries n and the envelope back, so a restore is not lossy', () => {
    const pull = sync.slice(sync.indexOf('DB.insertRollups'), sync.indexOf('DB.insertRollups') + 600);
    expect(pull).toMatch(/\bn:\s*r\.n\b/);
    expect(pull).toMatch(/a_min:\s*r\.a_min/);
    expect(pull).toMatch(/a_max:\s*r\.a_max/);
  });
});
