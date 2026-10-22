/**
 * Seeded randomness, logging quantisation, the current-offset process and the crank-resistance noise for
 * the synthetic battery and vehicle generator (plan B2.3, PRE-10).
 *
 * ⚠️ SYNTHETIC, MODEL-CONDITIONAL. Every number below is either a physics constant with a cited source, an
 * empirical number measured on board 441d644f733a (or the Falcon, 441d644f7402) with its provenance, or an
 * ASSUMPTION, labelled as one. A result computed on generator output says something about the app under
 * these models, never about a real battery.
 *
 * ⚠️ NOTHING IN src/ MAY IMPORT THIS DIRECTORY (synthTwin.test.ts scans for it). The generator's hidden
 * truths must never reach an estimator code path (plan 14.1 C13).
 */

/* ------------------------------------------------------------------ PRNG */

/** mulberry32: a 32-bit seeded generator (plan B2.3: "every random draw is seeded (mulberry32)"). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a over a label, mixed with a seed: a stable sub-seed, so one module's draws never shift another's. */
export function subSeed(seed: number, label: string): number {
  let h = 0x811c9dc5 ^ (seed >>> 0);
  for (let i = 0; i < label.length; i++) {
    h ^= label.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  // One avalanche round (murmur3 fmix32) so neighbouring labels give unrelated seeds.
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

export interface Rng {
  readonly seed: number;
  /** Uniform on [0, 1). */
  next(): number;
  uniform(lo: number, hi: number): number;
  /** Box-Muller; one normal per call (the second is discarded, so the stream stays simple to reason about). */
  normal(mean?: number, sd?: number): number;
  /** Integer on [lo, hi], inclusive. */
  int(lo: number, hi: number): number;
  chance(p: number): boolean;
  pick<T>(xs: readonly T[]): T;
  /** An independent stream for a named purpose. */
  fork(label: string): Rng;
}

export function makeRng(seed: number): Rng {
  if (!Number.isInteger(seed)) throw new RangeError(`seed must be an integer, got ${seed}`);
  const u = mulberry32(seed);
  const rng: Rng = {
    seed: seed >>> 0,
    next: u,
    uniform: (lo, hi) => lo + (hi - lo) * u(),
    normal: (mean = 0, sd = 1) => {
      let a = u();
      while (a <= 0) a = u();
      const b = u();
      return mean + sd * Math.sqrt(-2 * Math.log(a)) * Math.cos(2 * Math.PI * b);
    },
    int: (lo, hi) => lo + Math.floor(u() * (hi - lo + 1)),
    chance: (p) => u() < p,
    pick: (xs) => {
      if (!xs.length) throw new RangeError('pick from an empty list');
      return xs[Math.floor(u() * xs.length)];
    },
    fork: (label) => makeRng(subSeed(seed, label)),
  };
  return rng;
}

/* ------------------------------------------------------- logging quantisation */

/**
 * Logged voltage: 1 mV steps with 0.3 mV of white noise before rounding.
 * EMPIRICAL: the per-sample scatter of 733a's quiet logged voltage is 0.27-0.37 mV, the 1 mV quantisation
 * floor (study OCV_PREDICTOR_AND_COULOMB_2026-10-20 section 5.1 item 6).
 */
export const VOLT_NOISE_SD_V = 0.0003;
export function logVolts(v: number, rng: Rng): number {
  return Math.round((v + rng.normal(0, VOLT_NOISE_SD_V)) * 1000) / 1000;
}

/** Logged current: 0.1 A steps (the samples table stores 0.1 A; dataset README fault 4). */
export function logAmps(a: number): number {
  const q = Math.round(a * 10) / 10;
  return q === 0 ? 0 : q;
}

/**
 * Logged temperature: the sensor's 0.0625 °C steps, then the firmware's lroundf(celsius*100)/100 (LogCodec.h
 * encodeCentiC), which rounds half AWAY from zero - the rule B1.1's codec decodes with.
 */
export const TEMP_STEP_C = 0.0625;
export function logTemp(c: number): number {
  const q = Math.round(c / TEMP_STEP_C);
  const centi = q * 6.25;
  const r = centi < 0 ? -Math.round(-centi) : Math.round(centi);
  return (r === 0 ? 0 : r) / 100;
}

/**
 * Log cadence: 10 s for the first 70 minutes of a rest and while a load or the engine runs, 60 s after
 * (plan B2.3). The 70-minute clock restarts at the end of every load: 733a's rows after its 5.0 h wake
 * (rest #73, 10-12) are 10 s apart again, and its wake rows begin at the load itself, 57 s after the last
 * 60 s row - so the logger is event-driven at a load's onset. EMPIRICAL (dataset samples), shape only.
 */
export const LOG_CADENCE = { fastS: 10, slowS: 60, fastWindowS: 70 * 60 } as const;

/* -------------------------------------------------------- current-channel offset */

/**
 * The two measured offset-versus-board-temperature relations. offset_mA = a + b * T_board.
 *
 * - 733a: EMPIRICAL, IN-SAMPLE FIT. analysis2/coulomb/offset_temp.json `A_hourly_all`: hourly logged means in
 *   quiet parked hours (>= 2 h into a park of >= 3 h, no |I| > 0.45 A, >= 50 rows, valid T), n = 272 hours in
 *   28 parks, r = 0.951, residual sd 25.0 mA, slope 95 % CI 10.24-11.80 (cluster bootstrap over parks).
 * - Falcon (441d644f7402): QUALITATIVE ONLY - its sample clock is unreliable (dataset fault 7).
 *   analysis2/coulomb/falcon_hours.json, n = 36 hours in 3 parks: OLS -371.0 + 9.40 mA/°C; slope interval
 *   8.67-10.50 from an hour-level bootstrap (2,000 draws, seed 1) - not a cluster bootstrap, 3 parks cannot
 *   support one. Its residual sd is taken as 733a's (ASSUMPTION: the Falcon fit reports none).
 *
 * ⚠️ THE INTERCEPT INCLUDES EACH CAR'S UNKNOWN TRUE PARKED DRAW. The fit is of logged current, i.e. draw plus
 * offset; the true draw was never measured (the channel was never zeroed). The generator treats the whole
 * relation as offset and adds the vehicle profile's own draw on top, so a synthetic twin's logged parked
 * current reads about one parked draw (tens of mA) below 733a's. Slopes are unaffected.
 */
export interface OffsetFit {
  id: '733a' | 'falcon';
  aMa: number;
  bMaPerC: number;
  slopeCi: readonly [number, number];
  residSdMa: number;
  evidence: 'in-sample fit' | 'qualitative';
  provenance: string;
}

export const OFFSET_FITS: Readonly<Record<OffsetFit['id'], OffsetFit>> = Object.freeze({
  '733a': {
    id: '733a', aMa: -468.390663277241, bMaPerC: 11.03061173845759,
    slopeCi: [10.235176852118087, 11.799206987287171] as const, residSdMa: 25.01757592872378,
    evidence: 'in-sample fit',
    provenance: 'analysis2/coulomb/offset_temp.json fits.A_hourly_all (n=272 h, 28 parks)',
  },
  falcon: {
    id: 'falcon', aMa: -370.9976105411043, bMaPerC: 9.400017068595362,
    slopeCi: [8.666173569566302, 10.504478941862736] as const, residSdMa: 25.01757592872378,
    evidence: 'qualitative',
    provenance: 'analysis2/coulomb/falcon_hours.json OLS (n=36 h, 3 parks; clock unreliable)',
  },
});

/**
 * Time constant of the slow residual around the fit. ASSUMPTION: the 25 mA residual is of HOURLY means, so it
 * is modelled as an Ornstein-Uhlenbeck process with a 2 h time constant (the study bounds any lag at 0.5 h
 * and the residual is visibly correlated hour to hour), plus white noise per logged row.
 */
export const OFFSET_RESID_TAU_S = 2 * 3600;
/**
 * Per-row white noise on the logged current. EMPIRICAL-DERIVED: the median within-hour standard deviation
 * of 733a's logged current over 357 quiet hours is 0.061 A; removing the 0.029 A of 0.1 A quantisation
 * leaves 0.054 A, and part of that is in-hour drift, so 0.040 A is taken (rounded down).
 */
export const OFFSET_WHITE_SD_A = 0.040;
/**
 * Zeroed with the temperature coefficient applied (`cal itc`): 20 % of the slope remains. Plan 4.5: "0.24 is
 * the 20 % residual left after the tempco correction" (0.24 / 1.2 µV/°C).
 */
export const ITC_RESIDUAL_FRACTION = 0.2;

export type OffsetSpec =
  | { kind: 'unzeroed'; fit: OffsetFit['id']; slopeScale?: number }
  | { kind: 'zeroed'; fit: OffsetFit['id']; zeroTempC: number; itc: boolean; slopeScale?: number };

/** The offset a scenario actually carries: a HIDDEN TRUTH, never given to the app. */
export interface OffsetTruth {
  kind: OffsetSpec['kind'];
  fit: OffsetFit['id'];
  /** offset_A = interceptA + slopeAPerC * T_board, plus the slow residual and the white noise. */
  interceptA: number;
  slopeAPerC: number;
  zeroTempC: number | null;
  itc: boolean;
  slopeScale: number;
  residSdA: number;
  residTauS: number;
  whiteSdA: number;
}

/**
 * Draws the offset from a REAL fit (plan 14.1 C13: "draw offsets from the two real fits, not 'within the
 * band'"): the slope uniformly inside the fit's slope interval, the intercept keeping the fit's zero
 * crossing (733a 42.5 °C, Falcon 39.5 °C). `slopeScale` > 1 is the out-of-box stratum (C13: 1.5x).
 *
 * Zeroed variants: zeroing at T0 removes the offset there, up to the slow residual at the moment of the zero,
 * which is captured into it - ASSUMPTION: drawn N(0, residual sd). Without itc the slope is untouched;
 * with itc 20 % of it remains.
 */
export function drawOffset(spec: OffsetSpec, rng: Rng): OffsetTruth {
  const fit = OFFSET_FITS[spec.fit];
  if (!fit) throw new RangeError(`unknown offset fit ${String(spec.fit)}`);
  const slopeScale = spec.slopeScale ?? 1;
  if (!(slopeScale > 0 && slopeScale <= 3)) throw new RangeError(`slopeScale ${slopeScale} outside (0, 3]`);
  const bMa = rng.uniform(fit.slopeCi[0], fit.slopeCi[1]) * slopeScale;
  const zeroCrossC = -fit.aMa / fit.bMaPerC;
  const residSdA = fit.residSdMa / 1000;
  if (spec.kind === 'unzeroed') {
    return {
      kind: 'unzeroed', fit: fit.id, interceptA: (-bMa * zeroCrossC) / 1000, slopeAPerC: bMa / 1000,
      zeroTempC: null, itc: false, slopeScale, residSdA, residTauS: OFFSET_RESID_TAU_S, whiteSdA: OFFSET_WHITE_SD_A,
    };
  }
  if (!Number.isFinite(spec.zeroTempC) || spec.zeroTempC < -30 || spec.zeroTempC > 70) {
    throw new RangeError(`zeroTempC ${spec.zeroTempC} outside -30..70 °C`);
  }
  const slope = (spec.itc ? ITC_RESIDUAL_FRACTION : 1) * bMa / 1000;
  const e0 = rng.normal(0, residSdA);
  return {
    kind: 'zeroed', fit: fit.id, interceptA: e0 - slope * spec.zeroTempC, slopeAPerC: slope,
    zeroTempC: spec.zeroTempC, itc: spec.itc, slopeScale, residSdA, residTauS: OFFSET_RESID_TAU_S,
    whiteSdA: OFFSET_WHITE_SD_A,
  };
}

/** The offset as a process in time: deterministic for a given seed and call sequence. */
export class OffsetProcess {
  private slow = 0;
  private started = false;
  constructor(public truth: OffsetTruth, private readonly rng: Rng) {}

  /**
   * A zero taken now, at this board temperature (CALIBRATION_CHANGE, simulated physically). The firmware's
   * zero averages many samples, so it removes the offset as it stands - the fit at T0 plus the slow residual
   * of this moment - and none of the white noise. From here the offset is slope' × (T − T0) + (slow − slow0):
   * slope' = slope without itc, 20 % of it with itc. Draws nothing, so no other stream shifts. Only an
   * unzeroed process can be zeroed (re-zeroing is not simulated). Returns the new truth.
   */
  zero(tBoardC: number, itc: boolean): OffsetTruth {
    if (this.truth.kind !== 'unzeroed') throw new RangeError('only an unzeroed offset can be zeroed (re-zeroing is not simulated)');
    if (!this.started) throw new RangeError('zero before the offset process has started');
    const slope = (itc ? ITC_RESIDUAL_FRACTION : 1) * this.truth.slopeAPerC;
    this.truth = {
      ...this.truth, kind: 'zeroed', interceptA: -slope * tBoardC - this.slow, slopeAPerC: slope, zeroTempC: tBoardC, itc,
    };
    return this.truth;
  }

  /** The true offset (fit + slow residual, no white noise) after dtS seconds, at this board temperature. */
  step(dtS: number, tBoardC: number): number {
    const { residSdA, residTauS } = this.truth;
    if (!this.started) {
      this.slow = this.rng.normal(0, residSdA);
      this.started = true;
    } else if (dtS > 0) {
      const k = Math.exp(-dtS / residTauS);
      this.slow = this.slow * k + residSdA * Math.sqrt(1 - k * k) * this.rng.normal();
    }
    return this.truth.interceptA + this.truth.slopeAPerC * tBoardC + this.slow;
  }

  white(): number {
    return this.rng.normal(0, this.truth.whiteSdA);
  }
}

/* ------------------------------------------------------- crank resistance noise */

/**
 * Crank-resistance noise, as a fraction of R.
 *
 * - repeatabilitySd 1.22 %: plan 4.5, from the median |ΔR| of 733a's back-to-back pairs (1.16 % over 17
 *   pairs; 1.08 % over the 16 with a valid temperature, data review 4.2). Independent per crank. EMPIRICAL.
 * - soakedStep +4.8 %: PLAN SPEC, kept as the plan's number - NOT an empirical within-capture contrast. It is
 *   the data review's 5.431 against 5.186-5.244 mΩ (4.3, [cranks-4]), which analysis/cranks/stats2.py takes
 *   as means of RAW R (not temperature-normalised) in time-since-engine buckets, pooled across the 0.29
 *   capture change. Within one capture revision, on CDR-normalised app R (synthTwin.test.ts pins these,
 *   in-sample), soaked starts read only +1.53 % above warm restarts at rev 2 (medians 5.473 vs 5.390 mΩ,
 *   n 10/32) and +0.78 % at rev 3 (5.460 vs 5.418 mΩ, n 5/13); rev 1 has one soaked start.
 * - conditionSd 1.24 %: an ASSUMPTION, TUNED so that repeatability, condition and the soaked mix together
 *   give the plan's pooled 2.6 % target: sqrt(1.22² + 1.24² + p(1−p)·4.8²) = sqrt(1.22² + 2.36²) = 2.66 %,
 *   with p = 19/84 (733a's soaked fraction, data review 4.3) and 2.36 % the plan 4.5 condition term
 *   (sqrt(2.61² − 1.22²)). It is NOT a derivation: the 2.61 % it reproduces is the CV of 733a's 78
 *   valid-temperature cranks POOLED ACROSS CAPTURE REVISIONS, and so contains the 0.29 capture step (rev-1
 *   median 5.163 against rev-2 5.401 mΩ, +4.6 %). Within one revision the CVs are only 1.45 % (rev 1, n 13),
 *   1.80 % (rev 2, n 42) and 2.10 % (rev 3, n 18), 1.79 % pooled within revision (n 78, the 5 cranks with no
 *   revision as their own group). The tuned total matches 2.61 % only because the soaked-mix variance
 *   (p(1−p)·4.8²) stands in for the capture-step variance the twin does not simulate.
 *   ⚠️ CONSEQUENCE FOR B3.3/B4.8: a twin has ONE capture revision, so its crank CV (about 2.35 % pooled over
 *   six seeds) sits about 30 % ABOVE real within-segment scatter. Treat the condition term as an assumption
 *   that makes the twin noisier than one real segment, not as a measured number; synthTwin.test.ts pins the
 *   real per-revision CVs beside the twin's so the gap stays visible.
 *   ⚠️ CONSEQUENCE FOR SoH SCORING: the step is a fixed bias on EVERY soaked start, and soaked starts are
 *   exactly B3.3's rested-only headline set. A synthetic headline R25 therefore reads about 4.8 % above
 *   R25_true (SoH about 4.6 % low) from the generator alone, where within one capture revision 733a shows
 *   only +0.8 to +1.5 %. ScenarioOpts.crankNoise overrides soakedStep (and conditionSd) per scenario, so B4.8
 *   should also run with 0.008-0.015 and report SoH accuracy on rested starts under both.
 * - The condition term and the soaked step are shared by the cranks of one start event (a back-to-back pair,
 *   20 min or less apart): 733a's pair median of 1.08 % leaves no room for a condition term that changes
 *   within 20 minutes, and its one pair with a soaked first crank (#45, 16.3 h) differed by 1.25 %.
 */
export const CRANK_NOISE = Object.freeze({
  repeatabilitySd: 0.0122,
  /** Plan 4.5's condition term, sqrt(2.61² − 1.22²): a pooled-across-revisions figure (header). */
  conditionSdPlan: 0.0236,
  /** PLAN SPEC: raw-R, all-revision mean contrast (header). */
  soakedStep: 0.048,
  soakedFraction733a: 19 / 84,
  /** ASSUMPTION, tuned to the plan's pooled 2.6 % (header): not an empirical value. */
  conditionSd: Math.sqrt(0.0236 ** 2 - (19 / 84) * (1 - 19 / 84) * 0.048 ** 2),
  conditionSdProvenance: 'ASSUMPTION: tuned so repeatability + condition + soaked mix = the plan\'s pooled 2.6 % CV target',
  soakedAfterS: 6 * 3600,
});
