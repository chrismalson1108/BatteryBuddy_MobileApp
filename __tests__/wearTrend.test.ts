/**
 * SOH-11: the wear trend (plan B3.3, wearTrend.ts).
 *
 * Labels: the formula tests are unit tests; the Monte Carlo blocks are SYNTHETIC, MODEL-CONDITIONAL (crank
 * noise from plan 4.5: repeatability 1.22 %, condition 2.36 %, the same model B2.3's generator uses); the
 * 733a / 7402 block is IN-SAMPLE (real data, and it refuses).
 */
import { CFlag, Chemistry } from '../src/device/contract';
import {
  WEAR_COVARIATE, WEAR_MIN_DAYS, WEAR_MIN_SPAN_DAYS, WEAR_MIN_T, condemnResistance, monthsToCondemn, olsFit, wearTrend,
} from '../src/domain/wearTrend';
import { cdrTempFactor, expectedNewResistance, type GradedCrank } from '../src/domain/sohEstimation';
import { boundaries } from '../src/domain/dataQuality';
import { makeRng } from '../test-support/synth/noise';
import { loadFixture } from '../test-support/backtest/load';
import { replaySohAtEachCrank, viewAnnotations } from '../test-support/backtest/replay';

const DAY = 86400;
const T0 = 1_790_000_000;
const SIGMA = { repeat: 0.0122, condition: 0.0236 };

interface SynthOpts {
  days: number;
  perDay: number;
  /** ln-units per year x 100 (10 = R grows as exp(0.10 t)). */
  slopePctPerYr: number;
  seed: number;
  /** Board temperature of day d (°C). Default warm, 30-45 °C. */
  tempOf?: (d: number, rnd: () => number) => number;
  /** The true cold curve deviates from the CDR's by this fraction below 25 °C (0.5 = "50 % wrong"). */
  curveErr?: number;
  /** From this day on, the capture revision and a fractional R step. */
  step?: { day: number; frac: number; rev: number };
}

function synth(o: SynthOpts): GradedCrank[] {
  const rng = makeRng(o.seed);
  const r0 = expectedNewResistance(640) / 0.7;
  const out: GradedCrank[] = [];
  let seq = 0;
  for (let d = 0; d < o.days; d++) {
    for (let k = 0; k < o.perDay; k++) {
      const t = d / 365;
      const T = o.tempOf ? o.tempOf(d, () => rng.uniform(0, 1)) : 30 + rng.uniform(0, 15);
      const cdr = cdrTempFactor(T);
      const trueCurve = T < 25 && o.curveErr ? 1 + (1 + o.curveErr) * (cdr - 1) : cdr;
      const stepped = o.step && d >= o.step.day;
      const r = r0 * Math.exp((o.slopePctPerYr / 100) * t) * (stepped ? 1 + o.step!.frac : 1) * trueCurve
        * (1 + rng.normal(0, SIGMA.repeat)) * (1 + rng.normal(0, SIGMA.condition));
      const iAt = -600;
      out.push({
        seq: ++seq, uptimeMs: 0, epochS: T0 + d * DAY + 7 * 3600 + k * 3 * 3600, vRest: 12.65, vMin: 12.65 + iAt * r,
        iPeak: iAt, iAtVmin: iAt, durationMs: 900, rInt: r, ccaEst: 0, tempC: Math.round(T * 16) / 16, sampleCount: 4000,
        flags: CFlag.TEMP_VALID, bucketMs: 0.256, prePoints: 250, vMax: null, iMax: null, tVminMs: null, tIpeakMs: null,
        tRecoverMs: null, tCatchMs: null, restClass: 'rested', captureRev: stepped ? o.step!.rev : 3,
      });
    }
  }
  return out.reverse();
}
const trend = (cs: GradedCrank[], extra: Partial<Parameters<typeof wearTrend>[1]> = {}) =>
  wearTrend(cs, { ratedCca: 640, chemistry: Chemistry.Flooded, nowS: cs[0].epochS! + 60, tzOffsetS: 0, ...extra });
