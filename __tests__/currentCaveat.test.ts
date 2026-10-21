/**
 * The offset caption (B3.4, plan TEM-6(3)): every drift and offset sentence is
 * generated from bands.ts currentOffsetBandA at the latest board temperature,
 * "can be out by up to N mA either way at the current temperature (about P
 * points a day of this battery)", P = 100 x U x 24 / ratedAh; a zeroed board
 * without itc keeps a drift caveat. Before, the captions said "200 mA", "a
 * few percent a day" and "8 % of 64 Ah" - three figures for one quantity.
 *
 * All cases are [synthetic] arithmetic checks of the band formula (plan 4.5).
 */
import {
  currentCaveat, fmtChargeAh, isZeroed, offsetFigure, offsetSentence, zeroDriftCaveat,
} from '../src/domain/currentCaveat';
import { currentOffsetBandA } from '../src/domain/bands';

const A733 = '441d644f733a';
const in733a = { cal: { shuntMicroOhm: 100, deviceId: A733 } };

describe('the unzeroed caveat, generated from the band', () => {
  it('733a at 25 °C: 375 mA either way, 18 points a day of a 50 Ah battery', () => {
    const s = currentCaveat(0, { ...in733a, tempC: 25, ratedAh: 50 })!;
    expect(s).toBe("This monitor's current channel has never been zeroed, so amps and amp-hours can be out by up to 375 mA either way at the current temperature (25 °C) (about 18 points a day of this battery). Run the zero with the vehicle cable off the busbar.");
  });

  it('follows the temperature: 435 mA at 30 °C (21 points), 555 mA at 40 °C', () => {
    expect(currentCaveat(0, { ...in733a, tempC: 30, ratedAh: 50 })).toMatch(/up to 435 mA either way .* \(about 21 points a day/);
    expect(currentCaveat(0, { ...in733a, tempC: 40 })).toMatch(/up to 555 mA either way at the current temperature \(40 °C\)\./);
  });

  it('scales with 1/shunt and with 1/Ah', () => {
    const a100 = offsetFigure(0, { cal: { shuntMicroOhm: 100, deviceId: A733 }, tempC: 30, ratedAh: 50 });
    const a200 = offsetFigure(0, { cal: { shuntMicroOhm: 200, deviceId: A733 }, tempC: 30, ratedAh: 100 });
    expect(a200.a * 2).toBeCloseTo(a100.a, 12);
    expect(a200.pointsPerDay! * 4).toBeCloseTo(a100.pointsPerDay!, 9);
  });

  it('with no temperature it takes the band\'s invalid-temperature figure (|ΔT| = 35 °C)', () => {
    const s = currentCaveat(null, in733a)!;
    expect(s).toMatch(/up to 795 mA either way at an unknown board temperature\./);   // (37.5 + 1.2 x 35) µV / 100 µΩ
    // At least as wide as any board temperature from -10 to 60 °C (|T - 25| <= 35).
    for (const t of [-10, 0, 25, 60]) expect(offsetFigure(0, in733a).a).toBeGreaterThanOrEqual(offsetFigure(0, { ...in733a, tempC: t }).a);
    // A board outside the offset fit, no shunt reported: the C10 envelope and the ADC typical at k = 2.
    expect(currentCaveat(0)).toMatch(/up to 2\.07 A either way at an unknown board temperature/);
  });

  it('treats unknown as unzeroed, keeps the remedy, and is null once zeroed', () => {
    for (const z of [0, null, undefined, false]) {
      const s = currentCaveat(z)!;
      expect(s).toMatch(/never been zeroed/);
      expect(s).toMatch(/cable off the busbar/);
      expect(s).not.toMatch(/200 mA|few percent|8 ?%/);
    }
    expect(currentCaveat(1)).toBeNull();
    expect(currentCaveat(true, { ...in733a, tempC: 30 })).toBeNull();
    expect(isZeroed(1)).toBe(true);
    expect(isZeroed(null)).toBe(false);
  });

  it('the figure is the band, exactly', () => {
    for (const t of [0, 19.8, 25, 33.3, 60]) {
      const want = currentOffsetBandA({ zeroed: false, shuntMicroOhm: 100, deviceId: A733 }, t).a;
      expect(offsetFigure(0, { ...in733a, tempC: t }).a).toBeCloseTo(want, 12);
    }
    expect(offsetSentence(0, { ...in733a, tempC: 25 })).toBe('can be out by up to 375 mA either way at the current temperature (25 °C)');
  });
});

describe('a zeroed board without itc keeps a drift caveat', () => {
  const cal = { zeroed: true, zeroTempC: 30, shuntMicroOhm: 100, itcCountsPerC: null, deviceId: A733 };

  it('"zeroed at X °C; drifts about 12 mA per °C away from it until the temperature coefficient is set"', () => {
    const s = zeroDriftCaveat(cal, 31)!;
    expect(s).toMatch(/^Zeroed at 30 °C; the current channel drifts about 12 mA per °C away from it until the temperature coefficient is set\./);
    expect(s).toMatch(/up to 62 mA either way at the current temperature \(31 °C\)/);      // (5.0 + 1.2) µV / 100 µΩ
  });

  it('the slope is the band\'s: 1/shunt, and the C10 envelope outside the fit', () => {
    expect(zeroDriftCaveat({ ...cal, shuntMicroOhm: 200 }, 31)).toMatch(/about 6 mA per °C/);
    expect(zeroDriftCaveat({ ...cal, deviceId: 'aabbccddeeff' }, 31)).toMatch(/about 43 mA per °C/);
  });

  it('a zero temperature that was not recorded cannot be credited', () => {
    const s = zeroDriftCaveat({ ...cal, zeroTempC: null }, 31)!;
    expect(s).toMatch(/zero temperature was not recorded, so the zero cannot be credited/);
    expect(s).toMatch(/up to 447 mA either way/);                         // banded as no zero: (37.5 + 1.2 x 6) µV / 100 µΩ
  });

  it('is null for an unzeroed board and once itc is applied', () => {
    expect(zeroDriftCaveat({ ...cal, zeroed: false }, 31)).toBeNull();
    expect(zeroDriftCaveat(null, 31)).toBeNull();
    expect(zeroDriftCaveat({ ...cal, itcCountsPerC: 77 }, 31)).toBeNull();
  });
});

describe('amp-hour precision', () => {
  it('fmtChargeAh gives one decimal unzeroed and two zeroed', () => {
    expect(fmtChargeAh(0.0667, 0)).toBe('0.1');
    expect(fmtChargeAh(0.0667, 1)).toBe('0.07');
    expect(fmtChargeAh(0.0667, null)).toBe('0.1');
    expect(fmtChargeAh(-1.234, true)).toBe('-1.23');
  });
});
