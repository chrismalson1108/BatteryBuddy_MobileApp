/**
 * makeBattery: a synthetic 12 V lead-acid starter battery with HIDDEN truths (plan B2.3, PRE-10).
 *
 * ⚠️ SYNTHETIC, MODEL-CONDITIONAL. The truths (R25_true, derate, SoH, capacity factor, temperature-curve
 * variant, OCV tempco K, R(SoC) gain, charge efficiency) are the generator's, perturbed away from the models
 * the app uses, and they live ONLY in `SynthBattery.truth`. What the app is allowed to know is
 * `SynthBattery.ratings` (CCA, Ah, chemistry), which is all a fixture header carries. Nothing in src/ may
 * import this directory (plan 14.1 C13; synthTwin.test.ts scans for it).
 *
 * Sources, each labelled:
 * - PHYSICS: the OCV table (docs/research/soc-soh-science.md Appendix A/C, decision D1) - imported from the
 *   app's chemistry.ts because it IS that table, with the generator's own K on top; R_new = (12.6 − 7.2) ×
 *   derate / CCA (SAE J537 endpoints, decision D3); the CDR's four temperature gains (−20 °C 1.55, 0 °C 1.20,
 *   25 °C 1.00, 60 °C 0.95); `capacityFactor` copied from the firmware's src/Soc.h (Senior-Design-2336-
 *   BatteryBuddy, read at 81e8721) - copied, not imported, because the app has no copy of it.
 * - ASSUMPTIONS: the R(SoC) shape 1 + 0.3 × max(0, 0.8 − SoC), perturbed ± 50 % (plan B2.3); the charge
 *   efficiency range; the ageing law (geometric resistance growth per month).
 */
import { Chemistry } from '../../src/device/contract';
import { OCV_TABLE } from '../../src/domain/chemistry';
import type { Rng } from './noise';
import { makeRng, subSeed } from './noise';

/* ------------------------------------------------------------- constants */

/** SAE J537 endpoints times the derate give R_new: (12.6 − 7.2) = 5.4 V (decision D3). */
export const R_NEW_VOLTS = 12.6 - 7.2;
/** The app's rule-of-thumb derate (sohEstimation.ts CCA_DERATE). R25_true scales by derateTrue / 0.42. */
export const APP_DERATE = 0.42;
/** Plan B2.3 / 4.5: derateTrue ∈ [0.35, 0.50] in-box; plan 14.1 C13 adds 0.30 and 0.55 out of box. */
export const DERATE_BOX = Object.freeze({ lo: 0.35, hi: 0.50, outOfBox: [0.30, 0.55] as const });
/** Plan B2.3: kTrue ∈ [0, 4.3] mV/°C in-box (plan 4.5's K range); C13: 4.3-6 mV/°C out of box. */
export const K_BOX_MV = Object.freeze({ lo: 0, hi: 4.3, outLo: 4.3, outHi: 6 });
/** Plan 4.5: true capacity ∈ [0.60, 1.05] × rated. */
export const CAP_FACTOR_BOX = Object.freeze({ lo: 0.60, hi: 1.05 });
/** Plan B2.3 refusal: a CCA/Ah ratio outside 3-28 is not a starter battery the generator will make. */
export const CCA_PER_AH_BOX = Object.freeze({ lo: 3, hi: 28 });
/** ASSUMPTION: charge acceptance efficiency, drawn per battery (the app's CHARGE_EFFICIENCY is 0.85-0.95). */
export const ETA_CHARGE_BOX = Object.freeze({ lo: 0.80, hi: 0.97 });

/** The CDR's stated gains (temperature, divisor). PHYSICS/SPEC: the team's CDR. */
export const CDR_KNOTS: readonly (readonly [number, number])[] = Object.freeze([
  [-20, 1.55], [0, 1.20], [25, 1.00], [60, 0.95],
] as const);

export type CurveVariant = 'cdr' | 'cdr-0to25x0.5' | 'cdr-0to25x1.5';
export const CURVE_VARIANTS: readonly CurveVariant[] = Object.freeze(['cdr', 'cdr-0to25x0.5', 'cdr-0to25x1.5']);

/**
 * R(T) / R(25 °C) for a curve variant. 'cdr' is the CDR's piecewise-linear curve, clamped outside
 * −20..60 °C. The two perturbed variants scale the CDR's 0-25 °C slope by 0.5 or 1.5 (plan B2.3) and keep
 * the −20..0 °C slope from the new 0 °C value; above 25 °C they are the CDR's.
 */
