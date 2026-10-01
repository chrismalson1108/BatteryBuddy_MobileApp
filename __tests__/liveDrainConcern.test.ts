/**
 * The live "drawing with everything off" caption obeys parasitic.ts's gates
 * and thresholds (W2-085(b)). The screen-level cases are in
 * screens.smoke.test.tsx; this pins each gate on its own.
 */
import { liveDrainConcern, MIN_QUIESCENT_S, PARASITIC_CONCERN_A } from '../src/domain/parasitic';

const base = { amps: -0.2, atRest: true, restedSeconds: MIN_QUIESCENT_S, zeroed: true };

describe('liveDrainConcern', () => {
  test('a zeroed, rested board discharging above the concern line may accuse', () => {
    expect(liveDrainConcern(base)).toBe(true);
  });

  test('an unzeroed board never accuses, at any current', () => {
    expect(liveDrainConcern({ ...base, zeroed: false })).toBe(false);
    expect(liveDrainConcern({ ...base, zeroed: false, amps: -5 })).toBe(false);
  });

  test('not before MIN_QUIESCENT_S of rest - modules are still awake', () => {
    expect(liveDrainConcern({ ...base, restedSeconds: MIN_QUIESCENT_S - 1 })).toBe(false);
  });

  test('not when the board does not say the car is at rest', () => {
    expect(liveDrainConcern({ ...base, atRest: false })).toBe(false);
  });

  test('a charging current is not a draw (the old caption compared the magnitude)', () => {
    expect(liveDrainConcern({ ...base, amps: 0.2 })).toBe(false);
  });

  test('the line is PARASITIC_CONCERN_A, exclusive', () => {
    expect(liveDrainConcern({ ...base, amps: -PARASITIC_CONCERN_A })).toBe(false);
    expect(liveDrainConcern({ ...base, amps: -(PARASITIC_CONCERN_A + 0.001) })).toBe(true);
  });

  test('no reading is not a reading', () => {
    expect(liveDrainConcern({ ...base, amps: null })).toBe(false);
    expect(liveDrainConcern({ ...base, amps: NaN })).toBe(false);
  });
});
