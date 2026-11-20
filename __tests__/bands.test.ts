/**
 * The band catalogue (B1.5, plan 4.5): hand-computed and worked examples, the
 * cross-board offset pin, and the C7 / C10 / C11 amendments.
 *
 * LABELS. Every real-data number below is either
 *  - an IN-SAMPLE REGRESSION PIN (the constant was derived from the same
 *    data; it guards against drift, it is not accuracy evidence), or
 *  - a CROSS-BOARD check (a constant fitted on 733a judged against the
 *    Falcon's own fit).
 * No row here is quoted as accuracy.
 */
import { Chemistry } from '../src/device/contract';
import { ocvFromSoc, socFromOcv } from '../src/domain/chemistry';
import {
  ampsTerms, bandVerdict, beyond12hTerm, capacityFactor, cdrCurveUncertainty, chemistryTableTerm, counterTerms,
  crankRTerms, currentOffsetBandA, impliedCcaRange, medianInterval, settlingBoundV, settlingTerm, sohTerms,
  socFromVoltsBand, tempcoTerm, voltsTerms, type CounterArgs, type OffsetCal,
} from '../src/domain/bands';
import {
  BEYOND_12H_V, CAPACITY_FACTOR_KNOTS, EMA_LAG_V, OCV_BOX, OFFSET_DRIFT_OUTSIDE_FIT_UV_PER_C, OFFSET_FITS, PROVENANCE,
  REST_CAP_H, SETTLING_HORIZON_H, SETTLING_KNOTS, SETTLING_OWN_FACTOR,
} from '../src/domain/provenance';
import { combine, qualify, type Band } from '../src/domain/qualifier';
import { cdrTempFactor } from '../src/domain/sohEstimation';

const D733A = '441d644f733a';
const D7402 = '441d644f7402';
const sumGroup = (b: Band, group: string) => b.terms.filter((t) => t.group === group).reduce((s, t) => s + t.lo, 0);
const merge = (...bs: Band[]): Band => ({ terms: bs.flatMap((x) => x.terms), caps: [...new Set(bs.flatMap((x) => x.caps))] });

describe('settling to 12 h (OCV-1, D25)', () => {
  test('the knots, exactly, at each knot', () => {
    SETTLING_KNOTS.hours.forEach((h, i) => expect(settlingBoundV(h)).toBeCloseTo(SETTLING_KNOTS.mV[i] / 1000, 12));
    // 11 h raised 25 -> 27 mV by B2.1 (1.25 x the 21.33 mV EMA maximum at 11 h; derivations.backtest.test.ts).
    expect(SETTLING_KNOTS.mV).toEqual([313, 282, 212, 150, 100, 52, 27, 0]);
  });
  test('linear between knots, never below the 25 mV/h rate bound, 0 from 12 h', () => {
    expect(settlingBoundV(3)).toBeCloseTo((282 + 212) / 2 / 1000, 12);
    for (let h = 65 / 60; h < 12; h += 0.05) expect(settlingBoundV(h)).toBeGreaterThanOrEqual(0.025 * (12 - h) - 1e-12);
    expect(settlingBoundV(12)).toBe(0);
    expect(settlingBoundV(30)).toBe(0);
  });
  test('stop unknown: the largest knot; under 65 min: withheld by cap', () => {
    expect(settlingBoundV(null)).toBe(0.313);
    expect(settlingBoundV(NaN)).toBe(0.313);
    expect(settlingTerm(0.5).caps).toContain('settling-under-65min');
    expect(qualify('charge_pct', 80, [], settlingTerm(0.5).caps).tier).toBe('withheld');
    // Unknown stop: the largest knot applies and a figure is still possible (plan 4.5), capped by both rest caps.
    expect(settlingTerm(null).caps).toEqual(['rest-under-12h', 'rest-under-24h']);
    expect(settlingTerm(null).terms[0].lo).toBe(0.313);
    expect(settlingTerm(13).caps).toEqual(['rest-under-24h']);
    expect(settlingTerm(25).caps).toEqual([]);
    expect(settlingTerm(5).caps).toEqual(['rest-under-12h', 'rest-under-24h']);
  });
  test('per battery it only adapts upward', () => {
    const lower = [{ h: 4, maxV: 0.05 }];
    const higher = [{ h: 4, maxV: 0.2 }];
    expect(settlingBoundV(4, lower)).toBeCloseTo(0.212, 12);
    expect(settlingBoundV(4, higher)).toBeCloseTo(0.25, 12);
    for (let h = 1.1; h < 12; h += 0.1) expect(settlingBoundV(h, higher)).toBeGreaterThanOrEqual(settlingBoundV(h) - 1e-12);
  });
  test('[IN-SAMPLE REGRESSION PIN] each knot >= 1.25 x the max EMA(h) - V12 over 733a\'s 13 primary rests', () => {
    // Recomputed by B1.5 from analysis2/dataset/rests.json (primary_set,
    // horizons[h].ema_v - horizons['12h'].v): 65 min, 2, 4, 6, 8 h. The knots
    // were derived from these same rests, so this only guards against a knot
    // being lowered below its own derivation (C12); B2.1 adds LOO.
    const observedMaxMv = [250.2, 225.3, 169.5, 113.7, 76.6];
    observedMaxMv.forEach((mv, i) => expect(SETTLING_KNOTS.mV[i]).toBeGreaterThanOrEqual(1.25 * mv));
  });
  test('[IN-SAMPLE REGRESSION PIN] the EMA lag >= 1.25 x the max EMA(12 h) - V(12 h) over the same rests', () => {
    // Recomputed by the B1.5 review fix from analysis2/dataset/rests.json
    // (primary_set, the 13 rests reaching 12 h, horizons['12h'].ema_v - v):
    // max 3.24 mV. Derived from the same rests: an identity guard (C12), not LOO.
    expect(EMA_LAG_V).toBeGreaterThanOrEqual(1.25 * 3.24e-3);
    expect(EMA_LAG_V).toBe(0.0041);
  });
});

