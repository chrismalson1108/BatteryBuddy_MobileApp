/**
 * Would the firmware the board runs today have admitted this record as a crank?
 *
 * Measured 2026-09-25 on 441d644f7402: of eight stored records, ONE was a
 * crank. #1-3 were the ADC returning zero counts (v_min 0.002 V, i_at_vmin
 * 0.2 A) and #5-8 were load transients recorded while driving (v_rest
 * 13.09-13.25 V, 17-23 A against the real crank's 599 A). Firmware since then
 * refuses all seven in finishCrank() before a sequence number is consumed, but
 * the rows that were already stored are still on phones and in the cloud, and
 * two of them raised a CRITICAL "failed to start" alert quoting "0.0 V" - on a
 * car that was never cranked, from a number the hardware cannot produce.
 *
 * ⚠️ THESE ARE THE FIRMWARE'S OWN CONSTANTS, NOT A SECOND OPINION. They mirror
 * Sampler.cpp finishCrank() exactly - kMinCrankAmps, kMaxCrankRestV,
 * kMinCrankVminV - so the app refuses precisely the records the board itself
 * now refuses, and nothing a current board can store. IF THE FIRMWARE GATE
 * CHANGES, THIS MUST FOLLOW IT; __tests__/crankQuality.test.ts pins the
 * boundaries so a drift shows up as a failing test rather than a silent
 * disagreement.
 *
 * ⚠️ THE SIGN (SOH-1): the current must flow OUT of the battery. The app
 * did this first (B3.3); firmware 0.34.0 (B4.7) now refuses the same records
 * as ChargeNotDraw, and the shared vector crankGateVectors.json pins that the
 * two keep exactly the same 105 real records (__tests__/crankGateShared.test.ts).
 * A PRE_SIGN_FIX record is still refused here only (a departure, stricter).
 *
 * ⚠️ IT DOES NOT LOOK AT CFlag.NO_START. That bit is the genuine "the engine
 * did not catch" signal, and a real failed start - a starter pulling 50+ A
 * with the terminal sagging to 7-9 V and never catching - must still raise the
 * critical alert. Gating on the flag would remove the feature it exists for.
 */
import { CFlag, type CrankEvent } from '../device/contract';

/** Sampler.cpp kMinCrankAmps: the |I| only a starter draws (Thresholds::crankAmps). */
export const MIN_CRANK_AMPS = 50.0;
/** Sampler.cpp kMaxCrankRestV: above it the alternator is up and "rest" is not rest. */
export const MAX_CRANK_REST_V = 13.0;
/** Sampler.cpp kMinCrankVminV: a SENSOR floor - below it the ADC was reporting zeros. */
export const MIN_CRANK_VMIN_V = 4.0;

export function isAdmissibleCrankRecord(c: CrankEvent): boolean {
  // `!(x >= floor)` rather than `x < floor`, so NaN is refused the way the
  // firmware's `!isfinite(v_min) || v_min < kMinCrankVminV` refuses it.
  if (!(c.vMin >= MIN_CRANK_VMIN_V)) return false;
  // The firmware skips this test when v_rest is not finite; so does this.
  if (Number.isFinite(c.vRest) && c.vRest > MAX_CRANK_REST_V) return false;
  // ⚠️ A RECORD FROM BEFORE THE CURRENT-SIGN FIX (PRE_SIGN_FIX) CARRIES NO
  // CURRENT THE APP CAN SIGN (SOH-1, B3.3): it is not evidence of a start.
  if (c.flags != null && (c.flags & CFlag.PRE_SIGN_FIX)) return false;
  // ⚠️ i_at_vmin, NOT i_peak, IS WHAT THE FIRMWARE GATES ON. iPeak is only the
  // fallback for a v1 record that predates the field. A non-finite current is
  // refused here where the firmware would let it through: a record whose dip
  // current is unreadable is not evidence of a start.
  // ⚠️ AND A START DRAWS CURRENT OUT OF THE BATTERY (SOH-1, B3.3). This tested
  // |i| as the firmware's CrankGate did before 0.34.0 (`fabsf(i_at_vmin)`, data
  // review 4.2), so 733a #79-84 - the 10-18 ground test, current pinned at the
  // +1200 A rail INTO the battery, voltage flat - passed as six admissible
  // cranks and could raise a "failed to start". The sign is the app's own
  // tightening, ahead of B4.7's firmware fix: real starts lost on the data, 0
  // (__tests__/crankQuality.test.ts).
  const i = c.iAtVmin ?? c.iPeak;
  if (!(i <= -MIN_CRANK_AMPS)) return false;
  return true;
}
