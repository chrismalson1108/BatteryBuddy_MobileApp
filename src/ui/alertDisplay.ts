/**
 * How an alert reads at Glance (E46 spec A.8.7, B.5): the severity words, the headline, "What to do", and the
 * presentation grouping. The alert itself (its title and body, written by src/domain/alerts.ts) is never changed: the
 * domain title is the first line inside Details, and the body is Details.
 *
 * ⚠️ "WHAT TO DO" IS ADVICE, NEVER A MEASUREMENT. The measured claim stays in the alert's body. No line promises an
 * outcome or states a figure.
 */
import { isNewBatteryRatedAlert, type AlertKind } from '../domain/alerts';
import { alertHeadline, GLANCE_TITLE, isOpenAlert, NEW_BATTERY_WHAT_TO_DO, type StatusAlert } from '../domain/batteryStatus';
import type { Tone } from './theme';

export { alertHeadline, GLANCE_TITLE, NEW_BATTERY_WHAT_TO_DO };

export type AlertSeverity = 'info' | 'warn' | 'critical';

export const SEVERITY_WORDS: Readonly<{ critical: 'Needs attention'; warn: 'Check soon'; info: 'Note' }> = Object.freeze({
  critical: 'Needs attention', warn: 'Check soon', info: 'Note',
});

/** critical bad, warn watch, info neutral. */
export function severityTone(s: AlertSeverity): Tone {
  return s === 'critical' ? 'bad' : s === 'warn' ? 'watch' : 'neutral';
}

/**
 * The A.8.7 map. ⚠️ TOTAL OVER AlertKind: a new kind fails tsc here until it has a line, so the card's fallback
 * ("Open Details for what this means.") is only ever for a kind added outside this type.
 */
export const WHAT_TO_DO: Readonly<Record<AlertKind, string>> = Object.freeze({
  soh_replace: 'Have the battery tested, and plan to replace it.',
  soh_watch: 'No action needed yet. Health is re-measured at engine starts that can be measured cleanly.',
  parasitic_drain: 'Something may be drawing power while the car is parked. Check lights, chargers and accessories.',
  rin_jump: 'Check that the battery terminals are clean and tight, and watch the next few starts.',
  crank_weak: 'Watch the next few starts. If starting gets harder, have the battery tested.',
  no_start: 'If the car won\'t start, the battery may need charging or testing.',
  alternator_low: 'Have the charging system checked soon.',
  alternator_fault: 'Have the charging system checked soon.',
  alternator_high: 'Have the charging system checked. Too high a voltage can damage the battery.',
  device_silent: 'Check that the monitor is still connected and the car has been used.',
  sensor_fault: 'This is about the monitor, not the battery. See Details.',
  temp_sensor_fault: 'This is about the monitor, not the battery. See Details.',
  device_unstable: 'This is about the monitor, not the battery. See Details.',
  soc_low: 'Drive for half an hour or more, or put it on a charger.',
  soc_critical: 'Charge it soon, with a long drive or a charger.',
  agm_undercharge: 'Your car may not be fully charging this AGM battery. A full charge on a charger set to AGM is the way to check.',
  temperature_extreme: 'This is the monitor\'s own temperature, which runs a few degrees warmer than the air around it. It is not the battery\'s.',
  battery_age: 'Batteries are usually replaced every 3 to 5 years. Its health readings say more than its age.',
});

/** The card's line when a kind has no entry (only a kind added outside AlertKind): a card never says nothing. */
export const WHAT_TO_DO_FALLBACK = 'Open Details for what this means.';

export function whatToDo(kind: string): string | null {
  return Object.prototype.hasOwnProperty.call(WHAT_TO_DO, kind) ? WHAT_TO_DO[kind as AlertKind] : null;
}

/**
 * The card's "What to do" for one alert: the label check for a new battery graded on its rating (never "plan to replace
 * it": alerts.ts newBatteryWording), else its kind's line, else the fallback.
 */
export function alertToDo(a: { kind: string; title: string }): string {
  return isNewBatteryRatedAlert(a) ? NEW_BATTERY_WHAT_TO_DO : whatToDo(a.kind) ?? WHAT_TO_DO_FALLBACK;
}

