/**
 * The shapes every data-quality detector shares (src/lib/dq).
 *
 * A detector is PURE: it reads the rows it is handed and returns candidate
 * annotations. It never touches the database, never reads the clock and never
 * decides that a fault is over because time passed - only rows can say that.
 * The runner (index.ts) loads the rows, merges the candidates with what is
 * already stored and upserts them by deterministic id.
 */
import type { DqAnnotation, DqKind } from '../../domain/dataQuality';

/** A log row, as src/db stores it. epoch_s is the BOARD clock. */
export interface DqSample { epoch_s: number; volts: number; amps: number; temp_c: number | null }
/** A crank record: just what the detectors read. epochS is the board clock; null = never dated. */
export interface DqCrank {
  seq: number; epochS: number | null; iAtVmin: number | null;
  /** crank_events.capture_rev as stored (a known revision only; null = not stamped). detectCapture seeds from it. */
  captureRev?: number | null;
  /** crank_events.flags as stored. detectCapture reads the record's own CAPTURE_REV bits (0.34+) from it, as captureRevFor does everywhere else. */
  flags?: number | null;
}
/** A link_events row. epoch_s is the PHONE clock. */
export interface DqLinkEvent { epoch_s: number; event: string; reset_reason: number | null; uptime_ms: number | null }
/** An estimator_state read. read_at is the PHONE clock. */
export interface DqEstimatorRead { read_at: number; flags: number | null; firmware?: string | null }
/** A device_calibration read. read_at is the PHONE clock. */
export interface DqCalibrationRead {
  read_at: number;
  zero_counts: number | null; v_gain_ppm: number | null; v_offset_uv: number | null;
  shunt_micro_ohm: number | null; zeroed: number | null; itc_counts_per_c?: number | null;
  /** v25, firmware 0.47.0+: the `cal temp` trim, degC. NULL = not reported. */
  temp_trim_c?: number | null;
}

export interface DetectorInput {
  deviceId: string;
  /**
   * The window being judged, in board epochs. Rows outside it are context:
   * neighbours for the spike test, the start of a run that began earlier.
   * toS is the newest row on the phone, never "now".
   */
  fromS: number;
  toS: number;
  /** Ascending by epoch_s, including the context before fromS. */
  samples: readonly DqSample[];
  cranks: readonly DqCrank[];
  linkEvents: readonly DqLinkEvent[];
  estimator: readonly DqEstimatorRead[];
  calibration: readonly DqCalibrationRead[];
  /** Everything already stored for the device, retracted rows included. */
  annotations: readonly DqAnnotation[];
}

/** What a detector proposes. The runner turns it into a DqAnnotation row. */
export interface DqCandidate {
  kind: DqKind;
  from_s: number;
  /** Inclusive; null = still open at the newest row. */
  to_s: number | null;
  params: Record<string, unknown> | null;
  detector: string;
  detector_version: number;
  /**
   * The same event can be timed a second or two differently from one input to
   * the next (a boot computed from phone time minus uptime). A stored
   * annotation of the same kind starting within this many seconds IS this
   * candidate, and its id is reused.
   */
  snapS?: number;
  /**
   * An interval that grows with the data (a run still going on): a stored
   * detector annotation of the same kind that this candidate continues is
   * extended - or closed, once rows show the run over - instead of a second
   * row being written.
   */
  extendable?: boolean;
}

export type Detector = (input: DetectorInput) => DqCandidate[];
