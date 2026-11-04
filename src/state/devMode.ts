import type { DiscoveredDevice } from '../device/transport';

/**
 * Developer Mode's hidden unlock: seven taps on the app version in Settings >
 * About, the usual hidden-debug-menu convention. There is no feature-flag
 * scaffold in the app; this is the minimal default, and a visible toggle can
 * replace it.
 *
 * Kept for the running session only - a relaunch hides the row again, so a
 * phone handed to someone else does not show bench calibration controls.
 */
export const DEV_UNLOCK_TAPS = 7;
/** Taps further apart than this start the count again. */
export const DEV_TAP_WINDOW_MS = 1500;

let unlocked = false;
let taps = 0;
let lastTapMs = 0;

export function devModeUnlocked(): boolean { return unlocked; }

/** Count one tap; true when this tap unlocked it. */
export function tapForDevMode(nowMs: number = Date.now()): boolean {
  if (unlocked) return false;
  taps = nowMs - lastTapMs > DEV_TAP_WINDOW_MS ? 1 : taps + 1;
  lastTapMs = nowMs;
  if (taps >= DEV_UNLOCK_TAPS) { unlocked = true; return true; }
  return false;
}

/** For tests. */
export function resetDevMode(): void { unlocked = false; taps = 0; lastTapMs = 0; benchBoard = null; }

/**
 * The board last paired through Developer Mode, kept for this session only (as
 * the unlock is). A bench board has no vehicle, so it is not in the fleet and
 * the automatic reconnect (autoConnectNearby walks the fleet) never tries it:
 * after a drop the only way back used to be a fresh scan and another tap on
 * its row. /developer's Reconnect connects to this directly.
 */
let benchBoard: DiscoveredDevice | null = null;
export function rememberBenchBoard(d: DiscoveredDevice): void { benchBoard = { ...d, rssi: null }; }
export function lastBenchBoard(): DiscoveredDevice | null { return benchBoard; }
