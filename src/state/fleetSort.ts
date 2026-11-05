/**
 * Fleet ordering, pulled out of store.ts so it can be unit-tested without that module's native
 * dependencies (SQLite, BLE, Supabase).
 */

import { lastUpdatedAt, type FreshnessInput } from '../domain/syncHealth';

/** The fields boardOf and summaryForBoard read. */
interface BoardHolder {
  device?: { device_id: string } | null;
  movedBoard?: { deviceId: string } | null;
}

/** Whose records this vehicle's screens read: the board on it, else the board its battery recorded on before it moved on. */
export function boardOf(s: BoardHolder | null | undefined): string | null {
  return s?.device?.device_id ?? s?.movedBoard?.deviceId ?? null;
}

/**
 * The vehicle a board's records belong to on screen. The vehicle it is paired to first, so a board that moved reads as the
 * car it is on now wherever both are in the fleet; else the one it left, so its history still has a name and a battery.
 */
export function summaryForBoard<T extends BoardHolder>(fleet: readonly T[], deviceId: string | null | undefined): T | undefined {
  if (!deviceId) return undefined;
  return fleet.find((f) => f.device?.device_id === deviceId) ?? fleet.find((f) => f.movedBoard?.deviceId === deviceId);
}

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
