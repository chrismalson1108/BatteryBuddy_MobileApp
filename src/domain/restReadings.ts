/**
 * Every resting-voltage (OCV) reading for one board, one entry per time the
 * car was parked, with the reading that counts picked out (build 47,
 * docs/PLAN_OCV_READINGS_2026-10-02.md).
 *
 * ⚠️ THE BOARD MEASURES AT 65 MINUTES, AND THE VOLTAGE KEEPS MOVING.
 * The voltage sat 79-165 mV above its 12-hour value at 4 hours on every long
 * rest of 733a. That car wakes at about +0.5, +5.0, +7.0 and +9.5 h after
 * key-off; each wake of 0.5 A or more restarts the board's rest clock, so its
 * 12-hour readings arrived 17-22 h after the engine stopped (6 in 21 days).
 * (That is firmware before 0.47.0; see the next paragraph.) The board's log
 * has the rest of the curve, so the later readings come from there.
 *
 * ⚠️ FROM FIRMWARE 0.47.0 A 12-HOUR READING'S rested_s IS QUIET TIME, NOT A
 * REST START (E45, firmware ocvw::RestClock). A short parked wake (engine off,
 * <= 15 min, <= 0.5 Ah, <= 2 A mean, discharge only, <= 1 Ah per rest) PAUSES
 * the 12-hour clock instead of restarting it, and the reading needs 2 h of
 * quiet since the last wake. Its rested_s is the quiet total: 43,200 s or a
 * little more, and far more for a second 12-hour reading after a later wake.
 * epoch - rested_s is then NOT when the rest began (it is late by every wake),
 * and V0/V1/V2 belong to the windows after the LAST wake, not after the stop
 * (the firmware publishes them as NaN when a wake was carried). So such a
 * reading is classified with quietClockFirmware / isBoard12hRestedS, placed by
 * the log's own period, and its windows are carried only to the quiet stretch
 * of the log they match (quietClockReading).
 *
 * ⚠️ AND A READING AT A TEMPERATURE NOBODY MEASURED HAS NO PERCENTAGE (plan
 * B1.6, D6). Best.tempValid is false when its temperature is missing, when
 * the log handed to buildRests shows it inside a frozen run (frozenTemp
 * frozenRuns: engine or parked rule - no annotation needed, so a phone whose
 * detectors have not run still refuses it), or when the caller's
 * tempInvalidAt (annotations, the board's stuck flag) says so; the volts are
 * still shown and Best.pctWithheld says why.
 *
 * ⚠️ AND THE BOARD'S READING IS RAM-ONLY. A restart, or the next rest before a
 * phone syncs, erases it. The log keeps the curve, and averaging it over the
 * board's own windows reproduces the board's V0/V1/V2 to within a millivolt,
 * so a lost reading is REBUILT with the board's own rules - and always
 * labelled as one. A reading the board REFUSED (or withdrew, or held back) is
 * never rebuilt into one: see fateDetail.
 *
 * ⚠️ NOTHING HERE IS STORED. Like ocvFit.ts, every entry is recomputed from
 * what the board sent (estimator_state, ocv_readings) and logged (samples), so
 * a better rule re-reads every rest already recorded, and a rebuilt or log
 * reading can never later pass for one the board took.
 *
 * Pure, so __tests__/restReadings.test.ts runs it on real rests.
 */
import { CHARGING_VOLTS, OcvMethod } from '../device/contract';
import { REST, SETTLED_REST_S, isChemistry, socFromOcvChecked } from './chemistry';
import { MIN_PLAUSIBLE_VOLTS } from './plausibility';
import { LOG_GAP_S, TRUE_REST_S } from './restClock';
import { emaAt, ocvEma } from './ocvEma';
import { frozenRuns, ocvTempValid } from './frozenTemp';
import { firmwareAtLeast } from './resetReason';
import { SAMPLE_RETENTION_S } from './syncWindows';
import {
  OCV_LOAD_MERGE_S, OCV_MAX_DECAY_RATIO, OCV_MIN_FIRST_STEP_V, OCV_SHUTDOWN_S, OCV_WINDOWS_MIN, boardSettledBranch,
} from './ocvFit';
import {
  observedSettling, qualifiedReading, settlingSampleOf, type QualifiedReading, type ReadingSource,
} from './ocvQuality';
import type { OwnSettling } from './bands';
import type { Chemistry } from '../device/contract';
import type { DomainContext } from './qualifier';

/* --------------------------------------------------------------- inputs */

/** One logged sample (DB.SampleRow). */
export interface RestLogRow { epoch_s: number; volts: number; amps: number; temp_c: number | null }

/** One reading the board published, as estimator_state recorded it (DB.listBoardOcv). */
export interface BoardOcv {
  epoch_s: number;
  /** ocvw::Method on the wire: 1 fitted, 2 after 12 h, 3 settled. Null from boards that did not send it. */
  method: number | null;
  volts: number;
  temp_c: number | null;
  rested_s: number;
  v0: number | null; v1: number | null; v2: number | null;
  /** The 65-minute prediction, kept even once a 12-hour reading supersedes it. */
  extrapolated: number | null;
  /**
   * The firmware the phone recorded for the board when it first read this
   * reading (estimator_state.firmware, schema v22; DB.listBoardOcv). Null or
   * absent: not known. Decides what a 12-hour reading's rested_s means
   * (quietClockReading).
   */
  firmware?: string | null;
}

/**
 * One ocv_readings row. `soc_method` (OCV-10): which code wrote it. A phone
 * method (isPhoneSocMethod) is never read as the board's, whatever its
 * rested_s says.
 */
export interface StoredOcv {
  epoch_s: number; volts: number; temp_c: number | null; rested_s: number; soc_method?: string | null;
  /** ocv_readings.firmware (v22): the board's firmware when the row was written. Null / absent: not known. */
  firmware?: string | null;
}

/**
 * The soc_method a phone-written live row carries from B3.2 (plan B3.2: "a
 * phone row uses soc_method 'phone-live-v2'"). Any 'phone' prefix is a phone
 * method, so a later version is classified the same way.
 */
export const PHONE_SOC_METHOD = 'phone-live-v2';
/** Did a phone write this ocv_readings row (OCV-10)? 'bci-v1' / null are the board copy or a legacy row. */
export function isPhoneSocMethod(m: string | null | undefined): boolean {
  return typeof m === 'string' && m.toLowerCase().startsWith('phone');
}

/**
 * What the board was holding each time a phone read it: estimator_state grouped
 * by (reboots, last_ocv_epoch), with the first and last read of each group
 * (DB.listBoardOcvReads). ocv_epoch 0 = no reading held.
 */
export interface BoardRead {
  reboots: number | null; ocv_epoch: number; first_read: number; last_read: number;
  /**
   * The board's firmware at those reads (estimator_state.firmware, v22). One
   * value per uptime - an update reboots the board. Null / absent: not known.
   */
  firmware?: string | null;
}

/* ------------------------------------------------------------ constants */

/** The 65-minute mark, in seconds: where the board's third window closes. */
export const WINDOWS_END_S = OCV_WINDOWS_MIN[2][1] * 60;
/** The board's 12-hour rest, and the log hole that ends a rest: restClock.ts. */
export { LOG_GAP_S, TRUE_REST_S };
/**
 * Logged readings a window needs before the app rebuilds a reading from it.
 * The board logs every 10 s for the first 70 minutes of a rest (about 120 per
 * window); 30 refuses a window the log only caught at its 60 s cadence.
 */
export const MIN_LOGGED_PER_WINDOW = 30;
/** The board's and the log's window averages agree to well under this on every current-firmware reading. */
export const WINDOWS_AGREE_V = 0.003;
/** Loads this close together are one event: a wake-up lasts a minute or two. ocvFit's OCV_LOAD_MERGE_S (one number). */
const LOAD_MERGE_S = OCV_LOAD_MERGE_S;
/**
 * The car shutting down after a drive, and somebody getting in before one, are not wake-ups.
 * SHUTDOWN_S is ocvFit's OCV_SHUTDOWN_S (one number). ⚠️ The wake NOTE leaves out every load
 * that begins in the first 10 minutes; the OCV windows and fits exempt only the FIRST load event,
 * only after a stop known to 30 s, only when it begins within 60 s of the stop, and only its rows
 * under 5 min (ocvFit.OCV_SHUTDOWN_START_MAX_S, OCV_SHUTDOWN_MAX_STOP_GAP_S,
 * OCV_SHUTDOWN_EXEMPT_END_S), the stricter reading, because they decide which readings a value uses.
 */
const SHUTDOWN_S = OCV_SHUTDOWN_S;
const GETTING_IN_S = 3 * 60;
/** Slack between the board's own rest start and the log's. */
const START_SLACK_S = 5 * 60;
/**
 * E45: how far two readings' quiet spans may miss each other and still be one
 * park, with no log to say (buildRests' orphan grouping). The board's own clock
 * stamps both, so only its pass timing separates them; a drive between two
 * parks lasts longer than this.
 */
const SPAN_SLACK_S = 60;
/** A board reading's time against an ocv_readings row's: the same reading if this close. */
const SAME_READING_S = 2;
/** ocv_readings rows the board wrote carry these rest lengths (OcvWindows.h). */
const BOARD_65_S = WINDOWS_END_S;

/* ------------------------------------------ the 12-hour clock from firmware 0.47.0 */

/**
 * The first firmware whose 12-hour reading carries the rest clock's QUIET
 * time in rested_s (E45 F1, firmware ocvw::RestClock): a short parked wake
 * pauses the clock instead of restarting it. Before it a 12-hour reading's
 * rested_s was the uninterrupted rest, 43,200-43,201 s.
 */
export const QUIET_CLOCK_FIRMWARE = '0.47.0';

/**
 * Does this firmware count a 12-hour reading's rest as quiet time with short
 * wakes left out? True / false, or null when the version is not known (the
 * caller decides which side is safe for its own question).
 */
export function quietClockFirmware(firmware: string | null | undefined): boolean | null {
  return firmwareAtLeast(firmware, QUIET_CLOCK_FIRMWARE);
}

/**
 * The shortest rested_s a 0.47.0+ board 12-hour row carries: the board's
 * 43,200 s less the same 60 s the older +-60 s match allowed. There is no
 * upper limit on that firmware: the quiet total runs on past 12 h when a
 * later wake lets a second 12-hour reading publish.
 */
export const BOARD_12H_MIN_S = TRUE_REST_S - 60;

/**
 * E52 (review round 4): is an ocv_readings row with this rest length the shape of the board's 65-minute result
 * (within 60 s of BOARD_65_S)? ⚠️ ONLY THE SHAPE, as isBoard12hRestedS below: a phone method's row is never the board's.
 * buildRests, the export's source column and the charge screens' stored fallback share this shape test. buildRests also
 * asks that no phone read the board around the row and that the row has no board twin, which the export column and
 * the stored fallback cannot see (review round 5): there a legacy row with no soc_method in 3840-3960 s that a phone
 * read is captioned as the board's 65-minute result. It is the caption only: the fallback has no stop clock, so it is
 * not corrected either way.
 */
export function isBoard65RestedS(restedS: number | null | undefined): boolean {
  return restedS != null && Number.isFinite(restedS) && Math.abs(restedS - BOARD_65_S) <= 60;
}

/**
 * Is an ocv_readings row with this rest length the shape of the board's
 * 12-hour reading? Firmware before 0.47.0, or not known: within 60 s of
 * 43,200 s, as before. 0.47.0 and later: 43,140 s or more.
 *
 * ⚠️ ONLY THE SHAPE. A row is the board's only when no phone method wrote it
 * and no phone read the board around it (buildRests, OCV-10); this decides
 * only which board method a board-shaped row is. A firmware this phone never
 * recorded keeps the +-60 s rule, so an old phone row of 50,000 s is never
 * promoted to the board's measurement.
 */
