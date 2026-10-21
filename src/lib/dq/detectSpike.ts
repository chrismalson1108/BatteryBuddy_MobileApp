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
 */
import { DQ_ABSENT_S, DQ_NEIGHBOUR_GAP_S, DQ_SPIKE_C } from '../../domain/dataQuality';
import type { DetectorInput, DqCandidate, DqSample } from './types';

export const SPIKE_DETECTOR_VERSION = 1;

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

/** Indices of the spikes in `xs` (ascending by epoch_s) whose epoch is in [fromS, toS]. */
export function spikeIndices(xs: readonly DqSample[], fromS = -Infinity, toS = Infinity): number[] {
  const out: number[] = [];
  for (let i = 0; i < xs.length; i++) {
    const s = xs[i];
    if (s.epoch_s < fromS || s.epoch_s > toS || !finiteT(s)) continue;
    const p = neighbourIndex(xs, i, -1);
    const n = neighbourIndex(xs, i, 1);
    if (p < 0 || n < 0) continue;
    if (Math.abs(s.temp_c! - xs[p].temp_c!) > DQ_SPIKE_C && Math.abs(s.temp_c! - xs[n].temp_c!) > DQ_SPIKE_C) out.push(i);
  }
  return out;
}

export function detectSpike(input: DetectorInput): DqCandidate[] {
  const xs = input.samples;
  return spikeIndices(xs, input.fromS, input.toS).map((i) => {
    const p = neighbourIndex(xs, i, -1), n = neighbourIndex(xs, i, 1);
    return {
      kind: 'TEMP_INVALID' as const, from_s: xs[i].epoch_s, to_s: xs[i].epoch_s,
      detector: 'detectSpike', detector_version: SPIKE_DETECTOR_VERSION,
      params: { temp_c: xs[i].temp_c, prev_c: xs[p].temp_c, next_c: xs[n].temp_c },
    };
  });
}
