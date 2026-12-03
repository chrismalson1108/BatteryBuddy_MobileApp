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
 *   - E42: a live link to a PARKED board moves that car's geofence to where
 *     the phone is (noteParkedLink), so one unrecorded drive no longer strands
 *     it; and the tracker writes its own lifecycle to app_events ('trip').
 *   - E45: a route is written under a board only with that board's engine
 *     behind it. A geofence session that has not heard the engine HOLDS its
 *     fixes (lib/routeHolds, local table route_holds) until the engine is
 *     heard or the board's own log decides; one that hears the board say
 *     "not running" while the phone drives was the phone leaving WITHOUT the
 *     car. A bench or retired board gets no geofence and no session at all.
 *
 * ⚠️ AND IT STOPS. A location watcher left running is the single most effective
 * way to flatten a phone battery, and a battery monitor that does it would be
 * hard to defend. Every path ends: engine off, stopped, probation lapsed, cap.
 */

import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as DB from '../db';
import { askLocation, readLocation } from './permissions';
import {
  DRIVING_MPS, HARD_CAP_MS, STATIONARY_STOP_MS, hasEngineEvidence, metres, onEngineOff, onEngineRunning, onFix, onLinkLost,
  onLinkUp, onTick, startEngineSession, startProbationSession, type Action, type FixIn, type RouteSession, type Spot,
} from '../domain/routeSession';
import type { Eligibility } from '../domain/routeAttribution';
import { boardEligibility, holdIdOf, liveEligibility, liveHint, releaseHold, resolveRouteHolds } from './routeHolds';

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
 * board never returns to. The name is kept for its stored deadline.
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
let reconnectHook: ((deviceId?: string) => void) | null = null;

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

/* ---- the tracker's own diary (E42) --------------------------------------- *
 * ⚠️ "THIS PHONE RECORDED NO ROUTES" COULD ONLY BE REASONED ABOUT, NEVER READ.
 * The Silverback Corolla's drives #6-#14 had no fix, and the only way to say
 * why was to notice what was ABSENT from link_events and app_events: the
 * tracker logged its failures and nothing else. It now says when a route
 * started and why (engine signal or geofence), when it ended and with how many
 * fixes, where the trip-start geofence was armed or moved and why (a recorded
 * drive's park, or a live link), and the permission state when a start or a
 * geofence was refused. Category 'trip', a handful of rows per drive; the
 * eventLog limiter (per code and board) and the windows below keep it there.
 */
/** A refused start, or a geofence that could not be set, at most this often per board. */
const DIARY_REFUSED_WINDOW_MS = 6 * 3600_000;
/** A geofence move skipped for a poor or missing fix, at most this often per board. */
const DIARY_SKIP_WINDOW_MS = 6 * 3600_000;

function note(code: string, message: string, deviceId: string,
  opts: { detail?: string; windowMs?: number; severity?: 'info' | 'warning' } = {}): void {
  try {
    // Lazily, as report(): eventLog imports the database.
    const { logEvent } = require('./eventLog') as typeof import('./eventLog');
    logEvent({ category: 'trip', severity: opts.severity ?? 'info', code, message, deviceId,
      detail: opts.detail ?? null, windowMs: opts.windowMs });
  } catch { /* nowhere left to write it */ }
}

/** "location=always", "location=while-using precise=off", ... as lib/permissions reads it. */
async function permissionDetail(): Promise<string> {
  try {
    const { access, precise } = await readLocation();
    return `location=${access}${precise === false ? ' precise=off' : ''}`;
  } catch { return 'location=unreadable'; }
}

/**
 * A start refused. ⚠️ startTracking runs on every engine frame (2 Hz), so the
 * permission read behind the detail is gated here as well as the row being
 * rate-limited in eventLog: a refused drive must not cost two native calls a
 * frame for its whole length.
 */
const lastRefusedNoteMs = new Map<string, number>();
function noteRefused(deviceId: string, message: string, extra?: string): void {
  const now = Date.now();
  if (now - (lastRefusedNoteMs.get(deviceId) ?? -Infinity) < DIARY_REFUSED_WINDOW_MS) return;
  lastRefusedNoteMs.set(deviceId, now);
  void permissionDetail().then((perm) => note('trip.start_refused', message, deviceId, {
    severity: 'warning', windowMs: DIARY_REFUSED_WINDOW_MS, detail: extra ? `${perm} ${extra}` : perm,
  }));
}

