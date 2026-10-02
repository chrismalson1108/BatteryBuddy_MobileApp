/**
 * Recording where the car went, while it is going there.
 *
 * ⚠️ THE ONLY PART OF A TRIP THAT CANNOT BE DERIVED AFTERWARDS. Everything
 * else on the drive page comes out of the board's own log, which is recorded
 * whether or not anyone is listening. The phone has the only GPS, so the route
 * has to be captured live — and that asymmetry is the whole design constraint:
 * a drive with the phone left at home is still a trip, just without a route.
 *
 * ⚠️ BUILD 46: THE DECISIONS LIVE IN domain/routeSession.ts. When to start,
 * what to hold back, when the car is parked and whether that spot becomes the
 * next drive's geofence are pure functions with their own tests; this module
 * only carries their actions out with expo-location, AsyncStorage and the
 * database. docs/PLAN_TRIPS_2026-10-02.md is the design. In short:
 *
 *   - the board's engine signal (BLE) starts a session, as before;
 *   - LEAVING the geofence around where the car was last parked starts one too,
 *     on probation, so a drive begun with the app closed still gets a route -
 *     walking away from the car records nothing;
 *   - losing the board mid-drive no longer ends the route after a flat 45
 *     minutes: it ends when the car has stopped (5 minutes without driving
 *     speed), with a 3 h backstop. Losing it while NOT driving ends it at once.
 *
 * ⚠️ AND IT STOPS. A location watcher left running is the single most effective
 * way to flatten a phone battery, and a battery monitor that does it would be
 * hard to defend. Every path ends: engine off, stopped, probation lapsed, cap.
 */

import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as DB from '../db';
import {
  HARD_CAP_MS, onEngineOff, onEngineRunning, onFix, onLinkLost, onLinkUp, onTick,
  startEngineSession, startProbationSession, type Action, type FixIn, type RouteSession, type Spot,
} from '../domain/routeSession';

/**
 * How often to take a point.
 *
 * ⚠️ DISTANCE, NOT TIME, AS THE PRIMARY GATE. A time interval records hundreds
 * of identical points at a red light and the same handful across a fast
 * stretch of motorway — the opposite of what a route wants. 25 m gives a line
 * that follows a road without recording a car park shuffle, and the 10 s
 * interval is a ceiling so a long straight still gets samples to colour.
 */
const DISTANCE_M = 25;
const INTERVAL_MS = 10_000;

/**
 * ⚠️ POINTS WORSE THAN THIS ARE DROPPED AT THE SOURCE. iOS reports a coarse
 * cell-tower fix long before GPS settles, and a 500 m error drawn as a hard
 * line through a neighbourhood is a confident lie about where somebody was.
 * Storing it and filtering later means the distance total is already wrong.
 */
const MAX_ACCURACY_M = 100;

/**
 * The backstop after the board goes quiet (build 46: routeSession's
 * HARD_CAP_MS). It used to BE the stop - a flat 45 minutes - which cut a long
 * drive short and kept a parked phone recording for 45 minutes for nothing.
 * The real stop is now "the car has stopped"; this only ends a session the
 * board never comes back to. The name is kept for its stored deadline.
 */
export const LINK_LOST_GRACE_MS = HARD_CAP_MS;

/**
 * ⚠️ THE BACKSTOP HAS TO OUTLIVE THE PROCESS, SO ITS DEADLINE IS STORED. iOS
 * persists a startLocationUpdatesAsync registration across launches and
 * relaunches the app into LOCATION_TASK to deliver fixes - with every module
 * variable, and so every timer, gone. Epoch ms; absent = no deadline. The task
 * checks it on every delivery because it is the only code guaranteed to run
 * after a relaunch (W2-054).
 */
export const LINK_LOST_DEADLINE_KEY = 'trip.linkLostDeadline';

