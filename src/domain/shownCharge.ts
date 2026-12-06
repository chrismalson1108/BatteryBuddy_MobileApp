/**
 * THE STATE OF CHARGE A VEHICLE SHOWS, ONE WAY FOR MY VEHICLES AND THE VEHICLE SCREEN (OPEN_WORK E35).
 *
 * ⚠️ THE TWO SCREENS USED TO BUILD THIS TWICE, AND THEY DISAGREED. On 2026-11-11 at 09:00 CST Luke v2.2's card read
 * "—, no reading yet" while the car's own screen, on the same phone, read "100 %, last rest, 21 h ago · has been
 * driven since". Reproduced on the production rows (board 1c8f5733cfae): the card's rest came from fleetCharge's log
 * of the 26 hours before NOW; the screen's from the day before the newest stored sample, back to the drive before it
 * (vehicleView.restLogWindowFromS, rowsBackToLastDrive). The phone held nothing newer than 01:05Z, so at 15:00Z the
 * card's log opened at 13:00Z the day before, twelve hours into a 17.4-hour rest: it took that rest as 5.4 h old,
 * whose settling bound withheld the figure, and fell through to "not measured". The screen saw the whole rest. Each
 * screen also had its own copy of chargeFigure's arguments, with different temperature gates.
 *
 * So, in one place:
 *  - shownRests: the rests a screen quotes, qualified, with the calibration judged per rest (the vehicle screen's
 *    build, now also the fleet's);
 *  - shownLastRest: the reading the charge figure's last-rest tier quotes, with its temperature verdict, its
 *    data-quality exclusion and "driven since" (the fleet stores it as VehicleSummary.lastRest);
 *  - chargeFigureArgs / shownChargeFigure: chargeFigure's arguments from a VehicleSummary's fields. My Vehicles and
 *    the vehicle screen's gauge both call it on the same summary, so they cannot show different figures. Live (this
 *    phone connected to this vehicle's board) the vehicle screen lays its live frame over them; nothing else differs.
 *
 * The rows behind shownRests are read by state/restInputs.ts loadRestInputs, again for both.
 */

import { CHARGING_VOLTS, Chemistry } from '../device/contract';
import { isChemistry } from './chemistry';
import {
  chargeFigure, MIN_REST_V, OCV_DISPLAY_MIN_RESTED_S, restedOcvForDisplay, type ChargeFigureArgs, type QualifiedChargeFigure, type SocState,
} from './socEstimation';
import {
  buildRests, isBoard65RestedS, isPhoneSocMethod, latestSettledBest, type Best, type BoardOcv, type BoardRead, type Rest, type RestLogRow, type StoredOcv,
} from './restReadings';
import {
  earliestStopForReading, quietSinceForReading, stopForReading, type BoardCountInput, type ChargeCal, type LiveEngineWatch, type NoClockWhy,
} from './socCharge';
import { restChargeExclusion, restsCalibratedPerRest } from './vehicleView';
import type { DqAnnotation } from './dataQuality';
import type { ChargeSummaryInputs } from './alertInputs';

/**
 * The rested reading a charge figure may quote (VehicleSummary.lastRest). `tempC` is null when the temperature
 * was not a measurement (the summary's contract since B1.6, which the alert pass reads); `tempValid` says so too.
 */
export interface ShownRest {
  epochS: number;
  volts: number;
  tempC: number | null;
  tempValid?: boolean;
  /** How long it had rested when read: its settling term. */
  restedS?: number | null;
  /** An engine row is newer than it. */
  drivenSince?: boolean;
  /**
   * E52: how long it had rested counted from the newest engine row before its rest (sinceEarliestStopOf), or absent.
   * Its settling correction counts from it; without it there is none.
   */
  sinceEarliestStopS?: number | null;
  /**
   * E52 (review round 3): why it has no sinceEarliestStopS when the log says (noClockWhyOf): a 65-minute result, or a
   * rest clock that is only a lower bound. Absent: the log did not see the engine stop. The methods panel says which.
   */
  noClockWhy?: NoClockWhy;
  /** Why a data-quality window excludes it (vehicleView.restChargeExclusion), or null. */
  excluded?: string | null;
  /**
   * E40 (Chris, 2026-11-11: "It should always be showing the latest SOC"): the newest OLDER rest that can give a
   * figure - not excluded, at a measured temperature, at a resting voltage - for when this one gives no number.
   * chargeFigure quotes it, with its own age, only then; the alert path never reads it. Absent or null: none.
   */
  prior?: PriorRest | null;
}

