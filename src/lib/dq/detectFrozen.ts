/**
 * TEMP_FROZEN from the log (plan B1.6): every run of one logged temperature
 * that domain/frozenTemp.ts frozenRuns qualifies - the engine rule (2 h with
 * 10 min of the engine running inside, unchanged) or the parked rule (one
 * value for 3 h or longer in any engine state, the firmware's own
 * tempstuck::kAnyStuckMs) - as an interval, OPEN while the run reaches the
 * newest row with a temperature.
 *
 * ⚠️ AN INTERVAL CLOSES ONLY WHEN ROWS SHOW THE SENSOR MOVING. A hole in the
 * log, rows with no temperature, or the clock passing never close one: the
 * run stays open (excluding more, the safe direction, D20).
 *
 * ⚠️ AND A STORED OPEN ROW IS CLOSED BY THIS DETECTOR OR NOT AT ALL.
 * mergeCandidates closes an open TEMP_FROZEN row only when a TEMP_FROZEN
 * candidate starts inside it. If a sensor recovered before the oldest raw row
 * a phone holds (SAMPLE_RETENTION_S, 30 days since E46), the run itself is no longer in view, so a detector
 * that only reported runs would emit nothing and the row (733a's continuation
 * among them) would stay open for ever. So for every stored, live, OPEN
 * TEMP_FROZEN row of source 'detector' whose later rows show a temperature
 * that moved off its value, this emits a CLOSING candidate
 * [row.from_s, last row still at that value, or first moved row - 1],
 * extendable; the host path turns it into a close (B1.3 review round 3).
 *
 * ⚠️ "MOVED" MEANS TWO ROWS IN A ROW, NEITHER OF THEM GARBAGE (B1.6 review
 * note). One row off the value is not a recovery: 733a's freeze began right
 * after a 41.25 C spike, and a stuck sensor that throws one more would have
 * closed the row and split the run. So a row inside a live TEMP_INVALID
 * annotation, or a lone spike (frozenTemp judgedRows), is not judged at all,
 * and the close needs the first moved row AND the next judged row both off the
 * value. A single moved row at the end of the log waits for the next sync.
 *
 * Pure (lib/dq/types.ts): rows in, candidates out.
 */
import {
  FROZEN_PARKED_RUN_S, SAME_TEMP_C, frozenRunsSkippingInterleaved, judgedRows, withoutInterleaved, type TempRow,
} from '../../domain/frozenTemp';
import type { DetectorInput, DqCandidate } from './types';

/**
 * The longest run a TEMP_FROZEN rule needs to see before it fires: B1.6's
 * parked rule, FROZEN_PARKED_RUN_S = 10,800 s, the firmware's own
 * tempstuck::kAnyStuckMs (plan B1.6). The engine rule needs 2 h.
 */
export const FROZEN_RULE_MAX_S = FROZEN_PARKED_RUN_S;

/**
 * How much log before the judged window the runner hands this detector
 * (src/lib/dq DQ_DETECTORS lookbackS): the longest rule plus an hour for log
 * holes and the edge of a run. An incremental run re-judges only the last
 * hour (DQ_RECHECK_S), so without this a phone that syncs every few minutes
 * would never see a freeze whole: it would grow past 3 h one window at a time
 * and never be annotated. B1.6 may raise it, never lower it (guard ratchet).
 */
export const FROZEN_LOOKBACK_S = FROZEN_RULE_MAX_S + 3600;

/** Bump when the rule changes, so a row says which rule wrote it. */
export const DETECT_FROZEN_VERSION = 1;

