/**
 * SOC-9: a two-state [state of charge, current offset] Kalman filter, BUILT FOR EVALUATION ONLY (plan B2.1,
 * decision D27). Nothing in src/ may import it (harnessCore's source rule), and nothing it computes is shown
 * to anyone: it exists so that the pre-registered adoption rule can be asserted, on the real data, as not met.
 *
 * ⚠️ THE ADOPTION RULE IS PRE-REGISTERED, AND IT IS NOT MET TODAY. A fused figure may replace the published
 * count only when, on at least ADOPTION_MIN_TRUTHS 12-hour truths recorded AFTER the current channel was
 * zeroed, its prequential RMS beats BOTH the published count and the running mean of earlier truths, each
 * with a paired-bootstrap interval whose upper bound is below 0, and its own band covers the truth at least
 * ADOPTION_MIN_COVERAGE of the time - every one of those computed on the post-zero truths alone.
 * adoptionRule() takes every truth with its time and the zero time, filters to the post-zero subset itself,
 * and evaluates exactly that and nothing looser: pre-zero truths cannot satisfy or tip any clause.
 *
 * The model, per integration step [t0, t1) of measured current I (A, + into the battery) at board
 * temperature T:
 *   s <- s + k (I - b),   k = 100 g dt / (3600 C cf(T))   (points; the firmware counter's own formula)
 *   b <- b                (the offset, A; measured = true + b)
 * with g the firmware charge gain by temperature band on charge (1.0 on discharge) and cf the firmware
 * capacity factor (1.0 when the temperature is not a measurement: never an assumed 25 °C).
 *
 * Process noise comes from B1.5's terms (a bound is read as 2 sigma, the convention combine() uses):
 *   - current gain: sigma_s += (gainFraction |I| dt / 3600 / C x 100) / 2 per step, added IN QUADRATURE step by
 *     step, i.e. treated as white noise: over N steps it grows as sqrt(N). B1.5's counterTerms instead bounds the
 *     gain error LINEARLY in throughput (a random constant), so this filter under-states the gain term over a
 *     long interval. A correlated (random-constant) gain state would fix that; it is not modelled because the
 *     evaluation's verdict cannot turn on it (the rule fails on post-zero truths alone, below). The option
 *     gainModel = 'since-truth' ties it to the interval's throughput instead, for the sensitivity;
 *   - offset drift with temperature: sigma_b += driftAPerC |dT| / 2 per step (dT between valid readings), ALSO
 *     added in quadrature step by step. B1.5 bounds the drift LINEARLY in |dT|; summed per step it grows only as
 *     the root-sum-square of the small steps, so on 733a it adds 54-91 mA of sd per inter-truth interval against
 *     184-249 mA from the linear bound over each interval's 31-41 °C range (soc.backtest.test.ts computes both). A step with no valid temperature adds a
 *     day-scaled share of the whole offset band instead;
 *   - a span with no current at all (counterBlindSpans: excluded rows or a log hole): the count is held and
 *     sigma_s grows as if an unknown current of offsetBandA / 2 had flowed for the whole span.
 *   - NOT MODELLED by default: the charge-efficiency term (B1.5's CHARGE_EFF_FRACTION x charge Ah). Summed per step
 *     in quadrature, as the two terms above are, it shrinks from 0.5-0.9 point of sd per interval (the linear
 *     bound, 1.0-1.9 points at 2 sigma) to 0.03-0.05 point, which is why adding it that way leaves the RMS at 8.8277: that check alone does not show the term
 *     is small. Tied to each interval's charge (option efficiency.model = 'since-truth') it moves the RMS only to
 *     8.8214, because the drift dominates; that, not the per-step run, is the reason it is left out.
 * THE PER-STEP QUADRATURE IS A MODELLING CHOICE, AND ONE CONCLUSION DEPENDS ON IT. With the drift tied to the
 * interval's temperature range (driftModel = 'range-since-truth'), the RMS is 9.22 and the comparison with the
 * running mean becomes +4.30 [-0.93, +7.61] instead of +3.90 [+0.04, +6.70]. soc.backtest.test.ts pins every
 * variant (gainModel, driftModel, efficiency) and reports them in soc.fusionNoiseSensitivity. The adoption verdict
 * cannot turn on any of them: it fails on the post-zero truths alone.
 * Measurements: each 12-hour truth with sigma = its anchor band half-width / 2, and each 65-minute reading with
 * sigma = 12 points (plan B2.1). The prediction at a truth is taken BEFORE that truth is assimilated.
 */
