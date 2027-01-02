/**
 * Every field of a board frame that can say "I do not know", or that is one bit among others, read from bytes laid down
 * by hand.
 *
 * ⚠️ THE FRAMES ARE NOT BUILT WITH THE APP'S ENCODERS. contractVectors.test.ts pins the goldens the firmware's packers
 * emitted, and a golden shows one value per field. Mutation testing (2027-01-01) changed the decoders in ways no golden
 * notices: a start with no temperature read as 0 °C, a start with no clock read as 1970, "CRC proven" on a board that
 * said no. `board()` below is a second writer, from the firmware's lib/Ble/src/BleWire.h: its offsets, its little-endian
 * stores and its bitwise CRC loop.
 *
 * An expected byte, offset, sign or scale comes from that file, never from a run of the app. What the app does when a
 * frame breaks the layout (refuse an unknown version, stop a scan list, put a lone point at 0 ms) is the app's own rule,
 * and the test that holds it says so.
 */
import { TextDecoder } from 'util';
import {
  ContractError, decodeBulkFrame, decodeConfig, decodeCrankEvent, decodeDeviceInfo, decodeRawState, decodeStatus,
  decodeTelemetry, decodeWaveform, decodeWifiLink, decodeWifiScan, tempStuckFromFlags, utf8Decode,
} from '../src/device/codec';

type Field = [offset: number, type: 'u8' | 'i8' | 'u16' | 'i16' | 'u32' | 'i32', value: number];
const WIDTH = { u8: 1, i8: 1, u16: 2, i16: 2, u32: 4, i32: 4 } as const;

