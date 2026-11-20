/**
 * When the phone records a route, and when it stops - as a pure state machine
 * (build 46, docs/PLAN_TRIPS_2026-10-02.md).
 *
 * The board says WHEN a drive happened; the phone only has to say WHERE. So
 * the phone must record through the whole drive whatever the BLE link does,
 * and must not record anything else. Every decision is here, in pure
 * functions, so __tests__/routeSession.test.ts can drive it with fixes and
 * clocks; src/lib/tripTracker.ts only carries the actions out.
 *
 * A session starts two ways:
 *   ENGINE     the board's telemetry says the engine is running (BLE). Confirmed
 *              from the start: the phone is with the car.
 *   PROBATION  the phone left the geofence around where the car was parked,
 *              with no BLE (the app may not even have been open). Fixes are
 *              HELD BACK until the phone moves at driving speed or the board's
 *              engine signal arrives; never confirmed within PROBATION_MS, they
 *              are discarded - walking away from a parked car records nothing.
 *
 * It ends three ways:
 *   ENGINE OFF the board said so (BLE). The car is parked where the last fix is.
 *   STOPPED    no fix at driving speed for STATIONARY_STOP_MS while the board
 *              is not heard. The car is parked where the phone first slowed -
 *              walking away afterwards does not move the parked spot.
 *   CAP        HARD_CAP_MS without the board, a backstop for a phone left
 *              recording somewhere.
 *
 * A parked spot becomes a geofence (the next drive's PROBATION trigger) only
 * when this session knew it was THIS car: the board was heard while driving,
 * with its engine running.
 *
 * ⚠️ E45: A ROUTE IS THE CAR'S ONLY WITH THE CAR'S ENGINE BEHIND IT. A
 * probation session confirmed by speed alone was written under the board as
 * it went (build 46: "a bus, a taxi or a friend's car" - kept). It was another
 * car: 10 sessions, 4,928 fixes stored and uploaded under the Silverback
 * Corolla while its board logged the car at rest (E44). Until the board's
 * engine signal is heard (`engineHeard`), a session's fixes are HELD - written
 * aside, not under the board (record actions with `held`) - and its stop
 * carries a verdict for them: 'car' (engine heard) or 'pending' (the board's
 * own log decides once it syncs, lib/routeHolds.ts). The board heard saying
 * "not running" while the phone drove ends the session as "left without the
 * car" - a HINT for the diary, never a verdict: the firmware sends frames
 * without ENGINE_RUNNING while the engine runs (idle sag in the key-on state,
 * a boot before the first reading - cfae 11-16 19:37:53 and 11-17 21:57:49,
 * 26-28 s after a driving fix, log at 13.55-13.93 V; R-A1 review).
 */

export interface FixIn {
  epochS: number;
  lat: number;
  lng: number;
  /** iOS reports -1 for "no speed"; null if absent. */
  speedMps: number | null;
  accuracyM: number | null;
  altitudeM: number | null;
}

export interface Spot { epochS: number; lat: number; lng: number }

export interface RouteSession {
  deviceId: string;
  mode: 'engine' | 'probation';
  startedAtMs: number;
  confirmed: boolean;
  /** The board's BLE link is up right now. */
  linked: boolean;
  /** When the link was lost, or null while it is up. */
  linkLostAtMs: number | null;
  /** The board was heard while the phone moved at driving speed (CONFIRM_FIXES fixes of it). */
  drivenWhileLinked: boolean;
  /** Fixes at driving speed while the board was heard. */
  linkedDrivingFixes: number;
  /** Began at this car's geofence. */
  fromGeofence: boolean;
  /**
   * The board's engine signal has been heard in this session (E45). Absent on a
   * session stored by an older build: then an engine session has, a probation
   * one has not (hasEngineEvidence).
   */
  engineHeard?: boolean;
  lastFix: FixIn | null;
  /** Wall-clock ms of the last fix at driving speed. */
  lastDriveAtMs: number | null;
  /** The first slow fix after driving: where the car stopped. */
  stopCandidate: Spot | null;
  /** Probation fixes held back until confirmed. */
  buffer: FixIn[];
  /** Fixes seen at driving speed: a probation session needs CONFIRM_FIXES. */
  drivingFixes: number;
  /**
   * Fixes written to the route so far. Bookkeeping kept by the adapter
   * (lib/tripTracker) for the end-of-session diagnostic only; no decision here
   * reads it. Optional: a session stored by an older build has none. Every
   * transition below spreads the session, so it is carried along untouched.
   */
  recordedFixes?: number;
}

