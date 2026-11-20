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
// The leaf, not parasitic.ts: parasitic.ts imports bands.ts, which imports this
// file, and PARASITIC below is computed at load (B3.4, parasiticThresholds.ts).
import { PARASITIC_CONCERN_A, PARASITIC_ELEVATED_A, PARASITIC_NORMAL_A } from './parasiticThresholds';

/* ------------------------------------------------------------------ *
 * Open-circuit voltage -> state of charge
 * ------------------------------------------------------------------ */

/** Type guard for a wire chemistry byte. Everything that indexes a per-chemistry table goes through this. */
export function isChemistry(n: unknown): n is Chemistry {
  return n === Chemistry.Flooded || n === Chemistry.AGM || n === Chemistry.EFB || n === Chemistry.Gel;
}

/** The chemistries OCV_TABLE actually has a curve for - see isMeasurementGrade. */
export const OCV_CHEMISTRIES: ReadonlySet<number> = new Set([
  Chemistry.Flooded, Chemistry.AGM, Chemistry.EFB, Chemistry.Gel,
]);

/**
 * Resting OCV at 25 C, in volts, at SOC 0 / 25 / 50 / 75 / 100 %, piecewise-
 * linear between the points. Decision D1, 2026-10-01.
 *
 * ⚠️ THIS TABLE IS WRITTEN TWICE - here and in the firmware's src/Estimate.h -
 * AND MUST STAY IDENTICAL. The two sides used to disagree by 13-18 points on
 * the same voltage (board 82.7 %, app 95.5 % for the same real anchor), and
 * the app's own table put 0 % at 11.30 V where BCI puts it at 11.89 V, so it
 * read optimistic by 10-20 points from mid-range down - the direction that
 * tells you the battery is fuller than it is. __tests__/ocvSocVectors.test.ts
 * and the firmware's test/ocvsoc_vectors.cpp pin both to one fixture.
 *
 * ⚠️ MAPPED BY NAME, NOT BY INDEX. The wire enum is Flooded 0, AGM 1, EFB 2,
 * Gel 3 (contract.ts); the research doc's chem_t is {FLOODED, EFB, AGM, GEL}.
 * Copying its MV_PER_PCT[4] = {7.6, 7.6, 10.5, 10.8} by position would put the
 * AGM slope on EFB.
 *
 * Provenance, from docs/research/soc-soh-science.md Appendix A/C:
 *   Flooded  [WELL-ESTABLISHED] the BCI table, verified (doc :422, :455).
 *   EFB      [ROT] flooded + 0.03 V - "the weakest number in section 1" (:442).
 *   AGM      [ROT] 100 % at 12.85 V, the midpoint of the doc's 12.8-12.9 V,
 *            10.5 mV/% (MV_PER_PCT), so 0 % at 11.80 V. BU-903 states only
 *            the direction (AGM rests higher) and publishes no AGM table.
 *   Gel      [ROT] 12.85 V anchor, 10.8 mV/%, so 0 % at 11.77 V.
 * A flooded table applied to an AGM battery reads HIGH, not low as an earlier
 * comment here claimed: 12.70 V is 100 % flooded and 85.7 % AGM.
 */
export const OCV_TABLE: Record<Chemistry, readonly number[]> = {
  [Chemistry.Flooded]: [11.89, 12.06, 12.24, 12.45, 12.65],
  [Chemistry.AGM]:     [11.80, 12.0625, 12.325, 12.5875, 12.85],
  [Chemistry.EFB]:     [11.92, 12.09, 12.27, 12.48, 12.68],
  [Chemistry.Gel]:     [11.77, 12.04, 12.31, 12.58, 12.85],
};

/**
 * E45: the `soc_method` an ocv_readings row carries when its `soc` was converted with this chemistry's
 * OCV_TABLE row (store.ts writes the board's resting reading with it).
 *
 * ⚠️ 'bci-v1' NAMES THE FLOODED BCI TABLE ONLY. Until E45 every board-copy row was labelled 'bci-v1' whatever the
 * chemistry, so an AGM row (the Corolla's, 1c8f5733ce4a) said "the flooded BCI table" about a percentage converted
 * on the AGM row. Rows already written keep the label they were written with: soc_method is PROVENANCE (what the
 * writing code said at the time), and a stored soc is never recomputed. Readers classify a row by
 * restReadings.isPhoneSocMethod alone ('phone...' = a phone row, anything else = the board's copy), so a new label
 * changes no reading's source. The export documents all four (exportBuilder.ts README).
 */
