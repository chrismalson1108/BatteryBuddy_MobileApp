/**
 * The lagged board temperature (plan B3.5, TEM-9, decision D50): the filter,
 * its refusals, the B1.6 seam, the labels, and its real-data and synthetic
 * checks.
 *
 * LABELS (plan section 1). Every real-data number here comes from 733a's
 * cranks #14-#78 in the committed B1.1 fixture:
 * - the τ grid, the board-at-crank and overnight-minimum scores and the
 *   settled fractions are IN-SAMPLE REGRESSION PINS. τ = 3 h was chosen on
 *   this same leave-one-day-out score (amendment C35), so they guard against
 *   drift and are not accuracy figures;
 * - the NESTED leave-one-day-out score (the τ grid search redone inside every
 *   fold) and the TIME SPLIT (τ and the fit chosen on the cranks before
 *   2026-10-08, scored on the cranks after) are EVIDENCE - and the split with a
 *   days term is pinned as the case where the lag does WORSE than the board;
 * - the synthetic checks are "synthetic, model-conditional". The matched-τ
 *   recovery is circular by construction (the generator's battery IS a lagged
 *   board when its hood coupling is 1, plan 14.1 C13); it checks the filter's
 *   arithmetic, nothing about a real battery.
 *
 * None of these says how close the estimate is to a real battery: nobody has
 * measured 733a's case temperature. That is D50's probe.
 */
import * as fs from 'fs';
import * as path from 'path';
import { Chemistry } from '../src/device/contract';
import {
  B16_SEAM_ACTIVE, BATTERY_TAU_S, LAG_MAX_HOLD_S, LAG_MIN_HISTORY_S, LAG_RESTART_GAP_S, LAG_TEMP_CAPTION,
  LAG_TEMP_LABEL, PROBE_MAX_RMS_C, PROBE_MIN_EACH_CLASS, PROBE_MIN_PAIRS, SETTLED_GAP_C, checkAgainstReferences,
  lagFromSeries, lagTempAt, lagTempDetail, lagTempSeries, rowTempValidity, thermallySettled, type CaseReading, type LagRow,
} from '../src/domain/batteryTemp';
import {
  KNOWN_ANNOTATIONS, KNOWN_CONTINUATIONS, knownAnnotationRow, knownContinuationRow, type DqAnnotation, type DqKind,
} from '../src/domain/dataQuality';
import * as frozenTemp from '../src/domain/frozenTemp';
import { fixtureNames, keptSamples, loadFixture } from '../test-support/backtest/load';
import { makeBattery } from '../test-support/synth/battery';
import { makeScenario } from '../test-support/synth/scenario';
import { OCTOBER_NORTH_TEXAS } from '../test-support/synth/thermal';

const DEV = 'aabbccddeeff';
const T0 = 1_790_000_000;
const H = 3600;

function ann(kind: DqKind, from: number, to: number | null, extra: Partial<DqAnnotation> = {}): DqAnnotation {
  return {
    id: `${DEV}:${kind}:${from}`, device_id: DEV, kind, from_s: from, to_s: to, source: 'detector', detector: 'test',
    detector_version: 1, params: null, note: null, retracted_at: null, created_at: 0, updated_at: 0, ...extra,
  };
}

/** Rows every `stepS` from `fromS` to `toS` (inclusive) with temperature f(t). */
function series(fromS: number, toS: number, stepS: number, f: (t: number) => number | null, volts = 12.6): LagRow[] {
  const out: LagRow[] = [];
  for (let t = fromS; t <= toS; t += stepS) out.push({ epoch_s: t, temp_c: f(t), volts });
  return out;
}

/** A working sensor: a slow sinusoid around 30 °C, never one value for long. */
const moving = (t: number) => Math.round((30 + 6 * Math.sin((t - T0) / 5000)) * 100) / 100;

/* ======================================================================== */

describe('constants (plan B3.5)', () => {
  it('τ 3 h, history 2τ, restart after 6 h, settled within 5 °C, hold 30 min', () => {
    expect(BATTERY_TAU_S).toBe(10800);
    expect(LAG_MIN_HISTORY_S).toBe(2 * BATTERY_TAU_S);
    expect(LAG_RESTART_GAP_S).toBe(21600);
    expect(SETTLED_GAP_C).toBe(5);
    expect(LAG_MAX_HOLD_S).toBe(1800);
  });
});

