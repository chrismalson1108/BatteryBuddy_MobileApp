/**
 * Replays: what the phone (or the board's counter) would have shown at a past moment, from a fixture
 * (plan B1.2, with the SOC-1 counter replay).
 *
 * ⚠️ MIRRORS, NOT MODELS. replaySohAtEachCrank follows src/state/fleetHealth.ts vehicleHealth step for
 * step (the 30-crank headline window, markFrozenTemps' verdict rules and cache, the 50 newest stored OCV
 * rows, qualifiedRestedAnchors, preCrankLogAnchors' R3 log anchors with its cache and its 14-day log floor,
 * computeSoh and provisionalSoh) and calls the app's own functions for every decision. The parts that
 * live behind the database (markFrozenTemps' judge, preCrankLogAnchors' log read) are re-stated here over
 * the replay's view because they cannot be called without SQLite; they call the same pure functions
 * (frozenRunAround, frozenHoursAround, measurementRefusal, restedVoltsBefore, buildRests,
 * preCrankRestReading) with the same arguments. Where a line here differs from the app it says so.
 *
 * ⚠️ THE VIEW IS AN UPPER BOUND ON WHAT A PHONE KNEW. replayAt(tS) holds everything logged by tS (within
 * the phone's 14-day raw window), every crank by tS, every board reading some estimator read had carried
 * by tS, and every ocv_readings row by tS - as if a phone had synced at tS. A real phone knew the same
 * or less.
 *
 * ⚠️ TRUE CLOCK (see rests.ts). Crank times are ctx.epochTrueS; computeSoh's `now` is the replay time,
 * where the app uses the wall clock.
 *
 * ⚠️ TEMPERATURE VALIDITY (plan B1.6) is re-stated over the view as lib/tempHealth.ts states it: the live
 * gate (liveTempGate: an open temperature annotation at the newest row, else an open frozen run in the
 * last FROZEN_LOOK_S of log), the per-reading verdict (tempValidAt: ocvTempValid over the log a day either
 * side, which in a view is the log up to tS) and markFrozenTemps' annotation and parked-rule branches.
 * The annotations are the ones every phone on this build holds (viewAnnotations: the app's seeded
 * KNOWN_ANNOTATIONS and KNOWN_CONTINUATIONS), and the TEMP_FROZEN detector is the log rule itself
 * (frozenRuns). The other cloud-pull detectors (spike, absence, boot burst, stuck-reported) are NOT run, so
 * for annotations the view is not an upper bound: a phone that had pulled could hold more. The fixture's own
 * annotations are the backtest's exclusions, not the phone's; they add, for one, a TEMP_INVALID over 733a's
 * 10-18 boot burst that no seed carries. The board's RawFlag.TEMP_STUCK is not carried by any fixture
 * (firmware 0.33.0+), so the stuck-flag branch is never taken here.
 *
 * ⚠️ THE SAME FILE RUNS ON MAIN 5fb267f (amendment C21, adapters.ts). B1.6's entry points
 * (dataQuality's seeds and policy, frozenTemp's frozenRuns, ocvTempValid and TEMP_FAULT_KINDS) are reached
 * through tempValidityEntries(), never a static import: main has no dataQuality.ts, and one static import
 * of it fails the whole file there. On the branch a missing entry still throws (need/needValue). In
 * baseline mode on a checkout without them the replay mirrors that checkout's app, which has no
 * temperature validity: no annotations, no live gate, no tempValid on any step, pick or reading, and the
 * frozen-crank check is the engine rule alone - exactly the replay as it stood before B1.6 (6b9c56b).
 *
 * ⚠️ B3.3 (ALG-SOH) CHANGED fleetHealth, AND THE MIRROR FOLLOWS IT WHEN ITS ENTRY POINTS EXIST
 * (headlineEntries(), all or nothing, through adapters like B1.6's): the battery's own cranks
 * (listCranksForBattery: strict attribution), every one marked - tempFrozen, then dqKinds, the pre-crank
 * temperature, restClass and captureRev as lib/tempHealth.ts markCrankContext marks them - the anchors
 * carrying markFrozenAnchors' verdict, the 45-day headlineWindow, rated_cca as it is, and the SoC gate asked
 * with restedAnchorBefore. On a checkout without them (baseline mode on main) it mirrors that checkout's
 * fleetHealth / refreshFleet exactly as before (the 30-crank window, restedVoltsBefore, ?? 600).
 *
 * ⚠️ THE VIEW HOLDS THE KEPT ROWS ONLY (harnessRows). The phone also stored rows the fixture marks not
 * kept - on 733a the 227 INTERLEAVED rows of the old stream - and replayAt leaves them out. That is a small
 * departure from "what the phone held"; the B2.2 replay pins reproduce exactly without them.
 */
import { CHARGING_VOLTS, type Chemistry, type CrankEvent } from '../../src/device/contract';
import {
  HEADLINE_CRANK_WINDOW, chargeFigure, computeSoh, initialSocState, measurementRefusal, provisionalSoh,
  qualifiedRestedAnchors, restedOcvForDisplay, restedVoltsBefore, seedSocFromOcv, stepSoc,
  type ChargeFigure, type GradedCrank, type ProvisionalSoh, type RestedAnchor, type SocState, type SocStepInput, type SohResult,
} from '../../src/domain/estimation';
// Type-only: erased by babel, so main 5fb267f (no dataQuality.ts) still loads this file. The values come
// through tempValidityEntries() below.
import type { DqAnnotation } from '../../src/domain/dataQuality';
import type { Qualified } from '../../src/domain/qualifier';
import { FROZEN_LOOK_S, frozenHoursAround, frozenRunAround, type TempHour, type TempRow } from '../../src/domain/frozenTemp';
import { entry, need, needValue } from './adapters';
import { buildRests, latestBest, latestSettledBest, preCrankRestReading, LOG_GAP_S, type Best, type BoardOcv, type BoardRead, type StoredOcv } from '../../src/domain/restReadings';
import { MIN_PLAUSIBLE_VOLTS } from '../../src/domain/plausibility';
import { purposeMask } from './exclusions';
import { DQ_BITS } from './types';
import { boardOcvOf, boardReadsOf, harnessRows, type HarnessRow } from './rests';
import type { Fixture, FixtureCalibration, FixtureCrank, FixtureEstimatorRow, FixtureOcvReading } from './types';

/*
 * The firmware counter's constants, for replayCounter's default policy ONLY (firmware src/Soc.h at
 * 81e8721: Gains, tempBand, capacityFactor). This is a model of the board for replay, not app logic:
 * nothing in src/ reads these, and a change to the firmware must be mirrored here by hand.
 */
/** Soc.h Gains::chg, the seeded charge acceptance per band. */
export const FIRMWARE_CHG_GAINS: readonly number[] = [0.70, 0.80, 0.90, 0.88];
/** Soc.h Gains::dsg. */
export const FIRMWARE_DSG_GAINS: readonly number[] = [1.0, 1.0, 1.0, 1.0];

/** Soc.h tempBand: <= -10, <= 10, <= 32, > 32 °C. */
export function firmwareTempBand(tempC: number): number {
  if (tempC <= -10) return 0;
  if (tempC <= 10) return 1;
  if (tempC <= 32) return 2;
  return 3;
}

/** Soc.h capacityFactor: 0.60 at -20 °C, 0.80 at 0, 1.00 at 25, 1.02 at 40 °C and above, linear between. */
export function capacityFactorFirmware(tempC: number): number {
  if (tempC <= -20) return 0.60;
  if (tempC <= 0) return 0.60 + (tempC + 20) * (0.80 - 0.60) / 20;
  if (tempC <= 25) return 0.80 + tempC * (1.00 - 0.80) / 25;
  if (tempC <= 40) return 1.00 + (tempC - 25) * (1.02 - 1.00) / 15;
  return 1.02;
}

/** The phone keeps raw samples this long (db rollupAndPrune retainDays = 14). */
export const PHONE_LOG_RETAIN_S = 14 * 86400;
/** fleetHealth reads the 50 newest stored OCV rows (DB.listOcv(device, 0, 50)). */
export const FLEET_OCV_ROWS = 50;
/** fleetHealth's R3 pass looks at the 40 newest cranks (DB.listCranks(device, 40, battery)). */
export const R3_CRANKS = 40;
/** vehicleCharge reads 26 h of log for its rest pick (DB.listSamples(device, nowS - 26 h)). */
export const CHARGE_LOG_S = 26 * 3600;
/** A logged row gap longer than this is a frame outage in the connected replay (twice the slowest logging cadence, 61 s). */
export const REPLAY_OUTAGE_S = 122;

/** A crank's time on the replay (true) clock. */
export function crankTime(c: FixtureCrank): number | null {
  const t = c.ctx.epochTrueS ?? c.epochS;
  return t != null && Number.isFinite(t) && t > 0 ? t : null;
}

/** The crank as the app's functions take it, re-stamped on the true clock. */
function asAppCrank(c: FixtureCrank): CrankEvent {
  const { ctx: _ctx, row: _row, batteryId: _b, ...ev } = c;
  return { ...ev, epochS: crankTime(c) };
}

