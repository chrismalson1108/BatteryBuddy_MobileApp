#!/usr/bin/env node
/**
 * Refuse an OTA that would land on a runtime no installed build has.
 *
 * ⚠️ THIS EXISTS BECAUSE THREE RELEASES WENT NOWHERE AND EVERY ONE OF THEM
 * REPORTED SUCCESS. `eas update` publishes against whatever fingerprint the
 * tree currently hashes to. If that has drifted from the installed build, the
 * update is accepted, appears in the dashboard, and is delivered to no device -
 * there is no warning anywhere in the output.
 *
 * ⚠️ AND THE THING THAT DRIFTED IT WAS NOT CODE. `.gitignore` is a fingerprint
 * input, `npx expo start` appends an "@generated expo-cli sync-..." block to
 * it, and a routine `git add -A` committed that. Accounts, offline sync and the
 * crank browser all shipped to a runtime that did not exist. Nothing in the
 * app changed; a comment in an ignore file did.
 *
 * EXPECTED_RUNTIME is the fingerprint of the build actually on the device.
 * Update it deliberately when a NEW BINARY ships - never to silence this.
 *
 *   node scripts/check-ota-runtime.mjs        # before every eas update
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

// Build 8 (EAS 18851f33, 2026-09-25) - the first binary containing
// react-native-maps and expo-location. Taken from that build's own phase log
// ("Using fingerprint from EXPO_UPDATES_FINGERPRINT_OVERRIDE"), never from what
// the local tree happened to say, or the guard would just bless a drift.
const EXPECTED_RUNTIME = 'ae8ceabefd239839664673f23d97da2f8b94ed4a';

let hash;
try {
  const out = execFileSync('npx', ['expo-updates', 'fingerprint:generate', '--platform', 'ios'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  hash = JSON.parse(out).hash;
} catch (e) {
  // ⚠️ A CHECK THAT CANNOT MEASURE MUST FAIL, NOT SHRUG. Passing here would
  // turn "I do not know" into "go ahead", which is the failure this guards.
  console.error('Could not compute the fingerprint, so the runtime cannot be checked.');
  console.error(e.message);
  process.exit(2);
}

if (hash === EXPECTED_RUNTIME) {
  // ⚠️ THE VERSION BUMP IS ENFORCED HERE, NOT LEFT TO DISCIPLINE. "Always
  // increment the build number" is exactly the instruction that is honoured for
  // three releases and then quietly stops, at which point two different bundles
  // both report the same number and the field question "which build is that
  // phone on" has no answer. app.json's version cannot do this job - it is a
  // fingerprint input, so bumping it strands every installed build - which is
  // why JS_BUILD exists in src/version.ts instead.
  const src = readFileSync(new URL('../src/version.ts', import.meta.url), 'utf8');
  const m = src.match(/export const JS_BUILD = (\d+)/);
  if (!m) {
    console.error('REFUSING: could not read JS_BUILD from src/version.ts.');
    process.exit(2);
  }
  const build = Number(m[1]);
  const stampFile = new URL('../.last-published-build', import.meta.url);
  let last = 0;
  try { last = Number(readFileSync(stampFile, 'utf8').trim()) || 0; } catch { /* first publish */ }

  if (build <= last) {
    console.error(`
REFUSING: JS_BUILD has not been incremented.

  src/version.ts JS_BUILD   ${build}
  last published            ${last}

Two different bundles would report the same build number, and "which build is
that phone running" stops having an answer. Bump JS_BUILD in src/version.ts.
`);
    process.exit(1);
  }

  // ⚠️ THE CHECK DOES NOT RECORD A PUBLISH. It used to write the stamp here,
  // which made a read-only preflight claim a release had happened: running it
  // twice without publishing refused the second run ("JS_BUILD has not been
  // incremented" against a build that was never shipped), and a preflight that
  // passed before a publish that then FAILED left the stamp asserting a
  // version nobody can install. Both happened on 2026-09-27, and because the
  // stamp is tracked in git the false value was committed twice.
  //
  // The stamp is now advanced only by --record, which runs AFTER eas update
  // exits 0. A guard that marks its own homework is not a guard.
  if (process.argv.includes('--record')) {
    writeFileSync(stampFile, `${build}\n`);
    console.log(`recorded JS build ${build} as published.`);
    process.exit(0);
  }
  console.log(`runtime ${hash} — matches the installed build, safe to publish (JS build ${build})`);
  console.log(`After eas update succeeds, run: node scripts/check-ota-runtime.mjs --record`);
  process.exit(0);
}

console.error(`
REFUSING: this tree would publish to a runtime no installed build has.

  tree now       ${hash}
  installed build ${EXPECTED_RUNTIME}

The update would be accepted, appear in the dashboard, and reach nobody.

Find what moved it:
  npx expo-updates fingerprint:generate --platform ios | python3 -m json.tool

The usual culprit is NOT source. .gitignore, app.json, eas.json, package.json's
scripts block and anything under ios/ are all fingerprint inputs, and
\`npx expo start\` rewrites .gitignore by itself.

If a new binary really has shipped, update EXPECTED_RUNTIME in this file - as a
deliberate act, in its own commit.
`);
process.exit(1);
