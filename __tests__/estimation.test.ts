/**
 * Invariants for the state-of-health chain.
 *
 * These exist because of a bug that shipped to the screen: a healthy battery
 * reported "100% health" and "≈387 CCA" against its own 600 CCA rating at the
 * same time. The cause was a temperature correction applied when converting
 * resistance to CCA but not when deriving the reference resistance, so the two
 * halves of the same measurement disagreed. Every test below would have caught
 * it; the eye did not, because each number looked reasonable alone.
 */

import { CFlag, Chemistry, type CrankEvent } from '../src/device/contract';
import {
  CCA_DERATE,
  CFLAG_SAMPLES_LOST,
  R_TEMP_BETA_K,
  cdrTempFactor,
  baselineFromCranks,
  displaySoh,
  isMeasurementGrade,
  ccaFromResistance,
  computeSoh,
  expectedNewResistance,
  impliedSocPct,
  initialSocState,
  internalResistance,
  measurementRefusal,
  measurementRefusalHint,
  resistanceAt25C,
  stepSoc,
  shouldRecordOcv,
  sohFromResistance,
  sohSensitivity,
} from '../src/domain/estimation';
import { REST, ocvFromSoc, socFromOcv } from '../src/domain/chemistry';

const RATED = 600;
const CHEM = Chemistry.Flooded;

/** A run of identical cranks on a battery whose resistance is `mult`× new. */
function cranksAt(mult: number, tempC: number, ratedCca = RATED, n = 10): CrankEvent[] {
  const rNew = expectedNewResistance(ratedCca, CHEM);
  // Present the resistance as it would actually be MEASURED at this temperature.
  // ⚠️ BUILT WITH THE SAME CURVE THE CODE NORMALISES WITH, which is now the
  // CDR's piecewise gains rather than Arrhenius (Chris, 2026-09-27: "the
  // Arrhenius wasn't very good... we should not use that"). If this line and
  // resistanceAt25C_Cdr ever disagree, every temperature test below silently
  // stops testing normalisation and starts testing the gap between two curves.
  const rMeasured = rNew * mult * cdrTempFactor(tempC);
  const iPeak = -250;
  return Array.from({ length: n }, (_, i) => ({
    seq: i + 1,
    uptimeMs: 0,
    epochS: Math.floor(Date.now() / 1000) - (n - i) * 86400,
    vRest: 12.6,
    vMin: 12.6 + iPeak * rMeasured,
    iPeak,
    durationMs: 600,
    rInt: rMeasured,
    ccaEst: 0,
    tempC,
    sampleCount: 0,
    bucketMs: null,
    prePoints: 0,
    vMax: null, iMax: null, iAtVmin: null,
    tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null,
    flags: 0x04,
  }));
}

const sohOf = (mult: number, tempC = 22) =>
  computeSoh({
    cranks: cranksAt(mult, tempC),
    ratedCca: RATED,
    chemistry: CHEM,
    baselineResistance: expectedNewResistance(RATED, CHEM),
  });

describe('resistance ↔ CCA', () => {
  it.each([400, 600, 750, 950])('round-trips %i CCA through resistance', (cca) => {
    const r = expectedNewResistance(cca, CHEM);
    expect(ccaFromResistance(r, 25, CHEM)).toBeCloseTo(cca, -0.5);
  });

  it.each([400, 600, 950])('produces a physically plausible resistance for %i CCA', (cca) => {
    const mOhm = expectedNewResistance(cca, CHEM) * 1000;
    expect(mOhm).toBeGreaterThan(1.5);
    expect(mOhm).toBeLessThan(8);
  });

  it('is monotonic — more resistance always means less cranking ability', () => {
    let prev = Infinity;
    for (const mOhm of [2, 3, 4, 5, 6, 8]) {
      const cca = ccaFromResistance(mOhm / 1000, 25, CHEM);
      expect(cca).toBeLessThan(prev);
      prev = cca;
    }
  });
});

describe('temperature normalisation', () => {
  it.each([-18, 0, 22, 40])('round-trips a measurement taken at %i °C', (t) => {
    const r25 = 0.004;
    const measured = r25 * Math.exp(R_TEMP_BETA_K * (1 / (t + 273.15) - 1 / 298.15));
    expect(resistanceAt25C(measured, t)).toBeCloseTo(r25, 9);
  });

  it('reports a cold measurement as higher resistance before normalisation', () => {
    const cold = 0.004 * Math.exp(R_TEMP_BETA_K * (1 / (-18 + 273.15) - 1 / 298.15));
    expect(cold).toBeGreaterThan(0.004);
  });

  it('gives the same health for the same battery measured warm or cold', () => {
    // The regression guard: a battery must not appear to degrade overnight
    // simply because the morning was cold.
    expect(Math.abs(sohOf(1.35, 30).soh - sohOf(1.35, -10).soh)).toBeLessThan(0.03);
  });
});

