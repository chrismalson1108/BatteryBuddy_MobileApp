/**
 * LOADED STARTS (OPEN_WORK E34, approved by Chris 2026-11-11: "go ahead and make the fix").
 *
 * A REST_UNCERTAIN start whose only flaw is a steady load before the starter has its resistance shown and graded,
 * from the board's own dI-from-pre-load measurement; every other REST_UNCERTAIN start stays refused as before.
 * IN-SAMPLE PINS on real records (crank_events, read with bb-read 2026-11-11):
 *  - 1c8f5733ce4a "Silverback Corolla" #1 and #2 (firmware 0.46.0, flags 0x444e): the loaded starts;
 *  - 441d644f733a #2 (09-28 18:42, 6 s after #1): the re-crank that stays refused;
 *  - 441d644f733a #94 (10-20, 108 s after #93, 11 A already flowing): a loaded RE-CRANK, still refused.
 * Everything else here (anchors, the 60 s uptime, the flag variants, the three-start headline) is synthetic.
 */
import { CFlag, Chemistry, type CrankEvent } from '../src/device/contract';
import {
  baselineFromCranks, changeSinceMonitoringBegan, computeSoh, internalResistance, isMeasurementGrade, LOADED_START_MIN_GAP_S, LOADED_START_MIN_PRELOAD_A,
  LOADED_START_MIN_UPTIME_S, loadedStart, loadedStartCheck, measurementRefusal, measurementRefusalHint, preCrankCurrent, provisionalSoh,
  resistanceAt25C_Cdr, TEMP_GATE_REFUSALS, temperatureRefusal, withLoadedCap, withStartGaps, type GradedCrank, type MeasurementRefusal,
  type RestedAnchor,
} from '../src/domain/estimation';
import { crankRRefusal } from '../src/domain/crankRRefusal';
import { crankFormula, crankShown, healthUseText, loadedStartText, r25Temperature, restUncertainText } from '../src/domain/crankShown';
import { CAP_CEILING, qualify, TIER_ORDER } from '../src/domain/qualifier';
import { noHealthFigureLine, REFUSAL_SHORT } from '../src/domain/vehicleView';
import { sohMethods } from '../src/domain/methods';
import { eolMethods } from '../src/domain/methodsSoh';
import { wearTrend } from '../src/domain/wearTrend';


/** 1c8f5733ce4a #1, 2026-11-10 19:03:57 CST, as stored. */
const COROLLA_1: CrankEvent = {
  seq: 1, uptimeMs: 1587377, epochS: 1794359037, vRest: 12.228548, vMin: 9.331, iPeak: -777, durationMs: 1862,
  rInt: 0.003834, ccaEst: 1311, tempC: 34.25, sampleCount: 7270, flags: 0x444e, bucketMs: 0.512, prePoints: 488,
  vMax: 12.339989, iMax: 30.428843, iAtVmin: -773.799988, tVminMs: -6, tIpeakMs: -7, tRecoverMs: 1363, tCatchMs: 1363,
};
/** 1c8f5733ce4a #2, 2026-11-10 19:36:18 CST, as stored. */
const COROLLA_2: CrankEvent = {
  seq: 2, uptimeMs: 3528794, epochS: 1794360978, vRest: 12.529508, vMin: 9.426, iPeak: -813, durationMs: 1579,
  rInt: 0.003879, ccaEst: 1373, tempC: 44.31, sampleCount: 6162, flags: 0x444e, bucketMs: 0.256, prePoints: 976,
  vMax: 12.538, iMax: 20.097544, iAtVmin: -810.700012, tVminMs: -5, tIpeakMs: -5, tRecoverMs: 996, tCatchMs: 1015,
};
/** 441d644f733a #1 and #2 (2026-09-28 18:42 CDT, 6 s apart; #2 carries REST_UNCERTAIN, flags 0xe). */
const L733A_1: CrankEvent = {
  seq: 1, uptimeMs: 512558, epochS: 1790642551, vRest: 12.693978, vMin: 8.458, iPeak: -873.799988, durationMs: 1074,
  rInt: 0.004848, ccaEst: 1133, tempC: 46.5, sampleCount: 4188, flags: 6, bucketMs: 0.256, prePoints: 976,
  vMax: 13.001885, iMax: 60.232838, iAtVmin: -873.799988, tVminMs: -4, tIpeakMs: -4, tRecoverMs: 554, tCatchMs: 559,
};
const L733A_2: CrankEvent = {
  seq: 2, uptimeMs: 518270, epochS: 1790642557, vRest: 12.533703, vMin: 8.361, iPeak: -855.599976, durationMs: 1313,
  rInt: 0.004877, ccaEst: 1093, tempC: 46.69, sampleCount: 5121, flags: 14, bucketMs: 0.256, prePoints: 976,
  vMax: 12.433973, iMax: 12.236883, iAtVmin: -855.599976, tVminMs: -3, tIpeakMs: -3, tRecoverMs: 727, tCatchMs: 1006,
};
/** 441d644f733a #93 and #94 (2026-10-20, 108 s apart, both REST_UNCERTAIN, flags 0x4e, firmware 0.31+). */
const L733A_93: CrankEvent = {
  seq: 93, uptimeMs: 164442083, epochS: 1792456646, vRest: 12.608873, vMin: 8.277, iPeak: -839.5, durationMs: 1182,
  rInt: 0.005226, ccaEst: 1034, tempC: 19.63, sampleCount: 4610, flags: 78, bucketMs: 0.256, prePoints: 976,
  vMax: 13.299726, iMax: 56.962975, iAtVmin: -839.5, tVminMs: -3, tIpeakMs: -3, tRecoverMs: 680, tCatchMs: 686,
};
const L733A_94: CrankEvent = {
  seq: 94, uptimeMs: 164550698, epochS: 1792456754, vRest: 12.432396, vMin: 8.21, iPeak: -828.900024, durationMs: 1074,
  rInt: 0.005164, ccaEst: 1013, tempC: 19.63, sampleCount: 4189, flags: 78, bucketMs: 0.256, prePoints: 976,
  vMax: 13.080411, iMax: 53.778797, iAtVmin: -828.900024, tVminMs: -6, tIpeakMs: -6, tRecoverMs: 570, tCatchMs: 642,
};

