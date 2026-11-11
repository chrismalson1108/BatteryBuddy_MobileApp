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
import { chargeFigure, restedOcvForDisplay, type ChargeFigureArgs, type QualifiedChargeFigure, type SocState } from './socEstimation';
import { buildRests, latestSettledBest, type BoardOcv, type BoardRead, type Rest, type RestLogRow, type StoredOcv } from './restReadings';
import { stopForReading, type BoardCountInput, type ChargeCal, type LiveEngineWatch } from './socCharge';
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
  /** Why a data-quality window excludes it (vehicleView.restChargeExclusion), or null. */
  excluded?: string | null;
}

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
  if (settled) {
    const b = settled.best;
    return {
      epochS: b.atS, volts: b.volts, tempC: b.tempValid ? b.tempC : null, tempValid: b.tempValid,
      restedS: b.restedS ?? null, drivenSince: drivenAfter(b.atS),
      excluded: restChargeExclusion(a.annotations, a.deviceId, b.atS, b.restedS, b.quality?.clockS ?? b.parkedS ?? null),
    };
  }
  const r = restedOcvForDisplay(a.stored, a.nowS);
  if (!r) return null;
  const atS = a.nowS - r.ageS;
  const restedS = a.stored.find((o) => o.epoch_s === atS)?.rested_s ?? null;
  // Not judged is not valid (B1.6): a verdict that throws refuses the temperature.
  let tempValid: boolean;
  try { tempValid = !a.invalidAt(atS, r.tempC); } catch { tempValid = false; }
  return {
    epochS: atS, volts: r.volts, tempC: tempValid ? r.tempC : null, tempValid, restedS, drivenSince: drivenAfter(atS),
    excluded: restChargeExclusion(a.annotations, a.deviceId, atS, restedS, null),
  };
}

/** chargeFigure's lastRest argument from a ShownRest, aged to `nowS`. A summary cached before E35 has no tempValid. */
export function lastRestArg(r: ShownRest | null | undefined, nowS: number): ChargeFigureArgs['lastRest'] {
  if (!r) return null;
  return {
    volts: r.volts, tempC: r.tempValid === false ? null : r.tempC, tempValid: r.tempValid !== false && r.tempC != null,
    ageS: nowS - r.epochS, restedS: r.restedS ?? null, drivenSince: r.drivenSince === true, excluded: r.excluded ?? null,
  };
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
  const socState = live ? live.socState : s.socState;
  const tempOk = s.tempValid !== false && socState?.tempValid !== false;
  const row = s.lastSample;
  const reading = s.movedBoard ? null
    : live?.reading ? { ...live.reading, tempValid: tempOk }
      : row ? { epochS: row.epoch_s, volts: row.volts, amps: row.amps, tempC: row.temp_c, tempValid: tempOk } : null;
  const ci = s.chargeInputs ?? null;
  const deviceId = s.deviceId ?? s.device?.device_id ?? null;
  return {
    socState,
    reading,
    stopS: reading ? stopForReading(ci?.stop, reading.epochS, live ? live.engine : null) : null,
    board: live ? live.board : ci?.board ?? null,
    // ⚠️ NO CHARGE ON A VEHICLE WHOSE BOARD HAS MOVED ON: a car with no board on it has no current reading.
    lastRest: s.movedBoard ? null : lastRestArg(s.lastRest, nowS),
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
