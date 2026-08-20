# React Native / Expo platform survey

<!--
Generated from a multi-agent research pass on 2026-08-20. Every report was
written by a domain agent and then rewritten by an adversarial fact-checker
whose job was to catch hallucinated packages, wrong constants and claims stated
with false confidence; each carries its own "CORRECTIONS MADE" section.

Treat anything marked UNVERIFIED as exactly that. Where a document and the
measured hardware disagree, the hardware wins.
-->

# React Native / Expo Platform Report — BatteryBuddy V1 Companion App (fact-checked, corrected)

**Verification method:** every claim below was re-checked on 2026-08-20 against the npm registry (`npm view`), against the *published tarballs* (unpacked and grepped), against the GitHub REST API for the cited issues/PRs, and against the live Expo/Apple docs pages. Line numbers and file paths cited are from the actual published artifacts. Claims that could not be settled either way are marked ⚠️ **UNVERIFIED**.

---

## CORRECTIONS MADE

**Package/version claims — all held up.** Every named package exists, every version number in the original report is exactly right (`expo@57.0.15`, RN `0.86.2`, `react@19.2.3` from `bundledNativeModules.json`, `react-native-ble-plx@3.5.1`, `react-native-ble-manager@12.5.1`, `@orbital-systems/react-native-esp-idf-provisioning@0.5.6` published 2026-08-18, `react-native-zeroconf@0.14.0`, `victory-native@41.26.0`, `react-native-gifted-charts@1.4.78`, `react-native-wagmi-charts@2.10.0`, `zustand@5.0.15`, `@tanstack/react-query@5.101.4`, `@config-plugins/react-native-ble-plx@7.0.0` peer `expo: ^49`, `@inthepocket/react-native-service-discovery@0.2.11`, `@sfourdrinier/react-native-ble-plx@3.9.3`). No hallucinated packages found. Corrections are therefore mostly about *behaviour*, not names:

| # | What was wrong | Correction |
|---|---|---|
| 1 | §0 titled "**Two** corrections", then lists A, B **and C** | Now "Three corrections" |
| 2 | **The crash mitigation is incomplete.** `manager.startDeviceScan([UUID], null, cb)` still passes `options: null` | `BleManager.js:378` passes `options` straight through to native (`BleModule.startDeviceScan(UUIDs, options)`). `null` → `NSNull` on the *second* argument, which is one of the two args the community patch guards. Pass an options **object** |
| 3 | Crash attributed purely to `NSNull` on typed pointers; mitigation implied to be a fix | The community patch in #1278 *also* swaps `self.methodQueue` → `dispatch_get_main_queue()`. There is a threading change in the fix, so nil-guarding alone is **not proven** to avoid it. Confidence downgraded; Release-build test moved up |
| 4 | Not mentioned at all | `BleManager` is a **JS singleton** (`BleManager.sharedInstance`, `BleManager.js:70-80`). A second `new BleManager({restoreStateIdentifier})` **returns the first instance and silently discards your options** |
| 5 | "39 open issues" | 39 is GitHub's `open_issues_count`, which **includes open PRs** |
| 6 | "PR/issue #1331" | It is a **pull request** (`pull_request` present), 0 comments, opened 2026-03-16 |
| 7 | Android manifest output: "`BLUETOOTH`/`BLUETOOTH_ADMIN` with `maxSdkVersion=30`" | **Wrong.** `withBLE.js` adds them via `AndroidConfig.Permissions.withPermissions` with **no** `maxSdkVersion`. The `maxSdkVersion="30"` appears only in the README's *manual* snippet |
| 8 | Android manifest output omitted `ACCESS_COARSE_LOCATION` | The plugin adds **both** COARSE and FINE, into `uses-permission-sdk-23` (not `uses-permission`), and adds `tools:targetApi="31"` to `BLUETOOTH_SCAN` |
| 9 | App Review rejection framed as "no demonstrable background need" | Estimote issue #32 is real but from **2019** and **closed**; the quoted rejection is for declaring `bluetooth-central` while the app "does not provide Bluetooth Low Energy functionality" |
| 10 | ESP provisioning permissions listed as one flat list | They are **transport-conditional**. With the report's own `transport: "ble"`, you get **only** `NSBluetoothAlwaysUsageDescription` — no `NSLocationWhenInUseUsageDescription`, no `NSLocalNetworkUsageDescription`. Internal contradiction with the checklist |
| 11 | `device.connect(proofOfPossession?, softAPPassword?, username?)` | All three are **required positional** `string \| null` in `ESPDeviceInterface`. Also `scanWifiList()` returns `ESPWifiList[]` (array) |
| 12 | "`expo-barcode-scanner` … removed from SDK 51" | Deprecated in SDK 50, **shipped in SDK 51** (dist-tag `sdk-51: 13.0.1`), **removed in SDK 52** |
| 13 | Issue #44491 root cause given as the `Podfile.properties.json` key | That theory is in the issue body and was **disproven in the same issue** — writing the key explicitly did not help. Real trigger is precompiled/XCFramework linking of `ExpoCamera`. Workarounds: `expo.autolinking.ios.buildFromSource: ["expo-camera"]`, or an `extraPods` entry for `ExpoCameraBarcodeScanning` |
| 14 | "Fixed in SDK 57 by PR #44766. You should be clear" | PR #44766 merged and the companion pod **is** in `expo-camera@57.0.4` — but the issue thread reports the failure **still present in 55.0.16** with a reopen request. Downgraded to ⚠️ UNVERIFIED for SDK 57; re-test |
| 15 | "`recordAudioAndroid: false` … drops `RECORD_AUDIO`/`NSMicrophoneUsageDescription`" | **Wrong and store-listing-relevant.** `recordAudioAndroid` is Android-only. The iOS mic string is added **by default** and is dropped only with `microphonePermission: false` |
| 16 | Free-Apple-account push marked ⚠️ UNVERIFIED | Now corroborated: Personal Teams do not support the Push Notifications capability. Added the 3-device / 10-App-ID / 7-day figures with a source |
| 17 | "`expo-background-task` in Expo Go" marked ⚠️ UNVERIFIED, "I believe that reflects platform icons" | The docs page carries an explicit **"Included in Expo Go"** badge, as does `expo-task-manager`. Fact corrected; the practical caveat kept |
| 18 | Dependency table marked background-task / task-manager Expo Go ❌ | Changed to ✅ (bundled), with the caveat |
| 19 | Downsample SQL `ts/300` | Only buckets at 5 minutes if `ts` is in **seconds**. With `Date.now()` milliseconds it buckets at 300 ms. Real bug in the snippet |
| 20 | "`react-native-redash` … effectively unmaintained" | Overstated: 18.1.4 (2025-09-21) and 18.1.5 (2026-01-21). Low cadence, not dead. Also it is a direct **dependency** of wagmi-charts, not merely a peer |
| 21 | "npm-latest is ahead of the SDK pin for gesture-handler and reanimated" | Also true for `react-native-svg` (15.15.5 vs pin 15.15.4) and Skia (2.11.0 vs pin 2.6.2) |
| 22 | `["expo-file-system", {"enableFileSharing": true}]` "(sets `UIFileSharingEnabled` / `LSSupportsOpeningDocumentsInPlace`)" | `enableFileSharing` sets **only** `UIFileSharingEnabled`. `LSSupportsOpeningDocumentsInPlace` is a **separate prop**, `supportsOpeningDocumentsInPlace` |
| 23 | `index.d.ts:55-95` cited for restore-state options | Actual lines: `restoreStateIdentifier` at `src/index.d.ts:61`, `restoreStateFunction` at `:72` |
| 24 | Rules of thumb stated as facts | "400 points for a 400px screen", "one to two orders of magnitude" for transactions, and "Skia ≈ 4-6 MB" are now labelled as estimates/rules of thumb |
| 25 | `isBackgroundEnabled` implied to affect iOS | In this plugin it is **Android-only** (`uses-feature bluetooth_le required=true`). iOS background is `modes` |

Everything else in the original survived verification and is preserved below, including the file/line citations, which I re-checked individually.

---

## 0. Three corrections to the brief before anything else

**A. The target SDK is 57, not 55.** `npm view expo dist-tags` returns `latest: 57.0.15`. `expo@57.0.0` was published **2026-06-30**, `57.0.15` today. From `expo@57.0.15/bundledNativeModules.json` — the authoritative version map the CLI itself uses:

```
react-native  0.86.2      react  19.2.3
```

Note these are **SDK pins, not npm-latest**: npm-latest is `react-native@0.87.0` and `react@19.2.8` today. Use the SDK pins.

**B. The brief says the developer's other project is "Expo SDK 55 / React Native 0.81 / React 19." The RN version is wrong.** From `/Users/chrismalson/Documents/gohustle/package.json`: `expo ~55.0.29`, **`react-native 0.83.10`**, `react 19.2.0`. Question 7 asks about "charts on RN 0.81 + New Architecture" — a new project is RN **0.86**, the existing project is RN **0.83**. Neither is 0.81. Nothing in this report is scoped to 0.81.

