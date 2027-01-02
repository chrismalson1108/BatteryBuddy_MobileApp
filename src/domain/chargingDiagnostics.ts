/**
 * What a drive says about the charging system, from the monitor's diagnostics
 * frame (firmware 0.50.0, device/diag.ts): alerts, report lines, and the spans to
 * mark on a voltage chart.
 *
 * ⚠️ THE MONITOR'S LINES AND alerts.ts MUST NOT CONTRADICT EACH OTHER. The
 * monitor judges a whole drive it recorded with no phone there; alerts.ts judges
 * live telemetry. Both lower the "low" line by 18 mV per degC above 25 (rule R4,
 * from this fleet's hot drives). The monitor's low line starts at 13.4 V and
 * alerts.ts's at ALTERNATOR_OK.min (13.6 V); the monitor's high line is 14.8 V
 * and alerts.ts's OVERCHARGE_VOLTAGE is 15.0 V. The frame carries the mean, the
 * board temperature and the seconds at 15.0 V, so alerts.ts's own lines can be
 * applied to it: lowLineV() and the figures below take the base as an argument.
 *
 * ⚠️ PROVISIONAL: no faulty charging system has been recorded.
 *
 * ⚠️ ONLY A DRIVE THAT BEGAN WITH A START THE MONITOR SAW IS JUDGED (`seq` not
 * null). To the monitor a battery charger on a parked car looks like an
 * alternator: both hold the battery at 13.2 V or more. A maintainer floating at
 * 13.3 V would be "charging voltage low" on a car that was never started. The
 * firmware sets no flag on such a block (ChargeDiag.h, judge); driveFindings()
 * returns nothing for one whatever its flags say, and chargingReport() says what
 * it is. chargingSpans() works on logged rows and cannot know: give it only the
 * rows of a drive the app knows began with a start.
 *
 * ⚠️ A DRIVE THE MONITOR RESTARTED IN IS PARTIAL (DriveFlag.PARTIAL). The block has
 * the start's number but only what came after the restart. Its charge acceptance
 * is not measured (the monitor no longer knows when charging began) and it is
 * never called "not charging" (how long it charged before the restart is not
 * known). Its other findings describe the stretch they were measured over and
 * stand. chargingReport() says so; do not print amps10 or ah300 for one.
 *
 * Pure: no database, no clock, no React.
 */
import { CHARGING_VOLTS } from '../device/contract';
import { DriveFlag, type DriveDiag } from '../device/diag';
import type { Finding } from './startDiagnostics';

export const GOOD_MIN_V = 13.4;
export const HIGH_V = 14.8;
export const RIPPLE_MV = 250;
export const SAG_V = 13.0;
export const SAG_A = -10;
const TEMP_SLOPE = 0.018, TEMP_REF_C = 25, LOW_FLOOR_MIN_V = 13.0, HIGH_CEIL_MAX_V = 15.3;
/** Ripple on the monitor's four healthy reference starts, mV: the median of 16 ms windows. */
export const HEALTHY_RIPPLE_MV = { from: 84, to: 161 } as const;

/** The mean a drive's charging must reach. No allowance below 25 degC. `base` is 13.4 for the monitor's own line. */
export function lowLineV(tempC: number | null, base: number = GOOD_MIN_V): number {
  const drop = tempC != null && Number.isFinite(tempC) && tempC > TEMP_REF_C ? TEMP_SLOPE * (tempC - TEMP_REF_C) : 0;
  return Math.max(LOW_FLOOR_MIN_V, base - drop);
}
/** At or over this for a minute at a stretch is "high". A cold regulator charges higher on purpose. */
export function highLineV(tempC: number | null, base: number = HIGH_V): number {
  const rise = tempC != null && Number.isFinite(tempC) && tempC < TEMP_REF_C ? TEMP_SLOPE * (TEMP_REF_C - tempC) : 0;
  return Math.min(HIGH_CEIL_MAX_V, base + rise);
}

const mins = (s: number) => (s < 90 ? `${Math.round(s)} s` : `${Math.round(s / 60)} min`);