/** ShownRest.prior: a rest a figure may be quoted from, so never excluded and never with a prior of its own. */
export type PriorRest = Omit<ShownRest, 'prior' | 'excluded'> & { excluded?: null };

/**
 * The rests a screen quotes: every Best qualified for the battery's chemistry, the calibrated build taken for a rest
 * only when the board's voltage calibration took effect before every input of THAT rest (B4.1 review round 2).
 * `cal` is VehicleSummary.chargeInputs.cal. The vehicle screen's build, verbatim, so the fleet's rest is its rest.
 */
export function shownRests(a: {
  log: RestLogRow[];
  board: BoardOcv[];
  stored: StoredOcv[];
  reads: BoardRead[];
  tempInvalidAt: (epochS: number, tempC: number | null) => boolean;
  chemistry: unknown;
  cal: ChargeCal | null | undefined;
}): Rest[] {
  const chemistry = isChemistry(a.chemistry) ? a.chemistry : null;
  const calOn = a.cal?.voltsCalibrated === true;
  const base = { log: a.log, board: a.board, stored: a.stored, reads: a.reads, tempInvalidAt: a.tempInvalidAt };
  const uncal = buildRests({ ...base, quality: { chemistry, voltsCalibrated: false } });
  // The calibrated build only exists once the board reports a voltage calibration (none does today).
  const cal = calOn ? buildRests({ ...base, quality: { chemistry, voltsCalibrated: true } }) : null;
  return restsCalibratedPerRest(uncal, cal, { voltsCalibrated: calOn, voltsCalibratedAtS: a.cal?.voltsCalibratedAtS ?? null });
}

/**
 * The rested reading the charge figure's last-rest tier quotes: the last rest that SETTLED (R2: never surface charge
 * from a rest still settling), else the newest stored reading rested 65 minutes or more. Its temperature verdict
 * (`invalidAt`, loadRestInputs'), the data-quality window that excludes it ('ocv', then 'charge'; B5.5 NEW-1), and
 * whether a drive in `log` came after it travel with it. Null: nothing rested to quote.
 */
export function shownLastRest(a: {
  rests: Rest[];
  stored: StoredOcv[];
  nowS: number;
  annotations: readonly DqAnnotation[];
  deviceId: string | null | undefined;
  /** The rows the rests were built from (loadRestInputs' restRows), for "has been driven since". */
  log: readonly { epoch_s: number; volts: number }[];
  invalidAt: (epochS: number, tempC: number | null) => boolean;
}): ShownRest | null {
  const drivenAfter = (atS: number) => a.log.some((r) => r.epoch_s > atS && Number.isFinite(r.volts) && r.volts >= CHARGING_VOLTS);
  const settled = latestSettledBest(a.rests);
  let newest: ShownRest;
  if (settled) {
    const b = settled.best;
    newest = {
      epochS: b.atS, volts: b.volts, tempC: b.tempValid ? b.tempC : null, tempValid: b.tempValid,
      restedS: b.restedS ?? null, drivenSince: drivenAfter(b.atS),
      excluded: restChargeExclusion(a.annotations, a.deviceId, b.atS, b.restedS, b.quality?.clockS ?? b.parkedS ?? null),
      ...sinceEarliestStopField(settled.rest, b),
    };
  } else {
    const r = restedOcvForDisplay(a.stored, a.nowS);
    if (!r) return null;
    const atS = a.nowS - r.ageS;
    const row = a.stored.find((o) => o.epoch_s === atS);
    const restedS = row?.rested_s ?? null;
    // Not judged is not valid (B1.6): a verdict that throws refuses the temperature.
    let tempValid: boolean;
    try { tempValid = !a.invalidAt(atS, r.tempC); } catch { tempValid = false; }
    newest = {
      epochS: atS, volts: r.volts, tempC: tempValid ? r.tempC : null, tempValid, restedS, drivenSince: drivenAfter(atS),
      excluded: restChargeExclusion(a.annotations, a.deviceId, atS, restedS, null),
      // E52 (review round 4): a stored 65-minute result (the board's) is already an estimate of the 12-hour voltage, and
      // the methods panel says so, not "the log did not see the engine stop".
      ...(row && !isPhoneSocMethod(row.soc_method) && isBoard65RestedS(row.rested_s) ? { noClockWhy: 'prediction' as const } : {}),
    };
  }
  // E40: the newest older rest that can give a figure, for chargeFigure to quote when this one gives no number. The
  // summary keeps its pre-E40 shape when there is none.
  let prior: PriorRest | null = null;
  try { prior = priorRest(a, newest, settled?.rest ?? null, drivenAfter); } catch { prior = null; }
  return prior ? { ...newest, prior } : newest;
}

