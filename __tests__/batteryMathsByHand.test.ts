/**
 * The battery maths against numbers worked out by hand.
 *
 * ⚠️ WHY, WHEN SO MANY SUITES USE THESE FUNCTIONS. Most of them ask for a direction ("discharging lowers it") or replay a
 * recorded log. Mutation testing (2027-01-01) turned formulas inside out and both kinds stayed green: a battery charged at
 * 90 % credited with none of it, a full battery with no voltage at all. Each expected value here is arithmetic from a
 * stated rule (amp-hours = amps x hours, a line between two stated points), worked in the comment beside it. Where the
 * rule is a tuning choice that only the app itself states, the test says so. If one fails, either the code is
 * wrong or the rule was changed on purpose: never copy the new output in.
 */
import {
  OCV_TABLE, REST, SETTLED_REST_S, chargeAcceptance, ocvFromSoc, ocvSlopeHint, restConfidence, socFromOcv,
} from '../src/domain/chemistry';
import {
  capacityFor, emptyPhoneCount, freshenLoadedSocState, freshestCount, initialSocState, noteUnobservedTime, seedSocFromOcv, stepSoc,
  type SocState, type SocStepInput,
} from '../src/domain/socEstimation';
import { boardSettledBranch, cdrWorkings, powerLaw, quietPoints, singleExponential, stretched, type RestPoint } from '../src/domain/ocvFit';
import { internalResistance } from '../src/domain/sohEstimation';
import { Chemistry } from '../src/device/contract';

const { Flooded, AGM, EFB, Gel } = Chemistry;
const ALL = [Flooded, AGM, EFB, Gel];
const HOUR = 3600;

describe('resting voltage and charge', () => {
  it.each(ALL)('chemistry %i: 0, 25, 50, 75 and 100 %% rest at the five voltages of the table, at 25 °C', (chem) => {
    OCV_TABLE[chem].forEach((volts, i) => {
      expect(ocvFromSoc(i / 4, chem)).toBeCloseTo(volts, 10);
      expect(socFromOcv(volts, chem)).toBeCloseTo(i / 4, 10);
    });
  });

  it('at 0 °C a full battery rests 32.5 mV lower: 25 °C x 1.3 mV', () => {
    for (const chem of ALL) expect(ocvFromSoc(1, chem) - ocvFromSoc(1, chem, 0)).toBeCloseTo(0.0325, 10);
  });
});

describe('the "how far apart is 1 %" hint on the vehicle screen', () => {
  // (the table's 100 % - its 0 %) / 100: EFB 12.68 - 11.92 = 0.76 V, gel 12.85 - 11.77 = 1.08 V. e45Alerts.test.ts has the other two.
  it('names an EFB and a gel battery and quotes their own slope, and quotes none for a chemistry it does not know', () => {
    expect(ocvSlopeHint(EFB)).toBe('the EFB curve runs about 7.6 mV per 1% charge');
    expect(ocvSlopeHint(Gel)).toBe('the gel curve runs about 10.8 mV per 1% charge');
    expect(ocvSlopeHint(9 as Chemistry)).toBe(ocvSlopeHint(null));
  });
});

describe('how much of a charge the battery keeps', () => {
  // chemistry.ts: full efficiency up to 80 %, then a straight line down to half of it at 100 %. Flooded 0.85, AGM 0.80.
  // The 80 % is a rule of thumb (docs/research/soc-soh-science.md puts the start of the loss near 70 %): if it is tuned, work these again.
  it.each([
    [Flooded, 0.8, 0.85], [Flooded, 0.9, 0.6375], [Flooded, 1, 0.425], [AGM, 0.79, 0.8], [AGM, 0.9, 0.6], [AGM, 1, 0.4],
  ])('chemistry %i at %f of full keeps %f', (chem, soc, kept) => {
    expect(chargeAcceptance(soc, chem)).toBeCloseTo(kept, 10);
  });
});

it('a chemistry the app has no figures for is an error, not a charge of NaN', () => {
  expect(() => chargeAcceptance(0.5, 9 as Chemistry)).toThrow(RangeError);
});

describe('how far a rest is trusted', () => {
  it('not at all under 30 min, half way at 2 h 15 min, fully from 4 h', () => {
    expect([SETTLED_REST_S, REST.goodSeconds]).toEqual([4 * HOUR, 4 * HOUR]);
    expect([0, 1799, 1800, 8100, 4 * HOUR - 1, 4 * HOUR, 12 * HOUR].map(restConfidence))
      .toEqual([0, 0, 0, 0.5, expect.closeTo(1, 3), 1, 1]);
  });
});

