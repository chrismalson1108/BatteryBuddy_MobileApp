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

const EXPECTED_RUNTIME = '476981636dbb204acc964a57ae40680dc468b7ce';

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
  console.log(`runtime ${hash} — matches the installed build, safe to publish`);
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