function noteEnded(s: RouteSession, why: string, stop?: Extract<Action, { kind: 'stop' }>): void {
  const n = s.recordedFixes ?? 0;
  const minutes = Math.max(0, Math.round((Date.now() - s.startedAtMs) / 60_000));
  const engine = hasEngineEvidence(s);
  // E45: a route without the engine is held, not recorded, and the line says which.
  const what = engine || n === 0 ? 'recorded' : 'held until the board\'s log says whose they are';
  note(stop?.leftWithoutCar ? 'trip.left_without_car' : 'trip.ended',
    `Route recording ended (${why}): ${n} fix${n === 1 ? '' : 'es'} ${what}`, s.deviceId, {
      detail: [
        `started_by=${s.fromGeofence ? 'geofence' : 'engine'}`, `confirmed=${s.confirmed}`, `minutes=${minutes}`,
        `driven_while_linked=${s.drivenWhileLinked}`, `engine_heard=${engine}`,
        ...(stop?.leftWithoutCar ? ['live_hint=left_without_car'] : []),
        ...(stop ? [`parked=${stop.park ? 'yes' : 'no'}`, `geofence_moves=${stop.park && stop.arm ? 'yes' : 'no'}`,
          `verdict=${stop.verdict}`] : []),
      ].join(' '),
    });
}

/** Which of onTick's three ends this was - a label for the diary only; onTick decides. */
function tickWhy(s: RouteSession, nowMs: number): string {
  if (!s.confirmed) return 'probation lapsed: never reached driving speed';
  const quietFor = nowMs - (s.lastDriveAtMs ?? s.linkLostAtMs ?? s.startedAtMs);
  return quietFor >= STATIONARY_STOP_MS ? 'the car stopped' : 'the 3 h backstop without the board';
}

