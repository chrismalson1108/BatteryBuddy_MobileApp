/**
 * Fleet ordering, pulled out of store.ts so it can be unit-tested without that module's native
 * dependencies (SQLite, BLE, Supabase).
 */

import { lastUpdatedAt, type FreshnessInput } from '../domain/syncHealth';

/**
 * Most recently updated first (Chris, 2026-10-22) - the same timestamp the card's "Updated ..." caption
 * reads from (lastUpdatedAt), so the order on screen matches what it says. A vehicle that has never synced has
 * none and sorts last rather than tying for the top. Sorts in place and returns the list.
 */
export function sortFleet<T extends FreshnessInput>(summaries: T[], nowS: number = Math.floor(Date.now() / 1000)): T[] {
  const updatedAt = (s: T) => lastUpdatedAt(s, nowS);
  summaries.sort((a, b) => (updatedAt(b) ?? -Infinity) - (updatedAt(a) ?? -Infinity));
  return summaries;
}
