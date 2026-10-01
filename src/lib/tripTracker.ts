/**
 * Recording where the car went, while it is going there.
 *
 * ⚠️ THE ONLY PART OF A TRIP THAT CANNOT BE DERIVED AFTERWARDS. Everything
 * else on the drive page comes out of the board's own log, which is recorded
 * whether or not anyone is listening. The phone has the only GPS, so the route
 * has to be captured live — and that asymmetry is the whole design constraint:
 * a drive with the phone left at home is still a trip, just without a route.
 *
 * ⚠️ IT FOLLOWS THE ENGINE, NOT THE APP. Starting the watcher when the Trips
 * page opens would record a walk around a car park and miss the motorway. The
 * trigger is the monitor's own telemetry saying the engine is running, which is
 * the same fact the trip derivation uses later, so the route and the trip agree
 * about when the drive was.
 *
 * ⚠️ AND IT STOPS. A location watcher left running is the single most effective
 * way to flatten a phone battery, and a battery monitor that does it would be
 * hard to defend. Engine off, watcher off.
 */

import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as DB from '../db';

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
 * How long the route keeps recording after the monitor goes quiet.
 *
 * ⚠️ THE ENGINE SIGNAL IS THE ONLY STOP CONDITION, AND IT ARRIVES OVER THE
 * RADIO THAT JUST DROPPED. "Engine off, watcher off" is right while the board
 * is audible; the moment it is not, the watcher has nothing left to tell it
 * when to stop, so it would either run until the app dies or - as it did
 * before this - be stopped at the drop and end the route in the middle of a
 * drive. Neither is acceptable, so the link-lost case gets its own bounded
 * grace: keep recording, because the car is almost certainly still moving, and
 * give up after this long rather than never.
 *
 * ⚠️ 45 MINUTES IS A COMPROMISE AGAINST THE PHONE'S BATTERY, not a measured
 * figure. Long enough to cover the drive home from most places the board can
 * be lost, short enough that a phone left in a parked car does not track all
 * day. If it ever needs to be longer it should be driven by movement, not by
 * raising the number.
 */
export const LINK_LOST_GRACE_MS = 45 * 60_000;

/**
 * ⚠️ THE GRACE HAS TO OUTLIVE THE PROCESS, SO ITS DEADLINE IS STORED. iOS
 * persists a startLocationUpdatesAsync registration across launches and
 * relaunches the app into LOCATION_TASK to deliver fixes - with every module
 * variable, and so the setTimeout below, gone. Epoch ms; absent = no grace
 * running. The task checks it on every delivery because it is the only code
 * guaranteed to run after a relaunch (W2-054).
 */
export const LINK_LOST_DEADLINE_KEY = 'trip.linkLostDeadline';

/**
 * The background location task.
 *
 * ⚠️ watchPositionAsync IS FOREGROUND-ONLY, AND THAT IS WHY A DRIVE HAD NO
 * ROUTE. iOS suspends a JS location watcher when the app leaves the screen, so
 * the only fixes recorded were the ones taken while the phone was in the
 * driver's hand. Measured on Luke's two drives of 2026-09-28: THREE fixes in
 * total - one at 19:45:01 and two at 20:04:18-19 - each within seconds of
 * tracking starting and each at walking pace or slower. Everything after the
 * phone went into a pocket is missing, which is the whole drive.
 *
 * startLocationUpdatesAsync hands the job to the OS, which relaunches the app
 * into this task to deliver fixes even when it is not on screen. That is what
 * UIBackgroundModes: ['location'] and the plugin's
 * isIosBackgroundLocationEnabled were already configured for; nothing ever used
 * them.
 *
 * ⚠️ THE TASK CANNOT BE HANDED PARAMETERS, so the device it is recording for
 * goes through AsyncStorage. A module variable would be empty on the relaunch,
 * which is exactly the case this exists to cover.
 */
export const LOCATION_TASK = 'batterybuddy-location';
const ACTIVE_DEVICE_KEY = 'trip.activeDevice';

