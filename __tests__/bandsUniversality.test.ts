/**
 * Perturbation sweep (B1.5): the bands built from ratings, shunt and
 * temperature behave across CCA 300-1000, Ah 35-100, shunt 50-300 µΩ,
 * Flooded / AGM / EFB / Gel and -20..60 °C. These are PROPERTIES of the
 * construction, not accuracy claims: universality comes from how the terms
 * are built (plan section 1), and section 9 says what only new data can
 * confirm.
 */
import { Chemistry } from '../src/device/contract';
import { socFromOcv } from '../src/domain/chemistry';
import {
  ampsTerms, capacityFactor, cdrCurveUncertainty, chemistryTableTerm, counterTerms, crankRTerms, currentOffsetBandA,
  impliedCcaRange, settlingBoundV, sohTerms, socFromVoltsBand, tempcoTerm, voltsTerms, type CounterArgs, type OffsetCal,
} from '../src/domain/bands';
import { combine, qualify, type Term } from '../src/domain/qualifier';
import { PROVENANCE } from '../src/domain/provenance';

const CHEMS = [Chemistry.Flooded, Chemistry.AGM, Chemistry.EFB, Chemistry.Gel];
const TEMPS = Array.from({ length: 81 }, (_, i) => -20 + i);
const SHUNTS = [50, 75, 100, 150, 200, 250, 300];
const AHS = [35, 50, 64, 80, 100];
const CCAS = [300, 450, 640, 800, 1000];
const DEVICES = ['441d644f733a', 'aabbccddeeff'];

const finiteTerms = (ts: readonly Term[]) => ts.every((t) => Number.isFinite(t.lo) && Number.isFinite(t.hi) && t.lo >= 0 && t.hi >= 0);

describe('finite, non-negative, no NaN anywhere in the sweep', () => {
  test('offset, amps, counter, volts, tempco, chemistry, SoC band, health, crank', () => {
    for (const shunt of SHUNTS) for (const dev of DEVICES) for (const zeroed of [false, true]) for (const t of [...TEMPS, null]) {
      const cal: OffsetCal = { shuntMicroOhm: shunt, zeroed, zeroTempC: zeroed ? 22 : null, deviceId: dev };
      const o = currentOffsetBandA(cal, t);
      expect(Number.isFinite(o.a) && o.a > 0).toBe(true);
      expect(finiteTerms(ampsTerms(cal, t, -3).terms)).toBe(true);
    }
    for (const ah of AHS) for (const t of TEMPS) {
      const b = counterTerms(counter({ ratedAh: ah, intervals: [{ dtS: 3600 * 10, tC: t }], tMinC: t, netDeltaPct: -5, chargeAh: 3, dischargeAh: 5.5 }));
      expect(finiteTerms(b.terms)).toBe(true);
    }
    for (const chem of CHEMS) for (const t of TEMPS) for (const h of [1.1, 3, 6, 11, 12, 30, null]) {
      const v = 12.0 + 0.01 * ((t + 20) % 80);
      const vt = [...voltsTerms({ voltsCalibrated: false, volts: v, isEma: true }).terms, ...tempcoTerm(t, h).terms,
        { id: 'settling-to-12h' as const, label: 's', kind: 'bound' as const, lo: settlingBoundV(h), hi: 0, resolved: true }];
      expect(finiteTerms(vt)).toBe(true);
      expect(finiteTerms(chemistryTableTerm(chem).terms)).toBe(true);
      const r = socFromVoltsBand(v, { terms: vt, caps: [] }, chem, t);
      expect(Number.isFinite(r.value!) && finiteTerms(r.terms)).toBe(true);
    }
    for (const cca of CCAS) {
      const r25 = (5.4 * 0.42) / cca / 0.7;
      const c = impliedCcaRange(r25)!;
      expect(c.lo > 0 && c.hi > c.lo && Number.isFinite(c.hi)).toBe(true);
      expect(finiteTerms(crankRTerms(r25 * 1000).terms)).toBe(true);
      for (const t of TEMPS) {
        const s = sohTerms({ precisionLo: 0.6, precisionHi: 0.75, value: 0.7, basis: 'rated', ratedCcaSource: 'label', chem: Chemistry.Flooded, crankTemps: [t, t + 1] });
        expect(finiteTerms(s.terms)).toBe(true);
        expect(Number.isFinite(cdrCurveUncertainty(t))).toBe(true);
      }
    }
  });
});

const counter = (over: Partial<CounterArgs> = {}): CounterArgs => ({
  intervals: [{ dtS: 86400, tC: 30 }], chargeAh: 0, dischargeAh: 0, netDeltaPct: 0, ratedAh: 50, capacitySource: 'rated',
  cal: { shuntMicroOhm: 100, zeroed: false, zeroTempC: null, deviceId: '441d644f733a' },
  selfCurrentSet: false, shuntVerified: false, tMinC: 30, faultInWindow: false, ...over,
});

