/**
 * Internal resistance, CCA, state of health and end of life. Split verbatim
 * out of estimation.ts (B0.2 SEAMS); estimation.ts re-exports everything
 * here, so importers keep the barrel path.
 *
 * B3.3 (ALG-SOH, plan section 6 with amendments C2, C3, C4, C11, C16, C17,
 * C18, C27, C29, C35 and decisions D12-D18, D22, D51, D53):
 *  - the SoC gate compares CHARGES, each at its own temperature and the
 *    crank's, from an anchor less its settling bound (SOH-5, OCV-7, C3);
 *  - cold, implausible-temperature and data-quality refusals (SOH-5, TEM-1);
 *  - the headline is the newest 10 rested starts of one capture segment, with
 *    a rank interval that sets the band (SOH-7, SOH-8, C17, D12, D13);
 *  - no rating, no grade (SOH-9, D16); one resistance everywhere (SOH-14);
 *  - provisional figures from soft sources only, Rough below the gate (SOH-12,
 *    C18, D53). The end-of-life slope moved to wearTrend.ts (SOH-11).
 */

import { CFlag, Chemistry, measuredRInt } from '../device/contract';
import type { CrankEvent } from '../device/contract';
// Type only: crankQuality imports partlyRecorded from here, so a value import would be a cycle.
import type { CrankVerdict } from './crankQuality';
import { lostClassFromFlags } from '../device/codec';
import {
  CRANK_FLOOR_V,
  isChemistry,
  OCV_CHEMISTRIES,
  socFromOcvChecked,
  SETTLED_REST_S,
} from './chemistry';
import { MAX_OCV_SEED_AGE_S, MIN_REST_V } from './socEstimation';
import { DQ_POLICY, isDqKind, type DqAnnotation, type DqKind } from './dataQuality';
import { cdrCurveUncertainty, crankRTerms, medianInterval, settlingBoundV, sohTerms, type SohTermArgs } from './bands';
import { qualify, type Cap, type Qualified, type Term } from './qualifier';
import { appSegment, isUncheckedSegment } from './firmwareTimeline';
import { LEARNED_REF_HIGH_MAX, RESTART_R_BIAS, SOC_R_EFFECT } from './provenance';
import { ROLLUP_PARKED_N, type RestClass } from './restClass';
import {
  CCA_DERATE, CCA_DERATE_PLAUSIBLE, SOH_CUTOFF_V, SOH_REFERENCE_V, cdrTempFactor,
  ratioFromSoh, sohFromRatio, sohRTerm, sohScaledR,
} from './sohReference';

export {
  CCA_DERATE, CCA_DERATE_PLAUSIBLE, SOH_CUTOFF_V, SOH_REFERENCE_V, cdrTempFactor,
  ratioFromSoh, sohFromRatio, sohRTerm, sohScaledR,
};
export type { RestClass };

/* ------------------------------------------------------------------ *
 * Internal resistance and CCA
 * ------------------------------------------------------------------ */

/**
 * How much a single crank's resistance can be trusted, as a fraction.
 *
 * ⚠️ MEASURED, NOT CHOSEN. Luke's board recorded four cranks on 2026-09-29 on
 * one battery in one day. Back to back - two starts SIX SECONDS apart, same
 * battery, same temperature - the figures agreed to 0.6%, which is the real
 * repeatability of the measurement. Across the day, as the engine bay went
 * 46.5 -> 53.1 -> 37.2 degC and peak starter draw varied 4.3%, they spread
 * 6.1%. An OLS regression of V on I across the onset, which is immune to
 * baseline error by construction, still left 5.5% - so this is the measurement
 * and the car, not an artifact we can filter away.
 *
 * ⚠️ AND IT IS WHY THE SCREEN STOPPED PRINTING FOUR SIGNIFICANT FIGURES. Luke
 * reported "for 3 cranks, 3 different numbers were used". Three numbers within
 * 6% IS the measurement working; presenting them as 4.848 / 4.972 / 5.144
 * implied a precision the method does not have, so the disagreement read as a
 * fault. A stated uncertainty is the honest form of the same data.
 */
export const CRANK_R_UNCERTAINTY = 0.05;

/**
 * How long cranks must be spread over before a resistance line means wear.
 *
 * ⚠️ 30 DAYS BECAUSE THE SIGNAL HAS TO CLEAR THE NOISE. A crank resistance
 * carries about CRANK_R_UNCERTAINTY of scatter from temperature and from how
 * hard each individual start happened to be. A healthy lead-acid battery adds
 * single-digit percent of resistance over a YEAR, so any window short enough
 * that wear is smaller than the scatter draws a line that is pure noise - and
 * a rising line is what people act on. Luke's four starts spanned 30 minutes
 * and rose 6%, which is entirely within the scatter and read as a failing
 * battery. (The published wear trend itself now needs 90 days: wearTrend.ts.)
 */
export const WEAR_TREND_MIN_DAYS = 30;

/**
 * Internal resistance from a crank event, in ohms.
 *
 * Valid only because this hardware samples voltage and current SIMULTANEOUSLY
 * (ADS131M02). On a monitor that multiplexes one ADC between the two channels,
 * the sample skew during a 200 A/ms current slew produces a phase error that
 * swamps the measurement.
 *
 * ⚠️ THIS IS THE ONE RESISTANCE (SOH-14). The headline, the method rows, the
 * resistance chart and the wear trend all use it, normalised with the CDR
 * curve. The board's own r_int (which from 0.31 subtracts the pre-crank
 * current) is shown as its own labelled row, never in its place.
 *
 * ⚠️ EXCEPT FOR A LOADED START (loadedStart, OPEN_WORK E34): there the R is the
 * board's dI-from-pre-load measurement, dV / (I_pre - i_at_vmin), which is its
 * r_int. Every other start keeps dV / |i_at_vmin|: the board's r_int changed
 * definition at 0.31 (rev 3) and the app's figure did not, which is why revs 2
 * and 3 pool in segment B (firmwareTimeline APP_R_SEGMENT, +0.07 %). Taking
 * the pre-load for every start would move every 0.31+ figure and step that
 * segment; a 10-19 A load divided into the dip instead understates R by 1-2 %.
 */
export function internalResistance(
  e: Pick<CrankEvent, 'vRest' | 'vMin' | 'iPeak'> & Partial<Pick<CrankEvent, 'iAtVmin' | 'flags' | 'rInt' | 'uptimeMs'>>
    & Pick<CrankMarks, 'prevStartGapS'>,
): number | null {
  // ⚠️ A PARTLY RECORDED RECORD HOLDS NO DIP OF ITS OWN (partlyRecorded): its v_rest and v_min were read
  // part-way through the event, so dV / dI is not this battery's resistance (1c8f5733cfae, 2026-11-10 15:50,
  // gave 0.44 mOhm against the 5.2 mOhm of the start 2.25 s before it).
  if (partlyRecorded(e)) return null;
  // E34: dI from the current already flowing (loadedStartCheck derived it from r_int), never dV / i_at_vmin.
  const loaded = loadedStartCheck(e);
  if (loaded.loaded) return loaded.rOhm;
  const dV = e.vRest - e.vMin;
  // ⚠️ iAtVmin, NOT iPeak, WHENEVER THE DEVICE REPORTS IT. dV is the sag AT THE
  // VOLTAGE MINIMUM; iPeak is the largest draw of the whole crank, latched by a
  // separate argmin at some other instant. Dividing one by the other is a ratio
  // of two unrelated moments, which is exactly the fiction a simultaneous-
  // sampling ADC exists to prevent - the firmware was corrected for this and
  // the app was left doing it. iAtVmin is the current from the same conversion
  // that produced vMin; iPeak remains the fallback for contract-v1 devices,
  // which do not send one.
  const i = e.iAtVmin ?? e.iPeak;
  // ⚠️ A START DRAWS CURRENT OUT OF THE BATTERY (negative here). This took
  // |i|, so the 10-18 front-end fault on 733a (#79-84: current pinned at the
  // +1200 A rail INTO the battery, voltage flat, no recovery tail) became six
  // "cranks" at 0.64-0.72 mOhm - a seventh of every real start - on the
  // resistance chart, the crank list and the crank screen. The firmware's
  // CrankGate also tests |i| (data review 2026-10-20 4.2). No record in the
  // cloud carries PRE_SIGN_FIX, and only #79-84 have i >= 0.
  if (!(i < 0)) return null;           // not a discharge, so not a start
  const dI = -i;
  if (dI < 20 || dV <= 0) return null; // not a real crank
  return dV / dI;
}

/**
 * A recorded "crank" whose current at the voltage minimum flowed INTO the
 * battery: not a start at all (the 10-18 front-end fault on 733a, #79-84).
 * internalResistance refuses it; screens and the alert pass say why instead
 * of a bare dash or a "failed to start".
 *
 * ⚠️ POSITIVE CURRENT, NOT "NOT NEGATIVE" (round-2 review). A record migrated
 * from before the current-sign fix (PRE_SIGN_FIX) carries NO current - NaN on
 * the board, 0 / null on the wire - and is not evidence of a fault.
 */
export function notAStart(e: Pick<CrankEvent, 'iPeak'> & Partial<Pick<CrankEvent, 'iAtVmin' | 'flags'>>): boolean {
  if (e.flags != null && (e.flags & CFlag.PRE_SIGN_FIX)) return false;
  const i = e.iAtVmin ?? e.iPeak;
  return Number.isFinite(i) && i > 0;
}

/** What a screen says about one (notAStart). */
export const NOT_A_START_TEXT =
  'Not a start: the current sensor read current flowing into the battery, not out of it - a fault in the monitor, so no resistance is taken from it.';

/**
 * The LOST_LOG2 class (crank flags bits 12-15, codec.lostClassFromFlags) from which a record is PARTLY
 * RECORDED: class 10 is 512-1023 lost conversions, about 0.13 s at the shipping 3906 SPS, and a start's
 * whole fall to its minimum takes about 0.05-0.1 s, so a record missing that much may not hold its dip at all.
 * (The rate: firmware release/0.46.0 src/CrankRecord.h, kAdcPeriodUs = 256, one conversion per 256 us.)
 *
 * ⚠️ MEASURED, NOT CHOSEN. Across every stamped crank in the database (2026-11-10): every real start is
 * class 3-5 (4-31 lost) except 733a #106 (2026-10-28, flags 0x84c6, class 8: 128-255 lost), which is a
 * complete, normal start (976 pre-trigger points, v_min 8.02 V, -862 A) and the worst complete record.
 * 1c8f5733cfae's 2026-11-10 15:50 #13 (flags 0xd44e) is class 13 (4096-8191 lost) and the only record at
 * class 9 or above. The firmware's sampler task writes each finished crank to flash itself (finishCrank,
 * then Store.saveCrank) and takes no conversions for about 1.6 s after every start; a second starter-size
 * draw 2.25 s after #12 fell inside that blind window, so #13 holds only the tail of the event and its
 * catch: "rest" 11.44 V at -133 A, a "dip" of 11.38 V, -146 A. 10 sits between the worst complete record
 * and that one. A HIGHER VALUE IS LOOSER (fixtures/guardRatchet.lock.json).
 *
 * ⚠️ THAT CAUSE IS #13'S, AND IT IS INFERRED, NOT CHECKED: nothing here tests that a previous start came just
 * before a record. Other firmware paths can lose 512+ conversions too (the console sampler stopping and
 * starting, an ADC re-init, a flash or I2C stall), so what a screen says (PARTLY_RECORDED_TEXT, the
 * 'partly-recorded' hint) names no cause.
 */
export const PARTLY_RECORDED_MIN_LOST_CLASS = 10;

/**
 * A record the monitor captured only part of (PARTLY_RECORDED_MIN_LOST_CLASS): its rest, dip, current,
 * resistance and CCA are not measurements of the event it recorded. It was still a starter-size draw, so it
 * stays listed and is shown as "Partly recorded", never graded. Only a stamped record (capture revision
 * non-zero, firmware 0.34.0+) reports LOST_LOG2: an unstamped record or one with no flags is never partly
 * recorded on this evidence.
 */
export function partlyRecorded(e: { flags?: number | null }): boolean {
  const cls = lostClassFromFlags(e.flags);
  return cls != null && cls >= PARTLY_RECORDED_MIN_LOST_CLASS;
}

/** What a screen says about one (partlyRecorded). */
export const PARTLY_RECORDED_TEXT =
  'Partly recorded: the monitor missed part of this event, so its dip, current and resistance are not measurements of this start.';

/* ------------------------------------------------------------------ *
 * Loaded starts (OPEN_WORK E34)
 * ------------------------------------------------------------------ */

/**
 * ⚠️ A LOADED START: A REST_UNCERTAIN START WHOSE ONLY FLAW IS A STEADY LOAD BEFORE THE STARTER. This loosens the
 * 'rest-uncertain' refusal, with Chris's approval (OPEN_WORK E34, 2026-11-11: "go ahead and make the fix"), and only
 * as far as the evidence below reaches.
 *
 * The firmware sets REST_UNCERTAIN in finishCrank (src/Sampler.cpp) for either of two reasons:
 *  (a) under 10 s (kRestSettleMs) since the rest tracker last went quiet - a boot, or the end of the previous crank.
 *      The battery was still recovering, so the dip is measured against a voltage that was still moving;
 *  (b) restWindowLoaded: the earliest quarter of the 250 ms pre-window carried |mean current| > 5 A
 *      (RestWindow.h kMaxRestAmps) - something was already drawing current when the starter engaged.
 * (b) alone does not spoil the resistance. From firmware 0.31 the board takes dI from the pre-crank current
 * (crank::dipResistance, audit item 12): r_int = (v_rest - v_min) / (I_pre - i_at_vmin). The load already flowing is
 * subtracted from the dip's current instead of being counted in it, and I_pre is recovered exactly as
 * i_at_vmin + (v_rest - v_min) / r_int (preCrankCurrent).
 *
 * WHAT ADMITS ONE (loadedStartCheck) - every condition, or it stays refused 'rest-uncertain' exactly as before:
 *  - REST_UNCERTAIN, and none of NO_START, CURRENT_CLIPPED, PRE_SIGN_FIX, partly recorded, or not a start;
 *  - the previous crank on the same board (by time, any battery) more than LOADED_START_MIN_GAP_S earlier, or none on
 *    record (CrankMarks.prevStartGapS; not determined = refused);
 *  - the capture uptime known and more than LOADED_START_MIN_UPTIME_S, so neither settle timer (10 s after a boot or
 *    after a crank) can have set the flag;
 *  - the board's r_int finite and positive, and the derived I_pre a DISCHARGE of more than LOADED_START_MIN_PRELOAD_A,
 *    which confirms the load test was the cause. A positive I_pre is not a load: it is what an r_int taken against
 *    i_peak instead of i_at_vmin gives (|i_peak| - |i_at_vmin|), so it is refused. Before 0.31 r_int took no pre-load
 *    and I_pre comes out about 0 A, so no start from that firmware is admitted.
 *
 * THE EVIDENCE (production, 2026-11-11):
 *  - 1c8f5733ce4a, "Silverback Corolla" (2021 Toyota Corolla, firmware 0.46.0, zeroed 11-10 at 27 °C). Both starts carry
 *    REST_UNCERTAIN (flags 0x444e) with 18.8 A and 10.6 A in the earliest quarter of the pre-window.
 *    #1 (11-10 19:03:57 CST): v_rest 12.229, v_min 9.331, i_at_vmin -774 A, r_int 3.834 mOhm at 34.25 °C, I_pre -18.0 A.
 *    #2 (19:36:18 CST): 12.530, 9.426, -811 A, r_int 3.879 mOhm at 44.31 °C, I_pre -10.6 A.
 *  - 441d644f733a: 75 clean starts fit r = 5.695 - 0.0102 T mOhm, residual sd 2.5 %. Its REST_UNCERTAIN starts more
 *    than 120 s after the previous start sit inside that scatter (-3.3, -0.5, +3.3, +0.3, -3.0, +2.5, +5.2 %; their
 *    pre-loads 5-8 A). Its re-crank 6 s after an attempt (#2, 09-28 18:42, r_int 4.877 mOhm) reads -6.5 %, outside it.
 * The Corolla's loads (10-19 A) go past that evidence (5-8 A), so any health figure that includes a loaded start is
 * capped Estimated (qualifier cap 'loaded-start'), and its charge is never read off its own loaded v_rest
 * ('loaded-no-anchor'). A HIGHER VALUE OF ANY OF THE THREE IS STRICTER (fixtures/guardRatchet.lock.json).
 */
export const LOADED_START_MIN_GAP_S = 120;
/** The capture uptime a loaded start needs, seconds (CrankEvent.uptimeMs / 1000): more than the 10 s settle timer by far. */
export const LOADED_START_MIN_UPTIME_S = 120;
/** The pre-load a loaded start needs, amps out of the battery: RestWindow.h kMaxRestAmps, the firmware's own load test. */
export const LOADED_START_MIN_PRELOAD_A = 5;

/**
 * The current already flowing when the starter engaged, amps (negative = out of the battery), recovered from the
 * board's r_int: I_pre = i_at_vmin + (v_rest - v_min) / r_int. null without a measured r_int, an i_at_vmin or a dip,
 * or from a partly recorded record. Before firmware 0.31 r_int took no pre-load, so this reads about 0 A there.
 */
export function preCrankCurrent(
  e: Pick<CrankEvent, 'vRest' | 'vMin'> & Partial<Pick<CrankEvent, 'iAtVmin' | 'rInt' | 'flags'>>,
): number | null {
  if (partlyRecorded(e)) return null;
  const r = measuredRInt(e.rInt);
  const i = e.iAtVmin;
  const dV = e.vRest - e.vMin;
  if (r == null || i == null || !Number.isFinite(i) || !(dV > 0)) return null;
  const pre = i + dV / r;
  return Number.isFinite(pre) ? pre : null;
}