import { capacityFactorFirmware, FIRMWARE_CHG_GAINS, firmwareTempBand, type CounterBlindSpan, type CounterStep } from './replay';
import { pairedDiff, rms, wilsonLower, type Ci } from './metrics';

/** Pre-registered (plan B2.1): at least this many post-zero 12-hour truths. */
export const ADOPTION_MIN_TRUTHS = 20;
/** Pre-registered: the fused band must cover the truth at least this often. */
export const ADOPTION_MIN_COVERAGE = 0.9;
/** Plan B2.1: a 65-minute reading's sigma, points. */
export const READING65_SIGMA_PTS = 12;

export interface FusionTruth { t: number; soc: number; halfWidthPts: number }
export interface FusionReading { t: number; soc: number }

export interface FusionInputs {
  steps: readonly CounterStep[];
  blind: readonly CounterBlindSpan[];
  /** 12-hour truths in time order (points, 0-100). The first one starts the filter. */
  truths: readonly FusionTruth[];
  /** 65-minute readings (points). */
  readings65: readonly FusionReading[];
  capacityAh: number;
  /** The unzeroed offset band half-width at a temperature, amps (B1.5 currentOffsetBandA). */
  offsetBandA: (tempC: number | null) => number;
  /** The offset drift bound, amps per °C (B1.5 field drift / shunt). */
  driftAPerC: number;
  /** Current-gain bound as a fraction of |I| (B1.5 CURRENT_GAIN.unverified). */
  gainFraction: number;
  /**
   * SENSITIVITY ONLY (header, "the per-step quadrature"). 'per-step' (the default, the evaluated model): the drift
   * sigma driftAPerC |dT| / 2 is added in quadrature step by step. 'range-since-truth': the drift variance added
   * since the last assimilated truth is (driftAPerC x (max T - min T since that truth) / 2)^2, i.e. B1.5's linear
   * |dT| bound applied to the interval's temperature range.
   */
  driftModel?: 'per-step' | 'range-since-truth';
  /**
   * SENSITIVITY ONLY. 'per-step' (default): the gain sigma is added in quadrature per step (white). 'since-truth':
   * the variance added since the last truth is (gainFraction x |I| throughput Ah since it / C x 100 / 2)^2, B1.5's
   * linear-in-throughput bound (a random constant within each interval).
   */
  gainModel?: 'per-step' | 'since-truth';
  /**
   * SENSITIVITY ONLY: the charge-efficiency term (B1.5 counterTerms, fraction x charge Ah), absent by default.
   * 'per-step': sigma_s += (fraction x charge Ah of the step / C x 100) / 2 in quadrature per charge step.
   * 'since-truth': the variance added since the last truth is (fraction x charge Ah since it / C x 100 / 2)^2.
   */
  efficiency?: { fraction: number; model: 'per-step' | 'since-truth' };
}

export interface FusionPrediction { t: number; soc: number; sd: number; offsetA: number; truth: number }

export interface FusionResult {
  /** One per truth after the first: the filter's prediction just before it saw that truth. */
  predictions: FusionPrediction[];
  final: { soc: number; offsetA: number; sdSoc: number; sdOffset: number };
}

type Mat = [number, number, number];  // symmetric 2x2: [Pss, Psb, Pbb]

