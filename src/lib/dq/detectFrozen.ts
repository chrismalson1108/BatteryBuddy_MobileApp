/**
 * TEMP_FROZEN from the log (plan B1.6): every run of one logged temperature
 * that domain/frozenTemp.ts frozenRuns qualifies - the engine rule (2 h with
 * 10 min of the engine running inside, unchanged) or the parked rule (one
 * value for longer than 3 h in any engine state, the firmware's own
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
 * a phone holds (14 days), the run itself is no longer in view, so a detector
 * that only reported runs would emit nothing and the row (733a's continuation
 * among them) would stay open for ever. So for every stored, live, OPEN
 * TEMP_FROZEN row of source 'detector' whose later rows show a temperature
 * that moved off its value, this emits a CLOSING candidate
 * [row.from_s, last row still at that value, or first moved row - 1],
 * extendable; the host path turns it into a close (B1.3 review round 3).
 *
 * Pure (lib/dq/types.ts): rows in, candidates out.
 */
import { FROZEN_PARKED_RUN_S, SAME_TEMP_C, frozenRuns, type TempRow } from '../../domain/frozenTemp';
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
  for (const r of frozenRuns(rows)) {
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
  const xs = rows.filter((r) => r.temp_c != null && Number.isFinite(r.temp_c) && Number.isFinite(r.epoch_s))
    .slice().sort((a, b) => a.epoch_s - b.epoch_s);
  const out: DqCandidate[] = [];
  for (const a of input.annotations) {
    if (a.kind !== 'TEMP_FROZEN' || a.source !== 'detector' || a.retracted_at != null || a.to_s != null) continue;
    if (a.device_id !== input.deviceId) continue;
    const after = xs.filter((r) => r.epoch_s >= a.from_s);
    if (!after.length) continue;
    const p = a.params?.temp_c;
    const value = typeof p === 'number' && Number.isFinite(p) ? p : after[0].temp_c!;
    const moved = after.findIndex((r) => Math.abs(r.temp_c! - value) > SAME_TEMP_C);
    if (moved < 0) continue;
    const lastSame = moved > 0 ? after[moved - 1].epoch_s : null;
    const closeAt = Math.max(a.from_s, lastSame ?? after[moved].epoch_s - 1);
    out.push({
      kind: 'TEMP_FROZEN', from_s: a.from_s, to_s: closeAt,
      params: { temp_c: value },
      detector: 'detectFrozen', detector_version: DETECT_FROZEN_VERSION, extendable: true,
    });
  }
  return out;
}
