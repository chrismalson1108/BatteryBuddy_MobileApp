/**
 * The CDR's admission gate for a resistance health measurement, and the trap
 * that hid inside adding it.
 *
 * Luke, 2026-09-27: "The resistance health should only be done when above 70%
 * soc" and "the dipped below isn't relevant when the battery is already
 * discharged a good amount". Both are the same physical point: a half-flat
 * lead-acid battery genuinely has a higher internal resistance, and scoring
 * that as degradation produces a confident, entirely wrong verdict.
 */
import {
  isMeasurementGrade, measurementRefusal, MIN_SOC_FOR_SOH, computeSoh, internalResistance,
  resistanceAt25C_Cdr, ccaFromResistance, baselineFromCranks, restedVoltsBefore, restedAnchorBefore,
} from '../src/domain/estimation';
import { Chemistry, CFlag } from '../src/device/contract';

const crank = (vRest: number, extra: Partial<any> = {}) => ({
  seq: 1, uptimeMs: 0, epochS: 1_790_000_000, vRest,
  vMin: vRest - 5.4, iPeak: -570, durationMs: 1600, rInt: 0.0095,
  ccaEst: 509, tempC: 25, sampleCount: 6290, flags: 0, bucketMs: 0.256,
  vMax: null, iMax: null, iAtVmin: null, tVminMs: null, ...extra,
} as any);

describe('the 70% SOC gate', () => {
  it('is the CDR figure', () => {
    expect(MIN_SOC_FOR_SOH).toBeCloseTo(0.70, 5);
  });

  it('REFUSES the real Millennium Falcon cranks - both were about 45% charged', () => {
    // ⚠️ THE CASE THAT PROMPTED THIS. seq 9 (2026-09-27) rested at 12.026 V and
    // seq 4 (2026-09-25) at 12.071 V. On the BCI flooded curve 70% is 12.408 V
    // (12.36 V on the table this was written against), so both sit near
    // 20-27%. They measured R0 ~9.5 mOhm against an expected-new ~3.5 mOhm and
    // were being scored as a battery at end of life. They are not a health
    // measurement at all.
    expect(isMeasurementGrade(crank(12.026), Chemistry.Flooded)).toBe(false);
    expect(isMeasurementGrade(crank(12.071), Chemistry.Flooded)).toBe(false);
  });

  it('admits a properly charged battery', () => {
    expect(isMeasurementGrade(crank(12.6), Chemistry.Flooded)).toBe(true);
    expect(isMeasurementGrade(crank(12.45), Chemistry.Flooded)).toBe(true);
  });

  it('still refuses what it refused before', () => {
    expect(isMeasurementGrade(crank(12.6, { flags: CFlag.NO_START }), Chemistry.Flooded)).toBe(false);
    expect(isMeasurementGrade(crank(12.6, { flags: CFlag.REST_UNCERTAIN }), Chemistry.Flooded)).toBe(false);
    expect(isMeasurementGrade(crank(10.5), Chemistry.Flooded)).toBe(false);
  });

  it('reads a discharged battery as UNKNOWN rather than as worn out', () => {
    // The honest outcome: not a pessimistic number, no number.
    const r = computeSoh({
      cranks: [crank(12.026), crank(12.071), crank(12.05)],
      ratedCca: 640, chemistry: Chemistry.Flooded,
    });
    expect(r.band).toBe('unknown');
  });
});