function update(x: [number, number], P: Mat, z: number, sigma: number): [[number, number], Mat] {
  const S = P[0] + sigma * sigma;
  const K0 = P[0] / S;
  const K1 = P[1] / S;
  const y = z - x[0];
  return [[x[0] + K0 * y, x[1] + K1 * y], [(1 - K0) * P[0], (1 - K0) * P[1], P[2] - K1 * P[1]]];
}

/** Run the filter over the inputs (see the header). Deterministic: no randomness anywhere. */
export function runFusion(inp: FusionInputs): FusionResult {
  if (inp.truths.length < 2) throw new RangeError('runFusion needs at least two truths');
  const C = inp.capacityAh;
  const t0 = inp.truths[0].t;
  const first = inp.steps.find((s) => s.t1 > t0);
  const T0 = first?.tempC ?? null;
  let x: [number, number] = [inp.truths[0].soc, 0];
  const sb0 = inp.offsetBandA(T0) / 2;
  let P: Mat = [(inp.truths[0].halfWidthPts / 2) ** 2, 0, sb0 * sb0];
  type Ev = { t: number; kind: 'truth' | 'r65'; soc: number; sigma: number; truthIdx?: number };
  const evs: Ev[] = [
    ...inp.truths.slice(1).map((tr, i) => ({ t: tr.t, kind: 'truth' as const, soc: tr.soc, sigma: tr.halfWidthPts / 2, truthIdx: i + 1 })),
    ...inp.readings65.filter((r) => r.t > t0).map((r) => ({ t: r.t, kind: 'r65' as const, soc: r.soc, sigma: READING65_SIGMA_PTS })),
  ].sort((a, b) => a.t - b.t || (a.kind === 'truth' ? -1 : 1));
  const tEnd = inp.truths[inp.truths.length - 1].t;
  const predictions: FusionPrediction[] = [];
  let e = 0;
  let lastT: number | null = T0;
  let cursor = t0;
  const rangeDrift = inp.driftModel === 'range-since-truth';
  const eff = inp.efficiency ?? null;
  // Since the last assimilated truth (the sensitivity models only): temperature range and charge, Ah.
  let rLo: number | null = T0;
  let rHi: number | null = T0;
  let chgSinceAh = 0;
  let thruSinceAh = 0;
  const gainSince = inp.gainModel === 'since-truth';
  const resetSinceTruth = () => { rLo = lastT; rHi = lastT; chgSinceAh = 0; thruSinceAh = 0; };
  const blindGrow = (from: number, to: number) => {
    // Time with no current information: held count, growing uncertainty (see the header).
    for (const b of inp.blind) {
      const a = Math.max(from, b.t0);
      const z = Math.min(to, b.t1);
      if (z > a) {
        const sI = inp.offsetBandA(lastT) / 2;
        P = [P[0] + ((sI * (z - a)) / 3600 / C * 100) ** 2, P[1], P[2]];
      }
    }
  };
  const measureUntil = (t: number) => {
    while (e < evs.length && evs[e].t <= t) {
      const ev = evs[e++];
      if (ev.t > tEnd) continue;
      blindGrow(cursor, ev.t);
      cursor = Math.max(cursor, ev.t);
      if (ev.kind === 'truth') {
        predictions.push({ t: ev.t, soc: x[0], sd: Math.sqrt(P[0]), offsetA: x[1], truth: ev.soc });
      }
      [x, P] = update(x, P, ev.soc, ev.sigma);
      if (ev.kind === 'truth') resetSinceTruth();
    }
  };
  for (const s of inp.steps) {
    if (s.t1 <= t0) continue;
    if (s.t0 > tEnd) break;
    measureUntil(s.t0);
    blindGrow(cursor, s.t0);
    const a = Math.max(s.t0, t0);
    const dt = Math.min(s.t1, tEnd) - a;
    if (dt <= 0) continue;
    const Tv = s.tempC != null && Number.isFinite(s.tempC) ? s.tempC : null;
    const net = s.amps - x[1];
    // With no valid temperature the charge gain is read at the last MEASURED temperature (band 2, 10-32 °C, only
    // if there has been none yet), and the capacity factor is 1.0 - never an assumed 25 °C (D6, B1.6's stepSoc).
    const bandT = Tv ?? lastT;
    const g = net >= 0 ? FIRMWARE_CHG_GAINS[bandT != null ? firmwareTempBand(bandT) : 2] : 1.0;
    const cf = Tv != null ? capacityFactorFirmware(Tv) : 1.0;
    const k = (100 * g * dt) / (3600 * C * cf);
    x = [x[0] + k * net, x[1]];
    // P <- F P F' with F = [[1, -k], [0, 1]]
    let Pss = P[0] - 2 * k * P[1] + k * k * P[2];
    let Psb = P[1] - k * P[2];
    let Pbb = P[2];
    if (gainSince) {
      const before = ((inp.gainFraction * thruSinceAh) / C * 100) / 2;
      thruSinceAh += (Math.abs(s.amps) * dt) / 3600;
      const after = ((inp.gainFraction * thruSinceAh) / C * 100) / 2;
      Pss += after * after - before * before;
    } else {
      const qs = ((inp.gainFraction * Math.abs(s.amps) * dt) / 3600 / C * 100) / 2;
      Pss += qs * qs;
    }
    if (eff && net > 0) {
      const stepAh = (net * dt) / 3600;
      if (eff.model === 'per-step') {
        const qe = ((eff.fraction * stepAh) / C * 100) / 2;
        Pss += qe * qe;
      } else {
        const before = ((eff.fraction * chgSinceAh) / C * 100) / 2;
        chgSinceAh += stepAh;
        const after = ((eff.fraction * chgSinceAh) / C * 100) / 2;
        Pss += after * after - before * before;
      }
    }
    if (Tv != null) {
      if (rangeDrift) {
        const before = rLo != null && rHi != null ? (inp.driftAPerC * (rHi - rLo)) / 2 : 0;
        rLo = rLo == null ? Tv : Math.min(rLo, Tv);
        rHi = rHi == null ? Tv : Math.max(rHi, Tv);
        const after = (inp.driftAPerC * (rHi - rLo)) / 2;
        Pbb += after * after - before * before;
      } else {
        const dT = lastT != null ? Math.abs(Tv - lastT) : 0;
        const qb = (inp.driftAPerC * dT) / 2;
        Pbb += qb * qb;
      }
      lastT = Tv;
    } else {
      const qb = (inp.offsetBandA(null) / 2) * Math.sqrt(dt / 86400);
      Pbb += qb * qb;
    }
    P = [Pss, Psb, Pbb];
    cursor = a + dt;
  }
  measureUntil(Infinity);
  return { predictions, final: { soc: x[0], offsetA: x[1], sdSoc: Math.sqrt(P[0]), sdOffset: Math.sqrt(P[2]) } };
}

