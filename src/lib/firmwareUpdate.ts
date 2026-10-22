/**
 * Is there newer firmware than the board in front of us?
 *
 * The device reports its version over BLE; `public.firmware_releases` records
 * what the release workflow last published. This module is the comparison
 * between them, and the reason it is its own file with its own tests is that
 * every way of getting it wrong is SILENT:
 *
 *   - compare version STRINGS and "0.10.0" sorts below "0.9.0", so a downgrade
 *     is offered as an update
 *   - treat an unreadable release table as "no update" and the feature stops
 *     working with no error anywhere
 *   - treat an unparseable device version as 0 and every board is permanently
 *     told to update
 *
 * None of those throw, none log, and all three look exactly like "up to date"
 * on screen.
 */

import { supabase } from './supabase';

/** Matches fwver::packed() in the firmware: major<<16 | minor<<8 | patch. */
export function versionCode(major: number, minor: number, patch: number): number {
  return ((major & 0xff) << 16) | ((minor & 0xff) << 8) | (patch & 0xff);
}

/**
 * Parse "0.6.0" into a comparable code.
 *
 * ⚠️ RETURNS null RATHER THAN 0 ON ANYTHING IT CANNOT READ, and callers must
 * branch on it. Zero is a valid version code (0.0.0), so using it as the
 * failure value makes "I could not read this board's firmware" indistinguishable
 * from "this board is on 0.0.0" - and the second one is always out of date, so
 * the board would be offered an update forever, including immediately after
 * installing one.
 *
 * Accepts a leading "v" because the UI renders it that way and a value copied
 * from a label should not silently fail to parse.
 */
