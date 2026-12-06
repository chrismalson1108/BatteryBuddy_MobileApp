/**
 * B4.8 PERTURB: the perturbation and universality engine (plan B4.8, PRE-11, the synthetic EOL checks of
 * PRE-9; amendments C11, C13, C16). __tests__/backtest/perturbation.test.ts drives it.
 *
 * ⚠️ SYNTHETIC, MODEL-CONDITIONAL - NEVER QUOTED AS ACCURACY. Every number this file produces comes from B2.3's
 * generator (test-support/synth), whose relaxation shapes, crank noise, thermal model and current offset are
 * built from the same two batteries the bands were built from. In-box coverage therefore holds partly by
 * construction (C13): it is a plumbing and refusal check. The out-of-box stratum (C13: derate 0.30 / 0.55,
 * K 4.3-6 mV/°C, offset slope x 1.5, relaxation tau x 2) is reported separately and must be capped, withheld
 * or visibly lower, never silently in-band. The power mutation (every band x 0.5) shows the bars can fail.
 * ⚠️ C13 IS NOT MET AT THE VALIDATED RATING (B4.8 review round 3). Off the rating, outside-validated-domain caps
 * every out-of-box figure at Rough by its rating alone, so the capped-on-a-miss rule passes there by construction.
 * At 640 / 50 / flooded on 733a (RATED_OUT_AT and the test's chain case 1009) the app gives Estimated and Good
 * figures that miss: rated-basis health at derate 0.55, and resting-voltage and count figures clipped at 100 %
 * with K 5 mV/°C. perturbation.test.ts pins that gap exactly (RATED_OUT_OF_BOX_GAP); OPEN_WORK E4 hands it on.
 *
 * WHAT RUNS. Only the app's own functions decide (src/): buildRests (with B3.1's qualifier), stepSoc and
 * chargeFigure (B3.2's count, voltage and last-rest tiers), computeSoh (B3.3: restedStart marks, captureRevFor,
 * dqKindsAt, headlineWindow), wearTrend / eolMethods, parkedDraw (B3.4), restingVoltsQualified, evaluateAlerts.
 * This file only feeds them a synthetic fixture and scores their answers against the generator's hidden truth.
 *
 * WHAT THE APP IS FED: WHAT A PHONE HOLDS (B4.8 review round 1). Rows carry the LOGGED temperature
 * (temp_raw: stuck values included) and the BOARD clock (board_epoch_s: a CLOCK_SHIFTED window's rows and
 * cranks stay on the board clock, as the phone stores them; no app code re-times them - dataQuality.trueEpoch
 * has no caller - so nothing here does either). A TEMP_FROZEN annotation or row bit is NOT passed: the phone
 * holds none for a new freeze, so the app's own detector (frozenRuns, frozenRunAround, ocvTempValid) must
 * find it. Truth is joined by the row's index, never by its time. The other annotation kinds stand in for the
 * cloud-pull detectors this file does not run (spike, boot burst, absence, rail, ground test), as in B1.2.
 *
 * WHERE IT IS LIGHTER THAN THE B1.2 MIRROR (test-support/backtest/replay.ts), said out loud:
 * - the charge chain steps one live integrator over every kept row ('connected' mode) and evaluates
 *   chargeFigure every few hours, as replayChargeHourly does. A row's temperature is judged as the phone at
 *   that row's time could judge it: under a fixture annotation excluding 'temperature', or inside a frozen
 *   run of the logged values from the moment the app's detector (frozenRuns over the last FROZEN_LOOK_S of
 *   log, liveTempGate's rule) first finds it - never earlier. No per-hour annotation views; no stored OCV
 *   rows, estimator reads or board count (a synthetic board publishes none);
 * - the rests are built once over the whole log (their temperature judged with every row, as a phone at the
 *   period's end judges them); the last rest at an evaluation is the newest settled rest whose rows all lie
 *   before it. That is a lookahead of at most the detector's lag on a rest inside a freeze;
 * - computeSoh gets no rested anchors (the SoC gate then reads the crank's own v_rest), as B3.3's
 *   sohUniversality runs it. Cranks are marked tempFrozen as lib/tempHealth markFrozenTemps marks them
 *   (frozenRunAround over the logged rows a day either side, then ocvTempValid with frozenRuns).
 *
 * DEVICE IDS. The fixture's own device id (`synth-...`) keys the firmware timeline. The board id given to
 * the validated-box checks (cal.deviceId, SohInput.deviceId, the domain) is the board whose REAL offset fit the
 * scenario's offset was drawn from (733a or the Falcon, C13): a synthetic battery on that board. Scenarios
 * start after the real pull (PERTURB_START_S), so no seeded annotation of either real board applies.
 */
import { CFlag, CHARGING_VOLTS, Chemistry, type CrankEvent } from '../../src/device/contract';
import { ocvFromSoc } from '../../src/domain/chemistry';
import { evaluateAlerts, socLevel, type AlertKind } from '../../src/domain/alerts';
import { chargeAlertInputs, legacySeedBest, legacySeedState } from '../../src/domain/alertInputs';
import { captureRevFor, firmwareTimeline } from '../../src/domain/firmwareTimeline';
import { FROZEN_LOOK_S, TEMP_FAULT_KINDS, frozenRunAround, frozenRuns, ocvTempValid, type FrozenInterval } from '../../src/domain/frozenTemp';
import { eolMethods } from '../../src/domain/methodsSoh';
import { parasiticAlertSeverity, parkedDraw } from '../../src/domain/parasitic';
import { PARASITIC_CONCERN_A, PARASITIC_ELEVATED_A } from '../../src/domain/parasiticThresholds';
import { combine, type Cap, type Qualified, type Tier } from '../../src/domain/qualifier';
import { restedStart, timeFaultsOf } from '../../src/domain/restClass';
import { LOG_GAP_S, buildRests, latestSettledBest, type Rest, type RestLogRow } from '../../src/domain/restReadings';
import {
  chargeCalFromSnapshots, earliestStopForReading, engineStopFromLog, quietSinceForReading, restingVoltsQualified, stopForReading,
} from '../../src/domain/socCharge';
import { sinceEarliestStopOf } from '../../src/domain/shownCharge';
import { capacityFor, chargeFigure, initialSocState, noteUnobservedTime, stepSoc, type SocState } from '../../src/domain/socEstimation';
import {
  computeSoh, dqKindsAt, headlineWindow, HEADLINE_CRANK_WINDOW, LEGACY_ASSUMED_RATED_CCA, sohBand, type GradedCrank, type SohResult,
} from '../../src/domain/sohEstimation';
import { wearTrend, type WearTrend } from '../../src/domain/wearTrend';
import type { DqAnnotation, DqKind } from '../../src/domain/dataQuality';
import * as codec from '../backtest/bbfxCodec';
import { purposeMask } from '../backtest/exclusions';
import { OFFSET_BOX } from '../../src/domain/provenance';
import type { Fixture } from '../backtest/types';
import {
  K_BOX_MV, R_NEW_VOLTS, capacityFactor as trueCapacityFactor, curveFactor, makeBattery, ocvEqV, rTrueOhm,
  type CurveVariant, type SynthBattery,
} from './battery';
import { CRANK_NOISE, makeRng, type OffsetSpec, type Rng } from './noise';
import { RELAX_733A, chemistryTauScale, relaxV, type RelaxParams } from './relax';
import { asFixture, makeScenario, type Scenario, type ScenarioOpts } from './scenario';
import { HEAT_SOAK, type Climate } from './thermal';
import {
  ADC_CLIP_A, CRANK_VMIN_GATE_V, STARTER_CLIP_A, VEHICLE_PROFILES, starterCurrentA, starterLoad, type VehicleProfileId,
} from './vehicle';

/* ------------------------------------------------------------------ constants */

export const PERTURB_LABEL = 'synthetic, model-conditional (B2.3 generator): never quoted as accuracy' as const;

/** 2026-12-19T00:00:00Z: after the real pull, so no seeded annotation or known firmware span of a real board applies. */
export const PERTURB_START_S = 1797638400;

/** The two real boards whose offset fits the generator carries (noise.ts OFFSET_FITS), by fit id. */
export const BOARD_OF_FIT: Readonly<Record<'733a' | 'falcon', string>> = Object.freeze({ '733a': '441d644f733a', falcon: '441d644f7402' });

/** Plan B4.8: coverage bars (answered figures; Good or Confirmed figures), C13 out-of-box share. */
export const PERTURB_BARS = Object.freeze({ answered: 0.93, goodOrBetter: 0.97 });
/**
 * Plan B4.8 item 5. ⚠️ sohSlopePtsPer100Cca (0.5) was the original fixed bar on the health-vs-CCA bias slope's
 * raw point estimate; kept for history/citation (OPEN_WORK E8e), no longer asserted directly. At the
 * post-firmware-0.40.0 answered set (~28 in-box figures across 3 CCA bins), comparing a noisy point estimate to
 * a fixed small bar is statistically unsound - a bootstrap 90 % CI routinely spans both the bar and zero.
 * perturbation.test.ts part 5 now asserts statistical significance (does the bootstrap CI exclude zero) plus
 * sohSlopeSanityCeilingPtsPer100Cca: a much higher ceiling that still catches a catastrophic regression, chosen
 * well above today's noise (point estimate 2.29, CI up to ~4.40) and well below the known-bad R_new=3.5 mΩ
 * mutation's slope (~28.24), so that mutation test still proves this check has power.
 */