describe('the filter', () => {
  /**
   * ⚠️ NO TEST INPUT HOLDS ONE VALUE FOR HOURS. Once B1.6 is merged its parked rule refuses a run of one
   * logged value lasting 3 h or more, so every level here carries a 1-LSB (0.0625 °C) dither, as a working
   * sensor does; the flat-run refusal is tested on purpose in the seam block.
   */
  const dither = (t: number) => ((Math.floor(t / 60) % 2) * 0.0625);

  /** The definition, written out: y = T at the first row, then y += (1 − e^(−dt/τ))(T − y). */
  const reference = (rs: LagRow[], at: number) => {
    let y = NaN;
    let tp = NaN;
    for (const r of rs) {
      if (r.epoch_s > at) break;
      y = Number.isNaN(y) ? (r.temp_c as number) : y + (1 - Math.exp(-(r.epoch_s - tp) / BATTERY_TAU_S)) * ((r.temp_c as number) - y);
      tp = r.epoch_s;
    }
    return y;
  };

  it('is the exact first-order step for any sampling: a 10 °C step reads 30 − 10·e^(−Δ/τ)', () => {
    const step = (t: number) => (t < T0 + 8 * H ? 20 : 30) + dither(t);
    const regular = series(T0, T0 + 14 * H, 60, step);
    // Irregular: 10 s, then 600 s, then 37 s ... (the board logs 10 s driving, 60 s parked).
    const irregular: LagRow[] = [];
    const gaps = [10, 600, 37, 300, 1, 120];
    for (let t = T0, k = 0; t <= T0 + 14 * H; t += gaps[k++ % gaps.length]) irregular.push({ epoch_s: t, temp_c: step(t), volts: 12.6 });
    for (const rows of [regular, irregular]) {
      const at = T0 + 11 * H;
      // Exactly the recursion, whatever the sampling.
      expect(lagTempAt(rows, at)).toBeCloseTo(reference(rows, at), 9);
      // And the closed form of a step, to within the dither: the step's first row carries 30 over the
      // interval before it (a zero-order hold ending at the row).
      const last = rows.filter((r) => r.epoch_s <= at).pop()!;
      const first30 = rows.find((r) => r.epoch_s >= T0 + 8 * H)!;
      const prev = rows[rows.indexOf(first30) - 1];
      const expected = 30 - 10 * Math.exp(-(last.epoch_s - prev.epoch_s) / BATTERY_TAU_S);
      expect(Math.abs((lagTempAt(rows, at) as number) - expected)).toBeLessThan(0.0625);
    }
  });

  it('is null until 2τ of contiguous valid history, and exactly at 2τ it is shown', () => {
    const rows = series(T0, T0 + 8 * H, 60, moving);
    expect(lagTempDetail(rows, T0 + LAG_MIN_HISTORY_S - 60)).toEqual({ tempC: null, refusal: 'history' });
    expect(lagTempAt(rows, T0 + LAG_MIN_HISTORY_S)).not.toBeNull();
  });

  it('restarts after a gap of more than 6 h, and carries across exactly 6 h', () => {
    const before = series(T0, T0 + 7 * H, 60, moving);
    const tA = T0 + 7 * H + LAG_RESTART_GAP_S;        // exactly 6 h later
    const bridged = [...before, ...series(tA, tA + H, 60, (t) => 25 + dither(t))];
    const d1 = lagTempDetail(bridged, tA + H);
    expect(d1.refusal).toBeNull();
    if (d1.refusal == null) expect(d1.segmentStartS).toBe(T0);
    const tB = tA + 1;                                 // 6 h and 1 s
    const restarted = [...before, ...series(tB, tB + 7 * H, 60, (t) => 25 + dither(t))];
    expect(lagTempDetail(restarted, tB + H)).toEqual({ tempC: null, refusal: 'history' });
    const v = lagTempAt(restarted, tB + LAG_MIN_HISTORY_S) as number;
    // Started fresh at 25: nothing of the 30 ± 6 °C before the gap is left in it.
    expect(v).toBeGreaterThanOrEqual(25);
    expect(v).toBeLessThanOrEqual(25.0625);
  });

  it('is causal: rows after the moment change nothing', () => {
    const rows = series(T0, T0 + 10 * H, 60, moving);
    const at = T0 + 8 * H + 30;
    const more = [...rows, ...series(T0 + 10 * H + 60, T0 + 20 * H, 60, () => 90)];
    expect(lagTempAt(more, at)).toBe(lagTempAt(rows, at));
  });

  it('does not modify or depend on the order of its input', () => {
    const rows = series(T0, T0 + 8 * H, 60, moving);
    const copy = JSON.stringify(rows);
    const shuffled = rows.slice().reverse();
    expect(lagTempAt(shuffled, T0 + 7 * H)).toBe(lagTempAt(rows, T0 + 7 * H));
    expect(JSON.stringify(rows)).toBe(copy);
  });

  it('refuses a moment past the newest valid row by more than LAG_MAX_HOLD_S (never holds a guess)', () => {
    const rows = series(T0, T0 + 8 * H, 60, moving);
    const last = T0 + 8 * H;
    expect(lagTempAt(rows, last + LAG_MAX_HOLD_S)).not.toBeNull();
    expect(lagTempDetail(rows, last + LAG_MAX_HOLD_S + 1)).toEqual({ tempC: null, refusal: 'stale' });
    expect(lagTempDetail([], last)).toEqual({ tempC: null, refusal: 'no-rows' });
    expect(lagTempDetail(rows, NaN)).toEqual({ tempC: null, refusal: 'no-rows' });
  });

  it('skips a lone missing read without breaking the segment', () => {
    const rows = series(T0, T0 + 8 * H, 60, (t) => (t === T0 + 4 * H ? null : moving(t)));
    const d = lagTempDetail(rows, T0 + 7 * H);
    expect(d.refusal).toBeNull();
    if (d.refusal == null) expect(d.segmentStartS).toBe(T0);
  });

  it('a lagTempSeries read gives the same answer as lagTempAt', () => {
    const rows = series(T0, T0 + 12 * H, 60, moving);
    const ser = lagTempSeries(rows);
    for (const at of [T0 + 6 * H, T0 + 9 * H + 17, T0 + 12 * H]) expect(lagFromSeries(ser, at).tempC).toBe(lagTempAt(rows, at));
  });

  it('refuses a non-positive τ', () => {
    expect(() => lagTempAt(series(T0, T0 + H, 60, moving), T0 + H, [], { tauS: 0 })).toThrow(RangeError);
  });
});