/** What loadedStartCheck reads: the record, and the one app-only mark it needs. */
export type LoadedStartInput = Pick<CrankEvent, 'vRest' | 'vMin' | 'iPeak'>
  & Partial<Pick<CrankEvent, 'iAtVmin' | 'flags' | 'rInt' | 'uptimeMs'>> & Pick<CrankMarks, 'prevStartGapS'>;

/**
 * Whether a crank is a loaded start, and if not, why its REST_UNCERTAIN stands. `rOhm` is the board's r_int, which is
 * dV / dI with dI = I_pre - i_at_vmin. The reasons, most specific first: 'not-flagged' (no REST_UNCERTAIN);
 * 'condemned' (no start, clipped, pre-sign-fix, partly recorded, not a start, or no real dip); 're-crank' (the previous
 * crank LOADED_START_MIN_GAP_S or less before); 'fresh-boot' (uptime LOADED_START_MIN_UPTIME_S or less); 'uptime-unknown';
 * 'gap-unknown' (prevStartGapS not determined); 'no-preload' (no measured r_int, or I_pre not a discharge of more than
 * LOADED_START_MIN_PRELOAD_A).
 */
export type LoadedStartCheck =
  | { loaded: true; preloadA: number; dIA: number; rOhm: number }
  | { loaded: false; why: 'not-flagged' | 'condemned' | 'uptime-unknown' | 'gap-unknown' | 'no-preload' }
  | { loaded: false; why: 're-crank'; gapS: number }
  | { loaded: false; why: 'fresh-boot'; uptimeS: number };

export function loadedStartCheck(c: LoadedStartInput): LoadedStartCheck {
  const f = c.flags ?? 0;
  if (!(f & CFlag.REST_UNCERTAIN)) return { loaded: false, why: 'not-flagged' };
  if ((f & (CFlag.NO_START | CFlag.CURRENT_CLIPPED | CFlag.PRE_SIGN_FIX)) || partlyRecorded(c) || notAStart(c)) {
    return { loaded: false, why: 'condemned' };
  }
  const gap = c.prevStartGapS;
  if (gap != null && Number.isFinite(gap) && gap <= LOADED_START_MIN_GAP_S) return { loaded: false, why: 're-crank', gapS: gap };
  const up = c.uptimeMs;
  const upKnown = up != null && Number.isFinite(up) && up > 0;
  if (upKnown && up <= LOADED_START_MIN_UPTIME_S * 1000) return { loaded: false, why: 'fresh-boot', uptimeS: up / 1000 };
  if (!upKnown) return { loaded: false, why: 'uptime-unknown' };
  if (gap === undefined || (gap !== null && !Number.isFinite(gap))) return { loaded: false, why: 'gap-unknown' };
  const pre = preCrankCurrent(c);
  const r = measuredRInt(c.rInt);
  if (pre == null || r == null || !(pre < -LOADED_START_MIN_PRELOAD_A)) return { loaded: false, why: 'no-preload' };
  const dI = (c.vRest - c.vMin) / r;
  // internalResistance's own "not a real crank" floor, on the change in current.
  if (!(dI >= 20)) return { loaded: false, why: 'condemned' };
  return { loaded: true, preloadA: pre, dIA: dI, rOhm: r };
}

/** A loaded start (loadedStartCheck): its R is shown and graded; its charge comes from a rested anchor only. */
export function loadedStart(c: LoadedStartInput): boolean {
  return loadedStartCheck(c).loaded;
}

/**
 * Seconds from the previous crank record on the same board to each crank (CrankMarks.prevStartGapS), by time and
 * whatever battery each was stamped to. `deviceCranks` must be EVERY crank of the board (DB.listCranks with no
 * battery). null: no earlier crank on record. ABSENT (undefined): not determined - the crank has no time, or some
 * crank of the board has none and could be the previous one. A crank at the same second under another seq is a
 * previous crank 0 s before. Pure.
 */
export function withStartGaps<T extends Pick<CrankEvent, 'seq' | 'epochS'>>(
  cranks: readonly T[], deviceCranks: readonly { seq: number; epochS: number | null }[],
): (T & Pick<CrankMarks, 'prevStartGapS'>)[] {
  const placed = (t: number | null | undefined): t is number => t != null && Number.isFinite(t);
  const unplaced = deviceCranks.some((o) => !placed(o.epochS));
  const sorted = deviceCranks.filter((o) => placed(o.epochS)).slice().sort((a, b) => a.epochS! - b.epochS!);
  return cranks.map((c) => {
    let gap: number | null | undefined;
    if (!placed(c.epochS) || unplaced) gap = undefined;
    else {
      // The first index whose epoch is after this crank's; walk back past the crank itself.
      let lo = 0;
      let hi = sorted.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m].epochS! <= c.epochS) lo = m + 1; else hi = m; }
      gap = null;
      for (let k = lo - 1; k >= 0; k--) {
        const o = sorted[k];
        if (o.seq === c.seq && o.epochS === c.epochS) continue;
        gap = c.epochS - o.epochS!;
        break;
      }
    }
    return { ...c, prevStartGapS: gap };
  });
}

/**
 * Internal resistance falls as a battery warms, so a resistance measured on a
 * hot afternoon and one measured at dawn are not comparable until both are
 * normalised. Arrhenius form with beta ~= 1500 K.
 *
 * ⚠️ REJECTED BY THIS BATTERY'S DATA (D14, B3.3) and shown only as a labelled
 * comparison: on 733a's 68 admitted starts it scatters 13.7 % against 2.5 %
 * for the CDR curve, and 11.5 % against 2.4 % on starts after 8 h or more of
 * rest. It assumes about 1.5 %/°C where the data show under 0.2 %/°C at
 * 21-67 °C. Every figure is normalised with resistanceAt25C_Cdr.
 */
export const R_TEMP_BETA_K = 1500;

export function resistanceAt25C(rMeasured: number, tempC: number): number {
  const T = tempC + 273.15;
  const T25 = 298.15;
  return rMeasured / Math.exp(R_TEMP_BETA_K * (1 / T - 1 / T25));
}

/** R0 normalised to 25 C using the CDR's piecewise gains (sohReference.cdrTempFactor; the primary curve, D14). */
export function resistanceAt25C_Cdr(rMeasured: number, tempC: number): number {
  const f = cdrTempFactor(tempC);
  return f > 0 ? rMeasured / f : rMeasured;
}

/**
 * The CDR curve's checked range (SOH-6, C11): its points were never compared
 * against data below 21 °C (the coldest valid crank is 21.25 °C) and the CDR
 * states no point between 25 and 60 °C beyond the line. Below 21 °C the
 * interval widens (bands.cdrCurveUncertainty) and the figure is capped Rough
 * (SOH_BOX); a commissioning baseline needs every crank inside 21-60 °C.
 */
export const CDR_CHECKED_MIN_C = 21;
export const CDR_CHECKED_MAX_C = 60;

/** CCA implied by a resistance. Pass the measured resistance and its temperature. */
export function ccaFromResistance(rOhm: number, tempC = 25, _chemistry: Chemistry = Chemistry.Flooded): number {
  if (rOhm <= 0) return 0;
  const r25 = resistanceAt25C_Cdr(rOhm, tempC);
  return Math.round(((SOH_REFERENCE_V - SOH_CUTOFF_V) * CCA_DERATE) / r25);
}

/**
 * SOH-9 / D17: the derate per chemistry. 0.42 for all four - there is no
 * chemistry-specific measurement, and a constant is not changed on no data.
 * DERATE_CHECKED says what each value rests on: the flooded figure is the
 * rule of thumb; the others are not checked at all, so a non-flooded battery
 * graded on a rating gets the caption "reference not checked for <chem>" and
 * the cap outside-validated-domain (sohTerms).
 */
export const CCA_DERATE_BY_CHEM: Readonly<Record<Chemistry, number>> = Object.freeze({
  [Chemistry.Flooded]: CCA_DERATE, [Chemistry.AGM]: CCA_DERATE, [Chemistry.EFB]: CCA_DERATE, [Chemistry.Gel]: CCA_DERATE,
});
export const DERATE_CHECKED: Readonly<Record<Chemistry, 'rule of thumb' | null>> = Object.freeze({
  [Chemistry.Flooded]: 'rule of thumb', [Chemistry.AGM]: null, [Chemistry.EFB]: null, [Chemistry.Gel]: null,
});

/**
 * The 25 °C resistance a healthy new battery of this rating should show.
 * `derate` exists so the sensitivity band can be computed at other plausible
 * values of the rule-of-thumb constant; without it the chemistry's entry in
 * CCA_DERATE_BY_CHEM applies (0.42 for all four, D17).
 */
export function expectedNewResistance(
  ratedCca: number, chemistry: Chemistry = Chemistry.Flooded, derate?: number,
): number {
  const d = derate ?? (isChemistry(chemistry) ? CCA_DERATE_BY_CHEM[chemistry] : CCA_DERATE);
  return ((SOH_REFERENCE_V - SOH_CUTOFF_V) * d) / Math.max(1, ratedCca);
}

/**
 * The one SOH formula: clamp(2 - R25 / R_ref, 0, 1) - linear in resistance,
 * 100 % at R_ref, 0 % at twice it (sohReference.sohFromRatio). Identical to
 * est::sohRatioPct in the firmware from 0.40.0 (which returns percent).
 *
 * ⚠️ UNTIL 0.40.0 BOTH SIDES PUBLISHED THE D3 RATIO clamp(R_ref / R25, 0, 1),
 * the CCA ratio the industry's 65 % replace line is stated in. The lines below
 * are restated at the same resistance, so a battery crosses them exactly where
 * it did; only the number printed beside them moved (Lukesmobile 70.3 % ->
 * 57.7 % at 5.163 mOhm, 625 CCA). A per-battery baseline still cancels the
 * derate: R25 / R_ref is the same ratio either way.
 */
export function sohFromResistance(resistance25: number, rRef: number): number {
  return sohFromRatio(resistance25 / Math.max(1e-6, rRef));
}

export function sohSensitivity(
  resistance25: number, ratedCca: number, chemistry: Chemistry = Chemistry.Flooded,
): { lo: number; hi: number } {
  return {
    lo: sohFromResistance(resistance25, expectedNewResistance(ratedCca, chemistry, CCA_DERATE_PLAUSIBLE.lo)),
    hi: sohFromResistance(resistance25, expectedNewResistance(ratedCca, chemistry, CCA_DERATE_PLAUSIBLE.hi)),
  };
}

/* ------------------------------------------------------------------ *
 * The admission gate
 * ------------------------------------------------------------------ */

/**
 * The CDR's own admission gate for a resistance health measurement:
 * SOC > 70 %, temperature > 0 C, taken on a crank after a real rest.
 *
 * ⚠️ A HALF-FLAT BATTERY HAS A GENUINELY HIGHER INTERNAL RESISTANCE, AND THAT
 * IS NOT DEGRADATION. Without this gate a discharged battery is scored as a
 * worn one, and the number looks entirely reasonable. Measured on Millennium
 * Falcon: its three real starts rested at 12.03-12.07 V - 19-28 % charge on
 * the current (BCI) flooded curve, where 70 % is 12.41 V - and produced R0
 * near 9.5 mOhm against an expected-new 3.5 mOhm. Scored as health that is a
 * dead battery; gated as the CDR specifies it is simply not a valid sample.
 *
 * ⚠️ THE GATE COMPARES CHARGES, NOT VOLTS (SOH-5, OCV-7, C3). Each reading is
 * turned into a charge at its own temperature: the crank's v_rest at the
 * crank's, and a rested anchor - less its settling bound, because a reading
 * 4-12 h after the stop reads 79-165 mV high - at the LOWER of the two charges
 * its own temperature and the crank's give, so neither temperature can lift
 * it. The crank is admitted when the larger charge reaches 70 %.
 *
 * The CDR's two other conditions: Temp > 0 C is enforced ('too-cold', D15);
 * the 8 h rest decides the HEADLINE set (restClass.ts), not admission.
 */
export const MIN_SOC_FOR_SOH = 0.70;

/** D15: a crank at or below this board temperature is refused ('too-cold'), the CDR's "Temp > 0 °C". */
export const TOO_COLD_C = 0;
/**
 * SOH-5: a crank more than this far from the median logged temperature in
 * the 10 minutes before it is refused ('temp-implausible'). Over 67 admitted
 * 733a cranks crank minus pre-crank temperature has median 0.4 °C and maximum
 * 11.06 °C (the +16.4 °C heat soak peaks 18 min after a stop); 15 °C clears it.
 */
export const TEMP_IMPLAUSIBLE_C = 15;
/** ...judged only on at least this many log rows in [t - PRE_TEMP_WINDOW.fromS, t - PRE_TEMP_WINDOW.toS]. */
export const TEMP_IMPLAUSIBLE_MIN_ROWS = 5;
export const PRE_TEMP_WINDOW = Object.freeze({ fromS: 600, toS: 5 });

/**
 * CFlag bit 6, SAMPLES_LOST: the firmware (0.28+) sets it when the sampler
 * dropped conversions inside the crank, so the waveform and r_int were taken
 * with gaps. Older boards never set it and the app reads 0.
 *
 * ⚠️ LOCAL CONSTANT UNTIL contract.ts GAINS CFlag.SAMPLES_LOST (another lane
 * owns contract.ts; the lead folds this into the enum at integration).
 */
export const CFLAG_SAMPLES_LOST = 0x40;

/*
 * ⚠️ SAMPLES_LOST NO LONGER REFUSES A CRANK (JS build 45, Chris 2026-10-02).
 * It refused one outright, and every crank since firmware 0.29 carries it, so
 * no new start could update health ("10 starts, none usable yet"). The flag
 * means AT LEAST ONE conversion was missed anywhere in the record - the
 * pre-trigger history included - out of thousands, and the count itself is
 * not on the wire (firmware BleWire.h), so the app cannot weigh it. The
 * evidence says the loss is small: Lukesmobile's cranks #14-#20, all flagged,
 * read r_int 5.18-5.37 mOhm, v_min 7.95-8.27 V and i_peak 837-869 A - as tight
 * as the unflagged #1-#13 (4.85-5.14 mOhm). And health is the MEDIAN of up to
 * ten cranks, so one crank with a real hole in it cannot move the figure. The
 * flag still shows on the crank (CFlag.SAMPLES_LOST) and in the method panel;
 * it is just not a reason to throw the measurement away.
 */

/**
 * APP-ONLY marks a caller attaches to a crank before grading it, the way
 * lib/tempHealth.ts already attaches tempFrozen. Never on the wire, never
 * stored (crank_events.capture_rev is the one stored copy of captureRev).
 */
export interface CrankMarks {
  /** SOH-7, restClass.restedStart. ABSENT = the caller did not classify (deprecated, see computeSoh). */
  restClass?: RestClass;
  /**
   * E45 (c): true on an 'unknown' restClass that can never become 'rested' (restClass.restUnknownIsFinal: the
   * record's REST_8H bit is clear). Still not rested - it enters no rested figure -
   * but it is DECIDED, so the commissioning baseline's decidedEarliest does not wait on it for ever. Absent = false.
   */
  restFinal?: boolean;
  /** Plan 4.3 capture revision (firmwareTimeline.captureRevFor). null = ambiguity window; absent = not determined. */
  captureRev?: number | null;
  /** TEM-1: kinds of the live annotations covering the crank (lib/tempHealth.ts markCrankContext). */
  dqKinds?: readonly DqKind[];
  /** SOH-5: median logged temperature over [t - 600, t - 5] s, and how many rows it came from. */
  preTempMedianC?: number | null;
  preTempRows?: number;
  /**
   * Where preTempMedianC came from: 'log' (the raw rows, above) or 'rollup'
   * (preCrankTempFromRollups, once the raw rows are pruned). Absent = 'log'.
   */
  preTempSource?: 'log' | 'rollup';
  /**
   * E34 (withStartGaps): seconds since the previous crank record on the same BOARD, by time, whatever battery it
   * was stamped to. null = none on record. ABSENT = not determined (the caller had not every crank of the board, or
   * one cannot be placed in time), and a REST_UNCERTAIN start is then never a loaded start (loadedStartCheck).
   */
  prevStartGapS?: number | null;
}

/** A crank with its app-only marks. */
export type GradedCrank = CrankEvent & CrankMarks;

/** The data-quality refusal a kind gives, or null when it does not touch a crank resistance. */
export type DqRefusalReason = 'dq-temperature' | 'dq-rail' | 'dq-setup' | 'dq-boot';

const DQ_SPECIFIC: Partial<Record<DqKind, DqRefusalReason>> = {
  RAIL: 'dq-rail', GROUND_TEST: 'dq-setup', INSTALL_CHANGE: 'dq-setup', BOOT_BURST: 'dq-boot',
};

/**
 * TEM-1: which refusal an annotation kind gives a crank inside it, derived
 * from DQ_POLICY so a kind plan 4.2 adds is refused without an edit here.
 * RAIL, GROUND_TEST / INSTALL_CHANGE (the measurement setup moved) and
 * BOOT_BURST have their own reasons; any other kind that excludes
 * 'temperature' is 'dq-temperature' (TEMP_FROZEN, TEMP_INVALID,
 * TEMP_STUCK_REPORTED, TEMP_ABSENT, INTERLEAVED, BENCH); any other that
 * excludes 'crank_r' is 'dq-setup'. Kinds that touch neither (time-only
 * CLOCK_SHIFTED / CLOCK_UNRELIABLE, MULTISTREAM_WINDOW, EARLY_FW_ERA, the
 * point kinds) refuse nothing here: they split fits and drop rows from
 * time-based statistics instead.
 */
export function dqRefusalFor(kind: DqKind): DqRefusalReason | null {
  const s = DQ_SPECIFIC[kind];
  if (s) return s;
  if (!isDqKind(kind)) return null;
  const p = DQ_POLICY[kind].purposes;
  if (p.includes('temperature')) return 'dq-temperature';
  if (p.includes('crank_r')) return 'dq-setup';
  return null;
}

