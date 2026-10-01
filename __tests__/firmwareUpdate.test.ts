/**
 * Every way of getting "is there an update?" wrong is silent, so each one is
 * pinned here rather than left to reading.
 */
import { parseVersion, versionCode, checkForUpdate } from '../src/lib/firmwareUpdate';

// The module reaches for the Supabase client; the tests drive it through this.
let mockNextResult: { data: any; error: any } = { data: [], error: null };
jest.mock('../src/lib/supabase', () => ({
  supabase: () => ({
    // The private bucket's signed URL, for downloadFirmware's happy path.
    storage: { from: () => ({ createSignedUrl: async () => ({ data: { signedUrl: 'fake://firmware/x.bin' }, error: null }) }) },
    from: () => ({
      select: () => ({
        eq: () => ({
          is: () => ({
            order: () => ({
              limit: () => Promise.resolve(mockNextResult),
            }),
          }),
        }),
      }),
    }),
  }),
}));

const RELEASE = {
  version: '0.6.0',
  version_code: (0 << 16) | (6 << 8) | 0,
  bin_path: 'stable/batterybuddy-0.6.0-abc.bin',
  size_bytes: 1_240_000,
  sha256: 'a'.repeat(64),
  notes: null,
  published_at: '2026-09-25T00:00:00Z',
};

describe('version codes match fwver::packed()', () => {
  test.each([
    ['0.6.0', 0x000600],
    ['0.5.0', 0x000500],
    ['1.0.0', 0x010000],
    ['0.0.1', 0x000001],
    ['v0.6.0', 0x000600],   // the UI renders a leading v
  ])('%s -> %i', (s, want) => expect(parseVersion(s)).toBe(want));

  test('0.10.0 is NEWER than 0.9.0 — the case string comparison inverts', () => {
    // "0.10.0" < "0.9.0" as text. Ordering on the string would offer a
    // downgrade as an update, and every path in this feature fails toward
    // "install it".
    expect(parseVersion('0.10.0')!).toBeGreaterThan(parseVersion('0.9.0')!);
    expect('0.10.0' < '0.9.0').toBe(true);   // the trap itself, asserted
  });

  test('the packing agrees with the firmware', () => {
    expect(versionCode(0, 6, 0)).toBe(parseVersion('0.6.0'));
  });
});

describe('an unreadable version is null, never 0', () => {
  // 0 is a valid code (0.0.0), so using it as the failure value makes "cannot
  // read this board" identical to "this board is ancient" - and the board
  // would then be offered an update forever, including right after installing.
  test.each([null, undefined, '', 'unknown', '1.2', '1.2.3.4', 'v', '256.0.0'])(
    '%s', (v) => expect(parseVersion(v as any)).toBeNull(),
  );
});

describe('checkForUpdate', () => {
  beforeEach(() => { mockNextResult = { data: [RELEASE], error: null }; });

  test('older board is offered the update', async () => {
    const r = await checkForUpdate('0.5.0');
    expect(r.state).toBe('available');
  });

  test('same version is up to date', async () => {
    expect((await checkForUpdate('0.6.0')).state).toBe('up_to_date');
  });

  test('a board NEWER than the channel is not offered a downgrade', async () => {
    // Happens constantly in development: a board flashed over USB from a
    // branch that has not been published yet.
    expect((await checkForUpdate('0.7.0')).state).toBe('up_to_date');
  });

  test('an empty channel is no_releases, not an update', async () => {
    mockNextResult = { data: [], error: null };
    expect((await checkForUpdate('0.5.0')).state).toBe('no_releases');
  });

  test('a READ FAILURE is its own state and never up_to_date', async () => {
    // postgrest-js resolves with { error } instead of throwing, so this arrives
    // looking like an ordinary empty success. Collapsing it into up_to_date
    // would render the same reassuring line while meaning the opposite: we did
    // not look, rather than we looked and found nothing.
    mockNextResult = { data: null, error: { message: 'permission denied for table firmware_releases' } };
    const r = await checkForUpdate('0.5.0');
    expect(r.state).toBe('unavailable');
    expect(r.state === 'unavailable' && r.reason).toMatch(/permission denied/);
  });

  test('an unparseable board version does not silently become an update', async () => {
    const r = await checkForUpdate('who knows');
    expect(r.state).toBe('unknown_device_version');
  });
});

/**
 * fw:FW-11 / cross:FW-04. The firmware reads an expected CRC of 0 as "do not
 * verify", so a release row published with crc32 = 0 would have been installed
 * unverified; only null was refused, and only at the transfer. Both are now
 * refused before a byte is downloaded.
 */
import { downloadFirmware, hasVerifiableCrc, UNVERIFIABLE_RELEASE } from '../src/lib/firmwareUpdate';

describe('a release without a usable CRC is refused before the download', () => {
  const fetchSpy = jest.fn(async () => ({
    ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(RELEASE.size_bytes),
  }));
  beforeEach(() => { fetchSpy.mockClear(); (global as any).fetch = fetchSpy; });
  afterEach(() => { delete (global as any).fetch; });

  test.each([null, 0])('crc32 %p: hasVerifiableCrc is false and downloadFirmware throws without fetching', async (crc) => {
    expect(hasVerifiableCrc({ crc32: crc })).toBe(false);
    await expect(downloadFirmware({ ...RELEASE, crc32: crc })).rejects.toThrow(UNVERIFIABLE_RELEASE);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test('a real CRC passes the gate and the image is fetched', async () => {
    expect(hasVerifiableCrc({ crc32: 0xdeadbeef })).toBe(true);
    const buf = await downloadFirmware({ ...RELEASE, crc32: 0xdeadbeef });
    expect(buf.length).toBe(RELEASE.size_bytes);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