describe('bands never shrink as |T - 25| or |T - T0| grows', () => {
  test('the offset band, unzeroed and zeroed, in and outside the fit, every shunt', () => {
    for (const shunt of SHUNTS) for (const dev of DEVICES) for (const t0 of [null, 10, 25, 40]) {
      const cal: OffsetCal = { shuntMicroOhm: shunt, zeroed: t0 != null, zeroTempC: t0, deviceId: dev };
      const ref = t0 ?? 25;
      for (let d = 0; d < 45; d++) {
        for (const sign of [1, -1]) {
          const a = currentOffsetBandA(cal, ref + sign * d).a;
          const b = currentOffsetBandA(cal, ref + sign * (d + 1)).a;
          expect(b).toBeGreaterThanOrEqual(a - 1e-15);
        }
      }
    }
  });
  test('the tempco term grows with |T - 25| on its wider side', () => {
    for (const h of [1, 8]) {
      let prev = 0;
      for (let d = 0; d <= 35; d++) {
        const w = Math.max(...[25 + d, 25 - d].map((t) => { const x = tempcoTerm(t, h).terms[0]; return Math.max(x.lo, x.hi); }));
        expect(w).toBeGreaterThanOrEqual(prev - 1e-15);
        prev = w;
      }
    }
  });
  test('cold capacity and the cold-curve width never shrink as it gets colder', () => {
    let prevCap = -1;
    let prevCurve = -1;
    for (let t = 60; t >= -20; t--) {
      const c = counterTerms(counter({ tMinC: t, netDeltaPct: -10, intervals: [{ dtS: 3600, tC: t }] })).terms.find((x) => x.id === 'capacity-cold')!.lo;
      expect(c).toBeGreaterThanOrEqual(prevCap - 1e-15);
      prevCap = c;
      const u = cdrCurveUncertainty(t);
      expect(u).toBeGreaterThanOrEqual(prevCurve - 1e-15);
      prevCurve = u;
    }
    expect(capacityFactor(-20)).toBe(0.6);
  });
});

describe('scaling', () => {
  test('halving the shunt doubles the amps band', () => {
    for (const shunt of SHUNTS) for (const t of [-20, 0, 25, 45, 60, null]) for (const dev of DEVICES) {
      const cal = (s: number): OffsetCal => ({ shuntMicroOhm: s, zeroed: false, zeroTempC: null, deviceId: dev });
      expect(currentOffsetBandA(cal(shunt / 2), t).a).toBeCloseTo(2 * currentOffsetBandA(cal(shunt), t).a, 12);
      const amps = (s: number) => combine(ampsTerms(cal(s), t, 0).terms).lo;
      expect(amps(shunt / 2)).toBeCloseTo(2 * amps(shunt), 12);
    }
  });
  test('doubling Ah halves the points band (same amp-hours, same history)', () => {
    for (const ah of AHS) for (const t of [-10, 15, 30, 55]) {
      const netAh = -4;
      const at = (c: number) => counterTerms(counter({
        ratedAh: c, netDeltaPct: (netAh / c) * 100, chargeAh: 2, dischargeAh: 6,
        intervals: [{ dtS: 3600 * 20, tC: t }], tMinC: t,
      }));
      const u1 = combine(at(ah).terms);
      const u2 = combine(at(2 * ah).terms);
      expect(u2.lo).toBeCloseTo(u1.lo / 2, 9);
      expect(u2.hi).toBeCloseTo(u1.hi / 2, 9);
    }
  });
  test('for the same millivolts, AGM gives fewer points than flooded', () => {
    const t: Term = { id: 'v-gain-uncal', label: 'same mV', kind: 'bound', lo: 0.02, hi: 0.02, resolved: true };
    for (let soc = 0.15; soc <= 0.85; soc += 0.05) {
      // The same voltage band applied at the same state of charge on each table.
      const pts = (chem: Chemistry, v: number) => 100 * (socFromOcv(v + t.hi, chem) - socFromOcv(v - t.lo, chem));
      const vF = 11.89 + soc * (12.65 - 11.89);
      const vA = 11.80 + soc * (12.85 - 11.80);
      expect(pts(Chemistry.AGM, vA)).toBeLessThan(pts(Chemistry.Flooded, vF));
    }
  });
  test('non-flooded chemistries carry their table term and are capped outside the validated box', () => {
    for (const chem of [Chemistry.AGM, Chemistry.EFB, Chemistry.Gel]) {
      expect(chemistryTableTerm(chem).terms[0].lo).toBeGreaterThan(0);
      const s = sohTerms({ precisionLo: 0.7, precisionHi: 0.8, value: 0.75, basis: 'baseline', ratedCcaSource: 'label', chem, crankTemps: [30, 31] });
      expect(qualify('health_pct', 75, s.terms, s.caps).tier).toBe('rough');
    }
  });
  test('every term id the sweep produced is registered', () => {
    const ids = new Set<string>();
    for (const t of [null, 25]) for (const z of [false, true]) {
      ampsTerms({ shuntMicroOhm: 100, zeroed: z, zeroTempC: z ? 20 : null, itcCountsPerC: z ? 77 : null, deviceId: 'x' }, t, 1).terms.forEach((x) => ids.add(x.id));
      ampsTerms({ shuntMicroOhm: 100, zeroed: z, zeroTempC: z ? 20 : null, deviceId: '441d644f733a' }, t, 1).terms.forEach((x) => ids.add(x.id));
    }
    for (const id of ids) expect(PROVENANCE[id as keyof typeof PROVENANCE]).toBeDefined();
    expect([...ids].sort()).toEqual(['current-gain', 'offset-adc-max', 'offset-csa-max', 'offset-drift-envelope', 'offset-drift-field', 'offset-itc-residual', 'offset-zeroed-floor']);
  });
});
