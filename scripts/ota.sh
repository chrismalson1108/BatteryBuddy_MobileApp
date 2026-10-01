#!/usr/bin/env bash
#
# Publish an over-the-air update to the production channel.
#
#   ./scripts/ota.sh "what changed"
#
# ⚠️ THIS IS A SHELL SCRIPT, NOT AN npm SCRIPT, AND THAT IS DELIBERATE.
#
# The runtime version is a FINGERPRINT (see app.json → updates.runtimeVersion),
# and package.json's "scripts" block is one of the inputs that fingerprint
# hashes. So adding a one-line convenience script to package.json silently
# changes the runtime version, and every update published afterwards targets a
# runtime that NO INSTALLED BUILD HAS. It uploads, it says "Published!", and it
# reaches nobody.
#
# That is exactly what happened on 2026-08-20: adding `"ota": …` to package.json
# moved the runtime from 476981636dbb… (build 6) to 4d4a6319a4d2…, and the first
# update published under it could not reach the build it was written to fix.
# `eas fingerprint:compare --build-id <id>` named the cause in one line; guessing
# did not.
#
# Keeping the command here means running it cannot change what it targets.
#
# --platform ios is pinned: expo-sqlite's web build imports a .wasm file Metro
# cannot resolve, so `--platform all` fails the export outright.
#
# WHAT IT DOES, IN THIS ORDER (the same steps CLAUDE.md lists under "The gate"):
#   1. node scripts/check-rnmaps-defines.mjs   one byte drifts the EAS fingerprint
#   2. node scripts/check-ota-runtime.mjs      refuses a publish no installed build
#                                              can receive (and a JS_BUILD not bumped)
#   3. npx eas-cli update ... --platform ios
#   4. node scripts/check-ota-runtime.mjs --record     ONLY if step 3 exited 0
#
# ⚠️ STEP 4 IS NOT INSIDE STEP 2 BECAUSE A CHECK MUST NOT MARK ITS OWN HOMEWORK. It
# used to be `exec npx eas-cli ... update`, which replaced the shell, so nothing
# could run afterwards and a --record step could not exist - the stamp was written
# by hand, and on 2026-09-27 it named a version nobody could install, twice. The
# `exec` is gone so that "record" can be conditional on "publish succeeded".
# Bump JS_BUILD in src/version.ts before running this; step 2 enforces it.
#
# EAS_DRY=1 prints the four steps and runs none of them. EAS_DRY_EAS_EXIT=<n>
# (with EAS_DRY=1) pretends the publish exited <n>, to show --record is skipped.
set -euo pipefail
cd "$(dirname "$0")/.."

MSG="${1:-}"
[ -n "$MSG" ] || { echo "usage: ./scripts/ota.sh \"what changed\"" >&2; exit 1; }

DRY="${EAS_DRY:-}"
say() { echo "▸ $*"; }
# run <command...>: print it, and run it unless this is a dry run.
run() {
  echo "  \$ $*"
  [ "$DRY" = 1 ] || "$@"
}

[ "$DRY" = 1 ] && echo "(dry run: nothing below is executed)"
say "1/4 preflight: the EAS fingerprint inputs"
run node scripts/check-rnmaps-defines.mjs
say "2/4 preflight: the runtime this tree targets, and JS_BUILD"
run node scripts/check-ota-runtime.mjs

say "3/4 publish to production (ios)"
echo "  \$ npx -y eas-cli@latest update --branch production --environment production --platform ios --message \"$MSG\""
if [ "$DRY" = 1 ]; then
  case "${EAS_DRY_EAS_EXIT:-0}" in
    ''|*[!0-9]*) echo "EAS_DRY_EAS_EXIT must be a non-negative integer, got '${EAS_DRY_EAS_EXIT}'" >&2; exit 2;;
  esac
  if [ "${EAS_DRY_EAS_EXIT:-0}" != 0 ]; then
    echo "  (dry run: pretending eas exited ${EAS_DRY_EAS_EXIT})"
    eas_rc="${EAS_DRY_EAS_EXIT}"
  else
    eas_rc=0
  fi
else
  # `if`, not `||`: with set -e a bare failing command would exit before we could
  # say why .last-published-build was left alone.
  if npx -y eas-cli@latest update \
       --branch production --environment production --platform ios --message "$MSG"; then
    eas_rc=0
  else
    eas_rc=$?
  fi
fi

if [ "$eas_rc" -ne 0 ]; then
  echo
  echo "eas update exited $eas_rc: NOT recording. .last-published-build is unchanged," >&2
  echo "so it still names the last build that really shipped." >&2
  exit "$eas_rc"
fi

say "4/4 record the published build (only now that eas exited 0)"
run node scripts/check-ota-runtime.mjs --record
