/**
 * The ONE state-of-health formula, pinned on both sides of the wire.
 *
 * ⚠️ THE BOARD SAID 100 % AND THE APP SAID 73 % ABOUT THE SAME CRANKS.
 * Firmware R_new was 5.4/CCA - the 30 s, -18 C SAE endpoint applied to a
 * millisecond dV/dI - so any r25 under 8.64 mOhm at 625 CCA saturated at 100 %
 * with TF_SOH_VALID set, and Lukesmobile (4.85-5.14 mOhm) would have had to
 * degrade 65-70 % before the board noticed. The app derived its reference from
 * the OCV table and the tempco, so D1's sign fix would have silently moved
 * every health figure by about 3.6 %.
 *
 * Decision D3 (2026-10-01) fixed R_new; firmware 0.40.0 (Chris, req #13,
 * 2026-10-27, firmware PR #42) made the formula linear. Identical in
 * src/domain/estimation.ts and the firmware's src/Estimate.h (est::sohRatioPct):
 *   R_new(cca) = (12.6 - 7.2) * 0.42 / cca = 2.268 / cca ohm     (fixed endpoint)
 *   SOH        = clamp(2 - R25 / R_ref, 0, 1)   R_ref = own baseline when known, else R_new
 * The fixture __tests__/fixtures/sohVectors.json `soh` rows are copied from
 * firmware test/soh_vectors.cpp. 0.42 remains a RULE OF THUMB and is labelled so
 * on screen (APP-SOHP); this test pins the arithmetic, not the physics.
 *
 * ⚠️ THE APP AND THE BOARD MUST CHANGE FORMULA TOGETHER. Until both moved, the
 * board said 57.7 % and the app 70.3 % for Lukesmobile's 5.163 mOhm at 625 CCA.
 */
import { condemnResistance, monthsToCondemn } from '../src/domain/wearTrend';
import fixture from './fixtures/sohVectors.json';
import {
  CCA_DERATE, expectedNewResistance, sohFromResistance, ccaFromResistance, resistanceAt25C_Cdr,
  SOH_REPLACE_BELOW, SOH_WATCH_BELOW, SOH_CLEAR_ABOVE, SOH_REPLACE_RATIO, SOH_WATCH_RATIO,
  ratioFromSoh, sohBand, bandFromInterval,
} from '../src/domain/estimation';
import {
  R_NEW_CDR_SLIDE, R_NEW_ENDPOINT, sohCdrLinearPct, sohMethods, eolMethods,
} from '../src/domain/methods';
import { Chemistry } from '../src/device/contract';

const f = fixture as unknown as {
  rNew: [number, number][]; soh: [number, number, number][]; sohRatioD3: [number, number, number][];
  cdrComparison: [number, number, number][]; rNewCdrSlide: [number, number][];
};

describe('R_new is 2.268/CCA, chemistry-independent, tempco-independent', () => {
  test.each(f.rNew)('R_new(%i CCA) = %f mOhm', (cca, mohm) => {
    expect(expectedNewResistance(cca) * 1000).toBeCloseTo(mohm, 3);
    // The chemistry parameter is kept for call compatibility and has no
    // effect: the endpoint is the fixed 12.6 V, not an OCV-table value.
    for (const chem of [Chemistry.Flooded, Chemistry.AGM, Chemistry.EFB, Chemistry.Gel]) {
      expect(expectedNewResistance(cca, chem)).toBeCloseTo(expectedNewResistance(cca), 12);
    }
  });
  test('the derate is the constant the formula is stated in', () => {
    expect(CCA_DERATE).toBeCloseTo(0.42, 9);
    expect(expectedNewResistance(600)).toBeCloseTo(5.4 * 0.42 / 600, 12);
  });
  test('a derate argument is honoured, so the sensitivity band can be computed', () => {
    expect(expectedNewResistance(600, Chemistry.Flooded, 0.50) * 1000).toBeCloseTo(4.5, 6);
  });
});

