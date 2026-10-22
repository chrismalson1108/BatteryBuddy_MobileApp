/**
 * OTA gated by build variant (firmware docs/PLAN_WIFI_UPLINK.md 4.1, 5.5).
 *
 * ⚠️ THE CHANNEL IS WHAT KEEPS A 4 MB IMAGE OFF A wifi16 BOARD AND THE
 * REVERSE: different partition tables, and a 4 MB image on a wifi16 board
 * throws its WiFi away. So the query's channel is asserted, not assumed - the
 * mock below records exactly what was asked of firmware_releases.
 */
let mockRelease: any = null;
const mockAsked: { channel: unknown }[] = [];

jest.mock('../src/lib/supabase', () => ({
  supabase: () => ({
    from: () => ({
      select: () => ({
        eq: (k: string, v: unknown) => {
          if (k === 'channel') mockAsked.push({ channel: v });
          return { is: () => ({ order: () => ({ limit: () => Promise.resolve({ data: mockRelease ? [mockRelease] : [], error: null }) }) }) };
        },
      }),
    }),
  }),
}));

import { buildRefusal, checkForUpdate, firmwareChannelFor, tooLargeText } from '../src/lib/firmwareUpdate';
import { decodeWifiLink } from '../src/device/codec';
import { SimTransport } from '../src/device/simTransport';
import FW from './fixtures/firmware_vectors.json';

const unhex = (h: string) => Uint8Array.from((h.match(/../g) ?? []).map((x) => parseInt(x, 16)));
const WIFI16_LINK = decodeWifiLink(unhex((FW.vectors as any).wifiLinkOk.hex));   // variant 1, 3 MiB slot

const release = (over: Record<string, unknown> = {}) => ({
  version: '0.35.0', version_code: 0x002300, bin_path: 'stable-wifi16/batterybuddy-0.35.0.bin',
  size_bytes: 1_600_000, sha256: 'a'.repeat(64), crc32: 0x12345678, notes: null, published_at: '2026-10-22T00:00:00Z',
  ...over,
});

beforeEach(() => { mockAsked.length = 0; mockRelease = release(); });

describe('firmwareChannelFor', () => {
  test('a 4 MB board (no GATT.WIFI) is never put on a wifi16 channel', () => {
    expect(firmwareChannelFor({ wifiLink: null })).toBe('stable');
    expect(firmwareChannelFor({ wifiLink: undefined })).toBe('stable');
    expect(firmwareChannelFor({ wifiLink: null }, 'beta')).toBe('beta');
  });

  test('a wifi16 board (variant 1) asks for <base>-wifi16', () => {
    expect(firmwareChannelFor({ wifiLink: WIFI16_LINK })).toBe('stable-wifi16');
    expect(firmwareChannelFor({ wifiLink: WIFI16_LINK }, 'beta')).toBe('beta-wifi16');
  });

  test('a variant this app does not know gets NO channel, not a guess', () => {
    expect(firmwareChannelFor({ wifiLink: { variant: 2 } })).toBeNull();
    expect(firmwareChannelFor({ wifiLink: { variant: 0 } })).toBeNull();
  });
});

describe('checkForUpdate on the board\'s channel', () => {
  test('a 4 MB board queries stable, exactly as before', async () => {
    await checkForUpdate('0.34.1', firmwareChannelFor({ wifiLink: null }));
    expect(mockAsked).toEqual([{ channel: 'stable' }]);
  });

  test('the default is still stable (every existing caller)', async () => {
    await checkForUpdate('0.34.1');
    expect(mockAsked).toEqual([{ channel: 'stable' }]);
  });

  test('a wifi16 board queries stable-wifi16 and is offered what fits', async () => {
    const r = await checkForUpdate('0.34.1', firmwareChannelFor({ wifiLink: WIFI16_LINK }), { slotBytes: WIFI16_LINK.appSlotBytes });
    expect(mockAsked).toEqual([{ channel: 'stable-wifi16' }]);
    expect(r.state).toBe('available');
  });

  test('an image larger than the reported slot is REFUSED, not offered', async () => {
    mockRelease = release({ size_bytes: 3_145_729 });
    const r = await checkForUpdate('0.34.1', 'stable-wifi16', { slotBytes: 3_145_728 });
    expect(r.state).toBe('too_large');
    if (r.state !== 'too_large') return;
    expect(r.slotBytes).toBe(3_145_728);
    expect(tooLargeText(r)).toMatch(/3,145,729 bytes, larger than this monitor's 3,145,728-byte firmware slot/);
  });

  test('exactly the slot size fits', async () => {
    mockRelease = release({ size_bytes: 3_145_728 });
    expect((await checkForUpdate('0.34.1', 'stable-wifi16', { slotBytes: 3_145_728 })).state).toBe('available');
  });

  test('no reported slot (0 or absent - every board without GATT.WIFI) keeps today\'s behaviour', async () => {
    mockRelease = release({ size_bytes: 9_000_000 });
    expect((await checkForUpdate('0.34.1', 'stable', { slotBytes: 0 })).state).toBe('available');
    expect((await checkForUpdate('0.34.1', 'stable')).state).toBe('available');
  });

  test('an up-to-date board is up to date whatever the size', async () => {
    mockRelease = release({ size_bytes: 9_000_000 });
    expect((await checkForUpdate('0.35.0', 'stable-wifi16', { slotBytes: 3_145_728 })).state).toBe('up_to_date');
  });

  test('an unknown variant\'s null channel is "unavailable", and nothing is queried', async () => {
    const r = await checkForUpdate('0.34.1', null);
    expect(r.state).toBe('unavailable');
    expect(mockAsked).toEqual([]);
  });
});

describe('buildRefusal: the board is asked again right before installing', () => {
  const rel = { version: '0.35.0', size_bytes: 1_600_000 };

  test('the build the offer was looked up for: no refusal', () => {
    expect(buildRefusal(null, 'stable', rel)).toBeNull();
    expect(buildRefusal(WIFI16_LINK, 'stable-wifi16', rel)).toBeNull();
  });

  test('a 4 MB release offered, a wifi16 board connected (or the reverse): refused', () => {
    expect(buildRefusal(WIFI16_LINK, 'stable', rel)).toMatch(/WiFi \(wifi16\) build/);
    expect(buildRefusal(null, 'stable-wifi16', rel)).toMatch(/4 MB build/);
  });

  test('too big for the live slot: refused', () => {
    expect(buildRefusal(WIFI16_LINK, 'stable-wifi16', { version: '0.35.0', size_bytes: 3_145_729 })).toMatch(/does not fit/);
  });

  test('an unknown variant: refused', () => {
    expect(buildRefusal({ variant: 9, appSlotBytes: 0 }, 'stable', rel)).toMatch(/does not know/);
  });
});

describe('the simulator: a wifi16 sim board is asked for stable-wifi16, a 4 MB one for stable', () => {
  test('through the transport, as the firmware screen does', async () => {
    const four = new SimTransport({ seedHistory: false });
    const sixteen = new SimTransport({ seedHistory: false, wifi16: true });
    expect(firmwareChannelFor({ wifiLink: await four.readWifiLink() })).toBe('stable');
    const l = await sixteen.readWifiLink();
    expect(firmwareChannelFor({ wifiLink: l })).toBe('stable-wifi16');
    expect(l!.appSlotBytes).toBe(3 * 1024 * 1024);
    expect((await sixteen.readInfo()).flashMb).toBe(16);
    expect((await four.readInfo()).flashMb).toBe(4);
  });
});
