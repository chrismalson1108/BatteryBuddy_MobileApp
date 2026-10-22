/**
 * B5.3 (report draft 3, Appendix C.2 items 1 and 2): two defects in the phone count's qualifier that no package
 * review caught. Synthetic: these pin the rules, not accuracy.
 *
 * 1. The board's self-current. Firmware 0.34.0 subtracts a `cal self --bypass` draw only inside its own count
 *    (Soc.h `amps - selfA_`); the current it reports is the shunt's. The phone integrates the reported current, so
 *    its count reads high by the board's draw whatever SELF_CURRENT_SET says. Before this fix phoneCountQualified
 *    passed the flag on, and counterTerms swapped the one-sided 0.030 A x h term for a two-sided 0.003 A x h one:
 *    a narrower band on a figure that still reads high (about 1 point a day at 20 mA on 50 Ah). The board's own
 *    count may use the flag, but only for a window that starts after the flag took effect.
 * 2. Unwatched time. Time the phone did not watch was banded as an invalid temperature (right) and capped
 *    `temperature-invalid` (wrong words: "the temperature was not measured", "Fix or replace the temperature
 *    sensor", and the card's "not computed (temperature not measured)"). It now carries `unwatched-time`: the same
 *    band, the same Rough ceiling, its own reason and remedy.
 */
import { Chemistry } from '../src/device/contract';
import { counterTerms } from '../src/domain/bands';
import { CAP_CEILING, CAP_TEXT, combine, qualify } from '../src/domain/qualifier';
import { SELF_CURRENT_A } from '../src/domain/provenance';
import {
  boardCountQualified, countWindowFromLog, phoneCountIntervals, phoneCountQualified, selfSubtractedFrom,
  type BoardCountInput, type ChargeCal,
} from '../src/domain/socCharge';
import { chargeFigure, noteUnobservedTime, seedSocFromOcv, stepSoc, type SocState, type SocStepInput } from '../src/domain/socEstimation';

const FL = Chemistry.Flooded;
const NOW = 1_800_000_000;
const BAT = { rated_ah: 50, rated_cca: 640 };
const DEV = '441d644f733a';

const step = (over: Partial<SocStepInput> = {}): SocStepInput => ({
  volts: 12.6, amps: 0, tempC: 25, tempValid: true, dtSeconds: 60, chemistry: FL, capacityAh: 50, counterCapacityAh: 50, ...over,
});
/** n one-minute steps from s, starting at t0. holdCorrection keeps the count from re-anchoring on quiet. */
const run = (s: SocState, n: number, over: Partial<SocStepInput> = {}, t0 = NOW): SocState => {
  let x = s;
  for (let i = 0; i < n; i++) x = stepSoc(x, step({ nowS: t0 + 60 * (i + 1), ...over }));
  return x;
};
const seeded = () => seedSocFromOcv({ epoch_s: NOW - 600, volts: 12.6, temp_c: 25, rested_s: 43200 }, FL, NOW)!;

describe('1. the phone count never takes the board\'s self-current flag (Appendix C.2 item 2)', () => {
  // 24 h counted at 25 °C, held so the quiet never re-anchors the count.
  const s24 = run(seeded(), 24 * 60, { holdCorrection: true });
  const set: ChargeCal = { deviceId: DEV, selfCurrentSet: true, selfCurrentAtS: NOW - 7 * 86400 };
  const unset: ChargeCal = { deviceId: DEV };

  test('with SELF_CURRENT_SET reported, the one-sided term stays and its low side covers 20 mA unsubtracted for 24 h', () => {
    expect(s24.count!.anchored).toBe(true);
    expect(s24.count!.countedS).toBe(24 * 3600);
    const q = phoneCountQualified(s24, { battery: BAT, cal: set, chem: FL });
    const self = q.terms.find((t) => t.id === 'self-current')!;
    const drawPts = (0.020 * 24) / 50 * 100;                // 0.96 points: the draw the phone did not subtract
    expect(self.hi).toBe(0);
    expect(self.lo).toBeGreaterThanOrEqual(drawPts);
    expect(self.lo).toBeGreaterThanOrEqual((SELF_CURRENT_A.unmeasured * 24) / 50 * 100);
    expect(self.label).toMatch(/not subtracted from this count/);
    // The low edge of the published band covers the unsubtracted draw (it holds the whole one-sided term).
    expect(q.value! - q.lo!).toBeGreaterThanOrEqual(drawPts);
  });

  test('the band is exactly the unflagged one: the flag cannot narrow the phone count', () => {
    const a = phoneCountQualified(s24, { battery: BAT, cal: set, chem: FL });
    const b = phoneCountQualified(s24, { battery: BAT, cal: unset, chem: FL });
    expect(a.lo).toBe(b.lo);
    expect(a.hi).toBe(b.hi);
    expect(a.tier).toBe(b.tier);
    expect(b.terms.find((t) => t.id === 'self-current')!.label).toMatch(/not measured/);
  });
});

