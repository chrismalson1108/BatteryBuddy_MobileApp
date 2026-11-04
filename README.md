# BatteryBuddy

A mobile app for a 12 V lead-acid starter-battery monitor, by **Impulse Engineering**.

It connects to an ESP32-based sensing board over BLE, commissions it against a specific battery, and reports **state of charge**,
**state of health**, and every **cranking event** — across a fleet of vehicles.

---

## What the hardware measures

Written against the real BatteryBuddy board (the **V2.8** PCB going forward; V1 is deprecated), traced from the KiCad netlist:

| Part | Role |
|---|---|
| ESP32-WROOM-32D (DevKitC) | WiFi b/g/n + BLE 4.2 |
| **TI ADS131M02** | 2-channel, 24-bit, **simultaneous-sampling** ΔΣ ADC over VSPI |
| **Maxim MAX40056** | bidirectional current-sense amp across the shunt |
| **NXP P3T1755** | I²C temperature sensor, address `0x48` |
| LM65625-Q1 + LM1117 | 12 V → 5 V → 3.3 V rails |

Confirmed pin map (textbook VSPI):

```
ADS131M02   MOSI GPIO23   MISO GPIO19   SCLK GPIO18   CS GPIO5   DRDY GPIO4
            AIN0 = current      AIN1 = battery voltage
P3T1755     SDA  GPIO21   SCL  GPIO22   addr 0x48
```

**Simultaneous sampling is the whole point.** Because voltage and current are
captured at the same instant, `R = ΔV/ΔI` during a crank is a real measurement.
On a monitor that multiplexes one ADC between two channels, the current slews by
hundreds of amps per millisecond and the resulting "resistance" is mostly timing
error. That single hardware choice is what makes the health estimate defensible.

---

## Running it

### Without any hardware

There is **no hardware-free demo path** in the shipped app. Earlier versions had a
"Load demo fleet" button; it is gone, and simulated rows are purged on every
launch (`src/state/store.ts`, "SYNTHETIC ROWS ARE REMOVED ON EVERY LAUNCH"),
because they were indistinguishable from real vehicles in the fleet list and in an
exported CSV. The device simulator (`SimTransport`, `SimEngine`) is **test-only**:
it runs a physical model of a battery in a vehicle behind the same `Transport`
interface the BLE stack uses, and the jest suites drive it. So on a machine with
no board, what you can run is the checks:

```bash
npm ci
npx tsc --noEmit && npx jest
```

and `docs/REPRODUCE.md` says what that proves and what it does not. Launching the
app (`npx expo start`) on a Mac with no board and no iPhone reaches empty screens.
The BLE scan screen no longer offers simulated monitors (the stale wording was
removed; `src/app/connect.tsx`). `app.json` still has an
`NSLocalNetworkUsageDescription` promising local-network discovery that does not
exist (no Bonjour service, no mDNS code, so no prompt appears); removing it changes
native config and waits for the next native build.

### On a real iPhone (required for BLE)

BLE does not exist in Expo Go or the iOS Simulator, so this needs a dev build:

```bash
npx expo prebuild -p ios
npx expo run:ios --device
```

If `expo run:ios` misroutes a booted simulator to the physical-device path
("No code signing certificates are available"), build directly instead:

```bash
xcodebuild -workspace ios/BatteryBuddy.xcworkspace -scheme BatteryBuddy -configuration Debug -destination "platform=iOS Simulator,id=<udid>" build
```

> ⚠️ **`patches/expo-modules-jsi+57.0.5.patch` is load-bearing.** Xcode 26 /
> Swift 6.2 rejects `SWIFT_RETURNS_RETAINED` on a constructor, which fails the
> ExpoModulesJSI xcframework build with an error that reads like an SDK
> incompatibility. The patch removes the attribute (it is redundant — a
> `SWIFT_SHARED_REFERENCE` type's constructors are always +1). `patch-package`
> runs on `postinstall`, so this is automatic; do not delete `patches/`.

---

## Layout

```
src/
  device/     contract.ts   ← THE normative spec: GATT UUIDs, byte layouts, HTTP routes
              codec.ts        wire encode/decode, CRC-16, base64
              bleTransport.ts BLE central + chunked resumable bulk transfer
              simTransport.ts simulator behind the same interface
              simEngine.ts    the battery/vehicle physical model
  domain/     chemistry.ts    OCV↔SoC tables per chemistry, temperature effects
              estimation.ts   SoC fusion, SoH from crank resistance
              alerts.ts       alert rules with hysteresis
              batteryCatalog.ts BCI group sizes, date codes, barcode interpretation
  db/         SQLite schema + repository (batteries are a HISTORY, not a field)
  state/      zustand store
  ui/         theme, components, charts
  app/        expo-router screens
docs/         ARCHITECTURE.md (design history), HARDWARE_FINDINGS.md, REPRODUCE.md, research/
```

**`src/device/contract.ts` is the contract the firmware team builds against.**
It is byte-exact and versioned; a CRC mismatch throws loudly rather than
rendering plausible garbage.

---

## Two things the app deliberately refuses to do

**It does not pretend a barcode knows the battery.** No public database maps a
car-battery barcode to its cold-cranking amps — most of those codes are retail
SKUs carrying no specification data at all. The scanner captures the code, tries
a part-number match, and otherwise falls back to BCI group size (which is printed
on the label and narrows CCA to a useful range) with manual override. It says so
on screen rather than inventing a number.

**It does not report a state of charge it has not earned.** Lead-acid terminal
voltage only reflects charge after the battery has rested; right after a drive it
reads high, right after a heavy draw it reads low. Because the board measures
current continuously, the app *knows* whether the battery is at rest rather than
guessing from elapsed time, and every charge figure carries a qualifier —
Confirmed / Good / Estimated / Rough — instead of a precise-looking lie.

---

## Tests

```bash
npm test
```

The suite covers the estimation chain, and exists because of two bugs that
reached the screen: a healthy battery reporting "100% health" and "≈387 CCA"
against its own 600 CCA rating simultaneously, and a degraded one deducted twice
for the same physical cause. Both are asserted against now.

---

## Docs

| Read | When |
|---|---|
| firmware | Lives in its own repo, `LukeVoelker/Senior-Design-2336-BatteryBuddy` (PlatformIO/Arduino). The ESP-IDF prototype that used to sit in `firmware/` was a dead prototype: its sources were removed in 24488c9, and the build products that re-appeared in 2e4552d were removed again (`git log --diff-filter=D -- firmware`). |
| `docs/HARDWARE_FINDINGS.md` | **Before trusting a current reading.** Written against the 2026-08-20 schematic, not the board that was built; its banner says where the as-built facts are (the firmware repo's `docs/HARDWARE_FINDINGS.md` and the hardware repo's `docs/V2-CHANGE-LIST.md`). The one live warning in it: the current channel has never been zeroed. |
| `docs/ARCHITECTURE.md` | **Design history** (2026-08-20 design intent), not the specification. The wire contract is `src/device/contract.ts` plus the firmware's `lib/Ble/src/Ble.cpp`; the security section says plainly that BLE has no bonding or authentication. |
| `docs/REPRODUCE.md` | What a third party can verify with a clone and no hardware, the simultaneous-sampling evidence, and what cannot be reproduced. |
| `docs/research/` | The six underlying research reports, each fact-checked and carrying its own corrections list. Dated snapshots: several carry correction banners where the as-built board differs. |
| `docs/SUPABASE.md` | Optional cloud sync, and keeping this repo's Supabase CLI isolated from GoHustlr's. **Read before running any `supabase` command here.** |
