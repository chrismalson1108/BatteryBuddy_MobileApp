/**
 * Each drive's end (domain/driveEnd.ts), with the evidence that is not in its log read once per board (E47): a phone
 * hearing the engine stop and stay stopped, or hearing it run (lib/engineEvents.ts), the board's link events (a
 * restart after the last reading), the board's park accumulator reads, and what this phone hears of the engine right
 * now. ⚠️ THE ONE LOADER: the Drive screen and the Drives list both call driveEndsFor, so the two cannot assemble the
 * evidence differently and disagree about a drive's state.
 *
 * The one difference is deliberate and visible: the phone's fixes. They only ever add a reason ("the car kept
 * moving"), never the state, and reading every open drive's route on each list load would read months of fixes, so
 * the list passes none and shows no reason - only the end's line. The Drive screen passes its drive's fixes and shows
 * the reason under Ended.
 */
import * as DB from '../db';
import { driveEnd, sameDriveEnd, type DriveEnd, type DriveEndEvidence, type RowsAfter } from '../domain/driveEnd';
import { liveEngineEnd } from '../state/liveEngine';
import { heardEngineRunningS, heardEngineStopS } from './engineEvents';

/** The park reads a drive's end may look at, at most: lib/tripParkData.ts tripBoardContext reads the same. */
export const PARK_READ_LIMIT = 100_000;

/**
 * Each drive's end, by trip id.
 *
 * @param trips    one board's drives (deriveTrips)
 * @param afterBy  what the board's log holds after each one (domain/driveEnd.ts rowsAfter), by trip id
 * @param opts.checkedAtS  when this phone last checked for the board's data (the store's cloudSyncedAt), null unknown
 * @param opts.parkReads   the board's estimator reads when the caller has them already (from 0, PARK_READ_LIMIT)
 * @param opts.fixesBy     each drive's fixes, by trip id (the Drive screen; the list passes none - see above)
 * @param opts.prev        the previous load's ends: an end that says the same is kept as the same object
 *
 * Each read that fails is left out, which can only leave a drive's end unknown - never make it look ended.
 */
export async function driveEndsFor(
  dev: string, trips: readonly { id: string; startedAt: number; endedAt: number }[], afterBy: Record<string, RowsAfter>,
  opts: {
    nowS: number; checkedAtS?: number | null; parkReads?: DriveEndEvidence['parkReads'];
    fixesBy?: Record<string, DriveEndEvidence['fixes']>; prev?: Record<string, DriveEnd>;
  },
): Promise<Record<string, DriveEnd>> {
  const out: Record<string, DriveEnd> = {};
  if (!trips.length) return out;
  const { nowS } = opts;
  const live = liveEngineEnd(dev);
  const base = { nowS, checkedAtS: opts.checkedAtS ?? null, liveEngineS: live?.lastEngineS ?? null };
  const keep = (id: string, e: DriveEnd) => { out[id] = sameDriveEnd(opts.prev?.[id], e) ? opts.prev![id] : e; };
  const after = (id: string): RowsAfter => afterBy[id] ?? { nextRows: [], logEndS: null };

  // A drive whose log already shows the engine off for good (two engine-off rows, and five minutes of log past it)
  // needs nothing else: no event after it can be inside its join window and past its log.
  const open: (typeof trips)[number][] = [];
  for (const tr of trips) {
    const e = driveEnd(tr, { ...after(tr.id), ...base });
    if (e.state === 'ended' && !e.provisional) keep(tr.id, e); else open.push(tr);
  }
  if (!open.length) return out;

  const fromS = Math.min(...open.map((t) => t.startedAt)) - 60;
  const heardStopsS: number[] = [], enginesHeardS: number[] = [];
  try {
    for (const r of await DB.listEngineEvents(dev, Math.floor((fromS - 60) * 1000), Math.ceil((nowS + 60) * 1000))) {
      const stop = heardEngineStopS(r), ran = heardEngineRunningS(r);
      if (stop != null) heardStopsS.push(stop);
      if (ran != null) enginesHeardS.push(ran);
    }
  } catch { /* none read: no heard stop, and no engine heard */ }
  let links: NonNullable<DriveEndEvidence['links']> = [];
  try { links = await DB.listLinkEvents(dev, Math.floor(fromS), Math.ceil(nowS)); } catch { links = []; }
  let parkReads = opts.parkReads;
  if (!parkReads) {
    try { parkReads = await DB.listEstimatorState(dev, Math.floor(fromS - 60), PARK_READ_LIMIT); } catch { parkReads = []; }
  }
  for (const tr of open) {
    keep(tr.id, driveEnd(tr, {
      ...after(tr.id), ...base, heardStopsS, enginesHeardS, links, parkReads, fixes: opts.fixesBy?.[tr.id],
    }));
  }
  return out;
}
