/**
 * What build of the JavaScript is running.
 *
 * ⚠️ app.json's `version` CANNOT BE BUMPED PER RELEASE, AND THAT IS WHY THIS
 * FILE EXISTS. app.json is an Expo fingerprint input: changing the version
 * string moves the runtime version, which strands every installed build -
 * updates publish green and reach nobody until a new binary ships. Measured,
 * not assumed: bumping it to 0.1.1 made check-ota-runtime.mjs refuse.
 *
 * So APP_VERSION mirrors the binary and moves only with a native build, while
 * JS_BUILD increments on EVERY over-the-air publish. A TypeScript constant is
 * part of the bundle, not the fingerprint, so it is free to change.
 *
 * ⚠️ JS_BUILD IS ENFORCED, NOT REMEMBERED. scripts/check-ota-runtime.mjs
 * refuses to publish when it has not increased since the last one - because
 * "always bump the version" is exactly the instruction that gets followed for
 * three releases and then quietly stops.
 */

/** Mirrors app.json. Only changes when a new binary is built and installed. */
export const APP_VERSION = '0.1.0';

/** Increments on every OTA publish. */
export const JS_BUILD = 76;

/** Shown as "0.1.0 (build 1)". */
export function appVersionLabel(): string {
  return `${APP_VERSION} (build ${JS_BUILD})`;
}
