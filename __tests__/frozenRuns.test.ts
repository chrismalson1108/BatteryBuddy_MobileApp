/**
 * Plan B1.6 (TEM-1 frozen detector): the parked rule, frozenRuns as intervals,
 * ocvTempValid, and the TEMP_FROZEN detector that replaces B1.3's stub - on
 * the real 733a pull (fixtures/backtest, board 441d644f733a, 09-29..10-20) and
 * on synthetic runs.
 *
 * Labels. Every real-data assertion here is an IN-SAMPLE REGRESSION PIN: the
 * 3 h rule is the firmware's own (tempstuck::kAnyStuckMs), but it was adopted
 * knowing this freeze, so agreement on it is not evidence of accuracy. The
 * synthetic sets (200 freezes, 200 parks) are perturbation checks, not field
 * evidence. Nothing here is quoted as an accuracy figure.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import { loadFixture } from '../test-support/backtest/load';
import {
  FROZEN_ENGINE_MIN_S, FROZEN_PARKED_RUN_S, FROZEN_RUN_MIN_S, SAME_TEMP_C, TEMP_FAULT_KINDS,
  frozenRunAround, frozenRuns, markRowValidity, ocvTempValid, parkedRunAround, type TempRow,
} from '../src/domain/frozenTemp';
import {
  KNOWN_ANNOTATIONS, KNOWN_CONTINUATIONS, TEMP_FROZEN_733A_SEED, annotationId, knownAnnotationRow,
  knownContinuationRow, type DqAnnotation,
} from '../src/domain/dataQuality';
import { FROZEN_LOOKBACK_S, FROZEN_RULE_MAX_S, detectFrozen } from '../src/lib/dq/detectFrozen';
import { mergeCandidates } from '../src/lib/dq';
import type { DetectorInput, DqSample } from '../src/lib/dq/types';
import { inTempFault } from '../src/lib/tempHealth';
import FROZEN_FIX from './fixtures/frozenTemp_733a_2026-10-18.json';

const DEV = '441d644f733a';
const FX = loadFixture('441d644f733a_20260929_20261020');
/** What the phone holds: every row on the BOARD clock, the logged temperature as stored (stuck or not). */
const SAMPLES: DqSample[] = FX.samples
  .filter((s) => s.volts != null && s.amps != null)
  .map((s) => ({ epoch_s: s.board_epoch_s, volts: s.volts!, amps: s.amps!, temp_c: s.temp_raw }))
  .sort((a, b) => a.epoch_s - b.epoch_s);
const ROWS: TempRow[] = SAMPLES.map((s) => ({ epoch_s: s.epoch_s, temp_c: s.temp_c, volts: s.volts }));
const FREEZE_START = 1792321696;               // board 2026-10-18 11:08:16Z, the first 19.63 row
const BEFORE_FREEZE = 1792321200;              // board 2026-10-18 11:00:00Z
const LAST_ROW = SAMPLES[SAMPLES.length - 1].epoch_s;

function input(over: Partial<DetectorInput> = {}): DetectorInput {
  return {
    deviceId: DEV, fromS: SAMPLES[0].epoch_s, toS: LAST_ROW, samples: SAMPLES,
    cranks: [], linkEvents: [], estimator: [], calibration: [], annotations: [], ...over,
  };
}

/* ------------------------------------------------------------------ */

