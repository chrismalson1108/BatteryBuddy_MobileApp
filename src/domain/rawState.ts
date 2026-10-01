/**
 * Is this RawState frame a board that has not loaded its own state yet?
 *
 * ⚠️ A VALID, CRC-CORRECT FRAME OF ZEROS IS NOT A MEASUREMENT. Board
 * 441d644f733a resets, the phone reconnects within a minute and syncs before
 * the estimator block has run, and the RawState characteristic serves the
 * default-constructed live::RawState: reboots 0, nothing saved, every
 * accumulator 0. The app stored eleven of those in twenty minutes as readings
 * (W1-084), so estimator_state's reboot counter read 15 -> 21 -> 0 x11 -> 348
 * and the trip accumulators "discharged and recharged" eleven times while the
 * car sat still. Refusing the row is the honest direction; the firmware's own
 * fix (validity flags in byte 2, X-04) arrives with 0.28 and this covers every
 * board before it.
 *
 * ⚠️ WHY reboots === 0 IS THE ANCHOR. SocStore::begin() increments and
 * persists the boot counter before loop() first publishes (firmware
 * src/SocStore.cpp, main.cpp), so on every firmware that has a counter at all
 * a published reboots of 0 can only be the struct initialiser. The remaining
 * conjuncts keep a hypothetical pre-SocStore board - no counter, but live
 * trip or park accumulators - admissible: a frame with reboots 0 and a
 * non-zero trip integral is a board that has been measuring.
 *
 * Pure, so the rule is a truth table in __tests__/rawStateAdmission.test.ts.
 */
import type { RawEstimatorState } from '../device/contract';

export function isUnpopulatedRawState(r: RawEstimatorState): boolean {
  return r.reboots === 0
    && (r.stateSavedAt ?? 0) === 0
    && (r.tripChgAs ?? 0) === 0
    && (r.tripDsgAs ?? 0) === 0
    && (r.parkSeconds ?? 0) === 0;
}