/** The live annotations covering `epochS` whose kind refuses a crank resistance (TEM-1), sorted. Pure. */
export function dqKindsAt(anns: readonly DqAnnotation[], deviceId: string, epochS: number | null): DqKind[] {
  if (epochS == null || !Number.isFinite(epochS)) return [];
  const out = new Set<DqKind>();
  for (const a of anns) {
    if (a.device_id !== deviceId || a.retracted_at != null || !isDqKind(a.kind)) continue;
    if (a.from_s <= epochS && (a.to_s == null || a.to_s >= epochS) && dqRefusalFor(a.kind) != null) out.add(a.kind);
  }
  return [...out].sort();
}

/** SOH-5: median of the finite logged temperatures in [t - 600, t - 5] s, and how many there were. Pure. */
export function preCrankTemp(rows: readonly { epoch_s: number; temp_c: number | null }[], t: number): { medianC: number | null; n: number } {
  const xs = rows.filter((r) => r.epoch_s >= t - PRE_TEMP_WINDOW.fromS && r.epoch_s <= t - PRE_TEMP_WINDOW.toS
    && r.temp_c != null && Number.isFinite(r.temp_c)).map((r) => r.temp_c!).sort((a, b) => a - b);
  if (!xs.length) return { medianC: null, n: 0 };
  const m = xs.length >> 1;
  return { medianC: xs.length % 2 ? xs[m] : (xs[m - 1] + xs[m]) / 2, n: xs.length };
}

/** First index whose epoch_s is >= t (lower) or > t (upper), in rows sorted ascending by epoch_s. */
function boundOf(sorted: readonly { epoch_s: number }[], t: number, upper: boolean): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (upper ? sorted[m].epoch_s <= t : sorted[m].epoch_s < t) lo = m + 1; else hi = m;
  }
  return lo;
}

/**
 * Exactly the rows preCrankTemp reads - [t - PRE_TEMP_WINDOW.fromS, t - PRE_TEMP_WINDOW.toS] - cut by binary
 * search out of a log SORTED ascending by epoch_s with finite epochs (as DB.listSamples returns it), so
 * preCrankTemp(preCrankTempRows(rows, t), t) is preCrankTemp(rows, t) for every such log. F1: the fleet
 * refresh scanned the whole log once per crank (95 cranks x 87,000 rows on 733a). Change both together.
 * Pure.
 */
export function preCrankTempRows<R extends { epoch_s: number }>(sorted: readonly R[], t: number): readonly R[] {
  return sorted.slice(boundOf(sorted, t - PRE_TEMP_WINDOW.fromS, false), boundOf(sorted, t - PRE_TEMP_WINDOW.toS, true));
}

/**
 * SOH-5's fallback once the raw rows around a crank are pruned (the phone
 * keeps 14 days of raw rows, rollupAndPrune; the headline window is 45): the
 * hourly rollup temp_avg of the full hour before the crank's hour and of the
 * crank's own hour, each only at the parked cadence's row count or more
 * (ROLLUP_PARKED_N.min), whichever is NEARER the crank's own temperature.
 *
 * ⚠️ WITHOUT IT THE REFUSAL LAPSED (B3.3 review): a crank refused today as
 * temp-implausible was admitted 14 days later, with its spurious temperature
 * normalised into the headline median, and the headline moved with no new
 * data. An hour mean is coarser than the 10-minute median, so the NEARER of
 * the two hours is the one judged (the side that can only refuse less): over
 * 733a's 94 cranks with a temperature the nearer-hour gap is at most
 * 12.42 °C (#48) except #81 (16.42 °C, inside an INTERLEAVED window, so
 * refused as dq-temperature first) - IN-SAMPLE EVIDENCE against the same
 * 15 °C bar - while the previous hour alone reaches 27.5 °C on a real heat
 * soak (#54) and would refuse good cranks. It is weaker than the raw check (733a #4 and
 * #84, 22 and 17 °C off their 10-minute medians, sit within 15 °C of an
 * hour mean), so markCrankContext also keeps each verdict taken on raw rows,
 * for the session and as a TEMP_INVALID point row (round 3). The figures
 * above are pinned in __tests__/preTempRollupEvidence.test.ts.
 */
export function preCrankTempFromRollups(
  hours: readonly { hour_s: number; temp_avg: number | null; n: number }[], t: number, tempC: number | null,
): { medianC: number | null; n: number } {
  if (tempC == null || !Number.isFinite(tempC) || !Number.isFinite(t)) return { medianC: null, n: 0 };
  const h = Math.floor(t / 3600) * 3600;
  const ok = hours.filter((x) => (x.hour_s === h - 3600 || x.hour_s === h)
    && x.temp_avg != null && Number.isFinite(x.temp_avg) && x.n >= ROLLUP_PARKED_N.min);
  if (!ok.length) return { medianC: null, n: 0 };
  const near = ok.reduce((a, b) => (Math.abs(b.temp_avg! - tempC) < Math.abs(a.temp_avg! - tempC) ? b : a));
  return { medianC: near.temp_avg, n: near.n };
}

/**
 * Why a crank is not a health measurement. One variant per gate in
 * measurementRefusal, in the order the gates are checked, so the screen can
 * say which one the crank failed instead of printing one sentence for all of
 * them.
 */
export type MeasurementRefusal =
  | { reason: 'chemistry-unknown' }
  | { reason: 'dq-temperature'; kinds: DqKind[] }
  | { reason: 'temp-frozen' }
  | { reason: 'partly-recorded' }
  | { reason: 'no-start' }
  | { reason: 'rest-uncertain' }
  | { reason: 'current-clipped' }
  | { reason: 'dq-rail'; kinds: DqKind[] }
  | { reason: 'dq-setup'; kinds: DqKind[] }
  | { reason: 'dq-boot'; kinds: DqKind[] }
  | { reason: 'rest-too-low'; vRest: number }
  | { reason: 'no-temperature' }
  | { reason: 'too-cold'; tempC: number }
  | { reason: 'temp-implausible'; tempC: number; logMedianC: number; source?: 'rollup' }
  | { reason: 'below-soc-gate'; socPct: number }
  /**
   * E34: a loaded start (loadedStartCheck) with no rested anchor in the 12 h before it, or one whose temperature is
   * not a measurement. Its own v_rest was read under load, so its charge is unknown and the gate cannot be applied.
   * Its R is still shown. HARD: not in SOFT_REFUSALS, so no provisional figure reads it either.
   */
  | { reason: 'loaded-no-anchor' };

/**
 * The two refusals provisionalSoh may still read a figure from (SOH-12). E34: a LOADED start is no longer refused
 * 'rest-uncertain' (it is admitted, or refused for another reason); a re-crank, a fresh boot or an unknown uptime
 * still is, and stays soft as before. 'loaded-no-anchor' is not soft: with no charge known there is no charge term
 * to put on a provisional figure, and a part-discharged battery read as worn is the failure SOH-12 guards against.
 */
export const SOFT_REFUSALS: readonly MeasurementRefusal['reason'][] = ['rest-uncertain', 'below-soc-gate'];

/**
 * A rested-voltage anchor the SOC gate may prefer over a crank's own vRest -
 * typically an ocv_readings row (DB.listOcv mapped to this shape) or the
 * settled reading of the rest a crank ended (lib/crankAnchors.ts).
 */
export interface RestedAnchor {
  epochS: number;
  volts: number;
  /** The reading's own temperature, when the row had one: the gate converts at it (SOH-5). */
  tempC?: number | null;
  /** How long it had rested when read, when known: 12 h+ is the settled tier (history.ts). */
  restedS?: number | null;
  /** The log shows the board's temperature stuck at this reading's tempC (lib/tempHealth.ts). */
  tempFrozen?: boolean;
  /**
   * SOH-5: seconds since the engine stopped when read; the settling bound is
   * taken at it. Absent: restedS stands for it (the board's rest clock: it
   * restarted at every 0.5 A load before firmware 0.47.0, and from 0.47.0 a
   * short parked wake pauses it and is left out - quiet time either way, so it
   * is never longer than the true time).
   * The store's pre-crank LOG anchors (lib/crankAnchors.ts) carry the log's
   * parkedS here - time since the engine stop, B3.1's single rest clock - not
   * the board's rest clock (B5.3 corrected this comment).
   */
  clockS?: number | null;
  /**
   * The temperature is a measurement (B1.6 validity). Absent: tempC finite.
   * tempFrozen overrides it either way (anchorTempValid).
   */
  tempValid?: boolean;
}

/** Stored predictions are not true rests; never borrow a previous battery's anchor. */
export function qualifiedRestedAnchors(
  rows: { epoch_s: number; volts: number; rested_s: number | null; temp_c?: number | null }[],
  batteryStartS: number | null = null,
): RestedAnchor[] {
  return rows.filter((r) => Number.isFinite(r.epoch_s) && r.epoch_s > 0
    && Number.isFinite(r.volts) && (r.rested_s ?? 0) >= SETTLED_REST_S
    && (batteryStartS == null || r.epoch_s >= batteryStartS))
    .map((r) => ({
      epochS: r.epoch_s, volts: r.volts,
      ...(r.temp_c != null && Number.isFinite(r.temp_c) ? { tempC: r.temp_c } : {}),
      ...(r.rested_s != null && Number.isFinite(r.rested_s) ? { restedS: r.rested_s } : {}),
    }));
}

/**
 * Is an anchor's temperature a measurement (SOH-5)? Its own verdict, else a
 * finite tempC - and in EITHER case never when it is marked frozen or has no
 * finite tempC to convert at.
 *
 * ⚠️ tempFrozen OVERRIDES AN EXPLICIT tempValid: true (B3.3 review). Log
 * anchors (lib/crankAnchors) set tempValid from `tempC != null`, and
 * markFrozenAnchors marks the frozen ones afterwards; `tempValid ?? (...)`
 * let the explicit true win, so a frozen log anchor was converted at its
 * frozen temperature and the SOH-5 guard did nothing on that path.
 */
export function anchorTempValid(a: Pick<RestedAnchor, 'tempC' | 'tempValid' | 'tempFrozen'>): boolean {
  const own = a.tempValid ?? (a.tempC != null && Number.isFinite(a.tempC));
  return own === true && a.tempFrozen !== true && a.tempC != null && Number.isFinite(a.tempC);
}

/** An anchor with its clock and temperature verdict resolved. */
export type ResolvedAnchor = RestedAnchor & { clockS: number | null; tempValid: boolean };

/**
 * The newest rested-voltage anchor strictly before `epochS` and no more than
 * MAX_OCV_SEED_AGE_S (12 h) older, with its clock and temperature verdict
 * resolved, or null (SOH-5).
 *
 * ⚠️ R3 (field data 2026-10-06). A crank's own vRest is read with the key ON
 * (2-4 A for ignition/accessories) immediately before the crank, 140-200 mV
 * low on a morning start versus the battery actually sitting all night -
 * enough to put a genuinely ~85-90 % battery just under the 70 % SOC gate.
 * #21, #23, #29 and #35 (12.407 V -> "69.5 %", refused "under 70 %") were all
 * this: the board's own settled reading that same morning (12.5875 V) and the
 * log just before the crank (12.546 V) both say the battery was fine.
 *
 * ⚠️ ANCHORS UNDER 4 h ARE STILL NOT ANCHORS: one whose clock is known and
 * shorter than SETTLED_REST_S is skipped. A high reading days ago cannot
 * exonerate a battery discharged since, so the 12 h ceiling stays (a bound,
 * not proof that no load occurred between the rest and this crank).
 */
export function restedAnchorBefore(anchors: readonly RestedAnchor[], epochS: number | null): ResolvedAnchor | null {
  if (epochS == null || !Number.isFinite(epochS)) return null;
  let best: RestedAnchor | null = null;
  for (const a of anchors) {
    const age = epochS - a.epochS;
    if (!(age > 0 && age <= MAX_OCV_SEED_AGE_S) || !Number.isFinite(a.volts)) continue;
    const clock = a.clockS ?? a.restedS ?? null;
    if (clock != null && Number.isFinite(clock) && clock < SETTLED_REST_S) continue;
    if (!best || a.epochS > best.epochS) best = a;
  }
  if (!best) return null;
  const clockS = best.clockS ?? best.restedS ?? null;
  const tempValid = anchorTempValid(best);
  return { ...best, clockS: clockS != null && Number.isFinite(clockS) ? clockS : null, tempValid };
}

/**
 * DEPRECATED (C4): the anchor's volts only. Kept as a thin wrapper so the
 * batch-4 screens (vehicle/[id].tsx, history.ts) keep compiling; B4.1 removes
 * it. ⚠️ A bare volts value carries no temperature, so measurementRefusal
 * cannot convert it under SOH-5 and gates on the crank's own v_rest alone -
 * the strict direction. Pass restedAnchorBefore's result instead.
 */
export function restedVoltsBefore(anchors: readonly RestedAnchor[], epochS: number | null): number | null {
  return restedAnchorBefore(anchors, epochS)?.volts ?? null;
}

/** What the SoC gate computed (SOH-5 / C3). Charges are fractions 0..1. */
export interface SocGate {
  /** The crank's own v_rest at its own temperature. */
  socCrank: number | null;
  /**
   * The anchor less settlingBoundV(clock) at the LOWER of its own temperature
   * and the crank's (C3); null without an anchor, or when either conversion
   * is refused (an anchor whose temperature is not a measurement, or a bare
   * volts value with none).
   */
  socAnchor: number | null;
  /** max(socCrank, socAnchor). */
  soc: number | null;
  /** The settling bound subtracted from the anchor, volts (313 mV for an unknown clock). */
  boundV: number | null;
}

/**
 * The SoC the gate judges a crank on (SOH-5, OCV-7, C3). Requires a finite
 * crank temperature (measurementRefusal checks it first).
 *
 * C3 PROPERTY: never above today's gate, socFromOcv(max(anchorV, vRest), Tc):
 * the anchor is lowered by a non-negative bound, converted at a temperature
 * no warmer-reading than the crank's, and the OCV curve is monotone.
 */
export function sohSocGate(c: Pick<CrankEvent, 'vRest' | 'tempC'>, chem: Chemistry, anchor?: ResolvedAnchor | RestedAnchor | number | null): SocGate {
  const socCrank = socFromOcvChecked(c.vRest, chem, c.tempC, true);
  let socAnchor: number | null = null;
  let boundV: number | null = null;
  if (anchor != null && typeof anchor === 'object' && Number.isFinite(anchor.volts)) {
    const clock = anchor.clockS ?? anchor.restedS ?? null;
    boundV = settlingBoundV(clock != null && Number.isFinite(clock) ? clock / 3600 : null);
    const va = anchor.volts - boundV;
    const taValid = anchorTempValid(anchor);
    const atOwn = socFromOcvChecked(va, chem, anchor.tempC, taValid);
    const atCrank = socFromOcvChecked(va, chem, c.tempC, true);
    socAnchor = atOwn == null || atCrank == null ? null : Math.min(atOwn, atCrank);
  }
  const soc = socCrank == null ? socAnchor : socAnchor == null ? socCrank : Math.max(socCrank, socAnchor);
  return { socCrank, socAnchor, soc, boundV };
}

/**
 * The gate's first two temperature checks: a temperature the data-quality layer refuses ('dq-temperature'), then a
 * frozen sensor ('temp-frozen'). refusalCore runs them first; temperatureRefusal runs them alone.
 */
function tempMarkRefusal(c: GradedCrank): MeasurementRefusal | null {
  const dqTemp = (c.dqKinds ?? []).filter(isDqKind).filter((k) => dqRefusalFor(k) === 'dq-temperature');
  if (dqTemp.length) return { reason: 'dq-temperature', kinds: dqTemp };
  // ⚠️ A FROZEN SENSOR IS NO TEMPERATURE EITHER (data review 2026-10-20 5.1):
  // 733a read 19.625 C for 55 h through six drives, flagged valid, and fed
  // nine of the headline's ten cranks. lib/tempHealth.ts marks such cranks
  // from the log too, so a phone whose detectors have not run still refuses.
  if (c.tempFrozen) return { reason: 'temp-frozen' };
  return null;
}

/**
 * The gate's checks on the temperature reading itself, in order: none ('no-temperature'), at or below 0 °C
 * ('too-cold'), or too far from the log before it ('temp-implausible'). refusalCore runs them after the
 * resistance gates; temperatureRefusal runs them alone.
 */
function tempReadingRefusal(c: GradedCrank): MeasurementRefusal | null {
  // ⚠️ NO TEMPERATURE, NO GRADE. This read `c.tempC ?? 25`, which normalised a
  // crank from a board whose P3T1755 never answered as if it were a 25 C
  // crank - up to 1.55x wrong at -20 C - and published a health figure with
  // no qualifier change. The firmware gate (est::sohGate NoTemp) refuses the
  // same crank; so does this. Cranks that CAN be graded still are.
  if (c.tempC == null || !Number.isFinite(c.tempC)) return { reason: 'no-temperature' };
  // D15: the CDR's "Temp > 0 °C" and the firmware's Cold gate. The cold end of
  // the curve has never been checked on this hardware.
  if (c.tempC <= TOO_COLD_C) return { reason: 'too-cold', tempC: c.tempC };
  // SOH-5: a single spurious temperature read would be normalised in.
  const med = c.preTempMedianC;
  if (med != null && Number.isFinite(med) && (c.preTempRows ?? 0) >= TEMP_IMPLAUSIBLE_MIN_ROWS
      && Math.abs(c.tempC - med) > TEMP_IMPLAUSIBLE_C) {
    return c.preTempSource === 'rollup'
      ? { reason: 'temp-implausible', tempC: c.tempC, logMedianC: med, source: 'rollup' }
      : { reason: 'temp-implausible', tempC: c.tempC, logMedianC: med };
  }
  return null;
}

/**
 * The health gate's five temperature refusals (118-1), in its order: any of them means the crank is not normalised
 * to 25 °C on the crank screen. Not exportBuilder's private list of the same purpose: the archive's unadmitted
 * columns keep a sub-zero reading ('too-cold' is a measurement the CDR does not grade), and leave it out on purpose.
 */
