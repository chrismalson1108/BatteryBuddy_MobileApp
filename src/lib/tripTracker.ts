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

let sub: Location.LocationSubscription | null = null;
let activeDevice: string | null = null;
let askedThisSession = false;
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
async function ensurePermission(): Promise<boolean> {
  const existing = await Location.getForegroundPermissionsAsync();
  if (existing.status === 'granted') return true;
  if (!existing.canAskAgain || askedThisSession) return false;
  askedThisSession = true;
  const { status } = await Location.requestForegroundPermissionsAsync();
  if (status !== 'granted') return false;

  // ⚠️ BACKGROUND IS REQUESTED SEPARATELY AND ITS REFUSAL IS NOT FATAL. iOS
  // only offers "Always" after "When in Use" has been granted, and a driver's
  // phone is in a pocket for most of a drive. Without it the route is whatever
  // was captured with the screen on, which is worth having.
  try { await Location.requestBackgroundPermissionsAsync(); } catch { /* fine */ }
  return true;
}

/** Are we recording right now? */
export function tracking(): boolean { return sub != null; }

/**
 * Begin recording for this device. Idempotent — called from a telemetry
 * handler that fires several times a second.
 */
export async function startTracking(deviceId: string): Promise<void> {
  if (sub && activeDevice === deviceId) return;
  if (sub) await stopTracking();
  if (!(await ensurePermission())) return;

  activeDevice = deviceId;
  sub = await Location.watchPositionAsync(
    {
      accuracy: Location.Accuracy.Balanced,   // ~100 m class, which is plenty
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
}
