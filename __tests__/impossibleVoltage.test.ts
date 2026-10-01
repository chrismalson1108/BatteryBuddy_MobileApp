/**
 * The impossible-voltage warning, tested on what it decides rather than on how
 * the screen happens to spell it (cross:X-11 item 4).
 *
 * The diagnostics screen used to inline `telemetry.volts === 0`, and the only
 * guard was a grep for that string - which passes for a predicate that is
 * never evaluated, and fails for a correct one written differently.
 */
import { isImpossibleVoltage } from '../src/domain/impossibleReading';

describe('isImpossibleVoltage', () => {
  it('an exact zero conversion is impossible: the board is powered from that rail', () => {
    expect(isImpossibleVoltage({ volts: 0 })).toBe(true);
  });
  it('a missing reading (null) is a missing sensor, not an impossible reading', () => {
    expect(isImpossibleVoltage({ volts: null })).toBe(false);
  });
  it('a tiny but non-zero reading is a measurement, however odd', () => {
    expect(isImpossibleVoltage({ volts: 0.0001 })).toBe(false);
  });
  it('a normal battery voltage is fine', () => {
    expect(isImpossibleVoltage({ volts: 12.6 })).toBe(false);
  });
  it('no telemetry at all is not a warning', () => {
    expect(isImpossibleVoltage(null)).toBe(false);
    expect(isImpossibleVoltage(undefined)).toBe(false);
  });
  it('a zero CURRENT is not part of the check: 0 A at rest is correct', () => {
    expect(isImpossibleVoltage({ volts: 12.6, amps: 0 } as any)).toBe(false);
  });
});