describe('beyond 12 h, volts, tempco, chemistry', () => {
  test('beyond 12 h: one-sided low 162 mV, group relaxation, unresolved, cap unresolved-term', () => {
    const b = beyond12hTerm();
    expect(b.terms).toEqual([expect.objectContaining({ id: 'relax-beyond-12h', lo: 0.162, hi: 0, group: 'relaxation', resolved: false })]);
    expect(b.caps).toEqual(['unresolved-term']);
    expect(BEYOND_12H_V).toBeGreaterThanOrEqual(1.25 * (0.148 - 0.019));
  });
  test('volts: ±0.5 % uncalibrated with its cap, ±0.16 % calibrated, EMA lag one-sided low 4.1 mV', () => {
    const u = voltsTerms({ voltsCalibrated: false, volts: 12.6, isEma: true });
    expect(u.terms[0]).toEqual(expect.objectContaining({ id: 'v-gain-uncal', lo: 0.063, hi: 0.063 }));
    expect(u.terms[1]).toEqual(expect.objectContaining({ id: 'ema-lag', lo: 0.0041, hi: 0 }));
    expect(u.caps).toEqual(['uncalibrated-volts']);
    const c = voltsTerms({ voltsCalibrated: true, volts: 12.6, isEma: false });
    expect(c.terms).toHaveLength(1);
    expect(c.terms[0].lo).toBeCloseTo(0.02016, 12);
    expect(c.caps).toEqual([]);
  });
  test('tempco: corners of K in [0, 4.3] mV/°C and the gap box', () => {
    // 25 °C board, 6 h or more: delta = K x gap, gap in [-10, +4].
    const late = tempcoTerm(25, 8).terms[0];
    expect(late.lo).toBeCloseTo(0.0043 * 4, 12);
    expect(late.hi).toBeCloseTo(0.0043 * 10, 12);
    // Early box [-24, +8] is wider; an unknown stop takes it.
    const early = tempcoTerm(25, 1).terms[0];
    expect(early.lo).toBeCloseTo(0.0043 * 8, 12);
    expect(early.hi).toBeCloseTo(0.0043 * 24, 12);
    expect(tempcoTerm(25, null).terms[0]).toEqual(early);
    // A hot board: corrected value reads high when the battery is warmer than 1.3 mV/°C assumes.
    const hot = tempcoTerm(45, 12).terms[0];
    expect(hot.lo).toBeCloseTo(0.0043 * (49 - 25) - 0.0013 * 20, 12);
    expect(hot.hi).toBeCloseTo(0.0013 * 20, 12);
    expect(tempcoTerm(null, 12)).toEqual({ terms: [], caps: ['temperature-invalid'] });
  });
  test('chemistry table: flooded 0, EFB ±30, AGM ±50, Gel ±50 mV', () => {
    expect(chemistryTableTerm(Chemistry.Flooded).terms[0].lo).toBe(0);
    expect(chemistryTableTerm(Chemistry.EFB).terms[0].lo).toBe(0.03);
    expect(chemistryTableTerm(Chemistry.AGM).terms[0].hi).toBe(0.05);
    expect(chemistryTableTerm(Chemistry.Gel).terms[0].id).toBe('ocv-table-gel');
    expect(() => chemistryTableTerm(7 as Chemistry)).toThrow(RangeError);
  });
});

describe('socFromVoltsBand', () => {
  test('worked example: 12.62 V, 45 °C, uncalibrated, flooded, 12 h or more after the stop -> Rough', () => {
    const v = merge(voltsTerms({ voltsCalibrated: false, volts: 12.62, isEma: false }), settlingTerm(12),
      beyond12hTerm(), tempcoTerm(45, 12));
    const r = socFromVoltsBand(12.62, v, Chemistry.Flooded, 45);
    // The low side includes the relaxation term (now 162 mV).
    const relax = r.constituents.filter((t) => t.group === 'relaxation').reduce((s, t) => s + t.lo, 0);
    expect(relax).toBeCloseTo(0.162, 12);
    const uLo = Math.sqrt(0.162 ** 2 + (0.005 * 12.62) ** 2 + (0.0043 * 24 - 0.026) ** 2);
    expect(r.value).toBeCloseTo(100 * socFromOcv(12.62, Chemistry.Flooded, 45), 12);
    expect(r.terms).toHaveLength(1);
    expect(r.terms[0].id).toBe('ocv-band');
    expect(r.terms[0].resolved).toBe(false);
    expect(r.terms[0].lo).toBeCloseTo(r.value! - 100 * socFromOcv(12.62 - uLo, Chemistry.Flooded, 45), 9);
    const q = qualify('charge_pct', r.value, r.terms, r.caps);
    expect(q.tier).toBe('rough');
    expect(r.caps).toEqual(expect.arrayContaining(['uncalibrated-volts', 'unresolved-term', 'rest-under-24h']));
    // About 23.5 points low, about 7 high (saturating at 100 %).
    expect(r.terms[0].lo).toBeGreaterThan(20);
    expect(r.terms[0].lo).toBeLessThanOrEqual(30);
  });
  test('the band is exact through the non-linear table (not slope x U)', () => {
    const t = { id: 'v-gain-uncal' as const, label: 't', kind: 'bound' as const, lo: 0.1, hi: 0.1, resolved: true };
    // Straddling the 12.24/12.45 knot: segment slopes differ, so lo != hi.
    const r = socFromVoltsBand(12.45, { terms: [t], caps: [] }, Chemistry.Flooded, 25);
    expect(r.terms[0].lo).toBeCloseTo(75 - 100 * socFromOcv(12.35, Chemistry.Flooded), 9);
    expect(r.terms[0].hi).toBeCloseTo(100 * socFromOcv(12.55, Chemistry.Flooded) - 75, 9);
    expect(r.terms[0].lo).not.toBeCloseTo(r.terms[0].hi, 3);
  });
  test('C11: with a domain, a data-fit constituent outside its box caps at Rough', () => {
    const v = merge(voltsTerms({ voltsCalibrated: true, volts: 12.5, isEma: true }), settlingTerm(30), tempcoTerm(30, 30));
    const inside = socFromVoltsBand(12.5, v, Chemistry.Flooded, 30, { tempC: 30, device: D733A, cca: 640, ah: 50, chem: Chemistry.Flooded });
    expect(inside.caps).not.toContain('outside-validated-domain');
    for (const ctx of [{ tempC: 10 }, { device: D7402 }, { cca: 800 }, { ah: 70 }, { chem: Chemistry.AGM }]) {
      const out = socFromVoltsBand(12.5, v, Chemistry.Flooded, 30, { tempC: 30, device: D733A, cca: 640, ah: 50, chem: Chemistry.Flooded, ...ctx });
      expect(out.caps).toContain('outside-validated-domain');
      expect(qualify('charge_pct', out.value, out.terms, out.caps).tier).toBe('rough');
    }
  });
  test('an invalid temperature refuses the percentage (D6)', () => {
    const r = socFromVoltsBand(12.5, { terms: [], caps: [] }, Chemistry.Flooded, null);
    expect(r.value).toBeNull();
    expect(r.caps).toContain('temperature-invalid');
    expect(qualify('charge_pct', r.value, r.terms, r.caps).tier).toBe('withheld');
  });
  test('it takes a Band only: a bare Term[] would drop its caps, so it throws', () => {
    const v = merge(voltsTerms({ voltsCalibrated: false, volts: 12.5, isEma: false }), settlingTerm(3));
    expect(() => socFromVoltsBand(12.5, v.terms as unknown as Band, Chemistry.Flooded, 25)).toThrow(TypeError);
    // Passed as a Band, the caps survive.
    expect(socFromVoltsBand(12.5, v, Chemistry.Flooded, 25).caps).toEqual(expect.arrayContaining(['uncalibrated-volts', 'rest-under-12h']));
  });
  test('C11: the ocv-band term carries OCV_BOX, so qualify\'s own domain check catches it', () => {
    expect(PROVENANCE['ocv-band'].validated).toBe(OCV_BOX);
    const v = merge(voltsTerms({ voltsCalibrated: true, volts: 12.5, isEma: false }), settlingTerm(30), tempcoTerm(30, 30));
    const r = socFromVoltsBand(12.5, v, Chemistry.Flooded, 30); // no domain given here
    const inside = { tempC: 30, device: D733A, cca: 640, ah: 50, chem: Chemistry.Flooded };
    expect(qualify('charge_pct', r.value, r.terms, r.caps, { domain: inside }).caps).not.toContain('outside-validated-domain');
    const out = qualify('charge_pct', r.value, r.terms, r.caps, { domain: { ...inside, device: D7402 } });
    expect(out.caps).toContain('outside-validated-domain');
    expect(out.tier).toBe('rough');
  });
});