export function isBoard12hRestedS(restedS: number, firmware: string | null | undefined): boolean {
  if (!Number.isFinite(restedS)) return false;
  if (Math.abs(restedS - TRUE_REST_S) <= 60) return true;
  return quietClockFirmware(firmware) === true && restedS >= BOARD_12H_MIN_S;
}

/**
 * Is this the board's 12-hour reading on the quiet clock - firmware 0.47.0 or
 * later, or a rested_s only that clock can give (over 43,260 s: before 0.47.0
 * the board published at the first pass past 43,200 s, so 43,200-43,201)?
 * Then epoch - rested_s is not when its rest began, and its windows are not
 * the windows after the stop. The rested_s test also covers a board flashed
 * with the new rest clock before its version said so. A reading of older or
 * unknown firmware at 43,200 s keeps the old meaning, so the history recorded
 * before v22 reads exactly as before.
 */
export function quietClockReading(b: Pick<BoardOcv, 'method' | 'rested_s' | 'firmware'>): boolean {
  if (b.method !== OcvMethod.TrueRested) return false;
  return quietClockFirmware(b.firmware) === true || b.rested_s > TRUE_REST_S + 60;
}

/**
 * What the diagnostics screen calls a reading's rested_s (lastOcvRestedS):
 * on 0.47.0+ a 12-hour reading's rested_s is quiet time with short wakes left
 * out, not one uninterrupted rest.
 */
export function restBehindReadingLabel(method: number | null | undefined, firmware: string | null | undefined): { k: string; suffix: string } {
  return method === OcvMethod.TrueRested && quietClockFirmware(firmware) === true
    ? { k: 'Quiet time behind that reading', suffix: ' (short wakes excluded)' }
    : { k: 'Rest behind that reading', suffix: '' };
}

/*
 * The firmware's RestClock rule (OcvWindows.h, 0.47.0), mirrored on LOGGED rows
 * for the wake note only - never for a number. The board judges every 50 ms
 * pass; the log keeps a row every 10-60 s, so this is the log's account of
 * what the board would have done, and every sentence built on it says so.
 */
/** A wake longer than this ends the rest (kWakeMaxMs). */
export const WAKE_MAX_S = 15 * 60;
/** A wake carrying more than this ends the rest (kWakeMaxAh). */
export const WAKE_MAX_AH = 0.5;
/** A wake averaging more than this over its loaded rows ends the rest (kWakeMaxMeanA). */
export const WAKE_MAX_MEAN_A = 2;
/** The wakes of one rest may carry this much between them (kRestMaxWakeAh). */
export const REST_MAX_WAKE_AH = 1;
/** Quiet this long closes a wake (kWakeCloseMs). */
const WAKE_CLOSE_S = 60;
/** The 12-hour reading needs this much quiet since the last wake (kQuietAfterWakeMs). */
export const QUIET_AFTER_WAKE_S = 2 * 3600;
/** The classifier's engine-on hold: a load this soon after the stop ends the rest (Classifier::engineOn). */
const ENGINE_HOLD_S = 120;
/**
 * OCV-10: a phone read of the board this soon after a stored row (or during
 * the rest it closed) would have carried the board's reading if the board
 * had one. A day: the board holds its last reading until the next.
 *
 * ⚠️ NEVER PAST THE ROW'S OWN PARKED PERIOD (B3.1 review, OCV-10 note). When
 * the log shows the engine running again after the row, the look stops at
 * the period's last row (+ the same 10 minutes buildRests' inPeriod allows):
 * the next drive's 65-minute reading replaces the board's, so a read in a
 * LATER rest proves nothing about this one, and counting it would turn a
 * genuine board 65-minute row into a 'phone' direct reading (an
 * extrapolation shown as a terminal reading, without board-65-prediction).
 * With no log around the row, or in the last (ongoing) period, the day
 * applies. Changing it either way moves rows between board and phone:
 * any change is a re-derivation (ratchet 'any-change').
 */
export const BOARD_READ_LOOK_S = 24 * 3600;
/** The slack after a parked period's last row that still belongs to it (buildRests' inPeriod). */
const PERIOD_END_SLACK_S = 600;

/* ---------------------------------------------------------- the board */

export type Verdict =
  | { kind: 'fitted'; volts: number }
  | { kind: 'settled'; volts: number }
  | { kind: 'refused'; why: RefusalReason };

export type RefusalReason =
  | 'turned' | 'speeding-up' | 'first-step' | 'not-slowing' | 'wrong-side' | 'band' | 'missing' | 'thin';

/** Why a window set gave no reading, in words a person can act on. */
export const REFUSAL_TEXT: Record<RefusalReason, string> = {
  'turned': 'the voltage changed direction between the windows',
  'speeding-up': 'the voltage was falling faster each window - something was draining it, not settling',
  'first-step': 'the first 20 minutes barely moved, so there was nothing to fit',
  'not-slowing': 'it was not slowing down enough to predict where it would settle',
  'wrong-side': 'the fit landed on the wrong side of the readings',
  'band': 'the fit gave a voltage no 12 V battery rests at',
  'missing': 'a window had no readings',
  'thin': 'the log has too few readings in a window to rebuild it',
};

/** est::ocvFormula (Estimate.h): the raw CDR formula, NaN under the 1e-4 V denominator floor. */
export function ocvFormula(v0: number, v1: number, v2: number): number {
  const den = v0 - 2 * v1 + v2;
  if (!Number.isFinite(den) || Math.abs(den) < 1e-4) return NaN;
  return (v0 * v2 - v1 * v1) / den;
}

/** est::ocvFormulaInBand: is the raw formula a fit at all (finite, 10.5-13.5 V)? */
export function ocvFormulaInBand(f: number): boolean {
  return Number.isFinite(f) && f >= 10.5 && f <= 13.5;
}

/**
 * est::ocvExtrapolate (Estimate.h), including both of its fallbacks to V2.
 * ⚠️ The fallback is a terminal voltage, not a fit: boardVerdict refuses it.
 */
export function ocvExtrapolate(v0: number, v1: number, v2: number): number {
  const e = ocvFormula(v0, v1, v2);
  return ocvFormulaInBand(e) ? e : v2;
}

/**
 * What the board does with three window averages at 65 minutes:
 * OcvWindows.h evaluate() before its 12-hour tier, branch for branch, and
 * looksLikeRelaxation in its own order so the reason given is the one the
 * board would have hit first.
 *
 * ⚠️ TODAY'S RULES. A reading an older firmware published is judged by these
 * too, which is how the 09-29 "settled" reading 12.6335/12.6325/12.6295 - a
 * fall that TRIPLED from one window to the next - shows up as one the current
 * board would refuse (test/ocvwindows_vectors.cpp says the same of it).
 */
export function boardVerdict(v0: number, v1: number, v2: number): Verdict {
  if (![v0, v1, v2].every(Number.isFinite)) return { kind: 'refused', why: 'missing' };
  const d1 = v1 - v0;
  const d2 = v2 - v1;
  if (Math.abs(d1) < OCV_MIN_FIRST_STEP_V && Math.abs(d2) < OCV_MIN_FIRST_STEP_V) {
    // The settled branch: ocvFit.boardSettledBranch, the one predicate the CDR row's note also reads.
    if (boardSettledBranch(v0, v1, v2)) return { kind: 'settled', volts: v2 };
    const sameSign = d1 === 0 || d2 === 0 || (d1 > 0) === (d2 > 0);
    return { kind: 'refused', why: sameSign ? 'speeding-up' : 'turned' };
  }
  const e = ocvExtrapolate(v0, v1, v2);
  if (!(e > 10 && e < 14)) return { kind: 'refused', why: 'band' };
  if (Math.abs(d1) < OCV_MIN_FIRST_STEP_V) return { kind: 'refused', why: 'first-step' };
  if ((d1 > 0) !== (d2 > 0)) return { kind: 'refused', why: 'turned' };
  if (!(Math.abs(d2) / Math.abs(d1) < OCV_MAX_DECAY_RATIO)) return { kind: 'refused', why: 'not-slowing' };
  if (!(d1 > 0 ? e >= v2 : e <= v2)) return { kind: 'refused', why: 'wrong-side' };
  // ⚠️ THE BAND ON THE RAW FORMULA (firmware 0.34.0 B3.6, found by B2.4). e may
  // be ocvExtrapolate's V2 fallback, which passes every test above when V2 sits
  // in 10-14 V: 11.00 / 10.75 / 10.60 V would be 'fitted' at 10.600 V, a measured
  // terminal voltage, while the true fit is 10.375 V. cdrWorkings already
  // refuses it ('band'); so does OcvWindows.h evaluate() now. Checked last so no
  // other refusal changes its reason.
  if (!ocvFormulaInBand(ocvFormula(v0, v1, v2))) return { kind: 'refused', why: 'band' };
  return { kind: 'fitted', volts: e };
}

/**
 * The board's three windows, averaged over the LOGGED readings, from `t0`.
 * Counts come back so a caller can tell a window the log barely saw.
 */
export function logWindows(rows: RestLogRow[], t0: number): { v: [number, number, number]; n: [number, number, number] } | null {
  const sum = [0, 0, 0];
  const n: [number, number, number] = [0, 0, 0];
  for (const r of rows) {
    const m = (r.epoch_s - t0) / 60;
    for (let i = 0; i < 3; i++) {
      if (m >= OCV_WINDOWS_MIN[i][0] && m < OCV_WINDOWS_MIN[i][1]) { sum[i] += r.volts; n[i]++; }
    }
  }
  if (!n.every((k) => k > 0)) return null;
  return { v: [sum[0] / n[0], sum[1] / n[1], sum[2] / n[2]], n };
}

/* ------------------------------------------------------------- output */

/** A load while parked: the car waking itself, a door, the key. */
export interface Load { atS: number; durationS: number; peakA: number }

/** A 65-minute reading: the board's, or the app's rebuild of one from the log. */
export interface Reading65 {
  source: 'board' | 'log';
  /** When that quiet stretch began - the board's t = 0. */
  startS: number;
  /** When the reading was (or would have been) taken. */
  atS: number;
  /** The three averages the reading came from: the board's own for 'board'. */
  windows: [number, number, number] | null;
  /** The same windows averaged over the logged readings - the cross-check. */
  logWindows: [number, number, number] | null;
  /** What was published ('board'), or what the board's rules give ('log'). */
  verdict: Verdict | null;
  /** 'board' only: today's rules applied to the board's own windows. */
  todayVerdict: Verdict | null;
  volts: number | null;
  tempC: number | null;
  /** The board's wire method, or null. */
  method: number | null;
  /** 'board' only: its rest start lies inside the log's quiet time (null: no log to say). */
  aligned: boolean | null;
  /** 'board' only: the log's windows within WINDOWS_AGREE_V of the board's. */
  windowsAgree: boolean | null;
  /**
   * 'log' only: what became of the board's own measurement of this stretch,
   * from what the phones read off it afterwards (null for 'board').
   *   'refused'   - read after the 65 minutes, same uptime, still holding an
   *                 OLDER reading: the board measured and published nothing,
   *                 whatever the logged readings suggest. No reading here.
   *   'replaced'  - same uptime, but already holding a NEWER reading: any
   *                 reading for this stretch was overwritten before a sync.
   *   'restarted' - the board restarted before any phone read it again.
   *   'withdrawn' - same uptime: the first reads after the 65 minutes held
   *                 NO reading, the run of reads just before them held one,
   *                 and no read between the stretch's start and its 65
   *                 minutes was empty - the board withdrew its readings
   *                 (firmware 0.47.0+ does on a battery install-date change).
   *                 Whether it measured this stretch cannot be told, and a
   *                 withdrawn reading may predate the change: NO reading here,
   *                 the logged windows for reference only.
   *   'held'      - same uptime, still holding THIS park's 12-hour reading
   *                 (firmware 0.47.0+): the board keeps a park's 12-hour
   *                 reading for the rest of the park and publishes no later
   *                 65-minute result. NO reading here.
   *   'unknown'   - no phone read the board after it.
   * A rebuilt number is shown only for 'replaced', 'restarted' and 'unknown'.
   */
  boardFate: BoardFate | null;
}