/** ~11 mph: faster than anyone walks or runs for long, slower than any road. */
export const DRIVING_MPS = 5;
/** No driving for this long, without the board: the car is parked. */
export const STATIONARY_STOP_MS = 5 * 60_000;
/** A geofence exit that never reaches driving speed in this long was a walk. */
export const PROBATION_MS = 6 * 60_000;
/** Without the board for this long, stop whatever else is happening. */
export const HARD_CAP_MS = 3 * 3600_000;
/** Held-back probation fixes: at one every 25 m, ~5 km - more than a walk ever needs. */
export const BUFFER_MAX = 200;
/** Two fixes at driving speed confirm a probation session - one could be a sprint or a GPS jump. */
export const CONFIRM_FIXES = 2;
/**
 * The link dropping counts as "mid-drive" only if the phone was driving this
 * recently. Otherwise the drive is over (or there never was one - a bench
 * board), and driving afterwards is some OTHER journey that must not be
 * recorded as this car's.
 */
/** How late a stop may be noticed and still trust the last fix as the parked spot. */
export const PARK_SLACK_MS = 10 * 60_000;
export const DRIVING_AT_LOSS_MS = STATIONARY_STOP_MS;   // stop-and-go traffic is still a drive (second review)

/**
 * What becomes of a session's HELD fixes when it stops (E45): 'car' - the
 * engine was heard, they are the car's; 'pending' - the board's own log
 * decides when it syncs. Nothing live makes them "not the car's": only the log.
 */
export type HoldVerdict = 'car' | 'pending';

export type Action =
  /** `held`: written aside until the car's engine is heard (E45), not under the board. */
  | { kind: 'record'; fixes: FixIn[]; held: boolean }
  /** The engine was heard: everything this session held is the car's. */
  | { kind: 'release' }
  /** leftWithoutCar: the live hint that the phone left without the car (diary only; the log decides). */
  | { kind: 'stop'; park: Spot | null; arm: boolean; verdict: HoldVerdict; leftWithoutCar?: boolean };

/** Did this session hear the board's engine? (An older build's stored session: by its mode.) */
export function hasEngineEvidence(s: RouteSession): boolean {
  return s.engineHeard ?? s.mode === 'engine';
}

/** The verdict a stop gives this session's held fixes when nothing more is known. */
const verdictOf = (s: RouteSession): HoldVerdict => (hasEngineEvidence(s) ? 'car' : 'pending');

/**
 * The phone is moving at driving speed NOW: a driving fix this recently, with
 * the session past CONFIRM_FIXES of them (one fast fix is a GPS jump).
 */
export const DRIVING_NOW_MS = 30_000;
export function drivingNow(s: RouteSession, nowMs: number): boolean {
  return s.drivingFixes >= CONFIRM_FIXES && s.lastDriveAtMs != null && nowMs - s.lastDriveAtMs <= DRIVING_NOW_MS;
}

export function startEngineSession(deviceId: string, nowMs: number): RouteSession {
  return {
    deviceId, mode: 'engine', startedAtMs: nowMs, confirmed: true, linked: true, linkLostAtMs: null,
    drivenWhileLinked: false, fromGeofence: false, engineHeard: true, lastFix: null, lastDriveAtMs: null,
    stopCandidate: null, buffer: [], drivingFixes: 0, linkedDrivingFixes: 0,
  };
}

export function startProbationSession(deviceId: string, nowMs: number): RouteSession {
  return {
    deviceId, mode: 'probation', startedAtMs: nowMs, confirmed: false, linked: false, linkLostAtMs: nowMs,
    drivenWhileLinked: false, fromGeofence: true, engineHeard: false, lastFix: null, lastDriveAtMs: null,
    stopCandidate: null, buffer: [], drivingFixes: 0, linkedDrivingFixes: 0,
  };
}