/**
 * The background location task.
 *
 * ⚠️ watchPositionAsync IS FOREGROUND-ONLY, AND THAT IS WHY A DRIVE HAD NO
 * ROUTE. iOS suspends a JS location watcher when the app leaves the screen, so
 * the only fixes recorded were the ones taken while the phone was in the
 * driver's hand. Measured on Luke's two drives of 2026-09-28: THREE fixes in
 * total. And again on 2026-10-02 04:40: eight, in two four-second bursts -
 * "While Using" permission, so the foreground watcher was all there was.
 * startLocationUpdatesAsync hands the job to the OS, which relaunches the app
 * into this task to deliver fixes even when it is not on screen; it needs
 * "Always", which routePermission() reports and the app asks for.
 *
 * ⚠️ THE TASK CANNOT BE HANDED PARAMETERS, so the session it is recording goes
 * through AsyncStorage. A module variable would be empty on the relaunch,
 * which is exactly the case this exists to cover.
 */
export const LOCATION_TASK = 'batterybuddy-location';
/** Leaving the parked spot: the start of a drive the app was not open for. */
export const GEOFENCE_TASK = 'batterybuddy-geofence';
const ACTIVE_DEVICE_KEY = 'trip.activeDevice';
const SESSION_KEY = 'trip.session';
const PARKED_KEY = 'trip.parked';
/**
 * Whether the phone was last known INSIDE each parked spot's geofence.
 * ⚠️ EXPO REPORTS THE CURRENT STATE AS AN EVENT whenever monitoring starts -
 * every registration and every app launch (EXGeofencingTaskConsumer.m
 * didDetermineState). So opening the app away from the car arrives as an
 * "Exit". Only an Exit that follows a known "inside" is the car leaving; the
 * rest are re-statements (build 46 review).
 */
const GEOFENCE_STATE_PREFIX = 'trip.geofenceState.';
/** ⚠️ ONE KEY PER CAR, NOT ONE SHARED MAP. Expo restates every region at once
 * on each launch; two handlers read-modify-writing one map lost a car's
 * "inside", and a real departure was then ignored (second review). */
const stateKey = (deviceId: string) => GEOFENCE_STATE_PREFIX + deviceId;
/** The parked spot's geofence. iOS detects exits reliably from ~100-150 m. */
export const GEOFENCE_RADIUS_M = 150;
/** iOS monitors at most 20 regions per app. */
const MAX_REGIONS = 20;
const TICK_MS = 60_000;
/**
 * A LINKED session that hears no engine signal for this long has lost its
 * board without a drop event (a board switch, a stack that never reported):
 * it is treated as lost. The engine signal arrives twice a second while it
 * runs; engine OFF ends the drive through endDrive. Second review.
 */
const LINKED_SILENCE_MS = 5 * 60_000;
let lastEngineSignalMs = 0;

/* ---- session state: one writer at a time, cached, persisted ------------- */

let cached: RouteSession | null | undefined;      // undefined = not loaded in this process
let sub: Location.LocationSubscription | null = null;
let backgrounded = false;
let askedThisSession = false;
let askedBackgroundThisSession = false;
let tickTimer: ReturnType<typeof setInterval> | null = null;
let reconnectHook: (() => void) | null = null;

/**
 * Session reads and writes, strictly in call order. Telemetry, link changes,
 * the location task and the timer all arrive independently; an update that
 * finished after the one that followed it would resurrect a stopped session.
 */
let ops: Promise<unknown> = Promise.resolve();
function serial<T>(op: () => Promise<T>): Promise<T> {
  const run = ops.then(op, op);
  ops = run.catch(() => undefined);
  return run;
}

async function load(): Promise<RouteSession | null> {
  if (cached !== undefined) return cached;
  try {
    const raw = await AsyncStorage.getItem(SESSION_KEY);
    const parsed = raw ? JSON.parse(raw) as RouteSession : null;
    // ⚠️ A STORED SESSION IS NOT CONNECTED TO ANYTHING. It was saved by a
    // process that has died; whatever link it had died with it. Restored as
    // `linked`, onTick deferred to an engine signal that would never come and
    // the route recorded for ever (build 46 review). And one that does not
    // have the shape this build writes is dropped rather than trusted.
    cached = parsed && validSession(parsed)
      ? { ...parsed, linked: false, linkLostAtMs: parsed.linkLostAtMs ?? Date.now() }
      : null;
  } catch { cached = null; }
  if (!cached) {
    // A registration from before build 46 (or a stored session that did not
    // survive): the OS is still delivering fixes for a device it was told to
    // record, so treat it as a confirmed engine session rather than drop them.
    const legacy = await AsyncStorage.getItem(ACTIVE_DEVICE_KEY).catch(() => null);
    if (legacy) cached = { ...startEngineSession(legacy, Date.now()), linked: false, linkLostAtMs: Date.now() };
  }
  return cached;
}

