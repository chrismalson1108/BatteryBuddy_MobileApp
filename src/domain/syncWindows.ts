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
 * ⚠️ THE SAMPLES PULL MUST NOT REACH BELOW THE LOCAL PRUNE. rollupAndPrune
 * keeps raw samples for 14 days (its retainDays default, passed nowhere else);
 * a pull window wider than that re-inserted rows the next prune deleted, on
 * every sync, for ever. This is that fortnight, written once more because the
 * default parameter cannot be imported.
 */
export const SAMPLE_PULL_FLOOR_S = 14 * 86400;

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