export type BoardFate = 'refused' | 'replaced' | 'restarted' | 'withdrawn' | 'held' | 'unknown';

/** Fates whose stretch is rebuilt into a number from the log (labelled as rebuilt), and why the board's own result is missing. */
const FATE_TEXT: Record<'restarted' | 'replaced' | 'unknown', string> = {
  restarted: 'the board restarted before a phone read it',
  replaced: 'a later reading replaced it before a phone synced',
  unknown: 'no phone read the board afterwards',
};

/** A fate that gives a stretch NO number, whatever the logged readings make of it. */
const NO_NUMBER_FATES: ReadonlySet<BoardFate> = new Set<BoardFate>(['refused', 'withdrawn', 'held']);

/** One estimator_state read, as DB.listBoardOcvReads selects it: what the board held, and when. */
export interface BoardReadRow { reboots: number | null; ocv_epoch: number; read_at: number; firmware: string | null }

/**
 * The reads, collapsed into RUNS: consecutive reads (in read_at order) of one
 * uptime holding the same reading (DB.listBoardOcvReads).
 *
 * ⚠️ RUNS, NOT ONE GROUP PER (uptime, reading) (E45 review R-RC A-1). Before
 * firmware 0.47.0 an uptime only ever went from no reading to a reading and on
 * to newer ones, so each (reboots, ocv_epoch) was one contiguous run anyway
 * (cfae, ce4a, 733a and 50692 give identical groups and runs). From 0.47.0 the
 * board can WITHDRAW its reading and hold none again in the same uptime; one
 * group of every empty read would then span the whole uptime and stand for
 * reads that were not made when it says. A board whose reboot counter was reset
 * by a reflash (ce6a: 1..38 on 0.37-0.39, then 1..6 on 0.46.0) also no longer
 * has two uptimes merged into one group. Reads with no reboot count keep one
 * group per reading, as before (nothing reads them as runs).
 *
 * `firmware`: the highest version among the run's reads, compared as numbers
 * (one uptime runs one firmware; reads written before v22 have none).
 */
export function readRuns(rows: readonly BoardReadRow[]): BoardRead[] {
  const sorted = [...rows].filter((r) => Number.isFinite(r.read_at)).sort((x, y) => x.read_at - y.read_at);
  const out: BoardRead[] = [];
  const keepFw = (a: string | null | undefined, b: string | null | undefined) =>
    !a ? (b ?? null) : !b ? a : firmwareAtLeast(b, a) === true && firmwareAtLeast(a, b) !== true ? b : a;
  let run: BoardRead | null = null;
  const nullGroups = new Map<number, BoardRead>();
  for (const r of sorted) {
    const ep = r.ocv_epoch ?? 0;
    if (r.reboots == null) {
      const g = nullGroups.get(ep);
      if (g) { g.last_read = r.read_at; g.firmware = keepFw(g.firmware, r.firmware); }
      else {
        const n: BoardRead = { reboots: null, ocv_epoch: ep, first_read: r.read_at, last_read: r.read_at, firmware: r.firmware ?? null };
        nullGroups.set(ep, n);
        out.push(n);
      }
      continue;
    }
    if (run && run.reboots === r.reboots && run.ocv_epoch === ep) {
      run.last_read = r.read_at;
      run.firmware = keepFw(run.firmware, r.firmware);
    } else {
      run = { reboots: r.reboots, ocv_epoch: ep, first_read: r.read_at, last_read: r.read_at, firmware: r.firmware ?? null };
      out.push(run);
    }
  }
  return out;
}

export type DirectKind = 'board-12h' | 'latest' | 'at-12h' | 'phone';

/** A voltage READ off the battery after it had rested - no prediction involved. */
export interface DirectReading {
  kind: DirectKind;
  atS: number;
  volts: number;
  tempC: number | null;
  /** Seconds since the engine stopped - a lower bound when the rest's engineOff is false; null with no log. */
  parkedS: number | null;
  /** Quiet before it: since the last load (log), or the board's or phone's own rest count. */
  quietS: number | null;
}

export interface Best {
  volts: number;
  tempC: number | null;
  atS: number;
  /**
   * 'direct' - read off the battery at least SETTLED_REST_S after it stopped;
   * 'prediction' - a 65-minute reading (the board's, or rebuilt);
   * 'settling' - a direct reading, but too early to have settled.
   */
  kind: 'direct' | 'prediction' | 'settling';
  label: string;
  /** How long it had rested when this was read. */
  restedS: number | null;
  /** True when it came from the app's rebuild or the log rather than the board or phone. */
  fromLog: boolean;
  /**
   * Is tempC a measurement? False when it is null / not finite, or the
   * caller's tempInvalidAt said so (a stuck or frozen sensor, a temperature
   * annotation). Plan B1.6.
   */
  tempValid: boolean;
  /** Why no percentage may be shown for this reading (TEMP_NOT_MEASURED), or null. The volts are still shown. */
  pctWithheld: string | null;
  /** Where it came from, for the rest clock and caps (ocvQuality.ReadingSource). */
  readingSource?: ReadingSource;
  /** Seconds since the engine stopped at the reading (a lower bound when the log began mid-rest); null with no log. */
  parkedS?: number | null;
  /** Quiet seconds before it: since the last load, or the board's or phone's own rest count. */
  quietS?: number | null;
  /**
   * The reading qualified (plan B3.1): voltsQ (rest_volts), socQ (charge_pct,
   * every rest-clock cap), and the rest clock. Present when buildRests was
   * given `quality` (the chemistry); absent otherwise, which settledFully
   * reads as not settled.
   */
  quality?: { voltsQ: QualifiedReading['voltsQ']; socQ: QualifiedReading['socQ']; clockS: number | null };
  /**
   * B5.5: why a live data-quality window excludes this reading's rest for 'ocv' or 'charge'
   * (vehicleView.restChargeExclusion), set by restsData.withRestExclusions; absent when none does or when not
   * judged. Its charge figure is then withheld (quality.socQ); the volts are still shown.
   */
  restExcluded?: string | null;
}

/** The reason a Best's percentage is withheld when its temperature is not a measurement (plan B1.6). */
export const TEMP_NOT_MEASURED = 'temperature not measured';
/** What a screen shows in place of that percentage. */
export const PCT_NOT_COMPUTED_TEXT = `not computed (${TEMP_NOT_MEASURED})`;

/**
 * The charge a Best implies, whole percent, or null: no curve for the
 * chemistry, or (pctWithheld) a temperature that is not a measurement. Never
 * converted at an assumed 25 °C.
 */
export function bestImpliedPct(b: Pick<Best, 'volts' | 'tempC' | 'tempValid'>, chemistry: unknown): number | null {
  if (!isChemistry(chemistry)) return null;
  const soc = socFromOcvChecked(b.volts, chemistry, b.tempC, b.tempValid !== false);
  return soc == null ? null : Math.round(soc * 100);
}

export interface Rest {
  /** Stable for the route: the rest's start, in seconds. */
  id: string;
  startS: number;
  /** The log shows the engine stopping at startS. False: the log begins mid-rest, so times are lower bounds. */
  engineOff: boolean;
  /**
   * Seconds from the last logged row at CHARGING_VOLTS or above to startS:
   * the uncertainty on the engine stop. Null when engineOff is false or there
   * is no log (plan B3.1; the 6-hour projection needs it within 30 s).
   */
  stopGapS?: number | null;
  /** The engine ran again after this; false = still parked as far as the log goes (or no log). */
  endedByEngine: boolean;
  /**
   * The newest rest in the log, not ended by the engine: still parked as far as
   * this phone knows. An OLDER rest not ended by the engine ended in a hole in
   * the log, and must not read "so far".
   */
  ongoing: boolean;
  /** The newest logged reading in this rest, or null with no log. */
  lastLogS: number | null;
  hasLog: boolean;
  /** The logged readings of this rest, ascending (empty without a log). */
  rows: RestLogRow[];
  loads: Load[];
  readings65: Reading65[];
  direct: DirectReading[];
  best: Best | null;
  /**
   * The first 65-minute reading against what the battery actually read later:
   * at 12 hours when there is one, else the latest settled reading.
   */
  check: { predicted: Reading65; against: DirectReading; deltaMv: number } | null;
  notes: string[];
}

/* -------------------------------------------------------- the log, split */

interface Period {
  startS: number;
  engineOff: boolean;
  /** Seconds from the last row at CHARGING_VOLTS or above to the first row; null unless engineOff. */
  stopGapS: number | null;
  endedByEngine: boolean;
  rows: RestLogRow[];
}

/** Readings the board could not have taken at a terminal: dead-converter frames, bad stamps. */
function usable(r: RestLogRow): boolean {
  return Number.isFinite(r.epoch_s) && Number.isFinite(r.volts) && r.volts >= MIN_PLAUSIBLE_VOLTS;
}

const isLoad = (r: RestLogRow) => Number.isFinite(r.amps) && Math.abs(r.amps) >= REST.currentThresholdA;

/**
 * The log cut into the times the car was parked: from the engine stopping
 * (the alternator letting go, CHARGING_VOLTS - the board's own threshold) to
 * it running again, or to a hole in the log.
 */
export function parkedPeriods(log: RestLogRow[]): Period[] {
  const rows = log.filter(usable).sort((a, b) => a.epoch_s - b.epoch_s);
  const out: Period[] = [];
  let cur: RestLogRow[] = [];
  let curEngineOff = false;
  let curStopGap: number | null = null;
  let prev: RestLogRow | null = null;
  const close = (endedByEngine: boolean) => {
    if (cur.length) out.push({ startS: cur[0].epoch_s, engineOff: curEngineOff, stopGapS: curStopGap, endedByEngine, rows: cur });
    cur = [];
  };
  for (const r of rows) {
    const gap = prev ? r.epoch_s - prev.epoch_s : 0;
    if (prev && gap > LOG_GAP_S) close(false);
    if (r.volts >= CHARGING_VOLTS) {
      close(true);
    } else {
      if (!cur.length) {
        curEngineOff = !!prev && prev.volts >= CHARGING_VOLTS && gap <= LOG_GAP_S;
        curStopGap = curEngineOff ? gap : null;
      }
      cur.push(r);
    }
    prev = r;
  }
  close(false);
  return out;
}

interface Stretch { startS: number; endS: number; rows: RestLogRow[] }

/**
 * A parked period split at every load (|I| >= REST.currentThresholdA, the
 * board's restingAmps): the quiet stretches the board would have counted as
 * one rest each, and the loads between them.
 */
function splitAtLoads(p: Period): { stretches: Stretch[]; loads: Load[] } {
  const stretches: Stretch[] = [];
  const loads: Load[] = [];
  let cur: RestLogRow[] = [];
  let load: { first: number; last: number; peak: number } | null = null;
  const closeStretch = () => {
    if (cur.length) stretches.push({ startS: cur[0].epoch_s, endS: cur[cur.length - 1].epoch_s, rows: cur });
    cur = [];
  };
  const closeLoad = () => {
    if (load) loads.push({ atS: load.first, durationS: load.last - load.first, peakA: load.peak });
    load = null;
  };
  for (const r of p.rows) {
    if (isLoad(r)) {
      closeStretch();
      if (load && r.epoch_s - load.last <= LOAD_MERGE_S) {
        load.last = r.epoch_s;
        load.peak = Math.max(load.peak, Math.abs(r.amps));
      } else {
        closeLoad();
        load = { first: r.epoch_s, last: r.epoch_s, peak: Math.abs(r.amps) };
      }
    } else {
      cur.push(r);
    }
  }
  closeStretch();
  closeLoad();
  return { stretches, loads };
}

/* ------------------------------------------- the 0.47.0 rest clock, by the log */

