#!/usr/bin/env bash
#
# Answers one question: which Supabase account is this repo pointed at?
# Run it before anything that writes.
set -uo pipefail
cd "$(dirname "$0")/.."

BB_PROFILE="${BB_SUPABASE_PROFILE:-batterybuddy}"
CLI=./node_modules/.bin/supabase

echo "BatteryBuddy — Supabase configuration"
echo "======================================"

[ -f .env.local ] && { set -a; . ./.env.local; set +a; echo "  .env.local ............... found"; } \
                  || echo "  .env.local ............... not present (fine — only needed for the app + CI)"

mask() { [ -z "${1:-}" ] && echo "(unset)" || echo "${1:0:7}…${1: -4}"; }
echo "  EXPO_PUBLIC_SUPABASE_URL . ${EXPO_PUBLIC_SUPABASE_URL:-(unset)}"
echo "  EXPO_PUBLIC_ANON_KEY ..... $(mask "${EXPO_PUBLIC_SUPABASE_ANON_KEY:-}")"
echo "  SUPABASE_ACCESS_TOKEN .... $(mask "${SUPABASE_ACCESS_TOKEN:-}")"
echo "  CLI ...................... $("$CLI" --version 2>/dev/null | head -1) (repo-local)"

if [ -f supabase/.temp/project-ref ]; then
  echo "  linked project ........... $(cat supabase/.temp/project-ref)"
else
  echo "  linked project ........... not linked yet"
fi

echo
if [ -n "${SUPABASE_ACCESS_TOKEN:-}" ]; then
  echo "  Auth mode: SUPABASE_ACCESS_TOKEN from .env.local"
  out=$("$CLI" projects list 2>&1)
else
  echo "  Auth mode: named profile \"$BB_PROFILE\" (keychain entry separate from GoHustlr's)"
  out=$("$CLI" --profile "$BB_PROFILE" projects list 2>&1)
fi

if printf '%s' "$out" | grep -q "ProfileLoadError\|failed to read profile"; then
  echo
  echo "  ✗ No credential for this repo yet. In your own terminal, run:"
  echo
  echo "        cd ~/Documents/BatteryBuddy && npx supabase login --name $BB_PROFILE"
  echo
  echo "    It opens your browser; you are already signed in to the right account."
  exit 1
fi

echo "  Projects this credential can see:"
printf '%s\n' "$out" | sed 's/^/    /' | head -20
echo
if printf '%s' "$out" | grep -qi "GoHustlr"; then
  echo "  ⚠️  GoHustlr's project is visible — this repo is authenticated as the WRONG"
  echo "     account. Do not run migrations. Re-run the login above signed in as the"
  echo "     account that owns BatteryBuddy."
  exit 1
fi
echo "  ✓ GoHustlr's project is not visible from this credential."