/** One 12-hour truth as the adoption rule sees it: the three causal errors there, and whether the fused band covered it. */
export interface AdoptionTruth {
  /** When the truth was taken (epoch s): compared with zeroedFrom to decide whether it is post-zero. */
  t: number;
  /** Prediction - truth, points; null where that predictor refused. */
  fusionErr: number | null;
  publishedErr: number | null;
  runningMeanErr: number | null;
  /** The truth lay inside the fused prediction +/- 2 sd. */
  covered: boolean;
}

export interface AdoptionInputs {
  /** Every truth the evaluation produced, pre-zero ones included: the rule itself filters to the post-zero subset. */
  truths: readonly AdoptionTruth[];
  /** When the current channel was first zeroed (epoch s), or null if it never was (then no truth is post-zero). */
  zeroedFrom: number | null;
}

export interface PairedSummary {
  /** Truths where the fusion has a finite error (the coverage clause's n). */
  n: number;
  rmsFusion: number | null;
  /** n: the pairs the comparison actually rests on (both errors finite); pairedDiff drops every other truth. */
  vsPublished: { n: number; diff: number | null; ci: Ci | null };
  vsRunningMean: { n: number; diff: number | null; ci: Ci | null };
  covered: number;
  coverage: number | null;
  coverageWilsonLower: number | null;
}