function distanceLabel(m: number): string {
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`;
}

type ParkedSpot = Spot & { armed: boolean };

function noteArmed(deviceId: string, source: 'link' | 'park', prev: ParkedSpot | undefined, spot: Spot,
  accuracyM: number | null): void {
  const moved = prev?.armed ? metres(prev, spot) : null;
  const where = source === 'link' ? 'where this phone is connected to the parked car' : 'where a recorded drive ended';
  const message = moved == null ? `Trip-start geofence armed ${where}`
    : moved <= REARM_MOVE_M ? `Trip-start geofence re-armed in place, ${where}`
    : `Trip-start geofence moved ${distanceLabel(moved)} to ${where}`;
  note('trip.geofence_armed', message, deviceId, {
    detail: [`source=${source}`, `moved_m=${moved == null ? 'none' : Math.round(moved)}`,
      ...(accuracyM != null ? [`accuracy_m=${Math.round(accuracyM)}`] : [])].join(' '),
  });
}

/* ---- carrying out the decisions ----------------------------------------- */

/**
 * Write fixes under the board - or, `holdId` given (E45: the session has not
 * heard this board's engine), aside under the session's hold, where nothing
 * shows them and nothing uploads them until the engine says they are the car's.
 */
async function record(deviceId: string, fixes: FixIn[], holdId: string | null = null): Promise<void> {
  for (const f of fixes) {
    try {
      if (holdId) {
        await DB.recordHeldLocation(holdId, deviceId, {
          epochS: f.epochS, lat: f.lat, lng: f.lng, accuracyM: f.accuracyM,
          speedMps: f.speedMps != null && f.speedMps >= 0 ? f.speedMps : null, altitudeM: f.altitudeM,
        });
        continue;
      }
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

/** The session a stop action ends, and why - for its diary line. */
interface Ending { s: RouteSession; why: string }

/**
 * What a left-without-the-car stop says in the diary (E45). A HINT: the same
 * frame comes from a running engine sagging at idle, so the hold stays pending
 * for the board's log (R-A1 review).
 */
const LEFT_WITHOUT_CAR_WHY = 'left without the car? the board said its engine was not running while the phone drove';

/**
 * Carry the actions out. Returns how many fixes were written to the route.
 * `s` is the session they came from: its hold (E45) is where held fixes go.
 */
async function apply(deviceId: string, actions: Action[], ending?: Ending, s?: RouteSession): Promise<number> {
  let written = 0;
  const from = s ?? ending?.s;
  const holdId = from ? holdIdOf(from.deviceId, from.startedAtMs) : null;
  for (const a of actions) {
    if (a.kind === 'record') {
      await record(deviceId, a.fixes, a.held ? holdId : null);
      written += a.fixes.length;
    } else if (a.kind === 'release') {
      // The engine was heard: everything held so far is this car's route.
      if (holdId) {
        try { await releaseHold(holdId, deviceId, "the board's engine was heard during the route"); }
        catch (e) { void report('trip.release_failed', e); }
      }
    } else {
      await stopUpdates();
      if (ending) noteEnded(ending.s, a.leftWithoutCar ? LEFT_WITHOUT_CAR_WHY : ending.why, a);
      const engine = from ? hasEngineEvidence(from) : true;
      if (holdId && !engine) await settleHold(deviceId, holdId, a.leftWithoutCar ? LEFT_WITHOUT_CAR_WHY : null, from);
      // A held session's parked spot is held with its route: it is where the PHONE stopped.
      if (a.park) await rememberParked(deviceId, a.park, a.arm, engine ? null : holdId);
    }
  }
  return written;
}

/**
 * A session without the engine has ended (E45): close its hold, pending. The
 * board's log decides - now, if this phone has it, or on a later sync
 * (resolveRouteHolds). `hint` (left without the car) is kept for the diary,
 * never as a verdict.
 */
async function settleHold(deviceId: string, holdId: string, hint: string | null, s?: RouteSession): Promise<void> {
  try {
    await DB.closeRouteHold(holdId, undefined, hint ? liveHint(hint) : null, s ? heardCounts(s) : null);
    void resolveRouteHolds(deviceId).catch(() => { /* left pending: the next sync decides */ });
  } catch (e) { void report('trip.hold_failed', e); }
}

/**
 * E48: what the session knew about the board, kept with its hold - the one piece of evidence only this phone has
 * (routeAttribution.judgeHeldRoute: a phone that heard the board while it drove was in the car).
 */
const heardCounts = (s: RouteSession) => ({ drivingFixes: s.drivingFixes, linkedDrivingFixes: s.linkedDrivingFixes });

/** The session with `n` more fixes counted against it (diary bookkeeping only). */
function withWritten(s: RouteSession, n: number): RouteSession {
  return n ? { ...s, recordedFixes: (s.recordedFixes ?? 0) + n } : s;
}

async function rememberParked(deviceId: string, spot: Spot, arm: boolean, holdId: string | null = null): Promise<void> {
  let prev: ParkedSpot | undefined;
  try {
    // The parked spot is also a fix: where the drive ended and the battery rests.
    await record(deviceId, [{ epochS: spot.epochS, lat: spot.lat, lng: spot.lng, speedMps: 0, accuracyM: null, altitudeM: null }], holdId);
    // ⚠️ ONLY AN ARMABLE PARK MOVES THE GEOFENCE. An engine run that never
    // drove (a warm-up, a bench test of the real car) or a drive the board was
    // not heard on used to overwrite the car's armed spot with armed: false,
    // switching off the next drive's start (build 46 review).
    if (!arm) return;
    const parked = await parkedSpots();
    prev = parked[deviceId];
    parked[deviceId] = { ...spot, armed: true };
    await AsyncStorage.setItem(PARKED_KEY, JSON.stringify(parked));
    // A new spot: whether the phone is inside it is for the OS to determine.
    await AsyncStorage.removeItem(stateKey(deviceId));
  } catch (e) { void report('trip.park_failed', e); return; }
  if (await armGeofences()) noteArmed(deviceId, 'park', prev, spot, null);
}

async function parkedSpots(): Promise<Record<string, ParkedSpot>> {
  const raw = await AsyncStorage.getItem(PARKED_KEY);
  return raw ? JSON.parse(raw) : {};
}

/* ---- which boards may have a route at all (E45) --------------------------- *
 * ⚠️ A BENCH OR RETIRED BOARD GETS NO GEOFENCE AND NO SESSION. The bench
 * chamber board 1c8f5733ce6a passed E43's `car` rule on its lifetime crank
 * counter and recorded speed-confirmed fixes on 11-12 and 11-19; the retired
 * 441d644f733a (its vehicle archived and merged on 11-05) still started
 * probation sessions on 11-16 and 11-19 from a parked spot this phone had
 * kept. routeAttribution.routeEligibility says which from the fleet's own
 * rows; unknown (nothing on this phone to say) keeps what was done before -
 * the held route still waits for the board's engine either way. Cached, as
 * startTracking asks on every engine frame (2 Hz) and a bench supply at 14 V
 * reads as an engine.
 */
const ELIGIBILITY_TTL_MS = 60_000;
const eligibilityCache = new Map<string, { atMs: number; e: Eligibility }>();

async function eligibility(deviceId: string): Promise<Eligibility> {
  const hit = eligibilityCache.get(deviceId);
  if (hit && Date.now() - hit.atMs < ELIGIBILITY_TTL_MS) return hit.e;
  const e = await boardEligibility(deviceId);
  // ⚠️ A REFUSAL IS NEVER CACHED (R-A1 review): a board whose first start has not synced yet must be asked again.
  if (e.eligible !== false) eligibilityCache.set(deviceId, { atMs: Date.now(), e }); else eligibilityCache.delete(deviceId);
  return e;
}

const NOT_A_CAR: Record<string, string> = {
  sim: 'it is the simulator',
  retired: 'the board is retired (replaced, or its vehicle archived or merged)',
  'no-vehicle': 'the board is on no vehicle',
  bench: 'the board is on the bench (an open BENCH annotation)',
  'never-started': 'the board has never recorded an engine start (a bench board)',
};
const notACar = (e: Eligibility) => NOT_A_CAR[e.why] ?? e.why;

/**
 * One geofence per car whose parked spot is ARMED (routeSession.armable: the
 * session knew it was this car). Replaces the whole set, so a car that moved
 * leaves no stale region behind. Needs "Always"; without it this does nothing
 * and the trip page says why routes are partial. E45: never for a board that
 * is not a car (see eligibility).
 */
export async function armGeofences(): Promise<boolean> {
  try {
    if ((await Location.getBackgroundPermissionsAsync()).status !== 'granted') return false;
    const parked = await parkedSpots();
    const cars = new Set<string>();
    for (const [deviceId, p] of Object.entries(parked)) {
      if (p.armed && (await eligibility(deviceId)).eligible !== false) cars.add(deviceId);
    }
    const regions = Object.entries(parked)
      .filter(([deviceId]) => cars.has(deviceId))
      .sort(([, a], [, b]) => b.epochS - a.epochS)
      .slice(0, MAX_REGIONS)
      .map(([deviceId, p]) => ({
        identifier: `park:${deviceId}`,
        latitude: p.lat, longitude: p.lng, radius: GEOFENCE_RADIUS_M,
        // Enter as well: a walk back to the car is how the next departure
        // becomes a genuine Exit (see GEOFENCE_STATE_KEY).
        notifyOnEnter: true, notifyOnExit: true,
      }));
    if (regions.length) {
      await Location.startGeofencingAsync(GEOFENCE_TASK, regions);
      return true;
    }
    if (await Location.hasStartedGeofencingAsync(GEOFENCE_TASK)) await Location.stopGeofencingAsync(GEOFENCE_TASK);
    return false;
  } catch (e) { void report('trip.geofence_failed', e); return false; }
}

/* ---- the parked spot, from a live link to the parked car (E42) ----------- *
 * ⚠️ THE GEOFENCE ONLY EVER MOVED AT THE END OF A RECORDED DRIVE, SO ONE
 * UNRECORDED DRIVE STRANDED IT. The Silverback Corolla (1c8f5733ce4a), 11-12 to
 * 11-14: drives #6-#14 had no fix, no link event and no connect attempt - the
 * app never ran during any of them. The armed spot was where an earlier drive
 * had ended; the car was parked somewhere else from then on, so no departure
 * was an Exit from the armed region, nothing woke the app, and there was no
 * link, no engine signal and no route, whatever the permissions said.
 *
 * A live BLE link says the phone is within metres of the board, and the
 * board's AT_REST flag says the car is parked. When both hold, a fresh fix is
 * that car's parked spot as surely as the end of a recorded drive - more
 * surely, since the board identity is certain - so the geofence moves there
 * and the phone is recorded as inside it: the next Exit is a departure.
 *
 * Bounded, because the store calls this on every parked telemetry frame (2 Hz):
 *   - only with "Always" (a geofence without it is never delivered);
 *   - only a fresh fix within REARM_MAX_ACCURACY_M, not moving at driving speed;
 *   - one attempt per car per REARM_EVERY_MS, at most REARM_TRIES_PER_LINK per
 *     connection, and none once it has succeeded until the link comes up again
 *     or the engine runs (the car can only move with the engine on, and while
 *     linked this phone would see it);
 *   - never while a session is recording.
 *
 * ⚠️ ONLY A BOARD KNOWN TO BE IN A CAR. A bench board on a desk must never get
 * a geofence: every departure from the desk would start a probation session
 * for it - which, confirmed by speed in the real car, takes the first minutes
 * of the real car's route until its own board is heard. E42 required this
 * phone to have armed the car after a drive. E43 (Chris: "it doesn't matter
 * who takes the phone out with that vehicle") also accepts the store's word
 * (`car`): an active vehicle's board that has recorded an engine start - so a
 * household phone that links to a car it has never driven arms that car too,
 * and every car this phone links to gets its own geofence.
 *
 * ⚠️ E45: THE STORE'S `car` WAS NOT ENOUGH. It rests on the board's lifetime
 * crank COUNTER, and the bench chamber board 1c8f5733ce6a carries one from its
 * weeks on a Camry: it got a geofence and recorded fixes on 11-12 and 11-19.
 * The fleet's own rows now have the last word (eligibility, routeAttribution
 * routeEligibility): a bench or retired board is 'not-a-car' and never armed.
 */

/** A fix less certain than this is not a parked spot. Inside the 150 m radius with room to spare. */
export const REARM_MAX_ACCURACY_M = 50;
/** iOS may answer with a cached fix: one older than this is not "where the phone is now". */
export const REARM_MAX_AGE_MS = 2 * 60_000;
/** At most one attempt (one fix) per car per this long, across connections - a reset storm reconnects every ~15 s. */
export const REARM_EVERY_MS = 10 * 60_000;
/** Attempts that did not arm (a poor fix indoors) per connection, before giving up until the next one. */
export const REARM_TRIES_PER_LINK = 3;
/** Already armed within this of the fix, with the phone known inside: nothing to move. */
export const REARM_MOVE_M = 50;
/** A one-shot fix that has not come in this long has failed. */
const REARM_FIX_TIMEOUT_MS = 30_000;
/** An Exit this soon after a link armed the region is iOS restating it (see GEOFENCE_TASK). */
export const REARM_RESTATE_MS = 60_000;

export type RearmOutcome =
  | 'armed'          // armed or moved to the phone's position, phone recorded inside
  | 'in-place'       // already armed here with the phone known inside
  | 'busy'           // a session is recording, or an attempt is already running
  | 'rate-limited'   // within REARM_EVERY_MS of the last attempt, or done for this connection
  | 'never-driven'   // no armed spot for this board on this phone (a bench board)
  | 'not-a-car'      // E45: a bench or retired board (routeAttribution.routeEligibility)
  | 'no-always'      // location is not "Always": a geofence would never be delivered
  | 'no-fix'         // no position in time
  | 'poor-fix'       // less accurate than REARM_MAX_ACCURACY_M, or not fresh
  | 'moving'         // the fix is at driving speed: not parked, whatever the flag says
  | 'failed';        // storage or the OS refused

interface RearmState { lastAttemptMs: number; tries: number; doneForLink: boolean; inFlight: boolean }
const rearm = new Map<string, RearmState>();
/** When a link last armed each car's region: the GEOFENCE_TASK's restatement guard. */
const linkArmedAt = new Map<string, number>();
/**
 * When each board was last heard saying it is parked (noteParkedLink: a live
 * link, AT_REST, engine not running). E45: an Exit from that car's geofence
 * while this is fresh is the phone leaving WITHOUT the car.
 */
const lastParkedFrameMs = new Map<string, number>();

/**
 * Every telemetry frame of a live link (the store): one that does not say
 * parked (engine running, key on, cranking, no reading yet) means the phone is
 * no longer beside a PARKED car, whatever the last parked frame said.
 */
export function noteBoardFrame(deviceId: string, parked: boolean): void {
  if (!parked) lastParkedFrameMs.delete(deviceId);
}
/** A parked frame this recent means the link is live now (frames come at 2 Hz). */
export const PARKED_LINK_LIVE_MS = 15_000;

function rearmState(deviceId: string): RearmState {
  let r = rearm.get(deviceId);
  if (!r) { r = { lastAttemptMs: -Infinity, tries: 0, doneForLink: false, inFlight: false }; rearm.set(deviceId, r); }
  return r;
}

/** A new connection, or the engine running: the next parked link may look again (REARM_EVERY_MS still applies). */
function rearmLinkReset(deviceId: string): void {
  const r = rearm.get(deviceId);
  if (r) { r.tries = 0; r.doneForLink = false; }
}

function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${what}: nothing within ${ms / 1000} s`)), ms); }),
  ]).finally(() => { if (timer) clearTimeout(timer); });
}

