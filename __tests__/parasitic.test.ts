/**
 * The parked draw (B3.4, plan TEM-5, decision D31, amendments C4 and C14,
 * decision D52). Chris asked for a warning when the car draws too much with
 * the key out; the hard part is not the threshold, it is refusing to accuse the
 * owner's car of a fault that is actually our own uncalibrated hardware.
 *
 * RE-WRITTEN by B3.4. The old file pinned assessParasitic's bands on a zeroed
 * board with NO temperature term: 'normal' under 50 mA, 'high' from 150 mA,
 * whatever the board temperature and zero temperature were. The plan replaces
 * that with the interval verdict against the offset band (plan 4.5), so those
 * point bands are gone by design; every invariant they guarded is kept below
 * (an unzeroed board never accuses, a rectified mean never convicts, the
 * settle gate, the half-capacity days-to-flat, one threshold table), and the
 * new rules are pinned on top: sign, interval, annotations, temperature.
 *
 * Labels: [synthetic] cases are constructed; [in-sample regression pin] cases
 * run the real 733a / 7402 fixtures and guard against drift - none of them is
 * accuracy evidence (plan section 1).
 */
import {
  assessParasitic, daysToFlat, fmtDays, fmtMilliamps, liveDrainConcern, parasiticAlertSeverity, parkOffsetBandA,
  parkReadFor, parkedDraw, parkedDrawFromRead, pointRuleSeverity, quiescentDrawAmps,
  CURRENT_OFFSET_WORST_CASE_A, MIN_QUIESCENT_S, PARASITIC_CONCERN_A, PARASITIC_ELEVATED_A, PARASITIC_NORMAL_A,
  PARK_TEMP_INVALID_FRACTION, PARK_TEMP_ROW_REACH_S,
  type ParkRead, type ParkedDraw, type ParkedDrawInput, type ParasiticInput,
} from '../src/domain/parasitic';
import { PARASITIC } from '../src/domain/chemistry';
import { currentOffsetBandA, INVALID_DELTA_T_C, type OffsetCal } from '../src/domain/bands';
import {
  GROUND_TEST_733A, KNOWN_ANNOTATIONS, KNOWN_CONTINUATIONS, knownAnnotationRow, knownContinuationRow, type DqAnnotation,
} from '../src/domain/dataQuality';
import { OFFSET_FITS } from '../src/domain/provenance';
import { loadFixture } from '../test-support/backtest/load';
import { restsOf } from '../test-support/backtest/rests';
import { NOT_KEPT } from '../test-support/backtest/bbfxCodec';

const A733 = '441d644f733a';
const T0 = 1_800_000_000;
const H = 3600;

/** A zeroed board in the offset fit, zeroed at `t0`, 100 µΩ, no itc. */
const zeroedCal = (t0 = 30, over: Partial<OffsetCal> = {}): OffsetCal =>
  ({ zeroed: true, zeroTempC: t0, shuntMicroOhm: 100, itcCountsPerC: null, deviceId: A733, ...over });

/**
 * A WORKING sensor at `tempC`: row k reads tempC, +1 LSB, tempC, -1 LSB, ...
 * (B1.6 x B3.4 integration). A temperature held to SAME_TEMP_C for 3 h or more
 * is a frozen sensor under B1.6's parked rule, and parkOffsetBandA now refuses
 * it, so a constant synthetic park would be banded at the invalid formula.
 * The toggle breaks every run, and over 4-row cycles its mean is tempC exactly
 * (the band is linear in T away from the zero temperature), so every expected
 * figure below is unchanged. An LSB is 1/16 °C (733a's frozen 19.625 °C).
 */
const LSB_C = 0.0625;
const working = (tempC: number | null, k: number): number | null =>
  tempC == null ? null : tempC + [0, LSB_C, 0, -LSB_C][k % 4];

/** A park of `hours` at `draw` amps out of the battery (positive = drain), at a steady board temperature (a working sensor). */
function input(draw: number, hours: number, tempC: number | null, over: Partial<ParkedDrawInput> = {}): ParkedDrawInput {
  const rows = [];
  for (let s = 0; s <= hours * H; s += 60) rows.push({ epoch_s: T0 + s, temp_c: working(tempC, s / 60) });
  return {
    parkRestAs: -draw * hours * H, parkRestSeconds: hours * H, parkRestIsNet: true,
    cal: zeroedCal(), park: { fromS: T0, toS: T0 + hours * H }, parkTempRows: rows, annotations: [], ratedAh: 50,
    ...over,
  };
}

const ann = (kind: DqAnnotation['kind'], fromS: number, toS: number | null, over: Partial<DqAnnotation> = {}): DqAnnotation => ({
  id: `${A733}:${kind}:${fromS}`, device_id: A733, kind, from_s: fromS, to_s: toS, source: 'analysis',
  detector: null, detector_version: 1, params: null, note: null, retracted_at: null, created_at: 0, updated_at: 0, ...over,
});

/* ------------------------------------------------------------------ */

describe('one parasitic threshold table', () => {
  it('chemistry PARASITIC is the parasitic.ts constants in mA', () => {
    expect(PARASITIC.normalMa).toBeCloseTo(PARASITIC_NORMAL_A * 1000, 9);
    expect(PARASITIC.concernMa).toBeCloseTo(PARASITIC_CONCERN_A * 1000, 9);
    expect(PARASITIC.severeMa).toBeCloseTo(PARASITIC_ELEVATED_A * 1000, 9);
  });

  it('is ordered and unchanged (0.050 / 0.085 / 0.150 A), and the settle window is 30 minutes', () => {
    expect([PARASITIC_NORMAL_A, PARASITIC_CONCERN_A, PARASITIC_ELEVATED_A]).toEqual([0.050, 0.085, 0.150]);
    expect(MIN_QUIESCENT_S).toBe(1800);
  });

  /*
   * parasitic.ts now imports bands.ts -> chemistry.ts / provenance.ts /
   * sohEstimation.ts, and chemistry.ts builds PARASITIC from these thresholds
   * at load. With chemistry.ts importing parasitic.ts, any of those loaded
   * first met a half-loaded module (NaN, or a crash in bands.ts's top level).
   * The thresholds live in the leaf parasiticThresholds.ts and chemistry.ts
   * imports the leaf; every load order must agree.
   */
  it.each([
    ['parasitic first', ['../src/domain/parasitic', '../src/domain/chemistry']],
    ['chemistry first', ['../src/domain/chemistry', '../src/domain/parasitic']],
    ['bands first', ['../src/domain/bands', '../src/domain/parasitic', '../src/domain/chemistry']],
    ['alerts first', ['../src/domain/alerts', '../src/domain/chemistry']],
    ['currentCaveat first', ['../src/domain/currentCaveat', '../src/domain/chemistry']],
    ['provenance first', ['../src/domain/provenance', '../src/domain/parasitic']],
    ['sohEstimation first', ['../src/domain/sohEstimation', '../src/domain/parasitic']],
    ['qualifier first', ['../src/domain/qualifier', '../src/domain/parasitic']],
  ])('no load order breaks the table (%s)', (_name, order) => {
    jest.isolateModules(() => {
      for (const m of order) require(m);
      const chem = require('../src/domain/chemistry');
      const par = require('../src/domain/parasitic');
      expect(chem.PARASITIC).toEqual({ normalMa: 50, concernMa: 85, severeMa: 150 });
      expect(par.PARASITIC_ELEVATED_A).toBe(0.150);
    });
  });
});

