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
set -euo pipefail
cd "$(dirname "$0")/.."

MSG="${1:-}"
[ -n "$MSG" ] || { echo "usage: ./scripts/ota.sh \"what changed\"" >&2; exit 1; }

echo "▸ Runtime the CURRENT tree fingerprints to:"
npx -y @expo/fingerprint@latest fingerprint:generate --platform ios 2>/dev/null \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{console.log('  '+JSON.parse(s).hash)}catch(e){console.log('  (could not compute)')}})"
echo "▸ If that does not match an installed build, the update will reach nobody."
echo "  Check with: npx eas-cli fingerprint:compare --build-id <build-id>"
echo

exec npx -y eas-cli@latest update \
  --branch production --environment production --platform ios --message "$MSG"