TaskManager.defineTask(LOCATION_TASK, async ({ data, error }: any) => {
  if (error) return;
  // ⚠️ THE DEADLINE FIRST. After a relaunch nothing else in this module knows a
  // grace was running, so a passed deadline is enforced here or not at all -
  // and the fixes in this delivery are not recorded, because they were taken
  // after the drive was deemed over.
  let deadline: number | null = null;
  try {
    const raw = await AsyncStorage.getItem(LINK_LOST_DEADLINE_KEY);
    deadline = raw != null && Number.isFinite(Number(raw)) ? Number(raw) : null;
  } catch { /* unreadable storage: keep recording rather than guess */ }
  if (deadline != null && Date.now() >= deadline) {
    // stopTracking resets this process's state (so a later startTracking is
    // not short-circuited by a stale `backgrounded`) and clears both keys;
    // the explicit stop covers a relaunch, where `backgrounded` is false and
    // stopTracking would not touch the OS registration.
    await stopTracking();
    try { await Location.stopLocationUpdatesAsync(LOCATION_TASK); } catch { /* already stopped */ }
    return;
  }
  const deviceId = await AsyncStorage.getItem(ACTIVE_DEVICE_KEY);
  if (!deviceId) return;
  for (const loc of (data?.locations ?? [])) {
    const acc = loc.coords?.accuracy;
    if (acc != null && acc > MAX_ACCURACY_M) continue;
    try {
      await DB.recordLocation(deviceId, {
        epochS: Math.floor(loc.timestamp / 1000),
        lat: loc.coords.latitude,
        lng: loc.coords.longitude,
        accuracyM: acc ?? null,
        speedMps: loc.coords.speed ?? null,
        altitudeM: loc.coords.altitude ?? null,
      });
    } catch { /* a dropped fix must not kill the task */ }
  }
});

let sub: Location.LocationSubscription | null = null;
let activeDevice: string | null = null;
let askedThisSession = false;
let askedBackgroundThisSession = false;
let backgrounded = false;
let graceTimer: ReturnType<typeof setTimeout> | null = null;

function clearGrace() {
  if (graceTimer) { clearTimeout(graceTimer); graceTimer = null; }
}

/**
 * Stored-deadline writes, run strictly in call order. noteLinkLost and
 * noteLinkUp are synchronous and fire in bursts during a reconnect storm; an
 * arm that finished after the clear that followed it would leave a deadline
 * behind on a live link, and the task would end a drive that never lost its
 * board.
 */
let deadlineOps: Promise<void> = Promise.resolve();
function queueDeadline(op: () => Promise<void>): Promise<void> {
  deadlineOps = deadlineOps.then(op).catch(() => { /* storage failure: the JS timer still runs */ });
  return deadlineOps;
}
const clearDeadline = () => queueDeadline(() => AsyncStorage.removeItem(LINK_LOST_DEADLINE_KEY));

/**
 * The monitor went quiet. Keep the route, but arm the stop we no longer have.
 *
 * Idempotent: a reconnect storm calls this repeatedly and must not shorten the
 * grace it already granted - nor extend it, so a stored deadline is kept.
 *
 * ⚠️ `!sub && !backgrounded`, MATCHING tracking(). The guard used to be
 * `!sub` alone, and `sub` is only the FOREGROUND watcher: on the background
 * path - the one "Always" selects, and the one that keeps recording with the
 * phone in a pocket - this returned without arming anything, so background
 * GPS had no terminator after a link loss (W2-054).
 */
export function noteLinkLost(): void {
  if ((!sub && !backgrounded) || graceTimer) return;
  graceTimer = setTimeout(() => { graceTimer = null; void stopTracking(); }, LINK_LOST_GRACE_MS);
  void queueDeadline(async () => {
    if (await AsyncStorage.getItem(LINK_LOST_DEADLINE_KEY)) return;
    await AsyncStorage.setItem(LINK_LOST_DEADLINE_KEY, String(Date.now() + LINK_LOST_GRACE_MS));
  });
}

/** The monitor is back, so its engine signal governs again. */
export function noteLinkUp(): void {
  clearGrace();
  void clearDeadline();
}


/** Has the user granted foreground location? Never prompts. */
export async function locationGranted(): Promise<boolean> {
  const { status } = await Location.getForegroundPermissionsAsync();
  return status === 'granted';
}

/**
 * Ask once, and only when a drive has actually begun.
 *
 * ⚠️ NOT AT LAUNCH. A permission prompt on first open, before the app has
 * shown what it does, is the one most people deny — and a denial is sticky.
 * Asked at the moment the engine starts, the reason is on screen behind it.
 */