/** BleWire.h crc16_ccitt: poly 0x1021, init 0xFFFF, bit by bit. */
function crc(b: number[], n: number): number {
  let c = 0xffff;
  for (let i = 0; i < n; i++) {
    c ^= b[i] << 8;
    for (let k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
  }
  return c;
}

/** A sealed frame: zeros, then each field low byte first, then the CRC in the last two bytes (BleWire.h seal). */
function board(size: number, fields: Field[], text: [offset: number, bytes: number[]][] = []): Uint8Array {
  const b = new Array<number>(size).fill(0);
  for (const [o, type, v] of fields) for (let i = 0; i < WIDTH[type]; i++) b[o + i] = Math.floor(v / 2 ** (8 * i)) & 0xff;
  for (const [o, bytes] of text) bytes.forEach((x, i) => { b[o + i] = x; });
  const c = crc(b, size - 2);
  b[size - 2] = c & 0xff; b[size - 1] = c >> 8;
  return Uint8Array.from(b);
}

it('the second writer computes the firmware\'s CRC (BleWire.h: "123456789" -> 0x29B1)', () => {
  expect(crc([...'123456789'].map((c) => c.charCodeAt(0)), 9)).toBe(0x29b1);
});

describe('a start record (packCrank, 64 bytes)', () => {
  // kCflagTempValid is bit 2. Without it the packer writes 0 into bytes 34-35.
  const TEMP_VALID = 1 << 2;

  it('with no valid temperature has none: never 0 °C, which would rescale the resistance and so the health', () => {
    expect(decodeCrankEvent(board(64, [[34, 'i16', 0], [38, 'u16', 0]])).tempC).toBeNull();
    expect(decodeCrankEvent(board(64, [[34, 'i16', 2150], [38, 'u16', 0xffff & ~TEMP_VALID]])).tempC).toBeNull();
  });

  it('with a valid one reads it signed, in hundredths: 0 °C and -12.34 °C are temperatures', () => {
    expect(decodeCrankEvent(board(64, [[34, 'i16', 0], [38, 'u16', TEMP_VALID]])).tempC).toBe(0);
    expect(decodeCrankEvent(board(64, [[34, 'i16', -1234], [38, 'u16', TEMP_VALID]])).tempC).toBeCloseTo(-12.34, 10);
  });

  it('with epoch 0 (the board had no clock) has no time, never 1970', () => {
    expect(decodeCrankEvent(board(64, [[8, 'u32', 0]])).epochS).toBeNull();
    expect(decodeCrankEvent(board(64, [[8, 'u32', 1_798_800_000]])).epochS).toBe(1_798_800_000);
  });
});

describe('Config (packConfig, 40 bytes)', () => {
  it('installedAt 0 is "uncommissioned": no date, never 1970, which would be a battery 57 years old', () => {
    expect(decodeConfig(board(40, [[8, 'u32', 0]])).installedAt).toBeNull();
    expect(decodeConfig(board(40, [[8, 'u32', 1_750_000_000]])).installedAt).toBe(1_750_000_000);
  });

  // Byte 30: bit 7 says the byte means something, bit 0 CRC proven, bit 1 CRC enforced.
  it.each([
    [0x80, false, false], [0x81, true, false], [0x82, false, true], [0x83, true, true],
  ])('byte 30 = %i, proven %s, enforced %s: each CRC claim is its own bit, so a board that says no is not read as yes', (b30, proven, enforced) => {
    const c = decodeConfig(board(40, [[30, 'u8', b30]]));
    expect([c.adcFlagsPresent, c.crcProven, c.crcEnforced]).toEqual([true, proven, enforced]);
  });
});

describe('Telemetry (packTelemetry, 28 bytes)', () => {
  const at = (version: number) => board(28, [[0, 'u8', version], [6, 'i32', 12_600_000]]);

  it('reads contract versions 1 and 2; the app refuses 0 and 3 rather than guess a layout', () => {
    expect(decodeTelemetry(at(1)).volts).toBeCloseTo(12.6, 10);
    expect(decodeTelemetry(at(2)).volts).toBeCloseTo(12.6, 10);
    for (const v of [0, 3]) expect(() => decodeTelemetry(at(v))).toThrow(new RegExp(`contract v${v} from device`));
  });
});

// Not on the firmware's main, whose packStatus sends zeros here: firmware PR #59, commit baea6eb.
describe('Status bytes 4-23 (packStatus)', () => {
  it('the row counts are 16-bit, low byte first', () => {
    // SF_EXT_PRESENT | SF_PRESYNC, holding clear. 258 is 0x0102: read the wrong way round it is 513.
    const s = decodeStatus(board(40, [[4, 'u8', 0x84], [16, 'u16', 258], [18, 'u16', 772]]));
    expect([s.preSyncRestamped, s.preSyncDropped, s.preSyncHolding]).toEqual([258, 772, false]);
  });
});

describe('the crash report in DeviceInfo byte 17 (CrashReport.h kFlag*)', () => {
  const NAMES = ['coreSummaryOk', 'crumbsValid', 'starvedLoop', 'starvedSampler', 'starvedIdle0', 'coredumpStale', 'wasConnected'] as const;

  it.each(NAMES.map((n, i) => [n, 2 << i] as const))('%s is its own bit: set alone, the other six are false', (name, bit) => {
    const r = decodeDeviceInfo(board(32, [[17, 'u8', 0x01 | bit]])).lastReset!;
    expect(Object.fromEntries(NAMES.map((n) => [n, r[n]]))).toEqual(Object.fromEntries(NAMES.map((n) => [n, n === name])));
  });
});

describe('RawState byte 2 bit 4, TEMP_STUCK (Live.h kRawTempStuck)', () => {
  it('a frozen temperature sensor is said, a working one is not accused, and a board from before 0.28 says nothing', () => {
    // 0x01 kRawEstimatorsRan, so the byte is not 0: 0 is what firmware before 0.28 sends.
    expect(decodeRawState(board(124, [[2, 'u8', 0x11]])).tempStuck).toBe(true);
    expect(decodeRawState(board(124, [[2, 'u8', 0xef]])).tempStuck).toBe(false);
    expect(decodeRawState(board(124, [[2, 'u8', 0x00]])).tempStuck).toBeNull();
    expect([tempStuckFromFlags(null), tempStuckFromFlags(undefined)]).toEqual([null, null]);
  });
});

describe('a waveform with no time axis of its own (u16 millivolts, i16 tenths of an amp)', () => {
  it('the app spreads the points over the duration, first at 0 ms and last at the end, and puts a lone point at 0 ms', () => {
    const point = [0x38, 0x31, 0x0a, 0x00];   // 0x3138 = 12600 mV, 0x000a = 1.0 A
    expect(decodeWaveform(Uint8Array.from(point), 900)).toEqual([{ tMs: 0, volts: 12.6, amps: 1 }]);
    expect(decodeWaveform(Uint8Array.from([...point, ...point]), 900).map((p) => p.tMs)).toEqual([0, 900]);
    expect(decodeWaveform(Uint8Array.from([...point, ...point, ...point]), 900).map((p) => p.tMs)).toEqual([0, 450, 900]);
  });
});

describe('a bulk frame shorter than it says (BleWire.h: [type][xferId][chunk][total][len][payload][crc])', () => {
  it('is refused as a contract error, whatever is missing', () => {
    const whole = board(8 + 4 + 2, [[0, 'u8', 2], [1, 'u16', 7], [3, 'u16', 3], [5, 'u16', 12], [7, 'u8', 4]], [[8, [1, 2, 3, 4]]]);
    expect(decodeBulkFrame(whole)).toEqual({ type: 2, xferId: 7, chunkIndex: 3, totalChunks: 12, payload: Uint8Array.from([1, 2, 3, 4]) });
    for (let n = 0; n < whole.length; n++) expect(() => decodeBulkFrame(whole.slice(0, n))).toThrow(ContractError);
  });
});

describe('WifiLink (packWifiLink, 84 bytes)', () => {
  const FLAGS = ['ssidSet', 'tokenSet', 'testPending', 'scanReady', 'associated', 'uplinkBuild'] as const;

  it.each(FLAGS.map((n, i) => [n, 1 << i] as const))('%s is its own bit: set alone, the other five are false', (name, bit) => {
    const l = decodeWifiLink(board(84, [[0, 'u8', 1], [4, 'u8', bit]]));
    expect(Object.fromEntries(FLAGS.map((n) => [n, l[n]]))).toEqual(Object.fromEntries(FLAGS.map((n) => [n, n === name])));
  });

  it('a signal strength stands by itself: shown when no request has been answered, and none when the byte is 0', () => {
    // Byte 5 is the signal, 0 = not reported; bytes 6-7 are the HTTP status of the last attempt, 0 = no answer came, or no attempt yet.
    expect(decodeWifiLink(board(84, [[0, 'u8', 1], [5, 'i8', -61]]))).toMatchObject({ rssi: -61, lastHttp: null });
    expect(decodeWifiLink(board(84, [[0, 'u8', 1], [6, 'u16', 200]]))).toMatchObject({ rssi: null, lastHttp: 200 });
  });

  it('every number is at its offset and its full width, low byte first', () => {
    // Each 32-bit value is above 65535, so reading it as 16 bits is a different number.
    const l = decodeWifiLink(board(84, [
      [0, 'u8', 1], [1, 'u8', 1], [2, 'u8', 4], [3, 'u8', 7], [5, 'i8', -61], [6, 'u16', 503], [8, 'u32', 66_051], [12, 'u32', 67_438_087],
      [16, 'u32', 197_121], [20, 'u32', 328_965], [24, 'u16', 260], [26, 'u16', 905], [28, 'u32', 0x0201a8c0], [32, 'u32', 3_145_728],
      [36, 'u32', 91_234], [40, 'u32', 78_123], [44, 'u16', 1_234], [46, 'u8', 4], [47, 'u8', 2],
    ], [[48, [0x48, 0x69]]]));
    expect(l).toMatchObject({
      version: 1, variant: 1, state: 4, result: 7, rssi: -61, lastHttp: 503, lastAttemptAgeS: 66_051, lastSuccessAgeS: 67_438_087,
      okCount: 197_121, failCount: 328_965, consecutiveFails: 260, nextAttemptInS: 905, ip: '192.168.1.2', appSlotBytes: 3_145_728,
      heapBefore: 91_234, heapMin: 78_123, lastDurationDs: 1_234, hold: 4, ssid: 'Hi',
    });
  });
});

// Where the entries are is packWifiScan's; when to stop reading a list that does not add up is the app's rule.
describe('WifiScan (packWifiScan, 184 bytes): no network is invented from padding', () => {
  const entry = (rssi: number, auth: number, name: string, len = name.length) => [rssi & 0xff, auth, len, ...[...name].map((c) => c.charCodeAt(0))];
  const scan = (count: number, entries: number[][]) => decodeWifiScan(board(184, [[0, 'u8', 1], [1, 'u8', 2], [2, 'u8', count], [3, 'u8', 9]], [[4, entries.flat()]])).networks;
  const A = entry(-40, 3, 'garage'); const B = entry(-70, 0, 'guest');

  it('stops at the count, though more bytes follow', () => {
    expect(scan(1, [A, B])).toEqual([{ rssi: -40, auth: 3, ssid: 'garage' }]);
    expect(scan(0, [A, B])).toEqual([]);
  });

  it('stops at padding, though the count promises more', () => {
    expect(scan(5, [A, B])).toEqual([{ rssi: -40, auth: 3, ssid: 'garage' }, { rssi: -70, auth: 0, ssid: 'guest' }]);
  });

  it('stops at a name longer than 32 bytes, which no network has', () => {
    expect(scan(2, [A, entry(-50, 3, 'x'.repeat(33))])).toHaveLength(1);
    expect(scan(2, [A, entry(-50, 3, 'x'.repeat(32))])).toHaveLength(2);
  });

  it('reads an entry that ends exactly at the CRC (byte 182), and none that runs into it', () => {
    // 178 bytes of room, 4-181. Four entries of 3 + 32 leave 38, which 3 + 20 and 3 + 12 fill to the last byte.
    const full = (name: string) => entry(-50, 3, name);
    const four = ['a', 'b', 'c', 'd'].map((c) => full(c.repeat(32)));         // bytes 4-143
    const fits = [full('e'.repeat(20)), full('f'.repeat(12))];                // 144-166, 167-181
    // The count says 7: the seventh would start at the CRC, and reading its length would run off the frame.
    expect(scan(7, [...four, ...fits])).toHaveLength(6);
    expect(scan(6, [...four, fits[0], entry(-50, 3, 'f'.repeat(12), 13)])).toHaveLength(5);
  });
});

describe('a network name is UTF-8 (the Unicode standard, table 3-7)', () => {
  // Node's own decoder is the judge. The app cannot use it on a phone (see utf8Decode), and it is not the app's code.
  const judge = (b: number[]) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Uint8Array.from(b));
  const wellFormed = (b: number[]) => { try { judge(b); return true; } catch { return false; } };

  it('both ends of every row of the table decode as the standard says', () => {
    for (const b of [
      [0x00], [0x7f], [0xc2, 0x80], [0xdf, 0xbf], [0xe0, 0xa0, 0x80], [0xe0, 0xbf, 0xbf], [0xe1, 0x80, 0x80], [0xec, 0xbf, 0xbf],
      [0xed, 0x80, 0x80], [0xed, 0x9f, 0xbf], [0xee, 0x80, 0x80], [0xef, 0xbf, 0xbf], [0xf0, 0x90, 0x80, 0x80], [0xf0, 0xbf, 0xbf, 0xbf],
      [0xf1, 0x80, 0x80, 0x80], [0xf3, 0xbf, 0xbf, 0xbf], [0xf4, 0x80, 0x80, 0x80], [0xf4, 0x8f, 0xbf, 0xbf],
    ]) expect([b, utf8Decode(Uint8Array.from(b))]).toEqual([b, judge(b)]);
  });

  it('a sequence the standard forbids gives U+FFFD and no other character', () => {
    for (const b of [
      [0x80], [0xbf], [0xc0, 0x80], [0xc1, 0xbf], [0xe0, 0x9f, 0xbf], [0xed, 0xa0, 0x80], [0xed, 0xbf, 0xbf], [0xf0, 0x8f, 0xbf, 0xbf],
      [0xf4, 0x90, 0x80, 0x80], [0xf5, 0x80, 0x80, 0x80], [0xff], [0xc2], [0xe2, 0x82], [0xf0, 0x9f, 0x94],
      // Not first bytes at all, though their low three bits with this tail would spell U+10000.
      [0x80, 0x90, 0x80, 0x80], [0xf8, 0x90, 0x80, 0x80],
    ]) {
      expect([b, wellFormed(b)]).toEqual([b, false]);
      expect([b, [...new Set(utf8Decode(Uint8Array.from(b)))]]).toEqual([b, ['\ufffd']]);
    }
  });

  it('a broken sequence does not swallow the letter after it', () => {
    // How many U+FFFD stand for the broken part is left open: the standard allows one, or one for each byte.
    expect(utf8Decode(Uint8Array.from([0xe2, 0x82, 0x41]))).toMatch(/^\ufffd+A$/);
    expect(utf8Decode(Uint8Array.from([0xc3, 0x41]))).toMatch(/^\ufffd+A$/);
  });
});