describe('refusals: a temperature the validity layer refuses is never fed in, never bridged, never substituted', () => {
  const rows = series(T0, T0 + 30 * H, 60, moving);
  const frozenFrom = T0 + 10 * H;
  const frozenTo = T0 + 14 * H;

  it('a temperature exclusion ends the segment; inside it the answer is "excluded"; after it 2τ must build again', () => {
    const anns = [ann('TEMP_FROZEN', frozenFrom, frozenTo)];
    expect(lagTempDetail(rows, frozenFrom + H, anns)).toEqual({ tempC: null, refusal: 'excluded' });
    expect(lagTempDetail(rows, frozenTo + 60, anns)).toEqual({ tempC: null, refusal: 'history' });
    expect(lagTempDetail(rows, frozenTo + LAG_MIN_HISTORY_S - 60, anns).refusal).toBe('history');
    const d = lagTempDetail(rows, frozenTo + 60 + LAG_MIN_HISTORY_S, anns);
    expect(d.refusal).toBeNull();
    if (d.refusal == null) expect(d.segmentStartS).toBe(frozenTo + 60);
    // Before the exclusion the value is untouched.
    expect(lagTempAt(rows, frozenFrom - 60, anns)).toBe(lagTempAt(rows, frozenFrom - 60));
  });

  it('an open exclusion refuses for ever', () => {
    const anns = [ann('TEMP_FROZEN', frozenFrom, null)];
    expect(lagTempSeries(rows, anns).filter((p) => p.epoch_s >= frozenFrom && p.lagC != null)).toEqual([]);
  });

  it('every kind whose policy excludes temperature refuses; kinds that do not, do not', () => {
    const tempKinds: DqKind[] = ['TEMP_FROZEN', 'TEMP_INVALID', 'BOOT_BURST', 'INTERLEAVED', 'BENCH', 'TEMP_STUCK_REPORTED', 'TEMP_ABSENT'];
    for (const k of tempKinds) expect([k, lagTempAt(rows, frozenTo + H, [ann(k, frozenFrom, frozenTo)])]).toEqual([k, null]);
    const otherKinds: DqKind[] = ['RAIL', 'CLOCK_SHIFTED', 'MULTISTREAM_WINDOW', 'GROUND_TEST', 'INSTALL_CHANGE', 'EARLY_FW_ERA', 'CLOCK_UNRELIABLE'];
    for (const k of otherKinds) expect([k, lagTempAt(rows, frozenTo + H, [ann(k, frozenFrom, frozenTo)])]).toEqual([k, lagTempAt(rows, frozenTo + H)]);
  });

  it('one refused row (a TEMP_INVALID spike) is enough to restart', () => {
    const spikeAt = T0 + 9 * H;
    const spiky = rows.map((r) => (r.epoch_s === spikeAt ? { ...r, temp_c: 41.25 } : r));
    const anns = [ann('TEMP_INVALID', spikeAt, spikeAt)];
    expect(lagTempDetail(spiky, spikeAt + H, anns).refusal).toBe('history');
    // The spike never reaches the value: with it fed in, the value would differ.
    expect(lagTempAt(spiky, spikeAt + 61 + LAG_MIN_HISTORY_S, anns)).toBeCloseTo(
      lagTempAt(rows.filter((r) => r.epoch_s > spikeAt), spikeAt + 61 + LAG_MIN_HISTORY_S)!, 9);
  });

  it('a run of missing reads under TEMP_ABSENT refuses (a gap is not bridged when the layer says so)', () => {
    const holed = rows.map((r) => (r.epoch_s >= frozenFrom && r.epoch_s <= frozenTo ? { ...r, temp_c: null } : r));
    expect(lagTempDetail(holed, frozenTo + H).refusal).toBeNull();          // lone nulls only: skipped
    const anns = [ann('TEMP_ABSENT', frozenFrom, frozenTo)];
    expect(lagTempDetail(holed, frozenTo + H, anns).refusal).toBe('history');
    expect(lagTempDetail(holed, frozenTo, anns).refusal).toBe('excluded');
  });

  it('the newest temperature before the moment refused: "invalid-row", even when the moment itself is not excluded', () => {
    // A detector row covering only the last reading, the moment 10 s later.
    const anns = [ann('TEMP_INVALID', T0 + 30 * H, T0 + 30 * H)];
    expect(lagTempDetail(rows, T0 + 30 * H + 10, anns)).toEqual({ tempC: null, refusal: 'invalid-row' });
  });

  it('retracted annotations and other devices are ignored only when the device is named', () => {
    const other = ann('TEMP_FROZEN', frozenFrom, frozenTo, { device_id: 'ffffffffffff' });
    const retracted = ann('TEMP_FROZEN', frozenFrom, frozenTo, { retracted_at: 1 });
    const at = frozenTo + H;
    expect(lagTempAt(rows, at, [retracted])).toBe(lagTempAt(rows, at));
    expect(lagTempAt(rows, at, [other], { deviceId: DEV })).toBe(lagTempAt(rows, at));
    // Device not named: every annotation counts (the stricter reading).
    expect(lagTempAt(rows, at, [other])).toBeNull();
  });

  it('extraValidity can only refuse more, never un-refuse', () => {
    const anns = [ann('TEMP_FROZEN', frozenFrom, frozenTo)];
    const allTrue = (rs: readonly LagRow[]) => rs.map(() => true);
    expect(lagTempAt(rows, frozenTo + H, anns, { extraValidity: allTrue })).toBeNull();
    const refuseWindow = (rs: readonly LagRow[]) => rs.map((r) => !(r.epoch_s >= frozenFrom && r.epoch_s <= frozenTo));
    expect(lagTempAt(rows, frozenTo + H, [], { extraValidity: refuseWindow })).toBeNull();
    expect(rowTempValidity([{ epoch_s: T0, temp_c: 20 }], [], undefined, () => [false])).toEqual([false]);
    // A verdict list too short refuses the rows it does not cover.
    expect(rowTempValidity([{ epoch_s: T0, temp_c: 20 }, { epoch_s: T0 + 60, temp_c: 20 }], [], undefined, () => [true])).toEqual([true, false]);
  });

  it('property: no value is ever outside its segment\'s valid readings, and none under an exclusion', () => {
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (let trial = 0; trial < 40; trial++) {
      const rs: LagRow[] = [];
      let t = T0;
      while (t < T0 + 40 * H) {
        rs.push({ epoch_s: t, temp_c: rnd() < 0.03 ? null : Math.round((10 + 50 * rnd()) * 100) / 100, volts: 12.5 });
        t += rnd() < 0.01 ? Math.round(5 * H + 3 * H * rnd()) : Math.round(10 + 600 * rnd());
      }
      const anns: DqAnnotation[] = [];
      for (let k = 0; k < 3; k++) {
        const from = T0 + Math.round(40 * H * rnd());
        anns.push(ann(rnd() < 0.5 ? 'TEMP_FROZEN' : 'TEMP_INVALID', from, rnd() < 0.2 ? null : from + Math.round(3 * H * rnd())));
      }
      const valid = rowTempValidity(rs, anns);
      const ser = lagTempSeries(rs, anns);
      ser.forEach((p, i) => {
        if (p.lagC == null) return;
        expect(valid[i] || p.kind === 'skipped').toBe(true);
        const segVals = rs.filter((r, j) => valid[j] && r.epoch_s >= p.segmentStartS! && r.epoch_s <= p.epoch_s).map((r) => r.temp_c as number);
        expect(p.lagC).toBeGreaterThanOrEqual(Math.min(...segVals) - 1e-9);
        expect(p.lagC).toBeLessThanOrEqual(Math.max(...segVals) + 1e-9);
        expect(p.epoch_s - p.segmentStartS!).toBeGreaterThanOrEqual(LAG_MIN_HISTORY_S);
      });
      for (const a of anns) {
        const inside = a.from_s + 1;
        expect(lagTempAt(rs, inside, anns)).toBeNull();
      }
    }
  });
});