describe('counting amp-hours', () => {
  const NOW = 1_798_800_000;
  const frame: SocStepInput = { volts: 12.5, amps: 0, tempC: 25, tempValid: true, dtSeconds: 60, chemistry: Flooded, capacityAh: 60 };
  /** A flooded battery just read at 12 h of rest: 12.24 V is the table's 50 %. */
  const at = (volts: number) => seedSocFromOcv({ epoch_s: NOW, volts, temp_c: 25, rested_s: 12 * HOUR }, Flooded, NOW)!;
  const hour = (s: SocState, x: Partial<SocStepInput>) => {
    for (let i = 0; i < 60; i++) s = stepSoc(s, { ...frame, ...x });
    return s;
  };

  it('10 A out for an hour is 10 Ah: a sixth of a 60 Ah battery', () => {
    const s = hour(at(12.24), { amps: -10 });
    expect([s.soc, s.count!.soc]).toEqual([expect.closeTo(1 / 2 - 1 / 6, 6), expect.closeTo(1 / 2 - 1 / 6, 6)]);
    expect([s.count!.dischargeAh, s.count!.chargeAh, s.count!.sinceAnchorS]).toEqual([expect.closeTo(10, 6), 0, HOUR]);
  });

  it('10 A in for an hour is 8.5 Ah kept, because a flooded battery below 80 % keeps 0.85 of it', () => {
    const s = hour(at(12.24), { amps: 10, volts: 14.2, charging: true });
    expect([s.soc, s.count!.soc]).toEqual([expect.closeTo(0.5 + 8.5 / 60, 6), expect.closeTo(0.5 + 8.5 / 60, 6)]);
    expect([s.count!.chargeAh, s.count!.dischargeAh]).toEqual([expect.closeTo(10, 6), 0]);
  });

  it('records the temperatures it was counted at, because its error band is sized from them', () => {
    let s = at(12.24);
    // All below zero, and the last is neither the coldest nor the warmest. -3.4 and -3.9 share the degree from -4 to -3.
    for (const tempC of [-3.9, -3.4, -8.1, -5]) s = stepSoc(s, { ...frame, tempC, amps: -1 });
    s = stepSoc(s, { ...frame, tempC: 60, tempValid: false, amps: -1 });
    expect(s.count).toMatchObject({ tempBins: { '-4': 120, '-9': 60, '-5': 60 }, validS: 240, invalidS: 60, tMinC: -8.1, tMaxC: -3.4, countedS: 300 });
  });

  it('counts nothing without a reading behind it, without a rating, or over a time that is not one', () => {
    const empty = stepSoc(initialSocState(), { ...frame, amps: -10 }).count!;
    expect([empty.anchored, empty.countedS, empty.dischargeAh]).toEqual([false, 0, 0]);
    for (const counterCapacityAh of [null, 0, NaN]) {
      expect(stepSoc(at(12.24), { ...frame, amps: -10, counterCapacityAh }).count!.anchored).toBe(false);
    }
    for (const dtSeconds of [-60, NaN]) expect(stepSoc(at(12.24), { ...frame, amps: -10, dtSeconds }).count!.soc).toBe(0.5);
  });

  it('a frame whose battery could not be looked up is time nobody watched, not a count', () => {
    const c = stepSoc(hour(at(12.24), { amps: -10 }), { ...frame, amps: -10, countSkip: true }).count!;
    expect([c.soc, c.quietS, c.gapS, c.sinceAnchorS, c.countedS]).toEqual([expect.closeTo(1 / 3, 6), 0, 60, HOUR + 60, HOUR]);
    expect(stepSoc(initialSocState(), { ...frame, countSkip: true }).count).toEqual(emptyPhoneCount());
  });

  it('12 hours of quiet the phone watched is a new reading, stamped with what is known about it', () => {
    const rest = (x: Partial<SocStepInput>) => {
      let s = hour(at(12.24), { amps: -10 });
      for (let i = 0; i < 12; i++) s = stepSoc(s, { ...frame, volts: 12.45, dtSeconds: HOUR, ...x });
      return s.count!;
    };
    // 12.45 V is the table's 75 %, and everything counted since the old reading starts again.
    expect(rest({ nowS: NOW, voltsCalibrated: true })).toMatchObject({
      soc: expect.closeTo(0.75, 6), anchorKind: 'rested12h', anchorEpochS: NOW, anchorVoltsCalibrated: true, dischargeAh: 0, sinceAnchorS: 0,
    });
    expect(rest({})).toMatchObject({ anchorKind: 'rested12h', anchorEpochS: null, anchorVoltsCalibrated: false });
    expect(rest({ nowS: NaN, voltsCalibrated: false })).toMatchObject({ anchorEpochS: null, anchorVoltsCalibrated: false });
  });

  it('never goes under empty or over full', () => {
    // Both the count and the estimate the alerts read.
    const [empty, full] = [hour(at(11.95), { amps: -40 }), hour(at(12.6), { amps: 60, volts: 14.2, charging: true })];
    expect([empty.count!.soc, empty.soc, full.count!.soc, full.soc]).toEqual([0, 0, 1, 1]);
  });
});