describe('state of health', () => {
  it('reports 100% for a battery at its as-new resistance', () => {
    expect(Math.round(sohOf(1.0).soh * 100)).toBe(100);
  });

  it.each([
    [1.0, 100],
    [1.35, 74],
    [2.2, 45],
  ])('maps %fx resistance to about %i%% health', (mult, pct) => {
    expect(Math.round(sohOf(mult).soh * 100)).toBeCloseTo(pct, -0.7);
  });

  it('keeps the health percentage and the CCA estimate consistent', () => {
    // THE ORIGINAL BUG. Health is defined as a CCA ratio, so the headline
    // percentage and the CCA figure must be two views of one number.
    for (const mult of [1.0, 1.2, 1.35, 1.8, 2.2, 3.0]) {
      const s = sohOf(mult);
      const impliedFromCca = (s.estimatedCca! / RATED) * 100;
      expect(Math.abs(s.soh * 100 - impliedFromCca)).toBeLessThan(3);
    }
  });

  it('stays consistent even when the crank voltage falls below the floor', () => {
    // The second form of the same bug: a badly degraded battery sags under the
    // starter *because* its resistance is high. Deducting separately for the
    // sag pulled the headline percentage away from the CCA figure beside it.
    // RE-PINNED 2026-10-01: 3.0x new dipped to 9.59 V against the old
    // reference (3.916 mOhm at 600 CCA, derived from an OCV table that put
    // 100 % at 12.70 V with a -2.2 mV/C tempco). D1/D3 fix the reference at
    // 2.268/CCA = 3.78 mOhm, so 3.0x only dips to 9.70 V and the fixture no
    // longer exercises the below-floor branch. 3.2x (9.50 V) does.
    const s = sohOf(3.2);
    expect(Math.min(...cranksAt(3.2, 22).map((c) => c.vMin))).toBeLessThan(9.6);
    expect(Math.abs(s.soh * 100 - (s.estimatedCca! / RATED) * 100)).toBeLessThan(3);
  });

  it('still reports low crank voltage and age as context', () => {
    const s = computeSoh({
      cranks: cranksAt(3.0, 22),
      ratedCca: RATED,
      chemistry: CHEM,
      baselineResistance: expectedNewResistance(RATED, CHEM),
      installedAt: Math.floor(Date.now() / 1000) - 5 * 365 * 86400,
    });
    const labels = s.factors.map((f) => f.label);
    expect(labels).toContain('Cranking voltage');
    expect(labels).toContain('Age');
    // Context rows must not silently move the score.
    for (const f of s.factors.filter((f) => f.label !== 'Internal resistance')) {
      expect(f.impact).toBe(0);
    }
  });

  it('does not let calendar age alone condemn a healthy battery', () => {
    const old = computeSoh({
      cranks: cranksAt(1.0, 22),
      ratedCca: RATED,
      chemistry: CHEM,
      baselineResistance: expectedNewResistance(RATED, CHEM),
      installedAt: Math.floor(Date.now() / 1000) - 6 * 365 * 86400,
    });
    expect(old.band).toBe('good');
  });

  it('lands in the right band either side of the replacement threshold', () => {
    expect(sohOf(1.0).band).toBe('good');
    expect(sohOf(1.35).band).toBe('watch');
    expect(sohOf(2.2).band).toBe('replace');
  });

  it('refuses to guess when there are no crank events', () => {
    const s = computeSoh({ cranks: [], ratedCca: RATED, chemistry: CHEM });
    expect(s.band).toBe('unknown');
    expect(s.confidence).toBe(0);
    expect(s.estimatedCca).toBeNull();
  });

  it('reports lower confidence without a baseline than with one', () => {
    const withBase = sohOf(1.35);
    const without = computeSoh({ cranks: cranksAt(1.35, 22), ratedCca: RATED, chemistry: CHEM });
    expect(without.basis).toBe('rated');
    expect(without.confidence).toBeLessThan(withBase.confidence);
  });

  it('ignores a single outlier crank', () => {
    const cranks = cranksAt(1.0, 22);
    cranks[0] = { ...cranks[0], vMin: 8.0, rInt: 0.02 }; // one bad cold start
    const s = computeSoh({ cranks, ratedCca: RATED, chemistry: CHEM, baselineResistance: expectedNewResistance(RATED, CHEM) });
    expect(s.soh).toBeGreaterThan(0.75);
  });
});

describe('internal resistance', () => {
  it('computes ΔV/ΔI', () => {
    expect(internalResistance({ vRest: 12.6, vMin: 11.6, iPeak: -250 })).toBeCloseTo(0.004, 6);
  });

  it('rejects a non-crank (too little current to be a start)', () => {
    expect(internalResistance({ vRest: 12.6, vMin: 12.5, iPeak: -5 })).toBeNull();
  });

  it('rejects a rise rather than a dip', () => {
    expect(internalResistance({ vRest: 12.0, vMin: 12.4, iPeak: -250 })).toBeNull();
  });
});

describe('state of charge', () => {
  it('reads a rested battery straight off the OCV curve', () => {
    expect(socFromOcv(12.7, Chemistry.Flooded)).toBeCloseTo(1, 1);
    // RE-PINNED 2026-10-01 (D1): the probe was 12.1 V -> 0.5 on the unsourced
    // table. On the BCI table 12.1 V is 0.306 and 50 % is 12.24 V, so the
    // probe moved to the table's own midpoint rather than the expectation
    // being widened. See __tests__/ocvSocVectors.test.ts for the full set.
    expect(socFromOcv(12.24, Chemistry.Flooded)).toBeCloseTo(0.5, 1);
    expect(socFromOcv(12.1, Chemistry.Flooded)).toBeCloseTo(0.306, 2);
  });

  it('does not read an AGM battery on the flooded curve', () => {
    // AGM rests higher at the same charge, so a flooded table applied to an
    // AGM battery reads HIGH: 12.7 V is 100 % flooded and 85.7 % AGM.
    expect(socFromOcv(12.7, Chemistry.AGM)).toBeLessThan(socFromOcv(12.7, Chemistry.Flooded));
  });

  it('round-trips OCV ↔ SoC', () => {
    for (const soc of [0.2, 0.5, 0.8, 1.0]) {
      expect(socFromOcv(ocvFromSoc(soc, CHEM), CHEM)).toBeCloseTo(soc, 2);
    }
  });

  it('discharges the integrator when current flows out', () => {
    let s = initialSocState(0.8, 0.9);
    for (let i = 0; i < 60; i++) {
      s = stepSoc(s, { volts: 12.4, amps: -10, tempC: 25, dtSeconds: 60, chemistry: CHEM, capacityAh: 60 });
    }
    expect(s.soc).toBeLessThan(0.8);
    expect(s.soc).toBeGreaterThan(0.5);
  });

  it('does not credit a full amp-hour for every amp-hour pushed in', () => {
    // Lead-acid charge acceptance is well under 100%; ignoring it makes the
    // estimate drift optimistic, which is the dangerous direction.
    const chargeIn = stepSoc(initialSocState(0.5, 0.9), {
      volts: 14.2, amps: 10, tempC: 25, dtSeconds: 3600, chemistry: CHEM, capacityAh: 60,
    });
    const idealGain = 10 / 60;
    expect(chargeIn.soc - 0.5).toBeLessThan(idealGain);
  });

  it('will not trust an OCV reading taken before the battery has rested', () => {
    // Immediately after a heavy draw the terminals read low; correcting to that
    // would import the surface-charge error straight into the estimate.
    const s = stepSoc(initialSocState(0.9, 0.9), {
      volts: 11.9, amps: 0, tempC: 25, dtSeconds: 60, chemistry: CHEM, capacityAh: 60,
    });
    expect(s.restedSeconds).toBeLessThan(REST.minSeconds);
    expect(s.soc).toBeGreaterThan(0.85);
  });

  it('pulls toward the OCV reading once the battery is genuinely settled', () => {
    let s = initialSocState(0.9, 0.5);
    // Sit quiet for well past the settling window at an OCV meaning ~50%.
    for (let i = 0; i < 400; i++) {
      s = stepSoc(s, { volts: 12.1, amps: 0.0, tempC: 25, dtSeconds: 60, chemistry: CHEM, capacityAh: 60 });
    }
    expect(s.restedSeconds).toBeGreaterThan(REST.goodSeconds);
    expect(s.soc).toBeLessThan(0.7);
  });

  it('loses confidence as the integrator runs unanchored', () => {
    let s = initialSocState(0.8, 0.9);
    for (let i = 0; i < 200; i++) {
      s = stepSoc(s, { volts: 12.5, amps: -2, tempC: 25, dtSeconds: 300, chemistry: CHEM, capacityAh: 60 });
    }
    expect(s.confidence).toBeLessThan(0.9);
  });
});