export function parseVersion(v: string | null | undefined): number | null {
  if (!v) return null;
  const m = /^v?(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(v.trim());
  if (!m) return null;
  const [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (major > 255 || minor > 255 || patch > 255) return null;
  return versionCode(major, minor, patch);
}

export type FirmwareRelease = {
  version: string;
  version_code: number;
  bin_path: string;
  size_bytes: number;
  sha256: string;
  /**
   * CRC-32/IEEE of the image, as the device computes it.
   *
   * ⚠️ NULL ON ANY RELEASE PUBLISHED BEFORE THE COLUMN EXISTED, AND AN UPDATE
   * MUST BE REFUSED RATHER THAN SENT WITH A ZERO. The firmware treats an
   * expected CRC of 0 as "do not verify", so substituting one would turn the
   * integrity check off for exactly the releases that lack it. A PUBLISHED 0
   * is the same hole from the other side - a release workflow that wrote the
   * column without computing it - and is refused the same way; from 0.28 the
   * board refuses OtaBegin with crc 0 too, and migration 20261001130000 bars
   * the row. hasVerifiableCrc() is the one test for both.
   */
  crc32: number | null;
  notes: string | null;
  published_at: string;
};

export type UpdateCheck =
  | { state: 'up_to_date'; installed: string; latest: FirmwareRelease }
  | { state: 'available'; installed: string; latest: FirmwareRelease }
  /**
   * Newer, but bigger than the board's running app slot (GATT.WIFI
   * appSlotBytes). NOT offered: the board would refuse OtaBegin anyway, after
   * a download, and a release that cannot fit is a publishing mistake to
   * report, not an update to retry.
   */
  | { state: 'too_large'; installed: string; latest: FirmwareRelease; slotBytes: number }
  | { state: 'no_releases' }
  | { state: 'unknown_device_version'; installed: string | null }
  /** The check could not run. NOT the same as "no update" - see below. */
  | { state: 'unavailable'; reason: string };

/** The channels a person picks between. */
export type BaseChannel = 'stable' | 'beta';
/**
 * firmware_releases.channel. The wifi16 build publishes to `<base>-wifi16`
 * (firmware docs/PLAN_WIFI_UPLINK.md 4.1, 6).
 *
 * ⚠️ THE CHANNEL IS WHAT KEEPS A 4 MB IMAGE OFF A wifi16 BOARD AND THE
 * REVERSE. The two builds have different partition tables (2 x 1.5 MiB vs
 * 2 x 3 MiB app slots) and a 4 MB image on a wifi16 board throws its WiFi
 * away. Every app before this one queries `channel = 'stable'` with no
 * variant filter, which is exactly why wifi16 images live on a channel of
 * their own: no old app can ever offer one to a 4 MB board.
 */
export type FirmwareChannel = BaseChannel | 'stable-wifi16' | 'beta-wifi16';

/** GATT.WIFI byte 1 for the wifi16 build (contract.ts WifiVariant.WIFI16). Kept literal so this module needs no contract import. */
const VARIANT_WIFI16 = 1;

/**
 * Which channel this board may be offered, from what it says about itself.
 *
 *   - no GATT.WIFI (wifiLink null) - every 4 MB build - gets `base`, exactly
 *     today's behaviour;
 *   - variant 1 (wifi16) gets `<base>-wifi16`;
 *   - any OTHER variant gets null: a build this app does not know, so nothing
 *     is offered rather than guessing which image fits its partitions.
 *
 * ⚠️ ASKED OF THE BOARD, NOT OF ITS FLASH SIZE. A 16 MB module running the
 * 4 MB build has no GATT.WIFI and takes `stable`; DeviceInfo.flashMb says
 * what could fit, GATT.WIFI says what is running.
 */
export function firmwareChannelFor(
  board: { wifiLink: { variant: number } | null | undefined },
  base: BaseChannel = 'stable',
): FirmwareChannel | null {
  const v = board.wifiLink?.variant;
  if (v == null) return base;
  return v === VARIANT_WIFI16 ? (`${base}-wifi16` as FirmwareChannel) : null;
}

/**
 * Newest non-withdrawn release on a channel, or null if the channel is empty.
 * Throws on a read failure so the caller can tell that apart from "empty".
 */
export async function latestRelease(
  channel: FirmwareChannel = 'stable',
): Promise<FirmwareRelease | null> {
  const sb = supabase();
  if (!sb) throw new Error('not signed in');

  const { data, error } = await sb
    .from('firmware_releases')
    .select('version,version_code,bin_path,size_bytes,sha256,crc32,notes,published_at')
    .eq('channel', channel)
    .is('withdrawn_at', null)
    .order('version_code', { ascending: false })
    .limit(1);

  // ⚠️ postgrest-js RESOLVES with { error } rather than throwing, so a missing
  // table, an RLS refusal or a dropped connection all arrive as a perfectly
  // ordinary success with data === null. Reading only `data` here would report
  // "no update available" for every one of them, forever, with nothing in any
  // log. This project has already been bitten by that shape in sync.ts.
  if (error) throw new Error(error.message);
  return data?.[0] ?? null;
}

/**
 * The whole question, answered in one call.
 *
 * ⚠️ A FAILED CHECK IS ITS OWN STATE AND MUST NOT COLLAPSE INTO 'up_to_date'.
 * They render the same reassuring thing and mean opposite things: one says we
 * looked and there is nothing, the other says we could not look. Only the
 * first is a reason to stop asking.
 */
export async function checkForUpdate(
  installedVersion: string | null | undefined,
  channel: FirmwareChannel | null = 'stable',
  opts: { slotBytes?: number | null } = {},
): Promise<UpdateCheck> {
  // firmwareChannelFor's "a build this app does not know": nothing is offered.
  if (channel == null) {
    return { state: 'unavailable', reason: 'this monitor reports a firmware build this app does not know, so no update is offered. Update the app.' };
  }
  let latest: FirmwareRelease | null;
  try {
    latest = await latestRelease(channel);
  } catch (e: any) {
    return { state: 'unavailable', reason: e?.message ?? 'could not reach the release list' };
  }

  if (!latest) return { state: 'no_releases' };

  const installed = parseVersion(installedVersion);
  if (installed === null) {
    return { state: 'unknown_device_version', installed: installedVersion ?? null };
  }

  if (latest.version_code <= installed) return { state: 'up_to_date', installed: installedVersion as string, latest };
  // ⚠️ ONLY A REPORTED SLOT LIMITS. 0, null or absent is "not reported" - every
  // board without GATT.WIFI - and keeps today's behaviour; the board's own
  // OtaBegin size check still stands behind this.
  const slot = opts.slotBytes;
  if (slot != null && Number.isFinite(slot) && slot > 0 && latest.size_bytes > slot) {
    return { state: 'too_large', installed: installedVersion as string, latest, slotBytes: slot };
  }
  return { state: 'available', installed: installedVersion as string, latest };
}

/**
 * Why an install must not start on what the CONNECTED board says right now,
 * or null. Read the board again immediately before installing and pass it
 * here with the channel the offer was checked on.
 *
 * ⚠️ THE OFFER AND THE FLASH CAN DESCRIBE DIFFERENT BUILDS. The check may have
 * run before the link came up, or against a board since reflashed over USB;
 * a 4 MB image on a wifi16 board throws its WiFi away, and a wifi16 image
 * does not fit a 4 MB board's slot. So the channel is re-derived from the
 * live read and must match the one the release came from.
 */
export function buildRefusal(
  live: { variant: number; appSlotBytes: number } | null,
  checkedChannel: FirmwareChannel | null,
  rel: Pick<FirmwareRelease, 'version' | 'size_bytes'>,
  base: BaseChannel = 'stable',
): string | null {
  const now = firmwareChannelFor({ wifiLink: live }, base);
  if (now == null) return 'This monitor reports a firmware build this app does not know. Update the app before updating the monitor.';
  if (checkedChannel !== now) {
    return `This update was looked up for ${checkedChannel ?? 'an unknown build'}, but the connected monitor runs `
      + `the ${now.endsWith('-wifi16') ? 'WiFi (wifi16)' : '4 MB'} build. Check again before installing.`;
  }
  if (live && live.appSlotBytes > 0 && rel.size_bytes > live.appSlotBytes) {
    return `v${rel.version} does not fit this monitor's firmware slot (${rel.size_bytes} > ${live.appSlotBytes} bytes).`;
  }
  return null;
}

/** The sentence for 'too_large'. */
export function tooLargeText(c: Extract<UpdateCheck, { state: 'too_large' }>): string {
  // Grouped by hand: the bytes either side of a slot boundary are the point, and locale rounding is not.
  const b = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `v${c.latest.version} is ${b(c.latest.size_bytes)} bytes, larger than this monitor's `
    + `${b(c.slotBytes)}-byte firmware slot, so it is not offered. That is a publishing problem `
    + 'to report, not something to retry.';
}

/**
 * Can the device verify this release? Only with a CRC that is present AND not
 * zero: null is "never published", 0 is "do not verify" to the firmware, and
 * both must stop an install before a single byte is sent (fw:FW-11).
 */
export function hasVerifiableCrc(rel: Pick<FirmwareRelease, 'crc32'>): boolean {
  return rel.crc32 != null && Number.isFinite(rel.crc32) && rel.crc32 !== 0;
}

/** The sentence the user sees when hasVerifiableCrc() is false. */
export const UNVERIFIABLE_RELEASE =
  'This release was published without a usable checksum, so it cannot be verified. Install it over USB.';

/**
 * A short-lived download link for the image.
 *
 * The bucket is private, so this is how the bytes are fetched. Ten minutes is
 * generous for a 1.2 MB download and short enough that a URL leaking out of a
 * log is not a standing handout of our build history.
 */
export async function signedBinaryUrl(binPath: string): Promise<string> {
  const sb = supabase();
  if (!sb) throw new Error('not signed in');
  const { data, error } = await sb.storage.from('firmware').createSignedUrl(binPath, 600);
  if (error || !data?.signedUrl) {
    throw new Error(error?.message ?? 'could not sign the firmware URL');
  }
  return data.signedUrl;
}


/**
 * Fetch the image itself.
 *
 * ⚠️ NO HASH IS CHECKED HERE, AND THAT IS NOT AN OVERSIGHT. The app has no
 * hashing primitive - expo-crypto is native, so adding one would move the Expo
 * fingerprint and strand every installed build. The check that matters is the
 * DEVICE's: it verifies the bytes it actually received against the CRC-32 the
 * BUILD published, which covers both a corrupt download and a corrupt BLE
 * transfer. Hashing here would only prove the download was clean and prove
 * nothing about the five thousand writes that follow.
 */
export async function downloadFirmware(rel: FirmwareRelease): Promise<Uint8Array> {
  // ⚠️ REFUSED HERE, BEFORE THE DOWNLOAD, NOT ONLY AT THE TRANSFER. The
  // transfer layer refuses a null CRC; a release row carrying 0 sailed past
  // that check and would have reached the board as "do not verify". This is
  // the first step of every install path, so it is where both are stopped.
  if (!hasVerifiableCrc(rel)) throw new Error(UNVERIFIABLE_RELEASE);
  const url = await signedBinaryUrl(rel.bin_path);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  const buf = new Uint8Array(await res.arrayBuffer());
  // The size IS published, so a truncated download is worth catching before a
  // multi-minute transfer rather than after it.
  if (buf.length !== rel.size_bytes) {
    throw new Error(`Downloaded ${buf.length} bytes, expected ${rel.size_bytes}.`);
  }
  return buf;
}