export interface PhoneView {
  tS: number;
  /** Kept rows in [tS - 14 d, tS], ascending. */
  log: HarnessRow[];
  /** Every kept row up to tS (rollups are kept for ever), ascending. */
  history: HarnessRow[];
  /** Cranks at or before tS, newest first (DB.listCranks order: epoch DESC, seq DESC). */
  cranks: FixtureCrank[];
  /** Board readings carried by some estimator read at or before tS (DB.listBoardOcv over those reads). */
  board: BoardOcv[];
  reads: BoardRead[];
  /** ocv_readings rows at or before tS, newest first, as StoredOcv on the true clock. */
  stored: (StoredOcv & { temp_frozen: boolean })[];
  estimator: FixtureEstimatorRow[];
  calibration: FixtureCalibration[];
}

function upperBound(rows: readonly { epoch_s: number }[], t: number): number {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (rows[m].epoch_s <= t) lo = m + 1; else hi = m; }
  return lo;
}

function lowerBound(rows: readonly { epoch_s: number }[], t: number): number {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (rows[m].epoch_s < t) lo = m + 1; else hi = m; }
  return lo;
}

/** The rows of an ascending list with epoch in [from, to]. */
export function sliceRows<T extends { epoch_s: number }>(rows: readonly T[], from: number, to: number): T[] {
  return rows.slice(lowerBound(rows, from), upperBound(rows, to));
}

/** What a phone that synced at tS held (see the header: an upper bound). */
export function replayAt(fx: Fixture, tS: number): PhoneView {
  const rows = harnessRows(fx);
  const history = rows.slice(0, upperBound(rows, tS));
  const log = sliceRows(history, tS - PHONE_LOG_RETAIN_S, tS);
  const cranks = fx.cranks
    .filter((c) => { const t = crankTime(c); return t != null && t <= tS; })
    .sort((a, b) => (crankTime(b)! - crankTime(a)!) || (b.seq - a.seq));
  const estimator = fx.estimator.filter((r) => r.read_at <= tS);
  const stored = fx.ocvReadings
    .filter((r: FixtureOcvReading) => r.epoch_true_s <= tS)
    .map((r) => ({ epoch_s: r.epoch_true_s, volts: r.volts, temp_c: r.temp_c ?? null, rested_s: r.rested_s, temp_frozen: r.temp_frozen }))
    .sort((a, b) => b.epoch_s - a.epoch_s);
  return {
    tS, log, history, cranks,
    board: boardOcvOf(estimator),
    reads: boardReadsOf(estimator),
    stored,
    estimator,
    calibration: fx.calibration.filter((r) => r.read_at <= tS),
  };
}

/** Hourly rollups as db rollupAndPrune builds them (rows >= MIN_PLAUSIBLE_VOLTS; AVG ignores null temperatures). */
export function rollupsOf(rows: readonly HarnessRow[]): TempHour[] {
  const by = new Map<number, { tSum: number; tN: number; vMax: number; n: number }>();
  for (const r of rows) {
    if (!(r.volts >= MIN_PLAUSIBLE_VOLTS)) continue;
    const h = Math.floor(r.epoch_s / 3600) * 3600;
    let b = by.get(h);
    if (!b) { b = { tSum: 0, tN: 0, vMax: -Infinity, n: 0 }; by.set(h, b); }
    if (r.temp_c != null && Number.isFinite(r.temp_c)) { b.tSum += r.temp_c; b.tN++; }
    b.vMax = Math.max(b.vMax, r.volts);
    b.n++;
  }
  return [...by.entries()].sort((a, b) => a[0] - b[0])
    .map(([hour_s, b]) => ({ hour_s, temp_avg: b.tN ? b.tSum / b.tN : null, v_max: b.vMax, n: b.n }));
}

/* ------------------------------------------------- temperature validity, over a view (plan B1.6) */

type DqMod = typeof import('../../src/domain/dataQuality');
type FtMod = typeof import('../../src/domain/frozenTemp');

/** B1.6's entry points, reached at run time (see the header: main 5fb267f has none of them). */
export interface TempValidityEntries {
  KNOWN_ANNOTATIONS: DqMod['KNOWN_ANNOTATIONS'];
  KNOWN_CONTINUATIONS: DqMod['KNOWN_CONTINUATIONS'];
  knownAnnotationRow: DqMod['knownAnnotationRow'];
  knownContinuationRow: DqMod['knownContinuationRow'];
  isDqKind: DqMod['isDqKind'];
  DQ_POLICY: DqMod['DQ_POLICY'];
  TEMP_FAULT_KINDS: FtMod['TEMP_FAULT_KINDS'];
  frozenRuns: FtMod['frozenRuns'];
  ocvTempValid: FtMod['ocvTempValid'];
}

let tvCache: TempValidityEntries | null | undefined;

/**
 * B1.6's entry points, or null in baseline mode on a checkout without them (main 5fb267f). Outside
 * baseline mode a missing one throws (adapters.need): on the branch a renamed export must fail the gate,
 * not quietly turn temperature validity off. All or nothing: a checkout with only some of them is treated
 * as having none, because the app wires them together in B1.6.
 */
export function tempValidityEntries(): TempValidityEntries | null {
  if (tvCache !== undefined) return tvCache;
  const DQ = 'src/domain/dataQuality';
  const FT = 'src/domain/frozenTemp';
  const W = 'replay (B1.6 temperature validity)';
  const got = {
    KNOWN_ANNOTATIONS: needValue<DqMod['KNOWN_ANNOTATIONS']>(DQ, 'KNOWN_ANNOTATIONS', W),
    KNOWN_CONTINUATIONS: needValue<DqMod['KNOWN_CONTINUATIONS']>(DQ, 'KNOWN_CONTINUATIONS', W),
    knownAnnotationRow: need<DqMod['knownAnnotationRow']>(DQ, 'knownAnnotationRow', W),
    knownContinuationRow: need<DqMod['knownContinuationRow']>(DQ, 'knownContinuationRow', W),
    isDqKind: need<DqMod['isDqKind']>(DQ, 'isDqKind', W),
    DQ_POLICY: needValue<DqMod['DQ_POLICY']>(DQ, 'DQ_POLICY', W),
    TEMP_FAULT_KINDS: needValue<FtMod['TEMP_FAULT_KINDS']>(FT, 'TEMP_FAULT_KINDS', W),
    frozenRuns: need<FtMod['frozenRuns']>(FT, 'frozenRuns', W),
    ocvTempValid: need<FtMod['ocvTempValid']>(FT, 'ocvTempValid', W),
  };
  const all = Object.values(got).every((v) => v != null);
  tvCache = all ? (got as TempValidityEntries) : null;
  return tvCache;
}

/* ------------------------------------------------- B3.3's headline entry points */

type SohMod = typeof import('../../src/domain/sohEstimation');
type RcMod = typeof import('../../src/domain/restClass');
type FwMod = typeof import('../../src/domain/firmwareTimeline');

/** B3.3's entry points (ALG-SOH), reached at run time: main 5fb267f has none of them. */
export interface HeadlineEntries {
  headlineWindow: SohMod['headlineWindow'];
  restedAnchorBefore: SohMod['restedAnchorBefore'];
  dqKindsAt: SohMod['dqKindsAt'];
  preCrankTemp: SohMod['preCrankTemp'];
  restedStart: RcMod['restedStart'];
  timeFaultsOf: RcMod['timeFaultsOf'];
  firmwareTimeline: FwMod['firmwareTimeline'];
  captureRevFor: FwMod['captureRevFor'];
}

let heCache: HeadlineEntries | null | undefined;

/** As tempValidityEntries: null only in baseline mode on a checkout without B3.3; a partial set counts as none. */
export function headlineEntries(): HeadlineEntries | null {
  if (heCache !== undefined) return heCache;
  const E = 'src/domain/estimation';
  const RC = 'src/domain/restClass';
  const FW = 'src/domain/firmwareTimeline';
  const W = 'replay (B3.3 headline)';
  const got = {
    headlineWindow: need<SohMod['headlineWindow']>(E, 'headlineWindow', W),
    restedAnchorBefore: need<SohMod['restedAnchorBefore']>(E, 'restedAnchorBefore', W),
    dqKindsAt: need<SohMod['dqKindsAt']>(E, 'dqKindsAt', W),
    preCrankTemp: need<SohMod['preCrankTemp']>(E, 'preCrankTemp', W),
    restedStart: need<RcMod['restedStart']>(RC, 'restedStart', W),
    timeFaultsOf: need<RcMod['timeFaultsOf']>(RC, 'timeFaultsOf', W),
    firmwareTimeline: need<FwMod['firmwareTimeline']>(FW, 'firmwareTimeline', W),
    captureRevFor: need<FwMod['captureRevFor']>(FW, 'captureRevFor', W),
  };
  heCache = Object.values(got).every((v) => v != null) ? (got as HeadlineEntries) : null;
  return heCache;
}

type StartGapsFn = SohMod['withStartGaps'];
let gapsCache: StartGapsFn | null | undefined;

/**
 * E34's start-gap mark (sohEstimation.withStartGaps, which markCrankContext attaches from every crank of the board),
 * reached at run time: null in baseline mode on a checkout without it, where no crank is a loaded start.
 */
export function startGapsEntry(): StartGapsFn | null {
  if (gapsCache !== undefined) return gapsCache;
  gapsCache = need<StartGapsFn>('src/domain/estimation', 'withStartGaps', 'replay (E34 loaded starts)');
  return gapsCache;
}