/**
 * This phone has a live link to `deviceId` and the board says the car is
 * parked. Called by the store's telemetry handler on every such frame; cheap
 * and synchronous until an attempt is actually due. Never throws.
 */
export function noteParkedLink(deviceId: string, opts: { car?: boolean } = {}): Promise<RearmOutcome> {
  // E45: the board is heard saying it is parked, now - whatever happens below.
  lastParkedFrameMs.set(deviceId, Date.now());
  if (tracking()) return Promise.resolve('busy');
  const r = rearmState(deviceId);
  if (r.inFlight) return Promise.resolve('busy');
  const now = Date.now();
  if (r.doneForLink || now - r.lastAttemptMs < REARM_EVERY_MS) return Promise.resolve('rate-limited');
  r.lastAttemptMs = now;
  r.inFlight = true;
  return rearmFromLink(deviceId, opts.car === true)
    .catch((e): RearmOutcome => { void report('trip.rearm_failed', e); return 'failed'; })
    .then((out) => {
      if (out !== 'busy') r.tries += 1;
      if (out === 'armed' || out === 'in-place' || out === 'never-driven' || out === 'not-a-car' || r.tries >= REARM_TRIES_PER_LINK) {
        r.doneForLink = true;
      }
      return out;
    })
    .finally(() => { r.inFlight = false; });
}

