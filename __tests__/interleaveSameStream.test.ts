/**
 * detectInterleave v3 (OPEN_WORK.md E31, Chris 2026-11-10): a same-stream step is not a second stream.
 *
 * Luke v2.2 (1c8f5733cfae) showed state of charge "withheld": "the last rest is inside a data-quality window
 * that excludes resting voltage (interleaved log streams)". The INTERLEAVED rows came from the spike pass's
 * voltage branch (streamTracker step 3) reading the board's OWN rows - firmware 0.34+ load-edge rows, and quiet
 * voltage steps at its 10 s cadence - as interlopers. streamTracker rule 4 exempts a row whose temperature is a
 * measurement continuous with both neighbours AND whose timing is the board's own sequence. Rule 5 (v3) does the
 * same for step 2: an overlap whose rows together are one firmware sequence with edge rows is one stream.
 *
 * LABELS.
 * - fixtures/interleaveSameStream_2026-11-10.json: PRODUCTION ROWS (bb-read, read-only), classified by hand
 *   from the raw samples (the verdict and the evidence are in each window). In-sample: they are the rows the
 *   rule was written from, so they show the rule does what it says on them, not that it is right elsewhere.
 * - The 733a / 7402 backtest fixtures: the dataset tracker's reference drop sets (streamTracker.test.ts),
 *   here as the evidence that rule 4 exempts none of their interlopers, with the margins it has.
 *
 * Time base: board epochs.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import * as fs from 'fs';
import * as path from 'path';
import {
  KNOWN_ANNOTATIONS, KNOWN_CONTINUATIONS, excludedAt, knownAnnotationRow, knownContinuationRow, type DqAnnotation,
} from '../src/domain/dataQuality';
import {
  SPIKE_PASS_NEIGHBOUR_V, SPIKE_PASS_SAME_STREAM_CADENCE_S, SPIKE_PASS_SAME_STREAM_TEMP_C, SPIKE_PASS_V,
  ONE_STREAM_MAX_EDGE_SHARE, TRACKER_CADENCES_S, TRACKER_QUIET_V_TOL, oneStreamOverlap, sameStreamStep, trackInterleave,
  type TrackRow,
} from '../src/domain/streamTracker';
import { DETECT_INTERLEAVE_VERSION, detectInterleave, trackRowsOf } from '../src/lib/dq/detectInterleave';
import type { DetectorInput, DqSample } from '../src/lib/dq/types';
import { loadFixture } from '../test-support/backtest/load';
import { DQ_BITS } from '../test-support/backtest/types';
import { loadStore, type StoreHarness } from '../test-utils/storeHarness';

type Row = [number, number, number, number | null];
interface Stored { id: string; from_s: number; to_s: number; params: Record<string, number> }
interface Window {
  label: string; device_id: string; verdict: 'same-stream' | 'second-stream'; path: 'spike' | 'overlap'; evidence: string;
  stored: Stored[]; rows: Row[];
}
const FX = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'interleaveSameStream_2026-11-10.json'), 'utf8')) as {
  windows: Window[]; e2e: any;
};

/**
 * The v1 rows judged same-stream from the raw samples (retract.sql retracts exactly these): 16 spike-only
 * windows on cfae and 733a's bench step (rule 4), and cfae 11-06 06:47 - 12 'undecided' rows, all 12.553 V at
 * 31.0-31.2 C, split into two streams by edge rows' cadence restarts (rule 5). Every one has a fixture window.
 */
const FALSE_IDS = [
  '1c8f5733cfae:INTERLEAVED:1793294303', '1c8f5733cfae:INTERLEAVED:1793909022', '1c8f5733cfae:INTERLEAVED:1793914197',
  '1c8f5733cfae:INTERLEAVED:1793914427', '1c8f5733cfae:INTERLEAVED:1793947662', '1c8f5733cfae:INTERLEAVED:1794167343',
  '1c8f5733cfae:INTERLEAVED:1794182329', '1c8f5733cfae:INTERLEAVED:1794207158', '1c8f5733cfae:INTERLEAVED:1794225428',
  '1c8f5733cfae:INTERLEAVED:1794244913', '1c8f5733cfae:INTERLEAVED:1794246805', '1c8f5733cfae:INTERLEAVED:1794264259',
  '1c8f5733cfae:INTERLEAVED:1794269022', '1c8f5733cfae:INTERLEAVED:1794273209', '1c8f5733cfae:INTERLEAVED:1794279813',
  '1c8f5733cfae:INTERLEAVED:1794336430', '1c8f5733cfae:INTERLEAVED:1794339488', '441d644f733a:INTERLEAVED:1793295890',
];

const samplesOf = (rows: Row[]): DqSample[] => rows.map(([epoch_s, volts, amps, temp_c]) => ({ epoch_s, volts, amps, temp_c }));
function input(over: Partial<DetectorInput>): DetectorInput {
  return {
    deviceId: '1c8f5733cfae', fromS: 0, toS: Number.MAX_SAFE_INTEGER, samples: [], cranks: [], linkEvents: [],
    estimator: [], calibration: [], annotations: [], ...over,
  };
}
const r = (epoch_s: number, volts: number, temp_c: number | null, amps = -0.2): TrackRow => ({ epoch_s, volts, amps, temp_c });

