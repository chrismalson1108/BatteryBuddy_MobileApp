/**
 * The decoded shape of a bbfx/1 real-data backtest fixture (plan B1.1, the interface B1.2's harness
 * builds on). load.ts produces it; bbfxCodec.js holds the file format.
 *
 * ⚠️ THREE CLOCKS LIVE IN A FIXTURE. samples[].epoch_s, cranks[].ctx.epochTrueS and
 * ocvReadings[].epoch_true_s are the TRUE clock (733a's +261 s board-clock error of 10-18 corrected);
 * crank and OCV rows also keep the BOARD epoch they were stored with; estimator[].read_at and
 * calibration[].read_at are the PHONE clock. Annotations are on the true clock except CLOCK_SHIFTED,
 * which is on the board clock because it is what maps one to the other.
 *
 * Where this departs from the plan's sketch, and why (also in the B1.1 build notes):
 * - samples carry temp_raw (the logged value) beside temp_c (null where the row's temperature is not a
 *   measurement), and board_epoch_s. A replay must see what the phone saw - the app's own frozen-sensor
 *   detector needs the stuck 19.63 values to find the freeze - while a consumer that only wants valid
 *   temperatures reads temp_c.
 * - estimator rows are the app's own EstimatorStateRow, not RawEstimatorState: the cloud stores the
 *   database row, and the wire frame's version, uptimeMs, freeHeap and lastErrorCode were never stored,
 *   so a RawEstimatorState would have to invent them.
 */
import type { Chemistry, CrankEvent } from '../../src/device/contract';
import type { EstimatorStateRow, OcvRow } from '../../src/db';
import { DQ_BITS } from './bbfxCodec';

export { DQ_BITS };

/**
 * Plan 4.2 kinds. The interval kinds are bits (DQ_BITS); the two point kinds are boundaries only.
 * Mirrors src/domain/dataQuality.ts (B1.3); fixtureIntegrity.test.ts checks the two agree once it exists.
 */
export type DqKind = keyof typeof DQ_BITS | 'CALIBRATION_CHANGE' | 'CAPTURE_CHANGE';

export interface FixtureHeader {
  format: 'bbfx/1';
  device: string;
  battery: { id: string; chemistry: Chemistry; rated_cca: number; rated_ah: number; installed_at: number | null };
  vehicle: { make_model_year: string };
  period: { from_s: number; to_s: number };
  source: 'bb-read' | 'export';
  /** The pull of the sample series. */
  pulled_at: string;
  /**
   * Each section's own pull time: samples, cranks, waveforms, estimator, calibration, ocvReadings. A table
   * re-pulled later differs (733a's waveforms were pulled at 23:56:46Z, the rest at 19:04:29Z).
   */
  pulled_at_by_section: Record<'samples' | 'cranks' | 'waveforms' | 'estimator' | 'calibration' | 'ocvReadings', string> | null;
  /**
   * Rows per section, plus waveforms_dropped_no_crank (a stored waveform with no record in the crank pull)
   * and waveforms_dropped_empty_window (no point in [-50, +500] ms): stored waveforms that were not packed.
   */
  row_counts: Record<string, number>;
  /** Rows carrying each 4.2 bit. */
  dq_counts: Record<keyof typeof DQ_BITS, number>;
  /** The firmware in force, from the analysis' timeline (link, reboot and app-event evidence). */
  firmware_timeline: { from_s: number | null; to_s: number | null; version: string }[];
  units: Record<string, string>;
  sha256_rows: string;
}

export interface FixtureSample {
  /** TRUE clock. */
  epoch_s: number;
  /** The board's own stamp: epoch_s - 261 on 733a's CLOCK_SHIFTED rows, epoch_s everywhere else. */
  board_epoch_s: number;
  volts: number | null;
  amps: number | null;
  /** The logged temperature, or null where the row's temperature is not a measurement (dq). */
  temp_c: number | null;
  /** The logged temperature as stored, stuck or not. */
  temp_raw: number | null;
  soc: number | null;
  /** Plan 4.2 bits (DQ_BITS). */
  dq: number;
}

