#!/usr/bin/env bash
#
# Repo-scoped Supabase CLI.
#
#   npm run supabase -- projects list
#   npm run supabase -- link --project-ref <ref>
#   npm run supabase -- db push
#
# WHY THIS EXISTS
# ---------------
# This Mac has a second Supabase account signed in (GoHustlr) whose access token
# is in the macOS Keychain. A bare `supabase db push` from this directory could
# therefore apply migrations to THE WRONG ACCOUNT'S DATABASE, warned only by a
# macOS password prompt that looks like routine noise.
#
# Two independent guards, either of which is sufficient:
#
#   1. A named profile. `--profile batterybuddy` selects a credential created by
#      `supabase login --name batterybuddy`. VERIFIED: when that profile does not
#      exist the CLI ERRORS ("LegacyProfileLoadError") instead of falling back to
#      the default credential — so this flag can never reach GoHustlr's token.
#
#   2. SUPABASE_ACCESS_TOKEN from .env.local, which skips stored credentials
#      entirely. Takes precedence when set; use it for CI.
#
# If neither is available this script refuses to run rather than falling through.
set -uo pipefail

cd "$(dirname "$0")/.."
BB_PROFILE="${BB_SUPABASE_PROFILE:-batterybuddy}"
CLI=./node_modules/.bin/supabase

[ -x "$CLI" ] || { echo "✗ Repo-local Supabase CLI missing. Run: npm install" >&2; exit 1; }

if [ -f .env.local ]; then
  set -a; . ./.env.local; set +a
fi

if [ -n "${SUPABASE_ACCESS_TOKEN:-}" ]; then
  # Explicit token wins: no keychain, no profile, nothing shared.
  exec "$CLI" "$@"
fi

out=$("$CLI" --profile "$BB_PROFILE" "$@" 2>&1); rc=$?
printf '%s\n' "$out"

if [ $rc -ne 0 ] && printf '%s' "$out" | grep -q "ProfileLoadError\|failed to read profile"; then
  cat >&2 <<MSG

──────────────────────────────────────────────────────────────────────────────
The "$BB_PROFILE" profile does not exist yet, so there is no credential for this
repo. Nothing was run against any project.

Create it — ONE command, in your own terminal (it needs a real terminal, which
is why I cannot run it for you):

    cd ~/Documents/BatteryBuddy
    npx supabase login --name $BB_PROFILE

That opens your browser. You are already signed in to the right Supabase
account in Chrome, so just approve it. The token is stored under the name
"$BB_PROFILE", separate from the one GoHustlr uses — that account's credential
is neither read nor overwritten.

Then re-run what you were doing, or: npm run supabase:doctor
──────────────────────────────────────────────────────────────────────────────
MSG
fi
exit $rc
