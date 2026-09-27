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
