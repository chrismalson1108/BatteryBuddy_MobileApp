/**
 * Ambient, board (engine-bay air) and battery temperatures for the synthetic generator (plan B2.3, PRE-10).
 *
 * ⚠️ SYNTHETIC, MODEL-CONDITIONAL. Sources, each labelled:
 * - EMPIRICAL (733a, data review 5 [temperature-7]): after engine-off the board rises a median 16.4 °C,
 *   peaking 18 min later, then decays with τ ≈ 215 min (IQR 170-275). On the current fixture the same
 *   metric gives 15.1 °C at 19 min over 24 rests (synthTwin.test.ts pins it); the plan's 16.4 is kept as the
 *   generator's median and the twin is accepted against the fixture's own value.
 * - PLAN B2.3: battery temperature is a first-order lag with τ ∈ [2, 8] h (the data review bounds the lag only
 *   to 2-8 h) of AMBIENT. ⚠️ BUILD EXTENSION: of ambient + c × (board − ambient), with c the battery's
 *   coupling to engine-bay air, a hidden truth. c = 0 is the plan's literal model. Pure ambient contradicts
 *   the only quantitative statement about 733a's battery temperature - the data review's board-minus-battery
 *   gap at cranks, median +2.6 °C (range −8.1 to +24.4, [temperature-4]) - because a battery that never sees
 *   the bay's heat sits 15-25 °C under the board at every warm restart, so board-normalised R would carry a
 *   large artificial warm/soaked split (noise.ts: the soaked step itself is the plan's raw-R number, and within
 *   one capture revision 733a's CDR-normalised soaked/warm contrast is only +0.8 to +1.5 %). c = 1 would be
 *   the lagged-board model the B3.5 estimator uses, which would make any synthetic test of it circular (plan 14.1 C13), so c is
 *   drawn from [0, 0.8] unless a scenario sets it. The 733a twin uses c = 0, the plan's literal model; on
 *   the pooled twin c only moves the crank CV between 2.4 and 2.8 % and raises the overnight slide by up to
 *   ~10 % (a warmer battery at the stop cools further), so the twin keeps the plan's choice.
 * - ASSUMPTIONS: the daily ambient shape (a sinusoid, minimum 05:00 and maximum 17:00 local); the day-to-day
 *   AR(1) level; the board-over-ambient rise while driving (+16 °C ± 3, τ 15 min) and the spread of the
 *   per-rest soak rise (± 3 °C) - chosen together so the board at the stop sits in 733a's observed 38-54 °C
 *   evening stop temperatures over a high-20s °C evening, and an afternoon stop's soak peak rarely passes
 *   733a's highest PARKED (V < 13.2 V) board temperature in 21 days, 69.75 °C (70.44 °C overall, logged
 *   while driving on 2026-10-10 00:40Z); the soak's scaling with drive length.
 * - PLAN B2.3 REFUSAL: no temperature outside −30..70 °C. The climate's minimum and maximum, every ambient
 *   value and every battery temperature outside that range throws, rather than being clipped into it.
 *   ⚠️ THE REFUSAL COMES BEFORE GENERATING, NEVER MID-RUN: makeScenario first runs thermalPreflight (below),
 *   an upper bound on every ambient, board and battery value the run can log, and refuses the scenario up
 *   front if the bound crosses a limit. The per-step checks in advance() stay as the last line and should
 *   never fire. In a hot climate the DEFAULT hood coupling is drawn under the bound's cap - U[0, min(0.8,
 *   cap)] from the same single draw - so the battery stays at or under 70 °C instead of the run being
 *   refused; an EXPLICIT coupling above the cap is refused up front. This shifts the hot stratum's coupling
 *   distribution downwards (truth.thermal.hoodCouplingCap records the cap), which B4.8 should report. A board
 *   refusal (bound over 95 °C) still depends on the drawn weather and soaks: B4.8 should count such
 *   refusals per grid point rather than resample silently.
 *   ⚠️ BUILD DEVIATION for the BOARD (engine-bay air) temperature: it is refused outside −30..95 °C, not
 *   70. The plan's own grid has a 30 °C daily minimum with an 8-15 °C amplitude; with 733a's measured
 *   heat soak (+16.4 °C over a stop temperature already ~20 °C above ambient) that is a board at ~80 °C,
 *   so a 70 °C board limit would refuse the plan's own grid point. 733a's board itself reached 69.75 °C
 *   parked and 70.44 °C while driving in October. The battery, whose temperature every model uses, keeps the 70 °C limit.
 */