/**
 * E40: the newest rest OLDER than `newest` that can give a figure (ShownRest.prior), or null.
 *  - First the settled rests after the newest one in `rests` (newest first; settled as latestSettledBest means it:
 *    R2, never a rest still settling), each judged as the newest is: its data-quality exclusion
 *    (restChargeExclusion), its temperature (Best.tempValid and `invalidAt`), a resting voltage (MIN_REST_V).
 *  - Then the stored readings rested 65 minutes or more (restedOcvForDisplay's floor), only those older than every
 *    rest in `rests` (the log's own rests already judged that span) and than `newest`, judged the same way.
 * Only ever quoted with its own age (chargeFigure's last-rest label), and only when `newest` gives no number.
 */
function priorRest(
  a: Parameters<typeof shownLastRest>[0], newest: ShownRest, newestRest: Rest | null, drivenAfter: (atS: number) => boolean,
): PriorRest | null {
  const tempOk = (atS: number, tempC: number | null) => {
    if (tempC == null || !Number.isFinite(tempC)) return false;
    try { return !a.invalidAt(atS, tempC); } catch { return false; }
  };
  const restingVolts = (v: number) => Number.isFinite(v) && v >= MIN_REST_V;
  if (newestRest) {
    let past = false;
    for (const r of a.rests) {
      if (r === newestRest) { past = true; continue; }
      const b = r.best;
      if (!past || !b || b.kind === 'settling' || !(b.atS < newest.epochS)) continue;
      if (!b.tempValid || !tempOk(b.atS, b.tempC) || !restingVolts(b.volts)) continue;
      if (restChargeExclusion(a.annotations, a.deviceId, b.atS, b.restedS, b.quality?.clockS ?? b.parkedS ?? null)) continue;
      return {
        epochS: b.atS, volts: b.volts, tempC: b.tempC, tempValid: true, restedS: b.restedS ?? null, drivenSince: drivenAfter(b.atS),
        ...sinceEarliestStopField(r, b),
      };
    }
  }
  const floorS = a.rests.reduce((m, r) => (Number.isFinite(r.startS) && r.startS < m ? r.startS : m), newest.epochS);
  const stored = a.stored
    .filter((o) => o.epoch_s < floorS && (o.rested_s ?? 0) >= OCV_DISPLAY_MIN_RESTED_S)
    .sort((x, y) => y.epoch_s - x.epoch_s);
  for (const o of stored) {
    if (!tempOk(o.epoch_s, o.temp_c) || !restingVolts(o.volts)) continue;
    if (restChargeExclusion(a.annotations, a.deviceId, o.epoch_s, o.rested_s, null)) continue;
    return { epochS: o.epoch_s, volts: o.volts, tempC: o.temp_c, tempValid: true, restedS: o.rested_s ?? null, drivenSince: drivenAfter(o.epoch_s) };
  }
  return null;
}