export const BIAS_BARS = Object.freeze({ sohSlopePtsPer100Cca: 0.5, sohSlopeSanityCeilingPtsPer100Cca: 10, counterPtsPerDay: 0.3 });
/** C13: 15-20 % of cases in the out-of-box stratum. Every OUT_OF_BOX_EVERY-th case: 1/6 = 16.7 %. */
export const OUT_OF_BOX_EVERY = 6;
/**
 * B4.8 review round 1: the case ids (i + 1) with (i + 1) % OUT_OF_BOX_EVERY === RATED_BOX_AT are the in-box-rating
 * stratum: exactly 640 CCA / 50 Ah / flooded on 733a's board (C11's validated rating; every other dimension
 * still varies), so figures that can reach Estimated or better are scored too. 1 case in 6, never out-of-box.
 * (Round 3 adds an out-of-box sub-stratum at the same rating: RATED_OUT_AT below. Both carry ratedBox.)
 */
export const RATED_BOX_AT = 3;
export const RATED_BOX = Object.freeze({ cca: 640, ah: 50, chem: Chemistry.Flooded, fit: '733a' as const });
const ratedBoxCase = (i: number) => (i + 1) % OUT_OF_BOX_EVERY === RATED_BOX_AT;
/**
 * B4.8 review round 3: the OUT-OF-BOX sub-stratum AT THE VALIDATED RATING. In the unit layers the out-of-box ids
 * (i + 1) with (i + 1) % RATED_OUT_EVERY === RATED_OUT_AT (half of the out-of-box cases: 6, 18, 30, ...) are put at
 * RATED_BOX, keeping their out-of-box physics (derate 0.30 / 0.55, K 4.3-6 mV/°C, tau x 2, board gap 0-8 °C). Every
 * other out-of-box case is outside C11's rating, so outside-validated-domain caps it at Rough whatever its physics:
 * C13's capped-on-a-miss rule cannot fail there. Only here can it fail on what the app does. The chain's
 * counterpart is a fixed case (perturbation.test.ts ratedWarmCase, id 1009). Never coincides with an unrated case
 * ((i + 1) % 12 === 1) or the in-box-rating stratum ((i + 1) % 6 === 3).
 */
export const RATED_OUT_EVERY = 12;
export const RATED_OUT_AT = 6;
const ratedOutCase = (i: number) => (i + 1) % RATED_OUT_EVERY === RATED_OUT_AT;

/**
 * Plan B4.8 item 2's space. Capacity 35-110 Ah (the orchestrator brief); ambient minimum -20..30 °C, so with
 * the 8-15 °C daily amplitude the ambient spans -20..45 °C (the board, with heat soak, reaches about 60 °C).
 */
export const SPACE = Object.freeze({
  cca: [300, 1000] as const, ah: [35, 110] as const, minC: [-20, 30] as const, soh: [0.5, 1.0] as const,
  derate: [0.35, 0.50] as const, kMv: [K_BOX_MV.lo, K_BOX_MV.hi] as const,
  chems: [Chemistry.Flooded, Chemistry.AGM, Chemistry.EFB] as const,
  vehicles: ['camry', 'quiet', 'chatty', 'smart-alt'] as const,
  curves: ['cdr', 'cdr-0to25x0.5', 'cdr-0to25x1.5'] as const,
  zero: ['unzeroed', 'zeroed', 'zeroed-itc'] as const,
});

/* ------------------------------------------------------------------ Latin hypercube */

/** n points in [0, 1)^d, one per stratum in every dimension (fixed seed, mulberry32 via makeRng). */
export function lhs(n: number, d: number, seed: number): number[][] {
  const rng = makeRng(seed);
  const cols: number[][] = [];
  for (let j = 0; j < d; j++) {
    const perm = Array.from({ length: n }, (_, i) => i);
    for (let i = n - 1; i > 0; i--) {
      const k = Math.floor(rng.next() * (i + 1));
      [perm[i], perm[k]] = [perm[k], perm[i]];
    }
    cols.push(perm.map((p) => (p + rng.next()) / n));
  }
  return Array.from({ length: n }, (_, i) => cols.map((c) => c[i]));
}

const lerp = (u: number, r: readonly [number, number]) => r[0] + u * (r[1] - r[0]);
const pickU = <T>(u: number, xs: readonly T[]): T => xs[Math.min(xs.length - 1, Math.floor(u * xs.length))];
const round16 = (t: number) => Math.round(t * 16) / 16;
const finite = (x: number | null | undefined): x is number => x != null && Number.isFinite(x);

/* ------------------------------------------------------------------ figures and scoring */

export type Stratum = 'in-box' | 'out-of-box';

/** One answer the app gave (or withheld), with the truth it is scored against. */
export interface Figure {
  /** 'ocv' (rest charge), 'charge:<kind>', 'health', 'ocv-unit', 'health-unit', 'parasitic', 'eol'. */
  quantity: string;
  stratum: Stratum;
  tier: Tier;
  value: number | null;
  lo: number | null;
  hi: number | null;
  truth: number;
  caps: readonly Cap[];
  /** Free-form tags for the per-cell report (chem, vehicle, horizon, fault...). */
  tags?: Record<string, string | number | boolean>;
}

export const answered = (f: Figure) => f.tier !== 'withheld' && f.value != null && f.lo != null && f.hi != null;
export const covered = (f: Figure) => answered(f) && f.lo! - 1e-9 <= f.truth && f.truth <= f.hi! + 1e-9;
export const halfWidth = (f: Figure) => (answered(f) ? Math.max(f.value! - f.lo!, f.hi! - f.value!) : NaN);

export function figureOf(quantity: string, q: Qualified | null | undefined, truth: number, stratum: Stratum, tags?: Figure['tags']): Figure {
  if (!q) return { quantity, stratum, tier: 'withheld', value: null, lo: null, hi: null, truth, caps: [], tags };
  return { quantity, stratum, tier: q.tier, value: q.value, lo: q.lo, hi: q.hi, truth, caps: q.caps, tags };
}

