#!/usr/bin/env bash
# Which Supabase account is this repo pointed at? Run before anything writes.
set -uo pipefail
cd "$(dirname "$0")/.."
CLI=./node_modules/.bin/supabase

echo "BatteryBuddy — Supabase configuration"
echo "======================================"
[ -f .env.local ] && { set -a; . ./.env.local; set +a; echo "  .env.local ............... found"; } \
                  || echo "  .env.local ............... MISSING (cp .env.local.example .env.local)"

mask() { [ -z "${1:-}" ] && echo "(unset)" || echo "${1:0:7}…${1: -4}"; }
echo "  EXPO_PUBLIC_SUPABASE_URL . ${EXPO_PUBLIC_SUPABASE_URL:-(unset)}"
echo "  EXPO_PUBLIC_ANON_KEY ..... $(mask "${EXPO_PUBLIC_SUPABASE_ANON_KEY:-}")"
echo "  SUPABASE_ACCESS_TOKEN .... $(mask "${SUPABASE_ACCESS_TOKEN:-}")"
echo "  CLI ...................... $("$CLI" --version 2>/dev/null | head -1) (repo-local)"
echo "  linked project ........... $(cat supabase/.temp/project-ref 2>/dev/null || echo 'not linked')"
echo

if [ -z "${SUPABASE_ACCESS_TOKEN:-}" ]; then
  echo "  ✗ No token for this repo. Without one the CLI would use the machine's"
  echo "    shared keychain credential, which may be a different account."
  echo "    See scripts/supabase.sh for the two-minute fix."
  exit 1
fi

echo "  Projects this token can see:"
out=$("$CLI" projects list 2>&1)
printf '%s\n' "$out" | sed 's/^/    /' | head -20
echo
if printf '%s' "$out" | grep -qi "GoHustlr"; then
  echo "  ⚠️  GoHustlr's project is visible — the WRONG token is in .env.local."
  echo "     Do not run migrations."
  exit 1
fi
printf '%s' "$out" | grep -qi "Battery" \
  && echo "  ✓ Battery Buddy visible, GoHustlr not. Correct account." \
  || echo "  ? Battery Buddy not listed — check the token."
