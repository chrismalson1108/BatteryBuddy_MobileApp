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
 *   733a's highest logged board temperature in 21 days, 69.75 °C; the soak's scaling with drive length.
 * - PLAN B2.3 REFUSAL: no temperature outside −30..70 °C. The climate's minimum and maximum, every ambient
 *   value and every battery temperature outside that range throws, rather than being clipped into it.
 *   ⚠️ BUILD DEVIATION for the BOARD (engine-bay air) temperature: it is refused outside −30..95 °C, not
 *   70. The plan's own grid has a 30 °C daily minimum with an 8-15 °C amplitude; with 733a's measured
 *   heat soak (+16.4 °C over a stop temperature already ~20 °C above ambient) that is a board at ~80 °C,
 *   so a 70 °C board limit would refuse the plan's own grid point. 733a's board itself reached 69.75 °C in
 *   October. The battery, whose temperature every model uses, keeps the 70 °C limit.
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
export interface ThermalTruth { batteryTauS: number; hoodCoupling: number; dayLevelsC: number[]; driveRiseC: number }

export class ThermalModel {
  readonly truth: ThermalTruth;
  /** Board temperature over ambient, °C. */
  private b = 0;
  private soak: SoakParams | null = null;
  private stopS = 0;
  private readonly soakScale: number;
  tBattC: number;

  constructor(readonly climate: Climate, private readonly rng: Rng, readonly startEpochS: number, days: number,
    opts: { batteryTauS?: number; soakScale?: number; hoodCoupling?: number } = {}) {
    validateClimate(climate);
    const batteryTauS = opts.batteryTauS ?? rng.uniform(BATTERY_TAU_BOX_S.lo, BATTERY_TAU_BOX_S.hi);
    if (!(batteryTauS >= 600 && batteryTauS <= 48 * 3600)) throw new RangeError(`batteryTauS ${batteryTauS} outside 600..172800`);
    const dayLevelsC: number[] = [0];
    // Mean-reverting (AR(1), φ = 0.7), so a month-long run does not wander off its climate.
    for (let d = 1; d <= days + 2; d++) dayLevelsC.push(DAY_LEVEL_PHI * dayLevelsC[d - 1] + rng.normal(0, climate.dailyJitterC));
    this.soakScale = opts.soakScale ?? 1;
    if (!(this.soakScale >= 0 && this.soakScale <= 2)) throw new RangeError(`soakScale ${this.soakScale} outside 0..2`);
    const hoodCoupling = opts.hoodCoupling ?? rng.uniform(HOOD_COUPLING_BOX.lo, HOOD_COUPLING_BOX.hi);
    if (!(hoodCoupling >= 0 && hoodCoupling <= 1)) throw new RangeError(`hoodCoupling ${hoodCoupling} outside 0..1`);
    this.truth = { batteryTauS, hoodCoupling, dayLevelsC, driveRiseC: Math.max(5, rng.normal(DRIVE_BOARD_RISE.medianC, DRIVE_BOARD_RISE.sdC)) };
    this.tBattC = checkTemp('battery temperature', this.ambientC(startEpochS));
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
    return {
      ambientC: checkTemp('ambient temperature', amb),
      boardC: checkTemp('board temperature', amb + this.b, BOARD_TEMP_LIMITS_C),
      tBattC: checkTemp('battery temperature', this.tBattC),
    };
  }
}