describe('current offset (D23 with C10)', () => {
  const cal = (over: Partial<OffsetCal> = {}): OffsetCal => ({ shuntMicroOhm: 100, zeroed: false, zeroTempC: null, deviceId: D733A, ...over });
  test('unzeroed, in the fit: (37.5 + 1.2 |T - 25|) µV / R', () => {
    expect(currentOffsetBandA(cal(), 25).a).toBeCloseTo(0.375, 12);
    expect(currentOffsetBandA(cal(), 30).a).toBeCloseTo(0.435, 12);
    expect(currentOffsetBandA(cal(), -20).a).toBeCloseTo((37.5 + 1.2 * 45) / 100, 12);
    expect(currentOffsetBandA(cal(), 30).caps).toEqual(['unzeroed-current']);
  });
  test('a board outside the two-board fit takes the datasheet envelope and the cap (C10)', () => {
    const b = currentOffsetBandA(cal({ deviceId: 'aabbccddeeff' }), 30);
    expect(OFFSET_DRIFT_OUTSIDE_FIT_UV_PER_C).toBeCloseTo((300 - 20) / 65 + 0.03, 12);
    expect(OFFSET_DRIFT_OUTSIDE_FIT_UV_PER_C).toBeGreaterThan(1.25 * 1.18);
    // The ADC typical (17.5 µV, no published maximum) is taken at k = 2 for a board outside the fit: 20 + 35 µV.
    expect(b.a).toBeCloseTo((20 + 2 * 17.5 + OFFSET_DRIFT_OUTSIDE_FIT_UV_PER_C * 5) / 100, 12);
    expect(b.parts.find((p) => p.id === 'offset-adc-max')!.uV).toBeCloseTo(35, 12);
    expect(b.caps).toEqual(expect.arrayContaining(['outside-validated-domain', 'unzeroed-current']));
    expect(b.parts.map((p) => p.id)).toContain('offset-drift-envelope');
    // In the fit the field data cover the typical: 17.5 µV.
    expect(currentOffsetBandA(cal(), 30).parts.find((p) => p.id === 'offset-adc-max')!.uV).toBeCloseTo(17.5, 12);
  });
  test('zeroed: 5.0 µV floor plus drift from T0; with itc the 0.24 µV/°C residual', () => {
    expect(currentOffsetBandA(cal({ zeroed: true, zeroTempC: 20 }), 30).a).toBeCloseTo((5 + 1.2 * 10) / 100, 12);
    const itc = cal({ zeroed: true, zeroTempC: 20, itcCountsPerC: 77, deviceId: 'aabbccddeeff' });
    expect(currentOffsetBandA(itc, 30).a).toBeCloseTo((5 + 0.24 * 10) / 100, 12);
    expect(currentOffsetBandA(itc, 30).caps).toEqual([]);
    // Zeroed but T0 unknown: the unzeroed formula, AND the unzeroed cap (B1.5
    // review: banded as no zero, so capped as none - it could otherwise reach
    // Good once the shunt is verified).
    expect(currentOffsetBandA(cal({ zeroed: true, zeroTempC: null }), 30).a).toBeCloseTo(0.435, 12);
    expect(currentOffsetBandA(cal({ zeroed: true, zeroTempC: null }), 30).caps).toEqual(['unzeroed-current']);
    expect(currentOffsetBandA(cal({ zeroed: true, zeroTempC: 20 }), 30).caps).not.toContain('unzeroed-current');
    const verifiedNoT0 = ampsTerms(cal({ zeroed: true, zeroTempC: null, shuntVerified: true }), 30, -10);
    expect(qualify('amps', -10, verifiedNoT0.terms, verifiedNoT0.caps).tier).not.toBe('good');
    expect(verifiedNoT0.caps).toContain('unzeroed-current');
  });
  test('itc applied but the temperature invalid: the FULL drift slope x 35, not the 0.24 residual (B3.2, from the B3.6 review)', () => {
    // The board applies itc x (T - T0) from the temperature it reads; with none usable it holds the zero
    // from the last good temperature, so the error is the full drift: 1.2 µV/°C x 35 = 42 µV (420 mA at
    // 100 µΩ), not 0.24 x 35 = 8.4 µV. Only widens.
    const itc = cal({ zeroed: true, zeroTempC: 20, itcCountsPerC: 77, deviceId: 'aabbccddeeff' });
    const b = currentOffsetBandA(itc, null);
    const drift = b.parts.find((p) => p.id === 'offset-drift-field')!;
    expect(drift.uV).toBeGreaterThanOrEqual(42 - 1e-9);
    expect(drift.uV).toBeCloseTo(1.2 * 35, 12);
    expect(b.parts.map((p) => p.id)).not.toContain('offset-itc-residual');
    expect(b.a).toBeCloseTo((5 + 42) / 100, 12);
    expect(b.caps).toContain('temperature-invalid');
    // With a measured temperature the residual applies, as before (control).
    expect(currentOffsetBandA(itc, 30).parts.map((p) => p.id)).toContain('offset-itc-residual');
    // Widening only: the invalid-temperature band is at least the valid one at any measured temperature in -20..60 °C.
    for (let t = -20; t <= 60; t += 5) expect(b.a).toBeGreaterThanOrEqual(currentOffsetBandA(itc, t).a);
  });
  test('temperature invalid: |ΔT| = 35 and the cap; temperature outside 19.8-60 °C: the cap', () => {
    const b = currentOffsetBandA(cal(), null);
    expect(b.a).toBeCloseTo((37.5 + 1.2 * 35) / 100, 12);
    expect(b.caps).toContain('temperature-invalid');
    expect(currentOffsetBandA(cal(), 19.7).caps).toContain('outside-validated-domain');
    expect(currentOffsetBandA(cal(), 19.8).caps).not.toContain('outside-validated-domain');
  });
  test('no shunt reported: 100 µΩ and the cap', () => {
    const b = currentOffsetBandA(cal({ shuntMicroOhm: null }), 25);
    expect(b.a).toBeCloseTo(0.375, 12);
    expect(b.caps).toContain('unverified-shunt');
    expect(currentOffsetBandA(cal({ shuntMicroOhm: 250 }), 25).a).toBeCloseTo(0.15, 12);
  });
  test('[CROSS-BOARD] both boards\' fitted unzeroed offsets lie inside the band at every T in 19.8-60 °C', () => {
    // Fit coefficients entered as constants (provenance OFFSET_FITS); B2.1
    // recomputes them from the fixture. 733a's slope CI is what set 1.2 µV/°C
    // (in-sample for 733a); the Falcon's fit is the cross-board check.
    for (const [dev, f] of Object.entries(OFFSET_FITS)) {
      for (let t = 19.8; t <= 60.0001; t += 0.1) {
        const fitted = Math.abs(f.interceptA + f.slopeAPerC * t);
        expect(fitted).toBeLessThanOrEqual(currentOffsetBandA(cal({ deviceId: dev }), t).a);
      }
    }
    expect(Object.keys(OFFSET_FITS).sort()).toEqual([D733A, D7402]);
  });
  test('amps terms: offset parts in group offset, gain 3 % (2 % once verified)', () => {
    const a = ampsTerms(cal(), 25, -10);
    expect(sumGroup(a, 'offset')).toBeCloseTo(0.375, 12);
    expect(a.terms.find((t) => t.id === 'current-gain')!.lo).toBeCloseTo(0.3, 12);
    expect(a.caps).toEqual(expect.arrayContaining(['unzeroed-current', 'unverified-shunt']));
    expect(ampsTerms(cal({ shuntVerified: true }), 25, -10).terms.find((t) => t.id === 'current-gain')!.lo).toBeCloseTo(0.2, 12);
  });
});

