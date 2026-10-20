/**
 * The health history's anchors (src/lib/crankAnchors.ts historyAnchors) reach
 * every crank, not just the store's newest PRE_CRANK_ANCHOR_MAX_CRANKS.
 *
 * Review finding, 2026-10-20: graded with the store's anchors, an older crank
 * the gate admitted at the time through its pre-crank log reading - Lukesmobile
 * #21, v_rest 12.389 V with the key on, settled 12.567 V 90 s before - was
 * re-graded on the key-on value, refused, and its history point vanished.
 */
jest.mock('expo-sqlite', () => require('../test-utils/expoSqliteShim'));

import F from './fixtures/rests_2026-10-02.json';
import { Chemistry, type CrankEvent } from '../src/device/contract';

const iso = (s: string) => Date.parse(`${s}Z`) / 1000;
const C21 = iso('2026-10-02T15:38:20');
const DEV = '441d644f733a';

function fresh() {
  let DB!: typeof import('../src/db');
  let A!: typeof import('../src/lib/crankAnchors');
  jest.isolateModules(() => {
    DB = require('../src/db');
    A = require('../src/lib/crankAnchors');
  });
  return { DB, A };
}

const crank = (seq: number, epochS: number, vRest: number): CrankEvent => ({
  seq, uptimeMs: 0, epochS, vRest, vMin: vRest - 4.2, iPeak: -600, iAtVmin: -600, durationMs: 900, rInt: 0.007,
  ccaEst: 600, tempC: 25, sampleCount: 3000, flags: 0, bucketMs: 0.256, prePoints: 0, vMax: 14, iMax: 0,
  tVminMs: 0, tIpeakMs: 0, tRecoverMs: null, tCatchMs: 300,
} as unknown as CrankEvent);

test('#21 behind 45 newer cranks: the store\'s 40-crank pass misses its anchor, historyAnchors finds it', async () => {
  const { DB, A } = fresh();
  const log = ((F as any).lukesmobile.log as number[][])
    .filter(([e]) => e < C21)
    .map(([epochS, volts, amps, tempC]) => ({ epochS, volts, amps, tempC, soc: null }));
  await DB.insertSamples(DEV, log as any);
  const c21 = crank(21, C21, 12.3886);
  const newer = Array.from({ length: 45 }, (_, k) => crank(100 + k, C21 + (k + 1) * 3600, 12.62));
  const newestFirst = [...newer].reverse().concat(c21);

  const near = <T extends { epochS: number }>(xs: T[]) => xs.filter((a) => a.epochS < C21 && C21 - a.epochS < 3 * 3600);
  expect(near(await A.preCrankLogAnchors(DEV, newestFirst, Chemistry.Flooded, []))).toEqual([]);

  const all = await A.historyAnchors(DEV, newestFirst, Chemistry.Flooded, null);
  const got = near(all);
  expect(got).toHaveLength(1);
  expect(got[0].volts).toBeCloseTo(12.5675, 3);   // the 10-minute EMA before the key (build 58)
  expect(got[0].tempC).not.toBeNull();
  expect(A.PRE_CRANK_ANCHOR_MAX_CRANKS).toBe(40);
});