export const OCV_SOC_METHOD: Record<Chemistry, string> = {
  [Chemistry.Flooded]: 'bci-v1',
  [Chemistry.AGM]: 'agm-v1',
  [Chemistry.EFB]: 'efb-v1',
  [Chemistry.Gel]: 'gel-v1',
};

/** OCV_SOC_METHOD for a chemistry byte; throws RangeError outside the wire enum, as every table lookup here does. */
export function ocvSocMethod(chem: Chemistry): string {
  if (!isChemistry(chem)) throw new RangeError(`unknown battery chemistry ${String(chem)}`);
  return OCV_SOC_METHOD[chem];
}

/**
 * The OCV table's mean slope, millivolts per 1 % of charge, 0 % to 100 % at 25 °C: Flooded 7.6, AGM 10.5,
 * EFB 7.6, Gel 10.8 (the research doc's MV_PER_PCT, mapped by name). A mean: the flooded segments run 6.8-8.4.
 */
export function ocvMvPerPct(chem: Chemistry): number {
  const t = tableFor(chem);
  return ((t[t.length - 1] - t[0]) * 1000) / 100;
}

/**
 * E45: the vehicle screen's "how far apart is 1 % in volts" hint, per chemistry. It said "the flooded curve runs
 * about 8 mV per 1% charge" for every battery, which is a quarter too small on the AGM table (10.5 mV). null (no
 * chemistry, or one outside the wire enum): no figure is quoted.
 */
export function ocvSlopeHint(chem: Chemistry | null | undefined): string {
  if (chem == null || !isChemistry(chem)) return 'how many mV make 1% charge depends on the battery\'s chemistry, which is not known here';
  const name = chem === Chemistry.Flooded ? 'flooded' : chem === Chemistry.AGM ? 'AGM' : chem === Chemistry.EFB ? 'EFB' : 'gel';
  return `the ${name} curve runs about ${ocvMvPerPct(chem).toFixed(1)} mV per 1% charge`;
}

/**
 * OCV temperature coefficient, V/C for the whole 12 V block. K_OCV_12V in the
 * research doc (:322, :424): +0.217 mV/C/cell, small and POSITIVE.
 *
 * ⚠️ THE SIGN WAS WRONG HERE. This was -0.0022, which ADDED voltage to a hot
 * reading: at 45 C in an engine bay the app put +44 mV on the terminals where
 * physics takes 26 mV off, about 6 SOC points in the direction that calls a
 * tired battery charged and admits a low-SOC crank to the health gate. The
 * -3..-5 mV/C/cell figure that sources quote is the CHARGING coefficient
 * (BU-403) and is not this number.
 *
 * ⚠️ ONE REAL REST DISAGREES. On the single 2026-09-27 fixture, fitting the
 * relaxation with the NEGATIVE sign fitted 4.7 mV better - which is what a
 * board-temperature sensor lagging the electrolyte looks like, not evidence
 * about the electrolyte itself. D1 chose the fact-checked doc value pending a
 * two-temperature measurement on one battery (OPEN_WORK). Either way the
 * tests in ocvSocVectors.test.ts pin the SIGN so it cannot flip silently.
 */
export const OCV_TEMPCO_V_PER_C = 0.0013;

/**
 * Four hours: BU-903's minimum rest (4 h minimum, 24 h recommended). On 733a
 * a 4-hour reading was still 79-165 mV above its 12-hour value; qualifiers
 * come from ocvQuality.ts (plan B3.1; until it lands, the qualifier core in
 * qualifier.ts and bands.ts settlingBoundV). Device anchors are recorded
 * with rested_s 3900 (the three-window fit horizon) or 43200; screens that
 * want this threshold compare against this, not a literal.
 */
export const SETTLED_REST_S = 4 * 3600;

