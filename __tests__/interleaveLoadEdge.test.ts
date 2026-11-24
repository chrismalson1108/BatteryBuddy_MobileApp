/**
 * detectInterleave v5 (OPEN_WORK.md E44/E45): a parked load flapping at the classifier's 0.5 A, with the firmware's
 * edge rows 1 s after a cadence row, is one stream - E31's pattern, which v4 still flagged twice.
 *
 * LABELS (fixtures/interleaveLoadEdge_2026-11-20.json, PRODUCTION ROWS, read-only bb-read, pulled 2026-11-20):
 * - 'one-stream': the two stored v4 rows the E44 verifier classified FALSE from the raw rows -
 *   1c8f5733cfae:INTERLEAVED:1794894784 (11-17 05:53:04-05:54:37, 5 'overlap') and
 *   1c8f5733ce4a:INTERLEAVED:1794697181 (11-14 22:59:41-23:01:02, 8 'undecided'). In-sample: v5 was written from them.
 * - 'two-streams': the two the verifier classified REAL - 1c8f5733cfae:INTERLEAVED:1795185617 (11-20 14:40:17) and
 *   1c8f5733cfae:INTERLEAVED:1794241793 (11-09 16:29:53): a SetTime stepped the clock back 55 s / 31 s while
 *   charging, and two temperature series alternate 2 s apart. They must stay decided.
 * The full-history comparison (every board, whole and in truncated views: only the two false windows change) was run
 * over every row in the cloud and is recorded in streamTracker.ts ("LOAD EDGES") and the PR; the reference boards'
 * drop sets (733a 229, 7402 2,068) are pinned by interleaveHandover.test.ts and interleaveSameStream.test.ts.
 *
 * Time base: board epochs.
 */
import * as fs from 'fs';
import * as path from 'path';
import {
  ONE_STREAM_LOAD_GAP_MAX_S, TRACKER_LOAD_EDGE, oneStreamOverlap, trackInterleave, type TrackRow,
} from '../src/domain/streamTracker';
import { REST } from '../src/domain/chemistry';
import { DETECT_INTERLEAVE_VERSION, detectInterleave } from '../src/lib/dq/detectInterleave';
import type { DqAnnotation } from '../src/domain/dataQuality';
import type { DetectorInput, DqSample } from '../src/lib/dq/types';

type Row = [number, number, number, number | null];
interface Win {
  label: string; verdict: 'one-stream' | 'two-streams'; device_id: string; samples: Row[];
  stored: (DqAnnotation & { params: Record<string, number> })[];
}
const FX = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'interleaveLoadEdge_2026-11-20.json'), 'utf8')) as { windows: Win[] };
const win = (id: string) => FX.windows.find((w) => w.stored.some((a) => a.id === id))!;
const rowsOf = (w: Win): TrackRow[] => w.samples.map(([epoch_s, volts, amps, temp_c]) => ({ epoch_s, volts, amps, temp_c }));
const samplesOf = (w: Win): DqSample[] => w.samples.map(([epoch_s, volts, amps, temp_c]) => ({ epoch_s, volts, amps, temp_c }));
function input(w: Win, over: Partial<DetectorInput> = {}): DetectorInput {
  return {
    deviceId: w.device_id, fromS: 0, toS: Number.MAX_SAFE_INTEGER, samples: samplesOf(w), cranks: [], linkEvents: [],
    estimator: [], calibration: [], annotations: [], ...over,
  };
}
/** Rows the tracker drops inside the stored row's interval. */
function droppedIn(rows: readonly TrackRow[], lo: number, hi: number): number[] {
  const tr = trackInterleave(rows);
  return [...tr.dropped.keys()].map((i) => rows[i].epoch_s).filter((t) => t >= lo && t <= hi).sort((a, b) => a - b);
}

const FALSE_CFAE = '1c8f5733cfae:INTERLEAVED:1794894784';
const FALSE_CE4A = '1c8f5733ce4a:INTERLEAVED:1794697181';
const REAL = ['1c8f5733cfae:INTERLEAVED:1795185617', '1c8f5733cfae:INTERLEAVED:1794241793'];

describe('the fixture', () => {
  test('four production windows, each holding the stored v4 (or v1) row it was pulled for', () => {
    expect(FX.windows).toHaveLength(4);
    const ids = FX.windows.flatMap((w) => w.stored.map((a) => a.id));
    for (const id of [FALSE_CFAE, FALSE_CE4A, ...REAL]) expect(ids).toContain(id);
    expect(win(FALSE_CFAE).stored.find((a) => a.id === FALSE_CFAE)).toMatchObject({ detector_version: 4, to_s: 1794894877, params: { overlap: 5 } });
    expect(win(FALSE_CE4A).stored.find((a) => a.id === FALSE_CE4A)).toMatchObject({ detector_version: 4, to_s: 1794697262, params: { undecided: 8 } });
    expect(win(FALSE_CFAE).verdict).toBe('one-stream');
    expect(win(FALSE_CE4A).verdict).toBe('one-stream');
    for (const id of REAL) expect(win(id).verdict).toBe('two-streams');
  });

  test('the detector is version 5; the load-edge constants: 21 s, the rest current', () => {
    expect(DETECT_INTERLEAVE_VERSION).toBe(5);
    expect(ONE_STREAM_LOAD_GAP_MAX_S).toBe(21);
    expect(TRACKER_LOAD_EDGE).toEqual({ ONE_STREAM_LOAD_GAP_MAX_S: 21, PARKED_LOAD_A: REST.currentThresholdA });
    expect(REST.currentThresholdA).toBe(0.5);
  });
});

