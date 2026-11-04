# CLAUDE.md - BatteryBuddy

Loaded automatically in every session on this repo, local or cloud. Everything
here is here because a session got it wrong once.

@AGENTS.md

## What this is

A 12 V lead-acid starter-battery monitor by Impulse Engineering (Chris Malson,
Luke Voelker). An ESP32 board in the engine bay measures voltage, current and
temperature; an Expo/React Native app reads it over BLE; Supabase stores the
history. It is a senior design project, so the deliverable is a DEFENSIBLE
measurement, not a plausible one.

## Three repositories, and which firmware is real

| What | Path on Chris's Mac | Remote / branch |
|---|---|---|
| This repo - app + Supabase | `~/Documents/BatteryBuddy` | `chrismalson1108/BatteryBuddy` `main` |
| **Firmware (the live one)** | `~/Documents/Senior-Design-2336-BatteryBuddy` | `LukeVoelker/Senior-Design-2336-BatteryBuddy` `main` |
| PCB (KiCad) | `~/Documents/Senior Design PCB` | `chrismalson1108/BatteryBuddy-Hardware` `main` (the Mac checkout may be on a local `v2-changes`; the remote had only `main` on 2026-10-01) |

**THERE ARE TWO FIRMWARE TREES AND ONLY ONE SHIPS.** This repo contained
`firmware/` - an ESP-IDF prototype, abandoned since 2026-09-24, with no
`Version.h` and none of the current opcodes. Its **sources were removed
2026-09-28 in 24488c9**, but `git add -A` in 2e4552d ("Record JS build 30 as
published") swept 1,476 of its build products back in. They were removed again
in 1ac9d34. `git ls-files firmware` must print nothing, and
`__tests__/repoHygiene.test.ts` fails if it does not.

The root `.gitignore` deliberately does NOT ignore `firmware/`. `.gitignore` is
an expo-updates fingerprint input, so editing it changes the OTA runtime hash
and strands every installed build.

The trap is historical; the reason is not. A session that re-adds a firmware
directory here recreates it exactly. The firmware on the board is the
**PlatformIO / Arduino** tree in `Senior-Design-2336-BatteryBuddy`. Edit the
wrong one and it builds, tests, commits, and never reaches the hardware. Check
`src/Version.h` exists before believing you are in the firmware repo.

In a cloud session, clone the firmware repo yourself if it is not checked out,
and say plainly if you cannot - do not silently work on one repo.

## The wire contract is written twice and drifts silently

`src/device/contract.ts` here and `lib/Ble/src/Ble.cpp` in the firmware are the
same byte-exact BLE protocol in two languages. A changed offset, packet size or
opcode misreads on the other side - a CRC failure if you are lucky, plausible
garbage if you are not. When you touch either:

- prefer a **spare byte**, so older firmware still decodes and no following
  offset moves (that is how flash size was added in 0.19.0);
- update `__tests__/contractVectors.test.ts` and confirm the golden hex is
  unchanged where it should be;
- `__tests__/commandOpcodes.test.ts` pins the opcodes. `ForgetWifi` was once
  `0x0a`, which is `OtaBegin` - sending it would have begun a firmware transfer.
- `__tests__/fixtures/firmware_vectors.json` holds hex emitted by the FIRMWARE's
  own packers. The firmware's `test/wire_vectors.cpp` asserts the identical
  literals, so a change on either side breaks a test on that side.

## The gate

```bash
npx tsc --noEmit && npx jest
```

CI runs the same gate on every pull request and every push to `main`
(`.github/workflows/app-test.yml`: `npm ci`, `check-rnmaps-defines.mjs`,
`tsc --noEmit`, `jest --ci`). It never runs `check-ota-runtime.mjs --record`
and never calls eas.

Shipping the app is an OTA and has two preflights that are not optional.
`scripts/ota.sh "message"` runs all four steps below, in order, and runs
`--record` only if the publish exited 0. `EAS_DRY=1` prints the steps and runs
none of them.

```bash
node scripts/check-rnmaps-defines.mjs   # one byte drifts the EAS fingerprint
node scripts/check-ota-runtime.mjs      # refuses a publish no installed build can receive
npx eas-cli update --branch production --environment production --platform ios --message "..."
node scripts/check-ota-runtime.mjs --record   # ONLY after eas update exits 0
```

⚠️ **`--record` IS A SEPARATE STEP BECAUSE THE CHECK MUST NOT MARK ITS OWN
HOMEWORK.** It used to write `.last-published-build` on a successful check, so
a read-only preflight asserted that a release had happened: running it twice
without publishing refused the second run against a build that was never
shipped, and a preflight that passed before a publish that then FAILED left the
stamp naming a version nobody can install. Both happened on 2026-09-27, and
because the stamp is tracked in git the false value was committed twice.

Bump `JS_BUILD` in `src/version.ts` on **every** publish; `check-ota-runtime`
enforces it. A bare `eas update` with no `--platform` tries to export web, fails,
and publishes nothing.

⚠️ **SOME EDITS MOVE THE EAS FINGERPRINT, AND AN OTA CANNOT CARRY THEM.**
Verified: `app.json` version / `ios.buildNumber` / `android.versionCode`,
`eas.json`, `.gitignore`, and adding or removing a native dependency.
`package.json` "version" does not. Bundle these into the next native build and
update `EXPECTED_RUNTIME` deliberately, in its own commit.
`NSLocalNetworkUsageDescription` in `app.json` is stale (there is no Bonjour or
mDNS code) and is left for that build.

`patches/expo-modules-jsi+57.0.5.patch` is load-bearing - Xcode 26 rejects
`SWIFT_RETURNS_RETAINED` on a constructor and the error reads like an SDK
incompatibility. `patch-package` runs on postinstall; do not delete `patches/`.

## What is measured, and the honesty rule that follows

The board carries a **TI ADS131M02**: two channels, 24-bit, **simultaneously
sampled**. That is the whole engineering argument - because voltage and current
are captured at the same instant, `R = dV/dI` during a crank is a real
measurement rather than timing error. Never propose anything that multiplexes
one converter between the two channels.

Lead-acid terminal voltage only means state of charge after the battery has
rested. So every figure carries a qualifier (Confirmed / Good / Estimated /
Rough), and the OCV estimate uses the CDR's three-window extrapolation -
`V_OCV = (V0*V2 - V1^2) / (V0 - 2*V1 + V2)`, with V0, V1, V2 averaged over 5-25,
25-45 and 45-65 minutes since the load came off (the first five minutes are a
discarded settle, not an offset) - guarded by `looksLikeRelaxation()` so a fit that is
not physically a relaxation curve is **refused rather than published**.

**Never widen a qualifier, loosen that guard, or publish an unguarded number to
make a screen look better.** A wrong number that looks right is the worst thing
this project can produce.

WARNING: **the current channel has never been zeroed on real hardware.** The
amplifier's worst-case offset through the 100 microhm shunt is +/-200 mA -
larger than the parasitic draw the board exists to measure - and the coulomb
counter integrates it into about 8 % of a 64 Ah battery per day of pure drift,
producing a state of charge that looks entirely reasonable throughout. Treat
every current and amp-hour figure as carrying that uncertainty until `zero` has
been run with the vehicle cable off the busbar.

## Known, accepted risk: the BLE GATT server is unauthenticated

As of 0.28.0 the GATT server has no encryption, bonding or authentication. Any
BLE central in range can issue every command (clear cranks, reboot, zero the
current channel, set the clock) and can flash firmware. OTA integrity is a
client-supplied CRC-32. That is integrity, not authenticity: the release row's
sha256 is provenance, and nothing in the field checks it.

The two hardenings that shipped stop a malformed client, not an attacker:
`ota::begin` refuses `crc32 == 0`, and SetTime is refused outside 2020..2100.
The proposal is in `OPEN_WORK.md`, "D2 - BLE/OTA authentication proposal (not
built)". Do not describe the board as protected.

