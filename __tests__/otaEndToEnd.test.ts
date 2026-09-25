/**
 * The whole update path in one test: a published release, a download, and an
 * install onto the simulated monitor.
 *
 * The unit tests cover each piece. This one exists because the pieces are
 * joined by ASSUMPTIONS — that the release row's crc32 is what reaches
 * OtaBegin, that the size check runs before the transfer rather than after,
 * that progress reaches 100% and not 99.6% — and every one of those is the
 * kind of thing that is obviously right in isolation and wrong once wired.
 */
import { crc32 } from '../src/domain/crc32';
import { SimTransport } from '../src/device/simTransport';

let mockRelease: any = null;
let mockError: any = null;
let mockSignedUrl = 'https://example.test/fw.bin';

jest.mock('../src/lib/supabase', () => ({
  supabase: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ is: () => ({ order: () => ({
        limit: () => Promise.resolve({ data: mockRelease ? [mockRelease] : [], error: mockError }),
      }) }) }) }),
    }),
    storage: {
      from: () => ({
        createSignedUrl: () => Promise.resolve({ data: { signedUrl: mockSignedUrl }, error: null }),
      }),
    },
  }),
}));

import { checkForUpdate, downloadFirmware } from '../src/lib/firmwareUpdate';

const IMAGE = Uint8Array.from({ length: 12_000 }, (_, i) => (i * 7) & 0xff);

function release(over: Record<string, unknown> = {}) {
  return {
    version: '0.7.0',
    version_code: (0 << 16) | (7 << 8),
    bin_path: 'stable/batterybuddy-0.7.0-abc.bin',
    size_bytes: IMAGE.length,
    sha256: 'a'.repeat(64),
    crc32: crc32(IMAGE),
    notes: 'OTA over BLE',
    published_at: '2026-09-25T00:00:00Z',
    ...over,
  };
}

beforeEach(() => {
  mockRelease = release();
  mockError = null;
  // downloadFirmware uses fetch; hand it the image.
  (global as any).fetch = jest.fn(async () => ({
    ok: true,
    status: 200,
    arrayBuffer: async () => IMAGE.buffer.slice(IMAGE.byteOffset, IMAGE.byteOffset + IMAGE.byteLength),
  }));
});

describe('a board behind the channel is offered the update and takes it', () => {
  test('check -> download -> install, with every byte arriving', async () => {
    const check = await checkForUpdate('0.6.0');
    expect(check.state).toBe('available');
    if (check.state !== 'available') return;

    const image = await downloadFirmware(check.latest);
    expect(image.length).toBe(IMAGE.length);

    const sim = new SimTransport({ deviceId: 'aabbcc010203', firmware: '0.6.0' });
    const progress: number[] = [];
    await sim.installFirmware(image, check.latest.crc32, {
      onProgress: (sent) => progress.push(sent),
      // The real chunk size would make this 50 writes with a 1 ms sleep each;
      // the sizing itself is asserted in otaTransfer.test.ts.
      chunkBytes: 4000,
    });

    // ⚠️ THE LAST PROGRESS CALL MUST BE THE TOTAL. An off-by-one in the final
    // chunk leaves a progress bar at 99.7% forever while the update has in
    // fact completed, which reads as a hang at the worst possible moment.
    expect(progress[progress.length - 1]).toBe(IMAGE.length);
    expect(progress.every((p) => p <= IMAGE.length)).toBe(true);
  });

  test('the simulated board reports the new version afterwards', async () => {
    const sim = new SimTransport({ deviceId: 'aabbcc010203', firmware: '0.6.0' });
    expect((await sim.readInfo()).firmware).toBe('0.6.0');
    sim.pendingFirmwareVersion = '0.7.0';
    await sim.installFirmware(IMAGE, crc32(IMAGE), { chunkBytes: 6000 });
    expect((await sim.readInfo()).firmware).toBe('0.7.0');
  });

  test('and is then told it is up to date rather than offered it again', async () => {
    expect((await checkForUpdate('0.7.0')).state).toBe('up_to_date');
  });
});

describe('the joins between the pieces', () => {
  test('a truncated download is refused before the transfer starts', async () => {
    (global as any).fetch = jest.fn(async () => ({
      ok: true, status: 200,
      arrayBuffer: async () => IMAGE.buffer.slice(0, 500),
    }));
    const check = await checkForUpdate('0.6.0');
    if (check.state !== 'available') throw new Error('expected available');
    await expect(downloadFirmware(check.latest)).rejects.toThrow(/expected 12000/);
  });

  test("a release whose crc does not match the bytes is refused", async () => {
    // Same length, different content: the size check cannot catch this and
    // the CRC is the only thing that does.
    const wrong = IMAGE.map((b) => b ^ 1);
    const sim = new SimTransport({ deviceId: 'x', firmware: '0.6.0' });
    await expect(sim.installFirmware(wrong, crc32(IMAGE), { chunkBytes: 6000 }))
      .rejects.toThrow(/does not match its published checksum/i);
  });

  test('a release published without a crc is refused, not sent with 0', async () => {
    mockRelease = release({ crc32: null });
    const check = await checkForUpdate('0.6.0');
    if (check.state !== 'available') throw new Error('expected available');
    const sim = new SimTransport({ deviceId: 'x', firmware: '0.6.0' });
    await expect(sim.installFirmware(IMAGE, check.latest.crc32, { chunkBytes: 6000 }))
      .rejects.toThrow(/without a checksum/i);
  });

  test('an unreachable release table never reads as "no update"', async () => {
    mockRelease = null;
    mockError = { message: 'permission denied for table firmware_releases' };
    const check = await checkForUpdate('0.6.0');
    expect(check.state).toBe('unavailable');
  });

  test('the simulated board advertises OTA support', async () => {
    expect(await new SimTransport({ deviceId: 'x' }).supportsOta()).toBe(true);
  });
});
