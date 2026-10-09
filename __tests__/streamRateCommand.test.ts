/**
 * Luke-feedback audit #2: SetStreamRate is defined on both sides and handled
 * by the board (Ble.cpp CMD_SET_STREAM_RATE: `if (arglen >= 2) memcpy(&ms,
 * arg, 2)`), but the app's encoder had been deleted, so the push rate could
 * never be changed from the phone.
 */
import { Command } from '../src/device/contract';
import { argStreamRate, crc16, encodeCommand, MIN_STREAM_RATE_MS } from '../src/device/codec';

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

test('500 ms is opcode 0x09, length 2, u16 little-endian, then the frame CRC', () => {
  const f = encodeCommand(Command.SetStreamRate, argStreamRate(500));
  expect(hex(f.subarray(0, 4))).toBe('0902f401');
  const crc = crc16(f, 0, 4);
  expect(f[4] | (f[5] << 8)).toBe(crc);
  expect(f.length).toBe(6);
});

test('0 (stop streaming) and the u16 ceiling are allowed', () => {
  expect(hex(argStreamRate(0))).toBe('0000');
  expect(hex(argStreamRate(65535))).toBe('ffff');
  expect(hex(argStreamRate(MIN_STREAM_RATE_MS))).toBe('6400');
});

test.each([1, 50, MIN_STREAM_RATE_MS - 1, 65536, -1, 250.5, NaN])(
  '%p ms is refused rather than sent - the board clamps nothing', (ms) => {
    expect(() => argStreamRate(ms)).toThrow(RangeError);
  });