function validSession(x: any): boolean {
  return x != null && typeof x.deviceId === 'string' && (x.mode === 'engine' || x.mode === 'probation')
    && typeof x.startedAtMs === 'number' && typeof x.confirmed === 'boolean' && Array.isArray(x.buffer)
    && typeof x.drivingFixes === 'number' && typeof x.linkedDrivingFixes === 'number';
}

async function save(s: RouteSession | null): Promise<void> {
  cached = s;
  try {
    if (s) {
      await AsyncStorage.setItem(SESSION_KEY, JSON.stringify(s));
      await AsyncStorage.setItem(ACTIVE_DEVICE_KEY, s.deviceId);
    } else {
      await AsyncStorage.multiRemove([SESSION_KEY, ACTIVE_DEVICE_KEY, LINK_LOST_DEADLINE_KEY]);
    }
  } catch { /* storage failure: the in-process state still governs */ }
  if (s) ensureTick(); else clearTick();
}

function ensureTick() {
  if (tickTimer) return;
  tickTimer = setInterval(() => { void tickNow(); }, TICK_MS);
  // Node (the test runner) would otherwise stay alive for this timer; React
  // Native returns a number and has nothing to unref.
  (tickTimer as unknown as { unref?: () => void }).unref?.();
}
function clearTick() {
  if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
}

async function report(code: string, e: unknown): Promise<void> {
  try {
    // Lazily: eventLog imports the database, and this module is loaded by the
    // location task before anything else may have opened it.
    const { logError } = require('./eventLog') as typeof import('./eventLog');
    logError(e, { category: 'app', severity: 'warning', code, message: 'Recording the drive\'s route failed' });
  } catch { /* nowhere left to report it */ }
}

/* ---- carrying out the decisions ----------------------------------------- */

async function record(deviceId: string, fixes: FixIn[]): Promise<void> {
  for (const f of fixes) {
    try {
      await DB.recordLocation(deviceId, {
        // ⚠️ SECONDS, MATCHING EVERY OTHER TIMESTAMP IN THIS DATABASE. The fix
        // carries milliseconds; storing those would make the join against the
        // board's log - which is in seconds - silently match nothing.
        epochS: f.epochS, lat: f.lat, lng: f.lng, accuracyM: f.accuracyM,
        // ⚠️ iOS's -1 means "no speed", not reversing (OPEN_WORK Y.3).
        speedMps: f.speedMps != null && f.speedMps >= 0 ? f.speedMps : null,
        altitudeM: f.altitudeM,
      });
    } catch { /* a dropped point must not end the drive */ }
  }
}

async function apply(deviceId: string, actions: Action[]): Promise<void> {
  for (const a of actions) {
    if (a.kind === 'record') await record(deviceId, a.fixes);
    else {
      await stopUpdates();
      if (a.park) await rememberParked(deviceId, a.park, a.arm);
    }
  }
}

async function rememberParked(deviceId: string, spot: Spot, arm: boolean): Promise<void> {
  try {
    // The parked spot is also a fix: where the drive ended and the battery rests.
    await record(deviceId, [{ epochS: spot.epochS, lat: spot.lat, lng: spot.lng, speedMps: 0, accuracyM: null, altitudeM: null }]);
    // ⚠️ ONLY AN ARMABLE PARK MOVES THE GEOFENCE. An engine run that never
    // drove (a warm-up, a bench test of the real car) or a drive the board was
    // not heard on used to overwrite the car's armed spot with armed: false,
    // switching off the next drive's start (build 46 review).
    if (!arm) return;
    const raw = await AsyncStorage.getItem(PARKED_KEY);
    const parked: Record<string, Spot & { armed: boolean }> = raw ? JSON.parse(raw) : {};
    parked[deviceId] = { ...spot, armed: true };
    await AsyncStorage.setItem(PARKED_KEY, JSON.stringify(parked));
    // A new spot: whether the phone is inside it is for the OS to determine.
    await AsyncStorage.removeItem(stateKey(deviceId));
  } catch (e) { void report('trip.park_failed', e); return; }
  await armGeofences();
}