async function ensurePermission(): Promise<{ foreground: boolean; background: boolean }> {
  const fg = await Location.getForegroundPermissionsAsync();
  let granted = fg.status === 'granted';

  // ⚠️ THIS USED TO `return true` HERE, AND THAT IS WHY NOBODY WAS EVER ASKED
  // FOR "ALWAYS". Once "When in Use" was granted the function short-circuited
  // before reaching the background request, so a user who allowed location on
  // the very first drive could never be offered background tracking again - by
  // any route in the app. The permission the product needs was unreachable
  // after the first tap.
  if (!granted) {
    if (!fg.canAskAgain || askedThisSession) return { foreground: false, background: false };
    askedThisSession = true;
    const { status } = await Location.requestForegroundPermissionsAsync();
    granted = status === 'granted';
    if (!granted) return { foreground: false, background: false };
  }

  // ⚠️ ASKED SEPARATELY, AND REFUSAL IS NOT FATAL. iOS only offers "Always"
  // after "When in Use" is held, and it only offers it ONCE - so this is asked
  // when a drive has actually begun, with the reason visible behind the sheet,
  // rather than at launch where it is reflexively denied.
  let background = (await Location.getBackgroundPermissionsAsync()).status === 'granted';
  if (!background && !askedBackgroundThisSession) {
    askedBackgroundThisSession = true;
    try {
      background = (await Location.requestBackgroundPermissionsAsync()).status === 'granted';
    } catch { /* an older build without the entitlement just stays foreground */ }
  }
  return { foreground: true, background };
}

/** Are we recording right now? */
export function tracking(): boolean { return sub != null || backgrounded; }

/**
 * Begin recording for this device. Idempotent — called from a telemetry
 * handler that fires several times a second.
 */
export async function startTracking(deviceId: string): Promise<void> {
  if (sub && activeDevice === deviceId) return;
  if (backgrounded && activeDevice === deviceId) return;
  if (sub || backgrounded) await stopTracking();

  const perm = await ensurePermission();
  if (!perm.foreground) return;

  activeDevice = deviceId;
  // The background task cannot be handed parameters, so it reads this.
  await AsyncStorage.setItem(ACTIVE_DEVICE_KEY, deviceId).catch(() => {});
  // A drive is starting, so the engine signal is arriving: any deadline left
  // by an earlier session (a relaunch that never delivered a fix) is stale and
  // would end this drive.
  await clearDeadline();

  /* ---- background first, foreground watcher as the fallback ------------- *
   * ⚠️ ONLY THE BACKGROUND PATH SURVIVES THE PHONE GOING INTO A POCKET, which
   * is where a driver's phone spends a drive. With "When in Use" alone iOS
   * suspends the watcher on backgrounding and the route stops - Luke's two
   * drives produced three fixes between them, all within seconds of tracking
   * starting. The foreground watcher is kept for the case where the user
   * declined "Always": a partial route beats none. */
  if (perm.background) {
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
      return;
    } catch {
      // Fall through to the watcher - a build without the entitlement, or a
      // task the OS refused, must still record what it can.
    }
  }

  sub = await Location.watchPositionAsync(
    {
      accuracy: Location.Accuracy.Balanced,
      distanceInterval: DISTANCE_M,
      timeInterval: INTERVAL_MS,
    },
    (loc) => {
      const acc = loc.coords.accuracy;
      if (acc != null && acc > MAX_ACCURACY_M) return;
      void DB.recordLocation(deviceId, {
        // ⚠️ SECONDS, MATCHING EVERY OTHER TIMESTAMP IN THIS DATABASE. The fix
        // carries milliseconds; storing those here would make the join against
        // the board's log — which is in seconds — silently match nothing.
        epochS: Math.floor(loc.timestamp / 1000),
        lat: loc.coords.latitude,
        lng: loc.coords.longitude,
        accuracyM: acc ?? null,
        speedMps: loc.coords.speed ?? null,
        altitudeM: loc.coords.altitude ?? null,
      }).catch(() => { /* a dropped point is not worth failing a drive over */ });
    },
  );
}

export async function stopTracking(): Promise<void> {
  clearGrace();
  const s = sub;
  sub = null;
  activeDevice = null;
  try { s?.remove(); } catch { /* already gone */ }
  if (backgrounded) {
    backgrounded = false;
    // ⚠️ hasStartedLocationUpdatesAsync FIRST. Stopping a task that is not
    // running throws on iOS, and this is reached from disconnect() on paths
    // where the background updates were never started.
    try {
      if (await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK)) {
        await Location.stopLocationUpdatesAsync(LOCATION_TASK);
      }
    } catch { /* already stopped */ }
  }
  await AsyncStorage.removeItem(ACTIVE_DEVICE_KEY).catch(() => {});
  await clearDeadline();
}
