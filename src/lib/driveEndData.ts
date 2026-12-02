/**
 * The evidence about a board's drive ends that is not in its log, read once for domain/driveEnd.ts (E47): when a
 * phone heard the board say its engine stopped (the route diary, and this phone's live frames), the board's link
 * events (a restart after the last reading), the board's park accumulator reads, and what this phone hears of the
 * engine right now. The Drive screen and the Drives list both read it here, so the two never
 * disagree about a drive's end.
 */
import * as DB from '../db';
import type { DriveEndEvidence } from '../domain/driveEnd';
import { liveEngineEnd } from '../state/liveEngine';
import { heardEngineStopS } from './tripDiary';

export type BoardEndEvidence = Omit<DriveEndEvidence, 'nextRow' | 'fixes'>;

/**
 * For drives whose last readings fall in [fromS, nowS]. `parkReads` when the caller has read them already (the
 * Drive screen's TripParkContext); otherwise they are read here. `checkedAtS`: when this phone last checked for the
 * board's data (the store's cloudSyncedAt), null when unknown. Each read that fails is left out, which can only
 * leave a drive's end unknown - never make it look ended.
 */
export async function boardEndEvidence(
  dev: string, fromS: number, nowS: number,
  opts: { checkedAtS?: number | null; parkReads?: DriveEndEvidence['parkReads'] } = {},
): Promise<BoardEndEvidence> {
  const heard: number[] = [];
  try {
    for (const r of await DB.listRouteEndedEvents(dev, Math.floor((fromS - 60) * 1000), Math.ceil((nowS + 60) * 1000))) {
      const h = heardEngineStopS(r);
      if (h != null) heard.push(h);
    }
  } catch { /* none read: no heard stop */ }
  const live = liveEngineEnd(dev);
  if (live?.stoppedS != null) heard.push(live.stoppedS);
  let links: NonNullable<DriveEndEvidence['links']> = [];
  try { links = await DB.listLinkEvents(dev, Math.floor(fromS), Math.ceil(nowS)); } catch { links = []; }
  let parkReads = opts.parkReads;
  if (!parkReads) {
    try { parkReads = await DB.listEstimatorState(dev, Math.floor(fromS - 60)); } catch { parkReads = []; }
  }
  return {
    heardStopsS: heard, links, parkReads, liveEngineS: live?.lastEngineS ?? null, nowS,
    checkedAtS: opts.checkedAtS ?? null,
  };
}
