/**
 * A drive's amps and amp-hours with their band (src/domain/tripBands.ts, plan
 * B4.2 TEM-5 / SOC-8). Synthetic cases pin the algebra; the 733a block is an
 * IN-SAMPLE REGRESSION PIN (fixture 441d644f733a_20260929_20261020), not
 * accuracy evidence.
 */
import { tripAlternatorLow, tripAlternatorWatchV } from '../src/domain/alerts';
import { currentOffsetBandA } from '../src/domain/bands';
import { CURRENT_GAIN } from '../src/domain/provenance';
import { deriveTrips, type LogPoint } from '../src/domain/trips';
import { bandText, halfWidth, tripBands, tripCalAt } from '../src/domain/tripBands';
import { offsetCalFrom } from '../src/lib/tripParkData';
import { loadFixture } from '../test-support/backtest/load';
import { excludedFor } from '../test-support/backtest/exclusions';
import { viewAnnotations } from '../test-support/backtest/replay';

const T0 = 1_790_000_000;
const row = (epoch_s: number, volts: number, amps: number, temp_c: number | null): LogPoint => ({ epoch_s, volts, amps, temp_c, soc: null });

/** `mins` of charging at `amps` and 25 °C (10 s rows), then a minute parked. */
function drive(mins: number, amps: number, temp: number | null = 25): LogPoint[] {
  const out: LogPoint[] = [];
  for (let s = 0; s <= mins * 60; s += 10) out.push(row(T0 + s, 14.1, amps, temp));
  for (let s = 60; s <= 120; s += 60) out.push(row(T0 + mins * 60 + s, 12.6, -0.05, temp));
  return out;
}
const tripOf = (log: LogPoint[], shunt: number | null = 100) => deriveTrips('D', log, [], { shuntMicroOhm: shunt })[0];

describe('tripBands (synthetic)', () => {
  test('the offset is integrated over the drive at each row\'s temperature: unzeroed 733a at 25 °C is 375 mA x the hours', () => {
    const log = drive(30, 18);
    const t = tripOf(log);
    // The rows' 25 °C is a measurement (a verdict passed: with none, no temperature counts as measured).
    const b = tripBands(t, log, { deviceId: '441d644f733a', shuntMicroOhm: 100 }, { tempValidAt: () => true });
    const integratedS = 30 * 60;   // the 10 s rows; the parked tail is not part of the drive
    expect(b.offsetAh).toBeCloseTo(currentOffsetBandA({ deviceId: '441d644f733a', shuntMicroOhm: 100 }, 25).a * integratedS / 3600, 6);
    // The gain term is 3 % of the throughput the figure counts.
    const g = b.net.terms.find((x) => x.id === 'current-gain')!;
    expect(g.hi).toBeCloseTo(CURRENT_GAIN.unverified * (t.chargeAs + Math.abs(t.dischargeAs)) / 3600, 9);
    expect(b.net.caps).toEqual(expect.arrayContaining(['unzeroed-current']));
    expect(b.netVerdict).toBe('in');
    expect(bandText(b.net, 'Ah')).toMatch(/^± \d\.\d\d Ah$/);
  });

  test('universality: the offset in amps scales with 1/shunt (a 50 µΩ shunt doubles it) and a zeroed channel narrows it', () => {
    const log = drive(30, 18);
    const t = tripOf(log);
    const at100 = tripBands(t, log, { deviceId: '441d644f733a', shuntMicroOhm: 100 }, { tempValidAt: () => true }).offsetAh;
    const at50 = tripBands(t, log, { deviceId: '441d644f733a', shuntMicroOhm: 50 }, { tempValidAt: () => true }).offsetAh;
    expect(at50 / at100).toBeCloseTo(2, 9);
    const zeroed = tripBands(t, log, { deviceId: '441d644f733a', shuntMicroOhm: 100, zeroed: true, zeroTempC: 25 }, { tempValidAt: () => true }).offsetAh;
    expect(zeroed).toBeLessThan(at100);
  });

  test('a temperature that is not a measurement takes the invalid band (wider), never the stuck value\'s', () => {
    const log = drive(30, 18, 25);
    const t = tripOf(log);
    const cal = { deviceId: '441d644f733a', shuntMicroOhm: 100, zeroed: true, zeroTempC: 25 };
    const valid = tripBands(t, log, cal, { tempValidAt: () => true }).offsetAh;
    const invalid = tripBands(t, log, cal, { tempValidAt: () => false });
    expect(invalid.offsetAh).toBeGreaterThan(valid);
    expect(invalid.net.caps).toContain('temperature-invalid');
    // No verdict passed at all: the invalid band too, never the raw reading's (B4.2 review round 2: it failed open).
    const none = tripBands(t, log, cal);
    expect(none.offsetAh).toBeCloseTo(invalid.offsetAh, 12);
    expect(none.net.caps).toContain('temperature-invalid');
  });

  test('a net inside its band reads no direction; a refused row is counted and carries no current', () => {
    const small = drive(3, 0.02);
    const ts = tripOf(small);
    expect(tripBands(ts, small, { deviceId: '441d644f733a', shuntMicroOhm: 100 }).netVerdict).toBe('unknown');
    const railed = drive(10, 18).map((p, i) => (i === 20 ? { ...p, amps: 1250 } : p));
    const tr = tripOf(railed);
    const b = tripBands(tr, railed, { deviceId: '441d644f733a', shuntMicroOhm: 100 });
    expect(b.refusedRows).toBe(1);
    expect(tr.flaggedSamples).toBe(1);
    expect(b.peakCharge!.value).toBe(18);
    expect(halfWidth(b.peakCharge!)).toBeGreaterThan(0.3);   // the unzeroed offset alone is 0.375 A at 25 °C
  });
});