describe('the two false rows: one stream, nothing dropped (production, in-sample)', () => {
  test.each([[FALSE_CFAE], [FALSE_CE4A]])('%s: v5 drops no row in it and proposes no INTERLEAVED candidate there', (id) => {
    const w = win(id);
    const a = w.stored.find((x) => x.id === id)!;
    expect(droppedIn(rowsOf(w), a.from_s, a.to_s!)).toEqual([]);
    const cands = detectInterleave(input(w));
    expect(cands.filter((c) => c.from_s <= a.to_s! && (c.to_s ?? Infinity) >= a.from_s)).toEqual([]);
  });

  test.each([[FALSE_CFAE], [FALSE_CE4A]])('%s: the phone\'s incremental view - judged as rows arrive, v5 never drops a row in it', (id) => {
    const w = win(id);
    const a = w.stored.find((x) => x.id === id)!;
    const rows = rowsOf(w);
    for (let n = 1; n <= rows.length; n++) {
      if (rows[n - 1].epoch_s < a.from_s) continue;
      expect(droppedIn(rows.slice(0, n), a.from_s, a.to_s!)).toEqual([]);
    }
  });

  test('cfae 05:53: v4\'s miss was the overlap\'s last row - an edge row whose restarted cadence lies past hi', () => {
    const rows = rowsOf(win(FALSE_CFAE));
    const lo = 1794894784; // 05:53:04
    const hi = 1794894877; // 05:54:37, an edge row 1 s after 05:54:36
    const at = (t: number) => rows.findIndex((r) => r.epoch_s === t);
    expect(rows[at(hi)].epoch_s - rows[at(hi) - 1].epoch_s).toBe(1);
    expect(rows[at(hi) + 1].epoch_s - rows[at(hi)].epoch_s).toBe(9);   // 05:54:46, the cadence restarted from it
    expect(oneStreamOverlap(rows, lo, hi)).toBe(true);
    // Without the row after hi the edge row is unexplained, which is what v4 saw.
    expect(oneStreamOverlap(rows.filter((r) => r.epoch_s <= hi), lo, hi)).toBe(false);
  });

  test('ce4a 23:00: a load on at 23:00:04 (-1.4 A), the next rows 19 s and 5 s later - steps at a load edge', () => {
    const rows = rowsOf(win(FALSE_CE4A));
    const get = (t: number) => rows.find((r) => r.epoch_s === t)!;
    expect(get(1794697202).amps).toBe(-0.4);    // 23:00:02, quiet
    expect(get(1794697204).amps).toBe(-1.4);    // 23:00:04, the load
    expect(1794697223 - 1794697204).toBe(19);   // 23:00:23, off the cadence, within ONE_STREAM_LOAD_GAP_MAX_S
    expect(get(1794697204).volts! - get(1794697223).volts!).toBeCloseTo(0.087, 3);   // under load, over the 30 mV leg
    // Every temperature in the stored interval is within 0.06 C: one sensor, one stream.
    const ts = rows.filter((r) => r.epoch_s >= 1794697181 && r.epoch_s <= 1794697262).map((r) => r.temp_c!);
    expect(Math.max(...ts) - Math.min(...ts)).toBeLessThanOrEqual(0.06 + 1e-9);
    expect(oneStreamOverlap(rows, 1794697182, 1794697261)).toBe(true);
  });
});

describe('the two real overlaps: still decided (production; a SetTime stepped the clock back while charging)', () => {
  test.each(REAL.map((id) => [id]))('%s: rows dropped inside it, and a candidate over it once the stored row is set aside', (id) => {
    const w = win(id);
    const a = w.stored.find((x) => x.id === id)!;
    expect(droppedIn(rowsOf(w), a.from_s, a.to_s!).length).toBeGreaterThanOrEqual(3);
    const cands = detectInterleave(input(w));
    expect(cands.some((c) => c.from_s <= a.to_s! && (c.to_s ?? Infinity) >= a.from_s)).toBe(true);
    // Charging (>= 13.2 V): no row is a parked load, so no step is a load edge.
    const inside = rowsOf(w).filter((r) => r.epoch_s >= a.from_s && r.epoch_s <= a.to_s!);
    expect(inside.every((r) => r.volts! >= 13.2)).toBe(true);
  });

  test('with its stored row in the input, nothing new is proposed over it (no duplicates)', () => {
    for (const id of REAL) {
      const w = win(id);
      const a = w.stored.find((x) => x.id === id)!;
      const cands = detectInterleave(input(w, { annotations: w.stored }));
      expect(cands.filter((c) => c.from_s >= a.from_s && (c.to_s ?? Infinity) <= a.to_s!)).toEqual([]);
    }
  });
});

