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
