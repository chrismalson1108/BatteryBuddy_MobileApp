/**
 * RawEstimatorState grew 104 -> 124 bytes in firmware 0.21.0, and the
 * direction compatibility runs in decides the order of a release.
 */
import { decodeRawState } from '../src/device/codec';
import { crc16 } from '../src/device/codec';

/** Build a frame of `size` bytes, sealed the way the firmware seals it. */
function frame(size: number): Uint8Array {
  const f = new Uint8Array(size);
  const dv = new DataView(f.buffer);
  dv.setUint8(0, 1);                       // version
  dv.setUint8(1, 1);                       // anchored
  dv.setFloat32(4, 3765.0, true);          // tripChgAs
  dv.setFloat32(8, -141.0, true);          // tripDsgAs
  dv.setFloat32(44, 12.212, true);         // lastOcvVolts
  dv.setUint32(64, 15, true);              // reboots
  if (size >= 104) { dv.setUint8(92, 1); dv.setUint32(96, 3900, true); }
  if (size >= 124) {
    dv.setFloat32(104, -180.0, true);      // parkAs
    dv.setUint32(108, 7200, true);         // parkSeconds
    dv.setFloat32(112, -180.0, true);      // parkRestAs
    dv.setUint32(116, 7200, true);         // parkRestSeconds
    dv.setUint8(120, 1);                   // parkOpen
  }
  dv.setUint16(size - 2, crc16(f, 0, size - 2), true);
  return f;
}

describe('a newer app reading an older board', () => {
  it('still decodes a 104-byte frame, and says the park is unknown', () => {
    const r = decodeRawState(frame(104));
    expect(r.reboots).toBe(15);
    expect(r.restedS).toBe(3900);
    // ⚠️ NULL, NOT ZERO. "This board cannot tell me what it drew while parked"
    // and "it drew nothing" are opposite answers, and the second is the
    // reassuring one.
    expect(r.parkAs).toBeNull();
    expect(r.parkRestSeconds).toBeNull();
    expect(r.parkOpen).toBeNull();
  });

  it('decodes the new 124-byte frame in full', () => {
    const r = decodeRawState(frame(124));
    expect(r.reboots).toBe(15);
    expect(r.parkAs).toBeCloseTo(-180.0, 3);
    expect(r.parkRestSeconds).toBe(7200);
    expect(r.parkOpen).toBe(true);
  });
});

describe('AN OLDER APP CANNOT READ A NEWER BOARD - the release order', () => {
  it('the checksum moves with the frame, so the old offset is padding', () => {
    // ⚠️ THIS IS WHY THE OTA SHIPS BEFORE THE FIRMWARE IS FLASHED. The CRC is
    // sealed at SIZE-2. A build expecting 104 reads it at offset 102, which on
    // a 124-byte frame is padding between restedS and parkAs - so it compares
    // a real checksum against zero and throws. Flashing first does not crash
    // the app (readRawState is wrapped) but silently stops the estimator
    // series, the OCV provenance and the park accumulators from being
    // recorded, which looks exactly like a board with nothing to say.
    const f = frame(124);
    const dv = new DataView(f.buffer);
    expect(dv.getUint16(102, true)).toBe(0);              // padding, not a CRC
    expect(crc16(f, 0, 102)).not.toBe(0);                 // so they disagree
  });

  it('a frame shorter than the smallest known length is refused', () => {
    expect(() => decodeRawState(new Uint8Array(40))).toThrow();
  });
});

/**
 * Firmware 0.28 fills four holes in the 124-byte frame WITHOUT moving anything:
 * byte 2 flags, byte 3 car state, bytes 73-74 the capacity in use, bytes
 * 100-103 the minimum free heap. Every 0.22-0.27 board sends 0 in all of them,
 * and 0 must decode as "not reported", never as a measured zero.
 */
function frame028(over: { flags?: number; carState?: number; capacityAh?: number; minFreeHeap?: number } = {}) {
  const f = frame(124);
  const dv = new DataView(f.buffer);
  dv.setUint8(2, over.flags ?? 0);
  dv.setUint8(3, over.carState ?? 0);
  dv.setUint16(73, over.capacityAh ?? 0, true);
  dv.setUint32(100, over.minFreeHeap ?? 0, true);
  dv.setUint16(122, crc16(f, 0, 122), true);
  return f;
}

describe('the spare bytes firmware 0.28 fills (X-03, X-04, X-05, X-09, FW-03)', () => {
  it("a 0.25-shaped frame (byte 2 == 0) decodes every new field as null - Chris's board", () => {
    const r = decodeRawState(frame028());
    expect(r.flags).toBe(0);
    // ⚠️ null, NOT false. Lead amendment B02: byte 2 == 0 is "this firmware
    // does not say", because 0.22-0.27 always send 0 there; 0.28 initialises
    // the flags with PARK_REST_IS_NET so its byte 2 is never 0.
    expect(r.estimatorsRan).toBeNull();
    expect(r.parkRestIsNet).toBeNull();
    expect(r.carState).toBeNull();
    expect(r.capacityAh).toBeNull();
    expect(r.minFreeHeap).toBeNull();
    // and the fields that were already there still read
    expect(r.reboots).toBe(15);
    expect(r.parkRestSeconds).toBe(7200);
  });

  it('byte 2 is decoded version-free: bit0 ESTIMATORS_RAN, bit1 PARK_REST_IS_NET', () => {
    const both = decodeRawState(frame028({ flags: 0x03 }));
    expect(both.flags).toBe(3);
    expect(both.estimatorsRan).toBe(true);
    expect(both.parkRestIsNet).toBe(true);
    // 0.28 at boot, before the first estimator pass with finite volts.
    const virgin = decodeRawState(frame028({ flags: 0x02 }));
    expect(virgin.estimatorsRan).toBe(false);
    expect(virgin.parkRestIsNet).toBe(true);
  });

  it('byte 3 is car::State; 0 (Unknown) is null and every other value is passed through', () => {
    expect(decodeRawState(frame028({ carState: 0 })).carState).toBeNull();
    expect(decodeRawState(frame028({ carState: 6 })).carState).toBe(6);  // RunningNotCharging
    expect(decodeRawState(frame028({ carState: 1 })).carState).toBe(1);  // Resting
  });

  it('bytes 73-74 are the Ah the coulomb counter is scaled to; 0 = not reported', () => {
    expect(decodeRawState(frame028({ capacityAh: 50 })).capacityAh).toBe(50);
    expect(decodeRawState(frame028({ capacityAh: 0 })).capacityAh).toBeNull();
  });

  it('bytes 100-103 are esp_get_minimum_free_heap_size(); 0 = not reported', () => {
    expect(decodeRawState(frame028({ minFreeHeap: 123456 })).minFreeHeap).toBe(123456);
    expect(decodeRawState(frame028({ minFreeHeap: 0 })).minFreeHeap).toBeNull();
  });

  it('the new fields are null on every legacy length, and nothing else moved', () => {
    for (const len of [80, 96, 104]) {
      const r = decodeRawState(frame(len));
      expect(r.capacityAh).toBeNull();
      expect(r.minFreeHeap).toBeNull();
      expect(r.estimatorsRan).toBeNull();
      expect(r.carState).toBeNull();
      expect(r.reboots).toBe(15);
    }
  });
});