describe('constants stay within defensible bounds', () => {
  it('keeps the CCA derate a derate', () => {
    expect(CCA_DERATE).toBeGreaterThan(0);
    expect(CCA_DERATE).toBeLessThan(1);
  });
  it('keeps the Arrhenius beta in the published range for lead-acid', () => {
    expect(R_TEMP_BETA_K).toBeGreaterThan(800);
    expect(R_TEMP_BETA_K).toBeLessThan(2500);
  });
});

describe('mixed-temperature crank sets', () => {
  /**
   * Regression. computeSoh used to take the median of the RAW resistances and
   * then correct that single value by the MEDIAN TEMPERATURE. Those are two
   * different medians: with a mix of cold and warm starts they come from
   * different cranks, so the correction applied did not belong to the reading
   * it was applied to.
   *
   * A perfectly healthy battery with five -20 °C starts and five 25 °C starts
   * reported 41 % health and raised a critical "replace" alert. Every test in
   * this file passed, because every one of them used a single temperature.
   */
  function mixed(mult: number, temps: number[]): CrankEvent[] {
    return temps.map((t, i) => ({
      ...cranksAt(mult, t, RATED, 1)[0],
      seq: i + 1,
      epochS: 1_700_000_000 + i * 86400,
    }));
  }

  const COLD_WARM = [-20, -20, -20, -20, -20, 25, 25, 25, 25, 25];
  const baseline = expectedNewResistance(RATED, CHEM);

  it('reads a healthy battery as healthy whatever temperatures it was cranked at', () => {
    const s = computeSoh({ cranks: mixed(1.0, COLD_WARM), ratedCca: RATED, chemistry: CHEM, baselineResistance: baseline });
    expect(s.soh).toBeGreaterThan(0.95);
    expect(s.band).toBe('good');
  });

  it('gives the same answer for a mixed set as for an all-warm one', () => {
    const opts = { ratedCca: RATED, chemistry: CHEM, baselineResistance: baseline };
    const warm = computeSoh({ cranks: mixed(1.0, COLD_WARM.map(() => 25)), ...opts });
    const mix = computeSoh({ cranks: mixed(1.0, COLD_WARM), ...opts });
    expect(mix.soh).toBeCloseTo(warm.soh, 6);
    expect(mix.estimatedCca).toBe(warm.estimatedCca);
  });

  it('still condemns a genuinely worn battery measured across mixed temperatures', () => {
    // Guards the lazy "fix" of dropping temperature handling altogether.
    const s = computeSoh({ cranks: mixed(2.5, COLD_WARM), ratedCca: RATED, chemistry: CHEM, baselineResistance: baseline });
    expect(s.band).toBe('replace');
  });
});

describe('commissioning baseline', () => {
  /**
   * The baseline is captured ONCE and then anchors every future reading, so an
   * error in it never washes out. It used to be stored as the raw median rInt of
   * the first cranks, while the value it gets divided into is normalised to
   * 25 °C and its own fallback (expectedNewResistance) is a 25 °C quantity — so
   * the reference silently depended on the weather the day the battery was
   * fitted.
   */
  const rNew = expectedNewResistance(RATED, CHEM);

  it.each([[-20], [0], [25], [40]])(
    'a new battery commissioned at %i °C anchors to its 25 °C resistance',
    (t) => {
      const b = baselineFromCranks(cranksAt(1.0, t, RATED, 5), CHEM);
      expect(b).not.toBeNull();
      expect(b as number).toBeCloseTo(rNew, 6);
    });

  it('is still condemned when it genuinely wears out, even if commissioned cold', () => {
    const baseline = baselineFromCranks(cranksAt(1.0, -20, RATED, 5), CHEM) as number;
    const worn = computeSoh({ cranks: cranksAt(2.5, 20, RATED, 10), ratedCca: RATED, chemistry: CHEM, baselineResistance: baseline });
    expect(worn.soh).toBeCloseTo(0.4, 1);
    expect(worn.band).toBe('replace');
  });

  it('is not reported as weakening when new, even if commissioned in a hot engine bay', () => {
    const baseline = baselineFromCranks(cranksAt(1.0, 40, RATED, 5), CHEM) as number;
    const fresh = computeSoh({ cranks: cranksAt(1.0, 20, RATED, 10), ratedCca: RATED, chemistry: CHEM, baselineResistance: baseline });
    expect(fresh.soh).toBeGreaterThan(0.95);
    expect(fresh.band).toBe('good');
  });

  it('returns null rather than inventing an anchor from too few cranks', () => {
    expect(baselineFromCranks(cranksAt(1.0, 25, RATED, 2), CHEM)).toBeNull();
  });
});

