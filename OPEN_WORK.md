# Open work

Confirmed-but-unfixed findings, worked highest-severity-first. From the
adversarial audit of 2026-08-20 (five independent lenses, each finding
re-verified by a second pass instructed to refute it).

**A finding does not count until it is in this file.** Two of these were caught
only because a probe was run against the real modules rather than reasoned
about; an audit that ends in a chat transcript has not been recorded.

Every item below was CONFIRMED against real code with a file:line, not
speculated. Where a claim was refuted it was dropped rather than softened.

---

## Open — fix before the demo

### 1. HIGH — a fresh commission stores every crank with `battery_id = NULL`, permanently
`src/state/store.ts:230` · `src/app/connect.tsx:79` · `src/app/commission.tsx:74`

This is the demo path exactly: empty fleet → "Add a monitor" (`index.tsx:40`,
no `vehicleId`) → `connectTo(d, null)` → `activeVehicleId` stays null →
`/commission` creates the vehicle and battery but never sets `activeVehicleId`
→ Sync runs with `battery = null` → every crank is inserted with a NULL
battery. `refreshFleet` then reads `listCranks(deviceId, 30, battery.id)`, gets
zero rows, and reports `insufficient-data` forever. Nothing re-stamps those
rows, and `maxCrankSeq` excludes them from any refetch, so the condition is
permanent for the life of the install.

**Fix:** set `activeVehicleId` in `commission.tsx` after `createVehicle`; in
`store.sync()`, fall back to the device row's `vehicle_id` rather than writing
NULL. ~20 min, client-only, ships over the air.

### 2. HIGH — the device's crank `seq` resets to 1 on every power cycle, and no crank ever syncs again
`firmware/main/bb_state.c:96-100` · `src/state/store.ts:232`

`bb_state_init()` does `memset(&S, 0, sizeof S); S.next_seq = 1;` and the only
NVS blob is `S.cfg`. The device id is MAC-derived, so it is stable across the
reset while the seq namespace collides. The phone holds `maxCrankSeq = N`, asks
for `seq > N`, and gets nothing — silently, forever, while the 200-slot RAM ring
rotates the evidence out. An ESP32 on a bench gets power-cycled constantly.

`docs/ARCHITECTURE.md:89` already prescribes the boot counter that would fix it.

**Fix without reflashing:** `Telemetry.crankCount` is already decoded
(`src/device/contract.ts:185`) — in `store.sync()`, if the device's count is
below local `maxCrankSeq`, treat it as a reboot and pass `since = 0`.
**Durable fix:** boot counter in NVS, key on `(device_id, boot_id, seq)`.

### 3. MEDIUM — a baseline is adopted from *any* battery lacking one, so a used battery reads 100 % forever
`src/state/store.ts:236-243`

The comment says "if this battery has no baseline yet **and it was commissioned
as new**", but only the first half is tested. Commission a battery that is
already three years old and its current, degraded resistance becomes its
"when new" reference — so it reports ~100 % health for the rest of its life.
This is the same failure direction as the raw-baseline bug fixed in `3bda815`:
the device silently stops being able to condemn anything.

**Fix:** only adopt a baseline when the battery was commissioned as new — the
commission flow knows this and the column exists (`baseline_source`).

---

## Open — fix eventually

### 4. MEDIUM — "visible from more than one phone" is not true in the shipped build
`src/app/settings.tsx:76-78` · `src/lib/sync.ts:124-144`

Two independent blockers: identity is per-device anonymous with no sign-in, and
**nothing in `src/` ever writes `vehicle_shares`** — so a second phone's
`select from vehicles` returns nothing. Even where a pull does return rows, only
`vehicles` are pulled: no devices, batteries, cranks or rollups, so they render
as empty shells. Sync today is a one-way backup of one phone, which is useful
and worth having — the copy should say that instead.

### 5. MEDIUM — a lost anonymous identity is silent and unrecoverable
`src/lib/supabase.ts:63` discards the error from `getSession()`, so a revoked
token quietly mints a *second* anonymous user and everything under the old uid
becomes unreachable. `signOutCloud` has zero callers, so there is no deliberate
reset either. `docs/SUPABASE.md:171-175` documents the limitation honestly; the
in-app copy does not.

### 6. MEDIUM — "This cannot be undone" is false, and the wipe leaves ghost vehicles
`src/app/settings.tsx:34-53` → `DB.resetAll()` touches local SQLite only. Wipe
then Sync and the pull re-inserts the vehicles with no device, battery or
history — permanently blank cards. "Load demo fleet" then returns silently
because `store.ts:272` bails when any vehicle exists.

### 7. MEDIUM — rotate the App Store Connect key down to App Manager
The key is Admin-scoped (confirmed: it can list `/v1/users`) and is shared with
GoHustlr, a live payments app. Permissions were tightened to 600/700 on
2026-08-20, which closes the local exposure; the shared blast radius remains.
Mint a second key at **App Manager** and point `ASC_KEY_PATH` / `eas.json:39` at
it. Note `scripts/invite-testers.sh` will stop working — `POST
/v1/userInvitations` requires Admin. That is the correct outcome; invite testers
from the web UI.

### 8. LOW — the cloud rollup mirror fabricates three columns
`sync.ts` sends `a_min: null, a_max: null, n: 1` while the local row has real
values, because `listRollups` never selects them. Harmless today (nothing reads
the mirror), wrong the moment anything does.

### 9. LOW — the sync alert reports rows attempted, not rows changed
Every tap prints the same "Uploaded 3 vehicles, 600 crank events…", including a
no-op sync, which reads as a re-upload loop.

### 10. LOW — two screens give contradictory crank counts one tap apart
`vehicle/[id].tsx:36` fetches with limit 40 and renders "See all 40"; the screen
it opens uses limit 300 and prints "200 recorded starts".

---

## Closed

- **SoH depended on the temperature mix of recent cranks.** A healthy battery
  with five cold and five warm starts read 41 % and raised a critical "replace".
  Fixed in `7bae0de`; three regression tests, verified to discriminate.
- **The commissioning baseline was stored raw**, so a genuinely 40 %-worn
  battery reported 97.8 % and a new one commissioned hot reported 78.6 %.
  Fixed in `3bda815`; seven tests.
- **`computeSoh` ignored the firmware's own NO_START / REST_UNCERTAIN flags**, so
  a no-start morning reported 100 % health and 4841 CCA. Fixed in `707dc31`.
- **A green "Good" pill on a vehicle with no usable cranks**, and `?? 1` sorted
  it top of the fleet. Reachable *because* of `707dc31`. Fixed in `2fd7eb9` via
  `displaySoh()`.
- **Demo device ids collided globally**, so the second tester to sync was wedged
  with a raw Postgres error and no recovery. Keys are now owner-scoped; migration
  applied to the live database and verified with two real anonymous identities.
- **Sync attributed every crank to the current battery**, so a replacement
  inherited the dead battery's history in the cloud. Fixed in `7bae0de`.
- **The ASC key was world-readable.** Now 600, its directory 700.

## Refuted — do not re-raise
- RLS confidentiality against a stranger holds; no anonymous user can read
  another's vehicles, batteries, cranks, rollups or alerts. The `vehicle_shares`
  findings are schema-shape issues with **zero writers in the codebase**, so
  they are not live holes.
- No secret is in either repo's git history. The Supabase anon key is genuinely
  the anon key, is designed to ship in a client, and is guarded by RLS — its
  presence in the bundle is the design, not a leak. The bundle was checked: no
  `service_role` string appears in it.
