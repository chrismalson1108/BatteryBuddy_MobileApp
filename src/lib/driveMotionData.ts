/**
 * E60: each of a board's drives' idles (domain/driveMotion.ts) for the Drives list, read once per board.
 *
 * ⚠️ THE DRIVE SCREEN'S INPUTS, NOT AN APPROXIMATION OF THEM. driveMotion is given the fixes that are this car's
 * (lib/routeHolds attributedLocations, which the Drive screen draws its route from) and the board's link events, over
 * windows that contain every drive's own: the fixes from EDGE_S before the oldest drive to EDGE_S after the newest,
 * and the link events from LINK_LOOKBACK_S before it. driveMotion reads nothing of either outside the drive's own
 * window, so the list and the Drive screen give each drive the same idles.
 *
 * One read of each per board, not one per drive: the Drives list holds every drive of the last 30 days (lib/tripsData
 * keeps the result until an input changes, and driveMotionStamp is its part of that key).
 */
import * as DB from '../db';
import { driveMotion, EDGE_S, LINK_LOOKBACK_S, STILL_MIN_S, type DriveMotion } from '../domain/driveMotion';
import type { LogRow } from '../domain/routeAttribution';
import { attributedLocations, boardRetiredFromS } from './routeHolds';

/** Every epoch a fix or a link event can carry: the stamp covers all of them, a superset of what is read. */
const ALL_FROM_S = 0;
const ALL_TO_S = 4_102_444_800;   // 2100-01-01

/**
 * What boardDriveMotion reads besides the log, the cranks and the annotations (which lib/boardInputs already keys):
 * the board's fixes and link events, its hourly rollups (attributeFixes reads them where the log is pruned) and when
 * it left its car. Throws when any of it cannot be read - the caller then keeps nothing.
 */
export async function driveMotionStamp(dev: string): Promise<string> {
  return [
    await DB.locationStamp(dev, ALL_FROM_S, ALL_TO_S),
    await DB.linkEventStamp(dev, ALL_FROM_S, ALL_TO_S),
    await DB.rollupStamp(dev),
    String(await boardRetiredFromS(dev)),
  ].join('|');
}

/** The first index whose epoch_s is at or after `t` (rows sorted by epoch_s). */
function lowerBound(rows: readonly { epoch_s: number }[], t: number): number {
  let lo = 0, hi = rows.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (rows[m].epoch_s < t) lo = m + 1; else hi = m; }
  return lo;
}

/**
 * Each drive's idles, by trip id; a drive with none is absent. `failed` when the fixes or the link events could not
 * be read: no idle is then shown on any drive, which is the duration as it was - never a shorter one.
 *
 * @param log  the board's log as the caller read it (ascending), for the fixes' attribution
 */
export async function boardDriveMotion(
  dev: string, trips: readonly { id: string; startedAt: number; endedAt: number }[], log: readonly LogRow[],
): Promise<{ by: Record<string, DriveMotion>; failed: boolean }> {
  const by: Record<string, DriveMotion> = {};
  const long = trips.filter((t) => t.endedAt - t.startedAt >= STILL_MIN_S);
  if (!long.length) return { by, failed: false };
  const from = Math.min(...long.map((t) => t.startedAt));
  const to = Math.max(...long.map((t) => t.endedAt));
  let links: DB.LinkEventRow[];
  try { links = await DB.listLinkEvents(dev, Math.floor(from - LINK_LOOKBACK_S), Math.ceil(to + EDGE_S)); } catch { return { by, failed: true }; }
  const att = await attributedLocations(dev, Math.floor(from - EDGE_S), Math.ceil(to + EDGE_S), { log });
  if (att.failed) return { by, failed: true };
  const fixes = [...att.fixes].sort((a, b) => a.epoch_s - b.epoch_s);
  for (const t of long) {
    const own = fixes.slice(lowerBound(fixes, t.startedAt - EDGE_S), lowerBound(fixes, t.endedAt + EDGE_S + 1));
    const m = driveMotion(t, own, links);
    if (m) by[t.id] = m;
  }
  return { by, failed: false };
}
