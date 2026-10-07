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
 * EXPECTED_RUNTIME is the fingerprint of the build actually on the device,
 * read from .expected-runtime (tracked in git, same idiom as
 * .last-published-build below). Update it deliberately when a NEW BINARY
 * ships - never to silence this.
 *
 * ⚠️ THIS USED TO BE A HARDCODED CONSTANT IN THIS FILE, AND THAT WAS THE BUG
 * CLASS, NOT JUST build 10's INSTANCE OF IT (2026-10-07). "Update the constant
 * when a new binary ships" is exactly the kind of instruction that is honoured
 * for a while and then quietly stops - build 10 shipped (commit a2825ac) and
 * nobody edited this file, so the next OTA preflight refused, correctly, but
 * only because this script does its job; nothing upstream of it had reminded
 * anyone there was a job to do. scripts/testflight.sh now computes this file's
 * value itself, from the exact tree it is about to archive, every time it
 * ships a build - so there is a value to commit, not a hex string to
 * re-derive from memory or from a shipped IPA days later. Committing
 * .expected-runtime is still a deliberate, separate act (matching
 * .last-published-build's own "write != record" split below), but it is now a
 * one-line `git add`, not a research task.
 *
 *   node scripts/check-ota-runtime.mjs        # before every eas update
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const expectedRuntimeFile = new URL('../.expected-runtime', import.meta.url);
let EXPECTED_RUNTIME;
try {
  EXPECTED_RUNTIME = readFileSync(expectedRuntimeFile, 'utf8').trim();
  if (!EXPECTED_RUNTIME) throw new Error('empty');
} catch {
  // ⚠️ SAME RULE AS "A CHECK THAT CANNOT MEASURE MUST FAIL" BELOW. No file, or
  // an empty one, means there is no recorded answer to "what runtime is
  // actually installed" - publishing anyway is exactly the blind guess this
  // whole script exists to prevent.
  console.error(`
REFUSING: no .expected-runtime file (or it is empty).

This should have been written by scripts/testflight.sh the last time a native
build shipped. If one genuinely has and the file is missing, recreate it
deliberately: find that build's real fingerprint (its EAS build log, or
"Using fingerprint from EXPO_UPDATES_FINGERPRINT_OVERRIDE" in the archive log)
and write it with
  echo <hash> > .expected-runtime
then commit it in its own commit before publishing.
`);
  process.exit(2);
}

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

If a new binary really has shipped, scripts/testflight.sh already wrote its
fingerprint to .expected-runtime when it built - commit that file (its own
commit, not folded into an unrelated change) rather than editing a hash here.
`);
process.exit(1);
