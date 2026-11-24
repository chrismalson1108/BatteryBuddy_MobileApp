/**
 * detectInterleave v4 (OPEN_WORK.md E40, Chris 2026-11-11): a handover is not a second stream.
 *
 * At 19:49Z on 2026-11-11 a phone running v3 wrote 1c8f5733cfae:INTERLEAVED:1794419510 over Luke's rest after an
 * engine run (17:51:50-17:52:27Z, 5 'overlap' rows) and the rest's charge was withheld. The rows are ONE stream: a
 * 25 s gap where the cadence is 10 s, the voltage settling 101 mV across it, temperature and current continuous. The
 * tracker split it into two streams that cross by one parked-cadence (60 s) link each, and step 2 read them as an
 * overlap. Rule 6 (streamTracker.handoverOverlap): two streams that do not alternate inside their overlap, with a
 * continuous measured temperature where they meet, are one stream after a gap.
 *
 * LABELS.
 * - fixtures/interleaveHandover_2026-11-11.json: PRODUCTION ROWS (bb-read, read-only), classified by hand from the
 *   raw samples: 'handover' is the false row's window (in-sample: the rule was written from it); 'alternating' is
 *   E31's 'unclear' overlap, left live, the production overlap with the fewest runs after the handover.
 * - The 733a / 7402 backtest fixtures and fixtures/interleaveSameStream_2026-11-10.json: real second streams that
 *   must still be decided (the reference drop sets, and E31's hand-classified windows).
 *
 * Time base: board epochs.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import * as fs from 'fs';
import * as path from 'path';
import { KNOWN_ANNOTATIONS, KNOWN_CONTINUATIONS, knownAnnotationRow, knownContinuationRow, type DqAnnotation } from '../src/domain/dataQuality';
import {
  ALTERNATION_MIN_RUNS, SPIKE_PASS_SAME_STREAM_TEMP_C, TRACKER_MIN_OVERLAP_ROWS, TRACKER_MIN_STREAM_ROWS,
  handoverOverlap, oneStreamOverlap, trackInterleave, type TrackResult, type TrackRow,
} from '../src/domain/streamTracker';
import { DETECT_INTERLEAVE_VERSION, detectInterleave, trackRowsOf } from '../src/lib/dq/detectInterleave';
import type { DetectorInput, DqSample } from '../src/lib/dq/types';
import { loadFixture } from '../test-support/backtest/load';
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';

type Row = [number, number, number, number | null];
interface Win { device_id: string; stored: { id: string; from_s: number; to_s: number; params: Record<string, number> }; rows: Row[] }
const FX = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'interleaveHandover_2026-11-11.json'), 'utf8')) as {
  handover: Win; alternating: Win;
};
const SAME = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'interleaveSameStream_2026-11-10.json'), 'utf8')) as {
  windows: { label: string; device_id: string; verdict: string; path: string; rows: Row[]; stored: { id: string; from_s: number; to_s: number }[] }[];
};

const samplesOf = (rows: Row[]): DqSample[] => rows.map(([epoch_s, volts, amps, temp_c]) => ({ epoch_s, volts, amps, temp_c }));
function input(over: Partial<DetectorInput>): DetectorInput {
  return {
    deviceId: '1c8f5733cfae', fromS: 0, toS: Number.MAX_SAFE_INTEGER, samples: [], cranks: [], linkEvents: [],
    estimator: [], calibration: [], annotations: [], ...over,
  };
}
const r = (epoch_s: number, volts: number, temp_c: number | null, amps = -0.6): TrackRow => ({ epoch_s, volts, amps, temp_c });

/**
 * Every pair step 2 would weigh (streams of TRACKER_MIN_STREAM_ROWS or more, TRACKER_MIN_OVERLAP_ROWS each inside the
 * overlap), with what rules 5 and 6 say of it. The same enumeration as trackInterleave's step 2. `runs` counts runs of
 * one stream among every tracked row in [lo, hi] (what rule 6 reads); `pairRuns` among the pair's rows only.
 */