export const TEMP_GATE_REFUSALS: readonly MeasurementRefusal['reason'][] = ['dq-temperature', 'temp-frozen', 'no-temperature', 'too-cold', 'temp-implausible'];

/**
 * The gate's verdict on a crank's TEMPERATURE alone (PR #118 review, 118-1): the first of its five temperature
 * checks that refuses (TEMP_GATE_REFUSALS, in the gate's own order), or null when the temperature passes all five.
 *
 * ⚠️ WHATEVER THE GATE'S FIRST REFUSAL IS. measurementRefusal stops at the first gate that fails, so a crank
 * refused earlier (an unknown chemistry, a clipped current, a rail, a rest too low to read) is never asked about
 * its temperature there. A figure normalised at the temperature - the crank screen's R25 - must still not use one
 * these checks refuse. The same two helpers as refusalCore, so the two cannot drift apart.
 */
export function temperatureRefusal(c: GradedCrank): MeasurementRefusal | null {
  return tempMarkRefusal(c) ?? tempReadingRefusal(c);
}

function refusalCore(
  c: GradedCrank, chemArg: unknown, anchor: ResolvedAnchor | RestedAnchor | number | null | undefined, skipSoft: boolean,
): MeasurementRefusal | null {
  // ⚠️ AN UNKNOWN CHEMISTRY REFUSES RATHER THAN GUESSING FLOODED. The old
  // narrowing defaulted anything that was not 0-3 to Flooded, which is how a
  // bare point-free filter over isMeasurementGrade quietly gated index 4+ on
  // the flooded curve while indices 1-3 were gated on AGM/EFB/Gel. undefined
  // keeps its documented Flooded default; a NUMBER that is not a chemistry is
  // not a curve, and a crank cannot be graded against no curve.
  const chem: Chemistry | null = chemArg === undefined ? Chemistry.Flooded
    : (typeof chemArg === 'number' && OCV_CHEMISTRIES.has(chemArg)) ? chemArg as Chemistry : null;
  if (chem == null) return { reason: 'chemistry-unknown' };
  // ⚠️ TEM-1: A TEMPERATURE THE DATA-QUALITY LAYER REFUSES, FIRST. The live
  // annotations (the TEMP_FROZEN detector, the board's TEMP_STUCK flag, the
  // spike and absence detectors, the seeded 733a freeze, interleaved streams,
  // the bench) say the crank's temperature is not a measurement. FIRST, before
  // the soft refusals: provisionalSoh corrects 'rest-uncertain' and
  // 'below-soc-gate' cranks to 25 C, and a refused temperature must not be the
  // one it corrects with. On the 733a fixture the cranks refused here are
  // exactly the ones tempFrozen marks (#85-95): equivalence, sohUniversality.
  const kinds = (c.dqKinds ?? []).filter(isDqKind);
  const byReason = (r: DqRefusalReason) => kinds.filter((k) => dqRefusalFor(k) === r);
  // 118-1: the two checks live in tempMarkRefusal, which temperatureRefusal shares.
  const tempMark = tempMarkRefusal(c);
  if (tempMark) return tempMark;
  // ⚠️ A PARTLY RECORDED RECORD IS NOT A MEASUREMENT OF ITS START (partlyRecorded): HARD, AND BEFORE THE SOFT
  // GATES. 1c8f5733cfae #13 (2026-11-10 15:50) also carries REST_UNCERTAIN, which provisionalSoh reads past
  // (skipSoft): with no banded figure to show, it could have published that record's 0.44 mOhm - a dip read
  // part-way through the event - as a 100 % battery (__tests__/partlyRecorded.test.ts pins the control). After
  // the two temperature refusals, so their first-reason meaning (history.sohTempGaps) is unchanged.
  if (partlyRecorded(c)) return { reason: 'partly-recorded' };
  if (c.flags & CFlag.NO_START) return { reason: 'no-start' };              // never rested between attempts
  // E34: a loaded start (a steady load before the starter, and nothing else) is not refused here; every other
  // REST_UNCERTAIN start - a re-crank, a fresh boot, an unknown uptime or gap, no confirmed load - still is.
  const loaded = loadedStart(c);
  if (!skipSoft && (c.flags & CFlag.REST_UNCERTAIN) && !loaded) return { reason: 'rest-uncertain' };  // firmware says R_int is soft
  // ⚠️ A CLIPPED CURRENT UNDERSTATES dI, SO R READS HIGH (data review
  // 2026-10-20 4.6: the firmware's comment has the sign backwards). The six
  // records carrying it so far (#79-84, a front-end fault at the +1200 A rail)
  // were also NO_START; a real clipped crank is refused the same way.
  if (c.flags & CFlag.CURRENT_CLIPPED) return { reason: 'current-clipped' };
  // TEM-1: the current or the measurement setup is refused at this moment.
  for (const r of ['dq-rail', 'dq-setup', 'dq-boot'] as const) {
    const ks = byReason(r);
    if (ks.length) return { reason: r, kinds: ks };
  }
  // SAMPLES_LOST is deliberately NOT a gate - see the note under CFLAG_SAMPLES_LOST.
  if (c.vRest < MIN_REST_V) return { reason: 'rest-too-low', vRest: c.vRest };
  // 118-1: no-temperature, too-cold and temp-implausible, in that order, live in tempReadingRefusal.
  const tempReading = tempReadingRefusal(c);
  if (tempReading) return tempReading;
  if (skipSoft) return null;
  const g = sohSocGate(c, chem, anchor);
  if (loaded) {
    // ⚠️ E34: NEVER THE CRANK'S OWN v_rest. It was read with the load flowing (12.229 V on the Corolla's #1 with
    // 18 A out), so it reads low by an amount nothing here sizes. Only a rested anchor (restedAnchorBefore, less its settling bound, at the lower of the two temperatures)
    // says what the charge was; with none, the crank is not graded.
    if (g.socAnchor == null) return { reason: 'loaded-no-anchor' };
    if (g.socAnchor < MIN_SOC_FOR_SOH) return { reason: 'below-soc-gate', socPct: Math.round(g.socAnchor * 100) };
    return null;
  }
  if (g.soc == null || g.soc < MIN_SOC_FOR_SOH) return { reason: 'below-soc-gate', socPct: Math.round((g.soc ?? 0) * 100) };
  return null;
}

/**
 * The gate behind isMeasurementGrade, returning WHICH condition refused the
 * crank (null when it is admitted). isMeasurementGrade is defined as
 * `measurementRefusal(...) == null`, so the two cannot drift apart.
 *
 * ⚠️ THE REASON IS WHAT THE SCREEN PRINTS. The SOH panel used to branch on
 * the boolean alone and explain every refusal as 'taken at about N% charge,
 * below the 70%', with N from `tempC ?? 25` - so a crank refused for having
 * NO temperature was explained with a charge figure computed from the very
 * 25 C substitution the gate refuses. A wrong explanation under a heading
 * about accuracy is the same defect as a wrong number.
 *
 * `anchor`: restedAnchorBefore's result. A bare number (the deprecated
 * restedVoltsBefore) has no temperature and is never converted (C4).
 */
export function measurementRefusal(
  c: GradedCrank, chemArg?: unknown, anchor?: ResolvedAnchor | RestedAnchor | number | null,
): MeasurementRefusal | null {
  return refusalCore(c, chemArg, anchor, false);
}

export function isMeasurementGrade(c: GradedCrank, chemArg?: unknown, anchor?: ResolvedAnchor | RestedAnchor | number | null): boolean {
  return measurementRefusal(c, chemArg, anchor) == null;
}

/**
 * The sentence the SOH method panel prints under a refused crank. Every
 * variant says the measurement is shown but is NOT what the headline is based
 * on; only the SOC-gate variant mentions a charge figure, and that figure is
 * the crank's own temperature-corrected one (measurementRefusal only reaches
 * that gate with a finite tempC), never a 25 C substitute.
 */
export function measurementRefusalHint(r: MeasurementRefusal): string {
  const tail = 'Shown so you can see the measurement; it is NOT what the health figure above is based on. Tap a row to see what each method measures.';
  switch (r.reason) {
    case 'chemistry-unknown':
      return `This battery's chemistry is not one the app knows (chemistry unknown), so there is no curve to grade the crank against and no health figure can be derived from it. ${tail}`;
    case 'dq-temperature':
      return `The monitor's temperature at this crank is not a measurement (${r.kinds.join(', ').toLowerCase().replace(/_/g, ' ')}), so this crank cannot be normalised to 25 °C. ${tail}`;
    case 'partly-recorded':
      return `The monitor missed part of this event, so the rest, dip and current it recorded are not this start's and no resistance is taken from them. ${tail}`;
    case 'no-start':
      return `The board flagged this crank NO_START: the engine did not catch and the battery never rested between attempts, so its rest voltage was read while already collapsed and the resistance flatters it. ${tail}`;
    case 'rest-uncertain':
      return `The board flagged this crank REST_UNCERTAIN: it was not sure the battery was at rest before the crank, so the resistance it measured is soft. ${tail}`;
    case 'rest-too-low':
      return `This crank rested at only ${r.vRest.toFixed(2)} V before the start, below the ${MIN_REST_V.toFixed(1)} V at which a resting voltage can be read as charge at all. ${tail}`;
    case 'current-clipped':
      return `The board flagged this crank CURRENT_CLIPPED: the current ran past what the amplifier can measure, so the current is understated and the resistance reads high. ${tail}`;
    case 'dq-rail':
      return `The current sensor sat at its rail around this crank, so the current is not a measurement and no resistance is taken from it. ${tail}`;
    case 'dq-setup':
      return `This crank falls in a window where the monitor's measurement setup was changed (${r.kinds.join(', ').toLowerCase().replace(/_/g, ' ')}), so its resistance is not comparable with the others. ${tail}`;
    case 'dq-boot':
      return `This crank falls in the first minutes after the monitor restarted on a fault, when its readings are not yet trustworthy. ${tail}`;
    case 'temp-frozen':
      return `The monitor's temperature reading was stuck at this crank's value for hours, through drives, so it is not a measurement - this crank cannot be normalised to 25 °C. Power-cycling the monitor may bring the sensor back. ${tail}`;
    case 'no-temperature':
      return `No temperature was recorded with this crank, so it cannot be normalised to 25 °C and is not a health measurement — resistance moves up to 1.55× with temperature, and assuming 25 °C would be inventing that correction. ${tail}`;
    case 'too-cold':
      return `This crank was taken at ${r.tempC.toFixed(1)} °C. The CDR grades resistance only above 0 °C, and the temperature curve has never been checked this cold. ${tail}`;
    case 'temp-implausible':
      return `The temperature recorded with this crank (${r.tempC.toFixed(1)} °C) is more than ${TEMP_IMPLAUSIBLE_C} °C from the monitor's own readings ${r.source === 'rollup' ? 'averaged over the hour before it and the hour it was in' : 'in the ten minutes before it'} (${r.logMedianC.toFixed(1)} °C), so it is treated as a spurious read and not used to normalise the crank. ${tail}`;
    case 'below-soc-gate':
      return `This crank was taken at about ${r.socPct}% charge, below the 70% the CDR requires before internal resistance means anything — a part-discharged battery genuinely reads higher, and that is not wear. ${tail}`;
    case 'loaded-no-anchor':
      return `This start was made with a load already flowing, so its rest voltage was read under load and does not give the charge, and there is no rested reading from the 12 h before it (with a temperature that is a measurement) to take the charge from. A part-discharged battery genuinely reads a higher resistance, so without the charge this start is not graded. ${tail}`;
  }
}

/**
 * The charge a single resting-voltage reading implies, in whole percent, for
 * the 'Implies' Stat and anywhere else a screen derives SOC from a stored
 * volts/temp_c pair at display time (A08).
 *
 * ⚠️ THE BOUNDARY GUARD FOR socFromOcv. chemistry.ts throws RangeError on a
 * chemistry outside the wire enum, deliberately, and a screen must never let
 * that reach render: the chemistry byte here comes from a DB row, so it is
 * checked with isChemistry() and an unknown one yields null - 'chemistry
 * unknown' on screen, not a Flooded number and not a crash.
 *
 * ⚠️ AND A TEMPERATURE THAT IS NOT A MEASUREMENT YIELDS NULL TOO (plan B1.6,
 * D6). `tempValid` is REQUIRED (B3.3): the caller must hand over the B1.6
 * verdict (tempValidAt, ocvTempValid, Best.tempValid), so tsc rejects a call
 * that would quietly treat an unjudged temperature as valid.
 */
export function impliedSocPct(
  volts: number, chemistry: unknown, tempC: number | null | undefined, tempValid: boolean,
): number | null {
  if (!isChemistry(chemistry)) return null;
  const soc = socFromOcvChecked(volts, chemistry, tempC, tempValid);
  return soc == null ? null : Math.round(soc * 100);
}

/* ------------------------------------------------------------------ *
 * The headline set: window, segment, rest class
 * ------------------------------------------------------------------ */

/**
 * How many measurement-grade cranks a definite health band needs.
 *
 * ⚠️ EXPORTED SO THE SCREEN CANNOT DISAGREE WITH THE GATE. It was a local
 * const inside computeSoh, and "How this is calculated" renders a state of
 * health from the LAST crank alone - so with two usable cranks the headline
 * correctly said Unknown while the panel underneath printed a number.
 */
export const MIN_CRANKS_FOR_A_BAND = 3;

/** The headline median is over at most this many of the newest eligible cranks (SOH-8). */
export const HEADLINE_MEDIAN_N = 10;

/**
 * DEPRECATED window: how many of the newest cranks the headline used to be
 * computed over (store.ts refreshFleet, history.ts). Kept for the batch-4
 * callers (C4); the headline window is now HEADLINE_WINDOW_DAYS.
 */
export const HEADLINE_CRANK_WINDOW = 30;

/**
 * SOH-8: the headline considers starts in the last 45 days. 10 rested starts
 * take 11.4 days at 733a's 0.88 a day, or about 23 days for a car driven three
 * times a week, so 45 days leaves a 2x margin; ageing at 10 %/yr over 45 days
 * is 1.2 %, about one crank sigma.
 */
export const HEADLINE_WINDOW_DAYS = 45;

/** SOH-8: cranks with epochs in (atS - 45 d, atS], newest first (epoch, then seq). */
export function headlineWindow<T extends Pick<CrankEvent, 'epochS' | 'seq'>>(cranks: readonly T[], atS: number): T[] {
  const from = atS - HEADLINE_WINDOW_DAYS * 86400;
  return cranks
    .filter((c) => c.epochS != null && Number.isFinite(c.epochS) && c.epochS > from && c.epochS <= atS)
    .slice().sort((a, b) => (b.epochS! - a.epochS!) || (b.seq - a.seq));
}

/**
 * The capture segment a crank's median may pool with (plan 4.3, C17):
 * 'A' / 'B' / 'C' / 'D' from its revision; 'null' for an ambiguity window (never
 * pooled with a known one); '*' when no revision was determined at all (a
 * caller that does not mark revisions - every crank pools, as before).
 */
export function crankSegmentKey(c: Pick<CrankMarks, 'captureRev'>): string {
  if (c.captureRev === undefined) return '*';
  return appSegment(c.captureRev) ?? 'null';
}

export type SohBand = 'good' | 'watch' | 'threshold' | 'replace' | 'unknown';

/**
 * Industry practice is to condemn a starter battery below ~65-70 % of rated
 * CCA - a CCA RATIO, R_ref / R25 = 0.65, i.e. R25 = R_ref / 0.65. Watch at a
 * ratio of 0.80 (R25 = 1.25 R_ref).
 *
 * ⚠️ RESTATED ON THE LINEAR SCALE AT THE SAME RESISTANCE (firmware 0.40.0,
 * OPEN_WORK.md E8). The health number moved from R_ref / R25 to 2 - R25 / R_ref;
 * a line left at 0.65 would have condemned at R25 = 1.35 R_ref instead of
 * 1.54 R_ref - a battery retired a third of the way sooner on no new evidence.
 * These are the ratio lines' images, 46.2 % and 75 %: every band, alert and
 * condemn resistance falls exactly where it did. The firmware's
 * kSohReplaceBelow (Estimate.h) is still the 0.65 RATIO and is not compared
 * against a percentage on the board.
 */
export const SOH_REPLACE_RATIO = 0.65;
export const SOH_WATCH_RATIO = 0.8;
/** C2's clear line in the old unit: watch + 0.05 = 0.85 as a ratio. */
export const SOH_CLEAR_RATIO = SOH_WATCH_RATIO + 0.05;
export const SOH_REPLACE_BELOW = sohFromRatio(1 / SOH_REPLACE_RATIO);
export const SOH_WATCH_BELOW = sohFromRatio(1 / SOH_WATCH_RATIO);
/**
 * An open soh_watch / soh_replace clears above the ratio 0.85 (watch + 0.05 in
 * the old unit, C2), restated the same way: 2 - 1/0.85 = 82.4 %.
 */
export const SOH_CLEAR_ABOVE = sohFromRatio(1 / SOH_CLEAR_RATIO);

/**
 * A POINT health's band against the two lines, for surfaces that colour a
 * single number (the theme, TEM-6(2)): replace / watch / good. The headline's
 * own band comes from its interval (bandFromInterval).
 */
export function sohBand(soh: number): 'good' | 'watch' | 'replace' {
  return soh < SOH_REPLACE_BELOW ? 'replace' : soh < SOH_WATCH_BELOW ? 'watch' : 'good';
}