/** Great-circle distance in metres. Also used by lib/tripTracker to say how far a geofence moved. */
export function metres(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Positions worse than this cannot measure a speed between them. */
export const SPEED_FIX_ACCURACY_M = 25;
/** Nor can two fixes this close together in time. */
export const SPEED_MIN_DT_S = 5;

/**
 * The fix's own speed when iOS gave one, else distance over time from the
 * previous fix - but only between two GOOD fixes, and only over a distance
 * larger than their combined error. ⚠️ A Wi-Fi fix reports no speed (-1) and
 * can sit 60 m from the last one; over 10 s that "measured" 6 m/s and
 * confirmed a walk as a drive (build 46 review).
 */
export function speedOf(prev: FixIn | null, fix: FixIn): number | null {
  if (fix.speedMps != null && Number.isFinite(fix.speedMps) && fix.speedMps >= 0) return fix.speedMps;
  if (!prev) return null;
  const dt = fix.epochS - prev.epochS;
  if (dt < SPEED_MIN_DT_S) return null;
  const a = prev.accuracyM, b = fix.accuracyM;
  if (a == null || b == null || a > SPEED_FIX_ACCURACY_M || b > SPEED_FIX_ACCURACY_M) return null;
  const d = metres(prev, fix);
  if (d <= a + b) return 0;
  return d / dt;
}

const spotOf = (f: FixIn): Spot => ({ epochS: f.epochS, lat: f.lat, lng: f.lng });

/**
 * Should this session's parked spot become the next drive's geofence?
 *
 * ⚠️ ONLY WHEN THE BOARD WAS HEARD WHILE DRIVING, WITH ITS ENGINE RUNNING. A
 * probation session confirmed by speed alone may be a bus, a taxi or a
 * friend's car leaving the same spot; re-arming from it moved the geofence to
 * wherever the PHONE went, so it followed the phone for ever (build 46
 * review). E45: and its route is no longer kept under the board on speed
 * alone - its fixes are held until the engine is heard or the board's log
 * shows it ran (see the header). A link heard while driving with the engine
 * NOT running is a phone passing its parked car, not a drive of it.
 */
export function armable(s: RouteSession): boolean {
  return s.drivenWhileLinked && hasEngineEvidence(s);
}

/** A fix arrived. */
export function onFix(s0: RouteSession, fix: FixIn, nowMs: number): { s: RouteSession; actions: Action[] } {
  const s: RouteSession = { ...s0, buffer: s0.buffer.slice() };
  const v = speedOf(s.lastFix, fix);
  const driving = v != null && v >= DRIVING_MPS;
  if (driving) {
    s.lastDriveAtMs = nowMs;
    s.stopCandidate = null;
    s.drivingFixes += 1;
    if (s.linked) {
      s.linkedDrivingFixes += 1;
      if (s.linkedDrivingFixes >= CONFIRM_FIXES) s.drivenWhileLinked = true;
    }
  } else if (s.lastDriveAtMs != null && !s.stopCandidate) {
    s.stopCandidate = spotOf(fix);
  }
  s.lastFix = fix;

  const actions: Action[] = [];
  const held = !hasEngineEvidence(s);
  if (!s.confirmed) {
    s.buffer.push(fix);
    if (s.buffer.length > BUFFER_MAX) s.buffer.shift();
    if (s.drivingFixes >= CONFIRM_FIXES) {
      s.confirmed = true;
      actions.push({ kind: 'record', fixes: s.buffer, held });
      s.buffer = [];
    }
  } else {
    actions.push({ kind: 'record', fixes: [fix], held });
  }
  return { s, actions };
}

/**
 * The board's engine signal says it is running: this IS the car. Whatever the
 * session held so far is released to the board (E45: the phone heard the board
 * 73-264 s into a real drive on Luke's Camry, E42 - the start of that route is
 * the car's).
 */
export function onEngineRunning(s0: RouteSession, nowMs: number): { s: RouteSession; actions: Action[] } {
  const s: RouteSession = { ...s0, linked: true, linkLostAtMs: null, buffer: [], engineHeard: true };
  const actions: Action[] = [];
  if (!hasEngineEvidence(s0)) actions.push({ kind: 'release' });
  if (!s0.confirmed) {
    s.confirmed = true;
    if (s0.buffer.length) actions.push({ kind: 'record', fixes: s0.buffer, held: false });
  }
  if (s.lastDriveAtMs != null && nowMs - s.lastDriveAtMs < STATIONARY_STOP_MS) s.drivenWhileLinked = true;
  return { s, actions };
}

/**
 * The board's engine signal says it is not running: parked where the phone is.
 *
 * ⚠️ E45: UNLESS THE PHONE IS DRIVING AND THE ENGINE WAS NEVER HEARD. The board
 * within BLE range saying "not running" while the phone moves at driving
 * speed is most likely the phone going past the parked car in another one -
 * Chris's case, had the link still been up. The session ends with nothing
 * parked or armed, flagged left-without-the-car for the diary. Its held fixes
 * stay PENDING: the same frame comes from a running engine sagging at idle
 * (see the header), so only the board's log may say they are not the car's;
 * if the engine is running, its next frame starts an engine session at once.
 */
export function onEngineOff(s: RouteSession, nowMs: number): { s: null; actions: Action[] } {
  if (!hasEngineEvidence(s) && drivingNow(s, nowMs)) {
    return { s: null, actions: [{ kind: 'stop', park: null, arm: false, verdict: 'pending', leftWithoutCar: true }] };
  }
  const park = s.confirmed && s.lastFix ? spotOf(s.lastFix) : null;
  return { s: null, actions: [{ kind: 'stop', park, arm: park != null && armable(s), verdict: verdictOf(s) }] };
}

/**
 * The board stopped being heard. Mid-drive (the phone drove within
 * DRIVING_AT_LOSS_MS) the route carries on without it; otherwise the drive is
 * over now - parked where the phone first slowed, or nowhere if it never drove.
 */
export function onLinkLost(s: RouteSession, nowMs: number): { s: RouteSession | null; actions: Action[] } {
  if (!s.linked) return { s, actions: [] };
  const midDrive = s.lastDriveAtMs != null && nowMs - s.lastDriveAtMs <= DRIVING_AT_LOSS_MS;
  if (!midDrive) {
    const park = s.confirmed && s.lastDriveAtMs != null ? (s.stopCandidate ?? (s.lastFix ? spotOf(s.lastFix) : null)) : null;
    return { s: null, actions: [{ kind: 'stop', park, arm: park != null && armable(s), verdict: verdictOf(s) }] };
  }
  return { s: { ...s, linked: false, linkLostAtMs: nowMs }, actions: [] };
}

export function onLinkUp(s: RouteSession): RouteSession {
  return { ...s, linked: true, linkLostAtMs: null };
}

/** Time passed with no other event: decide whether the drive is over. */
export function onTick(s: RouteSession, nowMs: number): { s: RouteSession | null; actions: Action[] } {
  // A walk away from the parked car: never reached driving speed in time.
  if (!s.confirmed && nowMs - s.startedAtMs >= PROBATION_MS) {
    return { s: null, actions: [{ kind: 'stop', park: null, arm: false, verdict: verdictOf(s) }] };
  }
  // While the board is heard, its engine signal decides; nothing to do here.
  if (s.linked) return { s, actions: [] };
  const lostFor = s.linkLostAtMs != null ? nowMs - s.linkLostAtMs : 0;
  const quietFor = nowMs - (s.lastDriveAtMs ?? s.linkLostAtMs ?? s.startedAtMs);
  if (s.confirmed && quietFor >= STATIONARY_STOP_MS) {
    // Where it stopped: the first slow fix, else the last fix - but only if the
    // stop was noticed promptly. A session that sat dead for hours (the app was
    // killed mid-drive) never saw the car stop, and its last fix is somewhere
    // along the road, not where it parked.
    const promptly = quietFor <= STATIONARY_STOP_MS + PARK_SLACK_MS;
    const park = s.stopCandidate ?? (promptly && s.lastDriveAtMs != null && s.lastFix ? spotOf(s.lastFix) : null);
    return { s: null, actions: [{ kind: 'stop', park, arm: park != null && armable(s), verdict: verdictOf(s) }] };
  }
  if (lostFor >= HARD_CAP_MS) {
    const park = s.confirmed ? s.stopCandidate : null;
    return { s: null, actions: [{ kind: 'stop', park, arm: park != null && armable(s), verdict: verdictOf(s) }] };
  }
  return { s, actions: [] };
}