export interface AdoptionVerdict extends PairedSummary {
  met: boolean;
  reasons: string[];
  /** How many truths were post-zero: the rule's n. Every PairedSummary field above is computed on these only. */
  postZeroTruths: number;
  /**
   * The same comparisons on EVERY truth passed in, pre-zero ones included. Information for the report only:
   * the rule never reads it.
   */
  allTruths: PairedSummary;
}

function summarise(list: readonly AdoptionTruth[]): PairedSummary {
  const scored = list.filter((x) => x.fusionErr != null && Number.isFinite(x.fusionErr));
  const fusion = list.map((x) => x.fusionErr);
  const vp = pairedDiff(fusion, list.map((x) => x.publishedErr));
  const vr = pairedDiff(fusion, list.map((x) => x.runningMeanErr));
  const n = scored.length;
  const covered = scored.filter((x) => x.covered).length;
  return {
    n, rmsFusion: rms(fusion), vsPublished: { n: vp.n, diff: vp.diff, ci: vp.ci }, vsRunningMean: { n: vr.n, diff: vr.diff, ci: vr.ci },
    covered, coverage: n ? covered / n : null, coverageWilsonLower: n ? wilsonLower(covered, n) : null,
  };
}

/**
 * The pre-registered rule (header): every clause must hold, and each one that fails is named. The RMS
 * comparisons and the coverage are computed ON THE POST-ZERO TRUTHS ONLY (t > zeroedFrom); pre-zero truths
 * passed in cannot help a verdict, however many there are.
 *
 * The minimum of ADOPTION_MIN_TRUTHS holds for EVERY comparison, not only for the truths the fusion scored:
 * pairedDiff silently drops a pair with a null on either side, so each paired comparison's own n is checked. A
 * paired n can never exceed the fusion-scored n, so when that one is already short the paired shortfalls are
 * implied by it and are not repeated.
 */
export function adoptionRule(a: AdoptionInputs): AdoptionVerdict {
  const post = a.zeroedFrom == null ? [] : a.truths.filter((x) => x.t > a.zeroedFrom!);
  const sum = summarise(post);
  const reasons: string[] = [];
  if (sum.n < ADOPTION_MIN_TRUTHS) reasons.push(`only ${sum.n} post-zero 12-hour truths (needs ${ADOPTION_MIN_TRUTHS})`);
  else {
    if (sum.vsPublished.n < ADOPTION_MIN_TRUTHS) reasons.push(`the comparison with the published count rests on only ${sum.vsPublished.n} post-zero truths where both are scored (needs ${ADOPTION_MIN_TRUTHS})`);
    if (sum.vsRunningMean.n < ADOPTION_MIN_TRUTHS) reasons.push(`the comparison with the running mean rests on only ${sum.vsRunningMean.n} post-zero truths where both are scored (needs ${ADOPTION_MIN_TRUTHS})`);
  }
  if (!(sum.vsPublished.ci && sum.vsPublished.ci.hi < 0)) reasons.push('does not beat the published count on the post-zero truths (paired CI upper bound not below 0)');
  if (!(sum.vsRunningMean.ci && sum.vsRunningMean.ci.hi < 0)) reasons.push('does not beat the running mean of earlier truths on the post-zero truths (paired CI upper bound not below 0)');
  if (!(sum.coverage != null && sum.coverage >= ADOPTION_MIN_COVERAGE)) reasons.push(`post-zero band coverage ${sum.coverage == null ? 'n/a' : sum.coverage.toFixed(2)} under ${ADOPTION_MIN_COVERAGE}`);
  return { ...sum, met: reasons.length === 0, reasons, postZeroTruths: post.length, allTruths: summarise(a.truths) };
}