/**
 * E52: ChargeRestArg.sinceEarliestStopS for a rest's reading: the seconds from the newest engine row before the rest
 * to the reading, or null. Only a reading read off the battery (Best.kind 'direct') in a rest whose engine stop the
 * log saw (Rest.engineOff, with its stopGapS) has one: its parkedS counts from the rest's first row, and the engine
 * stopped at most stopGapS before that row. Never a 65-minute prediction (already a resting-voltage estimate), a
 * reading timed by quiet seconds (no parkedS), or a log that began mid-rest (parkedS a lower bound): those are not
 * corrected.
 */
export function sinceEarliestStopOf(rest: Pick<Rest, 'engineOff' | 'stopGapS'>, b: Pick<Best, 'kind' | 'parkedS' | 'restedS'>): number | null {
  if (b.kind !== 'direct' || rest.engineOff !== true) return null;
  const parked = b.parkedS;
  const gap = rest.stopGapS;
  if (parked == null || !Number.isFinite(parked) || parked < 0 || b.restedS !== parked) return null;
  if (gap == null || !Number.isFinite(gap) || gap < 0) return null;
  return parked + gap;
}

/**
 * E52 (review rounds 3 and 4): why sinceEarliestStopOf gives a rest's reading no clock, when the log can say:
 * 'prediction' for a 65-minute result (the board's, or rebuilt from its log with its rules), already an estimate of the
 * 12-hour voltage; 'lower-bound' for a reading read off the battery in a rest whose engine stop the log saw, but not
 * timed from that stop (no parkedS, or restedS not parkedS), so its rest clock is only a lower bound. Null otherwise:
 * the log did not see the engine stop (the methods panel's default; a log that began mid-rest is this case), or the
 * reading has a clock.
 */
export function noClockWhyOf(rest: Pick<Rest, 'engineOff' | 'stopGapS'>, b: Pick<Best, 'kind' | 'parkedS' | 'restedS'>): NoClockWhy | null {
  if (sinceEarliestStopOf(rest, b) != null) return null;
  if (b.kind === 'prediction') return 'prediction';
  if (b.kind !== 'direct' || rest.engineOff !== true) return null;
  const gap = rest.stopGapS;
  if (gap == null || !Number.isFinite(gap) || gap < 0) return null;
  return 'lower-bound';
}

/** sinceEarliestStopOf as an optional field: absent when null, so a rest without one keeps its pre-E52 shape. */
function sinceEarliestStopField(rest: Rest, b: Best): { sinceEarliestStopS?: number; noClockWhy?: NoClockWhy } {
  const s = sinceEarliestStopOf(rest, b);
  if (s != null) return { sinceEarliestStopS: s };
  const why = noClockWhyOf(rest, b);
  return why == null ? {} : { noClockWhy: why };
}

/** chargeFigure's lastRest argument from a ShownRest, aged to `nowS`. A summary cached before E35 has no tempValid. */
export function lastRestArg(r: ShownRest | null | undefined, nowS: number): ChargeFigureArgs['lastRest'] {
  if (!r) return null;
  const arg = (x: ShownRest | PriorRest) => ({
    volts: x.volts, tempC: x.tempValid === false ? null : x.tempC, tempValid: x.tempValid !== false && x.tempC != null,
    ageS: nowS - x.epochS, restedS: x.restedS ?? null, drivenSince: x.drivenSince === true,
    // E52: the correction's clock travels only when the rest has one (a summary cached before E52 has none: no correction).
    ...(x.sinceEarliestStopS != null && Number.isFinite(x.sinceEarliestStopS) ? { sinceEarliestStopS: x.sinceEarliestStopS } : {}),
    // E52 (round 3): and, without one, why, when the log says (the methods panel's caption).
    ...(x.noClockWhy === 'prediction' || x.noClockWhy === 'lower-bound' ? { noClockWhy: x.noClockWhy } : {}),
  });
  // E40: the older rest chargeFigure may quote when this one gives no number (never excluded: priorRest skips those).
  return { ...arg(r), excluded: r.excluded ?? null, ...(r.prior ? { prior: arg(r.prior) } : {}) };
}

