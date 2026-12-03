/**
 * INTERLEAVED at ingest (plan B4.6, TEM-11): domain/streamTracker.ts (the
 * dataset's tracker, ported), the detector lib/dq/detectInterleave.ts, the
 * rollups that leave INTERLEAVED rows out of an hour, and the TEMP_FROZEN
 * detector that skips them (domain/frozenTemp.ts, strictly additive).
 *
 * LABELS (plan section 1).
 * - 733a: IN-SAMPLE REGRESSION PINS. The reference drop set (227 rows,
 *   B1.1 fixture bit 32) is the dataset tracker's own output on this board.
 * - 7402: PORT-FIDELITY CHECK, NOT ACCURACY EVIDENCE (B4.6 round-2 review).
 *   It shows the TypeScript port reproduces the dataset tracker's drop set on
 *   a second board (2,062 rows, 451 min of two alternating 60 s streams). The
 *   reference is that same tracker's output and its constants were chosen to
 *   reproduce these drop sets, so agreement says the port is faithful, not
 *   that either is right: nobody knows which stream was "right" beyond the
 *   4 mV match in the README.
 * - Synthetic cases (B2.3's generator) are labelled synthetic: model-
 *   conditional, they test the rule as written.
 *
 * Time base: rows and annotations are BOARD epochs.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import {
  KNOWN_ANNOTATIONS, KNOWN_CONTINUATIONS, excludedAt, knownAnnotationRow, knownContinuationRow, type DqAnnotation,
} from '../src/domain/dataQuality';
import {
  TRACKER_MIN_ROWS, TRACKER_QUIET_V_TOL, TRACKER_TEMP_TOL_C, trackInterleave, type TrackRow,
} from '../src/domain/streamTracker';
import { frozenRuns, frozenRunsSkippingInterleaved, withoutInterleaved, type TempRow } from '../src/domain/frozenTemp';
import { INTERLEAVE_CLUSTER_GAP_S, detectInterleave, trackRowsOf } from '../src/lib/dq/detectInterleave';
import { detectFrozen } from '../src/lib/dq/detectFrozen';
import { mergeCandidates } from '../src/lib/dq';
import type { DetectorInput, DqSample } from '../src/lib/dq/types';
import { loadFixture } from '../test-support/backtest/load';
import { DQ_BITS } from '../test-support/backtest/types';
import { makeTwin733a, DEFAULT_START_S } from '../test-support/synth/scenario';

const A = '441d644f733a';
const F = '441d644f7402';
const NOW = 1_792_600_000;

const seedsOf = (dev: string): DqAnnotation[] => [
  ...KNOWN_ANNOTATIONS.filter((k) => k.device_id === dev).map((k) => knownAnnotationRow(k, NOW)),
  ...KNOWN_CONTINUATIONS.filter((k) => k.device_id === dev).map((k) => knownContinuationRow(k, NOW)),
];

function input(over: Partial<DetectorInput>): DetectorInput {
  return {
    deviceId: A, fromS: 0, toS: Number.MAX_SAFE_INTEGER, samples: [], cranks: [], linkEvents: [],
    estimator: [], calibration: [], annotations: [], ...over,
  };
}

/** A fixture as the phone stores it: board epochs, the logged temperature, and whether the dataset dropped the row. */
function stored(name: string): { samples: DqSample[]; ref: boolean[] } {
  const rows = loadFixture(name).samples.slice()
    .sort((a, b) => a.board_epoch_s - b.board_epoch_s);
  return {
    samples: rows.map((s) => ({ epoch_s: s.board_epoch_s, volts: s.volts as number, amps: s.amps as number, temp_c: s.temp_raw })),
    ref: rows.map((s) => (s.dq & DQ_BITS.INTERLEAVED) !== 0),
  };
}

const NAMES = { [A]: '441d644f733a_20260929_20261020', [F]: '441d644f7402_20260925_20261002' } as const;

