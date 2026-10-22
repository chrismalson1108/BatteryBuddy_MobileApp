/**
 * markCrankContext caches a crank's rest verdict for the session, and the
 * headline reuses it. restedStart reads the device's OTHER crank records as
 * evidence of a restart, so a verdict taken from a screen that passed fewer
 * cranks (the crank screen passes one; the history screen 300 of one battery)
 * must never be the one the headline reuses (B4.2 review). [synthetic]
 */
import type { DqAnnotation } from '../src/domain/dataQuality';
import type { GradedCrank } from '../src/domain/sohEstimation';

type Row = { epoch_s: number; volts: number; amps: number | null; temp_c: number | null };
const db: { rows: Row[]; anns: DqAnnotation[] } = { rows: [], anns: [] };
jest.mock('../src/db', () => ({
  listAnnotations: async (d: string) => db.anns.filter((a) => a.device_id === d),
  upsertAnnotation: async () => true,
  listSamples: async (_d: string, from: number, to: number) => db.rows.filter((r) => r.epoch_s >= from && r.epoch_s <= to),
  listRollups: async () => [],
}));
// eslint-disable-next-line import/first
import { markCrankContext } from '../src/lib/tempHealth';

const T = 1_790_100_000;
const crank = (seq: number, epochS: number): GradedCrank => ({
  seq, uptimeMs: 0, epochS, vRest: 12.7, vMin: 8.7, iPeak: -800, iAtVmin: -800, durationMs: 600, rInt: 0.005, ccaEst: 0,
  tempC: 25, sampleCount: 0, flags: 0, bucketMs: null, prePoints: 0, vMax: null, iMax: null,
  tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null,
});

beforeEach(() => {
  db.rows = [];
  // 10 h parked before the crank, a row a minute: the log alone says rested.
  for (let t = T - 10 * 3600; t <= T; t += 60) db.rows.push({ epoch_s: t, volts: 12.7, amps: -0.03, temp_c: 25 });
});

test('a verdict taken without every crank of the device is used, not cached; the full evidence then decides', async () => {
  const c = crank(1, T);
  // The crank screen's call: this crank alone, so no other record is seen. The log says rested.
  const alone = await markCrankContext('dev', [c]);
  expect(alone[0].restClass).toBe('rested');
  // The headline's call, with every crank of the device: another start 3 h before is a restart.
  const full = await markCrankContext('dev', [c], { deviceCranks: [{ seq: 1, epochS: T }, { seq: 2, epochS: T - 3 * 3600 }] });
  expect(full[0].restClass).toBe('restart');
});

test('control: a verdict taken WITH every crank of the device is cached for the session', async () => {
  const c = crank(3, T + 1);
  const first = await markCrankContext('dev', [c], { deviceCranks: [{ seq: 3, epochS: T + 1 }] });
  expect(first[0].restClass).toBe('rested');
  // Reused even when a later call's evidence would differ (a decided verdict cannot change).
  const again = await markCrankContext('dev', [c], { deviceCranks: [{ seq: 3, epochS: T + 1 }, { seq: 4, epochS: T - 3 * 3600 }] });
  expect(again[0].restClass).toBe('rested');
});