const med = (xs: number[]): number | null => {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
export { med as median };

export interface CoverageRow {
  quantity: string;
  stratum: Stratum;
  n: number;
  answered: number;
  withheld: number;
  covered: number;
  coverage: number | null;
  goodOrBetter: number;
  goodCovered: number;
  goodCoverage: number | null;
  medianHalfWidth: number | null;
  tiers: Record<Tier, number>;
  /** Median signed error (value − truth) of answered figures. */
  medianError: number | null;
}

/** Coverage per quantity and stratum (plan B4.8 item 2: coverage, Good-or-better coverage, median half-width). */
export function coverageTable(figs: readonly Figure[]): CoverageRow[] {
  const keys = [...new Set(figs.map((f) => `${f.quantity}|${f.stratum}`))].sort();
  return keys.map((k) => {
    const [quantity, stratum] = k.split('|') as [string, Stratum];
    const fs = figs.filter((f) => f.quantity === quantity && f.stratum === stratum);
    const ans = fs.filter(answered);
    const good = ans.filter((f) => f.tier === 'good' || f.tier === 'confirmed');
    const tiers = { confirmed: 0, good: 0, estimated: 0, rough: 0, withheld: 0 } as Record<Tier, number>;
    for (const f of fs) tiers[answered(f) ? f.tier : 'withheld']++;
    const cov = ans.filter(covered).length;
    const gcov = good.filter(covered).length;
    return {
      quantity, stratum, n: fs.length, answered: ans.length, withheld: fs.length - ans.length, covered: cov,
      coverage: ans.length ? cov / ans.length : null, goodOrBetter: good.length, goodCovered: gcov,
      goodCoverage: good.length ? gcov / good.length : null, medianHalfWidth: med(ans.map(halfWidth)), tiers,
      medianError: med(ans.map((f) => f.value! - f.truth)),
    };
  });
}

/** C13's power mutation: every band x `k` about its value (k = 0.5 halves every half-width). */
export function scaleBands(figs: readonly Figure[], k: number): Figure[] {
  return figs.map((f) => (answered(f) ? { ...f, lo: f.value! - k * (f.value! - f.lo!), hi: f.value! + k * (f.hi! - f.value!) } : f));
}

/* ------------------------------------------------------------------ the scenario space */

export interface ScenarioCase {
  id: number;
  stratum: Stratum;
  cca: number;
  ah: number;
  chem: Chemistry;
  minC: number;
  ampC: number;
  vehicle: VehicleProfileId;
  sohTrue: number;
  derateTrue: number;
  kMv: number;
  curve: CurveVariant;
  zero: (typeof SPACE.zero)[number];
  fit: '733a' | 'falcon';
  soakedStep: number;
  days: number;
  drivesPerDay: number;
  seed: number;
  /** At the validated rating (RATED_BOX): the in-box-rating stratum (RATED_BOX_AT), or an out-of-box case put there. */
  ratedBox?: boolean;
}

/**
 * Plan B4.8 item 2: n cases on a Latin hypercube over the space, fixed seed. Every OUT_OF_BOX_EVERY-th case is
 * C13's out-of-box stratum (derate 0.30 or 0.55, K 4.3-6 mV/°C, offset slope x 1.5, relaxation tau x 2). The
 * offset is drawn from one of the two REAL fits (C13), never "within the band". The soaked step spans B2.3's
 * 0.8 % (within one capture revision) to the plan's 4.8 % (raw, all revisions).
 */
export function scenarioCases(n: number, seed: number, o: { days?: number; drivesPerDay?: number } = {}): ScenarioCase[] {
  const U = lhs(n, 13, seed);
  return U.map((u, i): ScenarioCase => {
    const out = (i + 1) % OUT_OF_BOX_EVERY === 0;
    const rb = ratedBoxCase(i);
    return {
      id: i + 1, stratum: out ? 'out-of-box' : 'in-box',
      cca: rb ? RATED_BOX.cca : Math.round(lerp(u[0], SPACE.cca)), ah: rb ? RATED_BOX.ah : Math.round(lerp(u[1], SPACE.ah)),
      chem: rb ? RATED_BOX.chem : pickU(u[2], SPACE.chems),
      minC: Math.round(lerp(u[3], SPACE.minC) * 10) / 10, ampC: Math.round(lerp(u[4], [8, 15]) * 10) / 10,
      vehicle: pickU(u[5], SPACE.vehicles), sohTrue: lerp(u[6], SPACE.soh),
      derateTrue: out ? (u[7] < 0.5 ? 0.30 : 0.55) : lerp(u[7], SPACE.derate),
      kMv: out ? lerp(u[8], [K_BOX_MV.outLo, K_BOX_MV.outHi]) : lerp(u[8], SPACE.kMv),
      curve: pickU(u[9], SPACE.curves), zero: pickU(u[10], SPACE.zero), fit: rb ? RATED_BOX.fit : u[11] < 0.5 ? '733a' : 'falcon',
      soakedStep: lerp(u[12], [0.008, 0.048]), days: o.days ?? 21, drivesPerDay: o.drivesPerDay ?? 4, seed: seed * 1000 + i + 1,
      ratedBox: rb,
    };
  });
}

export type BuildOutcome = { ok: true; scenario: Scenario; boardId: string } | { ok: false; reason: string };

/** The scenario of a case, or why the generator refuses it (a case outside the physical range is skipped and counted). */
export function buildScenario(c: ScenarioCase, extra: Partial<ScenarioOpts> = {}): BuildOutcome {
  try {
    const battery = makeBattery({
      cca: c.cca, ah: c.ah, chem: c.chem, seed: c.seed, stratum: c.stratum, sohTrue: c.sohTrue, derateTrue: c.derateTrue,
      kTrue: c.kMv, curveVariant: c.curve,
    });
    const slopeScale = c.stratum === 'out-of-box' ? 1.5 : 1;
    const offset: OffsetSpec = c.zero === 'unzeroed'
      ? { kind: 'unzeroed', fit: c.fit, slopeScale }
      : { kind: 'zeroed', fit: c.fit, zeroTempC: Math.max(15, Math.min(40, c.minC + c.ampC / 2 + 10)), itc: c.zero === 'zeroed-itc', slopeScale };
    const climate: Climate = { label: `perturb ${c.minC} °C`, minC: c.minC, ampC: c.ampC, tzOffsetH: -5, dailyJitterC: 1.5, front: null };
    const scenario = makeScenario({
      battery, vehicle: c.vehicle, climate, days: c.days, drivesPerDay: c.drivesPerDay, seed: c.seed, offset,
      startEpochS: PERTURB_START_S, relaxTauScale: c.stratum === 'out-of-box' ? 2 : 1, crankNoise: { soakedStep: c.soakedStep },
      ...extra,
    });
    return { ok: true, scenario, boardId: BOARD_OF_FIT[c.fit] };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message.replace(/[\d.-]+/g, '#').slice(0, 90) : String(e) };
  }
}

/* ------------------------------------------------------------------ the chain over one scenario */

export interface ChainOpts {
  /** chargeFigure every this many seconds (default 3 h). */
  evalEveryS?: number;
  /** Start evaluating this long after the period start (default 24 h: the live integrator has seen a night). */
  warmupS?: number;
  stratum?: Stratum;
  tags?: Figure['tags'];
  /** Milliseconds per section, accumulated (for the runtime report). */
  timing?: Record<string, number>;
}

export interface ChargePoint {
  t: number;
  kind: string;
  tier: Tier;
  value: number | null;
  /** The truth the figure is scored against: the SoC now, except a last-rest figure's (the SoC at that rest). */
  truth: number;
  /** The true SoC at the evaluation time, whatever the figure's kind. */
  truthNow: number;
  /** True hours since the engine stopped at the reading (0 while it runs). */
  hSinceStop: number;
  /** For a phone count: seconds since its anchor. */
  sinceAnchorS: number | null;
  /** For a phone count: seconds of refused or excluded current in its window (bands' fault-in-window). */
  refusedS: number | null;
  /**
   * For a phone count (B4.8 review round 3, OFFSET_BOX): the share of the time since its anchor that the phone
   * counted at a temperature outside OFFSET_BOX.tempC (19.8-60 °C) or at a temperature it could not trust
   * (liveTempOk false), judged row by row as the integrator steps them (row j's temperature for the dt ending at
   * it, dt <= LOG_GAP_S). The denominator is the whole time since the anchor, so time with no row lowers it:
   * never above the share counterTerms computes (it counts that time as outside too).
   */
  offOutFrac: number | null;
  /**
   * For a phone count: what the board's current offset alone (the truth's offset, integrated over the counted rows
   * since the anchor) moved the count, points. A fixed amp offset moves the count by points that scale as 1 / Ah;
   * the rest of the error does not depend on Ah unless the algorithm does.
   */
  offsetPts: number | null;
  caps: readonly Cap[];
  /**
   * B4.8 review round 4 ("alerts as merged"): the charge alert level B4.4's rules give at this evaluation
   * (alerts.ts socLevel over the inputs store.ts's alert pass builds: chargeAlertInputs' figure and withheld-count
   * ceiling, today's rule on the live SocState, and today's seed while the count holds no anchor), and which
   * rules raised it. Report only: scored against truthNow in perturbation.test.ts.
   */
  socAlert: 'critical' | 'low' | null;
  socAlertBy: readonly string[];
}

/** A park's parked-draw alert as B4.4 merged it (parasiticAlertSeverity on the park's parkedDraw), against the truth. */
export interface ParkAlert {
  atH: number;
  /** parkedDraw's kind ('assessed' is the only one that can raise). */
  kind: string;
  severity: 'critical' | 'warn' | null;
  /** The true quiescent draw over the same seconds, amps (positive = out of the battery). */
  truthDrawA: number;
  /** What today's point rule would raise on the TRUE draw (critical over PARASITIC_ELEVATED_A, warn over PARASITIC_CONCERN_A). */
  truthSeverity: 'critical' | 'warn' | null;
}

export interface ChainOut {
  figures: Figure[];
  charge: ChargePoint[];
  soh: SohResult;
  marked: GradedCrank[];
  wear: WearTrend;
  eolTier: Tier | null;
  /** Rests with a Best, and the clock at it (h). */
  rests: { atS: number; clockH: number | null; tier: Tier; covered: boolean | null }[];
  /** Crank-resistance accuracy (no published band: report only). R25 app (CDR at board temperature) vs truth. */
  crankR: { seq: number; relErrPct: number; tBoardC: number; rested: boolean }[];
  alerts: AlertKind[];
  /** Every assessed park's parked-draw alert against the truth (B4.8 review round 4). */
  parkAlerts: ParkAlert[];
  /** Restarts (true time since the engine ran < 8 h) the app classed 'rested' (C16: must be 0). */
  restartsClassedRested: number;
  /** Cranks the board refused (truth.unrecordedCranks), by reason. */
  unrecorded: Record<string, number>;
  /** B2.3 (thermal.ts): the hood-coupling cap the scenario ran under, and the coupling drawn. */
  hoodCouplingCap: number;
  hoodCoupling: number;
  /** Frozen runs of the logged temperature, and when the app's live gate first found each (Infinity: never). */
  frozen: { fromS: number; toS: number; detectedS: number }[];
  /** The truth's SoH band at the end (sohBand of min(1, sohTrueEnd)) against the app's. */
  sohTrueBand: 'good' | 'watch' | 'replace';
  /** Rows fed on a board clock that differs from the true clock (a CLOCK_SHIFTED window). */
  boardClockRows: number;
  rows: number;
}

/** A row as the phone holds it: board clock, logged temperature. `trueS` is for scoring only. */
interface KeptRow extends RestLogRow { k: number; dq: number; trueS: number }