describe('parkedDraw: order of evaluation [synthetic]', () => {
  it('1. no accumulator -> unavailable, naming the firmware it needs', () => {
    const v = parkedDraw(input(0.025, 10, 30, { parkRestAs: null, parkRestSeconds: null }));
    expect(v.kind).toBe('unavailable');
    expect(v.detail).toMatch(/0\.21\.0/);
    expect(v.drawA).toBeNull();
    expect(parkedDraw(input(0.025, 0, 30)).kind).toBe('unavailable');           // no zero-length divide
  });

  it('2. under 30 minutes of quiescent passes -> settling, with no figure', () => {
    // Modules stay awake for minutes after key-off: a large, correct, non-fault mean.
    const v = parkedDraw(input(2.5, 0.1, 30));
    expect(v.kind).toBe('settling');
    expect(v.drawA).toBeNull();
    expect(parkedDraw(input(0.2, MIN_QUIESCENT_S / H, 31)).kind).not.toBe('settling');
    expect(parkedDraw(input(0.2, (MIN_QUIESCENT_S - 1) / H, 31)).kind).toBe('settling');
  });

  it('3. a current-purpose annotation over the park -> excluded, with no figure', () => {
    for (const kind of ['GROUND_TEST', 'INSTALL_CHANGE', 'RAIL', 'BOOT_BURST', 'INTERLEAVED', 'BENCH'] as const) {
      const v = parkedDraw(input(0.3, 10, 31, { annotations: [ann(kind, T0 + 5 * H, T0 + 5 * H)] }));
      expect(v.kind).toBe('excluded');
      expect(v.excludedBy).toEqual([kind]);
      expect(v.drawA).toBeNull();
      expect(v.bandA).toBeNull();
    }
    // An open annotation that started before the park covers it.
    expect(parkedDraw(input(0.3, 10, 31, { annotations: [ann('GROUND_TEST', T0 - H, null)] })).kind).toBe('excluded');
  });

  it('3. ...but not one that ends before, starts after, is retracted, or belongs to another board', () => {
    const others = [
      ann('GROUND_TEST', T0 - 3 * H, T0 - 1),
      ann('GROUND_TEST', T0 + 10 * H + 1, null),
      ann('GROUND_TEST', T0, null, { retracted_at: T0 }),
      ann('GROUND_TEST', T0, null, { device_id: 'aabbccddeeff', id: 'x' }),
    ];
    expect(parkedDraw(input(0.2, 10, 31, { annotations: others })).kind).toBe('assessed');
  });

  it('3. a re-timed clock shift does not exclude; an unreliable clock does (stricter than the plan)', () => {
    expect(parkedDraw(input(0.2, 10, 31, { annotations: [ann('CLOCK_SHIFTED', T0, T0 + H)] })).kind).toBe('assessed');
    expect(parkedDraw(input(0.2, 10, 31, { annotations: [ann('CLOCK_UNRELIABLE', T0, T0 + H)] })).kind).toBe('excluded');
  });

  it('3. a temperature-only annotation does not exclude the park; it removes those temperatures', () => {
    const v = parkedDraw(input(0.2, 10, 31, { annotations: [ann('TEMP_FROZEN', T0, null)] }));
    expect(v.kind).not.toBe('excluded');
    expect(v.tempInvalidFraction).toBe(1);
    expect(v.bandA).toBeCloseTo(currentOffsetBandA(zeroedCal(), null).a, 12);
  });

  it('3. a park that cannot be placed is not shown clear of a known fault', () => {
    const v = parkedDraw(input(0.2, 10, 31, { park: null, parkTempRows: null, annotations: [ann('GROUND_TEST', 1, 2)] }));
    expect(v.kind).toBe('excluded');
    expect(v.detail).toMatch(/not known/);
    // With no annotations at all there is nothing to be clear of.
    expect(parkedDraw(input(0.2, 10, 31, { park: null, parkTempRows: null })).kind).not.toBe('excluded');
  });
});

/*
 * B3.4 review round 2: the board's park accumulator is not reset by `zero`
 * (firmware Soc.h startPark() runs only on a new park), and the P3 procedure
 * zeroes a car that has been parked for at least an hour. Judging that park
 * with the post-zero band accused a 40 mA car of 173 mA ('high', critical).
 */
