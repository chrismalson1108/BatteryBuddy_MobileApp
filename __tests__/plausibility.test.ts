/**
 * The current plausibility guard (plan B3.2 with B4.7's exact rules and constants, SOC-2): a sample the
 * guard refuses adds no charge to the phone's count and no amp-hours to a log-derived trip.
 *
 * Real-data pins here are IN-SAMPLE REGRESSION PINS (the rules were written knowing the 10-18 rail rows),
 * not accuracy evidence. B4.7 adds the cross-repo equality test against firmware_vectors.json
 * `currentGuard` when the firmware header exists.
 */
import { CURRENT_GUARD, currentFullScaleA, currentVerdict, isImplausibleCurrentSample } from '../src/domain/plausibility';
import { deriveTrips, type LogPoint } from '../src/domain/trips';
import { loadFixture } from '../test-support/backtest/load';

describe('the rules, in order (B4.7)', () => {
  test('the constants are B4.7\'s, exactly', () => {
    expect(CURRENT_GUARD).toEqual({ railFrac: 0.95, rFloorOhm: 0.001, ocvFloorV: 11.6, ocvCeilV: 13.1, noiseA: 5.0, adcFsrV: 1.2, ampGain: 10 });
    expect(currentFullScaleA(100)).toBeCloseTo(1200, 9);
    expect(currentFullScaleA(null)).toBeCloseTo(1200, 9);          // no shunt reported: 100 µΩ
    expect(currentFullScaleA(50)).toBeCloseTo(2400, 9);
  });

  test('1. a positive rail: amps >= 0.95 x full scale', () => {
    expect(currentVerdict(12.6, 1140, 100)).toBe('pos-rail');
    expect(currentVerdict(12.6, 1139.9, 100)).not.toBe('pos-rail');
    expect(currentVerdict(14.2, 2280, 50)).toBe('pos-rail');
  });

  test('2. a negative rail with no voltage collapse (11.96 V at 1200 A)', () => {
    expect(currentVerdict(11.96, -1140, 100)).toBe('neg-rail-no-collapse');
    expect(currentVerdict(11.95, -1140, 100)).toBe('accept');      // a real crank collapses the voltage
    expect(currentVerdict(8.1, -1200, 100)).toBe('accept');
    expect(currentVerdict(12.6, -1139, 100)).toBe('accept');
  });

  test('3. charge the battery could not accept: amps > max(5 A, (V - 11.6 V) / 1 mΩ)', () => {
    expect(currentVerdict(12.6, 5, 100)).toBe('accept');            // the 5 A noise floor
    expect(currentVerdict(11.0, 5.01, 100)).toBe('charge-implausible');
    expect(currentVerdict(14.2, 60, 100)).toBe('accept');           // (14.2 - 11.6) / 0.001 = 2600 A
    expect(currentVerdict(11.75, 150, 100)).toBe('accept');         // on the line (150 A at 11.75 V) is accepted
    expect(currentVerdict(11.75, 150.01, 100)).toBe('charge-implausible');
    // A missing voltage drops out of the max (fmaxf ignores NaN): only the 5 A floor is left.
    expect(currentVerdict(null, 6, 100)).toBe('charge-implausible');
    expect(currentVerdict(NaN, 4, 100)).toBe('accept');
  });

  test('4. otherwise accept; a missing current is accepted (nothing to integrate)', () => {
    expect(currentVerdict(12.5, -3, 100)).toBe('accept');
    expect(currentVerdict(12.5, null, 100)).toBe('accept');
    expect(isImplausibleCurrentSample(12.5, NaN, 100)).toBe(false);
  });
});