/** Binary search: first index with epoch_s > t. */
function upper(rows: readonly { epoch_s: number }[], t: number): number {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (rows[m].epoch_s <= t) lo = m + 1; else hi = m;
  }
  return lo;
}

/** The fixture's annotations as the phone would hold them (device = the fixture's own id). */
export function annotationsOf(fx: Fixture): DqAnnotation[] {
  return fx.annotations.map((a, i) => ({
    id: `${fx.header.device}:${a.kind}:${a.from_s}:${i}`, device_id: fx.header.device, kind: a.kind as DqKind, from_s: a.from_s,
    to_s: a.to_s, source: 'analysis', detector: null, detector_version: null, params: (a.params ?? null) as Record<string, unknown> | null,
    note: null, retracted_at: null, created_at: 0, updated_at: 0,
  }));
}

/** The truth's hours since the engine stopped at t (0 while a drive runs; the pre-roll stop before the first drive). */
function hoursSinceStop(sc: Scenario, t: number): number {
  let last = sc.fixture.header.period.from_s - 6 * 3600;
  for (const d of sc.truth.drives) {
    if (d.startS <= t && t < d.endS) return 0;
    if (d.endS <= t) last = Math.max(last, d.endS);
  }
  return (t - last) / 3600;
}

/** First index with epoch_s >= t. */
function lower(rows: readonly { epoch_s: number }[], t: number): number {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (rows[m].epoch_s < t) lo = m + 1; else hi = m;
  }
  return lo;
}

/**
 * When the phone's live gate (lib/tempHealth liveTempGate: an OPEN frozen run, either rule, in the last
 * FROZEN_LOOK_S of log) first finds `run`: the earliest row time inside it at which frozenRuns over the log
 * up to that row holds an open run at its temperature. Infinity if the gate never finds it while it lasts.
 * Bisection (the gate's verdict only grows along a run: its length and engine time only grow).
 */
export function liveDetectionS(rows: readonly { epoch_s: number; temp_c: number | null; volts: number }[], run: FrozenInterval): number {
  const a = lower(rows, run.fromS);
  const b = upper(rows, run.toS) - 1;
  const seen = (j: number) => {
    const t = rows[j].epoch_s;
    return frozenRuns(rows.slice(lower(rows, t - FROZEN_LOOK_S), j + 1))
      .some((r) => r.open && Math.abs(r.tempC - run.tempC) <= 0.02);
  };
  if (a > b || !seen(b)) return Infinity;
  let lo = a;
  let hi = b;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (seen(m)) hi = m; else lo = m + 1;
  }
  return rows[lo].epoch_s;
}

/** lib/tempHealth.ts RAW_COVERS_S: the raw log speaks for a crank when a row lies within 15 min of it. */
const RAW_COVERS_S = 15 * 60;

/**
 * lib/tempHealth.ts markFrozenTemps for one crank, over the logged rows (the phone at the period's end): inside a
 * live annotation of TEMP_FAULT_KINDS, or - where the raw log covers it - frozenRunAround over the rows a day
 * either side, then ocvTempValid with frozenRuns (the parked rule too, B1.6 review round 2).
 */
export function crankTempFrozen(
  rows: readonly { epoch_s: number; temp_c: number | null; volts: number }[], runs: readonly FrozenInterval[],
  anns: readonly DqAnnotation[], e: Pick<CrankEvent, 'epochS' | 'tempC'>,
): boolean {
  const t = e.epochS;
  if (t == null || !Number.isFinite(t)) return false;
  if (anns.some((a) => a.retracted_at == null && TEMP_FAULT_KINDS.includes(a.kind) && a.from_s <= t && (a.to_s == null || a.to_s >= t))) return true;
  if (e.tempC == null || !Number.isFinite(e.tempC)) return false;
  const slice = rows.slice(lower(rows, t - FROZEN_LOOK_S), upper(rows, t + FROZEN_LOOK_S));
  const i = lower(slice, t);
  const nearest = Math.min(i < slice.length ? Math.abs(slice[i].epoch_s - t) : Infinity, i > 0 ? Math.abs(slice[i - 1].epoch_s - t) : Infinity);
  if (nearest > RAW_COVERS_S) return false;
  return frozenRunAround([...slice], t, e.tempC) != null || !ocvTempValid({ tempC: e.tempC, atS: t, runs }).valid;
}

/**
 * The tier of a parked-draw figure, MAPPED FROM WHAT parkedDraw SAID (it returns a kind, no tier; B4.8 review
 * round 2): 'inconclusive' publishes a number and its band with no verdict, so it is scored Rough; 'assessed'
 * publishes a verdict (normal / elevated / high, and days to flat), a claim above Rough whatever its caps, so it is
 * scored Estimated; every other kind publishes no number (withheld). So C13's out-of-box rule (a miss must be
 * Rough or withheld) can fail on a confident verdict that misses the truth.
 */
export function parasiticTier(kind: string): Tier {
  return kind === 'assessed' ? 'estimated' : kind === 'inconclusive' ? 'rough' : 'withheld';
}

/**
 * Runs the app chain over one synthetic scenario and scores it (module header). `boardId` is the board for
 * the validated-box checks.
 */
