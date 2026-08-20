# Supabase — optional cloud sync, scoped to this repo

The app is **local-first**. Everything lives in SQLite on the phone and works
with no account and no network. Cloud sync is additive, for the two things a
phone-only design genuinely cannot do:

- a fleet visible from more than one phone, and
- a notification that arrives when you have *not* been near the vehicle.

The device never talks to the cloud. The phone stays the transport of record.

---

## The problem this repo has to solve

This Mac already has a Supabase account signed in — **GoHustlr's** — and its
access token is stored in the **macOS Keychain**. The Supabase CLI reads that
keychain item whenever a token is not supplied another way.

That means a bare `supabase db push` run from this directory could apply
migrations to **the wrong account's database**, and the only warning would be a
macOS password prompt that looks like routine noise.

### If you ever see a macOS password prompt from the Supabase CLI

**Click Deny.** Then check what asked for it.

That dialog is macOS Keychain asking for your **Mac login password** — the one
that unlocks your laptop. It is *not* your Supabase password, *not* your GitHub
password (signing in with GitHub does not change this), and *not* the database
password. It appears because the CLI wants to read the stored token, and macOS
scopes keychain access per binary — so a newly installed `supabase` binary has
to ask permission for the item an older one created.

With this repo set up as below, that prompt should never appear, because the
CLI is handed a token directly and never consults the keychain.

---

## How this repo is isolated

Three layers, none of which depend on you remembering anything:

1. **The CLI is a devDependency of this repo**, not the global one.
   `node_modules/.bin/supabase` — a completely separate binary from
   `/opt/homebrew/bin/supabase`.
2. **`supabase link` state is already per-directory.** It writes the project ref
   to `supabase/.temp/`, inside this repo.
3. **`scripts/supabase.sh` refuses to run without `SUPABASE_ACCESS_TOKEN`.**
   It does not fall back to the keychain — it errors and tells you what to do.
   That is the important one: the failure mode is a clear message, not a silent
   migration against someone else's database.

---

## Setup — once

**1. Create a personal access token.** Sign in to Supabase as the account that
owns *this* project, then go to
<https://supabase.com/dashboard/account/tokens> and create one. It starts `sbp_`.

> This is a **separate credential** you generate in the dashboard. It is not
> your account password and not the database password. Signing in with GitHub
> is fine — you still generate a token here.

**2. Put it in `.env.local`** at the repo root. Copy the template first:

```bash
cp .env.local.example .env.local
```

Then fill in three values:

```
EXPO_PUBLIC_SUPABASE_URL=https://<project-ref>.supabase.co
EXPO_PUBLIC_SUPABASE_ANON_KEY=eyJ...
SUPABASE_ACCESS_TOKEN=sbp_...
```

The first two are on your project's **Settings → API** page. `.env.local` is
git-ignored. **Write the token into the file yourself — do not paste it into a
chat, an issue, or a commit.**

**3. Check you are pointed at the right account** *before* writing anything:

```bash
npm run supabase:doctor
```

It prints which projects the token can see. **If GoHustlr's project appears,
the wrong token is in the file — stop.**

**4. Link and push the schema:**

```bash
npm run supabase -- link --project-ref <project-ref>
npm run supabase -- db push
```

**5. Enable anonymous sign-in** in the dashboard under
**Authentication → Sign In / Providers → Anonymous**. The app uses it to get a
stable `owner_id` for row-level security without putting an account wall in
front of an app that works offline. If it is off, the app says so explicitly
rather than reporting a bare 422.

**6. Restart the dev server** so Expo picks up the new `EXPO_PUBLIC_` values —
they are inlined at build time, so a running Metro will not see them.

Cloud sync then appears in **Settings → Cloud sync**.

---

## If you would rather not use the CLI at all

You do not need the access token to *use* Supabase — only to run migrations from
the command line. The alternative:

1. Open `supabase/migrations/20260820120000_init.sql`
2. Paste it into the dashboard's **SQL Editor** and run it
3. Put only `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY` in
   `.env.local`

That gets the whole schema up with no token and no keychain involvement.

---

## What the schema does

`supabase/migrations/20260820120000_init.sql` mirrors `src/db/schema.ts`
one-for-one — same column names, same types, epoch-second integers, text UUID
keys — so the sync layer is a column copy rather than a translation.

- **Every table is owner-scoped by row-level security.** 14 policies, and none of
  them lets one user write another user's rows.
- **Sharing is read-only.** `vehicle_shares` grants visibility; a fleet manager
  can see a vehicle, never edit its history. Only a vehicle's owner can create
  or remove a share, so nobody can grant themselves access to someone else's car.
- **`can_read_vehicle()` is `SECURITY DEFINER` with a pinned `search_path`.**
  Without the pin that function is a privilege-escalation vector, because a
  caller could shadow the tables it reads.
- **Crank events are keyed `(device_id, seq)`** — the device's own identity for
  the event. That makes the upsert idempotent, which matters because a sync
  interrupted halfway is the normal case, not the exception.
- **Raw samples never leave the phone.** Only hourly rollups are mirrored; a
  device logging every minute produces half a million rows a year, and the
  long-range charts read rollups anyway.

## Direction of authority

The **phone is the source of truth**. It holds everything the device ever
reported; the cloud is a mirror. So push is the primary path, and pull only
fills in vehicles this phone has never seen — existing local rows are never
overwritten from the cloud, because the phone that took the reading knows more
about it than the mirror does.

## Honest limitation of anonymous sign-in

An anonymous identity lives on one device. Reinstall the app and the cloud copy
is orphaned. Linking an email later upgrades the *same* user row, so nothing has
to be migrated when that lands — but until it does, treat cloud sync as a second
view of this phone's data, not as a backup.
