/**
 * Whether the data a screen shows is as fresh as it looks (Luke-feedback audit
 * #26).
 *
 * ⚠️ last_seen_at IS WRITTEN AT CONNECT, NOT ONLY AFTER A SYNC. So a connect
 * followed by a failed download still read "Updated just now", and a failed
 * automatic sync was shown nowhere but the zero-cranks empty state - a vehicle
 * with older cranks and a sync failing every two minutes looked entirely
 * normal. The store records when each board's last sync succeeded and when
 * one last failed (sync_state rows 'device:sync_ok_at' / 'device:sync_failed_at');
 * this turns the pair into the line a screen shows, or null when the newest
 * attempt succeeded.
 */
export interface SyncHealth {
  /** When a sync of this board last completed, epoch s, or null if unknown. */
  okAt: number | null;
  /** When a sync of this board last failed, epoch s, or null if never. */
  failedAt: number | null;
}

export const SYNC_OK_SCOPE = 'device:sync_ok_at';
export const SYNC_FAILED_SCOPE = 'device:sync_failed_at';

/** "just now", "5m ago", "3h ago", "2d ago". */
export function ago(epochS: number, nowS: number): string {
  const s = nowS - epochS;
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

/** A board clock this far ahead of the phone is not evidence of anything newer (the log clock has stepped before). */
const FUTURE_SKEW_S = 300;

/** The fields lastUpdatedAt reads; VehicleSummary has them all. */
export interface FreshnessInput {
  syncHealth?: { okAt: number | null } | null;
  lastSample?: { epoch_s: number } | null;
  device?: { last_seen_at: number | null } | null;
}

/**
 * When this car's data was last current: the newest reading this device holds, which every device that has synced
 * holds too.
 *
 * ⚠️ okAt ALONE IS ONE PHONE'S STORY (Chris, 2026-11-04). It is a local row written only when this phone
 * finishes its own Bluetooth sync, so with the car feeding the cloud through someone else's phone the card read
 * "Updated 6d ago" beside a charge "as of 15 min ago". A family has several phones and several vehicles.
 *
 * ⚠️ E46: AND SO IT NO LONGER COMPETES WITH THE READINGS. It was the later of okAt and the newest reading, so the
 * phone that synced over Bluetooth said "just now" while the iPad, holding exactly the same rows from the cloud, said
 * "12m ago". The newest synced sample is shared evidence - the same on every device that holds the same rows - so two
 * devices show the same age. okAt and failedAt still drive "Last sync failed" (staleSyncLine / staleSyncShort): that
 * one is a true fact about THIS device. Only a board with no reading at all on this device falls back: to this
 * device's own last good sync, then to last_seen_at - which is written at connect, before any data arrives, so it is
 * never preferred to a completed sync (audit #26).
 */
export function lastUpdatedAt(s: FreshnessInput, nowS: number): number | null {
  const usable = (x: number | null | undefined): x is number =>
    x != null && Number.isFinite(x) && x > 0 && x <= nowS + FUTURE_SKEW_S;
  const newest = s.lastSample?.epoch_s;
  if (usable(newest)) return newest;
  const ok = s.syncHealth?.okAt;
  if (usable(ok)) return ok;
  const seen = s.device?.last_seen_at;
  return usable(seen) ? seen : null;
}

/**
 * ⚠️ A LIVE FRAME IS A READING (E46). Samples are written only at a board sync, so on a car not synced for a day the
 * stored newest reading is old while the monitor streams: the status said "No recent readings · Last data 2 days ago"
 * beside a "Live" chip. While THIS device holds the link to the car's own board, the receipt time of its newest frame
 * is a reading, on the vehicle screen and on My Vehicles alike. ⚠️ ONLY A FRAME WITH A VOLTAGE: a board whose ADC does
 * not answer streams frames that measure nothing, and they must not make old data current. Seconds (receivedAt is the
 * phone's own clock, so no skew guard), or null when the frame is not a reading. The caller decides whose board it is.
 */
export function liveReadingS(frame: { volts: number | null; receivedAt: number } | null | undefined): number | null {
  if (!frame || frame.volts == null || !Number.isFinite(frame.volts) || !Number.isFinite(frame.receivedAt)) return null;
  return Math.floor(frame.receivedAt / 1000);
}

/** The newer of two reading times, either of which may be absent (null, undefined or not finite). */
export function newerReadingS(a: number | null | undefined, b: number | null | undefined): number | null {
  const ok = (x: number | null | undefined): x is number => x != null && Number.isFinite(x);
  if (ok(a) && ok(b)) return Math.max(a, b);
  return ok(a) ? a : ok(b) ? b : null;
}

/**
 * True when this board's most recent sync attempt failed and nothing newer has reached this phone since.
 * ⚠️ newestDataAt: another phone's readings arriving after the failure supersede it, or the card says
 * "Last sync failed 6d ago" about a car whose data is minutes old.
 */
export function lastSyncFailed(h: SyncHealth | null | undefined, newestDataAt?: number | null): h is SyncHealth & { failedAt: number } {
  if (!h?.failedAt) return false;
  if (h.okAt != null && h.okAt >= h.failedAt) return false;
  return !(newestDataAt != null && newestDataAt >= h.failedAt);
}

/** The short form, for the fleet card beside "Updated ...": null unless the last attempt failed. */
export function staleSyncShort(h: SyncHealth | null | undefined, nowS: number, newestDataAt?: number | null): string | null {
  return lastSyncFailed(h, newestDataAt) ? `Last sync failed ${ago(h.failedAt, nowS)}` : null;
}

/** The caption for a board whose most recent sync attempt failed, else null. */
export function staleSyncLine(h: SyncHealth | null | undefined, nowS: number, newestDataAt?: number | null): string | null {
  if (!lastSyncFailed(h, newestDataAt)) return null;
  const newerThanSync = newestDataAt != null && (h.okAt == null || newestDataAt > h.okAt);
  return `Last sync failed ${ago(h.failedAt, nowS)} - `
    + (newerThanSync ? `the newest data on this phone is from ${ago(newestDataAt as number, nowS)}.`
      : h.okAt != null ? `data shown is from the last good sync, ${ago(h.okAt, nowS)}.` : 'data shown may be out of date.');
}