/** What restarted the 12-hour clock (firmware ocvw::RestEnd, the ones a log can show). */
export type RestartWhy = 'engine-hold' | 'charge' | 'wake-too-long' | 'wake-too-much' | 'wake-mean-high' | 'wakes-total';

/** In words, for the wake note. */
export const RESTART_TEXT: Record<RestartWhy, string> = {
  'engine-hold': 'a load within two minutes of the engine stopping',
  'charge': 'charge going into the battery',
  'wake-too-long': 'a wake longer than 15 minutes',
  'wake-too-much': 'a wake over 0.5 Ah',
  'wake-mean-high': 'a wake averaging over 2 A',
  'wakes-total': 'wakes adding up to more than 1 Ah',
};

export interface LogRestClock {
  /**
   * When, by the log, the board's 12-hour reading fell due: 12 h of quiet in
   * total with tolerated wakes left out, and 2 h of quiet since the last
   * wake. Null when it never did in this parked period.
   */
  readyS: number | null;
  /** Wakes the rule carried in the rest that was running at readyS (or at the period's end). */
  tolerated: number;
  /** The last time the clock was restarted after it had started, and why; null when nothing restarted it. */
  lastRestart: { atS: number; why: RestartWhy } | null;
}

/**
 * The firmware's 0.47.0 rest clock (OcvWindows.h RestClock::update), run on a
 * parked period's LOGGED rows, for the wake note only (never for a number).
 * Null when the log does not hold the engine stop. A row of 0.5 A or more is a
 * load; a load row's current counts for the time since the previous row, as
 * the firmware counts a pass. Approximate by construction: the board judges
 * every pass, and the log keeps one row every 10-60 s.
 */
export function restClockByLog(p: { engineOff: boolean; stopGapS?: number | null; rows: RestLogRow[] }): LogRestClock | null {
  if (!p.engineOff || !p.rows.length) return null;
  const holdUntil = p.rows[0].epoch_s - (p.stopGapS ?? 0) + ENGINE_HOLD_S;
  let phase: 'off' | 'quiet' | 'wake' = 'off';
  let startS = 0;
  let pausedS = 0;
  let lastWakeEndS: number | null = null;
  let wakesAh = 0;
  let tolerated = 0;
  let wStart = 0;
  let wAh = 0;
  let wActive = 0;
  let closing = false;
  let closeStart = 0;
  let lastRestart: LogRestClock['lastRestart'] = null;
  const start = (t: number) => {
    phase = 'quiet'; startS = t; pausedS = 0; lastWakeEndS = null; wakesAh = 0; tolerated = 0;
  };
  const end = (t: number, why: RestartWhy) => {
    if (phase === 'off') return;   // nothing to end: the firmware's end() on Phase::Off
    lastRestart = { atS: t, why };
    phase = 'off';
  };
  let prevT: number | null = null;
  for (const r of p.rows) {
    const t = r.epoch_s;
    const dt = prevT == null ? 0 : t - prevT;
    const last = prevT ?? t;
    prevT = t;
    const amps = Number.isFinite(r.amps) ? r.amps : NaN;
    const load = Number.isFinite(amps) && Math.abs(amps) >= REST.currentThresholdA;
    if (Number.isFinite(amps) && (amps >= REST.currentThresholdA || (load && amps > 0))) { end(t, 'charge'); continue; }
    if (phase === 'off') {
      if (!load) start(t);
      continue;
    }
    if (phase === 'quiet') {
      if (!load) {
        const due = Math.max(startS + pausedS + TRUE_REST_S, (lastWakeEndS ?? startS) + QUIET_AFTER_WAKE_S);
        if (due <= t) return { readyS: due, tolerated, lastRestart };
        continue;
      }
      if (t < holdUntil) { end(t, 'engine-hold'); continue; }
      phase = 'wake'; wStart = last; wAh = 0; wActive = 0; closing = false; closeStart = 0;
    } else if (!load && !closing) {
      closing = true; closeStart = t;
    }
    if (load) {
      if (t < holdUntil) { end(t, 'engine-hold'); continue; }
      closing = false;
      wActive += dt;
      wAh += Math.abs(amps) * dt / 3600;
    }
    const wasClosing = closing;
    const closeAt = closeStart;
    const activeEnd = closing ? closeStart : t;
    let broke: RestartWhy | null = null;
    if (activeEnd - wStart > WAKE_MAX_S) broke = 'wake-too-long';
    else if (wAh > WAKE_MAX_AH) broke = 'wake-too-much';
    else if (wakesAh + wAh > REST_MAX_WAKE_AH) broke = 'wakes-total';
    else if (closing && t - closeStart >= WAKE_CLOSE_S && wActive > 0 && wAh * 3600 / wActive > WAKE_MAX_MEAN_A) broke = 'wake-mean-high';
    if (broke) {
      end(t, broke);
      // A limit broken while the closing quiet ran: that quiet is a rest of its own, begun when it began.
      if (wasClosing) start(closeAt);
      continue;
    }
    if (closing && t - closeStart >= WAKE_CLOSE_S) {
      pausedS += closeStart - wStart;
      lastWakeEndS = closeStart;
      wakesAh += wAh;
      tolerated++;
      phase = 'quiet';
      const due = Math.max(startS + pausedS + TRUE_REST_S, lastWakeEndS + QUIET_AFTER_WAKE_S);
      if (due <= t) return { readyS: due, tolerated, lastRestart };
    }
  }
  return { readyS: null, tolerated, lastRestart };
}

/* --------------------------------------------------------------- build */

const newest = <T extends { atS: number }>(xs: T[]): T | null =>
  xs.reduce<T | null>((b, x) => (!b || x.atS > b.atS ? x : b), null);

function restedOf(d: DirectReading): number {
  return d.parkedS ?? d.quietS ?? 0;
}

const hrs = (s: number) => (s >= 10 * 3600 ? `${Math.round(s / 3600)} h` : `${(s / 3600).toFixed(1)} h`);

/** The validity a Best starts with: only a finite temperature can be valid. buildRests applies tempInvalidAt. */
function validity(tempC: number | null): Pick<Best, 'tempValid' | 'pctWithheld'> {
  const ok = tempC != null && Number.isFinite(tempC);
  return { tempValid: ok, pctWithheld: ok ? null : TEMP_NOT_MEASURED };
}

/** The rest-clock source of a direct reading (ocvQuality.ReadingSource). */
const directSource = (d: DirectReading): ReadingSource =>
  d.kind === 'board-12h' ? 'board-12h' : d.kind === 'phone' ? 'phone' : 'log';

/**
 * The reading that counts. ⚠️ THE SELECTION ORDER AND SETTLED_REST_S AS THE
 * "direct" FLOOR ARE UNCHANGED BY B3.1, so no reading changes value: what
 * changed is the qualifier attached to it (buildRests `quality`), whose rest
 * clock and caps say how far the reading may be trusted.
 */
function bestOf(direct: DirectReading[], readings65: Reading65[], engineOff: boolean, firstS: number | null): Best | null {
  const settled = newest(direct.filter((d) => restedOf(d) >= SETTLED_REST_S));
  if (settled) {
    return {
      volts: settled.volts, tempC: settled.tempC, atS: settled.atS, kind: 'direct',
      restedS: restedOf(settled), fromLog: settled.kind === 'latest' || settled.kind === 'at-12h',
      label: directLabel(settled, engineOff), ...validity(settled.tempC),
      readingSource: directSource(settled), parkedS: settled.parkedS, quietS: settled.quietS,
    };
  }
  const pred = newest(readings65.filter((r) => r.volts != null));
  if (pred) {
    return {
      volts: pred.volts!, tempC: pred.tempC, atS: pred.atS, kind: 'prediction',
      restedS: WINDOWS_END_S, fromLog: pred.source === 'log',
      label: pred.source === 'board'
        ? (pred.verdict?.kind === 'settled' ? "The board's 65-minute reading (settled)" : "The board's 65-minute prediction")
        : 'Rebuilt from the log with the board\'s rules',
      ...validity(pred.tempC),
      // A rebuilt 65-minute reading is the board's rules on the board's log: a prediction all the same.
      readingSource: 'board-65', parkedS: firstS != null ? pred.atS - firstS : null, quietS: WINDOWS_END_S,
    };
  }
  const early = newest(direct.filter((d) => restedOf(d) >= WINDOWS_END_S));
  if (early) {
    return {
      volts: early.volts, tempC: early.tempC, atS: early.atS, kind: 'settling',
      restedS: restedOf(early), fromLog: early.kind === 'latest' || early.kind === 'at-12h',
      label: `${directLabel(early, engineOff)} - still settling`,
      ...validity(early.tempC),
      readingSource: directSource(early), parkedS: early.parkedS, quietS: early.quietS,
    };
  }
  return null;
}

/** What a direct reading is, in a sentence fragment. */
export function directLabel(d: DirectReading, engineOff = true): string {
  const r = restedOf(d);
  const after = d.parkedS != null
    ? `${engineOff ? '' : 'more than '}${hrs(r)} after the engine stopped`
    : `after ${hrs(r)} at rest`;
  switch (d.kind) {
    case 'board-12h': return `Measured by the board ${after}`;
    case 'at-12h': return `Read from the log (10-min average) ${after}`;
    case 'latest': return `Read from the log (10-min average) ${after}`;
    case 'phone': return `Measured by the phone ${after}`;
  }
}

/**
 * Every rest, newest first.
 *
 * @param log    the board's logged samples, any range (DB.listSamples)
 * @param board  the readings the board published (DB.listBoardOcv)
 * @param stored ocv_readings rows (DB.listOcv)
 */
export function buildRests(a: {
  log: RestLogRow[];
  board: BoardOcv[];
  stored: StoredOcv[];
  reads?: BoardRead[];
  /**
   * True when the temperature logged at `epochS` is not a measurement - a
   * live temperature annotation covers it, or the board flags its sensor
   * stuck (plan B1.6; lib/tempHealth.ts tempInvalidAtFor builds one from the
   * phone's annotations). Each Best's tempValid / pctWithheld follow it. A
   * missing or non-finite temperature, or one inside a frozen run of `log`,
   * is invalid whatever this says.
   */
  tempInvalidAt?: (epochS: number, tempC: number | null) => boolean;
  /**
   * Qualify each Best (plan B3.1): the battery's chemistry and whether the
   * board's voltage is calibrated (DeviceConfig.voltsCalibrated; unknown =
   * false, the safe side). The rest clock and caps come from the reading
   * itself; the settling bound is raised by this log's own rests
   * (ocvQuality.observedSettling) unless `own` is given. Without it no Best
   * carries `quality`, and settledFully says no.
   */
  quality?: { chemistry: Chemistry | null | undefined; voltsCalibrated: boolean | null | undefined; own?: OwnSettling; domain?: DomainContext };
}): Rest[] {
  const rests = buildRestsInner(a);
  const bad = a.tempInvalidAt;
  // ⚠️ THE LOG IN HAND JUDGES TOO (B1.6 review): a Best inside a frozen run
  // of `log` is refused even when no annotation exists yet.
  const runs = frozenRuns(a.log.map((r) => ({ epoch_s: r.epoch_s, temp_c: r.temp_c, volts: r.volts })));
  const judged = rests.map((r) => {
    if (!r.best || !r.best.tempValid) return r;
    let invalid = !ocvTempValid({ tempC: r.best.tempC, atS: r.best.atS, runs }).valid;
    if (!invalid && bad) {
      try { invalid = bad(r.best.atS, r.best.tempC); } catch { invalid = true; }
    }
    return invalid ? { ...r, best: { ...r.best, tempValid: false, pctWithheld: TEMP_NOT_MEASURED } } : r;
  });
  const q = a.quality;
  if (!q) return judged;
  // The battery's own settling, from every rest of this log that reaches 12 h: it only raises the bound.
  const own = q.own ?? observedSettling(judged.flatMap((r) => {
    const s = r.hasLog ? settlingSampleOf(r) : null;
    return s ? [s] : [];
  }));
  return judged.map((r) => (r.best ? { ...r, best: withQuality(r.best, q, own) } : r));
}