/* ------------------------------------------------------------------ *
 * E45 (b): the charge figure starts at the current battery
 * ------------------------------------------------------------------ */

/**
 * When the CURRENT battery's charge readings begin: for a replaced battery, the later of its installed_at and the
 * moment its predecessor was recorded removed (DB.attributionStart); null for a vehicle's first battery, which has
 * no boundary (its readings are its own however far back they go). Pure.
 *
 * ⚠️ THE LATER OF THE TWO. installed_at is a user-picked date and can sit weeks before the swap was recorded (a picked
 * month is the 1st at midday): a rest read in between was taken while the app still had the OLD battery fitted, and
 * may well have been the old battery's. The later of the two is the first moment that is certainly the new one's.
 */
export function batteryChargeFromS(installedAt: number | null | undefined, replacedAtS: number | null | undefined): number | null {
  if (replacedAtS == null || !Number.isFinite(replacedAtS)) return null;
  return installedAt != null && Number.isFinite(installedAt) ? Math.max(installedAt, replacedAtS) : replacedAtS;
}

/**
 * E45 (b): a SocState whose count (what the gauge shows, SOC-7) is unanchored when its anchor is older than `fromS`
 * or unknown: a count anchored on the removed battery's rest says nothing about the new one. Pure.
 *
 * The legacy top-level fields (the alert path, D51) are left as they are: they carry no anchor time (only a
 * secondsSinceAnchor that is not kept current between saves), so their age cannot be placed against the swap, and
 * their own 30-minute pull re-anchors them on the new battery's first rest. Recorded in the E45 PR, not fixed here.
 */
export function socStateForBattery(st: SocState | null | undefined, fromS: number | null | undefined): SocState | null {
  if (!st) return st ?? null;
  if (fromS == null || !Number.isFinite(fromS)) return st;
  const k = st.count;
  if (k?.anchored && !(k.anchorEpochS != null && Number.isFinite(k.anchorEpochS) && k.anchorEpochS >= fromS)) {
    return { ...st, count: { ...k, anchored: false, soc: 0, gapUnverifiedFromS: null } };
  }
  return st;
}

/**
 * E45 (b): the board's count, refused (predatesBattery) when its anchor can be older than `fromS`: the oldest it can
 * be is atS - anchorAgeMaxS (RawState's upper bound), and an unknown age cannot be shown to be newer. 1c8f5733cfae on
 * 2026-11-20 14:40Z: anchor age byte 217, about 117 h - the OLD battery's 11-15 17:12Z 12.509 V rest, four days
 * after the swap. Pure.
 */
export function boardForBattery(b: BoardCountInput | null | undefined, fromS: number | null | undefined): BoardCountInput | null {
  if (!b) return b ?? null;
  if (fromS == null || !Number.isFinite(fromS) || !b.anchored) return b;
  const age = b.anchorAgeMaxS;
  const newer = age != null && Number.isFinite(age) && Number.isFinite(b.atS) && b.atS - age >= fromS;
  return newer ? b : { ...b, predatesBattery: true };
}

/** E45 (b): the last rest (and its prior) only when read at or after `fromS`. Pure. */
export function restForBattery(r: ShownRest | null | undefined, fromS: number | null | undefined): ShownRest | null {
  if (!r) return r ?? null;
  if (fromS == null || !Number.isFinite(fromS)) return r;
  if (!(r.epochS >= fromS)) return null;
  if (r.prior && !(r.prior.epochS >= fromS)) {
    const { prior: _old, ...rest } = r;
    return rest;
  }
  return r;
}

/**
 * The VehicleSummary fields the shown charge reads (store.ts VehicleSummary): the alert pass's, and a few more. A
 * VehicleSummary is one, so both screens hand over the summary itself, never a hand-picked copy of its fields.
 */
export interface ShownChargeInputs extends Omit<ChargeSummaryInputs, 'lastRest'> {
  lastRest?: ShownRest | null;
  /** The calibration's device when fleetCharge built none (deviceId wins when both are given). */
  device?: { device_id: string } | null;
  /** A vehicle whose board has moved on has no current reading and no rest of its own. */
  movedBoard?: unknown;
  /** E45 (b): batteryChargeFromS for the current battery (fleet refresh); null/absent: no boundary. */
  chargeFromS?: number | null;
}

