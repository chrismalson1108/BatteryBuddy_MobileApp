/**
 * CAPTURE_CHANGE: a point wherever the crank capture revision changes from
 * one dated crank to the next (plan 4.2, 4.3; B3.3 TEM-8). A trend boundary
 * only: fits split there, nothing is excluded.
 *
 * The revision is firmwareTimeline.captureRevFor: the record's own
 * CAPTURE_REV bits when stamped (0.34+), else the firmware in force from the
 * timeline - the analysis spans of the two boards on record, then the
 * firmware column of the estimator reads the runner hands over. A crank in an
 * ambiguity window has revision null, and the step into and out of it is a
 * boundary too (null is never pooled with a known revision).
 *
 * The runner's DqCrank carries no flags, so on this path a 0.34+ record is
 * placed by its timeline span; 0.34 is not mapped from the timeline
 * (revForVersion), so such a crank reads null and its boundary is marked
 * where the version changed. fleetHealth reads the stamped bits directly.
 *
 * Written as the point at the FIRST crank of the new revision (board epoch),
 * params { rev, prev, seq }. Cranks after the newest firmware evidence are
 * not judged yet. Only boundaries inside the judged window are emitted;
 * the deterministic id makes a re-run write nothing.
 */
import { captureRevFor, firmwareTimeline } from '../../domain/firmwareTimeline';
import type { DetectorInput, DqCandidate } from './types';

export const CAPTURE_DETECTOR_VERSION = 1;

export function detectCapture(input: DetectorInput): DqCandidate[] {
  const timeline = firmwareTimeline(input.deviceId, input.estimator.map((r) => ({ read_at: r.read_at, firmware: r.firmware ?? null })));
  const dated = input.cranks
    .filter((c) => c.epochS != null && Number.isFinite(c.epochS) && c.epochS > 0)
    .slice().sort((a, b) => (a.epochS! - b.epochS!) || (a.seq - b.seq));
  // ⚠️ NOT PAST THE NEWEST EVIDENCE. A crank after the last firmware the
  // phone saw is unplaced only until the next read; a boundary written there
  // would split every later fit at a step that never happened (a detector row
  // is never retracted by its detector). Such cranks wait for the next run.
  const lastEvidence = Math.max(-Infinity, ...timeline.map((s) => (s.toS == null ? Infinity : s.toS)));
  const out: DqCandidate[] = [];
  let prev: number | null | undefined;
  for (const c of dated) {
    if (c.epochS! > lastEvidence) break;
    const rev = captureRevFor({ flags: 0, epochS: c.epochS }, timeline).rev;
    if (prev !== undefined && rev !== prev && c.epochS! >= input.fromS && c.epochS! <= input.toS) {
      out.push({
        kind: 'CAPTURE_CHANGE', from_s: c.epochS!, to_s: c.epochS!,
        detector: 'detectCapture', detector_version: CAPTURE_DETECTOR_VERSION,
        params: { rev, prev, seq: c.seq },
      });
    }
    prev = rev;
  }
  return out;
}
