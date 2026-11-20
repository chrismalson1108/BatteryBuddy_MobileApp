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
  internalResistance,
  measurementRefusal,
  measurementRefusalHint,
  resistanceAt25C,
  sohFromResistance,
  sohSensitivity,
  bandFromInterval, crankSegmentKey, dqRefusalFor, headlineWindow, provisionalSoh, restedAnchorBefore, restedVoltsBefore,
  sohBand, sohSocGate, sohSubset, anchorTempValid, sohFromRatio, SOH_REPLACE_BELOW, SOH_WATCH_BELOW, restartBiasTerm, RESTART_R_BIAS, RESTARTS_CAPTION, ALL_GRADE_CAPTION, HEADLINE_WINDOW_DAYS, HEADLINE_CRANK_WINDOW, MIN_SOC_FOR_SOH, TEMP_IMPLAUSIBLE_C, TOO_COLD_C,
  type GradedCrank, type RestedAnchor,
} from '../src/domain/sohEstimation';
import { socFromOcv } from '../src/domain/chemistry';
import { combine, qualify } from '../src/domain/qualifier';
import { cdrCurveUncertainty, crankRTerms, settlingBoundV } from '../src/domain/bands';
import { DQ_KINDS, DQ_POLICY } from '../src/domain/dataQuality';
import { evaluateAlerts, shouldClear, type AlertContext } from '../src/domain/alerts';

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

  it('gives the same health for the same battery measured warm or cool', () => {
    // The regression guard: a battery must not appear to degrade overnight
    // simply because the morning was cool. ⚠️ B3.3 (D15): the cool morning is
    // +5 °C, not -10 °C - a crank at 0 °C or colder is refused ('too-cold'),
    // which the next test pins.
    expect(Math.abs(sohOf(1.35, 30).soh - sohOf(1.35, 5).soh)).toBeLessThan(0.03);
  });

  it('refuses a crank at 0 °C or colder rather than normalising it (D15, the CDR\'s "Temp > 0 °C")', () => {
    const s = sohOf(1.35, -10);
    expect(s.band).toBe('unknown');
    expect(s.cranksUsable).toBe(0);
    expect(measurementRefusal(cranksAt(1.0, -10, RATED, 1)[0], CHEM)).toEqual({ reason: 'too-cold', tempC: -10 });
  });
});

