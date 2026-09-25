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

### 0. HIGH — the divider constant is wrong, so every voltage reads 2.00 % high
`src/device/contract.ts:14` (this repo) · `src/VoltScale.h:41` (firmware repo)

Found 2026-09-25 while reviewing the PCB for V2, and confirmed three ways.

Both this file and firmware state the battery divider as **R4 = 14.3 kΩ,
R5 = 1.00 kΩ, ratio 1/15.30**. R4 is **14.0 kΩ**. The board's R4 is LCSC
`C2692774` = **PTFR0805B14K0N9, 14.0 kΩ ±0.1 % 10 ppm, 0805**, which is what the
frozen production BOM actually sent to JLCPCB on 2026-09-13
(`releases/v1.0-ordered-2026-09-13/kicad/production/BatteryBuddyV1_bom.csv`,
line `R4,0805,1,14k,C2692774`). The `14.3 kΩ ±0.05 % 1206 ERA-8ARW1432V` text
lives only in the schematic's *Description* field — which is demonstrably stale
across this schematic: R8 and R9 both carry a Description reading "1 kOhms
±0.01 %" while being 100 k and 15 k, and R6's names a part in the wrong package.
The schematic's *Value* field said `14k` and was right.

The argument that R6 = 931 Ω corroborates 14.3 k does not discriminate:
14.0 k‖1 k = 933.3 Ω and 14.3 k‖1 k = 934.6 Ω, and **931 is the nearest E96
value to both**.

So the true ratio is **15.000**, `kVoltageScale` should be
`15.000 × 1.005522 = 15.083`, and the compiled 15.384 reads **2.00 % high** —
about **250 mV at 12.6 V**. That is the entire span between 50 % and 100 % state
of charge, in the direction that reports a tired battery as healthy, and it
feeds SOC, SOH, the OCV anchor and every crank record.

**Fix:** `kDividerTopOhms = 14000.0f` in the firmware's `src/VoltScale.h`, and
correct the header comment here. ⚠️ **Check `Calib::load()` first** — a board
already calibrated with `cal volts` carries a trim in NVS that partly
compensates, and it is applied on top; the NVS magic may need bumping again the
way the PGA-loading change did, or those boards will jump 2 % the other way.

Full derivation, with the LCSC lookups: `Senior Design PCB/current/VERSION.md` §3.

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

## Blocked on Chris — cannot be done from this machine

1. **`supabase/migrations/20260925120000_location_points.sql` is written and NOT
   applied.** `npx supabase db push --linked` fails with a 403: the CLI keychain
   on this Mac is signed in as the GoHustlr account, which has no access to this
   project. `docs/SUPABASE.md` already documents the fix — put a personal access
   token (`sbp_...`, from <https://supabase.com/dashboard/account/tokens> signed
   in as the account that owns this project) into `.env.local` as
   `SUPABASE_ACCESS_TOKEN`, then `npm run supabase:doctor` and
   `npm run supabase -- db push --linked`. A token is a credential, so it is his
   to paste, not mine to handle.
   Until then routes are recorded and drawn from the phone's own SQLite and are
   simply not mirrored. The push is in its own try/catch precisely so the missing
   table cannot take the device upload down with it.

2. **Firmware 0.13.0 is committed and pushed and has not been flashed.** No ESP32
   is attached to this Mac and the firmware toolchain is on his Windows PC.

3. **`zero` on the serial console, once, before coulomb counting means anything.**
   The current zero is the only genuinely per-board calibration.

## Asked for by Chris and not yet built

### PLAN agreed 2026-09-25 — raw data, reclaim, reboot, export

Four workstreams. Order is by dependency, not by size: nothing can be exported
that was not stored, and nothing can be reclaimed that is not known durable.