describe('frozenRuns / the detector on the real 733a pull (in-sample regression pins)', () => {
  const cands = detectFrozen(input());

  test('one TEMP_FROZEN interval: it starts within 60 s of board 10-18 11:08:16Z and is open at the last row', () => {
    expect(cands).toHaveLength(1);
    const c = cands[0];
    expect(c.kind).toBe('TEMP_FROZEN');
    expect(Math.abs(c.from_s - FREEZE_START)).toBeLessThanOrEqual(60);
    expect(c.to_s).toBeNull();
    expect(c.extendable).toBe(true);
    expect(c.params).toEqual({ temp_c: 19.63 });
    // The fixture really ends inside the freeze (the newest row is still 19.63).
    expect(SAMPLES[SAMPLES.length - 1].temp_c).toBe(19.63);
  });

  test('the same on the plan\'s named slice (frozenTemp_733a_2026-10-18.json, 08:00-20:00Z): from 11:08:16Z, open', () => {
    const log = (FROZEN_FIX as unknown as { log: [number, number, number, number | null][] }).log;
    const c = detectFrozen(input({
      samples: log.map(([epoch_s, volts, amps, temp_c]) => ({ epoch_s, volts, amps, temp_c })),
      fromS: log[0][0], toS: log[log.length - 1][0],
    }));
    expect(c.map((x) => [x.from_s, x.to_s])).toEqual([[FREEZE_START, null]]);
  });

  test('zero TEMP_FROZEN intervals on 733a from 09-29 to 10-18 11:00Z', () => {
    expect(frozenRuns(ROWS).filter((r) => r.fromS < BEFORE_FREEZE)).toEqual([]);
    expect(cands.filter((c) => c.from_s < BEFORE_FREEZE)).toEqual([]);
  });

  test('the run is found from its first frozen row, and the parked rule alone also covers it', () => {
    const r = frozenRuns(ROWS);
    expect(r).toHaveLength(1);
    expect(r[0].fromS).toBe(FREEZE_START);
    expect(r[0].open).toBe(true);
    expect(parkedRunAround(ROWS, FREEZE_START + 4 * 3600)?.fromS).toBe(FREEZE_START);
  });

  test('equivalence: the refused crank set through annotations equals today\'s per-crank judgement (#85-95); difference 0', () => {
    const today = FX.cranks.filter((c) => c.epochS != null && c.tempC != null
      && frozenRunAround(ROWS, c.epochS, c.tempC) != null).map((c) => c.seq);
    expect(today).toEqual([85, 86, 87, 88, 89, 90, 91, 92, 93, 94, 95]);
    expect(FX.cranks.filter((c) => c.ctx.tempFrozen).map((c) => c.seq)).toEqual(today);

    // (a) the detector's own rows only, merged as the runner merges them.
    const now = 1_800_000_000;
    const detRows = mergeCandidates(DEV, cands, [], now);
    const viaDetector = FX.cranks.filter((c) => c.epochS != null && inTempFault(detRows, DEV, c.epochS)).map((c) => c.seq);
    expect(viaDetector).toEqual(today);

    // (b) with the seeded known faults and the continuation already on the phone (B1.3).
    const seeded: DqAnnotation[] = [
      ...KNOWN_ANNOTATIONS.filter((a) => a.device_id === DEV).map((a) => knownAnnotationRow(a, now)),
      ...KNOWN_CONTINUATIONS.filter((c) => c.device_id === DEV).map((c) => knownContinuationRow(c, now)),
    ];
    const merged = mergeCandidates(DEV, cands, seeded, now);
    const byId = new Map(seeded.map((a) => [a.id, a] as const));
    for (const r of merged) byId.set(r.id, r);
    const all = [...byId.values()];
    const viaSeeds = FX.cranks.filter((c) => c.epochS != null && inTempFault(all, DEV, c.epochS)).map((c) => c.seq);
    expect(viaSeeds).toEqual(today);
    // The analysis seed is never rewritten by the detector.
    expect(merged.find((r) => r.id === annotationId(DEV, 'TEMP_FROZEN', TEMP_FROZEN_733A_SEED.lo))).toBeUndefined();
  });

  test('ocvTempValid on the log: the 10-19 12-hour reading at 19.625 C is refused, the five before it are not', () => {
    const runs = frozenRuns(ROWS);
    const twelve = FX.ocvReadings.filter((r) => r.rested_s >= 43200).sort((a, b) => a.epoch_s - b.epoch_s);
    expect(twelve).toHaveLength(6);
    const verdicts = twelve.map((r) => ocvTempValid({ tempC: r.temp_c, atS: r.epoch_s, runs }));
    expect(verdicts.map((v) => v.valid)).toEqual([true, true, true, true, true, false]);
    // The whole run holds drives too, so the (older) engine rule names it.
    expect(verdicts[5].reason).toBe('frozen-engine');
  });
});

/* ------------------------------------------------------------------ */

