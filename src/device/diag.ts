/**
 * The monitor's diagnostics frame (firmware 0.50.0+): GATT.DIAG, b0a70010, READ,
 * 110 bytes. What the newest start's waveform says about the starter and the
 * engine, and what the last drive and the one in progress say about the charging
 * system. Byte layout: the firmware repo's docs/APP_DIAGNOSTICS_INTEGRATION.md,
 * section 3. Pure.
 */
import { ContractError, crc16 } from './codec';

export const DIAG_UUID = 'b0a70010-9e1f-4b3a-8c2d-1f4e5a6b7c8d';
export const DIAG_BYTES = 110;
export const DIAG_VERSION = 1;
const DRIVE_BYTES = 40;

/** Byte 6: what the start's waveform showed. FEW_STROKES and NOT_RESOLVED are "not looked at", not faults. */
export const StartFlag = { RESTRIKE: 1, DROPOUTS: 2, UNEVEN: 4, FEW_STROKES: 8, NOT_RESOLVED: 16 } as const;
/**
 * Byte 21 of a drive block. PARTIAL is not a finding: the monitor restarted during
 * the drive, and the block holds only what came after. Its amps10/60/300 are then
 * null and ah300 is 0 (not measured), and NOT_CHARGING is never set with it.
 */
export const DriveFlag = { VOLT_LOW: 1, VOLT_HIGH: 2, RIPPLE: 4, SAG: 8, NOT_CHARGING: 16, PARTIAL: 32 } as const;

export interface StartDiag {
  /** The crank this describes (crank_events.seq). */
  seq: number;
  flags: number;
  /** Turns of the key inside the one record. */
  attempts: number;
  /** Times the starter circuit opened and closed again within 0.3 s. */
  restrikes: number;
  /** Sharp notches in the cranking current. Meaningless when dropoutsLookedFor is false. */
  dropouts: number;
  dropoutsLookedFor: boolean;
  /** Compression strokes found. */
  strokes: number;
  /** Median time between strokes, ms. null: fewer than two strokes. */
  strokeMs: number | null;
  /** The weakest stroke's swing, % of the median. null: too few strokes to judge. */
  weakestPct: number | null;
  /** Strokes from one weak stroke to the next. null: no repeat found. */
  weakStride: number | null;
  /** Each stroke's swing, % of the median, 255 = that or more. null: not in this frame (the app can compute them from the waveform). */
  bars: number[] | null;
}

export interface DriveDiag {
  /** The crank that began the drive. null: the monitor did not see the start. */
  seq: number | null;
  /** Seconds at 13.2 V or more. */
  chargingS: number;
  /** Seconds the monitor classed as engine running, not charging. */
  notChargingS: number;
  /** Seconds from the start's record to the first 13.4 V. null: never, or the start was not seen. */
  toGoodS: number | null;
  meanV: number | null;
  maxV: number | null;
  /** Seconds charging under 13.4 V. */
  underS: number;
  /** Seconds at 14.8 V or more, and at 15.0 V or more. */
  highS: number;
  overS: number;
  /** The monitor's own temperature, mean while charging. Not the battery's. */
  boardTempC: number | null;
  flags: number;
  /** Median peak-to-peak inside 16 ms while charging. null: under 30 s of charging. */
  rippleMv: number | null;
  rippleA: number | null;
  /** The same while running without charging: near 10 mV means nothing was turning. */
  rippleNotChargingMv: number | null;
  /** Amps into the battery 10, 60 and 300 s after charging began. null: the drive did not get that far, or it is PARTIAL. */
  amps10: number | null;
  amps60: number | null;
  amps300: number | null;
  /** Net amp-hours in the first 300 s of charging. 0 and meaningless on a PARTIAL drive. */
  ah300: number;
  /** Seconds under 13.0 V with more than 10 A out of the battery, in stretches of 10 s or more. */
  sagS: number;
  sagMinV: number | null;
}

export interface DiagFrame {
  /** The newest start. null: none analysed (no start since a 0.50.0 monitor was installed). */
  start: StartDiag | null;
  /** The last drive that finished. Lost by a power cut, kept through a reset. */
  lastDrive: DriveDiag | null;
  /** The drive in progress. */
  drive: DriveDiag | null;
}

function decodeDrive(dv: DataView, o: number): DriveDiag {
  const u16 = (at: number) => dv.getUint16(o + at, true);
  const i16 = (at: number) => dv.getInt16(o + at, true);
  const orNull = (v: number, none: number, scale: number) => (v === none ? null : v / scale);
  const seq = dv.getUint32(o, true);
  const t = dv.getInt8(o + 20);
  return {
    seq: seq === 0 ? null : seq,
    chargingS: u16(4),
    notChargingS: u16(6),
    toGoodS: orNull(u16(8), 0xffff, 10),
    meanV: orNull(u16(10), 0, 1000),
    maxV: orNull(u16(12), 0, 1000),
    underS: u16(14),
    highS: u16(16),
    overS: u16(18),
    boardTempC: t === -128 ? null : t,
    flags: dv.getUint8(o + 21),
    rippleMv: orNull(u16(22), 0xffff, 1),
    rippleA: orNull(u16(24), 0xffff, 10),
    rippleNotChargingMv: orNull(u16(26), 0xffff, 1),
    amps10: orNull(i16(28), 0x7fff, 10),
    amps60: orNull(i16(30), 0x7fff, 10),
    amps300: orNull(i16(32), 0x7fff, 10),
    ah300: i16(34) / 100,
    sagS: u16(36),
    sagMinV: orNull(u16(38), 0, 1000),
  };
}

export function decodeDiag(b: Uint8Array): DiagFrame {
  if (b.length < DIAG_BYTES) throw new ContractError('Diag', `expected ${DIAG_BYTES} bytes, got ${b.length}`);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (dv.getUint8(0) !== DIAG_VERSION) throw new ContractError('Diag', `version ${dv.getUint8(0)}`);
  if (crc16(b, 0, DIAG_BYTES - 2) !== dv.getUint16(DIAG_BYTES - 2, true)) throw new ContractError('Diag', 'checksum');
  const flags = dv.getUint8(1);
  let start: StartDiag | null = null;
  if (flags & 1) {
    const f = dv.getUint8(6);
    const n = Math.min(12, dv.getUint8(15));
    const period = dv.getUint16(11, true);
    start = {
      seq: dv.getUint32(2, true),
      flags: f,
      attempts: dv.getUint8(7),
      restrikes: dv.getUint8(8),
      dropouts: dv.getUint8(9),
      dropoutsLookedFor: (f & StartFlag.NOT_RESOLVED) === 0,
      strokes: dv.getUint8(10),
      strokeMs: period === 0 ? null : period / 10,
      weakestPct: dv.getUint8(13) === 0 ? null : dv.getUint8(13),
      weakStride: dv.getUint8(14) === 0 ? null : dv.getUint8(14),
      bars: (flags & 2) && n > 0 ? Array.from(b.subarray(16, 16 + n)) : null,
    };
  }
  return {
    start,
    lastDrive: flags & 4 ? decodeDrive(dv, 28) : null,
    drive: flags & 8 ? decodeDrive(dv, 28 + DRIVE_BYTES) : null,
  };
}
