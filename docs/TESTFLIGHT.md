# Getting BatteryBuddy onto a phone

## First: you may not need TestFlight yet

If the goal is **"does the app connect to our ESP32"**, the fastest path is a
development build installed straight over USB:

```bash
npx expo run:ios --device      # pick your iPhone when prompted
```

Ten minutes, no Apple upload, no processing wait, no review. And it is a *Debug*
build, so you get console logs and fast refresh — which is what you want while
you are actually debugging a BLE link.

**Use TestFlight when you need teammates to install it without your cable**, or
when you want to test the Release build (which behaves differently — see the
Release-only gotcha below). Both are worth having. Just do not let the TestFlight
pipeline block you from plugging a phone in today.

---

## The Apple-side steps (only you can do these)

### 1. Register the Bundle ID

The Bundle ID dropdown in App Store Connect only lists identifiers that already
exist. Register it first at
<https://developer.apple.com/account/resources/identifiers>:

- **Identifier**: `com.batterybuddy.app` — this is what `app.json` is configured
  for. If you change it, change `expo.ios.bundleIdentifier` to match.
- **Description**: anything, e.g. "BatteryBuddy"
- **Capabilities**: none required. Core Bluetooth needs **no** App ID capability
  — background BLE is granted by `UIBackgroundModes` in the Info.plist, which the
  Expo config already sets. Do not go hunting for a Bluetooth checkbox; there
  isn't one.

> ⚠️ **The Bundle ID is permanent** once an app record exists against it. Decide
> now whether you want `com.batterybuddy.app` or something under a domain you
> own (`com.tritonequities.batterybuddy`, say). Changing it later means a new app
> record and losing the TestFlight history.

### 2. Finish the New App dialog

- **Platform**: iOS
- **Name**: Battery Buddy
- **Bundle ID**: the one you just registered
- **SKU**: any unique internal string — `BATTERYBUDDY001` is fine. Never shown
  to users, and unrelated to the Bundle ID.
- **User Access**: Full Access is fine for a small team.

### 3. The IDs `eas.json` already carries

`eas.json` under `submit.production.ios` already holds `appleTeamId` and `ascAppId`
(and the App Store Connect API key id and issuer), so there is nothing to paste in.
If you ever move to a different Apple team or app record, the two values to change
are the Apple Team ID (<https://developer.apple.com/account> → Membership, ten
characters) and the App Store Connect "Apple ID" on the app's App Information page
(all digits). Neither is secret. `ascApiKeyPath` is a path on Chris's Mac, so
`eas submit` only works from that machine.

---

## Build and upload

You are already signed in to Expo as `gohustlr`. That account can host this
project alongside GoHustlr — EAS projects are namespaced, so unlike the Supabase
CLI there is nothing to collide here.

```bash
npx eas-cli build --platform ios --profile production
```

> Invoke it as `npx eas-cli`, not `npx eas`. The npm package is `eas-cli`;
> `eas` is only the binary name it installs. With eas-cli deliberately NOT a
> project dependency (it pulls a nested `@expo/require-utils` that peer-requires
> typescript 5.x and breaks `npm ci` against our typescript 6), `npx eas` has
> nothing to resolve and fails with "could not determine executable to run".

EAS will ask for your Apple ID and handle certificates and provisioning
profiles. It can register the Bundle ID for you too, if you skipped step 1.

Then:

```bash
npx eas-cli submit --platform ios --latest
```

Processing takes 5–15 minutes. Internal testers can install as soon as it
finishes.

### If you would rather not spend EAS build credits

Build and upload locally — free, and you already have Xcode 26:

```bash
npx expo prebuild -p ios
open ios/BatteryBuddy.xcworkspace
```

Then in Xcode: select **Any iOS Device**, **Product → Archive**, and
**Distribute App → App Store Connect → Upload**. Signing is automatic once
you're signed in under Xcode → Settings → Accounts.

---

## Testers

**Internal testing needs no App Review.** Up to 100 people from your App Store
Connect team, available minutes after processing. That is what you want for a
project team.

External testing (up to 10,000, anyone with an email) *does* need a review pass
— usually a day, and it will ask what the app does and for a demo account. You
do not need this for a senior design demo.

App Store Connect → your app → TestFlight → Internal Testing → add testers.
They install the **TestFlight** app from the App Store and it appears there.

---

## Testing the ESP32 link specifically

Once the app is on a real phone:

1. Flash the firmware from the firmware repo, `LukeVoelker/Senior-Design-2336-BatteryBuddy`
   (PlatformIO/Arduino): `pio run -t upload`. It works on a bare DevKitC with no sensor
   board. A USB flash always boots the first app slot: PlatformIO's Arduino upload also
   writes `boot_app0.bin` at 0xe000, so no extra otadata erase is needed. This repo no
   longer contains any firmware: the ESP-IDF sources were removed in 24488c9 and the
   build products that re-appeared in 2e4552d were removed again.
