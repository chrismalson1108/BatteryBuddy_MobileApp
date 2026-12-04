/**
 * The per-vehicle health block of the fleet refresh: the battery's cranks,
 * their marks (frozen temperature, data quality, rest class, capture
 * revision), the rested anchors the SOC gate may use, and the SoH figure with
 * its provisional companion, the wear trend and the change since monitoring
 * began. Moved out of store.ts refreshFleet (B0.2 SEAMS); refreshFleet calls
 * it, then vehicleCharge (fleetCharge.ts) with the chemistry, stored OCV rows
 * and clock it read.
 *
 * B3.3 (plan SOH-7, SOH-8, SOH-9, SOH-11, TEM-8):
 *  - the cranks are the battery's own (DB.listCranksForBattery, strict
 *    attribution), and the headline takes those of the last 45 days
 *    (headlineWindow), not the newest 30 records;
 *  - every crank is marked before grading: tempFrozen (markFrozenTemps), and
 *    dqKinds, the pre-crank temperature, restClass and captureRev
 *    (markCrankContext);
 *  - the rested anchors carry their temperature verdict (markFrozenAnchors),
 *    because the SOC gate now converts each at its own temperature (SOH-5);
 *  - rated_cca is passed as it is: no rating, no grade (D16; it was ?? 600);
 *  - capture revisions are written back to crank_events (backfill, TEM-8).
 */

import { Chemistry } from '../device/contract';
import * as DB from '../db';
import {
  HEADLINE_CRANK_WINDOW, LEGACY_ASSUMED_RATED_CCA, changeSinceMonitoringBegan, computeSoh, headlineWindow, learnedReference, provisionalSoh,
  qualifiedRestedAnchors,
  type ChangeSinceStart, type GradedCrank, type LearnedReference, type ProvisionalSoh, type RestedAnchor, type SohResult,
} from '../domain/estimation';
import { boundaries, setupBoundaries, type DqAnnotation } from '../domain/dataQuality';
import { firmwareTimeline, type FirmwareSpan } from '../domain/firmwareTimeline';
import { findGroup } from '../domain/batteryCatalog';
import { crankVerdict, type CrankVerdict } from '../domain/crankQuality';
import { wearTrend, type WearTrend } from '../domain/wearTrend';
import { preliminaryEol, type PreliminaryEol } from '../domain/eolPreliminary';
import { historyAnchors, preCrankLogAnchors } from '../lib/crankAnchors';
import { backfillCaptureRevs, markCrankContext, markFrozenAnchors, markFrozenTemps } from '../lib/tempHealth';

/** E45 (d): the end-of-life card's wording while health is on the learned basis. */
export const EOL_WITHHELD_LEARNED = 'Not enough history on this battery yet: its health is measured against its own first starts '
  + 'after it was fitted, and where it stands against the replace line needs a longer record of this battery.';

/** E46 (PR #149, question 2, Chris's delegation 2026-12-02): the health figure above is withheld (its range is wider than
 *  the Rough bar, E12), so the end-of-life card gives no verdict either - its own rule, "must not give a verdict the
 *  health figure above it withheld", which `soh.band` alone did not keep: a withheld figure still carries a band. */
export const EOL_WITHHELD_HEALTH = 'No end-of-life estimate while the health figure above is withheld: its range is still too '
  + 'wide to place this battery against the replace line.';

/** Whether the end-of-life card may be computed beside this health figure, and if not, the reason it shows (or null
 *  when the card simply has nothing yet). The learned basis has its own reason (E45 d). */
export function eolGate(soh: Pick<SohResult, 'band' | 'basis' | 'q'> | null, onLearned: boolean): { compute: boolean; withheld: string | null } {
  if (onLearned) return { compute: false, withheld: EOL_WITHHELD_LEARNED };
  if (!soh || soh.band === 'unknown' || soh.basis === 'learned') return { compute: false, withheld: null };
  if (soh.q?.tier === 'withheld') return { compute: false, withheld: EOL_WITHHELD_HEALTH };
  return { compute: true, withheld: null };
}

export interface VehicleHealthArgs {
  vehicle: DB.VehicleRow;
  battery: DB.BatteryRow | null;
  device: DB.DeviceRow;
  /** Judge as of this moment instead of now: the last start of a battery whose board has moved on. */
  atS?: number;
}

