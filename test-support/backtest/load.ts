/**
 * loadFixture(name): the real-data backtest fixtures in __tests__/fixtures/backtest (plan B1.1).
 *
 * Gunzips with node zlib, checks the decompressed JSON against MANIFEST.json's sha256 and the body against
 * the header's sha256_rows, decodes, and memoises per jest worker. Any mismatch THROWS: a fixture that
 * does not match its manifest is not the data the pinned numbers were measured on.
 */
import * as fs from 'fs';
import * as path from 'path';
import { measuredRInt, type Chemistry, type CrankEvent } from '../../src/device/contract';
import * as codec from './bbfxCodec';
import type {
  CrankCtx, Fixture, FixtureAnnotation, FixtureCalibration, FixtureCrank, FixtureCrankRow, FixtureEstimatorRow,
  FixtureHeader, FixtureOcvReading, Manifest, ManifestEntry,
} from './types';

export const FIXTURE_DIR = path.resolve(__dirname, '..', '..', '__tests__', 'fixtures', 'backtest');
const SUFFIX = '.bbfx.json.gz';

export function readManifest(dir = FIXTURE_DIR): Manifest {
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'MANIFEST.json'), 'utf8')) as Manifest;
  if (m.format !== codec.MANIFEST_FORMAT) throw new Error(`MANIFEST.json is not ${codec.MANIFEST_FORMAT}`);
  return m;
}

/** Every fixture file the manifest lists, in name order. */
export function fixtureNames(dir = FIXTURE_DIR): string[] {
  return readManifest(dir).files.map((f) => f.file);
}

function entryFor(m: Manifest, name: string): ManifestEntry {
  const file = name.endsWith(SUFFIX) ? name : `${name}${SUFFIX}`;
  const e = m.files.find((f) => f.file === file);
  if (!e) throw new Error(`fixture ${name} is not in MANIFEST.json`);
  return e;
}

/** The decompressed JSON text of one fixture, verified against the manifest. */
export function readFixtureText(name: string, dir = FIXTURE_DIR): { entry: ManifestEntry; text: string } {
  const entry = entryFor(readManifest(dir), name);
  const text = codec.gunzip(fs.readFileSync(path.join(dir, entry.file)));
  const got = codec.sha256(text);
  if (got !== entry.sha256) throw new Error(`fixture ${entry.file}: sha256 ${got} does not match MANIFEST.json ${entry.sha256}`);
  return { entry, text };
}

const b01 = (x: unknown): number | null => (x == null ? null : x ? 1 : 0);
const bOrNull = (x: unknown): boolean | null => (x == null ? null : Boolean(x));

/** The same mapping as src/db rowToCrank (fixtureIntegrity.test.ts asserts equality crank by crank). */
function toCrankEvent(r: FixtureCrankRow): CrankEvent {
  return {
    seq: r.seq, uptimeMs: r.uptime_ms, epochS: r.epoch_s, vRest: r.v_rest, vMin: r.v_min,
    iPeak: r.i_peak, durationMs: r.duration_ms, rInt: measuredRInt(r.r_int), ccaEst: r.cca_est ?? 0,
    tempC: r.temp_c, sampleCount: r.sample_count, flags: r.flags,
    bucketMs: r.bucket_ms ?? null, prePoints: r.pre_points ?? 0,
    vMax: r.v_max ?? null, iMax: r.i_max ?? null, iAtVmin: r.i_at_vmin ?? null,
    tVminMs: r.t_vmin_ms ?? null, tIpeakMs: r.t_ipeak_ms ?? null,
    tRecoverMs: r.t_recover_ms ?? null, tCatchMs: r.t_catch_ms ?? null,
  };
}

/**
 * A cloud estimator_state row as the local table holds it: the same rules as sync.ts cloudEstimatorRow
 * (booleans to 1/0, absent columns null, `flags` null because it is local-only and never in the cloud).
 */