const rate = (n: number, f: (seed: number) => boolean) => { let k = 0; for (let s = 1; s <= n; s++) if (f(s)) k++; return k / n; };

describe('the gates and the formula', () => {
  it('constants: 20 day means, a 90-day span, t >= 2; the covariate from 10 cold days spanning 8 °C', () => {
    expect([WEAR_MIN_DAYS, WEAR_MIN_SPAN_DAYS, WEAR_MIN_T]).toEqual([20, 90, 2]);
    expect(WEAR_COVARIATE).toEqual({ minColdDays: 10, coldBelowC: 25, minSpanC: 8 });
  });

  it('months for R_now 5.45 mOhm, 640 CCA, 10 %/yr equal 12 ln(R_cond / R_now) / s at each derate', () => {
    const rCond = (d: number) => (5.4 * d / 640) / 0.65;
    expect(condemnResistance(null, 640, Chemistry.Flooded, 0.42)).toBeCloseTo(rCond(0.42), 12);
    for (const d of [0.35, 0.42, 0.50]) {
      expect(monthsToCondemn(0.00545, condemnResistance(null, 640, Chemistry.Flooded, d)!, 0.10))
        .toBeCloseTo(Math.max(0, 12 * Math.log(rCond(d) / 0.00545) / 0.10), 9);
    }
    // A baseline replaces the rating: the derate no longer matters.
    expect(condemnResistance(0.004, 640, Chemistry.Flooded, 0.35)).toBeCloseTo(0.004 / 0.65, 12);
    expect(condemnResistance(null, null, Chemistry.Flooded, 0.42)).toBeNull();
    expect(monthsToCondemn(0.006, 0.005, 0.1)).toBe(0);      // already past it
    expect(monthsToCondemn(0.004, 0.005, 0)).toBe(Infinity);  // not rising
  });

  it('OLS with a covariate recovers its coefficients and the slope SE', () => {
    const X = [[1, 0, 0], [1, 1, -2], [1, 2, -1], [1, 3, 0], [1, 4, -3]];
    const y = X.map(([, t, c]) => 0.5 + 0.2 * t + 0.1 * c);
    const f = olsFit(X, y)!;
    expect(f.b.map((b) => +b.toFixed(9))).toEqual([0.5, 0.2, 0.1]);
    expect(f.seSlope).toBeCloseTo(0, 9);
  });

  it('a rising battery over 120 days publishes, with lo <= mid <= hi and the condemn line months', () => {
    const w = trend(synth({ days: 120, perDay: 2, slopePctPerYr: 20, seed: 3 }));
    expect(w.status).toBe('published');
    expect(w.monthsLo!).toBeLessThanOrEqual(w.monthsMid!);
    expect(w.monthsMid!).toBeLessThanOrEqual(w.monthsHi!);
    expect(w.monthsMid).toBeCloseTo(monthsToCondemn(w.rNowOhm!, condemnResistance(null, 640, Chemistry.Flooded, 0.42)!, w.slopePctPerYr! / 100), 9);
  });

  it('no date from one crank or two points; refusals name their gate', () => {
    expect(trend(synth({ days: 1, perDay: 1, slopePctPerYr: 50, seed: 1 })).status).toBe('too-few-days');
    expect(trend(synth({ days: 2, perDay: 1, slopePctPerYr: 50, seed: 1 })).status).toBe('too-few-days');
    expect(trend(synth({ days: 60, perDay: 1, slopePctPerYr: 50, seed: 1 })).status).toBe('span');
    expect(trend(synth({ days: 120, perDay: 1, slopePctPerYr: -20, seed: 1 })).status).toBe('not-rising');
    expect(trend(synth({ days: 120, perDay: 1, slopePctPerYr: 50, seed: 1 }), { ratedCca: null }).status).toBe('no-reference');
    // An unknown segment (a caller that set no revision) or an ambiguity window: refused, never pooled.
    expect(trend(synth({ days: 120, perDay: 1, slopePctPerYr: 50, seed: 1 }).map((c) => ({ ...c, captureRev: undefined }))).status).toBe('segment-unknown');
    expect(trend(synth({ days: 120, perDay: 1, slopePctPerYr: 50, seed: 1 }).map((c) => ({ ...c, captureRev: null }))).status).toBe('segment-unknown');
    // Restarts never feed it.
    expect(trend(synth({ days: 120, perDay: 2, slopePctPerYr: 50, seed: 1 }).map((c) => ({ ...c, restClass: 'restart' as const }))).nDays).toBe(0);
  });

  it('a trend boundary splits the fit: only cranks at or after the newest boundary count', () => {
    const cs = synth({ days: 120, perDay: 2, slopePctPerYr: 20, seed: 3 });
    const w = trend(cs, { boundaries: [T0 + 60 * DAY] });
    expect([w.status, w.fromS]).toEqual(['span', T0 + 60 * DAY]);
    expect(w.spanDays).toBeLessThanOrEqual(60);
  });
});

