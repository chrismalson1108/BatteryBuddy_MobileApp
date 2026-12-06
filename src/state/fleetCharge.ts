/**
 * The charge-and-seed block of the fleet refresh (moved verbatim out of
 * store.ts refreshFleet, B0.2 SEAMS). Runs after vehicleHealth, on the
 * chemistry, stored OCV rows and clock it read.
 */

import type { Chemistry } from '../device/contract';
import * as DB from '../db';
import { freshenLoadedSocState, seedSocFromOcv, type SocState } from '../domain/estimation';
import {
  boardCountFromEstimator, engineStopFromLog, gapShowsActivity, type ChargeInputs,
} from '../domain/socCharge';
import { boardChargeCal } from '../domain/zeroState';
import { rawStateMeaning } from '../domain/rawState';
import { exclusionIndex, type DqAnnotation } from '../domain/dataQuality';
import { countSeedExclusion } from '../domain/vehicleView';
import { loadPersistedSocState, unverifiedGapFrom } from './socPersist';
import { crankTableCompleteTo } from './crankListMark';
import { TEMP_NOT_MEASURED, buildRests, latestBest, type Best } from '../domain/restReadings';
import { tempInvalidAtFor, tempValidAt } from '../lib/tempHealth';
import type { VehicleSummary } from './store';
import { loadShownLastRest, tempVerdicts, type TempVerdict } from './restInputs';
import { legacySeedBest, legacySeedState } from '../domain/alertInputs';
import { boardForBattery, restForBattery, socStateForBattery } from '../domain/shownCharge';

export interface VehicleChargeArgs {
  device: DB.DeviceRow;
  chem: Chemistry;
  ocv: DB.OcvRow[];
  nowS: number;
  /**
   * E45 (b): when the current battery's readings begin (shownCharge.batteryChargeFromS); null/absent for a vehicle's
   * first battery. Every anchor, rest, count and board read from before it is left out of the summary - the screens,
   * My Vehicles and the alert pass all read these fields - so the removed battery's charge is never this one's.
   */
  fromS?: number | null;
}

export interface VehicleCharge {
  socState: SocState | null;
  lastRest: VehicleSummary['lastRest'];
  lastSample: DB.SampleRow | null;
  /** What chargeFigure needs beyond the state and the readings: the engine stop, the board's count, the calibration (B3.2). */
  chargeInputs: ChargeInputs;
  /**
   * B4.4 (D51, alerts only, never displayed): today's seed from the newest reading after 4 h or more of
   * rest - what batch-1's connect fallback seeded from a 4 h phone row B3.2 no longer writes. The alert
   * reads it only while the state holds no anchor (alerts.ts AlertContext.legacySeed).
   */
  legacySeed?: SocState | null;
}

