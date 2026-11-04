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
  test.each([
    [38, 14.8],
    [45, 23.6],
    [60, 44.4],
  ])('at %i °C the CDR curve reads %f points healthier', (t, want) => {
    expect(gap(t)).toBeCloseTo(want, 0);
  });

  test('and COLDER than 25 °C it inverts — CDR reads lower', () => {
    expect(gap(-20)).toBeLessThan(0);
  });
});

describe('tempMethods', () => {
  test('returns the four rows in milliohms, CDR first (B3.3: plus the lagged-temperature estimate)', () => {
    const rows = tempMethods({ r0Raw: 0.0062, tempC: 38, lagTempC: 33 });
    expect(rows.map((r) => r.id)).toEqual(['temp-cdr', 'temp-arrhenius', 'temp-none', 'temp-lag3h']);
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

  test('CDR is primary, citing the data; Arrhenius is labelled rejected and stays visible (SOH-6, D14)', () => {
    // ⚠️ RE-PINNED DELIBERATELY (B3.3): this pin read "Arrhenius leads only as
    // the default". On 733a's 68 admitted starts the CDR curve scatters 2.48 %
    // against 13.65 % for Arrhenius, and 2.42 % against 11.51 % on the 15
    // rested starts (B2.2, __tests__/backtest/cranks.backtest.test.ts): the
    // data reject Arrhenius, so the CDR row leads and Arrhenius says why not.
    const rows = tempMethods({ r0Raw: 0.0062, tempC: 38 });
    expect(rows.filter((r) => r.primary)).toHaveLength(1);
    expect(rows.find((r) => r.primary)!.id).toBe('temp-cdr');
    const arr = rows.find((r) => r.id === 'temp-arrhenius')!;
    expect(arr.label).toMatch(/rejected/);
    expect(arr.caveat).toMatch(/13\.7 % against 2\.5 %/);
    expect(arr.caveat).toMatch(/11\.5 % against 2\.4 %/);
    expect(arr.value).not.toBeNull();
    // Both must state where they come from, or the screen is three numbers
    // that look like disagreement rather than three answers to one question.
    expect(rows.find((r) => r.id === 'temp-cdr')!.basis).toMatch(/Critical Design Review/);
    expect(rows.every((r) => r.basis.length > 20 && r.caveat.length > 20)).toBe(true);
  });

  test('every row says the temperature it normalises with is board air, not electrolyte (APP-03)', () => {
    // W2-137: the two curves differ by up to 19 points on the live board's own
    // cranks and the whole divergence is engine-bay air fed to an electrolyte
    // model. computeSoh's factor and the SOH panel say so; these rows did not,
    // so a reader comparing them had no way to know the INPUT was the weak
    // link rather than the curve. Before this change no row mentioned it.
    const rows = tempMethods({ r0Raw: 0.0062, tempC: 38 }).filter((r) => r.id !== 'temp-lag3h');
    expect(rows).toHaveLength(3);
    for (const r of rows) expect(`${r.basis} ${r.caveat}`).toMatch(/engine-bay air/);
    // B3.3: the stale "~40 min lag" is gone; the board follows the air within minutes, the battery lags by hours.
    for (const r of rows) expect(`${r.basis} ${r.caveat}`).not.toMatch(/40 min/);
    expect(rows.find((r) => r.id === 'temp-cdr')!.caveat).toMatch(/follows engine-bay air within minutes; the battery lags by hours/);
    expect(rows.find((r) => r.id === 'temp-arrhenius')!.caveat).toMatch(/not electrolyte/);
    expect(rows.find((r) => r.id === 'temp-cdr')!.caveat).toMatch(/not electrolyte/);
  });
});

describe('sohMethods carries both normalisations', () => {
  test('both appear, and differ on a hot crank', () => {
    // RE-PINNED 2026-10-01 (D3): the primary row 'r0-endpoint' is now the
    // CDR-normalised ratio against 2.268/CCA (the headline's formula) and the
    // Arrhenius variant is 'r0-endpoint-arrhenius'. On the same 6.2 mOhm crank
    // at 38 C the linear-vs-5.4/CCA form gave a 14.8-point gap; the ratio
    // form gives 59.84 % (CDR) against 49.41 % (Arrhenius), a 10.4-point gap.
    // The gap is the point: it is still the same two curves.
    const rows = sohMethods({
      r0At25: resistanceAt25C(0.0062, 38),
      r0At25Cdr: resistanceAt25C_Cdr(0.0062, 38),
      ratedCca: 600,
      measuredCca: 520,
    });
    const c = rows.find((r) => r.id === 'r0-endpoint')!.value!;
    const a = rows.find((r) => r.id === 'r0-endpoint-arrhenius')!.value!;
    // RE-PINNED (OPEN_WORK.md E8, firmware 0.40.0): on the linear scale the same two resistances read 32.88 %
    // (CDR) against -2.39 % (Arrhenius: past twice R_new, unclamped on this screen), a 35.3-point gap - the
    // linear scale stretches the same R25 difference (1/0.4941 - 1/0.5984 of R_new) into more points.
    expect(c).toBeCloseTo(32.88, 1);
    expect(a).toBeCloseTo(-2.39, 1);
    expect(c - a).toBeCloseTo(100 * (resistanceAt25C(0.0062, 38) - resistanceAt25C_Cdr(0.0062, 38)) / (2.268 / 600), 6);
  });

  test('the Arrhenius row is absent-safe when the caller does not pass the CDR value', () => {
    // r0At25Cdr is optional: a call site that passes only the Arrhenius value
    // gets a null primary (never NaN) and still gets the Arrhenius row.
    const rows = sohMethods({ r0At25: 0.006, ratedCca: 600, measuredCca: null });
    expect(rows.find((r) => r.id === 'r0-endpoint')!.value).toBeNull();
    // E8: 100 (2 - 6.0/3.78) = 41.3 % (63 % as the D3 ratio).
    expect(rows.find((r) => r.id === 'r0-endpoint-arrhenius')!.value).toBeCloseTo(41.3, 0);
  });
});

describe('TEM-9: R25 on the lagged board temperature is a labelled, non-primary estimate (B3.3)', () => {
  test('its label and caption, and it never leads', () => {
    const rows = tempMethods({ r0Raw: 0.0062, tempC: 38, lagTempC: 32 });
    const lag = rows.find((r) => r.id === 'temp-lag3h')!;
    expect(lag.label).toBe('R25 on lagged board temperature (3 h), estimate');
    expect(lag.caveat).toMatch(/unvalidated against a battery-case sensor/i);
    expect(lag.primary).toBeUndefined();
    expect(lag.value).toBeCloseTo(resistanceAt25C_Cdr(0.0062, 32) * 1000, 9);
  });
  test('no lagged temperature (refused by B3.5, or not passed): no value, never the board reading', () => {
    expect(tempMethods({ r0Raw: 0.0062, tempC: 38 }).find((r) => r.id === 'temp-lag3h')!.value).toBeNull();
    expect(tempMethods({ r0Raw: 0.0062, tempC: 38, lagTempC: null }).find((r) => r.id === 'temp-lag3h')!.value).toBeNull();
  });
  test('[source] the headline path does not import the lagged estimate (computeSoh never sees it)', () => {
    const fs = require('fs');
    for (const f of ['src/domain/sohEstimation.ts', 'src/state/fleetHealth.ts', 'src/domain/wearTrend.ts']) {
      expect([f, /batteryTemp/.test(fs.readFileSync(require.resolve(`../${f}`), 'utf8'))]).toEqual([f, false]);
    }
  });
});

describe('the Arrhenius rows in sohMethods carry the same rejected label (SOH-6)', () => {
  test('r0-endpoint-arrhenius', () => {
    const r = sohMethods({ r0At25: 0.006, r0At25Cdr: 0.005, ratedCca: 600, measuredCca: null }).find((x) => x.id === 'r0-endpoint-arrhenius')!;
    expect(r.label).toMatch(/Arrhenius \(beta 1500 K\) - rejected by this battery's data/);
    expect(r.caveat).toMatch(/13\.7 %/);
  });
});