describe('Monte Carlo (SYNTHETIC, MODEL-CONDITIONAL; 1,000 seeds each)', () => {
  const N = 1000;

  it('false publish <= 5 % at 0 %/yr over 120 days (one rested start a day)', () => {
    const p = rate(N, (s) => trend(synth({ days: 120, perDay: 1, slopePctPerYr: 0, seed: s })).status === 'published');
    expect(p).toBeLessThanOrEqual(0.05);
    expect(p).toBe(MC.falsePublish120);
  });

  it('power >= 95 % at 10 %/yr over 120 days with 4 starts a day; median slope within ±1.5 %/yr', () => {
    const slopes: number[] = [];
    const p = rate(N, (s) => {
      const w = trend(synth({ days: 120, perDay: 4, slopePctPerYr: 10, seed: 10_000 + s }));
      if (w.slopePctPerYr != null) slopes.push(w.slopePctPerYr);
      return w.status === 'published';
    });
    slopes.sort((a, b) => a - b);
    const med = slopes[Math.floor(slopes.length / 2)];
    expect(p).toBeGreaterThanOrEqual(0.95);
    expect(Math.abs(med - 10)).toBeLessThanOrEqual(1.5);
    expect([p, +med.toFixed(2)]).toEqual([MC.power120, MC.medianSlope120]);
  });

  it('autumn into winter on a 50 %-wrong cold curve: with the covariate, false publish <= 5 % (and without it far more)', () => {
    // Board 28 °C falling to about 8 °C over 120 days, ±3 °C a day; the true cold curve is 50 % steeper than
    // the CDR's below 25 °C. A plain OLS on the same day means (no covariate) reads the curve error as wear.
    const autumn = (d: number, rnd: () => number) => 28 - (20 * d) / 120 + (rnd() - 0.5) * 6;
    let plain = 0;
    let usedCov = 0;
    const p = rate(N, (s) => {
      const cs = synth({ days: 120, perDay: 1, slopePctPerYr: 0, seed: 20_000 + s, tempOf: autumn, curveErr: 0.5 });
      const w = trend(cs);
      if (w.usedCovariate) usedCov++;
      // Counterfactual: the day means fitted on time alone (what the trend would do without the covariate).
      const days = [...cs].reverse().map((c) => ({ d: (c.epochS! - T0) / DAY, y: Math.log(c.rInt! / cdrTempFactor(c.tempC!)) }));
      const f = olsFit(days.map((x) => [1, Math.floor(x.d) / 365]), days.map((x) => x.y))!;
      if (f.b[1] > 0 && f.b[1] / f.seSlope >= WEAR_MIN_T) plain++;
      return w.status === 'published';
    });
    expect(usedCov / N).toBeGreaterThan(0.99);
    expect(p).toBeLessThanOrEqual(0.05);
    expect(plain / N).toBeGreaterThan(0.5);
    expect([p, plain / N]).toEqual([MC.seasonalWithCovariate, MC.seasonalWithout]);
  });

  it('two capture segments, a +3 % step, 0 %/yr: never published from the step (C17: the newest segment only)', () => {
    const step = { day: 60, frac: 0.03, rev: 4 };
    const p = rate(N, (s) => trend(synth({ days: 120, perDay: 2, slopePctPerYr: 0, seed: 30_000 + s, step })).status === 'published');
    expect(p).toBe(0);
    // Counterfactual: the same history labelled one segment publishes the step as wear.
    const pooled = rate(N, (s) => trend(synth({ days: 120, perDay: 2, slopePctPerYr: 0, seed: 30_000 + s, step: { ...step, rev: 3 } })).status === 'published');
    expect(pooled).toBeGreaterThan(0.3);
    expect(pooled).toBe(MC.pooledStep);
  });

  it('universality: the publish decision and the slope do not depend on the CCA rating (only the months do)', () => {
    for (const s of [1, 2, 3]) {
      const cs = synth({ days: 120, perDay: 2, slopePctPerYr: 15, seed: 40_000 + s });
      const ws = [300, 640, 1000].map((cca) => trend(cs, { ratedCca: cca }));
      expect(new Set(ws.map((w) => w.status)).size).toBe(1);
      expect(new Set(ws.map((w) => w.slopePctPerYr!.toFixed(9))).size).toBe(1);
    }
  });
});