export function runChain(sc: Scenario, boardId: string | null, o: ChainOpts = {}): ChainOut {
  const fx = asFixture(sc.fixture);
  const chem = fx.header.battery.chemistry;
  const battery = fx.header.battery;
  const stratum: Stratum = o.stratum ?? sc.truth.stratum.label;
  const tags = { cca: battery.rated_cca ?? -1, ah: battery.rated_ah ?? -1, chem: chem as number, board: boardId ?? '', ...(o.tags ?? {}) };
  const tMask = purposeMask('temperature');
  const cMask = purposeMask('charge');
  const truthSoc = sc.truth.samples.soc;
  const rows: KeptRow[] = [];
  // What the phone holds (module header): the board clock, the logged temperature, no TEMP_FROZEN bit.
  fx.samples.forEach((s, k) => {
    if ((s.dq & codec.NOT_KEPT) !== 0 || s.volts == null) return;
    rows.push({
      epoch_s: s.board_epoch_s ?? s.epoch_s, volts: s.volts, amps: s.amps ?? NaN, temp_c: s.temp_raw, k,
      dq: s.dq & ~codec.DQ_BITS.TEMP_FROZEN, trueS: s.epoch_s,
    });
  });
  rows.sort((a, b) => a.epoch_s - b.epoch_s);
  const anns = annotationsOf(fx).filter((a) => a.kind !== 'TEMP_FROZEN');
  const tRows = rows.map((r) => ({ epoch_s: r.epoch_s, temp_c: r.temp_c, volts: r.volts }));
  const runs = frozenRuns(tRows);
  const detected = runs.map((run) => ({ run, atS: liveDetectionS(tRows, run) }));
  // Judged with the whole log (the rests, built once: module header).
  const inRun = (t: number) => runs.some((x) => x.fromS <= t && t <= x.toS);
  // Judged as the phone could at the row's own time: a frozen run counts only once the live gate has found it.
  const inDetectedRun = (t: number) => detected.some((d) => d.atS <= t && d.run.fromS <= t && t <= d.run.toS);
  const okByRow = new Map<KeptRow, boolean>();
  const liveOkByRow = new Map<KeptRow, boolean>();
  for (const r of rows) {
    const base = finite(r.temp_c) && (r.dq & tMask) === 0;
    okByRow.set(r, base && !inRun(r.epoch_s));
    liveOkByRow.set(r, base && !inDetectedRun(r.epoch_s));
  }
  const tempOk = (r: KeptRow) => okByRow.get(r) === true;
  const liveTempOk = (r: KeptRow) => liveOkByRow.get(r) === true;
  const rowAt = (t: number): KeptRow | null => { const i = upper(rows, t) - 1; return i >= 0 ? rows[i] : null; };
  const domain = { tempC: 25, cca: battery.rated_cca, ah: battery.rated_ah, chem, device: boardId };
  let tick = Date.now();
  const lap = (k: string) => { if (o.timing) { const n = Date.now(); o.timing[k] = (o.timing[k] ?? 0) + n - tick; tick = n; } };
  lap('setup');

  /* ---- rests: B3.1's qualified Best per rest ---- */
  const rests = buildRests({
    log: rows, board: [], stored: [], reads: [],
    tempInvalidAt: (t) => { const r = rowAt(t); return !r || !tempOk(r); },
    quality: { chemistry: chem, voltsCalibrated: false, domain },
  });
  const figures: Figure[] = [];
  const restOut: ChainOut['rests'] = [];
  for (const r of rests) {
    const b = r.best;
    if (!b || !b.quality) continue;
    const row = rowAt(b.atS);
    if (!row) continue;
    const truth = truthSoc[row.k] * 100;
    if (!Number.isFinite(truth)) continue;
    // tC: the temperature the rest's qualifier was given (C11's OCV temperature box is checked on it).
    const f = figureOf('ocv', b.quality.socQ, truth, stratum, {
      ...tags, clockH: b.quality.clockS == null ? -1 : Math.round(b.quality.clockS / 3600), ...(finite(b.tempC) ? { tC: b.tempC } : {}),
      atH: Math.round((b.atS - fx.header.period.from_s) / 3600),
    });
    figures.push(f);
    restOut.push({ atS: b.atS, clockH: b.quality.clockS == null ? null : b.quality.clockS / 3600, tier: f.tier, covered: answered(f) ? covered(f) : null });
  }

  lap('rests');
  /* ---- charge: one live integrator over every row, chargeFigure every evalEveryS ---- */
  const capAh = battery.rated_ah ?? (battery.rated_cca ? battery.rated_cca / 10 : 60);
  const counterCapacityAh = capacityFor(battery)?.ah ?? null;
  // The board-clock epochs the phone stores (a CLOCK_SHIFTED window's cranks included).
  const crankEpochs = fx.cranks.map((c) => c.epochS ?? c.ctx.epochTrueS);
  const settledOrder = rests.filter((r) => r.lastLogS != null).sort((a, b) => a.lastLogS! - b.lastLogS!);
  const step = o.evalEveryS ?? 3 * 3600;
  const from = fx.header.period.from_s + (o.warmupS ?? 86400);
  const to = rows.length ? rows[rows.length - 1].epoch_s : from;
  let live: SocState = initialSocState();
  let i = 0;
  let prev: KeptRow | null = null;
  const charge: ChargePoint[] = [];
  // The newest evaluation's alert inputs, for the end-of-period evaluateAlerts.
  let lastAlertIn: { state: SocState; charge: Qualified | null; chargeCeiling: { hiPct: number } | null; legacySeed: SocState | null } | null = null;
  // Cumulative truth offset, amp-hours, over the rows the integrator counts (the same dt rule), by epoch.
  const offAh: number[] = [];
  {
    let acc = 0;
    for (let j = 0; j < rows.length; j++) {
      const dt = j ? rows[j].epoch_s - rows[j - 1].epoch_s : 0;
      const off = sc.truth.samples.offsetA[rows[j].k];
      if (dt > 0 && dt <= LOG_GAP_S && Number.isFinite(off) && (rows[j].dq & cMask) === 0) acc += (off * dt) / 3600;
      offAh.push(acc);
    }
  }
  const offAt = (t: number) => { const j = upper(rows, t) - 1; return j >= 0 ? offAh[j] : 0; };
  // Cumulative seconds counted outside OFFSET_BOX.tempC or at an untrusted temperature (ChargePoint.offOutFrac).
  const offBox = OFFSET_BOX.tempC!;
  const outS: number[] = [];
  {
    let acc = 0;
    for (let j = 0; j < rows.length; j++) {
      const dt = j ? rows[j].epoch_s - rows[j - 1].epoch_s : 0;
      const r = rows[j];
      if (dt > 0 && dt <= LOG_GAP_S && (!liveTempOk(r) || r.temp_c! < offBox.lo || r.temp_c! > offBox.hi)) acc += dt;
      outS.push(acc);
    }
  }
  const outAt = (t: number) => { const j = upper(rows, t) - 1; return j >= 0 ? outS[j] : 0; };
  for (let H = from; H <= to; H += step) {
    while (i < rows.length && rows[i].epoch_s <= H) {
      const r = rows[i++];
      if (Number.isFinite(r.amps)) {
        const dt = prev ? r.epoch_s - prev.epoch_s : 0;
        const engine = r.volts >= CHARGING_VOLTS;
        live = stepSoc(live, {
          volts: r.volts, amps: r.amps, tempC: r.temp_c ?? NaN, dtSeconds: dt > 0 && dt <= LOG_GAP_S ? dt : 0,
          chemistry: chem, capacityAh: capAh, engineRunning: engine, charging: engine, counterCapacityAh,
          chargeExcluded: (r.dq & cMask) !== 0, shuntMicroOhm: 100, voltsCalibrated: false,
          tempValid: liveTempOk(r), invalidSinceS: null, holdCorrection: false, nowS: r.epoch_s,
        });
        // replay.ts REPLAY_OUTAGE_S: a row gap over 122 s is unobserved time beyond the 60 s step cap.
        if (dt > 122) live = noteUnobservedTime(live, dt > LOG_GAP_S ? dt : dt - 60);
      }
      prev = r;
    }
    lap('charge-step');
    const newest = rowAt(H);
    if (!newest) continue;
    let truth = truthSoc[newest.k] * 100;
    if (!Number.isFinite(truth)) continue;
    const log26 = rows.slice(upper(rows, H - 26 * 3600), upper(rows, H));
    const stop = engineStopFromLog(log26, newest.epoch_s, { crankEpochs, parkStartS: null });
    const cal = chargeCalFromSnapshots(fx.calibration.filter((c) => c.read_at <= H), boardId);
    const past = settledOrder.filter((r) => r.lastLogS! <= H);
    const latest = latestSettledBest(past);
    const settled = latest?.best ?? null;
    // E52: the settling correction's clocks, as the app builds them (shownCharge: sinceEarliestStopOf for the rest,
    // earliestStopForReading for the parked reading), so this harness scores the figure the app shows.
    const sinceEarliest = latest ? sinceEarliestStopOf(latest.rest, latest.best) : null;
    const lastRest = settled ? {
      volts: settled.volts, tempC: settled.tempValid === false ? null : settled.tempC, ageS: H - settled.atS,
      restedS: settled.restedS ?? null, drivenSince: log26.some((x) => x.epoch_s > settled.atS && x.volts >= CHARGING_VOLTS),
      ...(sinceEarliest != null ? { sinceEarliestStopS: sinceEarliest } : {}),
    } : null;
    const state: SocState = live.tempValid === false || !liveTempOk(newest) ? { ...live, tempValid: false } : live;
    const fig = chargeFigure({
      socState: state,
      reading: { epochS: newest.epoch_s, volts: newest.volts, amps: Number.isFinite(newest.amps) ? newest.amps : null, tempC: newest.temp_c, tempValid: liveTempOk(newest) },
      lastRest, chemistry: chem, nowS: H, battery, cal, stopS: stopForReading(stop, newest.epoch_s),
      earliestStopS: earliestStopForReading(stop, newest.epoch_s), quietSinceS: quietSinceForReading(stop, newest.epoch_s), board: null,
    });
    const kind = fig.kind === 'measured' ? `count-${fig.source ?? 'phone'}` : fig.kind;
    // B4.8 review round 4: the charge alert as B4.4 merged it, from the inputs store.ts's alert pass builds
    // (chargeAlertInputs with the home card's arguments; today's seed from the newest completed 4 h direct rest).
    const ai = chargeAlertInputs({
      socState: state, lastSample: { epoch_s: newest.epoch_s, volts: newest.volts, amps: Number.isFinite(newest.amps) ? newest.amps : null, temp_c: newest.temp_c },
      tempValid: liveTempOk(newest),
      lastRest: settled ? {
        epochS: settled.atS, volts: settled.volts, tempC: lastRest!.tempC, restedS: lastRest!.restedS, drivenSince: lastRest!.drivenSince,
        ...(sinceEarliest != null ? { sinceEarliestStopS: sinceEarliest } : {}),
      } : null,
      chargeInputs: { stop, board: null, cal }, battery, deviceId: boardId,
    }, H);
    const legacySeed = legacySeedState(legacySeedBest([...past].reverse()), chem, H);
    const lvl = socLevel({
      vehicleName: 'synth', telemetry: null, socState: state, soh: null, recentCranks: [], installedAt: null, lastSeenAt: H, now: H,
      charge: ai.charge, chargeCeiling: ai.chargeCeiling, legacySeed,
    });
    lastAlertIn = { state, ...ai, legacySeed };
    const hStop = hoursSinceStop(sc, newest.trueS);
    const c = live.count;
    // ⚠️ 'last-rest' says what the battery read at its last settled rest ("last rest, N ago"), not what it holds
    // now: it is scored against the truth at that reading. Its distance from the truth now is reported apart
    // (ChargePoint.truthNow).
    const restRow = fig.kind === 'last-rest' && settled ? rowAt(settled.atS) : null;
    const truthNow = truth;
    if (restRow && Number.isFinite(truthSoc[restRow.k])) truth = truthSoc[restRow.k] * 100;
    // tC: the temperature the voltage or last-rest tier was given (the reading's, or the settled rest's), on which
    // chargeFigure checks C11's OCV temperature box (socCharge domainFor).
    const tC = fig.kind === 'voltage' ? newest.temp_c : fig.kind === 'last-rest' ? lastRest?.tempC ?? null : null;
    const anchorS = fig.kind === 'measured' && c?.anchored && finite(c.anchorEpochS) ? c.anchorEpochS : null;
    // A count anchored at the newest row (re-anchored this moment) has an empty window: nothing in it is outside.
    const offOutFrac = anchorS == null ? null : newest.epoch_s > anchorS ? (outAt(newest.epoch_s) - outAt(anchorS)) / (newest.epoch_s - anchorS) : 0;
    const f = figureOf(fig.q.tier === 'withheld' ? 'charge:withheld' : `charge:${kind}`, fig.q, truth, stratum, {
      ...tags, kind, hStop: Math.round(hStop), atH: Math.round((H - fx.header.period.from_s) / 3600), ...(finite(tC) ? { tC } : {}),
      ...(offOutFrac != null ? { offOutFrac } : {}),
    });
    figures.push(f);
    charge.push({
      t: H, kind, tier: f.tier, value: f.value, truth, truthNow, hSinceStop: hStop,
      sinceAnchorS: fig.kind === 'measured' && c?.anchored && finite(c.anchorEpochS) ? H - c.anchorEpochS : null,
      refusedS: c?.anchored ? c.refusedS : null, offOutFrac,
      offsetPts: fig.kind === 'measured' && c?.anchored && finite(c.anchorEpochS) && counterCapacityAh
        ? ((offAt(newest.epoch_s) - offAt(c.anchorEpochS)) / counterCapacityAh) * 100 : null,
      caps: f.caps, socAlert: lvl.level, socAlertBy: lvl.by,
    });
    lap('charge-eval');
  }

  lap('charge');
  /* ---- health: the battery's cranks marked as fleetHealth marks them, computeSoh at the end ---- */
  const end = fx.header.period.to_s;
  const tl = firmwareTimeline(fx.header.device, fx.header.firmware_timeline.flatMap((s) => [
    { read_at: s.from_s ?? fx.header.period.from_s, firmware: s.version }, { read_at: s.to_s ?? end, firmware: s.version },
  ]));
  const restRows = rows.map((r) => ({ epoch_s: r.epoch_s, volts: r.volts, amps: Number.isFinite(r.amps) ? r.amps : null }));
  const all = fx.cranks.map((c) => ({ seq: c.seq, epochS: c.epochS ?? c.ctx.epochTrueS }));
  const timeFaults = timeFaultsOf(anns, fx.header.device);
  const marked: GradedCrank[] = fx.cranks.map((c) => {
    const { ctx, row: _row, batteryId: _b, ...ev } = c;
    const e: CrankEvent = { ...ev, epochS: ev.epochS ?? ctx.epochTrueS };
    return {
      ...e, restClass: restedStart(e, restRows, { cranks: all, timeFaults }), captureRev: captureRevFor(e, tl).rev,
      dqKinds: dqKindsAt(anns, fx.header.device, e.epochS!), tempFrozen: crankTempFrozen(tRows, runs, anns, e) || undefined,
    };
  }).reverse();
  const soh = computeSoh({
    cranks: headlineWindow(marked, end), legacyCranks: marked.slice(0, HEADLINE_CRANK_WINDOW), ratedCca: battery.rated_cca,
    chemistry: chem, ratedAh: battery.rated_ah, deviceId: boardId, now: end,
    // As fleetHealth.ts passes it (B4.4): the alert-only rating for an unrated battery; no displayed figure uses it.
    legacyAssumedRatedCca: LEGACY_ASSUMED_RATED_CCA,
  });
  const truthSoh = linearTruth(sc.truth.sohTrueEnd) * 100;
  figures.push(figureOf('health', soh.q, truthSoh, stratum, { ...tags, band: soh.band }));

  lap('health');
  /* ---- crank resistance (report only: the app publishes no band on one crank) ---- */
  const crankR: ChainOut['crankR'] = [];
  sc.fixture.cranks.forEach((c, k) => {
    const t = sc.truth.cranks[k];
    const i = c.iAtVmin;
    if (t.clipped || i == null || !(i < -50) || c.tempC == null) return;
    const rApp = (c.vRest - c.vMin) / Math.abs(i);
    const r25App = rApp / curveFactor('cdr', c.tempC);
    crankR.push({ seq: c.seq, relErrPct: (r25App / t.r25TrueOhm - 1) * 100, tBoardC: c.tempC, rested: t.hSinceEngine >= 8 });
  });

  /* ---- C16: no restart classed rested ---- */
  let restartsClassedRested = 0;
  for (const m of marked) {
    const k = sc.fixture.cranks.findIndex((c) => c.seq === m.seq);
    if (k >= 0 && sc.truth.cranks[k].hSinceEngine < 8 && m.restClass === 'rested') restartsClassedRested++;
  }

  /* ---- wear trend and its EOL row (a 21-day history must refuse) ---- */
  const wear = wearTrend(marked, { ratedCca: battery.rated_cca, chemistry: chem, nowS: end, tzOffsetS: -5 * 3600 });
  const eol = eolMethods({ wear })[0];
  const eolTier = eol.qualified?.tier ?? null;

  lap('wear');
  /* ---- parasitic: each park's quiescent mean as the board's accumulator would hold it ---- */
  const parkAlerts: ParkAlert[] = [];
  for (const r of rests) {
    if (!r.engineOff || !r.endedByEngine || r.rows.length < 10) continue;
    const pr = r.rows;
    let as = 0;
    let s = 0;
    let trueAs = 0;
    for (let j = 1; j < pr.length; j++) {
      const a = pr[j - 1];
      const dt = pr[j].epoch_s - a.epoch_s;
      if (!(dt > 0) || dt > LOG_GAP_S || !Number.isFinite(a.amps) || Math.abs(a.amps) >= 0.5) continue;
      const kr = rowAt(a.epoch_s);
      if (!kr) continue;
      as += a.amps * dt;
      trueAs += sc.truth.samples.ampsTrueA[kr.k] * dt;
      s += dt;
    }
    if (s < 3 * 3600) continue;
    const cal = chargeCalFromSnapshots(fx.calibration.filter((c) => c.read_at <= pr[pr.length - 1].epoch_s), boardId);
    const pd = parkedDraw({
      parkRestAs: as, parkRestSeconds: s, parkRestIsNet: true, cal, park: { fromS: pr[0].epoch_s, toS: pr[pr.length - 1].epoch_s },
      parkTempRows: pr, annotations: anns, ratedAh: battery.rated_ah,
    });
    const truthDraw = -trueAs / s;
    const ok = pd.drawA != null && pd.bandA != null;
    parkAlerts.push({
      atH: Math.round((pr[pr.length - 1].epoch_s - fx.header.period.from_s) / 3600), kind: pd.kind,
      severity: parasiticAlertSeverity({ point: null, parked: pd }), truthDrawA: truthDraw,
      truthSeverity: truthDraw > PARASITIC_ELEVATED_A ? 'critical' : truthDraw > PARASITIC_CONCERN_A ? 'warn' : null,
    });
    figures.push({
      quantity: 'parasitic', stratum, tier: ok ? parasiticTier(pd.kind) : 'withheld', value: ok ? pd.drawA : null,
      lo: ok ? pd.drawA! - pd.bandA! : null, hi: ok ? pd.drawA! + pd.bandA! : null, truth: truthDraw, caps: pd.caps,
      tags: { ...tags, kind: pd.kind, atH: Math.round((pr[pr.length - 1].epoch_s - fx.header.period.from_s) / 3600) },
    });
  }

  lap('parasitic');
  /* ---- alerts as merged at the end of the period (report): health, plus B4.4's charge rules on the newest
     evaluation's inputs. The parked-draw rule is scored per park (parkAlerts): at the period's end no park is
     open in the app's sense (a fresh open-park read), so none is passed here. ---- */
  const alerts = evaluateAlerts({
    vehicleName: 'synth', telemetry: null, socState: lastAlertIn?.state ?? null, soh, recentCranks: [], installedAt: null, lastSeenAt: end, now: end,
    charge: lastAlertIn?.charge ?? null, chargeCeiling: lastAlertIn?.chargeCeiling ?? null, legacySeed: lastAlertIn?.legacySeed ?? null,
  }).map((a) => a.kind);

  lap('alerts');
  const unrecorded: Record<string, number> = {};
  for (const u of sc.truth.unrecordedCranks) unrecorded[u.reason] = (unrecorded[u.reason] ?? 0) + 1;
  return {
    figures, charge, soh, marked, wear, eolTier, rests: restOut, crankR, alerts, parkAlerts, restartsClassedRested, unrecorded,
    hoodCouplingCap: sc.truth.thermal.hoodCouplingCap, hoodCoupling: sc.truth.thermal.hoodCoupling,
    frozen: detected.map((d) => ({ fromS: d.run.fromS, toS: d.run.toS, detectedS: d.atS })),
    sohTrueBand: sohBand(linearTruth(sc.truth.sohTrueEnd)), boardClockRows: rows.filter((r) => r.epoch_s !== r.trueS).length, rows: rows.length,
  };
}