function tableFor(chem: Chemistry): readonly number[] {
  // ⚠️ REFUSED, NOT DEFAULTED. OCV_TABLE[5] used to be undefined and threw a
  // TypeError five calls later; defaulting to Flooded instead would hand an
  // AGM battery a flooded number with nothing on screen to say so. A
  // RangeError here is the honest failure, and callers that can see a byte
  // from outside (DB, catalog, config) guard with isChemistry() first.
  if (!isChemistry(chem)) throw new RangeError(`unknown battery chemistry ${String(chem)}`);
  return OCV_TABLE[chem];
}

/**
 * Normalize a measured OCV to its 25 C equivalent before table lookup.
 *
 * ⚠️ A NON-FINITE TEMPERATURE IS READ AS 25 C HERE, AND ONLY FOR THE GOLDEN
 * VECTORS. fixtures/ocvSocVectors.json (shared byte-for-byte with the
 * firmware's test/ocvsoc_vectors.cpp) pins "null means 25 C" for the pure
 * table lookup. No call site may rely on it (D6: never assume 25 C): every
 * conversion of a real reading goes through socFromOcvChecked, which refuses
 * an absent or invalid temperature, and __tests__/ocvTempValidity.test.ts
 * fails if a call site under src/ passes `?? 25` or NaN into socFromOcv.
 */
export function ocvAt25C(volts: number, tempC: number): number {
  const t = Number.isFinite(tempC) ? tempC : 25;
  return volts - OCV_TEMPCO_V_PER_C * (t - 25);
}

/**
 * Piecewise-linear SoC (0..1) from a *rested* OCV. Clamps outside the table.
 * Throws RangeError for a chemistry outside the wire enum.
 */
