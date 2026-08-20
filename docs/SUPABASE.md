# Supabase — optional cloud sync

The app is **local-first**: everything lives in SQLite on the phone and the app
is fully usable with no account and no network. Cloud sync is an additive layer
for the two things a phone-only design genuinely cannot do:

- a fleet visible from more than one phone, and
- a push notification that arrives when you have *not* been near the vehicle.

Nothing about the device changes. The phone stays the transport of record; the
cloud is a mirror of rows the phone already has.

---

## Running two Supabase accounts on one machine

This is the practical problem: `gohustle` is already linked to a Supabase project
under a different account, and `supabase login` stores **one** access token per
machine (macOS keychain / `~/Library/Application Support/supabase`). Logging in
as the new account would silently repoint the existing project's CLI.

**You do not have to choose.** Two facts make this a non-issue:

1. **`supabase link` is already per-directory.** It writes the project ref to
   `supabase/.temp/project-ref` *inside the repo*, so each project remembers its
   own target independently.
2. **`SUPABASE_ACCESS_TOKEN` overrides the stored login per invocation.** Set it
   in the environment for one command and the global keychain login is untouched.

So: leave `gohustle`'s login as the machine default, and give BatteryBuddy its
own token via a git-ignored env file.

### Setup

1. Create a personal access token in the **new** account:
   <https://supabase.com/dashboard/account/tokens>
2. Put it in `.env.local` in this repo (already git-ignored — **never commit it**):

   ```
   SUPABASE_ACCESS_TOKEN=sbp_xxxxxxxxxxxxxxxxxxxx
   SUPABASE_URL=https://<project-ref>.supabase.co
   SUPABASE_ANON_KEY=eyJ...
   ```

3. Run CLI commands with that env loaded:

   ```bash
   set -a && source .env.local && set +a && supabase link --project-ref <project-ref>
   ```

   There is an npm script for it so you do not have to remember:

   ```bash
   npm run supabase -- link --project-ref <project-ref>
   npm run supabase -- db push
   ```

4. Verify you are pointed at the right account before doing anything destructive:

   ```bash
   npm run supabase -- projects list
   ```

   If that lists the GoHustlr project, the env file did not load and you are
   about to operate on the wrong account. Stop.

### Why not just `supabase login` twice?

Because the second login replaces the first, silently, and the failure shows up
later as a `db push` against the wrong database. The env-var approach cannot
make that mistake: a command either has the token or it does not.

### About the anon key

`SUPABASE_ANON_KEY` is designed to ship inside client apps and is protected by
row-level security, not by secrecy. It is kept in `.env.local` for hygiene, not
because exposure is a breach. The **access token** in the same file is a real
credential — it can administer the whole account. That is why the file is
git-ignored and why it should never be pasted into a chat, an issue, or a commit.

---

## Status

Not built yet. The schema in `src/db/schema.ts` was deliberately shaped so the
rows map one-to-one onto Postgres tables — text UUID primary keys, epoch-second
integers, no SQLite-specific types — so the sync layer is a column copy rather
than a translation when you want it.
