/**
 * The qualified inputs the alert pass hands evaluateAlerts (B4.4, amendment
 * C6: the alert-context block of store.ts runAlertPass builds them through
 * these pure functions, and the alert replay builds them the same way).
 *
 *  - chargeAlertInputs: the Charge figure's qualifier, computed EXACTLY as the
 *    home card computes it ((tabs)/index.tsx, from the same VehicleSummary
 *    fields), plus the upper edge of a phone count withheld only for width
 *    (the B1.6 hand-off: alerts.ts chargeCeiling).
 *  - parkedForAlert: parkedDraw over the latest RawState read's OPEN park
 *    (TEM-5), with the log rows from park.fromS - FROZEN_LOOK_S carrying
 *    their volts, so frozenRuns' engine rule applies (B3.4 hand-off).
 *  - openTempSensorFault: the open TEMP_FROZEN / TEMP_STUCK_REPORTED /
 *    TEMP_ABSENT annotation behind temp_sensor_fault (TEM-2).
 *
 * Every piece fails closed to "no input": an absent input can only leave the
 * alert to today's rule (D51), never invent one.
 */

import { Chemistry } from '../device/contract';
import { chargeFigure, type SocState } from './estimation';
import { phoneCountQualified, stopForReading, type ChargeInputs } from './socCharge';
import { FROZEN_LOOK_S } from './frozenTemp';
import { parkedDrawFromRead, type ParkRead, type ParkedDraw, type ParkTempRow } from './parasitic';
import type { DqAnnotation } from './dataQuality';
import type { Qualified } from './qualifier';
import { countCeilingPct } from './alerts';

const finite = (x: number | null | undefined): x is number => x != null && Number.isFinite(x);

/** The VehicleSummary fields the home card's chargeFigure call reads (store.ts VehicleSummary). */
export interface ChargeSummaryInputs {
  socState: SocState | null;
  lastSample: { epoch_s: number; volts: number | null; amps: number | null; temp_c: number | null } | null;
  lastRest?: { epochS: number; volts: number; tempC: number | null; restedS?: number | null; drivenSince?: boolean } | null;
  tempValid?: boolean;
  chargeInputs?: ChargeInputs | null;
  battery: { chemistry?: number | null; rated_ah?: number | null; rated_cca?: number | null } | null;
  /** The home card passes `{deviceId}` as the calibration when fleetCharge built none. */
  deviceId?: string | null;
}

/**
 * The displayed Charge figure's qualifier and the withheld count's ceiling.
 * `charge` is chargeFigure(...).q with the home card's arguments, verbatim
 * ((tabs)/index.tsx VehicleCard). `chargeCeiling` is countCeilingPct over the
 * phone count's own qualifier, only when the count is anchored and withheld
 * for width alone.
 */
export function chargeAlertInputs(s: ChargeSummaryInputs, nowS: number): { charge: Qualified | null; chargeCeiling: { hiPct: number } | null } {
  const ci = s.chargeInputs ?? null;
  const chem = (s.battery?.chemistry ?? Chemistry.Flooded) as Chemistry;
  let charge: Qualified | null = null;
  try {
    const f = chargeFigure({
      socState: s.socState,
      reading: s.lastSample
        ? { epochS: s.lastSample.epoch_s, volts: s.lastSample.volts, amps: s.lastSample.amps, tempC: s.lastSample.temp_c, tempValid: s.tempValid !== false }
        : null,
      stopS: s.lastSample ? stopForReading(ci?.stop, s.lastSample.epoch_s) : null,
      board: ci?.board ?? null,
      lastRest: s.lastRest
        ? { volts: s.lastRest.volts, tempC: s.lastRest.tempC, ageS: nowS - s.lastRest.epochS,
            restedS: s.lastRest.restedS ?? null, drivenSince: s.lastRest.drivenSince === true }
        : null,
      chemistry: chem,
      nowS,
      battery: s.battery,
      cal: ci?.cal ?? (s.deviceId ? { deviceId: s.deviceId } : null),
    });
    charge = f.q ?? null;
  } catch { charge = null; }
  let chargeCeiling: { hiPct: number } | null = null;
  const c = s.socState?.count;
  if (s.socState && c?.anchored && finite(c.soc)) {
    try {
      const q = phoneCountQualified(s.socState, { battery: s.battery, cal: ci?.cal ?? (s.deviceId ? { deviceId: s.deviceId } : null), chem });
      const hi = countCeilingPct(c.soc * 100, q);
      chargeCeiling = hi != null ? { hiPct: hi } : null;
    } catch { chargeCeiling = null; }
  }
  return { charge, chargeCeiling };
}