/**
 * SOH-8 / D12: the band on the PRECISION interval [lo, hi] (health fractions):
 *   'replace'   hi < SOH_REPLACE_BELOW (46.2 %; the whole interval is under the replace line);
 *   'threshold' lo < SOH_REPLACE_BELOW <= hi (it straddles the replace line);
 *   'watch'     lo < SOH_WATCH_BELOW (75 %) otherwise (under, or straddling, the watch line);
 *   'good'      lo >= SOH_WATCH_BELOW;
 *   'unknown'   fewer than MIN_CRANKS_FOR_A_BAND cranks, or no interval.
 * ⚠️ NO SINGLE "replace", "watch" OR "good" WHILE THE INTERVAL SPANS THAT LINE.
 */
export function bandFromInterval(lo: number | null, hi: number | null, n: number): SohBand {
  if (n < MIN_CRANKS_FOR_A_BAND || lo == null || hi == null || !Number.isFinite(lo) || !Number.isFinite(hi)) return 'unknown';
  if (hi < SOH_REPLACE_BELOW) return 'replace';
  if (lo < SOH_REPLACE_BELOW) return 'threshold';
  if (lo < SOH_WATCH_BELOW) return 'watch';
  return 'good';
}

/** One labelled set of starts and the figure its median gives (SOH-7's three method rows). */
export interface SohSubset {
  set: 'rested' | 'all' | 'restarts' | 'unclassified';
  /** Cranks in the median (the newest HEADLINE_MEDIAN_N of the set). */
  n: number;
  /** Their seqs, newest first. */
  seqs: number[];
  /** Median CDR R25, ohms (the upper median for an even n, as computeSoh has always taken it). */
  r25: number | null;
  /** sohFromResistance(r25, R_ref) (2 - r25 / R_ref, clamped 0..1), or null without a reference. */
  soh: number | null;
  /** The rank interval of the median R25 (bands.medianInterval, cold-curve widths), ohms. */
  r25Lo: number | null;
  r25Hi: number | null;
  /** On health: sohFromResistance of r25Hi and of r25Lo (clamped 0..1). */
  precisionLo: number | null;
  precisionHi: number | null;
  /** The interval's nominal coverage (97.9 % at n = 10; 75 / 87.5 / 93.75 % at n = 3-5). */
  coverage: number | null;
  band: SohBand;
  /** Epoch of the newest crank in the median. */
  asOfEpochS: number | null;
  /**
   * The subset's FULL Qualified figure (computeSoh fills it): its rank
   * interval PLUS every reference term the headline carries (bands.sohTerms:
   * derate on the rated basis, temperature curve, catalogue rating, the
   * SOH_BOX caps), from its own crank temperatures. Absent from a bare
   * sohSubset, which knows neither the basis nor the rating.
   *
   * ⚠️ A COMPARISON ROW NEVER CARRIES A BETTER TIER THAN THE HEADLINE IT
   * RESTATES (B3.3 review): a rank interval alone made the overnight row
   * 'confirmed' beside an 'estimated' headline of the same number.
   */
  q?: Qualified | null;
}

function r25Of(c: CrankEvent): number | null {
  const r = internalResistance(c);
  return r != null && r > 0 && c.tempC != null && Number.isFinite(c.tempC) ? resistanceAt25C_Cdr(r, c.tempC) : null;
}

/**
 * B3.3 review round 2: a health figure whose median holds a start within 8 h
 * of a drive reads HIGH (restarts read RESTART_R_BIAS lower R than soaked
 * starts on 733a, in-sample), so it carries this one-sided LOW term, in points.
 */
export function restartBiasTerm(v: number, rho?: number): Term {
  return { id: 'restart-r-bias', label: 'Starts within 8 h of a drive read high (soaked starts +4.6 % R)', kind: 'bound', lo: Math.max(0, v - sohScaledR(v, 1 + RESTART_R_BIAS, rho)) * 100, hi: 0, resolved: false };
}

/**
 * E34: a health figure any of whose starts is a loaded start (loadedStart) carries the cap 'loaded-start', Estimated at
 * best: the Corolla's 10-19 A pre-loads go past the 5-8 A that 733a's evidence covers. Only ever adds a cap.
 */
export function withLoadedCap(caps: readonly Cap[], members: readonly (LoadedStartInput | null | undefined)[]): Cap[] {
  return members.some((c) => c != null && loadedStart(c)) ? [...new Set<Cap>([...caps, 'loaded-start'])] : [...caps];
}

/** The median figure over the newest HEADLINE_MEDIAN_N of `cs` (newest first), against `ref`. */
export function sohSubset(cs: readonly CrankEvent[], ref: number | null, set: SohSubset['set']): SohSubset {
  const recent = cs.filter((c) => r25Of(c) != null).slice(0, HEADLINE_MEDIAN_N);
  const r25s = recent.map((c) => r25Of(c)!);
  const us = recent.map((c) => cdrCurveUncertainty(c.tempC!));
  const sorted = [...r25s].sort((a, b) => a - b);
  const r25 = sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;
  const iv = medianInterval(r25s, us);
  const soh = r25 != null && ref != null ? sohFromResistance(r25, ref) : null;
  const precisionLo = iv && ref != null ? sohFromResistance(iv.hi, ref) : null;
  const precisionHi = iv && ref != null ? sohFromResistance(iv.lo, ref) : null;
  return {
    set, n: recent.length, seqs: recent.map((c) => c.seq), r25, soh,
    r25Lo: iv?.lo ?? null, r25Hi: iv?.hi ?? null, precisionLo, precisionHi, coverage: iv?.coverage ?? null,
    band: bandFromInterval(precisionLo, precisionHi, recent.length),
    asOfEpochS: recent.length ? recent[0].epochS ?? null : null,
  };
}

/* ------------------------------------------------------------------ *
 * State of health
 * ------------------------------------------------------------------ */

/**
 * The health fraction to SHOW, or null when there is nothing worth showing.
 *
 * computeSoh returns `soh: NaN` alongside `band: 'unknown'` when there is no
 * figure (B3.3; it used to return 1, the identity for a ratio, which a green
 * "Good" pill and the alert pass's "clears above 85 %" both read as healthy -
 * C2). Anything user-facing reads health through this, never off `.soh`.
 */
export function displaySoh(soh: SohResult | null | undefined): number | null {
  if (!soh || soh.band === 'unknown' || !Number.isFinite(soh.soh)) return null;
  return soh.soh;
}

/** SOH-9: a commissioning baseline needs this many rested starts of one capture segment. */
export const BASELINE_MIN_RESTED = 5;

/**
 * The commissioning baseline: what this battery measured when it was new,
 * expressed in the SAME units as everything it will later be compared against
 * (R25 on the CDR curve, normalised per crank BEFORE the median).
 *
 * SOH-9: the earliest BASELINE_MIN_RESTED (5) measurement-grade RESTED starts,
 * all of ONE known capture segment, each at CDR_CHECKED_MIN_C-CDR_CHECKED_MAX_C
 * (21-60 °C). Restarts, unclassified cranks, an unknown or mixed segment, or a
 * crank outside 21-60 °C give no baseline: the baseline is written once and
 * anchors every later reading, so it is never taken from a crank the headline
 * itself would not trust. The caller keeps the 60-day NEW_ENOUGH_S rule (an
 * aged battery is never "new").
 *
 * Returns null when there are too few usable cranks to anchor anything. Falling
 * back to the rated CCA is honest; an invented baseline is not.
 */
export function baselineFromCranks(
  cranks: GradedCrank[], chemistry: Chemistry = Chemistry.Flooded, min = BASELINE_MIN_RESTED, take = BASELINE_MIN_RESTED,
  restedOcv: RestedAnchor[] = [],
): number | null {
  const need = Math.max(min, BASELINE_MIN_RESTED);
  const earliest = cranks
    // ⚠️ NOT A BARE POINT-FREE FILTER. Array.filter passes (element,
    // index, array), so the index was read as the chemistry: cranks 1-3 were
    // gated on AGM, EFB and Gel and crank 4+ on Flooded, whatever the battery.
    .filter((c) => isMeasurementGrade(c, chemistry, restedAnchorBefore(restedOcv, c.epochS)))
    // ⚠️ E34: NOT FROM A LOADED START. Every figure that includes one is capped Estimated ('loaded-start'), and the
    // baseline is stored once and anchors every later figure: a cap cannot travel with the stored number, so a
    // loaded start would lift that cap from every figure graded against it, for good.
    .filter((c) => !loadedStart(c))
    .filter((c) => c.restClass === 'rested' && c.tempC != null
      && c.tempC >= CDR_CHECKED_MIN_C && c.tempC <= CDR_CHECKED_MAX_C)
    // ⚠️ THE SEQ TIE-BREAK IS LOAD-BEARING, NOT TIDINESS: identical epochs from
    // one download sorted stably newest-first would otherwise anchor on the
    // NEWEST cranks; seq is monotonic for the life of the device.
    .sort((a, b) => ((a.epochS ?? 0) - (b.epochS ?? 0)) || (a.seq - b.seq))
    // ⚠️ AND THE FALLBACK MUST USE THE SAME GATE AS THE MEASUREMENT: only
    // internalResistance(), never the device's r_int for a crank it rejected.
    .map((c) => ({ r: internalResistance(c), tempC: c.tempC!, seg: crankSegmentKey(c) }))
    .filter((x) => x.r != null && x.r > 0)
    .slice(0, Math.max(take, need));
  if (earliest.length < need) return null;
  const segs = new Set(earliest.map((x) => x.seg));
  if (segs.size !== 1 || segs.has('*') || segs.has('null')) return null;
  const norm = earliest.map((x) => resistanceAt25C_Cdr(x.r!, x.tempC)).sort((a, b) => a - b);
  return norm[Math.floor(norm.length / 2)];
}

/* ------------------------------------------------------------------ *
 * E45 (d): the learned new-battery reference (the app's rintrend::rNewOf)
 * ------------------------------------------------------------------ */

/** E45 (d): a learned reference needs at least this many starts (SOH-9's five, as the commissioning baseline). */
export const LEARNED_MIN_STARTS = 5;
/** E45 (d): and reads at most the first this many - firmware rintrend::kNewReadings, where the board freezes rNew. */
export const LEARNED_MAX_STARTS = 20;
/** E45 (d): only starts this soon after installed_at are "when new" (store.ts NEW_ENOUGH_S, the commissioning rule). */
export const LEARNED_WINDOW_S = 60 * 86400;
/**
 * E45 (d): the swap must have been RECORDED this close to the new battery's installed_at - "recorded when it was
 * fitted". The moment of recording is the predecessor's removed_at (attributionStart: the phone's clock in
 * replaceBattery), and the replace flow defaults installed_at to that same moment (commission.tsx), so a swap recorded
 * at the car passes with seconds to spare (1c8f5733cfae: 35 s); a replacement entered later with a back-dated install
 * date does not, and its first monitored starts are not "new".
 *
 * ⚠️ NOT batteries.created_at (review R-A2, should-fix 3): pre-E45 pulls restamped it with the pulling phone's clock
 * and every launch pushes every battery row, so the mirror's created_at has flipped between phones (E44 read
 * 19:00:58Z, 2026-11-20 reads 18:56:02Z). removed_at is written once, by the phone that recorded the swap.
 */
export const LEARNED_RECORDED_WITHIN_S = 7 * 86400;
/** E45 (d): another crank of the board this close (either side) makes a start a re-crank, out of the set. */
export const LEARNED_RECRANK_S = 120;

/**
 * E45 (d): what a newly fitted battery measured over its first starts - the reference health divides by when there
 * is no rested commissioning baseline yet. It ranks BELOW that baseline and ABOVE the rated rule of thumb.
 */
export interface LearnedReference {
  /** Median CDR R25 of the learning set, ohms. */
  r25: number;
  /** The rank interval of that median (bands.medianInterval, cold-curve widths): the set's own scatter. */
  r25Lo: number;
  r25Hi: number;
  coverage: number;
  /** Starts in the set, and their seqs oldest first. */
  n: number;
  seqs: number[];
  /** How many of them were NOT after 8 h of rest (bands.sohTerms' two-sided 'learned-restart-offset' then applies). */
  restarts: number;
  /** The capture segment the set is from (crankSegmentKey); only a headline of the same segment uses it. */
  segment: string;
  fromS: number;
  toS: number;
}

export interface LearnedReferenceArgs {
  /** The battery's marked cranks (restClass, captureRev, dq marks), any order. */
  cranks: readonly GradedCrank[];
  chemistry: Chemistry;
  /** The battery row's installed_at. */
  installedAt: number | null | undefined;
  /**
   * DEPRECATED, IGNORED (review R-A2): batteries.created_at is not stable across phones. "Recorded at install" is
   * judged on replacedAtS instead. Kept so callers written against the first version still compile.
   */
  createdAt?: number | null | undefined;
  /** attributionStart: when the previous battery was recorded removed; null = no predecessor, nothing is learned. */
  replacedAtS: number | null | undefined;
  /** Rested anchors for the SOC gate (the headline's). */
  anchors?: readonly RestedAnchor[];
  /** Every crank of the board, any battery, for the re-crank test. Absent: `cranks`. */
  deviceCranks?: readonly { seq: number; epochS: number | null }[];
}

/**
 * E45 (d), OPEN_WORK E8 (b): the app counterpart of firmware rintrend::rNewOf - a battery recorded as a REPLACEMENT
 * at the time it was fitted learns its own new-battery resistance from its first starts, instead of being held to
 * the 2.268/CCA rule of thumb (1c8f5733cfae's new battery: 67.4 % on the rule of thumb, soh_watch raised the day after
 * it was fitted; 100 % would need about 483 CCA against the 640 entered).
 *
 * WHO LEARNS (all of): a predecessor battery recorded removed (replacedAtS - the firmware learns only after a swap
 * too: a first commissioning says nothing about the battery being new, and a "new" R measured on a worn battery
 * would publish 100 % for it); that swap recorded within LEARNED_RECORDED_WITHIN_S of the new battery's installed_at.
 *
 * THE SET: the first LEARNED_MIN_STARTS..LEARNED_MAX_STARTS starts at or after max(installed_at, replacedAtS) and
 * within LEARNED_WINDOW_S of installed_at that are measurement-grade (isMeasurementGrade, the headline's gate), not a
 * loaded start, at CDR_CHECKED_MIN_C-CDR_CHECKED_MAX_C (21-60 °C) board temperature, 'rested' or 'restart' (never
 * 'unknown'), with no other crank of the board within LEARNED_RECRANK_S, all of the earliest known capture segment.
 * Restarts are admitted because a battery fitted in winter may not give five warm rested starts for weeks (the
 * commissioning baseline needs them and could not form here: E44); that is why the reference carries the restart
 * offset below and why its basis is capped Estimated ('learned-basis').
 *
 * THE FIGURE: the median R25 of the set, with its rank interval (the set's scatter). Its uncertainty in the health
 * figure is bands.sohTerms' 'learned-scatter' (that interval) plus, when any start of the set is a restart,
 * 'learned-restart-offset', TWO-SIDED: the reference may sit HIGH by up to LEARNED_REF_HIGH_MAX (8.4 %: E44 on this
 * very battery - restarts up to +8.4 % over that morning's cold start, and its rested starts #40/#45/#49 3.6-7.6 %
 * below the 4.756 mOhm learned from restarts), so health may be overstated by that; or LOW by up to RESTART_R_BIAS
 * (+4.57 %, soaked over warm on 733a, B2.2), so health may be understated by that. Pure.
 *
 * Returns null when the battery does not qualify or has too few starts: the rated basis stays.
 */
export function learnedReference(a: LearnedReferenceArgs): LearnedReference | null {
  if (!isChemistry(a.chemistry)) return null;
  const inst = a.installedAt;
  const swap = a.replacedAtS;
  if (inst == null || !Number.isFinite(inst) || inst <= 0) return null;
  if (swap == null || !Number.isFinite(swap) || swap <= 0) return null;
  if (Math.abs(swap - inst) > LEARNED_RECORDED_WITHIN_S) return null;
  const fromS = Math.max(inst, swap);
  const untilS = inst + LEARNED_WINDOW_S;
  const board = (a.deviceCranks ?? a.cranks)
    .filter((k) => k.epochS != null && Number.isFinite(k.epochS) && k.epochS > 0)
    .map((k) => ({ seq: k.seq, t: k.epochS as number }));
  const recrank = (c: GradedCrank) => board.some((k) => k.seq !== c.seq && Math.abs(k.t - (c.epochS as number)) <= LEARNED_RECRANK_S);
  const anchors = a.anchors ?? [];
  const eligible = a.cranks
    .filter((c) => c.epochS != null && Number.isFinite(c.epochS) && c.epochS >= fromS && c.epochS < untilS)
    .filter((c) => c.restClass === 'rested' || c.restClass === 'restart')
    .filter((c) => c.tempC != null && Number.isFinite(c.tempC) && c.tempC >= CDR_CHECKED_MIN_C && c.tempC <= CDR_CHECKED_MAX_C)
    .filter((c) => isMeasurementGrade(c, a.chemistry, restedAnchorBefore(anchors, c.epochS)))
    .filter((c) => !loadedStart(c))
    .filter((c) => !recrank(c))
    .filter((c) => { const seg = crankSegmentKey(c); return seg !== '*' && seg !== 'null'; })
    .filter((c) => r25Of(c) != null)
    .sort((x, y) => ((x.epochS as number) - (y.epochS as number)) || (x.seq - y.seq));
  if (!eligible.length) return null;
  const segment = crankSegmentKey(eligible[0]);
  const set = eligible.filter((c) => crankSegmentKey(c) === segment).slice(0, LEARNED_MAX_STARTS);
  if (set.length < LEARNED_MIN_STARTS) return null;
  const r25s = set.map((c) => r25Of(c)!);
  const iv = medianInterval(r25s, set.map((c) => cdrCurveUncertainty(c.tempC!)));
  if (!iv) return null;
  const sorted = [...r25s].sort((x, y) => x - y);
  const r25 = sorted[Math.floor(sorted.length / 2)];
  if (!(r25 > 0)) return null;
  return {
    r25, r25Lo: iv.lo, r25Hi: iv.hi, coverage: iv.coverage, n: set.length, seqs: set.map((c) => c.seq),
    restarts: set.filter((c) => c.restClass !== 'rested').length, segment,
    fromS: set[0].epochS as number, toS: set[set.length - 1].epochS as number,
  };
}

