/**
 * Every alert kind THIS build evaluates (domain/alerts.ts AlertKind), as a runtime list.
 *
 * ⚠️ E46: resolveMissingAlerts CLOSES ONLY THESE. It closed every open alert of a vehicle whose kind the pass did not
 * raise or keep - including kinds this build has never heard of. On 2026-11-24..26 a JS 80 phone closed JS 81's
 * agm_undercharge (a kind added in 81) on every pass, the JS 81 phone raised it again, and the two phones raised and
 * resolved each other's alerts 34 times. A kind this build does not evaluate is another build's to close.
 *
 * A Record over AlertKind, so adding a kind to the union without adding it here is a compile error.
 */
import type { AlertKind } from './alerts';

const EVALUATED: Record<AlertKind, true> = {
  soh_replace: true, soh_watch: true, soc_low: true, soc_critical: true,
  crank_weak: true, no_start: true, alternator_low: true,
  alternator_high: true, device_silent: true, battery_age: true, temperature_extreme: true,
  sensor_fault: true, alternator_fault: true, device_unstable: true, rin_jump: true, temp_sensor_fault: true,
  agm_undercharge: true,
};

export const EVALUATED_ALERT_KINDS: readonly AlertKind[] = Object.keys(EVALUATED) as AlertKind[];

/**
 * Kinds THIS build used to raise and now never does (E52). Not AlertKinds, so nothing can raise one.
 *
 * ⚠️ A RETIRED KIND IS CLOSED AND HIDDEN, NOT LEFT OPEN. Rows of it may already be open on phones and in the cloud
 * `alerts` table. Left alone they would sit open for good: no pass raises the kind, so nothing would ever resolve
 * it, and the E46 rule above (close only what this build evaluates) would keep them. This build KNOWS the kind and
 * knows its condition is never true any more, so:
 *  - resolveMissingAlerts closes it (db/index.ts: evaluated kinds plus these), on the next alert pass for the
 *    vehicle; the resolution reaches the cloud row on the next sync (resolved_at is merged by MIN, one-way);
 *  - the screens never show it (withoutRetiredAlerts: state.alerts, the Alerts tab including Show all, and
 *    openAlerts.selectOpenAlerts), so a vehicle the pass never judges (no monitor) or a row an older build raises
 *    again shows nothing either.
 * The database keeps the rows (DB.listAlerts is unfiltered), so the sync still carries the resolution and the
 * export still records what was raised and when it cleared.
 *
 * parasitic_drain (Chris, 2026-12-05: "The idle current draw should also be removed since we cannot measure that
 * effectively"): it accused the car from a parked current whose zero offset is the size of the draw.
 *
 * ⚠️ A RETIRED ID STAYS RETIRED. Every build carrying this list closes rows of the kind on every pass, so a later
 * parked-draw alert (after a cable-off zero and a temperature model, say) must use a NEW kind id: one that reused
 * 'parasitic_drain' would have its rows closed by every phone still on this build.
 */
export const RETIRED_ALERT_KINDS: readonly string[] = ['parasitic_drain'];

export function isRetiredAlertKind(kind: string): boolean {
  return RETIRED_ALERT_KINDS.includes(kind);
}

/** The rows a screen may show: every row but a retired kind's. */
export function withoutRetiredAlerts<R extends { kind: string }>(rows: readonly R[]): R[] {
  return rows.filter((r) => !isRetiredAlertKind(r.kind));
}
