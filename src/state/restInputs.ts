/**
 * The rows a vehicle's resting reading is built from, read ONE way (OPEN_WORK E35): by the vehicle screen for its
 * rests, resting card and gauge, and by the fleet refresh (fleetCharge) for VehicleSummary.lastRest, which My Vehicles
 * and the alert pass read. Moved verbatim out of vehicle/[id].tsx's load.
 *
 * ⚠️ THE FLEET READ A DIFFERENT DAY, AND THE TWO SCREENS DISAGREED. fleetCharge built its rests from the 26 hours
 * before NOW; the vehicle screen from the day before the NEWEST STORED SAMPLE, back to the drive before it (B5.4, D4).
 * With the phone's newest row 14 h old, the fleet's day began 12 h into Luke's 17.4-hour rest of 2026-11-10, took
 * that rest as 5.4 h old, and its settling bound withheld the figure: "no reading yet" on My Vehicles beside "100 %,
 * last rest, 21 h ago" on the car's own screen. One loader, one window, one temperature verdict.
 */

import * as DB from '../db';
import { CHARGING_VOLTS } from '../device/contract';
import { restedOcvForDisplay } from '../domain/estimation';
import { buildRests, latestBest, latestSettledBest } from '../domain/restReadings';
import { REST_LOG_LOOKBACK_S, restLogWindowFromS, rowsBackToLastDrive } from '../domain/vehicleView';
import { shownLastRest, shownRests, type ShownRest } from '../domain/shownCharge';
import type { ChargeCal } from '../domain/socCharge';
import type { DqAnnotation } from '../domain/dataQuality';
import { tempInvalidAtFor, tempValidAt } from '../lib/tempHealth';

/** The stored OCV rows a rest is built from: the newest 200, none after `untilS` (a board that has moved on). */
export const REST_OCV_ROWS = 200;

export async function restOcvRows(deviceId: string, untilS: number | null): Promise<DB.OcvRow[]> {
  return (await DB.listOcv(deviceId, 0, REST_OCV_ROWS)).filter((r) => untilS == null || r.epoch_s <= untilS);
}

export interface RestInputs {
  /** The day before the newest stored sample (never after now), and back to the drive before it. */
  restRows: DB.SampleRow[];
  boardRows: Awaited<ReturnType<typeof DB.listBoardOcv>>;
  readRows: Awaited<ReturnType<typeof DB.listBoardOcvReads>>;
  /**
   * Is the temperature logged at `epochS` not a measurement: the annotations and this log's frozen runs
   * (tempInvalidAtFor), plus the readings a screen can quote (the settled and newest rests, the stored fallback)
   * each re-judged on the log a day either side of them (tempValidAt), which reaches a board reading older than
   * the rows held here (plan B1.6).
   */
  invalidAt: (epochS: number, tempC: number | null) => boolean;
}

/** Is the temperature logged at `atS` a measurement (lib/tempHealth.ts tempValidAt's verdict)? */
export type TempVerdict = (atS: number, tempC: number | null) => Promise<boolean>;

/**
 * tempValidAt's verdict, asked once per reading: each call reads the log a day either side of it, and the fleet
 * refresh's own count picks and this loader's rests often name the same reading. A verdict that cannot be reached
 * is not valid (B1.6: not judged is not valid).
 */
export function tempVerdicts(deviceId: string): TempVerdict {
  const memo = new Map<string, Promise<boolean>>();
  return (atS, tempC) => {
    const key = `${atS}|${tempC}`;
    let v = memo.get(key);
    if (!v) {
      v = tempValidAt(deviceId, atS, tempC).then((r) => r.valid, () => false);
      memo.set(key, v);
    }
    return v;
  };
}

/**
 * ⚠️ B5.4 (D4): THE DAY BEFORE THE NEWEST STORED SAMPLE, NOT BEFORE NOW (vehicleView.restLogWindowFromS), and back to
 * the drive before it when the rest is longer than that day (rowsBackToLastDrive) - so the card, the rest detail, the
 * rests list and the fleet build the same rest from the same rows. `nowS` is the caller's clock; `untilS` stops a
 * board that has moved on at its last start. `ocvRows` is restOcvRows'. `validAt`: the verdicts to share with the
 * caller (tempVerdicts), else this call's own.
 *
 * The window read throws as it always has (the vehicle screen's load); everything after it fails to the safe side.
 */