describe('no-start mornings', () => {
  /**
   * The worst possible moment to be told the battery is fine. Repeated cranking
   * never lets the pack recover, so V_rest is read while already collapsed;
   * ΔV is then small for a huge ΔI and the arithmetic flatters the battery.
   * Measured before the fix: 100 % health and 4841 CCA on a 600 CCA battery,
   * on the morning the car would not start.
   */
  const noStart = (seq: number): CrankEvent => ({
    seq, uptimeMs: 0, epochS: 1_700_000_000 + seq, vRest: 9.6, vMin: 9.4,
    iPeak: -260, durationMs: 4001, rInt: 0.00077, ccaEst: 0, tempC: 0,
    sampleCount: 256,
    bucketMs: null,
    prePoints: 0,
    vMax: null, iMax: null, iAtVmin: null,
    tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null, flags: 0x04 | 0x10, // TEMP_VALID | NO_START
  });
  const baseline = expectedNewResistance(RATED, CHEM);

  it('rejects a no-start as a health measurement', () => {
    expect(isMeasurementGrade(noStart(1))).toBe(false);
    expect(isMeasurementGrade(cranksAt(1.0, 20, RATED, 1)[0])).toBe(true);
  });

  it('still condemns a dying battery whose no-start attempts outnumber its real cranks', () => {
    const cranks = [...Array(6)].map((_, i) => noStart(100 + i)).concat(cranksAt(2.6, 0, RATED, 4));
    const s = computeSoh({ cranks, ratedCca: RATED, chemistry: CHEM, baselineResistance: baseline });
    expect(s.band).toBe('replace');
    expect(s.estimatedCca as number).toBeLessThan(RATED);
  });

  it('says it cannot tell, rather than inventing health, when every crank is a no-start', () => {
    const s = computeSoh({ cranks: [...Array(6)].map((_, i) => noStart(i)), ratedCca: RATED, chemistry: CHEM, baselineResistance: baseline });
    expect(s.basis).toBe('insufficient-data');
    expect(s.band).toBe('unknown');
    expect(s.confidence).toBe(0);
  });

  it('never anchors a lifetime baseline on a no-start', () => {
    expect(baselineFromCranks([...Array(6)].map((_, i) => noStart(i)), CHEM)).toBeNull();
  });

  it('rejects a crank whose rest voltage is implausible even if the flags are clean', () => {
    expect(isMeasurementGrade({ ...noStart(1), flags: 0x04 })).toBe(false);
  });
});

describe('a crank with no temperature cannot be graded (D3, fail closed)', () => {
  // ⚠️ THIS READ `c.tempC ?? 25`. A board whose P3T1755 never answered
  // produced cranks with tempC null, and they were normalised as 25 C cranks -
  // up to 1.55x wrong at -20 C - then published as health with no qualifier
  // change. The firmware's est::sohGate refuses NoTemp; so does the app now.
  // Before this change the first assertion was TRUE.
  const good = cranksAt(1.0, 20, RATED, 1)[0];
  it('refuses tempC null and tempC NaN', () => {
    expect(isMeasurementGrade({ ...good, tempC: null }, CHEM)).toBe(false);
    expect(isMeasurementGrade({ ...good, tempC: NaN }, CHEM)).toBe(false);
    expect(isMeasurementGrade(good, CHEM)).toBe(true);
  });
  it('ACCEPTS a crank the sampler flagged SAMPLES_LOST (CFlag bit 6) - build 45, Chris 2026-10-02', () => {
    // Every crank since firmware 0.29 carries it (one missed conversion is
    // enough), and the count is not on the wire; refusing them meant no new
    // start ever updated health. The median over ten absorbs one bad crank.
    expect(CFLAG_SAMPLES_LOST).toBe(0x40);
    expect(isMeasurementGrade({ ...good, flags: good.flags | CFLAG_SAMPLES_LOST }, CHEM)).toBe(true);
    // ...and it does not mask a real refusal riding on the same crank.
    expect(isMeasurementGrade({ ...good, flags: good.flags | CFLAG_SAMPLES_LOST | CFlag.NO_START }, CHEM)).toBe(false);
  });
  it('refuses rather than guesses when the chemistry is not one the app knows', () => {
    expect(isMeasurementGrade(good, 5)).toBe(false);
    expect(isMeasurementGrade(good, 4)).toBe(false);
    // undefined keeps the documented Flooded default for legacy callers.
    expect(isMeasurementGrade(good)).toBe(true);
  });
});

describe('an unknown chemistry can never crash the fleet render (W1-078)', () => {
  // refreshFleet calls computeSoh for every vehicle; a battery row carrying
  // chemistry 5 used to reach OCV_TABLE[5] and throw inside the render.
  // chemistry.ts now throws RangeError at the bottom, and computeSoh refuses
  // BEFORE it gets there: the honest output is 'chemistry unknown', not a
  // Flooded number and not a crash.
  it('computeSoh with chemistry 5 and three valid cranks returns unknown, and says why', () => {
    let r: ReturnType<typeof computeSoh> | null = null;
    expect(() => { r = computeSoh({ cranks: cranksAt(1.0, 25, RATED, 3), ratedCca: RATED, chemistry: 5 as Chemistry }); }).not.toThrow();
    expect(r!.band).toBe('unknown');
    expect(r!.basis).toBe('insufficient-data');
    expect(r!.cranksUsable).toBe(0);
    expect(displaySoh(r!)).toBeNull();
    expect(r!.factors.some((f) => /chemistry unknown/i.test(f.value) || /chemistry unknown/i.test(f.label))).toBe(true);
  });
  it('baselineFromCranks with an unknown chemistry returns null rather than a Flooded anchor', () => {
    expect(baselineFromCranks(cranksAt(1.0, 25, RATED, 5), 5 as Chemistry)).toBeNull();
  });
});

