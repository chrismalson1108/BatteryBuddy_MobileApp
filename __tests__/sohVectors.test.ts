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
 * Decision D3 (2026-10-01), identical in src/domain/estimation.ts and the
 * firmware's src/Estimate.h:
 *   R_new(cca) = (12.6 - 7.2) * 0.42 / cca = 2.268 / cca ohm     (fixed endpoint)
 *   SOH        = clamp(R_ref / R25, 0, 1)   R_ref = own baseline when known, else R_new
 * The fixture __tests__/fixtures/sohVectors.json is mirrored in firmware
 * test/soh_vectors.cpp. 0.42 remains a RULE OF THUMB and is labelled so on
 * screen (APP-SOHP); this test pins the arithmetic, not the physics.
 */
import { condemnResistance, monthsToCondemn } from '../src/domain/wearTrend';
import fixture from './fixtures/sohVectors.json';
import {
  CCA_DERATE, expectedNewResistance, sohFromResistance, ccaFromResistance, resistanceAt25C_Cdr,
  SOH_REPLACE_BELOW,
} from '../src/domain/estimation';
import {
  R_NEW_CDR_SLIDE, R_NEW_ENDPOINT, sohCdrLinearPct, sohMethods, eolMethods,
} from '../src/domain/methods';
import { Chemistry } from '../src/device/contract';

const f = fixture as unknown as {
  rNew: [number, number][]; soh: [number, number, number][];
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

describe('SOH = clamp(R_new / R25, 0, 1)', () => {
  test.each(f.soh)('r25 %f mOhm at %i CCA -> %f %%', (r25, cca, pct) => {
    expect(sohFromResistance(r25 / 1000, expectedNewResistance(cca)) * 100).toBeCloseTo(pct, 1);
  });
  test('clamps at 100 % and never goes negative', () => {
    expect(sohFromResistance(0.002, 0.00378)).toBe(1);
    expect(sohFromResistance(1, 0.00378)).toBeGreaterThanOrEqual(0);
  });
  test('ccaFromResistance is the same constant read the other way', () => {
    // 5.163 mOhm on Lukesmobile: 70.3 % of 625 CCA = 439 CCA.
    expect(ccaFromResistance(0.005163, 25)).toBe(Math.round(2.268 / 0.005163));
    expect(ccaFromResistance(0.005163, 25) / 625).toBeCloseTo(0.703, 2);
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

  test('primary = 100 * R_new / R25 on the CDR-normalised resistance', () => {
    expect(by('r0-endpoint').primary).toBe(true);
    expect(by('r0-endpoint').value).toBeCloseTo(70.3, 1);
    expect(by('r0-endpoint').label).toMatch(/2\.268\/CCA/);
    expect(by('r0-endpoint').basis).toMatch(/rule of thumb/);
  });
  test('the CDR-slide row reads about 5 % lower and says so', () => {
    expect(by('r0-cdr-slide').value! / by('r0-endpoint').value!).toBeCloseTo(0.9524, 3);
    expect(by('r0-cdr-slide').caveat).toMatch(/5 %|5%/);
  });
  test('the raw SAE endpoint row shows the saturation the firmware used to publish', () => {
    expect(by('r0-sae-endpoint').value).toBeCloseTo(100, 1);
    expect(by('r0-sae-endpoint').caveat).toMatch(/comparison only/i);
  });
  test('a battery better than the rule of thumb is not clamped in the comparison', () => {
    const r = sohMethods({ r0At25: null, r0At25Cdr: 0.003, ratedCca: 600, measuredCca: null, chemistry: Chemistry.Flooded });
    expect(r.find((m) => m.id === 'r0-endpoint')!.value).toBeCloseTo(126, 0);
  });
  test('end of life condemns at R_new / 0.65, the headline\'s own threshold', () => {
    // ⚠️ RE-PINNED (B3.3, SOH-11 / C4): the end-of-life row is the wear trend;
    // the screen's own slope input is deprecated and ignored. The condemn
    // point is still R_new / 0.65 (wearTrend.condemnResistance at the 0.42
    // derate), and the months are 12 ln(R_cond / R_now) / slope.
    const rDead = expectedNewResistance(600) / SOH_REPLACE_BELOW;
    expect(condemnResistance(null, 600, Chemistry.Flooded, 0.42)).toBeCloseTo(rDead, 12);
    expect(monthsToCondemn(0.004, rDead, 0.10)).toBeCloseTo(12 * Math.log(rDead / 0.004) / 0.10, 9);
    expect(eolMethods({ dR0PerDay: 1e-5, r0At25: 0.004, ratedCca: 600, sohHistory: [] })[0].value).toBeNull();
  });
});