async function rearmFromLink(deviceId: string, car: boolean): Promise<RearmOutcome> {
  if (!car && !(await parkedSpots())[deviceId]?.armed) return 'never-driven';
  // E45: the store's `car` (an active vehicle's board with a crank COUNTER above 0) is not enough - a bench board
  // that once rode in a car has one. Not a car by the fleet's own rows: no geofence.
  if ((await eligibility(deviceId)).eligible === false) return 'not-a-car';
  if ((await Location.getBackgroundPermissionsAsync()).status !== 'granted') {
    note('trip.geofence_refused',
      'The trip-start geofence cannot follow the car: location is not "Always" for BatteryBuddy, so a drive begun with the app closed records no route',
      deviceId, { detail: await permissionDetail(), windowMs: DIARY_REFUSED_WINDOW_MS });
    return 'no-always';
  }
  let loc: Location.LocationObject;
  try {
    // ⚠️ A FRESH FIX, NOT THE LAST KNOWN ONE. The last known position may be
    // from before the walk to the car; the link proves where the phone is NOW.
    loc = await within(Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }), REARM_FIX_TIMEOUT_MS, 'position');
  } catch (e) {
    note('trip.geofence_skipped', 'The trip-start geofence was not moved: the phone could not get a position', deviceId,
      { detail: e instanceof Error ? e.message : String(e), windowMs: DIARY_SKIP_WINDOW_MS });
    return 'no-fix';
  }
  const acc = loc?.coords?.accuracy;
  const ageMs = Date.now() - (loc?.timestamp ?? 0);
  if (acc == null || !Number.isFinite(acc) || acc > REARM_MAX_ACCURACY_M || ageMs > REARM_MAX_AGE_MS) {
    note('trip.geofence_skipped', 'The trip-start geofence was not moved: the position was too uncertain to be the parked spot',
      deviceId, {
        detail: `accuracy_m=${acc == null ? 'none' : Math.round(acc)} age_s=${Math.round(ageMs / 1000)} limit_m=${REARM_MAX_ACCURACY_M} ${await permissionDetail()}`,
        windowMs: DIARY_SKIP_WINDOW_MS,
      });
    return 'poor-fix';
  }
  // ⚠️ THE FLAG IS THE BOARD'S CLASSIFICATION; THE FIX IS A SECOND OPINION. A
  // 0.22-0.27 board calls anything at or under 13.2 V "at rest", which a
  // running car with a weak alternator can be. Moving at driving speed is not
  // a parked spot, whatever the flag says.
  if (loc.coords.speed != null && loc.coords.speed >= DRIVING_MPS) return 'moving';
  const spot: Spot = { epochS: Math.floor(loc.timestamp / 1000), lat: loc.coords.latitude, lng: loc.coords.longitude };
  return serial(async (): Promise<RearmOutcome> => {
    // The fix took seconds: a drive may have begun meanwhile, and its own end parks.
    if (await load()) return 'busy';
    const parked = await parkedSpots();
    const prev = parked[deviceId];
    if (!prev?.armed && !car) return 'never-driven';
    const inside = (await AsyncStorage.getItem(stateKey(deviceId))) === 'inside';
    const registered = await Location.hasStartedGeofencingAsync(GEOFENCE_TASK).catch(() => false);
    if (prev?.armed && metres(prev, spot) <= REARM_MOVE_M && inside && registered) return 'in-place';
    parked[deviceId] = { ...spot, armed: true };
    await AsyncStorage.setItem(PARKED_KEY, JSON.stringify(parked));
    // ⚠️ INSIDE, FROM PROOF - WRITTEN BEFORE THE REGION IS REGISTERED. The link
    // puts the phone at the car, so the next Exit is the car (or the phone)
    // leaving: a departure. rememberParked leaves this to iOS's restatement
    // instead, because a drive's end is only where the phone last was. Before
    // registering, so the restatement that registering triggers lands after
    // it; an "outside" restatement in the next REARM_RESTATE_MS is not taken
    // as a departure (GEOFENCE_TASK).
    await AsyncStorage.setItem(stateKey(deviceId), 'inside');
    linkArmedAt.set(deviceId, Date.now());
    if (!(await armGeofences())) return 'failed';
    noteArmed(deviceId, 'link', prev, spot, acc);
    return 'armed';
  });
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
      const gone = await load().catch(() => null);
      if (gone) noteEnded(gone, 'the 3 h backstop without the board');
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
      s = withWritten(r.s, await apply(deviceId, r.actions, undefined, r.s));
    }
    await save(await tickSession(s!, Date.now()));
  });
}