/** db rollupAndPrune's hourly summary with the current envelope (restClass's rollup fallback). */
export function restHoursOf(rows: readonly HarnessRow[]): { hour_s: number; v_max: number; a_min: number | null; a_max: number | null; n: number }[] {
  const by = new Map<number, { hour_s: number; v_max: number; a_min: number | null; a_max: number | null; n: number }>();
  for (const r of rows) {
    if (!(r.volts >= MIN_PLAUSIBLE_VOLTS)) continue;
    const h = Math.floor(r.epoch_s / 3600) * 3600;
    const b = by.get(h) ?? { hour_s: h, v_max: -Infinity, a_min: null, a_max: null, n: 0 };
    b.v_max = Math.max(b.v_max, r.volts);
    if (Number.isFinite(r.amps)) {
      b.a_min = b.a_min == null ? r.amps : Math.min(b.a_min, r.amps);
      b.a_max = b.a_max == null ? r.amps : Math.max(b.a_max, r.amps);
    }
    b.n++;
    by.set(h, b);
  }
  return [...by.values()].sort((a, b) => a.hour_s - b.hour_s);
}

const tempRowsOf = (rows: readonly HarnessRow[]): TempRow[] => rows.map((r) => ({ epoch_s: r.epoch_s, temp_c: r.temp_c, volts: r.volts }));

/**
 * The annotations a phone on this build holds for the fixture's device before any detector runs: the
 * app's seeds (KNOWN_ANNOTATIONS as knownAnnotationRow writes them, KNOWN_CONTINUATIONS as
 * knownContinuationRow does). The seeds are on the board clock, as the phone stores rows; the replay is on
 * the true clock, so an endpoint inside a seeded CLOCK_SHIFTED window moves by its offset_s (733a: +261 s
 * from the 10-18 02:56:44Z reboot to the next sync). Only those begun by tS: a phone could not hold an
 * annotation of something that had not happened yet (a seed for a later fault is in the build, but covers
 * nothing before its start). None in baseline mode on a checkout without B1.6 (no annotations there).
 */
export function viewAnnotations(fx: Fixture, tS: number): DqAnnotation[] {
  const tv = tempValidityEntries();
  if (!tv) return [];
  const device = fx.header.device;
  const rows: DqAnnotation[] = [
    ...tv.KNOWN_ANNOTATIONS.filter((a) => a.device_id === device).map((a) => tv.knownAnnotationRow(a, 0)),
    ...tv.KNOWN_CONTINUATIONS.filter((c) => c.device_id === device).map((c) => tv.knownContinuationRow(c, 0)),
  ];
  const shifts = rows.filter((a) => a.kind === 'CLOCK_SHIFTED' && a.to_s != null && typeof a.params?.offset_s === 'number');
  const toTrue = (e: number) => {
    const w = shifts.find((a) => a.from_s <= e && e <= a.to_s!);
    return w ? e + (w.params!.offset_s as number) : e;
  };
  return rows
    .map((a) => ({ ...a, from_s: toTrue(a.from_s), to_s: a.to_s == null ? null : toTrue(a.to_s) }))
    .filter((a) => a.from_s <= tS);
}

const tempPurpose = (tv: TempValidityEntries, a: DqAnnotation) =>
  a.retracted_at == null && tv.isDqKind(a.kind) && tv.DQ_POLICY[a.kind].purposes.includes('temperature');

/** The live temperature gate a phone would hold at the view's newest row. */
export interface ReplayTempGate { valid: boolean; sinceS: number | null }

/**
 * lib/tempHealth.ts liveTempGate over a view: invalid under a live temperature annotation that covers the
 * newest row - an open one covers everything after its start, with or without a log, as in the app - with
 * since from unavailableSince's walk back through contiguous closed ones; else under an open frozen run
 * (either rule) in the last FROZEN_LOOK_S of log (since: where the run enters that window, as in the app -
 * not necessarily the run's true start). viewAnnotations already holds back annotations begun after tS.
 * Always open in baseline mode without B1.6 (that app has no gate).
 */
export function replayTempGate(view: PhoneView, anns: readonly DqAnnotation[]): ReplayTempGate {
  const tv = tempValidityEntries();
  if (!tv) return { valid: true, sinceS: null };
  const newest = view.log.length ? view.log[view.log.length - 1].epoch_s : null;
  const temp = anns.filter((a) => tempPurpose(tv, a));
  const open = temp
    .filter((a) => a.to_s == null || (newest != null && a.from_s <= newest && a.to_s >= newest))
    .sort((x, y) => x.from_s - y.from_s);
  if (open.length) {
    let since = open[0].from_s;
    for (;;) {
      const prev = temp.filter((a) => a.to_s != null && a.from_s < since && a.to_s >= since - 1);
      if (!prev.length) break;
      since = Math.min(...prev.map((a) => a.from_s));
    }
    return { valid: false, sinceS: since };
  }
  if (newest == null) return { valid: true, sinceS: null };
  const run = tv.frozenRuns(tempRowsOf(sliceRows(view.log, newest - FROZEN_LOOK_S, newest))).find((r) => r.open);
  return run ? { valid: false, sinceS: run.fromS } : { valid: true, sinceS: null };
}

/**
 * lib/tempHealth.ts tempValidAt over a view: ocvTempValid with the log FROZEN_LOOK_S either side (up to tS)
 * and the annotations. Without B1.6 (baseline mode) every finite temperature passes, as it did there.
 */
export function replayTempValidAt(view: PhoneView, anns: readonly DqAnnotation[], device: string, atS: number, tempC: number | null | undefined): boolean {
  if (tempC == null || !Number.isFinite(tempC)) return false;
  const tv = tempValidityEntries();
  if (!tv) return true;
  const rows = tempRowsOf(sliceRows(view.log, atS - FROZEN_LOOK_S, atS + FROZEN_LOOK_S));
  return tv.ocvTempValid({ tempC, atS, rows, annotations: anns, deviceId: device }).valid;
}

/* ------------------------------------------------- B3.2's entry points, over a view */

type ScMod = typeof import('../../src/domain/socCharge');
type SeMod = typeof import('../../src/domain/socEstimation');

/** B3.2's entry points (main 5fb267f has none of them), or null in baseline mode there. */
export interface SocCountEntries {
  capacityFor: SeMod['capacityFor'];
  gapShowsActivity: ScMod['gapShowsActivity'];
  noteUnobservedTime: SeMod['noteUnobservedTime'];
  engineStopFromLog: ScMod['engineStopFromLog'];
  stopForReading: ScMod['stopForReading'];
  boardCountFromEstimator: ScMod['boardCountFromEstimator'];
  chargeCalFromSnapshots: ScMod['chargeCalFromSnapshots'];
}

let scCache: SocCountEntries | null | undefined;

/** As tempValidityEntries: all or nothing, null only in baseline mode on a checkout without them. */
export function socCountEntries(): SocCountEntries | null {
  if (scCache !== undefined) return scCache;
  const W = 'replay (B3.2 phone count)';
  const got = {
    capacityFor: need<SeMod['capacityFor']>('src/domain/socEstimation', 'capacityFor', W),
    gapShowsActivity: need<ScMod['gapShowsActivity']>('src/domain/socCharge', 'gapShowsActivity', W),
    noteUnobservedTime: need<SeMod['noteUnobservedTime']>('src/domain/socEstimation', 'noteUnobservedTime', W),
    engineStopFromLog: need<ScMod['engineStopFromLog']>('src/domain/socCharge', 'engineStopFromLog', W),
    stopForReading: need<ScMod['stopForReading']>('src/domain/socCharge', 'stopForReading', W),
    boardCountFromEstimator: need<ScMod['boardCountFromEstimator']>('src/domain/socCharge', 'boardCountFromEstimator', W),
    chargeCalFromSnapshots: need<ScMod['chargeCalFromSnapshots']>('src/domain/socCharge', 'chargeCalFromSnapshots', W),
  };
  scCache = Object.values(got).every((v) => v != null) ? (got as SocCountEntries) : null;
  return scCache;
}

/**
 * store.ts's charge gate (B3.2): is the newest row inside a live annotation whose plan 4.2 purposes
 * include 'charge' (RAIL, BOOT_BURST, GROUND_TEST, ...)? Frames step with chargeExcluded while it is.
 * Never in baseline mode on a checkout without B1.6/B3.2.
 */
export function replayChargeGate(view: PhoneView, anns: readonly DqAnnotation[]): boolean {
  const tv = tempValidityEntries();
  if (!tv || !socCountEntries()) return false;
  const newest = view.log.length ? view.log[view.log.length - 1].epoch_s : null;
  if (newest == null) return false;
  return anns.some((a) => a.retracted_at == null && tv.isDqKind(a.kind) && tv.DQ_POLICY[a.kind].purposes.includes('charge')
    && a.from_s <= newest && (a.to_s == null || a.to_s >= newest));
}

/**
 * The calibration read in force at tS (the newest read at or before it), as chargeFigure's cal: through
 * fleetCharge's own builder (socCharge.chargeCalFromSnapshots, with zeroedAtS) where the checkout has it.
 */