describe('SOH = clamp(2 - R25 / R_new, 0, 1) (firmware 0.40.0)', () => {
  test.each(f.soh)('r25 %f mOhm at %i CCA -> %f %% (firmware soh_vectors.cpp row)', (r25, cca, pct) => {
    expect(sohFromResistance(r25 / 1000, expectedNewResistance(cca)) * 100).toBeCloseTo(pct, 1);
  });
  describe('the four edge cases firmware pins, for any R_new', () => {
    // R_new for 600 / 625 / 500 CCA and for an arbitrary own baseline.
    const refs = [expectedNewResistance(600), expectedNewResistance(625), expectedNewResistance(500), 0.0042];
    test.each(refs)('R_ref %f ohm', (rn) => {
      expect(sohFromResistance(rn, rn) * 100).toBeCloseTo(100, 9);        // R25 == R_new
      expect(sohFromResistance(1.5 * rn, rn) * 100).toBeCloseTo(50, 9);   // R25 == 1.5 R_new
      expect(sohFromResistance(2 * rn, rn) * 100).toBeCloseTo(0, 9);      // R25 == 2 R_new
      expect(sohFromResistance(2.01 * rn, rn)).toBe(0);                   // beyond: clamped, never negative
      expect(sohFromResistance(10 * rn, rn)).toBe(0);
      expect(sohFromResistance(0.5 * rn, rn)).toBe(1);                    // better than new: clamped at 100
    });
  });
  test('linear and monotonic over 0.90..2.10 R_new, exactly 100 (2 - k) clamped (firmware\'s sweep)', () => {
    const rn = expectedNewResistance(600);
    let prev = 101;
    for (let i = 0; i <= 120; i++) {
      const k = 0.9 + i * 0.01;
      const soh = sohFromResistance(k * rn, rn) * 100;
      expect(soh).toBeLessThanOrEqual(prev);
      const want = k <= 1 ? 100 : k >= 2 ? 0 : 100 * (2 - k);
      expect(Math.abs(soh - want)).toBeLessThan(1e-9);
      prev = soh;
    }
  });
  test('the same arithmetic as the CDR linear form, given the same R_new (firmware: sohRatioPct == sohFromR0)', () => {
    const rn = expectedNewResistance(600);
    for (const k of [0.8, 1, 1.3, 1.77, 2, 2.4]) {
      expect(sohFromResistance(k * rn, rn) * 100).toBeCloseTo(sohCdrLinearPct(k * rn, rn), 9);
    }
  });
  test('the D3 ratio rows no longer hold - the change is real, not a relabel', () => {
    const moved = f.sohRatioD3.filter(([r25, cca, pct]) => Math.abs(sohFromResistance(r25 / 1000, expectedNewResistance(cca)) * 100 - pct) > 0.05);
    // Only R25 == R_new reads the same on both scales.
    expect(moved.map(([r25]) => r25)).toEqual(f.sohRatioD3.filter(([, , pct]) => pct !== 100).map(([r25]) => r25));
  });
  test('ccaFromResistance is still the D3 ratio constant read the other way', () => {
    // 5.163 mOhm on Lukesmobile: a ratio of 70.3 % of 625 CCA = 439 CCA (health 57.7 % on the linear scale).
    expect(ccaFromResistance(0.005163, 25)).toBe(Math.round(2.268 / 0.005163));
    expect(ccaFromResistance(0.005163, 25) / 625).toBeCloseTo(0.703, 2);
    // The kept D3 rows are exactly the implied-CCA fraction of the rating (capped at 100 % there).
    for (const [r25, cca, pct] of f.sohRatioD3) expect(Math.min(100, (2.268 / (r25 / 1000)) / cca * 100)).toBeCloseTo(pct, 1);
  });
  test('R25 comes off the CDR temperature curve, which is already pinned both sides', () => {
    // The live seq 9 crank: 5.07 mOhm at 36.1 C -> 5.15 mOhm at 25 C.
    expect(resistanceAt25C_Cdr(0.00507, 36.1) * 1000).toBeCloseTo(5.07 / (1 - 11.1 * 0.05 / 35) , 3);
  });
});