/** Each board's crank list as DB.listCranks gives it (every crank of the board), and the gaps markCrankContext attaches. */
const corolla = (): GradedCrank[] => withStartGaps([COROLLA_1, COROLLA_2], [COROLLA_1, COROLLA_2]);
const c1 = () => corolla()[0];
const c2 = () => corolla()[1];
const l733a = (cs: CrankEvent[]): GradedCrank[] => withStartGaps(cs, cs);

/** A rested anchor 3 h before `t` (an ocv_readings row rested 8 h, 25 °C). */
const anchorAt = (t: number, volts: number, extra: Partial<RestedAnchor> = {}): RestedAnchor =>
  ({ epochS: t - 3 * 3600, volts, tempC: 25, restedS: 8 * 3600, ...extra });

describe('the rule (sohEstimation.loadedStartCheck)', () => {
  it('names its constants: 120 s since the previous start, 120 s of uptime, more than 5 A already flowing', () => {
    expect([LOADED_START_MIN_GAP_S, LOADED_START_MIN_UPTIME_S, LOADED_START_MIN_PRELOAD_A]).toEqual([120, 120, 5]);
  });

  it('withStartGaps: seconds since the previous crank of the BOARD; none on record is null; undated is undetermined', () => {
    expect(corolla().map((c) => c.prevStartGapS)).toEqual([null, 1941]);
    // Any battery: a crank stamped to another battery is still the previous start.
    const other = { ...COROLLA_1, seq: 7, epochS: COROLLA_2.epochS! - 30, batteryId: 'another' } as CrankEvent;
    expect(withStartGaps([COROLLA_2], [COROLLA_1, other, COROLLA_2])[0].prevStartGapS).toBe(30);
    // The same second under another seq is a previous start 0 s before.
    expect(withStartGaps([COROLLA_2], [COROLLA_2, { seq: 9, epochS: COROLLA_2.epochS }])[0].prevStartGapS).toBe(0);
    // A crank of the board with no time could be the previous one: not determined (absent), so never a loaded start.
    const g = withStartGaps([COROLLA_2], [COROLLA_1, COROLLA_2, { seq: 3, epochS: null }])[0];
    expect(g.prevStartGapS).toBeUndefined();
    expect(loadedStartCheck(g)).toEqual({ loaded: false, why: 'gap-unknown' });
  });

  it('Corolla #1 and #2 are loaded starts: I_pre -18.0 A and -10.6 A from the board\'s own r_int', () => {
    const k1 = loadedStartCheck(c1());
    const k2 = loadedStartCheck(c2());
    expect(k1.loaded && k2.loaded).toBe(true);
    if (!k1.loaded || !k2.loaded) return;
    expect(+k1.preloadA.toFixed(1)).toBe(-18);
    expect(+k2.preloadA.toFixed(1)).toBe(-10.6);
    expect(k1.dIA).toBeCloseTo(755.75, 2);
    expect(k2.dIA).toBeCloseTo(800.08, 2);
    expect(preCrankCurrent(COROLLA_2)).toBeCloseTo(-10.62, 2);
  });

  it('R is the board\'s dI-from-pre-load measurement: 3.834 and 3.879 mOhm, not dV / |i_at_vmin|', () => {
    expect(internalResistance(c1())).toBe(0.003834);
    expect(internalResistance(c2())).toBe(0.003879);
    // Without the gap mark (a caller that had not every crank of the board) it is not a loaded start: dV / |i_at_vmin|.
    expect(internalResistance(COROLLA_2)! * 1000).toBeCloseTo(3.828, 3);
    // R25 on the CDR curve is computed as for any start.
    expect(+(resistanceAt25C_Cdr(internalResistance(c2())!, COROLLA_2.tempC!) * 1000).toFixed(3))
      .toBe(+(resistanceAt25C_Cdr(0.003879, 44.31) * 1000).toFixed(3));
  });

  it('733a #2, the 6 s re-crank, stays refused (rest-uncertain), and so does 733a #94, a loaded re-crank 108 s after #93', () => {
    const [, r2] = l733a([L733A_1, L733A_2]);
    expect(r2.prevStartGapS).toBe(6);
    expect(loadedStartCheck(r2)).toEqual({ loaded: false, why: 're-crank', gapS: 6 });
    expect(measurementRefusal(r2, Chemistry.Flooded, null)?.reason).toBe('rest-uncertain');
    expect(crankRRefusal(r2)).toBe('rest uncertain');
    // #94: 11.2 A was flowing (a load), but the previous start was 108 s before: the 120 s rule refuses it.
    const [, r94] = l733a([L733A_93, L733A_94]);
    expect(+preCrankCurrent(r94)!.toFixed(1)).toBe(-11.2);
    expect(loadedStartCheck(r94)).toEqual({ loaded: false, why: 're-crank', gapS: 108 });
    expect(measurementRefusal(r94, Chemistry.Flooded, null)?.reason).toBe('rest-uncertain');
    // Its own R stays dV / |i_at_vmin| and is not shown.
    expect(crankShown(r94).rOhm).toBeNull();
    expect(crankShown(r94).rWhy).toBe('rest uncertain');
  });

  it('an unknown uptime stays refused, and so does 60 s of uptime (a fresh boot)', () => {
    for (const up of [0, null as unknown as number, NaN]) {
      const c = { ...c2(), uptimeMs: up };
      expect(loadedStartCheck(c)).toEqual({ loaded: false, why: 'uptime-unknown' });
      expect(measurementRefusal(c, Chemistry.AGM, anchorAt(c.epochS!, 12.9))?.reason).toBe('rest-uncertain');
    }
    const boot = { ...c2(), uptimeMs: 60_000 };
    expect(loadedStartCheck(boot)).toEqual({ loaded: false, why: 'fresh-boot', uptimeS: 60 });
    expect(measurementRefusal(boot, Chemistry.AGM, anchorAt(boot.epochS!, 12.9))?.reason).toBe('rest-uncertain');
    expect(crankShown(boot).rOhm).toBeNull();
    // 120 s exactly is still a boot; 121 s is not.
    expect(loadedStart({ ...c2(), uptimeMs: 120_000 })).toBe(false);
    expect(loadedStart({ ...c2(), uptimeMs: 121_000 })).toBe(true);
    // And 120 s after the previous start exactly is still a re-crank.
    expect(loadedStart({ ...c2(), prevStartGapS: 120 })).toBe(false);
    expect(loadedStart({ ...c2(), prevStartGapS: 121 })).toBe(true);
  });

  it('a loaded start that is also partly recorded, a no-start, clipped or pre-sign-fix stays refused', () => {
    const anchor = anchorAt(COROLLA_2.epochS!, 12.9);
    const partial = { ...c2(), flags: (COROLLA_2.flags & 0x0fff) | 0xd000 };      // LOST_LOG2 class 13
    expect(loadedStart(partial)).toBe(false);
    expect(measurementRefusal(partial, Chemistry.AGM, anchor)?.reason).toBe('partly-recorded');
    expect(internalResistance(partial)).toBeNull();
    const noStart = { ...c2(), flags: COROLLA_2.flags | CFlag.NO_START };
    expect(loadedStart(noStart)).toBe(false);
    expect(measurementRefusal(noStart, Chemistry.AGM, anchor)?.reason).toBe('no-start');
    expect(crankRRefusal(noStart)).toBe('no start');
    const clipped = { ...c2(), flags: COROLLA_2.flags | CFlag.CURRENT_CLIPPED };
    expect(loadedStart(clipped)).toBe(false);
    expect(measurementRefusal(clipped, Chemistry.AGM, anchor)?.reason).toBe('rest-uncertain');
    expect(loadedStart({ ...c2(), flags: COROLLA_2.flags | CFlag.PRE_SIGN_FIX })).toBe(false);
  });

  it('a load the r_int does not confirm stays refused: no r_int, a pre-load of 5 A or less, a charging current', () => {
    expect(loadedStartCheck({ ...c2(), rInt: null })).toEqual({ loaded: false, why: 'no-preload' });
    // r_int giving exactly dV / |i_at_vmin| (firmware before 0.31 took no pre-load): I_pre is about 0 A.
    const noPre = { ...c2(), rInt: (COROLLA_2.vRest - COROLLA_2.vMin) / 810.700012 };
    expect(loadedStartCheck(noPre)).toEqual({ loaded: false, why: 'no-preload' });
    // 5 A exactly is the firmware's own limit and not over it.
    const five = { ...c2(), rInt: (COROLLA_2.vRest - COROLLA_2.vMin) / (810.700012 - 5) };
    expect(loadedStart(five)).toBe(false);
    // Current INTO the battery before the starter is not a load (an r_int taken against i_peak gives one).
    const into = { ...c2(), rInt: (COROLLA_2.vRest - COROLLA_2.vMin) / (810.700012 + 10) };
    expect(loadedStart(into)).toBe(false);
    // 733a #2 runs firmware 0.23: no pre-load in its r_int even with a long gap and uptime.
    expect(loadedStartCheck({ ...l733a([L733A_1, L733A_2])[1], prevStartGapS: 3600 })).toEqual({ loaded: false, why: 'no-preload' });
  });
});