/** A Best with its qualifier attached (ocvQuality.qualifiedReading), judged after its temperature verdict. */
function withQuality(b: Best, q: NonNullable<Parameters<typeof buildRests>[0]['quality']>, own: OwnSettling): Best {
  const src: ReadingSource = b.readingSource ?? (b.kind === 'prediction' ? 'board-65' : 'log');
  const r = qualifiedReading(b.volts, {
    source: src,
    parkedS: b.parkedS ?? null,
    quietS: b.quietS ?? null,
    restedS: b.restedS,
    tempValid: b.tempValid,
    tempC: b.tempC,
    voltsCalibrated: q.voltsCalibrated === true,
    chemistry: q.chemistry,
    // A reading the log gave is the 10-minute average (restReadings' smoothed()).
    isEma: src === 'log',
    own,
    ...(q.domain ? { domain: q.domain } : {}),
  });
  return { ...b, quality: { voltsQ: r.voltsQ, socQ: r.socQ, clockS: r.clockS } };
}

function buildRestsInner(a: {
  log: RestLogRow[];
  board: BoardOcv[];
  stored: StoredOcv[];
  reads?: BoardRead[];
}): Rest[] {
  const reads = a.reads ?? [];
  /**
   * ⚠️ THE LOG CANNOT SEE EVERYTHING THE BOARD SAW, SO ASK THE BOARD FIRST.
   * Lukesmobile's 09:49 stretch on 10-02 reads as "settled" from the logged
   * readings by 0.2 mV, and the board - averaging every pass at full
   * resolution - published nothing: a phone read it at 15:42, same uptime,
   * still holding 06:23. Presenting the rebuild as the reading the board
   * would have taken would be inventing one.
   */
  // Runs of reads (readRuns), oldest first; they do not overlap in time.
  const byFirst = [...reads].filter((g) => g.reboots != null).sort((x, y) => x.first_read - y.first_read);
  /**
   * What the reads say became of the board's measurement of a stretch that
   * began at `startS`, judged at the first read at or after `markS`.
   * `olderThan`: a reading held then that is older than this is "still holding
   * an older reading" (default: the stretch's start). `heldEpoch` / `seenAt`:
   * the reading the board held then, and the latest time that run of reads saw
   * it (for 'refused').
   *
   * ⚠️ NO READING IS NOT ALWAYS NO MEASUREMENT, AND NOT ALWAYS A WITHDRAWAL
   * (E45, review R-RC A-1). From firmware 0.47.0 the board WITHDRAWS its reading
   * on a battery install-date change, in the same uptime. Only when the run of
   * reads just before the first post-mark run held a reading, in the same
   * uptime, and no read between the stretch's start and its mark was empty, is
   * an empty read a withdrawal ('withdrawn'). An empty read during the stretch,
   * or reads that were empty since before it, mean the board refused it, as
   * before 0.47.0. Neither fate gives a number.
   */
  const fateDetail = (startS: number, markS: number, olderThan = startS)
    : { fate: BoardFate; heldEpoch: number | null; seenAt: number | null } => {
    const none = (fate: BoardFate) => ({ fate, heldEpoch: null, seenAt: null });
    // The board's uptime when the stretch began: the latest observation before it.
    let before: number | null = null;
    for (const g of byFirst) if (g.first_read <= startS) before = g.reboots;
    if (before == null) return none('unknown');
    let restarted = false;
    for (let i = 0; i < byFirst.length; i++) {
      const g = byFirst[i];
      if (g.last_read < markS) continue;
      if (g.reboots === before) {
        if (g.ocv_epoch === 0) {
          const prev = i > 0 ? byFirst[i - 1] : null;
          const emptyInStretch = byFirst.some((h) => h.reboots === before && h.ocv_epoch === 0
            && h.first_read < markS && h.last_read >= startS);
          if (g.first_read >= markS && prev && prev.reboots === before && prev.ocv_epoch > 0 && !emptyInStretch) {
            return none('withdrawn');
          }
        }
        if (g.ocv_epoch < olderThan) return { fate: 'refused', heldEpoch: g.ocv_epoch, seenAt: g.last_read };
        return { fate: 'replaced', heldEpoch: g.ocv_epoch, seenAt: g.last_read };
      }
      if (g.reboots! > before) restarted = true;
    }
    return none(restarted ? 'restarted' : 'unknown');
  };
  /**
   * The firmware the board ran at `t`: the reads of the latest uptime that
   * began by then (one firmware per uptime), else the first read after it.
   * Null when no read recorded one.
   */
  const firmwareAt = (t: number): string | null => {
    let fw: string | null = null;
    for (const g of byFirst) if (g.first_read <= t && g.firmware) fw = g.firmware;
    return fw ?? byFirst.find((g) => g.first_read > t && g.firmware)?.firmware ?? null;
  };
  const periods = parkedPeriods(a.log);
  /**
   * E45: why a 0.47.0+ board left no 12-hour reading of a 12-hour park on this
   * phone. The log's account of the firmware's rest clock (restClockByLog)
   * says whether the rest met the rule; the reads say what became of it.
   * Words only: nothing here makes or withholds a number.
   */
  const twelveHourNote = (p: Period): string => {
    const rc = restClockByLog(p);
    if (!rc) {
      return 'This phone\'s log begins after the engine stopped, so it cannot say whether the rest met that rule; '
        + 'no 12-hour reading from the board reached this phone.';
    }
    if (rc.readyS == null) {
      const why = rc.lastRestart
        ? `${RESTART_TEXT[rc.lastRestart.why]} at ${clock(rc.lastRestart.atS)} restarted it`
        : 'its quiet time, with the wakes left out, never reached 12 hours with 2 hours since the last wake';
      // Never checked against the reads, and the log's rows are coarser than the board's passes: a likely reason, not a proof.
      return `By the log, ${why}, which would explain why no 12-hour reading from the board reached this phone `
        + '(the board judges every pass; the log keeps a row every 10-60 s).';
    }
    const d = fateDetail(p.startS, rc.readyS, rc.readyS - START_SLACK_S);
    const why = d.fate === 'refused'
      ? `when a phone read the board at ${clock(d.seenAt!)}, with no restart in between, it still held an older reading: `
        + `by the board's own passes, which see more than the log's 10-60 s rows, the rest had not completed by ${clock(d.seenAt!)}`
      : d.fate === 'replaced'
        ? 'when a phone next read the board it already held a later reading, which replaces a 12-hour one'
        : d.fate === 'restarted'
          // 0.47.0 keeps a 12-hour reading across a restart (its saved snapshot) but not the rest clock, so a restart
          // DURING the rest is the likelier cause; the reads cannot say when it happened.
          ? 'the board restarted before a phone read it again - most likely during the rest, since a restart starts its '
            + 'rest clock again (a 12-hour reading already taken is kept); when it restarted cannot be told from the reads'
          : d.fate === 'withdrawn'
            ? 'the board withdrew its readings before a phone read it (it does when the battery\'s install date changes)'
            : 'no phone read the board afterwards';
    const paused = rc.tolerated ? ` (${rc.tolerated === 1 ? 'one wake' : `${rc.tolerated} wakes`} paused it)` : '';
    return `By the log the rest met that rule at ${clock(rc.readyS)}${paused}, but no 12-hour reading from the board `
      + `reached this phone: ${why}.`;
  };

  /* ---- what the board published, de-duplicated by (time, method) ------ */
  const boardSeen = new Set<string>();
  const board: BoardOcv[] = [];
  for (const b of a.board) {
    if (!(b.epoch_s > 0) || !Number.isFinite(b.volts)) continue;
    const k = `${b.epoch_s}:${b.method ?? 'x'}`;
    if (boardSeen.has(k)) continue;
    boardSeen.add(k);
    board.push(b);
  }
  // ⚠️ AN ocv_readings ROW IS THE BOARD'S ONLY WHEN IT IS PROVED TO BE (plan
  // B3.1, OCV-10). The board's readings are copied there too (store.ts
  // records them on sync), so a row at the same second as a board reading is
  // that reading. A row with no board twin used to be the board's whenever
  // its rest length was 3900 or 43200 s - and a phone's live row that happened
  // to land on one of those lengths was then read as the board's measurement.
  // Now such a row is the board's only when (a) no phone method wrote it
  // (soc_method) and (b) no phone read the board around it at all - a phone
  // that never recorded estimator_state. If the board WAS read then and has
  // no such reading, the row is the phone's own, and its time since the
  // engine stopped comes from the log. Rows under 65 minutes are the old
  // 30-minute live rows restedOcvForDisplay already ignores.
  const readSpans = reads.filter((g) => Number.isFinite(g.first_read) && Number.isFinite(g.last_read));
  // The end of the look: a day, cut at the end of the row's own parked period when the engine ended it.
  const lookEnd = (s: StoredOcv) => {
    const day = s.epoch_s + BOARD_READ_LOOK_S;
    const own = periods.find((p) => s.epoch_s >= p.startS - 60 && s.epoch_s <= p.rows[p.rows.length - 1].epoch_s + PERIOD_END_SLACK_S);
    if (!own || !own.endedByEngine) return day;
    return Math.min(day, own.rows[own.rows.length - 1].epoch_s + PERIOD_END_SLACK_S);
  };
  const boardReadAround = (s: StoredOcv) => {
    const end = lookEnd(s);
    return readSpans.some((g) => g.last_read >= s.epoch_s - s.rested_s && g.first_read <= end);
  };
  const phone: StoredOcv[] = [];
  for (const s of a.stored) {
    if (!Number.isFinite(s.volts) || !(s.epoch_s > 0)) continue;
    const byPhone = isPhoneSocMethod(s.soc_method);
    if (!byPhone && board.some((b) => Math.abs(b.epoch_s - s.epoch_s) <= SAME_READING_S)) continue;
    const boardShaped = !byPhone && !boardReadAround(s);
    if (boardShaped && isBoard65RestedS(s.rested_s)) {
      board.push({ epoch_s: s.epoch_s, method: null, volts: s.volts, temp_c: s.temp_c, rested_s: s.rested_s,
        v0: null, v1: null, v2: null, extrapolated: null, firmware: s.firmware ?? null });
    } else if (boardShaped && isBoard12hRestedS(s.rested_s, s.firmware)) {
      // E45: on 0.47.0+ the board's 12-hour row carries its quiet time, 43,140 s and up (isBoard12hRestedS).
      board.push({ epoch_s: s.epoch_s, method: OcvMethod.TrueRested, volts: s.volts, temp_c: s.temp_c,
        rested_s: s.rested_s, v0: null, v1: null, v2: null, extrapolated: null, firmware: s.firmware ?? null });
    } else if (s.rested_s >= WINDOWS_END_S) {
      phone.push(s);
    }
  }

  const rests: Rest[] = [];
  const usedBoard = new Set<BoardOcv>();
  const usedPhone = new Set<StoredOcv>();

  for (const p of periods) {
    const ongoing = !p.endedByEngine && p === periods[periods.length - 1];
    const { stretches, loads } = splitAtLoads(p);
    const firstS = p.startS;
    const lastS = p.rows[p.rows.length - 1].epoch_s;
    const inPeriod = (t: number) => t >= firstS - 60 && t <= lastS + 600;
    const stretchAt = (t: number) => stretches.find((s) => t >= s.startS - START_SLACK_S && t <= s.endS) ?? null;
    const notes: string[] = [];
    const readings65: Reading65[] = [];
    const direct: DirectReading[] = [];
    const covered = new Set<Stretch>();

    /* ---- the board's readings in this rest ---------------------------- */
    // Each reading belongs to ONE rest: the first whose time span holds it.
    const mine = board.filter((b) => !usedBoard.has(b) && inPeriod(b.epoch_s));
    for (const b of mine) usedBoard.add(b);
    const fmtT = (t: number) => clock(t);
    /**
     * ⚠️ E45: THE QUIET STRETCH A 0.47.0+ 12-HOUR READING'S WINDOWS CAME FROM.
     * Its rested_s is quiet time, so epoch - rested_s is late by every wake, and
     * its V0/V1/V2 are the windows after the LAST wake (the firmware publishes
     * NaN when it carried one). They are placed only on a stretch of this log
     * whose own windows match them within WINDOWS_AGREE_V, from that stretch's
     * logged start - never assumed to begin at the stop. (The firmware sends
     * finite windows only when no wake was carried, and then epoch - rested_s
     * IS the rest start and the match finds the stretch from the stop; the
     * match is what keeps an older build's or an edge row's windows honest.)
     * "No stretch matched" is said only when some stretch could be compared.
     */
    /** Is there a stretch long and well-logged enough to compare a reading's windows with at all? */
    const comparable = (b: BoardOcv) => stretches.some((x) => {
      if (x.startS + WINDOWS_END_S > b.epoch_s || x.endS - x.startS < WINDOWS_END_S) return false;
      const lw = logWindows(x.rows, x.startS);
      return !!lw && lw.n.every((k) => k >= MIN_LOGGED_PER_WINDOW);
    });
    const matchStretch = (b: BoardOcv): Stretch | null => {
      if (b.v0 == null || b.v1 == null || b.v2 == null || ![b.v0, b.v1, b.v2].every(Number.isFinite)) return null;
      const w = [b.v0, b.v1, b.v2];
      return stretches.find((x) => {
        if (x.startS + WINDOWS_END_S > b.epoch_s || x.endS - x.startS < WINDOWS_END_S) return false;
        const lw = logWindows(x.rows, x.startS);
        return !!lw && lw.n.every((k) => k >= MIN_LOGGED_PER_WINDOW)
          && Math.max(...w.map((v, i) => Math.abs(v - lw.v[i]))) <= WINDOWS_AGREE_V;
      }) ?? null;
    };
    for (const b of mine) {
      const quiet = quietClockReading(b);
      const s = quiet ? matchStretch(b) : stretchAt(b.epoch_s - b.rested_s);
      const startB = quiet ? (s ? s.startS : null) : b.epoch_s - b.rested_s;
      if (s) covered.add(s);
      if (b.method === OcvMethod.TrueRested) {
        const parked = b.epoch_s - firstS;
        direct.push({ kind: 'board-12h', atS: b.epoch_s, volts: b.volts, tempC: b.temp_c, parkedS: parked, quietS: b.rested_s });
        if (b.rested_s > parked + START_SLACK_S) {
          notes.push(`The board counted ${hrs(b.rested_s)} of rest for its ${fmtT(b.epoch_s)} reading, but its own log shows `
            + `the engine running ${hrs(Math.max(0, parked))} before it - so it is shown at ${hrs(Math.max(0, parked))}.`);
        }
        const hasWindows = [b.v0, b.v1, b.v2].every((v) => v != null && Number.isFinite(v));
        if (quiet && !s && hasWindows && comparable(b)) {
          notes.push(`The board's ${fmtT(b.epoch_s)} 12-hour reading carries window averages that match no quiet stretch `
            + 'of 65 minutes or more in its log, so the 65-minute prediction it carries is not shown.');
        }
      }
      // A 65-minute reading: the board's own, or the prediction a 12-hour row
      // still carries when the phone never saw the 65-minute one.
      const isSixtyFive = b.method == null || b.method === OcvMethod.Extrapolated || b.method === OcvMethod.SettledTerminal;
      const carried = b.method === OcvMethod.TrueRested && b.extrapolated != null && Number.isFinite(b.extrapolated)
        && !mine.some((o) => o !== b && o.method !== OcvMethod.TrueRested && sameWindows(o, b))
        // E45: a quiet-clock reading's windows are carried only to the stretch they match.
        && (!quiet || s != null);
      if (!isSixtyFive && !carried) continue;
      if (startB == null) continue;   // only a quiet-clock reading, and `carried` already needs its stretch
      const windows = b.v0 != null && b.v1 != null && b.v2 != null
        && [b.v0, b.v1, b.v2].every(Number.isFinite) ? [b.v0, b.v1, b.v2] as [number, number, number] : null;
      const lw = s ? logWindows(s.rows, startB) : null;
      const lwOk = lw && lw.n.every((k) => k >= MIN_LOGGED_PER_WINDOW) ? lw.v : null;
      const agree = windows && lwOk ? Math.max(...windows.map((v, i) => Math.abs(v - lwOk[i]))) <= WINDOWS_AGREE_V : null;
      const volts = carried ? b.extrapolated! : b.volts;
      // ⚠️ A "FIT" THAT IS EXACTLY V2 WAS NOT A FIT. Before 0.28 the settled
      // branch published V2 under method 1, and ocvExtrapolate falls back to
      // V2 on a degenerate denominator; either way the number is the 45-65
      // minute average, and saying "predicted" of it would be wrong.
      const isV2 = !!windows && Math.abs(volts - windows[2]) < 1e-6;
      const verdict: Verdict | null = b.method === OcvMethod.SettledTerminal ? { kind: 'settled', volts }
        : (b.method === OcvMethod.Extrapolated || carried) ? (isV2 ? { kind: 'settled', volts } : { kind: 'fitted', volts })
        : null;
      const today = windows ? boardVerdict(...windows) : null;
      readings65.push({
        source: 'board', startS: startB, atS: carried ? startB + WINDOWS_END_S : b.epoch_s,
        windows, logWindows: lwOk, verdict, todayVerdict: today, volts, tempC: carried ? null : b.temp_c,
        method: b.method, aligned: !!s, windowsAgree: agree, boardFate: null,
      });
      if (!s) {
        notes.push(`The board's ${fmtT(b.epoch_s)} reading does not line up with its own log - its clock was probably `
          + 'corrected during this rest - so it is not drawn on the curve.');
      } else if (agree === false) {
        const off = Math.max(...windows!.map((v, i) => Math.abs(v - lwOk![i])));
        notes.push(`The board's window averages for its ${fmtT(b.epoch_s)} reading differ from its logged readings by up to `
          + `${(off * 1000).toFixed(1)} mV.`);
      }
      if (today && today.kind === 'refused' && verdict) {
        notes.push(`Today's firmware would not publish the board's ${fmtT(b.epoch_s)} reading (${REFUSAL_TEXT[today.why]}); `
          + 'an earlier firmware did.');
      }
    }

    /* ---- quiet stretches the board said nothing about ----------------- */
    const fates: Record<BoardFate, number> = { refused: 0, replaced: 0, restarted: 0, withdrawn: 0, held: 0, unknown: 0 };
    // E45 (R-RC A-2): this park's quiet-clock 12-hour readings - from 0.47.0 the board holds one for the rest of the park.
    const parkTwelves = mine.filter((b) => quietClockReading(b));
    for (const s of stretches) {
      if (covered.has(s) || s.endS - s.startS < WINDOWS_END_S) continue;
      const lw = logWindows(s.rows, s.startS);
      const thin = !lw || !lw.n.every((k) => k >= MIN_LOGGED_PER_WINDOW);
      const verdict: Verdict = thin ? { kind: 'refused', why: 'thin' } : boardVerdict(...lw!.v);
      const at = s.startS + WINDOWS_END_S;
      const near = s.rows.find((r) => r.epoch_s >= at) ?? s.rows[s.rows.length - 1];
      const d = fateDetail(s.startS, at);
      // Still holding THIS park's 12-hour reading, taken before the stretch began: the firmware's per-park hold.
      const boardFate: BoardFate = d.fate === 'refused' && d.heldEpoch != null && parkTwelves.some((b) =>
        Math.abs(b.epoch_s - d.heldEpoch!) <= SAME_READING_S && b.epoch_s <= s.startS) ? 'held' : d.fate;
      readings65.push({
        source: 'log', startS: s.startS, atS: at, windows: lw ? lw.v : null, logWindows: lw ? lw.v : null,
        verdict, todayVerdict: null,
        // A stretch the board demonstrably refused, withdrew or held back gives
        // no reading, whatever the logged readings make of it.
        volts: verdict.kind === 'refused' || NO_NUMBER_FATES.has(boardFate) ? null : verdict.volts,
        tempC: near.temp_c, method: null, aligned: null, windowsAgree: null, boardFate,
      });
      fates[boardFate]++;
    }
    readings65.sort((x, y) => x.atS - y.atS);
    if (fates.refused) {
      notes.push(`The board ran its 65-minute measurement on ${fates.refused === 1 ? 'one quiet stretch' : `${fates.refused} quiet stretches`} `
        + 'of this rest and published nothing: a phone read it afterwards, with no restart in between, and it was still '
        + 'holding an older reading. Its rules turned the curve down, so the logged windows are shown for reference and '
        + 'never used.');
    }
    const n1 = (k: number) => (k === 1 ? 'one quiet stretch' : `${k} quiet stretches`);
    if (fates.withdrawn) {
      notes.push(`The board withdrew its readings before a phone read its result for ${n1(fates.withdrawn)} of 65 minutes `
        + 'or more (firmware 0.47.0 and later does when the battery\'s install date changes). Whether it measured '
        + `${fates.withdrawn === 1 ? 'that stretch' : 'them'} cannot be told, and a withdrawn reading may come from before the `
        + 'change, so the logged windows are shown for reference and never used.');
    }
    if (fates.held) {
      notes.push(`The board had already published its 12-hour reading for this park, and from firmware 0.47.0 it keeps `
        + `that reading for the rest of the park, so it published no 65-minute result for ${n1(fates.held)} after it. `
        + 'The logged windows are shown for reference and never used.');
    }
    const rebuilt = fates.replaced + fates.restarted + fates.unknown;
    if (rebuilt) {
      const why = (['restarted', 'replaced', 'unknown'] as const)
        .filter((f) => fates[f]).map((f) => FATE_TEXT[f]).join('; ');
      notes.push(`The board's own result for ${rebuilt === 1 ? 'one quiet stretch' : `${rebuilt} quiet stretches`} of 65 minutes or `
        + `more is not on this phone (${why}), so the app rebuilt ${rebuilt === 1 ? 'it' : 'them'} from the board's log with `
        + 'the board\'s own rules.');
    }

    /* ---- direct readings from the log --------------------------------- */
    // ⚠️ AT LEAST REST.minSeconds AFTER A LOAD. A wake-up pulls the terminal
    // down 70-90 mV and it takes tens of minutes to come back; a reading
    // taken inside that is the wake-up, not the battery.
    const quiet = REST.minSeconds;
    // ⚠️ THE 10-MINUTE AVERAGE AT THAT MOMENT, NOT ONE LOGGED SAMPLE (Chris,
    // 2026-10-20: "implement the EMA ... for predicting the OCV"). A single
    // row carries 1.8-3.3 mV of reading-to-reading noise and can catch a
    // transient; the EMA (ocvEma.ts, tau 600 s, paused across short wake-ups)
    // tracked 26 real rests to 1.6-10.2 mV RMS with 0.1-0.3 mV of noise, at
    // the cost of reading 2-3 mV high from lag. Every log reading below -
    // the reading that counts, the R3 pre-crank anchor, the charge figure's
    // last rest - is that average. It is still a reading, not a prediction:
    // its own qualifiers (4 h / 12 h) are unchanged.
    const emaSegs = ocvEma(p.rows.map((r) => ({ epochS: r.epoch_s, volts: r.volts, amps: r.amps })));
    const smoothed = (r: RestLogRow) => {
      const e = emaAt(emaSegs, r.epoch_s);
      return e && e.atS === r.epoch_s ? e.volts : r.volts;
    };
    const latestStretch = [...stretches].reverse().find((s) => s.endS - s.startS >= quiet);
    if (latestStretch && latestStretch.endS - firstS >= WINDOWS_END_S) {
      const r = latestStretch.rows[latestStretch.rows.length - 1];
      direct.push({ kind: 'latest', atS: r.epoch_s, volts: smoothed(r), tempC: r.temp_c,
        parkedS: r.epoch_s - firstS, quietS: r.epoch_s - latestStretch.startS });
    }
    if (p.engineOff) {
      const mark = firstS + TRUE_REST_S;
      for (const s of stretches) {
        if (s.endS < mark) continue;
        const from = Math.max(mark, s.startS + quiet);
        const r = s.rows.find((x) => x.epoch_s >= from);
        if (!r) continue;                         // a stretch too short to have settled
        if (r.epoch_s > mark + 3 * 3600) break;   // nothing near 12 hours
        // Not when it is the very reading 'latest' already is.
        if (!direct.some((d) => d.kind === 'latest' && d.atS === r.epoch_s)) {
          direct.push({ kind: 'at-12h', atS: r.epoch_s, volts: smoothed(r), tempC: r.temp_c,
            parkedS: r.epoch_s - firstS, quietS: r.epoch_s - s.startS });
        }
        break;
      }
    }

    /* ---- the phone's own readings ------------------------------------- */
    for (const s of phone) {
      if (usedPhone.has(s) || !inPeriod(s.epoch_s)) continue;
      usedPhone.add(s);
      direct.push({ kind: 'phone', atS: s.epoch_s, volts: s.volts, tempC: s.temp_c,
        parkedS: s.epoch_s - firstS, quietS: s.rested_s });
    }
    direct.sort((x, y) => x.atS - y.atS);

    if (!readings65.length && !direct.length) continue;   // too short to say anything

    /* ---- loads: wake-ups, not the drive either side ------------------- */
    const wakes = loads.filter((l) => !(p.engineOff && l.atS - firstS < SHUTDOWN_S)
      && !(p.endedByEngine && lastS - l.atS < GETTING_IN_S));
    const has12 = direct.some((d) => d.kind === 'board-12h');
    if (wakes.length && !has12) {
      const long = lastS - firstS >= TRUE_REST_S;
      const drew = `Something drew current ${wakes.length === 1 ? 'once' : `${wakes.length} times`} while it was parked `
        + '(the car waking itself, a door, the key).';
      // E45: the firmware the board ran during this rest decides what a wake does to its 12-hour clock.
      const fw = firmwareAt(firstS) ?? mine.find((b) => b.firmware)?.firmware ?? null;
      if (quietClockFirmware(fw) === true) {
        notes.unshift(`${drew} On this board's firmware (${QUIET_CLOCK_FIRMWARE} and later) a short wake - up to 15 minutes `
          + 'and 0.5 Ah, drawing current only - pauses its 12-hour rest clock; a longer or heavier one, or charge going in, '
          + 'restarts it.' + (long ? ` ${twelveHourNote(p)}` : ''));
      } else {
        // Before 0.47.0 (or not known): every wake of 0.5 A or more restarted the clock - today's wording.
        notes.unshift(`${drew} Each one restarts the board's rest clock`
          + (long ? ', which is why the board never reached its 12-hour reading.' : '.'));
      }
    }

    rests.push(finish({
      id: String(firstS), startS: firstS, engineOff: p.engineOff, stopGapS: p.stopGapS, endedByEngine: p.endedByEngine, ongoing,
      lastLogS: lastS, hasLog: true, rows: p.rows, loads: wakes, readings65, direct, notes,
    }));
  }

  /* ---- readings with no log behind them ------------------------------- */
  const orphans = board.filter((b) => !usedBoard.has(b)).sort((x, y) => x.epoch_s - y.epoch_s);
  /**
   * ⚠️ E45: A QUIET-CLOCK 12-HOUR READING HAS NO KNOWN START. Its rested_s
   * leaves the tolerated wakes out, so epoch - rested_s is an UPPER bound on
   * when the rest began, and the readings of one park no longer share a start:
   * the board's 65-minute reading after the +5 h wake begins hours after the
   * stop and still belongs to that night. Every quiet span lies inside its own
   * park ([epoch - rested_s, epoch] is all quiet), so a quiet-clock reading
   * joins a group whose spans overlap its own; readings of other firmware keep
   * the start rule exactly as before.
   */
  const spanStart = (b: BoardOcv) => b.epoch_s - b.rested_s;
  const sameRest = (o: BoardOcv, b: BoardOcv) => {
    if (sameWindows(o, b)) return true;
    if (quietClockReading(o) || quietClockReading(b)) {
      return spanStart(o) - SPAN_SLACK_S <= b.epoch_s && spanStart(b) - SPAN_SLACK_S <= o.epoch_s;
    }
    return Math.abs(spanStart(o) - spanStart(b)) <= START_SLACK_S;
  };
  // A quiet-clock 12-hour reading that joins two groups joins them: it spans the stretches either side of a
  // wake, whose 65-minute readings were two groups until it came. Any other reading joins the first, as before.
  let groups: BoardOcv[][] = [];
  for (const b of orphans) {
    const hit = groups.filter((xs) => xs.some((o) => sameRest(o, b)));
    if (!hit.length) groups.push([b]);
    else if (!quietClockReading(b) || hit.length === 1) hit[0].push(b);
    else groups = [...groups.filter((xs) => !hit.includes(xs)), [...hit.flat(), b]];
  }
  groups.sort((x, y) => Math.min(...x.map((b) => b.epoch_s)) - Math.min(...y.map((b) => b.epoch_s)));
  // ⚠️ A PHONE READING WITH NO LOG STILL BELONGS TO A REST. With the log gone
  // (older than 14 days, or never synced) the only clue is time: a phone row
  // taken after a board rest began, and before the next one did, was read in
  // that rest - listing it as a rest of its own would show one night twice.
  // An upper bound when the earliest is a quiet-clock 12-hour reading: no log, so the rest's times are lower bounds anyway.
  const groupStart = (g: BoardOcv[]) => Math.min(...g.map(spanStart));
  const starts = groups.map(groupStart);
  const phoneFor = new Map<number, StoredOcv[]>();
  for (const s of phone) {
    if (usedPhone.has(s)) continue;
    let gi = -1;
    for (let i = 0; i < starts.length; i++) {
      if (starts[i] <= s.epoch_s && s.epoch_s - starts[i] <= 24 * 3600 && (gi < 0 || starts[i] > starts[gi])) gi = i;
    }
    if (gi < 0) continue;
    usedPhone.add(s);
    phoneFor.set(gi, [...(phoneFor.get(gi) ?? []), s]);
  }
  groups.forEach((g, gi) => {
    const startS = starts[gi];
    const readings65: Reading65[] = [];
    const direct: DirectReading[] = (phoneFor.get(gi) ?? []).map((s) => ({
      kind: 'phone' as const, atS: s.epoch_s, volts: s.volts, tempC: s.temp_c, parkedS: null, quietS: s.rested_s,
    }));
    for (const b of g) {
      if (b.method === OcvMethod.TrueRested) {
        direct.push({ kind: 'board-12h', atS: b.epoch_s, volts: b.volts, tempC: b.temp_c, parkedS: null, quietS: b.rested_s });
        if (b.extrapolated == null || !Number.isFinite(b.extrapolated)) continue;
        if (g.some((o) => o !== b && o.method !== OcvMethod.TrueRested)) continue;
        // E45: with no log there is nothing to place a quiet-clock reading's windows on (they are not the stop's).
        if (quietClockReading(b)) continue;
      }
      const windows = b.v0 != null && b.v1 != null && b.v2 != null
        && [b.v0, b.v1, b.v2].every(Number.isFinite) ? [b.v0, b.v1, b.v2] as [number, number, number] : null;
      const carried = b.method === OcvMethod.TrueRested;
      const volts = carried ? b.extrapolated! : b.volts;
      readings65.push({
        source: 'board', startS: b.epoch_s - b.rested_s, atS: carried ? b.epoch_s - b.rested_s + WINDOWS_END_S : b.epoch_s,
        windows, logWindows: null,
        verdict: b.method === OcvMethod.SettledTerminal || (windows && Math.abs(volts - windows[2]) < 1e-6)
          ? { kind: 'settled', volts } : b.method == null ? null : { kind: 'fitted', volts },
        todayVerdict: windows ? boardVerdict(...windows) : null, volts, tempC: carried ? null : b.temp_c,
        method: b.method, aligned: null, windowsAgree: null, boardFate: null,
      });
    }
    // E46: the retention, not a copy of it (it said 14 days after the log became 30).
    const notes = [`The board's readings only - this phone holds no logged readings for this rest (they are kept for ${Math.round(SAMPLE_RETENTION_S / 86400)} days).`];
    for (const r of readings65) {
      if (r.todayVerdict?.kind === 'refused' && r.verdict && r.verdict.kind !== 'refused') {
        notes.push(`Today's firmware would not publish the board's ${clock(r.atS)} reading (${REFUSAL_TEXT[r.todayVerdict.why]}); `
          + 'an earlier firmware did.');
      }
    }
    rests.push(finish({
      id: String(startS), startS, engineOff: false, endedByEngine: false, ongoing: false, lastLogS: null, hasLog: false,
      rows: [], loads: [], readings65: readings65.sort((x, y) => x.atS - y.atS), direct: direct.sort((x, y) => x.atS - y.atS),
      notes,
    }));
  });
  for (const s of phone) {
    if (usedPhone.has(s)) continue;
    const startS = s.epoch_s - s.rested_s;
    rests.push(finish({
      id: String(startS), startS, engineOff: false, endedByEngine: false, ongoing: false, lastLogS: null, hasLog: false,
      rows: [], loads: [], readings65: [],
      direct: [{ kind: 'phone', atS: s.epoch_s, volts: s.volts, tempC: s.temp_c, parkedS: null, quietS: s.rested_s }],
      notes: ['Measured by the phone while it was connected; this phone holds no logged readings for this rest.'],
    }));
  }

  return rests.sort((x, y) => y.startS - x.startS);
}