test('a drive overlapping an annotation that excludes current names it; another board\'s does not count', () => {
  const log = drive(10, 18);
  const t = tripOf(log);
  const ann = (device_id: string, kind: string) => ({ id: `${device_id}:${kind}`, device_id, kind, from_s: T0 + 60, to_s: T0 + 120, source: 'owner',
    detector: null, detector_version: null, params: null, note: null, retracted_at: null, created_at: 0, updated_at: 0 });
  const cal = { deviceId: 'D1', shuntMicroOhm: 100 };
  expect(tripBands(t, log, cal, { annotations: [ann('D1', 'GROUND_TEST')] as any }).currentExcludedBy).toEqual(['GROUND_TEST']);
  expect(tripBands(t, log, cal, { annotations: [ann('D2', 'GROUND_TEST')] as any }).currentExcludedBy).toEqual([]);
  // TEMP_FROZEN excludes temperature, not current.
  expect(tripBands(t, log, cal, { annotations: [ann('D1', 'TEMP_FROZEN')] as any }).currentExcludedBy).toEqual([]);
});

describe('the calibration a drive was measured under, not today\'s (B4.2 review)', () => {
  const dev = '441d644f733a';
  /** A Config snapshot as the phone stores it (device_calibration). */
  const snap = (read_at: number, o: Record<string, unknown> = {}) => ({
    device_id: dev, read_at, calibrated_at: null, volts_calibrated: 0, zeroed: 0, zero_temp_c: null, shunt_micro_ohm: 100,
    itc_counts_per_c: null, shunt_verified: 0, zero_forced: null, self_current_set: null, ...o,
  }) as any;
  /** A 1 h drive at 0.3 A (10 s rows, 25 °C) from T0. */
  const hourDrive = (): LogPoint[] => {
    const out: LogPoint[] = [];
    for (let s = 0; s <= 3600; s += 10) out.push(row(T0 + s, 14.1, 0.3, 25));
    return out;
  };

  test('a zero a day AFTER the drive: the unzeroed band and no direction, not the zeroed band', () => {
    const log = hourDrive();
    const t = tripOf(log);
    const snaps = [snap(T0 - 86400), snap(T0 + 86400, { zeroed: 1, zero_temp_c: 25, calibrated_at: T0 + 86400 - 60 })];
    const { cal } = offsetCalFrom(snaps, dev);
    expect(cal.zeroed).toBe(true);
    expect(cal.zeroedAtS).toBe(T0 + 86400);   // the LATEST the zero can have taken effect (its first zeroed read)
    const b = tripBands(t, log, cal, { tempValidAt: () => true, deviceZeroed: 1 });
    expect(b.calApplied.zeroed).toBe(false);
    // 375 mA x 1 h of the unzeroed offset at 25 °C, plus the gain: the 0.3 Ah net does not clear it.
    expect(b.offsetAh).toBeCloseTo(currentOffsetBandA({ deviceId: dev, shuntMicroOhm: 100 }, 25).a, 3);
    expect(b.netVerdict).toBe('unknown');
    expect(b.net.caps).toContain('unzeroed-current');
    // Control: the same drive a day after the zero takes the zeroed band, and its net clears it.
    const later = hourDrive().map((p) => ({ ...p, epoch_s: p.epoch_s + 2 * 86400 }));
    const b2 = tripBands(tripOf(later), later, cal, { tempValidAt: () => true, deviceZeroed: 1 });
    expect(b2.calApplied.zeroed).toBe(true);
    expect(b2.offsetAh).toBeLessThan(0.1);
    expect(b2.netVerdict).toBe('in');
  });

  test('the devices row and the snapshot must both say zeroed; an itc or shunt check of unknown age is not applied', () => {
    const z = { deviceId: dev, shuntMicroOhm: 100, zeroed: true, zeroTempC: 25, zeroedAtS: T0 - 86400, itcCountsPerC: 3, itcAtS: null, shuntVerified: true, shuntVerifiedAtS: null };
    const at = tripCalAt(z, T0, 1);
    expect(at.zeroed).toBe(true);
    expect(at.itcCountsPerC).toBeNull();
    expect(at.shuntVerified).toBe(false);
    expect(tripCalAt(z, T0, 0).zeroed).toBe(false);
    expect(tripCalAt(z, T0, null).zeroed).toBe(false);
    // Known to predate the drive: applied.
    const known = tripCalAt({ ...z, itcAtS: T0 - 3600, shuntVerifiedAtS: T0 - 3600 }, T0, 1);
    expect([known.itcCountsPerC, known.shuntVerified]).toEqual([3, true]);
    // Set after the drive: not applied.
    const after = tripCalAt({ ...z, itcAtS: T0 + 3600, shuntVerifiedAtS: T0 + 3600 }, T0, 1);
    expect([after.itcCountsPerC, after.shuntVerified]).toEqual([null, false]);
  });

  test('offsetCalFrom: when the itc and the shunt check took effect, from the newest unbroken run of snapshots', () => {
    const snaps = [
      snap(T0, { itc_counts_per_c: 2 }),
      snap(T0 + 100, { itc_counts_per_c: 3, shunt_verified: 1 }),
      snap(T0 + 200, { itc_counts_per_c: 3, shunt_verified: 1 }),
    ];
    const { cal } = offsetCalFrom(snaps, dev);
    expect([cal.itcCountsPerC, cal.itcAtS, cal.shuntVerified, cal.shuntVerifiedAtS]).toEqual([3, T0 + 100, true, T0 + 100]);
    expect(offsetCalFrom([], dev).cal).toEqual({ deviceId: dev });
  });

  test('the band covers exactly the run deriveTrips integrates: a dip row is integrated across, at the widest temperature inside', () => {
    // A 30 min drive with one 12.9 V dip row in the middle (a refused, railed one): deriveTrips integrates across it.
    const log = drive(30, 18).map((p, i) => (i === 90 ? { ...p, volts: 12.9, amps: 1250 } : p));
    const t = tripOf(log);
    const b = tripBands(t, log, { deviceId: dev, shuntMicroOhm: 100 }, { tempValidAt: () => true });
    expect(b.refusedRows).toBe(t.flaggedSamples);
    expect(b.offsetAh).toBeCloseTo(currentOffsetBandA({ deviceId: dev, shuntMicroOhm: 100 }, 25).a * (30 * 60) / 3600, 6);
    // A hot dip row (45 °C) widens the interval it sits in, though its current is not integrated.
    const hot = log.map((p, i) => (i === 90 ? { ...p, temp_c: 45 } : p));
    const bh = tripBands(tripOf(hot), hot, { deviceId: dev, shuntMicroOhm: 100 }, { tempValidAt: () => true });
    expect(bh.offsetAh).toBeGreaterThan(b.offsetAh);
  });
});

