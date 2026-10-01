/**
 * The one sentence every amp and amp-hour figure carries until the current
 * channel has been zeroed, and the precision those figures are allowed.
 *
 * ⚠️ THE CURRENT CHANNEL HAS NEVER BEEN ZEROED ON REAL HARDWARE. The
 * MAX40056's worst-case offset through the 100 microohm shunt is +/-200 mA -
 * larger than the parasitic draw the board exists to measure - and the
 * coulomb counter integrates it into about 8 % of a 64 Ah battery per day of
 * pure drift. ParkedDrawCard already refused a verdict on an unzeroed board;
 * LiveCard two cards up coloured the SAME channel's 97 mA amber and said the
 * car was "drawing with everything off", and the trip screens printed
 * amp-hours to two decimals. One helper, so the four surfaces cannot say four
 * different things (W1-079).
 *
 * `zeroed` arrives as the devices.zeroed column (0/1/null) or Config.zeroed
 * (boolean). NULL - a board whose Config was never read - is treated as
 * UNZEROED, because the safe direction is refusing to accuse the car.
 */

import { CURRENT_OFFSET_WORST_CASE_A } from './parasitic';

export function isZeroed(zeroed: number | boolean | null | undefined): boolean {
  return zeroed === 1 || zeroed === true;
}

/** The caveat sentence, or null once the channel has been zeroed. */
export function currentCaveat(zeroed: number | boolean | null | undefined): string | null {
  if (isZeroed(zeroed)) return null;
  const mA = Math.round(CURRENT_OFFSET_WORST_CASE_A * 1000);
  return `This monitor's current channel has never been zeroed, so amps and amp-hours can be out by up to ${mA} mA either way. Run the zero with the vehicle cable off the busbar.`;
}

/**
 * Amp-hours formatted to the precision the channel can support: one decimal
 * while unzeroed (a 200 mA offset over an hour is 0.2 Ah, so the second
 * decimal is noise), two once zeroed.
 */
export function fmtChargeAh(ah: number, zeroed: number | boolean | null | undefined): string {
  return ah.toFixed(isZeroed(zeroed) ? 2 : 1);
}