export interface VehicleHealth {
  soh: SohResult | null;
  sohProvisional: ProvisionalSoh | null;
  crankAnchors: RestedAnchor[];
  /** SOH-11: the wear trend over every marked crank of the battery (null without a battery). */
  wear: WearTrend | null;
  /** E19: where the battery stands against the replace line now, and the trend so far. Never a date. */
  eol: PreliminaryEol | null;
  /** SOH-9: the newest 10 overnight starts against the first 10 (relative, not health). */
  changeSinceStart: ChangeSinceStart | null;
  /**
   * E45 (d): the battery's learned new-battery reference (sohEstimation.learnedReference), or null. Passed into
   * computeSoh here; carried out so every other figure graded against this battery (the history) can use the same.
   */
  learnedReference: LearnedReference | null;
  /**
   * E45 (d), the lead's decision on review R-A2: why the end-of-life card is withheld, or null. A health figure on the
   * learned basis reads ~100 % by construction, while the card's replace line rides on the rated rule of thumb ("implied
   * 502 CCA, 83 % of the line" on 1c8f5733cfae's new battery) - two verdicts on two references. Withheld instead.
   */
  eolWithheld: string | null;
  /** Read here and handed to vehicleCharge, which used them in the same pass before the split. */
  chem: Chemistry;
  ocv: DB.OcvRow[];
  nowS: number;
}

/**
 * The device's firmware timeline from what the phone holds (TEM-8): the
 * estimator reads' firmware column, app events, and the firmware the board
 * reported at the last connection (devices.firmware) as an observation now -
 * so the newest cranks are placed when nothing changed since the last read,
 * and fall in an ambiguity window when the version did change.
 */
export async function deviceTimeline(deviceId: string, nowS: number): Promise<FirmwareSpan[]> {
  let reads: { read_at: number; firmware?: string | null }[] = [];
  let events: DB.AppEventRow[] = [];
  try { reads = await DB.listEstimatorState(deviceId, 0, 100_000); } catch { reads = []; }
  try { events = await DB.listAppEventsOfDevice(deviceId, 5000); } catch { events = []; }
  try {
    const fw = await DB.currentFirmware(deviceId);
    if (fw) reads = [...reads, { read_at: nowS, firmware: fw }];
  } catch { /* no current version: the reads and events decide */ }
  return firmwareTimeline(deviceId, reads, events);
}

async function annotationsOf(deviceId: string): Promise<DqAnnotation[]> {
  try { return await DB.listAnnotations(deviceId); } catch { return []; }
}

/** seq is unique per board, so a merged list offsets each earlier board's to keep every start distinct. */
export const POOLED_SEQ_STEP = 10_000_000;

/**
 * The in-memory key an earlier board's start takes in a merged list.
 *
 * ⚠️ A RE-KEYED START (seq < 0, src/domain/crankKey.ts) IS MOVED THE OTHER WAY.
 * Adding the step to -(epoch * 1e6 + boardSeq) would land it among this board's
 * own re-keys and below POOLED_SEQ_STEP, so `seq < POOLED_SEQ_STEP` ("this
 * board's starts") would claim it; subtracting keeps it negative, and
 * isPooledFromEarlierBoard says which it is. Never stored.
 */
export function pooledSeq(seq: number, boardIndex: number): number {
  return seq < 0 ? seq - (boardIndex + 1) * POOLED_SEQ_STEP : seq + (boardIndex + 1) * POOLED_SEQ_STEP;
}
const pooledFromEarlier = new WeakMap<object, { deviceId: string; seq: number }>();
/** True for a start earlierBoardsMarked pooled in from a board merged into this vehicle. */
export function isPooledFromEarlierBoard(c: object): boolean {
  return pooledFromEarlier.has(c);
}
const earlierMarked = new Map<string, { cranks: GradedCrank[]; anchors: RestedAnchor[] }>();

/**
 * crankVerdict's verdicts on the starts of a health figure's window, by board and seq, for the session. A verdict cannot
 * change once the trace is on the phone (lib/weakVerdicts.ts), so each trace is read once; a start whose trace did not
 * read back is not cached, and is asked again on the next refresh (a sync may bring it). The key also carries the
 * start's time and flags, so if a different start is ever stored under the same seq (a board's rows deleted on the
 * phone and pulled again), the old start's verdict is not reused for it.
 */
