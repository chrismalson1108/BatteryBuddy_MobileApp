/**
 * A drive told from the board's own facts: where and when it started, whether
 * the board saw it end, and how the battery rested afterwards (build 46).
 *
 * ⚠️ THE BOARD SAYS WHEN, THE PHONE ONLY SAYS WHERE. Every time on this page
 * comes from the board's log and crank events, which it records whether or not
 * a phone is connected; the phone's GPS fixes are joined by TIME, so the phone
 * never has to be connected during the drive (docs/PLAN_TRIPS_2026-10-02.md).
 *
 * ⚠️ AND A PHONE DISCONNECT IS NOT MISSING DATA. The page used to warn
 * "Monitor disconnected ... treat the end of this drive as unknown" whenever
 * the BLE link dropped during a drive - but the board keeps logging, and once
 * those rows are synced the drive is complete. `end.confirmed` says only whether
 * the LOG shows the engine off after the drive (it reads the rest from there).
 * ⚠️ WHAT THE SCREENS SAY ABOUT THE END IS domain/driveEnd.ts (E47): ended, in
 * progress or cut short, from the log AND the board's other evidence, and never
 * a warning card.
 *
 * Pure, so __tests__/tripStory.test.ts can check it without a phone or a map.
 */
import { CHARGING_VOLTS } from '../device/contract';
import type { OffsetCal } from './bands';
import type { DqAnnotation } from './dataQuality';
import type { ParkRead } from './parasitic';
import { MAX_GAP_S, type LogPoint, type Trip } from './trips';

export interface Fix { epoch_s: number; lat: number; lng: number }

export interface TripStory {
  start: {
    epochS: number;
    /** The crank that started it, when the board recorded one. */
    crank: { seq: number; vMin: number } | null;
    place: Fix | null;
    /** 'at-start' = a fix taken around the start; 'parked-before' = where the car was last left. */
    placeSource: 'at-start' | 'parked-before' | null;
  };
  end: {
    epochS: number;
    /** The board logged the engine off after the drive, so this IS the end. */
    confirmed: boolean;
    /**
     * Not confirmed, and the last reading is minutes old by the wall clock. E47: the screens no longer read this;
     * driveEnd.ts decides "in progress" from when this phone last checked for data and what it hears live.
     */
    inProgress: boolean;
    place: Fix | null;
  };
  /** How the battery rested after the drive, from the board's log; null if nothing was logged yet. */
  rest: {
    fromS: number;
    toS: number;
    /** First reading with the engine off. */
    voltsAtStop: number;
    /** The latest reading in the window, and how long after the stop it was taken. */
    voltsLater: number;
    laterAfterMin: number;
    /*
     * ⚠️ NO PARKED DRAW (OPEN_WORK E52, Chris 2026-12-05: "The idle current draw should also be removed since we
     * cannot measure that effectively"). The amplifier's offset through the 100 µΩ shunt is up to ±200 mA, the same
     * size as the 10-50 mA a parked car draws, and no board in a car has been zeroed with the cable off the busbar.
     * This was `parked: { draw, text }` from parasitic.ts parkedDraw on the board's park accumulator (B3.4); the
     * function is kept, unused, in parasitic.ts.
     */
    readings: number;
  } | null;
}

/**
 * The board's park reads, calibration and annotations (lib/tripParkData.ts tripBoardContext). Since E52 tripStory
 * computes no parked draw from them; the trip screen passes the reads on to driveEnd (E47).
 */
export interface TripParkContext {
  /** The device's estimator reads (DB EstimatorStateRow fits), any order. */
  reads: readonly ParkRead[];
  cal: OffsetCal | null;
  /**
   * Config.calibratedAt, board epoch seconds; 0 / null / absent = not known.
   * A park that began before it is not judged (parasitic.ts calibratedAt).
   */
  calibratedAt?: number | null;
  annotations?: readonly DqAnnotation[] | null;
  ratedAh: number | null;
  /**
   * When the park AFTER the next drive began (that drive's first engine-off
   * row), on the samples' clock. It bounds the search for this park's closing
   * read: past it, a closed read of the same length is some later park's
   * (parasitic.ts parkReadFor). Absent: derived from the log (the drive that
   * starts at nextTripStart, and its first engine-off row). When neither can
   * place it, no closing read is taken and the draw is "not measured".
   *
   * Only a FINITE value is honoured. Infinity ("no later park has begun") is
   * treated as absent and the bound is derived from the log instead: a trip
   * screen always has the log, and the log errs toward refusing.
   */
  nextParkFromS?: number | null;
}

/**
 * A fix this long BEFORE the crank, or START_FIX_AFTER_S after it, is where the
 * drive started. ⚠️ NOT five minutes either side: a drive picked up at the
 * parked spot's geofence gets its first fix minutes in, 150 m+ away, and that
 * is not "where the engine started" (build 46 review).
 */
export const START_FIX_WINDOW_S = 300;
export const START_FIX_AFTER_S = 60;
/** A fix up to this long after the engine stopped is where it parked. */
export const END_FIX_AFTER_S = 600;
/** The rest shown after a drive: the board's 10 s recovery capture runs 70 minutes. */
export const REST_WINDOW_S = 70 * 60;
/** A parked spot older than this is not trusted as the next start. */
export const PARKED_MAX_AGE_S = 7 * 86400;
/** Readings this fresh with the engine on: the drive is still going (> the 120 s autosync). */
export const IN_PROGRESS_S = 300;

