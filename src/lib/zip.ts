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

function u16(v: number): number[] { return [v & 0xff, (v >>> 8) & 0xff]; }
function u32(v: number): number[] {
  return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
}

/** Build a ZIP archive. Returns the bytes. */
export function buildZip(entries: ZipEntry[], now: Date): Uint8Array {
  const { date, time } = dosDateTime(now);
  const locals: number[][] = [];
  const central: number[][] = [];
  let offset = 0;

  for (const e of entries) {
    const nameBytes = Array.from(enc.encode(e.name));
    const crc = crc32(e.data);
    const size = e.data.length;

    const local = [
      ...u32(0x04034b50),      // local file header signature
      ...u16(10),              // version needed: 1.0, which is stored-only
      ...u16(0x0800),          // flag bit 11: the name is UTF-8
      ...u16(0),               // method 0 = stored
      ...u16(time), ...u16(date),
      ...u32(crc), ...u32(size), ...u32(size),
      ...u16(nameBytes.length), ...u16(0),
      ...nameBytes,
    ];
    locals.push(local);
    locals.push(Array.from(e.data));

    central.push([
      ...u32(0x02014b50),      // central directory header signature
      ...u16(0x031e),          // made by: 3.0, unix
      ...u16(10), ...u16(0x0800), ...u16(0),
      ...u16(time), ...u16(date),
      ...u32(crc), ...u32(size), ...u32(size),
      ...u16(nameBytes.length), ...u16(0), ...u16(0),
      ...u16(0),               // disk number start
      ...u16(0),               // internal attributes
      // ⚠️ EXTERNAL ATTRIBUTES CARRY THE UNIX MODE, AND ZERO MEANS NO
      // PERMISSIONS AT ALL. "Version made by" above says 3.x/unix, so unzip
      // takes the high 16 bits of this field as st_mode — leaving it 0
      // extracts every file as ---------- and the first thing the recipient
      // sees is "Permission denied" on their own export. `unzip -t` passes
      // regardless, because the data and CRCs are fine; only extracting and
      // then READING a file shows it.
      // 0o100644 = regular file, rw-r--r--.
      ...u32(0o100644 << 16),
      ...u32(offset),
      ...nameBytes,
    ]);
    offset += local.length + size;
  }

  const centralFlat = central.flat();
  const end = [
    ...u32(0x06054b50),        // end of central directory
    ...u16(0), ...u16(0),
    ...u16(entries.length), ...u16(entries.length),
    ...u32(centralFlat.length),
    ...u32(offset),
    ...u16(0),
  ];

  const total = locals.reduce((n, a) => n + a.length, 0) + centralFlat.length + end.length;
  const out = new Uint8Array(total);
  let i = 0;
  for (const a of locals) { out.set(a, i); i += a.length; }
  out.set(centralFlat, i); i += centralFlat.length;
  out.set(end, i);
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