function pairs(rows: readonly TrackRow[], tr: TrackResult) {
  const t = (i: number) => rows[i].epoch_s;
  const big = tr.streams.map((s, id) => ({ id, s })).filter((x) => x.s.length >= TRACKER_MIN_STREAM_ROWS);
  const out: { a: number; b: number; lo: number; hi: number; rule5: boolean; rule6: boolean; runs: number; pairRuns: number }[] = [];
  for (const A of big) {
    for (const B of big) {
      if (t(A.s[0]) > t(B.s[0]) || (t(A.s[0]) === t(B.s[0]) && A.id >= B.id)) continue;
      const lo = Math.max(t(A.s[0]), t(B.s[0]));
      const hi = Math.min(t(A.s[A.s.length - 1]), t(B.s[B.s.length - 1]));
      if (lo > hi) continue;
      const ins = (s: number[]) => s.filter((k) => t(k) >= lo && t(k) <= hi);
      if (ins(A.s).length < TRACKER_MIN_OVERLAP_ROWS || ins(B.s).length < TRACKER_MIN_OVERLAP_ROWS) continue;
      out.push({
        a: A.id, b: B.id, lo, hi, rule5: oneStreamOverlap(rows, lo, hi), rule6: handoverOverlap(rows, tr.streamOf, lo, hi),
        runs: runsOf(rows, tr, lo, hi, () => true), pairRuns: runsOf(rows, tr, lo, hi, (s) => s === A.id || s === B.id),
      });
    }
  }
  return out;
}
/** Runs of one stream among the tracked rows inside [lo, hi] whose stream passes `keep`, in time order. */
function runsOf(rows: readonly TrackRow[], tr: TrackResult, lo: number, hi: number, keep: (s: number) => boolean): number {
  const ids = rows.map((_, i) => i).filter((i) => rows[i].epoch_s >= lo && rows[i].epoch_s <= hi && tr.streamOf[i] >= 0 && keep(tr.streamOf[i]));
  return ids.filter((i, k) => k === 0 || tr.streamOf[i] !== tr.streamOf[ids[k - 1]]).length;
}
/** The INTERLEAVED candidates of `rows` as a detector run proposes them (nothing stored). */
const candidates = (rows: readonly TrackRow[]) => detectInterleave(input({ samples: rows.map((x) => ({ epoch_s: x.epoch_s, volts: x.volts!, amps: x.amps!, temp_c: x.temp_c })) }));
const covered = (c: ReturnType<typeof detectInterleave>, t: number) => c.some((x) => x.from_s <= t && t <= x.to_s!);

describe('rule 6: the constants', () => {
  test('alternation is 3 runs (X, Y, X); the junction uses rule 4\'s 0.13 C; the detector is version 5 (rule 6 came in at 4)', () => {
    expect(ALTERNATION_MIN_RUNS).toBe(3);
    expect(SPIKE_PASS_SAME_STREAM_TEMP_C).toBe(0.13);
    // 5 (E45): rule 5's load edges (interleaveLoadEdge.test.ts); rule 6 is unchanged.
    expect(DETECT_INTERLEAVE_VERSION).toBe(5);
  });
});

/* ----------------------------------------------------------------------- *
 * The false positive: Luke v2.2, 2026-11-11 17:51:50Z (production)
 * ----------------------------------------------------------------------- */