describe('the B1.6 seam', () => {
  const b16 = typeof (frozenTemp as unknown as { markRowValidity?: unknown }).markRowValidity === 'function';

  it('B16_SEAM_ACTIVE says whether B1.6\'s markRowValidity is on this checkout', () => {
    expect(B16_SEAM_ACTIVE).toBe(b16);
  });

  // A working sensor for 8 h, then 4 h of exactly 19.63 °C parked, with no annotation at all.
  const rows = [
    ...series(T0, T0 + 8 * H, 60, moving),
    ...series(T0 + 8 * H + 60, T0 + 12 * H, 60, () => 19.63, 12.4),
  ];

  it('the plumbing a frozen-run verdict goes through refuses the run (extraValidity standing in for B1.6)', () => {
    const flatRun = (rs: readonly LagRow[]) => rs.map((r) => !(r.epoch_s > T0 + 8 * H));
    expect(lagTempAt(rows, T0 + 12 * H, [], { extraValidity: flatRun })).toBeNull();
  });

  (b16 ? it : it.skip)('with B1.6 merged, a 4 h flat parked run is refused with no annotation and no extra verdict', () => {
    expect(lagTempAt(rows, T0 + 12 * H)).toBeNull();
    expect(lagTempAt(rows, T0 + 8 * H - 60)).not.toBeNull();
  });
});

describe('thermallySettled', () => {
  it('|board − lag| ≤ 5 °C; null when either is unknown, never true by default', () => {
    expect(thermallySettled(30, 25)).toBe(true);
    expect(thermallySettled(25, 30)).toBe(true);
    expect(thermallySettled(30.01, 25)).toBe(false);
    expect(thermallySettled(null, 25)).toBeNull();
    expect(thermallySettled(30, null)).toBeNull();
    expect(thermallySettled(NaN, 25)).toBeNull();
    expect(thermallySettled(30, undefined)).toBeNull();
  });
});

describe('the probe check (D50): the estimate against hand-taken case readings', () => {
  // 12 h of a working sensor near 25 °C, then the board at 45 °C (a drive and its heat soak) for 12 h.
  const dither = (t: number) => ((Math.floor(t / 60) % 2) * 0.0625);
  const rows = series(T0, T0 + 24 * H, 60, (t) => (t < T0 + 12 * H ? 25 : 45) + dither(t));
  const settledAt = [7, 8, 9, 10, 11, 11.5, 20, 21, 22, 23, 23.5, 24].map((h) => T0 + h * H);
  const hotAt = [12.2, 12.4, 12.6, 12.8, 13, 13.2].map((h) => T0 + h * H);
  const extraAt = [7.5, 8.5, 9.5, 20.5].map((h) => T0 + h * H);
  const readings = (ts: number[], offsetC: number): CaseReading[] =>
    ts.map((t) => ({ device_id: DEV, epoch_s: t, case_c: (lagTempAt(rows, t) as number) + offsetC, method: 'probe' }));
  const all = [...settledAt, ...hotAt, ...extraAt];

  it('the bar: 20 or more pairs, RMS under 3 °C, at least 5 hot restarts and 5 settled readings', () => {
    expect([PROBE_MIN_PAIRS, PROBE_MAX_RMS_C, PROBE_MIN_EACH_CLASS]).toEqual([20, 3, 5]);
    const r = checkAgainstReferences(rows, readings(all, 1), [], { deviceId: DEV });
    expect(r.pairs.length).toBe(22);
    expect(r.rmsC).toBeCloseTo(1, 9);
    expect(r.biasC).toBeCloseTo(-1, 9);
    expect(r.hotRestarts).toBe(6);
    expect(r.settled).toBe(16);
    expect(r.meetsD50Bar).toBe(true);
    // The board itself is far off the case right after the step: what the estimate has to beat.
    expect(r.boardRmsC!).toBeGreaterThan(r.rmsC!);
  });

  it('fails the bar on an RMS of 3 °C or more, on 19 pairs, or without the hot restarts', () => {
    expect(checkAgainstReferences(rows, readings(all, 3), [], { deviceId: DEV }).meetsD50Bar).toBe(false);
    expect(checkAgainstReferences(rows, readings(all, 1).slice(0, 19), [], { deviceId: DEV }).meetsD50Bar).toBe(false);
    const noHot = checkAgainstReferences(rows, readings([...settledAt, ...extraAt, ...settledAt.map((t) => t + 600)], 1), [], { deviceId: DEV });
    expect(noHot.pairs.length).toBeGreaterThanOrEqual(20);
    expect(noHot.hotRestarts).toBe(0);
    expect(noHot.meetsD50Bar).toBe(false);
  });

  it('a reading with no estimate is refused and counted, never paired with a substitute', () => {
    const anns = [ann('TEMP_FROZEN', T0 + 19 * H, T0 + 25 * H)];
    const r = checkAgainstReferences(rows, readings(all, 1), anns, { deviceId: DEV });
    expect(r.refused.excluded).toBe(7);         // 20, 20.5, 21, 22, 23, 23.5 and 24 h
    expect(r.pairs.every((p) => p.atS < T0 + 19 * H)).toBe(true);
    const early = checkAgainstReferences(rows, [{ device_id: DEV, epoch_s: T0 + H, case_c: 25 }], [], { deviceId: DEV });
    expect(early.refused).toEqual({ history: 1 });
    expect(early.rmsC).toBeNull();
    expect(early.meetsD50Bar).toBe(false);
  });

  it('a reading on the phone\'s clock is moved onto the board\'s through CLOCK_SHIFTED', () => {
    const shift = ann('CLOCK_SHIFTED', T0 + 10 * H, T0 + 14 * H, { params: { offset_s: 261 } });
    const r = checkAgainstReferences(rows, [{ device_id: DEV, epoch_s: T0 + 12.5 * H, case_c: 30 }], [shift], { deviceId: DEV });
    expect(r.pairs.map((p) => p.atS)).toEqual([T0 + 12.5 * H - 261]);
    expect(r.pairs[0].lagC).toBe(lagTempAt(rows, T0 + 12.5 * H - 261));
  });
});

/* ======================================================================== */

