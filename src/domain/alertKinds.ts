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
  crank_weak: true, no_start: true, parasitic_drain: true, alternator_low: true,
  alternator_high: true, device_silent: true, battery_age: true, temperature_extreme: true,
  sensor_fault: true, alternator_fault: true, device_unstable: true, rin_jump: true, temp_sensor_fault: true,
  agm_undercharge: true,
};

export const EVALUATED_ALERT_KINDS: readonly AlertKind[] = Object.keys(EVALUATED) as AlertKind[];
