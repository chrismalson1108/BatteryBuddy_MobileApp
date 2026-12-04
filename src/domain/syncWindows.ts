/**
 * How far back each incremental push and pull re-reads, and why.
 *
 * ⚠️ A WATERMARK THAT IS ONE SECOND TOO HIGH SILENTLY STOPS DATA REACHING THE
 * MIRROR, and nothing reports it: the push says "sent 0 rows" and means it.
 * Every push here therefore re-reads an OVERLAP below its mark, sized by the
 * one mechanism that can land a row below the mark after the mark was set.
 * An upsert on a natural key makes the re-send free; a skipped row is lost
 * from the mirror for ever. Pure, so the constants can be asserted against the
 * mechanisms they cover rather than read.
 */

import { REBOOT_LOOKBACK_S } from './link';

/**
 * Samples arrive from the board, and the only way a row can land BELOW the
 * last pushed epoch is the reboot refetch: sampleFetchSince never asks the
 * board for rows older than localMax - REBOOT_LOOKBACK_S, and localMax is at
 * or above the pushed mark, so no device-fetched row can be inserted below
 * mark - REBOOT_LOOKBACK_S. One extra hour is margin for a clock correction
 * between the two reads. This MUST stay >= REBOOT_LOOKBACK_S; a test pins it.
 */
export const SAMPLE_PUSH_OVERLAP_S = REBOOT_LOOKBACK_S + 3600;

/**
 * iOS delivers deferred background fixes late - a drive's points can arrive
 * in a batch when the app next wakes, stamped with the time they were taken.
 */
export const LOCATION_PUSH_OVERLAP_S = 24 * 3600;

/** Estimator rows and link events are written as they happen; an hour covers a clock step. */
export const ESTIMATOR_PUSH_OVERLAP_S = 3600;
export const LINK_PUSH_OVERLAP_S = 3600;

/**
 * The lower bound for an incremental push: the mark minus its overlap, never
 * below `floor`, and `floor` alone when nothing has ever been pushed (mark 0).
 */
export function pushSince(mark: number, overlap: number, floor: number): number {
  return mark > 0 ? Math.max(floor, mark - overlap) : floor;
}

/* ------------------------------- pull ----------------------------------- */

/**
 * The pull filters on synced_at, the server's INSERT stamp, which an upsert
 * never touches. Ten minutes covers the gap between a transaction's now() and
 * its commit becoming visible to a reader on the other phone.
 */
export const PULL_SYNCED_AT_MARGIN_S = 600;

/** estimator_state and location_points have no synced_at; they re-read by their own epoch. */
export const PULL_ESTIMATOR_MARGIN_S = 3600;
export const PULL_LOCATION_MARGIN_S = 24 * 3600;


/**
 * ⚠️ E46: ONE RAW-LOG WINDOW FOR EVERY BOARD ON EVERY DEVICE, AND IT IS THE CLOUD'S. The mirror keeps 30 days of
 * samples (pushSamples' floor; purge_old_samples(30)), and until E46 a fresh install pulled 14 of them while a phone
 * that had been connecting kept its own board for 14 and every other board for as long as it had been pulling,
 * because only the BLE-synced board was ever pruned. The Trips tab, the rest classes and the history charts all read
 * the raw log, so the same cloud rows showed 67 drives on one device and 138 on another (2026-12-02). Now every
 * device pulls this window, and rollupAndPrune keeps exactly this window for every board after every pull.
 */
export const SAMPLE_RETENTION_S = 30 * 86400;

/**
 * The oldest raw sample a push may send: the mirror's window (purge_old_samples(30)). Its own constant, as it was
 * before E46 (a literal 30 days in pushSamples), so a later change to the LOCAL window cannot silently shrink what a
 * device uploads - a narrower push floor would strand rows recorded while offline below it.
 */
export const SAMPLE_PUSH_FLOOR_S = 30 * 86400;

/**
 * ⚠️ THE SAMPLES PULL MUST NOT REACH BELOW THE LOCAL PRUNE. A pull window wider than the retention re-inserted rows
 * the next prune deleted, on every sync, for ever (W2-129). So it is the retention, exactly.
 */
export const SAMPLE_PULL_FLOOR_S = SAMPLE_RETENTION_S;

/**
 * The window each board was last pulled under, per board (sync_state, device_id = the board; the value is the window
 * itself). A board whose stored window differs from SAMPLE_RETENTION_S is backfilled once, over only the span the old
 * floor could have left out (sync.ts pullDeviceData).
 */
export const SAMPLE_WINDOW_SCOPE = 'pull:samples_window';

/** The samples pull floor of every build before E46 (2026-10-01 .. JS 81): what a board with no window mark was pulled under. */
export const LEGACY_SAMPLE_PULL_FLOOR_S = 14 * 86400;

/**
 * ⚠️ E46: A FIRST LOCATION PULL READS THE RAW-LOG WINDOW, NOT EVERY FIX EVER. A route is drawn only for a drive, and a
 * drive is found only in the raw log (deriveTrips), so fixes older than the log draw nothing on any device; the first
 * pull used to read them all, newest first, and selectPaged's 100,000-row cap (paged.ts) would have dropped the oldest
 * routes inside the window once a board passed it (1c8f5733cfae held 74,619). One day of margin below the log's floor
 * for a drive's lead-in fixes. Pulls are keyset-paged (selectKeysetDesc), so no cap applies inside the window.
 */
export const LOCATION_PULL_FLOOR_S = SAMPLE_RETENTION_S + PULL_LOCATION_MARGIN_S;

/**
 * Traces restored per device per sync. A fresh phone against a vehicle with
 * hundreds of mirrored waveforms would otherwise download every one in a
 * single sync on cellular; each run takes the newest missing ones and the next
 * run the next, so everything arrives, and fetchCloudWaveform fills in on
 * demand in the meantime.
 */
export const WAVEFORM_PULL_PER_RUN = 60;

/**
 * The lower bound for an incremental pull: the mark minus its margin, or null
 * for "no filter" when nothing has been pulled yet (mark 0) - a first pull is
 * a full restore.
 */
export function pullSince(mark: number, margin: number): number | null {
  return mark > 0 ? mark - margin : null;
}