/**
 * One geofence per car whose parked spot is ARMED (routeSession.armable: the
 * session knew it was this car). Replaces the whole set, so a car that moved
 * leaves no stale region behind. Needs "Always"; without it this does nothing
 * and the trip page says why routes are partial.
 */
export async function armGeofences(): Promise<void> {
  try {
    if ((await Location.getBackgroundPermissionsAsync()).status !== 'granted') return;
    const raw = await AsyncStorage.getItem(PARKED_KEY);
    const parked: Record<string, Spot & { armed: boolean }> = raw ? JSON.parse(raw) : {};
    const regions = Object.entries(parked)
      .filter(([, p]) => p.armed)
      .sort(([, a], [, b]) => b.epochS - a.epochS)
      .slice(0, MAX_REGIONS)
      .map(([deviceId, p]) => ({
        identifier: `park:${deviceId}`,
        latitude: p.lat, longitude: p.lng, radius: GEOFENCE_RADIUS_M,
        // Enter as well: a walk back to the car is how the next departure
        // becomes a genuine Exit (see GEOFENCE_STATE_KEY).
        notifyOnEnter: true, notifyOnExit: true,
      }));
    if (regions.length) await Location.startGeofencingAsync(GEOFENCE_TASK, regions);
    else if (await Location.hasStartedGeofencingAsync(GEOFENCE_TASK)) await Location.stopGeofencingAsync(GEOFENCE_TASK);
  } catch (e) { void report('trip.geofence_failed', e); }
}

async function startUpdates(deviceId: string, background: boolean): Promise<boolean> {
  /* ---- background first, foreground watcher as the fallback ------------- *
   * ⚠️ ONLY THE BACKGROUND PATH SURVIVES THE PHONE GOING INTO A POCKET, which
   * is where a driver's phone spends a drive. The foreground watcher is kept
   * for the case where the user declined "Always": a partial route beats none. */
  if (background) {
    try {
      await Location.startLocationUpdatesAsync(LOCATION_TASK, {
        accuracy: Location.Accuracy.Balanced,
        distanceInterval: DISTANCE_M,
        timeInterval: INTERVAL_MS,
        // ⚠️ SHOWN, NOT HIDDEN. iOS displays a blue pill while an app records
        // location in the background; suppressing it would be the wrong call
        // for a product that asks for a driver's whereabouts.
        showsBackgroundLocationIndicator: true,
        pausesUpdatesAutomatically: false,
        activityType: Location.ActivityType.AutomotiveNavigation,
      });
      backgrounded = true;
      return true;
    } catch {
      // Fall through to the watcher - a build without the entitlement, or a
      // task the OS refused, must still record what it can.
    }
  }
  try {
    sub = await Location.watchPositionAsync(
      { accuracy: Location.Accuracy.Balanced, distanceInterval: DISTANCE_M, timeInterval: INTERVAL_MS },
      (loc) => { deliver([loc]).catch((e) => { void report('trip.deliver_failed', e); }); },
    );
    return true;
  } catch (e) {
    void report('trip.start_failed', e);
    return false;
  }
}

async function stopUpdates(): Promise<void> {
  const s = sub;
  sub = null;
  try { s?.remove(); } catch { /* already gone */ }
  backgrounded = false;
  // ⚠️ WHOEVER STARTED IT. iOS restores the registration on every launch, so
  // in a relaunched process `backgrounded` is false while the OS is still
  // delivering - gating on it left location running with the blue pill on
  // after every stop made in a relaunched process (build 46 review).
  // hasStartedLocationUpdatesAsync first: stopping one not running throws.
  try {
    if (await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK)) {
      await Location.stopLocationUpdatesAsync(LOCATION_TASK);
    }
  } catch { /* already stopped */ }
}

/** Are location updates actually being delivered for a session in THIS process? */
async function updatesRunning(): Promise<boolean> {
  if (sub || backgrounded) return true;
  try { return await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK); } catch { return false; }
}

