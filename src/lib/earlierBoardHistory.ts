/**
 * The charge and voltage series of an earlier monitor (OPEN_WORK E18, E20): the two charts built from a board's own log,
 * count and calibration, so they are built per board with the live board's functions and joined on screen. Starts need
 * no such step: fleetHealth.earlierBoardsMarked grades them with the live board's.
 *
 * A failed read throws. The screen then says the earlier history could not be read, rather than drawing part of it.
 */
import * as DB from '../db';
import { CHARGING_VOLTS, type Chemistry, type CrankEvent } from '../device/contract';
import { rebootSpansFrom, socAnchorsFrom, socHistory, socHistoryHours, type SocHistory } from '../domain/history';
import { exclusionIndex } from '../domain/dataQuality';
import { chargeCalFromSnapshots, voltsCalibratedAt } from '../domain/socCharge';
import type { RestedAnchor } from '../domain/sohEstimation';
import { terminalTrend } from '../domain/terminalTrend';
import { boardZeroState } from '../domain/zeroState';
import { historyCountAnchors, reanchorEpochs, restClockFromLog } from '../domain/vehicleView';
import { historyAnchors } from './crankAnchors';
import { markFrozenAnchors, markFrozenTemps, tempInvalidAtFor } from './tempHealth';
import { offsetCalFrom } from './tripParkData';

export interface EarlierHistory {
  deviceId: string;
  soc: SocHistory;
  terminal: { t: number; v: number; lo?: number; hi?: number }[];
}

/** Up to every crank a board can hold. */
const CRANK_LIMIT = 100_000;
/** An earlier board's rows change only when a sync adds some, so each is built once per what it was built from. */
const built = new Map<string, EarlierHistory>();

export async function loadEarlierHistory(board: DB.EarlierBoard, nowS: number): Promise<EarlierHistory> {
  const id = board.deviceId;
  const untilS = board.untilS;
  const within = (t: number) => untilS == null || t <= untilS;
  // From a day before its first start: the charge line leads into that start.
  const sinceS = board.firstCrankS - 86400;
  const annotations = await DB.listAnnotations(id);
  const rollups = (await DB.listRollups(id, sinceS)).filter((r) => within(r.hour_s));
  const listed: CrankEvent[] = await DB.listCranksForBatteries(id, board.batteryIds, CRANK_LIMIT);
  const key = [id, untilS, annotations.length, annotations.reduce((m, a) => Math.max(m, a.updated_at ?? 0), 0), rollups.length, listed.length].join('|');
  const hit = built.get(key);
  if (hit) return hit;

  const battery = await DB.batteryById(board.batteryIds[0]);
  const chem = (battery?.chemistry ?? board.chemistry) as Chemistry;

  const log = await DB.listSamples(id, sinceS, untilS ?? nowS);
  const snaps = await DB.listDeviceCalibration(id);
  const cal = offsetCalFrom(snaps, id, board.zeroed).cal;
  const chargeCal = snaps.length ? chargeCalFromSnapshots(snaps, id) : null;
  const judge = await tempInvalidAtFor(id, log);
  const tempInvalid = (e: number, t: number | null) => (t == null || !Number.isFinite(t) ? true : judge(e, t));
  const chargeExcluded = exclusionIndex(annotations, id, 'charge');   // excludedAt's answer, indexed once
  const hours = socHistoryHours(log.map((r) => ({
    epoch_s: r.epoch_s, volts: r.volts, amps: r.amps, temp_c: r.temp_c,
    tempValid: !tempInvalid(r.epoch_s, r.temp_c), excluded: chargeExcluded(r.epoch_s, r.epoch_s),
  })), rollups, { shuntMicroOhm: cal?.shuntMicroOhm ?? null });
  const terminal = terminalTrend(rollups, log, { nowS: untilS ?? nowS, sinceS, annotations, deviceId: id })
    .map((h) => ({ t: h.t, v: h.v, lo: h.lo, hi: h.hi }));

  const frozen = await markFrozenTemps(id, listed);
  const anchors: RestedAnchor[] = await markFrozenAnchors(id, (await historyAnchors(id, frozen, chem, null)).filter((a) => within(a.epochS)));

  const reads = (await DB.listEstimatorState(id, 0, CRANK_LIMIT)).filter((r) => untilS == null || r.read_at <= untilS + 600).map((r) => ({
    read_at: r.read_at, last_ocv_epoch: r.last_ocv_epoch, anchor_byte: r.anchor_byte ?? null, flags: r.flags ?? null, firmware: r.firmware ?? null,
    last_ocv_volts: r.last_ocv_volts, last_ocv_temp_c: r.last_ocv_temp_c, last_ocv_rested_s: r.last_ocv_rested_s, reboots: r.reboots,
  }));
  const readings = (await DB.listBoardOcv(id)).filter((r) => within(r.epoch_s));
  const countAnchors = historyCountAnchors(socAnchorsFrom({
    reads, readings, firmware: (await DB.currentFirmware(id)) ?? null, tempInvalidAt: tempInvalid,
    voltsCalibratedAt: (e) => voltsCalibratedAt(chargeCal, e),
  }), reanchorEpochs(readings, reads), { annotations, deviceId: id, restClockS: restClockFromLog(log, CHARGING_VOLTS) });
  // The zero every surface decides the same way (zeroState, OPEN_WORK E38): the snapshots, this phone's flag only as placed.
  const zeroed = boardZeroState(snaps, board.zeroed).zeroed;
  const soc = socHistory({
    raw: (await DB.listHourlySoc(id, sinceS)).filter((r) => within(r.hour_s)), rollups, anchors, chemistry: chem, sinceS, countAnchors,
    hours, rebootSpans: rebootSpansFrom(reads), ratedAh: battery?.rated_ah ?? board.ratedAh, ratedCca: battery?.rated_cca ?? null,
    zeroed, cal, deviceId: id, voltsCalibratedAt: (e) => voltsCalibratedAt(chargeCal, e), annotations,
  });

  const out: EarlierHistory = { deviceId: id, soc, terminal };
  built.set(key, out);
  return out;
}

/** Forget what was built (a test's fresh database). */
export function forgetEarlierHistory(): void { built.clear(); }
