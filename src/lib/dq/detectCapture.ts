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
 * The runner's DqCrank carries the stored flags, so a 0.34+ record reads its
 * own stamped revision here exactly as backfillCaptureRevs and fleetHealth
 * read it (B3.3 review round 3). It used to be placed with flags 0, and
 * revForVersion('0.34.x') is null, so the seed (stored 4, from the bits) and
 * the judged crank (null, from the timeline) disagreed: a false 4 -> null
 * boundary on every run on every 0.34+ board, each one restarting the wear
 * trend. Both sides now go through the same captureRevFor call.
 *
 * Written as the point at the FIRST crank of the new revision (board epoch),
 * params { rev, prev, seq }. Cranks after the newest firmware evidence are
 * not judged yet, and cranks before the oldest are not judged at all (the
 * newest of them seeds the revision from its stored capture_rev). Only
 * boundaries inside the judged window are emitted;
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
  // ⚠️ NOR BEFORE THE OLDEST (B3.3 review). The runner hands over only the
  // estimator reads from about a day before the judged window, so on a board
  // without hand-written spans every older crank reads null: not an ambiguity
  // window around an OTA, just no evidence loaded. Judging it would write a
  // permanent null -> rev boundary at the first placed crank whenever the car
  // sat for a day or the phone was away, and each one restarts the wear trend.
  // A crank before the first span's start is skipped; the first judged crank
  // only sets `prev`. The nulls that remain are real: a gap BETWEEN two spans,
  // or a span whose version maps to no revision.
  const firstEvidence = Math.min(Infinity, ...timeline.map((s) => (s.fromS == null ? -Infinity : s.fromS)));
  const out: DqCandidate[] = [];
  let prev: number | null | undefined;
  // ⚠️ BUT A REAL STEP AT THE FIRST JUDGED CRANK IS NOT MISSED (B3.3 review
  // round 2). When the loaded reads start after the last crank before them,
  // the first judged crank would only set `prev`, and a true A -> B step there
  // would never be written. The newest crank before the evidence seeds `prev`
  // from its STORED capture_rev (backfillCaptureRevs writes a known revision
  // only, from the full timeline). Only the newest one: an older stamped crank
  // could sit before a change. Unstamped: no seed, so no boundary (never a
  // false one).
  const before = dated.filter((c) => c.epochS! < firstEvidence);
  const seed = before.length ? before[before.length - 1].captureRev : undefined;
  if (seed != null && Number.isInteger(seed)) prev = seed;
  for (const c of dated) {
    if (c.epochS! < firstEvidence) continue;
    if (c.epochS! > lastEvidence) break;
    const rev = captureRevFor({ flags: c.flags ?? 0, epochS: c.epochS }, timeline).rev;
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