describe.each([
  [A, 227, 229, 'in-sample regression pin'],
  [F, 2062, 2068, 'port-fidelity check, not accuracy evidence'],
] as const)('%s: the port reproduces the dataset tracker (%s reference rows)', (dev, refN, gotN, label) => {
  const { samples, ref } = stored(NAMES[dev]);
  // Temperatures blanked under the seeded boot burst / freeze, exactly as the detector does on the phone.
  const rows = trackRowsOf(input({ deviceId: dev, samples, annotations: seedsOf(dev) }));
  const tr = trackInterleave(rows);

  test(`${label}: dropped ${gotN} rows, within the plan's tolerance, and every reference row among them`, () => {
    expect(ref.filter(Boolean)).toHaveLength(refN);
    expect(tr.refused).toBe(false);
    expect(tr.dropped.size).toBe(gotN);
    if (dev === A) expect(Math.abs(tr.dropped.size - refN)).toBeLessThanOrEqual(5);
    else expect(Math.abs(tr.dropped.size - refN) / refN).toBeLessThanOrEqual(0.03);
    const missed = ref.map((r, i) => (r && !tr.dropped.has(i) ? i : -1)).filter((i) => i >= 0);
    expect(missed).toEqual([]);
  });

  test(`${label}: the reasons`, () => {
    const by: Record<string, number> = {};
    for (const why of tr.dropped.values()) by[why] = (by[why] ?? 0) + 1;
    // 733a: 202 overlap + 25 spike in the dataset; the port's 2 extra are spike-pass rows.
    // 7402: 22 rows of two short streams whose overlap holds fewer than 20 rows between them - the
    // dataset chose one; the port refuses to choose and marks both (plan: no decision on < 20 rows).
    expect(by).toEqual(dev === A ? { overlap: 202, spike: 27 } : { overlap: 1982, spike: 64, undecided: 22 });
  });
});

describe('the constants are the dataset tracker\'s', () => {
  // B5.3 (report draft 3, Appendix C.2 item 14): the old title said only these values reproduce the dataset's drop
  // set. The plan text's 1 C / 20 mV also meets the count acceptance (228 vs 227; 2,070 vs 2,062) but misses 7
  // (733a) and 1 (7402) reference rows; 1.5 C / 30 mV misses none (B4.6 notes, re-measured on the shipped code).
  test('1.5 C and 30 mV, the dataset tracker\'s (build.py 159-177): the plan text\'s 1 C / 20 mV meets the counts but misses 7 / 1 reference rows', () => {
    expect(TRACKER_TEMP_TOL_C).toBe(1.5);
    expect(TRACKER_QUIET_V_TOL).toBe(0.030);
    expect(TRACKER_MIN_ROWS).toBe(20);
    expect(INTERLEAVE_CLUSTER_GAP_S).toBe(900);
  });
});