export async function vehicleCharge(args: VehicleChargeArgs): Promise<VehicleCharge> {
  const { device, chem, ocv, nowS } = args;
  const fromS = args.fromS ?? null;
  const ownBattery = (atS: number) => fromS == null || atS >= fromS;
  let socState: SocState | null = null;
  let lastSample: DB.SampleRow | null = null;
  // B5.5: the board's annotations, read once, for the count seeds' and the last rest's exclusion (restChargeExclusion).
  // Unreadable: none, as the vehicle screen reads them (the count's own temperature check still fails closed).
  let anns: DqAnnotation[] = [];
  try { anns = await DB.listAnnotations(device.device_id); } catch { anns = []; }
  /** A count whose 12-hour seed lies under a window excluding 'ocv' or 'charge' (countSeedExclusion): unanchored. */
  const refuseExcludedSeed = (st: SocState | null): SocState | null => {
    const k = st?.count;
    if (!st || !k || !countSeedExclusion(anns, device.device_id, k)) return st;
    return { ...st, count: { ...k, anchored: false, soc: 0, gapUnverifiedFromS: null } };
  };
  // ⚠️ WHILE THE CRANK LIST FAILS THE CRANK TABLE IS INCOMPLETE (C1; crankListMark.ts): every gap judged
  // here ends at nowS, past the complete-to time, so it is USED (gapUsed); the engine stop is taken as late
  // as the log allows (chargeInputsFor). Read before the count block, which a source-text test bounds.
  const cranksCompleteTo = await crankTableCompleteTo(device.device_id);
  const cranksIncomplete = cranksCompleteTo != null && nowS > cranksCompleteTo;
  // ⚠️ THE PERSISTED COUNT IS RE-JUDGED ON THE LOG OF ITS GAP (plan B3.2, C5).
  // The phone never counts while disconnected: a count saved more than 12 h
  // ago, or before a drive, a charge or a crank the log now shows, is refused
  // (freshenLoadedSocState); otherwise the gap is carried as unobserved time.
  // The legacy fields are kept exactly as loaded (D51: the alert path).
  const persisted = await loadPersistedSocState(device.device_id);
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
  // The SEED must come from the newest rest - a reading from before the
  // last drive is not where the battery is now. (The "last rest" a gauge
  // quotes is the vehicle screen's own since E35: loadShownLastRest.)
  let picked: Best | null = null;
  let seedBest: Best | null = null;
  // ⚠️ A READING AT A TEMPERATURE NOBODY MEASURED SEEDS NOTHING AND QUOTES NO
  // PERCENTAGE (plan B1.6, D6): Best.tempValid follows the annotations AND the
  // log (confirmBest, below), and an invalid one travels on as a null
  // temperature, which seedSocFromOcv and chargeFigure both refuse.
  let tempInvalidAt: ((epochS: number, tempC: number | null) => boolean) | undefined;
  let log: DB.SampleRow[] = [];
  try { log = await DB.listSamples(device.device_id, nowS - 26 * 3600); } catch { log = []; }
  let crankEpochs: (number | null)[] = [];
  try { crankEpochs = (await DB.listCranks(device.device_id, 20)).map((c) => c.epochS); } catch { crankEpochs = []; }
  /** C5 over (fromS, nowS]: used, past the complete crank table, or not shown quiet by a log. */
  const gapUsed = (fromS: number) => {
    if (cranksIncomplete) return true;
    const g = gapShowsActivity(log, crankEpochs, fromS, nowS);
    return g.active || !g.covered;
  };
  if (persisted.state) {
    // ⚠️ FROM THE OLDEST UNVERIFIED MOMENT, NOT ONLY THE LAST SAVE (C5). A connect that dropped before its
    // first sync left its gap unchecked while later saves moved soc:saved_at forward (socPersist).
    const from = unverifiedGapFrom(persisted);
    socState = freshenLoadedSocState(persisted.state, nowS, persisted.savedAtS,
      { active: from != null ? gapUsed(from) : true });
    socState = socStateForBattery(socState, fromS);   // E45 (b)
    // ⚠️ A PERSISTED SEED COUNT'S READING IS JUDGED HERE TOO, EVERY TIME (B3.2 review round 4). The live
    // path re-judges a seed12h count's temperature after its first sync (store.ts recheckCountSeed), but
    // the home card can read the saved count before that runs: a refresh between insertSamples and
    // recheckCountSeed, a device switch mid-sync, the app killed between the two - and the "unchecked
    // since" mark that re-arms the live check is written best-effort. So a freshly synced, quiet gap could
    // pass here with the seed's temperature never judged. Judged on the log as it now stands; refused or
    // unreadable drops ONLY the count (the legacy fields stay as loaded, D51). Not saved: the live path
    // judges it again at connect.
    const pc = socState?.count;
    if (socState && pc?.anchored && pc.anchorKind === 'seed12h') {
      let ok = false;
      if (pc.anchorTempValid !== false && pc.anchorEpochS != null && Number.isFinite(pc.anchorEpochS)
        && pc.anchorTempC != null && Number.isFinite(pc.anchorTempC)) {
        try { ok = (await tempValidAt(device.device_id, pc.anchorEpochS, pc.anchorTempC)).valid; } catch { ok = false; }
      }
      if (!ok) socState = { ...socState, count: { ...pc, anchored: false, soc: 0, gapUnverifiedFromS: null } };
      // ⚠️ B5.5 (review round 6): and never a count seeded from a rest a data-quality window excludes.
      else socState = refuseExcludedSeed(socState);
    }
  }
  try { tempInvalidAt = await tempInvalidAtFor(device.device_id, log); } catch { tempInvalidAt = undefined; }
  const validAt = tempVerdicts(device.device_id);   // E35: shared with loadShownLastRest below
  const confirm = (b: Best | null) => confirmBest(validAt, b);
  try {
    const rests = buildRests({
      log,
      board: await DB.listBoardOcv(device.device_id),
      stored: ocv,
      reads: await DB.listBoardOcvReads(device.device_id),
      tempInvalidAt,
    });
    picked = await confirm(latestBest(rests)?.best ?? null);
    seedBest = await confirm(legacySeedBest(rests));
  } catch { /* the stored pick below still answers */ }
  // ⚠️ A REFUSED PERSISTED COUNT DOES NOT HIDE A VALID 12-HOUR SEED (the connect path's freshestCount):
  // the legacy fields stay as loaded (D51); only the count is taken from the seed.
  // B5.5 (review round 6): a seed from an excluded rest anchors no count (refuseExcludedSeed; legacy fields as before).
  const seedFromPick = () => (picked && picked.kind === 'direct' && picked.restedS != null && ownBattery(picked.atS)
    ? refuseExcludedSeed(seedSocFromOcv(
        { epoch_s: picked.atS, volts: picked.volts, temp_c: picked.tempValid ? picked.tempC : null, rested_s: picked.restedS },
        chem, nowS, { gapActive: gapUsed(picked.atS) },
      ))
    : null);
  if (socState && !socState.count?.anchored) {
    const seeded = seedFromPick();
    if (seeded?.count?.anchored) socState = { ...socState, count: seeded.count };
  }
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
    // ⚠️ THE COUNT SEEDS ONLY FROM A 12-HOUR READING, AND ONLY WHEN THE LOG
    // SINCE IT SHOWS THE BATTERY UNUSED (plan B3.2, C5): seedSocFromOcv's count
    // checks the 12 h; gapActive is this log's verdict on the time since. The
    // legacy fields seed as before (D51).
    socState = seedFromPick();
  }
  // One row, not thirty days of them boxed into JS to read the last
  // element (W2-127). Both bounds are kept: see DB.latestSample.
  lastSample = await DB.latestSample(device.device_id, Math.floor(Date.now() / 1000) - 30 * 86400);
  const chargeInputsAll = await chargeInputsFor(device, log, crankEpochs, lastSample, nowS, tempInvalidAt, cranksCompleteTo);
  // E45 (b): the board's count, refused when its anchor can predate the current battery (shownCharge.boardForBattery).
  const chargeInputs: ChargeInputs = { ...chargeInputsAll, board: boardForBattery(chargeInputsAll.board, fromS) };
  // ⚠️ THE LAST REST IS THE VEHICLE SCREEN'S, BUILT BY THE SAME LOADER AND FUNCTIONS (OPEN_WORK E35). It came from the
  // 26 h log above, which at 15:00Z began 12 h into Luke's 17.4 h rest of 2026-11-10: My Vehicles took it as 5.4 h
  // old, its settling bound withheld the figure, and the card read "no reading yet" beside the vehicle screen's
  // "100 %, last rest, 21 h ago". The day before the newest stored sample, back to the drive before it, judged and
  // qualified as the screen judges it (state/restInputs.ts loadShownLastRest): never a settling reading (R2), its
  // temperature verdict (B1.6), its data-quality exclusion (B5.5 NEW-1) and "driven since" travel with it.
  // Unreadable annotations: none, as the screen reads them.
  const lastRest: VehicleSummary['lastRest'] = restForBattery(await loadShownLastRest(device.device_id, {
    nowS, chemistry: chem, cal: chargeInputs.cal, annotations: anns, validAt,
  }), fromS);
  // E45 (b): never a seed (the phone's, above, or the alerts' legacy one) from the removed battery's rest.
  const ownSeed = seedBest && ownBattery(seedBest.atS) ? seedBest : null;
  return { socState, lastRest, lastSample, chargeInputs, legacySeed: legacySeedState(ownSeed, chem, nowS) };
}