describe('labels and use (D50: side by side only)', () => {
  const ROOT = path.resolve(__dirname, '..');
  const SRC = path.join(ROOT, 'src');
  const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(e.name) ? [p] : [];
  });
  const IMPORTS_LAG = /(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"][^'"]*\/batteryTemp['"]/;

  /** The string literals of a TS source, comments removed. */
  function stringLiterals(src: string): string[] {
    const out: string[] = [];
    let i = 0;
    while (i < src.length) {
      const c = src[i];
      const n = src[i + 1];
      if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
      if (c === '/' && n === '*') { i = src.indexOf('*/', i + 2); if (i < 0) break; i += 2; continue; }
      if (c === '"' || c === "'" || c === '`') {
        let j = i + 1;
        let s = '';
        while (j < src.length && src[j] !== c) { if (src[j] === '\\') { s += src[j + 1]; j += 2; continue; } s += src[j]; j++; }
        out.push(s);
        i = j + 1;
        continue;
      }
      i++;
    }
    return out;
  }

  it('the string scanner finds strings and skips comments', () => {
    expect(stringLiterals("// 'battery temperature'\nconst a = 'x'; /* \"y\" */ const b = `z ${1}`;")).toEqual(['x', 'z ${1}']);
  });

  it('no string in this module, or in any module that imports it, calls the value a battery temperature', () => {
    const files = [path.join(SRC, 'domain', 'batteryTemp.ts'), ...walk(SRC).filter((f) => IMPORTS_LAG.test(fs.readFileSync(f, 'utf8')))];
    const offenders = files.flatMap((f) => stringLiterals(fs.readFileSync(f, 'utf8'))
      .filter((s) => /battery[\s_-]*temp/i.test(s) && !/\bnot\b/i.test(s))
      .map((s) => `${path.relative(ROOT, f)}: ${s}`));
    expect(offenders).toEqual([]);
    expect(LAG_TEMP_LABEL).toMatch(/estimate/i);
    expect(LAG_TEMP_LABEL).toMatch(/board/i);
    expect(LAG_TEMP_CAPTION).toMatch(/not measured at the battery/i);
  });

  it('no headline, alert, qualifier or normalisation module imports it', () => {
    // D50 / plan B3.5 refusals: never a normalisation input for the headline, an alert trigger or a
    // qualifier input. B3.3's side-by-side method row lives in methodsSoh.ts, which is not on this list.
    const forbidden = [
      'src/domain/alerts.ts', 'src/domain/qualifier.ts', 'src/domain/bands.ts', 'src/domain/provenance.ts',
      'src/domain/socEstimation.ts', 'src/domain/sohEstimation.ts', 'src/domain/chemistry.ts',
      'src/domain/crankAdmission.ts', 'src/domain/estimation.ts', 'src/state/fleetHealth.ts', 'src/state/fleetCharge.ts',
    ];
    const offenders = forbidden.filter((f) => fs.existsSync(path.join(ROOT, f)) && IMPORTS_LAG.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
    expect(offenders).toEqual([]);
    // The scan is live: at least most of these files exist on this checkout.
    expect(forbidden.filter((f) => fs.existsSync(path.join(ROOT, f))).length).toBeGreaterThanOrEqual(9);
  });

  it('the import pattern catches the forms used in this repo', () => {
    for (const s of ["import { lagTempAt } from '../domain/batteryTemp';", 'import * as B from "./batteryTemp";', "const m = require('../domain/batteryTemp');"]) {
      expect(IMPORTS_LAG.test(s)).toBe(true);
    }
    expect(IMPORTS_LAG.test("import { x } from './batteryTempNotes';")).toBe(false);
  });
});

/* ======================================================================== */

/**
 * Real data: 733a, the committed B1.1 fixture, on the BOARD clock with the app's own seeded annotations
 * (KNOWN_ANNOTATIONS + KNOWN_CONTINUATIONS for 733a) - what a phone holding this log would compute. The
 * rows carry temp_raw (the logged value, stuck or not), so every refusal comes from the validity layer.
 */
