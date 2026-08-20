#!/usr/bin/env bash
#
# Answers one question: which Supabase account is this repo pointed at?
# Run it before anything that writes.
set -uo pipefail
cd "$(dirname "$0")/.."

echo "BatteryBuddy — Supabase configuration"
echo "======================================"

if [ -f .env.local ]; then
  set -a; . ./.env.local; set +a
  echo "  .env.local ................. found"
else
  echo "  .env.local ................. MISSING  (copy .env.local.example)"
fi

mask() { [ -z "${1:-}" ] && echo "(unset)" || echo "${1:0:7}…${1: -4}"; }
echo "  SUPABASE_ACCESS_TOKEN ...... $(mask "${SUPABASE_ACCESS_TOKEN:-}")"
echo "  EXPO_PUBLIC_SUPABASE_URL ... ${EXPO_PUBLIC_SUPABASE_URL:-(unset)}"
echo "  EXPO_PUBLIC_SUPABASE_ANON_KEY $(mask "${EXPO_PUBLIC_SUPABASE_ANON_KEY:-}")"

if [ -f supabase/.temp/project-ref ]; then
  echo "  linked project ............. $(cat supabase/.temp/project-ref)"
else
  echo "  linked project ............. not linked yet"
fi

echo
if [ -z "${SUPABASE_ACCESS_TOKEN:-}" ]; then
  echo "  ✗ No token. See scripts/supabase.sh for how to create one."
  exit 1
fi

echo "  Projects this token can see:"
./node_modules/.bin/supabase projects list 2>&1 | sed 's/^/    /' | head -20
echo
echo "  ⚠️  If GoHustlr's project appears above, the WRONG token is in .env.local."
