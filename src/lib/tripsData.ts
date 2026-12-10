/**
 * One board's drives for the Trips tab, computed once per change in what they are computed from.
 *
 * ⚠️ WHY (perf/smooth-screens, Chris 2026-11-10: "If I go to trips, sometimes it'll take a second to load").
 * Every focus of the tab re-read the board's whole log (31k rows on 1c8f5733cfae), re-judged every row's
 * temperature, re-derived every drive and re-banded each one - the same answer each time unless a sync had landed.
 * Now the expensive part is kept per board and reused while its inputs are unchanged (lib/boardInputs.ts, the
 * key the drive screen shares):
 *   - the log, by sampleContentStamp over the same window listSamples(dev, 0) reads ([0, now]): rows are
 *     INSERT OR IGNORE and never edited, and the stamp also sums the values, so any insert, prune or rewrite
 *     inside the window changes it;
 *   - the cranks, annotations and calibration snapshots, which are small, are read every time and compared
 *     whole (their JSON), so an edit to any field of any row is a different key;
 *   - the board's moved-on bound and this phone's zeroed flag (devices.zeroed, which zeroState weighs against the
 *     snapshots).
 *   - E60: each drive's idles (lib/driveMotionData.ts), by the board's fixes, link events, hourly rollups and when
 *     it left its car (driveMotionStamp, over every epoch).
 * Any change recomputes exactly what the tab computed before; nothing is approximated. What depends on the
 * clock (the caveat's current temperature) is NOT cached: the caller works it out on every load from the newest
 * row, which is all currentMeasuredTempC reads.
 */
import * as DB from '../db';
import type { CrankEvent } from '../device/contract';
import type { DqAnnotation } from '../domain/dataQuality';
import { dqKindsAt } from '../domain/sohEstimation';
import { tripBands, type TripBands, type TripCal } from '../domain/tripBands';
import { deriveTrips, type Trip } from '../domain/trips';
import { rowsAfter, type RowsAfter } from '../domain/driveEnd';
import type { DriveMotion } from '../domain/driveMotion';
import { boardInputs, boardInputsKey } from './boardInputs';
import { boardDriveMotion, driveMotionStamp } from './driveMotionData';
import { tempInvalidAtFor } from './tempHealth';
import { offsetCalFrom } from './tripParkData';

export interface BoardTrips {
  /** The drives this vehicle made on the board, newest first (deriveTrips' order), bench sessions left out. */
  trips: Trip[];
  /** Each drive's bands, by trip id. */
  bandBy: Record<string, TripBands>;
  /** listCranks(dev, 500, null), as read. */
  cranks: CrankEvent[];
  annotations: DqAnnotation[];
  annotationsFailed: boolean;
  /** The B1.6 verdict on a logged temperature: a measurement, not stuck, not excluded. */
  tempValidAt: (epochS: number, tempC: number | null) => boolean;
  /** E47: what the log holds after each drive's last charging row (domain/driveEnd.ts rowsAfter), by trip id. */
  afterBy: Record<string, RowsAfter>;
  /** The newest row of the log (the only one currentMeasuredTempC reads), or null when the log is empty. */
  newest: { epoch_s: number; temp_c: number | null } | null;
  /**
   * E60: each drive's proven idles (domain/driveMotion.ts), by trip id; a drive with none is absent. The caller shows
   * them only on a drive whose end is settled.
   */
  motionBy: Record<string, DriveMotion>;
}

/** The first index whose epoch_s is at or after `t` (rows sorted by epoch_s, as DB.listSamples returns them). */
function lowerBound(rows: readonly { epoch_s: number }[], t: number): number {
  let lo = 0, hi = rows.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (rows[m].epoch_s < t) lo = m + 1; else hi = m; }
  return lo;
}

const cache = new Map<string, { key: string; value: BoardTrips }>();
let computed = 0;

/** How many times boardTrips has computed rather than reused (tests pin the reuse). */
export function boardTripsComputeCount(): number { return computed; }
/**
 * Forget every kept result. Only tests call it: nothing else needs to, because a kept result is served only under
 * an identical key, and deleting a board's data (deleteVehicleDeep, removeDemoData, resetAll) changes its log
 * stamp, so what was kept for it is never served again.
 */