describe('Array.filter passes the index, which this signature survives', () => {
  it('is not broken by a point-free filter', () => {
    // ⚠️ THE BUG THIS CAUGHT. `cranks.filter(isMeasurementGrade)` hands
    // (element, index, array), so a `chem = Chemistry.Flooded` default
    // parameter is overridden by 0, 1, 2, 3... and OCV_TABLE[4] is undefined,
    // which throws inside socFromOcv on the fifth crank. Flooded is 0, so the
    // first element always looked fine and the crash arrived later.
    const five = [crank(12.6), crank(12.6), crank(12.6), crank(12.6), crank(12.6)];
    // ⚠️ CAST, NOT A SIGNATURE CHANGE (R3, 2026-10-06 added a third parameter,
    // lastRestedV). Array.filter now additionally hands the whole ARRAY as
    // that third argument; Number.isFinite(array) is false, so the gate falls
    // back to vRest exactly as before and the cast only defeats the compiler,
    // not the runtime hazard this test exists to prove is harmless.
    const pointFree = isMeasurementGrade as any;
    expect(() => five.filter(pointFree)).not.toThrow();
    // RE-PINNED 2026-10-01 (APP-03/APP-CHEM): this expected 5, because index 4
    // was silently graded on the FLOODED curve. 4 is not a chemistry, and a
    // crank cannot be graded against no curve, so index 4 is now REFUSED; and
    // indices 1-3 were being graded on AGM/EFB/Gel, which is the bug itself.
    // The point-free form no longer exists in src/ - computeSoh and
    // baselineFromCranks pass the real chemistry (asserted below).
    expect(five.filter(pointFree)).toHaveLength(4);
  });

  it('[source-text] computeSoh and baselineFromCranks no longer call the filter point-free', () => {
    const fs = require('fs');
    // B0.2 SEAMS: estimation.ts is a barrel; computeSoh and baselineFromCranks
    // now live in sohEstimation.ts, so read the barrel and both halves.
    const src = ['estimation', 'socEstimation', 'sohEstimation']
      .map((m) => fs.readFileSync(require.resolve(`../src/domain/${m}.ts`), 'utf8')).join('\n');
    expect(src).not.toMatch(/\.filter\(isMeasurementGrade\)/);
  });

  it('the live seq 9 crank, five times over, all survive on the real chemistry', () => {
    // ⚠️ W2-137 VERIFIER: computeSoh called cranks.filter(isMeasurementGrade),
    // so Array.filter passed the INDEX as the chemistry. 12.43 V at 36.1 C is
    // 70.9 % on the flooded BCI curve and passes; on the Gel table (index 3)
    // it is 59 % and was rejected. cranksUsable read 4 of 5 before this fix.
    const five = Array.from({ length: 5 }, (_, i) => ({ ...crank(12.43, { tempC: 36.1 }), seq: i + 1 }));
    expect(computeSoh({ cranks: five, ratedCca: 625, chemistry: Chemistry.Flooded }).cranksUsable).toBe(5);
    // And the same five on an AGM battery are all refused: 12.43 V is 59 % AGM.
    expect(computeSoh({ cranks: five, ratedCca: 625, chemistry: Chemistry.AGM }).cranksUsable).toBe(0);
  });

  it('baselineFromCranks grades against the chemistry it is given', () => {
    // SOH-9 (B3.3): a baseline reads rested starts of one known capture segment, so they are marked so.
    const five = Array.from({ length: 5 }, (_, i) => ({ ...crank(12.43, { tempC: 36.1 }), seq: i + 1, iAtVmin: -570, restClass: 'rested', captureRev: 3 }));
    expect(baselineFromCranks(five, Chemistry.Flooded)).not.toBeNull();
    expect(baselineFromCranks(five, Chemistry.AGM)).toBeNull();
  });

  it('still honours a chemistry that is passed deliberately', () => {
    // AGM reads 70% at a higher voltage than flooded, so a reading that passes
    // on one curve can fail on the other. If the argument were ignored these
    // would be equal.
    // RE-PINNED 2026-10-01 (D1): the admitted case was 12.40 V, which is
    // 69.0 % on the BCI table and now REFUSED - the gate tightened from
    // 12.36 V to 12.408 V. 12.42 V (71.4 % flooded, 59.0 % AGM) is the
    // admitted case; 12.40 V stays below as the refused boundary.
    expect(isMeasurementGrade(crank(12.42), Chemistry.Flooded)).toBe(true);
    expect(isMeasurementGrade(crank(12.42), Chemistry.AGM)).toBe(false);
    expect(isMeasurementGrade(crank(12.40), Chemistry.Flooded)).toBe(false);
  });
});


