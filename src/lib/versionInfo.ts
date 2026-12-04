/**
 * Which code is running, in the words Chris checks against (OPEN_WORK E46).
 *
 * ⚠️ WHY. A fresh install of TestFlight build 11 runs its BUILT-IN bundle - JS build 50, October code - for its whole
 * first session; the over-the-air update downloads in the background and only runs after the next restart
 * (expo-updates, Expo 57: "If an update is available, it downloads the update and applies it the next time the app is
 * restarted"; this project launches with EXUpdatesLaunchWaitMs 0). On 2026-12-02 an iPad signed in during that
 * session and restored the account with October rules. Nothing on screen said which build was running, or that a
 * newer one was already downloaded and waiting.
 *
 * Everything here is read-only and fails closed: no native module (a test, a dev client) reads as "not known", never
 * as a build number.
 */
import * as Updates from 'expo-updates';

import { APP_VERSION, JS_BUILD } from '../version';

/**
 * The OTA runtime of each TestFlight build (bb-testflight records; check-ota-runtime.mjs EXPECTED_RUNTIME), by the
 * first 8 characters of the runtime version. 1bacf11d... is build 11 (built from 35dfefc, embeds JS 50);
 * ed021139... is build 10 (embeds JS 48; its last OTA was JS 52).
 */
export const TESTFLIGHT_BUILD_BY_RUNTIME: Readonly<Record<string, number>> = {
  '1bacf11d': 11,
  ed021139: 10,
};

/** The TestFlight build a runtime version belongs to, or null when it is not one this app knows. */
export function testflightBuildFor(runtimeVersion: string | null | undefined): number | null {
  if (typeof runtimeVersion !== 'string' || runtimeVersion.length < 8) return null;
  return TESTFLIGHT_BUILD_BY_RUNTIME[runtimeVersion.slice(0, 8).toLowerCase()] ?? null;
}

export interface VersionInfo {
  appVersion: string;
  jsBuild: number;
  /** "Version 0.1.0 (build 81)" - the line on the login screen. */
  label: string;
  /** expo-updates' runtime version (the fingerprint), or null when not known. */
  runtimeVersion: string | null;
  /** The TestFlight build that runtime belongs to, or null. */
  testflightBuild: number | null;
  /** The running update's id, or null (built-in code, or updates disabled). */
  updateId: string | null;
  /** When the running update was published (or the built-in bundle was built), or null. */
  updateCreatedAt: Date | null;
  /** True when the code running is the bundle built into the binary, not an over-the-air update. */
  isEmbeddedLaunch: boolean;
}

/** The fields of expo-updates this reads; a parameter so a test can hand in its own. */
export interface UpdatesConstants {
  runtimeVersion?: string | null;
  updateId?: string | null;
  createdAt?: Date | null;
  isEmbeddedLaunch?: boolean;
}

function nativeConstants(): UpdatesConstants {
  try {
    const u = Updates as unknown as UpdatesConstants;
    return { runtimeVersion: u.runtimeVersion, updateId: u.updateId, createdAt: u.createdAt, isEmbeddedLaunch: u.isEmbeddedLaunch };
  } catch {
    return {};
  }
}

export function versionInfo(u: UpdatesConstants = nativeConstants()): VersionInfo {
  const runtimeVersion = typeof u.runtimeVersion === 'string' && u.runtimeVersion ? u.runtimeVersion : null;
  const createdAt = u.createdAt instanceof Date && Number.isFinite(u.createdAt.getTime()) ? u.createdAt : null;
  return {
    appVersion: APP_VERSION,
    jsBuild: JS_BUILD,
    label: `Version ${APP_VERSION} (build ${JS_BUILD})`,
    runtimeVersion,
    testflightBuild: testflightBuildFor(runtimeVersion),
    updateId: typeof u.updateId === 'string' && u.updateId ? u.updateId : null,
    updateCreatedAt: createdAt,
    isEmbeddedLaunch: u.isEmbeddedLaunch === true,
  };
}

/** "11 (runtime 1bacf11d)", "unknown (runtime 0123abcd)", or "unknown". For Settings > About. */
export function testflightLine(v: VersionInfo): string {
  const rt = v.runtimeVersion ? ` (runtime ${v.runtimeVersion.slice(0, 8)})` : '';
  return v.testflightBuild != null ? `${v.testflightBuild}${rt}` : `unknown${rt}`;
}

/**
 * expo-updates' useUpdates when this build has it, else a hook that reports nothing pending. Chosen once, at load,
 * so the hooks a component calls never change between renders.
 */
const useUpdatesHook: () => { isUpdatePending?: boolean } = (() => {
  try {
    const hook = (Updates as unknown as { useUpdates?: () => { isUpdatePending?: boolean } }).useUpdates;
    if (typeof hook === 'function') return hook;
  } catch { /* no module: nothing is pending */ }
  return () => ({ isUpdatePending: false });
})();

/**
 * True when an update has been downloaded and will run at the next launch (useUpdates().isUpdatePending). The app
 * does not restart itself: a restart in the middle of a sync or a firmware transfer would cost more than it fixes.
 */
export function useUpdatePending(): boolean {
  return useUpdatesHook().isUpdatePending === true;
}