describe('rule 4: sameStreamStep (synthetic rows, the rule as written)', () => {
  test('the constants: two sensor LSBs, one second', () => {
    expect(SPIKE_PASS_SAME_STREAM_TEMP_C).toBe(0.13);
    expect(SPIKE_PASS_SAME_STREAM_CADENCE_S).toBe(1);
    expect(DETECT_INTERLEAVE_VERSION).toBe(5);   // 4: rule 6, a handover (interleaveHandover.test.ts); 5: rule 5 load edges (interleaveLoadEdge.test.ts)
    expect(ONE_STREAM_MAX_EDGE_SHARE).toBeCloseTo(1 / 3, 12);
  });

  test('at the cadence or a cadence restart, temperature inside the neighbours\' range: a step of the stream', () => {
    // 10 / 10 s (the board's cadence), 1 / 10 s (an edge row, then the restarted cadence), 10 / 1 s (a row, then an edge row)
    expect(sameStreamStep(r(0, 12.79, 40.0), r(10, 12.77, 40.06), r(20, 12.79, 40.12))).toBe(true);
    expect(sameStreamStep(r(0, 12.79, 40.0), r(1, 12.60, 40.0), r(11, 12.79, 40.06))).toBe(true);
    expect(sameStreamStep(r(0, 12.79, 40.0), r(10, 12.77, 40.0), r(11, 12.79, 40.0))).toBe(true);
    // the 60 s cadence counts too
    expect(sameStreamStep(r(0, 12.60, 20.0), r(60, 12.58, 20.0), r(120, 12.60, 20.0))).toBe(true);
    // 0.13 C outside the range is the limit
    expect(sameStreamStep(r(0, 12.79, 40.0), r(10, 12.77, 40.25), r(20, 12.79, 40.12))).toBe(true);
    expect(sameStreamStep(r(0, 12.79, 40.0), r(10, 12.77, 40.30), r(20, 12.79, 40.12))).toBe(false);
  });

  test('off the board\'s sequence: 2 s from a cadence on both sides is not a step, whatever the temperature', () => {
    expect(sameStreamStep(r(0, 12.79, 40.0), r(2, 12.77, 40.0), r(10, 12.79, 40.0))).toBe(false);
    expect(sameStreamStep(r(0, 12.79, 40.0), r(5, 12.77, 40.0), r(10, 12.79, 40.0))).toBe(false);
    expect(sameStreamStep(r(0, 12.79, 40.0), r(15, 12.77, 40.0), r(60, 12.79, 40.0))).toBe(false);
  });

  test('a temperature that is not a measurement exempts nothing (a boot burst, a frozen or stuck sensor)', () => {
    expect(sameStreamStep(r(0, 12.79, null), r(10, 12.77, 40.0), r(20, 12.79, 40.0))).toBe(false);
    expect(sameStreamStep(r(0, 12.79, 40.0), r(10, 12.77, null), r(20, 12.79, 40.0))).toBe(false);
    expect(sameStreamStep(r(0, 12.79, 40.0), r(10, 12.77, 40.0), r(20, 12.79, null))).toBe(false);
  });

  test('neighbours more than TRACKER_TEMP_TOL_C apart are not one stream to be continuous with', () => {
    expect(sameStreamStep(r(0, 12.79, 30.0), r(10, 12.77, 31.0), r(20, 12.79, 32.0))).toBe(false);
  });

  test('only the voltage branch is exempted: a lone row 5 C off its neighbours is still dropped at the cadence', () => {
    const rows = Array.from({ length: 30 }, (_, k) => r(k * 10, 12.70, 25 + k * 0.01));
    rows[15] = r(150, 12.70, 30.2);
    expect([...trackInterleave(rows).dropped.entries()]).toEqual([[15, 'spike']]);
    // the same row with a continuous temperature and a 30 mV dip: kept
    const quiet = rows.map((x, k) => (k === 15 ? r(150, 12.67, 25.15) : x));
    expect(trackInterleave(quiet).dropped.size).toBe(0);
  });
});