describe('state of health', () => {
  it('reports 100% for a battery at its as-new resistance', () => {
    expect(Math.round(sohOf(1.0).soh * 100)).toBe(100);
  });

  // RE-PINNED (OPEN_WORK.md E8, firmware 0.40.0): health is 2 - R25/R_new, so
  // 1.35x is 65 % (was 74 % as the ratio 1/1.35) and 2.2x is past 2x: 0 %.
  it.each([
    [1.0, 100],
    [1.35, 65],
    [1.5, 50],
    [2.2, 0],
  ])('maps %fx resistance to about %i%% health', (mult, pct) => {
    expect(Math.round(sohOf(mult).soh * 100)).toBeCloseTo(pct, -0.7);
  });

  it('keeps the health percentage and the CCA estimate consistent', () => {
    // THE ORIGINAL BUG. The headline percentage and the CCA figure must be
    // two views of one number. Health was the CCA ratio itself; since
    // firmware 0.40.0 (E8) it is linear, 2 - R25/R_new = 2 - rated/implied
    // CCA, so the CCA figure read through that formula gives the headline.
    for (const mult of [1.0, 1.2, 1.35, 1.8, 2.2, 3.0]) {
      const s = sohOf(mult);
      const impliedFromCca = sohFromRatio(RATED / s.estimatedCca!) * 100;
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
    expect(Math.abs(s.soh * 100 - sohFromRatio(RATED / s.estimatedCca!) * 100)).toBeLessThan(3);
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

  // ⚠️ RE-PINNED (B3.3, D15 with C27): the cold set was -20 °C, which is now
  // refused ('too-cold'), so the test would pass on the five warm cranks alone
  // and stop testing normalisation. The cold set is +5 °C, and the mutation
  // test below proves that skipping normalisation (or the old median-of-raw
  // bug) FAILS these assertions. The -20 °C refusal is its own test.
  const COLD_WARM = [5, 5, 5, 5, 5, 25, 25, 25, 25, 25];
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

  it('C27 mutation check: without per-crank normalisation the +5 °C set would FAIL the assertions above', () => {
    // The two wrong ways this has been done: no normalisation at all, and the
    // old bug (median of RAW resistances corrected by the median temperature).
    const cs = mixed(1.0, COLD_WARM);
    const raw = cs.map((c) => internalResistance(c)!).sort((a, b) => a - b);
    const medRaw = raw[Math.floor(raw.length / 2)];
    const temps = cs.map((c) => c.tempC!).sort((a, b) => a - b);
    const noNorm = sohFromResistance(medRaw, baseline);
    const oldBug = sohFromResistance(medRaw / cdrTempFactor(temps[Math.floor(temps.length / 2)]), baseline);
    const right = computeSoh({ cranks: cs, ratedCca: RATED, chemistry: CHEM, baselineResistance: baseline }).soh;
    for (const wrong of [noNorm, oldBug]) {
      expect(wrong).toBeLessThan(0.95);                    // fails "reads a healthy battery as healthy"
      expect(Math.abs(wrong - right)).toBeGreaterThan(0.1); // fails "same answer as all-warm"
    }
    // And the 21 °C / 60 °C pair keeps the error magnitude visible at the warm end.
    const pair = mixed(1.0, [21, 21, 21, 21, 21, 60, 60, 60, 60, 60]);
    const pr = pair.map((c) => internalResistance(c)!).sort((a, b) => a - b);
    expect(Math.abs(sohFromResistance(pr[5], baseline) - computeSoh({ cranks: pair, ratedCca: RATED, chemistry: CHEM, baselineResistance: baseline }).soh))
      .toBeGreaterThan(0.02);
    expect(computeSoh({ cranks: pair, ratedCca: RATED, chemistry: CHEM, baselineResistance: baseline }).soh).toBeCloseTo(1, 6);
  });

  it('five -20 °C starts are refused as too cold (D15), not normalised: only the five warm ones count', () => {
    const cs = mixed(1.0, [-20, -20, -20, -20, -20, 25, 25, 25, 25, 25]);
    const s = computeSoh({ cranks: cs, ratedCca: RATED, chemistry: CHEM, baselineResistance: baseline });
    expect(s.cranksUsable).toBe(5);
    expect(cs.slice(0, 5).map((c) => measurementRefusal(c, CHEM)?.reason)).toEqual(Array(5).fill('too-cold'));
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
  /**
   * SOH-9 (B3.3): a baseline is taken only from RESTED starts of ONE known
   * capture segment, each at 21-60 °C. These mark the cranks the way
   * lib/tempHealth.ts markCrankContext does.
   */
  const rested = (cs: CrankEvent[], rev: number | null = 3) => cs.map((c) => ({ ...c, restClass: 'rested' as const, captureRev: rev }));

  it.each([[21], [25], [40], [60]])(
    'a new battery commissioned at %i °C anchors to its 25 °C resistance',
    (t) => {
      const b = baselineFromCranks(rested(cranksAt(1.0, t, RATED, 5)), CHEM);
      expect(b).not.toBeNull();
      expect(b as number).toBeCloseTo(rNew, 6);
    });

  it.each([[-20], [0], [10], [20], [61]])(
    'no baseline from cranks at %i °C: outside the 21-60 °C the CDR curve was checked over (SOH-9)',
    (t) => {
      expect(baselineFromCranks(rested(cranksAt(1.0, t, RATED, 5)), CHEM)).toBeNull();
    });

  it('no baseline from restarts, unclassified cranks, an unknown or mixed segment, or fewer than 5 (SOH-9)', () => {
    const five = cranksAt(1.0, 25, RATED, 5);
    expect(baselineFromCranks(five, CHEM)).toBeNull();                                         // rest not classified
    expect(baselineFromCranks(five.map((c) => ({ ...c, restClass: 'restart' as const, captureRev: 3 })), CHEM)).toBeNull();
    expect(baselineFromCranks(rested(five, null), CHEM)).toBeNull();                           // ambiguity window
    expect(baselineFromCranks(five.map((c) => ({ ...c, restClass: 'rested' as const })), CHEM)).toBeNull(); // segment unknown
    expect(baselineFromCranks(rested(five).map((c, i) => ({ ...c, captureRev: i < 2 ? 1 : 2 })), CHEM)).toBeNull(); // A and B
    expect(baselineFromCranks(rested(five).map((c, i) => ({ ...c, captureRev: i < 2 ? 2 : 3 })), CHEM)).not.toBeNull(); // both B
    expect(baselineFromCranks(rested(cranksAt(1.0, 25, RATED, 4)), CHEM)).toBeNull();         // 4 < 5
    // The caller's smaller `min` cannot lower the five (store.ts passes 3).
    expect(baselineFromCranks(rested(cranksAt(1.0, 25, RATED, 4)), CHEM, 3, 5)).toBeNull();
  });

  it('is still condemned when it genuinely wears out, even if commissioned at the cool end of the checked range', () => {
    const baseline = baselineFromCranks(rested(cranksAt(1.0, 21, RATED, 5)), CHEM) as number;
    const worn = computeSoh({ cranks: cranksAt(2.5, 20, RATED, 10), ratedCca: RATED, chemistry: CHEM, baselineResistance: baseline });
    // RE-PINNED (E8): 2.5x its own baseline is past twice it - 0 % (was 0.4 as the ratio); still 'replace'.
    expect(worn.soh).toBe(0);
    expect(worn.band).toBe('replace');
  });

  it('is not reported as weakening when new, even if commissioned in a hot engine bay', () => {
    const baseline = baselineFromCranks(rested(cranksAt(1.0, 40, RATED, 5)), CHEM) as number;
    const fresh = computeSoh({ cranks: cranksAt(1.0, 20, RATED, 10), ratedCca: RATED, chemistry: CHEM, baselineResistance: baseline });
    expect(fresh.soh).toBeGreaterThan(0.95);
    expect(fresh.band).toBe('good');
  });

  it('returns null rather than inventing an anchor from too few cranks', () => {
    expect(baselineFromCranks(rested(cranksAt(1.0, 25, RATED, 2)), CHEM)).toBeNull();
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
    // The real cranks at +5 °C: at 0 °C they are refused as too cold (D15, B3.3).
    const cranks = [...Array(6)].map((_, i) => noStart(100 + i)).concat(cranksAt(2.6, 5, RATED, 4));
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

  it('impliedSocPct is null on an unknown chemistry, the BCI number otherwise, and null on a temperature nobody measured', () => {
    expect(impliedSocPct(12.60, 5, 25, true)).toBeNull();
    expect(impliedSocPct(12.60, 4, null, true)).toBeNull();
    expect(impliedSocPct(12.60, undefined, 25, true)).toBeNull();
    expect(impliedSocPct(12.65, Chemistry.Flooded, 25, true)).toBe(100);
    expect(impliedSocPct(12.24, Chemistry.Flooded, 25, true)).toBe(50);
    // RE-PINNED (plan B1.6, D6: refuse, never assume 25 C). This asserted the
    // golden-vector rule "null/NaN reads as 25 C" for a display figure. That
    // rule now holds only for the pure socFromOcv (ocvSocVectors.test.ts still
    // pins it); a reading's implied charge goes through socFromOcvChecked and
    // a missing, NaN or invalid temperature gives null.
    expect(impliedSocPct(12.45, Chemistry.Flooded, null, true)).toBeNull();
    expect(impliedSocPct(12.45, Chemistry.Flooded, NaN, true)).toBeNull();
    expect(impliedSocPct(12.45, Chemistry.Flooded, 25, false)).toBeNull();
    expect(impliedSocPct(12.45, Chemistry.Flooded, 25, true)).toBe(75);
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

  it('carries NaN, not 1, when there is no figure, and refuses to display it (C2, B3.3)', () => {
    // ⚠️ RE-PINNED (C2): this was `soh: 1`, the ratio identity - which the
    // alert pass's shouldClear ("soh > 0.85") read as a healthy battery and
    // used to resolve an open soh_replace. NaN compares false with everything.
    const s = of([]);
    expect(Number.isNaN(s.soh)).toBe(true);
    expect(s.soh > 0.85).toBe(false);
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
      // SOH-9: a baseline reads rested starts of one known capture segment.
      restClass: 'rested', captureRev: 3,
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

  it('(c) SUPERSEDED (C4, SOH-11): monthsRemaining is always null; the wear trend publishes instead', () => {
    // ⚠️ RE-PINNED. This asserted that ten rising cranks over a hundred days
    // projected a number. projectMonthsRemaining is gone (a per-crank OLS
    // across capture breaks); the positive control moved to
    // __tests__/wearTrend.test.ts ("a rising battery over 120 days publishes").
    const r = computeSoh({ cranks: rising(10, 100), ratedCca: RATED, chemistry: CHEM, now });
    expect(r.monthsRemaining).toBeNull();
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
  it('(d) lo < soh < hi, each equal to the formula at derate 0.35 and 0.50', () => {
    const r25 = 0.005163;                          // Lukesmobile's live median
    const soh = sohFromResistance(r25, expectedNewResistance(625));
    const band = sohSensitivity(r25, 625, CHEM);
    expect(band.lo).toBeLessThan(soh);
    expect(soh).toBeLessThan(band.hi);
    expect(band.lo).toBeCloseTo(sohFromResistance(r25, expectedNewResistance(625, CHEM, 0.35)), 9);
    expect(band.hi).toBeCloseTo(sohFromResistance(r25, expectedNewResistance(625, CHEM, 0.50)), 9);
    // RE-PINNED (E8): under the D3 ratio 0.42 -> 70.3 %, 0.35 -> 58.6 %, 0.50 -> 83.7 %. On the linear scale
    // 0.42 -> 57.7 %, 0.35 -> 29.3 %, 0.50 -> 80.5 %: the same derate spread is twice as many points.
    expect(soh * 100).toBeCloseTo(57.72, 1);
    expect(band.lo * 100).toBeCloseTo(100 * (2 - 5.163 / (5.4 * 0.35 / 625 * 1000)), 6);
    expect(band.lo * 100).toBeCloseTo(29.27, 1);
    expect(band.hi * 100).toBeCloseTo(80.49, 1);
  });
  it('is clamped like the headline', () => {
    const band = sohSensitivity(0.002, 600, CHEM);
    expect(band.hi).toBe(1);
    expect(band.lo).toBeLessThanOrEqual(1);
  });
});

/* ====================================================================== *
 * B3.3 ALG-SOH: the gate, the refusals, the headline (plan section 6)
 * All synthetic unless labelled: the real-data pins are in
 * __tests__/backtest/{cranks,soh,eol}.backtest.test.ts and sohUniversality.
 * ====================================================================== */

describe('SOH-5 / OCV-7 / C3: the SoC gate compares charges, each at its own temperature and never above today', () => {
  const at = 1_790_000_000;
  const crankAt = (vRest: number, tempC: number, extra: Partial<GradedCrank> = {}): GradedCrank => ({
    ...cranksAt(1.0, tempC, RATED, 1)[0], seq: 1, epochS: at, vRest, vMin: vRest - 2, iPeak: -400, tempC, ...extra,
  });
  const anchor = (volts: number, tempC: number, clockS: number | null, extra: Partial<RestedAnchor> = {}): RestedAnchor =>
    ({ epochS: at - 600, volts, tempC, clockS, restedS: clockS, ...extra });

  it('C3 property: over random (anchor volts, its temperature, its clock, v_rest, crank temperature) the new gate never exceeds today\'s', () => {
    // Today: socFromOcv(max(anchorV, vRest), chem, crank temperature). Seeded LCG, 3000 draws.
    let x = 12345;
    const rnd = () => ((x = (1103515245 * x + 12345) % 2147483648) / 2147483648);
    let worse = 0;
    for (let i = 0; i < 3000; i++) {
      const va = 11.8 + rnd() * 1.0;
      const vr = 11.8 + rnd() * 1.0;
      const ta = 1 + rnd() * 66;
      const tc = 1 + rnd() * 66;
      const clock = rnd() < 0.2 ? null : 4 * 3600 + rnd() * 30 * 3600;
      for (const chem of [Chemistry.Flooded, Chemistry.AGM, Chemistry.EFB, Chemistry.Gel]) {
        const g = sohSocGate({ vRest: vr, tempC: tc }, chem, anchor(va, ta, clock));
        const old = socFromOcv(Math.max(va, vr), chem, tc);
        if (g.soc! > old + 1e-12) worse++;
      }
    }
    expect(worse).toBe(0);
  });

  it('the anchor is lowered by its settling bound: at 7.1 h by settlingBoundV(7.1), at 12 h by 0, unknown clock by 313 mV', () => {
    for (const [clock, h] of [[7.1 * 3600, 7.1], [12 * 3600, 12], [null, null]] as const) {
      const g = sohSocGate({ vRest: 11.9, tempC: 25 }, CHEM, anchor(12.6, 25, clock));
      expect(g.boundV).toBeCloseTo(settlingBoundV(h), 12);
      expect(g.socAnchor).toBeCloseTo(socFromOcv(12.6 - settlingBoundV(h), CHEM, 25), 12);
    }
    expect(settlingBoundV(null)).toBeCloseTo(0.313, 6);
  });

  it('an anchor at 10 °C before a 40 °C crank is converted at BOTH and the lower charge is used (C3)', () => {
    const g = sohSocGate({ vRest: 11.9, tempC: 40 }, CHEM, anchor(12.45, 10, 12 * 3600));
    const atOwn = socFromOcv(12.45, CHEM, 10);
    const atCrank = socFromOcv(12.45, CHEM, 40);
    expect(Math.abs(atOwn - atCrank)).toBeGreaterThan(0.01); // the two conversions differ by 30 °C of tempco
    expect(g.socAnchor).toBeCloseTo(Math.min(atOwn, atCrank), 12);
  });

  it('an anchor whose temperature is not a measurement, or a bare volts value, lifts nothing (C4 wrapper)', () => {
    const c = crankAt(12.30, 25);
    expect(measurementRefusal(c, CHEM)?.reason).toBe('below-soc-gate');
    expect(measurementRefusal(c, CHEM, anchor(12.7, 25, 12 * 3600))).toBeNull();
    expect(measurementRefusal(c, CHEM, anchor(12.7, 25, 12 * 3600, { tempFrozen: true }))?.reason).toBe('below-soc-gate');
    expect(measurementRefusal(c, CHEM, anchor(12.7, 25, 12 * 3600, { tempValid: false }))?.reason).toBe('below-soc-gate');
    expect(measurementRefusal(c, CHEM, anchor(12.7, null as unknown as number, 12 * 3600))?.reason).toBe('below-soc-gate');
    expect(measurementRefusal(c, CHEM, 12.7)?.reason).toBe('below-soc-gate');
    expect(restedVoltsBefore([anchor(12.7, 25, 12 * 3600)], at)).toBe(12.7);
  });

  it('an EXPLICIT tempValid: true never overrides tempFrozen (log anchors set tempValid, markFrozenAnchors marks frozen; B3.3 review)', () => {
    const c = crankAt(12.30, 25);
    const frozenLog = anchor(12.7, 25, 12 * 3600, { tempValid: true, tempFrozen: true });
    expect(anchorTempValid(frozenLog)).toBe(false);
    expect(anchorTempValid(anchor(12.7, 25, 12 * 3600, { tempValid: true }))).toBe(true);
    expect(anchorTempValid(anchor(12.7, Number.NaN, 12 * 3600, { tempValid: true }))).toBe(false);
    // Through both paths: the stored anchor (sohSocGate) and the resolved one (restedAnchorBefore).
    expect(measurementRefusal(c, CHEM, frozenLog)?.reason).toBe('below-soc-gate');
    const resolved = restedAnchorBefore([frozenLog], at)!;
    expect(resolved.tempValid).toBe(false);
    expect(measurementRefusal(c, CHEM, resolved)?.reason).toBe('below-soc-gate');
    expect(sohSocGate(c, CHEM, frozenLog).socAnchor).toBeNull();
  });

  it('anchors under 4 h are still not anchors, and one older than 12 h or after the crank is ignored', () => {
    expect(restedAnchorBefore([anchor(12.7, 25, 3 * 3600)], at)).toBeNull();
    expect(restedAnchorBefore([{ ...anchor(12.7, 25, 12 * 3600), epochS: at - 12 * 3600 - 1 }], at)).toBeNull();
    expect(restedAnchorBefore([{ ...anchor(12.7, 25, 12 * 3600), epochS: at + 1 }], at)).toBeNull();
    expect(restedAnchorBefore([anchor(12.7, 25, 4 * 3600)], at)?.volts).toBe(12.7);
  });

  it('too-cold: -0.1 °C and 0 °C refused, +0.1 °C admitted (D15)', () => {
    expect(TOO_COLD_C).toBe(0);
    expect(measurementRefusal(crankAt(12.7, -0.1), CHEM)?.reason).toBe('too-cold');
    expect(measurementRefusal(crankAt(12.7, 0), CHEM)?.reason).toBe('too-cold');
    expect(measurementRefusal(crankAt(12.7, 0.1), CHEM)).toBeNull();
  });

  it('temp-implausible: a crank 20 °C from the pre-crank log median is refused; 15 °C is not; under 5 rows nothing is judged', () => {
    expect(TEMP_IMPLAUSIBLE_C).toBe(15);
    expect(measurementRefusal(crankAt(12.7, 45, { preTempMedianC: 25, preTempRows: 9 }), CHEM)?.reason).toBe('temp-implausible');
    expect(measurementRefusal(crankAt(12.7, 40, { preTempMedianC: 25, preTempRows: 9 }), CHEM)).toBeNull();
    expect(measurementRefusal(crankAt(12.7, 45, { preTempMedianC: 25, preTempRows: 4 }), CHEM)).toBeNull();
  });

  it('the gate threshold itself is unchanged: 70 %', () => {
    expect(MIN_SOC_FOR_SOH).toBe(0.70);
  });
});

describe('TEM-1: data-quality refusals, derived from DQ_POLICY, in the stated order', () => {
  it('every kind that excludes crank_r or temperature refuses; the others do not', () => {
    for (const k of DQ_KINDS) {
      const p = DQ_POLICY[k].purposes;
      const touches = p.includes('crank_r') || p.includes('temperature');
      expect([k, dqRefusalFor(k) != null]).toEqual([k, touches]);
    }
    expect([dqRefusalFor('RAIL'), dqRefusalFor('GROUND_TEST'), dqRefusalFor('INSTALL_CHANGE'), dqRefusalFor('BOOT_BURST')])
      .toEqual(['dq-rail', 'dq-setup', 'dq-setup', 'dq-boot']);
    for (const k of ['TEMP_FROZEN', 'TEMP_INVALID', 'TEMP_STUCK_REPORTED', 'TEMP_ABSENT', 'INTERLEAVED', 'BENCH'] as const) {
      expect(dqRefusalFor(k)).toBe('dq-temperature');
    }
  });

  it('dq-temperature comes first (before temp-frozen and NO_START); dq-rail / dq-setup / dq-boot after the board\'s own bits', () => {
    const c = cranksAt(1.0, 25, RATED, 1)[0];
    expect(measurementRefusal({ ...c, dqKinds: ['TEMP_FROZEN'], tempFrozen: true, flags: 0x04 | 0x10 }, CHEM)?.reason).toBe('dq-temperature');
    expect(measurementRefusal({ ...c, dqKinds: ['GROUND_TEST'], flags: 0x04 | 0x10 }, CHEM)?.reason).toBe('no-start');
    expect(measurementRefusal({ ...c, dqKinds: ['GROUND_TEST'] }, CHEM)).toEqual({ reason: 'dq-setup', kinds: ['GROUND_TEST'] });
    expect(measurementRefusal({ ...c, dqKinds: ['RAIL'] }, CHEM)?.reason).toBe('dq-rail');
    expect(measurementRefusal({ ...c, dqKinds: ['BOOT_BURST'] }, CHEM)?.reason).toBe('dq-boot');
    expect(measurementRefusal({ ...c, dqKinds: ['CLOCK_UNRELIABLE', 'EARLY_FW_ERA'] }, CHEM)).toBeNull();
    // Every reason has a hint that says it is not what the figure is based on.
    for (const r of [measurementRefusal({ ...c, dqKinds: ['TEMP_FROZEN'] }, CHEM)!, measurementRefusal({ ...c, dqKinds: ['RAIL'] }, CHEM)!,
      measurementRefusal({ ...c, dqKinds: ['GROUND_TEST'] }, CHEM)!, measurementRefusal({ ...c, dqKinds: ['BOOT_BURST'] }, CHEM)!,
      measurementRefusal({ ...c, tempC: -3 }, CHEM)!, measurementRefusal({ ...c, preTempMedianC: 0, preTempRows: 6 }, CHEM)!]) {
      expect(measurementRefusalHint(r)).toMatch(/NOT what the health figure above is based on/);
    }
  });
});

describe('SOH-8 / D12: the band sits on the precision interval, never on a point compared with literals', () => {
  it('replace / threshold / watch / good / unknown', () => {
    // RE-PINNED (E8): the D3 ratio intervals restated on the linear scale, x -> 2 - 1/x (the lines are
    // 46.2 % and 75 %, the images of 0.65 and 0.80); every verdict is the one the ratio interval had.
    const L = (x: number) => 2 - 1 / x;
    expect(bandFromInterval(L(0.50), L(0.64), 10)).toBe('replace');
    expect(bandFromInterval(L(0.63), L(0.66), 10)).toBe('threshold');
    expect(bandFromInterval(L(0.66), L(0.79), 10)).toBe('watch');
    expect(bandFromInterval(L(0.78), L(0.82), 10)).toBe('watch');
    expect(bandFromInterval(L(0.80), L(1.00), 10)).toBe('good');
    expect(bandFromInterval(L(0.80), L(1.00), 2)).toBe('unknown');
    expect(bandFromInterval(null, null, 10)).toBe('unknown');
    // The point band for one number (the theme): no interval, no threshold state.
    expect([sohBand(SOH_REPLACE_BELOW - 1e-4), sohBand(SOH_REPLACE_BELOW), sohBand(SOH_WATCH_BELOW - 1e-4), sohBand(SOH_WATCH_BELOW)])
      .toEqual(['replace', 'watch', 'watch', 'good']);
  });

  it('the rank interval\'s coverage for n = 3..10 is pinned (distribution-free, bands.medianInterval)', () => {
    const cov = [3, 4, 5, 6, 7, 8, 9, 10].map((n) => +sohSubset(cranksAt(1.0, 25, RATED, n), expectedNewResistance(RATED, CHEM), 'all').coverage!.toFixed(4));
    expect(cov).toEqual([0.75, 0.875, 0.9375, 0.9688, 0.9844, 0.9922, 0.9609, 0.9785]);
  });

  it('the newest 10 eligible only; the interval brackets the point; precision capped at 1', () => {
    const cs = cranksAt(1.0, 25, RATED, 14);
    const s = computeSoh({ cranks: [...cs].reverse(), ratedCca: RATED, chemistry: CHEM });
    expect(s.subsets.all.n).toBe(10);
    expect(s.precisionLo!).toBeLessThanOrEqual(s.soh);
    expect(s.precisionHi!).toBeGreaterThanOrEqual(s.soh);
    expect(s.precisionHi!).toBeLessThanOrEqual(1);
    expect(s.q?.quantity).toBe('health_pct');
  });

  it('headlineWindow keeps (atS - 45 d, atS], newest first', () => {
    const now = 1_790_000_000;
    const mk = (seq: number, ageS: number) => ({ seq, epochS: now - ageS });
    const w = headlineWindow([mk(1, 45 * 86400), mk(2, 45 * 86400 - 1), mk(3, 0), mk(4, -1), mk(5, 3600)], now);
    expect(HEADLINE_WINDOW_DAYS).toBe(45);
    expect(w.map((c) => c.seq)).toEqual([3, 5, 2]);
  });
});

describe('SOH-7 / C2 / C17: which starts the headline is over', () => {
  const ref = expectedNewResistance(RATED, CHEM);
  const mark = (cs: CrankEvent[], restClass: GradedCrank['restClass'], rev: number | null = 3): GradedCrank[] =>
    cs.map((c) => ({ ...c, restClass, captureRev: rev }));
  const series = (mult: number, n: number, restClass: GradedCrank['restClass'], rev: number | null = 3, seq0 = 0) =>
    mark(cranksAt(mult, 25, RATED, n), restClass, rev).map((c, i) => ({ ...c, seq: seq0 + i + 1, epochS: 1_790_000_000 + (seq0 + i) * 3600 })).reverse();

  it('classified cranks: the rested starts only, never the restarts', () => {
    const cs = [...series(1.0, 4, 'rested'), ...series(2.0, 6, 'restart', 3, 10)];
    const s = computeSoh({ cranks: cs.sort((a, b) => b.epochS! - a.epochS!), ratedCca: RATED, chemistry: CHEM });
    expect([s.headlineSet, s.subsets.rested.n, s.subsets.restarts.n, s.band]).toEqual(['rested', 4, 6, 'good']);
    expect(s.subsets.restarts.band).toBe('replace');
  });

  // RE-PINNED by B5.3 review round 2 (wording only; no figure or band moves): the all-grade caption is
  // ALL_GRADE_CAPTION, true when 1-2 rested starts are in the set (next test); it was RESTARTS_CAPTION.
  it('C2: no 3 rested starts, restarts at or under the replace line -> banded with the all-grade caption; watch or good -> unknown', () => {
    const worn = computeSoh({ cranks: series(2.0, 6, 'restart'), ratedCca: RATED, chemistry: CHEM });
    expect([worn.headlineSet, worn.band, worn.caption]).toEqual(['all-grade', 'replace', 'from measurement-grade starts, including starts not known to follow 8 h of rest']);
    const watch = computeSoh({ cranks: series(1.4, 6, 'restart'), ratedCca: RATED, chemistry: CHEM });
    expect([watch.headlineSet, watch.band, Number.isNaN(watch.soh)]).toEqual([null, 'unknown', true]);
    expect(watch.subsets.all.band).toBe('watch');
    const good = computeSoh({ cranks: series(1.0, 6, 'restart'), ratedCca: RATED, chemistry: CHEM });
    expect(good.band).toBe('unknown');
  });

  it('B5.3 review round 2: 2 rested starts beside worn restarts - the all-grade caption never claims no rested start is in the set', () => {
    // The 733a shape at #24-26: 2 rested starts (#21, #23) inside a 6-8 start all-grade headline.
    const cs = [...series(2.0, 6, 'restart'), ...series(2.0, 2, 'rested', 3, 10)].sort((a, b) => b.epochS! - a.epochS!);
    const s = computeSoh({ cranks: cs, ratedCca: RATED, chemistry: CHEM });
    expect([s.headlineSet, s.band, s.subsets.rested.n, s.subsets.all.n]).toEqual(['all-grade', 'replace', 2, 8]);
    const restedSeqs = cs.filter((c) => c.restClass === 'rested').map((c) => c.seq);
    expect(restedSeqs.every((q) => s.subsets.all.seqs.includes(q))).toBe(true);
    expect(s.caption).toBe(ALL_GRADE_CAPTION);
    expect(s.caption).not.toBe(RESTARTS_CAPTION);
    expect(s.caption).not.toMatch(/^from starts not known/);
    expect(s.caption).toMatch(/including starts not known to follow 8 h of rest/);
    const used = s.factors.find((f) => f.label === 'Starts used')!.value;
    expect(used).toBe('No 3 starts after 8 h of rest; 8 of 10 measurement-grade starts, including starts not known to follow 8 h of rest');
    expect(used).not.toContain(RESTARTS_CAPTION);
    // The provisional 'restarts' source still filters rested starts out, so its caption stays RESTARTS_CAPTION.
    const p = provisionalSoh({ cranks: series(1.3, 4, 'restart'), ratedCca: RATED, chemistry: CHEM }, computeSoh({ cranks: series(1.3, 4, 'restart'), ratedCca: RATED, chemistry: CHEM }))!;
    expect([p.source, p.reason]).toEqual(['restarts', RESTARTS_CAPTION]);
  });

  it('C17: the newest segment only; rev 4 never pools with B; an ambiguity window pools only with itself', () => {
    const b = series(2.0, 8, 'rested', 3);
    const c4 = series(1.0, 2, 'rested', 4, 20);
    const s = computeSoh({ cranks: [...c4, ...b], ratedCca: RATED, chemistry: CHEM });
    expect([s.segment, s.subsets.rested.n, s.band]).toEqual(['C', 2, 'unknown']);
    expect([crankSegmentKey({ captureRev: 1 }), crankSegmentKey({ captureRev: 2 }), crankSegmentKey({ captureRev: 3 }), crankSegmentKey({ captureRev: 4 }), crankSegmentKey({ captureRev: 5 }), crankSegmentKey({ captureRev: null }), crankSegmentKey({})])
      .toEqual(['A', 'B', 'B', 'C', 'D', 'null', '*']);
  });

  it('E10: rev 5 never pools with C; a band needs MIN_CRANKS_FOR_A_BAND of its own starts', () => {
    const c = series(2.0, 8, 'rested', 4);
    const two = computeSoh({ cranks: [...series(1.0, 2, 'rested', 5, 20), ...c], ratedCca: RATED, chemistry: CHEM });
    expect([two.segment, two.subsets.rested.n, two.band]).toEqual(['D', 2, 'unknown']);
    const three = computeSoh({ cranks: [...series(1.0, 3, 'rested', 5, 20), ...c], ratedCca: RATED, chemistry: CHEM });
    expect([three.segment, three.subsets.rested.n]).toEqual(['D', 3]);
    expect(three.band).not.toBe('unknown');
  });

  describe('E10: segment D is capped until the check passes', () => {
    // Inside SOH_BOX at 25 °C, so outside-validated-domain can come only from the segment.
    const inBox = { ratedCca: 640, ratedAh: 50, chemistry: CHEM, deviceId: '441d644f733a' };
    const at = (rev: number, mult = 1.0) => computeSoh({ cranks: mark(cranksAt(mult, 25, 640, 5), 'rested', rev).map((c, i) => ({ ...c, seq: i + 1, epochS: 1_790_000_000 - i * 3600 })), ...inBox });

    it('rev 5 reads Rough at best and says why; the same starts on rev 4 do not', () => {
      const d = at(5);
      expect(d.segment).toBe('D');
      expect(d.q!.caps).toContain('outside-validated-domain');
      expect(['rough', 'withheld']).toContain(d.q!.tier);
      expect(d.subsets.rested.q!.caps).toContain('outside-validated-domain');
      expect(d.factors.map((f) => f.value).join(' ')).toMatch(/firmware 0\.43\.0 changed how starts are captured/);
      const c = at(4);
      expect(c.segment).toBe('C');
      expect(c.q!.caps).not.toContain('outside-validated-domain');
      expect(c.factors.map((f) => f.value).join(' ')).not.toMatch(/firmware 0\.43\.0/);
    });

    it('the cap limits the claim, not the warning: a worn rev 5 battery still raises its alert', () => {
      const worn = at(5, 2.0);
      expect(worn.band).toBe('replace');
      expect(worn.q!.caps).toContain('outside-validated-domain');
      const alerts = (soh: ReturnType<typeof computeSoh>) => evaluateAlerts({
        vehicleName: 'Car', telemetry: null, socState: null, soh, recentCranks: [], installedAt: null, lastSeenAt: null,
      } as AlertContext).map((a) => [a.kind, a.severity]);
      expect(alerts(worn)).toContainEqual(['soh_replace', 'critical']);
      expect(alerts(worn)).toEqual(alerts(at(4, 2.0)));
      for (const mult of [1.0, 1.3, 1.45, 1.6]) expect([mult, alerts(at(5, mult))]).toEqual([mult, alerts(at(4, mult))]);
    });

    it('the first starts after a flash say why too: 2 rested rev 5 starts, no band yet', () => {
      const s = computeSoh({ cranks: mark(cranksAt(1.0, 25, 640, 2), 'rested', 5).map((c, i) => ({ ...c, seq: i + 1, epochS: 1_790_000_000 - i * 3600 })), ...inBox });
      expect(s.band).toBe('unknown');
      expect(s.factors.map((f) => f.value).join(' ')).toMatch(/firmware 0\.43\.0 changed how starts are captured/);
    });
  });

  it('D51 for B4.4: `legacy` is today\'s rule - newest 10 measurement-grade, any rest, any segment, point band', () => {
    const cs = [...series(1.0, 4, 'rested', 3), ...series(2.0, 6, 'restart', 2, 10)].sort((a, b) => b.epochS! - a.epochS!);
    const s = computeSoh({ cranks: cs, ratedCca: RATED, chemistry: CHEM });
    expect(s.legacy.n).toBe(10);
    expect(s.legacy.band).toBe(sohBand(s.legacy.soh!));
  });

  it('D16: no rating and no baseline is no grade - "Set the battery\'s CCA rating to grade health"; a baseline grades it', () => {
    const cs = series(1.0, 5, 'rested');
    const none = computeSoh({ cranks: cs, ratedCca: null, chemistry: CHEM });
    expect([none.band, none.basis]).toEqual(['unknown', 'insufficient-data']);
    expect(none.factors.map((f) => f.value).join(' ')).toMatch(/Set the battery's CCA rating to grade health/);
    expect(computeSoh({ cranks: cs, ratedCca: 0, chemistry: CHEM }).band).toBe('unknown');
    expect(computeSoh({ cranks: cs, ratedCca: null, chemistry: CHEM, baselineResistance: ref }).band).toBe('good');
  });

  it('SOH-9 / D17: a non-flooded battery on a rating is captioned "reference not checked" and capped (outside-validated-domain)', () => {
    const s = computeSoh({ cranks: series(1.0, 5, 'rested'), ratedCca: RATED, chemistry: Chemistry.AGM, ratedAh: 50, deviceId: '441d644f733a' });
    expect(s.factors.map((f) => f.value).join(' ')).toMatch(/reference not checked for AGM/);
    expect(s.q!.caps).toContain('outside-validated-domain');
    const nonSae = computeSoh({ cranks: series(1.0, 5, 'rested'), ratedCca: RATED, chemistry: CHEM, ratingStandard: 'EN' });
    expect(nonSae.factors.map((f) => f.value).join(' ')).toMatch(/rated in EN, compared as if SAE CCA/);
  });
});

describe('SOH-12 / C18 / D53: provisional figures from soft sources only', () => {
  const mark = (cs: CrankEvent[], restClass: GradedCrank['restClass']): GradedCrank[] => cs.map((c) => ({ ...c, restClass, captureRev: 3 }));
  it('1-2 rested starts: "N of 3 starts after 8 h of rest needed", no band', () => {
    const input = { cranks: mark(cranksAt(1.0, 25, RATED, 2), 'rested'), ratedCca: RATED, chemistry: CHEM };
    const p = provisionalSoh(input, computeSoh(input))!;
    expect([p.source, p.reason, p.lo]).toEqual(['rested-few', '2 of 3 starts after 8 h of rest needed', null]);
  });
  // B5.3 (closing OPEN_WORK E4 "a 'rested-few' provisional health has no Qualified", tracked to closure by B4.1):
  // it was the one figure shown without a tier. Now: the reference terms, one start's resistance scatter in place
  // of the rank interval it cannot have (medianInterval needs 3), and the cap few-starts (Rough at best).
  it('B5.3: 1-2 rested starts carry a Qualified - never above Rough, wider than the reference terms alone, no rank interval', () => {
    for (const n of [1, 2]) {
      const input = { cranks: mark(cranksAt(0.8, 25, RATED, n), 'rested'), ratedCca: RATED, chemistry: CHEM };
      const p = provisionalSoh(input, computeSoh(input))!;
      expect([p.source, p.lo, p.hi]).toEqual(['rested-few', null, null]);
      expect(p.q).not.toBeNull();
      const q = p.q!;
      expect(q.caps).toContain('few-starts');
      if (n === 1) expect(q.caps).toContain('single-observation');
      expect(['rough', 'withheld']).toContain(q.tier);
      expect(q.terms.some((t) => t.id === 'soh-precision')).toBe(false);
      expect(q.terms.filter((t) => t.id === 'r-repeat' || t.id === 'r25-condition')).toHaveLength(2);
      expect(q.terms.some((t) => t.id === 'derate')).toBe(true);
      if (q.value != null) {
        expect(q.value).toBeCloseTo(p.soh * 100, 9);
        // The scatter widens the band beyond the reference terms alone (never narrower than them).
        const refOnly = q.terms.filter((t) => t.id !== 'r-repeat' && t.id !== 'r25-condition');
        expect(q.value - q.lo!).toBeGreaterThan(combine(refOnly, true).lo - 1e-9);
      }
    }
    // A baseline basis (no derate term) still cannot reach Estimated on 2 starts: the cap holds it.
    const b = { cranks: mark(cranksAt(1.0, 25, RATED, 2), 'rested'), ratedCca: RATED, chemistry: CHEM, baselineResistance: expectedNewResistance(RATED, CHEM) };
    const pb = provisionalSoh(b, computeSoh(b))!;
    expect(pb.source).toBe('rested-few');
    expect(['rough', 'withheld']).toContain(pb.q!.tier);
  });
  it('B5.3 review round 2: the deprecated unclassified rested-few figure carries the restart term; a classified one does not', () => {
    const un = { cranks: cranksAt(1.3, 25, RATED, 2), ratedCca: RATED, chemistry: CHEM };
    const pu = provisionalSoh(un, computeSoh(un))!;
    expect(pu.source).toBe('rested-few');
    expect(pu.q!.terms.map((t) => t.id)).toContain('restart-r-bias');
    const cl = { cranks: mark(cranksAt(1.3, 25, RATED, 2), 'rested'), ratedCca: RATED, chemistry: CHEM };
    const pc = provisionalSoh(cl, computeSoh(cl))!;
    expect(pc.source).toBe('rested-few');
    expect(pc.q!.terms.map((t) => t.id)).not.toContain('restart-r-bias');
  });
  it('B5.3: the restarts caption is true of a start whose rest was not determined (rest class unknown)', () => {
    const input = { cranks: mark(cranksAt(1.3, 25, RATED, 4), 'unknown'), ratedCca: RATED, chemistry: CHEM };
    const p = provisionalSoh(input, computeSoh(input))!;
    expect([p.source, p.reason]).toEqual(['restarts', RESTARTS_CAPTION]);
    expect(RESTARTS_CAPTION).not.toMatch(/after a drive/);
  });
  // RE-PINNED by B5.3: the caption was "from restarts after a drive", false for rest class 'unknown' (above).
  it('restarts only: RESTARTS_CAPTION, with the rank interval from 3 starts', () => {
    const input = { cranks: mark(cranksAt(1.3, 25, RATED, 4), 'restart'), ratedCca: RATED, chemistry: CHEM };
    const p = provisionalSoh(input, computeSoh(input))!;
    expect([p.source, p.reason]).toEqual(['restarts', 'from starts not known to follow 8 h of rest']);
    expect(p.lo).not.toBeNull();
  });
  // B5.5 (OPEN_WORK E4 build-59 item 1, B5.3 review round 3): 1-2 restarts have no rank interval, so - as the
  // rested-few path since B5.3 - one start's resistance scatter stands in for it: crankRTerms(1) x soh x 100
  // under the D3 ratio, x (2 - soh) x 100 on the linear scale (E8; rho = R25/R_ref, unclamped here).
  // Only ever widens; 3 or more keep their rank interval and get no scatter term.
  it('B5.5: a restarts provisional from 1-2 starts carries one start\'s resistance scatter; from 3+ it does not', () => {
    const scatterIds = (q: { terms: { id: string }[] } | null | undefined) => (q?.terms ?? []).filter((t) => t.id === 'r-repeat' || t.id === 'r25-condition');
    for (const n of [1, 2]) {
      const input = { cranks: mark(cranksAt(1.3, 25, RATED, n), 'restart'), ratedCca: RATED, chemistry: CHEM };
      const p = provisionalSoh(input, computeSoh(input))!;
      expect(p.source).toBe('restarts');
      const q = p.q!;
      const sc = scatterIds(q) as { id: string; lo: number; hi: number }[];
      expect(sc).toHaveLength(2);
      const one = crankRTerms(1).terms;
      for (const t of sc) {
        const ref = one.find((x) => x.id === t.id)!;
        expect(t.lo).toBeCloseTo(ref.lo * (2 - p.soh) * 100, 9);
        expect(t.hi).toBeCloseTo(ref.hi * (2 - p.soh) * 100, 9);
      }
      // Widens only: the band with the scatter is at least as wide as the same terms without it, on both sides.
      const without = combine(q.terms.filter((t) => t.id !== 'r-repeat' && t.id !== 'r25-condition'), true);
      const withS = combine(q.terms, true);
      expect(withS.lo).toBeGreaterThan(without.lo);
      expect(withS.hi).toBeGreaterThan(without.hi);
      expect(['rough', 'withheld']).toContain(q.tier);
    }
    const four = { cranks: mark(cranksAt(1.3, 25, RATED, 4), 'restart'), ratedCca: RATED, chemistry: CHEM };
    expect(scatterIds(provisionalSoh(four, computeSoh(four))!.q)).toHaveLength(0);
  });
  // ⚠️ SUPERSEDES the builder's 'below the gate: Rough' on a healthy-reading set (B3.3 review round 2). The
  // provisional range now carries every reference term the banded figure carries (derate on the rated basis,
  // temperature curve), so at health 100 % the derate (-16.7/+19.0), temperature-curve and charge (+25 at
  // 24 %) terms exceed the 30-point Rough bar and the figure is WITHHELD. Both outcomes are no looser than
  // D53's 'Rough'; a worn battery (narrower terms in points) is Rough as D53 states.
  // The one-sided charge term (D53): R reads high by up to (1 + g x), so the truth is R / (1 + g x). Under the
  // D3 ratio that lifted health by soh g x; on the linear scale (E8) by clamp(2 - rho / (1 + g x)) - soh, with
  // rho the set's own R25/R_ref held to [1, 2] (termRho, code review): at a clamp the term keeps the edge width,
  // so 2.5x (0 %) is sized as if at 2x - wider than the truth, never an exact 0 %.
  const chargeHi = (rho: number, pct: number) => {
    const r = Math.max(1, Math.min(2, rho));
    return Math.max(0, sohFromRatio(r / (1 + 0.45 * Math.max(0, 0.8 - pct / 100))) - (2 - r)) * 100;
  };
  const low = (mult: number, n = 3, vRest = 12.05) => cranksAt(mult, 25, RATED, n).map((c) => ({ ...c, vRest, vMin: vRest - (c.vRest - c.vMin) }));
  // RE-PINNED (E8 + code review): withheld, not Rough. 2.5x is 0 % on the linear scale; its terms are sized at the
  // edge (termRho), and the one-sided charge term alone (~40 points up) is past the Rough bar. Tighter, never looser.
  it('below the gate, worn battery: withheld, a one-sided charge term on the HIGH side, the reference terms, no rank interval', () => {
    const input = { cranks: low(2.5), ratedCca: RATED, chemistry: CHEM };
    const p = provisionalSoh(input, computeSoh(input))!;
    expect(p.source).toBe('soft');
    expect([p.lo, p.hi]).toEqual([null, null]);
    expect(p.reason).toMatch(/^measured at about \d+ % charge - not a health measurement; charge and re-test$/);
    expect(p.q!.tier).toBe('withheld');
    expect(p.q!.caps).toEqual(expect.arrayContaining(['rated-basis', 'outside-validated-domain']));
    const ids = p.q!.terms.map((x) => x.id);
    expect(ids).toEqual(expect.arrayContaining(['derate', 'temp-curve', 'soc-r-effect']));
    expect(ids).not.toContain('soh-precision');
    const t = p.q!.terms.find((x) => x.id === 'soc-r-effect')!;
    expect([t.lo > 0, t.hi > 0]).toEqual([false, true]);
  });
  // ⚠️ RE-PINNED (OPEN_WORK.md E8, firmware 0.40.0): withheld -> Rough, still within D53 ('Rough or lower').
  // Under the D3 ratio the charge term (+25) and the derate's high side (+19.0) were unclamped above 100 %;
  // on the linear scale health is clamped at 100 % (est::sohRatioPct clamps too), and a battery already
  // reading R_new can only be as good as new, so both high sides are 0 and the range is [77.6, 100]. The
  // range still contains every truth the charge effect allows; the low side (-20 derate, -2.4 curve) is wider.
  it('below the gate, healthy reading: Rough at best (D53), the high side clamped at 100 %', () => {
    const input = { cranks: low(1.0), ratedCca: RATED, chemistry: CHEM };
    const p = provisionalSoh(input, computeSoh(input))!;
    expect(p.source).toBe('soft');
    expect(['rough', 'withheld']).toContain(p.q!.tier);
    expect(p.q!.tier).toBe('rough');
    expect(p.q!.hi).toBe(100);
    expect(p.q!.value! - p.q!.lo!).toBeGreaterThan(20);
    expect(p.reason).toMatch(/charge and re-test$/);
  });
  // RE-PINNED (E8): 1.1x, not 1.6x - from about 1.15x (health 85 %) a rest-uncertain rated-basis range is now
  // wider than the Rough bar and withheld (no range at all); 1.1x keeps a published range to test the width on.
  it('a rest-uncertain set without a below-gate crank never gives a zero-width range: the reference terms remain', () => {
    const ru = cranksAt(1.1, 25, RATED, 3).map((c) => ({ ...c, flags: c.flags | CFlag.REST_UNCERTAIN }));
    const input = { cranks: ru, ratedCca: RATED, chemistry: CHEM };
    const p = provisionalSoh(input, computeSoh(input))!;
    expect([p.source, p.reason]).toEqual(['soft', 'the battery had not rested before these starts - not a health measurement']);
    expect(p.q!.terms.find((x) => x.id === 'soc-r-effect')).toBeUndefined();
    expect(p.q!.hi! - p.q!.lo!).toBeGreaterThan(0);
    expect(p.q!.terms.map((x) => x.id)).toEqual(expect.arrayContaining(['derate', 'temp-curve']));
    // On a baseline (no derate term) the temperature curve still gives the range a width.
    const b = provisionalSoh({ ...input, baselineResistance: expectedNewResistance(RATED, CHEM) }, computeSoh({ ...input, baselineResistance: expectedNewResistance(RATED, CHEM) }))!;
    expect(b.q!.hi! - b.q!.lo!).toBeGreaterThan(0);
  });
  it('ONE below-gate crank among rest-uncertain ones still gets the charge term, sized at the LOWEST charge, and the caption says so', () => {
    const base = cranksAt(1.6, 25, RATED, 3).map((c) => ({ ...c, flags: c.flags | CFlag.REST_UNCERTAIN }));
    const mixed = [{ ...base[0], flags: base[0].flags & ~CFlag.REST_UNCERTAIN, vRest: 12.0, vMin: 12.0 - (base[0].vRest - base[0].vMin) }, ...base.slice(1)];
    const input = { cranks: mixed, ratedCca: RATED, chemistry: CHEM };
    const g = measurementRefusal(mixed[0], CHEM);
    expect(g?.reason).toBe('below-soc-gate');
    const pct = (g as { socPct: number }).socPct;
    const p = provisionalSoh(input, computeSoh(input))!;
    expect(p.reason).toBe(`measured at about ${pct} % charge (2 of 3 starts without a full rest) - not a health measurement; charge and re-test`);
    const t = p.q!.terms.find((x) => x.id === 'soc-r-effect')!;
    expect(t.hi).toBeCloseTo(chargeHi(1.6, pct), 9);
    // Two below-gate cranks at different charges: the term uses the lower one.
    const two = [mixed[0], { ...base[1], flags: base[1].flags & ~CFlag.REST_UNCERTAIN, vRest: 12.2, vMin: 12.2 - (base[1].vRest - base[1].vMin) }, base[2]];
    const pcts = two.slice(0, 2).map((c) => (measurementRefusal(c, CHEM) as { socPct: number }).socPct);
    const p2 = provisionalSoh({ ...input, cranks: two }, computeSoh({ ...input, cranks: two }))!;
    expect(p2.q!.terms.find((x) => x.id === 'soc-r-effect')!.hi).toBeCloseTo(chargeHi(1.6, Math.min(...pcts)), 9);
  });
  it('ALL rest-uncertain on a discharged battery: tested against the gate anyway - charge term, charge caption, restart term (B3.3 review round 3)', () => {
    // The reviewer's reproduction: R = 2.5 x R_new, 600 CCA, 25 °C, vRest 12.05 V, every crank REST_UNCERTAIN.
    // refusalCore says 'rest-uncertain' before it reaches the SoC gate, so this set used to get no charge term and
    // the caption 'had not rested', with a range biased low: a flat battery shown as worn (C18 / D53).
    const ru = low(2.5).map((c) => ({ ...c, flags: c.flags | CFlag.REST_UNCERTAIN }));
    const input = { cranks: ru, ratedCca: RATED, chemistry: CHEM };
    expect(ru.map((c) => measurementRefusal(c, CHEM)?.reason)).toEqual(['rest-uncertain', 'rest-uncertain', 'rest-uncertain']);
    const gate = sohSocGate(ru[0], CHEM);
    expect(gate.soc!).toBeLessThan(0.70);
    const pct = Math.round(gate.soc! * 100);
    const p = provisionalSoh(input, computeSoh(input))!;
    expect(p.source).toBe('soft');
    expect(p.reason).toBe(`measured at about ${pct} % charge (3 of 3 starts without a full rest) - not a health measurement; charge and re-test`);
    const ids = p.q!.terms.map((x) => x.id);
    expect(ids).toEqual(expect.arrayContaining(['derate', 'temp-curve', 'soc-r-effect', 'restart-r-bias']));
    const t = p.q!.terms.find((x) => x.id === 'soc-r-effect')!;
    expect(t.hi).toBeCloseTo(chargeHi(2.5, pct), 9);
    // The same battery with every crank rested-but-below-gate gets the same charge term: the rest flag never hides it.
    const pl = provisionalSoh({ ...input, cranks: low(2.5) }, computeSoh({ ...input, cranks: low(2.5) }))!;
    expect(pl.q!.terms.find((x) => x.id === 'soc-r-effect')!.hi).toBeCloseTo(t.hi, 9);
    // E8 + code review: both are withheld at 2.5x (edge-width terms past the Rough bar), so compare their combined
    // terms: the rest-uncertain set's range is never narrower than the rested one's.
    expect([p.q!.tier, pl.q!.tier]).toEqual(['withheld', 'withheld']);
    expect(combine(p.q!.terms, true).hi).toBeGreaterThanOrEqual(combine(pl.q!.terms, true).hi - 1e-9);
    expect(combine(p.q!.terms, true).lo).toBeGreaterThanOrEqual(combine(pl.q!.terms, true).lo - 1e-9);
    // A rest-uncertain crank on a charged battery is still unrested only (the existing caption).
    const charged = cranksAt(1.6, 25, RATED, 3).map((c) => ({ ...c, flags: c.flags | CFlag.REST_UNCERTAIN }));
    expect(provisionalSoh({ ...input, cranks: charged }, computeSoh({ ...input, cranks: charged }))!.reason)
      .toBe('the battery had not rested before these starts - not a health measurement');
  });
  it('a rest-uncertain crank is gated with its rested anchor, as the gate itself is (the same sohSocGate call)', () => {
    // vRest 12.05 V alone is under the gate; a fresh rested anchor at 12.60 V lifts the charge above it, so the
    // set is unrested only - the anchor rule is the gate's, not a looser one.
    const ru = low(2.5).map((c, i) => ({ ...c, flags: c.flags | CFlag.REST_UNCERTAIN, epochS: 1_790_000_000 + i * 3600 }));
    const anchor = { epochS: 1_790_000_000 - 600, volts: 12.60, tempC: 25, restedS: 12 * 3600 };
    const g = sohSocGate(ru[0], CHEM, restedAnchorBefore([anchor], ru[0].epochS));
    const input = { cranks: ru, ratedCca: RATED, chemistry: CHEM, restedOcv: [anchor] };
    expect(g.socAnchor!).toBeGreaterThanOrEqual(0.70);
    expect(g.socCrank!).toBeLessThan(0.70);
    const p = provisionalSoh(input, computeSoh(input))!;
    expect(p.reason).toBe('the battery had not rested before these starts - not a health measurement');
    expect(p.q!.terms.find((x) => x.id === 'soc-r-effect')).toBeUndefined();
    // Without the anchor, the same set is low-charge.
    const bare = provisionalSoh({ ...input, restedOcv: [] }, computeSoh({ ...input, restedOcv: [] }))!;
    expect(bare.reason).toMatch(/^measured at about \d+ % charge \(3 of 3 starts without a full rest\)/);
  });
  it('never from a no-start, no temperature, frozen, too-cold, implausible, rest-too-low, clipped or data-quality-refused crank', () => {
    const base = cranksAt(1.0, 25, RATED, 3).map((c) => ({ ...c, vRest: 12.05, vMin: 12.05 - (c.vRest - c.vMin) }));
    const variants: Partial<GradedCrank>[] = [
      { flags: 0x04 | 0x10 }, { tempC: null }, { tempFrozen: true }, { tempC: -1 }, { preTempMedianC: 50, preTempRows: 8 },
      { vRest: 10.5 }, { flags: 0x04 | 0x01 }, { dqKinds: ['GROUND_TEST'] }, { dqKinds: ['TEMP_INVALID'] },
    ];
    for (const v of variants) {
      const input = { cranks: base.map((c) => ({ ...c, ...v })), ratedCca: RATED, chemistry: CHEM };
      expect([JSON.stringify(v), provisionalSoh(input, computeSoh(input))]).toEqual([JSON.stringify(v), null]);
    }
  });
});

describe('restart bias (B3.3 review round 2): a figure read from restarts carries a one-sided LOW term', () => {
  const ser = (mult: number, n: number, restClass: GradedCrank['restClass'], seq0 = 0): GradedCrank[] =>
    cranksAt(mult, 25, RATED, n).map((c, i) => ({ ...c, restClass, captureRev: 3, seq: seq0 + i + 1, epochS: 1_790_000_000 + (seq0 + i) * 3600 })).reverse();
  const bias = (q: { terms: { id: string; lo: number; hi: number }[] } | null | undefined) => q?.terms.find((t) => t.id === 'restart-r-bias');

  // RE-PINNED (E8): v x (1 - 1/(1 + bias)) under the D3 ratio; on the linear scale the soaked truth is
  // R25 x (1 + bias), so the low side is rho x bias = (2 - v) x 0.0457 points, clamped at 0 %.
  it('the term is (2 - v) x RESTART_R_BIAS points on the low side, nothing on the high side', () => {
    expect(RESTART_R_BIAS).toBe(0.0457);
    const t = restartBiasTerm(0.64);
    expect(t.lo).toBeCloseTo((2 - 0.64) * 0.0457 * 100, 9);
    expect([t.hi, t.kind, t.resolved]).toEqual([0, 'bound', false]);
    // At a clamp the figure's own rho decides: 2.5x reads 0 % and soaking cannot lower it.
    expect(restartBiasTerm(0, 2.5).lo).toBe(0);
  });
  it('the rested headline has none; an all-grade headline (from restarts) and the restarts row do', () => {
    const mixed = [...ser(1.0, 4, 'rested'), ...ser(1.3, 6, 'restart', 10)].sort((a, b) => b.epochS! - a.epochS!);
    const s = computeSoh({ cranks: mixed, ratedCca: RATED, chemistry: CHEM });
    expect(s.headlineSet).toBe('rested');
    expect(bias(s.q)).toBeUndefined();
    expect(bias(s.subsets.rested.q)).toBeUndefined();
    expect(bias(s.subsets.restarts.q)!.lo).toBeCloseTo((2 - s.subsets.restarts.soh!) * 0.0457 * 100, 9);
    expect(bias(s.subsets.all.q)).toBeDefined();
    // RE-PINNED (E8): 1.6x on a commissioning baseline, not 2.0x on the rating. 'all-grade' needs a replace or
    // threshold band, and there a rated-basis range is now withheld (the derate alone spans ~25 points); 2.0x
    // is 0 %, where soaking cannot lower it. 1.6x of its own baseline is 40 %, a published Rough figure.
    const bl = expectedNewResistance(RATED, CHEM);
    const worn = computeSoh({ cranks: ser(1.6, 6, 'restart'), ratedCca: RATED, chemistry: CHEM, baselineResistance: bl });
    expect(worn.headlineSet).toBe('all-grade');
    expect(bias(worn.q)!.lo).toBeGreaterThan(0);
    expect(worn.q!.lo!).toBeLessThan(computeSoh({ cranks: ser(1.6, 6, 'rested'), ratedCca: RATED, chemistry: CHEM, baselineResistance: bl }).q!.lo!);
  });
  it('provisional: restarts carry it (with the reference terms); rest-uncertain soft starts carry it; below-gate rested ones do not', () => {
    const input = { cranks: ser(1.3, 4, 'restart'), ratedCca: RATED, chemistry: CHEM };
    const p = provisionalSoh(input, computeSoh(input))!;
    expect(p.source).toBe('restarts');
    expect(bias(p.q)!.lo).toBeGreaterThan(0);
    expect(p.q!.terms.map((t) => t.id)).toEqual(expect.arrayContaining(['soh-precision', 'derate', 'temp-curve', 'restart-r-bias']));
    const ru = cranksAt(1.6, 25, RATED, 3).map((c) => ({ ...c, flags: c.flags | CFlag.REST_UNCERTAIN }));
    const pr = provisionalSoh({ cranks: ru, ratedCca: RATED, chemistry: CHEM }, computeSoh({ cranks: ru, ratedCca: RATED, chemistry: CHEM }))!;
    expect(bias(pr.q)).toBeDefined();
    const low = cranksAt(2.5, 25, RATED, 3).map((c) => ({ ...c, vRest: 12.05, vMin: 12.05 - (c.vRest - c.vMin) }));
    const pl = provisionalSoh({ cranks: low, ratedCca: RATED, chemistry: CHEM }, computeSoh({ cranks: low, ratedCca: RATED, chemistry: CHEM }))!;
    expect(bias(pl.q)).toBeUndefined();
  });
});

describe('no band from an ambiguity window (segment \'null\'; B3.3 review)', () => {
  const ser = (mult: number, n: number, restClass: GradedCrank['restClass'], rev: number | null, seq0 = 0): GradedCrank[] =>
    cranksAt(mult, 25, RATED, n).map((c, i) => ({ ...c, restClass, captureRev: rev, seq: seq0 + i + 1, epochS: 1_790_000_000 + (seq0 + i) * 3600 })).reverse();

  it('newest usable starts with an unknown capture revision: band unknown, "Firmware change" factor, today\'s rule still in legacy', () => {
    // Worn enough that the old code banded it 'replace' from restarts (733a #18's shape).
    const cs = ser(2.0, 6, 'restart', null);
    const s = computeSoh({ cranks: cs, ratedCca: RATED, chemistry: CHEM });
    expect([s.segment, s.band, s.headlineSet, s.q, Number.isNaN(s.soh)]).toEqual(['null', 'unknown', null, null, true]);
    expect(s.factors.map((f) => f.label)).toContain('Firmware change');
    expect([s.legacy.band, s.legacy.n]).toEqual(['replace', 6]);
    // Rested starts in the window are refused a band the same way.
    const rested = computeSoh({ cranks: ser(1.0, 6, 'rested', null), ratedCca: RATED, chemistry: CHEM });
    expect([rested.segment, rested.band]).toEqual(['null', 'unknown']);
    // The same starts on one known revision band as before.
    expect(computeSoh({ cranks: ser(2.0, 6, 'restart', 2), ratedCca: RATED, chemistry: CHEM }).band).toBe('replace');
  });

  it('provisionalSoh: a figure only, source \'segment-unknown\', no rank interval, rested starts preferred', () => {
    // RE-PINNED (E8): 1.1x, not 2.0x - 2.0x is 0 % and its rated-basis range is now withheld.
    const cs = ser(1.1, 6, 'restart', null);
    const input = { cranks: cs, ratedCca: RATED, chemistry: CHEM };
    const p = provisionalSoh(input, computeSoh(input))!;
    // ⚠️ SUPERSEDES q: null (B3.3 review round 3): the figure now carries the restarts source's Qualified - the
    // reference terms without a rank interval, the restart term (these are restarts), capped outside-validated-domain.
    expect([p.source, p.reason, p.lo, p.hi, p.n]).toEqual(['segment-unknown', 'recorded around a firmware update - capture revision not known', null, null, 6]);
    const ids = p.q!.terms.map((t) => t.id);
    expect(ids).toEqual(expect.arrayContaining(['derate', 'temp-curve', 'restart-r-bias']));
    expect(ids).not.toContain('soh-precision');
    expect(p.q!.caps).toEqual(expect.arrayContaining(['rated-basis', 'outside-validated-domain']));
    // At 1.1 x R_new (health 90 %; E8 - was 2 x R_new, 50 % on the ratio): Rough; the restart term widens the LOW side only.
    // ⚠️ SUPERSEDES (B4.8, D1): health_pct failed B4.8's synthetic coverage bar at RSS (85.9 % of 248 in-box figures < 93 % over 512 LHS batteries; 90.3 % with the rested-start step drawn within one capture revision, 0.8-1.5 %), so it combines fully linearly (qualifier LINEAR_FALLBACK). The failure is conditional on that step (unmeasured above 1.5 % within one revision) together with the board-above-battery gap and the cold-curve variants: see the LINEAR_FALLBACK doc. SYNTHETIC; reversing it is Chris's call (D1). Was [41.3-59.6] (RSS).
    expect(p.q!.tier).toBe('rough');
    expect([+p.q!.value!.toFixed(1), +p.q!.lo!.toFixed(1), +p.q!.hi!.toFixed(1)]).toEqual([90.0, 60.3, 100.0]);
    const noBias = qualify('health_pct', p.q!.value, p.q!.terms.filter((t) => t.id !== 'restart-r-bias'), p.q!.caps);
    expect(p.q!.lo!).toBeLessThan(noBias.lo!);
    expect(p.q!.hi!).toBeCloseTo(noBias.hi!, 9);
    const mixed = [...ser(1.0, 2, 'rested', null, 10), ...cs].sort((a, b) => b.epochS! - a.epochS!);
    const pm = provisionalSoh({ ...input, cranks: mixed }, computeSoh({ ...input, cranks: mixed }))!;
    expect([pm.source, pm.n]).toEqual(['segment-unknown', 2]);
    expect(pm.soh).toBeCloseTo(1, 9);
    // Rested members only: the reference terms and the cap, no restart term.
    expect(pm.q!.terms.map((t) => t.id)).not.toContain('restart-r-bias');
    expect(pm.q!.caps).toContain('outside-validated-domain');
    // A newest crank on a known revision takes the ordinary path, never pooled with the null ones (C17).
    const known = [...ser(2.0, 1, 'rested', 3, 20), ...cs].sort((a, b) => b.epochS! - a.epochS!);
    const pk = provisionalSoh({ ...input, cranks: known }, computeSoh({ ...input, cranks: known }))!;
    expect([pk.source, pk.n]).toEqual(['rested-few', 1]);
  });
});

describe('D51: the alert pass ORs today\'s rule (legacy), so a restarts-only or ambiguity-window car keeps its soh alert', () => {
  const ctx = (soh: ReturnType<typeof computeSoh>): AlertContext => ({
    vehicleName: 'Car', telemetry: null, socState: null, soh, recentCranks: [], installedAt: null, lastSeenAt: null,
  } as AlertContext);
  const ser = (mult: number, n: number, restClass: GradedCrank['restClass'], rev: number | null): GradedCrank[] =>
    cranksAt(mult, 25, RATED, n).map((c, i) => ({ ...c, restClass, captureRev: rev, seq: i + 1, epochS: 1_790_000_000 + i * 3600 })).reverse();
  const kinds = (s: ReturnType<typeof computeSoh>) => evaluateAlerts(ctx(s)).filter((a) => a.kind.startsWith('soh_')).map((a) => a.kind);

  it('restarts only, watch-level: the qualified band is unknown, legacy raises soh_watch (today\'s alert kept)', () => {
    const s = computeSoh({ cranks: ser(1.4, 10, 'restart', 3), ratedCca: RATED, chemistry: CHEM, baselineResistance: expectedNewResistance(RATED, CHEM) });
    expect([s.band, s.legacy.band]).toEqual(['unknown', 'watch']);
    expect(kinds(s)).toEqual(['soh_watch']);
  });
  it('an ambiguity-window set at the replace line: no band, legacy raises soh_replace', () => {
    const s = computeSoh({ cranks: ser(2.0, 10, 'restart', null), ratedCca: RATED, chemistry: CHEM, baselineResistance: expectedNewResistance(RATED, CHEM) });
    expect([s.band, s.legacy.band]).toEqual(['unknown', 'replace']);
    expect(kinds(s)).toEqual(['soh_replace']);
  });
  it('legacy under its own gates: under 3 starts, low confidence or a non-finite figure raise nothing', () => {
    const s = computeSoh({ cranks: ser(2.0, 10, 'restart', null), ratedCca: RATED, chemistry: CHEM, baselineResistance: expectedNewResistance(RATED, CHEM) });
    expect(kinds({ ...s, legacy: { ...s.legacy, band: 'unknown' } })).toEqual([]);
    expect(kinds({ ...s, legacy: { ...s.legacy, confidence: 0.39 } })).toEqual([]);
    expect(kinds({ ...s, legacy: { ...s.legacy, soh: Number.NaN } })).toEqual([]);
    expect(kinds({ ...s, legacy: { soh: null, band: 'unknown', confidence: 0, n: 0 } })).toEqual([]);
  });
  it('unrated with no baseline: no grade and no legacy figure (D16), so no soh alert - the D16/D51 question is Chris\'s', () => {
    const s = computeSoh({ cranks: ser(2.0, 10, 'restart', 3), ratedCca: null, chemistry: CHEM });
    expect([s.band, s.legacy.soh]).toEqual(['unknown', null]);
    expect(kinds(s)).toEqual([]);
  });
  it('legacy reads the newest 30 records of ANY age (legacyCranks), as today\'s rule did: cranks reaching the phone over 45 days late still alert (B3.3 review round 3)', () => {
    const old = ser(2.0, 40, 'restart', 3);                              // all far outside any 45-day window
    const now = old[0].epochS! + 90 * 86400;
    const base = { ratedCca: RATED, chemistry: CHEM, baselineResistance: expectedNewResistance(RATED, CHEM), now };
    const windowed = headlineWindow(old, now);
    expect(windowed).toEqual([]);
    const without = computeSoh({ ...base, cranks: windowed });
    expect([without.band, without.legacy.band]).toEqual(['unknown', 'unknown']);
    expect(kinds(without)).toEqual([]);
    const s = computeSoh({ ...base, cranks: windowed, legacyCranks: old });
    expect([s.band, s.legacy.band, s.legacy.n]).toEqual(['unknown', 'replace', 10]);
    expect(kinds(s)).toEqual(['soh_replace']);
    // Only the newest 30 records are read, and today's gate still applies to them: refused records add nothing.
    const refused = old.map((c, i) => (i < 30 ? { ...c, tempFrozen: true } : c));
    expect(computeSoh({ ...base, cranks: windowed, legacyCranks: refused }).legacy.n).toBe(0);
    // Absent, legacy reads `cranks` as before.
    const inWin = computeSoh({ ...base, cranks: ser(2.0, 10, 'restart', 3), now: undefined });
    expect(inWin.legacy.band).toBe('replace');
  });
  it('fleetHealth hands over the newest 30 marked records of the battery as legacyCranks', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('fs') as typeof import('fs');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require('path') as typeof import('path');
    const src = fs.readFileSync(path.join(__dirname, '../src/state/fleetHealth.ts'), 'utf8');
    expect(src).toMatch(/legacyCranks: marked\.slice\(0, HEADLINE_CRANK_WINDOW\)/);
    expect(HEADLINE_CRANK_WINDOW).toBe(30);
  });
});

describe('C2 (B3.3\'s part): an unknown health never clears an open soh alert, and threshold raises soh_replace (D12)', () => {
  const ctx = (soh: ReturnType<typeof computeSoh>): AlertContext => ({
    vehicleName: 'Car', telemetry: null, socState: null, soh, recentCranks: [], installedAt: null, lastSeenAt: null,
  } as AlertContext);
  it('60 days with no admitted crank (only frozen ones): computeSoh is unknown with NaN, and shouldClear holds the alert open', () => {
    const frozen = cranksAt(1.0, 25, RATED, 10).map((c) => ({ ...c, tempFrozen: true }));
    const s = computeSoh({ cranks: frozen, ratedCca: RATED, chemistry: CHEM });
    expect(s.band).toBe('unknown');
    expect(shouldClear('soh_replace', ctx(s))).toBe(false);
    expect(shouldClear('soh_watch', ctx(s))).toBe(false);
    expect(shouldClear('soh_replace', ctx(computeSoh({ cranks: [], ratedCca: RATED, chemistry: CHEM })))).toBe(false);
  });
  it('a threshold band raises soh_replace even when the point sits just above 65 % (D12)', () => {
    const s = { ...computeSoh({ cranks: cranksAt(1 / 0.656, 25, RATED, 10), ratedCca: RATED, chemistry: CHEM, baselineResistance: expectedNewResistance(RATED, CHEM) }) };
    const t = { ...s, band: 'threshold' as const, soh: 0.656, confidence: 0.9 };
    expect(evaluateAlerts(ctx(t)).map((a) => [a.kind, a.severity])).toEqual([['soh_replace', 'critical']]);
  });
});

describe('SOH-6: the cold-curve width below the checked 21 °C (bands.cdrCurveUncertainty, an assumption)', () => {
  it('0 at 21 °C and warmer; the formula\'s own values at 10 and 0.1 °C (the plan\'s 0.0428 / 0.0806 were rounded off the formula, B1.5)', () => {
    expect(cdrCurveUncertainty(21)).toBe(0);
    expect(cdrCurveUncertainty(45)).toBe(0);
    // OPEN_WORK E45: factor 1.0 (was 0.5; 0.0426 / 0.0810), a tightening sized to E44's 7-8 % at #40 (10.9 °C).
    expect(cdrCurveUncertainty(10)).toBeCloseTo(1.0 * (cdrTempFactor(10) / cdrTempFactor(21) - 1), 12);
    expect(cdrCurveUncertainty(10)).toBeCloseTo(0.0853, 4);
    expect(cdrCurveUncertainty(0.1)).toBeCloseTo(0.1620, 4);
    expect(cdrCurveUncertainty(NaN)).toBe(Infinity);
  });
});
