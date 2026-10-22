/**
 * TEMP_ABSENT: no finite temperature for DQ_ABSENT_S or more while the volts
 * are valid (plan B1.3) - a sensor that is not there, rather than one reading
 * wrong.
 *
 * A run is consecutive valid-volt rows (>= MIN_PLAUSIBLE_VOLTS) with no finite
 * temperature, broken by a finite reading or by a hole in the log longer than
 * DQ_NEIGHBOUR_GAP_S (no rows is no evidence either way). A run that reaches
 * the newest row is still open: it closes only when a later row shows a
 * temperature.
 *
 * The plan's wording is "since a boot"; this flags every such run, boot or not.
 * That is a superset, and it only ever excludes temperature-normalised figures
 * from rows that carry no temperature anyway.
 */
import { DQ_ABSENT_S, DQ_NEIGHBOUR_GAP_S } from '../../domain/dataQuality';
import { MIN_PLAUSIBLE_VOLTS } from '../../domain/plausibility';
import type { DetectorInput, DqCandidate } from './types';

export const ABSENT_DETECTOR_VERSION = 1;

export function detectAbsent(input: DetectorInput): DqCandidate[] {
  const xs = input.samples.filter((s) => Number.isFinite(s.volts) && s.volts >= MIN_PLAUSIBLE_VOLTS);
  const out: DqCandidate[] = [];
  let start = -1;
  const close = (endIdx: number, open: boolean) => {
    const a = xs[start], b = xs[endIdx];
    if (b.epoch_s - a.epoch_s >= DQ_ABSENT_S && (open || b.epoch_s >= input.fromS) && a.epoch_s <= input.toS) {
      out.push({
        kind: 'TEMP_ABSENT', from_s: a.epoch_s, to_s: open ? null : b.epoch_s,
        detector: 'detectAbsent', detector_version: ABSENT_DETECTOR_VERSION,
        params: null, extendable: true,
      });
    }
  };
  for (let i = 0; i < xs.length; i++) {
    const has = xs[i].temp_c != null && Number.isFinite(xs[i].temp_c);
    const hole = i > 0 && xs[i].epoch_s - xs[i - 1].epoch_s > DQ_NEIGHBOUR_GAP_S;
    if (start >= 0 && (has || hole)) { close(i - 1, false); start = -1; }
    if (!has && start < 0) start = i;
  }
  if (start >= 0) close(xs.length - 1, true);
  return out;
}
