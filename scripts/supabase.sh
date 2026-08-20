#!/usr/bin/env bash
#
# Repo-scoped Supabase CLI.
#
#   npm run supabase -- projects list
#   npm run supabase -- db push
#
# WHY THIS EXISTS
# ---------------
# This Mac has two Supabase accounts in play: GoHustlr's and BatteryBuddy's.
# The CLI keeps ONE credential in the macOS Keychain (service "Supabase CLI",
# account "supabase"), so whichever account logged in most recently owns every
# CLI invocation on this machine — including from the other project's directory.
#
# ⚠️ `supabase login --name X` does NOT solve this. That flag names the token in
#    your Supabase ACCOUNT SETTINGS; it does not create a locally selectable
#    profile. Logging in with it still overwrites the single shared keychain
#    entry. This was learned the hard way on 2026-08-20: it silently repointed
#    GoHustlr's CLI at the BatteryBuddy account.
#
# THE MECHANISM THAT ACTUALLY WORKS is SUPABASE_ACCESS_TOKEN. When set, the CLI
# uses it and never consults the keychain at all — so this repo can be
# authenticated as one account while the machine default stays another, with no
# interaction between them and no macOS password prompt.
#
# This script therefore REQUIRES that variable and refuses to run without it,
# rather than falling through to whatever the keychain currently holds.
set -uo pipefail

cd "$(dirname "$0")/.."
CLI=./node_modules/.bin/supabase
[ -x "$CLI" ] || { echo "✗ Repo-local Supabase CLI missing. Run: npm install" >&2; exit 1; }

if [ -f .env.local ]; then
  set -a; . ./.env.local; set +a
fi

if [ -z "${SUPABASE_ACCESS_TOKEN:-}" ]; then
  cat >&2 <<'MSG'
✗ SUPABASE_ACCESS_TOKEN is not set — refusing to run.

  Without it the CLI falls back to the machine's single shared keychain
  credential, which may belong to a DIFFERENT Supabase account. Running a
  migration against the wrong project is not worth risking for convenience.

  Fix, once:

    1. Signed in as the account that owns THIS project, create a token at
         https://supabase.com/dashboard/account/tokens
       (It starts "sbp_". This is NOT your account password and NOT the
        database password. Signing in with GitHub does not change this.)

    2. Add it to .env.local in the repo root (git-ignored):

         SUPABASE_ACCESS_TOKEN=sbp_xxxxxxxxxxxxxxxxxxxx

    3. Verify:  npm run supabase:doctor

  This keeps the keychain untouched, so it also stops the macOS password
  prompts, and it is the same mechanism CI would use.
MSG
  exit 1
fi

exec "$CLI" "$@"
