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
import { FROZEN_LOOK_S } from './frozenTemp';
import { PARK_TEMP_ROW_REACH_S, parkReadFor, parkedDrawFromRead, type ParkRead, type ParkedDraw } from './parasitic';
import { deriveTrips, MAX_GAP_S, type LogPoint, type Trip } from './trips';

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
    /**
     * What the parked car draws (B3.4, D31): parasitic.ts parkedDraw on the
     * board's park accumulator for THIS park, when an estimator read brackets
     * it (parkReadFor); otherwise draw is null and text says it was not
     * measured.
     *
     * ⚠️ NEVER FROM THE LOG. This used to be the median of the logged amps
     * after a five-minute settle: 0.1 A-quantised (LogSample int16
     * deci-amps), unzeroed, and with no 30-minute gate - a wrong number that
     * looked right. The log cannot resolve the 50 mA range at all.
     */
    parked: { draw: ParkedDraw | null; text: string };
    readings: number;
  } | null;
}

/**
 * What the trip screen says when it WAS given the board's park reads and none
 * of them covers this park (parkReadFor found nothing).
 */
export const PARKED_NOT_MEASURED_TEXT =
  "Parked draw not measured: the log's 0.1 A resolution cannot resolve parked current, and no reading of the board's own park accumulator covers this park.";

/**
 * What it says when it was given no park reads at all (no TripParkContext).
 * ⚠️ NOT PARKED_NOT_MEASURED_TEXT (B3.4 review): that claims the board's
 * accumulator has no read for this park, which nobody looked for here - on
 * 733a a covering read exists for 37 of 72 rests. Say only what is true.
 */
export const PARKED_NOT_READ_TEXT =
  "Parked draw not measured: the log's 0.1 A resolution cannot resolve parked current, and this view does not read the board's park accumulator yet.";

/** What parkedDraw needs besides the log: the board's reads, calibration and annotations. */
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
 * @param park     the board's estimator reads, calibration and annotations for
 *                 the parked draw; null = not read here (PARKED_NOT_READ_TEXT,
 *                 never the log's amps)
 */
export function tripStory(
  trip: Trip,
  log: LogPoint[],
  crank: { seq: number; vMin: number; epochS: number | null } | null,
  fixes: Fix[],
  previousTripEnd: number | null,
  nextTripStart: number | null,
  nowS: number = Math.floor(Date.now() / 1000),
  park: TripParkContext | null = null,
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
        parked: parkedFor(first.epoch_s, nextTripStart, log, park),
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

/**
 * When the park after the drive that starts at `nextStartS` began: that
 * drive's first engine-off row. If the log shows the drive but not its stop
 * (still running, or not synced yet), the drive's last logged row: the engine
 * still ran then, so no later park had begun. null when the log does not show
 * that drive at all - then the bound is unknown.
 */
function nextParkStart(log: LogPoint[], nextStartS: number): number | null {
  const next = deriveTrips('', log, []).find((t) => t.startedAt === nextStartS);
  if (!next) return null;
  return firstEngineOff(log, next.endedAt)?.epoch_s ?? next.endedAt;
}

/**
 * The parked draw for the park that began at `fromS` and ended at the next
 * drive (or is still going): the board's accumulator read that brackets it,
 * judged by parkedDraw against the offset band at the logged temperatures.
 *
 * ⚠️ THE CLOSING-READ SEARCH IS BOUNDED BY THE NEXT PARK'S START (B3.4
 * review): unbounded, 28 of 76 rests on 733a took another park's read, one of
 * them 361 h later - another park's accumulator shown as this one's draw.
 */
function parkedFor(
  fromS: number, nextStartS: number | null, log: LogPoint[], ctx: TripParkContext | null,
): { draw: ParkedDraw | null; text: string } {
  if (!ctx) return { draw: null, text: PARKED_NOT_READ_TEXT };
  const nextParkFromS = nextStartS == null ? null
    : ctx.nextParkFromS != null && Number.isFinite(ctx.nextParkFromS) ? ctx.nextParkFromS
      : nextParkStart(log, nextStartS);
  const hit = parkReadFor(ctx.reads, fromS, nextStartS, nextParkFromS);
  if (!hit) return { draw: null, text: PARKED_NOT_MEASURED_TEXT };
  // From FROZEN_LOOK_S before the park (B3.4 hand-off, applied by B4.2): a sensor that froze before a park
  // shorter than the 3 h parked rule is only seen as frozen with the rows before the park in hand. Rows
  // outside the park weigh nothing in the band (parkOffsetBandA clips each row's time to the park).
  const lo = hit.park.fromS - Math.max(PARK_TEMP_ROW_REACH_S, FROZEN_LOOK_S);
  const hi = hit.park.toS + PARK_TEMP_ROW_REACH_S;
  const draw = parkedDrawFromRead(hit.read, {
    cal: ctx.cal, calibratedAt: ctx.calibratedAt ?? null, park: hit.park, ratedAh: ctx.ratedAh, annotations: ctx.annotations ?? null,
    parkTempRows: log.filter((p) => p.epoch_s >= lo && p.epoch_s <= hi),
  });
  return { draw, text: draw.detail };
}