const verdictCache = new Map<string, CrankVerdict>();

/**
 * E46 D1: run `grade` (computeSoh) with the verdicts the factor "Cranking voltage" reads. The factor asks for every
 * start of the headline window (the last 45 days, less no-starts and records that are not starts), not only the
 * headline's, so the first pass answers from the cache and notes the starts it could not; their traces are read, and
 * only if one of them gave a verdict is the figure graded again. The first refresh of a session reads up to one
 * window of traces per vehicle; a warm refresh is one pass; a start with no trace costs one lookup, never a second
 * pass.
 */
async function withCrankVerdicts<T>(
  deviceId: string, grade: (verdictOf: (c: GradedCrank) => CrankVerdict | undefined) => T,
): Promise<T> {
  const keyOf = (c: GradedCrank) => {
    const from = pooledFromEarlier.get(c);
    const k = from ? { deviceId: from.deviceId, seq: from.seq } : { deviceId, seq: c.seq };
    return { ...k, key: `${k.deviceId}:${k.seq}:${c.epochS ?? '-'}:${c.flags}` };
  };
  const missing = new Map<string, { deviceId: string; seq: number; crank: GradedCrank }>();
  const first = grade((c) => {
    const { key, ...k } = keyOf(c);
    const v = verdictCache.get(key);
    if (!v) missing.set(key, { ...k, crank: c });
    return v;
  });
  let found = false;
  for (const [key, m] of missing) {
    let wave: Awaited<ReturnType<typeof DB.getWaveform>> = null;
    try { wave = await DB.getWaveform(m.deviceId, m.seq); } catch { wave = null; }
    if (!wave || !wave.length) continue;
    const v = crankVerdict(m.crank, wave);
    verdictCache.set(key, v);
    if (v.weak != null) found = true;
  }
  return found ? grade((c) => verdictCache.get(keyOf(c).key)) : first;
}

/**
 * The starts and rested anchors of the boards merged into a vehicle, marked as the live board's are (Chris, 2026-11-05:
 * Luke's car reads as if it had one monitor, OPEN_WORK E20). A retired board's rows rarely change, and this runs on
 * every fleet refresh, so each is marked once per what it was marked from: a sync lands a board's starts before its
 * log, and a mark taken in between would otherwise stand until the next launch.
 *
 * ⚠️ fromS IS THE CURRENT BATTERY'S START. A merged car can still get a new battery, and the old battery's starts are
 * no part of its health.
 */
export async function earlierBoardsMarked(
  boards: readonly DB.EarlierBoard[], fromS: number | null = null,
): Promise<{ cranks: GradedCrank[]; anchors: RestedAnchor[]; boundaries: number[]; setups: number[] }> {
  const cranks: GradedCrank[] = [];
  const anchors: RestedAnchor[] = [];
  const bounds: number[] = [];
  const setups: number[] = [];
  for (const [i, b] of boards.entries()) {
    const listed = await DB.listCranksForBatteries(b.deviceId, b.batteryIds, 100_000);
    const anns = await DB.listAnnotations(b.deviceId);
    bounds.push(...boundaries(anns, b.deviceId));
    setups.push(...setupBoundaries(anns, b.deviceId));
    const key = [b.deviceId, b.untilS, listed.length, anns.length, anns.reduce((m, a) => Math.max(m, a.updated_at ?? 0), 0),
      await DB.boardEvidenceStamp(b.deviceId)].join('|');
    let one = earlierMarked.get(key);
    if (!one) {
      const frozen = await markFrozenTemps(b.deviceId, listed);
      const timeline = await deviceTimeline(b.deviceId, Math.floor(Date.now() / 1000));
      const deviceCranks = (await DB.listCranks(b.deviceId, 100_000)).map((c) => ({ seq: c.seq, epochS: c.epochS }));
      one = {
        cranks: await markCrankContext(b.deviceId, frozen, { timeline, deviceCranks }),
        anchors: await markFrozenAnchors(b.deviceId, (await historyAnchors(b.deviceId, frozen, b.chemistry as Chemistry, null))
          .filter((a) => b.untilS == null || a.epochS <= b.untilS)),
      };
      earlierMarked.set(key, one);
    }
    const current = (t: number | null | undefined) => fromS == null || (t != null && t >= fromS);
    for (const c of one.cranks.filter((x) => current(x.epochS))) {
      const pooled = { ...c, seq: pooledSeq(c.seq, i) };
      pooledFromEarlier.set(pooled, { deviceId: b.deviceId, seq: c.seq });
      cranks.push(pooled);
    }
    anchors.push(...one.anchors.filter((a) => current(a.epochS)));
  }
  return { cranks, anchors, boundaries: bounds, setups };
}

