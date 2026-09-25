/**
 * The ZIP writer, checked by writing a real archive to disk so the system
 * `unzip` can be run against it.
 *
 * ⚠️ A HAND-WRITTEN CONTAINER FORMAT IS ONLY AS GOOD AS WHAT OPENS IT. Every
 * field here can be individually plausible and produce an archive that one
 * tool accepts and another rejects — the failure lands on whoever receives the
 * export, days later, with no way to tell what went wrong. So this does not
 * assert byte offsets; it produces an archive and checks that unzip reads it,
 * lists it and gets the contents back. __tests__ runs `unzip` separately (see
 * the npm script note) — here we at least pin structure and round-trip.
 */
import { writeFileSync } from 'node:fs';
import { buildZip, textEntry, toBase64 } from '../src/lib/zip';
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
});