/** Did this block begin with a start the monitor saw? Without one it is measured, never judged. */
export function driveJudged(d: DriveDiag): boolean {
  return d.seq != null;
}

/** Did the monitor restart during this drive? Then the block holds only what came after the restart. */
export function drivePartial(d: DriveDiag): boolean {
  return (d.flags & DriveFlag.PARTIAL) !== 0;
}

/** The findings worth an alert. Empty for a healthy drive, and for charging with no start seen. */
export function driveFindings(v: string, d: DriveDiag): Finding[] {
  const out: Finding[] = [];
  if (!driveJudged(d)) return out;
  if (d.flags & DriveFlag.VOLT_HIGH) {
    out.push({
      kind: 'alternator_high', severity: 'critical',
      title: `${v}: charging voltage too high`,
      body: `On the last drive the charging voltage stayed at ${highLineV(d.boardTempC).toFixed(1)} V or more for over a minute (highest ${d.maxV != null ? d.maxV.toFixed(2) : '?'} V, ${mins(d.highS)} at ${HIGH_V} V or more). A regulator fault at this level overcharges the battery.`,
    });
  }
  // Never of a partial drive: the monitor does not set it on one, and an older block is not trusted to.
  if (d.flags & DriveFlag.NOT_CHARGING && !drivePartial(d)) {
    out.push({
      kind: 'alternator_fault', severity: 'warn',
      title: `${v}: the battery was not being charged`,
      body: `For ${mins(d.notChargingS)} after the last start the battery supplied the car and the voltage never reached 13.2 V. Either the alternator is not charging, or the engine was off with the ignition left on: the monitor cannot always tell these apart.`,
    });
  } else if (d.flags & DriveFlag.VOLT_LOW && d.meanV != null) {
    out.push({
      kind: 'alternator_low', severity: 'warn',
      title: `${v}: charging voltage was low`,
      body: `Over ${mins(d.chargingS)} of charging on the last drive the voltage averaged ${d.meanV.toFixed(2)} V, under the ${lowLineV(d.boardTempC).toFixed(2)} V expected${d.boardTempC != null ? ` with the monitor at ${d.boardTempC} °C` : ''}. A weak alternator or a slipping belt does this. So does a car that lowers its charging on purpose to save fuel.`,
    });
  }
  if (d.flags & DriveFlag.RIPPLE && d.rippleMv != null) {
    out.push({
      kind: 'alternator_ripple', severity: 'warn',
      title: `${v}: the alternator's output is rough`,
      body: `On the last drive the charging voltage moved ${d.rippleMv.toFixed(0)} mV within a sixtieth of a second, as a typical figure for the whole drive (${HEALTHY_RIPPLE_MV.from}-${HEALTHY_RIPPLE_MV.to} mV is usual on this monitor). A failed alternator diode or a damaged stator winding does this.`,
    });
  }
  if (d.flags & DriveFlag.SAG) {
    out.push({
      kind: 'alternator_sag', severity: 'warn',
      title: `${v}: the alternator did not keep up`,
      body: `On the last drive the voltage fell to ${d.sagMinV != null ? d.sagMinV.toFixed(2) : 'under 13'} V for ${mins(d.sagS)} while the battery, not the alternator, supplied the car, with the alternator still turning. A slipping belt or a weak alternator does this under a heavy electrical load.`,
    });
  }
  return out;
}

