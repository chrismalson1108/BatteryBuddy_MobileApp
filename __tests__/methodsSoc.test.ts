/**
 * The comparison screen's arithmetic. The point of these is the NULLS: a
 * missing input must produce "we cannot say", never a plausible number, because
 * this is the one screen where a fabricated value would be taken most
 * seriously — it sits next to real ones under a heading about accuracy.
 */

import { socMethods } from '../src/domain/methodsSoc';
import { sohMethods } from '../src/domain/methodsSoh';
import { Chemistry } from '../src/device/contract';

const by = (rs: ReturnType<typeof sohMethods>, id: string) => rs.find((r) => r.id === id)!;

describe('state of charge', () => {
  const soc = (over: Partial<Parameters<typeof socMethods>[0]>) => socMethods({
    // The validity verdicts default to "a measurement": every test below that
    // is about something else uses a measured temperature (B1.6 review round 2
    // made both fields required).
    coulombPct: null, coulombSource: null, restedOcv: null, restedOcvTempC: null, restedOcvTempValid: true,
    liveVolts: null, liveTempC: null, liveTempValid: true, chemistry: Chemistry.Flooded, ...over,
  });
  test('rested voltage maps per the BCI curve for the chemistry, 25 C-corrected', () => {
    // RE-PINNED 2026-10-01 (D1): this asserted 12.31 V -> 50 % on the CDR's
    // straight line, which this file no longer defines. On the BCI flooded
    // table 50 % is 12.24 V; the 12.31 V -> 50 % expectation moved to the
    // superseded comparison row below, so no assertion was lost.
    expect(by(soc({ restedOcv: 12.24, restedOcvTempC: 25 }) as any, 'ocv').value).toBeCloseTo(50, 1);
    expect(by(soc({ restedOcv: 12.31, restedOcvTempC: 25 }) as any, 'ocv-cdr-line').value).toBeCloseTo(50, 1);
    // The real 441d644f733a anchor: 12.6295 V at 32.6 C. Both rows on one
    // screen, 13 points apart, and the panel now says which one is superseded.
    const live = soc({ restedOcv: 12.6295, restedOcvTempC: 32.625 });
    expect(by(live as any, 'ocv').value).toBeCloseTo(96.2, 1);
    expect(by(live as any, 'ocv-cdr-line').value).toBeCloseTo(82.6, 1);
    expect(by(live as any, 'ocv-cdr-line').label).toMatch(/superseded/);
  });
  test('the rested row uses the chemistry it is given', () => {
    expect(by(soc({ restedOcv: 12.70, restedOcvTempC: 25, chemistry: Chemistry.AGM }) as any, 'ocv').value).toBeCloseTo(85.7, 1);
    expect(by(soc({ restedOcv: 12.70, restedOcvTempC: 25, chemistry: Chemistry.Flooded }) as any, 'ocv').value).toBeCloseTo(100, 1);
  });
  test('an unknown chemistry gives null rows, not flooded numbers and not a crash', () => {
    const r = soc({ restedOcv: 12.6, liveVolts: 12.6, chemistry: 5 as Chemistry });
    expect(by(r as any, 'ocv').value).toBeNull();
    expect(by(r as any, 'terminal').value).toBeNull();
    expect(by(r as any, 'ocv').caveat).toMatch(/chemistry/i);
  });
  test('plan B1.6: a reading with no temperature gives null with the reason, never a 25 C figure', () => {
    // The volts are there; the temperature is not. This read `tempC ?? 25`.
    const r = soc({ restedOcv: 12.45, restedOcvTempC: null, liveVolts: 12.4, liveTempC: null });
    expect(by(r as any, 'ocv').value).toBeNull();
    expect(by(r as any, 'ocv').caveat).toMatch(/temperature was not measured/);
    expect(by(r as any, 'terminal').value).toBeNull();
    // The CDR line uses no temperature at all, so it is unchanged.
    expect(by(r as any, 'ocv-cdr-line').value).not.toBeNull();
    expect(by(soc({ restedOcv: 12.45, restedOcvTempC: 25 }) as any, 'ocv').value).toBeCloseTo(75, 1);
  });
  test('B1.6 review round 2: a STUCK temperature - finite, but not a measurement - gives null rows with the reason', () => {
    // 733a's 10-19 12-hour reading: 12.55 V at a frozen 19.625 C. Fed as the
    // vehicle screen fed it (tempValid hard-coded true) this printed 88.4 %.
    const measured = soc({ restedOcv: 12.55, restedOcvTempC: 19.625, liveVolts: 12.55, liveTempC: 19.625 });
    expect(by(measured as any, 'ocv').value).toBeCloseTo(88.4, 0);
    expect(by(measured as any, 'terminal').value).toBeCloseTo(88.4, 0);
    const stuck = soc({
      restedOcv: 12.55, restedOcvTempC: 19.625, restedOcvTempValid: false,
      liveVolts: 12.55, liveTempC: 19.625, liveTempValid: false,
    });
    expect(by(stuck as any, 'ocv').value).toBeNull();
    expect(by(stuck as any, 'ocv').caveat).toMatch(/temperature was not measured/);
    expect(by(stuck as any, 'terminal').value).toBeNull();
    expect(by(stuck as any, 'terminal').caveat).toMatch(/temperature is not being measured/);
    // Each verdict gates only its own row.
    const restOnly = soc({ restedOcv: 12.55, restedOcvTempC: 19.625, restedOcvTempValid: false, liveVolts: 12.55, liveTempC: 19.625 });
    expect(by(restOnly as any, 'ocv').value).toBeNull();
    expect(by(restOnly as any, 'terminal').value).not.toBeNull();
    // The superseded CDR line uses no temperature, and says so in its own label.
    expect(by(stuck as any, 'ocv-cdr-line').value).not.toBeNull();
  });
  test('missing inputs give null, not a fallback', () => {
    const r = soc({});
    expect(r.every((m) => m.value === null)).toBe(true);
  });
  test('exactly one method is the headline, and it says which integrator it is', () => {
    const r = soc({ coulombPct: 70, coulombSource: 'device', restedOcv: 12.6, liveVolts: 12.1 });
    expect(r.filter((m) => m.primary)).toHaveLength(1);
    expect(r.find((m) => m.primary)!.label).toMatch(/monitor/);
    expect(by(soc({ coulombPct: 70, coulombSource: 'app' }) as any, 'coulomb').label).toMatch(/phone/);
  });
  test('the rested row carries the age of the reading', () => {
    const r = soc({ restedOcv: 12.6, restedOcvTempC: 25, restedOcvAgeS: 3 * 86400 });
    expect(by(r as any, 'ocv').caveat).toMatch(/3 days ago/);
  });
});
