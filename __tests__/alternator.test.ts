/**
 * The alternator view (OPEN_WORK §S, 11a-11c): what is already measured, in
 * one place. Ripple (11d) is deliberately absent - see domain/alternator.ts.
 */
import { driveAlternator, summarizeAlternator, MIN_LOADED_A } from '../src/domain/alternator';
import type { LogPoint, Trip } from '../src/domain/trips';

const trip = (startedAt: number, endedAt: number): Trip => ({
  id: `d:${startedAt}`, deviceId: 'd', startedAt, endedAt, durationS: endedAt - startedAt,
  startCrankSeq: null, crankSeqs: [], chargeAs: 0, dischargeAs: 0, netAh: 0,
  minVolts: 0, maxVolts: 0, peakChargeA: 0, meanChargingVolts: null, samples: 0,
});
const p = (epoch_s: number, volts: number, amps: number): LogPoint =>
  ({ epoch_s, volts, amps, temp_c: 25, soc: null });

describe('one drive', () => {
  const log = [
    p(100, 14.4, 40),   // just after the start: heaviest recharge
    p(110, 14.2, 20),
    p(120, 13.9, 5),
    p(130, 12.9, -8),   // idle, fans and lights: below charging
    p(140, 14.1, 2),
    p(500, 11.0, -300), // outside the drive - must not count
  ];
  const d = driveAlternator(trip(100, 140), log);

  it('averages only the samples where the alternator was up', () => {
    expect(d.meanChargingV).toBeCloseTo((14.4 + 14.2 + 13.9 + 14.1) / 4, 6);
    expect(d.chargingShare).toBeCloseTo(4 / 5, 6);
  });
  it('highest and lowest are over the drive only', () => {
    expect(d.maxV).toBe(14.4);
    expect(d.minV).toBe(12.9);
  });
  it('loaded output is the voltage at peak charge current', () => {
    expect(d.peakChargeA).toBe(40);
    expect(d.loadedV).toBe(14.4);
  });
  it('no loaded output from a peak that is only offset noise', () => {
    const quiet = driveAlternator(trip(0, 20), [p(0, 14.3, MIN_LOADED_A - 1), p(10, 14.3, 1)]);
    expect(quiet.loadedV).toBeNull();
  });
  it('a drive with no samples is nulls, never zeros', () => {
    const e = driveAlternator(trip(0, 10), []);
    expect([e.meanChargingV, e.maxV, e.minV, e.peakChargeA, e.loadedV]).toEqual([null, null, null, null, null]);
  });
});

describe('across drives', () => {
  it('weights the average by charging samples, not by drive', () => {
    const log = [p(0, 14.0, 10), p(1000, 14.6, 30), p(1010, 14.6, 30), p(1020, 14.6, 30)];
    const s = summarizeAlternator([trip(0, 0), trip(1000, 1020)], log);
    expect(s.meanChargingV).toBeCloseTo((14.0 + 3 * 14.6) / 4, 6);
    expect(s.drives[0].startedAt).toBe(1000); // newest first
    expect(s.worstLoadedV).toBe(14.0);
    expect(s.peakChargeA).toBe(30);
  });
  it('no drives, no numbers', () => {
    const s = summarizeAlternator([], []);
    expect(s.meanChargingV).toBeNull();
    expect(s.worstLoadedV).toBeNull();
  });
});
