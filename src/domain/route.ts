/**
 * Joining a route to what the battery was doing along it.
 *
 * Pure, so __tests__/route.test.ts can check the matching without a map, a GPS
 * or a device.
 *
 * ⚠️ TWO STREAMS AT DIFFERENT RATES THAT MUST NOT BE ZIPPED. Location arrives
 * every 25 m or 10 s, whichever comes first; the board's log arrives every 10 s
 * of its own clock. Pairing them by index would drift apart within a minute and
 * colour the wrong half of a journey. They are matched by TIMESTAMP, with a
 * bound - a log row twenty minutes from a point says nothing about it.
 */

import type { LogPoint } from './trips';

export interface RoutePoint {
  lat: number;
  lng: number;
  epoch_s: number;
  /** Amps at that moment, or null when no log row was close enough. */
  amps: number | null;
  volts: number | null;
}

export interface RouteSegment {
  from: RoutePoint;
  to: RoutePoint;
  /** true = charge going in. null = not known, and must not be coloured. */
  charging: boolean | null;
}

/**
 * ⚠️ A LOG ROW FURTHER AWAY THAN THIS DESCRIBES A DIFFERENT MOMENT. Ninety
 * seconds covers a missed sample or the log dropping to its slow rate; beyond
 * that, colouring a stretch of road from it is invention.
 */
export const MAX_MATCH_S = 90;

/**
 * Nearest log row to each point, by time, within the bound.
 *
 * ⚠️ BOTH ARRAYS MUST BE ASCENDING BY `epoch_s`. The walk advances one pointer
 * and never rewinds, which is what keeps this linear over a drive's worth of
 * points — and means an out-of-order row silently matches the wrong moment
 * rather than failing. Both callers are SQL `ORDER BY epoch_s ASC`
 * (`listLocations`, `listSamples`); anything else has to sort first.
 */
export function joinRoute(
  points: { lat: number; lng: number; epoch_s: number }[],
  log: LogPoint[],
): RoutePoint[] {
  if (!points.length) return [];
  const out: RoutePoint[] = [];
  let i = 0;                       // both streams are time-ordered, so walk once
  for (const p of points) {
    while (i + 1 < log.length
           && Math.abs(log[i + 1].epoch_s - p.epoch_s) <= Math.abs(log[i].epoch_s - p.epoch_s)) {
      i++;
    }
    const near = log[i];
    const close = near != null && Math.abs(near.epoch_s - p.epoch_s) <= MAX_MATCH_S;
    out.push({
      lat: p.lat, lng: p.lng, epoch_s: p.epoch_s,
      amps: close ? near.amps : null,
      volts: close ? near.volts : null,
    });
  }
  return out;
}

/**
 * Consecutive pairs, each carrying whether charge was going in.
 *
 * ⚠️ ONE SEGMENT PER PAIR RATHER THAN TWO POLYLINES SPLIT AT ZERO. Splitting
 * leaves a gap at every crossing and puts the colour on the wrong side of it;
 * per-pair is also what lets an unknown stretch be drawn grey instead of
 * guessed.
 */
export function routeSegments(points: RoutePoint[]): RouteSegment[] {
  const out: RouteSegment[] = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const amps = a.amps != null && b.amps != null ? (a.amps + b.amps) / 2
               : a.amps ?? b.amps ?? null;
    out.push({ from: a, to: b, charging: amps == null ? null : amps >= 0 });
  }
  return out;
}

/** A stretch of consecutive segments of one colour: drawn as ONE polyline through `points`. */
export interface RouteRun {
  points: RoutePoint[];
  charging: boolean | null;
}

/**
 * routeSegments, joined into runs of one colour: run k ends on the fix run k+1 starts on, so the line is
 * continuous and every pair keeps exactly the colour routeSegments gives it (pinned by routeRuns.test.ts).
 *
 * ⚠️ WHY (perf/smooth-screens, Chris: "if I go to a larger trip, the phone will freeze until it updates").
 * One native map overlay per PAIR put 14,403 MKPolylines on the map for a 5 h 43 min drive of 1c8f5733cfae
 * (14,404 fixes); a run per colour is a few hundred. This is not the "two polylines split at zero" the note on
 * routeSegments rules out: runs are in order, share their end fixes, and keep grey for an unknown stretch.
 */
export function routeRuns(points: RoutePoint[]): RouteRun[] {
  const out: RouteRun[] = [];
  for (const s of routeSegments(points)) {
    const last = out[out.length - 1];
    if (last && last.charging === s.charging && last.points[last.points.length - 1] === s.from) last.points.push(s.to);
    else out.push({ points: [s.from, s.to], charging: s.charging });
  }
  return out;
}

/** Metres between two fixes. Haversine; the earth is not flat enough over a drive. */
export function metresBetween(
  a: { lat: number; lng: number }, b: { lat: number; lng: number },
): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const s = Math.sin(dLat / 2) ** 2
          + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/**
 * Route length in metres.
 *
 * ⚠️ A JUMP LONGER THAN kMaxJumpM IS NOT DISTANCE TRAVELLED. A fix that lands
 * on the far side of town - a cell-tower estimate before GPS settles, or a
 * tunnel - would otherwise add kilometres nobody drove, and the total is the
 * number a user checks against their odometer.
 */
export const MAX_JUMP_M = 2000;

export function routeDistanceM(points: { lat: number; lng: number }[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const d = metresBetween(points[i - 1], points[i]);
    if (d <= MAX_JUMP_M) total += d;
  }
  return total;
}

/** The box the route fits in, for framing a map. Null when there is no route. */
export function boundsOf(points: { lat: number; lng: number }[]) {
  if (!points.length) return null;
  let minLat = points[0].lat, maxLat = points[0].lat;
  let minLng = points[0].lng, maxLng = points[0].lng;
  for (const p of points) {
    minLat = Math.min(minLat, p.lat); maxLat = Math.max(maxLat, p.lat);
    minLng = Math.min(minLng, p.lng); maxLng = Math.max(maxLng, p.lng);
  }
  // ⚠️ A FLOOR ON THE SPAN. A drive round one block, or a single point, gives a
  // delta near zero and a map zoomed to the atom.
  const latDelta = Math.max(0.004, (maxLat - minLat) * 1.35);
  const lngDelta = Math.max(0.004, (maxLng - minLng) * 1.35);
  return {
    latitude: (minLat + maxLat) / 2,
    longitude: (minLng + maxLng) / 2,
    latitudeDelta: latDelta,
    longitudeDelta: lngDelta,
  };
}
