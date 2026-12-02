# Supabase — optional cloud sync, scoped to this repo

The app is **local-first**. Everything lives in SQLite on the phone and works
with no account and no network. Cloud sync is additive, for the two things a
phone-only design genuinely cannot do:

- a fleet visible from more than one phone, and
- a copy of your history that survives losing or reinstalling the phone.

A third reason, a notification that arrives when you have *not* been near the
vehicle, is the one the cloud was originally justified by and it is **not built**:
there is no server-side rule evaluation, no `pg_cron` and no push sender, and
`push_tokens` is empty (`OPEN_WORK.md`, "Push / local notifications are NOT
implemented"). The two edge functions in `supabase/functions/` serve the WiFi
uplink below; neither evaluates anything.

**The phone stays the transport of record.** The one exception is a board running
the 16 MB WiFi build (firmware 0.35.0, env `batterybuddy_wifi16`): it posts its newest
snapshot to **`device_live` and nothing else**, only through the `device-ingest` edge
function, with a revocable per-device token. Cranks, waveforms, log rows, OCV and
every other table still reach the cloud only through the phone. A 4 MB board never
talks to the cloud. See "The WiFi uplink" at the end of this file.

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

Facts here come from the migration files (`ls supabase/migrations | wc -l` prints
the count; it was 26 on 2026-10-01, all of them applied to the live project, max
version 20261001180000 in `supabase_migrations.schema_migrations`) and from
read-only queries on the live project on 2026-10-01. Re-run the query rather than
trusting the figure. `20261022120000_wifi_uplink.sql` is written but **not applied**
as of 2026-10-22; once pushed it adds two tables and one policy to the counts below.

- **The schema mirrors `src/db/schema.ts` closely**, not one-for-one: same column
  names and types, epoch-second integers, text UUID keys, so the sync layer is mostly
  a column copy. The live project has 17 tables in `public`
  (`select count(*) from pg_tables where schemaname = 'public'`), every one with row
  level security enabled. Local-only columns are listed in
  `__tests__/cloudSchemaDrift.test.ts`, which fails when the two drift.
- **Every table is owner-scoped by row-level security.** The live project has 25
  policies (`select count(*) from pg_policies where schemaname = 'public'`), and
  none lets one user write another user's rows. Query it, do not copy it.
- **Sharing is read-only.** `vehicle_shares` grants visibility; a fleet manager can
  see a vehicle, never edit its history. Only a vehicle's owner can create or
  remove a share.
- **`can_read_vehicle()` is `SECURITY DEFINER` with a pinned `search_path`.**
  Without the pin that function is a privilege-escalation vector, because a caller
  could shadow the tables it reads. It is **not sharing-only**: six SELECT policies
  call it (vehicles, devices, batteries, crank_events, alerts, waveforms), so it
  cannot be dropped, and revoking `EXECUTE` from `authenticated` would fail every
  read of those tables. `anon` can no longer execute it
  (`20261001110000_privilege_hygiene.sql`, applied; check with
  `has_function_privilege('anon','public.can_read_vehicle(uuid)','execute')`).
  `vehicle_shares` has no writer in the app and 0 rows, so the function exists only
  for six policies' owner check and the unbuilt sharing feature - a recorded
  product decision (`OPEN_WORK.md` item 4), not an oversight.
- **Crank events are keyed `(owner_id, device_id, seq)`**, and the same triple keys
  waveforms; devices are `(owner_id, device_id)`. The owner is part of the key
  because a device id is only unique within an owner: the simulator's ids were
  identical on every install, and a reinstall used to mint a new identity while the
  old rows kept the ids (`20260820210000_owner_scoped_device_keys.sql`).
  The upsert is idempotent, which matters because a sync interrupted halfway is the
  normal case, not the exception.
- **Raw samples DO reach the cloud, incrementally.** There is a `samples` table
  (`(owner_id, device_id, epoch_s)`). Each sync pushes the rows past a per-device
  watermark, with an overlap of the reboot lookback plus an hour
  (`src/domain/syncWindows.ts`, `SAMPLE_PUSH_OVERLAP_S`), never older than 30 days.
  Hourly rollups (`sample_rollups`) are the long-range store.
  `purge_old_samples(keep_days)` exists to bound the table and is
  **called by nothing**: there is no `pg_cron` (the extension is not installed), so
  retention is a function nobody runs. It is `SECURITY INVOKER` and executable by `service_role`
  only (the privilege migration revoked `anon` and `authenticated`).
  `samples.soc` is non-null only for the simulator device.
- **Analysing the cloud data: use the `_real` views.** 200 of the ~220
  `crank_events` and every non-NULL `samples.soc` come from the simulator device
  (`transport = 'sim'`). `crank_events_real` and `samples_real`
  (`20261001180000_real_measurement_views.sql`) exclude them, and run with the
  caller's row level security. Any figure quoted from the cloud should come from
  those views, or from a join on `devices.transport <> 'sim'`. Not-sim is still not
  the same as a valid crank: also filter on the record's flags.
- **Nothing server-side evaluates alerts or sends push.** Alerts are raised on the
  phone inside a BLE sync; `alerts.notified_at` is NULL on every row and
  `push_tokens` is empty. See `OPEN_WORK.md`.

## Direction of authority

**The account is the system of record, and the phone is a cache of it** - which is
what `resetAll()`'s comment in `src/db/index.ts` and `pullEverything()` in
`src/lib/sync.ts` both assume. A signed-in phone pushes everything it holds, and a
phone that has none of it (a reinstall, a second phone) pulls it back: vehicles,
batteries, device pairings, crank summaries, the 60 newest waveforms per device
(older traces are fetched on demand), OCV readings.

On a **conflict** the phone wins: every pull write is insert-if-absent, because the
phone that took the reading knows more about it than the mirror does, and a pull
that overwrote could roll back a measurement taken while offline. "Local wins a
conflict" and "the account is the system of record" are not in tension: one is about
what happens to a row both sides have, the other about where the data survives.

## Values the database keeps against a stale device

Every phone pushes whole rows. `20261002050000_stale_push_guards.sql` turns back a push whose stamp is older, but
an EQUAL stamp passes. On 2026-12-02 that let a JS 81 phone undo a restore of the vehicles' dates (OPEN_WORK E46).
Later triggers hold specific values whatever the stamp. Every rewrite seen so far stamped a LATER time than the truth (a restore's "now", or a pull applying another phone's archive), so the earliest stamp any copy holds wins. Nothing in either raises, so no device's sync fails.

| Trigger | Rule | Migration |
|---|---|---|
| `trg_keep_battery_removal` on `batteries` | `removed_at`, once set, is never cleared. A NULL keeps the stored value; a different time still lands. | `20261120150000` |
| `trg_keep_earliest_vehicle_stamps` on `vehicles` | `created_at` only moves earlier. While the stored and the pushed row are both archived, `archived_at` only moves earlier. Otherwise an equal `updated_at` cannot archive or unarchive. Archive, unarchive and re-archive with a newer stamp pass, but an unarchive plus re-archive inside one push keeps the earlier archive time. | `20261202210000` |
| `trg_keep_earliest_device_created` on `devices`, `trg_keep_earliest_battery_created` on `batteries` | `created_at` only moves earlier: a restore's clock never replaces the original. | `20261202210000` |

These rules apply to every role, the SQL editor included. A hand correction that breaks a rule (reopening a battery,
moving a creation date later, changing an archive time) reports success and changes nothing, unless the trigger is
switched off for that one transaction:

```sql
begin;
alter table public.vehicles disable trigger trg_keep_earliest_vehicle_stamps;   -- or batteries / trg_keep_battery_removal, ...
update public.vehicles set archived_at = ..., updated_at = extract(epoch from now())::bigint where id = '...';
alter table public.vehicles enable trigger trg_keep_earliest_vehicle_stamps;
commit;
```

Bump `updated_at` in any hand correction, so every phone's pull takes the row.

## Accounts, and the anonymous leftovers

The app no longer creates anonymous sessions: `ensureSession()` returns the
existing session or null and never signs in (`src/lib/supabase.ts`), and the app asks
for an email and password (or an email code) before it opens, so a session exists
before anything syncs. Signing in therefore makes the cloud copy recoverable on a new
install, which the earlier anonymous design could not do.

Two caveats remain. `src/app/account.tsx` still handles the `'anonymous'` account
state, because anonymous users already exist: on 2026-10-01, 21 of 23 rows in
`auth.users` were anonymous (`select count(*) filter (where is_anonymous), count(*)
from auth.users`). Their data is reachable only from the phone that created it, and
signing out of one is permanent data loss. Whether anonymous sign-ins are also
disabled in the Auth settings is a dashboard setting this repo cannot see; it is a
product call for Chris.

## The WiFi uplink (`device_live`, two edge functions)

Firmware 0.35.0's `batterybuddy_wifi16` build, on a board with a 16 MB module, joins
WiFi every 15 min parked and every 60 s with the engine running, posts one snapshot,
and switches its radio off (firmware repo `docs/PLAN_WIFI_UPLINK.md`). The 4 MB
boards run the `batterybuddy` build, which has no radio code. Schema:
`20261022120000_wifi_uplink.sql`. Code: `supabase/functions/`.

**What the board sends.** The JSON from the firmware's `src/UplinkPayload.h`: a few
health fields plus the Telemetry (28 B), RawState (124 B) and Status (40 B) BLE frames,
base64, byte for byte as the board seals them for BLE, CRC-16 included. The app
decodes the cloud copy with the same `src/device/codec.ts` it uses over BLE.

**The device writes only `device_live`, only through `device-ingest`, with a
revocable per-device token**, minted server-side - `OPEN_WORK.md` section G's
requirement, because a service key on a board in a car park is extractable by anyone
with the car:

| | |
|---|---|
| `device_uplink_tokens` | One row per minted token: `owner_id`, `device_id`, `token_sha256`, `created_at`, `revoked_at`, `last_used_at`. Only the **sha256** of the token is stored. At most one active (unrevoked) token per `(owner_id, device_id)`. RLS on with **no policy**, and every privilege revoked from `anon` and `authenticated`: only the edge functions (service role) can see it. |
| `device_live` | The newest snapshot per `(owner_id, device_id)`, overwritten by each accepted post (no history). `received_at` is the **server's** clock and is the snapshot's age. The three frames as base64 are the record; `volts`, `amps`, `temp_c`, `soc_pct`, `soh_pct`, `telemetry_flags`, `crank_count` are the function's decode of Telemetry for queries, NULL where the board sent its no-reading sentinel. RLS: the owner may `select`; no client role may write. Not in the realtime publication: the app polls it. |
| `device_live_ingest(...)` | The upsert and its 5 s rate limit, as one statement (`on conflict ... do update ... where received_at <= now() - 5 s`), so two racing posts cannot both pass. `SECURITY INVOKER`, `EXECUTE` for `service_role` only. |
| `rotate_device_uplink_token(...)` | Revokes the pair's active token and stores the new hash in one transaction. Same privileges. |
| `firmware_releases.channel` | Also accepts `stable-wifi16` and `beta-wifi16`. A separate channel, not a variant column, because every app before this one asks for `channel = 'stable'` with no variant filter: a wifi16 image on its own channel can never be offered to a 4 MB board by an old app. |

**`device-uplink-token`** (`verify_jwt = true`). The signed-in app POSTs
`{"device_id": "<12 hex>"}`. The function checks, **with the caller's own JWT** (so
row level security applies) and `owner_id = the caller`, that the `devices` row
exists (else 404 `device_not_found`); revokes that board's active token; stores the
sha256 of 32 fresh random bytes; and returns `{"token": "<64 hex>", "device_id"}`.
The plaintext is in that response and nowhere else: never stored, never logged. The
app hands it to the board over BLE (`SetUplinkToken`).

