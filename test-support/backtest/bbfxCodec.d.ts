/** Types for bbfxCodec.js (plain CommonJS so the packer runs it under node with no transpiler). */

export const FORMAT: 'bbfx/1';
export const MANIFEST_FORMAT: 'bbfx-manifest/1';
export const BUDGET: Readonly<{
  gzBytesMax: number; jsonBytesMax: number; totalGzBytesMax: number; waveformsGzBytesMax: number; maxPeriodDays: number;
}>;
export const DQ_BITS: Readonly<{
  TEMP_FROZEN: 1; TEMP_INVALID: 2; RAIL: 4; CLOCK_SHIFTED: 8; BOOT_BURST: 16; INTERLEAVED: 32; BENCH: 64;
  MULTISTREAM_WINDOW: 128; GROUND_TEST: 256; INSTALL_CHANGE: 512; TEMP_STUCK_REPORTED: 1024; TEMP_ABSENT: 2048;
  EARLY_FW_ERA: 4096; CLOCK_UNRELIABLE: 8192;
}>;
export const TEMP_NOT_MEASURED: number;
export const NOT_KEPT: number;
export const EXCLUDED_DEVICES: readonly string[];
export const FORBIDDEN_KEYS: readonly string[];
export const MIN_TRUE_EPOCH_S: number;

export class Refusal extends Error {
  code: string;
  constructor(code: string, message: string);
}

export interface IntColumn { n: number; d: string; nulls?: [number, number][] }
export interface RleColumn { n: number; r: unknown[] }

export function vlqEncode(ints: number[]): string;
export function vlqDecode(s: string): number[];
export function riceEncode(ints: number[]): string;
export function riceDecode(b64: string, n: number): number[];
export function encInts(values: (number | null)[]): IntColumn;
export function decInts(col: IntColumn): (number | null)[];
export function encRle(values: unknown[]): RleColumn;
export function decRle(col: RleColumn): unknown[];
export function quantise(values: (number | null)[], scale: number, name: string): (number | null)[];
export function quantiseTemp(values: (number | null)[], name: string): (number | null)[];
export function tempFrom16(q: number): number;

/** One packed sample row: [epoch_s (true), board_epoch_s, volts, amps, temp_c as logged, soc, dq]. */
export type PackSampleRow = [number, number, number | null, number | null, number | null, number | null, number];

export interface CodecSample {
  epoch_s: number; board_epoch_s: number; volts: number | null; amps: number | null;
  temp_c: number | null; temp_raw: number | null; soc: number | null; dq: number;
}
export interface EncodedSamples { n: number; t: IntColumn; tb: RleColumn; v: IntColumn; i: IntColumn; T: IntColumn; soc: RleColumn; dq: RleColumn }
export function encodeSamples(rows: PackSampleRow[]): EncodedSamples;
export function decodeSamples(s: EncodedSamples): CodecSample[];

export interface PackWaveform { seq: number; i0: number; nStored: number; preIndex: number | null; points: [number, number, number][] }
export interface CodecWaveform { seq: number; i0: number; nStored: number; preIndex: number | null; tMs: number[]; v: number[]; i: number[] }
export interface EncodedWaveform {
  seq: number; i0: number; nStored: number; pre: number | null; bucketUs: number | null; n: number;
  tm: 'exact' | 'ms' | 'none'; tr: RleColumn; kv: number; i: string; v: string;
}
export function encodeWaveform(w: PackWaveform, bucketMs: number | null): EncodedWaveform;
export function decodeWaveform(e: EncodedWaveform): CodecWaveform;

export interface EncodedTable { n: number; cols: string[]; data: Record<string, { r?: unknown[]; v?: unknown[] }> }
export function encodeTable(rows: Record<string, unknown>[], name: string): EncodedTable;
export function decodeTable(t: EncodedTable): Record<string, unknown>[];

export function findForbidden(obj: unknown, path: string): string | null;
export function validatePackInput(input: unknown): void;
export function checkBudget(sizes: { jsonBytes: number; gzBytes: number; waveformsGzBytes: number }, otherGzBytes: number): void;
export function sha256(text: string): string;
export function gzip(text: string): Buffer;
export function gunzip(buf: Buffer): string;
export function deepEqual(a: unknown, b: unknown, path: string): string | null;

export interface CodecHeader {
  format: 'bbfx/1';
  device: string;
  battery: { id: string; chemistry: number; rated_cca: number; rated_ah: number; installed_at: number | null };
  vehicle: { make_model_year: string };
  source: 'bb-read' | 'export';
  pulled_at: string;
  /** Each section's own pull time (null on a file packed without it). */
  pulled_at_by_section: Record<string, string> | null;
  period: { from_s: number; to_s: number };
  row_counts: Record<string, number>;
  dq_counts: Record<string, number>;
  firmware_timeline: { from_s: number | null; to_s: number | null; version: string }[];
  units: Record<string, string>;
  sha256_rows: string;
}
export interface CodecFixture {
  header: CodecHeader;
  samples: CodecSample[];
  cranks: { row: Record<string, unknown>; ctx: Record<string, unknown> }[];
  waveforms: CodecWaveform[];
  estimator: Record<string, unknown>[];
  calibration: Record<string, unknown>[];
  ocvReadings: Record<string, unknown>[];
  annotations: { kind: string; from_s: number; to_s: number | null; params?: Record<string, number>; source: string }[];
}
export function encodeFixture(input: unknown): { text: string; header: CodecHeader; body: Record<string, unknown> };
export function fixtureFileName(header: { device: string; period: { from_s: number; to_s: number } }): string;
export function parseFixtureText(text: string): { header: CodecHeader; body: Record<string, unknown> };
export function decodeFixture(text: string): CodecFixture;