/**
 * What the vehicle screen lays over the summary while this phone is connected to the vehicle's board: the live
 * count, the live frame (null when the frame carries no voltage: the newest logged row is read instead, as before),
 * the board's live count, and the engine watch that covers the time since the log's end.
 */
export interface LiveChargeInputs {
  socState: SocState | null;
  reading: { epochS: number; volts: number; amps: number | null; tempC: number | null } | null;
  board: BoardCountInput | null;
  engine: LiveEngineWatch | null;
}

/**
 * chargeFigure's arguments for a vehicle, from its summary (and, live, the vehicle screen's frame). The one place
 * they are built for the two screens: My Vehicles' card and the vehicle screen's gauge both call this.
 *
 * ⚠️ THE READING'S TEMPERATURE GATE IS THE STRICTER OF THE TWO THE SCREENS USED. The vehicle screen also refused a
 * reading while the counter's own state said its temperature was not a measurement (socState.tempValid); the card
 * did not. Never a figure the vehicle screen withholds, so both refuse it now.
 */
export function chargeFigureArgs(s: ShownChargeInputs, nowS: number, live?: LiveChargeInputs | null): ChargeFigureArgs {
  // ⚠️ E45 (b): NOTHING FROM BEFORE THE CURRENT BATTERY. The count, the board's count, the last rest and the reading
  // are each left out when they predate a replaced battery's install - live or from the summary, on both screens.
  // 1c8f5733cfae, 2026-11-16..20: the board's count stayed anchored on the removed battery's 11-15 rest.
  const fromS = s.chargeFromS ?? null;
  const socState = socStateForBattery(live ? live.socState : s.socState, fromS);
  const tempOk = s.tempValid !== false && socState?.tempValid !== false;
  const row = s.lastSample;
  const readingAny = s.movedBoard ? null
    : live?.reading ? { ...live.reading, tempValid: tempOk }
      : row ? { epochS: row.epoch_s, volts: row.volts, amps: row.amps, tempC: row.temp_c, tempValid: tempOk } : null;
  const reading = readingAny && fromS != null && !(readingAny.epochS >= fromS) ? null : readingAny;
  const ci = s.chargeInputs ?? null;
  const deviceId = s.deviceId ?? s.device?.device_id ?? null;
  return {
    socState,
    reading,
    stopS: reading ? stopForReading(ci?.stop, reading.epochS, live ? live.engine : null) : null,
    // E52: the settling correction's clock, the earliest the engine can have stopped (never later than stopS).
    earliestStopS: reading ? earliestStopForReading(ci?.stop, reading.epochS, live ? live.engine : null) : null,
    // E52 (round 3): where the quiet run the reading ends begins; the correction waits for SETTLING_QUIET_S of it.
    quietSinceS: reading ? quietSinceForReading(ci?.stop, reading.epochS, live ? live.engine : null) : null,
    board: boardForBattery(live ? live.board : ci?.board ?? null, fromS),
    // ⚠️ NO CHARGE ON A VEHICLE WHOSE BOARD HAS MOVED ON: a car with no board on it has no current reading.
    lastRest: s.movedBoard ? null : lastRestArg(restForBattery(s.lastRest, fromS), nowS),
    ...(fromS != null ? { batteryFromS: fromS } : {}),
    chemistry: (s.battery?.chemistry ?? Chemistry.Flooded) as Chemistry,
    nowS,
    // B3.2: the count's capacity comes from the battery's rating; without it there is no phone count.
    battery: s.battery,
    cal: ci?.cal ?? (deviceId ? { deviceId } : null),
  };
}

/** The state of charge a vehicle shows (chargeFigure over chargeFigureArgs). */
export function shownChargeFigure(s: ShownChargeInputs, nowS: number, live?: LiveChargeInputs | null): QualifiedChargeFigure {
  return chargeFigure(chargeFigureArgs(s, nowS, live));
}