function calAt(fx: Fixture, tS: number): { deviceId: string; shuntMicroOhm?: number | null; zeroed?: boolean | null; zeroTempC?: number | null; voltsCalibrated?: boolean | null; zeroedAtS?: number | null } {
  const reads = fx.calibration.filter((c) => c.read_at <= tS).sort((a, b) => a.read_at - b.read_at);
  const sc = socCountEntries();
  if (sc) return { ...sc.chargeCalFromSnapshots(reads, fx.header.device), deviceId: fx.header.device };
  const c = reads[reads.length - 1];
  const shunt = [...reads].reverse().find((r) => r.shunt_micro_ohm != null)?.shunt_micro_ohm ?? null;
  return { deviceId: fx.header.device, shuntMicroOhm: shunt, zeroed: c?.zeroed === true, zeroTempC: c?.zero_temp_c ?? null, voltsCalibrated: c?.volts_calibrated === true };
}

/**
 * fleetCharge.ts chargeInputsFor over a view (B3.2), for a reading at `readingS`: the engine stop from the
 * 26 h log (socCharge.engineStopFromLog: the newest 13.2 V row, a crank, the far end of a hole, the log's
 * first row; the newest estimator read's open park), turned into stopS by stopForReading exactly as
 * index.tsx does; and the board count from the newest estimator read (boardCountFromEstimator), with the
 * log's rows marked excluded by the 'charge' purposes and at an invalid temperature where temp_c is null.
 * The board count is INERT on the real fixtures: the cloud estimator rows carry no anchor_byte (load.ts
 * toEstimatorRow; no board has run 0.34.0), so boardCountFromEstimator returns null and no replay hour
 * shows a board figure. Its row-validity rule (temp_c null only, not the app's tempInvalidAtFor with the
 * frozen-run verdict) is therefore unexercised here; a fixture with 0.34.0 reads must mirror the app's.
 */
function chargeInputsAt(view: PhoneView, sc: SocCountEntries, readingS: number | null, shuntMicroOhm: number | null):
  { stopS: number | null; earliestStopS?: number | null; quietSinceS?: number | null; board: ReturnType<SocCountEntries['boardCountFromEstimator']> } {
  const log = sliceRows(view.log, view.tS - CHARGE_LOG_S, view.tS);
  const est = [...view.estimator].sort((a, b) => a.read_at - b.read_at).pop() ?? null;
  const parkStartS = est && est.park_open === 1 && est.park_seconds != null && Number.isFinite(est.park_seconds) ? est.read_at - est.park_seconds : null;
  const atS = log.length ? log[log.length - 1].epoch_s : view.tS;
  const stop = sc.engineStopFromLog(log, atS, { crankEpochs: view.cranks.map((c) => crankTime(c)), parkStartS });
  const mask = purposeMask('charge');
  const board = sc.boardCountFromEstimator({
    row: est, firmware: est?.firmware ?? null,
    rows: view.log.map((r) => ({ epoch_s: r.epoch_s, volts: r.volts, amps: Number.isFinite(r.amps) ? r.amps : null, temp_c: r.temp_c, soc: r.soc,
      tempValid: r.temp_c != null, excluded: (r.dq & mask) !== 0 })),
    shuntMicroOhm,
  });
  // E52: the settling correction's clock (socCharge.earliestStopForReading), as shownCharge.chargeFigureArgs passes it.
  // Absent in baseline mode on a checkout without it, so a base replay is exactly as before.
  const earliest = earliestStopEntry();
  // E52 (round 3): where the quiet run the reading ends begins (socCharge.quietSinceForReading), likewise.
  const quietSince = quietSinceEntry();
  return {
    stopS: readingS != null ? sc.stopForReading(stop, readingS) : null,
    ...(earliest ? { earliestStopS: readingS != null ? earliest(stop, readingS) : null } : {}),
    ...(quietSince ? { quietSinceS: readingS != null ? quietSince(stop, readingS) : null } : {}),
    board,
  };
}

/** E52 (round 3): socCharge.quietSinceForReading, or null in baseline mode on a checkout without it. */
function quietSinceEntry(): ScMod['quietSinceForReading'] | null {
  return need<ScMod['quietSinceForReading']>('src/domain/socCharge', 'quietSinceForReading', 'replay (E52 settling correction)');
}

/**
 * E52's two clocks for the settling correction, or null each in baseline mode on a checkout without them (main before
 * E52): socCharge.earliestStopForReading, and shownCharge.sinceEarliestStopOf for a settled rest.
 */
function earliestStopEntry(): ScMod['earliestStopForReading'] | null {
  return need<ScMod['earliestStopForReading']>('src/domain/socCharge', 'earliestStopForReading', 'replay (E52 settling correction)');
}
type ShMod = typeof import('../../src/domain/shownCharge');
function sinceEarliestStopEntry(): ShMod['sinceEarliestStopOf'] | null {
  return need<ShMod['sinceEarliestStopOf']>('src/domain/shownCharge', 'sinceEarliestStopOf', 'replay (E52 settling correction)');
}

/** lib/tempHealth.ts inTempFault: inside a live annotation of one of TEMP_FAULT_KINDS. */
function inTempFault(anns: readonly DqAnnotation[], device: string, epochS: number): boolean {
  const tv = tempValidityEntries();
  if (!tv || !Number.isFinite(epochS)) return false;
  return anns.some((a) => a.device_id === device && a.retracted_at == null && tv.TEMP_FAULT_KINDS.includes(a.kind)
    && a.from_s <= epochS && (a.to_s == null || a.to_s >= epochS));
}

/* ------------------------------------------------- markFrozenTemps, over a view */

/** lib/tempHealth.ts: a raw row this close to the reading means the raw log covers it. */
const RAW_COVERS_S = 15 * 60;
/** lib/tempHealth.ts: slack at the window's far edge. */
const EDGE_S = 20 * 60;

/**
 * lib/tempHealth.ts judge(), over a view instead of the database: frozen as soon as found (cached), clear
 * only once the raw log on the phone covers the reading's whole window (cached), otherwise undecided.
 * `verdicts` is the session cache, carried across replay points as the app carries it across refreshes.
 */
function judgeFrozen(view: PhoneView, probes: { key: string; epochS: number; tempC: number }[], verdicts: Map<string, boolean>): Map<string, boolean | undefined> {
  const out = new Map<string, boolean | undefined>();
  const open = probes.filter((p) => {
    const v = verdicts.get(p.key);
    if (v !== undefined) out.set(p.key, v);
    return v === undefined;
  });
  if (!open.length) return out;
  const from = Math.min(...open.map((p) => p.epochS)) - FROZEN_LOOK_S;
  const to = Math.max(...open.map((p) => p.epochS)) + FROZEN_LOOK_S;
  const rows: TempRow[] = tempRowsOf(sliceRows(view.log, from, to));
  // judge()'s parked rule too (B1.6 review round 2): frozenRuns once over the whole read, each raw-covered
  // probe then tested as ocvTempValid tests it. The hourly fallback keeps the engine rule only, as the app does.
  // Without B1.6 (baseline mode on main) the engine rule alone, as main's judge().
  const tv = tempValidityEntries();
  const runs = tv ? tv.frozenRuns(rows) : null;
  // The app's listRollups covers hours the raw log no longer holds; built here from what the phone had seen.
  const hours = rollupsOf(view.history).filter((h) => h.hour_s >= from && h.hour_s <= to);
  const rawEnd = rows.length ? rows[rows.length - 1].epoch_s : -Infinity;
  const rollEnd = hours.length ? hours[hours.length - 1].hour_s + 3600 : -Infinity;
  for (const p of open) {
    const slice = sliceRows(rows, p.epochS - FROZEN_LOOK_S, p.epochS + FROZEN_LOOK_S);
    const i = lowerBound(slice, p.epochS);
    const nearest = Math.min(
      i < slice.length ? Math.abs(slice[i].epoch_s - p.epochS) : Infinity,
      i > 0 ? Math.abs(slice[i - 1].epoch_s - p.epochS) : Infinity,
    );
    const raw = nearest <= RAW_COVERS_S;
    const run = raw
      ? frozenRunAround(slice, p.epochS, p.tempC) ?? (!tv || tv.ocvTempValid({ tempC: p.tempC, atS: p.epochS, runs }).valid ? null : true)
      : frozenHoursAround(hours, p.epochS, p.tempC);
    if (run) { verdicts.set(p.key, true); out.set(p.key, true); continue; }
    const hourOf = Math.floor(p.epochS / 3600) * 3600;
    const covered = raw
      ? slice[0].epoch_s <= p.epochS - FROZEN_LOOK_S + EDGE_S && rawEnd >= p.epochS + FROZEN_LOOK_S - EDGE_S
      : hours.some((h) => h.hour_s === hourOf) && rollEnd >= p.epochS + FROZEN_LOOK_S;
    if (covered) verdicts.set(p.key, false);
    out.set(p.key, covered ? false : undefined);
  }
  return out;
}