export async function vehicleHealth(args: VehicleHealthArgs): Promise<VehicleHealth> {
  const { vehicle, battery, device } = args;
  let soh: SohResult | null = null;
  let sohProvisional: ProvisionalSoh | null = null;
  let wear: WearTrend | null = null;
  let changeSinceStart: ChangeSinceStart | null = null;
  let eol: PreliminaryEol | null = null;
  let learned: LearnedReference | null = null;
  // A battery row's chemistry is NOT NULL DEFAULT 0, so this default only
  // covers the no-battery case; a row carrying a value outside 0-3 is
  // refused downstream (computeSoh, seedSocFromOcv, and the telemetry
  // handler's stepSoc in connectInner) rather than graded on a curve
  // nobody chose.
  const chem = (battery?.chemistry ?? Chemistry.Flooded) as Chemistry;
  // Newest first; also the seed and the charge figure's "last rest"
  // when nothing fresher is known (build 45/47), and the SOC gate's R3
  // anchor below.
  const ocv = await DB.listOcv(device.device_id, 0, 50);
  const nowS = args.atS ?? Math.floor(Date.now() / 1000);
  // Only rows read after a long rest, from this battery, can lift the SOC gate.
  // The board's 65-minute prediction is not a true rested measurement.
  const batteryStartS = battery ? await DB.attributionStart(battery.id, vehicle.id) : null;
  const restedOcv = qualifiedRestedAnchors(ocv, batteryStartS);
  // Every crank of THIS battery (strict attribution): the wear trend needs
  // all of them; the headline takes the last 45 days.
  const all = battery ? await DB.listCranksForBattery(device.device_id, battery.id, 100_000) : [];
  // R3, the log half: a car that wakes itself (733a wakes at about +0.5,
  // +5.0, +7.0 and +9.5 h after key-off) often gets no 4 h+ stored row
  // before the key goes on, so its morning cranks also need the rest
  // each one ended, read from the log. B3.3: over every crank of the
  // battery, not the newest 40 - the 45-day headline window reaches further
  // back, and a crank there that lost its anchor would be re-graded on its
  // key-on v_rest and refused (each log is read once per session, and a
  // crank older than the log is remembered as a miss). Without a battery,
  // the vehicle screen's 40 as before.
  // SOH-5: the gate converts each anchor at its own temperature, so each
  // carries the B1.6 verdict (markFrozenAnchors: the log and the annotations).
  const ownAnchors = await markFrozenAnchors(device.device_id, [...restedOcv, ...(battery
    ? await preCrankLogAnchors(device.device_id, all, chem, restedOcv, Infinity)
    : await preCrankLogAnchors(device.device_id, await DB.listCranks(device.device_id, 40, null), chem, restedOcv))]);
  // ⚠️ MERGED VEHICLES ARE ONE CAR (Chris, 2026-11-05, OPEN_WORK E20): their starts and anchors join this one's, in the
  // headline, the trend and every grade. The same battery reads within 0.8 % on the two boards. A read that fails
  // leaves this board's own figures, never a partial pool.
  const earlierBoards = battery
    ? (await DB.earlierBoardsForVehicle(vehicle.id).catch(() => [])).filter((b) => b.deviceId !== device.device_id) : [];
  const earlier = earlierBoards.length
    ? await earlierBoardsMarked(earlierBoards, Math.max(battery?.installed_at ?? 0, batteryStartS ?? 0)).catch(() => null) : null;
  const crankAnchors = earlier ? [...ownAnchors, ...earlier.anchors] : ownAnchors;
  if (battery) {
    // Real now, whatever atS is: it stamps the firmware the board runs today, which is not what it ran at atS.
    const timeline = await deviceTimeline(device.device_id, Math.floor(Date.now() / 1000));
    const deviceCranks = (await DB.listCranks(device.device_id, 100_000)).map((c) => ({ seq: c.seq, epochS: c.epochS }));
    // markFrozenTemps: a crank whose temperature the log shows stuck is
    // refused, not normalised with it (data review 2026-10-20 5.1).
    const ownMarked: GradedCrank[] = await markCrankContext(device.device_id,
      await markFrozenTemps(device.device_id, all), { timeline, deviceCranks });
    const marked: GradedCrank[] = earlier
      ? [...ownMarked, ...earlier.cranks].sort((a, b) => ((b.epochS ?? 0) - (a.epochS ?? 0)) || (b.seq - a.seq))
      : ownMarked;
    const cranks = headlineWindow(marked, nowS);
    const group = battery.group_size ? findGroup(battery.group_size) : null;
    // E45 (d): a battery recorded as a replacement when it was fitted learns its own new-battery resistance from its
    // first starts (strict attribution: only ITS cranks, from the swap on). Re-cranks are judged against every crank
    // of the board and of the merged boards.
    learned = learnedReference({
      cranks: marked, chemistry: chem, installedAt: battery.installed_at,
      replacedAtS: batteryStartS, anchors: crankAnchors,
      deviceCranks: [...deviceCranks, ...(earlier?.cranks ?? []).map((c) => ({ seq: c.seq, epochS: c.epochS }))],
    });
    const sohInput = {
      cranks,
      // D51: today's rule reads the newest 30 records of any age (B3.3 review round 3);
      // `marked` keeps listCranksForBattery's order (epoch_s DESC, seq DESC).
      legacyCranks: marked.slice(0, HEADLINE_CRANK_WINDOW),
      ratedCca: battery.rated_cca,
      chemistry: chem,
      baselineResistance: battery.baseline_resistance,
      learnedReference: learned,
      installedAt: battery.installed_at,
      restedOcv: crankAnchors,
      now: nowS,
      ratedCcaSource: battery.rated_cca_source ?? null,
      groupRange: group ? { ccaMin: group.ccaMin, ccaMax: group.ccaMax } : null,
      ratedAh: battery.rated_ah,
      deviceId: device.device_id,
      ratingStandard: battery.rating_standard ?? null,
      // B4.4, provisional (D16 vs D51, OPEN_WORK E4): the alert input only.
      legacyAssumedRatedCca: LEGACY_ASSUMED_RATED_CCA,
    };
    soh = await withCrankVerdicts(device.device_id, (crankVerdictOf) => computeSoh({ ...sohInput, crankVerdictOf }));
    sohProvisional = provisionalSoh(sohInput, soh);
    const trendBoundaries = [...boundaries(await annotationsOf(device.device_id), device.device_id), ...(earlier?.boundaries ?? [])];
    wear = wearTrend(marked, {
      rRef: battery.baseline_resistance, ratedCca: battery.rated_cca, chemistry: chem, anchors: crankAnchors, nowS,
      boundaries: trendBoundaries,
    });
    // ⚠️ ONLY BESIDE A HEADLINE. computeSoh fills resistance even when it refuses one (a single start, an unknown capture),
    // and this card must not give a verdict the health figure above it withheld.
    eol = !eolGate(soh, false).compute ? null : preliminaryEol({
      rNowOhm: soh.resistance, rRef: battery.baseline_resistance, ratedCca: battery.rated_cca, chemistry: chem, cranks: marked,
      anchors: crankAnchors, boundaries: [...setupBoundaries(await annotationsOf(device.device_id), device.device_id), ...(earlier?.setups ?? [])],
      band: soh.band,
    });
    changeSinceStart = changeSinceMonitoringBegan(marked, chem, crankAnchors);
    try { await backfillCaptureRevs(device.device_id, all, timeline); } catch { /* retried next refresh */ }
  }
  // E45 (d): a figure on the learned basis (headline or provisional) has no end-of-life card yet, and says why.
  const onLearned = soh?.basis === 'learned' || (learned != null && sohProvisional?.q?.caps.includes('learned-basis') === true);
  const gate = eolGate(soh ?? null, onLearned);
  const eolWithheld = gate.withheld;
  if (!gate.compute) eol = null;
  return { soh, sohProvisional, crankAnchors, wear, eol, eolWithheld, changeSinceStart, learnedReference: learned, chem, ocv, nowS };
}