describe('counter terms (SOC-6)', () => {
  const base = (over: Partial<CounterArgs> = {}): CounterArgs => ({
    intervals: [{ dtS: 86400, tC: 30 }], chargeAh: 0, dischargeAh: 0, netDeltaPct: 0, ratedAh: 50,
    capacitySource: 'rated', cal: { shuntMicroOhm: 100, zeroed: false, zeroTempC: null, deviceId: D733A },
    selfCurrentSet: false, shuntVerified: false, tMinC: 30, faultInWindow: false, ...over,
  });
  test('worked example: unzeroed, 30 °C, 24 h, 50 Ah -> offset 20.9 points', () => {
    const b = counterTerms(base());
    expect(sumGroup(b, 'offset')).toBeCloseTo((37.5 + 6) / 100 * 24 / 50 * 100, 9);
    expect(sumGroup(b, 'offset')).toBeCloseTo(20.88, 2);
    expect(b.caps).toEqual(expect.arrayContaining(['unzeroed-current', 'unverified-shunt', 'no-skill-vs-baseline']));
    expect(b.caps).not.toContain('outside-validated-domain');
  });
  test('a board outside the fit: 36.8 points and Rough (C10; ADC typical at k = 2)', () => {
    const b = counterTerms(base({ cal: { shuntMicroOhm: 100, zeroed: false, zeroTempC: null, deviceId: 'aabbccddeeff' } }));
    expect(sumGroup(b, 'offset')).toBeCloseTo((20 + 35 + OFFSET_DRIFT_OUTSIDE_FIT_UV_PER_C * 5) / 100 * 24 / 50 * 100, 9);
    expect(sumGroup(b, 'offset')).toBeCloseTo(36.81, 2);
    expect(b.caps).toContain('outside-validated-domain');
  });
  test('self-current one-sided until measured, gain on throughput, efficiency on charge', () => {
    const b = counterTerms(base({ chargeAh: 10, dischargeAh: 5 }));
    const self = b.terms.find((t) => t.id === 'self-current')!;
    expect([self.lo, self.hi]).toEqual([0.03 * 24 / 50 * 100, 0]);
    expect(b.terms.find((t) => t.id === 'current-gain')!.lo).toBeCloseTo(0.03 * 15 / 50 * 100, 12);
    expect(b.terms.find((t) => t.id === 'charge-eff')!.lo).toBeCloseTo(0.1 * 10 / 50 * 100, 12);
    const m = counterTerms(base({ selfCurrentSet: true, shuntVerified: true, chargeAh: 10, dischargeAh: 5 }));
    expect(m.terms.find((t) => t.id === 'self-current')!.hi).toBeCloseTo(0.003 * 24 / 50 * 100, 12);
    expect(m.terms.find((t) => t.id === 'current-gain')!.lo).toBeCloseTo(0.02 * 15 / 50 * 100, 12);
    expect(m.caps).not.toContain('unverified-shunt');
  });
  test('capacity: a discharge counted on [0.60, 1.05] x rated widens the low side most', () => {
    const t = counterTerms(base({ netDeltaPct: -10 })).terms.find((x) => x.id === 'capacity')!;
    expect(t.lo).toBeCloseTo(10 * (1 / 0.6 - 1), 12);
    expect(t.hi).toBeCloseTo(10 * (1 - 1 / 1.05), 12);
    const c = counterTerms(base({ netDeltaPct: 10, capacitySource: 'cca', ratedAh: 64 }));
    expect(c.terms.find((x) => x.id === 'capacity')!.hi).toBeCloseTo(10 * (1 / 0.5 - 1), 12);
    expect(c.caps).toContain('capacity-from-cca');
    const none = counterTerms(base({ capacitySource: 'none', ratedAh: null }));
    expect(none.caps).toContain('no-rating');
    expect(qualify('charge_pct', 50, none.terms, none.caps).tier).toBe('withheld');
  });
  test('C7: -1.0 A for 3600 s with no valid temperature: point -2.0 points, band floor uses capacityFactor(-20 °C)', () => {
    const b = counterTerms(base({ intervals: [{ dtS: 3600, tC: null }], dischargeAh: 1, netDeltaPct: -2.0, tMinC: null }));
    const cold = b.terms.find((t) => t.id === 'capacity-cold')!;
    expect(capacityFactor(-20)).toBe(0.6);
    expect(cold.lo).toBeCloseTo(0.5 * (1 - 0.6) * 2, 12);
    expect(b.caps).toContain('temperature-invalid');
    const q = qualify('charge_pct', 80 - 2.0, b.terms, b.caps);
    expect(q.value).toBe(78);
    expect(q.lo!).toBeLessThanOrEqual(78 - 0.4);
    expect(q.tier).not.toBe('confirmed');
  });
  test('outside-validated-domain when more than 25 % of the time is below 19.8 °C, above 60 °C or invalid', () => {
    const iv = (cold: number) => [{ dtS: 3600 * cold, tC: 15 }, { dtS: 3600 * (100 - cold), tC: 30 }];
    expect(counterTerms(base({ intervals: iv(25) })).caps).not.toContain('outside-validated-domain');
    expect(counterTerms(base({ intervals: iv(26) })).caps).toContain('outside-validated-domain');
  });
  test('fault in window withholds; no skill vs baseline caps at Estimated', () => {
    const b = counterTerms(base({ faultInWindow: true }));
    expect(qualify('charge_pct', 50, b.terms, b.caps).tier).toBe('withheld');
    expect(counterTerms(base()).caps).toContain('no-skill-vs-baseline');
  });
});