describe('the SOC gate reads only a rested anchor, never the loaded v_rest', () => {
  it('with no anchor: refused "loaded-no-anchor", with its own hint and short words - and R still shown', () => {
    for (const c of [c1(), c2()]) {
      const why = measurementRefusal(c, Chemistry.AGM, null);
      expect(why).toEqual({ reason: 'loaded-no-anchor' });
      expect(isMeasurementGrade(c, Chemistry.AGM, null)).toBe(false);
      expect(crankShown(c).rOhm).toBe(c.rInt);
      expect(crankShown(c).loaded).toBe(true);
    }
    expect(measurementRefusalHint({ reason: 'loaded-no-anchor' })).toMatch(/^This start was made with a load already flowing, so its rest voltage was read under load/);
    expect(REFUSAL_SHORT['loaded-no-anchor']).toBe('loaded start with no rested reading for its charge');
  });

  it('an anchor whose temperature is not a measurement is no anchor', () => {
    const a = anchorAt(COROLLA_2.epochS!, 12.9, { tempValid: false });
    expect(measurementRefusal(c2(), Chemistry.AGM, a)?.reason).toBe('loaded-no-anchor');
  });

  it('a full rested anchor admits it; a low one refuses it below the gate on the ANCHOR\'s charge', () => {
    expect(measurementRefusal(c2(), Chemistry.AGM, anchorAt(COROLLA_2.epochS!, 12.95))).toBeNull();
    const low = measurementRefusal(c2(), Chemistry.AGM, anchorAt(COROLLA_2.epochS!, 12.2));
    expect(low?.reason).toBe('below-soc-gate');
    // ⚠️ The crank's own v_rest is never read: the same start, unflagged, with a v_rest of 12.95 V, is admitted on
    // max(own, anchor); the loaded one with the same high v_rest is still refused on the low anchor.
    const highOwn = { ...c2(), vRest: 12.95, rInt: (12.95 - COROLLA_2.vMin) / 800 };
    expect(loadedStart(highOwn)).toBe(true);
    expect(measurementRefusal(highOwn, Chemistry.AGM, anchorAt(COROLLA_2.epochS!, 12.2))?.reason).toBe('below-soc-gate');
    const unflagged = { ...highOwn, flags: highOwn.flags & ~CFlag.REST_UNCERTAIN };
    expect(measurementRefusal(unflagged, Chemistry.AGM, anchorAt(COROLLA_2.epochS!, 12.2))).toBeNull();
  });
});

