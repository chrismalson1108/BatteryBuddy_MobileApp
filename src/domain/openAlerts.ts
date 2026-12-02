/**
 * The open alerts the UI shows, and the counts the home banner and the Alerts tab badge show (OPEN_WORK E46).
 *
 * ⚠️ WHY. `state.alerts` is every open row in SQLite (SQL_LIST_OPEN: unacknowledged, unresolved, not snoozed), and
 * the screens counted it raw:
 *  - an archived or merged vehicle's alerts stayed in the badge and the banner for good - the alert pass judges only
 *    the fleet (listVehicles), so nothing ever resolved them;
 *  - the banner showed whenever there was ANY row and then counted only `warn`, so an info row alone read
 *    "0 things to watch";
 *  - the same condition raised on two phones (or by two builds, OPEN_WORK E46 cause 6) is two rows with two ids,
 *    and was counted twice.
 * These selectors are pure over the store's own `alerts` and `fleet` (the hooks are state/alertSelectors.ts), so every
 * screen that uses them agrees, and the existing `state.alerts` stays exactly as it was for the callers that read it.
 */
import type * as DB from '../db';

export type AlertSeverity = DB.AlertRow['severity'];

const RANK: Record<AlertSeverity, number> = { critical: 0, warn: 1, info: 2 };

/** The vehicles a shown alert may belong to: the active fleet (listVehicles - not archived, not merged, not deleted). */
export function activeVehicleIds(fleet: readonly { vehicle: { id: string; archived_at?: number | null; merged_into?: string | null; deleted_at?: number | null } }[]): Set<string> {
  return new Set(fleet
    .filter((f) => f.vehicle.archived_at == null && f.vehicle.merged_into == null && f.vehicle.deleted_at == null)
    .map((f) => f.vehicle.id));
}

/**
 * Open alerts for ACTIVE vehicles only, one per (vehicle, kind) - the newest wins - sorted by severity
 * (critical, warn, info) and then newest first. An alert with no vehicle, or whose vehicle is archived, merged or
 * gone, is not shown here; it is still in the database and in `state.alerts`.
 */
export function selectOpenAlerts(
  alerts: readonly DB.AlertRow[],
  fleet: Parameters<typeof activeVehicleIds>[0],
): DB.AlertRow[] {
  const active = activeVehicleIds(fleet);
  const newest = new Map<string, DB.AlertRow>();
  for (const a of alerts) {
    if (a.vehicle_id == null || !active.has(a.vehicle_id)) continue;
    if (a.acknowledged_at != null || a.resolved_at != null) continue;
    const k = `${a.vehicle_id}\u0000${a.kind}`;
    const held = newest.get(k);
    if (!held || a.created_at > held.created_at || (a.created_at === held.created_at && a.id > held.id)) newest.set(k, a);
  }
  return [...newest.values()].sort((x, y) =>
    (RANK[x.severity] ?? 3) - (RANK[y.severity] ?? 3) || y.created_at - x.created_at || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
}

export interface AlertCounts {
  critical: number;
  warn: number;
  info: number;
  /** warn + critical: the number the home banner and the tab badge show. */
  attention: number;
}

/** Counts over selectOpenAlerts' list (deduplicated, active vehicles only). */
export function alertCounts(open: readonly DB.AlertRow[]): AlertCounts {
  const critical = open.filter((a) => a.severity === 'critical').length;
  const warn = open.filter((a) => a.severity === 'warn').length;
  const info = open.filter((a) => a.severity === 'info').length;
  return { critical, warn, info, attention: critical + warn };
}

/** The home banner's line, or null when nothing needs attention (an info alert alone shows no banner). */
export function attentionBannerText(c: AlertCounts): string | null {
  if (c.critical) return `${c.critical} need${c.critical === 1 ? 's' : ''} attention now`;
  if (c.warn) return `${c.warn} thing${c.warn === 1 ? '' : 's'} to watch`;
  return null;
}