/** Fixes from either the background task or the foreground watcher. */
function deliver(locations: any[]): Promise<void> {
  return serial(async () => {
    // ⚠️ THE BACKSTOP FIRST. After a relaunch nothing else in this module knows
    // a deadline was running, so a passed one is enforced here or not at all -
    // and the fixes in this delivery are not recorded.
    let deadline: number | null = null;
    try {
      const raw = await AsyncStorage.getItem(LINK_LOST_DEADLINE_KEY);
      deadline = raw != null && Number.isFinite(Number(raw)) ? Number(raw) : null;
    } catch { /* unreadable storage: keep recording rather than guess */ }
    if (deadline != null && Date.now() >= deadline) {
      await stopUpdates();
      try { await Location.stopLocationUpdatesAsync(LOCATION_TASK); } catch { /* already stopped */ }
      await save(null);
      return;
    }
    let s = await load();
    if (!s) {
      // Fixes with no session behind them: a registration left over from a
      // stop made elsewhere. It must not keep running.
      await stopUpdates();
      return;
    }
    const deviceId = s.deviceId;
    // ⚠️ TICK FIRST. A session restored stale (stopped hours ago, never
    // ended) must end before a new driving fix can revive it (second review).
    const before = await tickSession(s, Date.now());
    if (!before) { await save(null); return; }
    s = before;
    for (const loc of locations) {
      const acc = loc?.coords?.accuracy;
      if (acc != null && acc > MAX_ACCURACY_M) continue;
      const fix: FixIn = {
        epochS: Math.floor(loc.timestamp / 1000),
        lat: loc.coords.latitude, lng: loc.coords.longitude,
        speedMps: loc.coords.speed ?? null, accuracyM: acc ?? null, altitudeM: loc.coords.altitude ?? null,
      };
      const r = onFix(s!, fix, Date.now());
      s = r.s;
      await apply(deviceId, r.actions);
    }
    await save(await tickSession(s!, Date.now()));
  });
}

/** onTick, after first treating a long-silent "linked" session as lost. */
async function tickSession(s: RouteSession, nowMs: number): Promise<RouteSession | null> {
  if (s.linked && nowMs - lastEngineSignalMs > LINKED_SILENCE_MS) {
    const lost = onLinkLost(s, nowMs);
    await apply(s.deviceId, lost.actions);
    if (!lost.s) return null;
    s = lost.s;
  }
  const t = onTick(s, nowMs);
  await apply(s.deviceId, t.actions);
  return t.s;
}

function tickNow(): Promise<void> {
  return serial(async () => {
    const s = await load();
    if (!s) { clearTick(); return; }
    await save(await tickSession(s, Date.now()));
  });
}

TaskManager.defineTask(LOCATION_TASK, async ({ data, error }: any) => {
  if (error) return;
  try { await deliver(data?.locations ?? []); } catch (e) { void report('trip.task_failed', e); }
});

/**
 * Leaving the parked spot. The app may have been closed: iOS relaunches it in
 * the background to run this. A drive begins on PROBATION - nothing is written
 * until it moves at driving speed or the board's engine signal arrives - and
 * the app tries to reach the board, which is in the car if this is a drive.
 */
TaskManager.defineTask(GEOFENCE_TASK, async ({ data, error }: any) => {
  if (error) return;
  try {
    const id: string = data?.region?.identifier ?? '';
    if (!id.startsWith('park:')) return;
    const deviceId = id.slice('park:'.length);
    const enter = data?.eventType === Location.GeofencingEventType.Enter;
    const exit = data?.eventType === Location.GeofencingEventType.Exit;
    if (!enter && !exit) return;
    // Record where the phone now is, and whether this Exit is a departure.
    let departed = false;
    try {
      departed = exit && (await AsyncStorage.getItem(stateKey(deviceId))) === 'inside';
      await AsyncStorage.setItem(stateKey(deviceId), enter ? 'inside' : 'outside');
    } catch { /* unknown state: not a departure */ }
    if (!departed) return;
    await serial(async () => {
      if (await load()) return;                         // already recording
      if ((await Location.getBackgroundPermissionsAsync()).status !== 'granted') return;
      if (!(await startUpdates(deviceId, true)) || !backgrounded) { await stopUpdates(); return; }
      await save(startProbationSession(deviceId, Date.now()));
    });
    try { reconnectHook?.(); } catch { /* the route is recording either way */ }
  } catch (e) { void report('trip.geofence_task_failed', e); }
});

