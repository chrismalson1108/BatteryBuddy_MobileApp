import { decodeRawState, crc16 } from '../src/device/codec';

/**
 * ⚠️ THE PACKET ONLY EVER GROWS, AND EVERY OLD LENGTH MUST STILL DECODE. 80
 * bytes before firmware 0.11.0, 96 before 0.17.0, 104 since. A board on old
 * firmware is not broken - it has less to say - and moving an existing offset
 * would make every older app silently misread every field after the shift.
 */
const frame = (len: number) => {
  const b = new Uint8Array(len);
  const dv = new DataView(b.buffer);
  dv.setUint8(0, 1);          // version
  dv.setUint8(1, 1);          // anchored
  dv.setFloat32(4, 1000, true);   // tripChgAs
  dv.setFloat32(8, -250, true);   // tripDsgAs
  dv.setUint32(64, 7, true);      // reboots
  if (len >= 104) {
    dv.setUint8(92, 1);           // resting
    dv.setUint32(96, 2400, true); // restedS = 40 min
  }
  // The frame carries a CRC16 in its last two bytes and the decoder checks it,
  // so a hand-built test frame has to be valid or it never reaches the fields
  // under test.
  dv.setUint16(len - 2, crc16(b, 0, len - 2), true);
  return b;
};

describe('RawEstimatorState rest clock', () => {
  it('reads the board rest clock at 104 bytes', () => {
    const r = decodeRawState(frame(104));
    expect(r.resting).toBe(true);
    expect(r.restedS).toBe(2400);
  });

  // null, NOT 0 — "this board cannot tell me" and "resting for zero seconds"
  // are different answers and the screen says different things about them.
  it('is null, not zero, on firmware that does not publish it', () => {
    for (const len of [80, 96]) {
      const r = decodeRawState(frame(len));
      expect(r.resting).toBeNull();
      expect(r.restedS).toBeNull();
    }
  });

  it('still decodes the older fields at every length', () => {
    for (const len of [80, 96, 104]) {
      const r = decodeRawState(frame(len));
      expect(r.anchored).toBe(true);
      expect(r.tripChgAs).toBe(1000);
      expect(r.tripDsgAs).toBe(-250);
      expect(r.reboots).toBe(7);
    }
  });
});