describe('real data, 733a (B1.1 fixture)', () => {
  const name = fixtureNames().find((n) => n.includes('441d644f733a'));
  if (!name) throw new Error('the 733a fixture is not in MANIFEST.json');
  const fx = loadFixture(name);
  const dev = fx.header.device;
  const anns = [
    ...KNOWN_ANNOTATIONS.filter((a) => a.device_id === dev).map((a) => knownAnnotationRow(a, 0)),
    ...KNOWN_CONTINUATIONS.filter((a) => a.device_id === dev).map((a) => knownContinuationRow(a, 0)),
  ];
  const kept = keptSamples(fx);
  const rows: LagRow[] = kept.map((s) => ({ epoch_s: s.board_epoch_s, temp_c: s.temp_raw, volts: s.volts }));
  const opts = { deviceId: dev };
  const ser3 = lagTempSeries(rows, anns, opts);
  const FREEZE_FROM = 1792321696;   // board 10-18 11:08:16Z, the seeded TEMP_FROZEN

  it('refusal on the field fault: no value at or after the 10-18 freeze, though the rows still say 19.63 °C', () => {
    const after = ser3.filter((p) => p.epoch_s >= FREEZE_FROM);
    expect(after.length).toBeGreaterThan(10_000);
    expect(after.filter((p) => p.lagC != null)).toEqual([]);
    expect(rows.filter((r) => r.epoch_s >= FREEZE_FROM && r.temp_c === 19.63).length).toBeGreaterThan(10_000);
    // Cranks #85-#95 carry the stuck value; every one is refused.
    for (const c of fx.cranks.filter((k) => k.seq >= 85 && k.seq <= 95)) {
      expect([c.seq, lagFromSeries(ser3, c.row.epoch_s as number, anns, opts).tempC]).toEqual([c.seq, null]);
    }
  });

  it('refusal on the boot burst: the WDT burst (board 10-18 02:52:23) restarts the filter, and 2τ passes before a value', () => {
    const burst = anns.find((a) => a.kind === 'BOOT_BURST' && a.from_s >= 1792291800)!;
    expect(burst).toBeDefined();
    const firstAfter = ser3.find((p) => p.epoch_s > (burst.to_s as number) && p.lagC != null);
    // Either the freeze arrives first (no value at all) or the value waits 2τ.
    if (firstAfter) expect(firstAfter.epoch_s - (burst.to_s as number)).toBeGreaterThanOrEqual(LAG_MIN_HISTORY_S);
  });

  /* ---------------------------------------------------------------- the 65 cranks */

  // Valid-temperature rows (fixture temp_c: null where the row's temperature is not a measurement).
  const vrows = kept.filter((s) => s.temp_c != null).map((s) => ({ t: s.board_epoch_s, T: s.temp_c as number, v: s.volts ?? 0 }));
  const vts = vrows.map((r) => r.t);
  const bisectRight = (xs: number[], x: number) => { let lo = 0, hi = xs.length; while (lo < hi) { const m = (lo + hi) >> 1; if (xs[m] <= x) lo = m + 1; else hi = m; } return lo; };
  const bisectLeft = (xs: number[], x: number) => { let lo = 0, hi = xs.length; while (lo < hi) { const m = (lo + hi) >> 1; if (xs[m] < x) lo = m + 1; else hi = m; } return lo; };

  /**
   * The derivation's own low-pass (plan artifacts/plan/tem/battemp.py `lowpass` + `at`), ported as an
   * independent reference: valid rows only, restart after 6 h, no history rule, value of the newest row at
   * or before t if it is at most 1800 s old. Used for the τ grid, where the module's 2τ history rule would
   * drop cranks at long τ and change the set being compared.
   */
  function refLowpass(tauS: number): number[] {
    const out: number[] = [];
    let y = 0, tp = -Infinity;
    for (const r of vrows) {
      if (r.t - tp > 6 * H) y = r.T; else { const a = Math.exp(-(r.t - tp) / tauS); y = a * y + (1 - a) * r.T; }
      out.push(y); tp = r.t;
    }
    return out;
  }
  const refAt = (lp: number[], t: number) => { const i = bisectRight(vts, t) - 1; return i < 0 || t - vts[i] > 1800 ? null : lp[i]; };
  const minPrev = (t: number, h: number) => {
    const i0 = bisectLeft(vts, t - h * H), i1 = bisectRight(vts, t);
    if (i1 - i0 < 5) return null;
    let m = Infinity; for (let k = i0; k < i1; k++) m = Math.min(m, vrows[k].T); return m;
  };
  const hoursSinceEngine = (t: number) => { let i = bisectRight(vts, t - 120) - 1; while (i >= 0 && vrows[i].v < 13.2) i--; return i < 0 ? null : (t - vts[i]) / H; };

  const TAUS_H = [0.5, 1, 2, 3, 4, 6, 8, 12];
  const lps = new Map(TAUS_H.map((h) => [h, refLowpass(h * H)]));
  type Rec = { seq: number; t: number; lnR: number; days: number; day: number; hse: number | null; x: Record<string, number> };
  const KEYS = ['board', ...TAUS_H.map((h) => `lp${h}h`), 'min6h', 'min12h', 'min24h'];
  const LP_KEYS = TAUS_H.map((h) => `lp${h}h`);
  const raw = fx.cranks.filter((c) => c.seq >= 14 && c.seq <= 78 && !c.ctx.railFault && !c.ctx.tempFrozen
    && c.row.r_int != null && c.row.r_int > 0.003 && !(c.row.flags & 16) && c.row.i_at_vmin != null && c.row.i_at_vmin < -100);
  const pre: Omit<Rec, 'days' | 'day'>[] = [];
  for (const c of raw) {
    const t = c.row.epoch_s as number;
    const x: Record<string, number | null> = { board: c.row.temp_c };
    for (const h of TAUS_H) x[`lp${h}h`] = refAt(lps.get(h)!, t - 120);
    for (const h of [6, 12, 24]) x[`min${h}h`] = minPrev(t - 120, h);
    if (KEYS.some((k) => x[k] == null)) continue;
    pre.push({ seq: c.seq, t, lnR: Math.log(c.row.r_int as number), hse: hoursSinceEngine(t), x: x as Record<string, number> });
  }
  const tFirst = Math.min(...pre.map((d) => d.t));
  const data: Rec[] = pre.map((d) => ({ ...d, days: (d.t - tFirst) / 86400, day: Math.floor((d.t - 5 * H) / 86400) }));

  /** Least squares by normal equations and Gauss-Jordan with partial pivoting (as battemp.py). */
  function ols(X: number[][], y: number[]): number[] {
    const n = X[0].length;
    const M = Array.from({ length: n }, (_, i) => [
      ...Array.from({ length: n }, (_, j) => X.reduce((s, r) => s + r[i] * r[j], 0)), X.reduce((s, r, k) => s + r[i] * y[k], 0)]);
    for (let i = 0; i < n; i++) {
      let p = i; for (let r = i + 1; r < n; r++) if (Math.abs(M[r][i]) > Math.abs(M[p][i])) p = r;
      [M[i], M[p]] = [M[p], M[i]];
      for (let r = 0; r < n; r++) if (r !== i) { const f = M[r][i] / M[i][i]; for (let c = 0; c <= n; c++) M[r][c] -= f * M[i][c]; }
    }
    return M.map((r, i) => r[n] / M[i][i]);
  }
  const design = (d: Rec, k: string, wd: boolean) => (wd ? [1, d.x[k], d.days] : [1, d.x[k]]);
  const resid = (b: number[], d: Rec, k: string, wd: boolean) => d.lnR - design(d, k, wd).reduce((s, x, i) => s + b[i] * x, 0);
  const fit = (ds: Rec[], k: string, wd: boolean) => ols(ds.map((d) => design(d, k, wd)), ds.map((d) => d.lnR));
  const rmsPct = (v: number[]) => Math.sqrt(v.reduce((s, x) => s + x * x, 0) / v.length) * 100;
  const daysOf = (ds: Rec[]) => [...new Set(ds.map((d) => d.day))].sort((a, b) => a - b);
  function lodo(ds: Rec[], k: string, wd: boolean): number[] {
    const out: number[] = [];
    for (const dd of daysOf(ds)) {
      const b = fit(ds.filter((d) => d.day !== dd), k, wd);
      for (const d of ds.filter((e) => e.day === dd)) out.push(resid(b, d, k, wd));
    }
    return out;
  }
  const lodoRms = (ds: Rec[], k: string, wd: boolean) => rmsPct(lodo(ds, k, wd));
  /** C35: the τ grid search inside every leave-one-day-out fold. */
  function nestedLodo(ds: Rec[], wd: boolean): { rms: number; chosen: string[] } {
    const out: number[] = [];
    const chosen: string[] = [];
    for (const dd of daysOf(ds)) {
      const train = ds.filter((d) => d.day !== dd);
      const best = LP_KEYS.reduce((a, k) => (lodoRms(train, k, wd) < lodoRms(train, a, wd) ? k : a));
      chosen.push(best);
      const b = fit(train, best, wd);
      for (const d of ds.filter((e) => e.day === dd)) out.push(resid(b, d, best, wd));
    }
    return { rms: rmsPct(out), chosen };
  }
  const SPLIT_S = Date.UTC(2026, 9, 8) / 1000;   // 2026-10-08T00:00Z
  /** C35: choose τ (inner leave-one-day-out) and fit on the cranks before 10-08; score the cranks after. */
  function timeSplit(wd: boolean): { chosen: string; lag: number; board: number; nBefore: number; nAfter: number } {
    const bef = data.filter((d) => d.t < SPLIT_S), aft = data.filter((d) => d.t >= SPLIT_S);
    const chosen = LP_KEYS.reduce((a, k) => (lodoRms(bef, k, wd) < lodoRms(bef, a, wd) ? k : a));
    const score = (k: string) => { const b = fit(bef, k, wd); return rmsPct(aft.map((d) => resid(b, d, k, wd))); };
    return { chosen, lag: score(chosen), board: score('board'), nBefore: bef.length, nAfter: aft.length };
  }

  it('the crank set is the plan\'s: 65 cranks, #14-#78, on 14 days', () => {
    expect(data.length).toBe(65);
    expect(data.map((d) => d.seq)).toEqual(Array.from({ length: 65 }, (_, i) => 14 + i));
    expect(daysOf(data).length).toBe(14);
  });

  it('the module agrees with the derivation\'s low-pass on all 65 cranks (τ 3 h and 2 h); it never bridges a refusal', () => {
    // The derivation dropped invalid rows and carried the filter across them. The module does not: 733a's
    // seeded INTERLEAVED window [1790819844, 1790819955] (10-01 00:37Z) covers kept rows, so the module's
    // segment restarts just after it. The two differ by at most 0.0043 °C on #14-#22 (the restart's start
    // value decaying away) and agree to 1e-9 from #23 on.
    for (const h of [2, 3]) {
      const ser = lagTempSeries(rows, anns, { deviceId: dev, tauS: h * H });
      for (const d of data) {
        const got = lagFromSeries(ser, d.t - 120, anns, opts);
        expect([d.seq, got.refusal]).toEqual([d.seq, null]);
        const diff = Math.abs((got.tempC as number) - d.x[`lp${h}h`]);
        expect([d.seq, diff < (d.seq >= 23 ? 1e-8 : 0.005)]).toEqual([d.seq, true]);
        if (d.seq === 14 && got.refusal == null) expect(got.segmentStartS).toBe(1790819964);
      }
    }
  });

  // In-sample regression pins (C35): leave-one-day-out RMSE of ln R, %, per temperature input.
  const PIN_LODO: Record<string, [number, number]> = {
    //            with days, without
    board: [1.909, 2.093],
    'lp0.5h': [1.719, 1.930], lp1h: [1.604, 1.857], lp2h: [1.548, 1.832], lp3h: [1.589, 1.867],
    lp4h: [1.649, 1.910], lp6h: [1.753, 1.971], lp8h: [1.821, 1.996], lp12h: [1.906, 2.015],
    min6h: [2.255, 2.313], min12h: [2.592, 2.603], min24h: [2.576, 2.573],
  };

  it('in-sample: leave-one-day-out RMSE per input reproduces the derivation (battemp_result.json) to 0.001', () => {
    for (const k of KEYS) {
      expect([k, Number(lodoRms(data, k, true).toFixed(3))]).toEqual([k, PIN_LODO[k][0]]);
      expect([k, Number(lodoRms(data, k, false).toFixed(3))]).toEqual([k, PIN_LODO[k][1]]);
    }
  });

  it('acceptance (in-sample): τ 3 h beats board-at-crank by ≥ 0.2 points, with and without a days term', () => {
    expect(lodoRms(data, 'board', true) - lodoRms(data, 'lp3h', true)).toBeGreaterThanOrEqual(0.2);   // 0.320
    expect(lodoRms(data, 'board', false) - lodoRms(data, 'lp3h', false)).toBeGreaterThanOrEqual(0.2);  // 0.226
  });

  it('acceptance (in-sample): the grid minimum lies within 2-4 h', () => {
    for (const wd of [true, false]) {
      const best = TAUS_H.reduce((a, h) => (lodoRms(data, `lp${h}h`, wd) < lodoRms(data, `lp${a}h`, wd) ? h : a));
      expect(best).toBeGreaterThanOrEqual(2);
      expect(best).toBeLessThanOrEqual(4);
    }
  });

  it('acceptance (in-sample): the overnight-minimum candidates (6, 12, 24 h) score worse than board-at-crank', () => {
    for (const wd of [true, false]) for (const k of ['min6h', 'min12h', 'min24h']) {
      expect([k, wd, lodoRms(data, k, wd) > lodoRms(data, 'board', wd)]).toEqual([k, wd, true]);
    }
  });

  it('EVIDENCE (C35, nested leave-one-day-out, τ chosen inside every fold): the lag still beats the board', () => {
    const w = nestedLodo(data, true);
    const n = nestedLodo(data, false);
    expect(Number(w.rms.toFixed(3))).toBe(1.579);   // board 1.909: −0.330 points
    expect(Number(n.rms.toFixed(3))).toBe(1.889);   // board 2.093: −0.204 points
    expect(lodoRms(data, 'board', true) - w.rms).toBeGreaterThanOrEqual(0.2);
    expect(lodoRms(data, 'board', false) - n.rms).toBeGreaterThanOrEqual(0.2);
    // Every fold picks 1-3 h.
    for (const k of [...w.chosen, ...n.chosen]) expect(['lp1h', 'lp2h', 'lp3h']).toContain(k);
  });

  it('EVIDENCE (C35, time split at 10-08): without a days term the lag wins; WITH one it LOSES to the board', () => {
    const n = timeSplit(false);
    expect([n.nBefore, n.nAfter]).toEqual([38, 27]);
    expect(n.chosen).toBe('lp1h');
    expect(Number(n.lag.toFixed(3))).toBe(2.496);
    expect(Number(n.board.toFixed(3))).toBe(2.754);
    // ⚠️ The finding that is pinned, not hidden: fitted on 38 cranks before 10-08 with a days term, the lagged
    // input extrapolates worse onto the 27 after (2.958 % against the board's 2.276 %). The days term is
    // collinear with the season; the 10-16 cold front sits after the split. One more reason it stays side by side.
    const w = timeSplit(true);
    expect(w.chosen).toBe('lp1h');
    expect(Number(w.lag.toFixed(3))).toBe(2.958);
    expect(Number(w.board.toFixed(3))).toBe(2.276);
    expect(w.lag).toBeGreaterThan(w.board);
  });

  it('settled fractions (in-sample): < 1 h after the stop ≤ 40 % settled (observed 5/23); ≥ 6 h: 12/16 = 75 %, UNDER the plan\'s 80 % bar', () => {
    const settled = (lo: number, hi: number) => {
      const g = data.filter((d) => d.hse != null && d.hse >= lo && d.hse < hi);
      return { k: g.filter((d) => thermallySettled(d.x.board, d.x.lp3h) === true).length, n: g.length };
    };
    const fresh = settled(0, 1);
    expect(fresh).toEqual({ k: 5, n: 23 });
    expect(fresh.k / fresh.n).toBeLessThanOrEqual(0.4);
    // ⚠️ PLAN ACCEPTANCE NOT MET, AND NOT FORCED. The plan asks ≥ 80 % of soaked starts to be settled; the data
    // gives 12 of 16. The four that are not (#40, #45, #53, #60) are afternoon starts (16:37-20:38Z) on a parked
    // car whose board had climbed to 39-45 °C in the day's heat while the lag trailed at 32-38 °C. Widening
    // SETTLED_GAP_C to pass would be a loosening; it is pinned at the observed value and reported (B3.5 notes).
    const soaked = settled(6, Infinity);
    expect(soaked).toEqual({ k: 12, n: 16 });
    const unsettled = data.filter((d) => d.hse != null && d.hse >= 6 && thermallySettled(d.x.board, d.x.lp3h) === false).map((d) => d.seq);
    expect(unsettled).toEqual([40, 45, 53, 60]);
  });
});