/** The lines of a charging report, healthy or not. */
export function chargingReport(d: DriveDiag): string[] {
  const out: string[] = [];
  const judged = driveJudged(d);
  const partial = drivePartial(d);
  if (!judged) out.push('No engine start was recorded before this: a battery charger, or a start the monitor did not see. The figures are shown, not judged.');
  if (partial) out.push('The monitor restarted during this drive. These figures cover only the part after the restart.');
  out.push(`Charging for ${mins(d.chargingS)}${d.notChargingS ? `, and ${mins(d.notChargingS)} running without charging` : ''}.`);
  if (d.meanV != null) {
    // "Expected at least" is what an alternator should reach: not said of a charger.
    out.push(`Charging voltage: ${d.meanV.toFixed(2)} V on average, ${d.maxV != null ? d.maxV.toFixed(2) : '?'} V at most${d.boardTempC != null ? `, monitor at ${d.boardTempC} °C` : ''}.${judged ? ` Expected at least ${lowLineV(d.boardTempC).toFixed(2)} V.` : ''}`);
    out.push(`Time under ${GOOD_MIN_V} V: ${mins(d.underS)}. Time at ${HIGH_V} V or more: ${mins(d.highS)}.`);
  }
  if (d.toGoodS != null) out.push(`The alternator reached ${GOOD_MIN_V} V ${d.toGoodS.toFixed(1)} s after the start was recorded.`);
  out.push(d.rippleMv != null ? `Ripple: ${d.rippleMv.toFixed(0)} mV and ${d.rippleA != null ? d.rippleA.toFixed(1) : '?'} A, typical within a sixtieth of a second (limit ${RIPPLE_MV} mV).`
    : 'Ripple: not measured (under 30 s of charging).');
  out.push(partial ? 'Charge acceptance: not measured (the monitor restarted during this drive).'
    : d.amps10 != null
    ? `Charge acceptance: ${d.amps10.toFixed(1)} A after 10 s${d.amps60 != null ? `, ${d.amps60.toFixed(1)} A after 1 min` : ''}${d.amps300 != null ? `, ${d.amps300.toFixed(1)} A after 5 min` : ''}; ${d.ah300.toFixed(2)} Ah back in the first 5 min.`
    : 'Charge acceptance: not measured (charging lasted under 10 s).');
  out.push(d.sagS ? `Voltage sag under load: ${mins(d.sagS)}, down to ${d.sagMinV != null ? d.sagMinV.toFixed(2) : '?'} V.` : 'Voltage sag under load: none.');
  return out;
}

export type ChargingSpanKind = 'low' | 'high' | 'sag';
/** A stretch of a voltage chart to shade, in the rows' own seconds. */
export interface ChargingSpan { fromS: number; toS: number; kind: ChargingSpanKind; label: string }

/** One logged row, as far as this needs it (samples: epoch_s, volts, amps, temp_c). */
export interface ChargingRow { epoch_s: number; volts: number | null; amps: number | null; temp_c?: number | null }

/**
 * The stretches of a drive's logged rows to shade on a voltage chart: charging
 * (13.2 V or more) but under the low line, at or over the high line, or under
 * 13.0 V with more than 10 A out. Rows are 10 s apart while the engine runs, so
 * a span is good to about 10 s; `gapS` is how far apart two rows may be and
 * still join.
 * ⚠️ Rows of a DRIVE: a battery charger on a parked car is "charging but under
 * the low line" too. The caller decides what a drive is; this cannot.
 */
export function chargingSpans(rows: readonly ChargingRow[], gapS = 30): ChargingSpan[] {
  const out: ChargingSpan[] = [];
  const kindOf = (r: ChargingRow): ChargingSpanKind | null => {
    if (r.volts == null || !Number.isFinite(r.volts)) return null;
    const t = r.temp_c ?? null;
    if (r.volts >= highLineV(t)) return 'high';
    if (r.volts < SAG_V && r.amps != null && r.amps < SAG_A) return 'sag';
    if (r.volts >= CHARGING_VOLTS && r.volts < lowLineV(t)) return 'low';
    return null;
  };
  const LABEL: Record<ChargingSpanKind, string> = { low: 'Charging voltage low', high: 'Charging voltage high', sag: 'Battery carrying the load' };
  let cur: ChargingSpan | null = null;
  for (const r of rows) {
    const k = kindOf(r);
    if (cur && (k !== cur.kind || r.epoch_s - cur.toS > gapS)) { out.push(cur); cur = null; }
    if (k) {
      if (cur) cur.toS = r.epoch_s;
      else cur = { fromS: r.epoch_s, toS: r.epoch_s, kind: k, label: LABEL[k] };
    }
  }
  if (cur) out.push(cur);
  return out;
}
