/**
 * SOH-5's temp-implausible refusal must not lapse when the raw log is pruned
 * (B3.3 review round 2). The phone keeps 14 days of raw rows
 * (rollupAndPrune) while the headline window is 45 days, and the check judged
 * nothing on fewer than 5 rows, so a crank refused today was admitted - with
 * its spurious temperature normalised into the headline - 14 days later.
 *
 * markCrankContext now judges on raw rows first and remembers that verdict for
 * the session; with neither, it judges on the hourly rollups
 * (preCrankTempFromRollups: the nearer of the previous and the own hour's
 * temp_avg, each at the parked row count or more).
 */
import { Chemistry } from '../src/device/contract';
import {
  measurementRefusal, preCrankTempFromRollups, measurementRefusalHint, TEMP_IMPLAUSIBLE_C, type GradedCrank,
} from '../src/domain/sohEstimation';

type Row = { epoch_s: number; volts: number; amps: number | null; temp_c: number | null };
type Hour = { hour_s: number; v_min: number; v_max: number; v_avg: number; a_min: number | null; a_max: number | null; a_avg: number; temp_avg: number | null; soc_avg: number | null; n: number };
const db: { rows: Row[]; hours: Hour[] } = { rows: [], hours: [] };
jest.mock('../src/db', () => ({
  listAnnotations: async () => [],
  listSamples: async (_d: string, from: number, to: number) => db.rows.filter((r) => r.epoch_s >= from && r.epoch_s <= to),
  listRollups: async (_d: string, from: number) => db.hours.filter((h) => h.hour_s >= from),
}));
// eslint-disable-next-line import/first
import { markCrankContext } from '../src/lib/tempHealth';

const T = 1_790_003_000;                       // 50 min into its hour
const H0 = Math.floor(T / 3600) * 3600;
const crank = (seq: number, tempC: number, epochS = T): GradedCrank => ({
  seq, uptimeMs: 0, epochS, vRest: 12.7, vMin: 8.7, iPeak: -800, iAtVmin: -800, durationMs: 600, rInt: 0.005, ccaEst: 0,
  tempC, sampleCount: 0, flags: 0x04, bucketMs: null, prePoints: 0, vMax: null, iMax: null,
  tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null,
});
const parkedRows = (from: number, to: number, tempC: number): Row[] => {
  const out: Row[] = [];
  for (let t = from; t <= to; t += 60) out.push({ epoch_s: t, volts: 12.7, amps: 0, temp_c: tempC });
  return out;
};
const hour = (hourS: number, tempAvg: number | null, n = 60): Hour => ({
  hour_s: hourS, v_min: 12.6, v_max: 12.7, v_avg: 12.65, a_min: 0, a_max: 0.2, a_avg: 0.1, temp_avg: tempAvg, soc_avg: null, n,
});