describe('detectInterleave: no duplicates of the seeds or of its own rows', () => {
  test.each([[A], [F]] as const)('%s, seeds stored: no candidate overlaps a stored INTERLEAVED row (in-sample / port-fidelity check, not accuracy evidence)', (dev) => {
    const { samples } = stored(NAMES[dev]);
    const seeds = seedsOf(dev);
    const c = detectInterleave(input({ deviceId: dev, samples, annotations: seeds }));
    const spans = seeds.filter((s) => s.kind === 'INTERLEAVED');
    for (const x of c) {
      expect(spans.some((s) => s.from_s <= x.to_s! && x.from_s <= s.to_s!)).toBe(false);
    }
    // Pinned so a change shows: every row the port drops beyond the reference (733a's 2 spike-pass
    // rows, 7402's undecided pair and extra spike row) lies inside a seeded INTERLEAVED window, so
    // with the seeds stored the detector adds no row on either board.
    expect(c).toEqual([]);
  });

  test('its own rows stored: a re-sync of the same window proposes nothing (7402 with no INTERLEAVED seed)', () => {
    const { samples } = stored(NAMES[F]);
    const seeds = seedsOf(F).filter((x) => x.kind !== 'INTERLEAVED');
    const first = detectInterleave(input({ deviceId: F, samples, annotations: seeds }));
    expect(first.length).toBeGreaterThan(0);
    const rows = mergeCandidates(F, first, seeds, NOW);
    expect(rows).toHaveLength(first.length);
    expect(detectInterleave(input({ deviceId: F, samples, annotations: [...seeds, ...rows] }))).toEqual([]);
  });

  test('733a with no INTERLEAVED stored: the candidates cover every reference row, and the 10 tracker seeds are re-found', () => {
    const { samples, ref } = stored(NAMES[A]);
    const others = seedsOf(A).filter((s) => s.kind !== 'INTERLEAVED');
    const c = detectInterleave(input({ samples, annotations: others }));
    const covered = (t: number) => c.some((x) => x.from_s <= t && t <= x.to_s!);
    expect(samples.filter((s, i) => ref[i] && !covered(s.epoch_s))).toEqual([]);
    // The ten seeds that came from the dataset tracker (all before 10-02, board clock = true clock).
    const trackerSeeds = KNOWN_ANNOTATIONS.filter((k) => k.device_id === A && k.kind === 'INTERLEAVED' && k.params?.rows != null);
    expect(trackerSeeds).toHaveLength(10);
    for (const k of trackerSeeds) {
      expect(c.some((x) => x.from_s <= k.from_s && k.to_s! <= x.to_s!)).toBe(true);
    }
  });

  test('a retracted INTERLEAVED row is never overturned by re-detection', () => {
    const { samples } = stored(NAMES[A]);
    const seeds = seedsOf(A).map((s) => (s.kind === 'INTERLEAVED' ? { ...s, retracted_at: NOW } : s));
    const c = detectInterleave(input({ samples, annotations: seeds }));
    for (const s of seeds.filter((x) => x.kind === 'INTERLEAVED')) {
      expect(c.some((x) => x.from_s <= s.to_s! && s.from_s <= x.to_s!)).toBe(false);
    }
  });

  test('a cluster wholly before the judged window is not re-judged', () => {
    const { samples } = stored(NAMES[A]);
    const others = seedsOf(A).filter((s) => s.kind !== 'INTERLEAVED');
    // From 10-03 on (after every 733a tracker window) only the 10-18 burst rows can be judged.
    const c = detectInterleave(input({ samples, annotations: others, fromS: 1791000000 }));
    expect(c.every((x) => x.to_s! >= 1791000000)).toBe(true);
  });
});

/* ----------------------------------------------------------------------- *
 * Synthetic: B2.3's generator (SYNTHETIC, model-conditional)
 * ----------------------------------------------------------------------- */

function synthInput(seed: number, offsetS: number | null, stepC = 4) {
  const day = DEFAULT_START_S + 86_400;
  const fromS = day + 8 * 3600;
  const toS = fromS + 2 * 3600;
  const sc = makeTwin733a(seed, {
    days: 2, faults: offsetS == null ? [] : [{ kind: 'INTERLEAVED', fromS, toS, clockOffsetS: offsetS }],
  });
  const rows = sc.fixture.samples.slice().sort((a, b) => a.board_epoch_s - b.board_epoch_s);
  const dupe = rows.map((r) => offsetS != null && (r.dq & DQ_BITS.INTERLEAVED) !== 0);
  const samples: DqSample[] = rows.map((r, i) => ({
    epoch_s: r.board_epoch_s, volts: r.volts as number, amps: r.amps as number,
    // The second stream reads 4 C off: the step the real fault showed (dataset README fault 3).
    temp_c: r.temp_raw == null ? null : r.temp_raw + (dupe[i] ? stepC : 0),
  }));
  return { samples, dupe };
}