function sameWindows(a: BoardOcv, b: BoardOcv): boolean {
  if (a.v0 == null || a.v1 == null || a.v2 == null || b.v0 == null || b.v1 == null || b.v2 == null) return false;
  if (![a.v0, a.v1, a.v2, b.v0, b.v1, b.v2].every(Number.isFinite)) return false;
  return Math.abs(a.v0 - b.v0) < 1e-6 && Math.abs(a.v1 - b.v1) < 1e-6 && Math.abs(a.v2 - b.v2) < 1e-6;
}

/** The "at 12 h" reading the 65-minute one is graded against may be this late after the stop (plan B3.1). */
export const AT_12H_MAX_LATE_S = 5 * 60;

function finish(r: Omit<Rest, 'best' | 'check'>): Rest {
  const best = bestOf(r.direct, r.readings65, r.engineOff, r.hasLog ? r.startS : null);
  // The first 65-minute reading, against what the battery read later.
  // ⚠️ AT 12 H AFTER THE STOP FIRST (plan B3.1). The board's own 12-hour
  // reading arrived 17-22 h after the stop on this car (before firmware 0.47.0
  // every wake restarted its clock; from 0.47.0 a short one pauses it, so the
  // reading comes 12 h plus the wakes after the stop) and read 20-62 mV below
  // the 12-hour voltage, so grading
  // against it first made every 65-minute reading look tens of mV worse than
  // it was against the 12-hour target. First choice: the log's reading 12 h
  // after the stop, after 30 min or more of quiet, taken no later than
  // 12 h 5 min. Only without one, the board's 12-hour reading (its label
  // gives its true time since the stop), then any later log reading near
  // 12 h, then the latest settled one.
  // A board reading that does not line up with its own log is not compared.
  const predicted = r.readings65.find((x) => x.volts != null && x.aligned !== false) ?? null;
  const atTwelve = r.direct.find((d) => d.kind === 'at-12h' && d.parkedS != null && r.engineOff
    && d.parkedS <= TRUE_REST_S + AT_12H_MAX_LATE_S && (d.quietS ?? 0) >= REST.minSeconds) ?? null;
  const twelve = atTwelve
    ?? r.direct.find((d) => d.kind === 'board-12h' && (d.parkedS == null || d.parkedS >= TRUE_REST_S - START_SLACK_S))
    ?? r.direct.find((d) => d.kind === 'at-12h') ?? null;
  const later = twelve ?? newest(r.direct.filter((d) => restedOf(d) >= SETTLED_REST_S && (!predicted || d.atS > predicted.atS)));
  const check = predicted && later && later.atS > predicted.atS
    ? { predicted, against: later, deltaMv: (later.volts - predicted.volts!) * 1000 }
    : null;
  return { ...r, best, check };
}

