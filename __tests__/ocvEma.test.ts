/**
 * The continuously-updating resting-voltage average (src/domain/ocvEma.ts),
 * on three REAL overnight rests of board 441d644f733a.
 *
 * ⚠️ WHAT THE NUMBERS BELOW MEAN, AND WHAT THEY DO NOT. "The curve" at hour h
 * is the median of the quiet logged readings within 5 minutes of it. Against
 * it, from hour 2 to the last quiet reading before the crank:
 *   fixed - the 65-85 minute average, frozen until the crank (a delay-and-
 *           average reading of the kind the board's 65-minute one is);
 *   ema   - the 10-minute EMA as it stood at hour h.
 * The fixed number misses by 117-154 mV RMS, because the voltage keeps
 * sliding for hours (docs/PLAN_OCV_READINGS_2026-10-02.md); the EMA by
 * 1.9-8.8. The single latest raw reading scores closer still against a
 * median-of-raw curve (it is part of that median) - the EMA's case over it is
 * the noise it removes, pinned separately below, not a smaller tracking error.
 * None of this says either number is the battery's true OCV.
 */
import FIX from './fixtures/ocvEmaRests_733a.json';
import { REST, SETTLED_REST_S } from '../src/domain/chemistry';
import { buildRests, type RestLogRow } from '../src/domain/restReadings';
import {
  emaAlpha, emaAt, ocvEma, restEma, OCV_EMA_TAU_S, WAKE_PAUSE_MAX_A, WAKE_PAUSE_MAX_S, type EmaSample,
} from '../src/domain/ocvEma';
import { restVoltageMethods } from '../src/domain/methods';

type Fixture = { rests: { endsCrankSeq: number; log: [number, number, number, number | null][] }[] };
const fixture = FIX as unknown as Fixture;

function restOf(seq: number) {
  const f = fixture.rests.find((r) => r.endsCrankSeq === seq)!;
  const log: RestLogRow[] = f.log.map(([epoch_s, volts, amps, temp_c]) => ({ epoch_s, volts, amps, temp_c }));
  const rests = buildRests({ log, board: [], stored: [] });
  // The overnight rest: the one with the most of the log in it.
  return rests.reduce((a, b) => (b.rows.length > a.rows.length ? b : a));
}

function score(seq: number) {
  const rest = restOf(seq);
  const t0 = rest.startS;
  const quiet = rest.rows.filter((r) => Math.abs(r.amps) < REST.currentThresholdA);
  const segs = ocvEma(rest.rows.map((r) => ({ epochS: r.epoch_s, volts: r.volts, amps: r.amps })));
  const win = quiet.filter((r) => r.epoch_s >= t0 + 65 * 60 && r.epoch_s < t0 + 85 * 60);
  const fixed = win.reduce((s, r) => s + r.volts, 0) / win.length;
  const lastQ = quiet[quiet.length - 1].epoch_s;
  let eFixed = 0;
  let eEma = 0;
  let n = 0;
  for (let h = 2; t0 + h * 3600 <= lastQ; h++) {
    const t = t0 + h * 3600;
    const near = quiet.filter((r) => Math.abs(r.epoch_s - t) <= 300).map((r) => r.volts).sort((a, b) => a - b);
    const curve = near[Math.floor(near.length / 2)];
    // Inside a wake-up that went on to restart the average there is no
    // average (emaAt null); that hour is left out of BOTH scores.
    const e = emaAt(segs, t);
    if (!e || !near.length) continue;
    eFixed += (fixed - curve) ** 2;
    eEma += (e.volts - curve) ** 2;
    n++;
  }
  // Jitter: RMS of successive differences over the 60 s-cadence part of the
  // rest (after 70 min), raw against EMA, inside one run of the average.
  const last = segs.reduce((a, b) => (b.points.length > a.points.length ? b : a));
  const pts = last.points.filter((p) => p.epochS >= t0 + 70 * 60);
  const rawBy = new Map(rest.rows.map((r) => [r.epoch_s, r.volts]));
  const jit = (xs: number[]) => Math.sqrt(xs.slice(1).reduce((s, x, i) => s + (x - xs[i]) ** 2, 0) / (xs.length - 1)) * 1000;
  return {
    n, rmsFixedMv: Math.sqrt(eFixed / n) * 1000, rmsEmaMv: Math.sqrt(eEma / n) * 1000,
    jitterRawMv: jit(pts.map((p) => rawBy.get(p.epochS)!)), jitterEmaMv: jit(pts.map((p) => p.volts)),
    segs, rest,
  };
}