describe('cfae 11-11 17:51:50Z, the rest after an engine run (production, in-sample): one stream after a gap', () => {
  const H = FX.handover;
  const samples = samplesOf(H.rows);
  const rows = trackRowsOf(input({ samples }));
  const at = (t: number) => rows.findIndex((x) => x.epoch_s === t);
  // 17:50:50, 17:51:05 (B's first), 17:51:25 (B's last before the gap), 17:51:50 (the stored row's first), 17:52:27, 17:52:28
  const [T0, TB, TB3, T1, T2, T3] = [1794419450, 1794419465, 1794419485, 1794419510, 1794419547, 1794419548];

  test('the fixture is the stored row\'s window: 3 h before to 2 h after, every row, the row v3 wrote', () => {
    expect(H.stored).toMatchObject({ id: '1c8f5733cfae:INTERLEAVED:1794419510', from_s: T1, to_s: T2, params: { rows: 5, overlap: 5, spike: 0, undecided: 0 } });
    expect(rows).toHaveLength(1606);
    expect(rows[0].epoch_s).toBeLessThanOrEqual(T1 - 3 * 3600 + 60);
    expect(rows[rows.length - 1].epoch_s).toBeGreaterThanOrEqual(T2 + 2 * 3600 - 60);
    expect(rows.every((x) => x.temp_c != null)).toBe(true);
  });

  test('the rows: a 25 s gap where the cadence is 10-15 s, the voltage settling 101 mV across it, temperature and current continuous, nothing at the old level after it', () => {
    const k = at(T1);
    const gaps = rows.slice(at(T0) - 3, at(T3) + 4).map((x, j, a) => (j ? x.epoch_s - a[j - 1].epoch_s : null)).slice(1);
    // 17:50:17 ... 17:52:58: 11 11 11 15 10 10 | 25 | 10 10 7 10 1 10 10 10
    expect(gaps).toEqual([11, 11, 11, 15, 10, 10, 25, 10, 10, 7, 10, 1, 10, 10, 10]);
    expect(rows[k].volts! - rows[k - 1].volts!).toBeCloseTo(-0.101, 3);
    expect(Math.abs(rows[k].temp_c! - rows[k - 1].temp_c!)).toBeLessThanOrEqual(SPIKE_PASS_SAME_STREAM_TEMP_C);
    expect([rows[k - 1].amps, rows[k].amps]).toEqual([-0.4, -0.6]);
    // after the gap the voltage settles at 12.69-12.72 V for the next 10 min; nothing returns to 12.79
    expect(rows.filter((x) => x.epoch_s >= T1 && x.epoch_s <= T1 + 600).every((x) => x.volts! < 12.72)).toBe(true);
  });

  test('ROOT CAUSE: step 1 makes two crossing streams, each bridged over the other\'s rows by one parked-cadence link', () => {
    const tr = trackInterleave(rows);
    const s = (t: number) => tr.streamOf[at(t)];
    const A = s(T0);
    const B = s(TB);
    expect(A).not.toBe(B);                         // 17:51:05 is 15 s after 17:50:50: off the 10 s cadence by 5 > 3
    expect([s(TB), s(TB3)]).toEqual([B, B]);
    expect(s(T1)).toBe(A);                         // 17:51:50 is 25 s after B's last row, but 60 s after A's (17:50:50)
    expect(rows[at(T1)].epoch_s - rows[at(T0)].epoch_s).toBe(60);
    expect(s(T2)).toBe(A);
    expect(s(T3)).toBe(B);                         // 17:52:28 is 1 s after A's last row, but 63 s after B's (17:51:25)
    expect(rows[at(T3)].epoch_s - rows[at(TB3)].epoch_s).toBe(63);
    // Neither 60 s link is voltage-tested: at -0.6 / -0.4 A no row is quiet (REST.currentThresholdA 0.5 A), and A's link steps 143 mV.
    expect(rows[at(T0)].volts! - rows[at(T1)].volts!).toBeCloseTo(0.143, 3);
    // Rule 5 does not read it as one sequence: the 25 s gap is off the cadence and the voltage steps 101 mV.
    expect(oneStreamOverlap(rows, TB, T2)).toBe(false);
    // Inside the overlap they do not alternate: B's 3 rows, then A's 5.
    const p = pairs(rows, tr).filter((x) => x.lo === TB && x.hi === T2);
    expect(p).toHaveLength(1);
    expect(p[0]).toMatchObject({ runs: 2, rule5: false, rule6: true });
  });

  test('v4: no overlap, no row dropped, no INTERLEAVED candidate', () => {
    const tr = trackInterleave(rows);
    expect(tr.refused).toBe(false);
    expect(tr.overlaps).toEqual([]);
    expect(tr.dropped.size).toBe(0);
    expect(detectInterleave(input({ samples }))).toEqual([]);
  });

  test('the phone\'s incremental view: judged as rows arrive (every truncation of the window), v4 never drops a row', () => {
    // A phone judges what it has synced so far; the first views after 17:52:28 saw the other stream as the shorter one.
    const from = at(TB) - 1;
    for (let j = from; j < Math.min(rows.length, at(T3) + 400); j++) {
      const tr = trackInterleave(rows.slice(0, j + 1));
      expect({ now: rows[j].epoch_s, dropped: tr.dropped.size }).toEqual({ now: rows[j].epoch_s, dropped: 0 });
    }
  });

  describe('through the phone\'s detector runner (store harness)', () => {
    let h: StoreHarness;
    afterEach(async () => { await h?.dispose(); jest.restoreAllMocks(); });

    test('runDetectors over every row writes no INTERLEAVED row', async () => {
      const now = H.rows[H.rows.length - 1][0] + 60;
      jest.spyOn(Date, 'now').mockReturnValue(now * 1000);
      h = loadStore();
      const DB = h.DB;
      const vid = await DB.createVehicle({ name: 'Luke v2.2' });
      await DB.upsertDevice({ device_id: H.device_id, vehicle_id: vid, transport: 'ble', peripheral_id: 'p1', last_seen_at: now - 30, firmware: '0.46.0' });
      await DB.insertSamples(H.device_id, H.rows.map(([epochS, volts, amps, tempC]) => ({ epochS, volts, amps, tempC, soc: null })));
      const dq = require('../src/lib/dq');
      const run = await dq.runDetectors(H.device_id, { fromS: 0 });
      expect(run.failed).toEqual([]);
      const il = (await DB.listAnnotations(H.device_id)).filter((a: DqAnnotation) => a.kind === 'INTERLEAVED');
      expect(il).toEqual([]);
    }, 60_000);
  });
});