/** Context computed beside each crank record (plan B1.1), on the kept rows on the true clock. */
export interface CrankCtx {
  epochTrueS: number;
  /** Timeline label, e.g. '0.31.2' or '0.28.0/0.29.x' where the timeline cannot split an OTA. */
  firmware: string | null;
  /** Plan 4.3 capture revision from the timeline; null inside an OTA ambiguity window. */
  captureRev: number | null;
  tempFrozen: boolean;
  railFault: boolean;
  groundTest: boolean;
  /** Hours since the last row at 13.2 V or above in [t - 30 h, t - 120 s]; null when there is none. */
  hSinceEngine: number | null;
  /** Median of the quiet rows in [t - 660, t - 60] s; null when there are none. */
  preQuietV: number | null;
  /** 6 h or more since the engine; true without an engine row only when the 30 h look-back has no hole. */
  soaked: boolean | null;
  rested8h: boolean | null;
  /** seq of the first crank of a back-to-back group (each 20 min or less after the previous one). */
  pairId: number | null;
}

/** Every crank_events column, as the cloud stored it (device_id dropped: the header names the device). */
export interface FixtureCrankRow {
  seq: number; battery_id: string | null; epoch_s: number | null; uptime_ms: number;
  v_rest: number; v_min: number; i_peak: number; duration_ms: number; r_int: number | null;
  cca_est: number | null; temp_c: number | null; sample_count: number; flags: number;
  synced_at?: string | null; bucket_ms: number | null; pre_points: number | null;
  v_max: number | null; i_max: number | null; i_at_vmin: number | null;
  t_vmin_ms: number | null; t_ipeak_ms: number | null; t_recover_ms: number | null; t_catch_ms: number | null;
}

/** The app's CrankEvent (the same mapping as db rowToCrank), plus the stored row and the context. */
export type FixtureCrank = CrankEvent & { batteryId: string | null; ctx: CrankCtx; row: FixtureCrankRow };

export interface FixtureWaveform {
  seq: number;
  /** ms from the trigger, as stored (whole ms on the oldest records). */
  tMs: number[];
  v: number[];
  i: number[];
  /** Index of the first kept point in the stored record, and the stored record's length. */
  i0: number;
  nStored: number;
  /** pre_points of the record: the trigger's index in the stored record. */
  preIndex: number | null;
}

export type FixtureEstimatorRow = EstimatorStateRow & {
  last_ocv_epoch_true_s: number | null;
  state_saved_at_true_s: number | null;
  last_ocv_temp_frozen: boolean;
};

export interface FixtureCalibration {
  read_at: number; calibrated_at: number | null; volts_calibrated: boolean | null; zeroed: boolean;
  zero_temp_c: number | null; shunt_micro_ohm: number | null; v_gain_ppm: number | null; v_offset_uv: number | null;
  zero_counts: number | null; crc_proven: boolean | null; crc_enforced: boolean | null; crc_bad: number | null;
  reinits: number | null;
  /** From the firmware timeline at read_at (phone clock). */
  firmware: string | null;
}

export type FixtureOcvReading = OcvRow & { epoch_true_s: number; temp_frozen: boolean };

export interface FixtureAnnotation {
  kind: DqKind;
  from_s: number;
  /** Exclusive; null = still open at the pull. */
  to_s: number | null;
  /**
   * CLOCK_SHIFTED (board clock): offset_s, board_clock = 1, and the pre-reboot-stream exception
   * old_stream_board_to (exclusive) + old_stream_soc - rows with board epoch < old_stream_board_to and
   * soc == old_stream_soc are NOT shifted. The rows already carry the true clock; see header.units.clock_shift.
   */
  params?: Record<string, number>;
  source: 'analysis' | 'owner';
}

export interface Fixture {
  /** The file name in __tests__/fixtures/backtest. */
  name: string;
  header: FixtureHeader;
  samples: FixtureSample[];
  cranks: FixtureCrank[];
  waveforms: FixtureWaveform[];
  estimator: FixtureEstimatorRow[];
  calibration: FixtureCalibration[];
  ocvReadings: FixtureOcvReading[];
  annotations: FixtureAnnotation[];
}

export interface ManifestEntry {
  file: string;
  device: string;
  period: { from_s: number; to_s: number };
  source: 'bb-read' | 'export';
  pulled_at: string;
  /** sha256 of the DECOMPRESSED JSON (gzip bytes differ by zlib build). */
  sha256: string;
  sha256_rows: string;
  json_bytes: number;
  gz_bytes: number;
  waveforms_gz_bytes: number;
  row_counts: Record<string, number>;
  dq_counts: Record<string, number>;
  /** CLOCK_UNRELIABLE fixtures (7402) serve refusal and cross-board checks only, never accuracy (B1.2). */
  clock_unreliable: boolean;
}

export interface Manifest { format: 'bbfx-manifest/1'; files: ManifestEntry[] }
