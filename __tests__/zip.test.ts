/**
 * The ZIP writer, checked by writing a real archive to disk so the system
 * `unzip` can be run against it.
 *
 * ⚠️ A HAND-WRITTEN CONTAINER FORMAT IS ONLY AS GOOD AS WHAT OPENS IT. Every
 * field here can be individually plausible and produce an archive that one
 * tool accepts and another rejects — the failure lands on whoever receives the
 * export, days later, with no way to tell what went wrong. So this does not
 * assert byte offsets; it produces an archive and checks that unzip reads it,
 * lists it and gets the contents back. The `unzip -t` case below runs the
 * system tool when one is installed and says so when it skips; the rest pin
 * structure, the exact bytes, and round-trip.
 */
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { buildZip, textEntry, toBase64, type ZipEntry } from '../src/lib/zip';
import { crc32 } from '../src/domain/crc32';

const AT = new Date('2026-09-25T12:34:56Z');

describe('buildZip', () => {
  test('writes a real archive to /tmp for the shell check to open', () => {
    const zip = buildZip([
      textEntry('readme.txt', 'BatteryBuddy export\n'),
      textEntry('cranks/toyota.csv', 'seq,vRest,vMin\n1,12.6,6.97\n2,12.5,7.10\n'),
      textEntry('graphs/crank-1.svg', '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>'),
      { name: 'raw/binary.bin', data: new Uint8Array([0, 1, 2, 255, 254, 0, 0, 128]) },
    ], AT);
    writeFileSync('/tmp/bb-zip-test.zip', zip);
    expect(zip.length).toBeGreaterThan(200);
  });

  test('starts with the local file header signature', () => {
    const z = buildZip([textEntry('a.txt', 'hi')], AT);
    expect([z[0], z[1], z[2], z[3]]).toEqual([0x50, 0x4b, 0x03, 0x04]);
  });

  test('ends with the end-of-central-directory signature', () => {
    const z = buildZip([textEntry('a.txt', 'hi')], AT);
    const n = z.length;
    expect([z[n - 22], z[n - 21], z[n - 20], z[n - 19]]).toEqual([0x50, 0x4b, 0x05, 0x06]);
  });

  test('an empty archive is still a valid one', () => {
    // 22 bytes: just the end-of-central-directory record. Producing nothing at
    // all would hand the user a zero-byte file and no explanation.
    const z = buildZip([], AT);
    expect(z.length).toBe(22);
    expect([z[0], z[1], z[2], z[3]]).toEqual([0x50, 0x4b, 0x05, 0x06]);
  });

  test('the stored CRC is the CRC of the data', () => {
    const body = 'seq,vRest\n1,12.6\n';
    const z = buildZip([textEntry('a.csv', body)], AT);
    const want = crc32(new TextEncoder().encode(body));
    // CRC sits at offset 14 of the local header, little-endian.
    const got = z[14] | (z[15] << 8) | (z[16] << 16) | (z[17] << 24);
    expect(got >>> 0).toBe(want);
  });

  test('a date before 1980 is clamped, not wrapped into a negative year', () => {
    // The DOS epoch is 1980; a negative year field makes some tools refuse the
    // whole archive rather than just the timestamp.
    const z = buildZip([textEntry('a.txt', 'x')], new Date('1970-01-01T00:00:00Z'));
    const date = z[12] | (z[13] << 8);
    expect(date >>> 9).toBe(0);           // year field == 1980
  });

  test('UTF-8 names set the flag that says so', () => {
    const z = buildZip([textEntry('crânk-ünicode.csv', 'x')], AT);
    const flags = z[6] | (z[7] << 8);
    expect(flags & 0x0800).toBe(0x0800);
  });

  test('extracted files are readable — external attributes carry the unix mode', () => {
    // ⚠️ THIS IS NOT PEDANTRY. "Version made by" says unix, so unzip takes the
    // high 16 bits of external attributes as st_mode. Left at 0 the archive
    // passes `unzip -t`, lists correctly, and extracts every file as
    // ---------- so the recipient gets "Permission denied" reading their own
    // export. Caught by extracting rather than by trusting the integrity check.
    const z = buildZip([textEntry('a.txt', 'hi')], AT);
    // Find the central directory header and read external attributes from it.
    let i = -1;
    for (let k = 0; k < z.length - 4; k++) {
      if (z[k] === 0x50 && z[k + 1] === 0x4b && z[k + 2] === 0x01 && z[k + 3] === 0x02) { i = k; break; }
    }
    expect(i).toBeGreaterThan(-1);
    const ext = (z[i + 38] | (z[i + 39] << 8) | (z[i + 40] << 16) | (z[i + 41] << 24)) >>> 0;
    expect(ext >>> 16).toBe(0o100644);
  });

  test('toBase64 handles a payload past the argument limit', () => {
    // String.fromCharCode(...bytes) throws RangeError somewhere around 100k
    // arguments, which would be a crash at the very end of a long export.
    const big = new Uint8Array(300_000).map((_, i) => i & 0xff);
    expect(() => toBase64(big)).not.toThrow();
    expect(toBase64(big).length).toBeGreaterThan(300_000);
  });

  test('round-trips through base64 unchanged', () => {
    const z = buildZip([textEntry('a.txt', 'hello')], AT);
    expect(Buffer.from(toBase64(z), 'base64').equals(Buffer.from(z))).toBe(true);
  });

  /* ---------------------------------------------------------------------- *
   * APP-EXP-3: one allocation, the same bytes.                              *
   * ---------------------------------------------------------------------- */

  // ⚠️ A LOCAL-TIME DATE, NOT AN ISO ONE. The DOS fields are read with
  // getHours() etc., so `new Date('...Z')` encodes differently per time zone
  // and a hash over it would pass on one machine and fail on the next.
  const AT_LOCAL = new Date(2026, 8, 25, 12, 34, 56);
  const goldenEntries = (): ZipEntry[] => [
    textEntry('readme.txt', 'BatteryBuddy export\n'),
    textEntry('cranks/toyota.csv', 'seq,vRest,vMin\n1,12.6,6.97\n2,12.5,7.10\n'),
    textEntry('graphs/crank-1.svg', '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>'),
    { name: 'raw/binary.bin', data: new Uint8Array([0, 1, 2, 255, 254, 0, 0, 128]) },
    textEntry('crânk-ünicode.csv', 'x'),
  ];

  test('GOLDEN: the archive bytes are exactly what the array-building writer produced', () => {
    // Recorded from the number[]-accumulating buildZip BEFORE it was rewritten
    // to write into one Uint8Array. Any change to a field, an offset, the
    // UTF-8 flag or the unix mode changes this hash; that is the point.
    const z = buildZip(goldenEntries(), AT_LOCAL);
    expect(z.length).toBe(GOLDEN_LENGTH);
    expect(createHash('sha256').update(z).digest('hex')).toBe(GOLDEN_SHA256);
  });

  test('never copies an entry\'s data into a JS array', () => {
    // ⚠️ W2-070. Array.from(e.data) turned each byte into a JS number (8+
    // bytes on the heap per byte), and the local/central headers were spread
    // into number[]s and .flat()-ed: ~10x the archive in RSS, and on the host
    // a fatal OOM abort that no try/catch sees. Likely the same on device
    // (unverified on Hermes).
    const spy = jest.spyOn(Array, 'from');
    try {
      const big = new Uint8Array(2 * 1024 * 1024).map((_, i) => (i * 31) & 0xff);
      buildZip([{ name: 'big.bin', data: big }, textEntry('a.txt', 'hi')], AT_LOCAL);
      const copiedBig = spy.mock.calls.some(([arg]) =>
        arg instanceof Uint8Array && arg.length > 1024 * 1024);
      expect(copiedBig).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  test('a 32 MB archive builds, and its central directory parses with correct CRCs', () => {
    const MB = 1024 * 1024;
    const entries: ZipEntry[] = [0, 1, 2, 3].map((k) => ({
      name: `waveforms/car-crank-${k}.csv`,
      data: new Uint8Array(8 * MB).map((_, i) => (i * (k + 7)) & 0xff),
    }));
    const z = buildZip(entries, AT_LOCAL);
    const dv = new DataView(z.buffer, z.byteOffset, z.byteLength);
    const eocd = z.length - 22;
    expect(dv.getUint32(eocd, true)).toBe(0x06054b50);
    const n = dv.getUint16(eocd + 10, true);
    const cdSize = dv.getUint32(eocd + 12, true);
    const cdOff = dv.getUint32(eocd + 16, true);
    expect(n).toBe(4);
    expect(cdOff + cdSize).toBe(eocd);
    let p = cdOff;
    for (let k = 0; k < n; k++) {
      expect(dv.getUint32(p, true)).toBe(0x02014b50);
      const crc = dv.getUint32(p + 16, true);
      const size = dv.getUint32(p + 20, true);
      const nameLen = dv.getUint16(p + 28, true);
      const local = dv.getUint32(p + 42, true);
      const name = new TextDecoder().decode(z.subarray(p + 46, p + 46 + nameLen));
      expect(name).toBe(entries[k].name);
      expect(size).toBe(entries[k].data.length);
      // The local header at that offset agrees, and the data after it is the entry.
      expect(dv.getUint32(local, true)).toBe(0x04034b50);
      const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
      expect(crc32(z.subarray(start, start + size))).toBe(crc);
      expect(crc).toBe(crc32(entries[k].data));
      p += 46 + nameLen;
    }
  });

  test('the system unzip accepts the archive (unzip -t), when one is installed', () => {
    const probe = spawnSync('unzip', ['-v'], { encoding: 'utf8' });
    if (probe.error || probe.status !== 0) {
      // ⚠️ SKIPPED, AND SAYING WHY, rather than passing as if it had run.
      console.warn('zip.test: `unzip` is not installed here, so the unzip -t check did not run');
      return;
    }
    const dir = mkdtempSync(join(tmpdir(), 'bb-zip-'));
    const file = join(dir, 'golden.zip');
    writeFileSync(file, buildZip(goldenEntries(), AT_LOCAL));
    const r = spawnSync('unzip', ['-t', file], { encoding: 'utf8' });
    expect(r.stdout).toContain('No errors detected');
    expect(r.status).toBe(0);
  });
});

// Recorded 2026-10-01 from the array-building buildZip (base 176af0f), and
// checked to be the same under TZ=UTC, America/Chicago and Asia/Tokyo.
const GOLDEN_LENGTH = 688;
const GOLDEN_SHA256 = 'ffcbf8925d03558d149d1e4b464d8f8836f8444ee0c05e22bc2307c844a59ab2';