describe('real data (in-sample regression pins)', () => {
  const fx = loadFixture('441d644f733a_20260929_20261020');

  test('733a: exactly the two +1200 A rail rows of the 10-18 ground test are refused, none of the others', () => {
    const rows = fx.samples.filter((r) => r.amps != null && Number.isFinite(r.amps));
    const shunt = fx.calibration.find((c) => c.shunt_micro_ohm != null)?.shunt_micro_ohm ?? null;
    const refused = rows.filter((r) => isImplausibleCurrentSample(r.volts, r.amps, shunt));
    // True clock 10-18 02:56:44Z and 02:57:03Z (board 02:52:23 / 02:52:42), 11.478 V and 11.912 V.
    expect(refused.map((r) => [r.epoch_s, r.volts, r.amps])).toEqual([[1792292204, 11.478, 1200], [1792292223, 11.912, 1200]]);
    expect(refused.map((r) => currentVerdict(r.volts, r.amps, shunt))).toEqual(['pos-rail', 'pos-rail']);
    expect(rows.length - refused.length).toBe(rows.length - 2);
    expect(rows.length).toBeGreaterThan(87000);
  });

  test('Lukesmobile\'s 04:40 drive: no row refused, and the trip\'s amp-hours are what they were', () => {
    const FX = require('./fixtures/lukesmobile_2026-10-02_drive.json') as { log: [number, number, number][]; cranks: [number, number][] };
    const log: LogPoint[] = FX.log.map(([e, v, a]) => ({ epoch_s: e, volts: v, amps: a, temp_c: 25, soc: null }));
    expect(log.filter((p) => isImplausibleCurrentSample(p.volts, p.amps, null))).toEqual([]);
    const trips = deriveTrips('L', log, FX.cranks.map(([seq, epochS]) => ({ seq, epochS })) as never);
    expect(trips.length).toBeGreaterThan(0);
    for (const t of trips) {
      expect(t.flaggedSamples).toBe(0);
      // The trapezoid as it was before the guard (every pair within MAX_GAP_S), recomputed independently.
      const run = log.filter((p) => p.epoch_s >= t.startedAt && p.epoch_s <= t.endedAt);
      let chg = 0, dsg = 0;
      for (let i = 1; i < run.length; i++) {
        const dt = run[i].epoch_s - run[i - 1].epoch_s;
        if (!(dt > 0 && dt <= 300)) continue;
        const a = (run[i].amps + run[i - 1].amps) / 2;
        if (a >= 0) chg += a * dt; else dsg += a * dt;
      }
      expect(t.chargeAs).toBeCloseTo(chg, 9);
      expect(t.dischargeAs).toBeCloseTo(dsg, 9);
    }
  });
});

describe('trips: a refused row is skipped as a gap is, and counted (synthetic)', () => {
  test('a +1200 A row inside a drive adds nothing and is counted; the rest integrates as before', () => {
    const T = 1_800_000_000;
    const base: LogPoint[] = Array.from({ length: 30 }, (_, i) => ({ epoch_s: T + 10 * i, volts: 14.2, amps: 20, temp_c: 30, soc: null }));
    const clean = deriveTrips('D', base, [])[0];
    // (A trip's run holds only rows at the engine's rail, so the refused row is one at 14.2 V: rule 1.)
    const railed = deriveTrips('D', base.map((p, i) => (i === 10 ? { ...p, amps: 1200 } : p)), [])[0];
    expect(clean.flaggedSamples).toBe(0);
    expect(railed.flaggedSamples).toBe(1);
    // Two 10 s intervals touch the refused row; both are skipped (20 A x 20 s), never 1200 A x anything.
    expect(railed.chargeAs).toBeCloseTo(clean.chargeAs - 20 * 20, 9);
    expect(railed.peakChargeA).toBe(20);
    // A larger shunt moves the rail: the same 1200 A at 50 µΩ (2400 A full scale) on 14.2 V is accepted.
    const wide = deriveTrips('D', base.map((p, i) => (i === 10 ? { ...p, amps: 1200 } : p)), [], { shuntMicroOhm: 50 })[0];
    expect(wide.flaggedSamples).toBe(0);
  });
});