describe('the rules, on synthetic runs', () => {
  const T0 = 1_790_000_000;
  /** One row a minute from T0 for `hours`, constant temperature, engine running for the first `engineMin` minutes. */
  const run = (hours: number, opts: { temp?: number; engineMin?: number; step?: number } = {}): TempRow[] => {
    const step = opts.step ?? 60;
    return Array.from({ length: Math.floor((hours * 3600) / step) + 1 }, (_, i) => ({
      epoch_s: T0 + i * step,
      temp_c: opts.temp ?? 20,
      volts: i * step < (opts.engineMin ?? 0) * 60 ? 14.1 : 12.6,
    }));
  };
  /** Bracket a run with moving temperatures so it is closed on both sides. */
  const bracket = (xs: TempRow[]): TempRow[] => [
    { epoch_s: xs[0].epoch_s - 60, temp_c: 21.5, volts: 12.6 },
    ...xs,
    { epoch_s: xs[xs.length - 1].epoch_s + 60, temp_c: 21.5, volts: 12.6 },
  ];

  test('a parked run of exactly one value for 2 h 59 min is valid; for 3 h 01 min, and for exactly 3 h, it is invalid', () => {
    const short = bracket(run(2 + 59 / 60));
    const long = bracket(run(3 + 1 / 60));
    expect(frozenRuns(short)).toEqual([]);
    expect(frozenRuns(long)).toHaveLength(1);
    expect(frozenRuns(long)[0].rule).toBe('parked');
    expect(ocvTempValid({ tempC: 20, atS: T0 + 3600, rows: short }).valid).toBe(true);
    expect(ocvTempValid({ tempC: 20, atS: T0 + 3600, rows: long })).toEqual({ valid: false, reason: 'frozen-parked' });
    // Exactly 3 h is "3 h or longer" (the plan's wording; the firmware's
    // runMs > kAnyStuckMs would accept it - the app takes the stricter edge).
    expect(frozenRuns(bracket(run(3)))).toHaveLength(1);
    expect(frozenRuns(bracket(run(3)))[0].rule).toBe('parked');
    expect(parkedRunAround(bracket(run(3)), T0 + 3600)).not.toBeNull();
    expect(parkedRunAround(short, T0 + 3600)).toBeNull();
    expect(FROZEN_PARKED_RUN_S).toBe(10800);
    expect(FROZEN_RULE_MAX_S).toBe(FROZEN_PARKED_RUN_S);
    expect(FROZEN_LOOKBACK_S).toBeGreaterThan(FROZEN_PARKED_RUN_S);
  });

  test('the engine rule is unchanged: 2 h with 10 min of engine', () => {
    const xs = bracket(run(FROZEN_RUN_MIN_S / 3600 + 0.05, { engineMin: 20 }));
    const r = frozenRuns(xs);
    expect(r).toHaveLength(1);
    expect(r[0].rule).toBe('engine');
    expect(r[0].engineS).toBeGreaterThanOrEqual(FROZEN_ENGINE_MIN_S);
    expect(ocvTempValid({ tempC: 20, atS: T0 + 600, rows: xs })).toEqual({ valid: false, reason: 'frozen-engine' });
    // Same run with 5 min of engine and under 3 h: neither rule.
    expect(frozenRuns(bracket(run(2.5, { engineMin: 5 })))).toEqual([]);
  });

  test('nulls inside a run do not break it', () => {
    const xs = bracket(run(3.5).map((r, i) => (i % 7 === 3 ? { ...r, temp_c: null } : r)));
    expect(frozenRuns(xs)).toHaveLength(1);
    expect(frozenRuns(xs)[0].fromS).toBe(T0);
  });

  test('a lone spike (> 5 C off both neighbours) inside a run neither breaks nor extends it; a 2-row excursion or a 1-LSB toggle does break it', () => {
    // 733a's own pattern: the sensor throws one garbage read (41.25 C) mid-freeze.
    const spiked = bracket(run(4).map((r, i) => (i === 100 ? { ...r, temp_c: 41.25 } : r)));
    expect(frozenRuns(spiked)).toHaveLength(1);
    expect(frozenRuns(spiked)[0]).toEqual(expect.objectContaining({ fromS: T0, toS: T0 + 4 * 3600, rule: 'parked' }));
    expect(ocvTempValid({ tempC: 20, atS: T0 + 3 * 3600, rows: spiked }).valid).toBe(false);
    // Two consecutive rows off the value are not a lone spike: the run splits (2 h 39 + 1 h 19, neither qualifies).
    const twoRow = bracket(run(4).map((r, i) => (i === 160 || i === 161 ? { ...r, temp_c: 41.25 } : r)));
    expect(frozenRuns(twoRow)).toEqual([]);
    // One LSB off for one row is a working sensor's step, not a spike: it still breaks the run.
    const lsb = bracket(run(4).map((r, i) => (i === 120 ? { ...r, temp_c: 20.0625 } : r)));
    expect(frozenRuns(lsb)).toEqual([]);
  });

  test('an open run stays open; a closed one closes at its last frozen row', () => {
    const open = run(4);
    expect(frozenRuns(open)[0].open).toBe(true);
    // B1.6 review round 2: closed takes TWO moved rows in a row (the detector's
    // closingCandidates rule). This asserted a close on bracket()'s ONE trailing
    // moved row, which is exactly the single-row close the review found; the
    // close is now asserted on two, and one trailing row is asserted open below.
    const end = T0 + 4 * 3600;
    const closed = [...run(4), { epoch_s: end + 60, temp_c: 21.5, volts: 12.6 }, { epoch_s: end + 120, temp_c: 21.5625, volts: 12.6 }];
    expect(frozenRuns(closed)[0].open).toBe(false);
    expect(frozenRuns(closed)[0].toS).toBe(end);
    // One moved row at the end of the log (bracket's trailing row, or a garbage
    // newest read that judgedRows cannot test as a spike): still open.
    expect(frozenRuns(bracket(run(4)))[0].open).toBe(true);
    expect(frozenRuns([...run(4), { epoch_s: end + 60, temp_c: 41.25, volts: 12.6 }])[0].open).toBe(true);
    // Trailing rows with no temperature do not close it.
    const tail = [...run(4), { epoch_s: T0 + 5 * 3600, temp_c: null, volts: 12.6 }];
    expect(frozenRuns(tail)[0].open).toBe(true);
  });

  test('B1.6 review round 2: one stray row does not close a qualified run; two in a row do; qualification itself is unchanged', () => {
    // The review's case: 250 min at 19.63, one 19.69, then 50 min at 19.63.
    const at = (i: number, temp_c: number | null): TempRow => ({ epoch_s: T0 + i * 60, temp_c, volts: 12.6 });
    const xs: TempRow[] = [];
    for (let i = 0; i <= 250; i++) xs.push(at(i, 19.63));
    xs.push(at(251, 19.69));
    for (let i = 252; i <= 302; i++) xs.push(at(i, 19.63));
    const r = frozenRuns(xs);
    expect(r).toHaveLength(1);
    // One interval, still open, running through the stray row to the newest one.
    expect(r[0]).toEqual(expect.objectContaining({ fromS: T0, toS: T0 + 302 * 60, rule: 'parked', open: true }));
    // So a reading in the 50 minutes after the stray row is still refused.
    expect(ocvTempValid({ tempC: 19.63, atS: T0 + 280 * 60, rows: xs })).toEqual({ valid: false, reason: 'frozen-parked' });
    // Two moved rows in a row then close it, at the last row still at the value.
    const recovered = [...xs, at(303, 20.0), at(304, 20.5), at(305, 21.0)];
    expect(frozenRuns(recovered)[0]).toEqual(expect.objectContaining({ toS: T0 + 302 * 60, open: false }));
    expect(ocvTempValid({ tempC: 21.0, atS: T0 + 305 * 60, rows: recovered }).valid).toBe(true);
    // Qualification is on the contiguous rows, exactly as before: 2 h + one
    // stray row + 2 h is two runs of 2 h, neither qualifies (a working sensor
    // is never joined into a freeze), and a 1-LSB dither never forms a run.
    const halves: TempRow[] = [];
    for (let i = 0; i <= 120; i++) halves.push(at(i, 20));
    halves.push(at(121, 20.0625));
    for (let i = 122; i <= 242; i++) halves.push(at(i, 20));
    halves.push(at(243, 21.5), at(244, 21.5625));
    expect(frozenRuns(halves)).toEqual([]);
    const dither = Array.from({ length: 12 * 60 }, (_, i) => at(i, 20 + (i % 2) * 0.0625));
    expect(frozenRuns(dither)).toEqual([]);
  });

  test('200 synthetic 3-hour freezes with 10 min or more of engine: 100 % detected', () => {
    let seed = 7;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    let found = 0;
    for (let k = 0; k < 200; k++) {
      const temp = Math.round((5 + rnd() * 50) * 16) / 16;
      const engineMin = 10 + Math.floor(rnd() * 50);
      const step = 10 + Math.floor(rnd() * 50);
      const xs = bracket(run(3, { temp: +temp.toFixed(2), engineMin, step }));
      const c = detectFrozen({ deviceId: 'synthetic', fromS: xs[0].epoch_s, toS: xs[xs.length - 1].epoch_s,
        samples: xs.map((r) => ({ ...r, amps: 0 })), cranks: [], linkEvents: [], estimator: [], calibration: [], annotations: [] });
      if (c.length === 1 && c[0].from_s === T0) found++;
    }
    expect(found).toBe(200);
  });

  test('200 synthetic 12-hour parks moving by one LSB: 0 detected', () => {
    let seed = 11;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    let detected = 0;
    for (let k = 0; k < 200; k++) {
      // A working sensor in a cooling bay: one 0.0625 C step every 5-60 min,
      // up or down (733a's longest natural constant run was 16 min).
      let q = Math.round(20 * 16);
      let next = T0 + (5 + rnd() * 55) * 60;
      const xs: TempRow[] = [];
      for (let t = T0; t <= T0 + 12 * 3600; t += 60) {
        if (t >= next) { q += rnd() < 0.5 ? -1 : 1; next = t + (5 + rnd() * 55) * 60; }
        xs.push({ epoch_s: t, temp_c: +(q / 16).toFixed(2), volts: 12.6 });
      }
      if (frozenRuns(xs).length) detected++;
    }
    expect(detected).toBe(0);
  });

  test('two logged values one LSB apart are different (SAME_TEMP_C is under one LSB)', () => {
    expect(SAME_TEMP_C).toBeLessThan(0.0625);
  });
});