/* ======================================================================== */

/**
 * Synthetic first-order batteries (B2.3 generator), synthetic and model-conditional. With hood coupling 1 the
 * generator's battery temperature is a first-order lag of the board, so the matched-τ case is circular and
 * checks only the arithmetic; the mismatched τ and the partial coupling are the informative cases, and their
 * bias is REPORTED (pinned at the observed value), never asserted to be small.
 */
describe('synthetic batteries (synthetic, model-conditional)', () => {
  const runs = new Map<string, { rms: number; bias: number; boardRms: number; n: number }>();
  const scenario = (tauH: number, c: number) => makeScenario({
    battery: makeBattery({ cca: 640, ah: 50, chem: Chemistry.Flooded, seed: 7 }),
    vehicle: 'camry', climate: OCTOBER_NORTH_TEXAS, days: 10, drivesPerDay: 4, seed: 11,
    thermal: { batteryTauS: tauH * H, hoodCoupling: c },
  });
  beforeAll(() => {
    for (const c of [1, 0.4]) for (const tauH of [2, 3, 5]) {
      const sc = scenario(tauH, c);
      const s = sc.fixture.samples;
      for (let i = 1; i < s.length; i++) if (!(s[i].epoch_s > s[i - 1].epoch_s)) throw new Error('synthetic samples are not strictly ascending');
      const rs: LagRow[] = s.map((r) => ({ epoch_s: r.epoch_s, temp_c: r.temp_c, volts: r.volts }));
      for (const estH of new Set([tauH, 3])) {
        const ser = lagTempSeries(rs, [], { tauS: estH * H });
        const e: number[] = [];
        const b: number[] = [];
        ser.forEach((p, i) => {
          if (p.lagC == null) return;
          e.push(p.lagC - sc.truth.samples.tBattC[i]);
          if (s[i].temp_c != null) b.push((s[i].temp_c as number) - sc.truth.samples.tBattC[i]);
        });
        const rms = (v: number[]) => Math.sqrt(v.reduce((x, y) => x + y * y, 0) / v.length);
        runs.set(`c${c}-true${tauH}-est${estH}`, { rms: rms(e), bias: e.reduce((x, y) => x + y, 0) / e.length, boardRms: rms(b), n: e.length });
      }
    }
  });

  it('acceptance: τ 2, 3 and 5 h are recovered within 1 °C RMS when τ matches (circular: checks the arithmetic)', () => {
    for (const tauH of [2, 3, 5]) {
      const r = runs.get(`c1-true${tauH}-est${tauH}`)!;
      expect(r.n).toBeGreaterThan(30_000);
      expect([tauH, r.rms < 1]).toEqual([tauH, true]);
    }
  });

  it('reported: the bias of τ = 3 h on a 2 h or 5 h battery (−0.73 / +0.91 °C mean, 2.7 / 3.3 °C RMS)', () => {
    const r2 = runs.get('c1-true2-est3')!;
    const r5 = runs.get('c1-true5-est3')!;
    expect(Number(r2.bias.toFixed(2))).toBe(-0.73);
    expect(Number(r2.rms.toFixed(1))).toBe(2.7);
    expect(Number(r5.bias.toFixed(2))).toBe(0.91);
    expect(Number(r5.rms.toFixed(1))).toBe(3.3);
    // Still far closer than the board itself (10-14 °C RMS from the battery on the same rows).
    for (const r of [r2, r5]) expect(r.rms).toBeLessThan(r.boardRms / 2);
  });

  it('reported: a battery only partly coupled to engine-bay air (c = 0.4) is overestimated by about 7-8 °C on average', () => {
    // Not circular: the battery follows ambient + 0.4 × (board − ambient). The lag of the board then reads
    // warm by the uncoupled share of the bay's heat. This is the failure mode D50's probe would expose.
    for (const tauH of [2, 3, 5]) {
      const r = runs.get(`c0.4-true${tauH}-est3`)!;
      expect(r.bias).toBeGreaterThan(5);
      expect(r.bias).toBeLessThan(10);
      expect(r.rms).toBeLessThan(r.boardRms);
    }
    expect(Number(runs.get('c0.4-true3-est3')!.bias.toFixed(1))).toBe(7.6);
  });
});