describe('the offset band the mean charging current is judged with (B4.4 hand-off: tripAlternatorLow)', () => {
  const dev = '441d644f733a';
  /** `mins` of charging at `volts` and `amps`, 10 s rows, temperature from `tempAt(s)`. */
  const lowDrive = (mins: number, volts: number, amps: number, tempAt: (s: number) => number | null = () => 20): LogPoint[] => {
    const out: LogPoint[] = [];
    for (let s = 0; s <= mins * 60; s += 10) out.push(row(T0 + s, volts, amps, tempAt(s)));
    for (let s = 60; s <= 120; s += 60) out.push(row(T0 + mins * 60 + s, 12.6, -0.05, 20));
    return out;
  };

  test('it is the widest row band among the rows the mean averages, at each row\'s judged temperature', () => {
    const cal = { deviceId: dev, shuntMicroOhm: 100 };
    const log = lowDrive(20, 13.3, 0.3);
    const b = tripBands(tripOf(log), log, cal, { tempValidAt: () => true });
    expect(b.chargingOffsetA).toBeCloseTo(currentOffsetBandA(cal, 20).a, 12);   // 733a unzeroed at 20 °C: 0.435 A
    // One hot row widens it; an invalid temperature takes the invalid band; no verdict passed is the invalid band too.
    const hot = lowDrive(20, 13.3, 0.3, (s) => (s === 600 ? 45 : 20));
    expect(tripBands(tripOf(hot), hot, cal, { tempValidAt: () => true }).chargingOffsetA).toBeCloseTo(currentOffsetBandA(cal, 45).a, 12);
    expect(tripBands(tripOf(log), log, cal, { tempValidAt: () => false }).chargingOffsetA).toBeCloseTo(currentOffsetBandA(cal, null).a, 12);
    expect(tripBands(tripOf(log), log, cal).chargingOffsetA).toBeCloseTo(currentOffsetBandA(cal, null).a, 12);
    // Universality: a 50 µΩ shunt doubles it; a zeroed channel narrows it.
    expect(tripBands(tripOf(log), log, { ...cal, shuntMicroOhm: 50 }, { tempValidAt: () => true }).chargingOffsetA! / b.chargingOffsetA!).toBeCloseTo(2, 9);
    expect(tripBands(tripOf(log), log, { ...cal, zeroed: true, zeroTempC: 25 }, { tempValidAt: () => true }).chargingOffsetA!).toBeLessThan(b.chargingOffsetA!);
    // A refused (railed) row is not in the mean, so its temperature is not in the band.
    const railedHot = lowDrive(20, 13.3, 0.3, (s) => (s === 600 ? 45 : 20)).map((p) => (p.epoch_s === T0 + 600 ? { ...p, amps: 1250 } : p));
    expect(tripBands(tripOf(railedHot), railedHot, cal, { tempValidAt: () => true }).chargingOffsetA).toBeCloseTo(currentOffsetBandA(cal, 20).a, 12);
  });

  test('a drive below the watch voltage at a mean +0.3 A: cautioned when banded (733a unzeroed), not by the point rule', () => {
    const cal = { deviceId: dev, shuntMicroOhm: 100 };
    const log = lowDrive(20, 13.3, 0.3);
    const t = tripOf(log);
    const b = tripBands(t, log, cal, { tempValidAt: () => true });
    expect(t.meanChargingAmps).toBeCloseTo(0.3, 9);
    expect(tripAlternatorLow(t)).toBe(false);                                                  // point rule: 0.3 > 0.2 clears it
    expect(tripAlternatorLow({ ...t, meanChargingOffsetA: b.chargingOffsetA })).toBe(true);    // 0.3 - 0.435 < 0.2: inconclusive
    // A drive taking a clear charge (3 A) stays cleared; one at 0.1 A stays cautioned either way.
    const charging = lowDrive(20, 13.3, 3);
    const tc = tripOf(charging);
    expect(tripAlternatorLow({ ...tc, meanChargingOffsetA: tripBands(tc, charging, cal, { tempValidAt: () => true }).chargingOffsetA })).toBe(false);
    const flat = lowDrive(20, 13.3, 0.1);
    const tf = tripOf(flat);
    expect(tripAlternatorLow(tf)).toBe(true);
    expect(tripAlternatorLow({ ...tf, meanChargingOffsetA: tripBands(tf, flat, cal, { tempValidAt: () => true }).chargingOffsetA })).toBe(true);
    // No charging rows at all: no band.
    const parked = [row(T0, 12.6, -0.05, 20), row(T0 + 60, 12.6, -0.05, 20)];
    expect(tripBands({ startedAt: T0, endedAt: T0 + 60, chargeAs: 0, dischargeAs: 0, netAh: 0, peakChargeA: 0 }, parked, cal).chargingOffsetA).toBeNull();
  });
});