**P1 - DONE (firmware 0.8.0).** a reboot changes nothing. "If it reboots, then so what?" Everything
the estimators learn currently lives in RAM only: `Soc::Tracker`'s soc,
anchored flag, the 8 learned efficiency gains, and the trip accumulators. A
power cut, a blown fuse or an OTA update throws all of it away and restarts
from published defaults. ⚠️ The restored SOC must carry an AS-OF timestamp and
lose confidence with age: the car keeps drawing parasitic current while the
board is unpowered, so a value from a week ago is a guess, not a measurement.
NVS, written on a cadence that respects erase cycles.

**P2 - raw inputs for everything, not just cranks.** A crank already stores its
raw waveform. SOC, coulomb counting and OCV store only the ANSWER. Expose the
inputs over BLE: amp-seconds in/out, the learned gain table, V0/V1/V2 with
their timestamps, and R0 with the temperature it was measured at, unnormalised.

**P3 - those raw inputs stored on the phone and in Supabase**, same as crank
data, so any version of the maths can be re-run over recorded history. This is
what makes the CDR-vs-Arrhenius comparison answerable about the PAST rather
than only going forward.

**P4 - flash reclaim, driven by the phone.** The ESP32 has no WiFi and cannot
see Supabase, so the phone tells it. Two marks in NVS: received-by-phone and
confirmed-in-cloud; only the second authorises reuse, and reclaim is lazy - a
waveform is dropped when the space is needed, not when it becomes eligible.
Separating the 96-byte summary from the 32 KB waveform takes the device from 12
remembered cranks to thousands.

**P5 - DONE (JS build 7).** an export you can aim. Today it is one button producing one combined
CSV. It should let you choose vehicle, data type, date range and specific
cranks; emit raw numbers as well as derived; and include the graphs.

---


**This section exists because things he asked for got lost in a long session.**
"Remove the demo vehicles button" was asked for once, not done, and had to be
asked for again. Anything he says to do goes here the moment he says it, before
the work starts, so the next session finds it whether or not this one finishes.

### A. Flash reclaim once a record is safely in the cloud
His design, and it is right: the ESP32 should be able to reuse flash for new
events once the existing ones are durable. Two things must be true first.

⚠️ **A BLE ACK IS NOT DURABILITY.** There are two hops — device → phone, and
phone → Supabase — and the device can only observe the first. Deleting on the
BLE ack means a phone that is reinstalled, or that never gets signal, takes the
only copy with it. So: two watermarks in NVS, `acked_seq` (the phone received
it) and `durable_seq` (the phone confirmed Supabase has it), and only the
second may authorise reuse.

⚠️ **RECLAIM LAZILY, NOT EAGERLY.** Free flash has no value; retained data
does. A durable record is marked reclaimable and only actually overwritten when
the space is needed, so the device keeps a local copy for as long as physically
possible.

The real capacity win is separating the two: a crank RECORD is 32.9 KB and the
ring holds twelve, but its metadata is 96 bytes. Keeping a large metadata ring
and treating waveforms as the reclaimable part takes the device from 12
remembered cranks to several hundred.

### B. The guided calibration flow and the commissioning gate
The bench procedure is now ONE required step — the current zero — because the
0.55 % PGA loading is compiled in and the shunt is a project constant, so
voltage is a meter check rather than a correction. `Calib.complete()` and the
calibration date are already reported over BLE. What does not exist is the
app-side flow that walks an installer through it, or the gate that refuses to
commission an uncalibrated board.

### C. Raw accumulators over BLE
Amp-seconds in and out, V0/V1/V2, R₀ with its temperature — so the estimators
can be re-run over recorded history instead of only forward from now. He
approved this ("the more data, the merrier"). It needs contract space and a
decision about whether it rides the existing bulk channel.

### D. On-device OCV recovery windows, and SOC/learned gains persisted to NVS
The estimator learns and then forgets across a reboot.

### F. Trip records with GPS - BUILT 2026-09-25, needs a real drive to confirm

Asked for: "Trip record recorded with GPS from phone. Add button on nav bar...
a map and you could see where we were pulling current... like a heat map for a
run." And the constraint that matters: **"for testing, we're going to be doing
some cranks and there's going to be no trips"** - a driveway bench crank must
not invent a journey.

