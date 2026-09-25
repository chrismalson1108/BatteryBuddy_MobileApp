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

# !! THE LINK IS WHAT DECIDES WHERE SQL LANDS, SO THAT IS WHAT THIS ASSERTS.
#
# This used to fail whenever `projects list` mentioned GoHustlr, on the theory
# that the two Supabase accounts are disjoint and seeing both means the wrong
# token. That premise is FALSE: the account Chris signs into the dashboard with
# is a member of BOTH organisations, and a Supabase personal access token is
# account-wide - the "Choose token scope" menu offers only an experimental-API
# scope, not a per-project one. So no token this account can mint ever passed,
# and the check reported "the WRONG token is in .env.local" about the only
# token there is. Measured 2026-09-25 on a freshly minted token.
#
# A guard that cannot pass is worse than no guard, because the next person
# reads the failure, concludes it is wrong, and runs the migration anyway -
# with nothing at all checked.
#
# `supabase db push --linked` targets supabase/.temp/project-ref. That file, not
# the token's visibility, is what puts SQL in one database rather than another,
# so it is asserted by REF - a name match would pass on "GoHustlr's Project"
# containing neither string exactly, and refs are unambiguous.
BB_REF=nykujnarummkpzvabcqc          # Battery Buddy
GH_REF=nfioebqsgmmzhbksxozc          # GoHustlr - must never be the target here

linked=$(cat supabase/.temp/project-ref 2>/dev/null || echo '')
if [ "$linked" = "$GH_REF" ]; then
  echo "  ✗ THIS REPO IS LINKED TO GOHUSTLR ($GH_REF)."
  echo "    A migration from here would land in the wrong product's database."
  echo "    Fix:  ./node_modules/.bin/supabase link --project-ref $BB_REF"
  exit 1
fi
if [ "$linked" != "$BB_REF" ]; then
  echo "  ✗ Linked project is '${linked:-none}', expected Battery Buddy ($BB_REF)."
  echo "    Fix:  ./node_modules/.bin/supabase link --project-ref $BB_REF"
  exit 1
fi

echo "  Projects this token can see:"
out=$("$CLI" projects list 2>&1)
printf '%s\n' "$out" | sed 's/^/    /' | head -20
echo
if ! printf '%s' "$out" | grep -q "$BB_REF"; then
  echo "  ✗ The token cannot see Battery Buddy ($BB_REF) at all."
  echo "    It is the wrong account, or it has been revoked. Do not run migrations."
  exit 1
fi
echo "  ✓ Linked to Battery Buddy ($BB_REF), and the token can reach it."
if printf '%s' "$out" | grep -q "$GH_REF"; then
  echo "  ℹ This token can also see GoHustlr ($GH_REF) — expected, the account is"
  echo "    in both orgs. The LINK above is what keeps migrations off it, so never"
  echo "    push with an explicit --project-ref that overrides it."
fi