describe('733a drives (IN-SAMPLE REGRESSION PIN)', () => {
  test('how many of its drives\' nets clear their band on the unzeroed channel', () => {
    const fx = loadFixture('441d644f733a_20260929_20261020');
    const log: LogPoint[] = fx.samples.filter((s) => s.volts != null && s.amps != null)
      .map((s) => ({ epoch_s: s.epoch_s, volts: s.volts!, amps: s.amps!, temp_c: s.temp_c, soc: s.soc }));
    const valid = new Map(fx.samples.map((s) => [s.epoch_s, !excludedFor(s.dq, 'temperature')]));
    const trips = deriveTrips(fx.header.device, log, [], { shuntMicroOhm: 100 });
    const cal = { deviceId: fx.header.device, shuntMicroOhm: 100, zeroed: false };
    const anns = viewAnnotations(fx, Infinity);
    const bands = trips.map((t) => tripBands(t, log, cal, { tempValidAt: (e) => valid.get(e) === true, annotations: anns }));
    const tally = bands.map((b) => b.netVerdict).reduce<Record<string, number>>((m, v) => ({ ...m, [v]: (m[v] ?? 0) + 1 }), {});
    expect(trips.length).toBeGreaterThan(0);
    expect(tally).toEqual(PIN733);
    // D20: the drives inside the provisional ground-test window [10-18 02:50Z, 10-20 05:00Z) are flagged.
    const gt = trips.filter((t, i) => bands[i].currentExcludedBy.includes('GROUND_TEST'));
    expect(gt.every((t) => t.endedAt >= 1792291800 && t.startedAt < 1792472400)).toBe(true);
    expect(gt.length).toBe(PIN733_GROUND_TEST);
    // The alternator caution on the trip screen, before (point rule) and after (judged with chargingOffsetA).
    const point = trips.filter((t) => tripAlternatorLow(t)).length;
    const banded = trips.filter((t, i) => tripAlternatorLow({ ...t, meanChargingOffsetA: bands[i].chargingOffsetA })).length;
    const belowWatch = trips.filter((t) => t.meanChargingVolts != null && t.meanChargingVolts < tripAlternatorWatchV(t.meanChargingTempC)).length;
    expect({ point, banded, belowWatch }).toEqual(PIN733_ALT_LOW);
  });
});