describe('preCrankTempFromRollups (pure)', () => {
  it('takes the nearer of the previous and the own hour, each at the parked row count or more', () => {
    const hs = [hour(H0 - 3600, 25), hour(H0, 40)];
    expect(preCrankTempFromRollups(hs, T, 38)).toEqual({ medianC: 40, n: 60 });
    expect(preCrankTempFromRollups(hs, T, 27)).toEqual({ medianC: 25, n: 60 });
    // A thin hour (fewer than 51 rows) is not judged; two hours before is never used.
    expect(preCrankTempFromRollups([hour(H0 - 3600, 25, 50), hour(H0 - 7200, 25)], T, 55)).toEqual({ medianC: null, n: 0 });
    expect(preCrankTempFromRollups([hour(H0 - 3600, null)], T, 55)).toEqual({ medianC: null, n: 0 });
    expect(preCrankTempFromRollups(hs, T, null)).toEqual({ medianC: null, n: 0 });
  });

  it('refuses only when BOTH hours are more than 15 °C away (the side that can only refuse less)', () => {
    const c = (tempC: number, hs: Hour[]): GradedCrank => {
      const pt = preCrankTempFromRollups(hs, T, tempC);
      return { ...crank(1, tempC), preTempMedianC: pt.medianC, preTempRows: pt.n, preTempSource: 'rollup' };
    };
    const anchor = { volts: 12.75, epochS: T - 600, restedS: 12 * 3600, tempC: 25 };
    // 733a #54's shape: a cold previous hour, a hot own hour - the crank is admitted.
    expect(measurementRefusal(c(64, [hour(H0 - 3600, 36.6), hour(H0, 60)]), Chemistry.Flooded, anchor)).toBeNull();
    const r = measurementRefusal(c(55, [hour(H0 - 3600, 25), hour(H0, 26)]), Chemistry.Flooded, anchor);
    expect(r).toEqual({ reason: 'temp-implausible', tempC: 55, logMedianC: 26, source: 'rollup' });
    expect(measurementRefusalHint(r!)).toMatch(/averaged over the hour before it and the hour it was in/);
    expect(Math.abs(55 - 26)).toBeGreaterThan(TEMP_IMPLAUSIBLE_C);
  });
});

describe('markCrankContext: a crank refused on raw rows stays refused once only its rollups remain', () => {
  const anchor = { volts: 12.75, epochS: T - 600, restedS: 12 * 3600, tempC: 25 };
  beforeEach(() => { db.rows = []; db.hours = []; });

  it('raw rows, then the session verdict after the prune', async () => {
    db.rows = parkedRows(T - 9 * 3600, T - 5, 25);
    const [a] = await markCrankContext('dev-a', [crank(7, 55)]);
    expect([a.preTempMedianC, a.preTempRows, a.preTempSource]).toEqual([25, 10, undefined]);
    expect(measurementRefusal(a, Chemistry.Flooded, anchor)?.reason).toBe('temp-implausible');
    // The raw rows are pruned and no rollup covers the hour: the verdict taken on raw rows holds.
    db.rows = [];
    const [b] = await markCrankContext('dev-a', [crank(7, 55)]);
    expect([b.preTempMedianC, b.preTempRows]).toEqual([25, 10]);
    expect(measurementRefusal(b, Chemistry.Flooded, anchor)?.reason).toBe('temp-implausible');
  });

  it('a later session with only the rollups: judged on them, still refused', async () => {
    // Never seen on raw rows (another device key = no session verdict); only the hourly rollups remain.
    db.hours = [hour(H0 - 3600, 25), hour(H0, 26)];
    const [c] = await markCrankContext('dev-b', [crank(7, 55)]);
    expect([c.preTempMedianC, c.preTempRows, c.preTempSource]).toEqual([26, 60, 'rollup']);
    expect(measurementRefusal(c, Chemistry.Flooded, anchor)).toEqual({ reason: 'temp-implausible', tempC: 55, logMedianC: 26, source: 'rollup' });
    // Before this fix the same crank read 0 rows and was admitted.
    expect(measurementRefusal({ ...c, preTempMedianC: null, preTempRows: 0, preTempSource: undefined }, Chemistry.Flooded, anchor)).toBeNull();
  });

  it('a plausible crank is admitted on the rollups, and raw rows (5 or more) always win over them', async () => {
    db.hours = [hour(H0 - 3600, 25), hour(H0, 26)];
    const [ok] = await markCrankContext('dev-c', [crank(8, 30)]);
    expect(measurementRefusal(ok, Chemistry.Flooded, anchor)).toBeNull();
    db.rows = parkedRows(T - 9 * 3600, T - 5, 50);
    const [raw] = await markCrankContext('dev-c', [crank(9, 30)]);
    expect([raw.preTempMedianC, raw.preTempSource]).toEqual([50, undefined]);
    expect(measurementRefusal(raw, Chemistry.Flooded, anchor)?.reason).toBe('temp-implausible');
  });
});