/** lib/tempHealth.ts markFrozenTemps: a crank inside a TEMP_FAULT_KINDS annotation is frozen without a probe (B1.6). */
function markFrozen(view: PhoneView, device: string, cranks: CrankEvent[], verdicts: Map<string, boolean>, anns: readonly DqAnnotation[]): CrankEvent[] {
  const key = (c: CrankEvent) => `${device}:c:${c.seq}:${c.epochS}`;
  const annotated = (c: CrankEvent) => c.epochS != null && inTempFault(anns, device, c.epochS);
  const probes = cranks
    .filter((c) => c.epochS != null && Number.isFinite(c.epochS) && c.tempC != null && Number.isFinite(c.tempC) && !annotated(c))
    .map((c) => ({ key: key(c), epochS: c.epochS!, tempC: c.tempC! }));
  const v = judgeFrozen(view, probes, verdicts);
  return cranks.map((c) => (annotated(c) || v.get(key(c)) ? { ...c, tempFrozen: true } : c));
}

/** lib/tempHealth.ts markFrozenAnchors over a view (the anchors' B1.6 verdict, which SOH-5's gate reads). */
function markFrozenAnchorsView(view: PhoneView, device: string, anchors: RestedAnchor[], verdicts: Map<string, boolean>, anns: readonly DqAnnotation[]): RestedAnchor[] {
  const key = (x: RestedAnchor) => `${device}:a:${x.epochS}:${x.tempC}`;
  const annotated = (x: RestedAnchor) => inTempFault(anns, device, x.epochS);
  const probes = anchors
    .filter((x) => x.tempC != null && Number.isFinite(x.tempC) && Number.isFinite(x.epochS) && !annotated(x))
    .map((x) => ({ key: key(x), epochS: x.epochS, tempC: x.tempC! }));
  const v = judgeFrozen(view, probes, verdicts);
  return anchors.map((x) => (annotated(x) || v.get(key(x)) ? { ...x, tempFrozen: true } : x));
}

/* ------------------------------------------------- preCrankLogAnchors, over a view */

/** lib/crankAnchors.ts preCrankLogAnchors, with its two session caches passed in. */
function preCrankAnchors(
  view: PhoneView, device: string, cranks: CrankEvent[], chem: Chemistry, have: RestedAnchor[],
  cache: Map<string, RestedAnchor>, gone: Set<string>, max = R3_CRANKS,
): RestedAnchor[] {
  const out: RestedAnchor[] = [];
  const logFloorS = view.tS - (14 * 86400 + 26 * 3600);
  for (const c of cranks.slice(0, max)) {
    if (c.epochS == null || !Number.isFinite(c.epochS)) continue;
    const key = `${device}:${c.seq}:${c.epochS}`;
    const hit = cache.get(key);
    if (hit) { out.push(hit); continue; }
    if (gone.has(key)) continue;
    const he = headlineEntries();
    const anchor = he ? he.restedAnchorBefore(have, c.epochS) : restedVoltsBefore(have, c.epochS);
    // E34: a loaded start with no anchor reads the rest it ended as well (crankAnchors.ts).
    const why = measurementRefusal(c, chem, anchor)?.reason;
    if (why !== 'below-soc-gate' && why !== 'loaded-no-anchor') continue;
    const log = sliceRows(view.log, c.epochS - 26 * 3600, c.epochS - 1);
    const r = preCrankRestReading(buildRests({ log, board: [], stored: [], reads: [] }), c.epochS);
    if (r) {
      // B3.3 (crankAnchors.ts): the anchor carries its rest clock and temperature verdict.
      const a: RestedAnchor = he
        ? { epochS: r.atS, volts: r.volts, tempValid: r.tempC != null, ...(r.tempC != null ? { tempC: r.tempC } : {}), ...(r.restedS != null ? { restedS: r.restedS, clockS: r.restedS } : {}) }
        : { epochS: r.atS, volts: r.volts, ...(r.tempC != null ? { tempC: r.tempC } : {}), ...(r.restedS != null ? { restedS: r.restedS } : {}) };
      cache.set(key, a);
      out.push(a);
    } else if (c.epochS < logFloorS) {
      gone.add(key);
    }
  }
  return out;
}

export interface SohReplayPoint {
  /** The crank whose arrival triggered this refresh. */
  seq: number;
  tS: number;
  soh: SohResult;
  provisional: ProvisionalSoh | null;
  /** Rested anchors the SoC gate could use (stored + R3 log). */
  anchors: number;
  /** Headline-window cranks the frozen check marked. */
  frozenMarked: number;
  /** B3.3 mirror only: every battery crank as fleetHealth marked it at this point (newest first), and the anchors. */
  marked?: GradedCrank[];
  crankAnchors?: RestedAnchor[];
}

export interface SohReplayOpts {
  /** batteries.baseline_resistance (null on every battery in the 2026-10-20 pull). */
  baselineResistance?: number | null;
  /** DB.attributionStart: the newest removal of another battery from this vehicle (none in the pull). */
  batteryStartS?: number | null;
  /** Only replay up to this crank seq (inclusive). */
  untilSeq?: number;
  /**
   * false: skip markFrozenTemps altogether (default true). The data review's 6.1 replay ran on the app as it
   * was before the frozen-sensor refusal existed; B2.2 reproduces it with this off. Never a product path.
   */
  frozenCheck?: boolean;
}

/**
 * The health headline as fleetHealth.ts would have computed it right after each crank arrived, oldest
 * crank first. Mirrors vehicleHealth line for line (see the header for what is re-stated).
 */
export function replaySohAtEachCrank(fx: Fixture, opts: SohReplayOpts = {}): SohReplayPoint[] {
  const device = fx.header.device;
  const battery = fx.header.battery;
  const chem = battery.chemistry;
  const verdicts = new Map<string, boolean>();
  const anchorCache = new Map<string, RestedAnchor>();
  const anchorGone = new Set<string>();
  const mine = (c: FixtureCrank) => c.batteryId == null || c.batteryId === battery.id;
  const order = fx.cranks
    .filter((c) => crankTime(c) != null && mine(c))
    .sort((a, b) => (crankTime(a)! - crankTime(b)!) || (a.seq - b.seq));
  const out: SohReplayPoint[] = [];
  const he = headlineEntries();
  const restVerdicts = new Map<string, string>();
  for (const k of order) {
    if (opts.untilSeq != null && k.seq > opts.untilSeq) break;
    const tS = crankTime(k)!;
    if (he) {
      out.push(sohPointB33(fx, tS, k.seq, he, opts, verdicts, anchorCache, anchorGone, restVerdicts));
      continue;
    }
    const view = replayAt(fx, tS);
    const listed = view.cranks.filter(mine).map(asAppCrank);
    const headWindow = listed.slice(0, HEADLINE_CRANK_WINDOW);
    const cranks = opts.frozenCheck === false ? headWindow : markFrozen(view, device, headWindow, verdicts, viewAnnotations(fx, tS));
    const ocv = view.stored.slice(0, FLEET_OCV_ROWS);
    const restedOcv = qualifiedRestedAnchors(ocv, opts.batteryStartS ?? null);
    const crankAnchors = [...restedOcv, ...preCrankAnchors(view, device, listed.slice(0, R3_CRANKS), chem, restedOcv, anchorCache, anchorGone)];
    const sohInput = {
      cranks,
      ratedCca: battery.rated_cca ?? 600,
      chemistry: chem,
      baselineResistance: opts.baselineResistance ?? null,
      installedAt: battery.installed_at,
      restedOcv: crankAnchors,
      now: tS,
    };
    const soh = computeSoh(sohInput);
    out.push({
      seq: k.seq, tS, soh, provisional: provisionalSoh(sohInput, soh),
      anchors: crankAnchors.length, frozenMarked: cranks.filter((c) => c.tempFrozen).length,
    });
  }
  return out;
}

/**
 * One refresh of the B3.3 fleetHealth, over the view at tS (see the header). Mirrors vehicleHealth line for
 * line: anchors (stored + R3 log, marked), the battery's cranks marked (frozen, then context), the 45-day
 * headline window, computeSoh and provisionalSoh with rated_cca as it is.
 */