describe('production windows (in-sample: the rows the rule was written from)', () => {
  // ⚠️ 'proposes nothing' on cfae's windows means the whole window; 733a's bench window also holds a real
  // interleave (17:52) inside its context, so there only the stored interval is checked.
  const same = FX.windows.filter((w) => w.verdict === 'same-stream');
  const real = FX.windows.filter((w) => w.verdict === 'second-stream');

  test('the fixture: 15 same-stream windows covering all 18 retracted rows, 10 second-stream windows, every stored row\'s first second present', () => {
    expect(same).toHaveLength(15);
    expect(real).toHaveLength(10);
    expect(same.flatMap((w) => w.stored.map((s) => s.id)).sort()).toEqual([...FALSE_IDS].sort());
    for (const w of FX.windows) for (const s of w.stored) expect(w.rows.some((x) => x[0] === s.from_s)).toBe(true);
    // every same-stream window's rows are FALSE_IDS
    for (const w of same) for (const s of w.stored) expect(FALSE_IDS).toContain(s.id);
    for (const w of real) for (const s of w.stored) expect(FALSE_IDS).not.toContain(s.id);
    // `path` says which step of the v1 detector wrote each stored row: the spike pass, or the overlap decision (step 2).
    // An overlap's 'undecided' rows are step 2's too.
    for (const w of FX.windows) {
      for (const s of w.stored) expect({ id: s.id, path: w.path }).toEqual({ id: s.id, path: s.params.spike > 0 ? 'spike' : 'overlap' });
    }
  });

  test.each(same.filter((w) => w.path === 'spike').map((w) => [w.label, w] as const))('same stream, %s: each stored row starts at a quiet voltage spike by step 3\'s numbers, and v2 proposes nothing', (_l, w) => {
    const rows = trackRowsOf(input({ deviceId: w.device_id, samples: samplesOf(w.rows) }));
    for (const s of w.stored) {
      const k = rows.findIndex((x) => x.epoch_s === s.from_s);
      const [p, x, n] = [rows[k - 1], rows[k], rows[k + 1]];
      // What v1 saw: >12 mV off both neighbours, the same side, the neighbours within 6 mV.
      const d1 = x.volts! - p.volts!;
      const d2 = x.volts! - n.volts!;
      expect(Math.abs(d1)).toBeGreaterThan(SPIKE_PASS_V);
      expect(Math.abs(d2)).toBeGreaterThan(SPIKE_PASS_V);
      expect(d1 > 0).toBe(d2 > 0);
      expect(Math.abs(p.volts! - n.volts!)).toBeLessThan(SPIKE_PASS_NEIGHBOUR_V);
      // What v2 adds: it is a step of the board's own stream.
      expect(sameStreamStep(p, x, n)).toBe(true);
    }
    // Nothing inside the stored intervals is dropped, and no candidate touches them. (733a's bench window
    // reaches the real 17:52 interleave in its context, which is still found: second-stream windows below.)
    const tr = trackInterleave(rows);
    const inStored = (t: number) => w.stored.some((s) => s.from_s <= t && t <= s.to_s);
    expect([...tr.dropped.keys()].filter((i) => inStored(rows[i].epoch_s))).toEqual([]);
    const c = detectInterleave(input({ deviceId: w.device_id, samples: samplesOf(w.rows) }));
    expect(c.filter((x) => w.stored.some((s) => x.from_s <= s.to_s && s.from_s <= x.to_s!))).toEqual([]);
    if (w.device_id === '1c8f5733cfae') expect(c).toEqual([]);
  });

  test.each(real.map((w) => [w.label, w] as const))('second stream, %s: v2 still drops the stored rows\' first and last row and covers them', (_l, w) => {
    const samples = samplesOf(w.rows);
    const rows = trackRowsOf(input({ deviceId: w.device_id, samples }));
    const tr = trackInterleave(rows);
    const c = detectInterleave(input({ deviceId: w.device_id, samples }));
    for (const s of w.stored) {
      for (const t of [s.from_s, s.to_s]) {
        expect({ id: s.id, t, dropped: tr.dropped.has(rows.findIndex((x) => x.epoch_s === t)) }).toEqual({ id: s.id, t, dropped: true });
        expect(c.some((x) => x.from_s <= t && t <= x.to_s!)).toBe(true);
      }
      // `path` is descriptive, and it must stay true to the tracker: step 2 decides an overlap over exactly the windows labelled 'overlap'
      const overlapHere = tr.overlaps.some((o) => o.lo <= s.to_s && s.from_s <= o.hi);
      expect({ id: s.id, overlapHere }).toEqual({ id: s.id, overlapHere: w.path === 'overlap' });
    }
  });

  test('Chris\'s window (11-10 19:42-20:09): the 0.15-0.20 V load-edge dips 1-6 s after a row are kept, with the regular rows around them', () => {
    const w = same.find((x) => x.label.includes('Chris'))!;
    const at = (t: number) => w.rows.find((x) => x[0] === t)!;
    // 19:43:43 12.774, 19:43:44 12.598 (an edge row 1 s later), 19:43:54 12.786 (the cadence restarted from it)
    expect([at(1794339823)[1], at(1794339824)[1], at(1794339834)[1]]).toEqual([12.774, 12.598, 12.786]);
    const rows = trackRowsOf(input({ samples: samplesOf(w.rows) }));
    const tr = trackInterleave(rows);
    expect(tr.dropped.size).toBe(0);
  });
});

/* ----------------------------------------------------------------------- *
 * Rule 5: an overlap that is one firmware sequence with edge rows
 * ----------------------------------------------------------------------- */