describe('the tier cap: a health figure that includes a loaded start is Estimated at best', () => {
  it('the cap: ceiling "estimated", and it binds where nothing else does', () => {
    expect(CAP_CEILING['loaded-start']).toBe('estimated');
    const tight = qualify('health_pct', 90, [{ id: 'r-repeat', label: 'x', kind: 'bound', lo: 1, hi: 1, resolved: true }]);
    const capped = qualify('health_pct', 90, [{ id: 'r-repeat', label: 'x', kind: 'bound', lo: 1, hi: 1, resolved: true }], ['loaded-start']);
    expect(tight.tier).toBe('confirmed');
    expect(capped.tier).toBe('estimated');
    expect(capped.reason).toMatch(/load already flowing/);
    expect(withLoadedCap([], [c2()])).toEqual(['loaded-start']);
    expect(withLoadedCap(['rated-basis'], [L733A_1 as GradedCrank, null])).toEqual(['rated-basis']);
  });

  const rank = (t: string) => TIER_ORDER.indexOf(t as never);
  /** Three loaded starts like Corolla #2 a day apart, each rested, each with a full anchor. */
  const three = (): GradedCrank[] => [0, 1, 2].map((d) => ({
    ...COROLLA_2, seq: 10 + d, epochS: COROLLA_2.epochS! + d * 86400, uptimeMs: 3_600_000,
    restClass: 'rested', captureRev: 4, prevStartGapS: 86400,
  } as GradedCrank)).reverse();

  it('the headline (computeSoh) and its subsets carry it', () => {
    const cs = three();
    const restedOcv = cs.map((c) => anchorAt(c.epochS!, 12.95));
    const s = computeSoh({ cranks: cs, ratedCca: 680, chemistry: Chemistry.AGM, baselineResistance: 0.0042, installedAt: null, restedOcv, now: cs[0].epochS! + 600 });
    expect(s.band).not.toBe('unknown');
    expect(s.q?.caps).toContain('loaded-start');
    expect(rank(s.q!.tier)).toBeGreaterThanOrEqual(rank('estimated'));
    expect(s.subsets.rested.q?.caps).toContain('loaded-start');
    // The same starts without REST_UNCERTAIN carry no such cap.
    const clean = cs.map((c) => ({ ...c, flags: c.flags & ~CFlag.REST_UNCERTAIN }));
    const sc = computeSoh({ cranks: clean, ratedCca: 680, chemistry: Chemistry.AGM, baselineResistance: 0.0042, installedAt: null, restedOcv, now: cs[0].epochS! + 600 });
    expect(sc.q?.caps ?? []).not.toContain('loaded-start');
  });

  it('a provisional figure (1-2 rested starts) carries it, and names the starts it read', () => {
    const cs = three().slice(0, 2);
    const restedOcv = cs.map((c) => anchorAt(c.epochS!, 12.95));
    const input = { cranks: cs, ratedCca: 680, chemistry: Chemistry.AGM, baselineResistance: null, installedAt: null, restedOcv, now: cs[0].epochS! + 600 };
    const p = provisionalSoh(input, computeSoh(input));
    expect(p?.source).toBe('rested-few');
    expect(p?.seqs.sort()).toEqual([11, 12]);
    expect(p?.q?.caps).toContain('loaded-start');
  });

  it('a loaded start is no longer a soft refusal for the provisional figure; a re-crank still is', () => {
    // Corolla #2 with no anchor is refused HARD ('loaded-no-anchor'), so no provisional figure reads it.
    const input = { cranks: [c2()], ratedCca: 680, chemistry: Chemistry.AGM, baselineResistance: null, installedAt: null, restedOcv: [], now: COROLLA_2.epochS! + 600 };
    expect(provisionalSoh(input, computeSoh(input))).toBeNull();
    // 733a #2 (the 6 s re-crank) is still read as a soft refusal, as before.
    const [, r2] = l733a([L733A_1, L733A_2]);
    const ri = { cranks: [{ ...r2, restClass: 'restart' } as GradedCrank], ratedCca: 640, chemistry: Chemistry.Flooded, baselineResistance: null, installedAt: null, restedOcv: [], now: L733A_2.epochS! + 600 };
    const p = provisionalSoh(ri, computeSoh(ri));
    expect(p?.source).toBe('soft');
    expect(p?.seqs).toEqual([2]);
  });

  it('the commissioning baseline is never taken from a loaded start (stored once, it could not carry the cap)', () => {
    const five: GradedCrank[] = [0, 1, 2, 3, 4].map((d) => ({
      ...COROLLA_2, seq: 20 + d, epochS: COROLLA_2.epochS! + d * 86400, uptimeMs: 3_600_000,
      restClass: 'rested', captureRev: 4, prevStartGapS: 86400,
    } as GradedCrank));
    const ocv = five.map((c) => anchorAt(c.epochS!, 12.95));
    expect(five.every((c) => loadedStart(c) && isMeasurementGrade(c, Chemistry.AGM, ocv.find((a) => a.epochS === c.epochS! - 3 * 3600)!))).toBe(true);
    expect(baselineFromCranks(five, Chemistry.AGM, 5, 5, ocv)).toBeNull();
    const clean = five.map((c) => ({ ...c, flags: c.flags & ~CFlag.REST_UNCERTAIN }));
    expect(baselineFromCranks(clean, Chemistry.AGM, 5, 5, ocv)).not.toBeNull();
  });

  it('the single-start health rows (methods panel) carry it too', () => {
    const rows = sohMethods({
      crank: c2(), r0At25: null, ratedCca: 680, baselineResistance: null, chemistry: Chemistry.AGM, measuredCca: null,
    } as never);
    const primary = rows.find((r) => r.id === 'r0-endpoint')!;
    expect(primary.qualified?.caps).toContain('loaded-start');
    expect(primary.caveat).toMatch(/load already flowing/);
  });
});