describe('health, cranks, end of life', () => {
  // ⚠️ RE-PINNED (OPEN_WORK.md E8, firmware 0.40.0). The D3 worked example is kept on form: 'ratio' - the same
  // arithmetic the implied-CCA comparison row still uses - and restated for the published linear form below.
  test('worked example, D3 ratio form: 733a rated-basis ratio 0.648 -> derate lo 0.108, hi 0.123', () => {
    const b = sohTerms({ form: 'ratio', precisionLo: 0.62, precisionHi: 0.67, value: 0.648, basis: 'rated', ratedCcaSource: 'user', chem: Chemistry.Flooded, crankTemps: [30, 35, 40], ratedCca: 640, ratedAh: 50, deviceId: D733A });
    const d = b.terms.find((t) => t.id === 'derate')!;
    expect(d.lo / 100).toBeCloseTo(0.108, 3);
    expect(d.hi / 100).toBeCloseTo(0.1234, 3);
    expect(b.caps).toEqual(['rated-basis']);
    expect(b.terms.find((t) => t.id === 'temp-curve')!.lo).toBeCloseTo(0.024 * 64.8, 9);
    // ⚠️ SUPERSEDES (B4.8, D1): health_pct failed B4.8's synthetic coverage bar at RSS (85.9 % of 248 in-box figures < 93 % over 512 LHS batteries; 90.3 % with the rested-start step drawn within one capture revision, 0.8-1.5 %), so it combines fully linearly (qualifier LINEAR_FALLBACK). The failure is conditional on that step (unmeasured above 1.5 % within one revision) together with the board-above-battery gap and the cold-curve variants: see the LINEAR_FALLBACK doc. SYNTHETIC; reversing it is Chris's call (D1).
    // Was 'estimated' (derate alone, 12.3 points, under the 15-point bar). Linear, derate 12.3 + temperature curve
    // 1.6 + precision (2 x 1.4) is over 15 points: Rough.
    expect(qualify('health_pct', 64.8, b.terms, b.caps).tier).toBe('rough');
  });
  test('worked example, linear form: the same resistance (ratio 0.648 = health 45.7 %) - derate -30.9/+24.7, withheld', () => {
    // rho = 1/0.648 = 1.543. R_ref moves by 0.42/d: health 2 - 1.543 x 1.2 at 0.35 and 2 - 1.543 x 0.84 at 0.50.
    // The same derate spread that was 10.8/12.3 points of the ratio is 30.9/24.7 points of linear health: with
    // the precision and the curve it is past the 30-point Rough bar, so 733a's rated-basis health is withheld.
    const L = (x: number) => 2 - 1 / x;
    const rho = 1 / 0.648;
    const b = sohTerms({ precisionLo: L(0.62), precisionHi: L(0.67), value: L(0.648), basis: 'rated', rho, ratedCcaSource: 'user', chem: Chemistry.Flooded, crankTemps: [30, 35, 40], ratedCca: 640, ratedAh: 50, deviceId: D733A });
    const d = b.terms.find((t) => t.id === 'derate')!;
    expect(d.lo / 100).toBeCloseTo(L(0.648) - (2 - rho * 0.42 / 0.35), 9);
    expect(d.hi / 100).toBeCloseTo((2 - rho * 0.42 / 0.50) - L(0.648), 9);
    expect(d.lo / 100).toBeCloseTo(0.3086, 3);
    expect(d.hi / 100).toBeCloseTo(0.2469, 3);
    expect(b.terms.find((t) => t.id === 'temp-curve')!.lo).toBeCloseTo(0.024 * rho * 100, 9);
    expect(qualify('health_pct', L(0.648) * 100, b.terms, b.caps).tier).toBe('withheld');
    // Without rho the edge value 2 - v is the same here (unclamped).
    const b2 = sohTerms({ precisionLo: L(0.62), precisionHi: L(0.67), value: L(0.648), basis: 'rated', ratedCcaSource: 'user', chem: Chemistry.Flooded, crankTemps: [30, 35, 40], ratedCca: 640, ratedAh: 50, deviceId: D733A });
    expect(b2.terms.find((t) => t.id === 'derate')!.lo).toBeCloseTo(d.lo, 9);
  });
  test('linear form at a clamp: terms keep the edge width, never collapsing to an exact 0 % or 100 % (code review)', () => {
    // 2.5 R_ref reads 0 %; its own rho would size every term to zero, so it is held to the edge (termRho, rho 2).
    const at = (v: number, rho?: number) => sohTerms({ precisionLo: v, precisionHi: v, value: v, basis: 'baseline', rho, ratedCcaSource: 'label', chem: Chemistry.Flooded, crankTemps: [30, 31], ratedCca: 640, ratedAh: 50, deviceId: D733A }).terms.find((t) => t.id === 'temp-curve')!;
    expect(at(0, 2.5).lo).toBe(0);
    expect(at(0, 2.5).hi).toBeCloseTo(4.8, 9);
    expect(at(0).hi).toBeCloseTo(4.8, 9);
    // 0.9 R_ref reads 100 %; held to rho 1, the low side keeps 2.4 points (the D3 ratio's v x f at 100 %).
    expect(at(1, 0.9).lo).toBeCloseTo(2.4, 9);
    expect(at(1, 0.9).hi).toBe(0);
  });
  test('catalogue rating, no rating, chemistry, crank temperatures (C11), single observation', () => {
    const base = { precisionLo: 0.7, precisionHi: 0.8, value: 0.75, basis: 'baseline' as const, ratedCcaSource: 'label' as const, chem: Chemistry.Flooded, crankTemps: [30, 31], ratedCca: 640, ratedAh: 50, deviceId: D733A };
    const cat = sohTerms({ ...base, ratedCcaSource: 'catalog-midpoint', groupRange: { ccaMin: 525, ccaMax: 800 } });
    // E8: (2 - v) x frac points on the linear scale (v x frac under the D3 ratio).
    expect(cat.terms.find((t) => t.id === 'catalog-rating')!.lo).toBeCloseTo((275 / 1325) * (2 - 0.75) * 100, 9);
    const noRange = sohTerms({ ...base, ratedCcaSource: 'catalog-midpoint' });
    expect(qualify('health_pct', 75, noRange.terms, noRange.caps).tier).toBe('withheld');
    expect(sohTerms({ ...base, ratedCcaSource: 'none' }).caps).toContain('no-rating');
    expect(sohTerms({ ...base, chem: Chemistry.AGM }).caps).toContain('outside-validated-domain');
    expect(sohTerms({ ...base, crankTemps: [20.9, 30] }).caps).toContain('outside-validated-domain');
    expect(sohTerms({ ...base, crankTemps: [21, 67] }).caps).toEqual([]);
    expect(sohTerms({ ...base, crankTemps: [null, 30] }).caps).toContain('temperature-invalid');
    expect(sohTerms({ ...base, crankTemps: [30] }).caps).toContain('single-observation');
  });
  test('C11: a rating, capacity or vehicle outside SOH_BOX caps at Rough; unknown counts as outside', () => {
    const base = { precisionLo: 0.7, precisionHi: 0.8, value: 0.75, basis: 'baseline' as const, ratedCcaSource: 'label' as const, chem: Chemistry.Flooded, crankTemps: [30, 31], ratedCca: 640, ratedAh: 50, deviceId: D733A };
    expect(sohTerms(base).caps).toEqual([]);
    for (const over of [{ ratedCca: 1000 }, { ratedAh: 70 }, { deviceId: D7402 }, { ratedCca: null }, { ratedAh: undefined }, { deviceId: null }]) {
      const s = sohTerms({ ...base, ...over });
      expect([over, s.caps]).toEqual([over, ['outside-validated-domain']]);
      expect(qualify('health_pct', 75, s.terms, s.caps).tier).toBe('rough');
    }
  });
  test('cold-curve width: 0 at 21 °C and warmer, rising as it gets colder', () => {
    expect(cdrCurveUncertainty(21)).toBe(0);
    expect(cdrCurveUncertainty(40)).toBe(0);
    // OPEN_WORK E45: COLD_CURVE.factor 0.5 -> 1.0, a tightening (E44: 7-8 % seen at the new Camry battery's 10.9 °C
    // start #40, against 3.9 % at 0.5). The width doubles: 0.04264 -> 0.08527 at 10 °C.
    expect(cdrCurveUncertainty(10)).toBeCloseTo(1.0 * (cdrTempFactor(10) / cdrTempFactor(21) - 1), 12);
    expect(cdrCurveUncertainty(10)).toBeCloseTo(0.08527, 4);
    expect(cdrCurveUncertainty(10.9)).toBeCloseTo(0.0783, 4);
    let prev = 0;
    for (let t = 21; t >= -30; t -= 1) {
      const u = cdrCurveUncertainty(t);
      expect(u).toBeGreaterThanOrEqual(prev);
      prev = u;
    }
    expect(cdrCurveUncertainty(NaN)).toBe(Infinity);
  });
  test('median rank interval (SOH-8): n = 10 -> x(2)..x(9), 97.9 %', () => {
    const r = [5.0, 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9];
    const m = medianInterval([...r].reverse())!;
    expect([m.k, m.lo, m.hi]).toEqual([2, 5.1, 5.8]);
    expect(m.coverage).toBeCloseTo(1 - 2 * 11 / 1024, 12);
    expect(Math.round(m.coverage * 1000) / 10).toBe(97.9);
  });
  test('median rank interval: n = 3-5 is [min, max] at 75 / 87.5 / 93.75 %; n = 6 too; n < 3 null', () => {
    expect(medianInterval([1, 2])).toBeNull();
    expect(medianInterval([1, 2, NaN])).toBeNull();
    expect(medianInterval([3, 1, 2])).toEqual({ lo: 1, hi: 3, k: 1, n: 3, coverage: 0.75 });
    expect(medianInterval([1, 2, 3, 4])!.coverage).toBe(0.875);
    expect(medianInterval([1, 2, 3, 4, 5])!.coverage).toBe(0.9375);
    expect(medianInterval([1, 2, 3, 4, 5, 6])).toEqual({ lo: 1, hi: 6, k: 1, n: 6, coverage: 1 - 2 / 64 });
    // Larger n: the order statistic moves in.
    expect(medianInterval(Array.from({ length: 30 }, (_, i) => i))!.k).toBe(10);
  });
  test('median rank interval: the cold-curve width widens each side', () => {
    const m = medianInterval([5, 5, 5], [0.1, 0, 0])!;
    expect([m.lo, m.hi]).toEqual([4.5, 5.5]);
  });
  test('median rank interval: a supplied non-finite or negative width refuses; only an ABSENT width is 0', () => {
    // A crank with no valid temperature has cdrCurveUncertainty = Infinity: its width must not drop to 0.
    expect(medianInterval([5, 5.1, 5.2], [Infinity, 0, 0])).toBeNull();
    expect(medianInterval([5, 5.1, 5.2], [NaN, 0, 0])).toBeNull();
    expect(medianInterval([5, 5.1, 5.2], [0, -Infinity, 0])).toBeNull();
    expect(medianInterval([5, 5.1, 5.2], [0, 0, -0.1])).toBeNull();
    expect(medianInterval([5, 5.1, 5.2], [0, null as unknown as number, 0])).toBeNull();
    expect(medianInterval([5, 5.1, 5.2], [5, 10, 15].map(cdrCurveUncertainty).concat())).not.toBeNull();
    expect(medianInterval([5, 5.1, 5.2], [NaN].map(cdrCurveUncertainty))).toBeNull();
    // Absent widths (u shorter than r25s) are 0.
    expect(medianInterval([5, 5.1, 5.2], [0.1])).toEqual(expect.objectContaining({ lo: 4.5, hi: 5.5 }));
    expect(medianInterval([5, 5.1, 5.2], [0, 0])).toEqual(expect.objectContaining({ lo: 5, hi: 5.2 }));
    expect(medianInterval([5, 5.1, 5.2])).toEqual(expect.objectContaining({ lo: 5, hi: 5.2 }));
  });
  test('crank R: 1.22 % and 2.36 % sigmas, the shunt as a cap', () => {
    const b = crankRTerms(5.47);
    expect(combine(b.terms).lo).toBeCloseTo(2 * Math.hypot(0.0122, 0.0236) * 5.47, 12);
    expect(qualify('r_mohm', 5.47, b.terms, b.caps).tier).toBe('estimated');
  });
  test('implied CCA: 5.4 x d / R25 for d in [0.35, 0.50]', () => {
    const r = impliedCcaRange(0.00547)!;
    expect(r.lo).toBeCloseTo(5.4 * 0.35 / 0.00547, 9);
    expect(r.hi).toBeCloseTo(5.4 * 0.50 / 0.00547, 9);
    expect(impliedCcaRange(0)).toBeNull();
  });
  test('bandVerdict', () => {
    // Exact at the line (no tolerance: a marginal case is inconclusive, never 'above').
    expect(bandVerdict(70, 5, 65)).toBe('above');
    expect(bandVerdict(70, 5.001, 65)).toBe('inconclusive');
    expect(bandVerdict(60, 4.999, 65)).toBe('below');
    expect(bandVerdict(60, 5, 65)).toBe('inconclusive');
    expect(bandVerdict(60, { lo: 100, hi: 1 }, 65)).toBe('below');
    expect(bandVerdict(0.7, 0.05, 0.65)).toBe('inconclusive'); // 0.7 - 0.05 is 0.6499999... in binary
    expect(bandVerdict(NaN, 0.01, 0.65)).toBe('inconclusive');
  });
});