function sohPointB33(
  fx: Fixture, tS: number, seq: number, he: HeadlineEntries, opts: SohReplayOpts,
  verdicts: Map<string, boolean>, anchorCache: Map<string, RestedAnchor>, anchorGone: Set<string>, restVerdicts: Map<string, string>,
): SohReplayPoint {
  const device = fx.header.device;
  const battery = fx.header.battery;
  const chem = battery.chemistry;
  const view = replayAt(fx, tS);
  const anns = viewAnnotations(fx, tS);
  const ocv = view.stored.slice(0, FLEET_OCV_ROWS);
  const restedOcv = qualifiedRestedAnchors(ocv, opts.batteryStartS ?? null);
  // DB.listCranksForBattery(device, battery, 100000): strictly this battery's; the R3 pass reads all of them.
  // E34: each carries its gap to the board's previous crank (crankAnchors.ts reads every crank of the board for it;
  // markCrankContext attaches it from deviceCranks), so a loaded start is one here as in the app.
  const deviceCranks = view.cranks.map((c) => ({ seq: c.seq, epochS: crankTime(c) }));
  const gaps = startGapsEntry();
  const listedAll = view.cranks.filter((c) => c.batteryId === battery.id).map(asAppCrank);
  const all = gaps ? gaps(listedAll, deviceCranks) : listedAll;
  const crankAnchors = markFrozenAnchorsView(view, device,
    [...restedOcv, ...preCrankAnchors(view, device, all, chem, restedOcv, anchorCache, anchorGone, Infinity)], verdicts, anns);
  const frozen = opts.frozenCheck === false ? all : markFrozen(view, device, all, verdicts, anns);
  const timeline = he.firmwareTimeline(device);
  const hours = restHoursOf(view.history);
  const timeFaults = he.timeFaultsOf(anns, device);
  const marked: GradedCrank[] = frozen.map((c) => {
    const pt = he.preCrankTemp(view.log, c.epochS!);
    const key = `${device}:${c.seq}:${c.epochS}`;
    let rc = restVerdicts.get(key) as GradedCrank['restClass'] | undefined;
    if (!rc) {
      rc = he.restedStart(c, view.log, { cranks: deviceCranks, hours, timeFaults });
      if (rc !== 'unknown') restVerdicts.set(key, rc);
    }
    return {
      ...c, dqKinds: he.dqKindsAt(anns, device, c.epochS), captureRev: he.captureRevFor(c, timeline).rev,
      preTempMedianC: pt.medianC, preTempRows: pt.n, restClass: rc,
    };
  });
  const cranks = he.headlineWindow(marked, tS);
  // fleetHealth: legacyCranks = the newest HEADLINE_CRANK_WINDOW marked records in listCranksForBattery's
  // order (epoch_s DESC, seq DESC), of any age (D51, B3.3 review round 3).
  const legacyCranks = marked.slice().sort((a, b) => ((b.epochS ?? -Infinity) - (a.epochS ?? -Infinity)) || (b.seq - a.seq))
    .slice(0, HEADLINE_CRANK_WINDOW);
  const sohInput = {
    cranks,
    legacyCranks,
    ratedCca: battery.rated_cca,
    chemistry: chem,
    baselineResistance: opts.baselineResistance ?? null,
    installedAt: battery.installed_at,
    restedOcv: crankAnchors,
    now: tS,
    ratedAh: battery.rated_ah,
    deviceId: device,
  };
  const soh = computeSoh(sohInput);
  return {
    seq, tS, soh, provisional: provisionalSoh(sohInput, soh),
    anchors: crankAnchors.length, frozenMarked: cranks.filter((c) => c.tempFrozen).length, marked, crankAnchors,
  };
}

/* ------------------------------------------------- the charge figure, hourly */

export interface ChargeHour {
  t: number;
  /** chargeFigure's result; q (B3.2's qualifier) is absent on a checkout without it (main, baseline mode). */
  figure: ChargeFigure & { q?: Qualified };
  /** The integrator or seed behind a 'measured' figure; null when there was none. */
  state: (Pick<SocState, 'soc' | 'confidence' | 'anchored' | 'secondsSinceAnchor'> & {
    count?: SocState['count'];
    /** B4.4's alert replay: the legacy rule's rest gate and the count's current-frame temperature verdict. */
    restedSeconds?: number; driftAh?: number; tempValid?: boolean; tempInvalidSinceS?: number | null;
  }) | null;
  /** B4.4's alert replay: the calibration in force at this hour (calAt), as chargeFigure was given it. */
  cal?: ReturnType<typeof calAt>;
  /** The board's published count (samples.soc) on the newest row at or before t, 0-100, or null. */
  boardSocPct: number | null;
  /** B4.4: fleetCharge's legacySeed at this hour (both modes: fleetCharge computes it either way); null before B4.4. */
  legacySeed?: SocState | null;
}

export interface ChargeReplayOpts {
  fromS?: number; toS?: number; stepS?: number;
  /**
   * 'disconnected' only: the state the phone holds at H, in place of fleetCharge's own seed from the
   * newest direct pick (B4.4's connect-fallback replay, test-support/socSeedReplay.ts: store.ts connectInner
   * seeding from stored rows when there is no persisted state and no RawState read). Additive: absent, the
   * replay is exactly as before.
   */
  disconnectedState?: (H: number, view: PhoneView) => SocState | null;
}

/**
 * fleetCharge.ts vehicleCharge's two picks over the view (plan B1.6): buildRests over 26 h of log with the
 * annotations' tempInvalidAt, each pick re-judged by tempValidAt (confirmBest). An invalid pick travels on
 * with tempValid false, so neither the seed nor the last rest converts it.
 */
function chargePicks(view: PhoneView, anns: readonly DqAnnotation[], device: string):
  { picked: Best | null; settled: Best | null; seed: Best | null; settledSinceEarliestStopS?: number | null } {
  const log = sliceRows(view.log, view.tS - CHARGE_LOG_S, view.tS);
  const tv = tempValidityEntries();
  // Without B1.6 (baseline mode on main) the picks are unjudged, as main's vehicleCharge left them.
  const runs = tv && log.length ? tv.frozenRuns(tempRowsOf(log)) : [];
  const tempInvalidAt = tv
    ? (epochS: number, tempC: number | null) => !tv.ocvTempValid({ tempC, atS: epochS, runs, annotations: anns, deviceId: device }).valid
    : undefined;
  const confirm = (b: Best | null): Best | null =>
    !tv || !b || !b.tempValid || replayTempValidAt(view, anns, device, b.atS, b.tempC) ? b : { ...b, tempValid: false };
  try {
    const rests = buildRests({ log, board: view.board, stored: view.stored, reads: view.reads, ...(tempInvalidAt ? { tempInvalidAt } : {}) });
    // B4.4 (fleetCharge's legacySeed): the newest reading after 4 h or more of rest; absent before B4.4.
    const seedBest = entry<(r: typeof rests) => Best | null>('src/domain/alertInputs', 'legacySeedBest');
    const settledPick = latestSettledBest(rests);
    // E52 (shownCharge.shownLastRest): the settled rest's correction clock, when its rest saw the engine stop.
    const since = sinceEarliestStopEntry();
    const sinceS = since && settledPick?.best ? since(settledPick.rest, settledPick.best) : null;
    return {
      picked: confirm(latestBest(rests)?.best ?? null), settled: confirm(settledPick?.best ?? null),
      seed: seedBest ? confirm(seedBest(rests)) : null,
      ...(sinceS != null ? { settledSinceEarliestStopS: sinceS } : {}),
    };
  } catch { return { picked: null, settled: null, seed: null }; }
}

/**
 * The home screen's "last rest" (fleetCharge.ts): the newest settled rest pick, else restedOcvForDisplay;
 * a temperature that is not a measurement travels as null (B1.6), which chargeFigure refuses to convert.
 */
function lastRestAt(view: PhoneView, settled: Best | null, anns: readonly DqAnnotation[], device: string, settledSinceEarliestStopS?: number | null):
  { volts: number; tempC: number | null; ageS: number; restedS?: number | null; drivenSince?: boolean; sinceEarliestStopS?: number } | null {
  // fleetCharge (B3.2): the rest it was read after, and whether an engine row is newer.
  const log = sliceRows(view.log, view.tS - CHARGE_LOG_S, view.tS);
  const driven = (atS: number) => log.some((r) => r.epoch_s > atS && r.volts >= CHARGING_VOLTS);
  // `=== false`, not falsy: main's Best has no tempValid, and there its temperature converts (baseline mode).
  if (settled) {
    return {
      volts: settled.volts, tempC: settled.tempValid === false ? null : settled.tempC, ageS: view.tS - settled.atS, restedS: settled.restedS ?? null, drivenSince: driven(settled.atS),
      ...(settledSinceEarliestStopS != null && Number.isFinite(settledSinceEarliestStopS) ? { sinceEarliestStopS: settledSinceEarliestStopS } : {}),
    };
  }
  const rested = restedOcvForDisplay(view.stored, view.tS);
  if (!rested || !tempValidityEntries()) return rested;
  const ok = replayTempValidAt(view, anns, device, view.tS - rested.ageS, rested.tempC);
  const atS = view.tS - rested.ageS;
  const restedS = view.stored.find((r) => r.epoch_s === atS)?.rested_s ?? null;
  return { ...rested, tempC: ok ? rested.tempC : null, restedS, drivenSince: driven(atS) };
}

/**
 * The charge figure a phone would have shown at each hour (plan B1.2, SOC-1).
 * - 'connected': the phone ran stepSoc on every logged row, as if it had been connected throughout
 *   (store.ts connectInner's call: engine and charging taken as V >= 13.2 V, the board's own threshold;
 *   temperature as logged, a null read as non-finite exactly as telemetry would carry it; capacity
 *   rated_ah, else CCA/10, else 60). Integration is not carried across a log hole (> LOG_GAP_S): the
 *   board logged nothing, so no current is assumed.
 * - 'disconnected': the phone never ran live. Each hour it does what fleetCharge.ts does with no
 *   persisted state: seed from the newest rest's 'direct' pick (seedSocFromOcv), else show the lower tiers.
 * Both: chargeFigure with the newest row as the reading and the home screen's last-rest pick.
 * Temperature validity (plan B1.6), as the store and fleetCharge apply it: the live gate is judged at each
 * hour from the view (replayTempGate, as refreshTempGate does after each sync) and governs the rows up to
 * the next hour; rows before the first hour step with holdCorrection (gateUnjudged: no sync yet). A row's
 * temperature is a measurement only when finite and the gate is open. The figure's reading carries the
 * gate (index.tsx: summary.tempValid), the seed and the last rest carry their picks' verdicts, and the
 * state gets withTempValidity's overlay (the gate, or the live state's own verdict).
 */
