/**
 * The crank-list step of store.sync(), and what it does when the board goes
 * quiet (C1 CRANK-STALL, 2026-10-22).
 *
 * ⚠️ WHY A STALL IS RETRIED FROM seq 0, NOT FROM THE SAME seq. For
 * ListCranks(since) the firmware (Ble.cpp serviceBulk / pumpBulk, 0.30.2 to
 * 0.34.0) walks the whole crank-summary ring to count what is newer than
 * `since`, sends the Header, and then walks the ring AGAIN oldest first,
 * skipping every summary at or below `since` without sending anything. The
 * new records are the newest, at the END of that walk, so no frame leaves the
 * board for the whole of it - and bleTransport allows BULK_TIMEOUT_MS = 15 s
 * between frames. Once one walk takes longer than that (about 101 summaries
 * on 441d644f733a on 2026-10-22, every sync from 01:18Z on), the transfer
 * fails "Reading crank events stalled", and every retry with the same `since`
 * repeats the same walk. With since = 0 every summary is in the window, so a
 * frame leaves every few reads and there is no long silence.
 *
 * ⚠️ THE FULL LIST IS FILTERED BACK TO seq > since, so the caller sees exactly
 * what the stalled request would have returned and nothing it already holds:
 * no duplicate reaches insertCranks (whose INSERT OR IGNORE would absorb one
 * anyway, as it does for the "rebooted" since = 0 branch), the waveform batch
 * and the ack logic see only new records, and nothing is rewritten.
 *
 * NOT a longer timeout: the walk grows with the ring (512 entries), so any
 * fixed allowance fails again later. The real fix is in the firmware - start
 * the Send walk at the first in-window summary (OPEN_WORK.md, C1 hand-off).
 *
 * Diagnosis: artifacts/analysis3/crank_stall.md of job 20261020-111054-48cf.
 */

import type { CrankEvent } from '../device/contract';
import type { TransportProgress } from '../device/transport';
import { BulkRefusedError } from '../device/bulkAssembler';
import { describeError, logError, logEvent } from '../lib/eventLog';

/** app_events codes for the restart, one per outcome so neither rate-limits the other. */
export const CRANK_RESTART_OK = 'sync.cranks_restarted';
export const CRANK_RESTART_FAILED = 'sync.cranks_restart_failed';

/**
 * A pause between the stalled transfer and its restart. The stall path sends
 * BULK_ABORT as a write WITHOUT response and the new request goes WITH one;
 * the board drops the old transfer on its next loop() pass (pumpBulk's cancel
 * latch). A second of room keeps the Abort from landing after - and clearing -
 * the new request on a stack that reorders the two write types.
 */
export const CRANK_RESTART_PAUSE_MS = 1000;

/**
 * A failure that a fresh walk from the start of the ring can cure: the
 * transfer's own "stalled" (a gap between frames) or "timed out" (no first
 * frame), with or without bulkTransfer's "(N stale frames ignored)" suffix.
 * NOT a BulkRefusedError - the board answered, and listCranks already retries
 * the one refusal that is worth retrying (FRAME_ERROR 4).
 *
 * ⚠️ ANCHORED TO THE TRANSFER'S OWN WORDS, "Reading crank events stalled /
 * timed out" (bleTransport bulkTransfer's label + its two timers). An
 * unanchored /timed out/ also caught withTimeout's GATT wording, "write
 * <uuid> timed out after N ms" - a failed BULK_CTRL request write, which
 * tears the link down (dropLink): the restart then failed "Not connected",
 * logged a misleading "the crank list stalled" warning, and sync.failed
 * named the second error instead of the cause (C1 review note).
 */
export function isCrankListStall(e: unknown): boolean {
  if (e instanceof BulkRefusedError || (e as { name?: string } | null)?.name === 'BulkRefusedError') return false;
  return /^Reading crank events (stalled|timed out)(?! after \d+ ms)\b/.test(describeError(e).message);
}

/** How the first attempt failed, in the restart events' words: no first frame, or a gap between frames. */
function firstFailure(message: string): string {
  return /^Reading crank events timed out\b/.test(message) ? 'timed out before its first frame' : 'stalled';
}

