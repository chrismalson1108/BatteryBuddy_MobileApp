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
  GROUND_TEST_733A, TEMP_FROZEN_733A_SEED, KNOWN_ANNOTATION_IDS, KNOWN_ANNOTATION_WINDOWS,
  KNOWN_CONTINUATIONS, KNOWN_CONTINUATION_IDS, CONTINUATION_DETECTOR_VERSION,
  annotationId, annotationProblem, boardEpoch, boundaries, coveringAnnotations, currentFullScaleA, dqFlagsFor,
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

  test('733a: the freeze runs from board 11:08:16Z to the last row read, the shift is +261 s, the rails and the burst are where faults.json puts them', () => {
    const by = (k: DqKind) => rows.filter((r) => r.device_id === DEV && r.kind === k);
    // Closed at the last frozen row read (10-20 20:28:42Z, fresh read; faults.json's
    // run ends at 18:23:51Z, inside it) so the detector can continue it (review finding 2).
    expect(by('TEMP_FROZEN').map((r) => [r.from_s, r.to_s])).toEqual([[1792321696, 1792528122]]);
    expect(1792528122).toBeGreaterThanOrEqual(Date.UTC(2026, 9, 20, 18, 23, 51) / 1000);
    expect(by('CLOCK_SHIFTED').map((r) => [r.from_s, r.to_s, r.params])).toEqual([[1792291943, 1792340574, { offset_s: 261 }]]);
    expect(by('RAIL').map((r) => r.from_s)).toEqual([1792291943, 1792291962]);
    expect(by('BOOT_BURST').map((r) => [r.from_s, r.to_s])).toEqual([[1792291943, 1792292280]]);
    // The 10-18 two-stream overlap, so trueEpoch's shift is never trusted there.
    expect(excludedAt(rows, DEV, 1792291976, 'time')).toBe(true);
    // README: 227 interleaved rows in the 733a clusters.
    expect(by('INTERLEAVED').reduce((n, r) => n + Number(r.params?.rows ?? 0), 0)).toBe(227);
  });

  test('the ratchet-pinned windows and ids are the rows actually seeded', () => {
    const one = (k: DqKind) => rows.filter((r) => r.device_id === DEV && r.kind === k);
    expect(one('GROUND_TEST').map((r) => ({ lo: r.from_s, hi: r.to_s }))).toEqual([GROUND_TEST_733A]);
    expect(one('TEMP_FROZEN').map((r) => ({ lo: r.from_s, hi: r.to_s }))).toEqual([TEMP_FROZEN_733A_SEED]);
    expect(KNOWN_ANNOTATION_IDS).toEqual(rows.map((r) => r.id).sort());
    // Every seed's window, by id, as the ratchet pins it one entry per id (review note).
    expect(Object.keys(KNOWN_ANNOTATION_WINDOWS).sort()).toEqual(KNOWN_ANNOTATION_IDS);
    for (const r of rows) expect([r.id, KNOWN_ANNOTATION_WINDOWS[r.id]]).toEqual([r.id, { lo: r.from_s, hi: r.to_s }]);
    // The frozen seed's open continuation starts the second after it (review finding 2).
    expect(KNOWN_CONTINUATIONS.map((c) => [c.device_id, c.kind, c.from_s, c.detector]))
      .toEqual([[DEV, 'TEMP_FROZEN', TEMP_FROZEN_733A_SEED.hi + 1, 'detectFrozen']]);
    expect(KNOWN_CONTINUATION_IDS).toEqual([annotationId(DEV, 'TEMP_FROZEN', TEMP_FROZEN_733A_SEED.hi + 1)]);
    // The seed version rides in detector_version, so a later version corrects only older rows.
    expect(rows.every((r) => r.detector === null && r.detector_version === KNOWN_ANNOTATIONS_VERSION)).toBe(true);
  });

  test('B1.3\'s guards are in the ratchet lock (plan 5.2), each in the direction that loosens it', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const lock = require('./fixtures/guardRatchet.lock.json') as { entries: { id: string; export: string; looserIs: string; addedBy: string }[] };
    const mine = new Map(lock.entries.filter((e) => e.addedBy === 'B1.3').map((e) => [e.export, e.looserIs]));
    expect(Object.fromEntries(['DQ_SPIKE_C', 'DQ_NEIGHBOUR_GAP_S', 'DQ_RAIL_FRACTION', 'DQ_CRANK_V', 'DQ_BOOT_BURST_S',
      'DQ_ABSENT_S', 'RESET_FAULT_CODES', 'GROUND_TEST_733A', 'TEMP_FROZEN_733A_SEED', 'KNOWN_ANNOTATION_IDS',
      'KNOWN_CONTINUATION_IDS', 'FROZEN_LOOKBACK_S', 'DQ_CONTEXT_S', 'BOOT_DRIFT_PPM']
      .map((x) => [x, mine.get(x)]))).toEqual({
      DQ_SPIKE_C: 'higher', DQ_NEIGHBOUR_GAP_S: 'lower', DQ_RAIL_FRACTION: 'higher', DQ_CRANK_V: 'higher',
      DQ_BOOT_BURST_S: 'lower', DQ_ABSENT_S: 'higher', RESET_FAULT_CODES: 'removed', GROUND_TEST_733A: 'narrower',
      TEMP_FROZEN_733A_SEED: 'narrower', KNOWN_ANNOTATION_IDS: 'removed',
      KNOWN_CONTINUATION_IDS: 'removed', FROZEN_LOOKBACK_S: 'lower', DQ_CONTEXT_S: 'lower',
      BOOT_DRIFT_PPM: 'higher',
    });
    for (const k of DQ_KINDS) expect([k, mine.get(`DQ_POLICY.${k}.purposes`)]).toEqual([k, 'removed']);
    // Every seed's window, one entry per id.
    for (const id of KNOWN_ANNOTATION_IDS) expect([id, mine.get(`KNOWN_ANNOTATION_WINDOWS.${id}`)]).toEqual([id, 'narrower']);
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

  test('annotationProblem is the one rule: null for a good row, the reason for a bad one', () => {
    expect(annotationProblem(ann('RAIL', T, T))).toBeNull();
    expect(annotationProblem(ann('RAIL', T, null))).toBeNull();
    expect(annotationProblem({ ...ann('RAIL', T, T), from_s: T + 0.5, id: `${DEV}:RAIL:${T + 0.5}` })).toMatch(/from_s/);
    expect(annotationProblem(ann('RAIL', T, T + 0.5))).toMatch(/to_s/);
    expect(annotationProblem({ ...ann('RAIL', T, T), id: 'x' })).toMatch(/id must be/);
    expect(annotationProblem({ ...ann('RAIL', T, T), kind: 'NOPE' as DqKind })).toMatch(/unknown annotation kind/);
    expect(annotationProblem(ann('RAIL', T, T, { source: 'robot' as any }))).toMatch(/source/);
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
    expect(await dq.seedKnownAnnotations(T)).toBe(KNOWN_ANNOTATIONS.length + KNOWN_CONTINUATIONS.length);
    expect(await dq.seedKnownAnnotations(T)).toBe(0);
    const g = (await DB.listAnnotations(DEV)).find((a) => a.kind === 'GROUND_TEST')!;
    await DB.retractAnnotation(g.id, T + 1);
    // Re-running the SAME version inserts nothing and leaves the retraction (a row this version wrote is not rewritten).
    await DB.setSyncWatermark(dq.DQ_SEED_SCOPE, '', 0);
    expect(await dq.seedKnownAnnotations(T + 2)).toBe(0);
    const again = (await DB.listAnnotations(DEV, { includeRetracted: true })).find((a) => a.id === g.id)!;
    expect(again.retracted_at).toBe(T + 1);
    const n = (await DB.listAnnotations(DEV, { includeRetracted: true })).length
      + (await DB.listAnnotations(OTHER, { includeRetracted: true })).length;
    expect(n).toBe(KNOWN_ANNOTATIONS.length + KNOWN_CONTINUATIONS.length);
  });

  test('the frozen seed\'s continuation: open, detector-owned, inserted once and never rewritten by the seeder (review finding 2)', async () => {
    const { DB, dq } = fresh();
    await dq.seedKnownAnnotations(T);
    const id = KNOWN_CONTINUATION_IDS[0];
    const row = (await DB.listAnnotations(DEV, { includeRetracted: true })).find((a) => a.id === id)!;
    expect(row).toMatchObject({ from_s: TEMP_FROZEN_733A_SEED.hi + 1, to_s: null, source: 'detector',
      detector: 'detectFrozen', detector_version: CONTINUATION_DETECTOR_VERSION, retracted_at: null });
    // Every second from the seed's start to long after its close is excluded from temperature.
    const anns = await DB.listAnnotations(DEV);
    for (const t of [TEMP_FROZEN_733A_SEED.lo, TEMP_FROZEN_733A_SEED.hi, TEMP_FROZEN_733A_SEED.hi + 1,
      TEMP_FROZEN_733A_SEED.hi + 30 * 86_400]) {
      expect([t, excludedAt(anns, DEV, t, 'temperature')]).toEqual([t, true]);
    }
    // Once the detector has closed it, a re-seed (watermark reset) neither re-opens it nor inserts another.
    await DB.upsertAnnotation({ ...row, to_s: row.from_s + 500, detector_version: 1, updated_at: T + 5 });
    await DB.setSyncWatermark(dq.DQ_SEED_SCOPE, '', 0);
    expect(await dq.seedKnownAnnotations(T + 10)).toBe(0);
    const after = (await DB.listAnnotations(DEV, { includeRetracted: true })).filter((a) => a.kind === 'TEMP_FROZEN');
    expect(after.map((a) => [a.from_s, a.to_s, a.source])).toEqual([
      [TEMP_FROZEN_733A_SEED.lo, TEMP_FROZEN_733A_SEED.hi, 'analysis'], [row.from_s, row.from_s + 500, 'detector']]);
  });

  test('a version bump corrects the rows an older version seeded - never a retraction, never another source (review note)', async () => {
    const { DB, dq } = fresh();
    const g = knownAnnotationRow(KNOWN_ANNOTATIONS.find((k) => k.kind === 'GROUND_TEST')!, T);
    const f = knownAnnotationRow(KNOWN_ANNOTATIONS.find((k) => k.kind === 'TEMP_FROZEN')!, T);
    const c = knownAnnotationRow(KNOWN_ANNOTATIONS.find((k) => k.kind === 'CLOCK_SHIFTED')!, T);
    // As an older version (detector_version 0) wrote them: a different end and note.
    await DB.upsertAnnotation({ ...g, to_s: g.to_s! - 100, note: 'old', detector_version: 0, created_at: T - 50, updated_at: T - 50 });
    await DB.upsertAnnotation({ ...f, to_s: null, note: 'old', detector_version: 0, created_at: T - 50, updated_at: T - 50 });
    await DB.retractAnnotation(f.id, T - 40);
    // The same id under the owner's hand: not the seed's to touch.
    await DB.upsertAnnotation({ ...c, source: 'owner', detector_version: null, to_s: c.to_s! + 5, note: 'mine', updated_at: T - 50 });
    expect(await dq.seedKnownAnnotations(T)).toBe(KNOWN_ANNOTATIONS.length - 3 + 2 + KNOWN_CONTINUATIONS.length);
    const by = new Map((await DB.listAnnotations(DEV, { includeRetracted: true })).map((a) => [a.id, a]));
    expect(by.get(g.id)).toMatchObject({ to_s: g.to_s, note: g.note, detector_version: KNOWN_ANNOTATIONS_VERSION, created_at: T - 50, updated_at: T });
    expect(by.get(f.id)).toMatchObject({ to_s: f.to_s, retracted_at: T - 40 });
    expect(by.get(c.id)).toMatchObject({ source: 'owner', to_s: c.to_s! + 5, note: 'mine' });
    // A row this version (or a newer one) wrote is left as it is on a re-run.
    await DB.setSyncWatermark(dq.DQ_SEED_SCOPE, '', 0);
    expect(await dq.seedKnownAnnotations(T + 10)).toBe(0);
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

  test('a pulled analysis row: a lower seed version never replaces a higher one, a higher one always does (review note)', async () => {
    // A fresh install still on the embedded bundle seeds the OLD version after the
    // correction; its later updated_at must not roll every phone back.
    const { DB } = fresh();
    const v2 = ann('GROUND_TEST', T, T + 86_400 * 2, { source: 'analysis', detector: null, detector_version: 2, note: 'v2', updated_at: 2000 });
    await DB.upsertAnnotation(v2);
    await DB.insertPulledAnnotations([{ ...v2, to_s: T + 86_400, detector_version: 1, note: 'v1', updated_at: 3000 }]);
    expect((await DB.listAnnotations(DEV))[0]).toMatchObject({ to_s: T + 86_400 * 2, detector_version: 2, note: 'v2' });
    // A newer version wins even with an older stamp; the same version falls back to last write wins.
    await DB.insertPulledAnnotations([{ ...v2, to_s: T + 86_400 * 3, detector_version: 3, note: 'v3', updated_at: 1000 }]);
    expect((await DB.listAnnotations(DEV))[0]).toMatchObject({ to_s: T + 86_400 * 3, detector_version: 3 });
    await DB.insertPulledAnnotations([{ ...v2, detector_version: 3, note: 'v3 older', updated_at: 999 }]);
    expect((await DB.listAnnotations(DEV))[0].note).toBe('v3');
    await DB.insertPulledAnnotations([{ ...v2, detector_version: 3, note: 'v3 newer', updated_at: 1001 }]);
    expect((await DB.listAnnotations(DEV))[0].note).toBe('v3 newer');
    // Detector rows are not ordered by version: last write wins, as before.
    const d = ann('TEMP_ABSENT', T, null, { detector_version: 5, updated_at: 10 });
    await DB.upsertAnnotation(d);
    await DB.insertPulledAnnotations([{ ...d, to_s: T + 9, detector_version: 4, updated_at: 11 }]);
    expect((await DB.listAnnotations(DEV)).find((a) => a.kind === 'TEMP_ABSENT')!.to_s).toBe(T + 9);
  });

  test('annotationsForSync pages by updated_at, oldest change first', async () => {
    const { DB } = fresh();
    await DB.upsertAnnotation(ann('RAIL', 1, 1, { updated_at: T + 2 }));
    await DB.upsertAnnotation(ann('RAIL', 2, 2, { updated_at: T + 1 }));
    expect((await DB.annotationsForSync(DEV, 0)).map((a) => a.from_s)).toEqual([2, 1]);
    expect((await DB.annotationsForSync(DEV, T + 1)).map((a) => a.from_s)).toEqual([1]);
  });

  test('annotationsForSync pages through rows that share one updated_at second (review note)', async () => {
    const { DB } = fresh();
    for (let i = 1; i <= 7; i++) await DB.upsertAnnotation(ann('RAIL', i, i, { updated_at: T }));
    const seen: number[] = [];
    let after: { updated_at: number; id: string } | null = null;
    for (;;) {
      const page: DqAnnotation[] = await DB.annotationsForSync(DEV, T - 1, 3, after);
      seen.push(...page.map((a) => a.from_s));
      if (page.length < 3) break;
      after = { updated_at: page[2].updated_at, id: page[2].id };
    }
    expect(seen.sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7]);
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

  test('temp references: a correction carries a newer stamp, and last write wins on a pull (review note)', async () => {
    const { DB } = fresh();
    await DB.insertTempReference({ device_id: DEV, epoch_s: T, case_c: 18.5, method: 'ir', note: null }, T + 10);
    // Corrected in the same second: the stamp still moves forward.
    await DB.insertTempReference({ device_id: DEV, epoch_s: T, case_c: 19.0, method: 'ir', note: 'retaken' }, T + 10);
    expect((await DB.listTempReferences(DEV))[0]).toMatchObject({ case_c: 19.0, updated_at: T + 11 });
    // Pending until pushed; marked pushed, it is not sent again.
    const pending = await DB.tempReferencesForSync(DEV);
    expect(pending.map((r) => r.case_c)).toEqual([19.0]);
    await DB.markTempReferencesPushed(pending);
    expect(await DB.tempReferencesForSync(DEV)).toEqual([]);
    // A row corrected after it was read for a push stays pending.
    await DB.insertTempReference({ device_id: DEV, epoch_s: T, case_c: 19.5, method: 'ir', note: null }, T + 12);
    const read = await DB.tempReferencesForSync(DEV);
    await DB.insertTempReference({ device_id: DEV, epoch_s: T, case_c: 19.6, method: 'ir', note: null }, T + 13);
    await DB.markTempReferencesPushed(read);
    expect((await DB.tempReferencesForSync(DEV)).map((r) => r.case_c)).toEqual([19.6]);
    await DB.markTempReferencesPushed(await DB.tempReferencesForSync(DEV));
    // Another phone's stale copy: ignored. Its newer correction: taken, and never sent back.
    expect(await DB.insertPulledTempReferences([{ device_id: DEV, epoch_s: T, case_c: 18.5, updated_at: T + 10 }])).toBe(0);
    expect((await DB.listTempReferences(DEV))[0].case_c).toBe(19.6);
    expect(await DB.insertPulledTempReferences([{ device_id: DEV, epoch_s: T, case_c: 21.0, method: 'probe', note: 'b', updated_at: T + 20 }])).toBe(1);
    expect((await DB.listTempReferences(DEV))[0]).toMatchObject({ case_c: 21.0, method: 'probe', updated_at: T + 20 });
    expect(await DB.tempReferencesForSync(DEV)).toEqual([]);
  });
});