const RANK: Readonly<Record<AlertSeverity, number>> = { critical: 3, warn: 2, info: 1 };
const rankOf = (s: string) => RANK[s as AlertSeverity] ?? 0;
const worstOf = (rows: readonly { severity: AlertSeverity }[]): AlertSeverity | null =>
  rows.reduce<AlertSeverity | null>((w, r) => (w == null || rankOf(r.severity) > rankOf(w) ? r.severity : w), null);
/** Most severe first, then newest. */
const bySeverityThenNewest = (a: StatusAlert, b: StatusAlert) => rankOf(b.severity) - rankOf(a.severity) || b.created_at - a.created_at;

type AlertRow = StatusAlert & { id: string; body: string | null };
export interface AlertGroup<R extends AlertRow = AlertRow> {
  /** null: the final "Other vehicles" group, rows whose vehicle is not in the fleet. */
  vehicleId: string | null;
  name: string;
  /** The most severe severity in the group (the closed "Other vehicles" row names it, because a closed row still shows bad news). */
  worst: AlertSeverity | null;
  items: { row: R; earlier: number }[];
}

/** The final group's name. */
export const OTHER_VEHICLES = 'Other vehicles';

/**
 * Presentation only: groups by vehicle in fleet order; within a group, most severe then newest. Rows with the same
 * vehicle and kind collapse into one card that shows the MOST SEVERE row of them, then the newest, with `earlier`
 * counting the rest. ⚠️ NEVER THE NEWEST ALONE: a newer warn must not hide an older critical of the same kind. Rows
 * whose vehicle is not in `fleet` go to a last group (vehicleId null, 'Other vehicles') carrying its worst severity.
 */
export function groupAlerts<R extends AlertRow>(
  alerts: readonly R[],
  fleet: readonly { vehicle: { id: string; name: string } }[],
): AlertGroup<R>[] {
  const collapse = (rows: readonly R[]): { row: R; earlier: number }[] => {
    const byKind = new Map<string, R[]>();
    for (const r of rows) {
      const k = `${r.vehicle_id ?? ''}\u0000${r.kind}`;
      const list = byKind.get(k);
      if (list) list.push(r); else byKind.set(k, [r]);
    }
    return [...byKind.values()]
      .map((list) => {
        const sorted = [...list].sort(bySeverityThenNewest);
        return { row: sorted[0], earlier: sorted.length - 1 };
      })
      .sort((a, b) => bySeverityThenNewest(a.row, b.row));
  };
  const inFleet = new Set(fleet.map((f) => f.vehicle.id));
  const groups: AlertGroup<R>[] = [];
  for (const f of fleet) {
    const rows = alerts.filter((a) => a.vehicle_id === f.vehicle.id);
    if (!rows.length) continue;
    groups.push({ vehicleId: f.vehicle.id, name: f.vehicle.name, worst: worstOf(rows), items: collapse(rows) });
  }
  const others = alerts.filter((a) => a.vehicle_id == null || !inFleet.has(a.vehicle_id));
  if (others.length) groups.push({ vehicleId: null, name: OTHER_VEHICLES, worst: worstOf(others), items: collapse(others) });
  return groups;
}

/**
 * For the home banner and the tab badge: open warn/critical rows of vehicles in `fleet` only. Info rows never count.
 * `badge` is the number of such rows; the vehicle counts count each vehicle once, by its worst open row.
 */
export function attentionCounts(alerts: readonly StatusAlert[], fleet: readonly { vehicle: { id: string } }[], nowS: number):
  { criticalVehicles: number; warnVehicles: number; badge: number; anyCritical: boolean } {
  const inFleet = new Set(fleet.map((f) => f.vehicle.id));
  const open = alerts.filter((a) => a.vehicle_id != null && inFleet.has(a.vehicle_id) && isOpenAlert(a, nowS)
    && (a.severity === 'warn' || a.severity === 'critical'));
  const worst = new Map<string, AlertSeverity>();
  for (const a of open) {
    const w = worst.get(a.vehicle_id!);
    if (w == null || rankOf(a.severity) > rankOf(w)) worst.set(a.vehicle_id!, a.severity);
  }
  const ws = [...worst.values()];
  const criticalVehicles = ws.filter((s) => s === 'critical').length;
  return { criticalVehicles, warnVehicles: ws.length - criticalVehicles, badge: open.length, anyCritical: criticalVehicles > 0 };
}