import type { Rng } from './noise';

export const TEMP_LIMITS_C = Object.freeze({ lo: -30, hi: 70 });
/** ASSUMPTION: day-to-day persistence of the weather level. */
export const DAY_LEVEL_PHI = 0.7;
/** Board (engine-bay air) limit: see the header's deviation note. */
export const BOARD_TEMP_LIMITS_C = Object.freeze({ lo: -30, hi: 95 });

export interface Climate {
  label: string;
  /** Daily minimum ambient, °C (plan B2.3's grid uses −20, −10, 0, 10, 20, 30). */
  minC: number;
  /** Daily maximum minus minimum, °C (plan: 8-15). */
  ampC: number;
  /** Local time = UTC + tzOffsetH. */
  tzOffsetH: number;
  /** Innovation of the day-to-day level (AR(1), φ = DAY_LEVEL_PHI; stationary sd 1.4 × this), °C. 0 = none. */
  dailyJitterC: number;
  /** An optional cold front: the level drops by dropC from this day on, smoothed over 6 h. */
  front?: { day: number; dropC: number } | null;
}

/**
 * The 733a twin's climate. ASSUMPTION, chosen so the twin's overnight board minimum lands in 733a's observed
 * 19-34 °C (rests.json temperature.min_c) with a mid-October front (data review 4.4: the 10-16 cold front
 * took soaked-start board minima from 26-30 °C to about 20 °C). It is not a weather record.
 */
export const OCTOBER_NORTH_TEXAS: Climate = Object.freeze({
  label: 'October north Texas (733a twin)', minC: 22, ampC: 8, tzOffsetH: -5, dailyJitterC: 1.5,
  front: { day: 17, dropC: 4 },
});

export function checkTemp(name: string, c: number, lim: { lo: number; hi: number } = TEMP_LIMITS_C): number {
  if (!Number.isFinite(c) || c < lim.lo || c > lim.hi) {
    throw new RangeError(`${name} ${Number.isFinite(c) ? c.toFixed(2) : c} °C outside ${lim.lo}..${lim.hi} °C: refused (plan B2.3)`);
  }
  return c;
}

export function validateClimate(c: Climate): void {
  checkTemp('climate minimum', c.minC);
  if (!(c.ampC >= 0 && c.ampC <= 40)) throw new RangeError(`climate amplitude ${c.ampC} outside 0..40 °C`);
  checkTemp('climate maximum', c.minC + c.ampC);
  if (!(c.dailyJitterC >= 0 && c.dailyJitterC <= 5)) throw new RangeError(`dailyJitterC ${c.dailyJitterC} outside 0..5`);
  if (!(c.tzOffsetH >= -12 && c.tzOffsetH <= 14)) throw new RangeError(`tzOffsetH ${c.tzOffsetH} outside -12..14`);
}

