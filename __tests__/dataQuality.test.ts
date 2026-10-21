/// <reference types="node" />
/**
 * The data-quality store (plan 2026-10-20 section 4.2, package B1.3): the one
 * policy table, the queries every algorithm will use, the known faults, and
 * the repository that keeps annotations without ever deleting one.
 *
 * Pure tests first, then the repository over the real migrations
 * (test-utils/expoSqliteShim). Nothing here is an accuracy claim; the
 * real-data detector checks are in dqDetectors.test.ts.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import fs from 'fs';
import path from 'path';
import {
  DQ_POLICY, DQ_KINDS, DQ_PURPOSES, KNOWN_ANNOTATIONS, KNOWN_ANNOTATIONS_VERSION,
  DQ_SPIKE_C, DQ_NEIGHBOUR_GAP_S, DQ_RAIL_FRACTION, DQ_CRANK_V, DQ_BOOT_BURST_S, DQ_ABSENT_S,
  annotationId, boardEpoch, boundaries, coveringAnnotations, currentFullScaleA, dqFlagsFor,
  excludedAt, excludedOverlap, knownAnnotationRow, trueEpoch,
  type DqAnnotation, type DqKind,
} from '../src/domain/dataQuality';

type Repo = typeof import('../src/db');
type Dq = typeof import('../src/lib/dq');

function fresh(): { DB: Repo; dq: Dq } {
  let DB!: Repo; let dq!: Dq;
  jest.isolateModules(() => { DB = require('../src/db'); dq = require('../src/lib/dq'); });
  return { DB, dq };
}

const DEV = '441d644f733a';
const OTHER = '441d644f7402';
const T = 1_792_300_000;

function ann(kind: DqKind, from: number, to: number | null, over: Partial<DqAnnotation> = {}): DqAnnotation {
  const device_id = over.device_id ?? DEV;
  return {
    id: annotationId(device_id, kind, from), device_id, kind, from_s: from, to_s: to,
    source: 'detector', detector: 'test', detector_version: 1, params: null, note: null,
    retracted_at: null, created_at: T, updated_at: T, ...over,
  };
}

describe('DQ_POLICY (plan 4.2, snapshot)', () => {
  test('is exactly the plan table', () => {
    const snap = Object.fromEntries(DQ_KINDS.map((k) => [k, [DQ_POLICY[k].bit, DQ_POLICY[k].shape, [...DQ_POLICY[k].purposes].sort()]]));
    expect(snap).toEqual({
      TEMP_FROZEN: [1, 'interval', ['temperature']],
      TEMP_INVALID: [2, 'interval', ['temperature']],
      RAIL: [4, 'interval', ['charge', 'crank_r', 'current']],
      CLOCK_SHIFTED: [8, 'interval', ['time']],
      BOOT_BURST: [16, 'interval', ['charge', 'crank_r', 'current', 'ocv', 'temperature']],
      INTERLEAVED: [32, 'interval', ['charge', 'current', 'ocv', 'temperature', 'time']],
      BENCH: [64, 'interval', [...DQ_PURPOSES].sort()],
      MULTISTREAM_WINDOW: [128, 'interval', ['charge', 'ocv']],
      GROUND_TEST: [256, 'interval', ['charge', 'crank_r', 'current', 'trend_boundary']],
      INSTALL_CHANGE: [512, 'interval', ['charge', 'crank_r', 'current', 'trend_boundary']],
      TEMP_STUCK_REPORTED: [1024, 'interval', ['temperature']],
      TEMP_ABSENT: [2048, 'interval', ['temperature']],
      EARLY_FW_ERA: [4096, 'interval', ['trend_boundary']],
      CLOCK_UNRELIABLE: [8192, 'interval', ['charge', 'ocv', 'time']],
      CALIBRATION_CHANGE: [null, 'point', ['trend_boundary']],
      CAPTURE_CHANGE: [null, 'point', ['trend_boundary']],
    });
  });

  test('every kind has a policy with at least one purpose; bits are distinct powers of two', () => {
    expect(DQ_KINDS).toHaveLength(16);
    const bits = DQ_KINDS.map((k) => DQ_POLICY[k].bit).filter((b): b is number => b != null);
    expect(new Set(bits).size).toBe(bits.length);
    for (const b of bits) expect(b & (b - 1)).toBe(0);
    for (const k of DQ_KINDS) expect(DQ_POLICY[k].purposes.length).toBeGreaterThan(0);
    // The two point kinds only mark boundaries.
    for (const k of DQ_KINDS.filter((x) => DQ_POLICY[x].shape === 'point')) {
      expect([DQ_POLICY[k].bit, DQ_POLICY[k].purposes]).toEqual([null, ['trend_boundary']]);
    }
  });

  test('GROUND_TEST excludes crank_r (D40: the reference can move 85 mV at 850 A through 100 uOhm)', () => {
    expect(DQ_POLICY.GROUND_TEST.purposes).toContain('crank_r');
  });

  test('the thresholds are the plan B1.3 numbers', () => {
    expect([DQ_SPIKE_C, DQ_NEIGHBOUR_GAP_S, DQ_RAIL_FRACTION, DQ_CRANK_V, DQ_BOOT_BURST_S, DQ_ABSENT_S])
      .toEqual([5.0, 130, 0.95, 10.5, 360, 1800]);
    // 1.2 V / 10 / R: 1,200 A at the as-built 100 uOhm, and it scales with the shunt.
    expect(currentFullScaleA(100)).toBeCloseTo(1200, 6);
    expect(currentFullScaleA(200)).toBeCloseTo(600, 6);
    expect(currentFullScaleA(null)).toBeCloseTo(1200, 6);
    expect(currentFullScaleA(0)).toBeCloseTo(1200, 6);
  });
});

describe('the queries', () => {
  const anns = [
    ann('TEMP_FROZEN', 100, null),
    ann('RAIL', 50, 50),
    ann('GROUND_TEST', 200, 300),
    ann('BOOT_BURST', 400, 760, { retracted_at: T }),
    ann('CLOCK_SHIFTED', 1000, 2000, { params: { offset_s: 261 } }),
    ann('CALIBRATION_CHANGE', 5000, 5000),
    ann('BENCH', 10, 20, { device_id: OTHER }),
  ];

  test('excludedAt follows the policy, inclusive at both ends; open runs for ever', () => {
    expect(excludedAt(anns, DEV, 99, 'temperature')).toBe(false);
    expect(excludedAt(anns, DEV, 100, 'temperature')).toBe(true);
    expect(excludedAt(anns, DEV, 9e9, 'temperature')).toBe(true);
    expect(excludedAt(anns, DEV, 150, 'current')).toBe(false);
    expect(excludedAt(anns, DEV, 50, 'current')).toBe(true);
    expect(excludedAt(anns, DEV, 50, 'temperature')).toBe(false);
    expect(excludedAt(anns, DEV, 300, 'crank_r')).toBe(true);
    expect(excludedAt(anns, DEV, 301, 'crank_r')).toBe(false);
  });

  test('trend_boundary never excludes; retracted and other-device annotations do nothing', () => {
    expect(excludedAt(anns, DEV, 250, 'trend_boundary')).toBe(false);
    expect(excludedAt(anns, DEV, 500, 'ocv')).toBe(false);          // retracted burst
    expect(excludedAt(anns, DEV, 15, 'voltage_abs')).toBe(false);   // OTHER's bench
    expect(excludedAt(anns, OTHER, 15, 'voltage_abs')).toBe(true);
    expect(excludedAt(anns, DEV, 5000, 'current')).toBe(false);     // a point boundary
  });

  test('excludedOverlap and coveringAnnotations see any overlap, in either argument order', () => {
    expect(excludedOverlap(anns, DEV, 0, 49, 'current')).toBe(false);
    expect(excludedOverlap(anns, DEV, 0, 50, 'current')).toBe(true);
    expect(excludedOverlap(anns, DEV, 260, 190, 'charge')).toBe(true);
    expect(coveringAnnotations(anns, DEV, 0, 10_000, 'current').map((a) => a.kind)).toEqual(['RAIL', 'GROUND_TEST']);
    expect(coveringAnnotations(anns, DEV, NaN, 10, 'current')).toEqual([]);
  });

  test('dqFlagsFor ORs the 4.2 bits of every live annotation covering the row', () => {
    expect(dqFlagsFor(anns, DEV, 250)).toBe(1 | 256);
    expect(dqFlagsFor(anns, DEV, 50)).toBe(4);
    expect(dqFlagsFor(anns, DEV, 500)).toBe(1);                     // retracted burst contributes nothing
    expect(dqFlagsFor(anns, DEV, 1500)).toBe(1 | 8);
    expect(dqFlagsFor(anns, DEV, 5000)).toBe(1);                    // point kinds have no bit
    expect(dqFlagsFor(anns, DEV, NaN)).toBe(0);
  });

  test('trueEpoch re-times a CLOCK_SHIFTED row and boardEpoch inverts it', () => {
    expect(trueEpoch(anns, DEV, 999)).toBe(999);
    expect(trueEpoch(anns, DEV, 1000)).toBe(1261);
    expect(trueEpoch(anns, DEV, 2000)).toBe(2261);
    expect(trueEpoch(anns, DEV, 2001)).toBe(2001);
    for (const b of [1000, 1500, 2000]) expect(boardEpoch(anns, DEV, trueEpoch(anns, DEV, b))).toBe(b);
    expect(boardEpoch(anns, DEV, 900)).toBe(900);
    // A shift without an offset is not a shift.
    expect(trueEpoch([ann('CLOCK_SHIFTED', 0, 10)], DEV, 5)).toBe(5);
  });

  test('the 10-18 boot: the phone saw 02:56:44Z, the board stored it at 02:52:23Z', () => {
    const seeded = KNOWN_ANNOTATIONS.filter((k) => k.device_id === DEV).map((k) => knownAnnotationRow(k, T));
    expect(boardEpoch(seeded, DEV, 1792292204)).toBe(1792291943);
    expect(trueEpoch(seeded, DEV, 1792291943)).toBe(1792292204);
  });

  test('boundaries: segment starts at interval edges (end + 1) and points, trend kinds only', () => {
    const b = boundaries([
      ...anns,
      ann('INSTALL_CHANGE', 7000, null),
      ann('EARLY_FW_ERA', 0, 99),
      ann('TEMP_INVALID', 3000, 3100),
    ], DEV);
    expect(b).toEqual([100, 200, 301, 5000, 7000]);
  });
});

describe('KNOWN_ANNOTATIONS (faults.json, README, D20)', () => {
  const rows = KNOWN_ANNOTATIONS.map((k) => knownAnnotationRow(k, T));

  test('every entry is a valid, uniquely-identified, source=analysis row', () => {
    expect(KNOWN_ANNOTATIONS_VERSION).toBeGreaterThanOrEqual(1);
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
    for (const r of rows) {
      expect(DQ_KINDS).toContain(r.kind);
      expect(r.source).toBe('analysis');
      expect(Number.isInteger(r.from_s)).toBe(true);
      if (r.to_s != null) expect(r.to_s).toBeGreaterThanOrEqual(r.from_s);
      expect(r.note).toBeTruthy();
      expect([DEV, OTHER]).toContain(r.device_id);
    }
  });

  test('the provisional ground test is [2026-10-18T02:50Z, 2026-10-20T05:00Z) on 733a (D20)', () => {
    const g = rows.filter((r) => r.kind === 'GROUND_TEST');
    expect(g.map((r) => [r.device_id, r.from_s, r.to_s])).toEqual([[DEV, Date.UTC(2026, 9, 18, 2, 50) / 1000, Date.UTC(2026, 9, 20, 5, 0) / 1000 - 1]]);
    expect(g[0].note).toMatch(/PROVISIONAL/);
  });

  test('733a: the freeze is open from board 11:08:16Z, the shift is +261 s, the rails and the burst are where faults.json puts them', () => {
    const by = (k: DqKind) => rows.filter((r) => r.device_id === DEV && r.kind === k);
    expect(by('TEMP_FROZEN').map((r) => [r.from_s, r.to_s])).toEqual([[1792321696, null]]);
    expect(by('CLOCK_SHIFTED').map((r) => [r.from_s, r.to_s, r.params])).toEqual([[1792291943, 1792340574, { offset_s: 261 }]]);
    expect(by('RAIL').map((r) => r.from_s)).toEqual([1792291943, 1792291962]);
    expect(by('BOOT_BURST').map((r) => [r.from_s, r.to_s])).toEqual([[1792291943, 1792292280]]);
    // The 10-18 two-stream overlap, so trueEpoch's shift is never trusted there.
    expect(excludedAt(rows, DEV, 1792291976, 'time')).toBe(true);
    // README: 227 interleaved rows in the 733a clusters.
    expect(by('INTERLEAVED').reduce((n, r) => n + Number(r.params?.rows ?? 0), 0)).toBe(227);
  });

  test('7402: every car-period row has an unreliable clock; the bench runs count 2,812 rows', () => {
    const by = (k: DqKind) => rows.filter((r) => r.device_id === OTHER && r.kind === k);
    expect(by('CLOCK_UNRELIABLE').map((r) => [r.from_s, r.to_s])).toEqual([[1790379792, 1790606962]]);
    expect(by('BENCH').reduce((n, r) => n + Number(r.params?.rows ?? 0), 0)).toBe(2812);
    expect(by('INTERLEAVED').reduce((n, r) => n + Number(r.params?.rows ?? 0), 0)).toBe(2062);
    expect(by('TEMP_FROZEN')).toEqual([]);
  });
});

describe('nothing in src/ deletes an annotation', () => {
  const ROOT = path.join(__dirname, '..');
  function files(dir: string): string[] {
    const out: string[] = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) out.push(...files(p));
      else if (/\.(ts|tsx)$/.test(e.name)) out.push(p);
    }
    return out;
  }
  const SRC = files(path.join(ROOT, 'src')).map((f) => [path.relative(ROOT, f), fs.readFileSync(f, 'utf8')] as const);

  test('the scan found the source', () => {
    expect(SRC.length).toBeGreaterThan(30);
    expect(SRC.some(([f]) => f.endsWith(path.join('db', 'index.ts')))).toBe(true);
  });

  /** The exported function a source offset sits in. */
  const fnAt = (src: string, at: number) => {
    const all = [...src.slice(0, at).matchAll(/export async function (\w+)/g)];
    return all.length ? all[all.length - 1][1] : '?';
  };

  test('the only DELETE naming data_annotations or temp_references is resetAll\'s whole-cache wipe', () => {
    const hits: string[] = [];
    for (const [f, src] of SRC) {
      for (const m of src.matchAll(/DELETE\s+FROM\s+(data_annotations|temp_references)\b/gi)) {
        hits.push(`${f}:${fnAt(src, m.index!)}:${m[1]}`);
      }
    }
    expect(hits.sort()).toEqual([
      `${path.join('src', 'db', 'index.ts')}:resetAll:data_annotations`,
      `${path.join('src', 'db', 'index.ts')}:resetAll:temp_references`,
    ]);
  });

  test('a generic `DELETE FROM ${t}` reaches them only in removeDemoData, keyed to the simulator', () => {
    const hits: string[] = [];
    for (const [f, src] of SRC) {
      for (const m of src.matchAll(/DELETE\s+FROM\s+\$\{/g)) {
        const before = src.slice(Math.max(0, m.index! - 800), m.index);
        if (/data_annotations|temp_references/.test(before)) hits.push(`${f}:${fnAt(src, m.index!)}`);
      }
    }
    expect(hits).toEqual([`${path.join('src', 'db', 'index.ts')}:removeDemoData`]);
    const src = SRC.find(([f]) => f.endsWith(path.join('db', 'index.ts')))![1];
    const body = src.slice(src.indexOf('export async function removeDemoData'), src.indexOf('export async function resetAll'));
    expect(body).toMatch(/SELECT device_id, vehicle_id FROM devices WHERE transport = 'sim'/);
    expect(body).toMatch(/DELETE FROM \$\{t\} WHERE device_id = \?`, \[s\.device_id\]/);
  });
});

describe('the repository (real migrations over node:sqlite)', () => {
  test('upsert is idempotent by id, never rewrites another source, and never un-retracts', async () => {
    const { DB } = fresh();
    const a = ann('TEMP_ABSENT', T, null);
    expect(await DB.upsertAnnotation(a)).toBe(true);
    expect(await DB.upsertAnnotation(a)).toBe(false);                       // unchanged: not rewritten
    expect(await DB.upsertAnnotation({ ...a, to_s: T + 4000, updated_at: T + 1 })).toBe(true);
    expect((await DB.listAnnotations(DEV))[0]).toMatchObject({ to_s: T + 4000, updated_at: T + 1 });

    expect(await DB.retractAnnotation(a.id, T + 2)).toBe(true);
    expect(await DB.retractAnnotation(a.id, T + 3)).toBe(false);           // the first retraction is kept
    expect(await DB.upsertAnnotation({ ...a, to_s: T + 9000, updated_at: T + 5 })).toBe(true);
    const all = await DB.listAnnotations(DEV, { includeRetracted: true });
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ retracted_at: T + 2, to_s: T + 9000 });
    expect(await DB.listAnnotations(DEV)).toEqual([]);

    const owner = ann('INSTALL_CHANGE', T, T + 10, { source: 'owner', note: 'moved the ground' });
    await DB.upsertAnnotation(owner);
    expect(await DB.upsertAnnotation({ ...owner, source: 'detector', to_s: T + 99, updated_at: T + 9 })).toBe(false);
    expect((await DB.listAnnotations(DEV)).find((x) => x.id === owner.id)).toMatchObject({ source: 'owner', to_s: T + 10 });
  });

  test('a bad row is refused at the door, not stored', async () => {
    const { DB } = fresh();
    await expect(DB.upsertAnnotation({ ...ann('RAIL', T, T), id: 'x' })).rejects.toThrow(/id must be/);
    await expect(DB.upsertAnnotation({ ...ann('RAIL', T, T), kind: 'NOPE' as DqKind, id: `${DEV}:NOPE:${T}` })).rejects.toThrow(/unknown annotation kind/);
    await expect(DB.upsertAnnotation(ann('RAIL', T, T - 1))).rejects.toThrow(/to_s/);
    await expect(DB.upsertAnnotation(ann('RAIL', T, T, { source: 'robot' as any }))).rejects.toThrow(/source/);
    expect(await DB.listAnnotations(DEV, { includeRetracted: true })).toEqual([]);
  });

  test('listAnnotations windows by overlap, an open annotation overlapping everything after it', async () => {
    const { DB } = fresh();
    await DB.upsertAnnotation(ann('RAIL', 100, 100));
    await DB.upsertAnnotation(ann('TEMP_FROZEN', 200, null));
    await DB.upsertAnnotation(ann('GROUND_TEST', 300, 400));
    await DB.upsertAnnotation(ann('RAIL', 100, 100, { device_id: OTHER }));
    const ids = async (o: object) => (await DB.listAnnotations(DEV, o)).map((a) => a.kind);
    expect(await ids({})).toEqual(['RAIL', 'TEMP_FROZEN', 'GROUND_TEST']);
    expect(await ids({ fromS: 150, toS: 250 })).toEqual(['TEMP_FROZEN']);
    expect(await ids({ fromS: 5000 })).toEqual(['TEMP_FROZEN']);
    expect(await ids({ toS: 100 })).toEqual(['RAIL']);
    // params round-trip as an object.
    await DB.upsertAnnotation(ann('CLOCK_SHIFTED', 10, 20, { params: { offset_s: 261 } }));
    expect((await DB.listAnnotations(DEV, { toS: 20 }))[0].params).toEqual({ offset_s: 261 });
  });

  test('seedKnownAnnotations writes every known fault once, and leaves a retracted one retracted', async () => {
    const { DB, dq } = fresh();
    expect(await dq.seedKnownAnnotations(T)).toBe(KNOWN_ANNOTATIONS.length);
    expect(await dq.seedKnownAnnotations(T)).toBe(0);
    const g = (await DB.listAnnotations(DEV)).find((a) => a.kind === 'GROUND_TEST')!;
    await DB.retractAnnotation(g.id, T + 1);
    // A version bump re-runs the seed: still insert-if-absent.
    await DB.setSyncWatermark(dq.DQ_SEED_SCOPE, '', 0);
    expect(await dq.seedKnownAnnotations(T + 2)).toBe(0);
    const again = (await DB.listAnnotations(DEV, { includeRetracted: true })).find((a) => a.id === g.id)!;
    expect(again.retracted_at).toBe(T + 1);
    const n = (await DB.listAnnotations(DEV, { includeRetracted: true })).length
      + (await DB.listAnnotations(OTHER, { includeRetracted: true })).length;
    expect(n).toBe(KNOWN_ANNOTATIONS.length);
  });

  test('a pulled row: last write wins within one source, and a retraction from anywhere sticks', async () => {
    const { DB } = fresh();
    const a = ann('TEMP_ABSENT', T, null);
    await DB.upsertAnnotation(a);
    // Older copy from the mirror: ignored.
    await DB.insertPulledAnnotations([{ ...a, to_s: T + 1, updated_at: T - 5 }]);
    expect((await DB.listAnnotations(DEV))[0].to_s).toBeNull();
    // Newer copy: taken.
    await DB.insertPulledAnnotations([{ ...a, to_s: T + 50, updated_at: T + 5, params: { n: 1 } }]);
    expect((await DB.listAnnotations(DEV))[0]).toMatchObject({ to_s: T + 50, params: { n: 1 } });
    // An OLDER copy that carries a retraction: the retraction still applies.
    await DB.insertPulledAnnotations([{ ...a, updated_at: T - 100, retracted_at: T + 7 }]);
    const r = (await DB.listAnnotations(DEV, { includeRetracted: true }))[0];
    expect(r).toMatchObject({ retracted_at: T + 7, to_s: T + 50 });
    // A newer copy without it cannot un-retract.
    await DB.insertPulledAnnotations([{ ...a, updated_at: T + 500, retracted_at: null }]);
    expect((await DB.listAnnotations(DEV, { includeRetracted: true }))[0].retracted_at).toBe(T + 7);
    // A foreign-source copy under the same id changes nothing; malformed rows are skipped.
    await DB.insertPulledAnnotations([{ ...a, source: 'owner', to_s: T + 1, updated_at: T + 900 },
      { ...a, id: 'not-the-id' }, { ...a, kind: 'RAIL' }]);
    expect((await DB.listAnnotations(DEV, { includeRetracted: true }))).toHaveLength(1);
    expect((await DB.listAnnotations(DEV, { includeRetracted: true }))[0].source).toBe('detector');
  });

  test('annotationsForSync pages by updated_at, oldest change first', async () => {
    const { DB } = fresh();
    await DB.upsertAnnotation(ann('RAIL', 1, 1, { updated_at: T + 2 }));
    await DB.upsertAnnotation(ann('RAIL', 2, 2, { updated_at: T + 1 }));
    expect((await DB.annotationsForSync(DEV, 0)).map((a) => a.from_s)).toEqual([2, 1]);
    expect((await DB.annotationsForSync(DEV, T + 1)).map((a) => a.from_s)).toEqual([1]);
  });

  test('temp references: corrected in place, listed oldest first, pulled without overwriting', async () => {
    const { DB } = fresh();
    await DB.insertTempReference({ device_id: DEV, epoch_s: T, case_c: 18.5, method: 'ir', note: null });
    await DB.insertTempReference({ device_id: DEV, epoch_s: T, case_c: 19.0, method: 'ir', note: 'retaken' });
    await DB.insertTempReference({ device_id: DEV, epoch_s: T - 10, case_c: 17, method: null, note: null });
    expect((await DB.listTempReferences(DEV)).map((r) => [r.epoch_s, r.case_c])).toEqual([[T - 10, 17], [T, 19]]);
    expect(await DB.insertPulledTempReferences([{ device_id: DEV, epoch_s: T, case_c: 99 },
      { device_id: DEV, epoch_s: T + 5, case_c: 20, method: 'probe' }])).toBe(1);
    expect((await DB.listTempReferences(DEV)).map((r) => r.case_c)).toEqual([17, 19, 20]);
    await expect(DB.insertTempReference({ device_id: DEV, epoch_s: T, case_c: NaN, method: null, note: null })).rejects.toThrow();
  });
});
