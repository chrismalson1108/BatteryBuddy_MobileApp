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
 * also makes a candidate a few seconds off a stored row the same row - for
 * rules 1 and 2. A rule-3 run (v2) starts at a row's own stamp and carries no
 * snapS: its id is the same on every run, and a snap would merge two runs.
 *
 * Rule 3 (v2) reads the temperatures as logged (input.samples), not the
 * tracker's blanked ones: a boot row is recognised by its missing temperature.
 *
 * Pure (lib/dq/types.ts): rows in, candidates out.
 */
import { CLOCK_SHIFT_MIN_S, detectClockShift } from '../../domain/clockShift';
import { judgedSpan, trackRowsOf } from './detectInterleave';
import type { DetectorInput, DqCandidate } from './types';

/**
 * Bump when the rule changes, so a row says which rule wrote it.
 * 2 (2026-11-20, OPEN_WORK.md E44/E45): rule 3 ('floor-stamp', clockShift.ts floorStampRule) - the rows a
 * power-loss boot logged before its first SetTime, stamped from the persisted floor, found from the boot's own row
 * (no temperature) and annotated run by run, so no row on the true clock is ever inside a CLOCK_SHIFTED interval.
 * Tried before rules 1 and 2. A version-1 row that covers right-clock rows (1c8f5733ce4a 2026-11-10 23:15:14Z, 15 of
 * them) is retracted in the cloud by hand, not by this code (a retraction is never written by a detector).
 */
export const DETECT_CLOCK_VERSION = 2;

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
  // Rule 3 reads the temperatures as logged (a missing one marks a boot's first row); rules 1 and 2 the tracker's rows.
  const raw = input.samples.map((x) => ({ epoch_s: x.epoch_s, volts: x.volts, amps: x.amps, temp_c: x.temp_c }));
  if (!raw.every((r, i) => i === 0 || raw[i - 1].epoch_s <= r.epoch_s)) raw.sort((a, b) => a.epoch_s - b.epoch_s);
  for (const s of detectClockShift(trackRowsOf(input), ups, syncs, raw)) {
    if (stored.some(([lo, hi]) => lo <= s.toS && s.fromS <= hi)) continue;
    out.push({
      kind: 'CLOCK_SHIFTED', from_s: s.fromS, to_s: s.toS,
      params: {
        offset_s: s.offsetS, uncertainty_s: s.uncertaintyS, board_clock: 1, rule: s.rule,
        boot_s: Math.round(s.bootS), settime_s: s.settimeS, settime_source: s.settimeSource,
        gap_s: s.gapS, cadence_s: s.cadenceS, rows: s.rows,
      },
      detector: 'detectClock', detector_version: DETECT_CLOCK_VERSION,
      // A floor-stamp run starts at a row's own stamp, the same on every run, so it needs no snap - and a snap would
      // merge runs 10 s apart into one interval over the right-clock rows between them.
      ...(s.rule === 'floor-stamp' ? {} : { snapS: CLOCK_SHIFT_MIN_S }),
    });
  }
  return out;
}