/** Board heat soak (EMPIRICAL medians above; per-rest spread is an ASSUMPTION). */
export const HEAT_SOAK = Object.freeze({
  riseMedianC: 16.4, riseSdC: 3, peakMinMedian: 18, peakMinSpread: 3,
  decayMinMedian: 215, decayMinSd: (275 - 170) / 1.349, decayMinClip: [120, 400] as const,
  /** ASSUMPTION: a drive shorter than this soaks proportionally less. */
  fullDriveS: 20 * 60,
});
/** ASSUMPTION (header): board over ambient while driving. */
export const DRIVE_BOARD_RISE = Object.freeze({ medianC: 16, sdC: 3, tauS: 15 * 60 });
/** PLAN B2.3: battery lag of ambient. */
export const BATTERY_TAU_BOX_S = Object.freeze({ lo: 2 * 3600, hi: 8 * 3600 });
/** BUILD EXTENSION (header): the battery's coupling to engine-bay air, drawn from this box by default. */
export const HOOD_COUPLING_BOX = Object.freeze({ lo: 0, hi: 0.8 });

export interface SoakParams { b0C: number; riseC: number; peakS: number; decayS: number }

/** HIDDEN thermal truth of a scenario. */
export interface ThermalTruth {
  batteryTauS: number; hoodCoupling: number; dayLevelsC: number[]; driveRiseC: number;
  /** The largest coupling the pre-flight bound allowed (thermalPreflight); the default draw is scaled under it. */
  hoodCouplingCap: number;
}

export interface ThermalOpts {
  batteryTauS?: number; soakScale?: number; hoodCoupling?: number;
  /**
   * Internal (thermalPreflight): the largest coupling the battery limit allows on this scenario. The DEFAULT
   * draw u ~ U[0, 0.8] becomes u × min(1, cap / 0.8), i.e. U[0, min(0.8, cap)]: the same draw, so no other
   * stream shifts. An explicit hoodCoupling above it is refused before generating.
   */
  hoodCouplingCap?: number;
  /** Internal: a dry run that computes bounds; its advance() does not check limits. */
  preflight?: boolean;
}

export class ThermalModel {
  readonly truth: ThermalTruth;
  /** Board temperature over ambient, °C. */
  private b = 0;
  private soak: SoakParams | null = null;
  private stopS = 0;
  private readonly soakScale: number;
  tBattC: number;

  private readonly unchecked: boolean;

  constructor(readonly climate: Climate, private readonly rng: Rng, readonly startEpochS: number, days: number,
    opts: ThermalOpts = {}) {
    validateClimate(climate);
    const batteryTauS = opts.batteryTauS ?? rng.uniform(BATTERY_TAU_BOX_S.lo, BATTERY_TAU_BOX_S.hi);
    if (!(batteryTauS >= 600 && batteryTauS <= 48 * 3600)) throw new RangeError(`batteryTauS ${batteryTauS} outside 600..172800`);
    const dayLevelsC: number[] = [0];
    // Mean-reverting (AR(1), φ = 0.7), so a month-long run does not wander off its climate.
    for (let d = 1; d <= days + 2; d++) dayLevelsC.push(DAY_LEVEL_PHI * dayLevelsC[d - 1] + rng.normal(0, climate.dailyJitterC));
    this.soakScale = opts.soakScale ?? 1;
    if (!(this.soakScale >= 0 && this.soakScale <= 2)) throw new RangeError(`soakScale ${this.soakScale} outside 0..2`);
    const cap = opts.hoodCouplingCap ?? HOOD_COUPLING_BOX.hi;
    if (!(cap >= 0)) throw new RangeError(`hoodCouplingCap ${cap} is negative`);
    // The box starts at 0, so u × min(1, cap / hi) is U[0, min(hi, cap)] from the SAME single draw.
    const hoodCoupling = opts.hoodCoupling ?? rng.uniform(HOOD_COUPLING_BOX.lo, HOOD_COUPLING_BOX.hi) * Math.min(1, cap / HOOD_COUPLING_BOX.hi);
    if (!(hoodCoupling >= 0 && hoodCoupling <= 1)) throw new RangeError(`hoodCoupling ${hoodCoupling} outside 0..1`);
    if (!opts.preflight && hoodCoupling > cap + 1e-12) {
      throw new RangeError(`hoodCoupling ${hoodCoupling} would take the battery above ${TEMP_LIMITS_C.hi} °C on this scenario (largest allowed ${cap.toFixed(3)}): refused before generating (plan B2.3)`);
    }
    this.unchecked = !!opts.preflight;
    this.truth = {
      batteryTauS, hoodCoupling, dayLevelsC, driveRiseC: Math.max(5, rng.normal(DRIVE_BOARD_RISE.medianC, DRIVE_BOARD_RISE.sdC)),
      hoodCouplingCap: cap,
    };
    this.tBattC = this.unchecked ? this.ambientC(startEpochS) : checkTemp('battery temperature', this.ambientC(startEpochS));
  }

