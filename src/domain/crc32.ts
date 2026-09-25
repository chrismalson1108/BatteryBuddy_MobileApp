/**
 * CRC-32/IEEE, byte-identical to crc32Update() in the firmware's src/Ota.cpp.
 *
 * ⚠️ IT MUST MATCH THAT FUNCTION EXACTLY OR EVERY UPDATE FAILS VERIFICATION
 * AT THE LAST STEP — after the whole image has been sent. The device streams
 * the CRC as bytes arrive and compares at finish(); a different polynomial, a
 * different seed or a missing final inversion all produce a plausible 32-bit
 * number that never matches, and the symptom is "the transfer completes and
 * then fails", which reads as flaky BLE rather than as an arithmetic
 * disagreement. __tests__/otaTransfer.test.ts pins it against known vectors.
 *
 * Reflected, polynomial 0xEDB88320, init 0xFFFFFFFF, xorout 0xFFFFFFFF — the
 * conventional zlib CRC-32. The firmware writes it as `crc = ~crc` on entry
 * and `return ~crc`, which is the same thing done incrementally.
 */

const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/**
 * CRC-32 of a buffer. `seed` continues a previous result, exactly as the
 * firmware's crc32Update(prev, ...) does, so a large image can be hashed in
 * pieces without holding a second copy.
 */
export function crc32(data: Uint8Array, seed = 0): number {
  let c = ~seed >>> 0;
  for (let i = 0; i < data.length; i++) {
    c = TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  }
  return (~c) >>> 0;
}