export async function loadRestInputs(
  deviceId: string, a: { nowS: number; untilS: number | null; ocvRows: DB.OcvRow[]; validAt?: TempVerdict },
): Promise<RestInputs> {
  const { untilS, ocvRows } = a;
  const validAt = a.validAt ?? tempVerdicts(deviceId);
  const loadNowS = untilS ?? a.nowS;
  const newestSample = await DB.latestSample(deviceId, 0, loadNowS).catch(() => null);
  const restFromS = restLogWindowFromS(newestSample?.epoch_s ?? null, loadNowS);
  const windowRows = await DB.listSamples(deviceId, restFromS, loadNowS);
  let restRows = windowRows;
  try {
    // Only the rows from the newest drive before the window on (rowsBackToLastDrive keeps no more), found in SQLite:
    // the fleet refresh runs this for every vehicle, and a car parked for a fortnight is 14 days of rows.
    const inWindow = windowRows.some((r) => Number.isFinite(r.volts) && r.volts >= CHARGING_VOLTS);
    const drive = inWindow ? null
      : await DB.latestSampleAtOrAbove(deviceId, CHARGING_VOLTS, restFromS - REST_LOG_LOOKBACK_S, restFromS - 1);
    const before = drive
      ? rowsBackToLastDrive(await DB.listSamples(deviceId, drive.epoch_s, restFromS - 1), windowRows, CHARGING_VOLTS) : [];
    if (before.length) restRows = [...before, ...windowRows];
  } catch { restRows = windowRows; }
  const boardRows = (await DB.listBoardOcv(deviceId)).filter((r) => untilS == null || r.epoch_s <= untilS);
  const readRows = (await DB.listBoardOcvReads(deviceId)).filter((r) => untilS == null || r.ocv_epoch <= untilS);
  // Plan B1.6: a resting reading at a temperature that was not measured keeps its volts and loses its percentage -
  // judged by the annotations AND the log (a frozen run), so a phone whose detectors have not run still refuses it
  // (B1.6 review). The readings a screen can quote (the settled and newest rests, the stored fallback) are each
  // re-judged on the log a day either side of them (tempValidAt), which reaches a board reading older than the
  // 24 h held here.
  const baseInvalid = await tempInvalidAtFor(deviceId, restRows).catch(() => null);
  const invalidAtS = new Set<number>();
  try {
    const built = buildRests({ log: restRows, board: boardRows, stored: ocvRows, reads: readRows, tempInvalidAt: baseInvalid ?? undefined });
    for (const b of [latestSettledBest(built)?.best, latestBest(built)?.best]) {
      if (b && b.tempValid && !(await validAt(b.atS, b.tempC))) invalidAtS.add(b.atS);
    }
    const fb = restedOcvForDisplay(ocvRows, loadNowS);
    if (fb && !(await validAt(loadNowS - fb.ageS, fb.tempC))) invalidAtS.add(loadNowS - fb.ageS);
  } catch { /* the annotation and log verdicts above still stand */ }
  const invalidAt = (epochS: number, tempC: number | null) => invalidAtS.has(epochS) || (baseInvalid?.(epochS, tempC) ?? false);
  return { restRows, boardRows, readRows, invalidAt };
}

/**
 * VehicleSummary.lastRest: the reading the charge figure's last-rest tier quotes, built exactly as the vehicle screen
 * builds its rests (loadRestInputs, then domain/shownCharge.ts shownRests and shownLastRest). `cal` is the summary's
 * chargeInputs.cal, `annotations` the board's live annotations. Any failed read: null, no rest to quote (fail closed).
 */
export async function loadShownLastRest(deviceId: string, a: {
  nowS: number; untilS?: number | null; chemistry: unknown; cal: ChargeCal | null | undefined; annotations: readonly DqAnnotation[];
  validAt?: TempVerdict;
}): Promise<ShownRest | null> {
  try {
    const untilS = a.untilS ?? null;
    const validAt = a.validAt ?? tempVerdicts(deviceId);
    const ocvRows = await restOcvRows(deviceId, untilS);
    const inp = await loadRestInputs(deviceId, { nowS: a.nowS, untilS, ocvRows, validAt });
    const rests = shownRests({
      log: inp.restRows, board: inp.boardRows, stored: ocvRows, reads: inp.readRows, tempInvalidAt: inp.invalidAt,
      chemistry: a.chemistry, cal: a.cal,
    });
    // E40: the older rest chargeFigure may quote (ShownRest.prior) is re-judged as the newest is - its temperature on
    // the log a day either side (tempValidAt), which reaches a stored reading older than these rows. One the verdict
    // refuses is passed over for the next older one; after PRIOR_REJUDGE_MAX refusals there is none (fail closed).
    const refused = new Set<number>();
    const invalidAt = (epochS: number, tempC: number | null) => refused.has(epochS) || inp.invalidAt(epochS, tempC);
    const pick = () => shownLastRest({
      rests, stored: ocvRows, nowS: untilS ?? a.nowS, annotations: a.annotations, deviceId, log: inp.restRows, invalidAt,
    });
    let shown = pick();
    while (shown?.prior) {
      if (await validAt(shown.prior.epochS, shown.prior.tempC)) return shown;
      refused.add(shown.prior.epochS);
      if (refused.size >= PRIOR_REJUDGE_MAX) {
        const { prior: _refused, ...newest } = shown;
        return newest;
      }
      shown = pick();
    }
    return shown;
  } catch {
    return null;
  }
}

/** E40: how many older rests loadShownLastRest re-judges for a prior before it gives up (each is a log read). */
export const PRIOR_REJUDGE_MAX = 3;