/** onTick, after first treating a long-silent "linked" session as lost. */
async function tickSession(s: RouteSession, nowMs: number): Promise<RouteSession | null> {
  if (s.linked && nowMs - lastEngineSignalMs > LINKED_SILENCE_MS) {
    const lost = onLinkLost(s, nowMs);
    await apply(s.deviceId, lost.actions, { s, why: 'the board went silent while not driving' });
    if (!lost.s) return null;
    s = lost.s;
  }
  const t = onTick(s, nowMs);
  await apply(s.deviceId, t.actions, { s, why: tickWhy(s, nowMs) });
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
      // ⚠️ AN EXIT RIGHT AFTER A LINK ARMED THIS REGION IS iOS RESTATING IT, NOT
      // THE CAR LEAVING. Registering restates every region (requestStateForRegion
      // in EXGeofencingTaskConsumer.m); noteParkedLink has just written 'inside'
      // from proof - a live link to the parked board - so an "outside" verdict
      // seconds later is iOS's estimate disagreeing, and must not start a
      // probation session. A real departure in that minute is covered by the
      // link itself: the engine signal starts the route (E42).
      const restated = exit && Date.now() - (linkArmedAt.get(deviceId) ?? -Infinity) < REARM_RESTATE_MS;
      departed = exit && !restated && (await AsyncStorage.getItem(stateKey(deviceId))) === 'inside';
      await AsyncStorage.setItem(stateKey(deviceId), enter ? 'inside' : 'outside');
    } catch { /* unknown state: not a departure */ }
    if (!departed) return;
    // ⚠️ E45: THE PHONE IS LEAVING, NOT NECESSARILY THE CAR. Linked to this car's
    // board right now and the board says it is parked: whatever the phone is
    // in, it is not this car. Nothing is started.
    if (Date.now() - (lastParkedFrameMs.get(deviceId) ?? -Infinity) <= PARKED_LINK_LIVE_MS) {
      note('trip.left_without_car',
        'The phone left the car\'s parked spot while connected to it, and the board says the car is parked: no route was started for this car',
        deviceId, { windowMs: 10 * 60_000 });
      return;
    }
    // ⚠️ E45: AND A BENCH OR RETIRED BOARD HAS NO DRIVES. Its region is dropped as well.
    const e = await eligibility(deviceId);
    if (e.eligible === false) {
      note('trip.start_refused', `The phone left a parked spot kept for this board, but ${notACar(e)}: no route was started`,
        deviceId, { severity: 'info', windowMs: DIARY_REFUSED_WINDOW_MS, detail: `eligibility=${e.why}` });
      await armGeofences();
      return;
    }
    let started = false;
    await serial(async () => {
      if (await load()) return;                         // already recording
      if ((await Location.getBackgroundPermissionsAsync()).status !== 'granted') {
        noteRefused(deviceId, 'The phone left the car\'s parked spot, but location is not "Always", so no route was started');
        return;
      }
      if (!(await startUpdates(deviceId, true)) || !backgrounded) {
        await stopUpdates();
        noteRefused(deviceId, 'The phone left the car\'s parked spot, but background location could not be started');
        return;
      }
      await save(startProbationSession(deviceId, Date.now()));
      started = true;
    });
    if (started) {
      note('trip.started_geofence', 'Route recording started on probation: the phone left the car\'s parked spot', deviceId,
        { windowMs: 2 * 60_000 });
    }
    // E43: the car's board is named, so the store can point its standing connection request at THIS car.
    try { reconnectHook?.(deviceId); } catch { /* the route is recording either way */ }
  } catch (e) { void report('trip.geofence_task_failed', e); }
});

