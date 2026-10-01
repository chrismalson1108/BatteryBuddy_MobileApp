/**
 * The comparison screen's arithmetic. The point of these is the NULLS: a
 * missing input must produce "we cannot say", never a plausible number, because
 * this is the one screen where a fabricated value would be taken most
 * seriously — it sits next to real ones under a heading about accuracy.
 */
import { socMethods, sohMethods, eolMethods, R_NEW_ENDPOINT, R_NEW_CDR_SLIDE } from '../src/domain/methods';
import { expectedNewResistance } from '../src/domain/estimation';
import { Chemistry } from '../src/device/contract';

const by = (rs: ReturnType<typeof sohMethods>, id: string) => rs.find((r) => r.id === id)!;

describe('state of charge', () => {
  test('rested voltage maps per the CDR curve', () => {
    const r = socMethods({ coulombPct: null, restedOcv: 12.31, liveVolts: null });
    expect(by(r as any, 'ocv').value).toBeCloseTo(50, 0);
  });
  test('missing inputs give null, not a fallback', () => {
    const r = socMethods({ coulombPct: null, restedOcv: null, liveVolts: null });
    expect(r.every((m) => m.value === null)).toBe(true);
  });
  test('exactly one method is the headline', () => {
    const r = socMethods({ coulombPct: 70, restedOcv: 12.6, liveVolts: 12.1 });
    expect(r.filter((m) => m.primary)).toHaveLength(1);
  });
});

describe('state of health', () => {
  const cca = 600;
  test('a genuinely healthy battery reads 100% on the derived method', () => {
    const r = sohMethods({ r0At25: R_NEW_ENDPOINT(cca), ratedCca: cca, measuredCca: null });
    expect(by(r, 'r0-endpoint').value).toBeCloseTo(100, 1);
  });
  test('and the CDR slide method AGREES with it, once read in the right units', () => {
    // ⚠️ THIS TEST USED TO ASSERT > 150 %, AND THE 199.8 % IT PINNED WAS OUR
    // OWN UNIT ERROR RATHER THAN A FINDING ABOUT THE CDR. R_new ~= 2160/CCA is
    // in MILLIOHMS - 3.6 mOhm at 600 CCA, an ordinary healthy starter battery -
    // and it was implemented in ohms, 1000x too large. Read correctly it lands
    // within a few percent of our own derivation, because the CDR's published
    // constant and this repo's CCA_DERATE are the same correction arrived at
    // independently: the 30 s CCA endpoint scaled to the millisecond
    // resistance a crank actually sees.
    const r = sohMethods({ r0At25: R_NEW_ENDPOINT(cca), ratedCca: cca, measuredCca: null });
    const slide = by(r, 'r0-cdr-slide').value!;
    const derived = by(r, 'r0-endpoint').value!;
    // ⚠️ THIS WAS `< 160` POINTS APART, which no comparison could fail. The
    // gap was real: R_NEW_ENDPOINT lacked the crank derate, so it was 2.4x the
    // CDR's figure and the two rows sat 150 points apart while the caveat on
    // screen said "within about 5 %". With the derate in both references they
    // agree to within ten points.
    expect(Math.abs(slide - derived)).toBeLessThan(10);
  });
  test('twice the healthy resistance is zero health', () => {
    const r = sohMethods({ r0At25: 2 * R_NEW_ENDPOINT(cca), ratedCca: cca, measuredCca: null });
    expect(by(r, 'r0-endpoint').value).toBeCloseTo(0, 1);
  });
  test('no rating means no scale, so no number', () => {
    const r = sohMethods({ r0At25: 0.009, ratedCca: null, measuredCca: null });
    expect(by(r, 'r0-endpoint').value).toBeNull();
  });
  test('the CDR constant is a resistance in ohms, not a coulomb count', () => {
    expect(R_NEW_CDR_SLIDE(600)).toBeCloseTo(0.0036, 5);
  });

  test('the endpoint reference is the CRANK resistance, the one the headline uses', () => {
    // ⚠️ IT WAS 5.4/CCA = 9.0 mOhm at 600 CCA - the raw 30 s SAE endpoint with
    // no crank derate - so a healthy battery scored well over 100 %.
    for (const c of [400, 600, 640, 950]) {
      for (const chem of [Chemistry.Flooded, Chemistry.AGM]) {
        expect(R_NEW_ENDPOINT(c, chem)).toBeCloseTo(expectedNewResistance(c, chem), 12);
      }
    }
    expect(R_NEW_ENDPOINT(600)).toBeLessThan(0.0045);
  });

  test('health never reads above 100 %, and says why when it is capped', () => {
    // Luke, 2026-09-28: "SOH 120 % after first install". A crank measuring
    // BELOW the reference means the battery beats its rating; it is not
    // more-than-healthy, and no row may print it as such.
    const r = sohMethods({
      r0At25: 0.5 * R_NEW_ENDPOINT(cca), r0At25Cdr: 0.5 * R_NEW_ENDPOINT(cca),
      ratedCca: cca, measuredCca: null,
    });
    for (const m of r) if (m.value != null) expect(m.value).toBeLessThanOrEqual(100);
    expect(by(r, 'r0-endpoint').value).toBe(100);
    expect(by(r, 'r0-endpoint').caveat).toMatch(/Capped at 100%/);
    // And an ordinary reading carries no such note.
    const ok = sohMethods({ r0At25: 1.5 * R_NEW_ENDPOINT(cca), ratedCca: cca, measuredCca: null });
    expect(by(ok, 'r0-endpoint').value).toBeCloseTo(50, 1);
    expect(by(ok, 'r0-endpoint').caveat).not.toMatch(/Capped/);
  });

  test('beyond twice the reference is zero, not negative', () => {
    const r = sohMethods({ r0At25: 3 * R_NEW_ENDPOINT(cca), ratedCca: cca, measuredCca: null });
    expect(by(r, 'r0-endpoint').value).toBe(0);
  });

  test('the CDR constant matches expectedNewResistance to within 10%', () => {
    // ⚠️ THE ACTUAL FINDING, and the opposite of the one that was recorded
    // here. expectedNewResistance is (12.6-7.2)*0.42/CCA = 2.268/CCA ohm; the
    // CDR publishes 2160/CCA milliohm = 2.160/CCA ohm. If either constant is
    // ever changed, this is the assertion that says the two models have
    // stopped describing the same battery.
    for (const c of [400, 600, 640, 950]) {
      const ours = expectedNewResistance(c, Chemistry.Flooded);
      const cdr = R_NEW_CDR_SLIDE(c);
      expect(Math.abs(ours - cdr) / cdr).toBeLessThan(0.10);
    }
  });
});