/* ---- the API the rest of the app uses ----------------------------------- */

export { routePermission, type RoutePermission } from './locationPermission';

/** Lets the store try the board when a drive starts from the geofence. */
export function setReconnectHook(fn: (() => void) | null): void { reconnectHook = fn; }

/**
 * Ask once, and only when a drive has actually begun.
 *
 * ⚠️ NOT AT LAUNCH. A permission prompt on first open, before the app has
 * shown what it does, is the one most people deny — and a denial is sticky.
 */
async function ensurePermission(): Promise<{ foreground: boolean; background: boolean }> {
  const fg = await Location.getForegroundPermissionsAsync();
  let granted = fg.status === 'granted';
  // ⚠️ THIS USED TO `return true` HERE, AND THAT IS WHY NOBODY WAS EVER ASKED
  // FOR "ALWAYS": once "When in Use" was granted the background request was
  // never reached again.
  if (!granted) {
    if (!fg.canAskAgain || askedThisSession) return { foreground: false, background: false };
    askedThisSession = true;
    const { status } = await Location.requestForegroundPermissionsAsync();
    granted = status === 'granted';
    if (!granted) return { foreground: false, background: false };
  }
  let background = (await Location.getBackgroundPermissionsAsync()).status === 'granted';
  if (!background && !askedBackgroundThisSession) {
    askedBackgroundThisSession = true;
    try {
      background = (await Location.requestBackgroundPermissionsAsync()).status === 'granted';
    } catch { /* an older build without the entitlement just stays foreground */ }
  }
  return { foreground: true, background };
}

/** Are we recording right now? Synchronous: the telemetry handler asks every frame. */
export function tracking(): boolean { return sub != null || backgrounded || !!cached; }

/**
 * The board says the engine is running. Begin (or confirm) a session for this
 * device. Idempotent — called from a telemetry handler that fires several
 * times a second.
 */
export function startTracking(deviceId: string): Promise<void> {
  lastEngineSignalMs = Date.now();
  if (cached && cached.deviceId === deviceId && cached.confirmed && cached.linked) return Promise.resolve();
  return serial(async () => {
    let s = await load();
    if (s && s.deviceId === deviceId) {
      // A session already running for this car - a geofence start, or the
      // link coming back mid-drive: the engine signal confirms it.
      // ⚠️ AND MAKE SURE SOMETHING IS ACTUALLY RECORDING. A session restored
      // from storage may have outlived its watcher (a "While Using" foreground
      // watcher dies with the process); confirming it without restarting
      // updates gave the whole next drive no route (build 46 review).
      if (!(await updatesRunning())) {
        const perm = await ensurePermission();
        if (!perm.foreground || !(await startUpdates(deviceId, perm.background))) {
          await save(null);
          return;
        }
      }
      const r = onEngineRunning(s, Date.now());
      await apply(deviceId, r.actions);
      await save(r.s);
      await AsyncStorage.removeItem(LINK_LOST_DEADLINE_KEY).catch(() => {});
      return;
    }
    if (s) { await stopUpdates(); await save(null); s = null; }   // a different car
    const perm = await ensurePermission();
    if (!perm.foreground) return;
    if (!perm.background) {
      try {
        const { logEvent } = require('./eventLog') as typeof import('./eventLog');
        logEvent({ category: 'app', severity: 'warning', code: 'trip.route_permission', deviceId,
          message: 'Routes stop when the phone is locked: location is set to "While Using", not "Always"',
          windowMs: 24 * 3600_000 });
      } catch { /* the drive records what it can either way */ }
    }
    if (!(await startUpdates(deviceId, perm.background))) return;
    // A drive is starting, so the engine signal is arriving: any deadline left
    // by an earlier session would end this drive.
    await AsyncStorage.removeItem(LINK_LOST_DEADLINE_KEY).catch(() => {});
    await save(startEngineSession(deviceId, Date.now()));
  });
}