describe('synthetic second streams offset 2-6 s with a 4 C step: detected 100 %', () => {
  test.each([2, 3, 4, 5, 6])('offset %i s, three seeds: every second-stream row is under an INTERLEAVED candidate', (off) => {
    for (const seed of [1, 2, 3]) {
      const { samples, dupe } = synthInput(seed, off);
      const nDupes = dupe.filter(Boolean).length;
      expect(nDupes).toBeGreaterThan(50);
      const c = detectInterleave(input({ deviceId: 'synthdev00001', samples }));
      const missed = samples.filter((s, i) => dupe[i] && !c.some((x) => x.from_s <= s.epoch_s && s.epoch_s <= x.to_s!));
      expect({ seed, off, missed: missed.length }).toEqual({ seed, off, missed: 0 });
    }
  });
});

describe('a single stream with natural wakes: 0 detections (synthetic)', () => {
  test.each([1, 2, 3, 4, 5])('seed %i: two days of the 733a twin, nothing dropped, nothing proposed', (seed) => {
    const { samples } = synthInput(seed, null);
    expect(samples.length).toBeGreaterThan(5000);
    expect(trackInterleave(trackRowsOf(input({ samples }))).dropped.size).toBe(0);
    expect(detectInterleave(input({ deviceId: 'synthdev00001', samples }))).toEqual([]);
  });
});

describe('refusals (synthetic)', () => {
  const r = (epoch_s: number, temp: number, volts = 12.6): TrackRow => ({ epoch_s, volts, amps: 0, temp_c: temp });

  test('no decision on fewer than 20 rows', () => {
    const rows = [...Array.from({ length: 10 }, (_, k) => r(1000 + k * 10, 20)), ...Array.from({ length: 9 }, (_, k) => r(1004 + k * 10, 25, 12.5))]
      .sort((a, b) => a.epoch_s - b.epoch_s);
    const tr = trackInterleave(rows);
    expect(tr.refused).toBe(true);
    expect(tr.dropped.size).toBe(0);
  });

  test('two streams with fewer than 20 rows between them: no choice is made, both are marked in the overlap', () => {
    const base = [...Array.from({ length: 60 }, (_, k) => r(1000 + k * 60, 20))];
    // Two short streams (6 + 6 rows) overlapping inside an otherwise single 60 s stream's gap.
    const a = Array.from({ length: 6 }, (_, k) => r(10_000 + k * 10, 30, 12.4));
    const b = Array.from({ length: 6 }, (_, k) => r(10_004 + k * 10, 35, 12.2));
    const rows = [...base, ...a, ...b].sort((x, y) => x.epoch_s - y.epoch_s);
    const tr = trackInterleave(rows);
    expect(tr.overlaps.some((o) => o.keep == null && o.drop == null)).toBe(true);
    const marked = [...tr.dropped.entries()].filter(([, w]) => w === 'undecided').map(([i]) => rows[i].epoch_s);
    expect(marked.filter((t) => t >= 10_000 && t < 10_004 + 60).length).toBe(12);
  });

  test('nothing is deleted or edited: the detector returns intervals, the samples are untouched', () => {
    const { samples } = synthInput(1, 4);
    const before = JSON.stringify(samples);
    detectInterleave(input({ deviceId: 'synthdev00001', samples }));
    expect(JSON.stringify(samples)).toBe(before);
  });
});

/* ----------------------------------------------------------------------- *
 * The freeze detector skips INTERLEAVED rows - strictly additively
 * ----------------------------------------------------------------------- */