describe('rule 5: oneStreamOverlap', () => {
  const seq = (gaps: number[], t0 = 1000, temp = 31.1, v = 12.553) => {
    const out = [r(t0, v, temp)];
    for (const g of gaps) out.push(r(out[out.length - 1].epoch_s + g, v, temp));
    return out;
  };

  test('synthetic: the cadence with edge rows restarting it is one stream; a 4 s or 6 s phase, a missing row, an edge row at the end, or too many edge rows is not', () => {
    // 10 s rows, edge rows 1 s and 6 s after a row, each followed by 10 s from it: 3 edge rows of 13
    const one = seq([10, 1, 10, 10, 11, 10, 6, 10, 10, 1, 9, 10]);
    expect(oneStreamOverlap(one, 0, 1e9)).toBe(true);
    expect(oneStreamOverlap(seq([10, 4, 6, 4, 6, 10]), 0, 1e9)).toBe(false);   // a second stream 4 s off
    expect(oneStreamOverlap(seq([10, 10, 20, 10]), 0, 1e9)).toBe(false);      // a gap of two cadences
    expect(oneStreamOverlap(seq([10, 10, 10, 1]), 0, 1e9)).toBe(false);       // an edge row whose restart is not seen
    // a second stream 1 s behind, every row: the edge-row share is about a half
    expect(oneStreamOverlap(seq([1, 9, 1, 9, 1, 9, 1, 9, 1, 9]), 0, 1e9)).toBe(false);
  });

  test('synthetic: one sequence, but not continuous - a temperature step, a voltage step, or no temperature - is not one stream', () => {
    const one = seq([10, 1, 10, 10, 10]);
    expect(oneStreamOverlap(one.map((x, k) => (k === 3 ? { ...x, temp_c: 31.4 } : x)), 0, 1e9)).toBe(false);
    expect(oneStreamOverlap(one.map((x, k) => (k === 3 ? { ...x, volts: 12.6 } : x)), 0, 1e9)).toBe(false);
    expect(oneStreamOverlap(one.map((x, k) => (k === 3 ? { ...x, temp_c: null } : x)), 0, 1e9)).toBe(false);
  });

  test('synthetic: a valid-looking sequence whose EVERY temperature is null is not one stream (null - null is 0: only the measured-temperature guard stops it)', () => {
    // A single null is caught by the temperature step (null - 31.1 is a big number); a run of them is not: 0 - 0 passes the 0.13 C test.
    // Real overlaps are all-null (733a 10-21 01:43: 22 of 22 rows; 10-22 01:14: 6 of 6).
    const one = seq([10, 1, 10, 10, 11, 10, 6, 10, 10, 1, 9, 10]);
    expect(oneStreamOverlap(one, 0, 1e9)).toBe(true);   // the control: the same rows with their temperature
    expect(oneStreamOverlap(one.map((x) => ({ ...x, temp_c: null })), 0, 1e9)).toBe(false);
    expect(oneStreamOverlap(one.map((x) => ({ ...x, temp_c: NaN })), 0, 1e9)).toBe(false);   // not a measurement either
    expect(oneStreamOverlap(seq([10, 10, 10, 10]).map((x) => ({ ...x, temp_c: null })), 0, 1e9)).toBe(false);   // no edge row to blame
  });

  test('synthetic: rows 2 s off the cadence are not one stream - a row 2 s after the last then one 8 s after it, a row 12 s late - at one V and T with an edge share under 1/3', () => {
    expect(oneStreamOverlap(seq([10, 10, 10, 10, 10, 10, 10, 10, 10]), 0, 1e9)).toBe(true);   // the control: the same rows on the cadence
    // 2 s / 8 s: a second stream's phase. A tolerance of 2 s or more would read the 2 s row as an edge row (the next is 8 s after it)
    // and the 8 s row as the cadence: one edge row in 10, share 0.1, accepted.
    expect(oneStreamOverlap(seq([10, 10, 10, 2, 8, 10, 10, 10, 10]), 0, 1e9)).toBe(false);
    // 12 s and 13 s: 2 s and 3 s late (a firmware row lands 9-11 s after the last). A tolerance of 2 s, or of 3 s, would accept them.
    expect(oneStreamOverlap(seq([10, 10, 10, 12, 10, 10, 10, 10, 10]), 0, 1e9)).toBe(false);
    expect(oneStreamOverlap(seq([10, 10, 10, 13, 10, 10, 10, 10, 10]), 0, 1e9)).toBe(false);
    // 0 s: two rows in one second is not an edge row (the firmware's are >= 1.1 s after the row before), whatever follows it
    expect(oneStreamOverlap(seq([10, 10, 10, 0, 10, 10, 10, 10, 10]), 0, 1e9)).toBe(false);
  });

  test('synthetic: the edge share limit is 1/3 and inclusive - 2 edge rows in 6 is one stream, 2 in 5 (0.4) and 3 in 8 (0.375) are not', () => {
    // each edge row is 1 s after a row, and the cadence restarts from it
    expect(oneStreamOverlap(seq([1, 10, 1, 10, 10]), 0, 1e9)).toBe(true);                 // 2 / 6 = 1/3: on the limit
    expect(oneStreamOverlap(seq([1, 10, 1, 10, 10, 1, 10, 10]), 0, 1e9)).toBe(true);      // 3 / 9 = 1/3
    expect(oneStreamOverlap(seq([1, 10, 1, 10]), 0, 1e9)).toBe(false);                    // 2 / 5 = 0.4
    expect(oneStreamOverlap(seq([1, 10, 1, 10, 1, 10, 10]), 0, 1e9)).toBe(false);         // 3 / 8 = 0.375
  });

  test('cfae 11-06 06:47-06:49 (production): v3 drops none of the 12 rows v1 marked undecided, and decides no overlap there', () => {
    const w = FX.windows.find((x) => x.verdict === 'same-stream' && x.path === 'overlap')!;
    expect(w.stored.map((s) => s.id)).toEqual(['1c8f5733cfae:INTERLEAVED:1793947662']);
    const rows = trackRowsOf(input({ samples: samplesOf(w.rows) }));
    const s0 = w.stored[0];
    expect(rows.filter((x) => x.epoch_s >= s0.from_s && x.epoch_s <= s0.to_s)).toHaveLength(14);   // 4 of them edge rows
    // the whole stored interval, read as one sequence
    expect(oneStreamOverlap(rows, s0.from_s, s0.to_s)).toBe(true);
    const tr = trackInterleave(rows);
    expect(tr.overlaps).toEqual([]);
    expect(tr.dropped.size).toBe(0);
    expect(detectInterleave(input({ samples: samplesOf(w.rows) }))).toEqual([]);
  });

  test('every real second-stream window still decides its overlaps, and no real window is one sequence', () => {
    for (const w of FX.windows.filter((x) => x.verdict === 'second-stream')) {
      const rows = trackRowsOf(input({ deviceId: w.device_id, samples: samplesOf(w.rows) }));
      for (const s of w.stored) expect({ id: s.id, one: oneStreamOverlap(rows, s.from_s, s.to_s) }).toEqual({ id: s.id, one: false });
    }
  });
});

/* ----------------------------------------------------------------------- *
 * The backtest boards: rule 4 exempts none of the dataset tracker's interlopers
 * ----------------------------------------------------------------------- */