/**
 * The 65-minute reading a rest's screens are about: the one the check
 * compares, else the first that lines up with the log, else the first with
 * windows (a refused one - volts null - still has workings to show).
 */
export function mainReading65(rest: Rest): Reading65 | null {
  return rest.check?.predicted
    ?? rest.readings65.find((x) => x.volts != null && x.aligned !== false)
    ?? rest.readings65.find((x) => x.aligned !== false && x.windows != null)
    ?? null;
}

/**
 * Whether a reading's state of charge is qualified Good or Confirmed (plan
 * B3.1): its socQ, with every rest-clock cap, the settling and beyond-12 h
 * terms and the voltage gain, reached at least Good. ⚠️ TIME ALONE NO LONGER
 * DOES IT. This used to be "direct and 12 h after the stop"; at 12 h the
 * voltage is still falling 5-17 mV/h, and an uncalibrated voltage and the
 * unresolved beyond-12 h term keep 733a's readings at Rough. A Best with no
 * `quality` (buildRests called without the chemistry) is not settled.
 * Below 4 h it is still a 'settling' reading; between 4 h and this, what the
 * app counts, and every surface says it may read high.
 */
export function settledFully(b: Pick<Best, 'kind' | 'restedS' | 'quality'>): boolean {
  const t = b.quality?.socQ.tier;
  return b.kind === 'direct' && (t === 'good' || t === 'confirmed');
}

