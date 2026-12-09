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
 *    ⚠️ E52 (2026-12-05): parkedForAlert, parkRowWindow, parkRowsIncremental
 *    and pointRuleQuietS have NO CALLER in the app: parasitic_drain is retired
 *    (the parked current cannot be measured; alertKinds.ts
 *    RETIRED_ALERT_KINDS). They are kept, pure and tested, with the unused
 *    parasitic.ts (PARK_READ_FRESH_S is ratchet-pinned).
 *  - openTempSensorFault: the open TEMP_FROZEN / TEMP_STUCK_REPORTED /
 *    TEMP_ABSENT annotation behind temp_sensor_fault (TEM-2), dated from the
 *    start of the contiguous fault run it ends.
 *  - legacySeedBest / legacySeedState: today's seed for the legacy rule while
 *    the integrator holds no anchor (D51; the B3.2 hand-off on 4-12 h rests).
 *
 * Every piece fails closed to "no input": an absent input can only leave the
 * alert to today's rule (D51), never invent one.
 */

import { Chemistry } from '../device/contract';
import { chargeFigure, seedSocFromOcv, MIN_REST_V, type SocState } from './estimation';
import { SETTLED_REST_S, socFromOcvChecked } from './chemistry';
import type { Best } from './restReadings';
import { earliestStopForReading, phoneCountQualified, quietSinceForReading, stopForReading, type ChargeInputs } from './socCharge';
import { FROZEN_LOOK_S } from './frozenTemp';
import { parkedDrawFromRead, type ParkRead, type ParkedDraw, type ParkTempRow } from './parasitic';
import type { DqAnnotation } from './dataQuality';
import type { Qualified } from './qualifier';
import { AGM_ADVISORY, NEW_BATTERY_REPLACED_WITHIN_S, countCeilingPct, type AgmChargingEvidence } from './alerts';
import { ALTERNATOR_OK, REST } from './chemistry';
import { DRIVING_MPS } from './routeSession';
import { coveringAnnotations } from './dataQuality';

const finite = (x: number | null | undefined): x is number => x != null && Number.isFinite(x);