/** The known annotations and continuations of a backtest board, as rows (the dataset's own seeds). */
const seedsOf = (dev: string): DqAnnotation[] => [
  ...KNOWN_ANNOTATIONS.filter((k) => k.device_id === dev).map((k) => knownAnnotationRow(k, 1)),
  ...KNOWN_CONTINUATIONS.filter((k) => k.device_id === dev).map((k) => knownContinuationRow(k, 1)),
];

describe('733a / 7402 reference rows: rule 4 exempts none, and the margins it has', () => {
  const boards = [['441d644f733a', '441d644f733a_20260929_20261020'], ['441d644f7402', '441d644f7402_20260925_20261002']] as const;
  const measured = boards.map(([dev, name]) => {
    const fx = loadFixture(name).samples.slice().sort((a, b) => a.board_epoch_s - b.board_epoch_s);
    const samples: DqSample[] = fx.map((s) => ({ epoch_s: s.board_epoch_s, volts: s.volts as number, amps: s.amps as number, temp_c: s.temp_raw }));
    const ref = fx.map((s) => (s.dq & DQ_BITS.INTERLEAVED) !== 0);
    const rows = trackRowsOf(input({ deviceId: dev, samples, annotations: seedsOf(dev) }));
    const tr = trackInterleave(rows);
    // Round 1 of the spike pass: the live rows are the tracked rows no overlap decision dropped.
    const live = rows.map((_, i) => i).filter((i) => tr.streamOf[i] >= 0 && tr.dropped.get(i) !== 'overlap' && tr.dropped.get(i) !== 'undecided');
    const spikes = live.map((i, k) => ({ i, k })).filter(({ i, k }) => tr.dropped.get(i) === 'spike' && k > 0 && k < live.length - 1)
      .map(({ i, k }) => ({ i, ref: ref[i], p: rows[live[k - 1]], x: rows[i], n: rows[live[k + 1]] }));
    return { dev, spikes, dropped: tr.dropped.size, rows, ref, tr };
  });
  const cadenceMiss = (dt: number) => Math.min(...TRACKER_CADENCES_S.map((c) => Math.abs(dt - c)));
  const tempOut = (p: TrackRow, x: TrackRow, n: TrackRow) => (p.temp_c == null || x.temp_c == null || n.temp_c == null ? null
    : Math.max(0, Math.min(p.temp_c, n.temp_c) - x.temp_c, x.temp_c - Math.max(p.temp_c, n.temp_c)));

  // 733a: 25 reference spike rows plus 2 the port adds (10-18 02:53, not reference rows); 7402: 64 reference rows.
  test('every spike-pass row on both boards (733a 25 + 2 non-reference, 7402 64) is not a same-stream step', () => {
    expect(measured.map((m) => m.spikes.length)).toEqual([27, 64]);
    for (const m of measured) for (const s of m.spikes) expect(sameStreamStep(s.p, s.x, s.n)).toBe(false);
  });

  test('rule 5 decides none of their overlaps: the drop sets stay 229 / 2,068, with 7402\'s second 60 s stream (09-26 02:43-03:10, 0.00-0.31 C off, a 4-6 s phase) still dropped', () => {
    expect(measured.map((m) => m.dropped)).toEqual([229, 2068]);
    const f = measured[1];
    const inWin = f.rows.map((x, i) => ({ x, i })).filter(({ x, i }) => f.ref[i] && x.epoch_s >= 1790390580 && x.epoch_s <= 1790392230);
    expect(inWin.length).toBeGreaterThan(10);
    expect(inWin.filter(({ i }) => !f.tr.dropped.has(i))).toEqual([]);
    // every reference row on both boards is still dropped
    for (const m of measured) expect(m.ref.map((x, i) => x && !m.tr.dropped.has(i)).filter(Boolean)).toEqual([]);
  });

  test('timing that matches the board\'s sequence: every such interloper is 1.12 C or more outside its neighbours\' range', () => {
    const t = measured.flatMap((m) => m.spikes).filter((s) => s.ref
      && Math.min(cadenceMiss(s.x.epoch_s - s.p.epoch_s), cadenceMiss(s.n.epoch_s - s.x.epoch_s)) <= SPIKE_PASS_SAME_STREAM_CADENCE_S)
      .map((s) => tempOut(s.p, s.x, s.n)!);
    expect(t.length).toBeGreaterThanOrEqual(15);
    expect(Math.min(...t)).toBeCloseTo(1.12, 2);   // 7402 09-27 14:44:36, 1 s after a row and 9 s before the next
  });

  test('a temperature within 0.5 C of the neighbours\' range (4 x the tolerance): every such interloper is 2 s or more from a cadence on both sides', () => {
    const t = measured.flatMap((m) => m.spikes).filter((s) => s.ref && tempOut(s.p, s.x, s.n) != null && tempOut(s.p, s.x, s.n)! <= 0.5)
      .map((s) => Math.min(cadenceMiss(s.x.epoch_s - s.p.epoch_s), cadenceMiss(s.n.epoch_s - s.x.epoch_s)));
    expect(t.length).toBeGreaterThanOrEqual(15);   // 7402's second 60 s stream on 09-26 02:48-03:10, and 09-27 14:44:57
    expect(Math.min(...t)).toBe(2);   // 7402 09-27 14:44:57: 2 s after a row, 8 s before the next, 0.25 C out
  });
});

/* ----------------------------------------------------------------------- *
 * Rule 5's legs on the two real second streams it must not accept
 * ----------------------------------------------------------------------- */

