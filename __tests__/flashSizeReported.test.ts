import { decodeDeviceInfo, encodeDeviceInfo } from '../src/device/codec';
import type { DeviceInfo } from '../src/device/contract';

/**
 * ⚠️ THE ANSWER TO "CAN THIS BOARD EVER RUN WiFi" WAS UNREACHABLE WITHOUT A
 * USB CABLE. Measured against the 1.5 MB app slot of the 4 MB dual-OTA
 * layout: the image today is 1.322 MB (84%), with WiFi 1.719 MB (109%), with
 * WiFi + TLS + HTTPClient 1.888 MB (120%). So the module's flash size is the
 * gate on a whole feature - and U3 is a SOCKETED ESP32-DevKitC on 19-pin
 * headers, so it can change without touching the PCB, which is exactly why
 * it must be reported rather than assumed.
 *
 * It rides in byte 5 of DeviceInfo, which was spare. That is load-bearing:
 * every field after it keeps its offset, so a device on older firmware still
 * decodes correctly and simply reports 0.
 */
const base: DeviceInfo = {
  contractVersion: 1,
  hardware: 'V1',
  firmware: '0.19.0',
  deviceId: 'aabbcc010203',
  sampleRateHz: 4000,
  crankCapacity: 200,
  flashMb: 0,
};

describe('flash size survives the wire', () => {
  it.each([4, 8, 16])('round-trips %i MB', (mb) => {
    const out = decodeDeviceInfo(encodeDeviceInfo({ ...base, flashMb: mb }));
    expect(out.flashMb).toBe(mb);
  });

  it('lands in byte 5 and moves nothing else', () => {
    const withFlash = encodeDeviceInfo({ ...base, flashMb: 16 });
    const without = encodeDeviceInfo(base);
    const differing = [...withFlash].flatMap((b, i) =>
      b === without[i] ? [] : [i],
    );
    // Byte 5 plus the two CRC bytes at the end, and nothing in between.
    expect(differing).toEqual([5, withFlash.length - 2, withFlash.length - 1]);
  });

  it('0 means "this firmware does not say", not "no flash"', () => {
    // Older firmware left byte 5 as zero. A UI that reads that as 0 MB would
    // tell Chris the module is too small for WiFi when it may be a 16 MB part.
    expect(decodeDeviceInfo(encodeDeviceInfo(base)).flashMb).toBe(0);
  });
});
