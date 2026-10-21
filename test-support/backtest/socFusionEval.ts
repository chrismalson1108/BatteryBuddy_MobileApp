/**
 * SOC-9: a two-state [state of charge, current offset] Kalman filter, BUILT FOR EVALUATION ONLY (plan B2.1,
 * decision D27). Nothing in src/ may import it (harnessCore's source rule), and nothing it computes is shown
 * to anyone: it exists so that the pre-registered adoption rule can be asserted, on the real data, as not met.
 *
 * ⚠️ THE ADOPTION RULE IS PRE-REGISTERED, AND IT IS NOT MET TODAY. A fused figure may replace the published
 * count only when, on at least ADOPTION_MIN_TRUTHS 12-hour truths recorded AFTER the current channel was
 * zeroed, its prequential RMS beats BOTH the published count and the running mean of earlier truths, each
 * with a paired-bootstrap interval whose upper bound is below 0, and its own band covers the truth at least
 * ADOPTION_MIN_COVERAGE of the time. adoptionRule() evaluates exactly that and nothing looser.
 *
 * The model, per integration step [t0, t1) of measured current I (A, + into the battery) at board
 * temperature T:
 *   s <- s + k (I - b),   k = 100 g dt / (3600 C cf(T))   (points; the firmware counter's own formula)
 *   b <- b                (the offset, A; measured = true + b)
 * with g the firmware charge gain by temperature band on charge (1.0 on discharge) and cf the firmware
 * capacity factor (1.0 when the temperature is not a measurement: never an assumed 25 °C).
 *
 * Process noise comes from B1.5's terms (a bound is read as 2 sigma, the convention combine() uses):
 *   - current gain: sigma_s += (gainFraction |I| dt / 3600 / C x 100) / 2 per step;
 *   - offset drift with temperature: sigma_b += driftAPerC |dT| / 2 per step (dT between valid readings);
 *     a step with no valid temperature adds a day-scaled share of the whole offset band instead;
 *   - a span with no current at all (counterBlindSpans: excluded rows or a log hole): the count is held and
 *     sigma_s grows as if an unknown current of offsetBandA / 2 had flowed for the whole span.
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
    const qs = ((inp.gainFraction * Math.abs(s.amps) * dt) / 3600 / C * 100) / 2;
    Pss += qs * qs;
    if (Tv != null) {
      const dT = lastT != null ? Math.abs(Tv - lastT) : 0;
      const qb = (inp.driftAPerC * dT) / 2;
      Pbb += qb * qb;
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

export interface AdoptionInputs {
  /** Errors (prediction - truth, points) on the SAME truths, all three causal. */
  fusion: readonly (number | null)[];
  published: readonly (number | null)[];
  runningMean: readonly (number | null)[];
  /** Fusion band coverage: truths inside prediction ± 2 sd. */
  covered: number;
  /** How many of these truths were recorded after the current channel was zeroed. */
  postZeroTruths: number;
}

export interface AdoptionVerdict {
  met: boolean;
  reasons: string[];
  rmsFusion: number | null;
  vsPublished: { diff: number | null; ci: Ci | null };
  vsRunningMean: { diff: number | null; ci: Ci | null };
  coverage: number | null;
  coverageWilsonLower: number | null;
}

/** The pre-registered rule (header): every clause must hold; each one that fails is named. */
export function adoptionRule(a: AdoptionInputs): AdoptionVerdict {
  const vp = pairedDiff(a.fusion, a.published);
  const vr = pairedDiff(a.fusion, a.runningMean);
  const n = a.fusion.filter((x) => x != null && Number.isFinite(x)).length;
  const coverage = n ? a.covered / n : null;
  const reasons: string[] = [];
  if (a.postZeroTruths < ADOPTION_MIN_TRUTHS) reasons.push(`only ${a.postZeroTruths} post-zero 12-hour truths (needs ${ADOPTION_MIN_TRUTHS})`);
  if (!(vp.ci && vp.ci.hi < 0)) reasons.push('does not beat the published count (paired CI upper bound not below 0)');
  if (!(vr.ci && vr.ci.hi < 0)) reasons.push('does not beat the running mean of earlier truths (paired CI upper bound not below 0)');
  if (!(coverage != null && coverage >= ADOPTION_MIN_COVERAGE)) reasons.push(`band coverage ${coverage == null ? 'n/a' : coverage.toFixed(2)} under ${ADOPTION_MIN_COVERAGE}`);
  return {
    met: reasons.length === 0, reasons, rmsFusion: rms(a.fusion),
    vsPublished: { diff: vp.diff, ci: vp.ci }, vsRunningMean: { diff: vr.diff, ci: vr.ci },
    coverage, coverageWilsonLower: n ? wilsonLower(a.covered, n) : null,
  };
}