describe('the CDR linear form survives only as a labelled comparison', () => {
  test.each(f.cdrComparison)('soh_cdr(r0 %f, rNew %f) = %f %% - saturation included', (r0, rNew, pct) => {
    expect(sohCdrLinearPct(r0 / 1000, rNew / 1000)).toBeCloseTo(pct, 1);
  });
  test('5.4/CCA and 2.160/CCA stay as the comparison constants they are', () => {
    expect(R_NEW_ENDPOINT(600)).toBeCloseTo(0.009, 9);
    for (const [cca, mohm] of f.rNewCdrSlide) expect(R_NEW_CDR_SLIDE(cca) * 1000).toBeCloseTo(mohm, 3);
    // The CDR slide's constant sits 4.8 % below the derated reference; the
    // row's caveat must state that relation rather than a false 'agrees'.
    expect(R_NEW_CDR_SLIDE(600) / expectedNewResistance(600)).toBeCloseTo(0.9524, 3);
  });
});

describe('the methods panel primary row IS the headline formula', () => {
  const cca = 625;
  const rows = sohMethods({
    r0At25: null, r0At25Cdr: 0.005163, ratedCca: cca, measuredCca: null, chemistry: Chemistry.Flooded,
  });
  const by = (id: string) => rows.find((r) => r.id === id)!;

  test('primary = 100 (2 - R25 / R_new) on the CDR-normalised resistance', () => {
    expect(by('r0-endpoint').primary).toBe(true);
    expect(by('r0-endpoint').value).toBeCloseTo(57.72, 1);
    expect(by('r0-endpoint').label).toMatch(/2\.268\/CCA/);
    expect(by('r0-endpoint').basis).toMatch(/rule of thumb/);
    expect(by('r0-endpoint').basis).toMatch(/2 − R₂₅\/R_ref/);
  });
  test('the CDR-slide row reads 5 x R25/R_new points lower and says so', () => {
    const rho = 0.005163 / expectedNewResistance(cca);
    expect(by('r0-endpoint').value! - by('r0-cdr-slide').value!).toBeCloseTo(100 * rho * (2.268 / 2.160 - 1), 6);
    expect(by('r0-cdr-slide').caveat).toMatch(/5-10 points lower/);
  });
  test('the implied-CCA row stays the ratio, and says where the replace line sits on each', () => {
    expect(by('cca-ratio').caveat).toMatch(/65 % here and 46 % there/);
  });
  test('the raw SAE endpoint row shows the saturation the firmware used to publish', () => {
    expect(by('r0-sae-endpoint').value).toBeCloseTo(100, 1);
    expect(by('r0-sae-endpoint').caveat).toMatch(/comparison only/i);
  });
  test('a battery better than the rule of thumb is not clamped in the comparison', () => {
    const r = sohMethods({ r0At25: null, r0At25Cdr: 0.003, ratedCca: 600, measuredCca: null, chemistry: Chemistry.Flooded });
    expect(r.find((m) => m.id === 'r0-endpoint')!.value).toBeCloseTo(100 * (2 - 3 / 3.78), 6);
    expect(r.find((m) => m.id === 'r0-endpoint')!.qualified!.tier).toBe('withheld');
  });
  test('nor one worse than twice it, and that one is withheld too', () => {
    const r = sohMethods({ r0At25: null, r0At25Cdr: 0.009, ratedCca: 600, measuredCca: null, chemistry: Chemistry.Flooded });
    expect(r.find((m) => m.id === 'r0-endpoint')!.value).toBeCloseTo(100 * (2 - 9 / 3.78), 6);
    expect(r.find((m) => m.id === 'r0-endpoint')!.qualified!.tier).toBe('withheld');
    expect(r.find((m) => m.id === 'r0-endpoint')!.qualified!.reason).toMatch(/below 0 %/);
  });
  test('end of life condemns at R_new / 0.65, the headline\'s own threshold restated', () => {
    // ⚠️ RE-PINNED (B3.3, SOH-11 / C4): the end-of-life row is the wear trend;
    // the screen's own slope input is deprecated and ignored. The condemn
    // point is still R_new / 0.65 (wearTrend.condemnResistance at the 0.42
    // derate), and the months are 12 ln(R_cond / R_now) / slope.
    // OPEN_WORK.md E8: the linear line SOH_REPLACE_BELOW (46.2 %) sits at the same R_new / 0.65.
    const rDead = expectedNewResistance(600) / SOH_REPLACE_RATIO;
    expect(expectedNewResistance(600) * ratioFromSoh(SOH_REPLACE_BELOW)).toBeCloseTo(rDead, 12);
    expect(condemnResistance(null, 600, Chemistry.Flooded, 0.42)).toBeCloseTo(rDead, 12);
    expect(monthsToCondemn(0.004, rDead, 0.10)).toBeCloseTo(12 * Math.log(rDead / 0.004) / 0.10, 9);
    expect(eolMethods({ dR0PerDay: 1e-5, r0At25: 0.004, ratedCca: 600, sohHistory: [] })[0].value).toBeNull();
  });
});