/**
 * SOH-9 "Change since monitoring began": the median R25 of the newest 10
 * rested starts (never a loaded start: E34, PR #118 review 118-3) over that of the first 10, in the newest capture segment,
 * with the interval their two rank intervals give. Relative, not health: it
 * cancels the derate but carries the season. Null under 3 starts in either
 * set, or when the two sets overlap.
 */
export interface ChangeSinceStart { ratio: number; lo: number; hi: number; nFirst: number; nNewest: number; firstAsOfS: number | null; newestAsOfS: number | null }
export function changeSinceMonitoringBegan(
  cranks: readonly GradedCrank[], chemistry: Chemistry, restedOcv: readonly RestedAnchor[] = [],
): ChangeSinceStart | null {
  if (!isChemistry(chemistry)) return null;
  const graded = cranks
    .filter((c) => c.restClass === 'rested' && isMeasurementGrade(c, chemistry, restedAnchorBefore(restedOcv, c.epochS)))
    // ⚠️ PR #118 REVIEW 118-3: NOT FROM A LOADED START, as the baseline. A loaded start after 8 h parked is 'rested',
    // so it passed here, and this figure carries no qualifier the 'loaded-start' cap could reach.
    .filter((c) => !loadedStart(c))
    .slice().sort((a, b) => ((b.epochS ?? 0) - (a.epochS ?? 0)) || (b.seq - a.seq));
  if (!graded.length) return null;
  const seg = crankSegmentKey(graded[0]);
  if (seg === 'null') return null;
  const inSeg = graded.filter((c) => crankSegmentKey(c) === seg);
  const newest = sohSubset(inSeg, null, 'rested');
  const first = sohSubset([...inSeg].reverse(), null, 'rested');
  if (newest.n < MIN_CRANKS_FOR_A_BAND || first.n < MIN_CRANKS_FOR_A_BAND) return null;
  if (newest.seqs.some((s) => first.seqs.includes(s))) return null;
  if (newest.r25 == null || first.r25 == null || newest.r25Lo == null || newest.r25Hi == null || first.r25Lo == null || first.r25Hi == null) return null;
  return {
    ratio: newest.r25 / first.r25, lo: newest.r25Lo / first.r25Hi, hi: newest.r25Hi / first.r25Lo,
    nFirst: first.n, nNewest: newest.n, firstAsOfS: first.asOfEpochS, newestAsOfS: newest.asOfEpochS,
  };
}

export interface SohInput {
  /** Crank events, newest first: fleetHealth hands over headlineWindow(...) of the battery's cranks, marked. */
  cranks: GradedCrank[];
  /** The battery's rating as recorded. null (or not a positive number) with no baseline: no grade (D16). */
  ratedCca: number | null;
  chemistry: Chemistry;
  /** Resistance measured at commissioning, if the battery was new then. */
  baselineResistance?: number | null;
  /**
   * E45 (d): the battery's learned new-battery reference (learnedReference), used when there is no
   * baselineResistance and the headline is of the same capture segment; ranks above the rated rule of thumb.
   */
  learnedReference?: LearnedReference | null;
  installedAt?: number | null; // epoch seconds
  now?: number;                // epoch seconds
  /** R3: rested-voltage anchors (ocv_readings and the pre-crank log readings), for the SOC gate. */
  restedOcv?: RestedAnchor[];
  /**
   * D51's `legacy` (today's rule) reads the newest HEADLINE_CRANK_WINDOW
   * records REGARDLESS OF AGE, as batch-1 code did (B3.3 review round 3):
   * over the 45-day window, a battery whose cranks reach the phone more than
   * 45 days late would raise nothing where today's code raises an alert.
   * Newest first, marked as `cranks` is. Absent: `cranks`.
   */
  legacyCranks?: GradedCrank[];
  /** For the qualifier (sohTerms): where the rating came from, its group range, the Ah and the device. */
  ratedCcaSource?: SohTermArgs['ratedCcaSource'];
  groupRange?: { ccaMin: number; ccaMax: number } | null;
  ratedAh?: number | null;
  deviceId?: string | null;
  /** SOH-9: a rating not stated as SAE CCA gets a caption only; no conversion is made. */
  ratingStandard?: 'SAE' | 'EN' | 'DIN' | 'JIS' | null;
  /**
   * B4.4, PROVISIONAL (D16 against D51, OPEN_WORK.md E4, for Chris): the rating
   * `legacy` - the ALERT input only - is graded against when the battery has
   * no rating and no baseline, as batch-1 code graded every unrated battery
   * (`rated_cca ?? 600`). The headline, the bands and every displayed figure
   * still have no reference (D16); `legacy.ratingAssumed` says it was used.
   */
  legacyAssumedRatedCca?: number | null;
  /**
   * E46 D1: the start's Weak / Normal verdict (crankQuality.crankVerdict over its stored trace), for the factor
   * "Cranking voltage", which asks it of every start of the last HEADLINE_WINDOW_DAYS in `cranks` (not only the
   * headline's) except a no-start and a record that is not a start. undefined = the caller does not know it. Absent,
   * or no start judged: the factor says it was not judged - never a fallback to vMin (isWeakCrank's header says why).
   */
  crankVerdictOf?: (c: GradedCrank) => CrankVerdict | null | undefined;
}

/** The rating batch-1 code assumed for an unrated battery; fleetHealth passes it as legacyAssumedRatedCca (B4.4). */
export const LEGACY_ASSUMED_RATED_CCA = 600;

export interface SohResult {
  /**
   * 0..1 overall health, clamp(2 - R25 / R_ref) with R25 on the CDR temperature curve.
   * ⚠️ NaN WHEN band IS 'unknown' (C2): no figure, so nothing reads it as
   * healthy (an alert's "clears above 85 %" included). Read it through
   * displaySoh.
   */
  soh: number;
  /**
   * The same median with R25 on the Arrhenius curve instead, 0..1, or null.
   * Not a second verdict: Arrhenius is REJECTED by this battery's data (D14);
   * it is carried so the comparison row can show how far it lands.
   */
  sohByArrhenius: number | null;
  confidence: number;
  /** Median resistance of the headline set, NORMALISED to 25 °C, in ohms (also when n < 3). */
  resistance: number | null;
  /** What that resistance implies in CCA terms. */
  estimatedCca: number | null;
  /**
   * E54: R_ref, the new-battery resistance `soh` was taken against (ohms, 25 °C): soh = clamp(2 - resistance /
   * reference). Set only on a headline figure; absent on every result with no ratio (vehicleView.healthDerivationText).
   */
  reference?: number | null;
  /** Which reference the ratio was taken against. 'learned': this battery's first starts (E45 (d)). */
  basis: 'baseline' | 'learned' | 'rated' | 'insufficient-data';
  /** E45 (d): the learned reference the figure was taken against (basis 'learned'); absent otherwise. */
  learned?: LearnedReference | null;
  /** On the precision interval (bandFromInterval). 'threshold' straddles the replace line (D12). */
  band: SohBand;
  /**
   * Which starts the headline is over:
   *  'rested'       the newest 10 rested starts of the newest segment (SOH-7, D13);
   *  'all-grade'    no rested figure, and the segment's measurement-grade
   *                 starts put the battery at or under the replace line
   *                 (threshold / replace): shown ALL_GRADE_CAPTION, "from
   *                 measurement-grade starts, including starts not known to
   *                 follow 8 h of rest", so the soh_replace today's code
   *                 raises is not lost (C2). The set is every measurement-grade
   *                 start of the segment, so it can hold 1-2 rested starts
   *                 beside the restarts and the starts whose rest was not
   *                 determined (733a #24-26: #21 and #23 are rested). 'watch'
   *                 and 'good' are never taken from it;
   *  'unclassified' DEPRECATED: a caller that classified no crank's rest gets
   *                 every measurement-grade start, as before B3.3 (C4);
   *  null           no figure.
   */
  headlineSet: 'rested' | 'all-grade' | 'unclassified' | null;
  /** The headline's caption, when it needs one (ALL_GRADE_CAPTION on 'all-grade'). */
  caption: string | null;
  /** SOH-8: the precision (rank) interval on health, capped at 1; null without a band. */
  precisionLo: number | null;
  precisionHi: number | null;
  coverage: number | null;
  /** Epoch of the newest crank in the headline median. */
  asOfEpochS: number | null;
  /** The capture segment the headline is from (crankSegmentKey). */
  segment: string | null;
  /** SOH-8 / D12: the full Qualified figure (precision + derate + temperature curve + catalogue rating). */
  q: Qualified | null;
  /** SOH-7: the three labelled sets, each with its interval (all in the headline's segment). */
  subsets: { rested: SohSubset; all: SohSubset; restarts: SohSubset };
  /**
   * D51 for B4.4: today's raise input, the pre-B3.3 rule - the newest 10
   * measurement-grade starts of the window, any rest, any segment, POINT band
   * - so the alert pass can keep today's raise rule as an OR.
   * `basis` (E45, A4): the reference THIS figure was graded against - it can be 'rated' while the headline's own
   * `basis` reads 'insufficient-data' (no rested starts yet), which is exactly a new battery's first weeks; the
   * alert words a new battery's rated-basis figure by it (alerts.ts newBatteryWording).
   */
  legacy: { soh: number | null; band: 'good' | 'watch' | 'replace' | 'unknown'; confidence: number; n: number; ratingAssumed?: boolean; basis?: string };
  /**
   * Signals behind the number. `impact` is the share of the score attributable
   * to that signal; rows with impact 0 are context, not deductions.
   */
  /**
   * `state` (B5.4, D5): what a factor with no impact on the score is. 'warn' when its own text reports a
   * failure or an unchecked assumption (the cranking voltage below the floor, a reference not checked for the
   * chemistry, a non-SAE rating), 'context' when it is information only; absent = nothing wrong ("ok"). A
   * screen never renders "ok" beside a factor whose text says something failed: impact 0 means "not counted
   * twice in the score", not "fine".
   */
  factors: { label: string; value: string; impact: number; state?: 'warn' | 'context' }[];
  /**
   * How many cranks were considered, and how many survived isMeasurementGrade.
   *
   * ⚠️ THE DIFFERENCE IS A SENTENCE THE USER NEEDS: "no crank data" and "every
   * start was refused" want opposite advice.
   */
  cranksSeen: number;
  cranksUsable: number;
  /**
   * DEPRECATED, ALWAYS null (C4). The per-crank OLS projection is gone: it fit
   * across capture breaks on a 30-record window and was not robust. The
   * wear trend (wearTrend.ts) replaces it; B4.1 removes this field.
   */
  monthsRemaining: number | null;
}

type RefInfo = { ref: number; basis: 'baseline' | 'learned' | 'rated'; learned?: LearnedReference };

/**
 * The reference R_ref: the baseline, else (E45 (d)) the battery's learned reference when it is of the figure's own
 * capture segment, else the rating's rule-of-thumb resistance, else null (D16).
 *
 * ⚠️ THE LEARNED REFERENCE ONLY AGAINST STARTS OF ITS OWN SEGMENT. A capture change steps R by +2.9..5 % (733a
 * #14-18); compared across one it would read that step as wear or as recovery. `segment` is the figure's.
 */
function referenceFor(
  input: Pick<SohInput, 'baselineResistance' | 'ratedCca' | 'chemistry' | 'learnedReference'>, segment: string | null = null,
): RefInfo | null {
  if (input.baselineResistance != null && Number.isFinite(input.baselineResistance) && input.baselineResistance > 0) {
    return { ref: input.baselineResistance, basis: 'baseline' };
  }
  const L = input.learnedReference;
  if (L && Number.isFinite(L.r25) && L.r25 > 0 && segment != null && L.segment === segment) {
    return { ref: L.r25, basis: 'learned', learned: L };
  }
  if (input.ratedCca != null && Number.isFinite(input.ratedCca) && input.ratedCca > 0) {
    return { ref: expectedNewResistance(input.ratedCca, input.chemistry), basis: 'rated' };
  }
  return null;
}

/** sohTerms' reference arguments for a RefInfo: the basis, and the learned set's interval and restarts. */
function refTermArgs(r: RefInfo): Pick<SohTermArgs, 'basis' | 'learned'> {
  return r.basis === 'learned' && r.learned
    ? { basis: 'learned', learned: { r25: r.learned.r25, r25Lo: r.learned.r25Lo, r25Hi: r.learned.r25Hi, restarts: r.learned.restarts } }
    : { basis: r.basis === 'learned' ? 'rated' : r.basis };
}

/** Today's confidence heuristic (kept: the alert pass gates on it at 0.4, D51). */
function confidenceOf(r25s: readonly number[], med: number, basis: 'baseline' | 'learned' | 'rated'): number {
  const sorted = [...r25s].sort((a, b) => a - b);
  const spread = sorted.length > 2 ? (sorted[sorted.length - 1] - sorted[0]) / med : 1;
  let confidence = Math.min(1, sorted.length / 8) * (1 - Math.min(0.6, spread));
  if (basis === 'rated') confidence *= 0.7; // no baseline => softer claim
  return Math.max(0.05, confidence);
}

const CHEM_NAME: Record<number, string> = { 0: 'Flooded', 1: 'AGM', 2: 'EFB', 3: 'Gel' };