/**
 * Why a counted ('direct') reading that is not settledFully may read high,
 * in a few words for a hint: under 12 h it is the clock; past it, the
 * qualifier's own reason (the voltage keeps falling, or the voltage was
 * never checked against a meter). Never says "under 12 h" of a reading taken
 * later than that.
 */
export function unsettledHint(b: Pick<Best, 'restedS' | 'quality'>): string {
  if ((b.restedS ?? 0) < TRUE_REST_S) return 'may read high under 12 h';
  const why = b.quality?.socQ.reason;
  return why ? `may read high - ${why}` : 'may read high - not yet qualified';
}

/** The newest rest that has a reading worth showing, and that reading. */
export function latestBest(rests: Rest[]): { rest: Rest; best: Best } | null {
  for (const r of rests) if (r.best) return { rest: r, best: r.best };
  return null;
}

/**
 * The newest rest whose reading is NOT still settling, and that reading: what
 * a "last rest" charge figure or a headline resting voltage may quote.
 *
 * ⚠️ latestBest IS THE WRONG ANSWER FOR THOSE IN THE HOURS AFTER A DRIVE (R2,
 * field data 2026-10-06). Its newest rest is then a 'settling' one - surface
 * charge, 12.778 V "100%" on Lukesmobile 1.3 h after a hot drive, where the
 * rest before it had settled at 12.60 V. The rests list mutes those rows and
 * withholds their percentage; the vehicle card, the list's own header and the
 * fleet's "last rest" fallback quoted them as the charge. The fallback is
 * shown precisely when the log has stopped - the phone walked away from the
 * car - so the settling value was what stayed on screen all night.
 *
 * A 65-minute reading ('prediction') still qualifies: it is labelled as one,
 * and it is the best a rest without 4 h of quiet has. Null when every rest in
 * the window is still settling; callers fall back to the stored rows.
 */
export function latestSettledBest(rests: Rest[]): { rest: Rest; best: Best } | null {
  for (const r of rests) if (r.best && r.best.kind !== 'settling') return { rest: r, best: r.best };
  return null;
}

/**
 * The line naming a newer rest that has not settled, under the settled reading
 * a screen leads with. Ends without punctuation; the screen adds its own tail.
 *
 * ⚠️ "NOW" IS MEASURED FROM NOW, AND ONLY FOR A REST STILL GOING (Luke-feedback
 * audit #11). This used to print the reading's own restedS as "Parked 2.1 h
 * now" - the age when that reading was TAKEN - so hours later it still said
 * 2.1 h, and it said it for a rest a drive had already ended. Present tense
 * is used only while `rest.ongoing`; the parked time is then nowS - startS
 * (a lower bound when the log began mid-rest). A rest that ended before it
 * settled is described in the past tense with the age of its last reading.
 */
export function settlingLine(r: Rest, b: Best, nowS: number): string {
  const v = `${b.volts.toFixed(3)} V`;
  const read = `${v} at ${clock(b.atS)}${b.restedS != null ? `, ${hrs(b.restedS)} in` : ''}`;
  if (r.ongoing) {
    return `Driven since. Parked ${r.engineOff ? '' : 'more than '}${hrs(Math.max(0, nowS - r.startS))} now; `
      + `it last read ${read}, still settling`;
  }
  return `Driven since, then parked from ${clock(r.startS)}, but ${r.endedByEngine ? 'driven again' : 'the log stops'} `
    + `before it settled: it last read ${read}`;
}

/**
 * The rest a link points at, in rests built from the FULL log.
 *
 * ⚠️ A REST'S id IS ITS START, AND THE START DEPENDS ON HOW MUCH LOG WAS READ
 * (Luke-feedback audit #8). The vehicle screen builds its rests from the last
 * 24 h of the log; the detail screen from all of it. For a rest older than the
 * window the vehicle screen sees either a log cut at the window's edge (a later
 * firstS) or no log at all (a board-only rest starting at epoch_s - rested_s),
 * so its id names a rest the detail screen never builds - "Rest not found",
 * every time, on the card that most often shows an older settled rest.
 *
 * `atS` is the timestamp of the reading the link was made from (Best.atS). It
 * is a measured time, not a derived one, so it is the same whichever window
 * built it: the rest holding a reading taken at atS is the one meant. Failing
 * that, the newest rest that had begun by atS.
 */
export function findRest(rests: Rest[], id: string, atS?: number | null): Rest | null {
  const exact = rests.find((r) => r.id === id);
  if (exact) return exact;
  if (atS == null || !Number.isFinite(atS)) return null;
  const holds = rests.find((r) => r.best?.atS === atS
    || r.direct.some((d) => d.atS === atS) || r.readings65.some((x) => x.atS === atS));
  if (holds) return holds;
  // Newest first: the first rest that had begun by atS is the one it fell in.
  return rests.find((r) => r.startS <= atS) ?? null;
}

/** How long before a crank its rest's settled reading may have been taken. */
export const PRE_CRANK_MAX_GAP_S = 3 * 3600;

/**
 * The settled reading of the rest a crank ended, from the log: what the
 * battery read, quiet, before the key went on.
 *
 * `rests` must be built from the log UP TO the crank (exclusive), so the rest
 * the crank ended is the newest one and still open. Null unless that rest's
 * reading is 'direct' - 4 h+ after the engine stopped - and taken within
 * PRE_CRANK_MAX_GAP_S of the crank.
 *
 * ⚠️ R3, THE HALF THE STORED ROWS CANNOT COVER (field data 2026-10-06). The
 * SOC gate's other anchors are ocv_readings rows rested 4 h+. The voltage
 * sat 79-165 mV above its 12-hour value at 4 hours on every long rest of
 * 733a. That car wakes at about +0.5, +5.0, +7.0 and +9.5 h after key-off;
 * each wake of 0.5 A or more restarted the board's rest clock (firmware before
 * 0.47.0), so its 12-hour readings arrived 17-22 h after the engine stopped
 * (6 in 21 days) - and on
 * many mornings neither the board's 12 h reading nor the phone's own 4 h row
 * had happened before the key went on, so its morning cranks
 * (#21, #23, #29, #35) stayed refused on a v_rest read with the key on, 140-200
 * mV low. Each had sat 9-17 h, and its log says so: #35's rest read 12.546 V
 * at 11:27:09, 32 s before the 11:27:41 crank, against v_rest 12.407 V.
 */
export function preCrankRestReading(rests: Rest[], crankEpochS: number): { atS: number; volts: number; tempC: number | null; restedS: number | null } | null {
  const r = rests.find((x) => x.hasLog && x.startS < crankEpochS);
  if (!r || !r.ongoing || !r.best || r.best.kind !== 'direct') return null;
  const gap = crankEpochS - r.best.atS;
  if (gap < 0 || gap > PRE_CRANK_MAX_GAP_S) return null;
  // A temperature that is not a measurement travels as null, never as the stuck value (plan B1.6).
  return { atS: r.best.atS, volts: r.best.volts, tempC: r.best.tempValid ? r.best.tempC : null, restedS: r.best.restedS };
}

/** "Oct 2, 6:23 AM" in the phone's own time zone. */
export function clock(epochS: number): string {
  return new Date(epochS * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/**
 * ⚠️ B5.5 (review round 6): "IN PROGRESS" IS THE VEHICLE SCREEN'S FRESHNESS RULE, NOT `ongoing` ALONE. `ongoing`
 * means "the last period, not ended by an engine row" (preCrankRestReading and settlingLine need exactly that), so
 * the Falcon's 09-27 rest, whose log ended 23 days before, read "Parked 15 h so far" on the rests list and rest
 * detail while the vehicle screen's OCV panel said "where its log ends". A rest is in progress only while it is the
 * ongoing one AND its newest logged reading is within LOG_GAP_S (20 min) of now - the vehicle panel's rule.
 * Not in progress only ever adds a refusal or past-tense wording.
 */
export function restInProgress(r: Rest, nowS: number): boolean {
  return r.ongoing && r.lastLogS != null && Number.isFinite(nowS) && nowS - r.lastLogS <= LOG_GAP_S;
}

/** One line under a rest's date: how long it sat and what disturbed it. "so far" only while restInProgress. */
export function restSummaryLine(r: Rest, nowS: number): string {
  if (!r.hasLog) return r.readings65.length || r.direct.some((d) => d.kind === 'board-12h') ? 'Board readings only' : 'Phone reading only';
  const parked = (r.lastLogS ?? r.startS) - r.startS;
  const len = `${r.engineOff ? '' : 'more than '}${hrs(parked)}`;
  const parts = [r.endedByEngine ? `Parked ${len}` : restInProgress(r, nowS) ? `Parked ${len} so far` : `Parked ${len}, then the log stops`];
  if (r.loads.length) parts.push(`drew current ${r.loads.length === 1 ? 'once' : `${r.loads.length} times`}`);
  return parts.join(' · ');
}

/** Why a rest has no reading worth showing. */
export function noReadingReason(r: Rest): string {
  if (r.readings65.some((x) => x.boardFate === 'refused')) return 'The board measured and published nothing';
  if (r.readings65.some((x) => x.boardFate === 'held')) return 'The board kept this park\'s 12-hour reading';
  if (r.readings65.some((x) => x.boardFate === 'withdrawn')) return 'The board withdrew its readings (battery install date changed)';
  const refused = r.readings65.find((x) => x.verdict?.kind === 'refused');
  if (refused && refused.verdict?.kind === 'refused') return `No reading: ${REFUSAL_TEXT[refused.verdict.why]}`;
  return 'Not parked long enough for a reading';
}

/** "6.2 h" / "15 h". */
export function hoursText(s: number): string { return hrs(s); }
