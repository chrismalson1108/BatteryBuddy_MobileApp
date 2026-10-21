/**
 * B4.4 review round 1 (the B3.2 hand-off, OPEN_WORK E4 B3.2's list item 5): histories with no board
 * 12-hour reading and only 4-12 h phone rests, scored against batch-1 head through the real legacy seed
 * paths - the store's connect fallback (A) and fleetCharge with no persisted state (B).
 *
 * ⚠️ SYNTHETIC (B2.3 generator, model-conditional): a regression comparison of batch-1 head's alert
 * decisions and this branch's on the same twelve histories, not accuracy evidence. The BEFORE column is
 * __tests__/fixtures/socSeedReplay_before.json, produced by the same harness in a `git archive` of
 * 349b78c (its _note).
 */
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { SEED_HISTORY_SEEDS, phoneOcvRows, runSeedReplay, seedHistory, type SeedReplay } from '../test-support/socSeedReplay';

jest.setTimeout(600_000);

type Step = [number, string[]];
const BEFORE = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'socSeedReplay_before.json'), 'utf8')) as {
  script_sha256: string;
  seeds: Record<string, { history_sha256: string; rows: number; maxRowRestedS: number | null; fallback: Step[]; fleet: Step[] }>;
};
const depth = (cs: readonly string[]) => Math.max(0, ...cs.map((c) => (c.startsWith('soc_critical') ? 2 : c.startsWith('soc_low') ? 1 : 0)));

const AFTER: Record<number, SeedReplay> = {};
const NO_SEED: Record<number, SeedReplay> = {};
const HIST: Record<number, string> = {};
const TRUTH: Record<number, Map<number, number | null>> = {};

beforeAll(() => {
  for (const sd of SEED_HISTORY_SEEDS) {
    const h = seedHistory(sd);
    HIST[sd] = crypto.createHash('sha256').update(JSON.stringify(h.fx.samples.map((x) => [x.epoch_s, x.volts, x.amps, x.temp_c]))).digest('hex');
    AFTER[sd] = runSeedReplay(h);
    NO_SEED[sd] = runSeedReplay(h, { withoutSeed: true });
    TRUTH[sd] = new Map(AFTER[sd].fallback.map((s) => [s.t, s.truth]));
  }
});

/** Hours where `after` is shallower than batch-1, per path, as [seed, t]. */
function lower(path_: 'fallback' | 'fleet', after: Record<number, SeedReplay>): [number, number][] {
  const out: [number, number][] = [];
  for (const sd of SEED_HISTORY_SEEDS) {
    const b = BEFORE.seeds[sd][path_];
    const a = after[sd][path_];
    expect(a.map((s) => s.t)).toEqual(b.map((s) => s[0]));
    a.forEach((s, i) => { if (depth(s.cands) < depth(b[i][1])) out.push([sd, s.t]); });
  }
  return out;
}
const count = (path_: 'fallback' | 'fleet', cands: (sd: number, i: number) => string[], pred: (truth: number | null) => boolean = () => true) =>
  SEED_HISTORY_SEEDS.reduce((n, sd) => n + AFTER[sd][path_].filter((s, i) => depth(cands(sd, i)) > 0 && pred(s.truth)).length, 0);

describe('only 4-12 h rests, no board 12-hour reading: never rarer than batch-1 head (synthetic regression pins)', () => {
  test('the before column belongs to this harness and these histories', () => {
    const sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(__dirname, '..', 'test-support', 'socSeedReplay.ts'))).digest('hex');
    expect(BEFORE.script_sha256).toBe(sha);
    for (const sd of SEED_HISTORY_SEEDS) expect(HIST[sd]).toBe(BEFORE.seeds[sd].history_sha256);
  });

  test('the changed input: batch-1 wrote 4 h phone rows on these cars, this branch writes none (12 h of phone quiet, OCV-10)', () => {
    const before = SEED_HISTORY_SEEDS.map((sd) => BEFORE.seeds[sd].rows);
    expect(before.every((n) => n > 0)).toBe(true);
    expect(Math.max(...SEED_HISTORY_SEEDS.map((sd) => BEFORE.seeds[sd].maxRowRestedS ?? 0))).toBeLessThan(12 * 3600);
    for (const sd of SEED_HISTORY_SEEDS) {
      expect(AFTER[sd].rows).toBe(0);
      expect(AFTER[sd].maxParkH).toBeLessThan(12);
      expect(phoneOcvRows(seedHistory(sd))).toEqual([]);
    }
  });

  test('WITHOUT today\'s seed the connect fallback loses batch-1 raises - why the seed rule exists', () => {
    const lost = lower('fallback', NO_SEED);
    expect(lost.length).toBe(16);
    expect(lost.filter(([sd, t]) => (TRUTH[sd].get(t) ?? 1) < 0.5).length).toBe(12);
    // fleetCharge's own seed reads the log's 4 h rests, so path B never needed it.
    expect(lower('fleet', NO_SEED)).toEqual([]);
  });

  test('WITH it: no hour lower on either path; the raising hours, pinned', () => {
    expect(lower('fallback', AFTER)).toEqual([]);
    expect(lower('fleet', AFTER)).toEqual([]);
    const b = (p: 'fallback' | 'fleet') => (sd: number, i: number) => BEFORE.seeds[sd][p][i][1];
    const a = (p: 'fallback' | 'fleet') => (sd: number, i: number) => AFTER[sd][p][i].cands;
    const low = (t: number | null) => t != null && t < 0.5;
    const high = (t: number | null) => t != null && t >= 0.5;
    const tally = {
      fallback: { before: count('fallback', b('fallback')), after: count('fallback', a('fallback')),
        beforeLow: count('fallback', b('fallback'), low), afterLow: count('fallback', a('fallback'), low), afterHigh: count('fallback', a('fallback'), high) },
      fleet: { before: count('fleet', b('fleet')), after: count('fleet', a('fleet')),
        beforeLow: count('fleet', b('fleet'), low), afterLow: count('fleet', a('fleet'), low), afterHigh: count('fleet', a('fleet'), high) },
      lowHours: SEED_HISTORY_SEEDS.reduce((n, sd) => n + AFTER[sd].fallback.filter((s) => low(s.truth)).length, 0),
    };
    // eslint-disable-next-line no-console
    console.log(`B4.4 socSeedReplay (synthetic): ${JSON.stringify(tally)}`);
    expect(tally).toEqual({
      fallback: { before: 21, after: 37, beforeLow: 17, afterLow: 29, afterHigh: 8 },
      fleet: { before: 17, after: 37, beforeLow: 14, afterLow: 29, afterHigh: 8 },
      lowHours: 151,
    });
  });

  test('the bodies publish no figure from the seed or the running count', () => {
    let n = 0;
    for (const sd of SEED_HISTORY_SEEDS) {
      for (const s of [...AFTER[sd].fallback, ...AFTER[sd].fleet]) {
        if (!s.cands.length || s.by.some((x) => x === 'band' || x === 'point')) continue;
        n++;
        for (const b of s.bodies) {
          expect(/^(The newest reading taken after 4 hours or more parked|The phone's running count) puts the charge below (35|50) % \((a single reading|the count alone), not a measured figure\)/.test(b)).toBe(true);
        }
      }
    }
    expect(n).toBeGreaterThan(0);
  });
});
