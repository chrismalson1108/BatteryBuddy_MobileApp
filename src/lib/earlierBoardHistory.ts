/**
 * The vehicle screen's history charts for an earlier monitor (OPEN_WORK E18): the series that screen builds for its
 * live board, read through the same functions with THIS board's log, calibration, annotations, anchors and battery.
 * A board's points never mix with another's: the screen joins the finished series with a break between them.
 *
 * A failed read throws. The screen then says the earlier history could not be read, rather than drawing part of it.
 */
import * as DB from '../db';
import { CHARGING_VOLTS, type Chemistry, type CrankEvent } from '../device/contract';
import { findGroup } from '../domain/batteryCatalog';
import { boardResistancePoints, rebootSpansFrom, socAnchorsFrom, socHistory, socHistoryHours, sohHistory, sohTempGaps, type SocHistory, type SohHistoryPoint, type SohTempGap } from '../domain/history';
import { excludedAt } from '../domain/dataQuality';
import { chargeCalFromSnapshots, voltsCalibratedAt } from '../domain/socCharge';
import { isMeasurementGrade, LEGACY_ASSUMED_RATED_CCA, restedAnchorBefore, type GradedCrank, type RestedAnchor, type ResistanceTrendPoint } from '../domain/sohEstimation';
import { terminalTrend } from '../domain/terminalTrend';
import { historyCountAnchors, reanchorEpochs, restClockFromLog } from '../domain/vehicleView';
import { deviceTimeline } from '../state/fleetHealth';
import { historyAnchors } from './crankAnchors';
import { markCrankContext, markFrozenAnchors, markFrozenTemps, tempInvalidAtFor } from './tempHealth';
import { offsetCalFrom } from './tripParkData';

export interface EarlierHistory {
  deviceId: string;
  soc: SocHistory;
  soh: SohHistoryPoint[];
  terminal: { t: number; v: number; lo?: number; hi?: number }[];
  resistance: ResistanceTrendPoint[];
  gaps: readonly SohTempGap[];
  frozenLeftOut: number;
  /** Distinct days with a rested, measurement-grade start, and the span they cover: the wear card's context. */
  restedDays: number;
  restedSpanDays: number;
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
  const cal = offsetCalFrom(snaps, id).cal;
  const chargeCal = snaps.length ? chargeCalFromSnapshots(snaps, id) : null;
  const judge = await tempInvalidAtFor(id, log);
  const tempInvalid = (e: number, t: number | null) => (t == null || !Number.isFinite(t) ? true : judge(e, t));
  const hours = socHistoryHours(log.map((r) => ({
    epoch_s: r.epoch_s, volts: r.volts, amps: r.amps, temp_c: r.temp_c,
    tempValid: !tempInvalid(r.epoch_s, r.temp_c), excluded: excludedAt(annotations, id, r.epoch_s, 'charge'),
  })), rollups, { shuntMicroOhm: cal?.shuntMicroOhm ?? null });
  const terminal = terminalTrend(rollups, log, { nowS: untilS ?? nowS, sinceS, annotations, deviceId: id })
    .map((h) => ({ t: h.t, v: h.v, lo: h.lo, hi: h.hi }));

  const frozen = await markFrozenTemps(id, listed);
  const timeline = await deviceTimeline(id, nowS);
  const deviceCranks = (await DB.listCranks(id, CRANK_LIMIT)).map((c) => ({ seq: c.seq, epochS: c.epochS }));
  const cranks: GradedCrank[] = await markCrankContext(id, frozen, { timeline, deviceCranks });
  const anchors: RestedAnchor[] = await markFrozenAnchors(id, (await historyAnchors(id, frozen, chem, null)).filter((a) => within(a.epochS)));

  const group = battery?.group_size ? findGroup(battery.group_size) : null;
  const soh = battery ? sohHistory({
    cranks, ratedCca: battery.rated_cca, chemistry: chem, baselineResistance: battery.baseline_resistance,
    installedAt: battery.installed_at, restedOcv: anchors, ratedCcaSource: battery.rated_cca_source ?? null,
    groupRange: group ? { ccaMin: group.ccaMin, ccaMax: group.ccaMax } : null, ratedAh: battery.rated_ah, deviceId: id,
    ratingStandard: battery.rating_standard ?? null, legacyAssumedRatedCca: LEGACY_ASSUMED_RATED_CCA,
  }) : [];

  const reads = (await DB.listEstimatorState(id, 0, CRANK_LIMIT)).filter((r) => untilS == null || r.read_at <= untilS + 600).map((r) => ({
    read_at: r.read_at, last_ocv_epoch: r.last_ocv_epoch, anchor_byte: r.anchor_byte ?? null, flags: r.flags ?? null, firmware: r.firmware ?? null,
    last_ocv_volts: r.last_ocv_volts, last_ocv_temp_c: r.last_ocv_temp_c, last_ocv_rested_s: r.last_ocv_rested_s, reboots: r.reboots,
  }));
  const readings = (await DB.listBoardOcv(id)).filter((r) => within(r.epoch_s));
  const countAnchors = historyCountAnchors(socAnchorsFrom({
    reads, readings, firmware: (await DB.currentFirmware(id)) ?? null, tempInvalidAt: tempInvalid,
    voltsCalibratedAt: (e) => voltsCalibratedAt(chargeCal, e),
  }), reanchorEpochs(readings, reads), { annotations, deviceId: id, restClockS: restClockFromLog(log, CHARGING_VOLTS) });
  const zeroed = snaps.length ? snaps.reduce((a, b) => (b.read_at > a.read_at ? b : a)).zeroed === 1 : board.zeroed === 1;
  const soc = socHistory({
    raw: (await DB.listHourlySoc(id, sinceS)).filter((r) => within(r.hour_s)), rollups, anchors, chemistry: chem, sinceS, countAnchors,
    hours, rebootSpans: rebootSpansFrom(reads), ratedAh: battery?.rated_ah ?? board.ratedAh, ratedCca: battery?.rated_cca ?? null,
    zeroed, cal, deviceId: id, voltsCalibratedAt: (e) => voltsCalibratedAt(chargeCal, e), annotations,
  });

  const restedAt = cranks
    .filter((c) => c.restClass === 'rested' && c.epochS != null && isMeasurementGrade(c, chem, restedAnchorBefore(anchors, c.epochS)))
    .map((c) => c.epochS!);
  const out: EarlierHistory = {
    deviceId: id, soc, soh, terminal,
    resistance: boardResistancePoints(id, cranks, chem, anchors),
    gaps: sohTempGaps(cranks, chem, anchors),
    frozenLeftOut: cranks.filter((c) => c.tempFrozen).length,
    restedDays: new Set(restedAt.map((e) => Math.floor(e / 86400))).size,
    restedSpanDays: restedAt.length ? Math.round((Math.max(...restedAt) - Math.min(...restedAt)) / 86400) : 0,
  };
  built.set(key, out);
  return out;
}

/** Forget what was built (a test's fresh database). */
export function forgetEarlierHistory(): void { built.clear(); }