describe('rule 5 v5 load edges (synthetic rows, the rule as written)', () => {
  const r = (epoch_s: number, volts: number, amps: number, temp_c: number | null = 20): TrackRow => ({ epoch_s, volts, amps, temp_c });
  /** A 10 s cadence at 12.40 V, quiet, then a load at `t` with the next row `gap` s later. */
  const seq = (gap: number, o: { loadA?: number; volts?: number; tempStep?: number; quietA?: number } = {}) => {
    const q = o.quietA ?? -0.3;
    const v = o.volts ?? 12.40;
    const out = [r(0, v, q), r(10, v, q), r(20, v, q), r(22, v - 0.002, o.loadA ?? -1.4)];
    out.push(r(22 + gap, v - 0.09, -0.7, 20 + (o.tempStep ?? 0)), r(22 + gap + 10, v - 0.06, q), r(22 + gap + 20, v - 0.05, q));
    return out;
  };
  test('a step at a load edge up to 21 s is the board\'s own; 22 s is not', () => {
    expect(oneStreamOverlap(seq(19), 0, 1e9)).toBe(true);
    expect(oneStreamOverlap(seq(21), 0, 1e9)).toBe(true);
    expect(oneStreamOverlap(seq(22), 0, 1e9)).toBe(false);
  });
  test('no crossing, no exemption: every row over the rest current (the E40 shape) keeps the cadence leg', () => {
    expect(oneStreamOverlap(seq(19, { quietA: -0.6 }), 0, 1e9)).toBe(false);
  });
  test('charging rows are not parked loads: the same timing at 14.1 V is not exempted', () => {
    expect(oneStreamOverlap(seq(19, { volts: 14.1 }), 0, 1e9)).toBe(false);
  });
  test('the temperature leg stands at a load edge: 0.2 C across the step rejects it', () => {
    expect(oneStreamOverlap(seq(19, { tempStep: 0.2 }), 0, 1e9)).toBe(false);
  });
  test('the voltage leg stands between quiet rows: a 40 mV step between two quiet rows next to a load edge rejects it', () => {
    const rows = seq(19);
    rows[2] = { ...rows[2], volts: rows[2].volts! + 0.04 };   // 20 s -> its quiet neighbour at 10 s is 40 mV off
    expect(oneStreamOverlap(rows, 0, 1e9)).toBe(false);
  });
  test('a missing temperature anywhere rejects it, as before (a floor-stamped stream begins with one)', () => {
    const rows = seq(19);
    rows[4] = { ...rows[4], temp_c: null };
    expect(oneStreamOverlap(rows, 0, 1e9)).toBe(false);
  });
  test('KNOWN LIMITATION, pinned (E45 review): a loaded floor-stamped stream 8 s behind a quiet right-clock stream, 0.05 C apart, is not decided - its boot row lies outside the overlap', () => {
    // Right-clock stream: every 10 s, -0.2 A (quiet). Floor stream: a boot row with no temperature 8 s after a
    // right-clock row, then 40 rows every 10 s at -1.0 A (a parked load), 0.05 C warmer. Every merged step crosses
    // 0.5 A and is 2 or 8 s. Rule 5 v4 decided it (41 rows dropped, measured with the v4 tracker); v5 drops none.
    const rows: TrackRow[] = [];
    for (let k = 0; k <= 60; k++) rows.push(r(k * 10, 12.600, -0.2, 20 + k * 0.002));
    rows.push(r(108, 12.55, -1.0, null));
    for (let k = 1; k <= 40; k++) rows.push(r(108 + k * 10, 12.55, -1.0, 20.05 + k * 0.002));
    rows.sort((a, b) => a.epoch_s - b.epoch_s);
    expect(trackInterleave(rows).dropped.size).toBe(0);
    // The boot row is NOT in the overlap step 2 weighs: 8 s after a right-clock row and with no temperature, step 1
    // joins it to the right-clock stream; the floor rows' own stream(s) begin after it, and so does any overlap.
    const tr = trackInterleave(rows);
    const at = (t: number) => tr.streamOf[rows.findIndex((x) => x.epoch_s === t)];
    expect(at(108)).toBe(at(100));
  });
  test('RESIDUAL RISK, pinned: a second stream within 0.13 C whose off-cadence steps all sit at a 0.5 A crossing and are at most 21 s is read as one stream', () => {
    // Main stream every 10 s at -0.3 A; a second stream 4 s behind it at -0.6 A, same temperature, 5 mV apart.
    const rows: TrackRow[] = [];
    for (let k = 0; k < 6; k++) { rows.push(r(k * 10, 12.400, -0.3)); rows.push(r(k * 10 + 4, 12.405, -0.6)); }
    expect(oneStreamOverlap(rows, 0, 1e9)).toBe(true);
  });
});