## How to work

- **Read `OPEN_WORK.md` first, every session.** It is the backlog that outlives
  a session, including an "asked for by Chris and not yet built" list. Record a
  new request there **when he makes it**, before starting the work - in a long
  session his mid-turn asks get buried otherwise.
- **Diagnose from data before theorising.** Three wrong diagnoses were shipped
  on one fault (dead ADC, bad resistor, heat damage) when the cause was the ADC
  duty-cycling into STANDBY - found only by taking seriously Chris's own
  observation that it worked, stopped, and worked again after a reboot.
- A green build and a green suite cannot catch an unbound identifier or a screen
  nobody opened. Verify the actual screen, or say which parts only Chris can.
- Never weaken, skip or delete a test to make it pass.
- Say plainly what you did not get to. Unfinished is fine; silently dropped is not.
- Run the CLIs yourself - `supabase db push`, `eas update`, `git push`. Hand
  Chris only secrets, sign-ins, billing, physical work on the car, and product
  calls.

## In a cloud session

No hardware: no BLE, no USB, no ESP32, no flashing, no serial, no iPhone, no iOS
simulator. **No credentials by default**: `.env.local` is git-ignored, so a
clone has no Supabase token, no EAS token and no App Store Connect key - which
means no `db push`, no `eas update`, no `eas build` and no iOS build. Do not go
looking for credentials, and never commit them to make a session work.

⚠️ **IF CREDENTIALS ARE EVER ADDED, THEY COME FROM THE CLOUD ENVIRONMENT'S
SECRET STORE, NOT FROM THIS REPO** - see the cloud section at the bottom of
`.env.local.example` for what each one actually unlocks and what it costs.
The short version: `SUPABASE_ACCESS_TOKEN` administers the WHOLE ACCOUNT, and
this account owns GoHustlr - a live payments app - because Supabase has no
per-project token scope (`docs/SUPABASE.md`). The App Store Connect key is
Admin-scoped and shared with the same app.