describe('rule 5: which leg rejects a real second stream (733a 10-01, 7402 09-26)', () => {
  // Rule 5 is the AND of four legs: a measured temperature, continuity (0.13 C, 30 mV), the cadence, the edge share. Each
  // real stream below fails exactly one, and passes the other three; the verdict is false for it alone. The WHICH is shown by
  // changing only that leg's input: restore it and rule 5 accepts the rows, so the other legs pass; keep it and it does not.
  const load = (dev: string, name: string, lo: number, hi: number) => {
    const fx = loadFixture(name).samples.slice().sort((a, b) => a.board_epoch_s - b.board_epoch_s);
    const samples: DqSample[] = fx.map((s) => ({ epoch_s: s.board_epoch_s, volts: s.volts as number, amps: s.amps as number, temp_c: s.temp_raw }));
    const rows = trackRowsOf(input({ deviceId: dev, samples, annotations: seedsOf(dev) }));
    const tr = trackInterleave(rows);
    const win = rows.filter((x) => x.epoch_s >= lo && x.epoch_s <= hi);
    const gaps = win.slice(1).map((x, k) => x.epoch_s - win[k].epoch_s);
    const steps = win.slice(1).map((x, k) => ({ dT: Math.abs(x.temp_c! - win[k].temp_c!), dV: Math.abs(x.volts! - win[k].volts!) }));
    const dropped = rows.flatMap((x, i) => (x.epoch_s >= lo && x.epoch_s <= hi && tr.dropped.has(i) ? [tr.dropped.get(i)!] : []));
    return { rows, tr, win, gaps, maxDT: Math.max(...steps.map((x) => x.dT)), maxDV: Math.max(...steps.map((x) => x.dV)), dropped };
  };
  /** The window's rows with some fields replaced (every other row as it was). */
  const withIn = (rows: TrackRow[], lo: number, hi: number, over: Partial<TrackRow>) => rows.map((x) => (x.epoch_s >= lo && x.epoch_s <= hi ? { ...x, ...over } : x));

  test('733a 2026-10-01 01:57:23-01:58:34: a stream 1 s before the main one passes the cadence and share legs; only continuity rejects it (3.06 C, 82 mV)', () => {
    const [lo, hi] = [1790819843, 1790819914];
    const { rows, tr, win, gaps, maxDT, maxDV, dropped } = load('441d644f733a', '441d644f733a_20260929_20261020', lo, hi);
    // The shape: 11 rows, a row 1 s after a main-stream row three times (12.715 V, 44-45 C, 1 s before 12.79 V, 47 C), each followed by 9-10 s.
    // Every gap is the cadence (+/- 1 s) or an edge row; 3 edge rows of 11 is a share of 0.273, under the limit.
    expect(gaps).toEqual([1, 9, 1, 9, 1, 10, 10, 10, 10, 10]);
    expect(3 / win.length).toBeLessThan(ONE_STREAM_MAX_EDGE_SHARE);
    // Not one stream: the tracker decides this overlap, and the rows of the stream it discards are dropped.
    expect(tr.overlaps.filter((o) => o.lo === lo && o.hi === hi)).toHaveLength(1);
    expect(oneStreamOverlap(rows, lo, hi)).toBe(false);
    expect(dropped).toEqual(Array(8).fill('overlap'));
    // The continuity leg: 3.06 C against 0.13 and 82 mV against 30.
    expect(maxDT).toBeCloseTo(3.06, 2);
    expect(maxDV).toBeCloseTo(0.082, 3);
    expect(maxDT).toBeGreaterThan(SPIKE_PASS_SAME_STREAM_TEMP_C);
    expect(maxDV).toBeGreaterThan(TRACKER_QUIET_V_TOL);
    // Which leg: the same rows, same times, with temperature and voltage made continuous, are one stream - so timing and share pass.
    expect(oneStreamOverlap(withIn(rows, lo, hi, { temp_c: 47, volts: 12.77 }), lo, hi)).toBe(true);
    // ...and either half of continuity alone still rejects it.
    expect(oneStreamOverlap(withIn(rows, lo, hi, { temp_c: 47 }), lo, hi)).toBe(false);      // the voltage step
    expect(oneStreamOverlap(withIn(rows, lo, hi, { volts: 12.77 }), lo, hi)).toBe(false);    // the temperature step
  });

  test('7402 2026-09-26 00:33:58-00:34:23: a stream continuous in V and T (0.12 C, 18 mV) passes continuity; only its 5 s phase (the cadence leg) rejects it', () => {
    const [lo, hi] = [1790382838, 1790382863];
    const { rows, tr, win, gaps, maxDT, maxDV, dropped } = load('441d644f7402', '441d644f7402_20260925_20261002', lo, hi);
    // Two 10 s streams 5 s apart: six rows, every gap 5 s, no edge row.
    expect(gaps).toEqual([5, 5, 5, 5, 5]);
    // The continuity leg passes, close to the limit on temperature: 0.12 C against 0.13, 18 mV against 30.
    expect(maxDT).toBeCloseTo(0.12, 2);
    expect(maxDV).toBeCloseTo(0.018, 3);
    expect(maxDT).toBeLessThanOrEqual(SPIKE_PASS_SAME_STREAM_TEMP_C);
    expect(maxDV).toBeLessThanOrEqual(TRACKER_QUIET_V_TOL);
    // Not one stream: the tracker decides this overlap (too few rows to choose a stream, so all six are marked 'undecided').
    expect(tr.overlaps.filter((o) => o.lo === lo && o.hi === hi)).toHaveLength(1);
    expect(oneStreamOverlap(rows, lo, hi)).toBe(false);
    expect(win).toHaveLength(6);
    expect(dropped).toEqual(Array(6).fill('undecided'));
    // Which leg: the same rows, same temperature and voltage, on a 10 s cadence are one stream - so continuity and share pass.
    const retimed = win.map((x, k) => ({ ...x, epoch_s: lo + 10 * k }));
    expect(oneStreamOverlap(retimed, lo, lo + 50)).toBe(true);
    // ...and the phase is the whole of it: rows alternately 1 s late (gaps 11 / 9) are still the cadence, 2 s late (12 / 8) are not.
    expect(oneStreamOverlap(win.map((x, k) => ({ ...x, epoch_s: lo + 10 * k + (k % 2) })), lo, lo + 51)).toBe(true);
    expect(oneStreamOverlap(win.map((x, k) => ({ ...x, epoch_s: lo + 10 * k + 2 * (k % 2) })), lo, lo + 52)).toBe(false);
  });
});