/* ----------------------------------------------------------------------- *
 * Real second streams: still decided
 * ----------------------------------------------------------------------- */

describe('real second streams alternate, and are still decided', () => {
  const seedsOf = (dev: string): DqAnnotation[] => [
    ...KNOWN_ANNOTATIONS.filter((k) => k.device_id === dev).map((k) => knownAnnotationRow(k, 1)),
    ...KNOWN_CONTINUATIONS.filter((k) => k.device_id === dev).map((k) => knownContinuationRow(k, 1)),
  ];
  const board = (dev: string, name: string) => {
    const fx = loadFixture(name).samples.slice().sort((a, b) => a.board_epoch_s - b.board_epoch_s);
    const samples: DqSample[] = fx.map((s) => ({ epoch_s: s.board_epoch_s, volts: s.volts as number, amps: s.amps as number, temp_c: s.temp_raw }));
    const rows = trackRowsOf(input({ deviceId: dev, samples, annotations: seedsOf(dev) }));
    return { rows, tr: trackInterleave(rows) };
  };
  const B733a = board('441d644f733a', '441d644f733a_20260929_20261020');
  const B7402 = board('441d644f7402', '441d644f7402_20260925_20261002');

  test('733a 10-01 01:57:23-01:58:34 (a sparse stream 1 s before the main one, rows on both sides): 6 runs, decided, 8 rows dropped', () => {
    const [lo, hi] = [1790819843, 1790819914];
    const { rows, tr } = B733a;
    const p = pairs(rows, tr).filter((x) => x.lo === lo && x.hi === hi);
    expect(p).toHaveLength(1);
    expect(p[0]).toMatchObject({ runs: 6, rule5: false, rule6: false });
    expect(tr.overlaps.filter((o) => o.lo === lo && o.hi === hi)).toHaveLength(1);
    expect(rows.flatMap((x, i) => (x.epoch_s >= lo && x.epoch_s <= hi && tr.dropped.has(i) ? [tr.dropped.get(i)] : []))).toEqual(Array(8).fill('overlap'));
  });

  test('7402 09-26 00:33:58-00:34:23 (continuous in V and T, a 5 s phase): 6 runs of one row, decided, all 6 undecided', () => {
    const [lo, hi] = [1790382838, 1790382863];
    const { rows, tr } = B7402;
    const p = pairs(rows, tr).filter((x) => x.lo === lo && x.hi === hi);
    expect(p).toHaveLength(1);
    expect(p[0]).toMatchObject({ runs: 6, rule5: false, rule6: false });
    expect(tr.overlaps.filter((o) => o.lo === lo && o.hi === hi)).toHaveLength(1);
    expect(rows.flatMap((x, i) => (x.epoch_s >= lo && x.epoch_s <= hi && tr.dropped.has(i) ? [tr.dropped.get(i)] : []))).toEqual(Array(6).fill('undecided'));
  });

  test('every pair step 2 weighs on both boards: rule 6 exempts none; the drop sets stay 229 / 2,068', () => {
    for (const { rows, tr } of [B733a, B7402]) {
      const p = pairs(rows, tr);
      expect(p.length).toBeGreaterThan(5);
      expect(p.filter((x) => x.rule6)).toEqual([]);
      // every pair rule 5 does not exempt is a decided overlap
      expect(tr.overlaps).toHaveLength(p.filter((x) => !x.rule5).length);
    }
    expect([B733a.tr.dropped.size, B7402.tr.dropped.size]).toEqual([229, 2068]);
  });

  test('the fewest runs of any overlap step 2 decides on the reference boards is 6, twice the limit: the two streams above', () => {
    const fewest = [B733a, B7402].map(({ rows, tr }) => {
      const p = pairs(rows, tr).filter((x) => !x.rule5);
      const m = Math.min(...p.map((x) => x.runs));
      return { runs: m, lo: p.filter((x) => x.runs === m).map((x) => x.lo) };
    });
    expect(fewest).toEqual([{ runs: 6, lo: [1790819843] }, { runs: 6, lo: [1790382838] }]);   // 733a 10-01 01:57:23, 7402 09-26 00:33:58
  });

  test('cfae 11-09 16:29:53-16:31:42 (production, E31\'s \'unclear\' row, left live): 3 runs, its first rows alternate 2 s apart at 15.6 / 16.5 C; still decided, its stored row re-found', () => {
    const W = FX.alternating;
    const samples = samplesOf(W.rows);
    const rows = trackRowsOf(input({ samples }));
    const tr = trackInterleave(rows);
    const { from_s: lo, to_s: hi } = W.stored;
    const p = pairs(rows, tr).filter((x) => x.lo === lo && x.hi === hi);
    expect(p).toHaveLength(1);
    expect(p[0]).toMatchObject({ runs: 3, rule5: false, rule6: false });
    // 16:29:51 (15.63 C), 16:29:53 (16.5), 16:30:01 (15.63), 16:30:03 (16.25): two streams in turn, 2 s apart
    const win = rows.filter((x) => x.epoch_s >= lo - 2 && x.epoch_s <= lo + 10);
    expect(win.map((x) => [x.epoch_s - lo, x.temp_c])).toEqual([[-2, 15.63], [0, 16.5], [8, 15.63], [10, 16.25]]);
    expect(new Set(win.map((x) => tr.streamOf[rows.indexOf(x)])).size).toBe(2);
    expect(tr.overlaps.filter((o) => o.lo === lo && o.hi === hi)).toHaveLength(1);
    expect(detectInterleave(input({ samples }))).toEqual([
      { kind: 'INTERLEAVED', from_s: lo, to_s: hi, params: { rows: 7, overlap: 7, undecided: 0, spike: 0 }, detector: 'detectInterleave', detector_version: DETECT_INTERLEAVE_VERSION },
    ]);
  });

  test('E31\'s production windows (interleaveSameStream_2026-11-10.json): rule 6 exempts no pair that rule 5 does not already', () => {
    expect(SAME.windows).toHaveLength(25);
    for (const w of SAME.windows) {
      const rows = trackRowsOf(input({ deviceId: w.device_id, samples: samplesOf(w.rows) }));
      const tr = trackInterleave(rows);
      expect({ label: w.label, exempt: pairs(rows, tr).filter((x) => x.rule6 && !x.rule5) }).toEqual({ label: w.label, exempt: [] });
    }
  });

  test('cfae 11-06 06:47 (E31, a load flapping at 0.5 A, one stream): rule 5 exempts it, not rule 6 (its edge rows\' fragments sit inside: 6 runs)', () => {
    const w = SAME.windows.find((x) => x.verdict === 'same-stream' && x.path === 'overlap')!;
    const rows = trackRowsOf(input({ deviceId: w.device_id, samples: samplesOf(w.rows) }));
    const p = pairs(rows, trackInterleave(rows));
    expect(p.map((x) => ({ runs: x.runs, rule5: x.rule5, rule6: x.rule6 }))).toEqual([{ runs: 6, rule5: true, rule6: false }]);
  });
});