/* ---- the API the rest of the app uses ----------------------------------- */

export { routePermission, type RoutePermission } from './permissions';

/**
 * Lets the store try the board when the phone crosses a car's geofence (a
 * departure, or a walk back to it), with that car's board id (E43).
 */
export function setReconnectHook(fn: ((deviceId?: string) => void) | null): void { reconnectHook = fn; }

/**
 * Each car whose parked spot this phone has ARMED (a drive it recorded, or a
 * parked link - E42), with when: epoch seconds by board id. E43's standing
 * connection request goes to the newest - "the car this phone drives". Never
 * throws; unreadable storage reads as none.
 */
export async function armedParkedEpochs(): Promise<Record<string, number>> {
  try {
    const out: Record<string, number> = {};
    for (const [deviceId, p] of Object.entries(await parkedSpots())) {
      if (p?.armed && typeof p.epochS === 'number') out[deviceId] = p.epochS;
    }
    return out;
  } catch { return {}; }
}

/** The board of the route being recorded, if this process knows of one. Synchronous, like tracking(). */
export function sessionDeviceId(): string | null { return cached?.deviceId ?? null; }


/** A session ended by the app, not by the drive (E45): its hold is closed pending, for the board's log to decide. */
async function closeHeld(s: RouteSession): Promise<void> {
  if (hasEngineEvidence(s)) return;
  try { await DB.closeRouteHold(holdIdOf(s.deviceId, s.startedAtMs), undefined, null, heardCounts(s)); } catch { /* left open: decided once closed */ }
}

/**
 * Ask once per process, when a drive has actually begun.
 *
 * ⚠️ NOT AT LAUNCH. A permission prompt on first open, before the app has
 * shown what it does, is the one most people deny — and a denial is sticky.
 * E41: the app now also asks once there is a reason - a vehicle with a monitor
 * (lib/permissions askOnceThereIsAReason) - and every "allow" control asks
 * through lib/permissions; this stays as the fallback for a drive that begins
 * with location still undecided. The When-In-Use-then-Always logic itself is
 * lib/permissions askLocation, shared with those.
 */