describe('7402 drives (IN-SAMPLE REGRESSION PIN, second board)', () => {
  test('the trip-screen alternator caution, point rule vs judged with the offset band', () => {
    const fx = loadFixture('441d644f7402_20260925_20261002');
    const log: LogPoint[] = fx.samples.filter((s) => s.volts != null && s.amps != null)
      .map((s) => ({ epoch_s: s.epoch_s, volts: s.volts!, amps: s.amps!, temp_c: s.temp_c, soc: s.soc }));
    const valid = new Map(fx.samples.map((s) => [s.epoch_s, !excludedFor(s.dq, 'temperature')]));
    const trips = deriveTrips(fx.header.device, log, [], { shuntMicroOhm: 100 });
    const cal = { deviceId: fx.header.device, shuntMicroOhm: 100, zeroed: false };
    const bands = trips.map((t) => tripBands(t, log, cal, { tempValidAt: (e) => valid.get(e) === true }));
    const point = trips.filter((t) => tripAlternatorLow(t)).length;
    const banded = trips.filter((t, i) => tripAlternatorLow({ ...t, meanChargingOffsetA: bands[i].chargingOffsetA })).length;
    const belowWatch = trips.filter((t) => t.meanChargingVolts != null && t.meanChargingVolts < tripAlternatorWatchV(t.meanChargingTempC)).length;
    expect(trips.length).toBeGreaterThan(0);
    // Banding never clears a drive the point rule flags.
    expect(banded).toBeGreaterThanOrEqual(point);
    expect({ drives: trips.length, point, banded, belowWatch }).toEqual(PIN7402_ALT_LOW);
  });
});

/** 7402: drives with the alternator caution, point vs banded, and how many sit below the watch voltage at all (regression pin). */
const PIN7402_ALT_LOW = { drives: 3, point: 0, banded: 0, belowWatch: 0 };

/** 733a's drives by net verdict (computed on this branch; regression pin). */
const PIN733: Record<string, number> = { in: 71, unknown: 4 };
/** 733a's drives overlapping the ground-test window (regression pin). */
const PIN733_GROUND_TEST = 9;
/** 733a's drives with the trip-screen alternator caution: point rule vs judged with the offset band (regression pin). */
const PIN733_ALT_LOW = { point: 0, banded: 0, belowWatch: 0 };