/* ----------------------------------------------------------------------- *
 * Rule 6 as written (synthetic rows)
 * ----------------------------------------------------------------------- */

describe('rule 6: handoverOverlap (synthetic rows)', () => {
  // streamOf for `rows` (ascending by epoch): stream 0 where pick(k), else stream 1.
  const so = (rows: TrackRow[], pick: (k: number) => boolean) => rows.map((_, k) => (pick(k) ? 0 : 1));

  test('two runs, the temperature continuous where they meet: a handover; 0.13 C is the limit, inclusive', () => {
    const mk = (tB: number, tA: number) => [r(0, 12.80, 40), r(10, 12.80, 40), r(20, 12.79, tB), r(45, 12.69, tA), r(55, 12.70, tA), r(65, 12.70, tA)];
    const t = (rows: TrackRow[]) => handoverOverlap(rows, so(rows, (k) => k >= 3), 0, 65);
    expect(t(mk(0, 0.06))).toBe(true);
    expect(t(mk(0, 0.13))).toBe(true);     // exactly the limit
    expect(t(mk(0, 0.14))).toBe(false);
    expect(t(mk(0, -0.14))).toBe(false);
    expect(t(mk(0.5, 0))).toBe(false);
  });

  test('a temperature that is not a measurement at the junction exempts nothing (one null, both null)', () => {
    const rows = (tB: number | null, tA: number | null) => [r(0, 12.8, 40), r(10, 12.8, 40), r(20, 12.79, tB), r(45, 12.69, tA), r(55, 12.7, 40), r(65, 12.7, 40)];
    const t = (x: TrackRow[]) => handoverOverlap(x, so(x, (k) => k >= 3), 0, 65);
    expect(t(rows(40, 40))).toBe(true);   // the control
    expect(t(rows(null, 40))).toBe(false);
    expect(t(rows(40, null))).toBe(false);
    expect(t(rows(null, null))).toBe(false);
    expect(t(rows(NaN, NaN))).toBe(false);
  });

  test('three runs or more is alternation, whatever the temperature: X Y X, X Y X Y, one row of each in turn', () => {
    const rows = Array.from({ length: 12 }, (_, k) => r(k * 5, 12.7, 40));
    const t = (inA: (k: number) => boolean) => handoverOverlap(rows, so(rows, inA), 0, 55);
    expect(t((k) => k < 6)).toBe(true);                       // A A A A A A B B B B B B: the control
    expect(t((k) => k < 3 || k >= 9)).toBe(false);            // A A A B B B B B B A A A
    expect(t((k) => k < 3 || (k >= 6 && k < 9))).toBe(false); // A A A B B B A A A B B B
    expect(t((k) => k % 2 === 0)).toBe(false);                // A B A B ...
  });

  test('every stream\'s rows count, not the pair\'s alone: a third stream\'s row inside the span makes it alternate; an untracked row does not', () => {
    // B B B C A A A: the pair B / A is in two blocks, but C's row (another stream, the same temperature) sits between them
    const rows = [r(0, 12.81, 40), r(10, 12.80, 40), r(20, 12.79, 40), r(30, 12.75, 40), r(45, 12.69, 40), r(55, 12.70, 40), r(65, 12.70, 40)];
    expect(handoverOverlap(rows, [1, 1, 1, 0, 0, 0, 0], 0, 65)).toBe(true);    // the control: C's row is A's
    expect(handoverOverlap(rows, [1, 1, 1, 2, 0, 0, 0], 0, 65)).toBe(false);
    expect(handoverOverlap(rows, [1, 1, 1, -1, 0, 0, 0], 0, 65)).toBe(true);   // a row no stream holds (implausible volts)
  });

  test('only rows inside [lo, hi] count: a row of either stream outside it does not make a third run', () => {
    // B B B A A A, with a B row 1 s after hi (as 17:52:28) and an A row 15 s before lo (as 17:50:50)
    const rows = [r(-15, 12.83, 40.1), r(0, 12.81, 40), r(10, 12.80, 40), r(20, 12.79, 40), r(45, 12.69, 40), r(55, 12.70, 40), r(65, 12.70, 40), r(66, 12.70, 40)];
    const streamOf = [0, 1, 1, 1, 0, 0, 0, 1];
    expect(handoverOverlap(rows, streamOf, 0, 65)).toBe(true);
    expect(handoverOverlap(rows, streamOf, 0, 66)).toBe(false);    // one second more: B's next row is a third run
    expect(handoverOverlap(rows, streamOf, -15, 65)).toBe(false);  // fifteen seconds earlier: A's last row is the first run
  });

  test('one stream alone, or none, is not a handover', () => {
    const rows = [r(0, 12.8, 40), r(10, 12.8, 40), r(20, 12.8, 40)];
    expect(handoverOverlap(rows, [0, 0, 0], 0, 20)).toBe(false);
    expect(handoverOverlap(rows, [-1, -1, -1], 0, 20)).toBe(false);
    expect(handoverOverlap(rows, [0, 1, 1], 30, 40)).toBe(false);   // no row inside
  });
});