⚠️ **AND MOST OF WHAT A CLOUD SESSION NEEDS DOES NOT REQUIRE ANY OF THEM.**
`npm ci`, `npx tsc --noEmit`, `npx jest`, `pio run` and the host vector suites
all run with nothing. To analyse recorded data, use the app's own export rather
than a database token: it already carries cranks, waveforms on their real `tMs`
axis, OCV with V0/V1/V2 and the fit, the estimator series with the gains split
into columns, samples, rollups, locations and GPX. That answers the same
questions as a live query with none of the blast radius.

`npm ci`, `npx tsc --noEmit`, `npx jest` and `git` all work. In the firmware
repo, `scripts/run_host_tests.sh` needs only g++ and python3.
`pip install -U platformio` then `pio run` builds the firmware when the proxy
allows `api.registry.platformio.org`.

Mac-only paths (`~/Documents/...`) are Chris's. A cloud session clones the
repos itself.

**Branch and PR, never push to `main` on either repo.** Chris cannot review a
firmware change by reading it - he has to flash it - so every change arrives as
a PR he reads first and flashes second. End with a "Needs Chris" list: deploys,
migrations to push, OTAs to publish, anything needing the board.

## Where things are

```
src/device/   contract.ts  THE normative spec: GATT UUIDs, byte layouts
              codec.ts     wire encode/decode, CRC-16
              bleTransport.ts / simTransport.ts / simEngine.ts
src/domain/   chemistry.ts estimation.ts alerts.ts batteryCatalog.ts route.ts
src/db/       SQLite schema + repository (batteries are a HISTORY, not a field)
src/app/      expo-router screens     src/ui/ theme + components
supabase/migrations/   `ls supabase/migrations | wc -l` files, project nykujnarummkpzvabcqc
scripts/      OTA preflights, App Store Connect, Supabase doctor
```

| Read | When |
|---|---|
| `OPEN_WORK.md` | Every session, first |
| `docs/AGENT_BRIEF.md` | Setting up a new session or subagent |
| `docs/ARCHITECTURE.md` | Design history (2026-08-20), not the spec - what shipped is the table at its top |
| `docs/HARDWARE_FINDINGS.md` | **Before trusting a current reading.** It was written against the 2026-08-20 schematic. As-built facts are in the firmware repo's HARDWARE_FINDINGS.md and the hardware repo's V2-CHANGE-LIST.md |
| `docs/REPRODUCE.md` | What a third party can verify, the simultaneity evidence, and what cannot be reproduced |
| firmware `docs/RESET_INVESTIGATION_2026-10-01.md` | **Before diagnosing a BLE disconnect.** The ~13 s resets are real board resets, cause unproven |
| `docs/SUPABASE.md` | **Before any `supabase` command** - the CLI defaults to the wrong account on this Mac |
| `docs/TESTFLIGHT.md` | Shipping a build |
| `docs/research/` | The six underlying fact-checked reports |

## Facts that rot - derive them, do not trust this list

```bash
grep -E 'kMajor|kMinor|kPatch' src/Version.h   # firmware repo
grep JS_BUILD src/version.ts                    # this repo
ls supabase/migrations | wc -l                  # this repo
cat .last-published-build                       # the last JS build actually published
```

Snapshot 2026-10-01:
- Firmware 0.28.0 was published to `stable` on 2026-10-01 at 20:22 UTC. The
  crash report follows as 0.29.0.
- Chris's board runs 0.25.0 and the second board 0.22.0 (the `devices` table).
- JS build 38 after the audit pass; 37 is the last published.
- The OTA runtime is `ae8ceabefd239839664673f23d97da2f8b94ed4a`.
- U3 is a **socketed** `ESP32-DEVKITC-32D` in two 19-pin `PPTC191LFBN-RC`
  headers, so the module swaps without a PCB revision.
- WiFi is blocked on flash ON A 4 MB MODULE. The app slot is 1.5 MiB (1,572,864 B).
  From firmware 0.35.0 a 16 MB DevKit runs the separate `batterybuddy_wifi16`
  build (3 MiB slots, 1,999,933 B) - live snapshots to `device_live` through the
  `device-ingest` function; OPEN_WORK E5 item 7, firmware `docs/PLAN_WIFI_UPLINK.md`.
  - Firmware 0.19.0 measured 1,321,717 B (84.0 %).
  - With WiFi, 1,718,637 B (109.3 %).
  - With WiFi + TLS + HTTPClient, 1,887,965 B (120.0 %).

  WiFi POWER figures anywhere in the docs are datasheet-model estimates, not
  measurements (`OPEN_WORK.md` section G).
