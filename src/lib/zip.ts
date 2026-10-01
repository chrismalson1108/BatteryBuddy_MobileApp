/**
 * A minimal ZIP writer — stored (uncompressed) entries only.
 *
 * ⚠️ WRITTEN BY HAND RATHER THAN ADDING A LIBRARY, AND THAT IS A HARD
 * CONSTRAINT HERE, NOT A PREFERENCE. package.json is an input to the Expo
 * fingerprint, so adding any dependency changes the runtime version and
 * strands every installed build on an OTA channel it can no longer reach —
 * the update publishes green and reaches nobody. An export feature is not
 * worth a native rebuild, so the format is implemented here.
 *
 * ⚠️ STORED, NOT DEFLATED. Deflate would need a compressor, which is the thing
 * we are avoiding. CSV compresses very well and these files can be tens of
 * megabytes uncompressed, so this is a real cost — but a 30 MB archive that
 * opens everywhere beats a 4 MB one that needs a rebuild to produce. Every
 * unzip tool reads stored entries; it is the original method in the spec.
 *
 * The CRC-32 the format requires is the same CRC-32 the firmware update path
 * already needed, so it comes from src/domain/crc32.ts rather than a second
 * implementation.
 */

import { crc32 } from '../domain/crc32';

export interface ZipEntry {
  /** Path inside the archive. Forward slashes; no leading slash. */
  name: string;
  data: Uint8Array;
}

const enc = new TextEncoder();

/**
 * DOS date/time, which is what the format stores.
 *
 * ⚠️ THE EPOCH IS 1980 AND THE SECONDS FIELD IS 2-SECOND GRANULAR. A date
 * before 1980 encodes as a negative year and some tools then refuse the whole
 * archive, so it is clamped rather than allowed to wrap.
 */
function dosDateTime(d: Date): { date: number; time: number } {
  const year = Math.max(1980, d.getFullYear());
  return {
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
  };
}

/** Fixed sizes of the three records, before the name. */
const LOCAL_HEADER = 30;
const CENTRAL_HEADER = 46;
const END_RECORD = 22;

/**
 * Build a ZIP archive. Returns the bytes.
 *
 * ⚠️ SIZED FIRST, THEN WRITTEN INTO ONE Uint8Array. This used to spread every
 * header into a number[], copy every entry with Array.from(e.data), and
 * .flat() the central directory - each byte becoming a JS number, so a 32 MB
 * archive cost about 480 MB of heap, and at 40 MB the host died with a fatal
 * out-of-memory abort that the export screen's try/catch never saw (W2-070;
 * measured on V8, likely the same on Hermes but unverified there). Now the
 * peak is the archive itself plus the encoded names.
 *
 * The output is BYTE-IDENTICAL to the old writer - same fields, same order,
 * same 0x0800 UTF-8 flag, same 0o100644 mode, same offsets - which
 * __tests__/zip.test.ts pins with a SHA-256 recorded from the old code.
 */
export function buildZip(entries: ZipEntry[], now: Date): Uint8Array {
  const { date, time } = dosDateTime(now);

  // Pass 1: encode each name once, CRC each entry once, and size the whole.
  const names = entries.map((e) => enc.encode(e.name));
  const crcs = entries.map((e) => crc32(e.data));
  let localTotal = 0;
  let centralTotal = 0;
  entries.forEach((e, k) => {
    localTotal += LOCAL_HEADER + names[k].length + e.data.length;
    centralTotal += CENTRAL_HEADER + names[k].length;
  });
  const out = new Uint8Array(localTotal + centralTotal + END_RECORD);
  const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
  const u16 = (at: number, v: number) => dv.setUint16(at, v & 0xffff, true);
  const u32 = (at: number, v: number) => dv.setUint32(at, v >>> 0, true);

  // Pass 2: local header + data per entry, recording where each began.
  const offsets: number[] = [];
  let p = 0;
  entries.forEach((e, k) => {
    const name = names[k], size = e.data.length;
    offsets.push(p);
    u32(p, 0x04034b50);         // local file header signature
    u16(p + 4, 10);             // version needed: 1.0, which is stored-only
    u16(p + 6, 0x0800);         // flag bit 11: the name is UTF-8
    u16(p + 8, 0);              // method 0 = stored
    u16(p + 10, time); u16(p + 12, date);
    u32(p + 14, crcs[k]); u32(p + 18, size); u32(p + 22, size);
    u16(p + 26, name.length); u16(p + 28, 0);
    out.set(name, p + LOCAL_HEADER);
    out.set(e.data, p + LOCAL_HEADER + name.length);
    p += LOCAL_HEADER + name.length + size;
  });

  // Pass 3: the central directory.
  const centralStart = p;
  entries.forEach((e, k) => {
    const name = names[k], size = e.data.length;
    u32(p, 0x02014b50);         // central directory header signature
    u16(p + 4, 0x031e);         // made by: 3.0, unix
    u16(p + 6, 10); u16(p + 8, 0x0800); u16(p + 10, 0);
    u16(p + 12, time); u16(p + 14, date);
    u32(p + 16, crcs[k]); u32(p + 20, size); u32(p + 24, size);
    u16(p + 28, name.length); u16(p + 30, 0); u16(p + 32, 0);
    u16(p + 34, 0);             // disk number start
    u16(p + 36, 0);             // internal attributes
    // ⚠️ EXTERNAL ATTRIBUTES CARRY THE UNIX MODE, AND ZERO MEANS NO
    // PERMISSIONS AT ALL. "Version made by" above says 3.x/unix, so unzip
    // takes the high 16 bits of this field as st_mode — leaving it 0
    // extracts every file as ---------- and the first thing the recipient
    // sees is "Permission denied" on their own export. `unzip -t` passes
    // regardless, because the data and CRCs are fine; only extracting and
    // then READING a file shows it.
    // 0o100644 = regular file, rw-r--r--.
    u32(p + 38, 0o100644 << 16);
    u32(p + 42, offsets[k]);
    out.set(name, p + CENTRAL_HEADER);
    p += CENTRAL_HEADER + name.length;
  });

  // End of central directory.
  u32(p, 0x06054b50);
  u16(p + 4, 0); u16(p + 6, 0);
  u16(p + 8, entries.length); u16(p + 10, entries.length);
  u32(p + 12, p - centralStart);
  u32(p + 16, centralStart);
  u16(p + 20, 0);
  return out;
}

/** Text helper, so callers do not each construct an encoder. */
export function textEntry(name: string, body: string): ZipEntry {
  return { name, data: enc.encode(body) };
}

/**
 * Base64, for handing the archive to expo-file-system.
 *
 * ⚠️ CHUNKED. String.fromCharCode(...bytes) on a multi-megabyte array blows
 * the argument limit and throws RangeError — which on an export is a crash at
 * the very end, after all the work.
 */
export function toBase64(bytes: Uint8Array): string {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  // btoa exists in the RN runtime (and in jest via jsdom/node).
  return typeof btoa === 'function'
    ? btoa(bin)
    : Buffer.from(bytes).toString('base64');
}