/**
 * ⚠️ EVERY BOARD SIGNAL NAMES ITS BOARD, AND ONE FOR ANOTHER BOARD IS IGNORED.
 * A phone can be connected to one board (the bench Falcon) while recording a
 * route for another (Lukesmobile, started at its geofence). The Falcon's engine
 * off must not end Lukesmobile's drive, and its link coming up must not mark
 * that session "linked" - which would switch off the stationary stop and the
 * backstop, leaving it recording for as long as the Falcon stayed connected.
 */
const otherBoard = (s: RouteSession, deviceId: string | undefined) => deviceId != null && s.deviceId !== deviceId;

/** The board says the engine stopped: the drive is over and the car is parked where the phone is. */
export function endDrive(deviceId?: string): Promise<void> {
  return serial(async () => {
    const s = await load();
    if (!s || otherBoard(s, deviceId)) return;
    const r = onEngineOff(s);
    await apply(s.deviceId, r.actions);
    await save(null);
  });
}

/**
 * The monitor went quiet. Mid-drive the route carries on and the backstop
 * deadline is stored; otherwise the drive is over now (routeSession.onLinkLost).
 *
 * Idempotent: a reconnect storm calls this repeatedly and must not move a
 * stored deadline it already granted.
 */
export function noteLinkLost(deviceId?: string): void {
  void serial(async () => {
    const s = await load();
    if (!s || otherBoard(s, deviceId)) return;
    const r = onLinkLost(s, Date.now());
    await apply(s.deviceId, r.actions);
    await save(r.s);
    if (r.s) {
      if (!(await AsyncStorage.getItem(LINK_LOST_DEADLINE_KEY).catch(() => null))) {
        await AsyncStorage.setItem(LINK_LOST_DEADLINE_KEY, String(Date.now() + LINK_LOST_GRACE_MS)).catch(() => {});
      }
    }
  });
}

/** The monitor is back, so its engine signal governs again. */
export function noteLinkUp(deviceId?: string): void {
  void serial(async () => {
    const s = await load();
    if (!s || otherBoard(s, deviceId)) return;
    await save(onLinkUp(s));
    await AsyncStorage.removeItem(LINK_LOST_DEADLINE_KEY).catch(() => {});
  });
}

/**
 * Stop recording without parking anything: the user disconnected on purpose,
 * or signed out. The drive's own end (endDrive) is the one that parks.
 */
export function stopTracking(): Promise<void> {
  return serial(async () => {
    clearTick();
    await stopUpdates();
    await save(null);
    try { await AsyncStorage.removeItem(LINK_LOST_DEADLINE_KEY); } catch { /* gone */ }
  });
}

/**
 * Sign-out: stop recording AND forget every parked spot and geofence. They are
 * this account's cars; left armed they kept relaunching the app to record
 * drives after sign-out, for whoever signed in next (build 46 review).
 */
export async function forgetRoutes(): Promise<void> {
  await stopTracking();
  try {
    const keys = (await AsyncStorage.getAllKeys()).filter((k) => k.startsWith(GEOFENCE_STATE_PREFIX));
    await AsyncStorage.multiRemove([PARKED_KEY, ...keys]);
  } catch { /* best effort */ }
  try {
    if (await Location.hasStartedGeofencingAsync(GEOFENCE_TASK)) await Location.stopGeofencingAsync(GEOFENCE_TASK);
  } catch { /* already stopped */ }
}

/**
 * A car archived: end its session if one is running, and drop its parked spot
 * and geofence - the others stay armed (second review).
 */
export async function forgetDevice(deviceId: string): Promise<void> {
  await serial(async () => {
    const s = await load();
    if (s && s.deviceId === deviceId) { await stopUpdates(); await save(null); }
  });
  try {
    const raw = await AsyncStorage.getItem(PARKED_KEY);
    const parked: Record<string, unknown> = raw ? JSON.parse(raw) : {};
    delete parked[deviceId];
    await AsyncStorage.setItem(PARKED_KEY, JSON.stringify(parked));
    await AsyncStorage.removeItem(stateKey(deviceId));
  } catch { /* best effort */ }
  await armGeofences();
}

/** Tests only: forget this process's cached session, as a relaunch would. */
export function _resetTripTrackerForTests(): void {
  cached = undefined;
  clearTick();
  sub = null;
  backgrounded = false;
}

// A relaunched process with a stored session needs its timer back.
void load().then((s) => { if (s) ensureTick(); }).catch(() => {});