/* ------------------------------------------------------------------ unit layer: the resting-voltage figure */

export interface OcvUnitCase {
  id: number; stratum: Stratum; chem: Chemistry; cca: number; ah: number; soc: number; ambC: number; hours: number;
  fitIdx: number; tauScale: number; kMv: number; battWarmC: number; battTauH: number; driveMin: number; fit: '733a' | 'falcon';
  ratedBox?: boolean;
}

/** Plan B4.8 item 2 for the OCV layer: n LHS cases (C13 out-of-box: K 4.3-6, relaxation tau x 2). */
export function ocvUnitCases(n: number, seed: number): OcvUnitCase[] {
  const U = lhs(n, 12, seed);
  const rng = makeRng(seed + 7);
  return U.map((u, i): OcvUnitCase => {
    const out = (i + 1) % OUT_OF_BOX_EVERY === 0;
    // The in-box-rating stratum, and (round 3) the out-of-box sub-stratum at the validated rating.
    const rb = ratedBoxCase(i) || ratedOutCase(i);
    const chem = rb ? RATED_BOX.chem : pickU(u[0], SPACE.chems);
    return {
      id: i + 1, stratum: out ? 'out-of-box' : 'in-box', chem, cca: rb ? RATED_BOX.cca : Math.round(lerp(u[1], SPACE.cca)),
      ah: rb ? RATED_BOX.ah : Math.round(lerp(u[2], SPACE.ah)),
      soc: lerp(u[3], [0.35, 1.0]), ambC: lerp(u[4], [-20, 45]),
      // Hours since the stop, log-uniform over 1.1-36 h (the figure is withheld before 65 min anyway).
      hours: Math.exp(lerp(u[5], [Math.log(1.1), Math.log(36)])),
      fitIdx: Math.min(RELAX_733A.length - 1, Math.floor(u[6] * RELAX_733A.length)),
      tauScale: chemistryTauScale(chem, rng) * (out ? 2 : 1),
      kMv: out ? lerp(u[7], [K_BOX_MV.outLo, K_BOX_MV.outHi]) : lerp(u[7], SPACE.kMv),
      battWarmC: lerp(u[8], [0, 10]), battTauH: lerp(u[9], [2, 8]), driveMin: lerp(u[10], [10, 40]),
      fit: rb ? RATED_BOX.fit : u[11] < 0.5 ? '733a' : 'falcon', ratedBox: rb,
    };
  });
}

