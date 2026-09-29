/**
 * The two temperature curves, and the guarantee that neither drifts.
 *
 * The app normalised R₀ with Arrhenius; the CDR specifies four piecewise
 * gains. Whichever ran produced one plausible number with nothing on screen
 * saying a choice had been made. Chris's call (2026-09-25) was to show both
 * and label their provenance, so both are now pinned here.
 */
import {
  cdrTempFactor, resistanceAt25C_Cdr, resistanceAt25C,
} from '../src/domain/estimation';
import { tempMethods, sohMethods, R_NEW_ENDPOINT } from '../src/domain/methods';

describe("the CDR's four stated gains", () => {
  // ⚠️ THE SAME FOUR VALUES ARE ASSERTED IN THE FIRMWARE'S
  // test/estimate_vectors.cpp against tempFactor(). The device normalises
  // on-board and the app normalises for display; if the curves drift, the same
  // crank reads differently depending on which side computed it, and nothing
  // on screen says why. Both sides are held to the CDR document, which is the
  // actual source of truth, rather than to each other.
  test.each([
    [-20, 1.55],
    [0, 1.20],
    [25, 1.00],
    [60, 0.95],
  ])('%i °C -> %fx', (t, want) => {
    expect(cdrTempFactor(t)).toBeCloseTo(want, 4);
  });

  test('linear between the stated points, not curved', () => {
    // Halfway from 0 to 25 must be halfway from 1.20 to 1.00.
    expect(cdrTempFactor(12.5)).toBeCloseTo(1.10, 4);
    // Halfway from -20 to 0.
    expect(cdrTempFactor(-10)).toBeCloseTo(1.375, 4);
  });

  test('clamped outside the stated range, never extrapolated', () => {
    // A polynomial through four points curls away at the ends and there is no
    // data to justify the shape it would invent.
    expect(cdrTempFactor(-40)).toBeCloseTo(1.55, 4);
    expect(cdrTempFactor(100)).toBeCloseTo(0.95, 4);
  });

  test('25 °C is the identity — a warm crank needs no correction', () => {
    expect(resistanceAt25C_Cdr(0.0062, 25)).toBeCloseTo(0.0062, 9);
    expect(resistanceAt25C(0.0062, 25)).toBeCloseTo(0.0062, 9);
  });
});

describe('the divergence is real, and is the reason both are shown', () => {
  const R0 = 0.0062;
  const CCA = 600;
  const sohAt = (t: number, f: (r: number, t: number) => number) => {
    const rNew = R_NEW_ENDPOINT(CCA);
    return 100 - ((f(R0, t) - rNew) / rNew) * 100;
  };
  const gap = (t: number) => sohAt(t, resistanceAt25C_Cdr) - sohAt(t, resistanceAt25C);

  test('they agree exactly at 25 °C', () => {
    expect(Math.abs(gap(25))).toBeLessThan(0.01);
  });

  // These are measured, not asserted from memory — an earlier estimate of
  // "~25 points at 38 °C" was wrong by 10 and is corrected here.
  // ⚠️ RE-MEASURED 2026-09-29 when R_NEW_ENDPOINT gained the crank derate
  // (9.0 -> 3.9 mOhm at 600 CCA). The gap in ohms is unchanged; it is divided
  // by a reference 2.3x smaller, so it is 2.3x as many SOH points - the curve
  // choice matters MORE than this test used to say.
  test.each([
    [38, 34.0],
    [45, 54.2],
    [60, 101.9],
  ])('at %i °C the CDR curve reads %f points healthier', (t, want) => {
    expect(gap(t)).toBeCloseTo(want, 0);
  });

  test('and COLDER than 25 °C it inverts — CDR reads lower', () => {
    expect(gap(-20)).toBeLessThan(0);
  });
});

describe('tempMethods', () => {
  test('returns all three rows in milliohms', () => {
    const rows = tempMethods({ r0Raw: 0.0062, tempC: 38 });
    expect(rows.map((r) => r.id)).toEqual(['temp-arrhenius', 'temp-cdr', 'temp-none']);
    expect(rows.every((r) => r.unit === 'mohm')).toBe(true);
    expect(rows.every((r) => r.value != null)).toBe(true);
  });

  test('"as measured" is the raw value, so the size of the correction is visible', () => {
    const rows = tempMethods({ r0Raw: 0.0062, tempC: 38 });
    expect(rows.find((r) => r.id === 'temp-none')!.value).toBeCloseTo(6.2, 6);
  });

  test('missing temperature yields nulls, never a guess', () => {
    // The comparison screen is the one place a fabricated number would be
    // taken most seriously.
    const rows = tempMethods({ r0Raw: 0.0062, tempC: null });
    expect(rows.every((r) => r.value === null)).toBe(true);
  });

  test('neither curve is labelled correct — Arrhenius leads only as the default', () => {
    const rows = tempMethods({ r0Raw: 0.0062, tempC: 38 });
    expect(rows.filter((r) => r.primary)).toHaveLength(1);
    expect(rows.find((r) => r.primary)!.id).toBe('temp-arrhenius');
    // Both must state where they come from, or the screen is three numbers
    // that look like disagreement rather than three answers to one question.
    expect(rows.find((r) => r.id === 'temp-cdr')!.basis).toMatch(/Critical Design Review/);
    expect(rows.every((r) => r.basis.length > 20 && r.caveat.length > 20)).toBe(true);
  });
});

describe('sohMethods carries the CDR-normalised row', () => {
  test('both normalisations appear, and differ on a hot crank', () => {
    // 4.5 mOhm rather than 6.2: against the crank reference (3.9 mOhm) a
    // 6.2 mOhm crank at 38 C normalises past twice R_new and clamps to 0 %,
    // which would measure the clamp rather than the curves.
    const rows = sohMethods({
      r0At25: resistanceAt25C(0.0045, 38),
      r0At25Cdr: resistanceAt25C_Cdr(0.0045, 38),
      ratedCca: 600,
      measuredCca: 520,
    });
    const a = rows.find((r) => r.id === 'r0-endpoint')!.value!;
    const c = rows.find((r) => r.id === 'r0-endpoint-cdr')!.value!;
    expect(a).toBeCloseTo(58.2, 0);
    expect(c).toBeCloseTo(82.9, 0);
  });

  test('the CDR row is absent-safe when the caller does not pass it', () => {
    // It is optional: older call sites must not start rendering NaN.
    const rows = sohMethods({ r0At25: 0.006, ratedCca: 600, measuredCca: null });
    expect(rows.find((r) => r.id === 'r0-endpoint-cdr')!.value).toBeNull();
  });
});