describe('R3: the gate reads the last TRUE rest, not a loaded vRest (field data 2026-10-06)', () => {
  // #35, 2026-10-05 11:27: vRest 12.407 V -> 69.5% flooded, refused "under
  // 70%". The board's own settled reading that morning was 12.5875 V at
  // 07:09, and the log read 12.546 V just before the crank - both comfortably
  // above 70%. vRest is read with the key on (2-4 A), 140-200 mV low.
  const morningCrank = crank(12.407, { epochS: 1_790_000_000 });

  it('restedVoltsBefore picks the newest anchor strictly before the crank, ignoring later ones', () => {
    const anchors = [
      { epochS: 1_790_000_000 - 4 * 3600, volts: 12.5875 },   // 07:09, before
      { epochS: 1_790_000_000 - 1000, volts: 12.546 },        // just before, newer
      { epochS: 1_790_000_000 + 60, volts: 12.0 },            // AFTER the crank - must not be used
    ];
    expect(restedVoltsBefore(anchors, 1_790_000_000)).toBe(12.546);
    expect(restedVoltsBefore([], 1_790_000_000)).toBeNull();
    expect(restedVoltsBefore(anchors, null)).toBeNull();
  });

  it('refused on vRest alone (the bug)', () => {
    expect(isMeasurementGrade(morningCrank, Chemistry.Flooded)).toBe(false);
    const r = measurementRefusal(morningCrank, Chemistry.Flooded);
    expect(r).toEqual({ reason: 'below-soc-gate', socPct: 70 });
  });

  // ⚠️ RE-PINNED (B3.3, SOH-5 / C3 / C4): the gate converts the anchor at its
  // OWN temperature and the crank's, less the settling bound at its rest
  // clock - so the anchor must carry both. The real log reading before #35
  // was 12.546 V after 14.9 h parked at about 27 °C (B3.3 probe on the 733a
  // fixture; settling bound 0 past 12 h). A bare volts value (the deprecated
  // restedVoltsBefore) has no temperature and lifts nothing: the strict
  // direction, pinned below.
  const real35 = { epochS: 1_790_000_000 - 1000, volts: 12.546, tempC: 27.2, restedS: 53645 };

  it('admitted once the last true rest is known (the fix)', () => {
    const lastRested = restedAnchorBefore([real35], morningCrank.epochS);
    expect(isMeasurementGrade(morningCrank, Chemistry.Flooded, lastRested)).toBe(true);
    expect(measurementRefusal(morningCrank, Chemistry.Flooded, lastRested)).toBeNull();
    // The bare volts value of the same reading (C4 wrapper) is never converted.
    expect(measurementRefusal(morningCrank, Chemistry.Flooded, restedVoltsBefore([real35], morningCrank.epochS))?.reason).toBe('below-soc-gate');
    // Without its temperature, or 4 h into its rest (bound 212 mV), it does not lift the crank either.
    expect(isMeasurementGrade(morningCrank, Chemistry.Flooded, restedAnchorBefore([{ ...real35, tempC: null }], morningCrank.epochS))).toBe(false);
    expect(isMeasurementGrade(morningCrank, Chemistry.Flooded, restedAnchorBefore([{ ...real35, restedS: 4 * 3600 }], morningCrank.epochS))).toBe(false);
  });

  it('a STALE anchor lower than vRest is never preferred - never guesses worse than the crank itself says', () => {
    const staleLow = restedVoltsBefore([{ epochS: morningCrank.epochS - 86400, volts: 12.0 }], morningCrank.epochS);
    expect(isMeasurementGrade(morningCrank, Chemistry.Flooded, staleLow)).toBe(false);
  });

  it('computeSoh and baselineFromCranks admit it when given the same anchors', () => {
    const anchors = [real35];
    const five = Array.from({ length: 5 }, (_, i) => ({ ...morningCrank, seq: i + 1, restClass: 'rested', captureRev: 3 }));
    expect(computeSoh({ cranks: five, ratedCca: 625, chemistry: Chemistry.Flooded }).cranksUsable).toBe(0);
    expect(computeSoh({ cranks: five, ratedCca: 625, chemistry: Chemistry.Flooded, restedOcv: anchors }).cranksUsable).toBe(5);
    expect(baselineFromCranks(five, Chemistry.Flooded)).toBeNull();
    expect(baselineFromCranks(five, Chemistry.Flooded, 3, 5, anchors)).not.toBeNull();
  });
});