describe('the 70 % SoC point and the band (no guard moves)', () => {
  test('ocvFromSoc / socFromOcv are untouched by this package', () => {
    expect(socFromOcv(ocvFromSoc(0.7, Chemistry.Flooded, 25), Chemistry.Flooded, 25)).toBeCloseTo(0.7, 12);
  });
});

describe('B1.5 review round 2: constants behind the ratchet, and refusals', () => {
  test('capacityFactor mirrors firmware Soc.h capacityFactor at every knot (0.60 / 0.80 / 1.00 / 1.02 at -20 / 0 / 25 / 40 °C)', () => {
    // Literals copied from the firmware repo src/Soc.h capacityFactor (81e8721);
    // the ratchet pins the provenance constant, this pins the function to it.
    expect(CAPACITY_FACTOR_KNOTS.tempC).toEqual([-20, 0, 25, 40]);
    expect(CAPACITY_FACTOR_KNOTS.f).toEqual([0.60, 0.80, 1.00, 1.02]);
    [[-20, 0.60], [0, 0.80], [25, 1.00], [40, 1.02]].forEach(([t, f]) => expect(capacityFactor(t)).toBeCloseTo(f, 12));
    // Linear between knots, flat outside them, as in Soc.h.
    expect(capacityFactor(-10)).toBeCloseTo(0.70, 12);
    expect(capacityFactor(12.5)).toBeCloseTo(0.90, 12);
    expect(capacityFactor(32.5)).toBeCloseTo(1.01, 12);
    expect(capacityFactor(-40)).toBe(0.60);
    expect(capacityFactor(60)).toBe(1.02);
    // A non-finite temperature reads the coldest knot (C7's floor), never 25 °C.
    expect(capacityFactor(NaN)).toBe(0.60);
  });
  test('the cold-capacity term at 0 °C and 10 °C (reviewer\'s mutation: f(0) 0.80 -> 0.95 shrank it four-fold)', () => {
    const at = (t: number) => counterTerms({
      intervals: [{ dtS: 3600, tC: t }], chargeAh: 0, dischargeAh: 5, netDeltaPct: -10, ratedAh: 50, capacitySource: 'rated',
      cal: { shuntMicroOhm: 100, zeroed: false, zeroTempC: null, deviceId: D733A },
      selfCurrentSet: false, shuntVerified: false, tMinC: t, faultInWindow: false,
    }).terms.find((x) => x.id === 'capacity-cold')!.lo;
    expect(at(0)).toBeCloseTo(0.5 * 0.20 * 10, 12);
    expect(at(10)).toBeCloseTo(0.5 * 0.12 * 10, 12);
  });
  test('the rest-clock thresholds: 12 h and 24 h, at the boundary', () => {
    expect(REST_CAP_H).toEqual({ under12: 12, under24: 24 });
    expect(settlingTerm(11.99).caps).toContain('rest-under-12h');
    expect(settlingTerm(12).caps).not.toContain('rest-under-12h');
    expect(settlingTerm(12).caps).toContain('rest-under-24h');
    expect(settlingTerm(23.99).caps).toContain('rest-under-24h');
    expect(settlingTerm(24).caps).toEqual([]);
    // The code reads the constants (a literal elsewhere would split from them).
    expect(settlingTerm(REST_CAP_H.under12 - 1e-6).caps).toContain('rest-under-12h');
    expect(settlingTerm(REST_CAP_H.under24 - 1e-6).caps).toContain('rest-under-24h');
  });
  test('the 12 h settling horizon and the per-battery factor 1.25 (D25)', () => {
    expect(SETTLING_HORIZON_H).toBe(12);
    expect(SETTLING_KNOTS.hours[SETTLING_KNOTS.hours.length - 1]).toBe(SETTLING_HORIZON_H);
    expect(settlingBoundV(11.99)).toBeGreaterThan(0);
    expect(settlingBoundV(11.99)).toBeGreaterThanOrEqual(0.025 * 0.01 - 1e-12);
    expect(settlingBoundV(SETTLING_HORIZON_H)).toBe(0);
    expect(SETTLING_OWN_FACTOR).toBe(1.25);
    // A battery that settles slower than the knots: 1.25 x its own 200 mV at 6 h = 250 mV (> the 150 mV knot).
    expect(settlingBoundV(6, [{ h: 6, maxV: 0.2 }])).toBeCloseTo(0.25, 12);
    // It only adapts upward.
    expect(settlingBoundV(6, [{ h: 6, maxV: 0.01 }])).toBeCloseTo(0.150, 12);
  });
  test('socFromVoltsBand: a band wholly past an end of the OCV table caps at Rough, not a zero-width Good', () => {
    const v = (volts: number) => merge(voltsTerms({ voltsCalibrated: true, volts, isEma: false }), settlingTerm(30));
    // Calibrated, settled, 25 °C: U = 0.16 % of the reading (about 20 mV).
    const top = socFromVoltsBand(12.90, v(12.90), Chemistry.Flooded, 25);
    expect(top.value).toBe(100);
    expect(top.caps).toContain('outside-validated-domain');
    expect(qualify('charge_pct', top.value, top.terms, top.caps).tier).toBe('rough');
    const bottom = socFromVoltsBand(11.50, v(11.50), Chemistry.Flooded, 25);
    expect(bottom.value).toBe(0);
    expect(bottom.caps).toContain('outside-validated-domain');
    // A band that reaches back into the table maps a real width and is not capped for it.
    const inside = socFromVoltsBand(12.66, v(12.66), Chemistry.Flooded, 25);
    expect(inside.terms[0].lo).toBeGreaterThan(0);
    expect(inside.caps).not.toContain('outside-validated-domain');
    // Temperature-corrected: 12.70 V at 45 °C is 12.674 V at 25 °C, still past the top with ±20 mV.
    expect(socFromVoltsBand(12.70, v(12.70), Chemistry.Flooded, 45).caps).toContain('outside-validated-domain');
  });
  test('counterTerms refuses an interval it cannot integrate (non-finite or negative dtS): withheld, never narrowed', () => {
    const base: CounterArgs = {
      intervals: [{ dtS: 86400, tC: 30 }], chargeAh: 0, dischargeAh: 0, netDeltaPct: 0, ratedAh: 50,
      capacitySource: 'rated', cal: { shuntMicroOhm: 100, zeroed: false, zeroTempC: null, deviceId: D733A },
      selfCurrentSet: false, shuntVerified: false, tMinC: 30, faultInWindow: false,
    };
    for (const dtS of [NaN, Infinity, -60]) {
      const b = counterTerms({ ...base, intervals: [...base.intervals, { dtS, tC: 30 }] });
      expect([dtS, sumGroup(b, 'offset')]).toEqual([dtS, Infinity]);
      const q = qualify('charge_pct', 60, b.terms, b.caps);
      expect([dtS, q.tier]).toEqual([dtS, 'withheld']);
    }
    // A zero-length interval is not a fault: skipped, the band unchanged.
    expect(sumGroup(counterTerms({ ...base, intervals: [...base.intervals, { dtS: 0, tC: 30 }] }), 'offset'))
      .toBeCloseTo(sumGroup(counterTerms(base), 'offset'), 12);
  });
  test('sohTerms on the rated basis with no finite rating is withheld (D16), whatever the source says', () => {
    const base = { precisionLo: 0.62, precisionHi: 0.67, value: 0.648, basis: 'rated' as const, chem: Chemistry.Flooded, crankTemps: [30, 35, 40], ratedAh: 50, deviceId: D733A };
    for (const src of ['label', 'user', null] as const) {
      for (const ratedCca of [null, undefined, NaN, 0]) {
        const b = sohTerms({ ...base, ratedCcaSource: src, ratedCca });
        expect([src, ratedCca, b.caps.includes('no-rating')]).toEqual([src, ratedCca, true]);
        expect(qualify('health_pct', 64.8, b.terms, b.caps).tier).toBe('withheld');
      }
    }
    // The baseline basis does not divide by the rating.
    expect(sohTerms({ ...base, basis: 'baseline', ratedCcaSource: 'label', ratedCca: null }).caps).not.toContain('no-rating');
  });
});