  /** Ambient at an instant: the daily sinusoid, the AR(1) day level (interpolated) and any front. */
  ambientC(epochS: number): number {
    const c = this.climate;
    const localH = ((epochS / 3600 + c.tzOffsetH) % 24 + 24) % 24;
    const shape = (1 - Math.cos((2 * Math.PI * (localH - 5)) / 24)) / 2;   // 0 at 05:00, 1 at 17:00
    const dayF = (epochS - this.startEpochS) / 86400;
    const lvs = this.truth.dayLevelsC;
    const i = Math.max(0, Math.min(lvs.length - 2, Math.floor(dayF)));
    const lv = lvs[i] + (lvs[i + 1] - lvs[i]) * Math.max(0, Math.min(1, dayF - i));
    // A logistic step with a 1.5 h scale: about 6 h from 10 % to 90 % of the drop.
    const front = c.front ? -c.front.dropC / (1 + Math.exp(-((dayF - c.front.day) * 24) / 1.5)) : 0;
    return c.minC + c.ampC * shape + lv + front;
  }

  boardC(epochS: number): number {
    return this.ambientC(epochS) + this.b;
  }

  /** Board over ambient now, °C (always >= 0: the soak and the drive rise only add heat). */
  get excessC(): number {
    return this.b;
  }

  /** The engine stopped: the soak this rest will follow. */
  stop(epochS: number, driveS: number): SoakParams {
    const r = this.rng;
    const scale = this.soakScale * Math.max(0, Math.min(1, driveS / HEAT_SOAK.fullDriveS));
    const decayMin = Math.max(HEAT_SOAK.decayMinClip[0], Math.min(HEAT_SOAK.decayMinClip[1], r.normal(HEAT_SOAK.decayMinMedian, HEAT_SOAK.decayMinSd)));
    this.soak = {
      b0C: this.b,
      riseC: Math.max(0, r.normal(HEAT_SOAK.riseMedianC, HEAT_SOAK.riseSdC)) * scale,
      peakS: 60 * Math.max(5, HEAT_SOAK.peakMinMedian + r.uniform(-HEAT_SOAK.peakMinSpread, HEAT_SOAK.peakMinSpread)),
      decayS: 60 * decayMin,
    };
    this.stopS = epochS;
    return this.soak;
  }

  /** Advance to `epochS` (dtS after the last call). Parked: the soak shape; driving: towards the drive rise. */
  advance(epochS: number, dtS: number, mode: 'parked' | 'driving'): { ambientC: number; boardC: number; tBattC: number } {
    if (mode === 'driving') {
      this.b += (this.truth.driveRiseC - this.b) * (1 - Math.exp(-dtS / DRIVE_BOARD_RISE.tauS));
    } else if (this.soak) {
      const s = this.soak;
      const t = epochS - this.stopS;
      if (t <= s.peakS) {
        this.b = s.b0C + (s.riseC * (1 - Math.exp((-3 * t) / s.peakS))) / (1 - Math.exp(-3));
      } else {
        this.b = (s.b0C + s.riseC) * Math.exp(-(t - s.peakS) / s.decayS);
      }
    }
    const amb = this.ambientC(epochS);
    const target = amb + this.truth.hoodCoupling * this.b;
    if (dtS > 0) this.tBattC += (target - this.tBattC) * (1 - Math.exp(-dtS / this.truth.batteryTauS));
    if (this.unchecked) return { ambientC: amb, boardC: amb + this.b, tBattC: this.tBattC };
    // With thermalPreflight's bound passed these never fire; they stay as the last line of the refusal.
    return {
      ambientC: checkTemp('ambient temperature', amb),
      boardC: checkTemp('board temperature', amb + this.b, BOARD_TEMP_LIMITS_C),
      tBattC: checkTemp('battery temperature', this.tBattC),
    };
  }
}