/* ------------------------------------------------------------------ */

describe('ocvTempValid', () => {
  test('null, NaN and Infinity are not measurements', () => {
    for (const t of [null, undefined, NaN, Infinity, -Infinity]) {
      expect(ocvTempValid({ tempC: t as any, atS: 0 })).toEqual({ valid: false, reason: 'none' });
    }
  });
  test('the TEMP_STUCK flag alone invalidates', () => {
    expect(ocvTempValid({ tempC: 21.3, atS: 0, tempStuck: true })).toEqual({ valid: false, reason: 'stuck-flag' });
    expect(ocvTempValid({ tempC: 21.3, atS: 0, tempStuck: false })).toEqual({ valid: true, reason: null });
    expect(ocvTempValid({ tempC: 21.3, atS: 0, tempStuck: null })).toEqual({ valid: true, reason: null });
  });
  test('an annotation excluding temperature covers atS: invalid; a retracted one, another device, or a non-temperature kind: valid', () => {
    const a = (over: Partial<DqAnnotation>): DqAnnotation => ({
      id: 'x', device_id: DEV, kind: 'TEMP_FROZEN', from_s: 100, to_s: null, source: 'detector', detector: 'detectFrozen',
      detector_version: 1, params: null, note: null, retracted_at: null, created_at: 0, updated_at: 0, ...over,
    });
    const v = (anns: DqAnnotation[], atS = 200) => ocvTempValid({ tempC: 20, atS, annotations: anns, deviceId: DEV });
    expect(v([a({})])).toEqual({ valid: false, reason: 'annotation' });
    expect(v([a({ to_s: 150 })]).valid).toBe(true);
    expect(v([a({ retracted_at: 300 })]).valid).toBe(true);
    expect(v([a({ device_id: 'other' })]).valid).toBe(true);
    expect(v([a({ kind: 'RAIL' })]).valid).toBe(true);
    // Stricter than the four TEMP_* kinds: a boot burst also excludes temperature.
    expect(v([a({ kind: 'BOOT_BURST', to_s: 500 })]).valid).toBe(false);
    for (const k of TEMP_FAULT_KINDS) expect(v([a({ kind: k })]).valid).toBe(false);
  });
  test('markRowValidity marks, never drops', () => {
    const T0 = 1_790_000_000;
    const xs: TempRow[] = [
      { epoch_s: T0 - 60, temp_c: 22, volts: 12.6 },
      ...Array.from({ length: 200 }, (_, i) => ({ epoch_s: T0 + i * 60, temp_c: 20, volts: 12.6 })),
      { epoch_s: T0 + 200 * 60, temp_c: null, volts: 12.6 },
    ];
    const m = markRowValidity(xs);
    expect(m).toHaveLength(xs.length);
    expect(m[0].tempValid).toBe(true);
    expect(m[1].tempValid).toBe(false);
    expect(m[m.length - 1].tempValid).toBe(false);
  });
});