/* ----------------------------------------------------------------------- *
 * How "this row was wrong" is said: retracted_at, and which value
 * ----------------------------------------------------------------------- */

describe('retracting a stored INTERLEAVED row (retract.sql sets retracted_at to the time of the retraction)', () => {
  const w = FX.windows.find((x) => x.label.startsWith('cfae 11-03 20:10'))!;
  const samples = samplesOf(w.rows);
  const stored = (retracted_at: number | null): DqAnnotation[] => w.stored.map((s) => ({
    id: s.id, device_id: w.device_id, kind: 'INTERLEAVED', from_s: s.from_s, to_s: s.to_s, source: 'detector',
    detector: 'detectInterleave', detector_version: 1, params: s.params, note: null,
    retracted_at: retracted_at == null ? null : retracted_at === -1 ? s.from_s : retracted_at, created_at: 1, updated_at: 1,
  }));
  const NOW_S = 1_794_350_000;
  const purposes = ['time', 'temperature', 'current', 'charge', 'ocv'] as const;

  test('live: it excludes every purpose INTERLEAVED lists, over its whole interval', () => {
    const a = stored(null);
    for (const s of w.stored) for (const p of purposes) expect(excludedAt(a, w.device_id, s.from_s, p)).toBe(true);
  });

  test('retracted_at = now (after to_s): it excludes nothing, BEFORE retracted_at included - a retracted row is not a window', () => {
    const a = stored(NOW_S);
    for (const s of w.stored) {
      for (const t of [s.from_s, s.to_s]) for (const p of purposes) expect(excludedAt(a, w.device_id, t, p)).toBe(false);
    }
  });

  // Candidates over the two stored rows (the window's context also holds cfae 11-03 20:01, a third real row).
  const over = (c: ReturnType<typeof detectInterleave>) => c.filter((x) => w.stored.some((s) => x.from_s <= s.to_s && s.from_s <= x.to_s!));

  test('retracted_at = now: a detector that still finds the rows (v1 on a phone not yet updated, re-judging) writes nothing over them', () => {
    // This window is a real second stream, so v2 still drops its rows: the same position a v1 phone is in over a
    // false window. The retraction judges up to min(to_s, retracted_at) = to_s (judgedSpan), so nothing is proposed.
    expect(over(detectInterleave(input({ deviceId: w.device_id, samples }))).length).toBeGreaterThan(0);
    expect(over(detectInterleave(input({ deviceId: w.device_id, samples, annotations: stored(null) })))).toEqual([]);
    expect(over(detectInterleave(input({ deviceId: w.device_id, samples, annotations: stored(NOW_S) })))).toEqual([]);
  });

  test('retracted_at = from_s would be WRONG: it judges one second, and the same detector writes a new live row over the rest', () => {
    const a = stored(-1);
    for (const s of w.stored) for (const p of purposes) expect(excludedAt(a, w.device_id, s.from_s, p)).toBe(false);
    const c = over(detectInterleave(input({ deviceId: w.device_id, samples, annotations: a })));
    expect(c.length).toBeGreaterThan(0);
    expect(c.every((x) => w.stored.some((s) => s.from_s < x.from_s && x.from_s <= s.to_s))).toBe(true);
    // ...and that new row excludes the window again
    expect(excludedAt([...a, ...c.map((x) => ({ ...a[0], id: `x:${x.from_s}`, from_s: x.from_s, to_s: x.to_s, retracted_at: null }))],
      w.device_id, c[0].from_s, 'ocv')).toBe(true);
  });
});

/* ----------------------------------------------------------------------- *
 * End to end: Luke's car, the home card's charge figure
 * ----------------------------------------------------------------------- */

