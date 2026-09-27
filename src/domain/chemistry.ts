/**
 * Lead-acid battery electrochemistry reference data and conversions.
 *
 * Everything here is for a 12 V (6-cell) starter battery. Values marked
 * [WELL-ESTABLISHED] are consistent across manufacturer literature; values
 * marked [RULE OF THUMB] vary by source and manufacturer and should be treated
 * as tunable, not as physics. The UI must never present a derived number with
 * more confidence than its worst input.
 */

import { Chemistry } from '../device/contract';

/* ------------------------------------------------------------------ *
 * Open-circuit voltage -> state of charge
 * ------------------------------------------------------------------ */

/**
 * Resting OCV at 25 °C, in volts, indexed 0..10 => 0%..100% SoC in 10% steps.
 * [WELL-ESTABLISHED] AGM and gel rest measurably higher than flooded at the
 * same SoC — using a flooded table on an AGM battery reads roughly 10–15% low,
 * which is exactly the kind of silent error that makes a monitor useless.
 */
/** The chemistries OCV_TABLE actually has a curve for - see isMeasurementGrade. */
export const OCV_CHEMISTRIES: ReadonlySet<number> = new Set([
  Chemistry.Flooded, Chemistry.AGM, Chemistry.EFB, Chemistry.Gel,
]);

export const OCV_TABLE: Record<Chemistry, readonly number[]> = {
  [Chemistry.Flooded]: [11.30, 11.51, 11.66, 11.81, 11.96, 12.10, 12.28, 12.36, 12.46, 12.58, 12.70],
  [Chemistry.AGM]:     [11.40, 11.58, 11.75, 11.90, 12.05, 12.20, 12.35, 12.50, 12.65, 12.75, 12.85],
  [Chemistry.EFB]:     [11.35, 11.55, 11.70, 11.85, 12.00, 12.15, 12.32, 12.44, 12.56, 12.66, 12.76],
  [Chemistry.Gel]:     [11.40, 11.60, 11.76, 11.92, 12.06, 12.20, 12.34, 12.48, 12.62, 12.74, 12.86],
};

/**
 * OCV temperature coefficient, V/°C for the whole 12 V block.
 * [RULE OF THUMB] Small, and sources disagree on sign and magnitude — the
 * dominant temperature effect on a lead-acid battery is on *capacity* and
 * *cranking ability*, not on resting OCV. Kept configurable and deliberately
 * small so it cannot do much damage if it is wrong.
 */
export const OCV_TEMPCO_V_PER_C = -0.0022;

/** Normalize a measured OCV to its 25 °C equivalent before table lookup. */
export function ocvAt25C(volts: number, tempC: number): number {
  return volts - OCV_TEMPCO_V_PER_C * (tempC - 25);
}

/** Piecewise-linear SoC (0..1) from a *rested* OCV. Clamps outside the table. */
export function socFromOcv(volts: number, chem: Chemistry, tempC = 25): number {
  const t = OCV_TABLE[chem];
  const v = ocvAt25C(volts, tempC);
  if (v <= t[0]) return 0;
  if (v >= t[t.length - 1]) return 1;
  for (let i = 0; i < t.length - 1; i++) {
    if (v >= t[i] && v <= t[i + 1]) {
      const frac = (v - t[i]) / (t[i + 1] - t[i]);
      return (i + frac) / (t.length - 1);
    }
  }
  return 1;
}

/** Inverse of the above — the OCV a battery at this SoC should rest at. */
export function ocvFromSoc(soc: number, chem: Chemistry, tempC = 25): number {
  const t = OCV_TABLE[chem];
  const x = Math.max(0, Math.min(1, soc)) * (t.length - 1);
  const i = Math.min(t.length - 2, Math.floor(x));
  const v = t[i] + (t[i + 1] - t[i]) * (x - i);
  return v + OCV_TEMPCO_V_PER_C * (tempC - 25);
}

/* ------------------------------------------------------------------ *
 * Coulombic efficiency and Peukert
 * ------------------------------------------------------------------ */

/**
 * Charge acceptance efficiency — lead-acid does NOT return every amp-hour you
 * push in; the balance goes to gassing and heat. Discharge is ~100% efficient.
 * Ignoring this makes a coulomb counter drift optimistic, which is the worst
 * direction: it tells you the battery is fuller than it is.
 * [RULE OF THUMB] Efficiency also falls sharply above ~80% SoC.
 */
export const CHARGE_EFFICIENCY: Record<Chemistry, number> = {
  [Chemistry.Flooded]: 0.85,
  [Chemistry.AGM]: 0.95,
  [Chemistry.EFB]: 0.90,
  [Chemistry.Gel]: 0.92,
};

/** Charge acceptance falls off as the battery fills. Returns a 0..1 multiplier. */
export function chargeAcceptance(soc: number, chem: Chemistry): number {
  const base = CHARGE_EFFICIENCY[chem];
  if (soc < 0.8) return base;
  // Taper linearly from full efficiency at 80% to ~50% of it at 100%.
  return base * (1 - 0.5 * ((soc - 0.8) / 0.2));
}