/* ------------------------------------------------------------------ */

describe('detectFrozen as a detector (lib/dq)', () => {
  const T0 = 1_790_000_000;
  const rows = (fromS: number, n: number, temp: (i: number) => number | null): DqSample[] =>
    Array.from({ length: n }, (_, i) => ({ epoch_s: fromS + i * 60, volts: 12.6, amps: -0.05, temp_c: temp(i) }));
  const base = (samples: DqSample[], annotations: DqAnnotation[] = []): DetectorInput => ({
    deviceId: 'd', fromS: samples[0].epoch_s, toS: samples[samples.length - 1].epoch_s, samples,
    cranks: [], linkEvents: [], estimator: [], calibration: [], annotations,
  });
  const openRow = (fromS: number, params: Record<string, unknown> | null): DqAnnotation => ({
    id: `d:TEMP_FROZEN:${fromS}`, device_id: 'd', kind: 'TEMP_FROZEN', from_s: fromS, to_s: null, source: 'detector',
    detector: 'detectFrozen', detector_version: 0, params, note: null, retracted_at: null, created_at: 1, updated_at: 1,
  });

  test('a run wholly before the judged window is not re-emitted; one reaching into it is', () => {
    const s = rows(T0, 400, (i) => (i < 300 ? 20 : 21 + i * 0.1));
    expect(detectFrozen({ ...base(s), fromS: T0 + 350 * 60 })).toEqual([]);
    expect(detectFrozen({ ...base(s), fromS: T0 + 250 * 60 })).toHaveLength(1);
  });

  test('a stored open row whose sensor has since moved gets a closing candidate at the last frozen row', () => {
    // The run began before the oldest row the phone holds: only the tail is in view.
    const s = rows(T0, 120, (i) => (i < 60 ? 19.63 : 19.63 + 0.0625 * (i - 59)));
    const c = detectFrozen(base(s, [openRow(T0 - 30 * 86400, { temp_c: 19.63 })]));
    expect(c).toEqual([expect.objectContaining({ kind: 'TEMP_FROZEN', from_s: T0 - 30 * 86400, to_s: T0 + 59 * 60, extendable: true })]);
    // Merged, it closes the stored row (the host path).
    const merged = mergeCandidates('d', c, [openRow(T0 - 30 * 86400, { temp_c: 19.63 })], 2_000_000_000);
    expect(merged).toEqual([expect.objectContaining({ id: `d:TEMP_FROZEN:${T0 - 30 * 86400}`, to_s: T0 + 59 * 60 })]);
  });

  test('a stored open row whose sensor recovered before the oldest row in view closes at the first moved row - 1', () => {
    const s = rows(T0, 60, (i) => 22 + 0.0625 * i);
    // params null (the seeded continuation): the frozen value is the first row seen, then the next row moved.
    const c = detectFrozen(base(s, [openRow(T0 - 86400, null)]));
    expect(c).toHaveLength(1);
    expect(c[0].to_s).toBe(T0);
    const c2 = detectFrozen(base(s, [openRow(T0 - 86400, { temp_c: 19.63 })]));
    expect(c2[0].to_s).toBe(T0 - 1);
  });

  test('a stored open row stays open while every row is still at its value, and with only nulls after it', () => {
    expect(detectFrozen(base(rows(T0, 60, () => 19.63), [openRow(T0 - 86400, { temp_c: 19.63 })]))).toEqual([]);
    expect(detectFrozen(base(rows(T0, 60, () => null), [openRow(T0 - 86400, { temp_c: 19.63 })]))).toEqual([]);
  });

  test('one moved row does not close a stored open row: a lone spike, a row under TEMP_INVALID, or a single last row wait', () => {
    const open = [openRow(T0 - 86400, { temp_c: 19.63 })];
    // A lone 41.25 C spike mid-freeze (733a's lead-up read): no close.
    expect(detectFrozen(base(rows(T0, 60, (i) => (i === 30 ? 41.25 : 19.63)), open))).toEqual([]);
    // A single small move that comes back: no close (two rows in a row are needed).
    expect(detectFrozen(base(rows(T0, 60, (i) => (i === 30 ? 19.69 : 19.63)), open))).toEqual([]);
    // A single moved row at the newest end: waits for the next sync.
    expect(detectFrozen(base(rows(T0, 60, (i) => (i === 59 ? 20.5 : 19.63)), open))).toEqual([]);
    // B1.6 review round 2: and the RUN rule agrees. 250 min at 19.63, one 19.69,
    // 50 more: frozenRuns used to emit a CLOSED candidate [T0, T0 + 249 min]
    // here, which mergeCandidates let the open row host - closing it on one row.
    const stray = rows(T0, 301, (i) => (i === 250 ? 19.69 : 19.63));
    const c = detectFrozen(base(stray, open));
    expect(c.every((x) => x.to_s === null)).toBe(true);
    expect(mergeCandidates('d', c, open, 2_000_000_000).find((x) => x.id === open[0].id)?.to_s ?? null).toBeNull();
    // A garbage newest row (not testable as a spike) does not close it either.
    const garbageLast = rows(T0, 301, (i) => (i === 300 ? 41.25 : 19.63));
    expect(detectFrozen(base(garbageLast, open)).every((x) => x.to_s === null)).toBe(true);
    // Two moved rows, both under a live TEMP_INVALID annotation: no close; retracted, it closes.
    const inv = (retracted: number | null): DqAnnotation => ({
      id: `d:TEMP_INVALID:${T0 + 30 * 60}`, device_id: 'd', kind: 'TEMP_INVALID', from_s: T0 + 30 * 60, to_s: T0 + 31 * 60,
      source: 'detector', detector: 'detectSpike', detector_version: 1, params: null, note: null, retracted_at: retracted,
      created_at: 1, updated_at: 1,
    });
    const twoMoved = rows(T0, 60, (i) => (i === 30 || i === 31 ? 22.5 : 19.63));
    expect(detectFrozen(base(twoMoved, [...open, inv(null)]))).toEqual([]);
    expect(detectFrozen(base(twoMoved, [...open, inv(T0)]))).toEqual([
      expect.objectContaining({ kind: 'TEMP_FROZEN', from_s: T0 - 86400, to_s: T0 + 29 * 60 }),
    ]);
  });

  test('733a\'s seeded continuation is extended by the real run and keeps the analysis seed untouched', () => {
    const now = 1_800_000_000;
    const cont = knownContinuationRow(KNOWN_CONTINUATIONS[0], now);
    // Rows after the seed's end, still frozen: the run the detector sees starts inside the seed.
    const tail = rows(TEMP_FROZEN_733A_SEED.hi + 60, 300, () => 19.63);
    const seeded = [knownAnnotationRow(KNOWN_ANNOTATIONS.find((a) => a.kind === 'TEMP_FROZEN' && a.device_id === DEV)!, now), cont];
    const inputRows = [...SAMPLES.filter((s) => s.epoch_s > TEMP_FROZEN_733A_SEED.hi - FROZEN_LOOKBACK_S), ...tail.map((r) => ({ ...r }))];
    const c = detectFrozen({ ...input({ samples: inputRows, annotations: seeded }), fromS: TEMP_FROZEN_733A_SEED.hi, toS: tail[tail.length - 1].epoch_s });
    const merged = mergeCandidates(DEV, c, seeded, now + 10);
    expect(merged.every((r) => r.source === 'detector')).toBe(true);
    const contAfter = merged.find((r) => r.id === cont.id);
    expect(contAfter?.to_s ?? null).toBeNull();
    expect(contAfter?.detector_version).toBe(1);
  });
});