describe('end of life', () => {
  test('a rising resistance gives a finite estimate', () => {
    // Dead is 2 x R_new; R_new is the crank reference (~3.9 mOhm at 600 CCA),
    // so this battery has ~2.8 mOhm of headroom left.
    const r = eolMethods({ dR0PerDay: 1e-5, r0At25: 0.005, ratedCca: 600, sohHistory: [] });
    expect(r[0].value).toBeCloseTo((2 * R_NEW_ENDPOINT(600) - 0.005) / 1e-5, 0);
    expect(r[0].value).toBeGreaterThan(250);
    expect(r[0].value).toBeLessThan(300);
  });
  test('a battery already past twice its reference has no days left', () => {
    const r = eolMethods({ dR0PerDay: 1e-5, r0At25: 0.010, ratedCca: 600, sohHistory: [] });
    expect(r[0].value).toBe(0);
  });
  test('a flat trend gives NO estimate rather than infinity', () => {
    const r = eolMethods({ dR0PerDay: 0, r0At25: 0.010, ratedCca: 600, sohHistory: [] });
    expect(r[0].value).toBeNull();
  });
  test('an improving battery gives no estimate either', () => {
    const r = eolMethods({ dR0PerDay: -1e-6, r0At25: 0.010, ratedCca: 600, sohHistory: [] });
    expect(r[0].value).toBeNull();
  });
  test('the regression refuses a span too short to have a slope', () => {
    const day = 86400;
    const hist = [0, 1, 2].map((d) => ({ t: d * day, soh: 90 - d }));
    const r = eolMethods({ dR0PerDay: null, r0At25: null, ratedCca: null, sohHistory: hist });
    expect(r[1].value).toBeNull();
  });
  test('and accepts one with months behind it', () => {
    const day = 86400;
    const hist = [0, 60, 120].map((d) => ({ t: d * day, soh: 100 - d * 0.1 }));
    const r = eolMethods({ dR0PerDay: null, r0At25: null, ratedCca: null, sohHistory: hist });
    expect(r[1].value).toBeGreaterThan(0);
  });
});
