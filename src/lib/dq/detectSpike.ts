/**
 * TEMP_INVALID: a single temperature reading more than DQ_SPIKE_C from BOTH of
 * its neighbours (plan B1.3).
 *
 * A neighbour is the nearest row on that side with a finite temperature,
 * reached through a contiguous log: every step on the way is at most
 * DQ_NEIGHBOUR_GAP_S, and the walk stops at DQ_ABSENT_S (past that the gap is
 * TEMP_ABSENT's business). Rows with no temperature are walked over, not
 * compared: the one known garbage read (733a, board 10-18 11:06:56Z, 41.25 C)
 * sat between null rows, 231 s after the last real reading (19.75 C) and 80 s
 * before the next (19.63 C).
 *
 * A row with no neighbour on one side - the newest row, or one after a hole -
 * is not judged. It is judged on a later run, once the rows exist.
 *
 * ⚠️ NEIGHBOURS ON THE TRUE CLOCK (v2, OPEN_WORK.md E44/E45). Rows under a live
 * CLOCK_SHIFTED annotation are placed at their true time (dataQuality
 * trueEpoch) before neighbours are found; detectClock runs earlier in the same
 * pass and informs this one. A board that logged before its first SetTime
 * stamped those rows from its persisted floor, among rows already logged: on
 * 1c8f5733ce6a 2026-11-17 the chamber run's 7.31 / 7.56 C rows (stamped
 * 18:32:19 / :29, logged ~19:00:30) sat either side of the real -32.88 C row at
 * 18:32:23, and v1 marked all three - the real one included. On the true clock
 * the floor rows sit with the 19:00 rows and the -32.88 C row between two
 * -32.8 C rows, and neither is a spike. The judged window and the stored
 * from_s / to_s stay on the board clock, as for every annotation.
 */
import { DQ_ABSENT_S, DQ_NEIGHBOUR_GAP_S, DQ_SPIKE_C, type DqAnnotation } from '../../domain/dataQuality';
import type { DetectorInput, DqCandidate, DqSample } from './types';

/**
 * Bump when the rule changes, so a row says which rule wrote it.
 * 2 (2026-11-20, E45): neighbours are found on the true clock (header). A version-1 row on a right-clock row whose
 * neighbours were floor-stamped rows is retracted in the cloud by hand, not by this code.
 */
export const SPIKE_DETECTOR_VERSION = 2;

const finiteT = (s: DqSample) => s.temp_c != null && Number.isFinite(s.temp_c);

/** Index of the neighbour of row i in direction dir (-1 / +1), or -1. `xs` ascending. */
export function neighbourIndex(xs: readonly DqSample[], i: number, dir: -1 | 1): number {
  let prev = xs[i].epoch_s;
  for (let j = i + dir; j >= 0 && j < xs.length; j += dir) {
    if (Math.abs(xs[j].epoch_s - prev) > DQ_NEIGHBOUR_GAP_S) return -1;
    if (Math.abs(xs[j].epoch_s - xs[i].epoch_s) > DQ_ABSENT_S) return -1;
    if (finiteT(xs[j])) return j;
    prev = xs[j].epoch_s;
  }
  return -1;
}

/**
 * Indices of the spikes in `xs` (ascending by epoch_s) whose epoch is in [fromS, toS]. `judgedAt(i)`, when given,
 * is the epoch the window is tested on (the board stamp of a row placed at its true time); else xs[i].epoch_s.
 */
export function spikeIndices(
  xs: readonly DqSample[], fromS = -Infinity, toS = Infinity, judgedAt?: (i: number) => number,
): number[] {
  const out: number[] = [];
  for (let i = 0; i < xs.length; i++) {
    const s = xs[i];
    const at = judgedAt ? judgedAt(i) : s.epoch_s;
    if (at < fromS || at > toS || !finiteT(s)) continue;
    const p = neighbourIndex(xs, i, -1);
    const n = neighbourIndex(xs, i, 1);
    if (p < 0 || n < 0) continue;
    if (Math.abs(s.temp_c! - xs[p].temp_c!) > DQ_SPIKE_C && Math.abs(s.temp_c! - xs[n].temp_c!) > DQ_SPIKE_C) out.push(i);
  }
  return out;
}

/** Offset of each live CLOCK_SHIFTED of the device, latest-starting first (dataQuality trueEpoch's order). */
function liveShifts(anns: readonly DqAnnotation[], deviceId: string): { from: number; to: number; off: number }[] {
  return anns.filter((a) => a.device_id === deviceId && a.kind === 'CLOCK_SHIFTED' && a.retracted_at == null)
    .map((a) => ({ from: a.from_s, to: a.to_s == null ? Infinity : a.to_s, off: a.params?.offset_s }))
    .filter((x): x is { from: number; to: number; off: number } => typeof x.off === 'number' && Number.isFinite(x.off))
    .sort((a, b) => b.from - a.from);
}

/**
 * The samples on the true clock: each row moved by the CLOCK_SHIFTED covering it (as dataQuality trueEpoch), sorted
 * by that time; `board[i]` is row i's stored stamp. The input itself when nothing moves.
 */
export function onTrueClock(samples: readonly DqSample[], anns: readonly DqAnnotation[], deviceId: string):
  { xs: readonly DqSample[]; board: readonly number[] } {
  const shifts = liveShifts(anns, deviceId);
  const at = (t: number) => { const s = shifts.find((x) => x.from <= t && t <= x.to); return s ? t + s.off : t; };
  if (!shifts.length || samples.every((x) => at(x.epoch_s) === x.epoch_s)) return { xs: samples, board: samples.map((x) => x.epoch_s) };
  const moved = samples.map((x, i) => ({ x, i, t: at(x.epoch_s) })).sort((a, b) => a.t - b.t || a.i - b.i);
  return { xs: moved.map((m) => ({ ...m.x, epoch_s: m.t })), board: moved.map((m) => m.x.epoch_s) };
}

export function detectSpike(input: DetectorInput): DqCandidate[] {
  const { xs, board } = onTrueClock(input.samples, input.annotations, input.deviceId);
  return spikeIndices(xs, input.fromS, input.toS, (i) => board[i]).map((i) => {
    const p = neighbourIndex(xs, i, -1), n = neighbourIndex(xs, i, 1);
    return {
      kind: 'TEMP_INVALID' as const, from_s: board[i], to_s: board[i],
      detector: 'detectSpike', detector_version: SPIKE_DETECTOR_VERSION,
      params: { temp_c: xs[i].temp_c, prev_c: xs[p].temp_c, next_c: xs[n].temp_c },
    };
  });
}