describe('on real overnight rests (board 733a)', () => {
  // [crank seq, hours scored, fixed RMS mV, EMA RMS mV] - measured 2026-10-20.
  test.each([
    [40, 19, 117.2, 8.8],
    [57, 17, 154.1, 4.9],
    [89, 16, 142.5, 1.9],   // hour 5 falls inside the 649 s wake-up: unscored
  ])('rest ending at crank #%i: frozen 65-85 min vs EMA', (seq, hours, fixedMv, emaMv) => {
    const s = score(seq);
    expect(s.n).toBe(hours);
    expect(s.rmsFixedMv).toBeCloseTo(fixedMv, 0);
    expect(s.rmsEmaMv).toBeCloseTo(emaMv, 0);
    // The claim itself, so a change that keeps the numbers "close" but loses it fails.
    expect(s.rmsEmaMv * 10).toBeLessThan(s.rmsFixedMv);
  });

  // Measured: raw 3.27 / 2.11 / 1.78 mV between readings, EMA 0.13 / 0.16 / 0.24.
  test('the EMA is quieter than the raw readings it averages', () => {
    for (const seq of [40, 57, 89]) {
      const s = score(seq);
      expect(s.jitterEmaMv).toBeLessThan(s.jitterRawMv / 5);
    }
  });

  test('wake-ups: the short ones pause it, the 10-minute 1 A ones restart it', () => {
    // #89: one 10 s, 0.5 A blip at 39 min (paused); a 649 s, 1.1 A wake at 5.1 h (restart).
    const s = score(89);
    expect(s.segs.map((g) => g.endedBy)).toEqual(['wake', 'end']);
    expect(s.segs[0].pauses).toHaveLength(1);
    expect(s.segs[1].startS - s.rest.startS).toBe(18655);
    // #40 also ends on a 4.5 A load a few minutes before the crank: above WAKE_PAUSE_MAX_A.
    expect(score(40).segs.map((g) => g.endedBy)).toEqual(['wake', 'wake', 'end']);
  });

  test('restEma: as of the last quiet reading, settled only after 12 h (not 4 h)', () => {
    const rest = restOf(57);
    const e = restEma(rest)!;
    expect(e.settled).toBe(true);
    expect(e.parkedS).toBeGreaterThanOrEqual(12 * 3600);
    // The same rest cut at 6 h: still settling (data review 2026-10-20 3.7).
    const cut = { ...rest, rows: rest.rows.filter((r) => r.epoch_s <= rest.startS + 6 * 3600) };
    expect(restEma(cut)!.settled).toBe(false);
    expect(restEma(cut)!.parkedS).toBeGreaterThan(SETTLED_REST_S);
    expect(e.restarts).toBe(1);
    expect(e.recovering).toBe(false);
    // Pauses in the run shown only - not in the one the restart discarded.
    const segs = ocvEma(rest.rows.map((r) => ({ epochS: r.epoch_s, volts: r.volts, amps: r.amps })));
    expect(e.paused).toBe(segs[segs.length - 1].pauses.length);
    expect(e.paused).toBeLessThan(segs.reduce((n, g) => n + g.pauses.length, 0));
    const lastQuiet = [...rest.rows].reverse().find((r) => Math.abs(r.amps) < REST.currentThresholdA && r.volts < 13.2)!;
    expect(e.atS).toBe(lastQuiet.epoch_s);
    expect(e.volts).toBeGreaterThan(12.3);
    expect(e.volts).toBeLessThan(12.6);
  });
});

test('#40: restarted by a 4.5 A load minutes before the crank - recovering, so NOT settled, 10 h in', () => {
  const e = restEma(restOf(40))!;
  expect(e.parkedS).toBeGreaterThan(SETTLED_REST_S);
  expect(e.atS - e.sinceS).toBeLessThan(REST.minSeconds);
  expect(e.recovering).toBe(true);
  expect(e.settled).toBe(false);
  expect(restVoltageMethods(null, e)[1].label).toContain('recovering from a wake-up');
});

