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
import { AppState } from 'react-native';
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
const LINK_LOST_GRACE_MS = 45 * 60_000;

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
 * The monitor went quiet. Keep the route, but arm the stop we no longer have.
 *
 * Idempotent: a reconnect storm calls this repeatedly and must not shorten the
 * grace it already granted.
 */
export function noteLinkLost(): void {
  if (!sub || graceTimer) return;
  graceTimer = setTimeout(() => { graceTimer = null; void stopTracking(); }, LINK_LOST_GRACE_MS);
}

/** The monitor is back, so its engine signal governs again. */
export function noteLinkUp(): void { clearGrace(); }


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
/**
 * ⚠️ iOS NEVER SHOWS A PERMISSION SHEET TO AN APP THAT IS NOT ON SCREEN, and
 * the only caller is the telemetry handler on ENGINE_RUNNING - which, for a
 * driver who pocketed the phone before turning the key, fires with the app in
 * the background. The request resolved without a prompt, the once-per-session
 * flag was spent on it anyway, and "Always" was never offered for the rest of
 * the session. So a request is only made while the app is active, and the
 * flag is only spent on a request the user could actually have seen.
 */
function canPrompt(): boolean {
  return AppState.currentState === 'active';
}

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
    if (!fg.canAskAgain || askedThisSession || !canPrompt()) return { foreground: false, background: false };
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
  if (!background && !askedBackgroundThisSession && canPrompt()) {
    askedBackgroundThisSession = true;
    try {
      background = (await Location.requestBackgroundPermissionsAsync()).status === 'granted';
    } catch { /* an older build without the entitlement just stays foreground */ }
  }
  return { foreground: true, background };
}

/**
 * Coming back on screen mid-drive is the moment "Always" can actually be asked.
 *
 * ⚠️ startTracking RETURNS EARLY WHILE A WATCHER IS RUNNING, so a drive that
 * began with the phone in a pocket - foreground permission held, background
 * request impossible - would stay on the foreground-only watcher even after
 * the driver opened the app. That watcher is the one iOS suspends in a pocket.
 * On becoming active, offer "Always" and, if granted, hand the rest of the
 * drive to the background task.
 */
export async function upgradeToBackground(): Promise<void> {
  if (!sub || backgrounded || !activeDevice) return;
  const deviceId = activeDevice;
  const perm = await ensurePermission();
  if (!perm.background || sub == null || activeDevice !== deviceId) return;
  await stopTracking();
  await startTracking(deviceId);
}

AppState.addEventListener?.('change', (state) => {
  if (state === 'active') void upgradeToBackground();
});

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
}