export function replayChargeHourly(fx: Fixture, mode: 'connected' | 'disconnected', opts: ChargeReplayOpts = {}): ChargeHour[] {
  const rows = harnessRows(fx);
  if (!rows.length) return [];
  const chem = fx.header.battery.chemistry;
  const b = fx.header.battery;
  const capacityAh = b.rated_ah ?? (b.rated_cca ? b.rated_cca / 10 : 60);
  // B3.2: the count the screens show divides by capacityFor (no 60 Ah); absent on main (baseline mode).
  const sc = socCountEntries();
  const counterCapacityAh = sc ? (sc.capacityFor(b)?.ah ?? null) : undefined;
  const step = opts.stepS ?? 3600;
  const from = Math.ceil((opts.fromS ?? rows[0].epoch_s) / step) * step;
  const to = opts.toS ?? rows[rows.length - 1].epoch_s;
  const out: ChargeHour[] = [];
  let live: SocState = initialSocState();
  let i = 0;
  let prev: HarnessRow | null = null;
  const device = fx.header.device;
  // null until the first hour's "sync" has judged the log (store.ts gateUnjudged).
  let gate: ReplayTempGate | null = null;
  // store.ts's charge gate and the Config read in force, both judged at each hour (B3.2).
  let chargeExcluded = false;
  let cal = calAt(fx, from);
  // B1.6's step fields and the reading's tempValid only where the app has them (baseline mode on main: none).
  const tv = tempValidityEntries();
  const seedState = entry<(b: Best | null, c: Chemistry, n: number) => SocState | null>('src/domain/alertInputs', 'legacySeedState');
  for (let H = from; H <= to; H += step) {
    // Advance the live integrator through every row at or before H.
    while (i < rows.length && rows[i].epoch_s <= H) {
      const r = rows[i++];
      if (mode === 'connected' && Number.isFinite(r.amps)) {
        const dt = prev ? r.epoch_s - prev.epoch_s : 0;
        const engine = r.volts >= CHARGING_VOLTS;
        const tempOk = r.temp_c != null && Number.isFinite(r.temp_c) && (gate?.valid ?? true);
        const base = {
          volts: r.volts, amps: r.amps, tempC: r.temp_c ?? NaN,
          dtSeconds: dt > 0 && dt <= LOG_GAP_S ? dt : 0,
          chemistry: chem, capacityAh, engineRunning: engine, charging: engine,
        };
        const b32 = sc
          ? { counterCapacityAh, chargeExcluded, shuntMicroOhm: cal.shuntMicroOhm ?? null, voltsCalibrated: cal.voltsCalibrated === true }
          : {};
        live = stepSoc(live, tv
          ? { ...base, ...b32, tempValid: tempOk, invalidSinceS: gate && !gate.valid ? gate.sinceS : null, holdCorrection: gate == null, nowS: r.epoch_s }
          // Main 5fb267f's SocStepInput has no tempValid; the cast is for this branch's types only.
          : base as SocStepInput);
        // store.ts (B3.2 review): time between frames past the 60 s step cap is unobserved - it resets the
        // phone-observed quiet clock and is carried as a gap in the count's band. A logged row stands in
        // for the ~1 Hz frames around it, and the log's own cadence reaches 61 s (733a: 310 row gaps of
        // 60-70 s, all ordinary rows), so only a row gap over REPLAY_OUTAGE_S (more than one missing row at
        // that cadence) is taken as a frame outage: its excess over the 60 s cap is unobserved; over
        // LOG_GAP_S (stepped with 0) the whole gap is. The legacy fields are untouched (baseline mode: none of this).
        if (sc && dt > REPLAY_OUTAGE_S) live = sc.noteUnobservedTime(live, dt > LOG_GAP_S ? dt : dt - 60);
      }
      prev = r;
    }
    const view = replayAt(fx, H);
    const anns = viewAnnotations(fx, H);
    gate = replayTempGate(view, anns);
    chargeExcluded = replayChargeGate(view, anns);
    cal = calAt(fx, H);
    const newest = view.log.length ? view.log[view.log.length - 1] : null;
    const { picked, settled, seed, settledSinceEarliestStopS } = chargePicks(view, anns, device);
    let state: SocState | null = null;
    if (mode === 'connected') {
      state = live;
    } else if (opts.disconnectedState) {
      try { state = opts.disconnectedState(H, view); } catch { state = null; }
    } else {
      try {
        // fleetCharge (B3.2): the count seeds only when the log since the reading shows the battery unused (C5).
        const gapActive = (atS: number) => {
          if (!sc) return undefined;
          const g = sc.gapShowsActivity(view.log, view.cranks.map((c) => crankTime(c)), atS, H);
          return g.active || !g.covered;
        };
        state = picked && picked.kind === 'direct' && picked.restedS != null
          ? seedSocFromOcv({ epoch_s: picked.atS, volts: picked.volts, temp_c: picked.tempValid === false ? null : picked.tempC, rested_s: picked.restedS }, chem, H,
            sc ? { gapActive: gapActive(picked.atS) } : {})
          : null;
      } catch { state = null; }
    }
    // store.ts withTempValidity: the gate, or the live state's own verdict, laid over the state.
    const liveInvalid = mode === 'connected' && live.tempValid === false;
    const capSince = [liveInvalid ? live.tempInvalidSinceS : null, gate.valid ? null : gate.sinceS, state?.tempValid === false ? state.tempInvalidSinceS : null]
      .filter((x): x is number => x != null && Number.isFinite(x));
    if (state && (liveInvalid || !gate.valid)) {
      state = { ...state, tempValid: false, tempInvalidSinceS: capSince.length ? Math.min(...capSince) : null };
    }
    const reading = newest && H - newest.epoch_s <= 30 * 86400
      ? { epochS: newest.epoch_s, volts: newest.volts, amps: Number.isFinite(newest.amps) ? newest.amps : null, tempC: newest.temp_c, ...(tv ? { tempValid: gate.valid } : {}) }
      : null;
    // B3.2's inputs (main's chargeFigure ignores them), exactly as index.tsx passes summary.chargeInputs:
    // the battery, the calibration in force, the engine stop for this reading, and the board's count.
    const ci = sc ? chargeInputsAt(view, sc, reading ? reading.epochS : null, cal.shuntMicroOhm ?? null) : null;
    const figure = chargeFigure({
      socState: state,
      reading,
      lastRest: lastRestAt(view, settled, anns, device, settledSinceEarliestStopS),
      chemistry: chem,
      nowS: H,
      ...(sc && ci ? { battery: b, cal, stopS: ci.stopS, board: ci.board } : {}),
      ...(ci && ci.earliestStopS !== undefined ? { earliestStopS: ci.earliestStopS } : {}),
      ...(ci && ci.quietSinceS !== undefined ? { quietSinceS: ci.quietSinceS } : {}),
    });
    out.push({
      t: H, figure,
      state: state ? {
        soc: state.soc, confidence: state.confidence, anchored: state.anchored, secondsSinceAnchor: state.secondsSinceAnchor,
        restedSeconds: state.restedSeconds, driftAh: state.driftAh,
        ...(state.tempValid !== undefined ? { tempValid: state.tempValid, tempInvalidSinceS: state.tempInvalidSinceS ?? null } : {}),
        ...(state.count ? { count: state.count } : {}),
      } : null,
      cal,
      boardSocPct: newest && newest.soc != null ? newest.soc * 100 : null,
      legacySeed: seed && seedState ? seedState(seed, chem, H) : null,
    });
  }
  return out;
}

/* ------------------------------------------------- the counter (SOC-1) */

/** One interval of constant current: [t0, t1), mean amps (+ into the battery), the temperature or null. */
export interface CounterStep { t0: number; t1: number; amps: number; tempC: number | null }

export interface CounterStepOpts {
  /** Rows carrying any of these dq bits contribute no current (default: plan 4.2's 'charge' purpose). */
  excludeMask?: number;
  /** Intervals longer than this are a gap, not a step (default 120 s, the study's rule). */
  maxGapS?: number;
  /**
   * Which temperature each step carries (default 'valid'):
   * - 'valid': the measured-only one (temp_c, null where the row's temperature is not a measurement);
   * - 'logged': the value as stored, stuck or not (temp_raw) - what the board's own counter used.
   */
  tempSource?: 'valid' | 'logged';
}

/**
 * Integration steps from the logged 0.1 A rows: each kept row's current holds until the next row, if that
 * is within maxGapS. Temperatures are the measured-only ones by default (null where invalid: the counter
 * policy's capacityFactor then applies the firmware's NaN-as-25 °C rule); tempSource 'logged' gives what
 * the board saw (see replayCounter).
 */
export function counterSteps(fx: Fixture, opts: CounterStepOpts = {}): CounterStep[] {
  const mask = opts.excludeMask ?? purposeMask('charge');
  const maxGap = opts.maxGapS ?? 120;
  const logged = (opts.tempSource ?? 'valid') === 'logged';
  const rows = harnessRows(fx);
  const out: CounterStep[] = [];
  for (let k = 0; k + 1 < rows.length; k++) {
    const a = rows[k];
    const dt = rows[k + 1].epoch_s - a.epoch_s;
    if (!(dt > 0 && dt <= maxGap) || !Number.isFinite(a.amps) || (a.dq & mask) !== 0) continue;
    const tempC = logged ? (a.temp_c != null && Number.isFinite(a.temp_c) ? a.temp_c : null) : a.tempValidC;
    out.push({ t0: a.epoch_s, t1: rows[k + 1].epoch_s, amps: a.amps, tempC });
  }
  return out;
}