/* ------------------------------------------------------------ pre-flight */

/** What thermalPreflight needs to know about a scenario's driving: the drives it will actually run. */
export interface ThermalPlan {
  /** First instant simulated (the generator's pre-roll start). */
  t0: number;
  endS: number;
  /** Drive length credited to the soak at t0 (the generator's first rest). */
  firstDriveS: number;
  drives: readonly { startS: number; endS: number }[];
}

export interface ThermalBounds {
  ambientMaxC: number; ambientMinC: number; boardMaxC: number;
  /** Largest hood coupling that keeps the battery bound at or under 70 °C (Infinity if no heat reaches it). */
  hoodCouplingCap: number;
  /** The battery's upper bound at a given coupling. */
  batteryMaxC: (c: number) => number;
}

/** Cell width of the pre-flight bound: no generator step is longer (LOG_CADENCE.slowS). */
export const PREFLIGHT_CELL_S = 60;

/**
 * An UPPER BOUND on every ambient, board and battery temperature a scenario will log, computed BEFORE any row
 * is generated, so a scenario that would cross a limit is refused up front instead of throwing mid-run.
 *
 * It replays the thermal model alone, with a fresh model on the SAME seeded stream (the thermal stream is
 * drawn only at construction and at each stop, so the soaks are identical), along the plan's drives:
 * - board excess b(t) is exact and step-independent (an analytic soak when parked, an exact exponential when
 *   driving), and monotone between the 60 s cell edges, the soak peaks and the drive edges, so its maximum
 *   over a cell is the maximum at those points;
 * - ambient over a 60 s cell is at most its edge maximum plus 60 s × its largest slope (daily sinusoid, day
 *   level interpolation, front);
 * - the battery is a first-order lag whose discrete update, for any step of 60 s or less, is a convex
 *   combination towards the target at the step's end. Integrating the lag EXACTLY against the maximum
 *   target over the cell and its two neighbours therefore bounds every value the generator can produce. The
 *   target is ambient + c × b, so the bound is S_A(t) + c × S_B(t) and the largest admissible c follows.
 */