export function curveFactor(variant: CurveVariant, tempC: number): number {
  const k = variant === 'cdr' ? 1 : variant === 'cdr-0to25x0.5' ? 0.5 : variant === 'cdr-0to25x1.5' ? 1.5 : NaN;
  if (!Number.isFinite(k)) throw new RangeError(`unknown curve variant ${String(variant)}`);
  const f0 = 1.00 + (1.20 - 1.00) * k;                // factor at 0 °C
  const f20 = f0 + (1.55 - 1.20);                       // −20 °C keeps the CDR's −20..0 step
  if (tempC <= -20) return f20;
  if (tempC <= 0) return f20 + (tempC + 20) * (f0 - f20) / 20;
  if (tempC <= 25) return f0 + tempC * (1.00 - f0) / 25;
  if (tempC <= 60) return 1.00 + (tempC - 25) * (0.95 - 1.00) / 35;
  return 0.95;
}

/** The firmware's capacityFactor(T) (src/Soc.h): available capacity relative to 25 °C. */
export function capacityFactor(tempC: number): number {
  if (tempC <= -20) return 0.60;
  if (tempC <= 0) return 0.60 + (tempC + 20) * (0.80 - 0.60) / 20;
  if (tempC <= 25) return 0.80 + tempC * (1.00 - 0.80) / 25;
  if (tempC <= 40) return 1.00 + (tempC - 25) * (1.02 - 1.00) / 15;
  return 1.02;
}

/* ------------------------------------------------------------------ types */

/** What the app may know: the label. */
export interface BatteryRatings { cca: number; ah: number; chem: Chemistry }

/** HIDDEN. Never in a fixture, never in an estimator input. */
export interface BatteryTruth {
  stratum: 'in-box' | 'out-of-box';
  derateTrue: number;
  sohTrue: number;
  /** R_new under the TRUE derate: 5.4 × derateTrue / CCA. */
  rNewTrueOhm: number;
  /** 2.268 × (derateTrue / 0.42) / CCA / sohTrue (plan B2.3). */
  r25TrueOhm: number;
  capFactorTrue: number;
  curveVariant: CurveVariant;
  /** OCV tempco, V/°C. */
  kTrueVPerC: number;
  /** R(SoC) = 1 + rSocGain × max(0, 0.8 − SoC); 0.3 perturbed ± 50 %. */
  rSocGain: number;
  etaChargeTrue: number;
  /** Fractional growth of R25 per month (0 = no ageing over the scenario). */
  rGrowthPerMonth: number;
}

export interface SynthBattery { ratings: BatteryRatings; truth: BatteryTruth }

export interface MakeBatteryOpts {
  cca: number;
  ah: number;
  chem: Chemistry;
  seed: number;
  /** 'out-of-box' (plan 14.1 C13) draws K from 4.3-6 mV/°C and the derate from {0.30, 0.55}. */
  stratum?: 'in-box' | 'out-of-box';
  sohTrue?: number;
  derateTrue?: number;
  capFactorTrue?: number;
  curveVariant?: CurveVariant;
  /** mV/°C. */
  kTrue?: number;
  rSocGain?: number;
  etaChargeTrue?: number;
  rGrowthPerMonth?: number;
}

/* ------------------------------------------------------------------ make */

function inRange(name: string, x: number, lo: number, hi: number): void {
  if (!Number.isFinite(x) || x < lo || x > hi) throw new RangeError(`${name} ${x} outside ${lo}..${hi}`);
}