describe('3b. a park that began before the current calibration is not judged [synthetic]', () => {
  const ZERO_AT = T0 + 10 * H;
  /** The reviewer's reproduction: 10 h at the unzeroed +0.20 A offset, zeroed at 20 °C, then 2 h at a true 0.04 A. */
  const repro = (over: Partial<ParkedDrawInput> = {}): ParkedDrawInput => ({
    ...input(0, 12, 20),
    parkRestAs: -(0.20 * 10 * H + 0.04 * 2 * H), parkRestSeconds: 12 * H, parkRestIsNet: true,
    cal: zeroedCal(20), ...over,
  });
  const calAnn = (at: number, over: Partial<DqAnnotation> = {}) =>
    ann('CALIBRATION_CHANGE', at, at, { source: 'detector', detector: 'detectCalibrationChange', params: { changed: ['zero_counts', 'zeroed'] }, ...over });

  it('the failure it fixes: with no calibration time, the mixed park reads 173 mA and is judged high', () => {
    const v = parkedDraw(repro());
    expect(v.kind).toBe('assessed');
    expect(v.band).toBe('high');
    expect(Math.round(v.drawA! * 1000)).toBe(173);
  });

  it('calibratedAt inside the park -> excluded, no figure, no alert', () => {
    const v = parkedDraw(repro({ calibratedAt: ZERO_AT }));
    expect(v.kind).toBe('excluded');
    expect(v.excludedBy).toEqual(['CALIBRATION_CHANGE']);
    expect(v.drawA).toBeNull();
    expect(v.bandA).toBeNull();
    expect(v.detail).toMatch(/began before the current channel's latest calibration/);
    expect(parasiticAlertSeverity({ parked: v })).toBeNull();
  });

  it('a live current-channel CALIBRATION_CHANGE inside the park (calibratedAt unknown, 0 or null) -> excluded', () => {
    for (const calibratedAt of [undefined, null, 0]) {
      const v = parkedDraw(repro({ calibratedAt, annotations: [calAnn(ZERO_AT)] }));
      expect(v.kind).toBe('excluded');
      expect(v.drawA).toBeNull();
      expect(parasiticAlertSeverity({ parked: v })).toBeNull();
    }
    // Unknown params count as a current change: the refusing direction.
    expect(parkedDraw(repro({ annotations: [calAnn(ZERO_AT, { params: null })] })).kind).toBe('excluded');
  });

  it('a park measured wholly under an older calibration is not judged with the current one', () => {
    // The zero came after the park ended; `cal` is the calibration now.
    expect(parkedDraw(input(0.2, 10, 31, { calibratedAt: T0 + 11 * H })).kind).toBe('excluded');
    expect(parkedDraw(input(0.2, 10, 31, { annotations: [calAnn(T0 + 11 * H)] })).kind).toBe('excluded');
  });

  it('a park that cannot be placed is not shown to postdate a known calibration', () => {
    const v = parkedDraw(input(0.2, 10, 31, { park: null, parkTempRows: null, calibratedAt: T0 }));
    expect(v.kind).toBe('excluded');
    expect(v.detail).toMatch(/when this park began is not known/);
    expect(parkedDraw(input(0.2, 10, 31, { park: null, parkTempRows: null, annotations: [calAnn(T0)] })).kind).toBe('excluded');
  });

  it('controls: a park that began after the calibration is still judged', () => {
    expect(parkedDraw(input(0.2, 10, 31, { calibratedAt: T0 - H })).band).toBe('high');
    expect(parkedDraw(input(0.2, 10, 31, { calibratedAt: T0 })).band).toBe('high');      // zeroed at the park's first row
    expect(parkedDraw(input(0.2, 10, 31, { annotations: [calAnn(T0 - H)] })).band).toBe('high');
    // A voltage-trim-only change does not touch the current channel; a retracted
    // one or another board's is not this board's calibration.
    expect(parkedDraw(input(0.2, 10, 31, { annotations: [calAnn(T0 + 5 * H, { params: { changed: ['v_gain_ppm', 'v_offset_uv'] } })] })).band).toBe('high');
    expect(parkedDraw(input(0.2, 10, 31, { annotations: [calAnn(T0 + 5 * H, { retracted_at: T0 })] })).band).toBe('high');
    expect(parkedDraw(input(0.2, 10, 31, { annotations: [calAnn(T0 + 5 * H, { device_id: 'aabbccddeeff', id: 'y' })] })).band).toBe('high');
    // Unplaceable park, but nothing known to be clear of: judged as before.
    expect(parkedDraw(input(0.2, 10, 31, { park: null, parkTempRows: null, calibratedAt: 0 })).kind).not.toBe('excluded');
  });

  it('it comes after the settle gate and the fault annotations', () => {
    expect(parkedDraw(input(0.2, 0.25, 31, { calibratedAt: T0 + 600 })).kind).toBe('settling');
    expect(parkedDraw(input(0.2, 10, 31, { calibratedAt: ZERO_AT, annotations: [ann('GROUND_TEST', T0, null)] })).excludedBy).toEqual(['GROUND_TEST']);
  });
});

/*
 * B3.4 review round 2: bands.ts's invalid formula takes |ΔT| = 35 °C, narrower
 * than the validated -20..60 °C range. With not one valid temperature in the
 * park, U is not a bound, so nothing is judged on it.
 */
describe('a park with no valid temperature anywhere is not judged [synthetic]', () => {
  it('zeroed at 30 °C, a winter park with a frozen or absent sensor: a figure, no verdict', () => {
    // Really -20 °C: the band there is 650 mA, the invalid formula 470 mA.
    for (const draw of [0.55, 0.60, 0.9, 0.01]) {
      const v = parkedDraw(input(draw, 10, null));
      expect(v.tempInvalidFraction).toBe(1);
      expect(v.kind).toBe('inconclusive');
      expect(v.band).toBeUndefined();
      expect(v.drawA).toBeCloseTo(draw, 12);
      expect(v.bandA).toBeCloseTo(currentOffsetBandA(zeroedCal(30), null).a, 12);
      expect(v.detail).toMatch(/board temperature is not known at any point in this park/);
      expect(parasiticAlertSeverity({ parked: v })).toBeNull();
    }
    // The same through a TEMP_FROZEN annotation over every row.
    expect(parkedDraw(input(0.6, 10, 31, { annotations: [ann('TEMP_FROZEN', T0 - H, null)] })).kind).toBe('inconclusive');
  });

  it('control: one valid row in the park lets it be judged, with the invalid share at the wider of the two bands', () => {
    const rows = Array.from({ length: 601 }, (_, k) => ({ epoch_s: T0 + k * 60, temp_c: k === 300 ? 31 : null }));
    const v = parkedDraw(input(0.9, 10, null, { parkTempRows: rows }));
    expect(v.tempInvalidFraction!).toBeLessThan(1);
    expect(v.kind).toBe('assessed');
  });
});

describe('the band: time-weighted offset over the park [synthetic]', () => {
  const cal = zeroedCal(30);

  it('is the band at the park temperature for a constant one', () => {
    expect(parkOffsetBandA(cal, { fromS: T0, toS: T0 + 10 * H }, input(0, 10, 31).parkTempRows, []).a)
      .toBeCloseTo(currentOffsetBandA(cal, 31).a, 12);
  });

  it('is the time-weighted mean across temperatures (the accumulator is a time average)', () => {
    const rows = [
      ...Array.from({ length: 61 }, (_, k) => ({ epoch_s: T0 + k * 60, temp_c: 20 })),            // 1 h at 20 °C
      ...Array.from({ length: 180 }, (_, k) => ({ epoch_s: T0 + H + (k + 1) * 60, temp_c: 40 })), // 3 h at 40 °C
    ];
    const u = parkOffsetBandA(cal, { fromS: T0, toS: T0 + 4 * H }, rows, []);
    const want = (currentOffsetBandA(cal, 20).a * 1 + currentOffsetBandA(cal, 40).a * 3) / 4;
    expect(u.a).toBeCloseTo(want, 3);
    expect(u.invalidFraction).toBeCloseTo(0, 6);
  });

  it('over half the park with no valid temperature takes the invalid formula for all of it', () => {
    const half = (frac: number) => Array.from({ length: 601 }, (_, k) => ({ epoch_s: T0 + k * 60, temp_c: k / 600 < frac ? null : working(31, k) }));
    const wide = currentOffsetBandA(cal, null).a;
    const over = parkOffsetBandA(cal, { fromS: T0, toS: T0 + 10 * H }, half(0.6), []);
    expect(over.invalidFraction).toBeGreaterThan(PARK_TEMP_INVALID_FRACTION);
    expect(over.a).toBeCloseTo(wide, 12);
    expect(over.caps).toContain('temperature-invalid');
    // Under half: the invalid share is still banded at the invalid formula (never narrower).
    const under = parkOffsetBandA(cal, { fromS: T0, toS: T0 + 10 * H }, half(0.4), []);
    expect(under.invalidFraction).toBeLessThan(PARK_TEMP_INVALID_FRACTION);
    expect(under.a).toBeGreaterThan(currentOffsetBandA(cal, 31).a);
    expect(under.a).toBeLessThan(wide);
    expect(PARK_TEMP_INVALID_FRACTION).toBe(0.5);
    expect(INVALID_DELTA_T_C).toBe(35);
  });

  /*
   * B3.4 review: bands.ts's invalid formula (|ΔT| = 35 °C) is narrower than a
   * valid row 50 °C from the zero temperature, so "over half invalid takes the
   * invalid formula" narrowed U from 650 to 470 mA and turned a 530 mA draw
   * into 'elevated'. Missing data may never narrow the band.
   */
  it('missing temperatures never narrow U below what the valid rows give', () => {
    const cold = (fracInvalid: number) => Array.from({ length: 601 }, (_, k) => ({ epoch_s: T0 + k * 60, temp_c: k / 600 < fracInvalid ? null : working(-20, k) }));
    const allValid = parkOffsetBandA(cal, { fromS: T0, toS: T0 + 10 * H }, cold(0), []);
    expect(allValid.a).toBeCloseTo(0.650, 6);                        // (5.0 + 1.2 x 50) µV / 100 µΩ
    expect(currentOffsetBandA(cal, null).a).toBeCloseTo(0.470, 6);   // the invalid formula is narrower
    for (const f of [0.2, 0.4, 0.6, 0.9]) {
      expect(parkOffsetBandA(cal, { fromS: T0, toS: T0 + 10 * H }, cold(f), []).a).toBeGreaterThanOrEqual(allValid.a - 1e-12);
    }
    // The review's reproduction: 60 % invalid, 530 mA - inconclusive, as all-valid data gives.
    const rows = cold(0.6);
    expect(parkedDraw(input(0.530, 10, -20, { parkTempRows: rows })).kind).toBe('inconclusive');
    expect(parkedDraw(input(0.530, 10, -20)).kind).toBe('inconclusive');
    expect(parasiticAlertSeverity({ parked: parkedDraw(input(0.530, 10, -20, { parkTempRows: rows })) })).toBeNull();
  });

  it('a hole in the log is time with no temperature; a row reaches 10 minutes either side', () => {
    expect(PARK_TEMP_ROW_REACH_S).toBe(600);
    // Two rows one LSB apart: a working sensor (two equal rows 10 h apart are
    // a frozen run under B1.6 - a hole never breaks one; see the test below).
    const rows = [{ epoch_s: T0, temp_c: 31 }, { epoch_s: T0 + 10 * H, temp_c: 31 + LSB_C }];
    const u = parkOffsetBandA(cal, { fromS: T0, toS: T0 + 10 * H }, rows, []);
    expect(u.invalidFraction).toBeCloseTo(1 - 1200 / (10 * H), 6);
    expect(u.a).toBeCloseTo(currentOffsetBandA(cal, null).a, 12);
  });

  /*
   * B1.6 x B3.4 integration: TEMPV says a frozen sensor's value is not a
   * measurement, whether or not the TEMP_FROZEN detector has run. Before the
   * integration, parkOffsetBandA saw a freeze only through annotations, so a
   * phone without them banded a 10 h park at the stuck value.
   */
  it('a frozen sensor in the log (B1.6 parked rule, no annotation) is no temperature', () => {
    const flat = (hours: number) => Array.from({ length: hours * 60 + 1 }, (_, k) => ({ epoch_s: T0 + k * 60, temp_c: 31 }));
    const u = parkOffsetBandA(cal, { fromS: T0, toS: T0 + 10 * H }, flat(10), []);
    expect(u.invalidFraction).toBeCloseTo(1, 12);
    expect(u.a).toBeCloseTo(currentOffsetBandA(cal, null).a, 12);
    expect(u.caps).toContain('temperature-invalid');
    // What it used to be: the stuck value's band, 62 mA against 470 mA here.
    expect(currentOffsetBandA(cal, 31).a).toBeLessThan(u.a / 4);
    // The verdict: 0.200 A is 'high' on a working sensor at 31 °C, and not judged on a frozen one.
    expect(parkedDraw(input(0.2, 10, 31)).kind).toBe('assessed');
    const frozen = parkedDraw(input(0.2, 10, 31, { parkTempRows: flat(10) }));
    expect(frozen.kind).toBe('inconclusive');
    expect(frozen.tempInvalidFraction).toBeCloseTo(1, 12);
    expect(parasiticAlertSeverity({ parked: frozen })).toBeNull();
    // Two equal readings 10 h apart: a hole does not break a run (frozenTemp.ts).
    const two = parkOffsetBandA(cal, { fromS: T0, toS: T0 + 10 * H }, [{ epoch_s: T0, temp_c: 31 }, { epoch_s: T0 + 10 * H, temp_c: 31 }], []);
    expect(two.invalidFraction).toBeCloseTo(1, 12);
    // Control: the same value held for under 3 h is still a measurement.
    const short = parkOffsetBandA(cal, { fromS: T0, toS: T0 + 2.5 * H }, flat(2.5), []);
    expect(short.invalidFraction).toBeCloseTo(0, 12);
    expect(short.a).toBeCloseTo(currentOffsetBandA(cal, 31).a, 12);
    // Rows that carry volts: the engine rule applies too (2 h, 10 min of engine).
    const eng = Array.from({ length: 151 }, (_, k) => ({ epoch_s: T0 + k * 60, temp_c: 31, volts: k < 15 ? 14.2 : 12.6 }));
    expect(parkOffsetBandA(cal, { fromS: T0, toS: T0 + 2.5 * H }, eng, []).invalidFraction).toBeCloseTo(1, 12);
    expect(parkOffsetBandA(cal, { fromS: T0, toS: T0 + 2.5 * H }, eng.map(({ volts: _v, ...r }) => r), []).invalidFraction)
      .toBeCloseTo(0, 12);
  });

  it('no rows, or no span: the invalid formula', () => {
    expect(parkOffsetBandA(cal, { fromS: T0, toS: T0 + H }, [], []).a).toBeCloseTo(currentOffsetBandA(cal, null).a, 12);
    expect(parkOffsetBandA(cal, null, null, []).invalidFraction).toBe(1);
  });
});

describe('the package acceptance cases [synthetic: zeroed at T0 = 30 °C, no itc, 100 µΩ]', () => {
  it('31 °C at 0.200 A: U = 62 mA, "high" when the accumulator is net', () => {
    const v = parkedDraw(input(0.200, 10, 31));
    expect(v.bandA).toBeCloseTo(0.062, 6);              // (5.0 + 1.2 x 1) µV / 100 µΩ
    expect(v.kind).toBe('assessed');
    expect(v.band).toBe('high');
    expect(v.detail).toMatch(/200 mA ± 62 mA is more than a parked car should draw/);
  });

  it('...and only "elevated" when it is rectified (an upper bound never convicts)', () => {
    for (const semantics of [false, null, undefined]) {
      const v = parkedDraw(input(0.200, 10, 31, { parkRestIsNet: semantics }));
      expect(v.band).toBe('elevated');
      expect(v.detail).toMatch(/upper bound/);
    }
  });

  it('20 °C at 0.120 A: U = 170 mA, inconclusive', () => {
    const v = parkedDraw(input(0.120, 10, 20));
    expect(v.bandA).toBeCloseTo(0.170, 6);              // (5.0 + 1.2 x 10) µV / 100 µΩ
    expect(v.kind).toBe('inconclusive');
    expect(v.band).toBeUndefined();
    expect(v.detail).toMatch(/^Measured 120 mA ± 170 mA; the current channel's uncertainty at this temperature is too large to judge/);
  });

  it('a board outside the offset fit takes the C10 envelope, so a wider band', () => {
    const v = parkedDraw(input(0.200, 10, 31, { cal: zeroedCal(30, { deviceId: 'aabbccddeeff' }) }));
    expect(v.bandA).toBeGreaterThan(0.062);
    expect(v.caps).toContain('outside-validated-domain');
  });
});

describe('the interval verdict [synthetic]', () => {
  // At the zero temperature on 100 µΩ, U is the 50 mA zeroed floor.
  // At exactly the zero temperature the band has its kink, so a dithering
  // sensor's mean band sits above band(T0). These pins need T = T0 exactly, so
  // they hold one value over a 2.5 h park: under B1.6's 3 h parked rule, a
  // working sensor (B1.6 x B3.4 integration).
  const flatAt = (tempC: number, hours: number) =>
    Array.from({ length: hours * 60 + 1 }, (_, k) => ({ epoch_s: T0 + k * 60, temp_c: tempC }));
  const atT0 = (draw: number, net = true) =>
    parkedDraw(input(draw, 2.5, 30, { parkRestIsNet: net, parkTempRows: flatAt(30, 2.5) }));

  it("'elevated' needs the band's lower edge at the normal line: draw - U >= 0.050", () => {
    expect(atT0(0.100).band).toBe('elevated');
    expect(atT0(0.0999).kind).toBe('inconclusive');
  });

  it("'high' needs net, draw >= 0.150 and draw - U >= 0.085 (C14 / D52)", () => {
    expect(atT0(0.150).band).toBe('high');
    expect(atT0(0.1499).band).toBe('elevated');
    // Where the band is wider, draw >= 0.150 is not enough: the lower edge must clear 0.085.
    const at40 = (d: number) => parkedDraw(input(d, 10, 40));   // U = 170 mA
    expect(at40(0.254).band).toBe('elevated');
    expect(at40(0.256).band).toBe('high');
  });

  it("'normal' needs the whole band under the line: draw + U < 0.050", () => {
    // The 50 mA zeroed floor on 100 µΩ: nothing positive can be called normal.
    expect(atT0(0.001).kind).toBe('inconclusive');
    // A 300 µΩ shunt puts the floor at 16.7 mA.
    const big = (d: number) => parkedDraw(input(d, 10, 30, { cal: zeroedCal(30, { shuntMicroOhm: 300 }) }));
    expect(big(0.030).band).toBe('normal');
    expect(big(0.0334).kind).toBe('inconclusive');
  });

  it('daysToFlat comes only with an assessment of a positive draw, from the battery\'s own Ah', () => {
    const v = atT0(0.200);
    expect(v.daysToFlat).toBeCloseTo(daysToFlat(0.200, 50)!, 9);
    expect(parkedDraw(input(0.200, 10, 30, { ratedAh: null })).daysToFlat).toBeNull();
    expect(parkedDraw(input(0.200, 10, 30, { ratedAh: null })).detail).not.toMatch(/days|weeks|hours/);
    expect(parkedDraw(input(0.120, 10, 20)).daysToFlat).toBeUndefined();
  });

  it('a rectified mean under the normal line still clears the car, with the upper-bound caveat', () => {
    // An upper bound below the line means the real draw is lower still.
    const v = parkedDraw(input(0.0, 10, 30, { parkRestIsNet: false, cal: zeroedCal(30, { shuntMicroOhm: 300 }) }));
    expect(v.kind).toBe('assessed');
    expect(v.band).toBe('normal');
    expect(v.detail).toMatch(/upper bound/);
  });

  it('a net assessment does not carry the upper-bound caveat', () => {
    const v = atT0(0.200);
    expect(v.band).toBe('high');
    expect(v.net).toBe(true);
    expect(v.detail).not.toMatch(/upper bound/);
  });
});

describe('sign: a current into the battery is never a drain [synthetic]', () => {
  it('+0.08 A parked (into the battery) is never elevated or high, and says it reads as charging', () => {
    for (const t of [10, 20, 30, 31, 45, 60]) {
      for (const net of [true, false]) {
        const v = parkedDraw(input(-0.08, 10, t, { parkRestIsNet: net }));
        expect(v.drawA).toBeCloseTo(-0.08, 9);                       // signed, never abs
        expect(v.charging).toBe(true);
        expect(['high', 'elevated']).not.toContain(v.band);
        // Never 'normal' either (D52): beyond U or inside it, inconclusive.
        expect(v.kind).toBe('inconclusive');
        expect(v.band).toBeUndefined();
        expect(v.detail).toMatch(/reads as charging while parked - an offset, not a car fault/);
        expect(parasiticAlertSeverity({ parked: v })).toBeNull();
      }
    }
  });

  it('a negative draw beyond U is inconclusive with the charging text', () => {
    const v = parkedDraw(input(-0.300, 10, 31));                     // U 62 mA
    expect(v.kind).toBe('inconclusive');
    expect(v.detail).toMatch(/^Measured -300 mA ± 62 mA: this reads as charging while parked - an offset, not a car fault\./);
  });

  /*
   * B3.4 review: a negative draw INSIDE U went on to the band and came out
   * "-10 mA ± 50 mA parked, which is normal". D52 / C14: a negative draw is
   * 'inconclusive'. Net charge in may be a maintainer supplying the car's
   * draw, so -10 mA net can hide a 300 mA fault; it cannot clear the car.
   */
  it('a negative draw inside U is inconclusive too, never "normal", on any shunt', () => {
    for (const shunt of [100, 300]) {
      for (const t of [30, 31]) {
        const cal = zeroedCal(30, { shuntMicroOhm: shunt });
        const U = currentOffsetBandA(cal, t).a;
        for (const frac of [0.05, 0.3, 0.6, 0.99]) {
          for (const net of [true, false]) {
            const v = parkedDraw(input(-frac * U, 10, t, { cal, parkRestIsNet: net }));
            expect(v.charging).toBe(true);
            expect(v.kind).toBe('inconclusive');
            expect(v.band).toBeUndefined();
            expect(v.detail).toMatch(/reads as charging while parked - an offset, not a car fault, or a charger or maintainer/);
            expect(v.detail).toMatch(/cannot show that the car's draw is normal/);
            expect(v.detail).not.toMatch(/which is normal/);
            expect(parasiticAlertSeverity({ parked: v })).toBeNull();
          }
        }
      }
    }
    // The review's reproductions, exactly.
    expect(parkedDraw(input(-0.010, 10, 30)).kind).toBe('inconclusive');
    expect(parkedDraw(input(-0.020, 10, 31)).kind).toBe('inconclusive');
    for (const d of [-0.005, -0.015]) {
      expect(parkedDraw(input(d, 10, 30, { cal: zeroedCal(30, { shuntMicroOhm: 300 }) })).kind).toBe('inconclusive');
    }
    // Control: zero itself is not charging, and on 300 µΩ at T0 it is normal.
    expect(parkedDraw(input(0, 10, 30, { cal: zeroedCal(30, { shuntMicroOhm: 300 }) })).band).toBe('normal');
  });

  it('the point rule is sign-correct: +0.2 A at rest never raises', () => {
    const p = { amps: 0.2, atRest: true, restedSeconds: 7200, zeroed: true };
    expect(pointRuleSeverity(p)).toBeNull();
    expect(liveDrainConcern(p)).toBe(false);
    expect(pointRuleSeverity({ ...p, amps: -0.2 })).toBe('critical');
  });

  it("the point rule keeps today's sensor-fault gate: an implausible reading is a broken channel, not a drain", () => {
    const p = { amps: -50, atRest: true, restedSeconds: 7200, zeroed: true };
    expect(pointRuleSeverity(p)).toBe('critical');                    // the gate is what stops it
    expect(pointRuleSeverity({ ...p, sensorFault: true })).toBeNull();
    expect(parasiticAlertSeverity({ point: { ...p, sensorFault: true } })).toBeNull();
    expect(pointRuleSeverity({ ...p, amps: -0.2, sensorFault: false })).toBe('critical');
  });
});

describe('AN UNZEROED BOARD MAY NOT ACCUSE THE CAR [synthetic]', () => {
  const unzeroed = (over: Partial<OffsetCal> = {}): OffsetCal => ({ zeroed: false, shuntMicroOhm: 100, deviceId: A733, ...over });

  it('is never assessed, whatever the draw, temperature, shunt or net flag', () => {
    for (const draw of [-1, -0.2, 0, 0.05, 0.2, 0.5, 1, 3]) {
      for (const t of [0, 19.8, 25, 40, 60, null]) {
        for (const shunt of [50, 100, 300]) {
          for (const zeroedButNoT0 of [false, true]) {
            const cal = zeroedButNoT0 ? { zeroed: true, zeroTempC: null, shuntMicroOhm: shunt, deviceId: A733 } : unzeroed({ shuntMicroOhm: shunt });
            const v = parkedDraw(input(draw, 10, t, { cal }));
            expect(v.kind).toBe('inconclusive');
            expect(v.caps).toContain('unzeroed-current');
            expect(parasiticAlertSeverity({ parked: v })).toBeNull();
          }
        }
      }
    }
  });

  it('says why, and the band is the plan-4.5 unzeroed one: 375 mA at 25 °C on 733a', () => {
    // 25 °C is the unzeroed band's kink: one value over 2.5 h, a working sensor
    // under B1.6's 3 h parked rule (see atT0).
    const rows25 = Array.from({ length: 151 }, (_, k) => ({ epoch_s: T0 + k * 60, temp_c: 25 }));
    const v = parkedDraw(input(0.3, 2.5, 25, { cal: unzeroed(), parkTempRows: rows25 }));
    expect(v.bandA).toBeCloseTo(0.375, 9);                            // 37.5 µV / 100 µΩ
    expect(v.detail).toMatch(/never been zeroed/);
    expect(v.detail).toMatch(/cable off the busbar/);
    const z = parkedDraw(input(0.3, 10, 25, { cal: { zeroed: true, zeroTempC: null, shuntMicroOhm: 100, deviceId: A733 } }));
    expect(z.detail).toMatch(/zero temperature .* is not known/);
  });
});

describe('universality [synthetic sweep: shunt 50-300 µΩ, Ah 35-100, -20..60 °C]', () => {
  it('the verdict does not depend on Ah except daysToFlat, and the band scales as 1/shunt', () => {
    for (const shunt of [50, 75, 100, 150, 200, 300]) {
      for (const t of [-20, 0, 20, 30, 45, 60]) {
        for (const draw of [-0.2, 0, 0.03, 0.08, 0.12, 0.16, 0.25, 0.6]) {
          const cal = zeroedCal(30, { shuntMicroOhm: shunt });
          const ref = parkedDraw(input(draw, 10, t, { cal, ratedAh: 50 }));
          for (const ah of [35, 50, 64, 100]) {
            const v = parkedDraw(input(draw, 10, t, { cal, ratedAh: ah }));
            expect([v.kind, v.band, v.bandA]).toEqual([ref.kind, ref.band, ref.bandA]);
            if (v.daysToFlat != null) expect(v.daysToFlat).toBeCloseTo((ah * 0.5) / draw / 24, 9);
          }
          const at100 = parkedDraw(input(draw, 10, t, { cal: zeroedCal(30, { shuntMicroOhm: 100 }) }));
          expect(ref.bandA! * shunt).toBeCloseTo(at100.bandA! * 100, 9);
        }
      }
    }
  });
});

describe('the deprecated wrappers (C4) delegate to parkedDraw', () => {
  const park = (amps: number, hours: number, over: Partial<ParasiticInput> = {}): ParasiticInput => ({
    parkRestAs: -amps * hours * H, parkRestSeconds: hours * H, parkAs: -amps * hours * H, parkSeconds: hours * H,
    zeroed: true, ratedAh: 50, parkRestIsNet: true, ...over,
  });

  it('unavailable and settling carry over', () => {
    const v = assessParasitic(park(0.025, 10, { parkRestAs: null, parkRestSeconds: null }));
    expect(v.kind).toBe('unavailable');
    expect((v as any).detail).toMatch(/0\.21\.0/);
    expect(assessParasitic(park(2.5, 0.1)).kind).toBe('settling');
  });

  it('an unzeroed board is "uncalibrated", with a number and no verdict', () => {
    const v = assessParasitic(park(0.300, 10, { zeroed: false })) as any;
    expect(v.kind).toBe('uncalibrated');
    expect(v.drawAmps).toBeCloseTo(0.3, 9);
    expect(v.detail).toMatch(/never been zeroed/);
    expect(v.band).toBeUndefined();
  });

  it('a zeroed board is "inconclusive" on this path: it does not carry the zero temperature', () => {
    // The card passes only `zeroed`. An unknown zero temperature is banded as
    // no zero (plan 4.5), so no band - the refusing direction until B4.1
    // passes the calibration. The old 'high' at 200 mA needed no temperature.
    for (const a of [0.025, 0.1, 0.2, 2]) {
      const v = assessParasitic(park(a, 10)) as any;
      expect(v.kind).toBe('inconclusive');
      expect(v.band).toBeUndefined();
    }
  });

  it('does not claim the zero temperature is unknown when the card simply was not given it', () => {
    // B3.4 review: the board may report zeroTempC (the Falcon does); this path
    // only does not pass it. A null zero temperature still says "not known".
    const v = assessParasitic(park(0.2, 10)) as any;
    expect(v.detail).toMatch(/not yet given the temperature the current channel was zeroed at/);
    expect(v.detail).not.toMatch(/is not known/);
  });

  it('keeps the rectified caveat', () => {
    const v = assessParasitic(park(0.300, 10, { zeroed: false, parkRestIsNet: false })) as any;
    expect(v.detail).toMatch(/upper bound/);
  });

  it('liveDrainConcern is the sign-correct point rule at warn', () => {
    const base = { amps: -0.1, atRest: true, restedSeconds: 3600, zeroed: true };
    expect(liveDrainConcern(base)).toBe(true);
    expect(liveDrainConcern({ ...base, amps: 0.1 })).toBe(false);
    expect(liveDrainConcern({ ...base, zeroed: false })).toBe(false);
    expect(liveDrainConcern({ ...base, restedSeconds: MIN_QUIESCENT_S - 1 })).toBe(false);
  });

  it('quiescentDrawAmps is signed (positive = out of the battery)', () => {
    expect(quiescentDrawAmps(park(0.025, 10))).toBeCloseTo(0.025, 9);
    expect(quiescentDrawAmps(park(-0.025, 10))).toBeCloseTo(-0.025, 9);
    expect(quiescentDrawAmps(park(0.025, 0))).toBeNull();
  });

  it('the fixed 200 mA figure stays exported (ratchet-pinned) for history.ts until B4.2', () => {
    expect(CURRENT_OFFSET_WORST_CASE_A).toBe(0.2);
  });
});

/*
 * D52 / C14: critical = point rule (zeroed, point > 0.150 A) OR band 'high';
 * warn = point rule (zeroed, point > 0.085 A) OR draw - U >= 0.050 A.
 * D51: no alert gets rarer and no severity is lowered, except the sign fix.
 */
describe('the alert severity (D52) [synthetic]', () => {
  const point = (amps: number, zeroed = true) => ({ amps, atRest: true, restedSeconds: 7200, zeroed });
  const rank = (s: 'critical' | 'warn' | null) => (s === 'critical' ? 2 : s === 'warn' ? 1 : 0);

  it('either rule raises', () => {
    expect(parasiticAlertSeverity({ point: point(-0.151) })).toBe('critical');
    expect(parasiticAlertSeverity({ point: point(-0.086) })).toBe('warn');
    expect(parasiticAlertSeverity({ parked: parkedDraw(input(0.200, 10, 31)) })).toBe('critical');
    expect(parasiticAlertSeverity({ parked: parkedDraw(input(0.120, 10, 30)) })).toBe('warn');
    expect(parasiticAlertSeverity({ point: point(-0.03), parked: parkedDraw(input(0.200, 10, 31)) })).toBe('critical');
    expect(parasiticAlertSeverity({})).toBeNull();
    // Only an assessment raises: settling, excluded and inconclusive parks never do.
    const ex: ParkedDraw = parkedDraw(input(0.5, 10, 31, { annotations: [ann('GROUND_TEST', T0, null)] }));
    expect(parasiticAlertSeverity({ parked: ex })).toBeNull();
  });

  /*
   * The C14 replay: a zeroed board (T0 = 30 °C, 100 µΩ) over a grid of draws
   * and temperatures, the instant reading equal to the park mean. Batch-1
   * head's rule (alerts.ts): zeroed, at rest, settled, Math.abs(amps) over
   * 0.150 critical / 0.085 warn. Every severity that changes is listed.
   */
  it('against batch-1 head: no severity is lowered for a draw out of the battery; only charging currents lose theirs', () => {
    const batch1 = (amps: number) => (Math.abs(amps) > 0.150 ? 'critical' : Math.abs(amps) > 0.085 ? 'warn' : null);
    const changes: { draw: number; t: number; net: boolean; from: string | null; to: string | null }[] = [];
    for (let d = -400; d <= 400; d += 5) {
      const draw = d / 1000;
      for (const t of [15, 20, 25, 30, 35, 40, 50]) {
        for (const net of [true, false]) {
          const before = batch1(-draw);
          const after = parasiticAlertSeverity({ point: point(-draw), parked: parkedDraw(input(draw, 10, t, { parkRestIsNet: net })) });
          if (before !== after) changes.push({ draw, t, net, from: before, to: after });
        }
      }
    }
    const lowered = changes.filter((c) => rank(c.to as any) < rank(c.from as any));
    expect(lowered.length).toBeGreaterThan(0);
    expect(lowered.every((c) => c.draw < 0)).toBe(true);           // the sign fix, and only it
    expect(lowered.every((c) => c.to === null)).toBe(true);
    const raised = changes.filter((c) => rank(c.to as any) > rank(c.from as any));
    expect(raised.every((c) => c.draw > 0)).toBe(true);
    expect(changes.length).toBe(lowered.length + raised.length);
    // The full change list (C14 asks for every change), pinned exactly:
    // - lowered: every charging current the old Math.abs rule raised, at every
    //   temperature and both accumulator semantics, and nothing else
    //   (-0.400..-0.155 A critical -> none, -0.150..-0.090 A warn -> none);
    // - raised: one cell, 0.150 A at T0 on a net accumulator, warn -> critical
    //   (the point rule needs > 0.150; the band 'high' needs >= 0.150 with the
    //   lower edge 0.100 A clearing 0.085).
    const expectLowered = [];
    for (let d = -400; d <= 400; d += 5) {
      for (const t of [15, 20, 25, 30, 35, 40, 50]) {
        for (const net of [true, false]) {
          const from = batch1(-d / 1000);
          if (d < 0 && from != null) expectLowered.push({ draw: d / 1000, t, net, from, to: null });
        }
      }
    }
    expect(lowered).toEqual(expectLowered);
    expect(raised).toEqual([{ draw: 0.150, t: 30, net: true, from: 'warn', to: 'critical' }]);
    expect(changes.length).toBe(883);
  });
});

describe('parkReadFor: which accumulator read belongs to a park [synthetic]', () => {
  const read = (over: Partial<ParkRead>): ParkRead => ({
    read_at: 0, park_seconds: null, park_rest_as: -36, park_rest_seconds: 3600, park_open: 0, park_rest_net: 1, ...over,
  });

  it('a closed park read after the park, matching its length, is the final read', () => {
    const r = read({ read_at: T0 + 5 * H + 60, park_seconds: 5 * H + 30, park_open: 0 });
    const hit = parkReadFor([r], T0, T0 + 5 * H, T0 + 6 * H)!;
    expect(hit.final).toBe(true);
    expect(hit.read).toBe(r);
    expect(hit.park).toEqual({ fromS: T0, toS: T0 + 5 * H + 30 });
  });

  it('a length off by more than max(120 s, 2 %) is not this park', () => {
    expect(parkReadFor([read({ read_at: T0 + 5 * H + 60, park_seconds: 5 * H + 400, park_open: 0 })], T0, T0 + 5 * H, null)).toBeNull();
    // A read after the next park began holds the next park's totals.
    expect(parkReadFor([read({ read_at: T0 + 7 * H, park_seconds: 5 * H, park_open: 0 })], T0, T0 + 5 * H, T0 + 6 * H)).toBeNull();
  });

  it('an open park read inside the park, running back to its start, is a partial read; the latest wins; a final beats it', () => {
    const p1 = read({ read_at: T0 + H, park_seconds: H - 20, park_open: 1 });
    const p2 = read({ read_at: T0 + 2 * H, park_seconds: 2 * H - 20, park_open: true });
    const hit = parkReadFor([p2, p1], T0, null)!;
    expect(hit.final).toBe(false);
    expect(hit.read).toBe(p2);
    expect(hit.park).toEqual({ fromS: T0 + 20, toS: T0 + 2 * H });
    const fin = read({ read_at: T0 + 3 * H + 10, park_seconds: 3 * H, park_open: 0 });
    expect(parkReadFor([p1, p2, fin], T0, T0 + 3 * H, T0 + 4 * H)!.read).toBe(fin);
  });

  /*
   * B3.4 review: an unbounded closing-read search took another park's read on
   * 28 of 76 rests of 733a (a 10.8 h park matched a read 361 h later). Closed
   * reads only say how long SOME park lasted, and park lengths recur.
   */
  it('with the next park\'s start unknown there is no final read, only a partial one', () => {
    const fin = read({ read_at: T0 + 3 * H + 10, park_seconds: 3 * H, park_open: 0 });
    expect(parkReadFor([fin], T0, T0 + 3 * H, null)).toBeNull();
    expect(parkReadFor([fin], T0, T0 + 3 * H, NaN)).toBeNull();
    const p2 = read({ read_at: T0 + 2 * H, park_seconds: 2 * H - 20, park_open: 1 });
    const hit = parkReadFor([p2, fin], T0, T0 + 3 * H, null)!;
    expect(hit.final).toBe(false);
    expect(hit.read).toBe(p2);
  });

  it('a closed read of a later park of the same length is not this park\'s, however the bound is given', () => {
    // Park A: T0 .. T0+3h. A drive, then park B (T0+4h .. T0+7h, also 3 h) opens.
    const openB = read({ read_at: T0 + 5 * H, park_seconds: H, park_open: 1 });
    const closedB = read({ read_at: T0 + 7 * H + 60, park_seconds: 3 * H, park_open: 0 });
    expect(parkReadFor([closedB], T0, T0 + 3 * H, T0 + 4 * H)).toBeNull();          // past the bound
    // Even with no later park known to the caller (Infinity), the open read of
    // park B ends the search: everything after it is a later park's.
    expect(parkReadFor([openB, closedB], T0, T0 + 3 * H, Infinity)).toBeNull();
    // An open read of THIS park (running back to its start) does not stop it.
    const openA = read({ read_at: T0 + 3 * H - 5, park_seconds: 3 * H - 5, park_open: 1 });
    const closedA = read({ read_at: T0 + 3 * H + 40, park_seconds: 3 * H + 10, park_open: 0 });
    expect(parkReadFor([openA, closedA], T0, T0 + 3 * H, Infinity)!.read).toBe(closedA);
  });

  it('parkedDrawFromRead takes the accumulators and the net flag from the row', () => {
    const r = read({ read_at: T0 + 10 * H, park_seconds: 10 * H, park_rest_as: -0.2 * 10 * H, park_rest_seconds: 10 * H, park_rest_net: 1 });
    const ctx = { cal: zeroedCal(30), park: { fromS: T0, toS: T0 + 10 * H }, parkTempRows: input(0, 10, 31).parkTempRows, ratedAh: 50 };
    expect(parkedDrawFromRead(r, ctx).band).toBe('high');
    expect(parkedDrawFromRead({ ...r, park_rest_net: 0 }, ctx).band).toBe('elevated');
    expect(parkedDrawFromRead({ ...r, park_rest_net: null }, { cal: zeroedCal(30), park: null, ratedAh: 50 }).net).toBe(false);
  });
});

describe('formatting', () => {
  it('daysToFlat measures to half capacity, and says nothing without a capacity or a drain', () => {
    expect(daysToFlat(0.050, 50)).toBeCloseTo((50 * 0.5) / 0.05 / 24, 6);
    expect(daysToFlat(0.050, null)).toBeNull();
    expect(daysToFlat(-0.05, 50)).toBeNull();
    const d = daysToFlat(0.200, 50)!;
    expect(d).toBeGreaterThan(4);
    expect(d).toBeLessThan(6);
  });

  it('mA below an amp, A above, sign kept', () => {
    expect(fmtMilliamps(0.025)).toBe('25 mA');
    expect(fmtMilliamps(1.5)).toBe('1.50 A');
    expect(fmtMilliamps(-0.067)).toBe('-67 mA');
    expect(fmtMilliamps(-1.5)).toBe('-1.50 A');
    expect(fmtDays(0.5)).toBe('12 hours');
    expect(fmtDays(5.2)).toBe('5 days');
    expect(fmtDays(30)).toBe('4 weeks');
  });
});

/* ------------------------------------------------------------------ *
 * Real data. [in-sample regression pins] - the fixtures and the rules
 * were both seen when this was written; none of this is accuracy evidence.
 * ------------------------------------------------------------------ */

interface ParkRow { device: string; idx: number; startS: number; endS: number; final: boolean; meanT: number | null; v: ParkedDraw }

function replay(name: string): ParkRow[] {
  const fx = loadFixture(name);
  const dev = fx.header.device;
  // What the phone holds: the seeded annotations and continuations (board clock).
  const anns = [
    ...KNOWN_ANNOTATIONS.filter((a) => a.device_id === dev).map((a) => knownAnnotationRow(a, 0)),
    ...KNOWN_CONTINUATIONS.filter((c) => c.device_id === dev).map((c) => knownContinuationRow(c, 0)),
  ];
  const samples = fx.samples.filter((s) => (s.dq & NOT_KEPT) === 0);
  const rests = restsOf(fx);
  // The next park's start bounds the closing-read search (parks.py). After the
  // last rest no later park is in the log: the log ends with the engine
  // running, so its last row bounds it (as tripStory's nextParkStart does).
  const lastLoggedS = Math.max(...samples.map((s) => s.epoch_s));
  const out: ParkRow[] = [];
  rests.forEach((r, k) => {
    const hit = parkReadFor(fx.estimator as unknown as ParkRead[], r.startS, r.endS, rests[k + 1]?.startS ?? (r.endS != null ? lastLoggedS : null));
    if (!hit) return;
    const cal = fx.calibration.filter((c) => c.read_at <= hit.read.read_at).pop() ?? null;
    // The logged temperature, stuck or not: the annotations decide validity, as on the phone.
    const rows = samples
      .filter((s) => s.epoch_s >= hit.park.fromS - PARK_TEMP_ROW_REACH_S && s.epoch_s <= hit.park.toS + PARK_TEMP_ROW_REACH_S)
      .map((s) => ({ epoch_s: s.epoch_s, temp_c: s.temp_raw }));
    const valid = samples.filter((s) => s.epoch_s >= hit.park.fromS && s.epoch_s <= hit.park.toS && s.temp_c != null).map((s) => s.temp_c as number);
    const v = parkedDrawFromRead(hit.read, {
      cal: { zeroed: cal?.zeroed ?? null, zeroTempC: cal?.zero_temp_c ?? null, shuntMicroOhm: cal?.shunt_micro_ohm ?? null, deviceId: dev },
      calibratedAt: cal?.calibrated_at ?? null,
      park: hit.park, parkTempRows: rows, annotations: anns, ratedAh: fx.header.battery.rated_ah,
    });
    out.push({ device: dev, idx: r.idx, startS: r.startS, endS: r.endS, final: hit.final, meanT: valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : null, v });
  });
  return out;
}

describe('733a, every park with an accumulator read [in-sample regression pin]', () => {
  const parks = replay('441d644f733a_20260929_20261020.bbfx.json.gz');
  const judged = parks.filter((p) => p.v.kind === 'inconclusive' || p.v.kind === 'assessed');

  it('0 assessed: every park is inconclusive, settling, excluded or unavailable', () => {
    const kinds = parks.reduce<Record<string, number>>((m, p) => ({ ...m, [p.v.kind]: (m[p.v.kind] ?? 0) + 1 }), {});
    expect(kinds.assessed ?? 0).toBe(0);
    // Pinned counts on this pull (52 parks matched to a read).
    expect(kinds).toEqual({ settling: 11, unavailable: 6, excluded: 4, inconclusive: 31 });
    // The multi-hour parks the coulomb study compared (1 h or more, a final read, not excluded): all inconclusive.
    const long = parks.filter((p) => p.final && p.endS - p.startS >= H && p.v.kind !== 'excluded');
    expect(long.length).toBeGreaterThanOrEqual(18);
    expect(long.every((p) => p.v.kind === 'inconclusive')).toBe(true);
  });

  it('0 accusations: no park raises the alert through the band', () => {
    expect(parks.filter((p) => parasiticAlertSeverity({ parked: p.v }) != null)).toEqual([]);
  });

  it('the ground-test parks (D20, provisional window) are excluded, with no figure', () => {
    const gt = parks.filter((p) => p.endS >= GROUND_TEST_733A.lo && p.startS <= GROUND_TEST_733A.hi && p.v.kind !== 'settling' && p.v.kind !== 'unavailable');
    expect(gt.map((p) => p.idx)).toEqual([92, 95, 102]);
    for (const p of gt) {
      expect(p.v.kind).toBe('excluded');
      expect(p.v.excludedBy).toContain('GROUND_TEST');
      expect(p.v.drawA).toBeNull();
    }
  });

  it('the nine hot parks of 1.3-5.4 h that published a negative draw get the charging text', () => {
    // The data review's nine (coulomb-2): 1.3-5.4 h, -0.053 to -0.155 A, mean board 50-59 °C.
    const hot = judged.filter((p) => p.v.drawA! <= -0.05 && (p.meanT ?? 0) >= 50 && p.endS - p.startS >= 1.25 * H && p.endS - p.startS <= 5.5 * H);
    expect(hot.map((p) => p.idx)).toEqual([46, 48, 57, 59, 61, 69, 70, 75, 81]);
    const mA = hot.map((p) => Math.round(p.v.drawA! * 1000));
    expect(Math.max(...mA)).toBe(-53);
    expect(Math.min(...mA)).toBe(-155);
    // ...and so does every negative draw on the board.
    for (const p of judged.filter((q) => q.v.drawA! < 0)) {
      expect(p.v.detail).toMatch(/reads as charging while parked - an offset, not a car fault/);
      expect(p.v.charging).toBe(true);
    }
  });

  it('the band is the unzeroed one at the park temperatures: 0.40-0.81 A, wider when hotter', () => {
    const us = judged.map((p) => p.v.bandA!);
    expect(Math.min(...us)).toBeGreaterThan(0.40);
    expect(Math.max(...us)).toBeLessThan(0.81);
    for (const p of judged) expect(p.v.caps).toContain('unzeroed-current');
    // Hotter (further from 25 °C on the hot side) means wider.
    const byT = judged.filter((p) => p.meanT != null).sort((a, b) => a.meanT! - b.meanT!);
    expect(byT[byT.length - 1].v.bandA!).toBeGreaterThan(byT[0].v.bandA!);
  });

  it("733a's own fitted offset (-468 + 11.0 mA/°C) lies inside the band at every judged park's mean temperature", () => {
    const f = OFFSET_FITS[A733];
    for (const p of judged.filter((q) => q.meanT != null)) {
      expect(Math.abs(f.interceptA + f.slopeAPerC * p.meanT!)).toBeLessThan(p.v.bandA!);
    }
  });
});

describe('7402 (Falcon), a cross-board refusal check [in-sample regression pin]', () => {
  it('nothing is assessed: its car parks are settling or excluded (interleaved streams, unreliable clock)', () => {
    const parks = replay('441d644f7402_20260925_20261002.bbfx.json.gz');
    expect(parks.length).toBeGreaterThan(0);
    expect(parks.filter((p) => p.v.kind === 'assessed')).toEqual([]);
    expect(parks.filter((p) => p.v.kind === 'inconclusive')).toEqual([]);
  });
});