/**
 * The link itself is gone: nothing after the crank list can be read either, so
 * the sync fails as it always did (same regex family as sync()'s severity
 * test, minus the transfer's own timeouts, which are the stall this file is
 * about).
 *
 * ⚠️ AND A GATT READ/WRITE TIMEOUT (C1 review round 3, note): withTimeout's
 * "read|write <uuid> timed out after N ms" comes from readChar/writeChar, whose
 * expiry calls dropLink - the link is torn down. Carried on, the pass failed
 * later at getSamples "Not connected" and sync.failed named the consequence,
 * not the cause. NOT "quiet write ...": writeCharQuiet (the bulk Abort) keeps
 * the link on purpose.
 */
export function isLinkLoss(e: unknown): boolean {
  const m = describeError(e).message;
  if (/not connected|disconnect|cancel/i.test(m)) return true;
  return /\b(read|write) \S+ timed out after \d+ ms\b/.test(m) && !/\bquiet write\b/.test(m);
}

/**
 * listCranks(since), and on a stall with since > 0, ONE restart from seq 0
 * filtered back to seq > since. Throws the last error when it still fails.
 * Logs one app_event when a restart happens: info when it worked, a warning
 * (rate-limited to one an hour per board) when it did not - the sync's own
 * sync.failed row carries the failure itself, once per sync as before.
 */
export async function listCranksRestartingOnStall(
  list: (sinceSeq: number, onProgress?: (p: TransportProgress) => void) => Promise<CrankEvent[]>,
  since: number,
  deviceId: string,
  onProgress?: (p: TransportProgress) => void,
  pauseMs = CRANK_RESTART_PAUSE_MS,
): Promise<CrankEvent[]> {
  try {
    return await list(since, onProgress);
  } catch (e) {
    if (since <= 0 || !isCrankListStall(e)) throw e;
    const first = describeError(e).message;
    console.log(`[sync] crank list from seq ${since} failed (${first}) - re-listing from the start`);
    if (pauseMs > 0) await new Promise<void>((r) => setTimeout(r, pauseMs));
    let all: CrankEvent[];
    try {
      all = await list(0, onProgress);
    } catch (e2) {
      logError(e2, {
        category: 'sync', severity: 'warning', code: CRANK_RESTART_FAILED, deviceId, windowMs: 3_600_000,
        message: `The crank list (newer than seq ${since}) ${firstFailure(first)}, and re-listing from the start failed too`,
        detail: `First attempt: ${first}`,
      });
      // ⚠️ THE SAME PAUSE AFTER THE SECOND ABORT (C1 review round 2, note). A restart that stalled too
      // sent its own BULK_ABORT without response, and sync() now goes on to its next bulk request (a
      // held crank's trace, then the samples) - the pass requirement B exists to save. Same room as
      // before the restart, for the same unobserved reordering hazard. A link loss sends no Abort.
      if (pauseMs > 0 && isCrankListStall(e2)) await new Promise<void>((r) => setTimeout(r, pauseMs));
      throw e2;
    }
    const fresh = all.filter((c) => c.seq > since);
    logEvent({
      category: 'sync', severity: 'info', code: CRANK_RESTART_OK, deviceId,
      // "newer than seq N", not "new": sync() asks from one BELOW its newest
      // held seq (the renumbering probe), so one of these is already held.
      message: `The crank list (newer than seq ${since}) ${firstFailure(first)}; re-listed from the start: ${fresh.length} crank event${fresh.length === 1 ? '' : 's'} newer than seq ${since}`,
      detail: `First attempt: ${first}. Re-list returned ${all.length} summaries; ${all.length - fresh.length} already held were dropped.`,
    });
    return fresh;
  }
}

/**
 * The error sync() throws at the END of a pass whose crank list failed but
 * whose history, estimator state and readings were still read (requirement B).
 * Not "the rest of the sync completed": what depends on the list - the new
 * cranks' traces, the count's gap check, the ack and SYNC_OK - waited. The
 * message keeps the transfer's own words first, so sync.failed reads as before.
 */
export class CrankListFailedError extends Error {
  readonly crankError: unknown;
  constructor(crankError: unknown) {
    super(`${describeError(crankError).message} (crank list only: the board's history was saved; the app will retry the cranks)`);
    this.name = 'CrankListFailedError';
    this.crankError = crankError;
  }
}