describe('frozenTemp: INTERLEAVED rows skipped, refusing more and never less', () => {
  const H = 3600;
  const t0 = 1_791_500_000;
  const parked = (from: number, to: number, temp: number, step = 60): TempRow[] => {
    const out: TempRow[] = [];
    for (let t = from; t <= to; t += step) out.push({ epoch_s: t, temp_c: temp, volts: 12.5 });
    return out;
  };
  const il = (from: number, to: number, dev = A): DqAnnotation => ({
    id: `${dev}:INTERLEAVED:${from}`, device_id: dev, kind: 'INTERLEAVED', from_s: from, to_s: to, source: 'detector',
    detector: 'detectInterleave', detector_version: 1, params: null, note: null, retracted_at: null, created_at: NOW, updated_at: NOW,
  });

  test('a second stream at another temperature no longer splits a freeze: one run where there were two (synthetic)', () => {
    // 4 h at 19.63 C, with 10 interleaved rows at 23.5 C in the middle.
    const frozen = parked(t0, t0 + 4 * H, 19.63);
    const second = parked(t0 + 2 * H + 30, t0 + 2 * H + 30 + 9 * 60, 23.5);
    const rows = [...frozen, ...second].sort((a, b) => a.epoch_s - b.epoch_s);
    const plain = frozenRuns(rows);
    const skip = frozenRunsSkippingInterleaved(rows, [il(t0 + 2 * H + 30, t0 + 2 * H + 30 + 9 * 60)], A);
    // Plain: the stray rows close the first half's run before it is 3 h long, so neither half qualifies.
    expect(plain).toEqual([]);
    expect(skip).toHaveLength(1);
    expect(skip[0]).toMatchObject({ fromS: t0, rule: 'parked', open: true });
  });

  test('a run that needs the interleaved rows to qualify is kept (the union)', () => {
    // 2.9 h of the value, then a second stream at the same value carrying it past 3 h.
    const frozen = parked(t0, t0 + 2.9 * H, 19.63);
    const second = parked(t0 + 2.9 * H + 60, t0 + 3.2 * H, 19.63);
    const rows = [...frozen, ...second, ...parked(t0 + 3.2 * H + 60, t0 + 4 * H, 21)].sort((a, b) => a.epoch_s - b.epoch_s);
    const anns = [il(t0 + 2.9 * H + 60, t0 + 3.2 * H)];
    const plain = frozenRuns(rows);
    expect(plain).toHaveLength(1);
    expect(frozenRuns(withoutInterleaved(rows, anns, A))).toEqual([]);
    const skip = frozenRunsSkippingInterleaved(rows, anns, A);
    expect(skip).toHaveLength(1);
    expect(skip[0].fromS).toBe(plain[0].fromS);
    expect(skip[0].toS).toBeGreaterThanOrEqual(plain[0].toS);
  });

  test('with no INTERLEAVED annotation it is frozenRuns exactly; a retracted one is ignored', () => {
    const rows = parked(t0, t0 + 5 * H, 19.63);
    expect(frozenRunsSkippingInterleaved(rows, [], A)).toEqual(frozenRuns(rows));
    expect(frozenRunsSkippingInterleaved(rows, [{ ...il(t0, t0 + H), retracted_at: NOW }], A)).toEqual(frozenRuns(rows));
  });

  test('733a, every seed stored: every run frozenRuns finds is covered (in-sample regression pin)', () => {
    const fx = loadFixture(NAMES[A]);
    const rows: TempRow[] = fx.samples.map((s) => ({ epoch_s: s.board_epoch_s, temp_c: s.temp_raw, volts: s.volts as number }))
      .sort((a, b) => a.epoch_s - b.epoch_s);
    const plain = frozenRuns(rows);
    const skip = frozenRunsSkippingInterleaved(rows, seedsOf(A), A);
    for (const r of plain) {
      expect(skip.some((s) => s.fromS <= r.fromS && (s.open || (!r.open && s.toS >= r.toS)))).toBe(true);
    }
  });

  test('one value per interval: a skip-view run is cut where an all-view run at another value overlaps it (synthetic)', () => {
    // 3.5 h at A, 3.5 h of rows at B (annotated INTERLEAVED), then 1 h at A again. All rows: A closes at
    // the B pair, B is a 3.5 h run of its own. Without the B rows: one A run from t0 to the newest row.
    // The old union merged these into ONE interval labelled A while B was frozen inside it (review note).
    const Atemp = 19.63;
    const Btemp = 23.5;
    const rows = [...parked(t0, t0 + 3.5 * H, Atemp), ...parked(t0 + 3.5 * H + 60, t0 + 7 * H, Btemp),
      ...parked(t0 + 7 * H + 60, t0 + 8 * H, Atemp)];
    const anns = [il(t0 + 3.5 * H + 60, t0 + 7 * H)];
    const plain = frozenRuns(rows);
    expect(plain.map((r) => r.tempC)).toEqual([Atemp, Btemp]);
    const skipOnly = frozenRuns(withoutInterleaved(rows, anns, A));
    expect(skipOnly).toHaveLength(1);
    expect(skipOnly[0]).toMatchObject({ fromS: t0, tempC: Atemp, open: true });
    const got = frozenRunsSkippingInterleaved(rows, anns, A);
    expect(got.map((r) => r.tempC)).toEqual([Atemp, Btemp, Atemp]);
    // No two intervals at different values overlap...
    for (const a of got) for (const b of got) {
      if (a === b || Math.abs(a.tempC - b.tempC) <= 0.02) continue;
      expect((a.open ? Infinity : a.toS) < b.fromS || (b.open ? Infinity : b.toS) < a.fromS).toBe(true);
    }
    // ...every all-rows run is still covered (strictly additive), and the A after the B run stays open.
    for (const r of plain) {
      expect(got.some((g) => Math.abs(g.tempC - r.tempC) <= 0.02 && g.fromS <= r.fromS && (g.open || g.toS >= r.toS))).toBe(true);
    }
    expect(got[1]).toMatchObject({ fromS: t0 + 3.5 * H + 60, toS: t0 + 7 * H, open: false });
    expect(got[2]).toMatchObject({ fromS: t0 + 7 * H + 1, open: true });
  });

  test('detectFrozen: two moved rows of a second stream do not close a stored open freeze (synthetic)', () => {
    const open: DqAnnotation = {
      id: `${A}:TEMP_FROZEN:${t0}`, device_id: A, kind: 'TEMP_FROZEN', from_s: t0, to_s: null, source: 'detector',
      detector: 'detectFrozen', detector_version: 1, params: { temp_c: 19.63 }, note: null, retracted_at: null,
      created_at: NOW, updated_at: NOW,
    };
    const frozen = parked(t0, t0 + 4 * H, 19.63);
    // Six rows of a second stream at 10 s, between two frozen rows: two moved rows in a row.
    const second = parked(t0 + 3 * H + 5, t0 + 3 * H + 55, 24, 10);
    const samples = [...frozen, ...second].sort((a, b) => a.epoch_s - b.epoch_s)
      .map((r) => ({ epoch_s: r.epoch_s, volts: r.volts, amps: 0, temp_c: r.temp_c }));
    const closes = (anns: DqAnnotation[]) => detectFrozen(input({ samples, annotations: anns }))
      .filter((c) => c.from_s === t0 && c.to_s != null);
    const merged = (anns: DqAnnotation[]) => mergeCandidates(A, detectFrozen(input({ samples, annotations: anns })), anns, NOW)
      .find((x) => x.id === open.id);
    // Without the annotation (today's behaviour): the moved pair closes it.
    expect(closes([open]).length).toBeGreaterThan(0);
    expect(merged([open])?.to_s).not.toBeNull();
    // With the second stream annotated: no closing candidate, and the row stays open.
    const anns = [open, il(t0 + 3 * H + 5, t0 + 3 * H + 55)];
    expect(closes(anns)).toEqual([]);
    const m = merged(anns);
    expect(m == null || m.to_s == null).toBe(true);
    expect(excludedAt(anns, A, t0 + 4 * H, 'temperature')).toBe(true);
  });
});