describe('the average itself', () => {
  const q = (epochS: number, volts: number, amps = -0.3): EmaSample => ({ epochS, volts, amps });

  test('tau is 10 minutes; alpha is 1 - exp(-dt/tau) at both log cadences', () => {
    expect(OCV_EMA_TAU_S).toBe(600);
    expect(emaAlpha(10)).toBeCloseTo(0.0165, 4);
    expect(emaAlpha(60)).toBeCloseTo(0.0952, 4);
    expect(emaAlpha(0)).toBe(0);
  });

  test('seeds on the first quiet reading and is independent of cadence', () => {
    // A step from 12.70 to 12.60 at t = 0, sampled at 10 s and at 60 s: after
    // 600 s both are 1/e of the way back, whatever the cadence.
    for (const step of [10, 60]) {
      const xs = [q(-step, 12.7)];
      for (let t = 0; t <= 600; t += step) xs.push(q(t, 12.6));
      const segs = ocvEma(xs);
      expect(segs).toHaveLength(1);
      expect(segs[0].points[0].volts).toBe(12.7);
      expect(emaAt(segs, 600)!.volts).toBeCloseTo(12.6 + 0.1 * Math.exp(-(600 + step) / 600), 9);
    }
  });

  test('a short, small wake-up pauses it: the loaded readings never enter', () => {
    const xs = [q(0, 12.6), q(60, 12.6), q(120, 12.5, -1.5), q(180, 12.6)];
    const segs = ocvEma(xs);
    expect(segs).toHaveLength(1);
    expect(segs[0].pauses).toEqual([{ atS: 120, durationS: 60, peakA: 1.5 }]);
    expect(segs[0].points.map((p) => p.volts)).toEqual([12.6, 12.6, 12.6]);
  });

  test.each([
    ['too long', WAKE_PAUSE_MAX_S, 1],
    ['too big', 60, WAKE_PAUSE_MAX_A],
  ])('a wake-up %s restarts it from the next quiet reading', (_why, durationS, peakA) => {
    const xs = [q(0, 12.6), q(60, 12.6), q(120, 12.4, -peakA), q(120 + durationS, 12.55)];
    const segs = ocvEma(xs);
    expect(segs.map((s) => s.endedBy)).toEqual(['wake', 'end']);
    expect(segs[1].points[0]).toEqual({ epochS: 120 + durationS, volts: 12.55 });
  });

  test('the engine ends it, a hole in the log restarts it, dead frames are skipped', () => {
    const segs = ocvEma([q(0, 12.6), q(60, 13.9, 20), q(120, 12.7), q(120 + 21 * 60, 12.65), q(1500, 0)]);
    expect(segs.map((s) => [s.startS, s.endedBy])).toEqual([[0, 'engine'], [120, 'hole'], [1380, 'end']]);
  });

  test('emaAt: no value after a segment the engine ended; the last run holds past the end of the data', () => {
    const segs = ocvEma([q(0, 12.6), q(60, 12.6), q(120, 13.9, 20), q(9000, 12.7), q(9060, 12.7)]);
    expect(emaAt(segs, 60)!.volts).toBe(12.6);
    expect(emaAt(segs, 8000)).toBeNull();
    expect(emaAt(segs, 99999)!.atS).toBe(9060);
  });

  test('a reading with no current is quiet, as restReadings treats it', () => {
    const segs = ocvEma([q(0, 12.6), q(60, 12.5, NaN), q(120, 12.6)]);
    expect(segs).toHaveLength(1);
    expect(segs[0].points).toHaveLength(3);
  });

  test('nothing quiet, nothing returned', () => {
    expect(ocvEma([])).toEqual([]);
    expect(ocvEma([q(0, 12.5, -3), q(60, 13.8, 10)])).toEqual([]);
    expect(emaAt([], 100)).toBeNull();
  });
});

describe('restVoltageMethods: the two side by side, no winner picked', () => {
  test('the board\'s 65-minute reading leads; the EMA is labelled and qualified', () => {
    const rest = restOf(89);
    const ema = restEma(rest)!;
    const r65 = { source: 'board', volts: 12.701, verdict: { kind: 'fitted', volts: 12.701 } } as any;
    const [board, avg] = restVoltageMethods(r65, ema);
    expect(board).toMatchObject({ id: 'rest-65min', primary: true, value: 12.701, label: "Board's 65-minute prediction" });
    // B3.1: the label says what it is - a reading, not a forecast.
    expect(avg).toMatchObject({ id: 'rest-ema', value: ema.volts, label: 'Tracking average, 10-min EMA (a reading, not a forecast)' });
    expect(avg.primary).toBeUndefined();
    // Still settling says so, on the label itself.
    const early = restVoltageMethods(null, { ...ema, settled: false });
    expect(early[1].label).toContain('still settling');
    expect(early[1].caveat).toContain('reads high');
    expect(early[0].value).toBeNull();
  });
});

describe('the app\'s log readings are the EMA (Chris, 2026-10-20)', () => {
  test.each([40, 57, 89])('rest ending at crank #%i: the "latest" direct reading is the 10-minute average at that row', (seq) => {
    const rest = restOf(seq);
    const latest = rest.direct.find((d) => d.kind === 'latest')!;
    const segs = ocvEma(rest.rows.map((r) => ({ epochS: r.epoch_s, volts: r.volts, amps: r.amps })));
    const e = emaAt(segs, latest.atS)!;
    expect(e.atS).toBe(latest.atS);
    expect(latest.volts).toBe(e.volts);
    // Not the raw sample (which it stays within a few millivolts of).
    const raw = rest.rows.find((r) => r.epoch_s === latest.atS)!.volts;
    expect(Math.abs(latest.volts - raw)).toBeLessThan(0.01);
  });
});
