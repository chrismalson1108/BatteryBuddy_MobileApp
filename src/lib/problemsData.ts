/**
 * Loads the Problems & events timeline and tracks what has been seen.
 *
 * "Seen" is a per-install watermark (sync_state scope 'problems:seen', in
 * epoch milliseconds), set when the screen is opened, so Settings can say how
 * many problems are new since the last look. It is deliberately per phone:
 * reading the log on one phone must not mark it read on another.
 */
import * as DB from '../db';
import { buildTimeline, type ProblemEntry } from '../domain/problems';

/** How far back the timeline reaches. app_events itself keeps 90 days. */
export const TIMELINE_DAYS = 30;
/** The newest app_events the timeline reads. */
export const APP_EVENTS_READ = 1000;
const SEEN_SCOPE = 'problems:seen';

export async function loadTimeline(nowMs = Date.now()): Promise<ProblemEntry[]> {
  const sinceS = Math.floor(nowMs / 1000) - TIMELINE_DAYS * 86_400;
  const [events, links, devices, vehicles, reboots] = await Promise.all([
    DB.listAppEvents(APP_EVENTS_READ),
    DB.listAllLinkEvents(sinceS, 2000),
    DB.listDevices(),
    DB.listAllVehicles(),
    DB.rebootReadings(sinceS),
  ]);
  const vehicleName = new Map(vehicles.map((v) => [v.id, v.name]));
  const names = new Map<string, string>();
  const firmware = new Map<string, string | null>();
  for (const d of devices) {
    const n = (d.vehicle_id && vehicleName.get(d.vehicle_id)) || d.label;
    if (n) names.set(d.device_id, n);
    firmware.set(d.device_id, d.firmware);
  }
  const cutoffMs = sinceS * 1000;
  // ⚠️ A FULL READ MAY STOP SHORT OF THE CUTOFF. With APP_EVENTS_READ rows
  // back, older ones may exist that were not read, and a download or update
  // that a drop interrupted could be among them. routineDrops is told where
  // the read stopped and shows any drop it therefore cannot check, rather than
  // counting a check it never made as passed. Taken before the cutoff filter.
  const appEventsFromMs = events.length >= APP_EVENTS_READ
    ? events.reduce((m, e) => Math.min(m, e.epoch_ms), Infinity)
    : null;
  return buildTimeline(events.filter((e) => e.epoch_ms >= cutoffMs), links, names, firmware, reboots,
    appEventsFromMs);
}

export async function seenMs(): Promise<number> {
  return DB.syncWatermark(SEEN_SCOPE, '');
}

export async function markSeen(atMs = Date.now()): Promise<void> {
  await DB.setSyncWatermark(SEEN_SCOPE, '', atMs);
}

/**
 * Whether the page shows routine connection attempts (see isRoutineAttempt).
 * Off by default; per phone, like "seen", and kept in sync_state as 0/1.
 */
const ROUTINE_SCOPE = 'problems:show-routine';
export async function showRoutine(): Promise<boolean> {
  return (await DB.syncWatermark(ROUTINE_SCOPE, '')) === 1;
}
export async function setShowRoutine(on: boolean): Promise<void> {
  await DB.setSyncWatermark(ROUTINE_SCOPE, '', on ? 1 : 0);
}

/**
 * Whether the page shows ordinary lost connections (see routineDrops in
 * domain/problems.ts). Off by default; per phone, kept in sync_state as 0/1
 * exactly like show-routine.
 */
const DROPS_SCOPE = 'problems:show-link-lost';
export async function showLinkLost(): Promise<boolean> {
  return (await DB.syncWatermark(DROPS_SCOPE, '')) === 1;
}
export async function setShowLinkLost(on: boolean): Promise<void> {
  await DB.setSyncWatermark(DROPS_SCOPE, '', on ? 1 : 0);
}
