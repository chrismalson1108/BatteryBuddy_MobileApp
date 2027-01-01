/**
 * GATT.DIAG (firmware 0.50.0): the 110-byte diagnostics frame, against the
 * firmware's own bytes. lib/Ble/src/BleWire.h packDiag builds it and
 * test/chargediag_vectors.cpp pins this same literal, so a change on either side
 * breaks a test on that side.
 * Guide: the firmware repo's docs/APP_DIAGNOSTICS_INTEGRATION.md (copied to docs/firmware-0.50/).
 */
import { GATT } from '../src/device/contract';
import { DIAG_BYTES, DIAG_UUID, DriveFlag, StartFlag, decodeDiag } from '../src/device/diag';

const un = (h: string) => new Uint8Array((h.match(/../g) ?? []).map((x) => parseInt(x, 16)));

/** One frame: the start, the last finished drive, the drive in progress, the checksum. */
const DIAG_GOLDEN =
  '010f02010000040100020cb00434040c836434656364336466633561'
  + '02010000b0042d000e001637e6370c00000000001f0078009900ffff6901dc002b006f0000000000'
  + '030100004b000000fffffe33d0343c0000000000fc0c36012c01ffffe7ff0a00ff7ffeff1600a631'
  + 'c0c7';

describe('GATT.DIAG decodes the firmware golden', () => {
  it('is characteristic b0a70010, 110 bytes', () => {
    expect(GATT.DIAG).toBe('b0a70010-9e1f-4b3a-8c2d-1f4e5a6b7c8d');
    expect(DIAG_UUID).toBe(GATT.DIAG);
    expect(un(DIAG_GOLDEN)).toHaveLength(DIAG_BYTES);
  });

  const f = decodeDiag(un(DIAG_GOLDEN));

  it('the newest start: one weak cylinder of four, with its twelve bars', () => {
    expect(f.start).toEqual({
      seq: 258, flags: StartFlag.UNEVEN, attempts: 1, restrikes: 0, dropouts: 2, dropoutsLookedFor: true, strokes: 12,
      strokeMs: 120, weakestPct: 52, weakStride: 4, bars: [131, 100, 52, 101, 99, 100, 51, 100, 102, 99, 53, 97],
    });
  });

  it('the last finished drive: healthy', () => {
    expect(f.lastDrive).toEqual({
      seq: 258, chargingS: 1200, notChargingS: 45, toGoodS: 1.4, meanV: 14.102, maxV: 14.31, underS: 12, highS: 0, overS: 0,
      boardTempC: 31, flags: 0, rippleMv: 120, rippleA: 15.3, rippleNotChargingMv: null, amps10: 36.1, amps60: 22, amps300: 4.3,
      ah300: 1.11, sagS: 0, sagMinV: null,
    });
  });

  it('the drive in progress: ripple and sag flagged, and the "none" values read as null', () => {
    expect(f.drive).toEqual({
      seq: 259, chargingS: 75, notChargingS: 0, toGoodS: null, meanV: 13.31, maxV: 13.52, underS: 60, highS: 0, overS: 0,
      boardTempC: -4, flags: DriveFlag.RIPPLE | DriveFlag.SAG, rippleMv: 310, rippleA: 30, rippleNotChargingMv: null,
      amps10: -2.5, amps60: 1, amps300: null, ah300: -0.02, sagS: 22, sagMinV: 12.71,
    });
  });

  it('refuses every single flipped bit', () => {
    for (let i = 0; i < DIAG_BYTES; i++) {
      const c = un(DIAG_GOLDEN);
      c[i] ^= 1;
      expect(() => decodeDiag(c)).toThrow();
    }
  });

  it('refuses a short frame and another version', () => {
    expect(() => decodeDiag(un(DIAG_GOLDEN).slice(0, DIAG_BYTES - 1))).toThrow();
    const v2 = un(DIAG_GOLDEN);
    v2[0] = 2;
    expect(() => decodeDiag(v2)).toThrow();
  });

  it('a frame with nothing in it decodes to three nulls', () => {
    // version 1, flags 0, 106 zero bytes, CRC: what a monitor sends before its first start.
    const empty = new Uint8Array(DIAG_BYTES);
    empty[0] = 1;
    // The same CRC-16/CCITT-FALSE codec.ts uses, computed here so this row stands alone.
    let crc = 0xffff;
    for (let i = 0; i < DIAG_BYTES - 2; i++) {
      crc ^= empty[i] << 8;
      for (let b = 0; b < 8; b++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
    empty[DIAG_BYTES - 2] = crc & 0xff;
    empty[DIAG_BYTES - 1] = crc >> 8;
    expect(decodeDiag(empty)).toEqual({ start: null, lastDrive: null, drive: null });
  });
});

/**
 * A drive the monitor restarted in (firmware fifth review, ChargeDiag.h kFlagPartial).
 * The firmware's test/chargediag_vectors.cpp pins this same frame as kPartialFrame.
 */
const DIAG_PARTIAL =
  '01040000000000000000000000000000000000000000000000000000'
  + '1f000000b0040000fffff43362344c0400000000142178009600ffffff7fff7fff7f000000000000'
  + '00000000000000000000000000000000000000000000000000000000000000000000000000000000'
  + '5f5d';

describe('GATT.DIAG: a drive the monitor restarted in is PARTIAL', () => {
  const f = decodeDiag(un(DIAG_PARTIAL));

  it('the mark is bit 5 of the drive flags, beside any finding', () => {
    expect(DriveFlag.PARTIAL).toBe(32);
    expect(f.start).toBeNull();
    expect(f.drive).toBeNull();
    expect(f.lastDrive!.flags).toBe(DriveFlag.VOLT_LOW | DriveFlag.PARTIAL);
  });

  it('it keeps its start, and its charge acceptance reads as not measured', () => {
    expect(f.lastDrive).toEqual({
      seq: 31, chargingS: 1200, notChargingS: 0, toGoodS: null, meanV: 13.3, maxV: 13.41, underS: 1100, highS: 0, overS: 0,
      boardTempC: 20, flags: 33, rippleMv: 120, rippleA: 15, rippleNotChargingMv: null, amps10: null, amps60: null, amps300: null,
      ah300: 0, sagS: 0, sagMinV: null,
    });
  });
});