/* ----------------------------------------------------------------------- *
 * The repository: rollups leave INTERLEAVED rows out; re-sync writes nothing
 * ----------------------------------------------------------------------- */

type Repo = typeof import('../src/db');
type Dq = typeof import('../src/lib/dq');
function fresh(): { DB: Repo; dq: Dq } {
  let DB!: Repo; let dq!: Dq;
  jest.isolateModules(() => { DB = require('../src/db'); dq = require('../src/lib/dq'); });
  return { DB, dq };
}

describe('the repository', () => {
  let nowSpy: jest.SpyInstance<number, []>;
  afterEach(() => nowSpy?.mockRestore());

  test('rollupAndPrune leaves rows under a live INTERLEAVED annotation out of the hour; a retracted one does not', async () => {
    const H = 1_790_000_000 - (1_790_000_000 % 3600);
    nowSpy = jest.spyOn(Date, 'now').mockReturnValue((H + 20 * 86_400) * 1000);
    const { DB } = fresh();
    const dev = 'aabbccddee01';
    await DB.insertSamples(dev, Array.from({ length: 60 }, (_, i) => ({
      epochS: H + i * 60, volts: i < 10 ? 14.4 : 12.5, amps: 0, tempC: 20, soc: null,
    })));
    const ann = (retracted: number | null): DqAnnotation => ({
      id: `${dev}:INTERLEAVED:${H}`, device_id: dev, kind: 'INTERLEAVED', from_s: H, to_s: H + 9 * 60, source: 'detector',
      detector: 'detectInterleave', detector_version: 1, params: { rows: 10 }, note: null, retracted_at: retracted,
      created_at: H, updated_at: H,
    });
    await DB.upsertAnnotation(ann(null));
    await DB.rollupAndPrune(dev, 14);
    const r = (await DB.listRollups(dev, 0)).find((x) => x.hour_s === H)!;
    expect(r.n).toBe(50);
    expect(r.v_max).toBeCloseTo(12.5, 6);

    const other = 'aabbccddee02';
    const { DB: DB2 } = fresh();
    await DB2.insertSamples(other, Array.from({ length: 60 }, (_, i) => ({ epochS: H + i * 60, volts: 12.5, amps: 0, tempC: 20, soc: null })));
    await DB2.upsertAnnotation({ ...ann(H + 1), id: `${other}:INTERLEAVED:${H}`, device_id: other });
    await DB2.rollupAndPrune(other, 14);
    expect((await DB2.listRollups(other, 0)).find((x) => x.hour_s === H)!.n).toBe(60);
  });

  test('runDetectors twice on a synthetic interleave: the second run writes nothing, and the samples are all still there', async () => {
    nowSpy = jest.spyOn(Date, 'now').mockReturnValue(NOW * 1000);
    const { DB, dq } = fresh();
    const dev = 'aabbccddee03';
    const { samples, dupe } = synthInput(2, 4);
    await DB.insertSamples(dev, samples.map((s) => ({ epochS: s.epoch_s, volts: s.volts, amps: s.amps, tempC: s.temp_c, soc: null })));
    const r1 = await dq.runDetectors(dev);
    expect(r1.failed).toEqual([]);
    const il1 = (await DB.listAnnotations(dev)).filter((a) => a.kind === 'INTERLEAVED');
    expect(il1.length).toBeGreaterThan(0);
    const missed = samples.filter((s, i) => dupe[i] && !excludedAt(il1, dev, s.epoch_s, 'time'));
    expect(missed).toEqual([]);
    const r2 = await dq.runDetectors(dev, { fromS: 0 });
    expect(r2.written).toBe(0);
    expect((await DB.listAnnotations(dev)).filter((a) => a.kind === 'INTERLEAVED')).toHaveLength(il1.length);
    const n = await (await DB.db()).getFirstAsync<{ n: number }>('SELECT COUNT(*) n FROM samples WHERE device_id = ?', [dev]);
    expect(n!.n).toBe(new Set(samples.map((s) => s.epoch_s)).size);
  });
});