/** A span the counter integrated nothing over: excluded rows, a log hole, or rows with no current. */
export interface CounterBlindSpan { t0: number; t1: number }

/**
 * The complement of counterSteps (same options) between the first and last kept row: every span with no
 * step, adjacent spans merged. The count through one is held, not known (replayCounter's second ⚠️), so a
 * scorer skips the counter from a blind span's start until the next accepted anchor.
 */
export function counterBlindSpans(fx: Fixture, opts: CounterStepOpts = {}): CounterBlindSpan[] {
  const rows = harnessRows(fx);
  if (rows.length < 2) return [];
  const steps = counterSteps(fx, opts);
  const out: CounterBlindSpan[] = [];
  let cursor = rows[0].epoch_s;
  const add = (t0: number, t1: number) => {
    if (!(t1 > t0)) return;
    const last = out[out.length - 1];
    if (last && last.t1 >= t0) last.t1 = Math.max(last.t1, t1);
    else out.push({ t0, t1 });
  };
  for (const st of steps) {
    add(cursor, st.t0);
    cursor = Math.max(cursor, st.t1);
  }
  add(cursor, rows[rows.length - 1].epoch_s);
  return out;
}

/** A re-anchor: at t the counter is set to soc (0-100). */
export interface CounterAnchor { t: number; soc: number; kind: string }

export interface CounterPolicy {
  /** The capacity the counter divides by (Ah at 25 °C). */
  capacityAh: number;
  /** Where the counter starts. Before the first anchor at or after start.t nothing else sets it. */
  start: { t: number; soc: number };
  /** Charge gain by temperature and time (default: the firmware seeds by band, NaN as 25 °C). */
  chargeGain?: (tempC: number | null, t: number) => number;
  /** Discharge gain (default: the firmware's 1.0 in every band). */
  dischargeGain?: (tempC: number | null, t: number) => number;
  /** Capacity factor (default: the firmware's capacityFactor, NaN as 25 °C). */
  capacityFactor?: (tempC: number | null) => number;
  /** Amps to subtract from every step before integrating (an offset model); default none. */
  offsetA?: (tempC: number | null, step: CounterStep) => number;
  /** Which anchors re-anchor the counter (default: all). */
  accept?: (a: CounterAnchor, state: { soc: number; lastAnchor: CounterAnchor | null }) => boolean;
  /** Step changes in the count that are not anchors (e.g. the board's +11.9-point rail event), in points. */
  events?: { t: number; deltaPts: number }[];
  /** Clamp to 0-100 after every step, as the firmware does (default true). */
  clamp?: boolean;
}

export interface CounterPoint { t: number; soc: number; lastAnchor: CounterAnchor | null }

export interface CounterReplay {
  points: CounterPoint[];
  /** The count at t (the last point at or before t), or null before the start. */
  at(t: number): number | null;
  /** The anchors the policy accepted. */
  accepted: CounterAnchor[];
}

const T25 = (t: number | null) => (t != null && Number.isFinite(t) ? t : 25);

/**
 * The coulomb counter, replayed over integration steps with a re-anchoring policy (SOC-1). The default
 * policy is the firmware's as built (Soc.h closeWindow: ΔSoC = (As_chg·g_chg[band] + As_dsg·g_dsg[band]) /
 * (3600 · Ah · capacityFactor(T)) · 100, clamped, a NaN temperature as 25 °C); every part can be replaced
 * to evaluate a variant. Anchors and events are applied at their own times: one that falls strictly inside
 * a step splits it (integrate up to it, apply it, integrate the rest), so `points` is always in time order
 * and at(anchor.t) is the anchored value.
 *
 * ⚠️ "AS BUILT" MEANS THE FORMULA AND CONSTANTS, NOT THE TEMPERATURE THE BOARD SAW. The temperature is
 * whatever the steps carry: counterSteps gives the measured-only one by default (null as 25 °C), so the
 * default is a "firmware with a correct thermometer" policy. During 733a's freeze the board itself used
 * its stuck 19.63 °C (capacityFactor 0.957, not 1.000) and band 3 on the 41.25 °C spike; pass
 * counterSteps(fx, { tempSource: 'logged' }) to replay the board as it actually ran.
 *
 * ⚠️ A WINDOW WITH NO STEPS HOLDS THE COUNT, IT DOES NOT KNOW IT. Excluded rows and log holes contribute no
 * current (counterBlindSpans lists them), so a value after one is not a measurement until the next accepted
 * anchor. Do not score the counter there.
 */
export function replayCounter(steps: readonly CounterStep[], anchors: readonly CounterAnchor[], policy: CounterPolicy): CounterReplay {
  const chg = policy.chargeGain ?? ((T: number | null) => FIRMWARE_CHG_GAINS[firmwareTempBand(T25(T))]);
  const dsg = policy.dischargeGain ?? ((T: number | null) => FIRMWARE_DSG_GAINS[firmwareTempBand(T25(T))]);
  const cf = policy.capacityFactor ?? ((T: number | null) => capacityFactorFirmware(T25(T)));
  const clamp = policy.clamp ?? true;
  const cl = (x: number) => (clamp ? Math.min(100, Math.max(0, x)) : x);
  type Ev = { t: number; anchor?: CounterAnchor; delta?: number };
  const evs: Ev[] = [
    ...anchors.filter((a) => a.t > policy.start.t).map((a) => ({ t: a.t, anchor: a })),
    ...(policy.events ?? []).filter((e) => e.t > policy.start.t).map((e) => ({ t: e.t, delta: e.deltaPts })),
  ].sort((a, b) => a.t - b.t);
  let soc = policy.start.soc;
  let lastAnchor: CounterAnchor | null = null;
  const points: CounterPoint[] = [{ t: policy.start.t, soc, lastAnchor }];
  const accepted: CounterAnchor[] = [];
  let e = 0;
  const applyUntil = (t: number) => {
    while (e < evs.length && evs[e].t <= t) {
      const ev = evs[e++];
      if (ev.anchor) {
        if (!policy.accept || policy.accept(ev.anchor, { soc, lastAnchor })) {
          soc = cl(ev.anchor.soc);
          lastAnchor = ev.anchor;
          accepted.push(ev.anchor);
          points.push({ t: ev.t, soc, lastAnchor });
        }
      } else if (ev.delta != null) {
        soc = cl(soc + ev.delta);
        points.push({ t: ev.t, soc, lastAnchor });
      }
    }
  };
  for (const s of steps) {
    if (s.t1 <= policy.start.t) continue;
    applyUntil(s.t0);
    const I = s.amps - (policy.offsetA ? policy.offsetA(s.tempC, s) : 0);
    const full = 3600 * policy.capacityAh * cf(s.tempC);
    let a = Math.max(s.t0, policy.start.t);
    // Integrate [a, to) at this step's current; the gain is asked at the segment's own start.
    const integrate = (to: number) => {
      const dt = to - a;
      const g = I >= 0 ? chg(s.tempC, a) : dsg(s.tempC, a);
      if (full > 0 && dt > 0) soc = cl(soc + ((g * I * dt) / full) * 100);
      a = to;
    };
    // An anchor or event strictly inside the step splits it: integrate up to it, apply it (its point is
    // pushed at its own time, so points stay in time order), then integrate the rest from the new value.
    while (e < evs.length && evs[e].t < s.t1) {
      const tEv = evs[e].t;
      integrate(tEv);
      applyUntil(tEv);
    }
    integrate(s.t1);
    points.push({ t: s.t1, soc, lastAnchor });
  }
  applyUntil(Infinity);
  const at = (t: number): number | null => {
    if (t < points[0].t) return null;
    let lo = 0;
    let hi = points.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (points[m].t <= t) lo = m; else hi = m - 1; }
    return points[lo].soc;
  };
  return { points, at, accepted };
}

/** A step in the board's published count that is an anchor (dataset README soc_jumps). */
export interface BoardJump extends CounterAnchor { from: number; railOrBurst: boolean }

/** Minimum step, in points, that counts as an anchor (the dataset's 0.4). */
export const BOARD_JUMP_MIN_PTS = 0.4;

/**
 * The board's anchors as visible in samples.soc: steps of 0.4 points or more between kept rows no more
 * than 120 s apart. A step on a RAIL or BOOT_BURST row is marked railOrBurst (the 10-18 +11.9 points is
 * not an anchor; it is the rail fault in the counter).
 */
export function boardJumps(fx: Fixture): BoardJump[] {
  const rows = harnessRows(fx);
  const out: BoardJump[] = [];
  const RB = DQ_BITS.RAIL | DQ_BITS.BOOT_BURST;
  for (let k = 1; k < rows.length; k++) {
    const a = rows[k - 1];
    const b = rows[k];
    if (a.soc == null || b.soc == null || b.epoch_s - a.epoch_s > 120) continue;
    const d = (b.soc - a.soc) * 100;
    if (Math.abs(d) >= BOARD_JUMP_MIN_PTS) {
      out.push({ t: b.epoch_s, soc: b.soc * 100, from: a.soc * 100, kind: 'board-jump', railOrBurst: ((a.dq | b.dq) & RB) !== 0 });
    }
  }
  return out;
}