/**
 * One resting-voltage figure (restingVoltsQualified: the voltage tier and the last rest use it), against the
 * true SoC. The terminal voltage is the generator's: OCV_eq(SoC, T_batt) with the battery's K, plus a real
 * 733a relaxation shape scaled by chemistry (and x 2 out of box), logged to 1 mV. The board temperature is
 * the generator's heat soak (thermal.ts HEAT_SOAK: +16.4 °C peaking at 18 min, decay 215 min) over ambient;
 * the battery is ambient plus a drive warm-up decaying with its own lag. SoC is held over the rest.
 */
export function runOcvUnit(c: OcvUnitCase, deps: { restingVoltsQualified?: typeof restingVoltsQualified } = {}): Figure {
  const b: SynthBattery = makeBattery({ cca: Math.max(c.cca, 3 * c.ah), ah: c.ah, chem: c.chem, seed: c.id, kTrue: c.kMv, stratum: c.stratum, derateTrue: c.stratum === 'out-of-box' ? 0.30 : 0.42 });
  const fit = RELAX_733A[c.fitIdx];
  const relax: RelaxParams = {
    sourceRestId: fit.restId, a1V: fit.a1V, tau1S: fit.tau1S, a2V: fit.a2V, tau2S: fit.tau2S, tauScale: c.tauScale,
    ampScale: Math.min(1, c.driveMin / 15), chargeScale: 1,
  };
  const tS = c.hours * 3600;
  const tBatt = c.ambC + c.battWarmC * Math.exp(-c.hours / c.battTauH);
  const soakMin = Math.max(0, tS / 60 - HEAT_SOAK.peakMinMedian);
  const tBoard = round16(c.ambC + HEAT_SOAK.riseMedianC * Math.exp(-soakMin / HEAT_SOAK.decayMinMedian));
  const v = Math.round((ocvEqV(b, c.soc, tBatt) + relaxV(relax, tS)) * 1000) / 1000;
  const q = (deps.restingVoltsQualified ?? restingVoltsQualified)({
    volts: v, tempC: tBoard, tempValid: true, restedS: tS, chem: c.chem, voltsCalibrated: false,
    domain: { tempC: tBoard, cca: b.ratings.cca, ah: c.ah, chem: c.chem, device: BOARD_OF_FIT[c.fit] },
  });
  return figureOf('ocv-unit', q, c.soc * 100, c.stratum, {
    id: c.id, chem: c.chem, hours: Math.round(c.hours), tBoard, cca: b.ratings.cca, ah: c.ah, board: BOARD_OF_FIT[c.fit], ratedBox: c.ratedBox === true,
  });
}

/* ------------------------------------------------------------------ unit layer: health from cranks */

export interface SohUnitCase {
  id: number; stratum: Stratum; cca: number; ah: number; chem: Chemistry; minC: number; sohTrue: number; derateTrue: number;
  curve: CurveVariant; soakedStep: number; displacementL: number; boardGapC: number; rated: boolean; fit: '733a' | 'falcon'; seed: number;
  ratedBox?: boolean;
}

/**
 * The rested-start step ranges of the D1 split (B2.3 noise.ts CRANK_NOISE.soakedStep; B4.8 review round 1):
 * 'within-rev' is what 733a shows inside one capture revision (+0.78 % rev 3, +1.53 % rev 2: 0.8-1.5 %);
 * 'mixed' spans that to the plan's +4.8 %, which is the raw step POOLED across the 0.29 capture change (not
 * measured within one revision). The unit cases are all one revision (captureRev 3).
 */
export const SOAKED_STEP_RANGES = Object.freeze({ 'within-rev': [0.008, 0.015] as const, mixed: [0.008, 0.048] as const });
export type SoakedStepRange = keyof typeof SOAKED_STEP_RANGES;

/**
 * Plan B4.8 item 2 for the health layer: n LHS cases; one in 12 unrated (the D16 refusal; the 600 CCA mutation's
 * prey): the ids (i + 1) with (i + 1) % UNRATED_EVERY === UNRATED_AT, which never coincide with an out-of-box
 * ((i + 1) % 6 === 0) or in-box-rating ((i + 1) % 6 === 3) case (B4.8 review round 2: they used to be all
 * out-of-box, so the refusal and the mutation exercised only that stratum and took 42 of its cases).
 */
export const UNRATED_EVERY = 12;
export const UNRATED_AT = 1;
export function sohUnitCases(n: number, seed: number, o: { step?: SoakedStepRange } = {}): SohUnitCase[] {
  const U = lhs(n, 11, seed);
  const stepRange = SOAKED_STEP_RANGES[o.step ?? 'mixed'];
  return U.map((u, i): SohUnitCase => {
    const out = (i + 1) % OUT_OF_BOX_EVERY === 0;
    // The in-box-rating stratum, and (round 3) the out-of-box sub-stratum at the validated rating.
    const rb = ratedBoxCase(i) || ratedOutCase(i);
    return {
      id: i + 1, stratum: out ? 'out-of-box' : 'in-box', cca: rb ? RATED_BOX.cca : Math.round(lerp(u[0], SPACE.cca)),
      ah: rb ? RATED_BOX.ah : Math.round(lerp(u[1], SPACE.ah)),
      chem: rb ? RATED_BOX.chem : pickU(u[2], SPACE.chems), minC: lerp(u[3], SPACE.minC), sohTrue: lerp(u[4], SPACE.soh),
      derateTrue: out ? (u[5] < 0.5 ? 0.30 : 0.55) : lerp(u[5], SPACE.derate), curve: pickU(u[6], SPACE.curves),
      soakedStep: lerp(u[7], stepRange), displacementL: lerp(u[8], [1.6, 3.5]),
      // Board minus battery at a rested start: 0-3 °C in box (data review: +2.6 °C median model gap), 0-8 out.
      boardGapC: lerp(u[9], out ? [0, 8] : [0, 3]), rated: (i + 1) % UNRATED_EVERY !== UNRATED_AT, fit: rb ? RATED_BOX.fit : u[10] < 0.5 ? '733a' : 'falcon',
      seed: seed * 1000 + i + 1, ratedBox: rb,
    };
  });
}

export interface SohUnitOut {
  figure: Figure;
  /**
   * The same figure with its band combined by RSS across groups (qualifier.combine(terms, false)), as it was before
   * D1 put health_pct on the linear fallback; same value, clamped to 0-100 as qualify clamps. For the D1 split.
   */
  rssFigure: Figure;
  soh: SohResult; skipped: string | null; unrecorded: number; clipped: number; coldHeadline: boolean;
}

/**
 * Twelve rested morning starts over twelve days, built with the generator's battery physics (rTrueOhm with the
 * true derate, curve variant and R(SoC); CRANK_NOISE repeatability and condition; the soaked step), the
 * starter as a load (vehicle.ts) and the board's records (clipped at the ADC full scale; refused under the 4.0 V
 * gate). Graded by computeSoh as fleetHealth hands them over. Truth: linearTruth(sohTrue) (E8).
 */
