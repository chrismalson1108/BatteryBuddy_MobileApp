/**
 * Luke-feedback audit #19 (the fixable part): the drive screen judged the
 * alternator against a flat 13.5 V while alternator_low compensates for
 * temperature and requires the battery not to be gaining charge - so a hot
 * drive the alert had cleared still read "low for a running engine".
 */
import { alternatorLowFloorV, tripAlternatorLow, tripAlternatorWatchV } from '../src/domain/alerts';
import { deriveTrips, type LogPoint } from '../src/domain/trips';

describe('tripAlternatorWatchV', () => {
  it('13.5 V at or below 25 C and with no temperature', () => {
    expect(tripAlternatorWatchV(25)).toBeCloseTo(13.5, 5);
    expect(tripAlternatorWatchV(0)).toBeCloseTo(13.5, 5);
    expect(tripAlternatorWatchV(null)).toBeCloseTo(13.5, 5);
  });

  it('drops with the same slope as the alert floor, and stops at the same line', () => {
    for (const c of [30, 41, 50]) {
      expect(tripAlternatorWatchV(25) - tripAlternatorWatchV(c)).toBeCloseTo(alternatorLowFloorV(25) - alternatorLowFloorV(c), 5);
    }
    expect(tripAlternatorWatchV(200)).toBe(13.0);
  });
});

describe('tripAlternatorLow', () => {
  it('the R4 case: 13.4 V on a 48 C afternoon, battery taking 1.5 A - not low', () => {
    expect(tripAlternatorLow({ meanChargingVolts: 13.4, meanChargingTempC: 48, meanChargingAmps: 1.5 })).toBe(false);
  });

  it('13.4 V at 48 C is above the hot floor even with no charge going in', () => {
    expect(tripAlternatorLow({ meanChargingVolts: 13.4, meanChargingTempC: 48, meanChargingAmps: 0 })).toBe(false);
  });

  it('13.4 V at 20 C with no charge going in IS low (the control)', () => {
    expect(tripAlternatorLow({ meanChargingVolts: 13.4, meanChargingTempC: 20, meanChargingAmps: 0.1 })).toBe(true);
  });

  it('low voltage but the battery gaining charge - not low, as in the alert', () => {
    expect(tripAlternatorLow({ meanChargingVolts: 13.3, meanChargingTempC: 20, meanChargingAmps: 3 })).toBe(false);
  });

  it('no current to judge by does not raise it', () => {
    expect(tripAlternatorLow({ meanChargingVolts: 13.3, meanChargingTempC: 20, meanChargingAmps: null })).toBe(false);
  });

  it('B4.4: given the offset band, only a WHOLE band above 0.2 A clears the drive (as the alert judges it)', () => {
    const at = (amps: number, U: number) => tripAlternatorLow({ meanChargingVolts: 13.3, meanChargingTempC: 20, meanChargingAmps: amps, meanChargingOffsetA: U });
    // 733a's unzeroed band at 20 C: (37.5 + 1.2 x 5) uV / 100 uOhm = 435 mA.
    expect(at(0.5, 0.435)).toBe(true);   // was cleared by the point rule (0.5 > 0.2); the band straddles the line
    expect(at(3, 0.435)).toBe(false);    // 3 - 0.435 >= 0.2: charging, whatever the offset
    expect(at(0.1, 0.435)).toBe(true);
    // Never clears what the point rule flags: every mean at or under 0.2 A stays low.
    for (const a of [-1, 0, 0.2]) expect(at(a, 0)).toBe(true);
    // Without the band, today's rule.
    expect(tripAlternatorLow({ meanChargingVolts: 13.3, meanChargingTempC: 20, meanChargingAmps: 0.5 })).toBe(false);
  });

  it('no charging at all: nothing to say', () => {
    expect(tripAlternatorLow({ meanChargingVolts: null, meanChargingTempC: null, meanChargingAmps: null })).toBe(false);
  });
});

it('deriveTrips carries the charging rows\' mean temperature and current', () => {
  const t0 = 1_790_000_000;
  const log: LogPoint[] = [];
  for (let s = 0; s <= 600; s += 10) log.push({ epoch_s: t0 + s, volts: 14.0, amps: s < 300 ? 2 : 0, temp_c: s < 300 ? 40 : 50, soc: null });
  const [trip] = deriveTrips('d', log, []);
  expect(trip.meanChargingTempC).toBeCloseTo((30 * 40 + 31 * 50) / 61, 5);
  expect(trip.meanChargingAmps).toBeCloseTo((30 * 2) / 61, 5);
});