/**
 * A RawState read is only the CURRENT park's for this long after it was
 * taken, seconds: the alert pass runs at the end of every sync (connect, and
 * the 120 s autosync), which stores a fresh read each time, so an older read
 * means the phone is not watching the car and a later drive may have closed
 * that park. An older read raises nothing on the band side; today's point
 * rule on the live frame is unaffected.
 */
export const PARK_READ_FRESH_S = 900;

export interface ParkedAlertArgs {
  /** The newest stored RawState read (DB.latestEstimatorState). */
  read: (ParkRead & { device_id?: string }) | null;
  nowS: number;
  /** The board's calibration now (OffsetCal fields and the device id). */
  cal: import('./bands').OffsetCal | null;
  /** Config.calibratedAt (board epoch s); 0 / null = unknown. */
  calibratedAt: number | null;
  /** Log rows from park.fromS - FROZEN_LOOK_S to the read, WITH volts (frozenRuns' engine rule). */
  rows: readonly ParkTempRow[];
  annotations: readonly DqAnnotation[];
  ratedAh: number | null;
}

/** The current park's span from an open-park read, or null (closed, stale or no read). */
export function openParkOf(read: ParkRead | null, nowS: number): { fromS: number; toS: number } | null {
  if (!read || !(read.park_open === 1 || read.park_open === true)) return null;
  if (!finite(read.read_at) || !finite(read.park_seconds) || read.park_seconds < 0) return null;
  if (!(nowS - read.read_at <= PARK_READ_FRESH_S)) return null;
  return { fromS: read.read_at - read.park_seconds, toS: read.read_at };
}

/** The row window parkedForAlert needs: from the park's start minus FROZEN_LOOK_S to the read. */
export function parkRowWindow(read: ParkRead | null, nowS: number): { fromS: number; toS: number } | null {
  const park = openParkOf(read, nowS);
  return park ? { fromS: park.fromS - FROZEN_LOOK_S, toS: park.toS } : null;
}

/** parkedDraw over the current park's accumulator, or null when there is no fresh open-park read. */
export function parkedForAlert(a: ParkedAlertArgs): ParkedDraw | null {
  const park = openParkOf(a.read, a.nowS);
  if (!park || !a.read) return null;
  return parkedDrawFromRead(a.read, {
    cal: a.cal, calibratedAt: a.calibratedAt, park, ratedAh: a.ratedAh, annotations: a.annotations,
    parkTempRows: a.rows.filter((r) => r.epoch_s >= park.fromS - FROZEN_LOOK_S && r.epoch_s <= park.toS + 600),
  });
}

const SENSOR_FAULT_KINDS = ['TEMP_FROZEN', 'TEMP_STUCK_REPORTED', 'TEMP_ABSENT'] as const;
type SensorFaultKind = typeof SENSOR_FAULT_KINDS[number];

/**
 * The earliest OPEN (to_s null), unretracted TEMP_FROZEN / TEMP_STUCK_REPORTED
 * / TEMP_ABSENT annotation on this device, or null. Open means the detector has
 * not yet seen the sensor recover; a closed one clears the alert.
 */
export function openTempSensorFault(anns: readonly DqAnnotation[], deviceId: string): { kind: SensorFaultKind; fromS: number } | null {
  const open = anns
    .filter((a) => a.device_id === deviceId && a.retracted_at == null && a.to_s == null && finite(a.from_s)
      && (SENSOR_FAULT_KINDS as readonly string[]).includes(a.kind))
    .sort((x, y) => x.from_s - y.from_s);
  return open.length ? { kind: open[0].kind as SensorFaultKind, fromS: open[0].from_s } : null;
}
