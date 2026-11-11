/**
 * The charge-and-seed block of the fleet refresh (moved verbatim out of
 * store.ts refreshFleet, B0.2 SEAMS). Runs after vehicleHealth, on the
 * chemistry, stored OCV rows and clock it read.
 */

import type { Chemistry } from '../device/contract';
import * as DB from '../db';
import { freshenLoadedSocState, restedOcvForDisplay, seedSocFromOcv, type SocState } from '../domain/estimation';
import {
  boardCountFromEstimator, engineStopFromLog, gapShowsActivity, type ChargeInputs,
} from '../domain/socCharge';
import { boardChargeCal } from '../domain/zeroState';
import { rawStateMeaning } from '../domain/rawState';
import { exclusionIndex, type DqAnnotation } from '../domain/dataQuality';
import { countSeedExclusion, restChargeExclusion } from '../domain/vehicleView';
import { CHARGING_VOLTS } from '../device/contract';
import { loadPersistedSocState, unverifiedGapFrom } from './socPersist';
import { crankTableCompleteTo } from './crankListMark';
import { TEMP_NOT_MEASURED, buildRests, latestBest, latestSettledBest, type Best } from '../domain/restReadings';
import { tempInvalidAtFor, tempValidAt } from '../lib/tempHealth';
import type { VehicleSummary } from './store';
import { legacySeedBest, legacySeedState } from '../domain/alertInputs';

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
  let socState: SocState | null = null;
  let lastSample: DB.SampleRow | null = null;
  let lastRest: VehicleSummary['lastRest'] = null;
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
  // Two picks from one build. The SEED must come from the newest rest -
  // a reading from before the last drive is not where the battery is
  // now. The "last rest" a gauge quotes must have SETTLED, which in
  // the hours after a drive the newest rest has not (latestSettledBest).
  let picked: Best | null = null;
  let settledPick: Best | null = null;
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
    seedBest = await confirm(legacySeedBest(rests));
  } catch { /* the stored pick below still answers */ }
  // ⚠️ A REFUSED PERSISTED COUNT DOES NOT HIDE A VALID 12-HOUR SEED (the connect path's freshestCount):
  // the legacy fields stay as loaded (D51); only the count is taken from the seed.
  // B5.5 (review round 6): a seed from an excluded rest anchors no count (refuseExcludedSeed; legacy fields as before).
  const seedFromPick = () => (picked && picked.kind === 'direct' && picked.restedS != null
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
    // restedS: the rest it was read after (its settling term); drivenSince: an engine row is newer (B3.2).
    const drivenAfter = (atS: number) => log.some((r) => r.epoch_s > atS && Number.isFinite(r.volts) && r.volts >= CHARGING_VOLTS);
    lastRest = settledPick
      ? { epochS: settledPick.atS, volts: settledPick.volts, tempC: settledPick.tempValid ? settledPick.tempC : null, restedS: settledPick.restedS ?? null, drivenSince: drivenAfter(settledPick.atS) }
      : rested ? { epochS: restedAt, volts: rested.volts, tempC: restedTempOk ? rested.tempC : null, restedS: restedOcvRestedS(ocv, restedAt), drivenSince: drivenAfter(restedAt) } : null;
    // ⚠️ B5.5 (NEW-1): THE VEHICLE SCREEN'S EXCLUSION, ON THE SAME READING (vehicleView.restChargeExclusion over the
    // rest behind it, 'ocv' then 'charge'), so the home card, the alert inputs built from this summary and the
    // vehicle screen withhold the same rest for the same reason. Unreadable annotations: none, as the screen reads.
    if (lastRest) {
      const clockS = settledPick ? settledPick.parkedS ?? null : null;
      const excluded = restChargeExclusion(anns, device.device_id, lastRest.epochS, lastRest.restedS, clockS);
      if (excluded) lastRest = { ...lastRest, excluded };
    }
  }
  // One row, not thirty days of them boxed into JS to read the last
  // element (W2-127). Both bounds are kept: see DB.latestSample.
  lastSample = await DB.latestSample(device.device_id, Math.floor(Date.now() / 1000) - 30 * 86400);
  const chargeInputs = await chargeInputsFor(device, log, crankEpochs, lastSample, nowS, tempInvalidAt, cranksCompleteTo);
  return { socState, lastRest, lastSample, chargeInputs, legacySeed: legacySeedState(seedBest, chem, nowS) };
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
  const stop = cranksCompleteTo != null && atS > cranksCompleteTo && logStop.asOfS != null
    ? { stopS: logStop.asOfS, asOfS: logStop.asOfS }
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

/** rested_s of the stored row restedOcvForDisplay picked (the row at that epoch), or null. */
function restedOcvRestedS(ocv: DB.OcvRow[], epochS: number): number | null {
  const row = ocv.find((r) => r.epoch_s === epochS);
  return row?.rested_s ?? null;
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
