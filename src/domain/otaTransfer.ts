/**
 * Driving a firmware image onto the monitor, as pure logic.
 *
 * The BLE plumbing lives in bleTransport; everything that can be got WRONG
 * lives here, so it can be tested without a board: chunk sizing, resuming
 * after a dropped write, telling a stall from slow progress, and never
 * reporting success for a transfer the device did not verify.
 *
 * ⚠️ THE FAILURE MODE IS A BRICKED BOARD BOLTED TO A CAR BATTERY. The device
 * already carries three protections — a partial transfer changes nothing, an
 * image that flashes but does not boot is reverted, and the boot counter
 * increments on the way up. This half must not undermine them, which in
 * practice means: never claim success the device has not confirmed, and never
 * "helpfully" skip ahead past a gap.
 */

import { crc32 } from './crc32';
import { OtaState } from '../device/contract';

export interface OtaProgress {
  state: OtaState;
  received: number;
  total: number;
}

/** What the driver needs from the link. bleTransport implements it for real. */
export interface OtaLink {
  begin(total: number, crc: number): Promise<void>;
  writeChunk(offset: number, data: Uint8Array): Promise<void>;
  /**
   * null means the read returned too few bytes to mean anything (W1-061). The
   * driver treats it as "no information" - it neither rewinds nor counts it as
   * a stall - and only gives up after OTA_STALL_LIMIT blind reads in a row.
   */
  readStatus(): Promise<OtaProgress | null>;
  finish(): Promise<void>;
  abort(reason: string): Promise<void>;
}

/**
 * ⚠️ 240, DERIVED FROM THE MTU AND NOT GUESSED. The negotiated ATT MTU is 247;
 * three bytes are the ATT write header, leaving 244 of payload, and our own
 * four-byte offset prefix leaves 240. A chunk larger than this is silently
 * TRUNCATED by the stack — the write succeeds, fewer bytes arrive than were
 * sent, and the device's next expected offset no longer matches ours. That
 * presents as a stall partway through, not as an error.
 */
export const OTA_CHUNK_BYTES = 240;

/**
 * How often to ask the device where it actually is.
 *
 * Every chunk would double the round trips for a ~5000-chunk transfer. Never
 * would mean a dropped write is only discovered at finish(), after minutes of
 * sending into a device that stopped accepting at chunk 12. Every 32 chunks is
 * ~8 KB — the most that can be wasted before we notice.
 */
export const OTA_RESYNC_EVERY = 32;

/** Consecutive resyncs with no forward movement before calling it stalled. */
export const OTA_STALL_LIMIT = 3;

export class OtaError extends Error {
  constructor(message: string, readonly at: number, readonly total: number) {
    super(message);
    this.name = 'OtaError';
  }
}

export interface SendOptions {
  onProgress?: (sent: number, total: number) => void;
  signal?: { aborted: boolean };
  chunkBytes?: number;
  resyncEvery?: number;
}

/**
 * Send `image` and return once the DEVICE reports it verified.
 *
 * Throws OtaError on anything else. The caller is expected to surface the
 * failure rather than retry blindly: the partial image sits in the inactive
 * partition and the running firmware is untouched, so there is no urgency and
 * no cleanup.
 */
