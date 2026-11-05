/**
 * The history list's "Weak" badge without holding every trace in memory.
 *
 * ⚠️ THE SCREEN USED TO PARSE EVERY STORED WAVEFORM ON EVERY SYNC. Each trace is
 * about 107 KB of JSON and 5,000 points, the phone's waveform store is never
 * pruned (sync adds up to 12 per sync, a pull up to 60 per device), and the
 * load re-ran on every `fleet` change - about 47 MB per 100 traces on a V8 host
 * just to draw one badge per row. The badge only needs a boolean, so the cache
 * holds the verdict and never the points (W2-130).
 */
import { computeWeakVerdicts } from '../src/lib/weakVerdicts';
import { isWeakCrank } from '../src/domain/crankQuality';
import type { CrankEvent, WaveformPoint } from '../src/device/contract';

function crank(seq: number): CrankEvent {
  return {
    seq, uptimeMs: 0, epochS: 1_790_643_119 + seq, vRest: 12.694, vMin: 8.458,
    iPeak: -873.8, durationMs: 1074, rInt: 0.00485, ccaEst: 1133, tempC: 46.5,
    sampleCount: 4196, flags: 6, bucketMs: 0.256, vMax: 14.2, iMax: 60.2,
    iAtVmin: -873.8, tVminMs: -4, tCatchMs: 900,
  } as any;
}

/** Same real-shaped trace crankQuality.test.ts uses: inrush, then a sustained crank. */
function wave(sustainedV: number): WaveformPoint[] {
  const pts: WaveformPoint[] = [];
  for (let t = -10; t < 0; t += 0.256) pts.push({ tMs: t, volts: 12.69, amps: -2 });
  for (let t = 0; t < 16; t += 0.256) pts.push({ tMs: t, volts: 8.5, amps: -873 });
  for (let t = 16; t < 900; t += 0.256) pts.push({ tMs: t, volts: sustainedV, amps: -180 });
  return pts;
}

describe('computeWeakVerdicts', () => {
  const rows = [crank(1), crank(2), crank(3)];
  // seq 1 healthy, seq 2 weak, seq 3 has no trace on the phone.
  const traces = new Map<number, WaveformPoint[]>([[1, wave(11.4)], [2, wave(8.9)]]);
  const have = new Set([1, 2]);

  it('loads each trace once across repeated calls (the sync-driven reload)', async () => {
    const cache = new Map<string, boolean | null>();
    const loadWave = jest.fn(async (seq: number) => traces.get(seq) ?? null);
    await computeWeakVerdicts('dev', rows, have, loadWave, cache);
    await computeWeakVerdicts('dev', rows, have, loadWave, cache);
    expect(loadWave).toHaveBeenCalledTimes(2);
    expect(loadWave.mock.calls.map((c) => c[0]).sort()).toEqual([1, 2]);
  });

  it('gives a row with no trace no entry, so it renders no badge', async () => {
    const v = await computeWeakVerdicts('dev', rows, have, async (s) => traces.get(s) ?? null, new Map());
    expect(v.has(3)).toBe(false);
  });

  it('stores exactly isWeakCrank on the real trace, and only that', async () => {
    const cache = new Map<string, boolean | null>();
    const v = await computeWeakVerdicts('dev', rows, have, async (s) => traces.get(s) ?? null, cache);
    expect(v.get(1)).toBe(isWeakCrank(rows[0], traces.get(1)));
    expect(v.get(2)).toBe(isWeakCrank(rows[1], traces.get(2)));
    expect(v.get(1)).toBe(false);
    expect(v.get(2)).toBe(true);
    // The cache is keyed per device and holds booleans, never points.
    expect([...cache.keys()].sort()).toEqual(['dev:1', 'dev:2']);
    for (const val of cache.values()) expect(val === null || typeof val === 'boolean').toBe(true);
  });

  it('does not share a verdict between two devices with the same seq', async () => {
    const cache = new Map<string, boolean | null>();
    const loadWave = jest.fn(async (s: number) => traces.get(s) ?? null);
    await computeWeakVerdicts('a', rows, have, loadWave, cache);
    await computeWeakVerdicts('b', rows, have, loadWave, cache);
    expect(loadWave).toHaveBeenCalledTimes(4);
  });

  it('retries a trace that read back empty instead of caching "no verdict" forever', async () => {
    const cache = new Map<string, boolean | null>();
    const loadWave = jest.fn(async () => null);
    await computeWeakVerdicts('dev', [crank(1)], new Set([1]), loadWave, cache);
    await computeWeakVerdicts('dev', [crank(1)], new Set([1]), loadWave, cache);
    expect(loadWave).toHaveBeenCalledTimes(2);
  });
});

/**
 * The history list's heading, which used to call a capped list a total.
 *
 * ⚠️ "300 recorded starts" WAS THE QUERY'S LIMIT, NOT A COUNT. The screen asks
 * for the newest 300, so a vehicle with 900 starts read as having 300
 * (appB:APP-DEAD, history label).
 */
describe('history count label', () => {
  // Imported from the route for its pure helper only; nothing renders it.
  jest.doMock('../src/state/store', () => ({ useApp: () => null }));
  jest.doMock('../src/db', () => ({}));
  const { historyCountLabel, HISTORY_LIMIT } = require('../src/app/history/[id]');

  it('says "latest" when the list is as long as the query allows', () => {
    expect(HISTORY_LIMIT).toBe(300);
    expect(historyCountLabel(300)).toBe('Latest 300 starts');
  });
  it('is a real total below the cap', () => {
    expect(historyCountLabel(12)).toBe('12 recorded starts');
    expect(historyCountLabel(1)).toBe('1 recorded start');
  });
  it('does not count a record that was never a start', () => {
    expect(historyCountLabel(105, HISTORY_LIMIT, 6)).toBe('99 recorded starts');
    expect(historyCountLabel(300, HISTORY_LIMIT, 6)).toBe('Latest 294 starts');
  });
});