export function runSohUnit(c: SohUnitCase, deps: { computeSoh?: typeof computeSoh } = {}): SohUnitOut {
  const truth = linearTruth(c.sohTrue) * 100;
  const skip = (why: string): SohUnitOut => {
    const f = figureOf('health-unit', null, truth, c.stratum);
    return { figure: f, rssFigure: f, soh: null as unknown as SohResult, skipped: why, unrecorded: 0, clipped: 0, coldHeadline: false };
  };
  if (c.cca / c.ah < 3 || c.cca / c.ah > 28) return skip('CCA/Ah outside 3-28');
  const b = makeBattery({ cca: c.cca, ah: c.ah, chem: c.chem, seed: c.seed, stratum: c.stratum, sohTrue: c.sohTrue, derateTrue: c.derateTrue, curveVariant: c.curve, kTrue: c.stratum === 'out-of-box' ? 5 : 1.3 });
  const rng: Rng = makeRng(c.seed);
  const profile = { ...VEHICLE_PROFILES.camry, displacementL: c.displacementL };
  const cranks: GradedCrank[] = [];
  let unrecorded = 0;
  let clipped = 0;
  const T0 = PERTURB_START_S;
  for (let d = 0; d < 12; d++) {
    const tBatt = c.minC + rng.uniform(0, 4);
    const tBoard = round16(tBatt + c.boardGapC + rng.uniform(0, 1));
    const soc = rng.uniform(0.85, 0.98);
    const vRest = Math.round((ocvEqV(b, soc, tBatt) + rng.uniform(0.01, 0.06)) * 1e6) / 1e6;
    const rMeas = rTrueOhm(b, tBatt, soc) * (1 + rng.normal(0, CRANK_NOISE.repeatabilitySd)) * (1 + rng.normal(0, CRANK_NOISE.conditionSd)) * (1 + c.soakedStep);
    const { rLoadOhm } = starterLoad(profile, rng);
    const iA = starterCurrentA(rLoadOhm, vRest, rMeas);
    const isClipped = iA >= ADC_CLIP_A;
    const iLogged = isClipped ? STARTER_CLIP_A : Math.round(iA * 10) / 10;
    const vMin = Math.round((vRest - (isClipped ? iA : iLogged) * rMeas) * 1e6) / 1e6;
    if (vMin < CRANK_VMIN_GATE_V) { unrecorded++; continue; }
    if (isClipped) clipped++;
    cranks.push({
      seq: d + 1, uptimeMs: 0, epochS: T0 + d * 86400 + 12 * 3600, vRest, vMin, iPeak: -iLogged, iAtVmin: -iLogged, durationMs: 1000,
      rInt: (vRest - vMin) / iLogged, ccaEst: 0, tempC: tBoard, sampleCount: 4000,
      flags: CFlag.TEMP_VALID | (isClipped ? CFlag.CURRENT_CLIPPED : 0), bucketMs: 0.256, prePoints: 976, vMax: null, iMax: null,
      tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null, restClass: 'rested', captureRev: 3,
    } as GradedCrank);
  }
  const soh = (deps.computeSoh ?? computeSoh)({
    cranks: [...cranks].reverse(), ratedCca: c.rated ? c.cca : null, chemistry: c.chem, ratedAh: c.ah, deviceId: BOARD_OF_FIT[c.fit],
    now: T0 + 12 * 86400,
  });
  const headline = soh.subsets?.rested?.seqs ?? [];
  const coldHeadline = cranks.some((k) => headline.includes(k.seq) && (k.tempC ?? 99) < 21);
  const tags = { id: c.id, cca: c.cca, ah: c.ah, chem: c.chem, rated: c.rated, cold: coldHeadline, board: BOARD_OF_FIT[c.fit], ratedBox: c.ratedBox === true };
  const figure = figureOf('health-unit', soh.q, truth, c.stratum, tags);
  let rssFigure = figure;
  if (answered(figure) && soh.q) {
    const u = combine(soh.q.terms, false);
    const clamp = (x: number) => Math.min(100, Math.max(0, x));
    rssFigure = { ...figure, lo: clamp(figure.value! - u.lo), hi: clamp(figure.value! + u.hi) };
  }
  return { figure, rssFigure, soh, skipped: null, unrecorded, clipped, coldHeadline };
}

/**
 * The truth on the published scale. The generator's sohTrue is the RATIO R_new_true / R25 it builds the battery
 * from (battery.ts, unchanged so the batteries are the same physical batteries); since firmware 0.40.0
 * (OPEN_WORK.md E8) health is linear, 2 - R25 / R_new, so the truth is 2 - 1 / sohTrue, clamped 0..1.
 */
export function linearTruth(sohTrueRatio: number): number {
  return Math.max(0, Math.min(1, 2 - 1 / sohTrueRatio));
}

/* ------------------------------------------------------------------ synthetic end of life (PRE-9) */

export interface EolCase { days: number; perDay: number; slopePerYr: number; daySd: number; seed: number; cca: number; derateTrue: number; h0: number }

/**
 * Rested starts for the wear trend: R25 grows as exp(s t) from R_new_true / h0, a shared per-day term (the
 * day-mean scatter) and per-crank repeatability, board 30-45 °C (inside the CDR's checked range), one capture
 * revision. Returned newest first, with the truth's months to the condemn line at the last day.
 */
export function eolCranks(c: EolCase): { cranks: GradedCrank[]; truthMonths: number; rNow: number } {
  const rng = makeRng(c.seed);
  const rNew = (R_NEW_VOLTS * c.derateTrue) / c.cca;
  const r0 = rNew / c.h0;
  // The per-day term that, with 1.22 % repeatability averaged over perDay starts, gives day means scattered by daySd.
  const dayTerm = Math.sqrt(Math.max(0, c.daySd ** 2 - CRANK_NOISE.repeatabilitySd ** 2 / c.perDay));
  const out: GradedCrank[] = [];
  let seq = 0;
  for (let d = 0; d < c.days; d++) {
    const day = rng.normal(0, dayTerm);
    for (let k = 0; k < c.perDay; k++) {
      const T = 30 + rng.uniform(0, 15);
      const r = r0 * Math.exp(c.slopePerYr * (d / 365)) * curveFactor('cdr', T) * (1 + day) * (1 + rng.normal(0, CRANK_NOISE.repeatabilitySd));
      const iAt = -600;
      out.push({
        seq: ++seq, uptimeMs: 0, epochS: PERTURB_START_S + d * 86400 + 7 * 3600 + k * 3 * 3600, vRest: 12.65, vMin: 12.65 + iAt * r,
        iPeak: iAt, iAtVmin: iAt, durationMs: 900, rInt: r, ccaEst: 0, tempC: round16(T), sampleCount: 4000, flags: CFlag.TEMP_VALID,
        bucketMs: 0.256, prePoints: 250, vMax: null, iMax: null, tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null,
        restClass: 'rested', captureRev: 3,
      } as GradedCrank);
    }
  }
  const rNow = r0 * Math.exp(c.slopePerYr * ((c.days - 1) / 365));
  const rCond = rNew / 0.65;
  return { cranks: out.reverse(), truthMonths: Math.max(0, (12 * Math.log(rCond / rNow)) / c.slopePerYr), rNow };
}

/* ------------------------------------------------------------------ helpers for the fault and invariance checks */

/** A copy of a scenario with the kept rows in [fromS, toS) removed from the log and the truth alike (a log hole). */
export function withHole(sc: Scenario, fromS: number, toS: number): Scenario {
  const keep = sc.fixture.samples.map((s) => s.epoch_s < fromS || s.epoch_s >= toS);
  const pick = <T>(xs: readonly T[]) => xs.filter((_, k) => keep[k]);
  const t = sc.truth.samples;
  return {
    fixture: { ...sc.fixture, samples: pick(sc.fixture.samples) },
    truth: {
      ...sc.truth,
      samples: {
        generated: pick(t.generated), soc: pick(t.soc), ocvEqV: pick(t.ocvEqV), vTrueV: pick(t.vTrueV), ampsTrueA: pick(t.ampsTrueA),
        offsetA: pick(t.offsetA), tBattC: pick(t.tBattC), tBoardC: pick(t.tBoardC), ambientC: pick(t.ambientC),
      },
    },
  };
}

/** The true capacity factor the generator applies (for the report: the cold-capacity share of a counter error). */
export { trueCapacityFactor, ocvFromSoc };

/* ------------------------------------------------------------------ what the test reaches through this module */

/**
 * The app entry points __tests__/backtest/perturbation.test.ts calls directly. They are reached through this
 * module, never imported there, because every file under __tests__/backtest must load on main 5fb267f
 * (amendment C21, baselineImports.test.ts), which has none of them.
 */
export { APP } from './perturbApp';
/** The generator pieces the test drives directly (the same lazy-load reason as APP). */
export { makeBattery, makeScenario, asFixture, makeRng };
export { makeTwin733a, DEFAULT_START_S, refusalIsEngineEvidence, FirmwareEngineClock, rest8hFirmware, ENGINE_EVIDENCE_A, ENGINE_KEY_ON_S } from './scenario';
export { OCTOBER_NORTH_TEXAS } from './thermal';
export { VEHICLE_PROFILES, CRANK_MAX_REST_V } from './vehicle';
export { RELAX_FULL_OVERVOLT_V, chargeAmpScale } from './relax';
export type { Scenario, ScenarioOpts } from './scenario';
export type { FaultSpec } from './faults';