describe('the estimate the alerts read (the top-level fields of stepSoc)', () => {
  const NOW = 1_798_800_000;
  const quiet: SocStepInput = { volts: 12.24, amps: 0, tempC: 25, tempValid: true, dtSeconds: 60, chemistry: Flooded, capacityAh: 60 };
  // The 10 min step, the quarter, the doubled gain, the 0.9 and the halving per hour are tuning choices, and only stepSoc's code states them.

  it('a few quiet minutes do not turn the 50 % placeholder into a reading', () => {
    let s = initialSocState();
    for (let i = 0; i < 29; i++) s = stepSoc(s, quiet);
    expect([s.restedSeconds, s.anchored]).toEqual([29 * 60, false]);
    // Past 30 minutes the resting voltage has begun to count, so it has touched something real.
    expect(stepSoc(stepSoc(s, quiet), quiet).anchored).toBe(true);
  });

  it('half trusted, a minute moves it a twentieth of the way to the resting voltage, and never more than a quarter', () => {
    // 2 h 15 min of rest is trusted 0.5; a minute is a tenth of the 10 min step: gain 0.5 x 0.1. 12.24 V is 50 %.
    const s: SocState = { ...initialSocState(0.9, 0.5), restedSeconds: 8100 - 60 };
    const a = stepSoc(s, quiet);
    expect([a.soc, a.confidence]).toEqual([expect.closeTo(0.9 - 0.4 * 0.05, 9), expect.closeTo(0.5 + 2 * 0.5 * 0.05, 4)]);
    expect([a.secondsSinceAnchor, a.anchored]).toEqual([60, true]);
    expect(stepSoc({ ...s, restedSeconds: 8100 - HOUR }, { ...quiet, dtSeconds: HOUR }).soc).toBeCloseTo(0.9 - 0.4 * 0.25, 9);
  });

  it('fully rested, its age and its drift start again at 0, at 0.9 confidence or more', () => {
    // Starting this far from the reading, its charge moves only part of the way. That does not fit the code's "hard re-anchor" (OPEN_WORK.md E60), so it is not pinned here.
    const a = stepSoc({ ...initialSocState(0.9, 0.3), restedSeconds: 4 * HOUR, secondsSinceAnchor: 5000, driftAh: 7 }, quiet);
    expect([a.confidence, a.secondsSinceAnchor, a.driftAh]).toEqual([0.9, 0, 0]);
  });

  it('confidence falls with the hours since a reading or the amp-hours moved, whichever is further along', () => {
    // An hour loses half of max(age / 1 day, amp-hours moved / capacity). 10 of 60 Ah against 1 of 24 h: the amp-hours.
    const drained = stepSoc(initialSocState(0.8, 0.8), { ...quiet, amps: -10, dtSeconds: HOUR });
    expect([drained.driftAh, drained.confidence]).toEqual([expect.closeTo(10, 9), expect.closeTo(0.8 * (1 - 0.5 * (10 / 60)), 9)]);
    // 12 h old, 0.6 of 60 Ah moved: the age.
    const aged = stepSoc({ ...initialSocState(0.8, 0.8), secondsSinceAnchor: 11 * HOUR }, { ...quiet, amps: -0.6, dtSeconds: HOUR });
    expect(aged.confidence).toBeCloseTo(0.8 * (1 - 0.5 * (12 / 24)), 9);
  });

  it('"temperature unavailable since" is when the sensor stopped, not when this phone connected', () => {
    const bad = { ...quiet, tempValid: false, nowS: NOW };
    expect(stepSoc(initialSocState(), { ...bad, invalidSinceS: NOW - HOUR }).tempInvalidSinceS).toBe(NOW - HOUR);
    expect(stepSoc(initialSocState(), bad).tempInvalidSinceS).toBe(NOW);
    const s = stepSoc(initialSocState(), { ...bad, invalidSinceS: NOW - HOUR });
    expect(stepSoc(s, { ...bad, invalidSinceS: NOW - 60 }).tempInvalidSinceS).toBe(NOW - HOUR);
    // Not judged yet: the earlier verdict stands.
    expect(stepSoc(s, { ...quiet, holdCorrection: true })).toMatchObject({ tempValid: false, tempInvalidSinceS: NOW - HOUR });
  });
});