export function clearBoardTripsCache(): void { cache.clear(); }

export async function boardTrips(
  dev: string, opts: { madeUntil: number | null; zeroed: number | boolean | null | undefined },
): Promise<BoardTrips> {
  const nowS = Math.floor(Date.now() / 1000);
  const inputs = await boardInputs(dev, nowS);
  const { cranks, snaps, anns, annsFailed } = inputs;
  // E60: and the idles' inputs, stamped before anything is read, as the rest.
  let motionStamp: string | null = null;
  try { motionStamp = await driveMotionStamp(dev); } catch { motionStamp = null; }
  // A stamp that cannot be read keeps nothing (a null key): the board is computed afresh, as it always was.
  let key = motionStamp == null ? null : boardInputsKey(inputs, opts.madeUntil, opts.zeroed ?? null, motionStamp);
  const hit = cache.get(dev);
  if (key != null && hit && hit.key === key) return hit.value;

  computed += 1;
  // From 0 on purpose: rollupAndPrune keeps raw samples for SAMPLE_RETENTION_S, 30 days (longer
  // only while the cloud mirror has not seen them), so this is bounded.
  const log = await DB.listSamples(dev, 0, nowS);
  let cal: TripCal = { deviceId: dev };
  // ⚠️ THE ZERO FROM THE BOARD'S SNAPSHOTS, this phone's devices.zeroed only as zeroState places it (OPEN_WORK E38):
  // as tripBands' deviceZeroed, a NULL on a phone that never connected vetoed the snapshots' zero.
  try { if (snaps) cal = offsetCalFrom(snaps, dev, opts.zeroed).cal; } catch { /* the unknown board's band */ }
  let invalid: ((e: number, t: number | null) => boolean) | null = null;
  try { invalid = await tempInvalidAtFor(dev, log.map((r) => ({ epoch_s: r.epoch_s, temp_c: r.temp_c, volts: r.volts }))); } catch { invalid = null; }
  const tempValidAt = (e: number, t: number | null) => t != null && Number.isFinite(t) && invalid != null && !invalid(e, t);
  // The drives this vehicle made: on a board that moved on, none that began after its last start here.
  // None inside a bench session either: a supply's voltage reads as an alternator.
  const madeUntil = opts.madeUntil;
  const trips = deriveTrips(dev, log, cranks, { shuntMicroOhm: cal.shuntMicroOhm ?? null })
    .filter((tr) => (madeUntil == null || tr.startedAt <= madeUntil + 60) && !dqKindsAt(anns, dev, tr.startedAt).includes('BENCH'));
  // ⚠️ EACH DRIVE UNDER THE CALIBRATION IT WAS MEASURED UNDER (tripBands.tripCalAt, B4.2 review): a zero made
  // after a drive does not narrow its band. Each drive gets its own slice of the log (sorted by epoch_s),
  // not the whole log once per drive.
  const bandBy: Record<string, TripBands> = {};
  const afterBy: Record<string, RowsAfter> = {};
  for (const tr of trips) {
    afterBy[tr.id] = rowsAfter(log, tr.endedAt);
    const lo = lowerBound(log, tr.startedAt);
    const hi = lowerBound(log, tr.endedAt + 1);
    bandBy[tr.id] = tripBands(tr, log.slice(lo, hi), cal, { tempValidAt, annotations: anns });
  }
  let newest: BoardTrips['newest'] = null;
  for (const r of log) if (Number.isFinite(r.epoch_s) && (newest == null || r.epoch_s > newest.epoch_s)) newest = r;
  // E60: a read that failed shows no idle anywhere (the durations as they were), and is not kept.
  let motion: Awaited<ReturnType<typeof boardDriveMotion>>;
  try { motion = await boardDriveMotion(dev, trips, log); } catch { motion = { by: {}, failed: true }; }
  if (motion.failed) key = null;
  const value: BoardTrips = {
    trips, bandBy, afterBy, cranks, annotations: anns, annotationsFailed: annsFailed, tempValidAt,
    newest: newest ? { epoch_s: newest.epoch_s, temp_c: newest.temp_c } : null,
    motionBy: motion.by,
  };
  if (key != null) cache.set(dev, { key, value }); else cache.delete(dev);
  return value;
}
