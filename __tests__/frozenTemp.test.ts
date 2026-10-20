/**
 * A frozen temperature sensor, on the real 2026-10-18 log of board 441d644f733a
 * (src/domain/frozenTemp.ts, lib/tempHealth.ts; data review 2026-10-20 5.1).
 * Its P3T1755 froze at 19.625 C around 11:08Z and never moved again, still
 * flagged TEMP_VALID; cranks #85 and #86 carry the frozen value.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import FIX from './fixtures/frozenTemp_733a_2026-10-18.json';
import { CFlag, Chemistry, type CrankEvent } from '../src/device/contract';
import { measurementRefusal, measurementRefusalHint, computeSoh } from '../src/domain/estimation';
import {
  frozenHoursAround, frozenRunAround, FROZEN_ENGINE_MIN_S, FROZEN_RUN_MIN_S, type TempRow,
} from '../src/domain/frozenTemp';

const F = FIX as unknown as { cranks: { seq: number; epoch_s: number; temp_c: number }[]; log: [number, number, number, number | null][] };
const rows: TempRow[] = F.log.map(([epoch_s, volts, , temp_c]) => ({ epoch_s, volts, temp_c }));

describe('frozenRunAround on the real freeze', () => {
  test.each(F.cranks.map((c) => [c.seq, c] as const))('crank #%i sits inside a frozen run with the engine running', (_seq, c) => {
    const run = frozenRunAround(rows, c.epoch_s, c.temp_c)!;
    expect(run).not.toBeNull();
    expect(run.fromS).toBe(1792321696);              // 11:08:16Z, the first frozen reading
    expect(run.toS - run.fromS).toBeGreaterThanOrEqual(FROZEN_RUN_MIN_S);
    expect(run.engineS).toBeGreaterThanOrEqual(FROZEN_ENGINE_MIN_S);
  });

  test('control: the same morning before the freeze, a working sensor is not frozen', () => {
    // 09:02Z reads 21.94 C, a value it held for minutes, not hours.
    expect(frozenRunAround(rows, 1792312173, 21.94)).toBeNull();
  });

  test('a crank whose own temperature differs from the log around it is not matched', () => {
    expect(frozenRunAround(rows, F.cranks[0].epoch_s, 25.5)).toBeNull();
  });
});

describe('frozenRunAround thresholds', () => {
  const run = (hours: number, engine: boolean, step = 60): TempRow[] =>
    Array.from({ length: Math.floor(hours * 3600 / step) + 1 }, (_, i) => ({
      epoch_s: i * step, temp_c: 20, volts: engine && i * step < 20 * 60 ? 14.1 : 12.6,
    }));
  test('parked and constant is never enough on its own (a heated garage can hold one LSB for hours)', () => {
    expect(frozenRunAround(run(3, false), 3600, 20)).toBeNull();
    expect(frozenRunAround(run(14, false), 3600, 20)).toBeNull();
  });
  test('with a 20-minute drive inside: frozen from FROZEN_RUN_MIN_S', () => {
    expect(frozenRunAround(run(1.5, true), 600, 20)).toBeNull();
    expect(frozenRunAround(run(FROZEN_RUN_MIN_S / 3600 + 0.1, true), 600, 20)).not.toBeNull();
  });
  test('rows with no temperature do not break a run', () => {
    const xs = run(2.5, true).map((r, i) => (i % 7 === 3 ? { ...r, temp_c: null } : r));
    expect(frozenRunAround(xs, 600, 20)).not.toBeNull();
  });
  test('hourly rollups: identical averages through a drive', () => {
    const hours = Array.from({ length: 4 }, (_, i) => ({ hour_s: 3600 * (10 + i), temp_avg: 19.63, v_max: i === 1 ? 14.2 : 12.7, n: 60 }));
    expect(frozenHoursAround(hours, 3600 * 11 + 100, 19.625)).not.toBeNull();
    expect(frozenHoursAround(hours.map((h, i) => ({ ...h, temp_avg: 19.63 + i * 0.06 })), 3600 * 11 + 100, 19.63)).toBeNull();
  });
});

describe('the gate refuses it, and says why', () => {
  const crank = (over: Partial<CrankEvent> = {}): CrankEvent => ({
    seq: 85, uptimeMs: 0, epochS: 1792340114, vRest: 12.62, vMin: 8.3, iPeak: -830, iAtVmin: -830, durationMs: 900,
    rInt: 0.0052, ccaEst: 0, tempC: 19.63, sampleCount: 4000, flags: 70, bucketMs: 0.256, prePoints: 0,
    vMax: 14, iMax: 0, tVminMs: 0, tIpeakMs: 0, tRecoverMs: null, tCatchMs: 300, ...over,
  } as CrankEvent);
  test('temp-frozen and current-clipped are refusals with their own sentence', () => {
    expect(measurementRefusal(crank(), Chemistry.Flooded)).toBeNull();
    const r = measurementRefusal(crank({ tempFrozen: true }), Chemistry.Flooded)!;
    expect(r.reason).toBe('temp-frozen');
    expect(measurementRefusalHint(r)).toContain('temperature reading was stuck');
    const k = measurementRefusal(crank({ flags: 70 | CFlag.CURRENT_CLIPPED }), Chemistry.Flooded)!;
    expect(k.reason).toBe('current-clipped');
    expect(measurementRefusalHint(k)).toContain('reads high');
  });
});

test('markFrozenTemps over the shim database: #85 and #86 marked, and the headline leaves them out', async () => {
  let DB!: typeof import('../src/db');
  let T!: typeof import('../src/lib/tempHealth');
  jest.isolateModules(() => {
    DB = require('../src/db');
    T = require('../src/lib/tempHealth');
  });
  const dev = '441d644f733a';
  await DB.insertSamples(dev, F.log.map(([epochS, volts, amps, tempC]) => ({ epochS, volts, amps, tempC, soc: null })) as any);
  const base = {
    uptimeMs: 0, vRest: 12.62, vMin: 8.3, iPeak: -830, iAtVmin: -830, durationMs: 900, rInt: 0.0052, ccaEst: 0,
    sampleCount: 4000, flags: 70, bucketMs: 0.256, prePoints: 0, vMax: 14, iMax: 0, tVminMs: 0, tIpeakMs: 0,
    tRecoverMs: null, tCatchMs: 300,
  };
  const cranks = [
    ...F.cranks.map((c) => ({ ...base, seq: c.seq, epochS: c.epoch_s, tempC: c.temp_c })),
    { ...base, seq: 70, epochS: 1792312173, tempC: 21.94 },   // the working sensor, same morning
  ] as CrankEvent[];
  const marked = await T.markFrozenTemps(dev, cranks);
  expect(marked.filter((c) => c.tempFrozen).map((c) => c.seq).sort()).toEqual([85, 86]);
  const soh = computeSoh({ cranks: marked, ratedCca: 640, chemistry: Chemistry.Flooded, now: 1792353600 });
  expect(soh.cranksUsable).toBe(1);
});

test('RawState byte 2 bit 4 (firmware 0.33.0 TEMP_STUCK) decodes; 0 is "not reported"', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { tempStuckFromFlags } = require('../src/device/codec');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { RawFlag } = require('../src/device/contract');
  expect(RawFlag.TEMP_STUCK).toBe(0x10);
  expect(tempStuckFromFlags(0x13)).toBe(true);
  expect(tempStuckFromFlags(0x03)).toBe(false);
  expect(tempStuckFromFlags(0)).toBeNull();
  expect(tempStuckFromFlags(null)).toBeNull();
});