describe('rule 6 in the tracker (synthetic): a handover is kept, a second stream across the same gap is not', () => {
  // The E40 shape: a 10 s stream at -0.6 A (not quiet), gaps of 15 s and 25 s, the voltage settling 100 mV across the
  // 25 s gap, then an edge row 1 s after a row - which step 1 splits into two crossing streams.
  const gaps = [...Array(25).fill(10), 11, 11, 11, 15, 10, 10, 25, 10, 10, 7, 10, 1, ...Array(30).fill(10)];
  const handover = (): TrackRow[] => {
    const out = [r(1000, 12.80, 45.5)];
    for (const g of gaps) {
      const t = out[out.length - 1].epoch_s + g;
      const after = g === 25 || out[out.length - 1].volts! < 12.75;
      out.push(r(t, after ? 12.70 : 12.80, 45.5 - (t - 1000) * 0.001));
    }
    return out;
  };
  const gapAt = (rows: TrackRow[]) => rows.findIndex((x, k) => k > 0 && x.epoch_s - rows[k - 1].epoch_s === 25);

  test('the handover: two crossing streams, no overlap decided, nothing dropped, no candidate', () => {
    const rows = handover();
    const tr = trackInterleave(rows);
    expect(tr.streams.filter((s) => s.length >= TRACKER_MIN_STREAM_ROWS)).toHaveLength(2);
    const p = pairs(rows, tr);
    expect(p.map((x) => ({ runs: x.runs, rule5: x.rule5, rule6: x.rule6 }))).toEqual([{ runs: 2, rule5: false, rule6: true }]);
    expect(tr.overlaps).toEqual([]);
    expect(tr.dropped.size).toBe(0);
    expect(candidates(rows)).toEqual([]);
  });

  test('a second stream 4 s behind across the gap, at the SAME temperature and voltage: decided, every one of its rows under a candidate', () => {
    const base = handover();
    const g = gapAt(base);
    const second = base.slice(g - 8, g + 4).map((x) => ({ ...x, epoch_s: x.epoch_s + 4 }));
    const rows = [...base, ...second].sort((a, b) => a.epoch_s - b.epoch_s);
    const tr = trackInterleave(rows);
    expect(tr.overlaps.length).toBeGreaterThan(0);
    expect(pairs(rows, tr).filter((x) => x.rule6 && !x.rule5)).toEqual([]);
    const c = candidates(rows);
    expect(second.filter((x) => !covered(c, x.epoch_s))).toEqual([]);
  });

  test('...where the tracker leaves a pair of fragments in two blocks, a third stream\'s rows between them: not a handover', () => {
    // Twin rows on both sides of the gap: step 1 splits them into fragments. One pair's own rows fall in two blocks over
    // its span, but other streams' rows alternate with them there; read pair by pair, rule 6 would exempt it.
    const base = handover();
    const g = gapAt(base);
    const second = base.slice(g - 8, g + 8).map((x) => ({ ...x, epoch_s: x.epoch_s + 4 }));
    const rows = [...base, ...second].sort((a, b) => a.epoch_s - b.epoch_s);
    const tr = trackInterleave(rows);
    const frag = pairs(rows, tr).filter((x) => x.pairRuns === 2);
    expect(frag.length).toBeGreaterThan(0);
    for (const x of frag) expect({ runs: x.runs >= ALTERNATION_MIN_RUNS, rule6: x.rule6 }).toEqual({ runs: true, rule6: false });
    expect(tr.overlaps.some((o) => frag.some((x) => o.lo === x.lo && o.hi === x.hi))).toBe(true);
  });

  test('a sparse second stream (60 s, 3 C off), the main stream\'s rows on both sides of each of its rows, across the gap: every row dropped, and the handover decided too', () => {
    const base = handover();
    const t0 = base[gapAt(base)].epoch_s - 125;
    const second = Array.from({ length: 4 }, (_, k) => r(t0 + 60 * k, 12.60, 48.5));   // 2 before the gap, 1 in it, 1 after
    const rows = [...base, ...second].sort((a, b) => a.epoch_s - b.epoch_s);
    const tr = trackInterleave(rows);
    expect(second.map((x) => tr.dropped.has(rows.indexOf(x)))).toEqual([true, true, true, true]);
    expect(pairs(rows, tr).filter((x) => x.rule6 && !x.rule5)).toEqual([]);
    // the sparse row inside the gap sits between the two halves: the handover's span now alternates, and is decided
    const h = pairs(rows, tr).find((x) => x.pairRuns === 2)!;
    expect(h.runs).toBeGreaterThanOrEqual(ALTERNATION_MIN_RUNS);
    expect(tr.overlaps.some((o) => o.lo === h.lo && o.hi === h.hi)).toBe(true);
    const c = candidates(rows);
    expect(second.filter((x) => !covered(c, x.epoch_s))).toEqual([]);
  });

  test('the handover with a temperature step at the junction (0.5 C): not exempted, so decided as v3 did', () => {
    const rows = handover().map((x, k, a) => (k >= gapAt(a) ? { ...x, temp_c: x.temp_c! + 0.5 } : x));
    const tr = trackInterleave(rows);
    const p = pairs(rows, tr);
    expect(p.map((x) => ({ runs: x.runs, rule6: x.rule6 }))).toEqual([{ runs: 2, rule6: false }]);
    expect(tr.overlaps).toHaveLength(1);
    expect(tr.dropped.size).toBe(5);
  });
});