export async function sendFirmware(
  link: OtaLink,
  image: Uint8Array,
  /**
   * The CRC-32 the BUILD published, from the release row.
   *
   * ⚠️ A REQUIRED PARAMETER, NOT DERIVED FROM `image`, AND THAT IS THE WHOLE
   * INTEGRITY STORY. Computing it here would make the check circular: the
   * device would confirm that the bytes it received match the CRC of the bytes
   * the app received, and a download corrupted in transit passes with both
   * halves agreeing about the same wrong image. Taking it from the release row
   * means the device verifies against what the build produced.
   *
   * Pass null only when the release genuinely has none (published before the
   * column existed); this refuses rather than sending 0, which the firmware
   * reads as "do not verify".
   */
  publishedCrc32: number | null,
  opts: SendOptions = {},
): Promise<void> {
  const total = image.length;
  if (total === 0) throw new OtaError('The firmware image is empty.', 0, 0);
  if (publishedCrc32 == null) {
    throw new OtaError(
      'This release was published without a checksum, so it cannot be verified. Install it over USB.',
      0, total,
    );
  }
  // A published CRC that does not match the bytes we hold means the download
  // is corrupt. Catching it here costs one pass over 1.2 MB; not catching it
  // costs a full transfer that the device then refuses.
  const actual = crc32(image);
  if (actual !== (publishedCrc32 >>> 0)) {
    throw new OtaError(
      'The downloaded firmware does not match its published checksum.',
      0, total,
    );
  }

  const chunkBytes = opts.chunkBytes ?? OTA_CHUNK_BYTES;
  const resyncEvery = opts.resyncEvery ?? OTA_RESYNC_EVERY;

  await link.begin(total, publishedCrc32 >>> 0);

  let sent = 0;
  let sinceResync = 0;
  let stalls = 0;
  let lastResyncAt = -1;
  // Consecutive status reads that said nothing. Separate from `stalls`, which
  // counts reads that said "no progress" - a different claim.
  let blind = 0;

  const resync = async () => {
    const st = await link.readStatus();
    if (!st) {
      // ⚠️ A SHORT READ IS NOT A ZERO. Touch nothing - not sent, not
      // lastResyncAt, not stalls - and try again at the next resync. Only a
      // run of them means the device has really stopped talking.
      if (++blind >= OTA_STALL_LIMIT) {
        throw new OtaError('The monitor stopped reporting its progress', sent, total);
      }
      return;
    }
    blind = 0;
    if (st.state === OtaState.Failed) {
      throw new OtaError('The monitor rejected the update.', st.received, total);
    }
    // ⚠️ REWIND TO WHAT THE DEVICE HAS, NEVER TRUST OUR OWN COUNT. The device
    // refuses any offset but the exact next one, so if a write was dropped it
    // has been discarding everything since. Its `received` is the only number
    // that means anything, and continuing from ours would send the rest of the
    // image into a device that stopped listening thousands of chunks ago.
    if (st.received < sent) sent = st.received;

    // No movement between two resyncs means the writes are going nowhere.
    // Without this the loop re-sends the same chunk forever and the progress
    // bar sits at one number looking merely slow.
    if (st.received === lastResyncAt) {
      if (++stalls >= OTA_STALL_LIMIT) {
        throw new OtaError(
          `The monitor stopped accepting data at ${st.received} of ${total} bytes.`,
          st.received, total,
        );
      }
    } else {
      stalls = 0;
    }
    lastResyncAt = st.received;
  };

  while (sent < total) {
    if (opts.signal?.aborted) {
      await link.abort('cancelled from the app');
      throw new OtaError('Update cancelled.', sent, total);
    }

    const end = Math.min(sent + chunkBytes, total);
    await link.writeChunk(sent, image.subarray(sent, end));
    sent = end;
    opts.onProgress?.(sent, total);

    if (++sinceResync >= resyncEvery && sent < total) {
      sinceResync = 0;
      await resync();
      opts.onProgress?.(sent, total);
    }
  }

  // ⚠️ ONE LAST RESYNC BEFORE finish(). Everything after the final resync is
  // unconfirmed — up to resyncEvery chunks of it — and finish() on a device
  // missing its tail fails the CRC after the whole image has been sent, which
  // reads as corruption rather than as a dropped write near the end.
  await resync();
  if (sent < total) {
    // The tail was lost. Send it again rather than failing: we know exactly
    // what is missing and it is at most a few KB.
    while (sent < total) {
      const end = Math.min(sent + chunkBytes, total);
      await link.writeChunk(sent, image.subarray(sent, end));
      sent = end;
      opts.onProgress?.(sent, total);
    }
    await resync();
    if (sent < total) {
      throw new OtaError(`Only ${sent} of ${total} bytes reached the monitor.`, sent, total);
    }
  }

  await link.finish();
}