describe('what the crank screen says (crankShown)', () => {
  it('the formula takes dI from the pre-load: 3.104 V / 800 A = 3.88 mOhm, with 10.6 A already flowing', () => {
    const f = crankFormula(c2())!;
    expect(f.fromPreload).toBe(true);
    expect([f.dV.toFixed(3), f.dI.toFixed(0), f.atDipA.toFixed(1), f.preloadA!.toFixed(1)]).toEqual(['3.104', '800', '810.7', '10.6']);
    expect((f.dV / f.dI * 1000).toFixed(2)).toBe('3.88');
    expect(+(f.dV / f.dI).toFixed(6)).toBe(internalResistance(c2()));
    expect(loadedStartText(c2())).toBe('Measured from a loaded start: about 10.6 A was already flowing when the starter engaged, so the change in current is taken from that.');
  });

  it('any other start keeps dV / |i_at_vmin| as its R, and gives the pre-load where firmware 0.31+ measured it', () => {
    // 733a #75 (0.31+, clean): 1.75 A already flowing; R stays dV / |i_at_vmin|, the board's figure beside it.
    const c75: GradedCrank = {
      seq: 75, uptimeMs: 504375263, epochS: 1792253911, vRest: 12.471843, vMin: 7.975, iPeak: -820.099976, durationMs: 1147,
      rInt: 0.005495, ccaEst: 959, tempC: 21.25, sampleCount: 4470, flags: 70, bucketMs: 0.256, prePoints: 976, vMax: 14.113628,
      iMax: 57.575233, iAtVmin: -820.099976, tVminMs: -4, tIpeakMs: -4, tRecoverMs: 634, tCatchMs: 619, captureRev: 3,
    };
    const f = crankFormula(c75)!;
    expect(f.fromPreload).toBe(false);
    expect(f.dV / f.dI).toBeCloseTo(internalResistance(c75)!, 12);
    expect(+f.preloadA!.toFixed(2)).toBe(1.75);
    expect(f.boardROhm).toBe(0.005495);
    // Before 0.31 the board took no pre-load: none is given (733a #1, capture revision 1).
    expect(crankFormula({ ...L733A_1, captureRev: 1 })!.preloadA).toBeNull();
  });

  it('a refused re-crank says why; so do a boot, an unknown uptime and an unconfirmed load', () => {
    expect(restUncertainText(l733a([L733A_1, L733A_2])[1])).toBe('It came 6 s after the previous start, so the battery was still recovering.');
    expect(restUncertainText(l733a([L733A_93, L733A_94])[1])).toBe('It came 108 s after the previous start, so the battery was still recovering.');
    expect(restUncertainText({ ...c2(), uptimeMs: 60_000 })).toBe('It came 60 s after the monitor started, so the monitor had not watched the battery settle before it.');
    expect(restUncertainText({ ...c2(), uptimeMs: 0 })).toMatch(/^The record does not say how long the monitor had been running/);
    expect(restUncertainText({ ...c2(), rInt: null })).toMatch(/^Nothing in the record confirms a steady load as the only cause/);
    expect(restUncertainText(c2())).toBeNull();
    expect(restUncertainText(L733A_1)).toBeNull();
  });

  it('"the health figure leaves this start out" only when it does: a provisional figure that read it says so', () => {
    const r = { reason: 'rest-uncertain' } as const;
    expect(healthUseText(r, 2, null)).toBe('The health figure leaves this start out.');
    expect(healthUseText(r, 2, [5, 6])).toBe('The health figure leaves this start out.');
    expect(healthUseText(r, 2, [2, 5])).toMatch(/^The health figure shown for this vehicle is provisional and does read this start/);
    // A hard refusal is never read by the provisional figure.
    expect(healthUseText({ reason: 'loaded-no-anchor' }, 2, [2])).toBe('The health figure leaves this start out.');
  });
});

