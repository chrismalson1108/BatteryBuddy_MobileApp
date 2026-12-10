/**
 * Where every uncertainty number comes from (B1.5, PRE-2; plan section 4.5,
 * amendments C10, C11 and C31 of docs/PLAN_ACCURACY_2026-10-20.md).
 *
 * ⚠️ THE CONSTANTS LIVE HERE AND ONLY HERE. bands.ts and qualifier.ts import
 * them; the registry entry for each one points at the same object, so the
 * number a band uses and the number its citation describes cannot drift apart.
 * __tests__/fixtures/guardRatchet.lock.json pins every one of them in its
 * looser direction (B0.1 ratchet): a band can be widened in any commit, never
 * narrowed without a recorded decision.
 *
 * ⚠️ A DATA-FIT CONSTANT IS ONLY GOOD INSIDE THE BOX IT WAS FITTED ON (C11).
 * Each data-fit entry carries `validated`: the board temperatures, ratings,
 * chemistries and devices its data actually covered. Both batteries in the
 * data are flooded 640 CCA / 50 Ah, so the CCA and Ah boxes are exactly that.
 * qualifier.outsideValidated() adds the cap `outside-validated-domain` (Rough)
 * whenever a figure is computed outside the box. That is how a number fitted
 * on one 2015 Camry stays honest on every other vehicle.
 *
 * Kinds: 'datasheet' (a manufacturer's table row, a MAXIMUM, cited),
 * 'datasheet-typical' (a manufacturer's TYPICAL with no published maximum:
 * not a bound, listed as UNVALIDATED), 'literature', 'cdr' (the team's
 * Critical Design Review), 'design' (a deliberate choice, stated as one),
 * 'data-fit' (fitted on the job dataset, n and fixture given), 'assumption'
 * (no measurement behind it; listed as UNVALIDATED).
 */
import { Chemistry } from '../device/contract';
import { CCA_DERATE, CCA_DERATE_PLAUSIBLE } from './sohReference';
import { PARASITIC_ELEVATED_A } from './parasiticThresholds';

export type ProvenanceKind = 'datasheet' | 'datasheet-typical' | 'literature' | 'cdr' | 'design' | 'data-fit' | 'assumption';
/** Kinds with no bound or measurement behind them: the batch report's "unvalidated" list. */
export const UNVALIDATED_KINDS: readonly ProvenanceKind[] = ['assumption', 'datasheet-typical'];

/** A closed numeric interval. */
export interface Range { readonly lo: number; readonly hi: number }

/**
 * The domain a data-fit constant was validated on. A field that is absent is
 * not constrained; a field that is present is checked by outsideValidated().
 */
export interface ValidatedBox {
  /** Board temperature, °C. */
  readonly tempC?: Range;
  readonly cca?: Range;
  readonly ah?: Range;
  readonly chem?: readonly Chemistry[];
  /** Device ids whose data the fit used (the vehicle identity on this project). */
  readonly devices?: readonly string[];
}

export interface ProvenanceEntry {
  readonly value: unknown;
  readonly unit: string;
  readonly kind: ProvenanceKind;
  readonly citation: string;
  readonly n?: number;
  /** Data-fit only: the data the fit came from. */
  readonly fixture?: string;
  /** Data-fit only: the metric id the batch-2 backtests register for it. */
  readonly metric?: string;
  readonly validated?: ValidatedBox;
  /** What would shrink or remove this term, shown as "To improve: ...". */
  readonly remedy?: string;
  readonly date: string;
}

/* ------------------------------------------------------------------ *
 * The constants (plan 4.5), each cited in its registry entry below.
 * ------------------------------------------------------------------ */

/**
 * Settling to 12 h: the largest amount a reading taken h hours after the
 * engine stopped has been seen to sit ABOVE the voltage at 12 h, x 1.25.
 * One-sided low (the reading is high). Linear between knots; 0 at 12 h.
 *
 * Each knot is the larger of 1.25 x max(EMA(h) - V(12 h)) over 733a's 13
 * primary rests and the rate bound 25 mV/h x (12 - h).
 * ⚠️ ROUNDED UP, NOT TO THE NEAREST MV. Recomputed by B1.5 from
 * analysis2/dataset/rests.json (13 primary rests, ema_v at the horizon minus v
 * at 12 h): max 250.2 / 225.3 / 169.5 / 113.7 / 76.6 mV at 65 min / 2 / 4 /
 * 6 / 8 h, so 1.25 x max = 312.8 / 281.6 / 211.9 / 142.2 / 95.7. The plan's
 * 312 / 281 / 211 sat 0.6-0.9 mV UNDER its own rule; a bound rounded down is
 * not a bound. 10 h and 11 h used 1.25 x the quiet maxima 41 and 18 mV
 * (DATA_REVIEW section 2): 51.25 -> 52, and 22.5 -> the rate bound 25.
 * B2.1 recomputed them on the EMA (__tests__/backtest/derivations.backtest
 * .test.ts, the 12 C20 truths): max EMA(h) - V12 = 36.9 mV at 10 h (x 1.25 =
 * 46.1, under 52: unchanged) and 21.33 mV at 11 h (x 1.25 = 26.7 > 25), so the
 * 11 h knot was RAISED 25 -> 27 mV (stricter). LOO with the knot refitted
 * (C12) covers 12/12 at every horizon; time-ordered 9/9.
 */
export const SETTLING_KNOTS = {
  hours: [65 / 60, 2, 4, 6, 8, 10, 11, 12],
  mV: [313, 282, 212, 150, 100, 52, 27, 0],
} as const;
/**
 * E52 (Chris, 2026-12-05: "pick the resting voltage prediction method with the best error and have the soc
 * guess utilize that"): the TYPICAL settling to 12 h, i.e. how much further a reading taken h hours after the
 * engine stopped usually falls by 12 h. The voltage tiers subtract it, so their value is the most likely
 * 12-hour voltage instead of the top of the settling range. Linear between knots; 0 at 12 h. It moves the
 * value and the low edge, both down: the settling RANGE is still SETTLING_KNOTS, and the top edge, the tier, the caps
 * and the reason are the uncorrected figure's (socCharge.voltsFigureApplied).
 *
 * The median, over 47 in-car rests with a C20 12-hour truth, of V25(h) - V25(12 h). V(h) is the 10-minute
 * quiet median (test-support/backtest/truth.ts horizonValue 'raw'). That window skips any stretch holding a
 * load, so the Corolla's ~0.9 A wake-ups 5-7 h after key-off do not drag it down. So a parked reading is corrected only
 * after 10 minutes without a load before it (socCharge.SETTLING_QUIET_S; E52's third review): the first quiet rows
 * after a wake-up read 80-130 mV low. Only time the log or the live frames saw counts (the fourth and fifth reviews: a
 * log hole over socCharge.QUIET_RUN_GAP_S, a frame gap over socCharge.QUIET_FRAME_GAP_S, or the stretch before a
 * reconnect, breaks the run). Both sides are corrected to
 * 25 °C at the board temperature. The medians were made non-increasing (pool-adjacent-violators; it changed
 * nothing) and rounded to the nearest mV: 106.5 / 99.7 / 93.9 / 81.1 / 71.3 / 63.1 / 52.2 / 41.8 / 29.5 /
 * 21.3 / 13.9 / 7.0 mV.
 *
 * Every resting-voltage method the app has used was scored on the same in-car rests (E52): all 49, or these 47
 * for the methods corrected to 25 °C, which need a board temperature at the 12-hour truth:
 *   - the raw reading and the 10-minute EMA;
 *   - the CDR three-window fit: its relaxation guard refused every one, and without the guard it missed by
 *     220 mV RMS on the 31 where it produced a number;
 *   - the power, stretched and exponential fits, and the 6 h projection;
 *   - fitted offset, constant and linear models, scored out of sample.
 * Against this correction scored leave-one-battery-out, no method's error was clearly lower at any horizon from
 * 65 min to 12 h. Scored the same way, the only one nominally lower is its linear variant: by up to 12 mV at
 * 65 min and by less at every later hour, always within the confidence intervals. It pulls every reading toward
 * the fleet's typical voltage, so a weak battery would read healthier than it is. The physics fits scored 1.5 to
 * 7 times worse depending on the hour, the raw reading 2 to 3 times.
 *
 * Applied as the voltage tier reads, on the two cars in use, scored leave-one-battery-out (in-sample is
 * within 3 mV), the RMS error against the 12-hour truth falls:
 *   - 1-2 h after the stop: 111 -> 46 mV (mean error +101 -> -4 mV);
 *   - 2-4 h: 88 -> 36 mV;
 *   - 4-6 h: 60 -> 37 mV;
 *   - 6-8 h: 38 -> 22 mV;
 *   - 8-10 h: 23 -> 12 mV.
 */
