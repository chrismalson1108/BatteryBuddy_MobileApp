/**
 * CLOCK_SHIFTED from the log and the link history (plan B4.6, TEM-11): a board
 * clock that ran wrong from an observed boot to the next time sync, placed by
 * domain/clockShift.ts (the gap at the sync, or a post-boot stream stamped
 * before the boot).
 *
 * ⚠️ BOARD CLOCK. from_s / to_s are the shifted rows' own (board) stamps, like
 * every annotation and like the seeded 733a row (dataQuality.ts
 * KNOWN_ANNOTATIONS; test-support/backtest/types.ts). The correction is
 * params.offset_s: true = board + offset_s (dataQuality trueEpoch). The boot
 * and sync times in params (boot_s, settime_s) are PHONE epochs; a consumer
 * holding a true-clock time converts it with boardEpoch() before comparing it
 * with from_s / to_s.
 *
 * Evidence: 'up' link events with an uptime (each implies its boot), and the
 * time syncs - 'settime' rows (store.ts records one right after every
 * successful SetTime, from B4.6) and 'up' rows (every connect sent SetTime
 * before it wrote 'up'; clockShift.ts header).
 *
 * ⚠️ NO DUPLICATES, OF THE SEED OR OF ITS OWN ROWS. A shift overlapping any
 * stored CLOCK_SHIFTED row of the device - live or retracted, any source - is
 * not proposed: that boot's window is already judged (733a's seed is exactly
 * the window this detector finds on the 10-18 data, board 02:52:23-16:22:54,
 * offset 261 s), and a retraction is never overturned by re-detection. snapS
 * also makes a candidate a few seconds off a stored row the same row.
 *
 * Pure (lib/dq/types.ts): rows in, candidates out.
 */
import { CLOCK_SHIFT_MIN_S, detectClockShift } from '../../domain/clockShift';
import { judgedSpan, trackRowsOf } from './detectInterleave';
import type { DetectorInput, DqCandidate } from './types';

/** Bump when the rule changes, so a row says which rule wrote it. */
export const DETECT_CLOCK_VERSION = 1;

export function detectClock(input: DetectorInput): DqCandidate[] {
  const ups = input.linkEvents.filter((l) => l.event === 'up')
    .map((l) => ({ epoch_s: l.epoch_s, uptime_ms: l.uptime_ms }));
  const syncs = input.linkEvents.filter((l) => l.event === 'settime' || l.event === 'up')
    .map((l) => ({ epoch_s: l.epoch_s, source: l.event === 'settime' ? 'settime' as const : 'up' as const }));
  if (!ups.length || !syncs.length) return [];
  const stored = input.annotations
    .filter((a) => a.device_id === input.deviceId && a.kind === 'CLOCK_SHIFTED')
    .map(judgedSpan);
  const out: DqCandidate[] = [];
  for (const s of detectClockShift(trackRowsOf(input), ups, syncs)) {
    if (stored.some(([lo, hi]) => lo <= s.toS && s.fromS <= hi)) continue;
    out.push({
      kind: 'CLOCK_SHIFTED', from_s: s.fromS, to_s: s.toS,
      params: {
        offset_s: s.offsetS, uncertainty_s: s.uncertaintyS, board_clock: 1, rule: s.rule,
        boot_s: Math.round(s.bootS), settime_s: s.settimeS, settime_source: s.settimeSource,
        gap_s: s.gapS, cadence_s: s.cadenceS, rows: s.rows,
      },
      detector: 'detectClock', detector_version: DETECT_CLOCK_VERSION, snapS: CLOCK_SHIFT_MIN_S,
    });
  }
  return out;
}