describe('a rest that has settled, by the board\'s rule (firmware src/OcvWindows.h, evaluate())', () => {
  /*
   * d1 and d2 are the steps between the three windows, in millivolts. The board publishes the last window as settled when
   *   |d1| < 4 and |d2| < 4                        (kMinFirstStepV)
   *   they have the same sign, or one of them is 0 (sameSign)
   *   |d2| <= |d1| + 0.5                           (kSettledGrowthV: not speeding up)
   * ocvCdrWorkings.test.tsx mostly compares two app functions that share this rule, so it can miss a small move of the rule itself.
   */
  it.each([
    [-3, -2, true], [3, 2, true], [-1.6, -2, true], [0, 0, true], [-2, 0, true], [2, 0, true], [0, 0.4, true], [0, -0.4, true],
    [-1.6, -2.6, false], [1.6, 2.6, false],   // speeding up; the first is the rest of 2026-09-26
    [0, 0.6, false],                          // from standing still to moving
    [-3, 2, false], [3, -2, false],           // turned
    [-6, -2, false], [6, 2, false],           // still moving: a curve to fit
    [-3.9, -3.9, true],                       // both just under the floor
    [-3.8, -4.2, false], [3.8, 4.2, false],   // the second step is over the floor
  ])('steps of %d and %d mV: settled %s', (d1, d2, settled) => {
    expect(boardSettledBranch(12.3, 12.3 + d1 / 1000, 12.3 + d1 / 1000 + d2 / 1000)).toBe(settled);
  });
});

describe('which readings of a rest may be used (quietPoints)', () => {
  const p = (t: number, amps: number | null = 0, more: Partial<RestPoint> = {}): RestPoint => ({ t, volts: 12.4, tempC: 20, amps, ...more });
  const kept = (rest: RestPoint[]) => quietPoints(rest).map((x) => x.t);

  it('the load is left out, and so are the 30 minutes after it, and then readings count again', () => {
    expect(kept([p(9), p(10, -2), p(11), p(39.9), p(40), p(41)])).toEqual([9, 40, 41]);
    expect(kept([p(9), p(10, 0.49), p(10.5, null), p(11)])).toEqual([9, 10, 10.5, 11]);
  });

  it('whatever order they come in', () => {
    expect(kept([p(41), p(11), p(10, -2), p(40), p(9)])).toEqual([9, 40, 41]);
  });

  it('the car\'s own shutdown draw starts no such wait before 5 minutes, and does from 5 minutes on', () => {
    expect(kept([p(4.9, -3, { shutdown: true }), p(6)])).toEqual([6]);
    expect(kept([p(5, -3, { shutdown: true }), p(6)])).toEqual([]);
  });

  it('a 25 °C window may lose a tenth of its temperatures, and has no value when it loses more', () => {
    // Ten readings in each of 5-25, 25-45 and 45-65 min, on a falling curve.
    const rest = (missing: number) => Array.from({ length: 30 }, (_, i) => p(6 + 2 * i, 0, { volts: [12.5, 12.4, 12.36][Math.floor(i / 10)], tempC: i < missing ? null : 25 }));
    expect(cdrWorkings(rest(1), true).refusal).toBeNull();
    const two = cdrWorkings(rest(2), true);
    expect([two.refusal, two.volts, two.windows[0].volts]).toEqual(['temperature-invalid', null, null]);
  });
});

