/**
 * TEMP_FROZEN from the log. STUB: B1.6 replaces it with the frozenRuns
 * detector (plan B1.6), after its equivalence test shows the refused-crank set
 * is unchanged. Until then the frozen sensor is judged where it always was
 * (domain/frozenTemp.ts, per crank), and 733a's known freeze is a seeded
 * annotation plus an open continuation row (dataQuality KNOWN_ANNOTATIONS,
 * KNOWN_CONTINUATIONS) that this detector extends and closes.
 */
import type { DetectorInput, DqCandidate } from './types';

/**
 * The longest run a TEMP_FROZEN rule needs to see before it fires: B1.6's
 * parked rule, FROZEN_PARKED_RUN_S = 10,800 s, the firmware's own
 * tempstuck::kAnyStuckMs (plan B1.6). The engine rule needs 2 h.
 */
export const FROZEN_RULE_MAX_S = 3 * 3600;

/**
 * How much log before the judged window the runner hands this detector
 * (src/lib/dq DQ_DETECTORS lookbackS): the longest rule plus an hour for log
 * holes and the edge of a run. An incremental run re-judges only the last
 * hour (DQ_RECHECK_S), so without this a phone that syncs every few minutes
 * would never see a freeze whole: it would grow past 3 h one window at a time
 * and never be annotated. B1.6 may raise it, never lower it (guard ratchet).
 */
export const FROZEN_LOOKBACK_S = FROZEN_RULE_MAX_S + 3600;

export function detectFrozen(_input: DetectorInput): DqCandidate[] {
  return [];
}