export function computeSoh(input: SohInput): SohResult {
  const { cranks, chemistry, installedAt } = input;
  const now = input.now ?? Math.floor(Date.now() / 1000);
  const factors: SohResult['factors'] = [];
  const emptySubset = (set: SohSubset['set']): SohSubset => sohSubset([], null, set);
  const unknown = (usable: number, why: SohResult['factors'], extra: Partial<SohResult> = {}): SohResult => ({
    soh: NaN, sohByArrhenius: null, confidence: 0, resistance: null, estimatedCca: null,
    basis: 'insufficient-data', band: 'unknown', headlineSet: null, caption: null,
    precisionLo: null, precisionHi: null, coverage: null, asOfEpochS: null, segment: null, q: null,
    subsets: { rested: emptySubset('rested'), all: emptySubset('all'), restarts: emptySubset('restarts') },
    legacy: { soh: null, band: 'unknown', confidence: 0, n: 0 },
    factors: why, cranksSeen: cranks.length, cranksUsable: usable, monthsRemaining: null, ...extra,
  });

  // ⚠️ AN UNKNOWN CHEMISTRY IS A REFUSAL, NOT A CRASH AND NOT FLOODED. A
  // battery row carrying chemistry 5 used to reach OCV_TABLE[5] inside the
  // fleet render and throw; defaulting it to Flooded would grade an unknown
  // battery on a curve nobody chose. The output says which input is missing.
  if (!isChemistry(chemistry)) {
    return unknown(0, [{
      label: 'Battery chemistry',
      value: `Chemistry unknown (${String(chemistry)}) — no resting-voltage curve applies, so no crank can be admitted. Edit the battery to set it.`,
      impact: 0,
    }]);
  }

  // Filter BEFORE slicing, so a morning of no-start attempts falls back to the
  // last trustworthy cranks rather than being scored on the bad ones.
  // ⚠️ THE CHEMISTRY IS PASSED EXPLICITLY (never a point-free filter).
  const anchors = input.restedOcv ?? [];
  const usable = cranks.filter((c) => isMeasurementGrade(c, chemistry, restedAnchorBefore(anchors, c.epochS)));
  // C17: one capture segment - the newest measurement-grade crank's. An
  // ambiguity-window crank pools only with others of its kind.
  const segment = usable.length ? crankSegmentKey(usable[0]) : null;
  const refInfo = referenceFor(input, segment);
  const ref = refInfo?.ref ?? null;

  // D51 for B4.4: today's rule - the newest HEADLINE_CRANK_WINDOW records of
  // any age (legacyCranks; else the same window), no segment, no rest filter,
  // point band. The gate is today's gate, so no refused crank enters it.
  const legacyUsable = input.legacyCranks
    ? input.legacyCranks.slice(0, HEADLINE_CRANK_WINDOW).filter((c) => isMeasurementGrade(c, chemistry, restedAnchorBefore(anchors, c.epochS)))
    : usable;
  // B4.4 (D51 over D16 for ALERTS only, provisional): with no rating and no
  // baseline, `legacy` is graded at the rating batch-1 code assumed, and says so.
  const assumed = input.legacyAssumedRatedCca;
  const legacyRefInfo = refInfo ?? (assumed != null && Number.isFinite(assumed) && assumed > 0
    ? { ref: expectedNewResistance(assumed, chemistry), basis: 'rated' as const } : null);
  const legacySet = sohSubset(legacyUsable, legacyRefInfo?.ref ?? null, 'unclassified');
  const legacy: SohResult['legacy'] = legacySet.soh != null && legacySet.r25 != null && legacyRefInfo
    ? {
      soh: legacySet.soh,
      band: legacySet.n < MIN_CRANKS_FOR_A_BAND ? 'unknown' : sohBand(legacySet.soh),
      confidence: confidenceOf(legacyUsable.map(r25Of).filter((x): x is number => x != null).slice(0, HEADLINE_MEDIAN_N), legacySet.r25, legacyRefInfo.basis),
      n: legacySet.n,
      basis: legacyRefInfo.basis,
      ...(refInfo ? {} : { ratingAssumed: true }),
    }
    : { soh: null, band: 'unknown', confidence: 0, n: legacySet.n };

  const inSeg = usable.filter((c) => crankSegmentKey(c) === segment);
  // Before the early returns: the first starts after a flash show a figure with no band.
  if (isUncheckedSegment(segment)) {
    factors.push({ label: 'Firmware change', value: 'firmware 0.43.0 changed how starts are captured and nothing has checked these starts against earlier ones, so this reads Rough at best', impact: 0, state: 'warn' });
  }
  const classified = cranks.some((c) => c.restClass !== undefined);
  const subsets = {
    rested: sohSubset(inSeg.filter((c) => c.restClass === 'rested'), ref, 'rested'),
    all: sohSubset(inSeg, ref, 'all'),
    restarts: sohSubset(inSeg.filter((c) => c.restClass === 'restart'), ref, 'restarts'),
  };
  // Each labelled set carries the headline's own terms (B3.3 review): the
  // methods rows show these, so a row cannot claim a better tier than q.
  const withQ = (sub: SohSubset): SohSubset => {
    if (!refInfo || sub.soh == null || sub.precisionLo == null || sub.precisionHi == null || sub.n < MIN_CRANKS_FOR_A_BAND) return { ...sub, q: null };
    const members = sub.seqs.map((sq) => inSeg.find((c) => c.seq === sq));
    const rho = sub.r25 != null ? sub.r25 / refInfo.ref : undefined;
    const t = sohTerms({
      precisionLo: sub.precisionLo, precisionHi: sub.precisionHi, value: sub.soh, ...refTermArgs(refInfo), rho,
      ratedCcaSource: input.ratedCcaSource ?? null, groupRange: input.groupRange ?? null, chem: chemistry,
      crankTemps: members.map((c) => c?.tempC ?? null), ratedCca: input.ratedCca, ratedAh: input.ratedAh ?? null, deviceId: input.deviceId ?? null, segment,
    });
    const terms = members.some((c) => c != null && c.restClass !== undefined && c.restClass !== 'rested')
      ? [...t.terms, restartBiasTerm(sub.soh, rho)] : t.terms;
    return { ...sub, q: qualify('health_pct', sub.soh * 100, terms, withLoadedCap(t.caps, members)) };
  };
  subsets.rested = withQ(subsets.rested);
  subsets.all = withQ(subsets.all);
  subsets.restarts = withQ(subsets.restarts);
  const primary = classified ? subsets.rested : sohSubset(inSeg, ref, 'unclassified');

  if (!usable.length) {
    return unknown(0, [{
      label: 'Cranking data',
      value: cranks.length
        ? 'No usable cranks — recent starts were no-starts or taken without rest'
        : 'No crank events recorded yet',
      impact: 0,
    }], { legacy });
  }
  // D16: no rating and no baseline - no reference, no grade. Never 600 CCA.
  if (!refInfo) {
    return unknown(usable.length, [{
      label: 'Battery rating',
      value: "Set the battery's CCA rating to grade health",
      impact: 0,
    }], { subsets, legacy, segment, resistance: primary.r25, estimatedCca: primary.r25 != null ? ccaFromResistance(primary.r25, 25, chemistry) : null });
  }

  // ⚠️ NO BAND FROM AN AMBIGUITY WINDOW (B3.3 review). Segment 'null' is the
  // cranks whose capture revision is unknown because the firmware changed
  // around them; they pool only with each other, but that pool can itself
  // straddle a capture step (733a #14-18 sit across 0.28/0.29, rev 1 -> 2,
  // +2.9 to +5 % in R). wearTrend ('segment-unknown') and baselineFromCranks
  // refuse it; the headline does too. provisionalSoh shows a figure instead,
  // and today's rule (`legacy`, D51) still raises the alerts.
  if (segment === 'null') {
    factors.push({
      label: 'Firmware change',
      value: 'the newest starts were recorded around a firmware update, so their capture revision is not known - no band until starts on one known revision',
      impact: 0,
    });
    return unknown(usable.length, factors, {
      subsets, legacy, segment, resistance: primary.r25,
      estimatedCca: primary.r25 != null ? ccaFromResistance(primary.r25, 25, chemistry) : null,
    });
  }

  let headline: SohSubset | null = null;
  let headlineSet: SohResult['headlineSet'] = null;
  let caption: string | null = null;
  if (primary.n >= MIN_CRANKS_FOR_A_BAND) {
    headline = primary;
    headlineSet = classified ? 'rested' : 'unclassified';
  } else if (classified && subsets.all.n >= MIN_CRANKS_FOR_A_BAND
      && (subsets.all.band === 'threshold' || subsets.all.band === 'replace')) {
    // C2: the rested headline cannot band, but every measurement-grade start
    // of the segment puts the battery at or under the replace line. Today's
    // code raised soh_replace on them; that alert is not lost. A 'watch' or
    // 'good' figure from restarts is never a band (D13): it stays in
    // subsets.all and `legacy` for the comparison row and B4.4's OR (D51).
    headline = subsets.all;
    headlineSet = 'all-grade';
    caption = ALL_GRADE_CAPTION;
  }

  const setNote = (s: SohSubset) => `${s.n} of ${HEADLINE_MEDIAN_N}`;
  if (!headline) {
    const restedN = primary.n;
    factors.push({
      label: 'Not enough starts yet',
      value: classified
        ? `${restedN} usable start${restedN === 1 ? '' : 's'} after 8 h or more of rest, of ${MIN_CRANKS_FOR_A_BAND} needed`
        : `${restedN} usable of ${MIN_CRANKS_FOR_A_BAND} needed`,
      impact: 0,
    });
    return unknown(usable.length, factors, {
      subsets, legacy, segment, resistance: primary.r25,
      estimatedCca: primary.r25 != null ? ccaFromResistance(primary.r25, 25, chemistry) : null,
    });
  }

  const recent = cranks.filter((c) => headline!.seqs.includes(c.seq) && usable.includes(c));
  const r25s = recent.map(r25Of).filter((x): x is number => x != null);
  const resistance25 = headline.r25!;
  const estimatedCca = ccaFromResistance(resistance25, 25, chemistry);
  const basis = refInfo.basis;
  const soh = headline.soh!;
  factors.push({
    label: 'Internal resistance',
    value: `${(resistance25 * 1000).toFixed(1)} mΩ vs ${(ref! * 1000).toFixed(1)} mΩ ${basis === 'baseline' ? 'when new' : basis === 'learned' ? 'over its first starts' : 'expected'}`,
    impact: soh - 1,
  });
  if (basis === 'learned' && refInfo.learned) {
    const L = refInfo.learned;
    factors.push({
      label: 'Reference',
      value: `learned from this battery's first ${L.n} starts after it was fitted (${(L.r25Lo * 1000).toFixed(2)}-${(L.r25Hi * 1000).toFixed(2)} mΩ)`
        + (L.restarts ? `; ${L.restarts} of them within 8 h of a drive, which can read up to ${(LEARNED_REF_HIGH_MAX * 100).toFixed(1)} % above or ${(RESTART_R_BIAS * 100).toFixed(1)} % below starts after 8 h of rest` : '')
        + `. Learned only over the first ${LEARNED_WINDOW_S / 86400} days after fitting, and it assumes the battery was new then`,
      impact: 0,
      state: 'context',
    });
  }
  factors.push({
    label: 'Starts used',
    value: headlineSet === 'rested' ? `Overnight starts (8 h or more): ${setNote(headline)}`
      : headlineSet === 'all-grade' ? `No 3 starts after 8 h of rest; ${setNote(headline)} measurement-grade starts, ${NOT_RESTED_INCLUDED}`
        : `${setNote(headline)} measurement-grade starts (rest not classified)`,
    impact: 0,
    state: 'context',
  });
  const arr = recent
    .map((c) => { const r = internalResistance(c); return r != null && r > 0 ? resistanceAt25C(r, c.tempC!) : null; })
    .filter((r): r is number => r != null).sort((a, b) => a - b);
  // Chris, 2026-10-22: sohByArrhenius stays computed (methods.ts' own rejected comparison row still reads
  // it), but the "Arrhenius would read X%" clause is hidden here - the one-sided case against it (SOH-6,
  // D14) reverses the 2026-09-25 "show both" call, so this factor no longer surfaces that comparison.
  const sohByArrhenius = arr.length ? sohFromResistance(arr[Math.floor(arr.length / 2)], ref!) : null;
  const temps = recent.map((c) => c.tempC).filter((t): t is number => t != null);
  factors.push({
    label: 'Temperature input',
    value: 'board temperature (follows engine-bay air within minutes; the battery lags by hours), not electrolyte'
      + (temps.length ? `: ${Math.min(...temps).toFixed(0)}–${Math.max(...temps).toFixed(0)} °C across these cranks` : '')
      + ', normalised with the CDR curve',
    impact: 0,
    state: 'context',
  });
  if (basis === 'rated' && DERATE_CHECKED[chemistry] == null) {
    factors.push({ label: 'Reference', value: `reference not checked for ${CHEM_NAME[chemistry]}`, impact: 0, state: 'warn' });
  }
  if (basis === 'rated' && input.ratingStandard != null && input.ratingStandard !== 'SAE') {
    factors.push({ label: 'Rating', value: `rated in ${input.ratingStandard}, compared as if SAE CCA (no conversion is made)`, impact: 0, state: 'warn' });
  }

  // Cranking voltage and calendar age are reported as CONTEXT, not as
  // additional penalties on the score: the dip is determined by the
  // resistance already counted (V_rest - I*R), and deducting for it punishes
  // one physical cause twice.
  //
  // ⚠️ E46 D1: JUDGED ON THE SUSTAINED VOLTAGE, BY isWeakCrank, NOT ON vMin. The 9.6 V floor is a sustained
  // criterion and vMin is the locked-rotor inrush instant, which takes every healthy car below it
  // (crankQuality.ts's header). This factor compared the worst vMin, so every vehicle carried a "check" under a
  // healthy status - Luke v2.2's crank #24 (1c8f5733cfae) dipped to 7.669 V while averaging 10.80 V. Over every
  // production crank of four boards (271 records, read 2026-12-02) vMin warned on 262 and isWeakCrank on none; 7 had
  // no verdict (6 with no trace, 1 partly recorded). Luke's replaced battery, at 45-50 % health, warned on 44 of its 44
  // judged starts and the new one fitted after it on 49 of 49: at the floor the dip told the two apart not at all. Its
  // depth does lean with the battery (the old one's dip was lower in 80 % of pairs), because the dip IS V_rest - I*R
  // (within 68 mV on 93 of their 94 starts, median 8 mV); the raw resistance, which the factors above grade, separates
  // the two in 99.8 % of pairs.
  // COVERAGE: the coldest of those starts was 7.6 °C and none that was fully recorded rested below 12.05 V, so that
  // data says nothing about cold or low-charge starts. The factor's behaviour there rests on the synthetic cold,
  // low-charge and restart cases in __tests__/crankingVoltageFactor.test.ts.
  //
  // ⚠️ OVER EVERY START OF THE LAST HEADLINE_WINDOW_DAYS, NOT THE HEADLINE'S. The headline keeps only
  // measurement-grade, rested starts, so it drops exactly the starts a weak battery fails on: at or below 0 °C,
  // under the SOC gate, and restarts. Judged over `recent`, a weak cold morning read "ok" beside its own Weak pill
  // (E46 D1 review). Each start here is the one its Weak / Normal pill judges (crankVerdict); a no-start and a
  // record that is not a start carry their own pill instead, so they are left out. A start with no verdict (no
  // stored trace, partly recorded, a record with no phase timing) is left out too, and the value says how many
  // were judged; with none judged, the factor says so.
  const judged = headlineWindow(cranks, now).filter((c) => !(c.flags & CFlag.NO_START) && !notAStart(c));
  const verdicts = judged.map((c) => input.crankVerdictOf?.(c))
    .filter((v): v is CrankVerdict & { sustained: number } => v != null && v.weak != null && v.sustained != null);
  if (verdicts.length) {
    const lowest = Math.min(...verdicts.map((v) => v.sustained));
    const weak = verdicts.some((v) => v.weak === true);
    factors.push({
      label: 'Cranking voltage',
      value: `weakest start in the last ${HEADLINE_WINDOW_DAYS} days averaged ${lowest.toFixed(2)} V once the starter was turning`
        + (weak ? ` — below the ${CRANK_FLOOR_V} V floor` : '')
        + (verdicts.length < judged.length
          ? ` (${verdicts.length} of ${judged.length} starts in the last ${HEADLINE_WINDOW_DAYS} days had a full trace)` : ''),
      impact: 0,
      ...(weak ? { state: 'warn' as const } : {}),
    });
  } else {
    factors.push({ label: 'Cranking voltage', value: CRANKING_NOT_JUDGED, impact: 0, state: 'context' });
  }
  if (installedAt) {
    const ageMonths = (now - installedAt) / (30.44 * 86400);
    factors.push({ label: 'Age', value: `${(ageMonths / 12).toFixed(1)} years in service`, impact: 0, state: 'context' });
  }

  const confidence = confidenceOf(r25s, resistance25, basis);
  const rho = resistance25 / ref!;
  const terms = sohTerms({
    precisionLo: headline.precisionLo!, precisionHi: headline.precisionHi!, value: soh, ...refTermArgs(refInfo), rho,
    ratedCcaSource: input.ratedCcaSource ?? null, groupRange: input.groupRange ?? null, chem: chemistry,
    crankTemps: recent.map((c) => c.tempC), ratedCca: input.ratedCca, ratedAh: input.ratedAh ?? null, deviceId: input.deviceId ?? null, segment,
  });
  // A headline taken from restarts ('all-grade') reads high: the one-sided restart term (B3.3 review round 2).
  const hTerms = classified && recent.some((c) => c.restClass !== 'rested') ? [...terms.terms, restartBiasTerm(soh, rho)] : terms.terms;
  const q = qualify('health_pct', soh * 100, hTerms, withLoadedCap(terms.caps, recent));

  return {
    soh, sohByArrhenius, confidence, resistance: resistance25, estimatedCca, reference: ref!, basis, ...(refInfo.learned ? { learned: refInfo.learned } : {}), band: headline.band,
    headlineSet, caption, precisionLo: headline.precisionLo, precisionHi: headline.precisionHi, coverage: headline.coverage,
    asOfEpochS: headline.asOfEpochS, segment, q, subsets, legacy, factors,
    cranksSeen: cranks.length, cranksUsable: usable.length, monthsRemaining: null,
  };
}

/* ------------------------------------------------------------------ *
 * What the Health figure SHOWS when there is no band (SOH-12)
 * ------------------------------------------------------------------ */

/** D53: the state-of-charge effect on a below-gate figure (provenance 'soc-r-effect', an ASSUMPTION). */
export { SOC_R_EFFECT, RESTART_R_BIAS };

/**
 * The caption of the 'restarts' provisional source: every start whose rest class is not 'rested' - restarts after
 * a drive AND starts whose rest was not determined ('unknown'). That source filters rested starts out, so "not
 * known to follow 8 h of rest" is true of every start in it. B5.3: it read "from restarts after a drive", which
 * was true of only the first kind (a conservative mislabel; no figure or band changes with the words).
 */
export const RESTARTS_CAPTION = 'from starts not known to follow 8 h of rest';

/**
 * The factor "Cranking voltage" when no start of the last HEADLINE_WINDOW_DAYS has a verdict (crankVerdict null: no
 * stored trace, partly recorded, or no phase timing). Context, not a check: there is nothing to judge, and vMin is
 * not a substitute (E46 D1).
 */
export const CRANKING_NOT_JUDGED = `not judged: no full stored trace of the starts in the last ${HEADLINE_WINDOW_DAYS} days`;

/** What the C2 all-grade set holds besides its rested starts (the 'Starts used' factor and ALL_GRADE_CAPTION). */
const NOT_RESTED_INCLUDED = 'including starts not known to follow 8 h of rest';

/**
 * The caption of the C2 all-grade headline (B5.3 review round 2). That set is EVERY measurement-grade start of
 * the segment (subsets.all), taken only when fewer than 3 rested starts exist - so it can hold 1-2 rested starts
 * as well as restarts and starts whose rest was not determined. RESTARTS_CAPTION ("from starts not known to
 * follow 8 h of rest") claimed none of them was rested, false on 733a #24-26 (rested #21 and #23 are in the set).
 * Under 3 rested starts out of 3 or more, at least one start in it is not known to be rested, so "including" is
 * true whatever the mix. Words only: no figure, band or term changes.
 */
export const ALL_GRADE_CAPTION = `from measurement-grade starts, ${NOT_RESTED_INCLUDED}`;

/**
 * A health figure to SHOW when computeSoh gives no band (SOH-12).
 *
 * ⚠️ PROVISIONAL, AND ONLY A FIGURE. It never sets a band, so it moves no
 * alert, no pill and no fleet order. Sources, in order, from the newest
 * capture segment only:
 *   1. 1-2 rested starts (or, for an unclassified caller, 1-2 usable starts):
 *      "N of 3 starts after 8 h of rest needed". No rank interval exists under
 *      3 starts (medianInterval returns null), so lo/hi are null;
 *   2. measurement-grade starts not known to follow 8 h of rest (restarts
 *      after a drive, and rest class 'unknown'): RESTARTS_CAPTION, with the
 *      rank interval when there are 3 or more;
 *   0. the newest usable starts sit in an ambiguity window (segment 'null'):
 *      "recorded around a firmware update", no rank interval;
 *   3. starts refused only below the 70 % gate or with an uncertain rest (a
 *      rest-uncertain start is tested against the gate as well). D53
 *      / C18: Rough, a one-sided term for the charge effect, and NO rank
 *      interval (the narrow range would hide the largest error): "measured
 *      at about N % charge - not a health measurement; charge and re-test".
 * Never from a no-start, no-temperature, temp-frozen, too-cold,
 * temp-implausible, rest-too-low, clipped or data-quality-refused crank.
 */
