/**
 * A drive's amps and amp-hours with their band (src/domain/tripBands.ts, plan
 * B4.2 TEM-5 / SOC-8). Synthetic cases pin the algebra; the 733a block is an
 * IN-SAMPLE REGRESSION PIN (fixture 441d644f733a_20260929_20261020), not
 * accuracy evidence.
 */
import { currentOffsetBandA } from '../src/domain/bands';
import { CURRENT_GAIN } from '../src/domain/provenance';
import { deriveTrips, type LogPoint } from '../src/domain/trips';
import { bandText, halfWidth, tripBands } from '../src/domain/tripBands';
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
    const b = tripBands(t, log, { deviceId: '441d644f733a', shuntMicroOhm: 100 });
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
    const at100 = tripBands(t, log, { deviceId: '441d644f733a', shuntMicroOhm: 100 }).offsetAh;
    const at50 = tripBands(t, log, { deviceId: '441d644f733a', shuntMicroOhm: 50 }).offsetAh;
    expect(at50 / at100).toBeCloseTo(2, 9);
    const zeroed = tripBands(t, log, { deviceId: '441d644f733a', shuntMicroOhm: 100, zeroed: true, zeroTempC: 25 }).offsetAh;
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
  });
});

/** 733a's drives by net verdict (computed on this branch; regression pin). */
const PIN733: Record<string, number> = { in: 71, unknown: 4 };
/** 733a's drives overlapping the ground-test window (regression pin). */
const PIN733_GROUND_TEST = 9;