/** The VehicleSummary fields the home card's chargeFigure call reads (store.ts VehicleSummary). */
export interface ChargeSummaryInputs {
  socState: SocState | null;
  lastSample: { epoch_s: number; volts: number | null; amps: number | null; temp_c: number | null } | null;
  lastRest?: {
    epochS: number; volts: number; tempC: number | null; restedS?: number | null; drivenSince?: boolean; excluded?: string | null;
    /** E52: ShownRest.sinceEarliestStopS, the settling correction's clock (absent: no correction). */
    sinceEarliestStopS?: number | null;
  } | null;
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
 * for width alone, AND only when the phone count is the source the card
 * would have shown (chargeFigure's tier 2): not when the board's count is
 * shown (tier 1), and not when a newer convertible rest outranks the count.
 * A ceiling beside an outranking figure would raise or hold soc_low next to a
 * card reading far above the line (review round 1).
 */
export function chargeAlertInputs(s: ChargeSummaryInputs, nowS: number): { charge: Qualified | null; chargeCeiling: { hiPct: number } | null } {
  const ci = s.chargeInputs ?? null;
  const chem = (s.battery?.chemistry ?? Chemistry.Flooded) as Chemistry;
  let charge: Qualified | null = null;
  let boardShown = false;
  try {
    const f = chargeFigure({
      socState: s.socState,
      reading: s.lastSample
        ? { epochS: s.lastSample.epoch_s, volts: s.lastSample.volts, amps: s.lastSample.amps, tempC: s.lastSample.temp_c, tempValid: s.tempValid !== false }
        : null,
      stopS: s.lastSample ? stopForReading(ci?.stop, s.lastSample.epoch_s) : null,
      // E52: the same correction the screens apply, on the same clocks (shownCharge.chargeFigureArgs, lastRestArg). It
      // moves only the value and the low edge, both down: the top edge, tier, caps and reason stay the uncorrected
      // figure's, so chargeFigure picks the same tier slot and no alert raises later or clears sooner for it
      // (e52SettlingCorrection.test.ts).
      earliestStopS: s.lastSample ? earliestStopForReading(ci?.stop, s.lastSample.epoch_s) : null,
      quietSinceS: s.lastSample ? quietSinceForReading(ci?.stop, s.lastSample.epoch_s) : null,
      board: ci?.board ?? null,
      lastRest: s.lastRest
        ? { volts: s.lastRest.volts, tempC: s.lastRest.tempC, ageS: nowS - s.lastRest.epochS,
            restedS: s.lastRest.restedS ?? null, drivenSince: s.lastRest.drivenSince === true, excluded: s.lastRest.excluded ?? null,
            ...(s.lastRest.sinceEarliestStopS != null && Number.isFinite(s.lastRest.sinceEarliestStopS)
              ? { sinceEarliestStopS: s.lastRest.sinceEarliestStopS } : {}) }
        : null,
      chemistry: chem,
      nowS,
      battery: s.battery,
      cal: ci?.cal ?? (s.deviceId ? { deviceId: s.deviceId } : null),
    });
    // ⚠️ E40: THE ALERTS STAY ON TODAY'S RULES. A figure past the Rough bar now carries its number for the screens
    // (q.wideRangeFigure, display only); its tier stays Withheld and its value null, so evaluateAlerts' shownCharge
    // never reads it. The older rest the screens may quote when the newest gives no number (ShownRest.prior) is never
    // passed in: lastRest above is built field by field, without it. Pinned in chargeAlwaysShown.test.ts.
    charge = f.q ?? null;
    // Keeps the alerts where D51 left them before the fleet summary's rest was widened. An alert speaks of the battery
    // NOW, and a rest the car has been driven since is not that. The summary's lastRest used to be built from a 26 h
    // log window, so a days-old rest never reached this function; since state/restInputs.ts it does, and a
    // settled rest days old could raise soc_low "Low car: battery is low" with nothing in the alert body saying how old
    // the reading is. The card and the vehicle screen print "last rest, 3 days ago · has been driven since"; an
    // alert cannot. So no charge input from a driven-since rest, at any age (the phone's count, the live reading and
    // a rest the car has NOT been driven since raise as before).
    if (f.kind === 'last-rest' && s.lastRest?.drivenSince) charge = null;
    boardShown =f.kind === 'measured' && (f as { source?: string }).source === 'board';
  } catch { charge = null; }
  let chargeCeiling: { hiPct: number } | null = null;
  const c = s.socState?.count;
  if (s.socState && c?.anchored && finite(c.soc) && !boardShown && !restOutranksCount(s, c, chem, nowS)) {
    try {
      const q = phoneCountQualified(s.socState, { battery: s.battery, cal: ci?.cal ?? (s.deviceId ? { deviceId: s.deviceId } : null), chem });
      const hi = countCeilingPct(c.soc * 100, q);
      chargeCeiling = hi != null ? { hiPct: hi } : null;
    } catch { chargeCeiling = null; }
  }
  return { charge, chargeCeiling };
}

/**
 * chargeFigure's tier-2 precedence (socCharge.ts chargeFigureImpl): a newer shared rest outranks the
 * phone count when that rest can be converted. Mirrored here, with the same arguments the card passes.
 */
function restOutranksCount(s: ChargeSummaryInputs, c: NonNullable<SocState['count']>, chem: Chemistry, nowS: number): boolean {
  const o = s.lastRest;
  // B5.5: an excluded rest never outranks the count (chargeFigureImpl's restConvertible).
  if (!o || o.excluded || !finite(o.volts) || o.volts < MIN_REST_V) return false;
  const anchorAge = finite(c.anchorEpochS) ? nowS - c.anchorEpochS : c.sinceAnchorS;
  try {
    return socFromOcvChecked(o.volts, chem, o.tempC, true) != null && nowS - o.epochS < anchorAge;
  } catch { return false; }
}

/**
 * Today's seed (D51, AlertContext.legacySeed): the reading batch-1's connect
 * fallback would have seeded the legacy integrator from - the newest rest's
 * reading taken after SETTLED_REST_S (4 h) or more of rest ('direct'),
 * newest rest first. Rests are restReadings.buildRests's, as fleetCharge
 * builds them (log, board readings and stored rows).
 */
export function legacySeedBest(rests: readonly { best: Best | null }[]): Best | null {
  for (const r of rests) {
    const b = r.best;
    if (b && b.kind === 'direct' && finite(b.restedS) && b.restedS >= SETTLED_REST_S) return b;
  }
  return null;
}

/**
 * seedSocFromOcv over that reading, exactly the seed batch-1's fallback made from a stored row: refused past
 * MAX_OCV_SEED_AGE_S, and refused when its temperature is not a measurement (tempValid false travels as a
 * null temperature, B1.6).
 */
export function legacySeedState(b: Best | null, chem: Chemistry, nowS: number): SocState | null {
  if (!b) return null;
  try {
    return seedSocFromOcv({ epoch_s: b.atS, volts: b.volts, temp_c: b.tempValid === false ? null : b.tempC, rested_s: b.restedS ?? null }, chem, nowS);
  } catch { return null; }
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

/** The log rows already read for one open park's window (parkRowsIncremental). */
export interface ParkRowCache { deviceId: string; fromS: number; endS: number; rows: ParkTempRow[] }

/**
 * The park's log rows [fromS, endS] without re-reading the whole park on every pass (round-2 review: a
 * multi-day park with the phone connected was thousands of rows per pass, at connect and every autosync).
 *
 * The cached rows are reused only when they are provably the same set: same device, same window start, the
 * window only grown, and the row COUNT over the cached span unchanged. samples is keyed (device_id, epoch_s)
 * and written with INSERT OR IGNORE, so rows are only ever added; a backfilled older row (a reboot
 * lookback, a cut-off fetch landing later) changes the count and forces a full re-read. Then only the rows
 * after the cached end are read. The result is always exactly what a full read would return.
 */
export async function parkRowsIncremental(
  prev: ParkRowCache | null, deviceId: string, fromS: number, endS: number,
  io: { list: (fromS: number, toS: number) => Promise<ParkTempRow[]>; count: (fromS: number, toS: number) => Promise<number> },
): Promise<ParkRowCache> {
  if (prev && prev.deviceId === deviceId && prev.fromS === fromS && endS >= prev.endS
      && (await io.count(fromS, prev.endS)) === prev.rows.length) {
    const more = endS > prev.endS ? (await io.list(prev.endS, endS)).filter((r) => r.epoch_s > prev.endS) : [];
    return { deviceId, fromS, endS, rows: more.length ? [...prev.rows, ...more] : prev.rows };
  }
  return { deviceId, fromS, endS, rows: await io.list(fromS, endS) };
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
 * The OPEN (to_s null), unretracted TEMP_FROZEN / TEMP_STUCK_REPORTED /
 * TEMP_ABSENT annotation on this device, or null, dated from the START OF THE
 * FAULT RUN it ends. Open means the detector has not yet seen the sensor
 * recover; a closed run clears the alert.
 *
 * ⚠️ THE RUN, NOT THE OPEN ROW. 733a's freeze is a CLOSED analysis seed
 * (TEMP_FROZEN_733A_SEED, from 2026-10-18 11:08:16Z) plus an OPEN detector
 * continuation from the second after it (KNOWN_CONTINUATIONS, 10-20
 * 20:28:43Z), because a detector never rewrites an analyst's row. Dating the
 * alert from the open row said "since 2026-10-20 20:28 UTC" on the board it
 * was built for, about 57 h late (review round 1). So from the open row the
 * walk goes back through every unretracted same-device sensor-fault
 * annotation that overlaps or abuts the run (prev.to_s + 1 >= next.from_s;
 * to_s is inclusive) and takes the earliest from_s. TEMP_INVALID (scattered
 * null or spurious rows, not a dead sensor) is not chained: between its rows
 * the sensor did report usable values, so "no usable reading since" would
 * not be true of it.
 *
 * `kind` words the body: TEMP_ABSENT ("has not produced a reading") only when
 * every annotation in the run is TEMP_ABSENT; otherwise the run's earliest
 * non-absent kind ("has not produced a usable reading", which is true of the
 * whole run).
 */
export function openTempSensorFault(anns: readonly DqAnnotation[], deviceId: string): { kind: SensorFaultKind; fromS: number } | null {
  const faults = anns.filter((a) => a.device_id === deviceId && a.retracted_at == null && finite(a.from_s)
    && (SENSOR_FAULT_KINDS as readonly string[]).includes(a.kind));
  const open = faults.filter((a) => a.to_s == null).sort((x, y) => x.from_s - y.from_s);
  if (!open.length) return null;
  const run: DqAnnotation[] = [open[0]];
  let start = open[0].from_s;
  for (let grew = true; grew;) {
    grew = false;
    for (const a of faults) {
      if (run.includes(a)) continue;
      const end = a.to_s == null ? Infinity : a.to_s;
      if (a.from_s < start && end + 1 >= start) { run.push(a); start = a.from_s; grew = true; }
    }
  }
  const byStart = [...run].sort((x, y) => x.from_s - y.from_s);
  const notAbsent = byStart.find((a) => a.kind !== 'TEMP_ABSENT');
  return { kind: (notAbsent ?? byStart[0]).kind as SensorFaultKind, fromS: start };
}

/* ------------------------------------------------------------------ *
 * E45: the parasitic point rule's quiet clock
 * ------------------------------------------------------------------ */

/**
 * AlertContext.parkQuietS: how long THIS park has been quiet, seconds, from evidence of THIS connection only.
 *
 *  - Only a frame whose own current is under REST.currentThresholdA (0.5 A) gets the settle gate at all (null
 *    otherwise): the firmware flags ParkedActive (0.5-2 A, a module awake) as AT_REST too.
 *  - The board's own park clock (park_rest_seconds of the newest stored RawState read: an OPEN park, read within
 *    PARK_READ_FRESH_S, taken after this connection came up) is trusted ONLY while this phone has seen no non-quiet
 *    frame since the link came up (`lastBusyAtS` null, or before `linkUpAtS`).
 *  - Otherwise this phone's own continuous quiet, PhoneCount.quietS.
 *
 * ⚠️ WHY NOT max(board, phone) (review R-A4 B1). park_rest_seconds is CUMULATIVE: Resting time in the park, never
 * reset by a module wake (firmware Soc.h). After 30 cumulative quiet minutes every later wake passed the gate: on
 * the Corolla's real overnight connection of 2026-11-15 (07:54-14:57Z, 221 passes) that raised CRITICAL
 * parasitic_drain at 08:55, 09:55, 10:25 and 10:55-11:03Z on -0.8..-1.3 A wakes, board park clock 17,769-24,830 s,
 * phone quiet 4-22 s. A wake this phone SAW resets what it may trust to its own continuous quiet; a park whose
 * wakes the phone did not see (it connected mid-park and every frame since has been quiet) keeps the board's count,
 * and the frame itself must be quiet.
 *
 * null when nothing is known. Never the legacy SocState.restedSeconds (see AlertContext.parkQuietS). The board's
 * figure is taken as read, not advanced to `nowS`: the direction that errs is the one that waits.
 */
export function pointRuleQuietS(a: {
  read: ParkRead | null; nowS: number; linkUpAtS: number | null; phoneQuietS: number | null | undefined;
  /** When this phone last received a non-quiet frame from this board on this link (|I| >= 0.5 A, engine, charging). */
  lastBusyAtS: number | null | undefined;
  /** The frame being judged, amps; null/absent = no reading, which gets no gate. */
  amps: number | null | undefined;
}): number | null {
  if (!finite(a.amps) || !(Math.abs(a.amps) < REST.currentThresholdA)) return null;
  const phone = finite(a.phoneQuietS) && a.phoneQuietS >= 0 ? a.phoneQuietS : null;
  const undisturbed = finite(a.linkUpAtS) && (!finite(a.lastBusyAtS) || a.lastBusyAtS < a.linkUpAtS);
  if (!undisturbed) return phone;
  const park = openParkOf(a.read, a.nowS);
  if (park && a.read && finite(a.linkUpAtS) && a.read.read_at >= a.linkUpAtS && finite(a.read.park_rest_seconds)
    && a.read.park_rest_seconds >= 0) {
    return phone == null ? a.read.park_rest_seconds : Math.max(a.read.park_rest_seconds, phone);
  }
  return phone;
}

/**
 * E45 (review S1): is the battery installed at `installedAt` a REPLACEMENT - some other battery of the vehicle
 * removed within NEW_BATTERY_REPLACED_WITHIN_S (7 days) of it, either side? A first setup has no predecessor.
 */
export function isReplacementInstall(installedAt: number | null | undefined, others: readonly { removed_at: number | null; id?: string }[], selfId?: string | null): boolean {
  if (!finite(installedAt)) return false;
  return others.some((b) => (selfId == null || b.id !== selfId) && finite(b.removed_at)
    && Math.abs(b.removed_at - installedAt) <= NEW_BATTERY_REPLACED_WITHIN_S);
}

/** E45 (review S3): a fix at or above this speed (routeSession.DRIVING_MPS) is the car moving. At least this many. */
export const MOVING_MIN_FIXES = 2;

/**
 * AlertContext.movingDuringFault: at least MOVING_MIN_FIXES fixes at driving speed (DRIVING_MPS) recorded under
 * this board between `fromS` (when alternator_fault's condition was first seen) and `toS`. Fixes with no speed say
 * nothing.
 */
export function movingDuring(fixes: readonly { epoch_s: number; speed_mps: number | null }[], fromS: number, toS: number): boolean {
  return fixes.filter((f) => f.epoch_s >= fromS && f.epoch_s <= toS && finite(f.speed_mps) && f.speed_mps >= DRIVING_MPS).length >= MOVING_MIN_FIXES;
}

/* ------------------------------------------------------------------ *
 * E45: is the board on a car, and the AGM charging evidence
 * ------------------------------------------------------------------ */

/**
 * AlertContext.onCar: true only when an engine start is recorded on the CURRENT battery (`cranksOnBattery`, the
 * alert pass's crank list, already filtered to it) and no unretracted BENCH annotation covers `nowS`. Anything else
 * is "not known to be on a car": the bench/chamber board 1c8f5733ce6a has no crank on its placeholder battery.
 * Deliberately not tripTracker's E43 `car` rule (crankCount > 0 from the board, owned by A1), which a board that
 * once sat on a car keeps after it moves to the bench.
 */
export function boardOnCar(cranksOnBattery: number, anns: readonly DqAnnotation[], deviceId: string, nowS: number): boolean {
  if (!(cranksOnBattery > 0)) return false;
  const bench = anns.some((x) => x.device_id === deviceId && x.kind === 'BENCH' && x.retracted_at == null
    && finite(x.from_s) && x.from_s <= nowS && (x.to_s == null || x.to_s >= nowS));
  return !bench;
}

/** The SAME as a resting-voltage reading taken after 12 h parked (rested_s 43,200, the board's 12 h reading). */
const TWELVE_H_S = 43200 - 60;

/**
 * AlertContext.agmCharging, from what the phone stores for the CURRENT battery over AGM_ADVISORY.windowDays:
 *  - rests: the stored `soc` (converted on the battery's own table, AGM here) of every ocv_readings row taken
 *    after 12 h or more parked, inside the window and after the battery was fitted, with when. A row with no soc (a
 *    temperature that was not a measurement, D6) is left out, never converted here at an assumed one;
 *  - coolChargingMaxV: the hourly v_max of every logged hour, inside the window and after the fit, in which the
 *    alternator was regulating (v_max >= ALTERNATOR_OK.min, 13.6 V) and the board's mean temperature over the hour's
 *    charging rows was AGM_ADVISORY.coolMaxC or cooler (an hour with no temperature is left out). The hour's max is at
 *    or above its plateau, so "every max under 14.2 V" is a sufficient test of "every plateau under 14.2 V" and never
 *    fires on a spike. An hour a data-quality annotation excludes for absolute voltage (BENCH) is left out.
 * null when there is nothing to judge.
 */
export function agmChargingEvidence(a: {
  ocv: readonly { epoch_s: number; soc: number | null; rested_s: number | null }[];
  hours: readonly { hour_s: number; v_max: number | null; temp_c: number | null }[];
  nowS: number; installedAt: number | null; annotations?: readonly DqAnnotation[]; deviceId?: string;
}): AgmChargingEvidence | null {
  const from = Math.max(a.nowS - AGM_ADVISORY.windowDays * 86400, finite(a.installedAt) ? a.installedAt : -Infinity);
  const rests = a.ocv
    .filter((r) => r.epoch_s >= from && r.epoch_s <= a.nowS && finite(r.rested_s) && r.rested_s >= TWELVE_H_S && finite(r.soc))
    .map((r) => ({ atS: r.epoch_s, pct: (r.soc as number) * 100 }));
  const excluded = (h: number) => a.deviceId != null && a.annotations != null
    && coveringAnnotations(a.annotations, a.deviceId, h, h + 3599, 'voltage_abs').length > 0;
  const coolChargingMaxV = a.hours
    .filter((r) => r.hour_s >= from && r.hour_s <= a.nowS && finite(r.v_max) && r.v_max >= ALTERNATOR_OK.min
      && finite(r.temp_c) && r.temp_c <= AGM_ADVISORY.coolMaxC && !excluded(r.hour_s))
    .map((r) => r.v_max as number);
  if (!rests.length && !coolChargingMaxV.length) return null;
  return { rests, coolChargingMaxV };
}

/**
 * The charging hours' cache behind agmChargingEvidence (review S2d): hours that closed more than AGM_RESCAN_S ago are
 * kept per device and not re-read; only the last AGM_RESCAN_S are re-scanned each pass (a reboot lookback refetches
 * at most 6 h, so a late row lands inside it).
 */
export const AGM_RESCAN_S = 24 * 3600;
export interface ChargingHour { hour_s: number; v_max: number | null; temp_c: number | null }
export async function chargingHoursCached(
  cache: Map<string, { hours: Map<number, ChargingHour>; closedTo: number }>, deviceId: string, fromS: number, nowS: number,
  read: (fromS: number, toS: number) => Promise<ChargingHour[]>,
): Promise<ChargingHour[]> {
  const c = cache.get(deviceId) ?? { hours: new Map<number, ChargingHour>(), closedTo: fromS };
  const rescanFrom = Math.min(Math.max(c.closedTo, fromS), nowS - AGM_RESCAN_S);
  for (const [h] of c.hours) if (h >= rescanFrom || h < fromS - 3600) c.hours.delete(h);
  for (const r of await read(Math.max(fromS, rescanFrom), nowS)) c.hours.set(r.hour_s, r);
  c.closedTo = Math.floor((nowS - AGM_RESCAN_S) / 3600) * 3600;
  cache.set(deviceId, c);
  return [...c.hours.values()].filter((h) => h.hour_s >= fromS - 3600).sort((x, y) => x.hour_s - y.hour_s);
}