**C. The New Architecture is not a choice any more.** Per the [official RN 0.82 release notes](https://reactnative.dev/blog/2025/10/08/react-native-0.82), verbatim:

> "This means that if you try to set `newArchEnabled=false` on Android, or if you try to install CocoaPods with `RCT_NEW_ARCH_ENABLED=0` on iOS, these will be ignored and your app will still run using the New Architecture."

You are on Fabric + TurboModules whether you plan for it or not. Crucially, the same post states the legacy interop layers stay:

> "We will keep the interop layers in the codebase for the foreseeable future. All the classes and functions that are required by the interop layers won't be removed anytime soon."

and

> "the 3P libraries that offer backward compatibility with both architectures will keep on working with 0.82 where New Architecture is the only architecture."

That is what makes half the packages below viable — they are legacy bridge modules running under interop, not TurboModules.

---

## 1. BLE Central — the highest-risk decision in this app

### The finding that should drive the choice

`react-native-ble-plx@3.5.1` is the default answer everyone gives, and it has a **known, open, unfixed iOS New-Architecture Release-mode crash**. Verified against shipped code, not just the tracker:

- [Issue #1278](https://github.com/dotintent/react-native-ble-plx/issues/1278) — *"[iOS][New Architecture][Release] App crash -- TEMPORARY FIX"*. State **open**, created **2025-02-24**, **13 comments**. Reporter's stack: RN 0.77.1, ble-plx ^3.5.0.
- I unpacked the current tarball and grepped it. **`package/ios/BlePlx.m` in 3.5.1 contains zero occurrences of `NSNull`**, and line 57 is still `RCT_EXPORT_METHOD(createClient:(NSString*)restoreIdentifierKey)`. The community patch was never merged.
- The package has **no `codegenConfig`** — it is a legacy bridge module, not a TurboModule. (Its podspec *does* add `React-Codegen`/`ReactCommon/turbomodule/core` under `RCT_NEW_ARCH_ENABLED`, which is not the same thing: with no codegen spec it still runs through interop.)
- iOS impl: `s.source_files = "ios/**/*.{h,m,mm}"`, `s.dependency "MultiplatformBleAdapter", "0.2.0"`.
- Repo `pushed_at: 2026-03-09`. **39 open issues *and PRs*** (GitHub's `open_issues_count` counts both). [**PR** #1331](https://github.com/dotintent/react-native-ble-plx/pull/1331), a full v4 TurboModule rewrite by an outside contributor, opened 2026-03-16, **zero comments**.
- Last four npm publishes: 3.2.1 (2024-07-09), 3.4.0 (2025-01-08), 3.5.0 (2025-02-11), **3.5.1 (2026-02-18)**.

**Correction to the original diagnosis.** The patch in #1278 is not only a nil-guard. It does three things:

```diff
-RCT_EXPORT_METHOD(createClient:(NSString*)restoreIdentifierKey) {
-    _manager = [BleAdapterFactory getNewAdapterWithQueue:self.methodQueue
+RCT_EXPORT_METHOD(createClient:(id)restoreIdentifierKey) {
+  if (restoreIdentifierKey == nil || [restoreIdentifierKey isEqual:[NSNull null]] || …) {
+    restoreIdentifierKey = nil;
+  }
+  _manager = [BleAdapterFactory getNewAdapterWithQueue:dispatch_get_main_queue()
                                     restoreIdentifierKey:restoreIdentifierKey];
```
plus `NSNull` guards on `startDeviceScan:`'s **`filteredUUIDs` and `options`**. The change from `self.methodQueue` to the main queue means there is plausibly a **threading** component as well as an argument-marshalling one. So: nil-avoidance is a cheap, well-motivated precaution, **not a proven fix**.

Note the two calls that trigger it are the two calls every tutorial makes: `new BleManager()` with no options, and `startDeviceScan(null, null, cb)`.

### The alternative, which is in better shape

`react-native-ble-manager@12.5.1` — same checks, from the tarball and the GitHub API:

| | ble-plx 3.5.1 | ble-manager 12.5.1 |
|---|---|---|
| `codegenConfig` (real TurboModule) | ❌ none | ✅ `{name: "BleManagerSpec", type: "modules", jsSrcsDir: "src", android:{javaPackageName:"it.innove"}}` |
| Last npm release | 2026-02-18 | 2026-07-06 |
| Repo `pushed_at` | 2026-03-09 | 2026-07-28 |
| Open issues **+ PRs** | 39 | **9** |
| Stars | — | 2,326 |
| Bundled Expo config plugin | ✅ `app.plugin.js` → `./plugin/build/withBLE` | ✅ `app.plugin.js` → `./plugin/build/withBLE` |
| Plugin sets iOS `UIBackgroundModes` | ✅ via `modes: ['central']` | ❌ **no** — its plugin props are `isBleRequired`, `neverForLocation`, `companionDeviceEnabled`, `bluetoothAlwaysPermission`. Zero occurrences of `UIBackgroundModes`/`bluetooth-central`. You add it yourself |
| API style | Promise + Observable, ergonomic | Event-emitter + callbacks, more verbose |
| iOS impl | ObjC/ObjC++ + `MultiplatformBleAdapter` 0.2.0 | `BleManager.mm` + `SwiftBleManager.swift` + `Helper.swift` |

ble-manager's plugin does add a `companionDeviceEnabled` option (Android Companion Device Manager permissions), which ble-plx's does not — worth knowing if you ever want the OS pairing UI.

### Recommendation

**Use `react-native-ble-plx`, but mitigate on day one and validate a Release build in week 1** — its API is dramatically better suited to a telemetry stream (`monitorCharacteristicForDevice` returns a subscription; ble-manager makes you wire up `BleManagerDidUpdateValueForCharacteristic` events by hand), and the ESP32 ecosystem is written against it.

The mitigation is free because it coincides with things you want anyway — **note the corrected second call**:

```js
// Construct ONCE, at module scope, before anything else touches BLE.
const manager = new BleManager({
  restoreStateIdentifier: 'batterybuddy-ble',   // non-null → createClient gets a string, not NSNull
  restoreStateFunction: (restored) => { /* … */ },
});

// Filter by your ESP32's service UUID instead of passing null — AND pass an options
// OBJECT, not null: BleManager.js:378 forwards `options` straight to native, so
// `null` here is the second NSNull the community patch guards against.
manager.startDeviceScan(
  [BATTERYBUDDY_SERVICE_UUID],
  { allowDuplicates: false },
  onDevice
);
```

Two mechanics that are easy to get wrong and are not in the README:

- **`BleManager` is a JS singleton.** `BleManager.js:70-80`: `static sharedInstance`; the constructor returns the existing instance if one exists. So if any code path does `new BleManager()` first, your later `new BleManager({restoreStateIdentifier})` **returns the old instance and your options are silently ignored** — including the restore identifier, which is exactly the crash you were avoiding. Construct it once, in one module, and export it.
- **Without options, ble-plx explicitly sends null.** `BleManager.js:111`: `BleModule.createClient(options.restoreStateIdentifier || null)`. It is not an accident of the bridge — the JS layer hands `null` down.
- `destroy()` clears `BleManager.sharedInstance` (`BleManager.js:161-162`), so the destroy-and-recreate pattern used for serialising against the provisioning stack (below) genuinely works.

`restoreStateIdentifier` / `restoreStateFunction` are confirmed present at `package/src/index.d.ts:61` and `:72`, and are required for background BLE regardless.

**Hold `react-native-ble-manager` as the fallback.** If you hit the crash in an iOS Release build despite the above, switch — do not fight it. Budget a day; the API shapes differ enough that it is a real port. Decide this in week 1, not week 6.

⚠️ There is also `@sfourdrinier/react-native-ble-plx@3.9.3` (2026-07-28), a personal fork that **does** carry `codegenConfig` (`{name: "BlePlxSpec", type: "modules", android:{javaPackageName:"com.bleplx"}, ios:{modulesProvider:{BlePlx:"BlePlx"}}}`) — verified from the registry. It appears to be the same author's v4 TurboModule work, published under their own scope while PR #1331 sits unreviewed. I have **not** evaluated its correctness and would not put a single-maintainer fork under a product. Named for completeness only.

### Config plugin — do not install the one the tutorials tell you to

`react-native-ble-plx` **ships its own plugin** (`app.plugin.js` → `./plugin/build/withBLE`). The separate `@config-plugins/react-native-ble-plx` is still at **7.0.0** and declares `peerDependencies: {"expo": "^49"}`. Installing it on SDK 57 is a peer-dep fight for no benefit. **Use the bundled one:**

```json
["react-native-ble-plx", {
  "isBackgroundEnabled": true,
  "modes": ["central"],
  "neverForLocation": true,
  "bluetoothAlwaysPermission": "BatteryBuddy uses Bluetooth to connect to your battery monitor."
}]
```

All four props verified by reading `package/plugin/build/*.js` and the README:

- `isBackgroundEnabled` (bool, default `false`) — **Android only** in this plugin: adds `<uses-feature android:name="android.hardware.bluetooth_le" android:required="true"/>`. It does **not** touch iOS.
- `modes` (`'central' | 'peripheral'`) — this is the iOS knob; appends to `UIBackgroundModes`.
- `neverForLocation` (bool, default `false`).
- `bluetoothAlwaysPermission` (`string | false`) — sets `NSBluetoothAlwaysUsageDescription`; `false` skips it. Default string: `Allow $(PRODUCT_NAME) to connect to bluetooth devices`.

### Exact permission output

**iOS `Info.plist`:**
- `NSBluetoothAlwaysUsageDescription` — mandatory since iOS 13; the plugin writes it (`withBluetoothPermissions.js`).
- `UIBackgroundModes: ["bluetooth-central"]` — only when `modes` includes `"central"`. If `modes` produces an empty array the plugin **deletes the key** rather than leaving `[]`.
- `NSBluetoothPeripheralUsageDescription` — **deprecated, do not add.** Passing `bluetoothPeripheralPermission` triggers a `WarningAggregator.addWarningIOS` with the text: *"The iOS permission `NSBluetoothPeripheralUsageDescription` is fully deprecated as of iOS 13 …"*. (Note the prop name in the warning is `bluetoothPeripheralPermission`, not `bluetoothAlwaysPermission`.)

**Android manifest — corrected against `withBLE.js` + `withBLEAndroidManifest.js`:**

Into `<uses-permission>`:
- `BLUETOOTH_SCAN`, with `android:usesPermissionFlags="neverForLocation"` when `neverForLocation: true`, **plus `tools:targetApi="31"`** (the plugin calls `ensureToolsAvailable` to add the tools namespace).
- `BLUETOOTH`, `BLUETOOTH_ADMIN`, `BLUETOOTH_CONNECT` — added plainly via `AndroidConfig.Permissions.withPermissions`, **with no `android:maxSdkVersion`**. ⚠️ The original report claimed `maxSdkVersion="30"` on the first two; that value appears only in the README's *hand-written* snippet, not in generated output. If you want it, add it yourself with a manifest mod.

Into `<uses-permission-sdk-23>` (note: a different element):
- `ACCESS_COARSE_LOCATION` **and** `ACCESS_FINE_LOCATION`, both carrying `android:maxSdkVersion="30"` **only when** `neverForLocation: true`. The original omitted COARSE.

Into `<uses-feature>`:
- `android.hardware.bluetooth_le` with `android:required="true"` — only when `isBackgroundEnabled: true`. ⚠️ `required="true"` makes the app **uninstallable on devices without BLE** and filters it out of Play Store listings for them. That is almost certainly what you want for this product, but it is a distribution decision, not a permission detail.

⚠️ `neverForLocation` is flagged **experimental in the plugin's own README**, verbatim: *"WARNING: This parameter is experimental and BLE might not work. Make sure to test before releasing to production."* The same line also warns *"some BLE beacons are filtered from the scan results."* Set it (you genuinely don't derive location), but verify scanning on a real Android 12+ device before shipping.

### Expo Go: confirmed impossible

**BLE cannot work in Expo Go, on either platform.** The Expo Go binary is prebuilt and contains a fixed set of native modules; `react-native-ble-plx` compiles CoreBluetooth/Android Bluetooth code that is simply not in that binary, and Expo Go's `Info.plist` carries none of the Bluetooth usage strings. There is no flag or workaround. **A development build is mandatory from commit one** — this is the single biggest scheduling fact in the project.

### Background BLE — the honest limits

**iOS** with `bluetooth-central`:
- Background scanning **cannot use a `nil`/`null` service-UUID filter.** Sourced, from Apple's `CBCentralManager` documentation: apps with the `bluetooth-central` background mode may scan while backgrounded *"with two caveats: the scan must specify one or more service types in `serviceUUIDs`, and the `CBCentralManagerScanOptionAllowDuplicatesKey` scan option will be ignored."* You must scan for your specific service UUID (which you're doing anyway).
- Background scan results are **coalesced**. Apple's [Core Bluetooth background guide](https://developer.apple.com/library/archive/documentation/NetworkingInternetWeb/Conceptual/CoreBluetooth_concepts/CoreBluetoothBackgroundProcessingForIOSApps/PerformingTasksWhileYourAppIsInTheBackground.html), verbatim: *"The `CBCentralManagerScanOptionAllowDuplicatesKey` scan option key is ignored, and multiple discoveries of an advertising peripheral are coalesced into a single discovery event."* And: *"If all apps that are scanning for peripherals are in the background, the interval at which your central device scans for advertising packets increases. As a result, it may take longer to discover an advertising peripheral."* ⚠️ Apple does **not** publish the actual interval — "tens of seconds to minutes" is field experience, not a documented figure. Treat it as unbounded.
- The app is *not* running continuously. State Preservation & Restoration relaunches you into the background on a BLE event — that is what `restoreStateIdentifier` buys, and Apple is explicit that *"Core Bluetooth preserves the state of only those objects that have a restoration identifier."*
- If the user force-quits from the app switcher, restoration does not happen again until they manually reopen the app. Apple's guide does not spell out force-quit specifically, but it does say the system relaunches you only for managers *"for which it was performing some Bluetooth-related task (while the app was no longer running)"*, and the force-quit-kills-relaunch behaviour is long-established iOS behaviour. Treat it as non-negotiable.
- ⚠️ **App Review risk:** there is a [real rejection case](https://github.com/Estimote/react-native-proximity/issues/32) — but note it is from **2019** and the issue is closed. The quoted rejection reads: *"Your app declares support for bluetooth-central in the UIBackgroundModes key in your Info.plist but does not provide Bluetooth Low Energy functionality."* So the documented trigger is declaring the mode without real BLE functionality, rather than "without a demonstrable background need". Your app plainly provides BLE functionality, so the risk is lower than the original framing implied — but "Reads battery telemetry while parked" is still worth writing into the review notes.

**Android:**
- Background scanning from Android 8+ is throttled hard; the supported path is a **foreground service** with a persistent notification, or `PendingIntent`-based scanning (`startScan(filters, settings, pendingIntent)`).
- Android 12+ additionally requires runtime grant of `BLUETOOTH_SCAN`/`BLUETOOTH_CONNECT` — manifest entries alone do nothing. Call `PermissionsAndroid.requestMultiple`.
- Android 14+ tightens foreground-service type declarations (`connectedDevice`). ⚠️ **UNVERIFIED** whether the ble-plx plugin emits the right `foregroundServiceType`; nothing in `withBLEAndroidManifest.js` writes a `<service>` element at all, so assume it does not and check the generated manifest.

**The design consequence:** do not architect around "the phone continuously logs the battery." Architect around **the ESP32 logging to its own flash and the phone syncing on connect**. Your hardware has 4 MB flash and WiFi — let the device own the time series and push to a backend over WiFi. Treat BLE as provisioning + opportunistic sync, and treat the crank-event capture as firmware's job, not the app's. Phone-side background BLE is a nice-to-have that will disappoint you if it is load-bearing.

---

## 2. ESP32 Provisioning — a maintained wrapper does exist

**Yes, and it is genuinely alive.** This is the finding most likely to be missed, because the obvious package name is a corpse.

- `react-native-esp-idf-provisioning` (unscoped) — **0.2.0, last published 2023-10-02. Dead. Do not use.**
- `react-native-espressif` — 0.1.3, 2022-05-14. Dead.
- `@sefa-draftbit/…` (2024-12), `@supergoudvis/…` (2024-10), `@espark-consultants/…` (2024-03) — abandoned forks.
- ✅ **`@orbital-systems/react-native-esp-idf-provisioning@0.5.6` — published 2026-08-18, two days ago.**

Verified from the tarball:
- Wraps Espressif's **official** SDKs: `react-native-esp-idf-provisioning.podspec` declares `s.dependency "ESPProvision", "~> 3.0.3"`, `s.platforms = { :ios => "13.0" }`; Android wraps `esp-idf-provisioning-android`.
- **Has `codegenConfig`**: `{name: "RNEspIdfProvisioningSpec", type: "modules", jsSrcsDir: "src"}` — a real TurboModule, not interop.
- **Has a bundled Expo config plugin** (`app.plugin.js` → `./plugin/index.js`), built on `expo/config-plugins` (the correct sub-export).
- Supports **both BLE and SoftAP** transports and security modes **0/1/2** — `ESPSecurity { unsecure = 0, secure = 1, secure2 = 2 }`, `ESPTransport { ble = 'ble', softap = 'softap' }` (`src/types.ts:1-9`).
- Steady release cadence: 0.5.0 (2025-10) → 0.5.6 (2026-08).
- ⚠️ The maintainer's stated rationale ("earlier alternatives were abandoned a while ago") is a paraphrase from the repo README — accurate in substance, but treat the wording as UNVERIFIED.

**API — corrected signatures, read from `src/types.ts` and `src/index.tsx`:**
```ts
// static, on the manager class
ESPProvisionManager.searchESPDevices(devicePrefix: string, transport: ESPTransport, security: ESPSecurity): Promise<ESPDevice[]>

// on an ESPDevice instance — all three connect args are REQUIRED positional (pass null)
device.connect(proofOfPossession: string | null, softAPPassword: string | null, username: string | null): Promise<void>
device.scanWifiList(): Promise<ESPWifiList[]>        // ESP32 returns visible SSIDs — use this, don't make users type
device.provision(ssid: string, passphrase: string): Promise<ESPStatusResponse>
device.sendData(path: string, data: string): Promise<string>   // custom endpoint — use for commissioning payload
device.disconnect(): void
```
Also available and useful: `getProofOfPossession`/`setProofOfPossession`, `getDeviceName`/`setDeviceName`, `getPrimaryServiceUuid`/`setPrimaryServiceUuid`, `getSecurityType`/`setSecurityType`, `getVersionInfo`, `getDeviceCapabilities`. `ESPWifiAuthMode` covers `open/wep/wpa2Enterprise/wpa2Psk/wpaPsk/wpaWpa2Psk/wpa3Psk/wpa2Wpa3Psk` (0-7).

Note `normalizeProofOfPossession` in `index.tsx`: for `ESPSecurity.unsecure`, a null/undefined PoP is coerced to `''`. Security 0 does not need a PoP.

**⚠️ Permissions its plugin adds are TRANSPORT-CONDITIONAL — this is the correction that matters.** Default `transport` is `'both'`. Read from `plugin/index.js`:

| Condition | iOS keys written |
|---|---|
| always | *(none)* |
| `transport` includes `ble` | `NSBluetoothAlwaysUsageDescription` (default: *"Allow $(PRODUCT_NAME) to discover, connect and provision nearby Bluetooth devices."*; `false` skips) |
| `transport` includes `softap` | `NSLocationWhenInUseUsageDescription`, `NSLocalNetworkUsageDescription`, **and** `NSAppTransportSecurity.NSAllowsLocalNetworking = true` |

| Condition | Android permissions |
|---|---|
| always | `INTERNET`, `ACCESS_NETWORK_STATE` |
| `softap` | `ACCESS_WIFI_STATE`, `CHANGE_WIFI_STATE`, `CHANGE_NETWORK_STATE`, `ACCESS_FINE_LOCATION` |
| `ble` | `BLUETOOTH_SCAN` (+`neverForLocation` flag if set), `BLUETOOTH_ADVERTISE`, `BLUETOOTH_CONNECT`, `ACCESS_FINE_LOCATION` (gets `maxSdkVersion` only when `neverForLocation` **and not** softap), plus legacy `BLUETOOTH` / `BLUETOOTH_ADMIN` **with `maxSdkVersion: '30'`** |

**So if you set `transport: "ble"` as the checklist recommends, you do NOT get `NSLocalNetworkUsageDescription` or `NSLocationWhenInUseUsageDescription`.** The original report listed all three as unconditional, which contradicts its own `app.json` snippet. Decide deliberately: `"ble"` if BLE-only provisioning, `"both"` if you want a SoftAP fallback (and then you inherit the local-network permission prompt).

Extra plugin props not in the original: `bluetoothAlwaysPermission`, `locationWhenInUsePermission`, `localNetworkPermission` (each a string, or `false` to skip), and `neverForLocation`.

**⚠️ Architectural warning — two BLE stacks in one app.** This library brings its own BLE implementation (Espressif's), and `react-native-ble-plx` brings another. They can coexist (both sit on CoreBluetooth / `BluetoothAdapter`), but **never scan from both simultaneously** — on Android you'll exhaust the platform's 5-scan-starts-per-30-seconds limit and get silent `SCAN_FAILED_SCANNING_TOO_FREQUENTLY`; on iOS you'll get confusing duplicate discovery. Serialise them explicitly: tear down the ble-plx manager (`manager.destroy()`, which clears `sharedInstance` — verified at `BleManager.js:161-162`) before entering the provisioning flow, and re-create it after **with the same options object**, or you will silently lose your `restoreStateIdentifier`.

⚠️ The version is `0.5.6` — pre-1.0. Pin it exactly (`0.5.6`, no caret) and read the changelog before bumping.

**Firmware dependency:** this requires the ESP32 to run Espressif's `wifi_provisioning` component with a matching security scheme and proof-of-possession. Coordinate the PoP string, the security level (0/1/2), and the service-name prefix with the firmware team **now** — it is the most common integration stall.

---

## 3. Barcode / QR Scanning

### `expo-barcode-scanner` is dead — do not install it

Verified from npm: `dist-tags.latest = 13.0.1`. The dist-tags are `sdk-50: 12.9.3`, `sdk-51: 13.0.1`, `latest: 13.0.1`, `next: 14.0.1`. The only later publishes are `14.0.0`/`14.0.1` on **2024-10-22** under `next`.

**Corrected timeline:** deprecated in **SDK 50**, still shipped as part of **SDK 51** (hence the `sdk-51` tag), **removed in SDK 52**. There is no `sdk-52` tag and it never joined the unified `5x.x.x` line — that alone tells you it left the SDK. The [official migration note](https://github.com/expo/fyi/blob/main/barcode-scanner-to-expo-camera.md) says only that it is *"deprecated in favor of using the built in scanner in `expo-camera`"* without naming versions; the version boundaries above come from the dist-tags and the SDK 51/52 changelogs.

### Use `expo-camera@~57.0.4`

Type union extracted verbatim from `package/build/Camera.types.d.ts:536`:

```ts
export type BarcodeType = 'aztec' | 'ean13' | 'ean8' | 'qr' | 'pdf417' | 'upc_e'
  | 'datamatrix' | 'code39' | 'code93' | 'itf14' | 'codabar' | 'code128' | 'upc_a';
```

**Every symbology you named is covered:** `code128` ✅, `code39` ✅, `qr` ✅, `datamatrix` ✅, and ITF via `itf14`.

**The ITF subtlety — and the good news.** iOS AVFoundation distinguishes `.itf14` (strict 14-digit) from `.interleaved2of5` (generic). Battery labels frequently carry generic ITF, not true ITF-14, so this is exactly the kind of thing that works on Android and mysteriously fails on iOS. **SDK 57 already fixed it.** From `package/ios/Current/BarcodeScanner.swift:48-58`:

> *"AVFoundation distinguishes `.itf14` (14-digit ITF) from `.interleaved2of5` … when `.itf14` is requested we also register `.interleaved2of5` so both variants are scanned"*

with `if augmentedValue.contains(.itf14) && !augmentedValue.contains(.interleaved2of5) { augmentedValue.append(.interleaved2of5) }` at `:57-58`, and normalisation back to `itf14` at `BarcodeRecord.swift:82` (`case .itf14, .interleaved2of5:`). Landed via [PR #44796](https://github.com/expo/expo/pull/44796) — verified: title *"[expo-camera][iOS] Fix itf14 barcode type not detecting Interleaved 2 of 5"*, merged/closed 2026-04-15. **This is an SDK-57-and-later behaviour.** On SDK 55 you would have hit this bug.

**Backends** (read from `android/build.gradle` and the podspecs):
- **Android:** ML Kit `com.google.mlkit:barcode-scanning:17.3.0`, `com.google.android.gms:play-services-code-scanner:16.1.0`, plus `androidx.camera:camera-mlkit-vision`.
- **iOS:** AVFoundation for most types, plus a companion pod `ExpoCameraBarcodeScanning` — its own podspec description: *"Provides PDF417, Code39, and Codabar barcode scanning via ZXingObjC for expo-camera"*, depending on `ZXingObjC/PDF417` and `ZXingObjC/OneD`.

**Known platform caveats (from the docs, quoted):**
- `scanFromURLAsync(url, types?)` exists but: *"Only QR codes are supported on iOS."*
- Corner points: *"On iOS, for `code39` and `pdf417` you don't get this value."*

⚠️ **The static-frameworks / precompiled-module hazard, corrected.** [Issue #44491](https://github.com/expo/expo/issues/44491) — *"[SDK 55] expo-camera barcode scanning disabled despite barcodeScannerEnabled: true"*, closed 2026-04-04. The original report gave the cause as "the podspec read a `Podfile.properties.json` key the plugin only wrote when the value was `false`." That theory is stated in the issue body **and disproven in the same body**: the reporter wrote the key explicitly with a custom plugin and *"does not resolve the issue"*. The actual failure is that `ExpoCamera` is shipped **precompiled**, so `#if canImport(ZXingObjC)` is resolved at prebuild time and ZXingObjC never links; `useFrameworks: "static"` is noted as possibly contributing but is not confirmed as the trigger. Working community workarounds in the thread:

```json
// package.json
"expo": { "autolinking": { "ios": { "buildFromSource": ["expo-camera"] } } }
```
or an `expo-build-properties` `ios.extraPods` entry pointing at `ExpoCameraBarcodeScanning`.

[PR #44766](https://github.com/expo/expo/pull/44766) — *"refactor(expo-camera): extract barcode scanning into optional companion pod"*, closed 2026-04-14 — is the structural fix, and the companion podspec **is present in `expo-camera@57.0.4`** (verified). ⚠️ **UNVERIFIED that this fully closes it**: the issue thread contains *"Issue is still present in 55.0.16! Had to downgrade to 55.0.15"* and an explicit request to reopen. **Test barcode scanning on a real Release build early**, and re-test immediately if you ever add a static-frameworks or precompiled-module dependency.

Note also that the Podfile-properties key was renamed between SDKs: SDK 55 used `expo-camera.barcode-scanner-enabled`; `expo-camera@57.0.4`'s plugin writes **`expo.camera.barcode-scanner-enabled`**. Any blog post or workaround quoting the old key is stale.

**API shape:**
```jsx
import { CameraView, useCameraPermissions } from 'expo-camera';

const [permission, requestPermission] = useCameraPermissions();

<CameraView
  style={StyleSheet.absoluteFill}
  facing="back"
  barcodeScannerSettings={{ barcodeTypes: ['code128','code39','itf14','qr','datamatrix'] }}
  onBarcodeScanned={({ type, data, cornerPoints, bounds }) => { /* … */ }}
/>
```
Debounce yourself — `onBarcodeScanned` fires every frame while a code is in view.

**Config plugin & permissions — corrected:**
```json
["expo-camera", {
  "cameraPermission": "BatteryBuddy scans your battery's label to read its specs.",
  "microphonePermission": false,
  "recordAudioAndroid": false
}]
```
Read from `plugin/build/withCamera.js`, the plugin's four props are `cameraPermission`, `microphonePermission`, `recordAudioAndroid` (default `true`), `barcodeScannerEnabled` (default `true`).

- `recordAudioAndroid: false` filters `android.permission.RECORD_AUDIO` out of the Android manifest. **Android only.**
- ⚠️ It does **not** touch `NSMicrophoneUsageDescription`. The plugin calls `IOSConfig.Permissions.createPermissionsPlugin({NSCameraUsageDescription, NSMicrophoneUsageDescription})` and passes `microphonePermission` through, so by default your iOS build **declares a microphone usage string you never use**. Pass `microphonePermission: false` to drop it. The original report's claim that `recordAudioAndroid: false` cleans up the store listing on iOS is wrong, and this is the kind of thing a reviewer notices.
- `barcodeScannerEnabled` defaults to `true`; leave it alone (setting it `false` writes `'false'` into Podfile properties / gradle properties and strips ZXingObjC).

iOS also gets `NSCameraUsageDescription`; Android gets `android.permission.CAMERA`.

Barcode scanning **does** work in Expo Go — the docs page for expo-camera carries the **"Included in Expo Go"** badge — but since BLE forces a dev build anyway, this is irrelevant to your workflow.

---

## 4. Notifications

`expo-notifications@~57.0.13`.

**Local notifications:** work in Expo Go on both platforms and in dev builds. This covers your entire stated requirement — *"notifies the owner when a battery needs replacement"* is a local scheduled notification driven by the last sync, and needs no server. (The docs page is the one SDK page in this report **without** an "Included in Expo Go" badge; it carries an "unavailable in Expo Go" notice scoped to remote push.)

**Remote push:** requires a dev build. Verbatim from the docs: *"Push notifications (remote notifications) functionality provided by `expo-notifications` is unavailable in Expo Go on Android from SDK 53."* The same notice adds: *"Local notifications (in-app notifications) remain available in Expo Go."* ⚠️ The docs state this for **Android** only; the iOS-in-Expo-Go status is **UNVERIFIED** and moot for you. Remote push also needs FCM (Android) + APNs (iOS) credentials.

On `projectId`, the docs say it *"Defaults to `Constants.expoConfig.extra.eas.projectId` … However, it is **recommended** to set it manually"* — so pass it explicitly to `getExpoPushTokenAsync({ projectId })`.

**⚠️ Free Apple account blocker — now corroborated, no longer UNVERIFIED.** A free Personal Team cannot enable the Push Notifications capability (no `aps-environment` entitlement): per Apple Developer Forums threads and the Xcode free-provisioning documentation, *"Personal development teams do not support the Push Notifications and iCloud capabilities"*. **Remote push is impossible without the $99/yr program.** Local notifications are unaffected. This is community/forum-sourced rather than a single canonical Apple doc page, so verify in Xcode's Signing & Capabilities pane before promising remote push to anyone — it takes thirty seconds.

**Scheduling triggers available:** immediate (`null`), time-interval (repeating or one-shot), date, calendar-components (iOS), daily/weekly/monthly/yearly (Android).

**Background delivery constraints:** the docs are explicit that the OS may simply decline delivery — Doze mode on Android, and *"Apple recommends to not send more than two or three per hour."* Silent/background push is best-effort and must never be the only path by which the app learns something.

**Plan:** local notifications only for v1. Add remote push when there is a backend and a paid account.

---

## 5. Background Execution — and what is genuinely impossible

**The name change is real: `expo-background-fetch` is deprecated.** Verbatim from its own docs page:

> *"The `expo-background-fetch` library is being replaced by a new version in `expo-background-task`. `expo-background-fetch` is not receiving patches and will be removed in an upcoming release."*

Use **`expo-background-task@~57.0.12`** + **`expo-task-manager@~57.0.12`**. (Both still exist at `57.0.12` on npm; the deprecation is documentation-level, not an npm `deprecated` flag.)

**Backends:** `WorkManager` (Android), `BGTaskScheduler` (iOS).

**API** (confirmed against the docs page): `registerTaskAsync(taskName, options)`, `unregisterTaskAsync(taskName)`, `getStatusAsync()`, `triggerTaskWorkerForTestingAsync()` (debug only), `addExpirationListener(listener)`.

**iOS `Info.plist`** (CNG/prebuild writes these; both values confirmed on the docs page):
- `UIBackgroundModes` must include `"processing"`
- `BGTaskSchedulerPermittedIdentifiers` must include `"com.expo.modules.backgroundtask.processing"`

**⚠️ Corrected: `expo-background-task` IS badged "Included in Expo Go."** The original report hedged that this "reflects platform icons"; it does not — the docs page for both `expo-background-task` and `expo-task-manager` carries the literal **"Included in Expo Go"** badge (grepped from the rendered pages). What remains true is that background execution *behaviour* in Expo Go is unreliable and untestable in a meaningful way, and that the point is moot because BLE forces a dev build regardless. Do your background-task work in the dev build.

### Blunt list of what is NOT possible

- **You cannot run on a schedule you choose on iOS.** You request a minimum interval; iOS decides, based on battery, charging state, network, and how often the user opens your app. The docs state the default is *"once every 12 hours"* and that *"the system may choose to run the task at a later time."* An app the user opens rarely may go days.
- **Android enforces a 15-minute minimum** between executions (WorkManager's periodic floor; the docs say "minimum 15 minutes"). Nothing gets you below it.
- **iOS Background Tasks do not work in the Simulator at all.** Docs, verbatim: *"The Background Tasks API is unavailable on iOS simulators. It is only available when running on a physical device."* Combined with BLE also being simulator-impossible, **essentially none of this app's core function can be tested in the iOS simulator.**
- **If the user swipes the app away in the app switcher, background tasks stop permanently** until they reopen it. Same rule as BLE state restoration.
- **You cannot hold a BLE connection open indefinitely in the background** on either platform.
- **You cannot poll the battery every N minutes.** Full stop. Anyone promising a "live" background dashboard is describing something iOS does not offer.
- Execution windows are short (seconds, not minutes) — `addExpirationListener` exists precisely because you get cut off.

**Design consequence, again:** the ESP32 logs; the phone syncs when opened or when the OS grants a window. A daily background task that syncs and re-evaluates "does this battery need replacing?" then fires a **local** notification is exactly the right shape, and is achievable.

---

## 6. Local Time-Series Storage

### `expo-sqlite@~57.0.1` — correct choice, no contest

Current async API (verified against the docs and the shipped tarball — `prepareAsync`, `getFirstAsync`, `withExclusiveTransactionAsync` etc. all present in `build/SQLiteDatabase.d.ts` / `build/NativeStatement.d.ts`):

```js
import * as SQLite from 'expo-sqlite';

const db = await SQLite.openDatabaseAsync('batterybuddy.db');
await db.execAsync('PRAGMA journal_mode = WAL;');   // do this at creation

await db.runAsync(
  'INSERT INTO samples (device_id, ts, voltage_mv, current_ma, temp_c) VALUES (?,?,?,?,?)',
  [id, ts, mv, ma, c]
);
const rows = await db.getAllAsync('SELECT * FROM samples WHERE ts > ? LIMIT 500', [since]);
const one  = await db.getFirstAsync('SELECT * FROM samples ORDER BY ts DESC LIMIT 1');
for await (const row of db.getEachAsync('SELECT * FROM samples')) { /* streaming */ }
await db.withTransactionAsync(async () => { /* batch */ });
const stmt = await db.prepareAsync('INSERT INTO samples VALUES (?,?,?,?,?)');
```

The WAL advice is the docs' own: *"Enable WAL journal mode when you create a new database to improve performance in general."*

Also available: `openDatabaseSync`, `runSync`/`getAllSync`, `withExclusiveTransactionAsync`, `<SQLiteProvider>` + `useSQLiteContext()`.

**Realistic view on tens of thousands of samples** — this is the part people get wrong:

- SQLite itself is entirely unbothered. Tens of thousands of rows is small; millions are fine. At roughly 40 bytes per row (5 small columns plus per-row overhead), 100k samples ≈ 4 MB. Non-issue. ⚠️ 40 bytes is an estimate — measure once you know your actual column types.
- **The bottleneck is the JS bridge and React, not the database.** `getAllAsync` on 50k rows serialises 50k JS objects and will jank badly. Two rules:
  1. **Insert in transactions.** 10k individual `runAsync` calls ≈ 10k round trips. Wrap in `withTransactionAsync` with a prepared statement. ⚠️ "One to two orders of magnitude improvement" is a **rule of thumb**, not a measured figure for this stack — but the direction is not in doubt, and it is trivially benchmarkable on device.
  2. **Never `SELECT *` a raw time series into a chart.** Downsample in SQL:
     ```sql
     -- ⚠️ ts MUST be in SECONDS for 300 to mean 5 minutes.
     -- If you store Date.now() milliseconds, this buckets at 300 ms and returns
     -- essentially your raw series. Use ts/300000, or store seconds.
     SELECT ts/300 AS bucket, AVG(voltage_mv), MIN(voltage_mv), MAX(voltage_mv)
     FROM samples WHERE device_id=? AND ts>? GROUP BY bucket
     ```
     ⚠️ "For a 400px-wide screen, 400 points is the maximum useful resolution" is a **rule of thumb**, and slightly conservative: on a 3× DPR phone you can resolve nearer 1200 physical pixels across. The principle — cap points at roughly the horizontal pixel budget, not at your sample count — is what matters.
- Use `getEachAsync` for CSV export so you stream instead of materialising the table.
- Add a covering index on `(device_id, ts)` and a retention policy (delete raw samples older than 30 days, keep hourly rollups forever). Crank events are the exception — they are small, rare, and high-value: **store them at full resolution permanently in a separate table.** Your 24-bit simultaneous-sampling ADC exists to capture that dV/dI transient; do not average it away.

### Preferences: `expo-sqlite/kv-store`, not MMKV, not AsyncStorage

Confirmed present in the tarball (`package/kv-store.js`, `package/kv-store.d.ts`). The docs describe it as *"a drop-in replacement for the `@react-native-async-storage/async-storage` library"* providing *"the same API"*, with *"the addition of synchronous APIs for added convenience"* (`setItemSync()` alongside `setItemAsync()`). It ships in a package you already have. Zero additional native dependency.

**Why not `react-native-mmkv`?** 4.3.2 (2026-06-22) declares `peerDependencies: {"react": "*", "react-native": "*", "react-native-nitro-modules": "*"}` — v4 is built on Nitro Modules (`react-native-nitro-modules@0.36.5`), an entire additional native framework. It is also **not in `bundledNativeModules.json`** (confirmed absent), so `npx expo install` will not version-manage it and every SDK upgrade is your problem. MMKV is excellent and genuinely faster, but you are storing a few dozen preference keys. It is not worth a native framework and an unmanaged upgrade path.

(For reference, SDK 57 *does* pin `@react-native-async-storage/async-storage` at `2.2.0` — so AsyncStorage would at least be version-managed. You still don't need it.)

**Verdict:** `expo-sqlite` for time series, `expo-sqlite/kv-store` for preferences, and **install neither AsyncStorage nor MMKV.**

---

## 7. Charts

Peer dependencies read straight from npm, cross-referenced against SDK 57's pins:

| Package | Latest | Requires | Verdict |
|---|---|---|---|
| `victory-native` | 41.26.0 (2026-07-20) | `@shopify/react-native-skia >=1.2.3 <3.0.0`, `react-native-reanimated >=3.0.0`, `react-native-gesture-handler >=2.0.0`, react/react-native `*` | Maintained, powerful, heavy |
| `react-native-gifted-charts` | 1.4.78 (2026-08-10) | `react-native-svg`, `expo-linear-gradient`, `react-native-linear-gradient` (all `*`); dep `gifted-charts-core@0.1.82` | Maintained, light |
| `react-native-wagmi-charts` | 2.10.0 (2026-04-28) | peers: reanimated, gesture-handler, svg, `react-native-redash`; **also a hard dep on `react-native-redash@^18.1.3`**, plus `d3-array`, `d3-scale@^2`, `d3-shape`, `fbjs` | Narrow scope, wrong shape |
| `react-native-svg` (by hand) | 15.15.4 (SDK pin; npm latest 15.15.5) | — | Full Fabric `codegenConfig` ✅ |

**SDK 57 pins:** `@shopify/react-native-skia 2.6.2`, `react-native-reanimated 4.5.1`, `react-native-gesture-handler ~2.32.0`, `react-native-svg 15.15.4`.

Two things to note:
- **`victory-native`'s Skia peer range is `<3.0.0`, and SDK 57 pins 2.6.2 — compatible.** ✅ (npm's latest Skia is **2.11.0**; installing it manually keeps you inside the range but off the SDK pin. Don't.)
- **npm-latest is ahead of the SDK pin across the board:** gesture-handler **3.2.1** vs `~2.32.0` (a *major* version ahead), reanimated **4.5.3** vs 4.5.1, svg **15.15.5** vs 15.15.4, Skia **2.11.0** vs 2.6.2. Installing npm-latest will produce a subtly broken native build. **Always `npx expo install`, never `npm install`, for anything in `bundledNativeModules.json`.**

### Recommendation: `react-native-gifted-charts`

Reasoning specific to this app:

1. **`victory-native` v41 is Victory Native XL — a Skia rewrite.** Adding Skia means adding a native graphics engine plus reanimated plus gesture-handler to an app whose charts are "voltage over time" and "SoH trend." ⚠️ The "~4-6 MB" binary figure is an **estimate, UNVERIFIED** — measure it if it matters — but the dependency count is the real cost: three more native packages to keep aligned across SDK upgrades on a project already juggling two BLE stacks. Skia is the right call for 60fps gesture-driven exploration of dense data; it is overkill for a fleet dashboard.
2. **`gifted-charts` needs only `react-native-svg`**, which SDK 57 pins and which has full Fabric `codegenConfig` — genuinely New-Arch-native, not interop. Most actively released of the four (2026-08-10). Covers line, area, bar, stacked, pie — everything a battery dashboard needs.
3. **`wagmi-charts` is out** — but for the right reason. ⚠️ Correction: `react-native-redash` is **not** dead (18.1.4 on 2025-09-21, 18.1.5 on 2026-01-21). It is low-cadence, not abandoned. The real disqualifier is **shape**: wagmi-charts is built for candlestick/financial series, and it pulls in redash + d3 + `fbjs` as hard dependencies for a use case you don't have.
4. **Hand-rolled `react-native-svg` is the honest dark horse** and I'd genuinely consider it for the crank-event waveform specifically — a single `<Path>` from your downsampled points is ~30 lines, has zero library risk, and gives exact control over a plot that is scientifically load-bearing. Use gifted-charts for the dashboard, consider raw SVG for the one plot that matters most.

**New-Arch safety:** none of the chart libraries have `codegenConfig` because **they don't need it** — they are pure JS rendering through `react-native-svg` or Skia, both of which are New-Arch-native. There is no interop risk in this category at all.

⚠️ `gifted-charts` lists **both** `expo-linear-gradient` and `react-native-linear-gradient` as peers (both `*`), and both are optional in practice. You need only `expo-linear-gradient` (SDK-pinned at `~57.0.1`); npm will warn about the other. Harmless — install `expo-linear-gradient` via `npx expo install` and ignore the warning, or suppress with `--legacy-peer-deps`.

---

## 8. Network / mDNS

### mDNS — the weakest link in this stack

**`react-native-zeroconf@0.14.0`** is the only real option, and it is thin ice. All four claims verified from the tarball and registry:
- Release history: **0.13.8 on 2023-05-18, then nothing until 0.14.0 on 2025-12-31.** One release in two and a half years.
- **No `codegenConfig`** — legacy bridge module, runs on interop.
- **No `app.plugin.js`** (published `files` are `src`, `dist`, `android`, `ios`, the podspec, `NOTICE`) — you must write the Info.plist entries yourself.
- Podspec depends only on `React-Core`.

Alternative found: **`@inthepocket/react-native-service-discovery@0.2.11`** (2026-07-27) — more recently maintained but v0.2.x and low adoption. ⚠️ **UNVERIFIED** — API and New-Arch status not evaluated.

**iOS 14+ requires explicit declaration** or discovery silently returns nothing. Since zeroconf ships no plugin, add to `app.json`:

```json
"ios": {
  "infoPlist": {
    "NSLocalNetworkUsageDescription": "BatteryBuddy finds your battery monitor on your WiFi network.",
    "NSBonjourServices": ["_batterybuddy._tcp.", "_http._tcp."]
  }
}
```
The service type **must** match what the ESP32 advertises via `mdns_service_add()`, trailing dot included. A mismatch here fails silently and is a classic multi-hour debug.

**Android:** needs `INTERNET`, `ACCESS_NETWORK_STATE`, `ACCESS_WIFI_STATE`, `CHANGE_WIFI_MULTICAST_STATE`. The library's own README warns to use a real device because emulators don't support multicast.

**Expo Go:** cannot do mDNS — native module, same reason as BLE.

**My recommendation: do not put mDNS on the critical path for v1.** It is the least-maintained dependency in the whole stack, it fails on emulators, it fails on many corporate/guest WiFi networks that block multicast, and iOS's local-network permission prompt is a conversion killer. Since you already have a BLE channel, **have the ESP32 report its own IP address over a BLE characteristic after provisioning**, and store it. Add mDNS later as a re-discovery fallback for when DHCP moves the device. This removes a fragile dependency from your MVP for the cost of one BLE characteristic in firmware.

(If you do end up on SoftAP provisioning, note that the ESP provisioning plugin already writes `NSLocalNetworkUsageDescription` and `NSAllowsLocalNetworking` for you — see §2. With `transport: "ble"` it does not, and you own the key.)

### Reachability

**Use `expo-network@~57.0.1`.** It is in the SDK map, needs no config plugin, and covers you. API verified from `build/Network.d.ts`:
- `useNetworkState()` hook, `getNetworkStateAsync()`, `addNetworkStateListener(listener)`
- `getIpAddressAsync(): Promise<string>` — **useful here**: gives you the phone's subnet so you can sanity-check the ESP32's reported IP is on the same LAN
- `isAirplaneModeEnabledAsync(): Promise<boolean>` (Android)
- `NetworkStateType` (from `build/Network.types.d.ts`): `NONE | UNKNOWN | CELLULAR | WIFI | BLUETOOTH | ETHERNET | WIMAX | VPN | OTHER`
- Events carry `{ type, isConnected, isInternetReachable }`

**Skip `@react-native-community/netinfo`** (SDK pins **12.0.1** — confirmed in the SDK map) unless you need its extras: WiFi SSID/BSSID, signal strength, cellular generation. netinfo's SSID access requires location permission on both platforms, which is a real privacy prompt you'd rather not spend. `expo-network` is one fewer dependency for the same job.

---

## 9. Navigation + State

### Navigation: `expo-router@~57.0.15`

For this app shape — tabs (Fleet / Vehicle Detail / Settings), a stack per tab, and a modal provisioning wizard — either works, since expo-router is built *on* react-navigation. Choose expo-router because:

- It is **SDK-pinned** (`~57.0.15`, confirmed in `bundledNativeModules.json`), so upgrades are managed with everything else. Bare react-navigation is not in the SDK map; you own its version alignment.
- **Deep linking is free and typed.** You will want `batterybuddy://vehicle/[id]` from a "battery needs replacement" notification tap. With react-navigation you hand-write a linking config and keep it in sync with your navigator tree — this is exactly the class of silent breakage documented in the developer's own `CLAUDE.md` (tab route names as an undocumented wire protocol shared with push payloads). **File-based routing makes the URL the route**, so that whole failure mode disappears.
- Typed routes and layout-based auth gating suit a "provisioned vs not" app.

Suggested shape:
```
app/
  _layout.tsx              # providers: BLE, SQLite, query client
  (tabs)/
    _layout.tsx
    index.tsx              # fleet list
    settings.tsx
  vehicle/[id].tsx         # deep-link target for notifications
  provision/
    _layout.tsx            # modal presentation
    scan.tsx  wifi.tsx  commission.tsx   # barcode → SSID → commission
```

### State: Zustand + TanStack Query

You identified the real constraint yourself — **BLE connection state is inherently global**, and it is also *not* React state: it is a long-lived native object with an event stream, surviving remounts and navigation. This is doubly true given ble-plx's `BleManager` is a hard singleton (§1) — the library has already made the decision for you.

**`zustand@5.0.15`** (2026-08-13) for device/connection state:
- The `BleManager` instance lives in a module-scope singleton, **outside React entirely**. The store holds only the projection (`status`, `deviceId`, `rssi`, `lastSample`).
- Zustand's selector subscriptions matter here: a 10 Hz notification stream through Context re-renders every consumer 10 times a second. With `useStore(s => s.lastSample.voltage)` only the components reading voltage re-render.
- No provider nesting, and — importantly — **you can call `store.setState()` from the BLE callback**, which is not a React callback and has no hook access.

**`@tanstack/react-query@5.101.4`** (2026-07-21) for anything server- or SQLite-backed (fleet list, history queries, backend sync) — caching, refetch-on-focus, and mutation state you would otherwise hand-roll.

**Explicitly avoid** Redux Toolkit (ceremony you don't need) and React Context for BLE state (the re-render problem above is not theoretical at kSPS-derived update rates).

⚠️ **Throttle at the boundary.** Whatever the ESP32 notifies at, do not push every packet into the store. Buffer in the module singleton, write to SQLite in batches, and update the store at ~4 Hz for the live display. ⚠️ 4 Hz is a **rule of thumb** — the honest statement is "faster than the eye resolves on a numeric readout is wasted work"; tune it once you see real packet rates.

---

## 10. File Export / Sharing

**`expo-file-system@~57.0.5` has a new object-oriented API.** The string-URI API you may remember (`FileSystem.documentDirectory`, `writeAsStringAsync`) now lives behind the `expo-file-system/legacy` subpath — confirmed in the package's `exports` map, which exposes exactly two entry points: `"."` → `build/index` and `"./legacy"` → `build/legacy/index`. The docs note the old methods *"will throw in runtime"* if used from the main entry point. This is the single most likely place to write code from memory and have it fail.

```js
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';

const file = new File(Paths.document, `batterybuddy-${vehicleId}-${date}.csv`);
file.create();
file.write(csvString);

if (await Sharing.isAvailableAsync()) {
  await Sharing.shareAsync(file.uri, {
    mimeType: 'text/csv',
    dialogTitle: 'Export battery log',
    UTI: 'public.comma-separated-values-text',   // iOS
  });
}
```

`Paths` (from `build/Paths.d.ts`) exposes `Paths.cache`, `Paths.bundle`, `Paths.document`, `Paths.appleSharedContainers`, `Paths.totalDiskSpace`, `Paths.availableDiskSpace`, `Paths.info(...uris)` — all `Directory`-typed statics. `File` also carries `File.downloadFileAsync(url, destination, options)` and `File.pickFileAsync(options)`, which you may want later for importing a log.

`expo-sharing@~57.0.14` API verified from `package/build/Sharing.d.ts`: `isAvailableAsync()`, `shareAsync(url, options)`, plus newer inbound-share APIs — `getSharedPayloads()`, `getResolvedSharedPayloadsAsync()`, `clearSharedPayloads()`, and a `useIncomingShare` hook — that you don't need.

**Write to `Paths.document`**, not `Paths.cache` — cache is system-purgeable.

⚠️ **Corrected plugin config.** To make exports visible in the iOS Files app you need **two** props, not one. From `plugin/build/withFileSystem.js`, `enableFileSharing` sets **only** `UIFileSharingEnabled`; `LSSupportsOpeningDocumentsInPlace` is set by a separate prop:

```json
["expo-file-system", {
  "enableFileSharing": true,
  "supportsOpeningDocumentsInPlace": true
}]
```

**For large exports, stream.** Build the CSV incrementally from `db.getEachAsync()` rather than concatenating 50k rows into one JS string — that's the difference between a smooth export and an OOM on an older device.

---

## Running BLE on a real iPhone

**You need all four:**

1. **A development build.** Not Expo Go — mandatory, as established. Either `npx expo run:ios --device` locally (you have Xcode 26.3) or `eas build --profile development --platform ios`.
2. **A physical iPhone.** The iOS Simulator has no Bluetooth stack — `BleManager.state()` reports `Unsupported` and never changes. Background tasks are also simulator-unavailable (Expo docs, quoted in §5). There is no workaround.
3. **`expo-dev-client@~57.0.14`** in the project.
4. **An Apple account.**

### Free vs paid — the honest tradeoff

**A free (Personal Team) account works for BLE development.** Limits, now sourced rather than asserted:
- **Provisioning profiles expire after 7 days.** *"Test devices expire after 7 days, and provisioning profiles will expire 7 days from issuance."* The app stops launching and must be rebuilt and reinstalled weekly.
- **3 devices** per platform: *"The number of test devices that can be registered to your account for each platform is limited to 3."*
- **10 App IDs** registered at one time — worth knowing, because a few throwaway bundle identifiers exhaust it fast.
- **No TestFlight, no App Store.**
- **No Push Notifications capability** (no `aps-environment`) — remote push is impossible; local notifications are fine (§4).
- BLE background modes are `UIBackgroundModes` **`Info.plist` array entries, not entitlements**, so `bluetooth-central` should work on a free account. ⚠️ **PARTIALLY VERIFIED**: this follows from how `UIBackgroundModes` works and is widely reported to work in practice, but at least one community write-up lists "Background Modes (limited set)" among free-team capability restrictions. Confirm on day 1 by building to the device and checking the mode survives — it costs one build.

**Get the $99/yr paid account** as soon as anyone other than the developer needs to hold the phone. The 7-day treadmill is tolerable solo and intolerable the moment you want a hardware engineer testing against real batteries. It also unblocks TestFlight, which is how you'll want to distribute builds to the team, and it is the only route to remote push.

---

## Fastest path to a working demo (no Android SDK installed)

**Go iOS-only and local. Do not install the Android SDK, and do not touch EAS Build yet.**

The developer has Xcode 26.3 and iOS simulators. Local `expo run:ios` compiles in minutes; EAS Build queues. Android would mean installing the SDK, NDK, and JDK before the first build — a half-day for a platform not needed to prove the concept.

**But note the hard constraint:** the simulator gives you **zero** of BLE, provisioning, background tasks, or camera. Sequence around that.

```
Day 1  npx create-expo-app@latest batterybuddy --template default
       npx expo install expo-dev-client expo-sqlite expo-camera
       expo-notifications expo-file-system expo-sharing expo-network
       expo-router react-native-svg
       # BLE + provisioning: not SDK-managed, install by hand (see list)
       Configure app.json plugins. npx expo prebuild -p ios

Day 1  Build to the SIMULATOR: npx expo run:ios
       → Build all UI against a mock BLE layer. Seed SQLite with synthetic
         voltage/current/temperature. Charts, fleet list, navigation, CSV
         export, local notifications — all of this works in the simulator
         and is most of the app.

Day 2  Build to a PHYSICAL iPhone (free account is fine):
       npx expo run:ios --device
       → Swap the mock for real ble-plx. First real target: scan and find
         the ESP32 advertising. Then provisioning. Then notifications.
       → Also build a RELEASE configuration this week, not later — the
         ble-plx New-Arch crash is Release-specific.

Later  Paid account → TestFlight. Android only when someone needs it.
```

(`create-expo-app@4.0.0` and `expo-template-default@57.0.17` both exist on npm — the command above resolves.)

**Build the mock BLE layer deliberately, behind one interface.** It is not throwaway — it is how you develop on the simulator, how you demo without hardware, and how you write tests. Given the firmware is likely not final, it is also how the app team stops being blocked by the hardware team.

⚠️ **A note carried over from the developer's existing project:** their `CLAUDE.md` documents that `expo run:ios` misroutes a booted simulator to the physical-device path ("No code signing certificates are available") and recommends `xcodebuild -workspace … -destination "platform=iOS Simulator,id=<udid>"` instead. That was observed on SDK 55/57's CLI on this machine. If `expo run:ios` misbehaves the same way here, use the `xcodebuild` invocation — and note that `expo run:ios --device` for the *physical* phone is a different path that was not reported broken. ⚠️ **UNVERIFIED** whether it reproduces in a fresh SDK 57 project.

---

## Concrete dependency list

**Install SDK-managed packages with `npx expo install`** (resolves against `bundledNativeModules.json`). **Never `npm install` these** — npm-latest is ahead of the SDK pin for gesture-handler (3.2.1 vs ~2.32.0), reanimated (4.5.3 vs 4.5.1), svg (15.15.5 vs 15.15.4), and Skia (2.11.0 vs 2.6.2).

```bash
npx create-expo-app@latest batterybuddy --template default
cd batterybuddy

# SDK-managed — versions resolved automatically
npx expo install \
  expo-dev-client expo-router expo-sqlite expo-camera \
  expo-notifications expo-task-manager expo-background-task \
  expo-file-system expo-sharing expo-network expo-device \
  expo-constants expo-linking expo-splash-screen expo-status-bar \
  react-native-svg react-native-safe-area-context react-native-screens \
  expo-linear-gradient

# NOT SDK-managed — pin by hand
npm install react-native-ble-plx@3.5.1
npm install @orbital-systems/react-native-esp-idf-provisioning@0.5.6   # exact, pre-1.0
npm install react-native-gifted-charts@^1.4.78
npm install zustand@^5.0.15 @tanstack/react-query@^5.101.4
# Optional / defer:
# npm install react-native-zeroconf@0.14.0
```

**Resulting versions (verified on npm 2026-08-20):**

| Package | Version | Source | New Arch | Plugin | Expo Go |
|---|---|---|---|---|---|
| `expo` | 57.0.15 | dist-tag `latest` | — | — | — |
| `react-native` | 0.86.2 | SDK map (npm latest is 0.87.0) | native | — | — |
| `react` | 19.2.3 | SDK map (npm latest is 19.2.8) | — | — | — |
| `expo-router` | ~57.0.15 | SDK map | ✅ | built-in | ✅ |
| `expo-camera` | ~57.0.4 | SDK map | ✅ Expo Module | ✅ bundled | ✅ badged |
| `expo-sqlite` | ~57.0.1 | SDK map | ✅ Expo Module | ✅ bundled | ✅ badged |
| `expo-notifications` | ~57.0.13 | SDK map | ✅ Expo Module | ✅ bundled | local only |
| `expo-background-task` | ~57.0.12 | SDK map | ✅ Expo Module | ✅ bundled | ✅ badged (unreliable; use a dev build) |
| `expo-task-manager` | ~57.0.12 | SDK map | ✅ Expo Module | ✅ bundled | ✅ badged (same caveat) |
| `expo-file-system` | ~57.0.5 | SDK map | ✅ Expo Module | ✅ bundled | ✅ badged |
| `expo-sharing` | ~57.0.14 | SDK map | ✅ Expo Module | — | ✅ badged |
| `expo-network` | ~57.0.1 | SDK map | ✅ Expo Module | — | ✅ badged |
| `expo-dev-client` | ~57.0.14 | SDK map | ✅ | ✅ | n/a |
| `expo-linear-gradient` | ~57.0.1 | SDK map | ✅ Expo Module | — | ✅ |
| `react-native-svg` | 15.15.4 | SDK map (npm latest 15.15.5) | ✅ full Fabric codegen | — | ✅ |
| `@react-native-community/netinfo` | 12.0.1 | SDK map — **not installed** | — | — | — |
| **`react-native-ble-plx`** | **3.5.1** | npm latest | ⚠️ **legacy, via interop; open iOS Release crash** | ✅ bundled | ❌ |
| **`@orbital-systems/…-esp-idf-provisioning`** | **0.5.6** | npm latest | ✅ TurboModule (`RNEspIdfProvisioningSpec`) | ✅ bundled | ❌ |
| `react-native-gifted-charts` | 1.4.78 | npm latest | ✅ (pure JS/SVG) | — | ✅ |
| `zustand` | 5.0.15 | npm latest | ✅ (JS only) | — | ✅ |
| `@tanstack/react-query` | 5.101.4 | npm latest | ✅ (JS only) | — | ✅ |
| `react-native-zeroconf` | 0.14.0 | npm latest | ⚠️ legacy, via interop | ❌ **none** | ❌ |
| `react-native-ble-manager` | 12.5.1 | *fallback* | ✅ TurboModule (`BleManagerSpec`) | ✅ bundled (no `UIBackgroundModes`) | ❌ |

**Deliberately NOT installed:** `expo-barcode-scanner` (removed in SDK 52), `expo-background-fetch` (deprecated, superseded by `expo-background-task`), `@config-plugins/react-native-ble-plx@7.0.0` (peer `expo: ^49`; the library bundles its own plugin), `@react-native-async-storage/async-storage` and `react-native-mmkv` (use `expo-sqlite/kv-store`), `@shopify/react-native-skia` + `victory-native` (not needed for these charts), `react-native-wagmi-charts` (wrong data shape; heavy d3/redash dependency chain).

---

## Setup checklist

- [ ] `npx create-expo-app@latest` — confirm `expo@57.x`, RN **0.86.2** in the lockfile (not npm-latest 0.87.0)
- [ ] Install per the block above — **`npx expo install` for SDK packages, `npm install` only for the four unmanaged ones**
- [ ] `app.json` plugins array:
  ```json
  ["expo-router"],
  ["react-native-ble-plx", { "isBackgroundEnabled": true, "modes": ["central"],
      "neverForLocation": true, "bluetoothAlwaysPermission": "…" }],
  ["@orbital-systems/react-native-esp-idf-provisioning", { "transport": "ble" }],
  ["expo-camera", { "cameraPermission": "…", "microphonePermission": false,
      "recordAudioAndroid": false }],
  ["expo-file-system", { "enableFileSharing": true,
      "supportsOpeningDocumentsInPlace": true }],
  ["expo-notifications"]
  ```
- [ ] Note `transport: "ble"` means the provisioning plugin writes **no** local-network / location keys. If you add SoftAP later, revisit `Info.plist`
- [ ] `ios.infoPlist`: add `NSLocalNetworkUsageDescription` + `NSBonjourServices` **only if** you ship mDNS
- [ ] `npx expo prebuild -p ios` → **read the generated `ios/…/Info.plist` and confirm** `NSBluetoothAlwaysUsageDescription`, `UIBackgroundModes: [bluetooth-central, processing]`, `BGTaskSchedulerPermittedIdentifiers: [com.expo.modules.backgroundtask.processing]`, and that `NSMicrophoneUsageDescription` is **absent**
- [ ] Construct `BleManager` **once, at module scope, with a non-null `restoreStateIdentifier`**, and scan **with an explicit service-UUID array AND an options object** (`{allowDuplicates:false}`, never `null`) — this is the crash mitigation, do it in the first BLE commit
- [ ] Grep the codebase for any second `new BleManager(` — the singleton will silently swallow its options
- [ ] Build to simulator; develop the whole UI against a mocked BLE interface
- [ ] `PRAGMA journal_mode = WAL` at DB creation; index `(device_id, ts)`; batch inserts in `withTransactionAsync`; **decide seconds-vs-milliseconds for `ts` and write it down** — the bucketing SQL depends on it
- [ ] Build to a physical iPhone (`npx expo run:ios --device`) — **validate an iOS Release build in week 1**, since the ble-plx New-Arch crash is Release-mode-specific and will not show in Debug
- [ ] Re-test barcode scanning on that Release build (issue #44491 is closed but was reported recurring)
- [ ] Agree PoP string, security level (0/1/2), BLE service UUID, device-name prefix, and mDNS service type with the firmware team
- [ ] Serialise the two BLE stacks — `manager.destroy()` before provisioning, re-create **with the same options** after
- [ ] Local notifications for v1; defer remote push until a paid Apple account exists
- [ ] Android: defer entirely until someone needs it

---

## Uncertainty register

**Verified by direct inspection of published artifacts (highest confidence):** every version number in this report; SDK 57 pins from `expo@57.0.15/bundledNativeModules.json`; `expo@57.0.0` publish date 2026-06-30; ble-plx has no `codegenConfig`, no `NSNull` anywhere in `ios/`, and `createClient:(NSString*)` at `BlePlx.m:57`; ble-plx's JS singleton and `createClient(… || null)` at `BleManager.js:70-112`; `startDeviceScan` forwarding `options` unchanged at `BleManager.js:378`; `restoreStateIdentifier`/`restoreStateFunction` at `src/index.d.ts:61/:72`; ble-plx plugin props and the exact Android manifest elements it emits; ble-manager's `codegenConfig` and the absence of `UIBackgroundModes` in its plugin; orbital-systems' `codegenConfig`, `ESPProvision ~> 3.0.3` podspec dep, transport-conditional permission logic, and full `ESPDeviceInterface` signature; the `BarcodeType` union at `Camera.types.d.ts:536`; the ITF14/interleaved2of5 handling at `BarcodeScanner.swift:48-58` and `BarcodeRecord.swift:82`; expo-camera's ML Kit versions and the `ExpoCameraBarcodeScanning`/ZXingObjC podspec; expo-camera plugin prop handling for `microphonePermission`; `expo-sqlite/kv-store` presence; expo-file-system's `exports` map and `withFileSystem.js` prop split; expo-sharing's exported functions; expo-network's exported functions and `NetworkStateType` values; `@config-plugins/react-native-ble-plx@7.0.0` peer `expo: ^49`; `@sfourdrinier/react-native-ble-plx@3.9.3`'s `BlePlxSpec` codegen; zeroconf's missing `codegenConfig` and plugin; every chart library's peer/dependency block.

**Verified from official docs, release notes, or the GitHub API (high confidence):** RN 0.82 ignoring the arch switch and retaining interop (both quoted); `expo-background-fetch` deprecation text; `expo-background-task`'s Info.plist keys, 12-hour default, 15-minute Android floor, simulator unavailability, and **"Included in Expo Go" badge**; Expo Go Android remote-push removal from SDK 53; expo-camera's `scanFromURLAsync` iOS-QR-only and corner-point caveats; expo-sqlite's WAL recommendation and kv-store drop-in claim; ble-plx issue #1278 (open, 2025-02-24, 13 comments, full patch diff) and PR #1331 (open, 2026-03-16, 0 comments); expo issues/PRs #44491, #44766, #44796 with titles, states and bodies; Apple's Core Bluetooth background guide on coalescing and increased scan intervals; the `bluetooth-central` "must specify one or more service types" rule; free-Personal-Team limits (7-day expiry, 3 devices, 10 App IDs, no Push Notifications capability).

**⚠️ Flagged as uncertain:**
- **Whether the ble-plx crash mitigation actually works.** The unpatched code is a verified fact; the community patch changes the dispatch queue as well as nil-handling, so nil-avoidance alone is unproven. The bug report is from RN 0.77 (Feb 2025) and interop has improved since. **Test an iOS Release build in week 1** rather than reasoning about it.
- **Whether expo-camera barcode scanning is fully fixed in SDK 57.** PR #44766 landed and the companion pod ships in 57.0.4, but issue #44491's thread reports recurrence in 55.0.16 with an unanswered reopen request.
- **Free-account `bluetooth-central`.** Follows from `UIBackgroundModes` being a plain plist array, but at least one source lists Background Modes among free-team capability limits. One build settles it.
- **iOS remote push in Expo Go.** The docs notice names Android/SDK 53 only. Moot for this app.
- **Android 14+ `foregroundServiceType`** for BLE — ble-plx's plugin writes no `<service>` element at all. Assume you must add it; inspect the generated manifest when you get to Android.
- **`@inthepocket/react-native-service-discovery`** — real, published 2026-07-27, v0.2.11; API and New-Arch status not evaluated.
- **`@sfourdrinier/react-native-ble-plx@3.9.3`** — has TurboModule codegen; correctness not assessed. Named, not recommended.
- **Estimates, not measurements:** ~40 bytes/row, ~4-6 MB for Skia, "1-2 orders of magnitude" for batched inserts, 400 chart points for a 400px screen, 4 Hz UI update rate, and the "tens of seconds to minutes" background BLE discovery latency (Apple documents only that the interval *increases*).
- **`expo run:ios` simulator misrouting** — carried over from the developer's SDK 55/57 notes on this machine; may or may not reproduce in a fresh project.

**Sources:** [Expo SDK 57](https://expo.dev/sdk/57) · [React Native 0.82 release notes](https://reactnative.dev/blog/2025/10/08/react-native-0.82) · [expo-camera docs](https://docs.expo.dev/versions/latest/sdk/camera/) · [expo-background-task docs](https://docs.expo.dev/versions/latest/sdk/background-task/) · [expo-background-fetch docs](https://docs.expo.dev/versions/latest/sdk/background-fetch/) · [expo-notifications docs](https://docs.expo.dev/versions/latest/sdk/notifications/) · [expo-sqlite docs](https://docs.expo.dev/versions/latest/sdk/sqlite/) · [expo-file-system docs](https://docs.expo.dev/versions/latest/sdk/filesystem/) · [expo-network docs](https://docs.expo.dev/versions/latest/sdk/network/) · [expo-task-manager docs](https://docs.expo.dev/versions/latest/sdk/task-manager/) · [react-native-ble-plx](https://github.com/dotintent/react-native-ble-plx) · [ble-plx issue #1278](https://github.com/dotintent/react-native-ble-plx/issues/1278) · [ble-plx PR #1331](https://github.com/dotintent/react-native-ble-plx/pull/1331) · [react-native-ble-manager](https://github.com/innoveit/react-native-ble-manager) · [orbital-systems/react-native-esp-idf-provisioning](https://github.com/orbital-systems/react-native-esp-idf-provisioning) · [expo/expo #44491](https://github.com/expo/expo/issues/44491) · [expo/expo PR #44766](https://github.com/expo/expo/pull/44766) · [expo/expo PR #44796](https://github.com/expo/expo/pull/44796) · [Core Bluetooth background processing](https://developer.apple.com/library/archive/documentation/NetworkingInternetWeb/Conceptual/CoreBluetooth_concepts/CoreBluetoothBackgroundProcessingForIOSApps/PerformingTasksWhileYourAppIsInTheBackground.html) · [barcode-scanner-to-expo-camera migration](https://github.com/expo/fyi/blob/main/barcode-scanner-to-expo-camera.md) · [Expo SDK 52 changelog](https://expo.dev/changelog/2024-11-12-sdk-52) · [Estimote react-native-proximity #32](https://github.com/Estimote/react-native-proximity/issues/32) · [Free provisioning limits (Microsoft Learn)](https://learn.microsoft.com/en-us/xamarin/ios/get-started/installation/device-provisioning/free-provisioning) · [Apple: Choosing a Membership](https://developer.apple.com/support/compare-memberships/) · [Apple Developer Forums — free team capabilities](https://developer.apple.com/forums/thread/84144)