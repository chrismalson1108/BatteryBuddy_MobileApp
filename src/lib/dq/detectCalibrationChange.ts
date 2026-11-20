/**
 * CALIBRATION_CHANGE: a point wherever the zero, the voltage trims, the shunt,
 * the zeroed flag or the current tempco differs from what the board last
 * reported (plan B1.3). A trend boundary only: fits split there, nothing is
 * excluded.
 *
 * NULL is "not reported", not a value: a field compares against the last read
 * that DID report it, so a 0.28 board starting to send zero_counts is not a
 * calibration change, and a gap of reads from an older app does not hide one.
 * read_at is the phone clock; the point is written in board time.
 */
import { boardEpoch } from '../../domain/dataQuality';
import type { DetectorInput, DqCalibrationRead, DqCandidate } from './types';

// 2 (OPEN_WORK E45 F2): temp_trim_c joins the fields. Only firmware 0.47.0+
// reports it, and NULL is skipped, so no earlier read can produce a new point.
export const CALIBRATION_DETECTOR_VERSION = 2;

export const CALIBRATION_FIELDS = [
  'zero_counts', 'v_gain_ppm', 'v_offset_uv', 'shunt_micro_ohm', 'zeroed', 'itc_counts_per_c',
  // The `cal temp` trim (Status byte 5): a change moves every temperature the
  // board reports after it, so fits split there like any other calibration.
  'temp_trim_c',
] as const;
type Field = typeof CALIBRATION_FIELDS[number];

export function detectCalibrationChange(input: DetectorInput): DqCandidate[] {
  const reads = input.calibration.filter((r) => Number.isFinite(r.read_at)).slice()
    .sort((a, b) => a.read_at - b.read_at);
  const last: Partial<Record<Field, number>> = {};
  const out: DqCandidate[] = [];
  for (const r of reads) {
    const changed: Field[] = [];
    const before: Record<string, number> = {};
    const after: Record<string, number> = {};
    for (const f of CALIBRATION_FIELDS) {
      const v = (r as DqCalibrationRead)[f];
      if (v == null || !Number.isFinite(v)) continue;
      const prev = last[f];
      if (prev !== undefined && prev !== v) { changed.push(f); before[f] = prev; after[f] = v; }
      last[f] = v;
    }
    if (!changed.length) continue;
    const at = boardEpoch(input.annotations, input.deviceId, r.read_at);
    out.push({
      kind: 'CALIBRATION_CHANGE', from_s: at, to_s: at,
      detector: 'detectCalibrationChange', detector_version: CALIBRATION_DETECTOR_VERSION,
      params: { read_at: r.read_at, changed, before, after },
    });
  }
  return out;
}