export interface ProvisionalSoh {
  soh: number;
  estimatedCca: number | null;
  /** The caption: why this is not a full health figure. */
  reason: string;
  /** The rank interval (health, capped at 1), when it may be shown; null below the gate (D53). */
  lo: number | null;
  hi: number | null;
  source: 'rested-few' | 'restarts' | 'soft' | 'segment-unknown';
  /**
   * The Qualified figure. Soft source: the reference terms of sohTerms
   * (derate on the rated basis, temperature curve, catalogue rating) without
   * a rank interval, plus the one-sided charge term when any below-gate crank
   * is used and the one-sided restart term when any rest-uncertain one is;
   * capped Rough or lower. Restarts source: the reference terms, the rank
   * interval and the restart term (they read high). Segment-unknown source:
   * the reference terms without a rank interval, the restart term when any
   * member is classified and not rested, capped outside-validated-domain.
   * Rested-few source (B5.3, closing the OPEN_WORK E4 item "a 'rested-few'
   * provisional health has no Qualified"; it was null, and the comment said
   * its rank interval was shown as lo/hi, which medianInterval never gives
   * under 3 starts): the reference terms without a rank interval, the
   * per-crank resistance scatter in its place (r-repeat and r25-condition, a
   * single start's, not divided by the root of n), and the cap few-starts
   * (Rough at best); single-observation as well on one start (sohTerms).
   */
  q: Qualified | null;
  n: number;
  /**
   * E34: the seqs of the starts the figure read (the subset's own, as computeSoh's subsets carry them), so a crank
   * screen can say whether this provisional figure uses a start it refuses for the headline - a re-crank refused
   * 'rest-uncertain' is still read here (SOFT_REFUSALS). Pooled seqs on a merged vehicle (fleetHealth.pooledSeq).
   */
  seqs: number[];
}

export function provisionalSoh(input: SohInput, soh: SohResult | null | undefined): ProvisionalSoh | null {
  if (soh && soh.band !== 'unknown') return null;          // the real figure is shown
  const { cranks, chemistry } = input;
  if (!isChemistry(chemistry)) return null;
  const anchors = input.restedOcv ?? [];
  const graded = cranks.map((c) => ({ c, refusal: measurementRefusal(c, chemistry, restedAnchorBefore(anchors, c.epochS)) }));
  const usable = graded.filter((g) => !g.refusal).map((g) => g.c);
  // E45 (d): the learned reference only for a figure of its own segment (referenceFor) - the headline's, else the
  // newest measurement-grade start's, as computeSoh picks it.
  const refInfo = referenceFor(input, soh?.segment ?? (usable.length ? crankSegmentKey(usable[0]) : null));
  if (!refInfo) return null;                               // D16: no rating, no figure
  const ref = refInfo.ref;
  const classified = cranks.some((c) => c.restClass !== undefined);
  const fig = (s: SohSubset, reason: string, source: ProvisionalSoh['source'], showInterval: boolean): ProvisionalSoh | null => {
    if (s.r25 == null || s.soh == null) return null;
    return {
      soh: s.soh, estimatedCca: ccaFromResistance(s.r25, 25, chemistry), reason, source, n: s.n, seqs: [...s.seqs],
      lo: showInterval ? s.precisionLo : null, hi: showInterval ? s.precisionHi : null, q: null,
    };
  };
  if (usable.length) {
    const seg = crankSegmentKey(usable[0]);
    const inSeg = usable.filter((c) => crankSegmentKey(c) === seg);
    if (seg === 'null') {
      // An ambiguity window: computeSoh gives no band (it may straddle a
      // capture step), so a figure only, and no rank interval.
      const restedOnly = inSeg.filter((c) => !classified || c.restClass === 'rested');
      const members = restedOnly.length ? restedOnly : inSeg;
      const s0 = sohSubset(members, ref, restedOnly.length ? (classified ? 'rested' : 'unclassified') : 'restarts');
      const f0 = fig(s0, 'recorded around a firmware update - capture revision not known', 'segment-unknown', false);
      if (!f0) return null;
      // ⚠️ THE SAME QUALIFIED AS THE RESTARTS SOURCE (B3.3 review round 3):
      // the reference terms (no rank interval here), the one-sided restart
      // term when any member is classified and not rested (a figure from
      // restarts reads high), and capped outside-validated-domain, since the
      // set may straddle a capture step no term sizes. A zero-width range is
      // withheld, never shown as exact.
      const used = s0.seqs.map((q) => members.find((c) => c.seq === q)?.tempC ?? null);
      const rho0 = s0.r25! / ref;
      const t0 = sohTerms({
        precisionLo: f0.soh, precisionHi: f0.soh, value: f0.soh, ...refTermArgs(refInfo), rho: rho0,
        ratedCcaSource: input.ratedCcaSource ?? null, groupRange: input.groupRange ?? null, chem: chemistry,
        crankTemps: used, ratedCca: input.ratedCca, ratedAh: input.ratedAh ?? null, deviceId: input.deviceId ?? null,
      });
      const terms0: Term[] = t0.terms.filter((t) => t.id !== 'soh-precision');
      const notRested = s0.seqs.some((q) => { const rc = members.find((c) => c.seq === q)?.restClass; return rc !== undefined && rc !== 'rested'; });
      if (notRested) terms0.push(restartBiasTerm(f0.soh, rho0));
      const caps0: Cap[] = withLoadedCap([...new Set<Cap>([...t0.caps, 'outside-validated-domain'])], s0.seqs.map((q) => members.find((c) => c.seq === q)));
      let q0 = qualify('health_pct', f0.soh * 100, terms0, caps0);
      if (q0.value != null && !(q0.hi! > q0.lo!)) q0 = qualify('health_pct', null, terms0, caps0);
      return { ...f0, q: q0 };
    }
    const restedMembers = inSeg.filter((c) => !classified || c.restClass === 'rested');
    const rested = sohSubset(restedMembers, ref, classified ? 'rested' : 'unclassified');
    if (rested.n >= 1 && rested.n < MIN_CRANKS_FOR_A_BAND) {
      const fr = fig(rested, classified
        ? `${rested.n} of ${MIN_CRANKS_FOR_A_BAND} starts after 8 h of rest needed`
        : `${rested.n} of ${MIN_CRANKS_FOR_A_BAND} starts needed`, 'rested-few', true);
      if (!fr) return null;
      // ⚠️ NO FIGURE WITHOUT ITS TIER (B5.3; B4.1's refusal). With 1-2 starts there is no rank interval, so the
      // spread between starts stands in for it: one start's 1-sigma repeatability and condition scatter (health
      // moves with R: sohRTerm, rho x sigma points each side), never divided by the root of n. Plus every reference term the headline
      // carries, and the cap few-starts (Rough at best). A zero-width range is withheld, never shown as exact.
      const usedR = rested.seqs.map((q) => restedMembers.find((c) => c.seq === q)?.tempC ?? null);
      const rhoR = rested.r25! / ref;
      const tr = sohTerms({
        precisionLo: fr.soh, precisionHi: fr.soh, value: fr.soh, ...refTermArgs(refInfo), rho: rhoR,
        ratedCcaSource: input.ratedCcaSource ?? null, groupRange: input.groupRange ?? null, chem: chemistry,
        crankTemps: usedR, ratedCca: input.ratedCca, ratedAh: input.ratedAh ?? null, deviceId: input.deviceId ?? null, segment: seg,
      });
      const spread: Term[] = crankRTerms(1).terms.map((x) => { const e = sohRTerm(fr.soh, x.lo, rhoR); return { ...x, lo: e.lo * 100, hi: e.hi * 100 }; });
      // B5.3 review round 2: the DEPRECATED unclassified path takes every usable start, restarts included, so its
      // figure carries the one-sided restart term too (only ever widens; fleetHealth always classifies).
      const termsR: Term[] = [...tr.terms.filter((x) => x.id !== 'soh-precision'), ...spread, ...(classified ? [] : [restartBiasTerm(fr.soh, rhoR)])];
      const capsR: Cap[] = withLoadedCap([...new Set<Cap>([...tr.caps, 'few-starts'])], rested.seqs.map((q) => restedMembers.find((c) => c.seq === q)));
      let qr = qualify('health_pct', fr.soh * 100, termsR, capsR);
      if (qr.value != null && !(qr.hi! > qr.lo!)) qr = qualify('health_pct', null, termsR, capsR);
      return { ...fr, q: qr };
    }
    if (classified) {
      const restartCranks = inSeg.filter((c) => c.restClass !== 'rested');
      const restarts = sohSubset(restartCranks, ref, 'restarts');
      const f = restarts.n >= 1 ? fig(restarts, RESTARTS_CAPTION, 'restarts', true) : null;
      if (f) {
        // ⚠️ A FIGURE FROM RESTARTS READS HIGH (B3.3 review round 2): its
        // Qualified carries the reference terms, the rank interval when there
        // is one, and the one-sided restart term on the low side.
        const used = restarts.seqs.map((q) => restartCranks.find((c) => c.seq === q)?.tempC ?? null);
        const rhoF = restarts.r25! / ref;
        const t = sohTerms({
          precisionLo: restarts.precisionLo ?? f.soh, precisionHi: restarts.precisionHi ?? f.soh, value: f.soh, ...refTermArgs(refInfo), rho: rhoF,
          ratedCcaSource: input.ratedCcaSource ?? null, groupRange: input.groupRange ?? null, chem: chemistry,
          crankTemps: used, ratedCca: input.ratedCca, ratedAh: input.ratedAh ?? null, deviceId: input.deviceId ?? null, segment: seg,
        });
        // B5.5 (OPEN_WORK E4 build-59 item 1, B5.3 review round 3): with 1-2 restarts there is no rank interval,
        // so - as the rested-few path since B5.3 - one start's resistance scatter stands in for it (crankRTerms(1)
        // on the linear scale, rho x sigma points each side, never divided by the root of n). Only ever widens.
        const spread: Term[] = restarts.n < MIN_CRANKS_FOR_A_BAND
          ? crankRTerms(1).terms.map((x) => { const e = sohRTerm(f.soh, x.lo, rhoF); return { ...x, lo: e.lo * 100, hi: e.hi * 100 }; }) : [];
        return { ...f, q: qualify('health_pct', f.soh * 100, [...t.terms, ...spread, restartBiasTerm(f.soh, rhoF)],
          withLoadedCap(t.caps, restarts.seqs.map((q) => restartCranks.find((c) => c.seq === q)))) };
      }
    }
  }
  // 3. Soft refusals only: refusalCore with the soft gates skipped must admit the crank.
  const soft = graded
    .filter((g) => g.refusal && SOFT_REFUSALS.includes(g.refusal.reason) && refusalCore(g.c, chemistry, null, true) == null
      && !(g.c.flags & CFlag.NO_START) && r25Of(g.c) != null)
    .slice(0, HEADLINE_MEDIAN_N);
  if (!soft.length) return null;
  const seg = crankSegmentKey(soft[0].c);
  const sameSeg = soft.filter((g) => crankSegmentKey(g.c) === seg);
  const s = sohSubset(sameSeg.map((g) => g.c), ref, 'all');
  if (s.r25 == null || s.soh == null) return null;
  const rhoS = s.r25 / ref;
  // ⚠️ THE PROVISIONAL RANGE CARRIES EVERY REFERENCE TERM THE BANDED FIGURE
  // CARRIES (B3.3 review). It is computed on the same reference - derate (on
  // the rated basis), temperature curve, catalogue rating - so it takes the
  // same sohTerms, minus the rank interval (D53: none below the gate), plus
  // the one-sided charge term whenever ANY below-gate crank is in the median
  // set, sized at the LOWEST charge among them (C18). A rest-uncertain set
  // without a below-gate crank still carries the reference terms: never a
  // zero-width range that would claim the battery is no worse than the reading.
  //
  // ⚠️ A REST-UNCERTAIN CRANK IS ALSO TESTED AGAINST THE GATE (B3.3 review
  // round 3). refusalCore returns 'rest-uncertain' BEFORE it reaches the SoC
  // gate, so a rest-uncertain start on a discharged battery used to count as
  // unrested only: no charge term, no charge caption, and a narrow range
  // biased low - a flat battery shown as worn (C18 / D53, the Falcon failure
  // mode). A weak battery's second attempt after a quick failure is exactly
  // where REST_UNCERTAIN is likely. Its charge is read with the same
  // sohSocGate and anchor rule the gate uses; under the gate it joins the
  // low-charge set (and keeps its restart term).
  const chargeOf = (g: (typeof sameSeg)[number]): number | null => {
    const r = g.refusal!;
    if (r.reason === 'below-soc-gate') return r.socPct;
    if (r.reason !== 'rest-uncertain') return null;
    const gate = sohSocGate(g.c, chemistry, restedAnchorBefore(anchors, g.c.epochS));
    return gate.soc == null || gate.soc < MIN_SOC_FOR_SOH ? Math.round((gate.soc ?? 0) * 100) : null;
  };
  const lowCharge = sameSeg.map(chargeOf).filter((x): x is number => x != null);
  const unrested = sameSeg.filter((g) => g.refusal!.reason === 'rest-uncertain').length;
  let reason: string;
  let hiTerm = 0;
  if (lowCharge.length) {
    const pcts = lowCharge.slice().sort((a, b) => a - b);
    const pct = pcts[Math.floor(pcts.length / 2)];
    reason = `measured at about ${pct} % charge`
      + (unrested > 0 ? ` (${unrested} of ${sameSeg.length} starts without a full rest)` : '')
      + ' - not a health measurement; charge and re-test';
    hiTerm = Math.max(0, sohScaledR(s.soh, 1 / (1 + SOC_R_EFFECT.gainMax * Math.max(0, SOC_R_EFFECT.kneeSoc - pcts[0] / 100)), rhoS) - s.soh) * 100;
  } else {
    reason = 'the battery had not rested before these starts - not a health measurement';
  }
  const ref0 = sohTerms({
    precisionLo: s.soh, precisionHi: s.soh, value: s.soh, ...refTermArgs(refInfo), rho: rhoS,
    ratedCcaSource: input.ratedCcaSource ?? null, groupRange: input.groupRange ?? null, chem: chemistry,
    crankTemps: sameSeg.map((g) => g.c.tempC), ratedCca: input.ratedCca, ratedAh: input.ratedAh ?? null, deviceId: input.deviceId ?? null,
  });
  const terms: Term[] = ref0.terms.filter((t) => t.id !== 'soh-precision');
  if (hiTerm > 0) terms.push({ id: 'soc-r-effect', label: 'Charge below the 70 % gate (reads low)', kind: 'bound', lo: 0, hi: hiTerm, resolved: false });
  // Rest-uncertain starts are restarts in effect (the firmware says R_int is soft): they read high (review round 2).
  if (unrested > 0) terms.push(restartBiasTerm(s.soh, rhoS));
  // E34: a loaded start refused only below the gate (on its anchor) can sit in this set; it carries its cap.
  const caps: Cap[] = withLoadedCap([...new Set<Cap>([...ref0.caps, 'outside-validated-domain'])], sameSeg.map((g) => g.c));
  let q = qualify('health_pct', s.soh * 100, terms, caps);
  // Belt and braces: a figure whose range has no width is withheld, never shown as exact.
  if (q.value != null && !(q.hi! > q.lo!)) q = qualify('health_pct', null, terms, caps);
  return { soh: s.soh, estimatedCca: ccaFromResistance(s.r25, 25, chemistry), reason, source: 'soft', lo: null, hi: null, q, n: s.n, seqs: [...s.seqs] };
}

/* ------------------------------------------------------------------ *
 * The resistance chart (SOH-14)
 * ------------------------------------------------------------------ */

export interface ResistanceTrendPoint {
  t: number;
  /** CDR R25, milliohms. */
  v: number;
  /** Half-width of the cold-curve uncertainty, milliohms (0 at 21 °C or warmer). */
  u: number;
  /** The app-R capture segment (crankSegmentKey). */
  segment: string;
  restClass: RestClass | null;
  seq: number;
}

/**
 * The resistance-over-time series a chart may draw: one point per
 * MEASUREMENT-GRADE crank (SOH-14), CDR R25 in milliohms with its cold-curve
 * width, its capture segment and its rest class, oldest first.
 *
 * ⚠️ A POINT IS DROPPED, NEVER DRAWN AS 0, AND NEVER DRAWN FROM A REFUSED
 * CRANK. It needs a real time, the board's own measured r_int (a crank the
 * board could not measure is not one to put on a health trend), the app's
 * internalResistance, and isMeasurementGrade with the battery's chemistry and
 * rested anchors - so no frozen, no-temperature, rail, ground-test,
 * rest-uncertain or below-gate crank is ever plotted. Without opts the
 * documented Flooded default and no anchors apply (strict).
 */
export function resistanceTrendPoints(
  cranks: GradedCrank[],
  opts: { chemistry?: Chemistry; anchors?: readonly RestedAnchor[] } = {},
): ResistanceTrendPoint[] {
  const out: ResistanceTrendPoint[] = [];
  for (const c of cranks) {
    if (c.epochS == null || !Number.isFinite(c.epochS) || c.epochS <= 0) continue;
    if (measuredRInt(c.rInt) == null) continue;
    if (c.flags & (CFlag.NO_START | CFlag.CURRENT_CLIPPED)) continue;
    if (!isMeasurementGrade(c, opts.chemistry, restedAnchorBefore(opts.anchors ?? [], c.epochS))) continue;
    const r25 = r25Of(c);
    if (r25 == null || !Number.isFinite(r25) || r25 <= 0) continue;
    const u = cdrCurveUncertainty(c.tempC!);
    out.push({
      t: c.epochS, v: r25 * 1000, u: Number.isFinite(u) ? r25 * 1000 * u : Infinity,
      segment: crankSegmentKey(c), restClass: c.restClass ?? null, seq: c.seq,
    });
  }
  return out.sort((a, b) => a.t - b.t);
}

/* ------------------------------------------------------------------ *
 * End of life (deprecated constants, C4)
 * ------------------------------------------------------------------ */

/**
 * DEPRECATED (C4, superseded in the guard ratchet by wearTrend's
 * WEAR_MIN_DAYS = 20 day means and WEAR_MIN_SPAN_DAYS = 90). Kept so the
 * vehicle screen's legacy gate keeps compiling until B4.1 removes it.
 * ARCHITECTURE D.6: a life projection needed at least ten qualifying cranks
 * spread over at least ninety days.
 */
export const MONTHS_REMAINING_MIN_CRANKS = 10;
export const MONTHS_REMAINING_MIN_SPAN_DAYS = 90;