function toEstimatorRow(r: Record<string, any>, device: string): FixtureEstimatorRow {
  return {
    device_id: device, read_at: r.read_at, anchored: r.anchored ? 1 : 0,
    trip_chg_as: r.trip_chg_as ?? null, trip_dsg_as: r.trip_dsg_as ?? null,
    gains_chg: r.gains_chg ?? null, gains_dsg: r.gains_dsg ?? null,
    last_ocv_volts: r.last_ocv_volts ?? null, last_ocv_temp_c: r.last_ocv_temp_c ?? null,
    last_ocv_epoch: r.last_ocv_epoch ?? null, last_ocv_rested_s: r.last_ocv_rested_s ?? null,
    state_saved_at: r.state_saved_at ?? null, reboots: r.reboots ?? null, rated_cca: r.rated_cca ?? null,
    ocv_method: r.ocv_method ?? null, ocv_v0: r.ocv_v0 ?? null, ocv_v1: r.ocv_v1 ?? null,
    ocv_v2: r.ocv_v2 ?? null, ocv_extrapolated: r.ocv_extrapolated ?? null,
    park_as: r.park_as ?? null, park_seconds: r.park_seconds ?? null,
    park_rest_as: r.park_rest_as ?? null, park_rest_seconds: r.park_rest_seconds ?? null,
    park_open: b01(r.park_open),
    capacity_ah: r.capacity_ah ?? null,
    park_rest_net: b01(r.park_rest_net),
    flags: null,
    min_free_heap: r.min_free_heap ?? null,
    fs_free_blocks: r.fs_free_blocks ?? null, fs_free_min_blocks: r.fs_free_min_blocks ?? null,
    waves_stored: r.waves_stored ?? null, last_save_result: r.last_save_result ?? null,
    saves_refused: r.saves_refused ?? null,
    last_ocv_epoch_true_s: r.last_ocv_epoch_true_s ?? null,
    state_saved_at_true_s: r.state_saved_at_true_s ?? null,
    last_ocv_temp_frozen: Boolean(r.last_ocv_temp_frozen),
  };
}

function toCalibration(r: Record<string, any>): FixtureCalibration {
  return {
    read_at: r.read_at, calibrated_at: r.calibrated_at ?? null, volts_calibrated: bOrNull(r.volts_calibrated),
    zeroed: Boolean(r.zeroed), zero_temp_c: r.zero_temp_c ?? null, shunt_micro_ohm: r.shunt_micro_ohm ?? null,
    v_gain_ppm: r.v_gain_ppm ?? null, v_offset_uv: r.v_offset_uv ?? null, zero_counts: r.zero_counts ?? null,
    crc_proven: bOrNull(r.crc_proven), crc_enforced: bOrNull(r.crc_enforced), crc_bad: r.crc_bad ?? null,
    reinits: r.reinits ?? null, firmware: r.firmware ?? null,
  };
}

function toOcvReading(r: Record<string, any>, device: string): FixtureOcvReading {
  return {
    device_id: device, epoch_s: r.epoch_s, volts: r.volts, temp_c: r.temp_c ?? null, soc: r.soc ?? null,
    rested_s: r.rested_s,
    // The cloud has no soc_method column (sync.ts: LOCAL ONLY), so a pulled row cannot say which curve.
    soc_method: null,
    epoch_true_s: r.epoch_true_s, temp_frozen: Boolean(r.temp_frozen),
  };
}

/** Decode verified text into the Fixture shape. Exported for the integrity tests' tamper checks. */
export function decodeFixtureText(name: string, text: string): Fixture {
  const raw = codec.decodeFixture(text);
  const header = raw.header as unknown as FixtureHeader;
  header.battery.chemistry = raw.header.battery.chemistry as Chemistry;
  const device = header.device;
  const cranks: FixtureCrank[] = raw.cranks.map(({ row, ctx }) => {
    const r = row as unknown as FixtureCrankRow;
    return { ...toCrankEvent(r), batteryId: r.battery_id ?? null, ctx: ctx as unknown as CrankCtx, row: r };
  });
  return {
    name,
    header,
    samples: raw.samples,
    cranks,
    waveforms: raw.waveforms,
    estimator: raw.estimator.map((r) => toEstimatorRow(r, device)),
    calibration: raw.calibration.map(toCalibration),
    ocvReadings: raw.ocvReadings.map((r) => toOcvReading(r, device)),
    annotations: raw.annotations as FixtureAnnotation[],
  };
}

const cache = new Map<string, Fixture>();

/**
 * One fixture by file name (with or without the .bbfx.json.gz suffix). Memoised per jest worker, so the
 * returned object is SHARED: treat it as read-only.
 */
export function loadFixture(name: string): Fixture {
  const file = name.endsWith(SUFFIX) ? name : `${name}${SUFFIX}`;
  const hit = cache.get(file);
  if (hit) return hit;
  const { text } = readFixtureText(file);
  const fx = decodeFixtureText(file, text);
  cache.set(file, fx);
  return fx;
}

/** The rows a series built from the log keeps (not INTERLEAVED, not BENCH), as the dataset's keep==1. */
export function keptSamples(fx: Fixture) {
  return fx.samples.filter((s) => (s.dq & codec.NOT_KEPT) === 0);
}
