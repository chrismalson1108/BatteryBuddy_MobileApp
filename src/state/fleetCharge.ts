/**
 * The charge-and-seed block of the fleet refresh (moved verbatim out of
 * store.ts refreshFleet, B0.2 SEAMS). Runs after vehicleHealth, on the
 * chemistry, stored OCV rows and clock it read.
 */

import type { Chemistry } from '../device/contract';
import * as DB from '../db';
import { restedOcvForDisplay, seedSocFromOcv, type SocState } from '../domain/estimation';
import { TEMP_NOT_MEASURED, buildRests, latestBest, latestSettledBest, type Best } from '../domain/restReadings';
import { tempInvalidAtFor, tempValidAt } from '../lib/tempHealth';
import type { VehicleSummary } from './store';

export interface VehicleChargeArgs {
  device: DB.DeviceRow;
  chem: Chemistry;
  ocv: DB.OcvRow[];
  nowS: number;
}

export interface VehicleCharge {
  socState: SocState | null;
  lastRest: VehicleSummary['lastRest'];
  lastSample: DB.SampleRow | null;
}

export async function vehicleCharge(args: VehicleChargeArgs): Promise<VehicleCharge> {
  const { device, chem, ocv, nowS } = args;
  let socState: SocState | null = null;
  let lastSample: DB.SampleRow | null = null;
  let lastRest: VehicleSummary['lastRest'] = null;
  socState = await DB.loadSocState(device.device_id);
  // ⚠️ THE FLEET LIST READ ONLY THIS PHONE'S OWN FILTER STATE, AND THAT IS
  // THE ONE THING THAT NEVER SYNCS. soc_state is deliberately local -
  // it is the live integrator, and sharing it would let whichever phone
  // synced last overwrite the other's estimate mid-drive. But the
  // consequence was that HEALTH survived a fresh phone (cranks do sync)
  // and CHARGE did not, so a second phone, a reinstall, or simply never
  // having connected to that board showed "not measured" for ever while a
  // real device-measured OCV sat in ocv_readings, synced, unread.
  // socStateFromOcv's own header says this data "was already in the app
  // and the gauge ignored it"; the connect path was taught to read it and
  // this path was not.
  // ⚠️ THE READING THAT COUNTS, NOT THE NEWEST STORED ROW (build 47).
  // The board measures once at 65 minutes and the voltage keeps
  // sliding for hours - 20 to 115 mV on every real rest so far - so
  // once the car has sat 4 hours the latest reading off the battery is
  // the "last rest" (domain/restReadings.ts). A day of the log is
  // enough: a rest that began before it has met every threshold. The
  // stored pick stays the answer when there is no log at all.
  // Two picks from one build. The SEED must come from the newest rest -
  // a reading from before the last drive is not where the battery is
  // now. The "last rest" a gauge quotes must have SETTLED, which in
  // the hours after a drive the newest rest has not (latestSettledBest).
  let picked: Best | null = null;
  let settledPick: Best | null = null;
  // ⚠️ A READING AT A TEMPERATURE NOBODY MEASURED SEEDS NOTHING AND QUOTES NO
  // PERCENTAGE (plan B1.6, D6): Best.tempValid follows the annotations AND the
  // log (confirmBest, below), and an invalid one travels on as a null
  // temperature, which seedSocFromOcv and chargeFigure both refuse.
  let tempInvalidAt: ((epochS: number, tempC: number | null) => boolean) | undefined;
  let log: DB.SampleRow[] = [];
  try { log = await DB.listSamples(device.device_id, nowS - 26 * 3600); } catch { log = []; }
  try { tempInvalidAt = await tempInvalidAtFor(device.device_id, log); } catch { tempInvalidAt = undefined; }
  const confirm = (b: Best | null) => confirmBest(device.device_id, b);
  try {
    const rests = buildRests({
      log,
      board: await DB.listBoardOcv(device.device_id),
      stored: ocv,
      reads: await DB.listBoardOcvReads(device.device_id),
      tempInvalidAt,
    });
    picked = await confirm(latestBest(rests)?.best ?? null);
    settledPick = await confirm(latestSettledBest(rests)?.best ?? null);
  } catch { /* the stored pick below still answers */ }
  if (!socState) {
    // ⚠️ THE ONE GUARDED SEED, SHARED WITH connectTo (W1-071). Stale
    // anchors are refused rather than aged into a confident guess, and
    // the age is carried so the decay clock does not restart.
    //
    // ⚠️ R2 (field data 2026-10-06): this used to seed from ocv[0] - the
    // newest STORED row, whatever its source. On this car the board's
    // 65-minute "settled" reading (method 3) reads 20-100 mV high every
    // time - it has not finished relaxing - so the estimate anchored
    // "Confirmed/Estimated" at a wrong, falling-for-hours voltage.
    // picked.kind === 'direct' is bestOf()'s "read after >=
    // SETTLED_REST_S of rest" category (restReadings.ts), which already prefers
    // a later direct reading over an earlier board one and already
    // counts the board's own 12 h reading as direct - so a legitimate
    // anchor is not refused, only the too-early one. 'prediction' and
    // 'settling' picks are left for chargeFigure's lower, honestly
    // labelled tiers via lastRest below, rather than anchored outright.
    socState = picked && picked.kind === 'direct' && picked.restedS != null
      ? seedSocFromOcv(
          { epoch_s: picked.atS, volts: picked.volts, temp_c: picked.tempValid ? picked.tempC : null, rested_s: picked.restedS },
          chem, nowS,
        )
      : null;
  }
  {
    // ⚠️ NEVER A READING STILL SETTLING (R2). chargeFigure shows this
    // tier only once the newest log row is 6 h old - i.e. the phone
    // left the car - and a settling pick then sat on the card all night
    // as "100%, last rest" from surface charge. The stored rows answer
    // when the log has no settled rest at all.
    const rested = settledPick ? null : restedOcvForDisplay(ocv, nowS);
    const restedAt = rested ? nowS - rested.ageS : 0;
    let restedTempOk = rested != null && !(tempInvalidAt?.(restedAt, rested.tempC) ?? false);
    if (restedTempOk && rested) {
      try { restedTempOk = (await tempValidAt(device.device_id, restedAt, rested.tempC)).valid; } catch { restedTempOk = false; }
    }
    lastRest = settledPick ? { epochS: settledPick.atS, volts: settledPick.volts, tempC: settledPick.tempValid ? settledPick.tempC : null }
      : rested ? { epochS: restedAt, volts: rested.volts, tempC: restedTempOk ? rested.tempC : null } : null;
  }
  // One row, not thirty days of them boxed into JS to read the last
  // element (W2-127). Both bounds are kept: see DB.latestSample.
  lastSample = await DB.latestSample(device.device_id, Math.floor(Date.now() / 1000) - 30 * 86400);
  return { socState, lastRest, lastSample };
}

/**
 * ⚠️ THE LOG, NOT ONLY THE ANNOTATIONS (B1.6 review). Annotations exist only
 * after the detectors run (the end of a cloud pull), so a phone with no cloud
 * seeded the fleet counter from a reading at a frozen temperature and the home
 * card said "89 %, Confirmed". buildRests judges its own 26 h log; each pick
 * that survives is re-judged here by tempValidAt, which reads the log a day
 * either side of the reading, so a board reading older than that log is still
 * judged on its own rest. A failed read refuses.
 */
async function confirmBest(deviceId: string, b: Best | null): Promise<Best | null> {
  if (!b || !b.tempValid) return b;
  let ok = false;
  try { ok = (await tempValidAt(deviceId, b.atS, b.tempC)).valid; } catch { ok = false; }
  return ok ? b : { ...b, tempValid: false, pctWithheld: TEMP_NOT_MEASURED };
}