describe('THE GATE WITHHOLDS A VERDICT, NOT THE DATA', () => {
  // Chris, 2026-09-27: "if the state of charge is below 70%, is it still
  // reporting everything as it normally would so we could still look at all
  // the data?" It must, or the gate has quietly become a data filter - and the
  // whole test campaign depends on being able to look at what was measured on
  // a battery that is not fully charged.
  const flat = crank(12.026);   // ~45% charge, the real 2026-09-27 crank

  it('refuses it for health', () => {
    expect(isMeasurementGrade(flat, Chemistry.Flooded)).toBe(false);
  });

  it('but the resistance is still computable from it', () => {
    const r = internalResistance(flat);
    expect(r).not.toBeNull();
    expect(r!).toBeGreaterThan(0);
  });

  it('and so is its temperature-normalised value and implied CCA', () => {
    const r = internalResistance(flat)!;
    const r25 = resistanceAt25C_Cdr(r, flat.tempC ?? 25);
    expect(Number.isFinite(r25)).toBe(true);
    expect(ccaFromResistance(r25, 25, Chemistry.Flooded)).toBeGreaterThan(0);
  });

  it('the verdict is absent rather than pessimistic', () => {
    // ⚠️ NOT "replace". A part-discharged battery reads a high resistance for
    // physical reasons, and reporting that as wear is the wrong number that
    // looks right. Unknown is the honest output.
    const r = computeSoh({
      cranks: [flat, crank(12.071), crank(12.05)],
      ratedCca: 640, chemistry: Chemistry.Flooded,
    });
    expect(r.band).toBe('unknown');
    expect(r.band).not.toBe('replace');
  });
});


describe('R3 audit: an anchor must actually be rested and recent', () => {
  const at = 1_790_000_000;
  it('rejects a stale HIGH anchor instead of admitting a discharged crank', () => {
    const old = [{ epochS: at - 12 * 3600 - 1, volts: 12.8 }];
    expect(restedVoltsBefore(old, at)).toBeNull();
    expect(computeSoh({ cranks: [crank(12.1, { epochS: at })], ratedCca: 625,
      chemistry: Chemistry.Flooded, restedOcv: old }).cranksUsable).toBe(0);
    expect(restedVoltsBefore([{ ...old[0], epochS: at - 12 * 3600 }], at)).toBe(12.8);
  });
  it('does not promote 30/65-minute rows, invalid rows, or a previous battery', () => {
    const { qualifiedRestedAnchors } = require('../src/domain/estimation');
    const row = (epoch_s: number, rested_s: number, volts = 12.6) => ({ epoch_s, rested_s, volts });
    expect(qualifiedRestedAnchors([
      row(at - 100, 1800), row(at - 200, 3900), row(at - 300, 14400),
      row(at - 400, 43200), row(at - 500, 14400), row(at - 250, 14400, NaN),
      row(NaN, 14400),
    ], at - 400)).toEqual([{ epochS: at - 300, volts: 12.6, restedS: 14400 }, { epochS: at - 400, volts: 12.6, restedS: 43200 }]);
  });
});