/** Peukert exponent — matters only at high discharge rates. [RULE OF THUMB] */
export const PEUKERT: Record<Chemistry, number> = {
  [Chemistry.Flooded]: 1.25,
  [Chemistry.AGM]: 1.10,
  [Chemistry.EFB]: 1.18,
  [Chemistry.Gel]: 1.15,
};

/* ------------------------------------------------------------------ *
 * Temperature effects on capacity and cranking
 * ------------------------------------------------------------------ */

/**
 * Fraction of nominal (25 °C) capacity available at a given temperature.
 * [WELL-ESTABLISHED shape, approximate values] Roughly 100% at 27 °C,
 * ~65% at 0 °C, ~40% at -18 °C.
 */
export function capacityFactor(tempC: number): number {
  const pts: [number, number][] = [[-30, 0.30], [-18, 0.40], [-7, 0.55], [0, 0.65], [10, 0.82], [25, 1.0], [27, 1.0], [40, 1.05]];
  return interp(pts, tempC);
}

/**
 * Fraction of *rated CCA* the battery can actually deliver at a temperature.
 * CCA is rated at -18 °C / 0 °F, so this is >1 when warm. [RULE OF THUMB]
 */
export function ccaFactor(tempC: number): number {
  const pts: [number, number][] = [[-30, 0.80], [-18, 1.0], [0, 1.25], [10, 1.40], [25, 1.55], [40, 1.62]];
  return interp(pts, tempC);
}

/**
 * How much harder the engine is to turn over when cold — thicker oil means a
 * cold engine demands MORE current exactly when the battery can supply less.
 * Returns a multiplier on the warm-engine cranking current. [RULE OF THUMB]
 */
export function crankDemandFactor(tempC: number): number {
  const pts: [number, number][] = [[-30, 2.2], [-18, 1.8], [0, 1.4], [10, 1.2], [25, 1.0], [40, 0.95]];
  return interp(pts, tempC);
}

function interp(pts: [number, number][], x: number): number {
  if (x <= pts[0][0]) return pts[0][1];
  if (x >= pts[pts.length - 1][0]) return pts[pts.length - 1][1];
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, y0] = pts[i], [x1, y1] = pts[i + 1];
    if (x >= x0 && x <= x1) return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
  }
  return pts[pts.length - 1][1];
}

/* ------------------------------------------------------------------ *
 * Charging-system thresholds (detecting engine/alternator state)
 * ------------------------------------------------------------------ */

/** Above this at the terminals, something is actively charging. */
export const CHARGING_VOLTAGE = 13.3;
/** A healthy alternator holds roughly this band. Outside it is a fault. */
export const ALTERNATOR_OK = { min: 13.6, max: 14.9 } as const;
/** Sustained above this cooks the battery — regulator fault. */
export const OVERCHARGE_VOLTAGE = 15.0;

/**
 * A crank is "healthy" if the terminals stay above this. [WELL-ESTABLISHED as a
 * rule of thumb] The classic figure is 9.6 V during a load/crank test at 0 °F.
 * Warm cranks should stay well above 10 V.
 */
export const CRANK_FLOOR_V = 9.6;

/** Key-off parasitic draw. The whole-vehicle industry budget is ~50 mA. */
export const PARASITIC = { normalMa: 50, concernMa: 85, severeMa: 150 } as const;

/* ------------------------------------------------------------------ *
 * Rest detection — the single biggest accuracy trap in OCV-based SoC
 * ------------------------------------------------------------------ */

/**
 * A battery must sit with effectively no current before its terminal voltage
 * reflects true state of charge. Immediately after charging it carries a
 * "surface charge" that reads high; immediately after a heavy draw it reads low.
 *
 * Because this device measures current continuously, it can *know* it is at rest
 * rather than guessing from elapsed time — that is a real advantage over a
 * voltage-only monitor. [RULE OF THUMB thresholds; sources range from 30 min to
 * 24 h for full settling.]
 */
export const REST = {
  /** |I| below this counts as "no meaningful load". */
  currentThresholdA: 0.5,
  /** Minimum quiet time before an OCV reading is used at all. */
  minSeconds: 30 * 60,
  /** Quiet time after which OCV is considered fully settled. */
  goodSeconds: 4 * 60 * 60,
} as const;

/**
 * Confidence (0..1) in an OCV reading taken after `restedSeconds` of quiet.
 * Ramps from 0 below minSeconds to 1 at goodSeconds, so the fusion filter leans
 * on OCV only as far as it has earned it.
 */
export function restConfidence(restedSeconds: number): number {
  if (restedSeconds < REST.minSeconds) return 0;
  if (restedSeconds >= REST.goodSeconds) return 1;
  return (restedSeconds - REST.minSeconds) / (REST.goodSeconds - REST.minSeconds);
}