/**
 * ⚠️ THE CHARGE FIGURE'S OTHER INPUTS, FROM THE SAME LOG (B3.2 review). chargeFigure's voltage tier needs
 * when the engine stopped, its board tier needs the board's count and the log since its anchor, and both
 * counts need the board's calibration. None of them was passed, so every voltage figure took the
 * 65-minute bound and the board's count never reached a screen. Each piece fails closed: an unreadable
 * table leaves that input absent (the 65-minute bound, no board tier, an unzeroed calibration).
 */
async function chargeInputsFor(
  device: DB.DeviceRow, log: DB.SampleRow[], crankEpochs: (number | null)[], lastSample: DB.SampleRow | null, nowS: number,
  tempInvalidAt: ((epochS: number, tempC: number | null) => boolean) | undefined,
  cranksCompleteTo: number | null = null,
): Promise<ChargeInputs> {
  const id = device.device_id;
  let est: DB.EstimatorStateRow | null = null;
  try { est = await DB.latestEstimatorState(id); } catch { est = null; }
  let cal: ChargeInputs['cal'] = null;
  try {
    const latest = await DB.latestDeviceCalibration(id);
    if (latest) {
      const run = await DB.deviceCalibrationForSync(id, 0, 5000);
      // Truncated (the newest snapshot not among them): only the newest is known, so the zero is taken
      // as made at that read - the latest it can have been.
      const snaps = run.length && run[run.length - 1].read_at === latest.read_at ? run : [latest];
      // The zero as every surface decides it (zeroState, OPEN_WORK E38): the snapshots, devices.zeroed only as placed.
      cal = boardChargeCal(snaps, device.zeroed, id);
    } else {
      // No snapshot: this phone's own read, zeroed from now at the latest (zeroState rule 2).
      cal = boardChargeCal([], device.zeroed, id, { nowS });
    }
  } catch {
    cal = { deviceId: id };
  }
  // RawState park_seconds of an OPEN park: the board's own stop, one more candidate (the latest wins).
  const parkStartS = est && est.park_open === 1 && Number.isFinite(est.park_seconds) && est.park_seconds != null
    ? est.read_at - est.park_seconds : null;
  const atS = lastSample?.epoch_s ?? nowS;
  // ⚠️ AS LATE AS THE LOG ALLOWS WHILE THE CRANK TABLE IS INCOMPLETE (C1 review rounds 2 and 3). A crank is
  // one of the stop's candidates (a start whose run the log may not show), and a missing one can only make
  // the true stop LATER. Every crank only the board holds was in its ring when a failing pass asked for the
  // list, before that pass read its samples (the board logging all the while), so it lies before, or within
  // one 60 s row after, the log's newest row: the latest stop the log allows is that row (stopS = asOfS), the
  // bound engineStopFromLog gives for a crank there. A reading at that row is then under 65 min whatever the
  // crank's exact second; a later one is judged by stopForReading's own coverage rule, as without C1.
  // NOT "unknown" (round 2): stopForReading then returns null and chargeFigure takes h = 65 min, the
  // NARROWEST settling term it shows, which skipped the under-65-minute withhold for a reading minutes
  // after a drive. Nor the log cut at the complete-to time: a log that ends up to LOG_GAP_S before the
  // reading is accepted, so a crank in that stretch would be missed. No log: unknown, as before.
  const logStop = engineStopFromLog(log, atS, { crankEpochs, parkStartS });
  // E52: the EARLIEST stop is unchanged by a missing crank. It is the newest engine row, and the engine stopped at or
  // after it whatever ran later, so the settling correction still counts from it (socCharge.earliestStopForReading).
  // The quiet run is not: a crank only the board holds lies at or before the newest row (within a row after it), so
  // the run is taken to begin no earlier than that row (round 3; SETTLING_QUIET_S then waits from there).
  const stop = cranksCompleteTo != null && atS > cranksCompleteTo && logStop.asOfS != null
    ? {
      stopS: logStop.asOfS, asOfS: logStop.asOfS, earliestS: logStop.earliestS ?? null,
      quietSinceS: logStop.quietSinceS != null ? logStop.asOfS : null,
    }
    : logStop;
  let board: ChargeInputs['board'] = null;
  const fw = est?.firmware ?? device.firmware ?? null;
  if (est && est.anchor_byte != null && rawStateMeaning(fw).anchorByte) {
    try {
      const probe = boardCountFromEstimator({ row: est, firmware: fw, rows: [] });
      const ageMax = probe?.anchorAgeMaxS;
      const rows = ageMax != null && Number.isFinite(ageMax)
        ? await DB.listSamples(id, est.read_at - ageMax - 60, est.read_at + 600)
        : log;
      const anns = await DB.listAnnotations(id);
      let invalidAt = tempInvalidAt;
      try { invalidAt = await tempInvalidAtFor(id, rows); } catch { /* the 26 h verdict stands */ }
      const chargeExcluded = exclusionIndex(anns, id, 'charge');   // excludedAt's answer, indexed once
      board = boardCountFromEstimator({
        row: est, firmware: fw,
        rows: rows.map((r) => ({
          ...r,
          tempValid: !(invalidAt?.(r.epoch_s, r.temp_c) ?? false),
          excluded: chargeExcluded(r.epoch_s, r.epoch_s),
        })),
        shuntMicroOhm: cal?.shuntMicroOhm ?? null,
        anchorTempInvalid: invalidAt,
      });
    } catch { board = null; }
  }
  return { stop, board, cal };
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
async function confirmBest(validAt: TempVerdict, b: Best | null): Promise<Best | null> {
  if (!b || !b.tempValid) return b;
  // tempVerdicts: an unreachable verdict is not valid, as the try/catch here said before.
  const ok = await validAt(b.atS, b.tempC);
  return ok ? b : { ...b, tempValid: false, pctWithheld: TEMP_NOT_MEASURED };
}