/*
 * PR #118 ship-gate review, finding 118-1: the temperature the crank screen normalises R to 25 °C at
 * (crankShown.r25Temperature). R25 is shown wherever R is, a start refused only for its charge included, and never at
 * a temperature a gate refuses or a mark doubts - whatever the gate's FIRST refusal is. The screens test renders it.
 */
describe('review 118-1: the temperature R25 is normalised at (r25Temperature)', () => {
  /** Corolla #2 with ten log rows at 20 °C before it: 24 °C off its 44.31 °C, over the 15 °C bar. */
  const implausible = (source?: 'rollup'): GradedCrank => ({ ...c2(), preTempMedianC: 20, preTempRows: 10, ...(source ? { preTempSource: source } : {}) });

  it('a start refused only for its charge keeps R25: Corolla #1 and #2 with no anchor, Corolla #2 below the gate', () => {
    for (const c of [c1(), c2()]) {
      const why = measurementRefusal(c, Chemistry.AGM, null);
      expect(why?.reason).toBe('loaded-no-anchor');
      expect(r25Temperature(c, why)).toEqual({ tempC: c.tempC, why: null });
    }
    const low = measurementRefusal(c2(), Chemistry.AGM, anchorAt(COROLLA_2.epochS!, 12.2));
    expect(low?.reason).toBe('below-soc-gate');
    expect(r25Temperature(c2(), low)).toEqual({ tempC: 44.31, why: null });
    // An unflagged start below the gate on its own v_rest, too.
    const clean = { ...L733A_1, vRest: 12.1 } as GradedCrank;
    const cleanWhy = measurementRefusal(clean, Chemistry.Flooded, null);
    expect(cleanWhy?.reason).toBe('below-soc-gate');
    expect(r25Temperature(clean, cleanWhy).tempC).toBe(46.5);
    // And an admitted one.
    expect(r25Temperature(c2(), null).tempC).toBe(44.31);
  });

  it('"temp-implausible" refuses R25 - from the raw rows or the hourly rollups, with or without its TEMP_INVALID row', () => {
    for (const source of [undefined, 'rollup'] as const) {
      const c = implausible(source);
      const why = measurementRefusal(c, Chemistry.AGM, anchorAt(COROLLA_2.epochS!, 12.95));
      expect(why?.reason).toBe('temp-implausible');
      expect(r25Temperature(c, why)).toEqual({ tempC: null, why: 'not at a temperature treated as a spurious read' });
      // The TEMP_INVALID row written for it, once read back: 'dq-temperature', still no R25.
      const annotated = { ...c, dqKinds: ['TEMP_INVALID'] } as GradedCrank;
      expect(measurementRefusal(annotated, Chemistry.AGM, null)?.reason).toBe('dq-temperature');
      expect(r25Temperature(annotated, measurementRefusal(annotated, Chemistry.AGM, null)).tempC).toBeNull();
    }
  });

  it('whatever the gate refused FIRST: an implausible temperature behind an earlier refusal is still not used', () => {
    const c = implausible('rollup');
    // An unknown chemistry stops the gate before any temperature check; so does a clipped current, or a rail.
    expect(measurementRefusal(c, 9, null)?.reason).toBe('chemistry-unknown');
    expect(r25Temperature(c, measurementRefusal(c, 9, null)).tempC).toBeNull();
    const clipped = { ...c, flags: c.flags | CFlag.CURRENT_CLIPPED, prevStartGapS: 1941 } as GradedCrank;
    expect(r25Temperature(clipped, { reason: 'current-clipped' }).tempC).toBeNull();
    expect(temperatureRefusal(c)).toEqual({ reason: 'temp-implausible', tempC: 44.31, logMedianC: 20, source: 'rollup' });
  });

  it('"temp-frozen", "dq-temperature", "no-temperature" and "too-cold" refuse R25 too', () => {
    const cases: [GradedCrank, MeasurementRefusal['reason'], string][] = [
      [{ ...c2(), tempFrozen: true }, 'temp-frozen', 'not at a stuck temperature'],
      [{ ...c2(), dqKinds: ['TEMP_INVALID'] } as GradedCrank, 'dq-temperature', 'not at a temperature that is not a measurement here'],
      [{ ...c2(), dqKinds: ['INTERLEAVED'] } as GradedCrank, 'dq-temperature', 'not at a temperature that is not a measurement here'],
      [{ ...c2(), tempC: null }, 'no-temperature', 'not without a temperature'],
      [{ ...c2(), tempC: -2 }, 'too-cold', 'not at or below 0 °C, where the temperature curve was never checked'],
    ];
    for (const [c, reason, why] of cases) {
      const refusal = measurementRefusal(c, Chemistry.AGM, anchorAt(COROLLA_2.epochS!, 12.95));
      expect(refusal?.reason).toBe(reason);
      expect(temperatureRefusal(c)?.reason).toBe(reason);
      expect(r25Temperature(c, refusal)).toEqual({ tempC: null, why });
    }
  });

  it('every temperature refusal the screen prints withholds R25, and so do its own marks', () => {
    expect([...TEMP_GATE_REFUSALS].sort()).toEqual(['dq-temperature', 'no-temperature', 'temp-frozen', 'temp-implausible', 'too-cold']);
    // Even if the crank's own marks were to disagree with the refusal printed, the printed one wins.
    for (const reason of TEMP_GATE_REFUSALS) {
      expect(r25Temperature(c2(), { reason } as MeasurementRefusal).tempC).toBeNull();
    }
    // A window excluding 'temperature' whose refusal is not 'dq-temperature' (a boot burst is 'dq-boot').
    const boot = { ...c2(), dqKinds: ['BOOT_BURST'] } as GradedCrank;
    expect(measurementRefusal(boot, Chemistry.AGM, anchorAt(COROLLA_2.epochS!, 12.95))?.reason).toBe('dq-boot');
    expect(r25Temperature(boot, { reason: 'dq-boot', kinds: ['BOOT_BURST'] }).tempC).toBeNull();
    // Marks unread, or the gate not run yet: no figure.
    expect(r25Temperature(c2(), null, { marksFailed: true }).tempC).toBeNull();
    expect(r25Temperature(c2(), undefined)).toEqual({ tempC: null, why: '…' });
  });

  it('temperatureRefusal is the gate\'s own: wherever measurementRefusal gives a temperature reason, it gives the same one', () => {
    const variants: GradedCrank[] = [
      c1(), c2(), implausible(), implausible('rollup'), { ...c2(), tempFrozen: true }, { ...c2(), tempC: null }, { ...c2(), tempC: 0 },
      { ...c2(), dqKinds: ['TEMP_INVALID'], tempFrozen: true } as GradedCrank, { ...c2(), preTempMedianC: 30, preTempRows: 10 },
      { ...c2(), preTempMedianC: 20, preTempRows: 4 }, l733a([L733A_1, L733A_2])[0],
    ];
    for (const c of variants) {
      for (const a of [null, anchorAt(c.epochS!, 12.95)]) {
        const r = measurementRefusal(c, Chemistry.AGM, a);
        if (r != null && TEMP_GATE_REFUSALS.includes(r.reason)) expect(temperatureRefusal(c)).toEqual(r);
        if (r == null) expect(temperatureRefusal(c)).toBeNull();
      }
    }
  });
});