/** The Monte Carlo results, pinned (in-sample to this generator and these seeds). */
const MC = { falsePublish120: 0.022, power120: 1, medianSlope120: 10.04, seasonalWithCovariate: 0.026, seasonalWithout: 1, pooledStep: 1 };

describe('733a and 7402 (real data, IN-SAMPLE; both refuse)', () => {
  const fx = loadFixture('441d644f733a_20260929_20261020');
  const pts = replaySohAtEachCrank(fx);
  const last = pts[pts.length - 1];
  const bounds = boundaries(viewAnnotations(fx, Infinity), fx.header.device);
  const GROUND_TEST_FROM = 1792291800; // seeded, provisional (D20), true clock = board clock there
  const w = (nowS: number, extra: Partial<Parameters<typeof wearTrend>[1]> = {}) => wearTrend(last.marked!, {
    rRef: null, ratedCca: 640, chemistry: Chemistry.Flooded, anchors: last.crankAnchors, nowS, boundaries: bounds, tzOffsetS: -5 * 3600, ...extra,
  });

  it('now (10-20): no rested start after the provisional GROUND_TEST boundary (the sensor is frozen): too-few-days', () => {
    const now = w(last.tS);
    expect([now.status, now.nDays]).toEqual(['too-few-days', 0]);
  });

  it('as of just before the ground test: refused as span (15 days); with the span gate skipped, not significant (t 0.65 on 13 day means)', () => {
    const at = w(GROUND_TEST_FROM - 1);
    expect([at.status, at.segment, at.nDays, at.spanDays, at.usedCovariate]).toEqual(['span', 'B', 13, 15, false]);
    const skip = w(GROUND_TEST_FROM - 1, { testSkipSpanGate: true });
    expect(skip.status).toBe('not-significant');
    expect([+skip.slopePctPerYr!.toFixed(1), +skip.sePctPerYr!.toFixed(1), +skip.t!.toFixed(2)]).toEqual([30.8, 47.2, 0.65]);
    // The fit starts at the EARLY_FW_ERA boundary (10-02 04:38:53Z + 1 s), not at the start of segment B (#19).
    expect(at.fromS).toBe(1790915933);
  });

  it('7402: too-few-days (no admitted rested start)', () => {
    const f2 = loadFixture('441d644f7402_20260925_20261002');
    const p2 = replaySohAtEachCrank(f2);
    const l2 = p2[p2.length - 1];
    expect(wearTrend(l2.marked!, { ratedCca: 640, chemistry: Chemistry.Flooded, anchors: l2.crankAnchors, nowS: l2.tS }).status).toBe('too-few-days');
  });
});