export function makeBattery(o: MakeBatteryOpts): SynthBattery {
  if (!(o.chem === Chemistry.Flooded || o.chem === Chemistry.AGM || o.chem === Chemistry.EFB || o.chem === Chemistry.Gel)) {
    throw new RangeError(`unknown chemistry ${String(o.chem)}`);
  }
  inRange('cca', o.cca, 1, 5000);
  inRange('ah', o.ah, 1, 1000);
  const ratio = o.cca / o.ah;
  if (ratio < CCA_PER_AH_BOX.lo || ratio > CCA_PER_AH_BOX.hi) {
    throw new RangeError(`CCA/Ah ratio ${ratio.toFixed(2)} outside ${CCA_PER_AH_BOX.lo}-${CCA_PER_AH_BOX.hi}: refused`);
  }
  const stratum = o.stratum ?? 'in-box';
  const rng: Rng = makeRng(subSeed(o.seed, 'battery'));
  const out = stratum === 'out-of-box';

  if (stratum !== 'in-box' && stratum !== 'out-of-box') throw new RangeError(`unknown stratum ${String(stratum)}`);
  // The label is enforced, not trusted: an 'out-of-box' battery must actually carry C13's out-of-box truths
  // (derate exactly 0.30 or 0.55, K in 4.3-6 mV/°C), or B4.8 would count an in-box run in the wrong stratum.
  const derateTrue = o.derateTrue ?? (out ? rng.pick(DERATE_BOX.outOfBox) : rng.uniform(DERATE_BOX.lo, DERATE_BOX.hi));
  if (out) {
    if (!DERATE_BOX.outOfBox.some((d) => d === derateTrue)) {
      throw new RangeError(`derateTrue ${derateTrue} is not an out-of-box derate (${DERATE_BOX.outOfBox.join(' or ')}, plan 14.1 C13)`);
    }
  } else inRange('derateTrue', derateTrue, DERATE_BOX.lo, DERATE_BOX.hi);
  const kMv = o.kTrue ?? (out ? rng.uniform(K_BOX_MV.outLo, K_BOX_MV.outHi) : rng.uniform(K_BOX_MV.lo, K_BOX_MV.hi));
  if (out) inRange('kTrue (mV/°C, out-of-box)', kMv, K_BOX_MV.outLo, K_BOX_MV.outHi);
  else inRange('kTrue (mV/°C)', kMv, K_BOX_MV.lo, K_BOX_MV.hi);
  const sohTrue = o.sohTrue ?? rng.uniform(0.55, 1.0);
  inRange('sohTrue', sohTrue, 0.2, 1.2);
  const capFactorTrue = o.capFactorTrue ?? rng.uniform(CAP_FACTOR_BOX.lo, CAP_FACTOR_BOX.hi);
  inRange('capFactorTrue', capFactorTrue, 0.3, 1.2);
  const curveVariant = o.curveVariant ?? rng.pick(CURVE_VARIANTS);
  curveFactor(curveVariant, 25);
  const rSocGain = o.rSocGain ?? 0.3 * rng.uniform(0.5, 1.5);
  inRange('rSocGain', rSocGain, 0, 1);
  const etaChargeTrue = o.etaChargeTrue ?? rng.uniform(ETA_CHARGE_BOX.lo, ETA_CHARGE_BOX.hi);
  inRange('etaChargeTrue', etaChargeTrue, 0.5, 1);
  const rGrowthPerMonth = o.rGrowthPerMonth ?? 0;
  inRange('rGrowthPerMonth', rGrowthPerMonth, 0, 0.5);

  const rNewTrueOhm = (R_NEW_VOLTS * derateTrue) / o.cca;
  return {
    ratings: { cca: o.cca, ah: o.ah, chem: o.chem },
    truth: {
      stratum, derateTrue, sohTrue, rNewTrueOhm, r25TrueOhm: rNewTrueOhm / sohTrue, capFactorTrue, curveVariant,
      kTrueVPerC: kMv / 1000, rSocGain, etaChargeTrue, rGrowthPerMonth,
    },
  };
}

/* ------------------------------------------------------------- physics */

/** OCV at equilibrium: the chemistry's table (D1) at 25 °C plus the battery's own K × (T − 25). */
export function ocvEqV(b: SynthBattery, soc: number, tBattC: number): number {
  const t = OCV_TABLE[b.ratings.chem];
  const x = Math.max(0, Math.min(1, soc)) * (t.length - 1);
  const i = Math.min(t.length - 2, Math.floor(x));
  return t[i] + (t[i + 1] - t[i]) * (x - i) + b.truth.kTrueVPerC * (tBattC - 25);
}

/** R25 after `months` of ageing. */
export function r25At(b: SynthBattery, months: number): number {
  return b.truth.r25TrueOhm * Math.pow(1 + b.truth.rGrowthPerMonth, Math.max(0, months));
}

/** True SoH after `months`: R_new_true / R25(t). */
export function sohAt(b: SynthBattery, months: number): number {
  return b.truth.rNewTrueOhm / r25At(b, months);
}

/** The battery's true crank (and small-load) resistance at a battery temperature and SoC. */
export function rTrueOhm(b: SynthBattery, tBattC: number, soc: number, months = 0): number {
  return r25At(b, months) * curveFactor(b.truth.curveVariant, tBattC) * (1 + b.truth.rSocGain * Math.max(0, 0.8 - soc));
}

/** Plan B2.3: capacity = ah × capFactorTrue × capacityFactor(T) (the firmware's law - an assumption here). */
export function capacityAhAt(b: SynthBattery, tBattC: number): number {
  return b.ratings.ah * b.truth.capFactorTrue * capacityFactor(tBattC);
}

/** Months until true SoH reaches `condemnSoh`, or null if it never does under this ageing law. */
export function monthsToCondemn(b: SynthBattery, condemnSoh: number, fromMonths = 0): number | null {
  const s = sohAt(b, fromMonths);
  if (s <= condemnSoh) return 0;
  const g = b.truth.rGrowthPerMonth;
  if (!(g > 0)) return null;
  return Math.log(s / condemnSoh) / Math.log(1 + g);
}