function ensurePermission(): Promise<{ foreground: boolean; background: boolean }> {
  return askLocation({
    mayAskForeground: () => {
      if (askedThisSession) return false;
      askedThisSession = true;
      return true;
    },
    mayAskBackground: () => {
      if (askedBackgroundThisSession) return false;
      askedBackgroundThisSession = true;
      return true;
    },
  });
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
  // The car may move on this engine run: its parked spot is worth checking again afterwards.
  rearmLinkReset(deviceId);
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
          noteRefused(deviceId, 'The engine is running but the route could not be resumed: location was refused',
            `fixes_so_far=${s.recordedFixes ?? 0}`);
          await save(null);
          return;
        }
      }
      const r = onEngineRunning(s, Date.now());
      await save(withWritten(r.s, await apply(deviceId, r.actions, undefined, s)));
      await AsyncStorage.removeItem(LINK_LOST_DEADLINE_KEY).catch(() => {});
      return;
    }
    // ⚠️ E45: A BENCH SUPPLY AT 14 V READS AS AN ENGINE. A board the fleet's own
    // rows say is not a car (retired, on no vehicle, an open BENCH annotation)
    // starts no route - and does not end a car's either. "Never started" does
    // not refuse here: this ENGINE_RUNNING frame is itself a start, and a newly
    // installed board's first crank may not be on the phone yet (R-A1 review).
    // Asked every time, never cached.
    const e = await liveEligibility(deviceId);
    if (e.eligible === false) {
      noteRefused(deviceId, `The board says its engine is running, but ${notACar(e)}: no route is recorded for it`,
        `eligibility=${e.why}`);
      return;
    }
    if (s) {                                                       // a different car
      noteEnded(s, 'another board\'s engine started');
      await closeHeld(s);                                         // its held route, for its own board's log to decide
      await stopUpdates(); await save(null); s = null;
    }
    const perm = await ensurePermission();
    if (!perm.foreground) {
      noteRefused(deviceId, 'A drive began, but location is not allowed for BatteryBuddy, so no route is being recorded');
      return;
    }
    if (!perm.background) {
      try {
        const { logEvent } = require('./eventLog') as typeof import('./eventLog');
        logEvent({ category: 'app', severity: 'warning', code: 'trip.route_permission', deviceId,
          message: 'Routes stop when the phone is locked: location is set to "While Using", not "Always"',
          windowMs: 24 * 3600_000 });
      } catch { /* the drive records what it can either way */ }
    }
    if (!(await startUpdates(deviceId, perm.background))) {
      noteRefused(deviceId, 'A drive began, but location updates could not be started, so no route is being recorded');
      return;
    }
    // A drive is starting, so the engine signal is arriving: any deadline left
    // by an earlier session would end this drive.
    await AsyncStorage.removeItem(LINK_LOST_DEADLINE_KEY).catch(() => {});
    await save(startEngineSession(deviceId, Date.now()));
    note('trip.started_engine', perm.background
      ? 'Route recording started: the board says the engine is running'
      : 'Route recording started in the foreground only: the board says the engine is running, location is "While Using"',
    deviceId, { detail: `location=${perm.background ? 'always' : 'while-using'}`, windowMs: 2 * 60_000 });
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
    const r = onEngineOff(s, Date.now());
    await apply(s.deviceId, r.actions, { s, why: 'the board said the engine stopped' });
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
  // E45: no longer linked, so no longer "beside the parked car" (the GEOFENCE_TASK's left-without-the-car test).
  if (deviceId) lastParkedFrameMs.delete(deviceId); else lastParkedFrameMs.clear();
  void serial(async () => {
    const s = await load();
    if (!s || otherBoard(s, deviceId)) return;
    const r = onLinkLost(s, Date.now());
    await apply(s.deviceId, r.actions, { s, why: 'the board was lost while not driving' });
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
  // A new connection: the parked spot is worth one more look (noteParkedLink).
  if (deviceId) rearmLinkReset(deviceId);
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
    const s = await load().catch(() => null);
    if (s) noteEnded(s, 'stopped by the app: a deliberate disconnect, an archived car or sign-out');
    if (s) await closeHeld(s);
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
  rearm.clear();
  linkArmedAt.clear();
  eligibilityCache.clear();
  lastParkedFrameMs.clear();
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
    if (s && s.deviceId === deviceId) {
      noteEnded(s, 'the car was archived');
      await closeHeld(s);
      await stopUpdates(); await save(null);
    }
  });
  rearm.delete(deviceId);
  linkArmedAt.delete(deviceId);
  eligibilityCache.delete(deviceId);
  lastParkedFrameMs.delete(deviceId);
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
  rearm.clear();
  linkArmedAt.clear();
  lastRefusedNoteMs.clear();
  eligibilityCache.clear();
  lastParkedFrameMs.clear();
}

// A relaunched process with a stored session needs its timer back.
void load().then((s) => { if (s) ensureTick(); }).catch(() => {});