export function socFromOcv(volts: number, chem: Chemistry, tempC = 25): number {
  const t = tableFor(chem);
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

/**
 * socFromOcv for a REAL reading: null unless the temperature is a measurement.
 *
 * ⚠️ D6: REFUSE, NEVER ASSUME 25 C. Null when `tempValid` is false (the board's
 * TEMP_STUCK flag, a frozen run in the log, a temperature-purpose data-quality
 * annotation - domain/frozenTemp.ts ocvTempValid decides), when the
 * temperature is null or not finite, or when the volts are not finite. At
 * 5 C the 25 C assumption is 26 mV, 3.1-3.8 points; at the data's 4.3 mV/C
 * upper value it is 86 mV, about 10 points. The caller shows the volts and
 * withholds the percentage. Throws RangeError for a chemistry outside the wire
 * enum, exactly as socFromOcv does.
 */
export function socFromOcvChecked(
  volts: number, chem: Chemistry, tempC: number | null | undefined, tempValid: boolean,
): number | null {
  tableFor(chem);
  if (!tempValid || tempC == null || !Number.isFinite(tempC) || !Number.isFinite(volts)) return null;
  return socFromOcv(volts, chem, tempC);
}

/** Inverse of the above - the OCV a battery at this SoC should rest at, at this temperature. */
export function ocvFromSoc(soc: number, chem: Chemistry, tempC = 25): number {
  const t = tableFor(chem);
  const x = Math.max(0, Math.min(1, soc)) * (t.length - 1);
  const i = Math.min(t.length - 2, Math.floor(x));
  const v = t[i] + (t[i + 1] - t[i]) * (x - i);
  const tc = Number.isFinite(tempC) ? tempC : 25;
  return v + OCV_TEMPCO_V_PER_C * (tc - 25);
}

/**
 * The CDR's straight line, 11.82 V empty to 12.80 V full, no chemistry and no
 * temperature. SUPERSEDED by D1 and kept ONLY as a labelled comparison row so
 * the methods panel shows that the curve changed rather than hiding it. It is
 * what firmware before 0.28.0 publishes as Device SoC. Returns 0..1.
 */
export function socFromOcvCdrLine(volts: number): number {
  return Math.max(0, Math.min(1, (volts - 11.82) / (12.80 - 11.82)));
}

/* ------------------------------------------------------------------ *
 * Coulombic efficiency (no Peukert correction: the unused table was deleted)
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
  // ⚠️ E45: 0.80, WAS 0.95 - NO MORE OPTIMISTIC THAN THE BOARD'S OWN SEED. The board seeds charge acceptance by
  // temperature band for EVERY chemistry (firmware src/Soc.h Gains::chg: 0.70 at -10 °C or below, 0.80 to 10 °C,
  // 0.90 to 32 °C, 0.88 above), so 0.95 credited an AGM's charging 5-15 % more than the board does. And on the one
  // AGM there is (the Corolla, 1c8f5733ce4a; E44) even the board's count, charging in its 0.88-0.90 bands, ran 3-4
  // points ABOVE each following 12 h rest. 0.80 is at or under the board's seed in every band above -10 °C (no car
  // board has read below 8 °C; the board's 0.70 band is colder than anything seen). Lower is the safe direction:
  // a counter that credits too little charge reads LOW. Flooded 0.85 is unchanged (it is above the board's 0.80
  // band below 10 °C too; left for Chris). Revisit after the AGM's smart-charger full charge (E44 ranked item 4).
  [Chemistry.AGM]: 0.80,
  [Chemistry.EFB]: 0.90,
  [Chemistry.Gel]: 0.92,
};

/** Charge acceptance falls off as the battery fills. Returns a 0..1 multiplier. */
export function chargeAcceptance(soc: number, chem: Chemistry): number {
  if (!isChemistry(chem)) throw new RangeError(`unknown battery chemistry ${String(chem)}`);
  const base = CHARGE_EFFICIENCY[chem];
  if (soc < 0.8) return base;
  // Taper linearly from full efficiency at 80% to ~50% of it at 100%.
  return base * (1 - 0.5 * ((soc - 0.8) / 0.2));
}

/* ------------------------------------------------------------------ *
 * Temperature effects on cranking
 * ------------------------------------------------------------------ */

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

/*
 * ⚠️ NO CHARGING THRESHOLD HERE. This file carried CHARGING_VOLTAGE (a 13.3 V
 * literal) beside the board's own CHARGING_VOLTS (13.2 V, device/contract.ts,
 * pinned to the firmware's car::Thresholds::chargingVolts); the simulator used
 * one and every other path the other. CHARGING_VOLTS is the one threshold
 * (plan B1.6); __tests__/oneConstantPerQuantity.test.ts fails if a second
 * comes back.
 */
/** A healthy alternator holds roughly this band. Outside it is a fault. */
export const ALTERNATOR_OK = { min: 13.6, max: 14.9 } as const;
/** Sustained above this cooks the battery — regulator fault. */
export const OVERCHARGE_VOLTAGE = 15.0;

/**
 * The BCI load-test floor (SOH-13, B3.3): a battery loaded at HALF its rated
 * CCA for 15 s, at 21 °C (70 °F) or warmer, should hold 9.6 V or more at the
 * end of the 15 s. It is a SUSTAINED criterion on a fixed load: crankQuality
 * compares it with the mean voltage once the starter is turning, never with
 * the inrush minimum (vMin), which every healthy vehicle takes below it.
 *
 * ⚠️ FLAT, NOT TEMPERATURE-ADJUSTED (D18). The load test's own table lowers
 * the floor in the cold (about 9.4 V at 10 °C down to 8.5 V at -18 °C); applying it would
 * LOOSEN the weak-crank alert on exactly the mornings a weak battery fails, on
 * a curve this hardware has never been checked against. Revisit with winter
 * data.
 */
export const CRANK_FLOOR_V = 9.6;

/**
 * Key-off parasitic draw, in whole milliamps for display. The whole-vehicle
 * industry budget is ~50 mA.
 *
 * ⚠️ DERIVED, NOT RESTATED (W2-098). This was its own {50, 85, 150} literal
 * beside parasitic.ts's amps, agreeing by hand. parasitic.ts is the one table;
 * __tests__/oneConstantPerQuantity.test.ts fails if a literal comes back.
 */
export const PARASITIC = {
  normalMa: Math.round(PARASITIC_NORMAL_A * 1000),
  concernMa: Math.round(PARASITIC_CONCERN_A * 1000),
  severeMa: Math.round(PARASITIC_ELEVATED_A * 1000),
} as const;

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
  /** Quiet time after which OCV is considered fully settled. One definition: SETTLED_REST_S. */
  goodSeconds: SETTLED_REST_S,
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