/* ------------------------------------------------------------------ */

describe('markFrozenTemps / markFrozenAnchors read the temperature annotations (SOH-5(e)), over the shim database', () => {
  const base = {
    uptimeMs: 0, vRest: 12.62, vMin: 8.3, iPeak: -830, iAtVmin: -830, durationMs: 900, rInt: 0.0052, ccaEst: 0,
    sampleCount: 4000, flags: 70, bucketMs: 0.256, prePoints: 0, vMax: 14, iMax: 0, tVminMs: 0, tIpeakMs: 0,
    tRecoverMs: null, tCatchMs: 300,
  };
  const ann = (kind: DqAnnotation['kind'], from: number, to: number | null, over: Partial<DqAnnotation> = {}): DqAnnotation => ({
    id: `d1:${kind}:${from}`, device_id: 'd1', kind, from_s: from, to_s: to, source: 'detector', detector: 'x',
    detector_version: 1, params: null, note: null, retracted_at: null, created_at: 1, updated_at: 1, ...over,
  });

  test('a crank inside a TEMP_STUCK_REPORTED interval is tempFrozen with no log at all; a retracted one or another kind is not', async () => {
    let DB!: typeof import('../src/db');
    let T!: typeof import('../src/lib/tempHealth');
    jest.isolateModules(() => {
      DB = require('../src/db');
      T = require('../src/lib/tempHealth');
    });
    const t0 = 1_791_000_000;
    await DB.upsertAnnotation(ann('TEMP_STUCK_REPORTED', t0, t0 + 3600));
    await DB.upsertAnnotation(ann('TEMP_ABSENT', t0 + 10_000, null));
    await DB.upsertAnnotation(ann('TEMP_INVALID', t0 + 5000, t0 + 5100, { retracted_at: 2 }));
    await DB.upsertAnnotation(ann('RAIL', t0 + 7000, t0 + 7100));
    const cranks = [
      { ...base, seq: 1, epochS: t0 + 100, tempC: 25 },        // stuck flag
      { ...base, seq: 2, epochS: t0 + 5050, tempC: 25 },       // retracted
      { ...base, seq: 3, epochS: t0 + 7050, tempC: 25 },       // RAIL: not a temperature fault
      { ...base, seq: 4, epochS: t0 + 20_000, tempC: 25 },     // open TEMP_ABSENT
      { ...base, seq: 5, epochS: t0 + 4000, tempC: 25 },       // clear
    ] as any[];
    const marked = await T.markFrozenTemps('d1', cranks);
    expect(marked.filter((c) => c.tempFrozen).map((c) => c.seq)).toEqual([1, 4]);
    // decidedOnly: an annotated crank is decided (frozen); the others have no log to decide on.
    const decided = await T.markFrozenTemps('d1', cranks, { decidedOnly: true });
    expect(decided.map((c) => c.seq)).toEqual([1, 4]);
    const anchors = await T.markFrozenAnchors('d1', [
      { epochS: t0 + 100, volts: 12.6, tempC: 25 }, { epochS: t0 + 4000, volts: 12.6, tempC: 25 },
    ]);
    expect(anchors.map((a) => !!a.tempFrozen)).toEqual([true, false]);
    // Another device's annotation decides nothing here.
    expect((await T.markFrozenTemps('d2', cranks)).some((c) => c.tempFrozen)).toBe(false);
  });

  test('tempValidAt and liveTempGate: an open annotation closes the gate; with none, an open frozen run in the log does', async () => {
    let DB!: typeof import('../src/db');
    let T!: typeof import('../src/lib/tempHealth');
    jest.isolateModules(() => {
      DB = require('../src/db');
      T = require('../src/lib/tempHealth');
    });
    const t0 = 1_791_000_000;
    // Four hours of one value, parked, still going at the newest row.
    await DB.insertSamples('d3', Array.from({ length: 241 }, (_, i) => ({ epochS: t0 + i * 60, volts: 12.6, amps: -0.05, tempC: i === 0 ? 22 : 20, soc: null })) as any);
    expect(await T.liveTempGate('d3')).toEqual({ valid: false, reason: 'frozen-parked', sinceS: t0 + 60 });
    expect(await T.tempValidAt('d3', t0 + 3 * 3600, 20)).toEqual({ valid: false, reason: 'frozen-parked' });
    expect(await T.tempValidAt('d3', t0 + 3 * 3600, null)).toEqual({ valid: false, reason: 'none' });
    expect(await T.liveTempGate('d3', { tempStuck: true })).toEqual({ valid: false, reason: 'stuck-flag', sinceS: null });
    // A device with a moving temperature and no annotation: open.
    await DB.insertSamples('d4', Array.from({ length: 241 }, (_, i) => ({ epochS: t0 + i * 60, volts: 12.6, amps: -0.05, tempC: 20 + (i % 20) * 0.0625, soc: null })) as any);
    expect(await T.liveTempGate('d4')).toEqual({ valid: true, reason: null, sinceS: null });
    await DB.upsertAnnotation({ ...ann('TEMP_FROZEN', t0 + 600, null), id: annotationId('d4', 'TEMP_FROZEN', t0 + 600), device_id: 'd4' });
    expect(await T.liveTempGate('d4')).toEqual({ valid: false, reason: 'annotation', sinceS: t0 + 600 });
    // A closed annotation that ended before the newest row does not close the live gate...
    await DB.retractAnnotation(annotationId('d4', 'TEMP_FROZEN', t0 + 600), 5);
    await DB.upsertAnnotation({ ...ann('TEMP_FROZEN', t0 + 300, t0 + 1200), id: annotationId('d4', 'TEMP_FROZEN', t0 + 300), device_id: 'd4' });
    expect((await T.liveTempGate('d4')).valid).toBe(true);
    // ...but it still refuses a reading inside it.
    expect(await T.tempValidAt('d4', t0 + 900, 20.25)).toEqual({ valid: false, reason: 'annotation' });
  });

  test('B1.6 review round 2: a stored 12 h reading inside a parked freeze, no annotation at all: no history dot, notPlotted 1', async () => {
    let DB!: typeof import('../src/db');
    let T!: typeof import('../src/lib/tempHealth');
    jest.isolateModules(() => {
      DB = require('../src/db');
      T = require('../src/lib/tempHealth');
    });
    const { socHistory } = require('../src/domain/history');
    const t0 = 1_791_000_000;
    // A drive, then 13 h parked at one logged value (18.00 C) - no engine in the run.
    const drive = Array.from({ length: 180 }, (_, i) => ({ epochS: t0 - 1800 + i * 10, volts: 14.1, amps: 12, tempC: 30 + (i % 5) * 0.0625, soc: null }));
    const park = Array.from({ length: 13 * 60 + 1 }, (_, i) => ({ epochS: t0 + i * 60, volts: 12.55, amps: -0.03, tempC: 18, soc: null }));
    await DB.insertSamples('d6', [...drive, ...park] as any);
    expect(await DB.listAnnotations('d6')).toEqual([]);
    const readingS = t0 + 12 * 3600;
    expect(await T.tempValidAt('d6', readingS, 18)).toEqual({ valid: false, reason: 'frozen-parked' });
    const [a] = await T.markFrozenAnchors('d6', [{ epochS: readingS, volts: 12.55, tempC: 18, restedS: 43200 }]);
    expect(a.tempFrozen).toBe(true);
    const h = socHistory({ raw: [], rollups: [], anchors: [a], chemistry: 0, sinceS: 0 });
    expect(h.rested).toEqual([]);
    expect(h.notPlotted).toBe(1);
    // Control: the same night with a working sensor (one LSB every 10 min) keeps its dot.
    await DB.insertSamples('d7', [...drive, ...park.map((r, i) => ({ ...r, tempC: 18 + (Math.floor(i / 10) % 2) * 0.0625 }))] as any);
    const [b] = await T.markFrozenAnchors('d7', [{ epochS: readingS, volts: 12.55, tempC: 18, restedS: 43200 }]);
    expect(b.tempFrozen).toBeFalsy();
    expect(socHistory({ raw: [], rollups: [], anchors: [b], chemistry: 0, sinceS: 0 }).rested).toHaveLength(1);
  });

  test('tempInvalidAtFor reads the log rows it is handed (B1.6 review): a frozen reading is refused with no annotation; without the rows only annotations decide', async () => {
    let DB!: typeof import('../src/db');
    let T!: typeof import('../src/lib/tempHealth');
    jest.isolateModules(() => {
      DB = require('../src/db');
      T = require('../src/lib/tempHealth');
    });
    const t0 = 1_791_000_000;
    const rows = Array.from({ length: 241 }, (_, i) => ({ epoch_s: t0 + i * 60, volts: 12.6, amps: -0.05, temp_c: i === 0 ? 22 : 20 }));
    await DB.insertSamples('d5', rows.map((r) => ({ epochS: r.epoch_s, volts: r.volts, amps: r.amps, tempC: r.temp_c, soc: null })) as any);
    expect(await DB.listAnnotations('d5')).toEqual([]);
    const withLog = await T.tempInvalidAtFor('d5', rows);
    expect(withLog(t0 + 3 * 3600, 20)).toBe(true);
    expect(withLog(t0 + 3 * 3600, 21)).toBe(false);          // another value is not in the run
    expect(withLog(t0 + 3 * 3600, null)).toBe(true);          // no temperature is never a measurement
    const annotationsOnly = await T.tempInvalidAtFor('d5');
    expect(annotationsOnly(t0 + 3 * 3600, 20)).toBe(false);
  });
});