describe('1b. the board\'s count subtracts only from when the flag took effect', () => {
  const window = (fromS: number) => countWindowFromLog(
    Array.from({ length: Math.floor((NOW - fromS) / 600) }, (_, i) => ({ epoch_s: fromS + 600 * i, volts: 12.6, amps: -0.05, temp_c: 25 })),
    fromS, NOW);
  const board: BoardCountInput = {
    firmware: '0.34.0', soc: 0.85, atS: NOW - 60, anchored: true, anchorKind: 'rested12h', anchorAgeMaxS: 3 * 3600,
    lastOcvVolts: 12.6, lastOcvTempC: 25, capacityAh: 50, window: window(NOW - 3 * 3600),
  };
  const fromS = board.atS - 3 * 3600;
  const selfTerm = (cal: ChargeCal) => boardCountQualified(board, { battery: BAT, cal, chem: FL, nowS: NOW }).q.terms.find((t) => t.id === 'self-current')!;

  test('set before the window: the measured two-sided term (the firmware subtracted it over the whole window)', () => {
    const t = selfTerm({ deviceId: DEV, selfCurrentSet: true, selfCurrentAtS: fromS - 1 });
    expect(t.hi).toBeGreaterThan(0);
    expect(t.label).toMatch(/\(measured\)/);
    expect(selfSubtractedFrom({ selfCurrentSet: true, selfCurrentAtS: fromS }, fromS)).toBe(true);
  });

  test('set inside the window, or at an unknown time: one-sided, as if not subtracted', () => {
    for (const at of [fromS + 1, null, undefined]) {
      const t = selfTerm({ deviceId: DEV, selfCurrentSet: true, selfCurrentAtS: at });
      expect(t.hi).toBe(0);
      expect(t.lo).toBeGreaterThanOrEqual((SELF_CURRENT_A.unmeasured * 3) / 50 * 100);
      // B5.3 review round 2: the firmware did subtract it from some point, so the label never says 'not subtracted'.
      expect(t.label).toMatch(/not known to be subtracted over this whole window/);
      expect(t.label).not.toMatch(/not subtracted from this count/);
    }
    expect(selfSubtractedFrom({ selfCurrentSet: false, selfCurrentAtS: fromS - 1 }, fromS)).toBe(false);
    expect(selfSubtractedFrom(null, fromS)).toBe(false);
  });
});

describe('2. time the phone did not watch is not an unmeasured temperature (Appendix C.2 item 1)', () => {
  const s = run(seeded(), 30);                                // 30 min watched at 25 °C; the seed's 10-min age is unwatched

  test('a seeded count at a measured temperature: cap unwatched-time, never temperature-invalid or the sensor remedy', () => {
    expect(s.count!.gapS).toBe(600);
    const q = phoneCountQualified(s, { battery: BAT, cal: { deviceId: DEV }, chem: FL });
    expect(q.caps).toContain('unwatched-time');
    expect(q.caps).not.toContain('temperature-invalid');
    expect(q.reason).not.toBe(CAP_TEXT['temperature-invalid'].reason);
    expect(q.unlocks).not.toContain(CAP_TEXT['temperature-invalid'].remedy);
    expect(q.unlocks).toContain(CAP_TEXT['unwatched-time'].remedy);
  });

  test('the same band and the same ceiling as when that time was counted as an invalid temperature', () => {
    expect(CAP_CEILING['unwatched-time']).toBe(CAP_CEILING['temperature-invalid']);
    const c = s.count!;
    const ivs = phoneCountIntervals(c, { deviceId: DEV });
    expect(ivs.some((iv) => iv.unobserved === true && iv.tC === null && iv.dtS === 600)).toBe(true);
    const args = {
      chargeAh: c.chargeAh, dischargeAh: c.dischargeAh, netDeltaPct: 0, ratedAh: 50, capacitySource: 'rated' as const,
      cal: { deviceId: DEV }, selfCurrentSet: false, shuntVerified: false, tMinC: 25, faultInWindow: false,
    };
    const now = counterTerms({ ...args, intervals: ivs });
    const before = counterTerms({ ...args, intervals: ivs.map(({ dtS, tC }) => ({ dtS, tC })) });
    expect(now.terms).toEqual(before.terms);
    expect(combine(now.terms)).toEqual(combine(before.terms));
    expect(before.caps).toContain('temperature-invalid');
    expect(now.caps).toEqual(before.caps.map((x) => (x === 'temperature-invalid' ? 'unwatched-time' : x)));
    expect(qualify('charge_pct', 80, now.terms, now.caps).tier).toBe(qualify('charge_pct', 80, before.terms, before.caps).tier);
  });

  test('counting at a temperature that really was not measured still carries temperature-invalid', () => {
    const t = run(seeded(), 30, { tempC: NaN, tempValid: false });
    const q = phoneCountQualified(t, { battery: BAT, cal: { deviceId: DEV }, chem: FL });
    expect(q.caps).toContain('temperature-invalid');
  });

  test('a count withheld for width after a long unwatched gap: the card does not say the temperature was not measured', () => {
    const gapped = noteUnobservedTime(s, 40 * 3600);
    expect(gapped.count!.anchored).toBe(true);
    const q = phoneCountQualified(gapped, { battery: BAT, cal: { deviceId: DEV }, chem: FL });
    expect(q.tier).toBe('withheld');
    expect(q.caps).not.toContain('temperature-invalid');
    const f = chargeFigure({ socState: gapped, reading: null, lastRest: null, chemistry: FL, nowS: NOW + 30 * 60 + 40 * 3600, battery: BAT, cal: { deviceId: DEV } });
    expect(f.pct).toBeNull();
    expect(f.label).not.toMatch(/temperature/);
    expect(f.label).toBe(`not computed (${q.reason})`);
  });
});
