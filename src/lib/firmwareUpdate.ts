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
  | { state: 'no_releases' }
  | { state: 'unknown_device_version'; installed: string | null }
  /** The check could not run. NOT the same as "no update" - see below. */
  | { state: 'unavailable'; reason: string };

/**
 * Newest non-withdrawn release on a channel, or null if the channel is empty.
 * Throws on a read failure so the caller can tell that apart from "empty".
 */
export async function latestRelease(
  channel: 'stable' | 'beta' = 'stable',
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
  channel: 'stable' | 'beta' = 'stable',
): Promise<UpdateCheck> {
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

  return latest.version_code > installed
    ? { state: 'available',   installed: installedVersion as string, latest }
    : { state: 'up_to_date',  installed: installedVersion as string, latest };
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
