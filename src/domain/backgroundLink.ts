/**
 * E43: which board the phone waits for in the background, and when a parked
 * link is let go. Pure decisions, kept out of the store so they can be
 * asserted rather than reasoned about (as domain/link.ts does for the
 * reconnect backoff). src/state/linkKeeper.ts carries them out.
 */

import { TFlag } from '../device/contract';

/* ---- the standing requests' targets ------------------------------------ */

export interface WatchCandidate {
  deviceId: string;
  /** This phone's CoreBluetooth id for the board, or null if it has never connected to it. */
  peripheralId: string | null;
  vehicleId: string | null;
  name: string | null;
  transport: string | null;
  retiredAt: number | null;
  vehicleDeleted: boolean;
  /** When this phone last had the board (devices.last_seen_at), epoch seconds, or null. */
  lastSeenAtS: number | null;
  /**
   * When this phone last armed the car's parked spot (a recorded drive, or a
   * parked link - E42), epoch seconds; null if it never has.
   */
  parkedEpochS: number | null;
}

export interface WatchTarget {
  peripheralId: string;
  deviceId: string;
  vehicleId: string | null;
  name: string | null;
}

/**
 * At most this many standing requests at once.
 *
 * iOS keeps any number of pending connections, but each is a peripheral the
 * controller listens for, and every one that completes wakes the app. Eight
 * covers any household this project will see; past it the oldest-used cars
 * get no standing request and are found by the discovery scan instead
 * (linkKeeper), or by opening the app.
 */
export const STANDING_CAP = 8;

/** An active board on an active vehicle, that this phone could address. */
export function activeBoard(c: WatchCandidate): boolean {
  return c.transport !== 'sim' && c.retiredAt == null && !c.vehicleDeleted;
}

/**
 * Every car whose board this phone can wait for, newest-used first, capped.
 *
 *   1. The board of a route being recorded right now (a drive started at the
 *      geofence wants its board's engine signal).
 *   2. Then every other active vehicle's current board this phone has a
 *      CoreBluetooth id for, by when this phone last had it or last parked it.
 *
 * ⚠️ EVERY CAR IN THE ACCOUNT, NOT ONLY THE ONE THIS PHONE DROVE LAST (Chris,
 * 2026-11-15: "It doesn't matter who takes the phone out with that vehicle").
 * A household phone that ends up in any car connects to that car's monitor.
 * The one condition is a CoreBluetooth id, which iOS issues per phone: a board
 * this phone has never connected to is learned by the discovery scan first.
 *
 * ⚠️ THEY ARE ALL SUSPENDED WHILE ANY LINK IS LIVE (linkKeeper). The app has
 * one transport and the board accepts one central: a second car's request
 * completing would hold that car's only slot against its own driver's phone,
 * and must then be cancelled - and re-opened, it would complete again at once.
 */
export function chooseWatchTargets(cands: readonly WatchCandidate[], sessionDeviceId: string | null,
  cap = STANDING_CAP): WatchTarget[] {
  const usable = cands.filter((c) => !!c.peripheralId && activeBoard(c));
  const used = (c: WatchCandidate) => Math.max(c.lastSeenAtS ?? 0, c.parkedEpochS ?? 0);
  const ordered = usable.slice().sort((a, b) => {
    const sa = a.deviceId === sessionDeviceId ? 1 : 0;
    const sb = b.deviceId === sessionDeviceId ? 1 : 0;
    return sb - sa || used(b) - used(a);
  });
  return ordered.slice(0, cap).map((c) =>
    ({ peripheralId: c.peripheralId!, deviceId: c.deviceId, vehicleId: c.vehicleId, name: c.name }));
}

/**
 * The advertised name's suffix ('BBUD-CE4A' -> 'ce4a') matched to the one
 * active board with no CoreBluetooth id on this phone whose device id ends in
 * it (Ble.cpp formatName: the last two bytes of the BT MAC, which the 12-hex
 * device id ends with). Null when there is no name, no match, or more than one.
 */