function nearest(fixes: Fix[], t: number, lo: number, hi: number): Fix | null {
  let best: Fix | null = null;
  for (const f of fixes) {
    if (f.epoch_s < lo || f.epoch_s > hi) continue;
    if (!best || Math.abs(f.epoch_s - t) < Math.abs(best.epoch_s - t)) best = f;
  }
  return best;
}

/**
 * @param log      the device's log, ascending (DB.listSamples order)
 * @param fixes    the device's fixes around the drive, ascending (DB.listLocations order)
 * @param previousTripEnd  when the board's previous drive ended, or null if none -
 *                 a fix before THAT is not where this drive started (the car moved)
 * @param nextTripStart    when the next drive started, or null - the rest stops there
 */
export function tripStory(
  trip: Trip,
  log: LogPoint[],
  crank: { seq: number; vMin: number; epochS: number | null } | null,
  fixes: Fix[],
  previousTripEnd: number | null,
  nextTripStart: number | null,
  nowS: number = Math.floor(Date.now() / 1000),
): TripStory {
  /* ---- start ----------------------------------------------------------- */
  const startS = crank?.epochS && crank.epochS > 0 ? crank.epochS : trip.startedAt;
  let place = nearest(fixes, startS, startS - START_FIX_WINDOW_S, startS + START_FIX_AFTER_S);
  let placeSource: TripStory['start']['placeSource'] = place ? 'at-start' : null;
  if (!place && previousTripEnd != null) {
    // Where the board's previous drive ENDED: that is where the car was left.
    // ⚠️ Not "the last fix before this start": after parking, the phone walks
    // away with its owner, and the last fix is where they walked to (review).
    // A previous drive more than a week back is not trusted at all.
    if (startS - previousTripEnd <= PARKED_MAX_AGE_S) {
      place = nearest(fixes, previousTripEnd, previousTripEnd - 120, previousTripEnd + END_FIX_AFTER_S);
      if (place) placeSource = 'parked-before';
    }
  } else if (!place) {
    // No previous drive on record: the last fix before the start, within a week.
    let last: Fix | null = null;
    for (const f of fixes) if (f.epoch_s < startS && f.epoch_s > startS - PARKED_MAX_AGE_S) last = f;
    if (last) { place = last; placeSource = 'parked-before'; }
  }

  /* ---- end ------------------------------------------------------------- */
  // deriveTrips closes a run once the alternator has been down for MAX_GAP_S,
  // or when the log runs out. Only the first is a seen engine-off.
  const confirmed = log.some((p) => p.epoch_s > trip.endedAt
    && p.epoch_s <= trip.endedAt + MAX_GAP_S + END_FIX_AFTER_S
    && Number.isFinite(p.volts) && p.volts < CHARGING_VOLTS);
  let endPlace = nearest(fixes, trip.endedAt, trip.endedAt - 120, trip.endedAt + END_FIX_AFTER_S);
  if (!endPlace) {
    let last: Fix | null = null;
    for (const f of fixes) if (f.epoch_s <= trip.endedAt && f.epoch_s >= trip.endedAt - END_FIX_AFTER_S) last = f;
    endPlace = last;
  }

  /* ---- rest ------------------------------------------------------------ */
  let rest: TripStory['rest'] = null;
  // The first engine-off reading AFTER this drive - and soon after it, or it
  // is some later day's reading, not this rest (build 46 review).
  const first = firstEngineOff(log, trip.endedAt);
  if (first) {
    const limit = Math.min(first.epoch_s + REST_WINDOW_S, nextTripStart != null ? nextTripStart - 1 : Infinity);
    const rows = log.filter((p) => p.epoch_s >= first.epoch_s && p.epoch_s <= limit && Number.isFinite(p.volts));
    if (rows.length >= 2) {
      const lastRow = rows[rows.length - 1];
      rest = {
        fromS: first.epoch_s,
        toS: lastRow.epoch_s,
        voltsAtStop: first.volts,
        voltsLater: lastRow.volts,
        laterAfterMin: Math.round((lastRow.epoch_s - first.epoch_s) / 60),
        readings: rows.length,
      };
    }
  }

  return {
    start: { epochS: startS, crank: crank ? { seq: crank.seq, vMin: crank.vMin } : null, place, placeSource },
    end: { epochS: trip.endedAt, confirmed, inProgress: !confirmed && nowS - trip.endedAt < IN_PROGRESS_S, place: endPlace },
    rest,
  };
}

/**
 * The first engine-off reading AFTER a drive that ended at `endedAt`, and soon
 * after it, or it is some later day's reading, not this rest (build 46 review).
 */
function firstEngineOff(log: LogPoint[], endedAt: number): LogPoint | undefined {
  return log.find((p) => p.epoch_s > endedAt
    && p.epoch_s <= endedAt + MAX_GAP_S + END_FIX_AFTER_S
    && Number.isFinite(p.volts) && p.volts < CHARGING_VOLTS);
}