export function detectFrozen(input: DetectorInput): DqCandidate[] {
  const rows: TempRow[] = input.samples.map((s) => ({ epoch_s: s.epoch_s, temp_c: s.temp_c, volts: s.volts }));
  const out: DqCandidate[] = [];
  // B4.6: INTERLEAVED rows skipped, as a union with the runs over every row,
  // so a second stream can neither break a freeze nor be needed to make one.
  for (const r of frozenRunsSkippingInterleaved(rows, input.annotations, input.deviceId)) {
    // A run wholly before the judged window was judged by an earlier run.
    if (!r.open && r.toS < input.fromS) continue;
    out.push({
      kind: 'TEMP_FROZEN', from_s: r.fromS, to_s: r.open ? null : r.toS,
      // params carry only the frozen value: a row's params are rewritten on every
      // run that hosts it, so anything that varies with the window (engine time,
      // which rule fired first) would rewrite and re-push an unchanged fault.
      params: { temp_c: r.tempC },
      detector: 'detectFrozen', detector_version: DETECT_FROZEN_VERSION, extendable: true,
    });
  }
  out.push(...closingCandidates(input, rows));
  return out;
}

/**
 * For each stored live open detector TEMP_FROZEN row: a closed candidate from
 * its start to the last row still at the frozen value, once a later row with a
 * temperature has moved off it by more than SAME_TEMP_C. The frozen value is
 * the row's params.temp_c when it has one, else the first temperature logged
 * at or after its start. Nothing is emitted while no row has moved.
 */
function closingCandidates(input: DetectorInput, rows: readonly TempRow[]): DqCandidate[] {
  // Rows a live TEMP_INVALID annotation covers (a spike, the sensor's lead-up) say nothing about recovery.
  const invalid = input.annotations.filter((a) => a.kind === 'TEMP_INVALID' && a.retracted_at == null
    && a.device_id === input.deviceId);
  const xs = judgedRows(rows)
    .filter((r) => !invalid.some((a) => a.from_s <= r.epoch_s && (a.to_s == null || a.to_s >= r.epoch_s)));
  // B4.6: a second stream's rows (INTERLEAVED) say nothing about recovery
  // either. Skipping rows can make two moved rows adjacent, so the close must
  // hold on BOTH views and is taken at the later of the two: strictly fewer,
  // later closes than before, never an earlier one.
  const xsSkip = withoutInterleaved(xs, input.annotations, input.deviceId);
  const out: DqCandidate[] = [];
  for (const a of input.annotations) {
    if (a.kind !== 'TEMP_FROZEN' || a.source !== 'detector' || a.retracted_at != null || a.to_s != null) continue;
    if (a.device_id !== input.deviceId) continue;
    const after = xs.filter((r) => r.epoch_s >= a.from_s);
    if (!after.length) continue;
    const p = a.params?.temp_c;
    const value = typeof p === 'number' && Number.isFinite(p) ? p : after[0].temp_c!;
    const closeAll = closeAtOf(after, a.from_s, value);
    const closeSkip = xsSkip === xs ? closeAll : closeAtOf(xsSkip.filter((r) => r.epoch_s >= a.from_s), a.from_s, value);
    if (closeAll == null || closeSkip == null) continue;
    const closeAt = Math.max(closeAll, closeSkip);
    out.push({
      kind: 'TEMP_FROZEN', from_s: a.from_s, to_s: closeAt,
      params: { temp_c: value },
      detector: 'detectFrozen', detector_version: DETECT_FROZEN_VERSION, extendable: true,
    });
  }
  return out;
}

/**
 * Where a stored open TEMP_FROZEN row starting at `fromS` closes on the judged
 * rows `after` (ascending, at or after fromS): the last row still at `value`
 * before the first PAIR of moved rows (or the first moved row - 1), never
 * before fromS; null while no two rows in a row have moved.
 */
function closeAtOf(after: readonly TempRow[], fromS: number, value: number): number | null {
  const off = (k: number) => Math.abs(after[k].temp_c! - value) > SAME_TEMP_C;
  let moved = -1;
  for (let k = 0; k < after.length - 1; k++) if (off(k) && off(k + 1)) { moved = k; break; }
  if (moved < 0) return null;
  const lastSame = moved > 0 ? after[moved - 1].epoch_s : null;
  return Math.max(fromS, lastSame ?? after[moved].epoch_s - 1);
}