describe('the vehicle screen explains WHY a crank was refused, and never throws on a chemistry it does not know', () => {
  // Review of the W1-078 / D3 work: chemistry.ts now throws RangeError for a
  // chemistry outside 0-3, and the vehicle screen still reached socFromOcv
  // through a bare `as Chemistry` cast at two sites (the 'Implies' Stat and
  // comparisonSocPct), so a battery row carrying chemistry 5 moved the crash
  // from refreshFleet into the vehicle render. And the SOH panel's hint was one
  // template - 'taken at about N% charge, below the 70%' - printed for EVERY
  // refusal, so a crank with no temperature at 12.6 V read 'about 100% charge,
  // below the 70%', a self-contradiction under a heading about accuracy, with
  // N computed from the 25 C substitution isMeasurementGrade itself refuses.
  // Before this change: impliedSocPct / measurementRefusal did not exist and
  // the screen imported socFromOcv directly.
  const good = cranksAt(1.0, 20, RATED, 1)[0];

  it('impliedSocPct is null on an unknown chemistry, the BCI number otherwise, and null tempC reads as 25 C', () => {
    expect(impliedSocPct(12.60, 5, 25)).toBeNull();
    expect(impliedSocPct(12.60, 4, null)).toBeNull();
    expect(impliedSocPct(12.60, undefined, 25)).toBeNull();
    expect(impliedSocPct(12.65, Chemistry.Flooded, 25)).toBe(100);
    expect(impliedSocPct(12.24, Chemistry.Flooded, 25)).toBe(50);
    // The fixture rule: a null/NaN temperature row equals the 25 C row.
    expect(impliedSocPct(12.45, Chemistry.Flooded, null)).toBe(impliedSocPct(12.45, Chemistry.Flooded, 25));
    expect(impliedSocPct(12.45, Chemistry.Flooded, NaN)).toBe(75);
  });

  it('measurementRefusal agrees with isMeasurementGrade on every branch and names the reason', () => {
    expect(measurementRefusal(good, CHEM)).toBeNull();
    expect(measurementRefusal(good, 5)).toEqual({ reason: 'chemistry-unknown' });
    expect(measurementRefusal({ ...good, flags: good.flags | CFlag.NO_START }, CHEM)).toEqual({ reason: 'no-start' });
    expect(measurementRefusal({ ...good, flags: good.flags | CFlag.REST_UNCERTAIN }, CHEM)).toEqual({ reason: 'rest-uncertain' });
    expect(measurementRefusal({ ...good, flags: good.flags | CFLAG_SAMPLES_LOST }, CHEM)).toBeNull();
    expect(measurementRefusal({ ...good, vRest: 10.9 }, CHEM)).toEqual({ reason: 'rest-too-low', vRest: 10.9 });
    expect(measurementRefusal({ ...good, tempC: null }, CHEM)).toEqual({ reason: 'no-temperature' });
    expect(measurementRefusal({ ...good, tempC: NaN }, CHEM)).toEqual({ reason: 'no-temperature' });
    // 12.40 V flooded at 25 C is 69.0 % on the BCI table - the refused boundary case.
    expect(measurementRefusal({ ...good, vRest: 12.40, tempC: 25 }, CHEM)).toEqual({ reason: 'below-soc-gate', socPct: 69 });
    // The two functions are one decision: every refusal above is a false grade, and vice versa.
    for (const c of [good, { ...good, tempC: null }, { ...good, vRest: 12.40, tempC: 25 }, { ...good, vRest: 10.9 }]) {
      for (const chem of [CHEM, 5, undefined]) {
        expect(isMeasurementGrade(c, chem)).toBe(measurementRefusal(c, chem) == null);
      }
    }
  });

  it('a crank with no temperature says so, and never prints a "below the 70%" charge figure', () => {
    const h = measurementRefusalHint({ reason: 'no-temperature' });
    expect(h).toMatch(/no temperature was recorded/i);
    expect(h).toMatch(/25 °C/);
    expect(h).not.toMatch(/below the 70%/);
    expect(h).not.toMatch(/about \d+% charge/);
  });

  it('only the SOC-gate refusal prints the "below the 70%" sentence, with the crank\'s own temperature-corrected figure', () => {
    expect(measurementRefusalHint({ reason: 'below-soc-gate', socPct: 69 })).toMatch(/about 69% charge, below the 70%/);
    for (const r of [
      { reason: 'chemistry-unknown' }, { reason: 'no-start' }, { reason: 'rest-uncertain' },
      { reason: 'rest-too-low', vRest: 10.9 }, { reason: 'no-temperature' },
    ] as const) {
      expect(measurementRefusalHint(r)).not.toMatch(/below the 70%/);
    }
    expect(measurementRefusalHint({ reason: 'chemistry-unknown' })).toMatch(/chemistry unknown/i);
    expect(measurementRefusalHint({ reason: 'no-start' })).toMatch(/NO_START/);
    expect(measurementRefusalHint({ reason: 'rest-uncertain' })).toMatch(/REST_UNCERTAIN/);
    expect(measurementRefusalHint({ reason: 'rest-too-low', vRest: 10.9 })).toMatch(/10\.90 V/);
    // Every refusal says the measurement is shown but is NOT the health figure.
    expect(measurementRefusalHint({ reason: 'no-temperature' })).toMatch(/NOT what the health figure above is based on/);
  });

  it('[source-text] vehicle/[id].tsx reaches socFromOcv only through the guarded helpers', () => {
    // A render harness for the vehicle screen is APP-TEST-2's; until then the
    // boundary is pinned in the source. The screen must not import or call
    // socFromOcv itself (every direct call was an unguarded throw on chemistry
    // 5), and the 'below the 70%' sentence must live only in
    // measurementRefusalHint, where it is gated on the below-soc-gate reason.
    const fs = require('fs');
    const src = fs.readFileSync(require.resolve('../src/app/vehicle/[id].tsx'), 'utf8');
    expect(src).not.toMatch(/\bsocFromOcv\b/);
    expect(src).not.toMatch(/below the 70%/);
    expect(src).toMatch(/impliedSocPct\(/);
    expect(src).toMatch(/measurementRefusal\(/);
    expect(src).toMatch(/measurementRefusalHint\(/);
    expect(src).toMatch(/isChemistry\(/);
    expect(src).toMatch(/chemistry unknown/);
  });
});

describe('the temperature feeding SOH is board air, and the result says so', () => {
  // W2-137: the two sanctioned normalisations differ by up to 19 points on the
  // live board's own cranks, and the whole divergence is engine-bay air fed to
  // an electrolyte model. Neither curve changes; the spread is carried out so
  // the screen can show a range beside the headline instead of a second point.
  it('carries the Arrhenius-normalised SOH beside the CDR headline', () => {
    const s = computeSoh({ cranks: cranksAt(1.35, 45), ratedCca: RATED, chemistry: CHEM });
    expect(s.sohByArrhenius).not.toBeNull();
    // Hot cranks: Arrhenius divides by a smaller factor, so it reads worse.
    expect(s.sohByArrhenius!).toBeLessThan(s.soh);
    expect(s.factors.find((f) => /temperature/i.test(f.label))!.value).toMatch(/engine-bay air/);
  });
  it('the two agree at 25 C, where the curves coincide', () => {
    const s = computeSoh({ cranks: cranksAt(1.35, 25), ratedCca: RATED, chemistry: CHEM });
    expect(s.sohByArrhenius!).toBeCloseTo(s.soh, 6);
  });
});

describe('what the screen is allowed to show as health', () => {
  /**
   * computeSoh returns soh: 1 with band 'unknown' for insufficient data — 1 is
   * the identity for a ratio, so that is deliberate arithmetic. It is also the
   * value that, handed to healthLabel(), reads "Good". The fleet card painted a
   * green Good pill and sorted the vehicle top of the fleet on exactly that.
   */
  const noStart = (seq: number): CrankEvent => ({
    seq, uptimeMs: 0, epochS: 1_700_000_000 + seq, vRest: 9.6, vMin: 9.4,
    iPeak: -260, durationMs: 4001, rInt: 0.00077, ccaEst: 0, tempC: 0,
    sampleCount: 256,
    bucketMs: null,
    prePoints: 0,
    vMax: null, iMax: null, iAtVmin: null,
    tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null, flags: 0x04 | 0x10,
  });
  const of = (cranks: CrankEvent[]) =>
    computeSoh({ cranks, ratedCca: RATED, chemistry: CHEM, baselineResistance: expectedNewResistance(RATED, CHEM) });

  it('keeps 1 as the arithmetic identity but refuses to display it', () => {
    const s = of([]);
    expect(s.soh).toBe(1);
    expect(s.band).toBe('unknown');
    expect(displaySoh(s)).toBeNull();
  });

  it('shows nothing rather than "Good" after a morning of nothing but no-starts', () => {
    expect(displaySoh(of([...Array(6)].map((_, i) => noStart(i))))).toBeNull();
  });

  it('still shows health for a real measurement', () => {
    expect(displaySoh(of(cranksAt(1.0, 20)))).toBeCloseTo(1, 2);
    expect(displaySoh(of(cranksAt(2.5, 20))) as number).toBeLessThan(0.5);
  });

  it('treats an absent result as unknown, not as healthy', () => {
    expect(displaySoh(null)).toBeNull();
    expect(displaySoh(undefined)).toBeNull();
  });
});

/**
 * ⚠️ THESE TWO EXIST BECAUSE cranksAt() CANNOT FAIL ON THIS. It stamps distinct
 * ascending epochs and gives every crank the SAME resistance, so it is blind in
 * both of the ways that mattered: the real device sent one identical epoch for
 * every record in a download (it stamped them at transfer time, not capture
 * time), and a battery that has actually worn has DIFFERENT resistances across
 * its history. With both of those, `sort((a,b) => (a.epochS ?? 0) - (b.epochS ?? 0))`
 * returns 0 for every pair, Array.prototype.sort is stable, the rows arrive
 * newest-first from `ORDER BY epoch_s DESC, seq DESC`, and the function
 * documented as "the earliest five" silently anchored on the newest five — the
 * most worn — which inflates SoH for the life of the battery because
 * baseline_resistance is written once and never recomputed.
 */
describe('baselineFromCranks anchors on the OLDEST cranks, not whatever order it was handed', () => {
  // A battery worn from 4 mΩ when new to 12 mΩ now, newest first, as the DB
  // returns it. Every epoch identical — which is what the device really sent.
  const worn = (epochS: number | null): CrankEvent[] =>
    [12, 11, 10, 9, 8, 7, 6, 5, 4.5, 4].map((mohm, i) => ({
      seq: 10 - i,                      // 10 is newest, 1 is oldest
      uptimeMs: 0,
      epochS,
      vRest: 12.6,
      vMin: 12.6 - 250 * (mohm / 1000),
      iPeak: -250,
      durationMs: 600,
      rInt: mohm / 1000,
      ccaEst: 0,
      tempC: 25,
      sampleCount: 0,
      bucketMs: null,
      prePoints: 0,
      vMax: null, iMax: null, iAtVmin: null,
      tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null,
      flags: 0x04,
    })) as CrankEvent[];

  for (const [label, epoch] of [['tied epochs', 1_700_000_000], ['null epochs', null]] as const) {
    it(`picks the oldest five with ${label}`, () => {
      const b = baselineFromCranks(worn(epoch), CHEM);
      // Oldest five are seq 1..5 = 4.0, 4.5, 5, 6, 7 mΩ, median 5 mΩ.
      // Newest five are seq 6..10 = 8, 9, 10, 11, 12 mΩ, median 10 mΩ.
      expect(b).not.toBeNull();
      expect(b! * 1000).toBeCloseTo(5, 1);
    });
  }

  it('does not let the device rInt back in for a crank its own gate rejected', () => {
    // 3 A is an accessory dip, not a crank. internalResistance() refuses
    // anything under 20 A; the firmware computes r_int on anything over 1 A, so
    // the old `?? (c.rInt > 0 ? c.rInt : null)` fallback anchored on exactly the
    // readings the app had just thrown out.
    const tiny: CrankEvent[] = Array.from({ length: 5 }, (_, i) => ({
      seq: i + 1, uptimeMs: 0, epochS: null,
      vRest: 12.6, vMin: 12.59, iPeak: -3, durationMs: 600,
      rInt: 0.0033, ccaEst: 0, tempC: 25, sampleCount: 0, flags: 0x04,
    })) as CrankEvent[];
    expect(baselineFromCranks(tiny, CHEM)).toBeNull();
  });
});

describe('stepSoc will not read the alternator rail as an open-circuit voltage', () => {
  const base = { tempC: 25, dtSeconds: 60, chemistry: CHEM, capacityAh: 60 };
  // 14.4 V at 0.3 A: a full battery on a running engine. |amps| < 0.5 passes
  // the current test on its own, which is all `quiet` used to be.
  const running = { volts: 14.4, amps: 0.3, ...base };

  it('does not accumulate rest time while the engine is running', () => {
    let s = initialSocState(0.5);
    for (let i = 0; i < 200; i++) s = stepSoc(s, { ...running, engineRunning: true, charging: true });
    expect(s.restedSeconds).toBe(0);
  });

  it('still rests normally with the engine off', () => {
    let s = initialSocState(0.5);
    for (let i = 0; i < 200; i++) s = stepSoc(s, { ...running, volts: 12.6, amps: 0.01 });
    expect(s.restedSeconds).toBeGreaterThan(0);
  });
});

/**
 * ⚠️ OCV IS THE ONLY DIRECT READ OF STATE OF CHARGE THIS PRODUCT HAS, and the
 * window in which it can be taken is not reproducible — the battery has to
 * actually be rested. These pin the bound, because a parked car rests for days
 * while telemetry arrives twice a second: unbounded this writes ~170,000
 * near-identical rows a day.
 */
describe('shouldRecordOcv', () => {
  const H = 3600;

  it('refuses a reading taken before the battery has settled', () => {
    // Below REST.minSeconds the voltage is still relaxing and is not an OCV.
    expect(shouldRecordOcv(null, { epochS: 1000, restedS: 60 })).toBe(false);
    expect(shouldRecordOcv(null, { epochS: 1000, restedS: 29 * 60 })).toBe(false);
    expect(shouldRecordOcv(null, { epochS: 1000, restedS: 31 * 60 })).toBe(true);
  });

  it('bounds the rate against what is already stored', () => {
    const last = { epochS: 10_000, restedS: 2 * H };
    expect(shouldRecordOcv(last, { epochS: 10_000 + 60, restedS: 2 * H + 60 })).toBe(false);
    expect(shouldRecordOcv(last, { epochS: 10_000 + H, restedS: 3 * H })).toBe(true);
  });

  it('lets a much better-rested reading supersede a recent one', () => {
    // 30 min of quiet is usable; 4 hours is settled. Waiting out the cooldown
    // would keep the relaxing reading and discard the good one.
    const last = { epochS: 10_000, restedS: 31 * 60 };
    expect(shouldRecordOcv(last, { epochS: 10_600, restedS: 4 * H })).toBe(true);
    // ...but only when it is genuinely better, not merely later.
    expect(shouldRecordOcv(last, { epochS: 10_600, restedS: 40 * 60 })).toBe(false);
  });

  it('does not write a row per frame on a car parked for a week', () => {
    // The real shape: one reading a second for seven days, rest time climbing.
    let last: { epochS: number; restedS: number } | null = null;
    let written = 0;
    for (let s = 0; s < 7 * 24 * H; s += 1) {
      const cand = { epochS: s, restedS: s };
      if (shouldRecordOcv(last, cand)) { last = cand; written++; }
    }
    // Hourly after the first, plus the early supersessions while rest doubles.
    expect(written).toBeLessThan(200);
    expect(written).toBeGreaterThan(100);
  });
});

/**
 * ⚠️ THESE GUARD THE GAP BETWEEN "WE COMPUTED A NUMBER" AND "WE BELIEVE IT".
 * computeSoh takes a median of ten cranks precisely so one cold-soaked start
 * cannot condemn a battery and one warm start cannot exonerate it — and then
 * derived its BAND from the ratio alone, so a single crank produced a confident
 * green "Good" on the fleet card. Every guard in the function was honoured
 * except the one the user actually reads.
 */
describe('a health verdict needs enough starts to be one', () => {
  const one = cranksAt(1.0, 25, RATED, 1);
  const two = cranksAt(1.0, 25, RATED, 2);
  const many = cranksAt(1.0, 25, RATED, 10);

  it('will not band a single crank', () => {
    const r = computeSoh({ cranks: one, ratedCca: RATED, chemistry: CHEM });
    expect(r.band).toBe('unknown');
    // displaySoh is what the cards render, and it suppresses 'unknown'.
    expect(displaySoh(r)).toBeNull();
  });

  it('will not band two either', () => {
    expect(computeSoh({ cranks: two, ratedCca: RATED, chemistry: CHEM }).band).toBe('unknown');
  });

  it('does band once there are enough', () => {
    const r = computeSoh({ cranks: many, ratedCca: RATED, chemistry: CHEM });
    expect(r.band).not.toBe('unknown');
    expect(displaySoh(r)).not.toBeNull();
  });

  it('says WHY it is withholding, rather than showing nothing', () => {
    const r = computeSoh({ cranks: one, ratedCca: RATED, chemistry: CHEM });
    expect(r.factors.some((f) => /not enough starts/i.test(f.label))).toBe(true);
  });
});

describe('the life projection does not contradict the health number beside it', () => {
  // Nine healthy cranks spread over three months, then one cold outlier. The
  // headline SoH is a median and shrugs this off; the projection used the LAST
  // reading alone and would print "replacement threshold now" next to it.
  const base = expectedNewResistance(RATED, CHEM);
  const day = 86400;
  const now = Math.floor(Date.now() / 1000);
  const mk = (i: number, r: number): CrankEvent => ({
    seq: i + 1, uptimeMs: 0, epochS: now - (90 - i * 10) * day,
    vRest: 12.6, vMin: 12.6 - 250 * r, iPeak: -250, iAtVmin: -250,
    durationMs: 600, rInt: r, ccaEst: 0, tempC: 25, sampleCount: 0,
    bucketMs: null, prePoints: 0, vMax: null, iMax: null,
    tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null,
    flags: 0x04,
  }) as CrankEvent;

  it('ignores a single outlier that the median already rejects', () => {
    const healthy = Array.from({ length: 9 }, (_, i) => mk(i, base * 1.05));
    const outlier = mk(9, base * 4);            // one bad cold start
    const r = computeSoh({ cranks: [...healthy, outlier], ratedCca: RATED, chemistry: CHEM });
    // The band is good, so the projection must not say "replace now".
    expect(r.band).not.toBe('replace');
    expect(r.monthsRemaining === 0).toBe(false);
  });
});

describe('months remaining honours ARCHITECTURE D.6: ten cranks over ninety days, or nothing', () => {
  // W2-117 item 7: "About N months" was printed from six cranks over two weeks,
  // and a flat slope on a battery older than four years returned an invented
  // 12. Publication narrows to the D.6 gate; a made-up projection is worse
  // than none. The slope is fitted on CDR-normalised R25 as before.
  const base = expectedNewResistance(RATED, CHEM);
  const day = 86400;
  const now = 1_790_000_000;
  const mk = (i: number, ageDays: number, r: number): CrankEvent => ({
    seq: i + 1, uptimeMs: 0, epochS: now - ageDays * day,
    vRest: 12.6, vMin: 12.6 - 250 * r, iPeak: -250, iAtVmin: -250,
    durationMs: 600, rInt: r, ccaEst: 0, tempC: 25, sampleCount: 0,
    bucketMs: null, prePoints: 0, vMax: null, iMax: null,
    tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null,
    flags: 0x04,
  }) as CrankEvent;
  const rising = (n: number, spanDays: number) =>
    Array.from({ length: n }, (_, i) => mk(i, spanDays - (i * spanDays) / (n - 1), base * (1.2 + 0.03 * i)));

  it('(a) six cranks over twenty days give null, however steeply they rise', () => {
    // Before: a number (the old gate was 6 cranks over 14 days).
    const r = computeSoh({ cranks: rising(6, 20), ratedCca: RATED, chemistry: CHEM, now });
    expect(r.monthsRemaining).toBeNull();
  });

  it('(b) a flat slope gives null even on a five-year-old battery - no invented 12', () => {
    const flat = Array.from({ length: 10 }, (_, i) => mk(i, 100 - i * 10, base * 1.3));
    const r = computeSoh({
      cranks: flat, ratedCca: RATED, chemistry: CHEM, now,
      installedAt: now - 60 * 30.44 * day,
    });
    expect(r.monthsRemaining).toBeNull();
  });

  it('(c) ten rising cranks over a hundred days still project - the gate is not over-narrowed', () => {
    const r = computeSoh({ cranks: rising(10, 100), ratedCca: RATED, chemistry: CHEM, now });
    expect(r.monthsRemaining).not.toBeNull();
    expect(Number.isFinite(r.monthsRemaining!)).toBe(true);
    expect(r.monthsRemaining!).toBeGreaterThan(0);
  });

  it('nine cranks over a hundred days, or ten over eighty-nine, give null', () => {
    expect(computeSoh({ cranks: rising(9, 100), ratedCca: RATED, chemistry: CHEM, now }).monthsRemaining).toBeNull();
    expect(computeSoh({ cranks: rising(10, 89), ratedCca: RATED, chemistry: CHEM, now }).monthsRemaining).toBeNull();
  });
});

describe('SOH is linear in the unvalidated derate, and sohSensitivity says by how much', () => {
  // W2-139: every rated-basis health figure rides on CCA_DERATE = 0.42, which
  // no battery has ever calibrated. The headline does not move; the band it
  // could plausibly sit in is reported beside it.
  it('(d) lo < soh < hi, each equal to 1/ratio at derate 0.35 and 0.50', () => {
    const r25 = 0.005163;                          // Lukesmobile's live median
    const soh = sohFromResistance(r25, expectedNewResistance(625));
    const band = sohSensitivity(r25, 625, CHEM);
    expect(band.lo).toBeLessThan(soh);
    expect(soh).toBeLessThan(band.hi);
    expect(band.lo).toBeCloseTo(sohFromResistance(r25, expectedNewResistance(625, CHEM, 0.35)), 9);
    expect(band.hi).toBeCloseTo(sohFromResistance(r25, expectedNewResistance(625, CHEM, 0.50)), 9);
    // The verifier's numbers: 0.42 -> 70.3 %, 0.35 -> 58.6 %, 0.50 -> 83.7 %.
    expect(soh * 100).toBeCloseTo(70.3, 1);
    expect(band.lo * 100).toBeCloseTo(58.6, 1);
    expect(band.hi * 100).toBeCloseTo(83.7, 1);
  });
  it('is clamped like the headline', () => {
    const band = sohSensitivity(0.002, 600, CHEM);
    expect(band.hi).toBe(1);
    expect(band.lo).toBeLessThanOrEqual(1);
  });
});

/**
 * ⚠️ HOUSED HERE BECAUSE parasitic.test.ts BELONGS TO ANOTHER LANE. The
 * helpers are in src/domain/currentCaveat.ts; a dedicated test file is the
 * natural home once file ownership allows it.
 */
describe('the unzeroed-channel caveat on every amp and amp-hour surface (W1-079)', () => {
  // Chris's live board: devices.zeroed is not set and Config reports NEVER
  // SET. ParkedDrawCard refused a verdict with a 'Not calibrated' pill while
  // LiveCard, two cards up, coloured the SAME channel's 97 mA amber and said it
  // was 'drawing with everything off'. Trips printed amp-hours to two decimals
  // from a channel with a +/-200 mA offset.
  const { currentCaveat, fmtChargeAh } = require('../src/domain/currentCaveat');

  it('names the 200 mA offset for an unzeroed (0) and an unknown (null/undefined) board', () => {
    for (const z of [0, null, undefined, false]) {
      const s = currentCaveat(z);
      expect(s).toMatch(/200 mA/);
      expect(s).toMatch(/never been zeroed/);
      expect(s).toMatch(/cable off the busbar/);
    }
  });
  it('is null once the channel has been zeroed (1 / true)', () => {
    expect(currentCaveat(1)).toBeNull();
    expect(currentCaveat(true)).toBeNull();
  });
  it('fmtChargeAh gives one decimal unzeroed and two zeroed', () => {
    expect(fmtChargeAh(0.0667, 0)).toBe('0.1');
    expect(fmtChargeAh(0.0667, 1)).toBe('0.07');
    expect(fmtChargeAh(0.0667, null)).toBe('0.1');
    expect(fmtChargeAh(-1.234, true)).toBe('-1.23');
  });
  it('[source-text] LiveCard\'s drainConcern is gated on zeroed and the quiescent settle, and the caveat replaces the accusation', () => {
    // A render harness for LiveCard is APP-TEST-2's; until then the gate is
    // pinned in the source so it cannot be quietly dropped.
    const fs = require('fs');
    const src = fs.readFileSync(require.resolve('../src/app/vehicle/[id].tsx'), 'utf8');
    const live = src.slice(src.indexOf('function LiveCard('));
    expect(live).toMatch(/drainConcern\s*=\s*zeroed === 1/);
    expect(live).toMatch(/MIN_QUIESCENT_S/);
    expect(live).toMatch(/currentCaveat\(/);
    expect(src).toMatch(/<LiveCard[^>]*zeroed=/);
  });
  it('[source-text] LiveCard\'s altBad uses the temperature-compensated floor, not the flat 13.6 V (R4)', () => {
    // Same reasoning as the alert this mirrors (domain/alerts.ts
    // alternatorLowFloorV, pinned directly in alerts.test.ts) - a render
    // harness would duplicate that coverage for a one-line expression, so
    // this is pinned in the source instead, until APP-TEST-2's harness exists.
    const fs = require('fs');
    const src = fs.readFileSync(require.resolve('../src/app/vehicle/[id].tsx'), 'utf8');
    const live = src.slice(src.indexOf('function LiveCard('));
    expect(live).toMatch(/alternatorLowFloorV\(telemetry\.tempC\)/);
    expect(live).not.toMatch(/volts < ALTERNATOR_OK\.min/);
  });
});
