/**
 * Which RawState frames count as a reading of the board's accumulators.
 *
 * The live estimator_state table holds eleven all-zero rows for one board in
 * twenty minutes, each a valid CRC-correct frame read before the board had
 * loaded its own state (W1-084). The rule that refuses them is pure and is
 * pinned here as a truth table; the store-level consequence - no row written,
 * the reboot lookback untouched - is in rebootLookback.test.ts.
 */
import { isUnpopulatedRawState } from '../src/domain/rawState';
import { fakeRawState } from '../test-utils/fakeTransport';

describe('isUnpopulatedRawState', () => {
  test('an all-zero decoded frame is unpopulated', () => {
    // The default-constructed live::RawState as a 0.22-0.27 board serves it:
    // reboots 0, nothing saved, no trip, no park. Gains and ratedCca decode as
    // real zeros from a zero frame (the firmware writes NaN for "not
    // computed", this frame does not); neither is consulted by the rule.
    const r = fakeRawState();
    expect(r.reboots).toBe(0);
    expect(r.stateSavedAt).toBe(0);
    expect(r.tripChgAs).toBe(0);
    expect(r.parkSeconds).toBe(0);
    expect(isUnpopulatedRawState(r)).toBe(true);
  });

  test('a frame whose boot counter has run is populated, whatever else is zero', () => {
    expect(isUnpopulatedRawState(fakeRawState({ reboots: 348 }))).toBe(false);
    expect(isUnpopulatedRawState(fakeRawState({ reboots: 1 }))).toBe(false);
  });

  test('a board with no counter but a live trip integral is populated', () => {
    // The extra conjuncts exist for exactly this: a pre-SocStore board that
    // has been measuring must not be refused for lacking a boot counter.
    expect(isUnpopulatedRawState(fakeRawState({ reboots: 0, tripChgAs: 4820 }))).toBe(false);
    expect(isUnpopulatedRawState(fakeRawState({ reboots: 0, tripDsgAs: -120 }))).toBe(false);
    expect(isUnpopulatedRawState(fakeRawState({ reboots: 0, parkSeconds: 600 }))).toBe(false);
    expect(isUnpopulatedRawState(fakeRawState({ reboots: 0, stateSavedAt: 1_790_000_000 }))).toBe(false);
  });

  test('a rated CCA alone does not make a frame populated', () => {
    // ratedCca comes from Config, not from the estimator having run, so a
    // commissioned board that has just booted still serves the initialiser.
    expect(isUnpopulatedRawState(fakeRawState({ ratedCca: 625 }))).toBe(true);
  });
});