/*
 * PR #118 ship-gate review, finding 118-2: with no headline and no provisional figure, the health card says why in
 * one line built from REFUSAL_SHORT (vehicleView.noHealthFigureLine) - and never that the next start will grade.
 */
describe('review 118-2: why there is no health figure (noHealthFigureLine)', () => {
  it('the Corolla: both starts refused "loaded-no-anchor", as computeSoh saw them', () => {
    const refusals = corolla().map((c) => measurementRefusal(c, Chemistry.AGM, null));
    const soh = computeSoh({ cranks: corolla().reverse(), ratedCca: 680, chemistry: Chemistry.AGM, baselineResistance: null, installedAt: null, restedOcv: [], now: COROLLA_2.epochS! + 600 });
    expect([soh.cranksSeen, soh.cranksUsable]).toEqual([2, 0]);
    expect(noHealthFigureLine(refusals, soh.cranksSeen)).toBe('2 starts, neither graded yet: loaded start with no rested reading for its charge.');
    expect(noHealthFigureLine(refusals, soh.cranksSeen)).not.toMatch(/will grade|next start/);
  });

  it('one start, three or more, one reason in the majority, and a mix with none', () => {
    const low = { reason: 'below-soc-gate', socPct: 55 } as const;
    const frozen = { reason: 'temp-frozen' } as const;
    const re = { reason: 'rest-uncertain' } as const;
    expect(noHealthFigureLine([low], 1)).toBe('1 start, not graded yet: battery under 70 % charge.');
    expect(noHealthFigureLine([low, low, low], 3)).toBe('3 starts, none graded yet: battery under 70 % charge.');
    expect(noHealthFigureLine([low, low, frozen], 3)).toBe('3 starts, none graded yet: mostly battery under 70 % charge.');
    expect(noHealthFigureLine([low, frozen], 2)).toBe('2 starts, neither graded yet: battery under 70 % charge; temperature sensor stuck.');
    expect(noHealthFigureLine([low, low, frozen, frozen, re], 5))
      .toBe('5 starts, none graded yet: battery under 70 % charge; temperature sensor stuck; and other reasons.');
  });

  it('nothing to add when a start was admitted, when there are none, or when the set is not the health figure\'s', () => {
    expect(noHealthFigureLine([{ reason: 'below-soc-gate', socPct: 50 }, null], 2)).toBeNull();
    expect(noHealthFigureLine([], 0)).toBeNull();
    expect(noHealthFigureLine([{ reason: 'below-soc-gate', socPct: 50 }], 2)).toBeNull();
  });
});

