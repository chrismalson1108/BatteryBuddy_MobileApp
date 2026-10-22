/**
 * When the last fleet refresh finished. Its own module (not store.ts) so a screen can read it without
 * the store, and a test that mocks the store keeps it.
 *
 * The home tab's focus refresh uses it so that coming back to Home does not re-grade the whole fleet every
 * time (Chris, 2026-10-22: each refresh is seconds of busy JS thread on a phone, and taps wait behind it).
 * Every path that changes data - sync, pull, connect, edits, alerts - still calls refreshFleet itself.
 */
let lastFleetRefreshAt = 0;

/** The store calls this when a fleet refresh finishes successfully. */
export function noteFleetRefreshed(nowMs: number = Date.now()): void { lastFleetRefreshAt = nowMs; }

/** How long ago the last fleet refresh finished, in ms (Infinity before the first). */
export function msSinceFleetRefresh(nowMs: number = Date.now()): number {
  return lastFleetRefreshAt ? Math.max(0, nowMs - lastFleetRefreshAt) : Infinity;
}
