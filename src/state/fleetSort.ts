/**
 * Fleet ordering, pulled out of store.ts so it can be unit-tested without that module's native
 * dependencies (SQLite, BLE, Supabase).
 */

/** Just the fields sortFleet reads - the full shape (VehicleSummary) lives in ./store. */
interface Rankable {
  syncHealth?: { okAt: number | null } | null;
  device?: { last_seen_at: number | null } | null;
}

/**
 * Most recently updated first (Chris, 2026-10-22) - the same timestamp the card's "Updated …" caption
 * reads from (syncHealth.okAt, else device.last_seen_at), so the order on screen matches what it says.
 * A vehicle that has never synced has neither and sorts last rather than tying for the top. Sorts in
 * place and returns the list.
 */
export function sortFleet<T extends Rankable>(summaries: T[]): T[] {
  const updatedAt = (s: Rankable) => s.syncHealth?.okAt ?? s.device?.last_seen_at ?? null;
  summaries.sort((a, b) => (updatedAt(b) ?? -Infinity) - (updatedAt(a) ?? -Infinity));
  return summaries;
}