/*
 * PR #118 ship-gate review, finding 118-3: the wear trend (and so the months eolMethods qualifies from it) and "change
 * since monitoring began" admitted any rested start the gate admits - and a loaded start after 8 h parked is one - with
 * no 'loaded-start' cap on either. They now leave loaded starts out, as the commissioning baseline does. Synthetic: a
 * Corolla #2-like start once a day for 120 days, R rising 2.6 -> 2.9 mOhm with the 10.6 A pre-load kept, each rested
 * (8 h parked) with a full rested reading 3 h before it.
 */
describe('review 118-3: the wear trend, its months and the change since monitoring began leave loaded starts out', () => {
  const DAYS = 120;
  const t0 = COROLLA_2.epochS!;
  /** Day d's start: loaded (REST_UNCERTAIN, 10.6 A already flowing) or, `clean`, the same start without the flag. */
  const dayStart = (d: number, clean = false): GradedCrank => {
    const r = 0.0026 + 0.0003 * (d / (DAYS - 1)) + (d % 3 - 1) * 0.000004;
    const dI = 800.08;
    const vMin = COROLLA_2.vRest - r * dI;
    return {
      ...COROLLA_2, seq: 100 + d, epochS: t0 + d * 86400, uptimeMs: 3_600_000, vMin, rInt: r, tempC: 30,
      iAtVmin: -(dI + 10.62), flags: clean ? COROLLA_2.flags & ~CFlag.REST_UNCERTAIN : COROLLA_2.flags,
      restClass: 'rested', captureRev: 4, prevStartGapS: 86400,
    } as GradedCrank;
  };
  const anchorsFor = (cs: GradedCrank[]) => cs.map((c) => anchorAt(c.epochS!, 12.95));
  const opts = (cs: GradedCrank[]) => ({ ratedCca: 680, chemistry: Chemistry.AGM, anchors: anchorsFor(cs), nowS: t0 + DAYS * 86400, tzOffsetS: 0 });
  const series = (clean: boolean) => Array.from({ length: DAYS }, (_, d) => dayStart(d, clean)).reverse();

  it('the synthetic starts: loaded (or clean), rested, and each admitted by the gate', () => {
    const loaded = series(false);
    expect(loaded.every((c) => loadedStart(c) && c.restClass === 'rested')).toBe(true);
    expect(loaded.every((c) => isMeasurementGrade(c, Chemistry.AGM, anchorAt(c.epochS!, 12.95)))).toBe(true);
    expect(series(true).every((c) => !loadedStart(c) && isMeasurementGrade(c, Chemistry.AGM, anchorAt(c.epochS!, 12.95)))).toBe(true);
  });

  it('the wear trend publishes from the clean starts, and from the loaded ones takes no day at all; so eolMethods gives no months', () => {
    const clean = series(true);
    const wc = wearTrend(clean, opts(clean));
    expect(wc.status).toBe('published');
    expect(wc.nDays).toBe(DAYS);
    expect(eolMethods({ wear: wc })[0].value).not.toBeNull();
    const loaded = series(false);
    const wl = wearTrend(loaded, opts(loaded));
    expect(wl.nDays).toBe(0);
    expect(wl.status).not.toBe('published');
    expect(eolMethods({ wear: wl })[0].value).toBeNull();
    expect(eolMethods({ wear: wl })[0].qualified).toBeUndefined();
  });

  it('one loaded start after 8 h parked among clean ones is not a day of the trend', () => {
    // Clean starts on even days; one loaded start alone on day 61.
    const mixed = Array.from({ length: DAYS }, (_, d) => d).filter((d) => d % 2 === 0).map((d) => dayStart(d, true));
    const withLoaded = [...mixed, dayStart(61)].sort((a, b) => b.epochS! - a.epochS!);
    expect(loadedStart(dayStart(61)) && dayStart(61).restClass === 'rested').toBe(true);
    const a = wearTrend(mixed.slice().reverse(), opts(mixed));
    const b = wearTrend(withLoaded, opts(withLoaded));
    expect(b.nDays).toBe(a.nDays);
    expect(b.slopePctPerYr).toBe(a.slopePctPerYr);
    expect(b.monthsMid).toBe(a.monthsMid);
  });

  it('"change since monitoring began": none from loaded starts; the clean ones give one, unmoved by a loaded start among them', () => {
    const clean = series(true);
    const x = changeSinceMonitoringBegan(clean, Chemistry.AGM, anchorsFor(clean));
    expect(x).not.toBeNull();
    expect(changeSinceMonitoringBegan(series(false), Chemistry.AGM, anchorsFor(series(false)))).toBeNull();
    // The newest start loaded: the newest 10 are still the clean ones.
    const newestLoaded = [dayStart(DAYS), ...clean];
    expect(changeSinceMonitoringBegan(newestLoaded, Chemistry.AGM, anchorsFor(newestLoaded))).toEqual(x);
  });
});
