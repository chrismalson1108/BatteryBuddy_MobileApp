/**
 * The battery maths against numbers worked out by hand.
 *
 * ⚠️ WHY, WHEN SO MANY SUITES USE THESE FUNCTIONS. Most of them ask for a direction ("discharging lowers it") or replay a
 * recorded log. Mutation testing (2027-01-01) turned formulas inside out and both kinds stayed green: an AGM charged at
 * 90 % credited with more than it was given, a full battery with no voltage at all. Each expected value here is arithmetic
 * from a definition written down elsewhere (amp-hours = amps x hours, a line between two stated points), worked in the
 * comment beside it. If one fails, either the code is wrong or the definition was changed on purpose: never copy the new
 * output in.
 */
import {
  OCV_TABLE, REST, SETTLED_REST_S, chargeAcceptance, ocvFromSoc, ocvSlopeHint, restConfidence, socFromOcv,
} from '../src/domain/chemistry';
import { seedSocFromOcv, stepSoc, type SocState, type SocStepInput } from '../src/domain/socEstimation';
import { Chemistry } from '../src/device/contract';

const { Flooded, AGM, EFB, Gel } = Chemistry;
const ALL = [Flooded, AGM, EFB, Gel];
const HOUR = 3600;

describe('resting voltage and charge', () => {
  it.each(ALL)('chemistry %i: 0, 25, 50, 75 and 100 %% rest at the five voltages of the table, at 25 °C', (chem) => {
    OCV_TABLE[chem].forEach((volts, i) => {
      expect(ocvFromSoc(i / 4, chem)).toBeCloseTo(volts, 10);
      expect(socFromOcv(volts, chem)).toBeCloseTo(i / 4, 10);
    });
  });

  it('at 0 °C a full battery rests 32.5 mV lower: 25 °C x 1.3 mV', () => {
    for (const chem of ALL) expect(ocvFromSoc(1, chem) - ocvFromSoc(1, chem, 0)).toBeCloseTo(0.0325, 10);
  });
});

describe('the "how far apart is 1 %" hint on the vehicle screen', () => {
  // (the table's 100 % - its 0 %) / 100: EFB 12.68 - 11.92 = 0.76 V, gel 12.85 - 11.77 = 1.08 V. e45Alerts.test.ts has the other two.
  it('names an EFB and a gel battery and quotes their own slope, and quotes none for a chemistry it does not know', () => {
    expect(ocvSlopeHint(EFB)).toBe('the EFB curve runs about 7.6 mV per 1% charge');
    expect(ocvSlopeHint(Gel)).toBe('the gel curve runs about 10.8 mV per 1% charge');
    expect(ocvSlopeHint(9 as Chemistry)).toBe(ocvSlopeHint(null));
  });
});

describe('how much of a charge the battery keeps', () => {
  // chemistry.ts: full efficiency up to 80 %, then a straight line down to half of it at 100 %. Flooded 0.85, AGM 0.80.
  it.each([
    [Flooded, 0.8, 0.85], [Flooded, 0.9, 0.6375], [Flooded, 1, 0.425], [AGM, 0.79, 0.8], [AGM, 0.9, 0.6], [AGM, 1, 0.4],
  ])('chemistry %i at %f of full keeps %f', (chem, soc, kept) => {
    expect(chargeAcceptance(soc, chem)).toBeCloseTo(kept, 10);
  });
});

describe('how far a rest is trusted', () => {
  it('not at all under 30 min, half way at 2 h 15 min, fully from 4 h', () => {
    expect([SETTLED_REST_S, REST.goodSeconds]).toEqual([4 * HOUR, 4 * HOUR]);
    expect([0, 1799, 1800, 8100, 4 * HOUR - 1, 4 * HOUR, 12 * HOUR].map(restConfidence))
      .toEqual([0, 0, 0, 0.5, expect.closeTo(1, 3), 1, 1]);
  });
});

describe('counting amp-hours', () => {
  const NOW = 1_798_800_000;
  const frame: SocStepInput = { volts: 12.5, amps: 0, tempC: 25, tempValid: true, dtSeconds: 60, chemistry: Flooded, capacityAh: 60 };
  /** A flooded battery just read at 12 h of rest: 12.24 V is the table's 50 %. */
  const at = (volts: number) => seedSocFromOcv({ epoch_s: NOW, volts, temp_c: 25, rested_s: 12 * HOUR }, Flooded, NOW)!;
  const hour = (s: SocState, x: Partial<SocStepInput>) => {
    for (let i = 0; i < 60; i++) s = stepSoc(s, { ...frame, ...x });
    return s;
  };

  it('10 A out for an hour is 10 Ah: a sixth of a 60 Ah battery', () => {
    const s = hour(at(12.24), { amps: -10 });
    expect([s.soc, s.count!.soc]).toEqual([expect.closeTo(1 / 2 - 1 / 6, 6), expect.closeTo(1 / 2 - 1 / 6, 6)]);
    expect([s.count!.dischargeAh, s.count!.chargeAh, s.count!.sinceAnchorS]).toEqual([expect.closeTo(10, 6), 0, HOUR]);
  });

  it('10 A in for an hour is 8.5 Ah kept, because a flooded battery below 80 % keeps 0.85 of it', () => {
    const s = hour(at(12.24), { amps: 10, volts: 14.2, charging: true });
    expect([s.soc, s.count!.soc]).toEqual([expect.closeTo(0.5 + 8.5 / 60, 6), expect.closeTo(0.5 + 8.5 / 60, 6)]);
    expect([s.count!.chargeAh, s.count!.dischargeAh]).toEqual([expect.closeTo(10, 6), 0]);
  });

  it('never goes under empty or over full', () => {
    expect(hour(at(11.95), { amps: -40 }).count!.soc).toBe(0);
    expect(hour(at(12.6), { amps: 60, volts: 14.2, charging: true }).count!.soc).toBe(1);
  });
});