export function boardForAdvert(name: string | null | undefined, cands: readonly WatchCandidate[]): WatchCandidate | null {
  const m = /^BBUD-([0-9A-Fa-f]{4})$/.exec(name ?? '');
  if (!m) return null;
  const suffix = m[1].toLowerCase();
  const hits = cands.filter((c) => activeBoard(c) && !c.peripheralId && c.deviceId.toLowerCase().endsWith(suffix));
  return hits.length === 1 ? hits[0] : null;
}

/* ---- letting a parked link go (the battery bound) ----------------------- */

/**
 * How long the board must have been parked, with the app in the background,
 * before the link is let go.
 *
 * ⚠️ NOT AT ONCE: SHORT STOPS. A fuel stop or a drive-through is a few
 * minutes; if the link went the moment the engine stopped, every restart would
 * be caught only by the geofence Exit, 100-200 m and up to a few minutes
 * later, and that stretch of the route is lost. Ten minutes covers the common
 * stops. It costs ~1,200 telemetry notifications (2 Hz) per parking - against
 * ~7,200 an HOUR for a link held all night, which is what a phone left beside
 * the car did before E43 (one Silverback phone held it 01:54-08:57).
 */
export const PARKED_REST_AFTER_MS = 10 * 60_000;

/**
 * Let go at this however the connection's work stands. The sync and the
 * geofence fix each have their own deadlines; this only stops a stuck one
 * from holding the link all night.
 */
export const PARKED_REST_CAP_MS = 15 * 60_000;

/**
 * A board that is not one of the account's cars (a bench board in Developer
 * Mode) is let go this long after the app goes to the background, so the
 * standing requests to the cars go back up (Chris, 2026-11-15: the user's
 * choice wins while the app is in front of them; afterwards the car does).
 * Long enough for a glance at another app.
 */
export const YIELD_AFTER_MS = 60_000;

/**
 * A board that keeps coming back while parked - a phone at the edge of range,
 * a board in a reset storm - is let go once this many parked links have come
 * up in FLAP_WINDOW_MS, rather than reconnecting all night.
 */
export const FLAP_MAX_LINKS = 3;
export const FLAP_WINDOW_MS = 30 * 60_000;

/** A frame that says parked: at rest, engine not running, not cranking (E42's own test for noteParkedLink). */
export function parkedFrame(flags: number): boolean {
  return (flags & TFlag.AT_REST) !== 0 && (flags & TFlag.ENGINE_RUNNING) === 0 && (flags & TFlag.CRANK_IN_PROGRESS) === 0;
}

export interface RestInput {
  /** The app is in the background (iOS AppState 'background'). */
  background: boolean;
  /** How long the board has been parked continuously while the app was in the background. */
  parkedForMs: number;
  /**
   * How long this link has been up in the background since the last engine run
   * or recorded route - whatever the flags did meanwhile (the cap's clock).
   */
  linkedForMs: number;
  /** A route is recording. */
  tracking: boolean;
  /** This connection's first sync has finished (or failed). */
  syncSettled: boolean;
  /** This connection's geofence attempt has an answer (armed, in place, refused, no fix...). */
  geofenceSettled: boolean;
}

/**
 * Let the link go now? Only in the background, never while a route records;
 * after PARKED_REST_AFTER_MS parked with the connection's work done - or after
 * PARKED_REST_CAP_MS of background link with no engine run, regardless.
 *
 * ⚠️ THE CAP DOES NOT FAIL OPEN (ship-gate review R3). It was counted on the
 * parked clock alone, which any non-parked frame resets - and key-on fires on
 * 2 A or a 0.2 V dip (firmware CarState.h:209-210): a door opening every 8
 * minutes held a link for two hours. Only an engine run or a recording route
 * restarts the cap.
 */
export function shouldRest(i: RestInput): boolean {
  if (!i.background || i.tracking) return false;
  if (Math.max(i.parkedForMs, i.linkedForMs) >= PARKED_REST_CAP_MS) return true;
  return i.parkedForMs >= PARKED_REST_AFTER_MS && i.syncSettled && i.geofenceSettled;
}

/** Have parked links come up often enough, lately, to stop re-opening the request? */
export function flapping(linkUpsMs: readonly number[], nowMs: number): boolean {
  return linkUpsMs.filter((t) => nowMs - t < FLAP_WINDOW_MS).length >= FLAP_MAX_LINKS;
}