describe('end to end on Luke v2.2\'s real rows at 2026-11-10 20:45Z (in-sample)', () => {
  let h: StoreHarness;
  afterEach(async () => { await h?.dispose(); jest.restoreAllMocks(); });
  const E = FX.e2e;
  const DEV = E.device.device_id as string;
  const RETRACTED_AT = E.now_s + 600;

  async function card(retract: boolean) {
    jest.spyOn(Date, 'now').mockReturnValue(E.now_s * 1000);
    h = loadStore();
    const DB = h.DB;
    const vid = await DB.createVehicle({ name: 'Luke v2.2' });
    await DB.createBattery({ vehicle_id: vid, ...E.battery });
    await DB.upsertDevice({ device_id: DEV, vehicle_id: vid, transport: 'ble', peripheral_id: 'p1', last_seen_at: E.now_s - 30, firmware: E.device.firmware });
    await DB.insertSamples(DEV, E.samples.map((x: any[]) => ({ epochS: x[0], volts: x[1], amps: x[2], tempC: x[3], soc: x[4] })));
    for (const o of E.ocv) {
      await DB.recordOcv(DEV, { epochS: o.epoch_s, volts: o.volts, tempC: o.temp_c, soc: o.soc, restedS: o.rested_s, socMethod: o.soc_method, firmware: o.firmware }, 0);
    }
    await DB.insertCloudEstimatorStates(E.estimator.map((x: any) => ({
      ...x, anchored: x.anchored ? 1 : 0, park_open: x.park_open == null ? null : (x.park_open ? 1 : 0),
      park_rest_net: x.park_rest_net == null ? null : (x.park_rest_net ? 1 : 0),
    })));
    const { measuredRInt } = require('../src/device/contract');
    await DB.insertCranks(DEV, null, E.cranks.map((c: any) => ({
      seq: c.seq, uptimeMs: c.uptime_ms, epochS: c.epoch_s, vRest: c.v_rest, vMin: c.v_min, iPeak: c.i_peak,
      durationMs: c.duration_ms, rInt: measuredRInt(c.r_int), ccaEst: c.cca_est, tempC: c.temp_c, sampleCount: c.sample_count,
      flags: c.flags, bucketMs: c.bucket_ms ?? null, prePoints: c.pre_points ?? 0, vMax: c.v_max ?? null, iMax: c.i_max ?? null,
      iAtVmin: c.i_at_vmin ?? null, tVminMs: c.t_vmin_ms ?? null, tIpeakMs: c.t_ipeak_ms ?? null,
      tRecoverMs: c.t_recover_ms ?? null, tCatchMs: c.t_catch_ms ?? null,
    })));
    await DB.insertCloudCalibrations(E.calibration);
    // As the phone pulls them (sync.ts pullAccuracyTables), with retract.sql applied in the cloud or not.
    await DB.insertPulledAnnotations(E.annotations.map((a: any) => (retract && FALSE_IDS.includes(a.id)
      ? { ...a, retracted_at: RETRACTED_AT, updated_at: RETRACTED_AT } : a)));
    let written = 0;
    if (retract) {
      // The phone's own detectors (v2) over every row it holds: they must not put a window back.
      const dq = require('../src/lib/dq');
      const run = await dq.runDetectors(DEV, { fromS: 0 });
      expect(run.failed).toEqual([]);
      written = (await DB.listAnnotations(DEV)).filter((a: DqAnnotation) => a.kind === 'INTERLEAVED' && a.detector_version === 2).length;
    }
    await h.useApp.getState().refreshFleet();
    const f = h.useApp.getState().fleet[0];
    const { chargeFigure } = require('../src/domain/estimation');
    const { stopForReading } = require('../src/domain/socCharge');
    const { gaugeView } = require('../src/domain/vehicleView');
    // The home card's arguments, verbatim ((tabs)/index.tsx VehicleCard; alertInputs.chargeAlertInputs).
    const ci = f.chargeInputs ?? null;
    const ls = f.lastSample;
    const charge = chargeFigure({
      socState: f.socState,
      reading: ls ? { epochS: ls.epoch_s, volts: ls.volts, amps: ls.amps, tempC: ls.temp_c, tempValid: f.tempValid !== false } : null,
      stopS: ls ? stopForReading(ci?.stop, ls.epoch_s) : null,
      board: ci?.board ?? null,
      lastRest: f.lastRest ? { volts: f.lastRest.volts, tempC: f.lastRest.tempC, ageS: E.now_s - f.lastRest.epochS,
        restedS: f.lastRest.restedS ?? null, drivenSince: f.lastRest.drivenSince === true, excluded: f.lastRest.excluded ?? null } : null,
      chemistry: f.battery?.chemistry ?? 0, nowS: E.now_s, battery: f.battery, cal: ci?.cal ?? { deviceId: DEV },
    });
    const live = (await DB.listAnnotations(DEV)).filter((a: DqAnnotation) => a.kind === 'INTERLEAVED');
    return { f, charge, gauge: gaugeView(charge.q), live, written };
  }

  test('as stored today: the last rest (17 h, 11-10 01:03-18:25Z) is withheld for "interleaved log streams"', async () => {
    const { f, charge, live } = await card(false);
    expect(live).toHaveLength(29);
    expect(f.lastRest!.epochS).toBe(1794335139);   // 18:25:39Z, rested 62,522 s
    expect(f.lastRest!.excluded).toBe('inside a data-quality window that excludes resting voltage (interleaved log streams)');
    expect(charge.pct).toBeNull();
    expect(charge.q.tier).toBe('withheld');
    expect(charge.q.reason).toBe('the last rest is inside a data-quality window that excludes resting voltage (interleaved log streams)');
  }, 60_000);

  test('the 17 false rows retracted (retracted_at after their to_s) and v2 run over every row: the same rest gives a figure, Rough', async () => {
    const { f, charge, gauge, live, written } = await card(true);
    expect(written).toBe(0);                       // v2 wrote no INTERLEAVED row back
    expect(live).toHaveLength(12);                 // the 12 real (or unclear) rows on this board stay live
    expect(f.lastRest!.epochS).toBe(1794335139);
    expect(f.lastRest!.volts).toBeCloseTo(12.632, 3);
    expect(f.lastRest!.excluded ?? null).toBeNull();
    expect(charge.kind).toBe('last-rest');
    expect(charge.pct).toBe(98);
    expect(charge.q.tier).toBe('rough');
    expect(charge.q.reason).toBe('only one observation');
    expect(gauge.label).toBe('≈100%');
  }, 60_000);
});
