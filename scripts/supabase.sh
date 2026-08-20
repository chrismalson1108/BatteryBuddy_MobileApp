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
# This machine has a second Supabase account (GoHustlr) whose access token lives
# in the macOS Keychain. The CLI reads that keychain item whenever no token is
# supplied another way — which means a bare `supabase db push` from this repo
# could operate on the WRONG ACCOUNT'S DATABASE, and the only warning you would
# get is a macOS password prompt that looks like routine noise.
#
# So this wrapper:
#   1. requires SUPABASE_ACCESS_TOKEN from .env.local, and
#   2. REFUSES TO RUN without it, rather than silently falling through to the
#      keychain.
#
# With the variable set, the CLI never consults the keychain at all, so you will
# not see that password prompt again. If you do see it, something bypassed this
# wrapper — stop and click Deny.
set -euo pipefail

cd "$(dirname "$0")/.."

if [ -f .env.local ]; then
  set -a; . ./.env.local; set +a
fi

if [ -z "${SUPABASE_ACCESS_TOKEN:-}" ]; then
  cat >&2 <<'MSG'
✗ SUPABASE_ACCESS_TOKEN is not set.

  Refusing to run: without it the CLI falls back to the macOS Keychain, which
  on this machine holds a DIFFERENT account's token (GoHustlr). Running a
  migration against the wrong project is not a mistake worth risking.

  To fix, once:
    1. Create a personal access token, signed in as the account that owns THIS
       project:  https://supabase.com/dashboard/account/tokens
    2. Put it in .env.local at the repo root (git-ignored):

         SUPABASE_ACCESS_TOKEN=sbp_xxxxxxxxxxxxxxxxxxxx

    3. Re-run.  `npm run supabase -- projects list` should then show only the
       BatteryBuddy project. If it shows GoHustlr's, the wrong token is in the
       file.

  Note: the token is NOT your Supabase password and NOT your database password.
  It is a separate credential you generate in the dashboard. Signing in with
  GitHub does not change this.
MSG
  exit 1
fi

exec ./node_modules/.bin/supabase "$@"
