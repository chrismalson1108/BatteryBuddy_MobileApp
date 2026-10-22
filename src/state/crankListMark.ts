/**
 * ⚠️ WHILE THE CRANK LIST IS FAILING, THE PHONE'S CRANK TABLE IS KNOWN TO BE
 * INCOMPLETE (C1 review round 2, block).
 *
 * Before C1 a stalled crank list threw before the samples were read, so the
 * log never ran past the crank table. Now a pass whose list fails still stores
 * the log, and a stall PROVES the board holds at least one crank the phone does
 * not. Everything that reads "a crank in this stretch" from the phone's table
 * over a log that now reaches the present would read that stretch as quiet:
 *  - store.ts recheckCountGap (skipped in such a pass, round 1);
 *  - fleetCharge.ts: the persisted count's C5 gap check and the 12-hour seed's
 *    gapActive (gapShowsActivity), and the engine stop (engineStopFromLog's
 *    crank candidates), which the home card and the alert context read on
 *    every refresh and relaunch - not only inside the pass.
 *
 * So the pass records a per-device mark in sync_state BEFORE it stores any
 * sample, and the fleet path fails closed while it is set: every gap it judges
 * is USED, and the engine stop is taken as the log's newest row, the latest a
 * missing crank allows. (Not "unknown": chargeFigure reads an unknown stop as
 * 65 minutes, the narrowest settling term it shows - review round 3.) It is
 * cleared only after a pass whose list landed has stored its cranks.
 *
 * Value of CRANK_LIST_INCOMPLETE_SCOPE: 0 (or absent) = the table is complete
 * as far as the phone knows; >= 1 = incomplete, the value being the epoch (s)
 * up to which it is known complete: the start of the last pass whose list
 * landed, less CRANK_LIST_COMPLETE_MARGIN_S (1 when no pass ever landed). The
 * fleet path does not need the value to refuse - any gap it judges ends at
 * "now", past it - but it says how long the table has been incomplete.
 */

import * as DB from '../db';

/** Set when the crank list fails; cleared when a pass's list lands and its cranks are stored. */
export const CRANK_LIST_INCOMPLETE_SCOPE = 'device:crank_list_incomplete';
/** Epoch s just before the last crank list that landed was requested. */
export const CRANKS_LISTED_AT_SCOPE = 'device:cranks_listed_at';
/**
 * A crank's summary is written after its capture (seconds), on the board's
 * clock (set from the phone's, seconds of skew). Five minutes of slack keeps a
 * crank that began just before a landed list was asked for, but was not yet in
 * the ring, inside the "incomplete" stretch. Only an earlier value is ever
 * recorded: stricter, never looser.
 */
export const CRANK_LIST_COMPLETE_MARGIN_S = 300;

/**
 * The crank list failed: record that the table is incomplete. THROWS when the
 * record cannot be written, and sync() then fails the pass at that point as it
 * did before C1 (no sample stored) rather than store a log the fleet path
 * would judge against an incomplete crank table unmarked.
 */
export async function markCrankListIncomplete(deviceId: string): Promise<void> {
  const prev = await DB.syncWatermark(CRANK_LIST_INCOMPLETE_SCOPE, deviceId);
  if (prev > 0) return;   // already marked: keep the older "complete to"
  const listedAt = await DB.syncWatermark(CRANKS_LISTED_AT_SCOPE, deviceId);
  await DB.setSyncWatermark(CRANK_LIST_INCOMPLETE_SCOPE, deviceId,
    Math.max(1, Math.floor(listedAt) - CRANK_LIST_COMPLETE_MARGIN_S));
}

/**
 * A pass's crank list landed and its cranks are stored: the table is complete
 * as of `askedAtS`. Never throws: a failed write leaves the mark set, which
 * only keeps the fleet path refusing until the next pass (stricter).
 */
export async function markCrankListComplete(deviceId: string, askedAtS: number): Promise<void> {
  try {
    await DB.setSyncWatermark(CRANKS_LISTED_AT_SCOPE, deviceId, Math.max(1, Math.floor(askedAtS)));
    await DB.setSyncWatermark(CRANK_LIST_INCOMPLETE_SCOPE, deviceId, 0);
  } catch { /* the mark stays: refused for one pass longer */ }
}

/**
 * null when the phone's crank table is complete as far as it knows; otherwise
 * the epoch up to which it is (>= 1). Fails closed: an unreadable record reads
 * as incomplete with nothing known (1).
 */
export async function crankTableCompleteTo(deviceId: string): Promise<number | null> {
  try {
    const v = await DB.syncWatermark(CRANK_LIST_INCOMPLETE_SCOPE, deviceId);
    return v > 0 ? v : null;
  } catch { return 1; }
}
