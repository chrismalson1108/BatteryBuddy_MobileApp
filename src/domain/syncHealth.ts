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

/** True when this board's most recent sync attempt failed. */
export function lastSyncFailed(h: SyncHealth | null | undefined): h is SyncHealth & { failedAt: number } {
  return !!h?.failedAt && !(h.okAt != null && h.okAt >= h.failedAt);
}

/** The short form, for the fleet card beside "Updated ...": null unless the last attempt failed. */
export function staleSyncShort(h: SyncHealth | null | undefined, nowS: number): string | null {
  return lastSyncFailed(h) ? `Last sync failed ${ago(h.failedAt, nowS)}` : null;
}

/** The caption for a board whose most recent sync attempt failed, else null. */
export function staleSyncLine(h: SyncHealth | null | undefined, nowS: number): string | null {
  if (!lastSyncFailed(h)) return null;
  return `Last sync failed ${ago(h.failedAt, nowS)} - `
    + (h.okAt != null ? `data shown is from the last good sync, ${ago(h.okAt, nowS)}.` : 'data shown may be out of date.');
}
