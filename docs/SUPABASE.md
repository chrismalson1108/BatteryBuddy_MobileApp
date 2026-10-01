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

> **Correction, 2026-08-20.** An earlier version of this document claimed
> `supabase login --name batterybuddy` creates a separate credential selectable
> with `--profile`. **It does not.** `--name` labels the token in your Supabase
> *account settings*; the CLI still stores it in the machine's single shared
> keychain entry (service `Supabase CLI`, account `supabase`). Following that
> advice overwrote GoHustlr's CLI login. The mechanism below is the one that
> actually works.

There is **one** CLI credential per machine. Whichever account logged in most
recently owns every `supabase` invocation on this Mac, including from another
project's directory. So isolation cannot come from the keychain — it has to
bypass it.

Two layers:

1. **The CLI is a devDependency of this repo** (`node_modules/.bin/supabase`),
   not the global `/opt/homebrew/bin/supabase`.
2. **`SUPABASE_ACCESS_TOKEN` from `.env.local`.** When set, the CLI uses it and
   **never consults the keychain at all**. That is what lets this repo be
   authenticated as one account while the machine default stays another, with no
   interaction between them — and it is why you stop seeing macOS password
   prompts. It is also exactly how CI authenticates.

`scripts/supabase.sh` **requires** that variable and refuses to run without it,
rather than falling through to whatever the keychain currently holds. The
failure mode is a clear message, never a silent migration against the wrong
project.

`supabase link` state lives in `supabase/.temp/`, inside this repo.

---

## Setup

**1. Create a personal access token,** signed in as the account that owns this
project: <https://supabase.com/dashboard/account/tokens>. It starts `sbp_`.

> A separate credential you generate in the dashboard — not your account
> password, not the database password. Signing in with GitHub does not change
> this.

**2. Put it in `.env.local`** (git-ignored — `cp .env.local.example .env.local`):

```
SUPABASE_ACCESS_TOKEN=sbp_xxxxxxxxxxxxxxxxxxxx
```

**3. Link this repo to the Battery Buddy project.** The link, not the token, is what
decides which database a `db push` lands in, and a fresh clone has none:

```bash
./node_modules/.bin/supabase link --project-ref nykujnarummkpzvabcqc
```

(`supabase/.temp/project-ref` is the file this writes; the doctor below prints this
exact command if it finds the repo unlinked or linked to the wrong project.)

**4. Verify before anything writes:**

```bash
npm run supabase:doctor
```

It asserts the linked project ref is `nykujnarummkpzvabcqc` and that the token can
reach it, and **fails if the repo is linked to GoHustlr** (`nfioebqsgmmzhbksxozc`).
GoHustlr appearing in the token's project list is informational only: the account
is a member of both organisations and a Supabase token is account-wide.

### Do not run plain `supabase login` for this repo

With or without `--name`, it overwrites the machine's shared credential and
repoints GoHustlr's CLI at this account. The token in `.env.local` is the whole
mechanism.

---

## For the app itself (separate from the CLI)

The CLI credential above is only for migrations. The **app** needs two public
values in `.env.local`:

```
EXPO_PUBLIC_SUPABASE_URL=https://<project-ref>.supabase.co
EXPO_PUBLIC_SUPABASE_ANON_KEY=eyJ...
```

Both are on your project's **Settings → API** page. The `EXPO_PUBLIC_` prefix is
required — only those are inlined into the JS bundle. The anon key is designed
to ship inside a client and is protected by row-level security, not by secrecy.

Restart the dev server afterwards; Expo inlines these at build time, so a
running Metro will not pick them up.

`SUPABASE_ACCESS_TOKEN` in the same file is optional. Set it and the wrapper
uses it instead of the profile, skipping stored credentials entirely — that is
the path for CI, where there is no keychain.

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