describe('the lines are restated at the SAME resistance (OPEN_WORK.md E8)', () => {
  test('replace 2 - 1/0.65 = 46.2 %, watch 2 - 1/0.80 = 75 %, clear 2 - 1/0.85 = 82.4 %', () => {
    expect(SOH_REPLACE_RATIO).toBe(0.65);
    expect(SOH_WATCH_RATIO).toBe(0.8);
    expect(SOH_REPLACE_BELOW).toBeCloseTo(2 - 1 / 0.65, 12);
    expect(SOH_WATCH_BELOW).toBeCloseTo(0.75, 12);
    expect(SOH_CLEAR_ABOVE).toBeCloseTo(2 - 1 / 0.85, 12);
    expect(ratioFromSoh(SOH_REPLACE_BELOW)).toBeCloseTo(1 / 0.65, 12);
    expect(ratioFromSoh(SOH_WATCH_BELOW)).toBeCloseTo(1 / 0.8, 12);
  });
  test('every resistance gets the band it got under the D3 ratio', () => {
    const rn = expectedNewResistance(625);
    const d3 = (r25: number) => { const v = Math.min(1, rn / r25); return v < 0.65 ? 'replace' : v < 0.8 ? 'watch' : 'good'; };
    for (let i = 0; i <= 3000; i++) {
      const r25 = rn * (0.8 + i * 0.0005);
      // Skip the two exact boundaries, where a float either side is a coin toss.
      if (Math.abs(r25 / rn - 1 / 0.65) < 1e-9 || Math.abs(r25 / rn - 1.25) < 1e-9) continue;
      expect(sohBand(sohFromResistance(r25, rn))).toBe(d3(r25));
    }
  });
  test('an interval band likewise: [R25 hi, R25 lo] maps to the same verdict', () => {
    const rn = expectedNewResistance(600);
    const d3 = (lo: number, hi: number) => (hi < 0.65 ? 'replace' : lo < 0.65 ? 'threshold' : lo < 0.8 ? 'watch' : 'good');
    for (const [a, b] of [[1.0, 1.1], [1.2, 1.3], [1.5, 1.6], [1.55, 1.7], [1.7, 2.3], [1.24, 1.26]]) {
      const lin = bandFromInterval(sohFromResistance(b * rn, rn), sohFromResistance(a * rn, rn), 10);
      expect(lin).toBe(d3(Math.min(1, 1 / b), Math.min(1, 1 / a)));
    }
  });
});
