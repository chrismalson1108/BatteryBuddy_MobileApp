/**
 * What a screen computed from one board's stored data was computed from, stamped cheaply, so the screen can keep
 * its result until one of those inputs changes (perf/smooth-screens; Chris 2026-11-10, "the mobile app feels
 * pretty slow").
 *
 * ⚠️ A KEPT RESULT IS SERVED ONLY WHILE EVERY INPUT IS UNCHANGED (ship-gate review of PR #108). The drive screen
 * first reloaded only when the board's NEWEST sample moved. An annotation, a calibration snapshot, a crank, an
 * estimator read, a backfilled older sample, a fix or a link event that landed without a newer sample left the old
 * verdict on screen: an INTERLEAVED annotation over an open drive kept "The alternator replaced more than the
 * drive used" until the screen was reopened, a guarded number published after its guard fired. So every
 * repository read a keeping screen makes is in its key here, and the key alone decides whether it reloads.
 *
 *  - The board part (boardInputs, boardInputsKey), shared by the Trips tab (lib/tripsData.ts) and the drive
 *    screen. The log is stamped by sampleContentStamp over [0, now], the window listSamples(dev, 0) reads. The
 *    cranks (listCranks(dev, 500)), calibration snapshots and annotations are small, so they are read whole and
 *    compared as JSON: an edit to any field of any row is a different key.
 *  - The drive screen's own part (driveBoardKey, driveWindowKey). The estimator reads feed its park. The hourly
 *    rollups feed the start rows' temperature verdicts (lib/tempHealth.ts judge). The fixes and link events are
 *    stamped in the windows its last load read them over.
 *
 * Nothing here derives a drive or reads the log: the stamps are single aggregate rows computed in SQLite.
 * Unreadable is not unchanged: an input that cannot be read makes a null key, and a null key keeps nothing.
 */
import * as DB from '../db';
import type { CrankEvent } from '../device/contract';
import type { DqAnnotation } from '../domain/dataQuality';

export interface BoardInputs {
  /** listCranks(dev, 500, null), as read. */
  cranks: CrankEvent[];
  /** listDeviceCalibration(dev), or null when it cannot be read. */
  snaps: DB.DeviceCalibrationRow[] | null;
  /** listAnnotations(dev), or [] with annsFailed set when it cannot be read. */
  anns: DqAnnotation[];
  annsFailed: boolean;
  /** sampleContentStamp(dev, 0, nowS), or null when it cannot be read. */
  stamp: string | null;
}

/** The board part's inputs, read once. A screen that recomputes uses these rows rather than reading them again. */
export async function boardInputs(dev: string, nowS: number): Promise<BoardInputs> {
  const cranks = await DB.listCranks(dev, 500, null);
  let snaps: DB.DeviceCalibrationRow[] | null = null;
  try { snaps = await DB.listDeviceCalibration(dev); } catch { snaps = null; }
  let anns: DqAnnotation[] = [];
  let annsFailed = false;
  try { anns = await DB.listAnnotations(dev); } catch { anns = []; annsFailed = true; }
  let stamp: string | null = null;
  try { stamp = await DB.sampleContentStamp(dev, 0, nowS); } catch { stamp = null; }
  return { cranks, snaps, anns, annsFailed, stamp };
}

/** The key over a board's inputs, after the caller's own (`extra`); null when the log's stamp could not be read. */
export function boardInputsKey(i: BoardInputs, ...extra: unknown[]): string | null {
  return i.stamp == null ? null : JSON.stringify([...extra, i.stamp, i.cranks, i.snaps, i.anns, i.annsFailed]);
}

/** The windows the drive screen read its fixes and link events over (app/trip/[id].tsx load), both inclusive. */
export interface DriveWindows {
  fixes: readonly [number, number];
  links: readonly [number, number];
}

/**
 * The drive screen's board part: the board's inputs, its estimator reads and its hourly rollups. The screen takes
 * it BEFORE its load reads anything, so a write that lands during the load changes the next check's key (one more
 * reload) and never leaves the screen behind the data. null when any of it cannot be read.
 */
export async function driveBoardKey(dev: string, nowS: number): Promise<string | null> {
  try {
    const i = await boardInputs(dev, nowS);
    return boardInputsKey(i, await DB.estimatorStateStamp(dev), await DB.rollupStamp(dev));
  } catch {
    return null;
  }
}

/**
 * The drive screen's window part: the fixes and link events in the windows its load read them over, taken before
 * those reads. No windows (the drive was not found, so nothing was read) is a fixed '-'. null when unreadable.
 */
export async function driveWindowKey(dev: string, w: DriveWindows | null): Promise<string | null> {
  if (!w) return '-';
  try {
    // E47: and the route diary's ended rows in the link window - a heard engine stop is the drive's end (driveEnd.ts).
    return `${await DB.locationStamp(dev, w.fixes[0], w.fixes[1])}|${await DB.linkEventStamp(dev, w.links[0], w.links[1])}`
      + `|${await DB.routeEndedStamp(dev, w.links[0] * 1000, w.links[1] * 1000)}`;
  } catch {
    return null;
  }
}

/** The two parts as one key; null when either is. */
export function driveKey(board: string | null, win: string | null): string | null {
  return board == null || win == null ? null : `${board}|${win}`;
}

/** The key a drive screen's last load stamped, taken again now: what it compares on every fleet republish. */
export async function driveInputsKey(
  dev: string, w: DriveWindows | null, nowS: number = Math.floor(Date.now() / 1000),
): Promise<string | null> {
  return driveKey(await driveBoardKey(dev, nowS), await driveWindowKey(dev, w));
}