2. Open the app → **Add a monitor**. The real device advertises as `BBUD-xxxx`
   in the scan list. (There are no simulated monitors in the scan list any more; the
   simulator is test-only.)
3. Watch the ESP32's serial monitor at the same time. It logs the connection,
   the negotiated MTU, and every command the phone sends — so when something
   fails you can see which side gave up.

### Things that will bite you

- **BLE does not work in the iOS Simulator, at all.** No radio, and the app no
  longer offers a user-reachable simulator (`SimTransport` is exercised by jest only,
  and simulated rows are purged on launch), so a Simulator run shows empty screens.
- **The MTU matters.** The telemetry frame is 28 bytes and does not fit the
  23-byte default ATT MTU. iOS negotiates ~185 automatically, so this should be
  fine — but the firmware logs `MTU %u is below the %u the contract requires`
  if it ever isn't, and that is the first thing to check if telemetry is silent
  while connection succeeds.
- **iOS caches BLE peripherals aggressively.** If you change the advertised
  service UUID or name, toggle Bluetooth off and on, or forget the device in
  Settings, before assuming the firmware is broken.
- **Permission prompt appears once.** If you deny it, the app cannot re-ask —
  you have to enable Bluetooth for it in iOS Settings.

### ⚠️ Local `xcodebuild` archiving does not work on this team

Six attempts on 2026-08-20, each failure revealing the next layer. Recorded so
nobody repeats them:

| Symptom | Real cause |
|---|---|
| `Signing for "BatteryBuddy" requires a development team` | The Expo-generated project has no `DEVELOPMENT_TEAM`. `-allowProvisioningUpdates` can mint a profile but cannot guess the team. Pass `DEVELOPMENT_TEAM=<id>`. |
| `No profiles for 'com.batterybuddy.app'... iOS App **Development**` | Expo pins `"CODE_SIGN_IDENTITY[sdk=iphoneos*]" = "iPhone Developer"` in **every** configuration, Release included. |
| `identity iphoneos*]=Apple Distribution has been manually specified` | sdk-qualified build settings **cannot** be overridden on the xcodebuild command line — it splits on the first `=`, so the key becomes `CODE_SIGN_IDENTITY[sdk`. Edit the pbxproj instead. Note the key is **quoted** there, which a naive `sed` pattern misses. |
| **`Your team has no devices from which to generate a provisioning profile`** | **The actual dead end.** Xcode's automatic signing provisions a *development* profile even when archiving for the App Store, and that requires at least one registered device UDID. This team has none. |

**Conclusion: use EAS Build, or register a device first.** EAS builds server-side
and never needs a development profile. Registering a device — which
`npx expo run:ios --device` does automatically when you plug a phone in — also
unblocks the local path.

`scripts/testflight.sh` carries the first three fixes and is correct as far as
it goes; it will still hit the device wall until a device exists on the team.

### ⚠️ The Release-only gotcha

TestFlight builds are **Release** builds, and `react-native-ble-plx` has a known
crash that appears only in Release with the New Architecture enabled (which this
app uses). A Debug build over USB can work perfectly while the TestFlight build
crashes on launch.

Because of that, a Release build is smoke-tested locally before any upload —
see the note in the repo's commit history for the current status. If a
TestFlight build ever crashes at launch while `expo run:ios` is fine, this is
the first thing to suspect, not your own code.

---

## Withdrawing a firmware release

The firmware has a three-boot rollback, which protects a board from an image that
will not boot. It does not stop the app from offering that image to every other
board. Withdrawing the row is the kill switch, and it is the **first step on any
observed rollback or boot loop**, before anyone investigates:

```sql
update firmware_releases set withdrawn_at = now() where version = '<x>';
```

`latestRelease()` (`src/lib/firmwareUpdate.ts`) selects only rows with
`withdrawn_at is null`, so the next time any phone opens the firmware screen the
withdrawn build is no longer offered; the app then compares the next-newest row's
`version_code` against the installed one, and a board already on the bad build is
told nothing newer exists rather than being offered a downgrade. The row is kept
on purpose (see `20260925070000_firmware_releases.sql`): deleting it would
destroy the record of what was published.

This is a write to the live database and a product call, so it is **Chris's**: a
cloud session has no credential for it and must not look for one. Nothing has ever
been withdrawn: `select count(*) from firmware_releases where withdrawn_at is not
null` is 0 (19 rows on 2026-10-01). Withdrawing does nothing for a board that has
already taken the image; that board needs a USB flash (`pio run -t upload` in the
firmware repo) or an OTA of a newer, good version.

`version_code` has gaps: 0.8.0, 0.20.0 and 0.24.0 were never published (1792 to
2304, 4864 to 5376 and 5888 to 6400 respectively). 0.21.0, 0.22.0 and
0.23.0 are consecutive (5376, 5632, 5888). Whether a skipped bump was deliberate or
the release workflow missed it cannot be read from the table.