export const SETTLING_TYPICAL_KNOTS = {
  hours: [65 / 60, 1.5, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  mV: [107, 100, 94, 81, 71, 63, 52, 42, 30, 21, 14, 7, 0],
} as const;
/** 25 mV/h x (12 - h): the worst observed slide 22.4 mV/h plus a 12 % margin. */
export const SETTLING_RATE_MV_PER_H = 25;
/** Below 65 min after the stop the reading is still settling: the figure is withheld. */
export const SETTLING_MIN_H = 65 / 60;
/** Stop time unknown: the largest knot applies. */
export const SETTLING_UNKNOWN_STOP_MV = 313;
/**
 * The settling horizon, hours: the knot table and the rate bound 25 mV/h x
 * (horizon - h) both reach 0 here, and the beyond-12 h term takes over. A
 * shorter horizon zeroes the settling term earlier (looser).
 */
export const SETTLING_HORIZON_H = 12;
/**
 * D25: per battery the settling bound is max(generic(h), FACTOR x the
 * battery's own max(V_h - V12)); it only ever adapts upward. The same 1.25
 * margin the knots carry. Lower is looser.
 */
export const SETTLING_OWN_FACTOR = 1.25;
/**
 * D4 rest clock: a reading less than under12 hours after the stop carries
 * `rest-under-12h` (Estimated at best), less than under24 hours
 * `rest-under-24h` (Good at best). Lower thresholds lift the caps sooner.
 */
export const REST_CAP_H = { under12: 12, under24: 24 } as const;

/**
 * Beyond 12 h: 1.25 x (148 - 19) = 161.25 mV, rounded UP to 162 mV. 148 mV is
 * the largest 12-to-36 h fall at 25 °C (3 parks, DATA_REVIEW section 2,
 * "72, 106 and 148 mV"); 19 mV is the drain of the industry-normal 0.05 A over
 * 24 h. One-sided low, UNRESOLVED: nothing can be Confirmed until it is
 * re-derived after the zero and two parks of 36 h or more (C23: per battery).
 */
export const BEYOND_12H_V = 0.162;
export const BEYOND_12H_RESOLVED = false;

/** Voltage gain, as a fraction of the reading. */
export const V_GAIN = { uncalibrated: 0.005, calibrated: 0.0016 } as const;
/**
 * The EMA lags a falling voltage, so it reads high: one-sided low, volts.
 * 1.25 x the largest EMA(12 h) - V(12 h) over 733a's 13 primary rests that
 * reach 12 h (analysis2/dataset rests.json, horizons['12h'].ema_v - v: max
 * 3.24 mV, min 0.63) = 4.05, rounded UP to 4.1 mV. Below 12 h the settling
 * knots (EMA(h) - V12) already contain the lag. Was 3 mV, which sat under the
 * data it cites (B1.5 review).
 */
export const EMA_LAG_V = 0.0041;

/**
 * OCV tempco uncertainty box (D24). The point value stays
 * chemistry.OCV_TEMPCO_V_PER_C (1.3 mV/°C, pinned by the ratchet as
 * chem.ocvTempcoVPerC). K, the true block tempco, lies in [0, 4.3] mV/°C; the
 * battery temperature lies in a box around the board's that depends on the
 * time since the stop (the board is engine-bay air, DATA_REVIEW: +6.8 °C
 * median above a 3 h low-pass of itself at cranks < 0.5 h after a drive).
 */
export const OCV_TEMPCO_BOX = {
  kVPerC: { lo: 0, hi: 0.0043 },
  /** T_batt - T_board, °C, before switchH hours since the stop. */
  gapEarlyC: { lo: -24, hi: 8 },
  /** T_batt - T_board, °C, at or after switchH hours. */
  gapLateC: { lo: -10, hi: 4 },
  switchH: 6,
} as const;

/** Chemistry-table uncertainty at the same voltage, volts (symmetric). */
export const CHEM_TABLE_V: Readonly<Record<Chemistry, number>> = {
  [Chemistry.Flooded]: 0,
  [Chemistry.AGM]: 0.05,
  [Chemistry.EFB]: 0.03,
  [Chemistry.Gel]: 0.05,
};

/**
 * Current-offset components, in µV at the shunt (so universal across shunts
 * only for the DATASHEET parts; C10).
 *
 * Datasheet rows (confirmed 2026-10-20 by B1.5, the merge gate):
 *  - MAX40056 (Maxim/ADI 19-100394, Electrical Characteristics, "Input Offset
 *    Voltage VOS"): TA = +25 °C 5 typ / 20 MAX µV; -40 °C <= TA <= +125 °C
 *    300 MAX µV. "Input Offset Drift TCVOS" 0.5 µV/°C TYPICAL (no maximum).
 *  - ADS131M02-Q1 (TI SBASAE7, August 2022, section 6.5 Electrical
 *    Characteristics, ADC PERFORMANCE, "Offset error (input referred)"):
 *    ±175 µV in the TYP column, gain 1, global chop disabled (this board: GAIN1
 *    0x0000, CFG reset default, firmware AdcSense.cpp). ⚠️ SBASAE7 PUBLISHES NO
 *    MAXIMUM for this row - the plan called 175 µV a maximum; it is a typical.
 *    The plain ADS131M02 sheet (SBAS853A, April 2021) gives the same ±175 µV
 *    typical and no maximum. Global chop would give ±35 µV typ on channel 0;
 *    it is not enabled. "Offset drift" 300 nV/°C typical, no maximum.
 *  Referred to the shunt through the MAX40056U's gain of 10: 175 / 10 =
 *  17.5 µV. Unzeroed floor = 20 + 17.5 = 37.5 µV, the plan's number; the merge
 *  gate's rule "use the datasheet maximum if it differs, never the smaller" has
 *  no maximum to apply, so the typical stays and is labelled as one.
 */
export const OFFSET_UV = {
  csaMax25C: 20,
  csaMaxOverTemp: 300,
  adcInputTyp: 175,
  adcDriftTypNvPerC: 300,
  csaGain: 10,
  /** csaMax25C + adcInputTyp / csaGain: the floor for the two boards IN the fit, whose field data sit inside it. */
  unzeroedFloor: 37.5,
  /** 733a's field slope, upper end of its CI (11.8 mA/°C at 100 µΩ). Boards IN the fit only. */
  driftFieldPerC: 1.2,
  /** Zeroed floor until the post-zero clamp check measures it (50 mA at 100 µΩ). */
  zeroedFloor: 5.0,
  /** The 20 % residual left after a measured itc correction. */
  itcResidualPerC: 0.24,
} as const;

/**
 * C10: a board without its own parked-offset regression (outside the two-board
 * fit, and no measured itc) takes the LARGER of
 *  (a) 1.25 x the larger CI upper bound of the two boards' field slopes
 *      (733a 11.8 mA/°C; the Falcon's 9.4 mA/°C has no CI) = 1.475 µV/°C, and
 *  (b) the datasheet over-temperature envelope: the MAX40056 may move from its
 *      20 µV 25 °C maximum to its 300 µV -40..125 °C maximum over 65 °C on
 *      the cold side, (300 - 20) / 65 = 4.31 µV/°C, plus the ADC's 0.3 µV/°C
 *      typical drift / 10 = 0.03 µV/°C.
 * (b) is larger: 4.34 µV/°C. The linear form is a line drawn between two
 * datasheet maxima, NOT a datasheet slope (the MAX40056 publishes no TCVOS
 * maximum), so its registry kind is 'assumption' (listed as unvalidated). It
 * is applied on both sides of the reference temperature, which over-covers
 * the hot side (280 / 100); on the cold side it sits under the 300 µV
 * over-temperature guarantee everywhere between 25 and -40 °C.
 */
export const OFFSET_DRIFT_FIT_CI_UPPER_UV_PER_C = 1.18;

/**
 * The ADC offset is a datasheet TYPICAL with no maximum (SBASAE7 6.5), so it
 * is not a bound. The two boards in the fit are covered by their own field
 * data (19.3 / 13.6 µV-equivalent at 25 °C, inside the 37.5 µV floor). A board
 * OUTSIDE the fit has only the datasheet, so the typical is read as one sigma
 * and taken at k = 2 (the same coverage combine() gives a sigma term):
 * 2 x 17.5 = 35 µV at the shunt, an unzeroed floor of 20 + 35 = 55 µV.
 */
export const OFFSET_ADC_TYPICAL_K_OUTSIDE_FIT = 2;
export const OFFSET_DRIFT_OUTSIDE_FIT_UV_PER_C = Math.max(
  1.25 * OFFSET_DRIFT_FIT_CI_UPPER_UV_PER_C,
  (OFFSET_UV.csaMaxOverTemp - OFFSET_UV.csaMax25C) / (25 - -40) + OFFSET_UV.adcDriftTypNvPerC / 1000 / OFFSET_UV.csaGain,
);

/**
 * The fitted parked-offset relation of each board, amps against board °C
 * (entered as constants; B2.1 recomputes them from the fixture). 733a:
 * -468 + 11.0 mA/°C (r 0.951, n 269-272 h, slope CI 10.2-11.8). The Falcon:
 * -371 + 9.4 mA/°C (qualitative, no CI). Both are UNZEROED offsets.
 */
export const OFFSET_FITS = {
  '441d644f733a': { interceptA: -0.468, slopeAPerC: 0.011 },
  '441d644f7402': { interceptA: -0.371, slopeAPerC: 0.0094 },
} as const;

/** Self-current, amps: one-sided (the count reads high) until measured; ± once measured. */
export const SELF_CURRENT_A = { unmeasured: 0.030, measured: 0.003 } as const;
/**
 * C5 (B3.2): the worst-case parked draw over a disconnected gap the phone did
 * not count, A, one-sided (the count may read high by this x the gap). It IS
 * PARASITIC_ELEVATED_A, the elevated-draw line, by C5's own words.
 */
export const UNOBSERVED_GAP_DRAW_A = PARASITIC_ELEVATED_A;
/** Current gain, fraction of throughput. 2 % only once SHUNT_VERIFIED. */
export const CURRENT_GAIN = { unverified: 0.03, verified: 0.02 } as const;
/** Charge efficiency, fraction of charge Ah. */
export const CHARGE_EFF_FRACTION = 0.10;
/** True capacity as a fraction of the capacity used. */
export const CAPACITY_RANGE = {
  rated: { lo: 0.60, hi: 1.05 },
  fromCca: { lo: 0.5, hi: 1.5 },
} as const;
/** Cold capacity: this fraction of (1 - capacityFactor(T_min)) of |ΔSoC|. */
export const CAPACITY_COLD_FRACTION = 0.5;
/**
 * Usable capacity as a fraction of the 25 °C rating, linear between knots and
 * flat outside them: a MIRROR of soc::capacityFactor in the firmware repo's
 * src/Soc.h (lines 31-37 at 81e8721: 0.60 / 0.80 / 1.00 / 1.02 at -20 / 0 /
 * 25 / 40 °C, "seed values from published discharge curves"). Not measured
 * on this project. bands.capacityFactor reads it for the cold-capacity TERM
 * only; a higher f shrinks that term (looser).
 */
export const CAPACITY_FACTOR_KNOTS = {
  tempC: [-20, 0, 25, 40],
  f: [0.60, 0.80, 1.00, 1.02],
} as const;

/** Crank resistance, 1-sigma fractions. */
export const CRANK_R_SIGMA = { repeat: 0.0122, condition: 0.0236 } as const;
/**
 * B5.4 review round 2: the REJECTED Arrhenius curve's own crank-to-crank scatter, as a 1-sigma fraction of R25.
 * Population CV of the Arrhenius-normalised R on the 68 admitted 733a cranks: 13.65 % (cranks.backtest.test.ts,
 * 'plan sets reproduced', crank.cvPlanAdmitted's note; 2.48 % for the CDR curve on the same set). Rounded UP to the
 * 13.7 % ARRHENIUS_CAVEAT cites. It stands in for r25-condition on an Arrhenius figure (the CDR's 2.36 % is that
 * curve's residual, not this one's); it already contains the back-to-back repeat, which is kept beside it anyway
 * (conservative). In-sample, one battery: the Arrhenius rows also carry outside-validated-domain.
 */
export const ARRHENIUS_R_SCATTER = 0.137;

/**
 * Health: the CDR temperature curve's own uncertainty, as a fraction of R25. Under the D3 ratio that was also a
 * fraction of the health value; on the linear scale (firmware 0.40.0) it is (2 - v) x 0.024 in health
 * (sohReference.sohRTerm).
 */
export const HEALTH_TEMP_CURVE_FRACTION = 0.024;
/**
 * Below 21 °C (the coldest valid crank was 21.25 °C) the CDR curve is
 * unchecked: per-crank width u = factor x (cdrTempFactor(T)/cdrTempFactor(21) - 1).
 *
 * ⚠️ 1.0 FROM OPEN_WORK E45 (was 0.5, an ASSUMPTION, C11) - A TIGHTENING. The first winter data (E44, R vs T):
 * below 25 °C the CDR curve over-corrects against BOARD temperature (fitted -0.14..-0.18 %/°C on three batteries
 * against the curve's -0.74 %/°C at 15 °C), and the new Camry battery's first cold-soak start (#40, board 10.9 °C)
 * sat 7-8 % from its warm figures, where 0.5 gave u = 3.9 % at 10.9 °C (4.26 % at 10 °C). 1.0 gives 7.8 % at
 * 10.9 °C and 8.5 % at 10 °C: the observed spread, not more. Still an assumption (one battery's first cold
 * mornings, board not battery temperature, every cold point a soak): it is widened to what was seen, and the curve
 * itself is NOT refitted to board temperature (E44 HOLD).
 */
export const COLD_CURVE = { checkedMinC: 21, factor: 1.0 } as const;
/**
 * D53 (B3.3): the state-of-charge effect on a crank resistance read below the
 * 70 % gate, an ASSUMPTION: R(s) = R x (1 + g x max(0, knee - s)), g up to
 * 0.45 (B2.3's synthetic model: 0.3 +/- 50 %), knee 0.8; about 1.17x at 25 %.
 * The provisional health read below the gate is therefore biased LOW, and the
 * term sits on its high side.
 */
export const SOC_R_EFFECT = { gainMax: 0.45, kneeSoc: 0.8 } as const;
/**
 * B3.3 (review round 2): a start within 8 h of a drive reads a LOWER
 * resistance than one after a soak, so a health read from restarts reads
 * HIGH. Soaked (6 h+) against warm (< 1 h) starts on 733a: +4.57 % mean raw R
 * (16 vs 26 scorable cranks, crank.soakedVsWarm; IN-SAMPLE, one battery). A
 * one-sided term on the LOW side of any health figure whose median holds a
 * restart: v x (1 - 1/(1 + RESTART_R_BIAS)).
 */
export const RESTART_R_BIAS = 0.0457;
/**
 * E45 (d), review B1: a reference LEARNED from restarts may also sit HIGH against this battery's own rested starts, so
 * health read against it may be overstated. On 1c8f5733cfae's new battery (E44, verified) restarts read R25 +1.8 to
 * +8.4 % above the same morning's cold start (3 mornings), and its rested starts #40/#45/#49 read 7.6 / 3.6 / 5.2 %
 * BELOW the restart-learned reference (app CDR R25 4.394 / 4.585 / 4.510 vs 4.756 mOhm, #41/#42/#43/#46/#48). The larger observed figure,
 * 8.4 %, sizes the term's low side. Confounded with the CDR curve's over-correction below 25 C (E44: every cold point
 * is a soak, every warm one a restart), so it is a bound from the data, not a measured restart effect. In-sample, one
 * battery, n = 3 mornings.
 */
export const LEARNED_REF_HIGH_MAX = 0.084;
/** Rank interval of the median: two-sided alpha per side, and the smallest n given a range. */
export const MEDIAN_INTERVAL = { alphaPerSide: 0.025, minN: 3 } as const;

/** End of life: hi/lo ratios for Estimated and Rough (qualifier). */
export const EOL_RATIO = { estimated: 3, rough: 10 } as const;

/**
 * The 6-hour projection's measured error on 733a: 8.7 mV RMS, bootstrap 95 % interval [5.83, 11.28] (B2.1,
 * 'ocv.projectionRms'; the study rounded it to [5.6-11.4]), bias -5.4 mV, n 10. In-sample: the horizon and window
 * were chosen on the same 10 rests. The band the app publishes is NOT this figure: it is the per-rest band from
 * the battery's own comparable rests (ocvProjection.ts, floor 23 mV = 2 x the 11.4 mV upper bound).
 */
export const PROJECTION_RMS_V = 0.0087;

/**
 * Has the charge counter beaten the no-counting baseline on real data? It has
 * not. The merged harness (B2.5 baseline, 733a, the C20 truth): published
 * count RMS 5.70 points (n 10, 'soc.publishedRms', in-sample regression pin)
 * against the running mean's 4.93 (n 9, 'soc.runningMeanRms', evidence:
 * time-ordered); paired difference +0.99 points, 95 % interval [-3.04, +5.04]
 * (n 9, 'soc.publishedVsRunningMean', in-sample regression pin). The batch-1 run first quoted here
 * (5.90 vs 4.52, n 13; +1.55 [-1.6, +4.7]) reached the same conclusion on the
 * old truth (B5.3 corrected the figures). Flipped only by EVIDENCE (B2.1's SOC-9 rule),
 * never by hand; while false every counter figure carries the cap
 * `no-skill-vs-baseline` (Estimated at best).
 */
export const COUNTER_SKILL_DEMONSTRATED = false;

/* ------------------------------------------------------------------ *
 * Validated boxes (C11: per quantity, exactly as observed)
 * ------------------------------------------------------------------ */

const D733A = '441d644f733a';
const D7402 = '441d644f7402';
/**
 * Both batteries in the data: flooded, 640 CCA, 50 Ah. ⚠️ PINNED BY THE RATCHET
 * (bands.ocvBox* / bands.sohBox*): widening a rating range, adding a chemistry
 * or adding a device drops `outside-validated-domain` where there is no data.
 */
const OBSERVED_RATING = { cca: { lo: 640, hi: 640 }, ah: { lo: 50, hi: 50 }, chem: [Chemistry.Flooded] } as const;

/** OCV / resting voltage: board 16-60 °C, 733a only. */
export const OCV_BOX: ValidatedBox = { tempC: { lo: 16, hi: 60 }, ...OBSERVED_RATING, devices: [D733A] };
/** Current offset: board 19.8-60 °C, the two boards in the fit. */
export const OFFSET_BOX: ValidatedBox = { tempC: { lo: 19.8, hi: 60 }, devices: [D733A, D7402] };
/** SoH: crank board temperature 21-67 °C, 733a's admitted cranks. */
export const SOH_BOX: ValidatedBox = { tempC: { lo: 21, hi: 67 }, ...OBSERVED_RATING, devices: [D733A] };

/* ------------------------------------------------------------------ *
 * The registry
 * ------------------------------------------------------------------ */

export const PROVENANCE_IDS = [
  'v-gain-uncal', 'v-gain-cal', 'ema-lag',
  'settling-to-12h', 'settling-correction', 'relax-beyond-12h', 'ocv-tempco',
  'ocv-table-flooded', 'ocv-table-efb', 'ocv-table-agm', 'ocv-table-gel', 'ocv-band',
  'offset-csa-max', 'offset-adc-max', 'offset-drift-field', 'offset-drift-envelope',
  'offset-zeroed-floor', 'offset-itc-residual',
  'self-current', 'current-gain', 'charge-eff', 'capacity', 'capacity-cold', 'unobserved-gap',
  'soh-precision', 'derate', 'temp-curve', 'cold-curve', 'catalog-rating',
  'r-repeat', 'r25-condition', 'eol-trend', 'projection-method-error',
  'soc-r-effect', 'restart-r-bias',
  // E45 (d): the learned new-battery reference's own terms (sohEstimation.learnedReference, bands.sohTerms).
  'learned-scatter', 'learned-restart-offset',
  // B5.4 review round 2: the rejected Arrhenius curve's own scatter (methodsSoh's comparison rows only).
  'arrhenius-scatter',
  // B3.1: the comparison rows' method errors (ocvQuality.ts).
  'cdr-method-error', 'fit-method-error',
] as const;
export type ProvenanceId = typeof PROVENANCE_IDS[number];

const DATE = '2026-10-20';
const DATASET = 'job artifact analysis2/dataset (2026-10-20 read-only pull)';
const ZERO_REMEDY = 'Zero the current channel with the vehicle cable off the busbar (`zero`), then measure the offset tempco (`cal itc`).';

export const PROVENANCE: Readonly<Record<ProvenanceId, ProvenanceEntry>> = {
  'v-gain-uncal': {
    value: V_GAIN.uncalibrated, unit: 'fraction of V', kind: 'assumption',
    citation: 'v_gain_ppm = 0 on all 86 calibration reads (never fitted). ±0.5 % is the upper end of the analyst\'s ±0.25-0.5 % estimate (DATA_REVIEW section 2, "not sourced"): ±31-63 mV, 4-8 points. Thin-film divider (VoltScale.h) and ADS131M02 gain error ±0.1 % typ (SBASAE7) sit inside it.',
    remedy: 'Check the voltage against a 4.5-digit meter at the board\'s B+ input and S- lug (`cal volts`).', date: DATE,
  },
  'v-gain-cal': {
    value: V_GAIN.calibrated, unit: 'fraction of V', kind: 'design',
    citation: 'A 4.5-digit DMM ±(0.05 % + 2 counts) plus chain drift of up to 0.4 mV/°C over 30 °C (plan 4.5). P4\'s two-temperature check may replace it with a measured value, in a change that cites the measurement.',
    date: DATE,
  },
  'ema-lag': {
    value: EMA_LAG_V, unit: 'V', kind: 'data-fit',
    citation: 'The 10-minute EMA (ocvEma.ts) lags a falling rest voltage; one-sided low. 1.25 x max(EMA(12 h) - V(12 h)) = 1.25 x 3.24 mV, rounded up to 4.1 mV (B1.5 review; plan 4.5 had 3 mV). B2.1 re-derived it on the 12 primary rests with a C20 12-hour truth (#91 refused): max 3.24 mV, LOO refit covers 11/12.',
    n: 12, fixture: `${DATASET} rests.json horizons (ema_v vs v)`, metric: 'ocv.emaLagV', validated: OCV_BOX, date: DATE,
  },
  'settling-to-12h': {
    value: SETTLING_KNOTS, unit: 'mV at h hours since stop', kind: 'data-fit',
    citation: 'Max of 1.25 x max(EMA(h) - V12) over 733a\'s primary rests with a 12-hour truth and 25 mV/h x (12 - h), rounded UP (see SETTLING_KNOTS). B1.5 computed the knots from rests.json on 13 rests; B2.1 re-derived them on the 12 C20 truths (#91 refused): the same maxima at 65 min-8 h, and 11 h raised 25 -> 27 mV on the EMA maximum. LOO with the knot refitted on the other 11 covers 12/12 at every horizon, time-ordered 9/9; the <= knot check itself is in-sample (C12).',
    n: 12, fixture: `${DATASET} rests.json`, metric: 'ocv.settlingKnotCoverage', validated: OCV_BOX,
    remedy: 'Wait until 12 h after the engine stopped.', date: DATE,
  },
  'settling-correction': {
    value: SETTLING_TYPICAL_KNOTS, unit: 'mV at h hours since stop', kind: 'data-fit',
    citation: 'E52: the median over 47 in-car rests with a C20 12-hour truth of V25(h) - V25(12 h), V(h) the 10-minute quiet median, made non-increasing and rounded to the mV (see SETTLING_TYPICAL_KNOTS). The rests come from three batteries in two cars: the Camry\'s old battery (21), its new one (10) and the Corolla\'s (16), boards 733a, cfae and ce4a, flooded and AGM, board 6-69.8 °C. Those fixtures are NOT in the repo: they are production logs with drive times in them. In the repo, __tests__/backtest/derivations.backtest.test.ts re-checks it on 733a\'s committed rests (in-sample there). This term is the HIGH side the correction opens: the voltage may fall less than is typical, down to not at all. Leave-one-battery-out, applied as the voltage tier reads, RMS against the 12-hour truth on the cars in use is 46 mV at 1-2 h after the stop, against 111 mV uncorrected. Its box is OCV_BOX, narrower than its rests: it never applies without settling-to-12h, whose box is OCV_BOX, so a wider box of its own would change no figure.',
    n: 47, fixture: 'E52 fixtures pulled with bb-read (three boards, 2026-09-29 to 2026-12-05), not in the repo', metric: 'ocv.settlingCorrectionRms',
    validated: OCV_BOX, remedy: 'Wait until 12 h after the engine stopped.', date: '2026-12-05',
  },
  'relax-beyond-12h': {
    value: BEYOND_12H_V, unit: 'V', kind: 'data-fit',
    citation: '1.25 x (148 - 19) mV, rounded up: the largest 12-to-36 h fall at 25 °C on 3 parks, less 24 h of 0.05 A drain (plan 4.5, D3). Unresolved: drain and relaxation cannot be separated before the zero.',
    n: 3, fixture: `${DATASET} rests.json (36 h horizons)`, metric: 'ocv.beyond12hFall', validated: OCV_BOX,
    remedy: 'Zero the current channel, then record two parks of 36 h or more.', date: DATE,
  },
  'ocv-tempco': {
    value: OCV_TEMPCO_BOX, unit: 'V/°C and °C', kind: 'data-fit',
    citation: 'K in [0, 4.3] mV/°C: literature 0.6-1.8, late-park fits 2.0-4.3 (board-air fits 1-9 are confounded by lag); battery-board gap box by time since stop (D24). Point value 1.3 mV/°C unchanged.',
    fixture: `${DATASET} rests.json`, metric: 'ocv.tempcoLatePark', validated: OCV_BOX,
    remedy: 'A temperature probe on the battery case, or one battery measured at two temperatures.', date: DATE,
  },
  'ocv-table-flooded': {
    value: CHEM_TABLE_V[Chemistry.Flooded], unit: 'V', kind: 'literature',
    citation: 'BCI flooded table, verified (docs/research/soc-soh-science.md Appendix A/C; chemistry.ts OCV_TABLE).', date: DATE,
  },
  'ocv-table-efb': {
    value: CHEM_TABLE_V[Chemistry.EFB], unit: 'V', kind: 'assumption',
    citation: 'EFB = flooded + 0.03 V, "the weakest number in section 1" (soc-soh-science.md :442); ±30 mV (plan 4.5).',
    remedy: 'A capacity-referenced OCV curve for EFB.', date: DATE,
  },
  'ocv-table-agm': {
    value: CHEM_TABLE_V[Chemistry.AGM], unit: 'V', kind: 'assumption',
    citation: 'AGM 100 % at 12.85 V (midpoint of 12.8-12.9 V), 10.5 mV/%; BU-903 gives only the direction. ±50 mV (plan 4.5).',
    remedy: 'A capacity-referenced OCV curve for AGM.', date: DATE,
  },
  'ocv-table-gel': {
    value: CHEM_TABLE_V[Chemistry.Gel], unit: 'V', kind: 'assumption',
    citation: 'Gel 12.85 V anchor, 10.8 mV/% (rule of thumb). ±50 mV (plan 4.5).',
    remedy: 'A capacity-referenced OCV curve for Gel.', date: DATE,
  },
  'ocv-band': {
    value: 'socFromOcv(V - U_lo) .. socFromOcv(V + U_hi)', unit: 'points', kind: 'design',
    citation: 'The voltage band mapped exactly (non-linearly) through the OCV table (plan B1.5, socFromVoltsBand). Its volts constituents are listed below it with their own provenance (Qualified.constituents) and their remedies join "To improve"; it carries the OCV box so qualify()\'s domain check sees it (C11).',
    validated: OCV_BOX, date: DATE,
  },
  'offset-csa-max': {
    value: OFFSET_UV.csaMax25C, unit: 'µV at the shunt', kind: 'datasheet',
    citation: 'MAX40056 datasheet 19-100394 (Rev 5 11/19 read; ADI hosts Rev 8), Electrical Characteristics, Input Offset Voltage VOS: TA = +25 °C 5 typ / 20 max µV; -40..+125 °C 300 max µV. TCVOS 0.5 µV/°C typ.',
    remedy: ZERO_REMEDY, date: DATE,
  },
  'offset-adc-max': {
    value: OFFSET_UV.adcInputTyp / OFFSET_UV.csaGain, unit: 'µV at the shunt', kind: 'datasheet-typical',
    citation: 'ADS131M02-Q1 datasheet TI SBASAE7 (Aug 2022) section 6.5, Offset error (input referred) ±175 µV TYPICAL, gain 1, global chop off; NO MAXIMUM is published (same in SBAS853A). / 10 (MAX40056U gain) = 17.5 µV. A typical, not a bound: listed as unvalidated. Boards in the fit: covered by field data; boards outside it take k = 2 (35 µV).',
    remedy: ZERO_REMEDY, date: DATE,
  },
  'offset-drift-field': {
    value: OFFSET_UV.driftFieldPerC, unit: 'µV/°C at the shunt', kind: 'data-fit',
    citation: 'C10: data-fit, n = 2 boards, board 16-60 °C - NOT datasheet. 733a parked offset -468 + 11.0 mA/°C (r 0.951, n 272 h, slope CI 10.2-11.8); the Falcon -371 + 9.4 mA/°C (qualitative). 1.2 µV/°C = 12 mA/°C at 100 µΩ, the 733a CI upper end. Mechanism unknown (twice the MAX40056 TCVOS typical).',
    n: 2, fixture: `${DATASET} samples_<dev>_clean.csv (parked hours)`, metric: 'counter.offsetTempSlope', validated: OFFSET_BOX,
    remedy: ZERO_REMEDY, date: DATE,
  },
  'offset-drift-envelope': {
    value: OFFSET_DRIFT_OUTSIDE_FIT_UV_PER_C, unit: 'µV/°C at the shunt', kind: 'assumption',
    citation: 'C10, boards outside the two-board fit with no own regression: max(1.25 x 1.18 = 1.475, MAX40056 (300 - 20) µV / 65 °C + ADS131M02 0.3 µV/°C typ / 10) = 4.34 µV/°C. NOT a datasheet number: the MAX40056 publishes no TCVOS maximum (0.5 µV/°C is a typical), only VOS <= 300 µV over -40..125 °C. This is a straight line drawn between two maxima (20 µV at 25 °C, 300 µV at -40 °C), applied on both sides; it sits UNDER the 300 µV guarantee everywhere between those points (about 214 µV at -20 °C), so that guarantee is not covered there. Listed as unvalidated.',
    remedy: ZERO_REMEDY, date: DATE,
  },
  'offset-zeroed-floor': {
    value: OFFSET_UV.zeroedFloor, unit: 'µV at the shunt', kind: 'assumption',
    citation: '50 mA at 100 µΩ: the zeroed floor until the post-zero clamp-meter check measures it (plan 4.5, D23).',
    remedy: 'A clamp-meter reading of the parked draw after the zero.', date: DATE,
  },
  'offset-itc-residual': {
    value: OFFSET_UV.itcResidualPerC, unit: 'µV/°C at the shunt', kind: 'assumption',
    citation: '20 % of the 1.2 µV/°C field slope left after a measured itc correction (plan 4.5).',
    remedy: 'A second parked-offset regression after `cal itc`.', date: DATE,
  },
  'self-current': {
    value: SELF_CURRENT_A, unit: 'A', kind: 'assumption',
    citation: 'C15: the shunt topology is not recorded (hardware SWEEP-FINDINGS :505), so whether the board\'s own draw bypasses the shunt is unknown. One-sided low 0.030 A until `cal self` after the P7 path test; ±0.003 A afterwards.',
    remedy: 'Compare a series meter with the monitor\'s own reading, streaming and idle, to see whether its own draw passes through the shunt; then measure it (`cal self`).', date: DATE,
  },
  'current-gain': {
    value: CURRENT_GAIN, unit: 'fraction of throughput', kind: 'assumption',
    citation: 'D41: 3 % of throughput, 2 % once SHUNT_VERIFIED. The shunt is external and its value is assumed (AdcSense.cpp "CHANGE TO MATCH YOUR SHUNT"); MAX40056 gain error 0.5 % max sits inside it.',
    remedy: 'Check the shunt against a reference clamp meter (`cal shunt --ref`).', date: DATE,
  },
  'charge-eff': {
    value: CHARGE_EFF_FRACTION, unit: 'fraction of charge Ah', kind: 'assumption',
    citation: 'Charge efficiency cannot be identified from this data (1.53 ± 0.62, study coulomb section); ±0.10 of charge Ah (plan 4.5).',
    remedy: 'Post-zero identification against 20 or more 12-hour readings.', date: DATE,
  },
  'capacity': {
    value: CAPACITY_RANGE, unit: 'fraction of capacity used', kind: 'assumption',
    citation: 'True capacity in [0.60, 1.05] x rated (an aged battery near its 65 % replace line, up to a 5 % rating margin); CCA/10 in [0.5, 1.5] (plan 4.5, D48).',
    remedy: 'Enter the battery\'s rated Ah, or run a controlled capacity test.', date: DATE,
  },
  'capacity-cold': {
    value: CAPACITY_COLD_FRACTION, unit: 'fraction of (1 - capacityFactor)', kind: 'assumption',
    citation: '0.5 x (1 - capacityFactor(T_min)) x |ΔSoC|, capacityFactor from the firmware Soc.h seed curve (CAPACITY_FACTOR_KNOTS: 0.60 / 0.80 / 1.00 / 1.02 at -20 / 0 / 25 / 40 °C; published discharge curves, not measured here). C7: an invalid temperature uses capacityFactor(-20 °C).',
    remedy: 'Winter data with a battery-case probe.', date: DATE,
  },
  'unobserved-gap': {
    value: UNOBSERVED_GAP_DRAW_A, unit: 'A (one-sided, x hours unobserved)', kind: 'assumption',
    citation: 'C5 (plan 14.1): the phone counter never counts while disconnected (db/index.ts loadSocState). A gap is admitted only when the log synced on reconnect shows no row at 13.2 V or above, no |I| >= 0.5 A and no crank inside it; even then the battery may have been drawn down at up to PARASITIC_ELEVATED_A (0.150 A, parasiticThresholds.ts, the elevated-draw line) for the whole gap, so the count may read HIGH by that much. One-sided low; the offset band over the gap is added beside it (temperature taken as invalid).',
    remedy: 'Keep the phone connected while parked, or flash firmware 0.34.0+ so the board\'s own count (which never stops) is the headline.', date: DATE,
  },
  'soh-precision': {
    value: MEDIAN_INTERVAL, unit: 'rank interval', kind: 'literature',
    citation: 'Distribution-free order-statistic interval for the median (binomial, p = 0.5): the largest k with P(Bin(n, 0.5) < k) <= 0.025; n = 10 gives x(2)..x(9), 97.9 % (SOH-8). Lower bound ranked on r25(1 - u), upper on r25(1 + u).',
    validated: SOH_BOX, remedy: 'More starts after 8 h or more of rest.', date: DATE,
  },
  'derate': {
    value: { lo: CCA_DERATE_PLAUSIBLE.lo, hi: CCA_DERATE_PLAUSIBLE.hi, point: CCA_DERATE }, unit: 'CCA derate', kind: 'assumption',
    citation: 'CCA_DERATE 0.42 with plausible edges CCA_DERATE_PLAUSIBLE 0.35-0.50 (sohEstimation.ts; W2-139: no battery has calibrated it). On the linear scale (firmware 0.40.0, OPEN_WORK.md E8) R25 / R_ref scales by 0.42 / d: lo = v - clamp(2 - (2 - v) 0.42/0.35), hi = clamp(2 - (2 - v) 0.42/0.50) - v.',
    remedy: 'Record a baseline resistance on a new battery, or test one battery of known CCA.', date: DATE,
  },
  'temp-curve': {
    value: HEALTH_TEMP_CURVE_FRACTION, unit: 'fraction of R25', kind: 'data-fit',
    citation: 'CDR curve residual: CV 2.48 % on 68 admitted cranks (plan B2.2 gate), 2.42 % on the plan\'s 15 starts after 8 h of rest and 2.48 % on the 14 compliant ones (B2.2); ±2.4 % of R25 (plan 4.5), (2 - v) x 2.4 % of health on the linear scale. Net of the back-to-back repeat term the CV is the curve-plus-condition residual: sqrt(2.477^2 - 0.988^2) = 2.27 % on the 68, under 2.4 % (B3.3, __tests__/backtest/derivations.backtest.test.ts, soh.tempCurveResidual; in-sample for 733a).',
    n: 68, fixture: `${DATASET} crank_events.json`, metric: 'soh.tempCurveResidual', validated: SOH_BOX,
    remedy: 'Winter cranks to check the CDR temperature curve.', date: DATE,
  },
  'cold-curve': {
    value: COLD_CURVE, unit: 'fraction', kind: 'assumption',
    citation: 'C11: below 21 °C (coldest valid crank 21.25 °C) the CDR curve is unchecked. u = factor x (cdrTempFactor(T)/cdrTempFactor(21) - 1). OPEN_WORK E44/E45: factor 1.0 (was 0.5): on the first winter data the new Camry battery\'s cold-soak start #40 (board 10.9 °C) sat 0.07-0.08 of R25 from its warm figures, against u = 0.039 at factor 0.5 and 0.078 at 1.0 (E44 R vs T: below 25 °C the CDR curve over-corrects against board temperature, fitted -0.14..-0.18 %/°C vs -0.74 %/°C). Still an assumption: one battery, board not battery temperature, every cold point a soak.',
    remedy: 'Cranks below 21 °C with a battery-case probe.', date: DATE,
  },
  'catalog-rating': {
    value: '(ccaMax - ccaMin) / (ccaMax + ccaMin)', unit: 'fraction of R_ref', kind: 'design',
    citation: 'A rating taken as the group catalogue midpoint (batteryCatalog.ts) can be anywhere in the group\'s CCA range: ±half-range / midpoint of R_ref, (2 - v) times that in health on the linear scale.',
    remedy: 'Enter the CCA printed on the battery label.', date: DATE,
  },
  'r-repeat': {
    value: CRANK_R_SIGMA.repeat, unit: 'fraction (1 sigma)', kind: 'data-fit',
    citation: 'Back-to-back repeatability on 17 pairs: median 1.16 %, worst 3.3 %; sigma 1.22 % (plan 4.5; median / (0.6745 x sqrt 2) = 1.212 %). The 17 include 4 pairs B2.2 refuses (#15-18 in the 0.28/0.29 ambiguity window, #93-94 in the provisional GROUND_TEST window); the 13 compliant pairs give sigma 0.988 % (median 0.94 %), under 1.22 % (B3.3, crank.repeatMedian).',
    n: 17, fixture: `${DATASET} crank_events.json`, metric: 'crank.repeatPlanMedian', validated: SOH_BOX, date: DATE,
  },
  'r25-condition': {
    value: CRANK_R_SIGMA.condition, unit: 'fraction (1 sigma)', kind: 'data-fit',
    citation: 'Crank-condition scatter, sigma 2.36 % (plan 4.5, SoH domain design). The original derivation file was not located in the job artifacts (B1.5). Re-checked in-sample (__tests__/backtest/derivations.backtest.test.ts, crank.conditionSigma): sqrt(CDR CV^2 - sigma_repeat^2) on the 68 admitted 733a cranks, sigma_repeat from the 13 compliant back-to-back pairs (median / (0.6745 x sqrt 2)), is 2.27 %, under 2.36 %: the constant is not below the scatter it stands for.',
    n: 68, fixture: `${DATASET} crank_events.json`, metric: 'crank.conditionSigma', validated: SOH_BOX, date: DATE,
  },
  'arrhenius-scatter': {
    value: ARRHENIUS_R_SCATTER, unit: 'fraction (1 sigma)', kind: 'data-fit',
    citation: 'The Arrhenius (beta 1500 K) curve, rejected by D14, normalises R25 with a crank-to-crank population CV of 13.65 % on the 68 admitted 733a cranks (11.51 % on the plan\'s 15 rested starts), against 2.48 % for the CDR curve (cranks.backtest.test.ts, crank.cvPlanAdmitted, which pins all three treatments to +/-0.02). Rounded up to 13.7 %. Used only on the comparison rows that show an Arrhenius figure (B5.4 review round 2), in place of the CDR curve\'s r25-condition, temp-curve and cold-curve terms. In-sample, one battery.',
    n: 68, fixture: `${DATASET} crank_events.json`, metric: 'crank.cvPlanAdmitted', validated: SOH_BOX,
    date: DATE,
  },
  'soc-r-effect': {
    value: SOC_R_EFFECT, unit: 'R gain per unit of charge below the knee', kind: 'assumption',
    citation: 'D53 / C18: a below-gate provisional health is biased low by the charge effect on R. No measurement on this project; B2.3\'s synthetic model R(s) = R(1 + g max(0, 0.8 - s)), g = 0.3 +/- 50 % (about 1.17x at 25 %), upper edge 0.45. One-sided, on the high side; unresolved.',
    remedy: 'Charge the battery fully and re-test after 8 h of rest.', date: DATE,
  },
  'restart-r-bias': {
    value: RESTART_R_BIAS, unit: 'fraction of R (soaked over warm, minus 1)', kind: 'data-fit',
    citation: 'Soaked (6 h+ since the engine ran) against warm (< 1 h) starts on 733a: +4.57 % mean raw R, 16 vs 26 scorable cranks with no plan 4.2 time fault (B2.2; the plan\'s +4.8 % sits between the looser +4.72 and +4.86). In-sample, one battery. A health figure read from restarts reads high by up to v - clamp(2 - (2 - v) x 1.0457) on the linear scale (v x (1 - 1/1.0457) under the D3 ratio): one-sided, on the low side (B3.3 review round 2).',
    n: 42, fixture: `${DATASET} crank_events.json`, metric: 'crank.soakedVsWarm', validated: SOH_BOX,
    remedy: 'Let the car sit 8 h or more before the start that is read.', date: DATE,
  },
  'learned-scatter': {
    value: MEDIAN_INTERVAL, unit: 'rank interval of the learned R_ref', kind: 'literature',
    citation: 'E45 (d): a battery recorded as a replacement when it was fitted divides by the median R25 of its first 5-20 measurement-grade, non-loaded, 21-60 °C starts (rested or restart, no re-crank within 120 s, one capture segment: sohEstimation.learnedReference, the app counterpart of firmware rintrend::rNewOf). The reference\'s own uncertainty is the distribution-free rank interval of that median (as soh-precision; n = 5 gives min..max, 93.75 %), carried into health as R25 / R_ref x 1/(1 + f). Per battery, from its own starts.',
    validated: SOH_BOX, remedy: 'Five or more starts after 8 h of rest at 21 °C or warmer give a commissioning baseline, which replaces it.', date: '2026-11-20',
  },
  'learned-restart-offset': {
    value: { lo: LEARNED_REF_HIGH_MAX, hi: RESTART_R_BIAS }, unit: 'fraction of R_ref (two-sided: reference high by up to lo, low by up to hi)', kind: 'design',
    citation: 'E45 (d): when the learned reference holds any start within 8 h of a drive, it can be wrong either way against the battery\'s rested starts. LOW side of health (the reference may be HIGH, health overstated): 8.4 %, the larger figure measured on the battery it was built for - 1c8f5733cfae\'s new battery (E44, verified): restarts +1.8..+8.4 % above the same morning\'s cold start (3 mornings), and its rested starts #40 / #45 / #49 7.6 / 3.6 / 5.2 % below the restart-learned 4.756 mOhm (#41/#42/#43/#46/#48) (fixtures/e45Swap_1c8f5733cfae.json); confounded with the CDR curve below 25 C, in-sample, n = 3. HIGH side (the reference may be low): the soaked-over-warm offset restart-r-bias, +4.57 % mean raw R (733a, B2.2, metric crank.soakedVsWarm), in-sample on 733a. Neither side is wider than what was observed.',
    validated: SOH_BOX,
    remedy: 'Five or more starts after 8 h of rest at 21 °C or warmer give a commissioning baseline, which replaces it.', date: '2026-11-20',
  },
  'eol-trend': {
    value: EOL_RATIO, unit: 'hi/lo ratio', kind: 'design',
    citation: 'End of life is shown only as a range: Estimated if hi/lo <= 3, Rough if <= 10, else withheld (plan B1.5). Day means give +51.8 ± 34.6 %/yr (t 1.49, 14 days): withheld today.',
    remedy: 'More months of starts after 8 h of rest.', date: DATE,
  },
  'projection-method-error': {
    value: PROJECTION_RMS_V, unit: 'V RMS', kind: 'data-fit',
    citation: '6-hour EMA-slope projection on 733a: 8.7 mV RMS, bootstrap 95 % [5.83, 11.28] (B2.1, ocv.projectionRms; the study rounded it to [5.6-11.4]), bias -5.4 mV, n = 10, in-sample (the horizon was chosen on the same rests). The published band is per rest: the one-sided 95 % chi-square bound on the RMS of this battery\'s own comparable rests, floor 23 mV (ocvProjection.ts).',
    n: 10, fixture: `${DATASET} rests.json`, metric: 'ocv.projectionRms', validated: OCV_BOX,
    remedy: 'Wait for the measured 12-hour reading.', date: DATE,
  },
  'cdr-method-error': {
    value: 0.131, unit: 'V (one-sided, reads high)', kind: 'data-fit',
    citation: 'B3.1: the CDR three-window formula against the C20 12-hour truth on 733a\'s primary rests, on B2.1\'s backtest points (no current, so wakes stay inside the windows): +130.3 mV on #78 (raw; B2.1\'s only raw answer), +90.7 / +103.7 mV on #50 / #78 at 25 °C, rounded up to 131 mV (ocvQuality.CDR_METHOD_ERROR_V). All three come from contaminated windows (#78 wakes inside window 0, #50 inside window 1). On the app\'s own points (restPointsFrom, loads left out) the CDR rows answer NONE of the 13 primary rests (8 refused by the board\'s guard, 5 load-excluded), so 131 mV is a bound kept from those windows, not the error of an accepted answer. The cap single-observation keeps the row Rough.',
    n: 3, fixture: 'backtest/441d644f733a_20260929_20261020', metric: 'ocv.cdrMethodErrorMax', validated: OCV_BOX,
    remedy: 'Wait for the measured 12-hour reading.', date: '2026-10-21',
  },
  'fit-method-error': {
    value: 'ocvQuality.FIT_METHOD_ERROR_MV', unit: 'mV by hours of data (one-sided, reads high)', kind: 'data-fit',
    citation: 'B3.1: 1.25 x max(fit - V12 at 25 °C) for the power-law, stretched and single-exponential fits at 65 min, 2, 4, 6, 8, 10 and 11 h of data, on the 10 733a primary rests with a C20 25 °C truth, rounded up. Each cell is the LARGER of two derivations: B2.1\'s backtest points and the app\'s points (restPointsFrom, loads and the 30 min after each left out; D54), so no cell is narrower than either. The single exponential\'s small negative errors give a 1-3 mV upper side.',
    n: 10, fixture: 'backtest/441d644f733a_20260929_20261020', metric: 'ocv.fitMethodErrorMax', validated: OCV_BOX,
    remedy: 'Wait for the measured 12-hour reading.', date: '2026-10-21',
  },
};

/**
 * Assumption and datasheet-typical entries: the batch report's "unvalidated"
 * list. Pinned 'removed' by the ratchet: relabelling one as data-fit or as a
 * datasheet maximum drops it from the list.
 */
export const UNVALIDATED_IDS: readonly ProvenanceId[] =
  PROVENANCE_IDS.filter((id) => UNVALIDATED_KINDS.includes(PROVENANCE[id].kind));

/**
 * Entries that carry a validated box (C11). Pinned 'removed' by the ratchet:
 * dropping `validated:` from an entry removes `outside-validated-domain` for
 * every figure that uses it.
 */
export const VALIDATED_BOX_IDS: readonly ProvenanceId[] =
  PROVENANCE_IDS.filter((id) => PROVENANCE[id].validated != null);

/** Does this device have its own parked-offset regression (C10)? */
export function inOffsetFit(deviceId: string | null | undefined): boolean {
  return deviceId != null && (OFFSET_BOX.devices ?? []).includes(deviceId);
}