Built: `src/domain/trips.ts` derives a drive from the current log alone (>= 2
min above 13.2 V, gaps under 5 min joined), so a bench crank produces no trip
and is listed separately as a start with no drive. `src/lib/tripTracker.ts`
asks for location **only when a drive begins**, never at launch.
`src/domain/route.ts` joins the fixes to the log **by time, not by index** - the
streams run at different rates - and leaves a stretch uncoloured rather than
guessing. `src/ui/RouteMap.tsx` draws it, one polyline per pair.

**Still unproven on hardware.** Everything above is asserted by 58 unit tests
and none of it has seen a real drive. What a drive has to confirm:
- the fixes actually arrive while the app is backgrounded in a pocket
- a trip's start and end land where the drive did, not on the idle before it
- the route and the current line agree about where charging started

**A known limit, not a bug: two minutes of IDLING is listed as a drive.** A
trip is derived from the charging current, which cannot tell an idle from a
journey, and requiring movement to call it a drive is not available - a real
drive taken without the phone has no route at all and would be deleted by that
rule. When a route WAS recorded and it covers under 100 m, the detail page says
so in those words rather than reporting a journey. A bench crank that does not
run two minutes still produces no trip at all, which is the case Chris named.

Deliberately NOT done, and each needs a decision rather than time:
- **Background location beyond the drive.** `isIosBackgroundLocationEnabled` is
  on, but nothing runs a task when the app is killed. A drive taken with the
  app swiped away records nothing. Fixing that means a background task and an
  App Store justification for always-on location.
- **A true heat map** (density shading) rather than a coloured route. The route
  answers Chris's question; a heat map needs many drives over the same roads
  before it shows anything a line does not. `react-native-maps` already exports
  a `Heatmap` component, so the work is the weighting (current magnitude per
  point) and the data, not the rendering.
- **Android maps.** `react-native-maps` on Android needs a Google Maps API key
  in the manifest. iOS uses Apple Maps and needs nothing. The same trap as the
  other project's `mapsAvailable()`.

### E. Streamline battery setup
He asked why Ah is needed at all. It is the coulomb-counting denominator, but
most of what commissioning asks for could be derived from the CCA rating and a
group size. Not yet looked at properly.

---

## Closed

- **The device's SOC and SOH estimators were never running.** soc::Tracker was
  fed samples and never anchored, so closeWindow() returned on its first line
  every minute and learn() had no caller anywhere; g_battery_cca was declared
  and never assigned, so the SOH gate never passed. Both compiled, passed their
  host vectors and published nothing. Wired up and persisted across reboot in
  firmware 0.8.0.
- **An export you can aim**, carrying raw measurements beside derived ones and
  both temperature normalisations. Hand-written zip, because a library would
  move the Expo fingerprint.
- **49 identical alerts, and "Got it" that did nothing.** `upsertCloudAlert`
  merged the snooze as `MAX(COALESCE(a,0), COALESCE(b,0))`, which is 0 for two
  NULLs, so every alert that round-tripped through the cloud came back with
  `snoozed_until = 0`. The dedupe asked `> now` (false at 0) and the inbox
  asked `<= now` (true at 0), so an alert was invisible to one and visible to
  the other and a new copy was raised every sync. Separately, the dedupe
  required `acknowledged_at IS NULL`, so dismissing an ongoing condition
  re-armed it. Fixed with `resolved_at`, one shared predicate module, and a v7
  migration that collapses the damage; 19 tests against real SQLite, both
  defects reintroduced to confirm they fail.
- **The firmware version went backwards after a reflash.** Devices were the
  only synced table with no last-write-wins rule, so a cloud pull put the old
  version back two minutes after connect wrote the new one. Now compares
  `last_seen_at`.
- **Demo vehicles.** The scanner offered simulated monitors beside real
  hardware, so pairing one put a fake vehicle in the fleet, the CSV export and
  every count. Removed, along with the Settings button that existed to undo it.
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
