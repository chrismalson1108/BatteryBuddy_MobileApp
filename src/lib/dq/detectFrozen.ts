/**
 * TEMP_FROZEN from the log. STUB: B1.6 replaces it with the frozenRuns
 * detector (plan B1.6), after its equivalence test shows the refused-crank set
 * is unchanged. Until then the frozen sensor is judged where it always was
 * (domain/frozenTemp.ts, per crank), and 733a's known freeze is a seeded
 * annotation (dataQuality KNOWN_ANNOTATIONS).
 */
import type { DetectorInput, DqCandidate } from './types';

export function detectFrozen(_input: DetectorInput): DqCandidate[] {
  return [];
}