**`device-ingest`** (`verify_jwt = false`: the board has no Supabase session; the token
is the authentication). `POST` with `Authorization: Bearer <64 hex>`; the owner and
the device come from the token's row, never from the body. Answers, as JSON:

| status | `error` | when |
|---|---|---|
| 200 | - | written; body `{"ok": true, "server_epoch": <unix s>}` (the board only logs the time) |
| 400 | `bad_json`, `not_object`, `bad_version`, `bad_field`, `bad_base64`, `bad_length`, `bad_crc` (+ `field`) | the body is not the v1 schema, or a frame has the wrong length or CRC |
| 401 | `bad_bearer` / `token_rejected` | no `Bearer <64 hex>` / unknown or revoked token |
| 405 | `method_not_allowed` | not `POST` |
| 409 | `device_mismatch` | the body's `dev` is not the token's device |
| 413 | `body_too_large` | over 4096 bytes (the firmware's longest body is ~560) |
| 429 | `rate_limited` | that board's row was written less than 5 s ago |

**Security, in short** (the plan's section 7): a stolen token can overwrite one board's
`device_live` row, at most every 5 s, and re-running WiFi setup in the app revokes it.
Minting needs a `devices` row under the caller's account and nothing proves possession
of the board - the same class as the accepted, unauthenticated BLE risk (`CLAUDE.md`,
D2), not a new one.

**Tests.** `deno test supabase/functions` (no permissions, no network) runs the
validator, the CRC, the firmware's golden body (`_shared/uplink_golden.ts`, the
firmware's `kUplinkJson`) and both handlers against a fake database.
`__tests__/wifiUplinkCloud.test.ts` (in `npx jest`) pins the migration's privileges and
cross-checks the function's decoder against `codec.ts`. `tsconfig.json` and jest both
exclude `supabase/functions`: it is Deno code.

**Deploying** (Chris; in this order, after review). Through the repo wrapper, so the
token in `.env.local` - not the keychain - decides the account:

```bash
npm run supabase -- db push                                          # 20261022120000_wifi_uplink.sql
npm run supabase -- functions deploy device-uplink-token
npm run supabase -- functions deploy device-ingest --no-verify-jwt
```

Both functions read only `SUPABASE_URL`, `SUPABASE_ANON_KEY` and
`SUPABASE_SERVICE_ROLE_KEY`, which the edge runtime provides: no secret to set.
