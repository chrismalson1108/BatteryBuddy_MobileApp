/**
 * Firmware 0.49.0 (automatic zero): four Config bits that were spare and 0
 * until then - byte 28 bits 6-7 (CalFlag.ZERO_AUTO, ITC_AUTO) and byte 30 bits
 * 3-4 (AdcFlag.AUTO_ZERO_ON, REST_LOAD). The frame keeps its 40 bytes.
 *
 * Both frames below were emitted by the firmware's own wire::packConfig
 * (lib/Ble/src/BleWire.h) from one set of inputs, with the four bits clear and
 * then set. Guide: the firmware repo's docs/AUTO_ZERO.md section 5.
 */
import { AdcFlag, CalFlag } from '../src/device/contract';
import { decodeConfig } from '../src/device/codec';

const un = (h: string) => new Uint8Array((h.match(/../g) ?? []).map((x) => parseInt(x, 16)));

const BEFORE = '0200710232005a00803bb16a640000000000000000000000804d2b6b070c870000001af5030360b8';
const AFTER  = '0200710232005a00803bb16a640000000000000000000000804d2b6bc70c9f0000001af50303200d';

describe('Config carries the automatic zero (firmware 0.49.0)', () => {
  it('the bits are where the firmware puts them', () => {
    expect(CalFlag.ZERO_AUTO).toBe(0x40);
    expect(CalFlag.ITC_AUTO).toBe(0x80);
    expect(AdcFlag.AUTO_ZERO_ON).toBe(0x08);
    expect(AdcFlag.REST_LOAD).toBe(0x10);
  });

  it('only bytes 28 and 30 and the checksum differ between the two frames', () => {
    const a = un(BEFORE), b = un(AFTER);
    const differ = Array.from(a, (x, i) => (x !== b[i] ? i : -1)).filter((i) => i >= 0);
    expect(differ).toEqual([28, 30, 38, 39]);
    expect(b[28] & ~a[28]).toBe(CalFlag.ZERO_AUTO | CalFlag.ITC_AUTO);
    expect(b[30] & ~a[30]).toBe(AdcFlag.AUTO_ZERO_ON | AdcFlag.REST_LOAD);
  });

  it('a 0.34-0.48 monitor reports all four as false', () => {
    const c = decodeConfig(un(BEFORE));
    expect(c).toMatchObject({ zeroAuto: false, itcAuto: false, autoZeroOn: false, restLoad: false });
  });

  it('a 0.49.0 monitor that zeroed itself at rest reports them', () => {
    const c = decodeConfig(un(AFTER));
    expect(c).toMatchObject({ zeroAuto: true, itcAuto: true, autoZeroOn: true, restLoad: true, zeroed: true, zeroForced: false });
    // The zero and the tempco it fitted, as the board in the firmware's simulation had them.
    expect(c.zeroCounts).toBe(-2790);
    expect(c.zeroTempC).toBe(12);
    expect(c.itcCountsPerC).toBeCloseTo(77.1, 5);
  });

  it('a monitor that does not report provenance (before 0.34) reads null, never false', () => {
    // Byte 30 without ITC_REPORTED (bit 2) or FIELDS_PRESENT (bit 7): re-seal the frame with it cleared.
    const b = un(AFTER);
    b[30] = 0;
    let crc = 0xffff;
    for (let i = 0; i < 38; i++) {
      crc ^= b[i] << 8;
      for (let k = 0; k < 8; k++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
    b[38] = crc & 0xff;
    b[39] = crc >> 8;
    const c = decodeConfig(b);
    expect(c.zeroAuto).toBeNull();
    expect(c.itcAuto).toBeNull();
    expect(c.autoZeroOn).toBeNull();
    expect(c.restLoad).toBeNull();
  });
});
