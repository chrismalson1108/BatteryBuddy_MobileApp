/**
 * What a reading has to look like before it is allowed into an aggregate.
 *
 * ⚠️ THESE ARE EXCLUSION BOUNDS, NOT CORRECTIONS. A row outside them is left
 * out of a rollup; it is never rewritten, never dropped from the raw table
 * ahead of its hour, and still reaches the cloud mirror and the export exactly
 * as the board logged it. A fabricated plausible value would be worse than an
 * obvious impossible one, because nothing downstream could tell.
 */

/**
 * 2025-01-01T00:00:00Z. The board has no battery-backed clock, so a sample
 * logged before the first phone sync is stamped 0 - migration 20260924120000
 * documents it, and listSamples already refuses epoch_s = 0. Anything before
 * the project existed is the same artefact with a different number.
 */
export const PLAUSIBLE_EPOCH_FLOOR = 1_735_689_600;

/**
 * A 12 V lead-acid battery below 6 V is not a battery reading: it is a dead
 * converter. The 2026-09-25 sense-path fault on 441d644f7402 logged 98 frames
 * at exactly 0.000 V and 7 more at 2-3 mV, with real temperatures and real
 * epochs, indistinguishable from measurements - see HARDWARE_FINDINGS. Folding
 * them into an hour's v_min would say the battery reached zero volts.
 */
export const MIN_PLAUSIBLE_VOLTS = 6.0;

/** The start of the hour containing `s` (epoch seconds). */
export function hourFloor(s: number): number {
  return Math.floor(s / 3600) * 3600;
}

/* ------------------------------------------------------------------ *
 * The current plausibility guard (plan B3.2 / B4.7, SOC-2)
 * ------------------------------------------------------------------ */

/**
 * B4.7's CurrentGuard rules and constants, copied exactly (plan B4.7
 * "Change: CurrentGuard.h"). LOCAL CONSTANTS WITH A PROVENANCE COMMENT, as the
 * plan says: the firmware header does not exist yet, and B4.7 adds the
 * cross-repo equality test against firmware_vectors.json `currentGuard`.
 *  - railFrac 0.95: the largest real crank (902 A) is 75 % of the 1,200 A
 *    rail (B1.3's RAIL detector uses the same fraction);
 *  - rFloorOhm 0.001: no 12 V starter battery accepts charge through less;
 *  - ocvFloorV 11.6 / ocvCeilV 13.1: the resting band a battery can sit in;
 *  - noiseA 5.0: below this a positive reading is never refused;
 *  - full scale = adcFsrV (1.2 V) / (ampGain 10 x R_shunt).
 * ⚠️ AN EXCLUSION, NOT A CORRECTION: a refused sample is left out of a
 * coulomb count or a log-derived amp-hour; the row itself is never rewritten.
 */
export const CURRENT_GUARD = Object.freeze({
  railFrac: 0.95, rFloorOhm: 0.001, ocvFloorV: 11.6, ocvCeilV: 13.1, noiseA: 5.0, adcFsrV: 1.2, ampGain: 10,
});

/** The shunt the guard assumes when none is reported: 100 µΩ (B1.3 DEFAULT_SHUNT_MICRO_OHM). */
const GUARD_DEFAULT_SHUNT_UOHM = 100;

/** Full scale of the current channel, amps: 1.2 V / (10 x R). No reported shunt: 100 µΩ (1,200 A). */
export function currentFullScaleA(shuntMicroOhm?: number | null): number {
  const uOhm = shuntMicroOhm != null && Number.isFinite(shuntMicroOhm) && shuntMicroOhm > 0 ? shuntMicroOhm : GUARD_DEFAULT_SHUNT_UOHM;
  return CURRENT_GUARD.adcFsrV / (CURRENT_GUARD.ampGain * uOhm * 1e-6);
}

export type CurrentVerdict = 'accept' | 'pos-rail' | 'neg-rail-no-collapse' | 'charge-implausible';

/**
 * B4.7's currentVerdict, rules in order:
 *  1. amps >= railFrac x fs                                  -> pos-rail;
 *  2. amps <= -railFrac x fs and volts >= ocvCeilV - railFrac x fs x rFloorOhm
 *     (11.96 V at 1,200 A: a real discharge that large collapses the voltage)
 *                                                             -> neg-rail-no-collapse;
 *  3. amps > max(noiseA, (volts - ocvFloorV) / rFloorOhm)    -> charge-implausible;
 *  4. otherwise accept.
 * A non-finite amps is accepted here (there is nothing to integrate anyway).
 * A non-finite volts drops out of rule 3's max, as the firmware's fmaxf does
 * (fmaxf ignores a NaN), so rule 3 becomes amps > noiseA - and rule 2 cannot
 * fire without a voltage.
 */
export function currentVerdict(volts: number | null | undefined, amps: number | null | undefined, shuntMicroOhm?: number | null): CurrentVerdict {
  if (amps == null || !Number.isFinite(amps)) return 'accept';
  const g = CURRENT_GUARD;
  const fs = currentFullScaleA(shuntMicroOhm);
  if (amps >= g.railFrac * fs) return 'pos-rail';
  const v = volts != null && Number.isFinite(volts) ? volts : NaN;
  if (amps <= -g.railFrac * fs && v >= g.ocvCeilV - g.railFrac * fs * g.rFloorOhm) return 'neg-rail-no-collapse';
  const accept = Number.isFinite(v) ? Math.max(g.noiseA, (v - g.ocvFloorV) / g.rFloorOhm) : g.noiseA;
  if (amps > accept) return 'charge-implausible';
  return 'accept';
}

/** Is this (volts, amps) sample one the guard refuses? (currentVerdict !== 'accept'.) */
export function isImplausibleCurrentSample(volts: number | null | undefined, amps: number | null | undefined, shuntMicroOhm?: number | null): boolean {
  return currentVerdict(volts, amps, shuntMicroOhm) !== 'accept';
}