describe('a number that is shown but not accepted, and a fit that is not made', () => {
  /** Ten readings in each window, and a draw at 62 min: it and the reading after it are left out, 2 of the last window's 10. */
  const withDraw = (v: [number, number, number]): RestPoint[] => Array.from({ length: 30 }, (_, i) => ({
    t: 6 + 2 * i, volts: v[Math.floor(i / 10)], tempC: 25, amps: i === 28 ? -2 : 0,
  }));

  it('a draw inside a window refuses the value and keeps the formula on what is left', () => {
    // (V0 V2 - V1^2) / (V0 - 2 V1 + V2) = (12.5 x 12.36 - 12.4^2) / (12.5 - 24.8 + 12.36) = 0.74 / 0.06.
    const w = cdrWorkings(withDraw([12.5, 12.4, 12.36]), false);
    expect([w.refusal, w.volts, w.formulaVolts]).toEqual(['load-excluded', null, expect.closeTo(0.74 / 0.06, 6)]);
    // Equal steps divide by 0, and steps 0.05 mV apart by 0.00005: the quotient says nothing, so there is no number to show.
    for (const v2 of [12.4, 12.40005]) {
      expect(cdrWorkings(withDraw([12.5, 12.45, v2]), false)).toMatchObject({ refusal: 'load-excluded', volts: null, formulaVolts: null });
    }
  });

  it('a curve is fitted to 20 readings or more, and to none that lost over a tenth of its temperatures', () => {
    // A rest that settles to 12.4 V: 12.4 + 0.2 e^(-t/60), a reading every 3 minutes from 5 on.
    const rest = (n: number, missing = 0): RestPoint[] => Array.from({ length: n }, (_, i) => {
      const t = 5 + 3 * i;
      return { t, volts: 12.4 + 0.2 * Math.exp(-t / 60), tempC: i < missing ? null : 25, amps: 0 };
    });
    for (const fit of [powerLaw, stretched, singleExponential]) {
      expect([fit(rest(19)), fit(rest(20)) == null]).toEqual([null, false]);
      expect([fit(rest(30, 3)) == null, fit(rest(30, 4))]).toEqual([false, null]);
    }
    expect(singleExponential(rest(20))).toEqual({ vInf: expect.closeTo(12.4, 6), a: expect.closeTo(0.2, 6), shape: 60, rmsMv: expect.closeTo(0, 6) });
  });
});

describe('the resistance of a start', () => {
  it('is the dip over the current: 1 V at 250 A is 4 mOhm; no dip at all is no measurement, not a perfect battery', () => {
    expect(internalResistance({ vRest: 12.6, vMin: 11.6, iPeak: -300, iAtVmin: -250 })).toBeCloseTo(0.004, 9);
    expect(internalResistance({ vRest: 12.6, vMin: 12.6, iPeak: -300, iAtVmin: -250 })).toBeNull();
  });
});

describe('the capacity a count divides by (capacityFor)', () => {
  // Its definition: the rated Ah, else CCA / 10 (the firmware's own fallback), else none. A rating of nothing is no rating:
  // taking it would leave the battery with no count, when its CCA could have given one.
  it.each([0, -50, NaN, Infinity])('a rated capacity of %d is not one: the CCA answers instead', (bad) => {
    expect(capacityFor({ rated_ah: bad, rated_cca: 640 })).toEqual({ ah: 64, source: 'cca' });
    expect(capacityFor({ rated_ah: bad, rated_cca: bad })).toBeNull();
  });
});

describe('a count carried over time the phone did not see', () => {
  const NOW = 1_798_800_000;
  const reading = (ageS: number) => ({ epoch_s: NOW - ageS, volts: 12.24, temp_c: 25, rested_s: 12 * HOUR });

  it('is older by the gap: 10 minutes since its reading, then an hour away, is 70 minutes', () => {
    const s = freshenLoadedSocState(seedSocFromOcv(reading(600), Flooded, NOW), NOW + HOUR, NOW)!;
    expect([s.count!.anchored, s.count!.sinceAnchorS, s.count!.gapS]).toEqual([true, 4200, 4200]);
  });

  it('the quiet clock starts again at 0, whether or not the count has a reading behind it', () => {
    const quiet = (s: SocState): SocState => ({ ...s, count: { ...(s.count ?? emptyPhoneCount()), quietS: 5 * HOUR } });
    for (const s of [quiet(initialSocState()), quiet(seedSocFromOcv(reading(0), Flooded, NOW)!)]) {
      expect(freshenLoadedSocState(s, NOW + 60, NOW)!.count!.quietS).toBe(0);
      expect(noteUnobservedTime(s, 60).count!.quietS).toBe(0);
    }
    // A state saved before the count existed gets an empty one.
    expect(freshenLoadedSocState(initialSocState(), NOW + 60, NOW)!.count).toEqual(emptyPhoneCount());
  });

  it('of two counts the one with the newer reading is used, in either order', () => {
    const [older, newer] = [seedSocFromOcv(reading(7200), Flooded, NOW), seedSocFromOcv(reading(600), Flooded, NOW)];
    for (const c of [freshestCount(older, newer), freshestCount(newer, older)]) expect(c.anchorEpochS).toBe(NOW - 600);
  });

  it('a reading is called calibrated only when the board is known to be: unknown counts as not', () => {
    const stamp = (voltsCalibrated?: boolean) => seedSocFromOcv(reading(0), Flooded, NOW, { voltsCalibrated })!.count!.anchorVoltsCalibrated;
    expect([stamp(true), stamp(false), stamp(undefined)]).toEqual([true, false, false]);
  });
});
