/**
 * TEMP_STUCK_REPORTED: the board's own stuck-sensor flag (RawFlag.TEMP_STUCK,
 * RawState byte 2 bit 4, firmware 0.33.0+), from the first estimator read with
 * the bit to the first read without it (plan B1.3). Still set at the newest
 * read = still open.
 *
 * A read from firmware known to predate 0.33.0 says nothing either way (the
 * bit was not reported) and is skipped; a read with no flags byte likewise.
 * read_at is the phone clock, converted to board time like every other piece
 * of phone-timed evidence.
 */
import { RawFlag } from '../../device/contract';
import { boardEpoch } from '../../domain/dataQuality';
import { firmwareAtLeast } from '../../domain/resetReason';
import type { DetectorInput, DqCandidate } from './types';

export const STUCK_DETECTOR_VERSION = 1;

export function detectStuckReported(input: DetectorInput): DqCandidate[] {
  const reads = input.estimator
    .filter((r) => r.flags != null && Number.isFinite(r.flags) && Number.isFinite(r.read_at)
      && firmwareAtLeast(r.firmware ?? null, '0.33.0') !== false)
    .slice().sort((a, b) => a.read_at - b.read_at);
  const out: DqCandidate[] = [];
  let openAt: number | null = null;
  const toBoard = (t: number) => boardEpoch(input.annotations, input.deviceId, t);
  for (const r of reads) {
    const stuck = (r.flags! & RawFlag.TEMP_STUCK) !== 0;
    if (stuck && openAt == null) openAt = r.read_at;
    else if (!stuck && openAt != null) {
      out.push(cand(toBoard(openAt), toBoard(r.read_at)));
      openAt = null;
    }
  }
  if (openAt != null) out.push(cand(toBoard(openAt), null));
  return out;
}

function cand(from: number, to: number | null): DqCandidate {
  return {
    kind: 'TEMP_STUCK_REPORTED', from_s: from, to_s: to == null ? null : Math.max(from, to),
    detector: 'detectStuckReported', detector_version: STUCK_DETECTOR_VERSION,
    params: null, extendable: true,
  };
}
