/// <reference types="node" />
/**
 * The waveform's 256 us time axis survives storage.
 *
 * ⚠️ W1-057. The board samples at 3906 SPS and stores one point per
 * conversion, so bucket_ms is 0.256 and four consecutive points share one
 * whole millisecond. saveWaveform packed `Math.round(p.tMs)`, so every group
 * of about four points collapsed onto one tMs - the stored trace sat on a 1 ms
 * grid and the inrush edge, about twenty samples wide at full rate, resolved
 * to five steps. The exactness bucket_us was introduced to guarantee was
 * thrown away by the packer, locally and (via the sync forwarder, which reads
 * through getWaveform) in the cloud. The firmware was blamed; it was right.
 *
 * Two fixes, both here: the packer keeps three decimals, and the reader
 * rebuilds the axis from the crank's own bucket_ms / pre_points when it has
 * them - the stored tMs is then not even consulted, so the twenty rows already
 * rounded on phones repair themselves on read. Only a crank with no bucket
 * (firmware before the field) falls back to what was stored.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import type { CrankEvent, WaveformPoint } from '../src/device/contract';

type Repo = typeof import('../src/db');

function fresh(): Repo {
  let DB!: Repo;
  jest.isolateModules(() => { DB = require('../src/db'); });
  return DB;
}

const DEV = '441d644f733a';
const BUCKET = 0.256;

function crank(seq: number, bucketMs: number | null, prePoints: number): CrankEvent {
  return {
    seq, uptimeMs: seq * 1000, epochS: 1_790_000_000 + seq, vRest: 12.6, vMin: 9.8, iPeak: -300,
    durationMs: 800, rInt: 0.005, ccaEst: 500, tempC: 20, sampleCount: 4, flags: 0, bucketMs, prePoints,
    vMax: 14, iMax: 10, iAtVmin: -290, tVminMs: 40, tIpeakMs: 30, tRecoverMs: 600, tCatchMs: 700,
  };
}

/** Four points on the real grid, one before the trigger. */
const POINTS: WaveformPoint[] = [-1, 0, 1, 2].map((k) => ({ tMs: k * BUCKET, volts: 12.6 - k * 0.1, amps: -k * 50 }));
const tAxis = (pts: WaveformPoint[]) => pts.map((p) => p.tMs);

describe('the packer', () => {
  test('keeps three decimals, so the points no longer collapse onto whole milliseconds', async () => {
    const DB = fresh();
    // No crank row: the reader has no bucket to rebuild from, so what comes
    // back is exactly what was stored.
    await DB.saveWaveform(DEV, 1, POINTS);
    const back = (await DB.getWaveform(DEV, 1))!;
    // Before the fix: [0, 0, 0, 1].
    expect(tAxis(back)).toEqual([-0.256, 0, 0.256, 0.512]);
    expect(back.map((p) => p.volts)).toEqual([12.7, 12.6, 12.5, 12.4]);
    expect(back.map((p) => p.amps)).toEqual([50, 0, -50, -100]);
  });

  test('rounds to the third decimal rather than truncating', async () => {
    const DB = fresh();
    await DB.saveWaveform(DEV, 2, [{ tMs: 0.2559999, volts: 12, amps: 0 }, { tMs: 1.0004, volts: 12, amps: 0 }]);
    expect(tAxis((await DB.getWaveform(DEV, 2))!)).toEqual([0.256, 1]);
  });
});

describe('the reader', () => {
  test('rebuilds the axis from the crank\'s bucket_ms and pre_points, ignoring the stored tMs', async () => {
    const DB = fresh();
    await DB.insertCranks(DEV, null, [crank(3, BUCKET, 1)]);
    // A row as the old packer left it: whole milliseconds.
    await (await DB.db()).runAsync(
      'INSERT INTO waveforms (device_id, seq, points) VALUES (?,?,?)',
      [DEV, 3, JSON.stringify([[0, 12.7, 50], [0, 12.6, 0], [0, 12.5, -50], [1, 12.4, -100]])]);
    const back = (await DB.getWaveform(DEV, 3))!;
    expect(back).toHaveLength(4);
    tAxis(back).forEach((t, i) => expect(t).toBeCloseTo((i - 1) * BUCKET, 9));
    expect(back.map((p) => p.volts)).toEqual([12.7, 12.6, 12.5, 12.4]);
  });

  test('a pre_points of 0 (nothing before the trigger) starts the axis at 0', async () => {
    const DB = fresh();
    await DB.insertCranks(DEV, null, [crank(4, 8, 0)]);
    await DB.saveWaveform(DEV, 4, POINTS);
    expect(tAxis((await DB.getWaveform(DEV, 4))!)).toEqual([0, 8, 16, 24]);
  });

  test('falls back to the stored tMs when the crank has no bucket (legacy firmware)', async () => {
    const DB = fresh();
    await DB.insertCranks(DEV, null, [crank(5, null, 0)]);
    await DB.saveWaveform(DEV, 5, POINTS);
    expect(tAxis((await DB.getWaveform(DEV, 5))!)).toEqual([-0.256, 0, 0.256, 0.512]);
  });

  test('a bucket of 0 (the wire\'s "no axis reported") is not an axis either', async () => {
    const DB = fresh();
    await DB.insertCranks(DEV, null, [crank(6, 0, 0)]);
    await DB.saveWaveform(DEV, 6, POINTS);
    expect(tAxis((await DB.getWaveform(DEV, 6))!)).toEqual([-0.256, 0, 0.256, 0.512]);
  });

  test('a missing waveform is still null', async () => {
    const DB = fresh();
    await DB.insertCranks(DEV, null, [crank(7, BUCKET, 1)]);
    expect(await DB.getWaveform(DEV, 7)).toBeNull();
  });
});
