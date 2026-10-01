/// <reference types="node" />
/**
 * getWaveform rebuilds a trace's time axis as (i - pre_points) * bucket_ms.
 *
 * ⚠️ THE REBUILT AXIS CARRIED FLOAT NOISE. 0.256 is not exact in binary, so
 * 282 of the first 2000 points came back as e.g. -79.61600000000001 - a value
 * the board never meant, written verbatim into the export's t_ms column and,
 * through the sync forwarder, the mirror (waveformRow rounds, the export did
 * not). Rounded to 3 decimals here, as saveWaveform and waveformRow do: the
 * microsecond grid bucket_us exists to guarantee, and nothing finer.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import type { CrankEvent } from '../src/device/contract';

type Repo = typeof import('../src/db');
function fresh(): Repo {
  let DB!: Repo;
  jest.isolateModules(() => { DB = require('../src/db'); });
  return DB;
}

const DEV = '441d644f733a';
const crank = (bucketMs: number | null): CrankEvent => ({
  seq: 7, uptimeMs: 1000, epochS: 1_790_000_000, vRest: 12.6, vMin: 9.9, iPeak: -400, durationMs: 800,
  rInt: 0.005, ccaEst: 500, tempC: 20, sampleCount: 2000, flags: 0, bucketMs, prePoints: 312,
  vMax: 14.2, iMax: 40, iAtVmin: -390, tVminMs: 60, tIpeakMs: 45, tRecoverMs: 700, tCatchMs: 650,
});

test('the rebuilt axis is on the 3-decimal grid, with no float noise', async () => {
  const DB = fresh();
  await DB.insertCranks(DEV, null, [crank(0.256)]);
  await DB.saveWaveform(DEV, 7, Array.from({ length: 2000 }, (_, i) => ({ tMs: i, volts: 12, amps: -1 })));
  const pts = (await DB.getWaveform(DEV, 7))!;
  expect(pts).toHaveLength(2000);
  expect(pts[1].tMs).toBe(-79.616);
  expect(pts[312].tMs).toBe(0);
  const noisy = pts.filter((p) => p.tMs !== Math.round(p.tMs * 1000) / 1000 || String(p.tMs).length > 9);
  expect(noisy).toEqual([]);
  // Still the arithmetic, not the stored values: point i is (i - 312) * 0.256 to 1 us.
  pts.forEach((p, i) => expect(Math.abs(p.tMs - (i - 312) * 0.256)).toBeLessThan(5e-4));
});

test('a crank with no bucket keeps the stored (already rounded) axis', async () => {
  const DB = fresh();
  await DB.insertCranks(DEV, null, [crank(null)]);
  await DB.saveWaveform(DEV, 7, [{ tMs: -1.0004, volts: 12, amps: 0 }, { tMs: 0.2564, volts: 11, amps: -9 }]);
  expect((await DB.getWaveform(DEV, 7))!.map((p) => p.tMs)).toEqual([-1, 0.256]);
});