export function thermalPreflight(climate: Climate, rng: Rng, days: number, opts: ThermalOpts, plan: ThermalPlan): ThermalBounds {
  // The same options (so the same draws in the same order); the dry run's coupling is irrelevant, because
  // ambient and board excess do not depend on it and the battery is bounded below, not simulated.
  const dry = new ThermalModel(climate, rng, plan.t0, days, { ...opts, hoodCouplingCap: undefined, preflight: true });
  const tau = dry.truth.batteryTauS;
  const lv = dry.truth.dayLevelsC;
  let maxDLv = 0;
  for (let i = 1; i < lv.length; i++) maxDLv = Math.max(maxDLv, Math.abs(lv[i] - lv[i - 1]));
  const ambSlope = (climate.ampC * Math.PI) / (24 * 3600) + maxDLv / 86400 + (climate.front ? Math.abs(climate.front.dropC) / (4 * 5400) : 0);
  const ambMargin = ambSlope * PREFLIGHT_CELL_S;

  const nCells = Math.max(1, Math.ceil((plan.endS - plan.t0) / PREFLIGHT_CELL_S));
  const cellA = new Array<number>(nCells).fill(-Infinity);
  const cellAmin = new Array<number>(nCells).fill(Infinity);
  const cellB = new Array<number>(nCells).fill(0);
  const cellOf = (t: number) => Math.min(nCells - 1, Math.max(0, Math.floor((t - plan.t0) / PREFLIGHT_CELL_S)));
  const note = (t: number, a: number, b: number, edgeOfPrev: boolean) => {
    const k = cellOf(t);
    for (const j of edgeOfPrev && k > 0 && (t - plan.t0) % PREFLIGHT_CELL_S === 0 ? [k - 1, k] : [k]) {
      cellA[j] = Math.max(cellA[j], a); cellAmin[j] = Math.min(cellAmin[j], a); cellB[j] = Math.max(cellB[j], b);
    }
  };

  // Event times: every cell edge, every drive edge, every soak peak; mode by the main loop's convention (a
  // step ending at a drive's start is parked, one ending in (start, end] is driving).
  let t = plan.t0;
  dry.advance(t, 0, 'parked');
  let soak = dry.stop(t, plan.firstDriveS);
  note(t, dry.ambientC(t), dry.excessC, false);
  const runTo = (until: number, mode: 'parked' | 'driving', peakAt: number | null) => {
    const pts: number[] = [];
    for (let e = plan.t0 + (Math.floor((t - plan.t0) / PREFLIGHT_CELL_S) + 1) * PREFLIGHT_CELL_S; e < until; e += PREFLIGHT_CELL_S) pts.push(e);
    if (peakAt != null && peakAt > t && peakAt < until) pts.push(peakAt);
    pts.push(until);
    pts.sort((x, y) => x - y);
    for (const p of pts) {
      if (p <= t) continue;
      const env = dry.advance(p, p - t, mode);
      t = p;
      note(t, env.ambientC, dry.excessC, true);
    }
  };
  // One parked run per rest, starting at its stop, so each rest's soak peak (stop + peakS) is a point.
  for (const d of plan.drives) {
    runTo(d.startS, 'parked', t + soak.peakS);
    runTo(d.endS, 'driving', null);
    soak = dry.stop(t, d.endS - d.startS);
  }
  runTo(plan.endS, 'parked', t + soak.peakS);

  const A = cellA.map((a) => a + ambMargin);
  const Amin = cellAmin.map((a) => a - ambMargin);
  const nb = (xs: number[], k: number) => Math.max(xs[k], k > 0 ? xs[k - 1] : -Infinity, k + 1 < xs.length ? xs[k + 1] : -Infinity);
  // Exact integration of the lag over each whole cell against the neighbourhood maximum; within a cell the
  // solution moves monotonically, so the larger of its two edge values bounds the cell.
  const w = 1 - Math.exp(-PREFLIGHT_CELL_S / tau);
  const pairs: [number, number][] = [];
  let sa = dry.ambientC(plan.t0), sb = 0;
  for (let k = 0; k < nCells; k++) {
    const a0 = sa, b0 = sb;
    sa += (nb(A, k) - sa) * w;
    sb += (nb(cellB, k) - sb) * w;
    pairs.push([Math.max(a0, sa), Math.max(b0, sb)]);
  }
  let cap = Infinity;
  for (const [pa, pb] of pairs) {
    if (pa > TEMP_LIMITS_C.hi) cap = -Infinity;
    else if (pb > 0) cap = Math.min(cap, (TEMP_LIMITS_C.hi - pa) / pb);
  }
  // Loops, not Math.max(...xs): a 62-day scenario has ~90,000 cells, past the argument-spread limit.
  let boardMax = -Infinity, ambMax = -Infinity, ambMin = Infinity;
  for (let k = 0; k < nCells; k++) {
    boardMax = Math.max(boardMax, A[k] + cellB[k]);
    ambMax = Math.max(ambMax, A[k]);
    ambMin = Math.min(ambMin, Amin[k]);
  }
  return {
    ambientMaxC: ambMax, ambientMinC: ambMin, boardMaxC: boardMax, hoodCouplingCap: cap,
    batteryMaxC: (c: number) => pairs.reduce((m, [pa, pb]) => Math.max(m, pa + c * pb), -Infinity),
  };
}
