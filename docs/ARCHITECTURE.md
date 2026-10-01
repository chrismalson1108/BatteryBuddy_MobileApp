<!--
Generated from a multi-agent research pass on 2026-08-20. Every report was
written by a domain agent and then rewritten by an adversarial fact-checker
whose job was to catch hallucinated packages, wrong constants and claims stated
with false confidence; each carries its own "CORRECTIONS MADE" section.

Treat anything marked UNVERIFIED as exactly that. Where a document and the
measured hardware disagree, the hardware wins.
-->

# BatteryBuddy — Architecture & Build Decision Document
**v1.0 · 2026-08-20 · Lead architect synthesis of 6 fact-checked research reports**
**Status: DESIGN INTENT (2026-08-20), kept as history. Not normative.** The one normative spec is `src/device/contract.ts` together with `lib/Ble/src/Ble.cpp` in the firmware repo (`Senior-Design-2336-BatteryBuddy`); the vector and opcode tests pin their bytes. Section C and the D.4 constants below are superseded; the values that shipped are: UUID base `b0a7xxxx-9e1f-4b3a-8c2d-1f4e5a6b7c8d`, `CONTRACT_VERSION` 2, TELEMETRY 28 B, STATUS 40 B, CONFIG 40 B, RAW_STATE 124 B, DEVICE_INFO 32 B, crank record 64 B, OSR 1024 = 3906 SPS, no bonding. Section E (the data model) is NOT superseded; its tables exist. Where this document and measured hardware or the code disagree, the hardware and the code win.


## WHAT SHIPPED, SECTION BY SECTION (added 2026-10-01)

This document is the 2026-08-20 design. The table says, per section, what the
project actually built, so a reader does not judge the build against a design it
did not follow, or treat an absent feature as a regression. Every row cites the
code or the measurement; where a row says "not built" nothing replaced it unless
stated. The one normative spec for the wire is `src/device/contract.ts` plus
`lib/Ble/src/Ble.cpp` in the firmware repo.

| Section | What shipped |
|---|---|
| A.1 device WiFi uplink | **Not shipped; blocked on flash.** Image sizes from probe builds (bytes, against the 1.5 MiB = 1,572,864 B app slot): firmware 0.19.0 1,321,717 B (1.26 MiB, 84.0 %); + WiFi 1,718,637 B (1.64 MiB, 109.3 %); + WiFi + TLS + HTTPClient 1,887,965 B (1.80 MiB, 120.0 %). WiFi power figures anywhere in these documents are estimates. |
| A.2 mandatory cloud, server rules, push | **Not built.** The cloud is optional and local-first. No server rule evaluation, no `pg_cron`, no edge function, no push sender. Alerts are raised on the phone inside a BLE sync. `push_tokens` is empty, `expo-notifications` is imported by nothing. |
| A.3 on-device maths | Coulomb counting, OCV anchoring and crank capture shipped. The parasitic draw is a **two-accumulator park integral** (signed amp-seconds and seconds, mean = net draw), not a staircase. **Alternator ripple FFT not shipped.** Daily Arrhenius-weighted device rollups not shipped (the app builds hourly rollups). |
| A.4 aging model in the cloud | **Not built.** SOH is crank resistance against the battery's own baseline (or `R_new = 2.268 / CCA`); months remaining is shown only with at least 10 cranks spanning 90 days (`MONTHS_REMAINING_MIN_CRANKS`, `MONTHS_REMAINING_MIN_SPAN_DAYS`). |
| A.5 no wall-clock on the device | **Not as designed.** The board keeps an epoch-stamped, phone-synced clock (`Clock.cpp`); records carry epoch seconds, not `(boot_id, rec_id, t_mono_ms)`. |
| A.6 OSR switching | **Not as designed.** One fixed OSR of 1024 = 3906.25 SPS (fCLKIN 8.000 MHz). No 8/32 kSPS modes. |
| A.8 dependency list | Differs from section G: `@react-native-async-storage/async-storage` **is** installed (section G says it is not), `@orbital-systems/react-native-esp-idf-provisioning` is not a dependency, `react-native-ble-plx` is `^3.5.1`, `expo-notifications` is installed and unused. |
| B.1 tiers | No ULP, no deep sleep and no light-sleep ARMED state in the firmware; no device-side WiFi tier; no cloud rule engine. |
| C device contract | **Superseded** by `contract.ts` / `Ble.cpp`: UUID base `b0a7xxxx-9e1f-4b3a-8c2d-1f4e5a6b7c8d`, `CONTRACT_VERSION` 2, TELEMETRY 28 B, STATUS 40 B, CONFIG 40 B, RAW_STATE 124 B, DEVICE_INFO 32 B, crank record 64 B. No bonding, no encryption, no signature (C.2). |
| D.1 chemistry tables | The BCI OCV curve is shipped identically in `chemistry.ts` and `Estimate.h`. The `PEUKERT` table was never used and was deleted from `chemistry.ts` on 2026-10-01; no Peukert correction is applied. |
| D.2 / D.3 rest and coulomb | **Superseded** by `OcvWindows.h` (CDR three-window extrapolation over 5-25, 25-45 and 45-65 minutes since the load came off, guarded by `looksLikeRelaxation()`) and four temperature-band learned gains in `Soc.h`. The coulombic-efficiency taper **is** implemented (`chargeAcceptance` in the app, the gains in `Soc.h`). The 30-minute rest rule is not the OCV requirement. |
| D.4 crank | **Superseded**; see the banner at D.4. |
| D.5 aging model | **Not built** (see A.4). |
| D.6 months remaining | Built, with the 10-crank / 90-day publication gate above. |
| D.7 alert rules | Evaluated on the phone only (`src/domain/alerts.ts`); not "identically on phone and server". |
| E data model | **Not superseded.** The tables exist (see `docs/SUPABASE.md` for the live schema and `src/db/schema.ts` for the phone). |
| H.1 power budget | One LM1117-3.3 (U4) behind the LM65625 buck, not two LM1117s; divider 15.0 k (R4 14.0 k + R5 1 k) = 0.84 mA at 12.6 V. |
| I demo fleet | No demo fleet: simulated rows are purged on launch and the simulator is test-only. File names in I map to `src/device/bleTransport.ts`, `codec.ts`, `simTransport.ts`. |

---

## A. EXECUTIVE SUMMARY — the ten decisions that matter

1. **The device is BLE-first and never a network server; the phone is the transport of record, and device WiFi is an opportunistic burst uplink to the same ingest endpoint** — because a device that stays associated costs ~69 mA at 12 V and, against a 12 Ah no-start reserve, reaches no-start in about a week (7.3 days; 5.4 days on a 45 Ah battery), while a 20 s/day burst costs 0.016 mA. *(These are datasheet-model estimates from `docs/research/fleet-cloud-notifications.md` section 1.3, not measurements: no WiFi firmware has run on a board. "Dead" means days to no-start against the reserve, not a flat 60 Ah battery. WiFi did not ship: it does not fit the flash, see "What shipped" below.)*
2. **The cloud is mandatory, not optional** — "notify the owner when the battery needs replacement" cannot be delivered by a phone that has not been near the car, so server-side rule evaluation over uploaded data plus Expo push is the only path that satisfies the stated product requirement. *(DESIGN INTENT, NOT BUILT, 2026-10-01: as shipped the cloud is optional and local-first. There is no server-side rule evaluation, no `pg_cron`, no edge function and no push sender; `push_tokens` is empty; alerts are raised on the phone inside a BLE sync. See "What shipped" below and `docs/SUPABASE.md`.)*
3. **The ESP32 owns everything that must happen while nobody is watching** — coulomb integration inside awake windows, rest detection, OCV anchoring, crank triggering and capture, the dV/dI regression, parasitic-drain staircase sampling, and daily Arrhenius-weighted temperature rollups.
4. **The app and cloud own everything whose constants are contested** — SoH trend fitting, the calendar/cycle/sulfation aging model, months-remaining, CCA calibration, alert thresholds — because ΔT_half, K_CCA and the SoH bands will all be retuned from fleet data and none of them should require a firmware OTA.
5. **The device never stores or transmits a wall-clock time**; every record carries `(boot_id, rec_id, t_mono_ms)`, time anchors travel in the same record stream, and `ts_ms` is a *derived, recomputable* column in the databases — which is the only way to reconcile "telemetry is immutable" with "the RTC drifts 0.5–5 % across a parked week."
6. **Crank capture runs at 8 kSPS on both channels with a 500 ms pre-trigger ring, and the ADC changes OSR by mode** (8 kSPS crank / 32 kSPS ripple burst / 1 kSPS–250 SPS at rest) — because the part cannot deliver the 17.6 bits the 600 A-to-3 mA span demands at any single data rate.
7. **A scanned barcode will never yield CCA; the BCI group-size table shipped offline is the primary commissioning path and the scanner is an accelerator** — and every commissioned number carries a provenance tag that determines whether SoH is shown as a point estimate or a band.
8. **Expo SDK 57 (RN 0.86.2), `react-native-ble-plx@3.5.1` behind a one-file `BleTransport` interface, `@orbital-systems/react-native-esp-idf-provisioning@0.5.6` pinned exact** — and an iOS Release build in week 1, because the known ble-plx New-Architecture crash is Release-only and the interface makes the `ble-manager` fallback a one-day swap rather than a re-architecture.
9. **Four verdicts are reported separately — Battery, Starting, Charging, At Rest — and no number is ever rendered without its age, its source, and its confidence**, which is the single design decision that separates this from the BM2 that confidently reported 6.5 V on a healthy battery.
10. **Three hardware items are P0 gates before any demo claim**: the current channel's offset (never zeroed on hardware) exceeds the parasitic-draw signal *(the REF-threshold half of this item is resolved on the built board; see `docs/HARDWARE_FINDINGS.md`)*; the 15.0 kΩ voltage divider (R4 14.0 k + R5 1 k, corrected 2026-10-01 from 15.2 kΩ) draws ~840 µA continuously off the battery it protects; and the ADS131M02 must be commanded to STANDBY (1.3 µA) before deep sleep, which is a one-line firmware fix worth 2.07 mA today.

---

## B. SYSTEM ARCHITECTURE

### B.1 The three tiers and what runs where

```
┌─ ESP32 (always on, kSPS, no user) ────────────────────────────────┐
│ SAMPLING     ADS131M02 OSR-switched: 8 kSPS crank / 32 kSPS       │
│              ripple / 4 kSPS drive / 1 kSPS–250 SPS rest          │
│ TRIGGERING   ULP FSM on divider tap (V2: TS881 -> ext0)           │
│ MATH ON DEVICE                                                     │
│   - Coulomb integration within awake windows (Peukert, CE)        │
│   - Rest detection + surface-charge model + OCV anchor            │
│   - Crank capture, plateau extraction, dV/dI regression -> R      │
│   - Temperature normalisation of R to 25 C (beta = 1500 K)        │
│   - Parasitic staircase sampling + offset self-check              │
│   - Alternator ripple FFT (1x/2x/6x ratios only, not verdicts)    │
│   - Daily rollups INCLUDING the Arrhenius-weighted mean           │
│   - SoC fusion (OCV <-> CC) with innovation gating                │
│ STORES       LittleFS ring: samples, cranks, envelopes, 5 raw     │
│ SPEAKS       BLE GATT (primary) · HTTPS burst (opportunistic)     │
└────────────────────────────────────────────────────────────────────┘
            │ BLE bulk sync (transport of record)      │ HTTPS burst
            ▼                                          ▼
┌─ PHONE (Expo SDK 57) ──────────────┐   ┌─ CLOUD (Supabase) ───────┐
│ SQLite mirror, offline-first        │   │ Postgres + RLS + Edge fn │
│ MATH IN THE APP                     │   │ Same schema, same keys   │
│  - ts_ms re-mapping from anchors    │   │ MATH IN THE CLOUD        │
│  - Theil-Sen SoH_R trend fit        │◄─►│  - Same rule engine      │
│  - Damage accumulator D_cal/cyc/soc │   │    (pg_cron, hourly)     │
│  - Months-remaining fusion + bands  │   │  - Nightly rollup truth  │
│  - Alert rule evaluation (local)    │   │  - Expo push fan-out     │
│  - Local notifications + scheduling │   │  - Fleet materialized vw │
│  - Rendering, provenance, CSV/PDF   │   │  - Catalog growth        │
└─────────────────────────────────────┘   └──────────────────────────┘
```

### B.2 Why the split falls exactly here

**The device must own coulomb counting and crank capture because it is the only thing present.** A crank lasts 300–800 ms and happens whenever the driver decides; the phone is not there, and even when it is, iOS gives you a few seconds of background BLE on an unpredictable cadence with coalesced scan results. Ah integration is a path integral — a 30-minute sampled current tells you nothing about the 1799 seconds you were not looking, so the integration must happen inside the device's own awake windows and be shipped as a *delta*, never re-derived on the phone from sparse samples. The same argument applies with more force to the dV/dI regression: V and I must be paired sample-for-sample from the simultaneous-sampling ADC. Any architecture that ships raw samples for the phone to regress is shipping 168 kB per start over a link whose real-world throughput spans 5–90 kB/s.

**The app must own trend and aging because those constants are wrong and will be corrected.** ΔT_half is honestly 8–15 °C and the shipped 12 is a fitted midpoint, not a citation; L_ref varies ±30 % between manufacturers; K_CCA ships at ±30 %; the micro-cycle counts are unverified against EN 50342-6. A model built on five contested constants must be retunable from fleet telemetry without touching firmware. Putting the damage accumulator in the cloud means one SQL migration retunes the entire fleet; putting it in NVS means an OTA to every car in a parking garage.

**The dividing line is therefore: the device computes quantities that cannot be reconstructed after the fact; everything reconstructible runs where the constants live.** The Arrhenius-weighted daily mean `mean(2^((T-25)/ΔT_half))` is the interesting case — it is convex, so it cannot be recovered from min/mean/max, and it is the quantity the aging model actually needs. Resolution: **the device ships the daily Arrhenius integral at a fixed reference ΔT_half of 12 °C** as `arrh_ref12_x1000`, *and* ships the full daily temperature histogram (16 bins, 5 °C wide, from −30 to +50 °C), so the cloud can recompute the integral at any ΔT_half it likes. That costs 32 bytes a day and permanently unblocks retuning.

### B.3 Device state across resets — the part that decides whether SoC is real

A deep-sleep wake is a full CPU reset. `esp_timer_get_time()` returns to zero; unmanaged state is gone. Classify every piece of device state:

| Class | Lives in | Survives | On loss |
|---|---|---|---|
| **Calibration** (`shunt_nohm`, `divider_ratio_ppm`, `v_offset_uv`, `i_offset_ua`, `csa_gain_code`, `f_clkin_hz`) | NVS | everything short of factory reset | Device reports `cal_suspect`; app re-pushes from cloud copy; all numbers rendered hatched until re-trimmed |
| **Commissioning** (chemistry, rated CCA + standard, Ah, install date, UUIDs, sync URL/token) | NVS | same | App re-pushes the whole config TLV automatically on next connect. This is why the cloud holds the authoritative copy |
| **Fusion state** (`soc_cc_pct`, `q_since_anchor_mC`, `k_gain_v`, `C_usable_mAh`, `I_off_hat`) | NVS, checkpointed every 6 h and before every deep sleep | power cycles | Device sets `soc_conf = UNKNOWN` and refuses to report SoC until the next qualifying rest anchor. **It must never resume counting from zero and call it a number** |
| **SoH baseline** (`R_ref_nohm`, `soh_median[24]`) | NVS + mirrored to cloud | power cycles | Re-seeded from cloud on next connect; this is the reason the cloud mirror exists at all |
| **Aging accumulators** | **Not on the device.** Cloud only | n/a | n/a |
| **Monotonic time** (`t_run_us_total`, `t_sleep_us_total`) | `RTC_DATA_ATTR`, added to before every `esp_deep_sleep_start()` | deep sleep only | Cold boot increments `boot_id` and restarts the clock. Records remain perfectly ordered; only their labels widen |
| **`rec_id`** | `RTC_DATA_ATTR` live counter, NVS checkpoint on cold boot / every 256 records / before OTA | deep sleep at zero cost | On cold boot restore `rec_id = checkpoint + 256`. **Skip forward, never reissue.** A gap is harmless; a reused id with different content is silent corruption |
| **`boot_id`** | NVS, incremented **only** when `esp_reset_reason() != ESP_RST_DEEPSLEEP` | forever | This is what keeps `(device_id, boot_id, rec_id)` unique even if the `rec_id` checkpoint is lost entirely |

**Rule:** `boot_id` does not increment on a deep-sleep wake. If it did, a car parked for a month would generate thousands of single-record unanchored "boots" and the time-reconciliation model collapses.

---

## C. THE DEVICE CONTRACT (normative)

`PROTO_VER = 1`. All multi-byte fields **little-endian**. `i24` is a 24-bit two's-complement value, little-endian, sign-extended by the reader. All structs are packed; the firmware must declare them `__attribute__((packed))` — Xtensa LX6 has no unaligned-load hardware and a natural-alignment struct will silently pad and break the wire size.

### C.1 BLE advertising

- Advertise the 128-bit **primary service UUID in the ADV packet, not the scan response.** iOS background scanning matches only UUIDs in the advertisement; a UUID in the scan response is discoverable in the foreground only, and background BLE is a stated product requirement.
- ADV payload: Flags (3 B) + Complete 128-bit Service UUID (18 B) + Manufacturer Specific Data (2 B company ID `0xFFFF` in dev, then `u8 proto_ver`, `u8 state_flags`, `u16 short_id` = low 16 bits of serial) = 31 B exactly.
- `state_flags`: bit0 `unprovisioned`, bit1 `has_pending_records`, bit2 `alert_open`, bit3 `low_batt_mode`.
- Advertising interval: **1000 ms** parked (measured 0.5–1.5 mA at 3.3 V with `CONFIG_PM_ENABLE` on), **100 ms** for 5 minutes after a crank or after `BLINK_LED`.

### C.2 GATT table

Base UUID `A7E9xxxx-4C1B-4E9A-9E3F-6D2B1F0A8C10`.

| UUID | Name | Props | Len | Purpose |
|---|---|---|---|---|
| `A7E90001-…` | **BatteryBuddy Service** | — | — | primary |
| `A7E90002-…` | `STATUS` | Read, Notify | 20 | fits default 23-byte ATT MTU; no negotiation needed |
| `A7E90003-…` | `LIVE` | Notify | 20 | 10 Hz diagnostics stream, only while subscribed |
| `A7E90004-…` | `BULK_CTRL` | Write, Indicate | ≤20 | session control |
| `A7E90005-…` | `BULK_DATA` | Notify | MTU−3 | the record stream |
| `A7E90006-…` | `COMMAND` | Write w/ response, Indicate | ≤(MTU−3) | opcodes |
| `A7E90007-…` | `DEVICE_INFO` | Read | 56 | identity + calibration readback |
| `A7E90008-…` | `CONFIG` | Write, Read | chunked | commissioning TLV |
| `A7E90009-…` | `NET_INFO` | Read, Notify | 24 | WiFi state + **device IP**, which replaces mDNS |

**Security: NOT IMPLEMENTED in V1 (0.28.0).** Everything after this sentence in this paragraph is the 2026-08-20 design intent and was never built, so do not read it as a property of the board: *the design asked for LE Secure Connections (Numeric Comparison) bonding before `CONFIG`, `COMMAND` or `BULK_*` could be written, with `STATUS` and `DEVICE_INFO` readable unbonded and no Just Works.*

What is true as of firmware 0.28.0 (checked against `lib/Ble/src/Ble.cpp`, which contains no `BLESecurity`, no bonding call and no encrypted-write permission anywhere): the GATT server has no encryption, bonding or authentication. Any central in radio range can issue every command and flash firmware. OTA integrity is a CRC-32 that the client supplies in `OtaBegin` and the board checks over the received bytes, which catches corruption and does not authenticate the sender; the `sha256` in a `firmware_releases` row names the exact bytes (provenance) and is checked by nothing in the field. Both are computed by whoever holds the upload key, so neither is a signature.

Two hardenings did ship in 0.28.0, and it matters what they do not cover. (1) `ota::begin` refuses `crc32 == 0` (it used to switch verification off): it stops a malformed or lazy client, not an attacker, who simply supplies the CRC of their own image. (2) `SetTime` is refused outside 2020..2100 (`clockmath::kEpochMin/kEpochMax`): it stops a sign error or a millisecond value, not a wrong time inside the window, and the next connect's `SetTime` overwrites it. Neither adds authentication. The proposal for real protection (ECDSA P-256 image signatures first, passkey-protected writes second, Secure Boot v2 third) is `OPEN_WORK.md` section "D2 - BLE/OTA authentication proposal (not built)".

#### `STATUS` — 20 bytes

| Off | Sz | Type | Field | Units / encoding |
|---|---|---|---|---|
| 0 | 1 | u8 | `proto_ver` | 1 |
| 1 | 1 | u8 | `flags` | b0 engine_running · b1 charging · b2 low_batt_mode · b3 armed · b4 soc_valid · b5 soh_valid · b6 cal_suspect · b7 has_time_anchor |
| 2 | 2 | u16 | `boot_id` | |
| 4 | 4 | u32 | `t_s` | seconds since this boot, run + sleep |
| 8 | 2 | u16 | `v_mv` | millivolts, 0–65535 |
| 10 | 3 | i24 | `i_ma` | milliamps, **positive = charge into battery** |
| 13 | 2 | i16 | `temp_c10` | 0.1 °C, PCB sensor |
| 15 | 1 | u8 | `soc_pct` | 0–100, `0xFF` = unknown |
| 16 | 1 | u8 | `soh_pct` | 0–100, `0xFF` = unknown |
| 17 | 1 | u8 | `soc_conf` | 0 unknown · 1 tracking · 2 settling · 3 rested |
| 18 | 2 | u16 | `pending_recs` | records awaiting sync, saturating at 0xFFFF |

Notify rate: 1 Hz while connected and foregrounded, 0.2 Hz otherwise.

#### `LIVE` — 20 bytes, 10 Hz, diagnostics only

| Off | Sz | Type | Field |
|---|---|---|---|
| 0 | 4 | u32 | `t_ms` since boot (wraps; ordering only) |
| 4 | 2 | u16 | `v_mv` |
| 6 | 3 | i24 | `i_ma` |
| 9 | 2 | i16 | `temp_c10` |
| 11 | 2 | u16 | `odr_div10` — **actual measured** ODR / 10 |
| 13 | 1 | u8 | `osr_code` (see C.6) |
| 14 | 2 | u16 | `crc_err_count` — ADS131M02 comms + register-map CRC |
| 16 | 2 | u16 | `free_heap_kb` |
| 18 | 2 | u16 | `seq` — gap detection |

#### `DEVICE_INFO` — 56 bytes, read

| Off | Sz | Type | Field |
|---|---|---|---|
| 0 | 1 | u8 | `proto_ver` |
| 1 | 1 | u8 | `min_app_proto` — app must refuse to write if its own proto < this |
| 2 | 1 | u8 | `hw_rev` |
| 3 | 3 | u8[3] | `fw_major, fw_minor, fw_patch` |
| 6 | 8 | u8[8] | `serial` (render as 16 hex chars) |
| 14 | 6 | u8[6] | `ble_mac` |
| 20 | 4 | u32 | `f_clkin_hz` — **measured**, not assumed |
| 24 | 1 | u8 | `csa_gain_code` 0=50 V/V (F) · 1=20 (T) · 2=10 (U) |
| 25 | 4 | u32 | `shunt_nohm` |
| 29 | 4 | u32 | `divider_ratio_ppm` (schematic default 61130) |
| 33 | 4 | i32 | `v_offset_uv` |
| 37 | 4 | i32 | `i_offset_ua` |
| 41 | 2 | u16 | `boot_id` |
| 43 | 4 | u32 | `t_s` |
| 47 | 4 | u32 | `sleep_s_total` — **seconds, not ms.** A u32 of ms overflows at 49.7 days and a parked car exceeds that, wrapping to a small value and claiming high confidence exactly when confidence is lowest |
| 51 | 1 | u8 | `cap_flags` b0 wifi_provisioned · b1 has_time_anchor · b2 ota · b3 raw_capture_available · b4 ripple_supported · b5 chop_enabled |
| 52 | 4 | u32 | `flash_free_kb` |

#### `NET_INFO` — 24 bytes

| Off | Sz | Type | Field |
|---|---|---|---|
| 0 | 1 | u8 | `wifi_state` 0 unprovisioned · 1 provisioned/idle · 2 associating · 3 associated · 4 last_sync_ok · 5 last_sync_fail |
| 1 | 1 | i8 | `rssi_dbm` at last association (0 = unknown) |
| 2 | 4 | u8[4] | `ipv4` (0.0.0.0 = none) — **this replaces mDNS in v1** |
| 6 | 6 | u8[6] | `bssid` |
| 12 | 1 | u8 | `channel` |
| 13 | 1 | u8 | `last_fail_reason` 0 none · 1 auth · 2 ap_not_found · 3 assoc_timeout · 4 dhcp · 5 dns · 6 server · 7 tls |
| 14 | 4 | u32 | `last_sync_t_s` |
| 18 | 4 | u32 | `bytes_pending` |
| 22 | 2 | u16 | reserved |

### C.3 `COMMAND` characteristic

Frame: `u8 opcode | u8 arg_len | u8 args[arg_len]`. Response by Indicate: `u8 opcode | u8 status | u8 resp_len | u8 resp[]`. Status: `0x00 OK · 0x01 BAD_ARG · 0x02 NOT_BONDED *(never returned: there is no bonding, see C.2)* · 0x03 BUSY · 0x04 UNSUPPORTED_OP · 0x05 LOW_BATTERY · 0x06 NOT_COMMISSIONED`.

| Op | Args | Effect |
|---|---|---|
| `0x01 SET_TIME` | `u64 unix_ms, u32 unc_ms, i16 tz_min, u8 source` | Emits a `TIME_ANCHOR` record. Source: 0 phone (unc 500) · 1 SNTP (50) · 2 cloud (200) · 3 manual. **Device refuses to let a phone anchor supersede an SNTP or cloud anchor within the same boot** |
| `0x02 GET_TIME` | — | returns the current best anchor |
| `0x03 ZERO_OFFSET_NOW` | `u16 settle_s` | measure and store `i_offset_ua` |
| `0x04 VOLTAGE_TRIM` | `u16 reference_mv` | computes and stores `divider_ratio_ppm` correction |
| `0x05 BLINK_LED` | `u8 seconds` | physical identification |
| `0x06 FORCE_ARM` | `u16 seconds` | enter ARMED for the demo rig |
| `0x07 REQUEST_RAW` | `u8[16] crank_uuid` | stage Tier C for transfer |
| `0x08 SET_SAMPLE_POLICY` | `u8` 0 storage · 1 balanced · 2 detailed | maps to OSR/duty table (C.6) |
| `0x09 FACTORY_RESET` | `u32 0xB0FFDEAD` | |
| `0x0A REBOOT` | — | |
| `0x0B WIFI_FORGET` | — | |
| `0x0C SET_OSR` | `u8 mode, u8 osr_code` | diagnostics; reverts on reboot |
| `0x0D NOISE_FLOOR` | `u16 seconds` | returns `u32 rms_nv, u8 enob_x4, u32 res_ua` |
| `0x0E CONFIG_APPLY` | — | commit a chunk-written CONFIG TLV |
| `0x0F ACK_COMMITTED` | `u16 boot_id, u32 rec_id` | **the only thing that authorises the device to reclaim flash** |
| `0x10 SET_RIPPLE_PULSES` | `u8 6_or_12` | persist the resolved alternator pulse number |

### C.4 Bulk transfer

`BULK_CTRL` write, `BULK_DATA` notify.

| Op | Request | Response (Indicate on BULK_CTRL) |
|---|---|---|
| `0x01 BEGIN` | `u8 stream_id, u16 from_boot, u32 from_rec, u8 flags` | `u32 session_id, u32 n_records, u32 n_bytes` |
| `0x02 ACK` | `u32 session_id, u32 seq` | — |
| `0x03 ABORT` | `u32 session_id` | — |
| `0x04 COMMIT` | `u32 session_id, u16 boot_id, u32 rec_id` | `u8 status` |
| `0x09 OTA_BEGIN` | `u32 image_len, u32 crc32` | `u32 session_id` |
| `0x0A OTA_END` | `u32 session_id` | `u8 status` |

`stream_id`: `0x01` samples · `0x02` crank events · `0x03` crank envelopes · `0x04` crank raw · `0x05` drive sessions · `0x06` device events · `0x07` time anchors · `0x08` daily rollups · `0x09` rest anchors · `0x0A` drain profiles. `flags` b0 = `all_streams` (device interleaves in `rec_id` order).

**Chunk frame on `BULK_DATA`** (exactly MTU−3 bytes or less on the final chunk):

| Off | Sz | Field |
|---|---|---|
| 0 | 4 | `session_id` |
| 4 | 4 | `seq` (0-based, monotonic) |
| 8 | 2 | `payload_len` |
| 10 | N | payload (a byte-slice of the concatenated record stream; records may straddle chunks) |
| 10+N | 2 | `crc16` CCITT-FALSE over bytes `0 .. 10+N-1` |

**Windowed ACK:** device sends 32 chunks then waits for `BULK_ACK{session_id, seq}`. On timeout (3 s) it resends from `last_acked_seq + 1`. The app may ACK early to widen the window. A dropped link resumes at the last ACK, never from zero.

**Reclaim rule:** the device frees flash only on `COMMIT`, and only up to the `(boot_id, rec_id)` in the commit. A 200 OK from the cloud without `committed_up_to` frees nothing.

**Realistic throughput:** measure it in bring-up and display it in Diagnostics. Plan against 5 kB/s (the reported iOS floor) and be pleased by 40. At 5 kB/s, a 28 kB Tier B envelope is ~6 s and a 50 kB Tier C is ~10 s; a 1.2 MB OTA is 4 minutes, which is a rescue path, not the routine one.

### C.5 Record wire format

Every record, on every transport, has this 16-byte header:

| Off | Sz | Type | Field |
|---|---|---|---|
| 0 | 1 | u8 | `rec_type` |
| 1 | 1 | u8 | `rec_ver` |
| 2 | 2 | u16 | `rec_len` — **total including header.** This is the forward-compatibility mechanism: an app that does not know a `rec_type` skips exactly `rec_len` bytes |
| 4 | 2 | u16 | `boot_id` |
| 6 | 4 | u32 | `rec_id` |
| 10 | 4 | u32 | `t_s` — device seconds since boot (run + sleep) |
| 14 | 2 | u16 | `t_ms` — 0–999 |

`rec_type`: `0x01 SAMPLE · 0x02 CRANK · 0x03 CRANK_ENVELOPE · 0x04 CRANK_RAW_CHUNK · 0x05 DRIVE · 0x06 DEVICE_EVENT · 0x07 TIME_ANCHOR · 0x08 DAILY · 0x09 REST_ANCHOR · 0x0A DRAIN_PROFILE · 0x0B RIPPLE`.

**`0x01 SAMPLE` — 24-byte payload, 40-byte record**

| Off | Sz | Type | Field |
|---|---|---|---|
| 0 | 2 | u16 | `v_mv` |
| 2 | 3 | i24 | `i_ma` (+ = charge) |
| 5 | 2 | i16 | `temp_c10` (PCB) |
| 7 | 1 | u8 | `sample_kind` 0 ocv_rest · 1 periodic · 2 parasitic · 3 drive · 4 crank_context |
| 8 | 4 | u32 | `rest_s` — seconds since \|i\| last exceeded 0.5 A |
| 12 | 1 | u8 | `soc_pct` (255 unknown) |
| 13 | 1 | u8 | `soc_conf` |
| 14 | 4 | i32 | `dq_mC` — charge delta since the previous sample, milli-coulombs, signed. **This is the device's coulomb output; the app never re-derives it** |
| 18 | 2 | u16 | `flags` b0 cal_suspect · b1 charger_present · b2 clipped · b3 low_batt_mode · b4 chop_on |
| 20 | 2 | i16 | `t_batt_c10` — modelled electrolyte temperature (3 h lag from PCB) |
| 22 | 2 | u16 | `unc_s` — time uncertainty in seconds; **`0xFFFF` means unbounded and the app must render "time unknown", not "±18 h"** |

**`0x02 CRANK` — 48-byte payload, 64-byte record**

| Off | Sz | Type | Field |
|---|---|---|---|
| 0 | 2 | u16 | `v_pre_mv` |
| 2 | 2 | u16 | `v_min_mv` |
| 4 | 2 | u16 | `v_plateau_mv` |
| 6 | 3 | i24 | `i_peak_ma` |
| 9 | 3 | i24 | `i_plateau_ma` |
| 12 | 2 | u16 | `duration_ms` |
| 14 | 4 | u32 | `r_int_nohm` — dV/dI at measured temperature |
| 18 | 4 | u32 | `r_int_25c_nohm` — Arrhenius-normalised |
| 22 | 4 | u32 | `sigma_r_nohm` — regression standard error |
| 26 | 2 | i16 | `temp_c10` |
| 28 | 1 | u8 | `soc_at_crank_pct` |
| 29 | 2 | u16 | `cca_estimate` — device's raw estimate; **the app may recompute from `r_int_25c_nohm` with a newer K_CCA** |
| 31 | 2 | u16 | `sample_rate_sps` (8000) |
| 33 | 2 | i16 | `capture_lag_ms` — **negative for armed captures** (pre-trigger ring) |
| 35 | 1 | u8 | `quality` b0 v_min_trustworthy · b1 qualifying · b2 i_clipped · b3 engine_started · b4 charger_present · b5 false_trigger_suspect |
| 36 | 1 | u8 | `gate_reason` 0 ok · 1 soc_low · 2 temp_out_of_band · 3 fit_poor · 4 not_armed · 5 charger · 6 clipped |
| 37 | 2 | u16 | `r2_x1000` |
| 39 | 2 | u16 | `n_fit_points` |
| 41 | 1 | u8 | `envelope_available` |
| 42 | 1 | u8 | `raw_available` |
| 43 | 4 | u32 | `crank_index` |
| 47 | 1 | u8 | reserved (0) |

**`v_min_trustworthy` defaults to 0.** The non-armed deep-sleep wake path is 100–300 ms and the threshold is `capture_lag_ms <= 80`, so only an armed capture can ever set it. Any schema that defaults it to 1 silently blesses every missed minimum.

**`0x03 CRANK_ENVELOPE`** — payload: `u8[16] crank_uuid, u16 bins, u16 bin_ms(=1), i16 t0_offset_ms(= −500), u8 n_ch(=2)`, then `bins × 2ch × {i16 min, i16 max}`. **Explicit decision: 16-bit envelope values** — `v` in mV, `i` in units of 10 mA (±327 A envelope range is sufficient for display; the true peak is in the `CRANK` scalars). 3500 bins × 2 ch × 2 values × 2 B = **28 000 B**, split across `rec_len`-capped sub-records of ≤4 kB each with a `part/of` prefix. **Decimate with min/max, never averaging** — averaging destroys `v_min`, which is the number the product is about.

**`0x04 CRANK_RAW_CHUNK`** — payload: `u8[16] crank_uuid, u16 part, u16 of, u8 encoding(=1 delta_zigzag_lz), u32 n_samples_total, u16 blob_len, u8 blob[]`. Full 8 kSPS window, 500 ms pre + 3 s post = 28 000 samples/channel = 168 kB raw at 3 B/sample packed, realistically 40–60 kB after delta+zigzag+LZ. **WiFi or explicit user request only.** Device keeps the last 5 in LittleFS.

**`0x07 TIME_ANCHOR` — 24-byte payload.** `unix_ms` is placed **first** so the u64 is 8-byte aligned at offset 0 of the payload:

| Off | Sz | Type | Field |
|---|---|---|---|
| 0 | 8 | u64 | `unix_ms` UTC |
| 8 | 4 | u32 | `unc_ms` |
| 12 | 4 | u32 | `t_s_at_anchor` |
| 16 | 2 | u16 | `t_ms_at_anchor` |
| 18 | 2 | u16 | `boot_id_echo` — an anchor is self-contained |
| 20 | 2 | i16 | `tz_offset_min` |
| 22 | 1 | u8 | `source` |
| 23 | 1 | u8 | `flags` b0 supersedes_previous · b1 device_clock_stepped |

**`0x08 DAILY` — 64-byte payload.** `u32 day_start_t_s`, min/mean/max of `v_mv`, `i_ma`, `temp_c10`, `soc_pct`; `i32 ah_in_mC`, `ah_out_mC`; `u16 crank_count`; `u32 i_quiescent_ua_median`; `u32 settle_s`; `u16 v_charge_mean_mv`, `v_charge_max_mv`; **`u32 arrh_ref12_x1000`** (the Arrhenius-weighted daily mean at ΔT_half = 12); **`u16 temp_hist[16]`** (5 °C bins, −30…+50 °C, sample counts) — 32 bytes, and the thing that makes ΔT_half retunable forever.

**`0x0B RIPPLE`** — `u16 f6_hz_x10, i16 ratio_1x_db_x10, i16 ratio_2x_db_x10, u8 pulse_number, u16 rpm_est, u8 flags`. **The device reports ratios, never a verdict.** The healthy/faulty decision needs a learned per-vehicle baseline, which lives in the cloud.

### C.6 OSR / mode table (normative)

`f_CLKIN = 8.192 MHz` nominal → `f_DATA = f_CLKIN / (2 × OSR)`.

| Mode | `osr_code` | OSR | ODR | ENOB (gain 1) | Used for |
|---|---|---|---|---|---|
| CRANK | 0 | 512 | **8 000 SPS** | 18.3 | crank capture, both channels |
| RIPPLE | 1 | 128 | 32 000 SPS | 16.8 | 200 ms alternator burst |
| DRIVE | 2 | 1024 | 4 000 SPS | 18.8 | engine running |
| REST | 3 | 4096 | 1 000 SPS | 19.4 | parasitic drain, OCV |
| REST_DEEP | 4 | 16384 | 250 SPS | 20.3 | overnight drain floor, global-chop on |
| STANDBY | 5 | — | — | — | 1.3 µA, commanded before every deep sleep |

**Crank at 8 kSPS, not 32.** Crank content is sub-kHz (per-compression pulses, starter commutation); 8 kSPS gives 4 kHz Nyquist with margin, and the choice quarters the pre-trigger ring (500 ms × 8 kSPS × 2 ch × 4 B = **32 kB**, which fits alongside the BLE stack) and quarters the Tier C transfer. 4 kSPS is too marginal on the inrush edge; 32 kSPS buys nothing the dV/dI regression uses.

**The firmware must measure and report the actual CLKIN.** Coulomb counting integrates `I·dt`; a 2.4 % timebase error (8.000 MHz from LEDC instead of 8.192) becomes a permanent 2.4 % Ah error. If the board has no discrete oscillator, use **I2S MCLK derived from APLL** on GPIO1 or GPIO3 (GPIO0 is a strapping pin) rather than LEDC, and put the measured frequency in `DEVICE_INFO.f_clkin_hz`. Current-Detect Mode requires CLKIN *stopped*, so whichever source is chosen must be cleanly gateable.

### C.7 Commissioning / config payload

Written to `CONFIG` as length-prefixed chunks (`u16 total_len, u16 offset, u8 data[]`), then committed with `COMMAND 0x0E`. Body is a TLV list: `u8 tag, u8 len, u8 value[len]`. **The device ignores unknown tags and echoes back the set it accepted on read** — that is the forward-compat contract.

| Tag | Type | Field |
|---|---|---|
| `0x01` | u8 | `chemistry` 0 flooded · 1 efb · 2 agm · 3 gel · 4 lifepo4 · 255 unknown |
| `0x02` | u16 | `rated_cca` |
| `0x03` | u8 | `cca_standard` 0 SAE/BCI · 1 EN · 2 DIN · 3 IEC · 255 unknown |
| `0x04` | u16 | `rated_ah` |
| `0x05` | u16 | `rated_rc_min` |
| `0x06` | u32 | `installed_at_unix_s` |
| `0x07` | u32 | `manufactured_at_unix_s` (0 = unknown) |
| `0x08` | utf8 ≤8 | `bci_group` |
| `0x09` | u32 | `shunt_nohm` |
| `0x0A` | u32 | `divider_ratio_ppm` |
| `0x0B` | i32 | `v_offset_uv` |
| `0x0C` | i32 | `i_offset_ua` |
| `0x0D` | u8 | `csa_gain_code` |
| `0x0E` | u8 | `temp_sensor_location` 0 post · 1 underhood · 2 cabin |
| `0x0F` | u8 | `sample_policy` |
| `0x10` | u16 | `park_sleep_days` |
| `0x11` | u8[16] | `device_uuid` (UUIDv7, minted by the app) |
| `0x12` | u8[16] | `battery_uuid` |
| `0x13` | u8[16] | `vehicle_uuid` |
| `0x14` | utf8 | `sync_url` |
| `0x15` | u8[32] | `sync_token` |
| `0x16` | u8 | `smart_charging` |
| `0x17` | u16 | `v_cutout_mv` (default 11600) |
| `0x18` | u8 | `ripple_pulse_number` (0 = unresolved) |
| `0x19` | u8 | `provenance_bits` — b0 cca_from_user_or_ocr · b1 group_from_user · b2 chemistry_confirmed. **The device does not use this; it round-trips it so a re-commissioned device can restore the app's confidence model** |

### C.8 WiFi API

**Device → cloud (opportunistic burst, feature-flagged):**

```
POST {sync_url}/v1/device/batch
Authorization: Bearer {sync_token}
Content-Type: application/octet-stream
X-BB-Device: {device_uuid hex}
X-BB-Boot: {boot_id}
X-BB-Range: {first_rec_id}-{last_rec_id}
X-BB-FW: {major.minor.patch}
X-BB-Proto: 1

Body: concatenated records in the C.5 wire format, then u32 CRC-32 over the body.

200 {"committed_up_to": 91002,
     "time_ms": 1755648000123, "time_unc_ms": 200,
     "ota": {"version":"1.4.0","url":"https://…/fw.bin","sha256":"…"} }
409 {"committed_up_to": 90480}     -> device rewinds and resends
413 {"max_bytes": 262144}
```

The response is also the **time anchor** (better than any phone) and the **OTA offer** — one request per wake, no separate poll. TLS: embed a full CA certificate via `cert_pem` (ESP-IDF has no first-class SPKI pinning; that would need your own mbedTLS verify callback). Ship two trusted roots so you can rotate without bricking the fleet.

**Device debug HTTP (behind `CONFIG_BB_DEBUG_HTTP`, never in a release image):** reachable at the IP in `NET_INFO`. No mDNS in v1. `GET /status` (the STATUS struct as JSON), `GET /records?from_boot=&from_rec=&stream=` (binary), `GET /info`, `POST /command` (the C.3 opcodes as JSON), and `WS /ws/live` streaming the `LIVE` struct as JSON at 10 Hz. Budget 30–50 kB of flash, not 15.

**Phone → cloud:**

```
POST /v1/sync/push
{ "device_id":"…", "schema_version":3,
  "rows": { "telemetry_samples":[…], "crank_events":[…], "time_anchors":[…] } }
200 { "committed": {"telemetry_samples":412, …}, "server_seq": 88301,
      "safe_horizon": 88250, "min_supported_schema": 2 }

GET /v1/sync/pull?cursor=88100&limit=1000
200 { "rows": {…}, "cursor": 88250, "safe_horizon": 88250 }

GET  /v1/vehicles                          -> fleet card projection
POST /v1/batteries/{id}/retire             { "reason":"failed", "at_ms":… }
POST /v1/alerts/{id}/ack | /snooze         { "until_ms":… }
GET  /v1/catalog/battery?upc=…|mpn=…       -> cached UPC proxy
GET  /v1/vin/{vin}                         -> cached vPIC proxy
POST /v1/catalog/contribute                confirmed rows only
```

**Idempotency:** every telemetry table is `ON CONFLICT (device_id, boot_id, rec_id) DO NOTHING`. Re-delivery is a no-op. This is what makes "the phone pulled records over BLE while the device also pushed them over WiFi" harmless.

**`server_seq` is not safe as a bare sequence cursor** — Postgres hands out sequence values before commit, so a slow transaction with a low value can commit after a fast one with a higher value and a puller that advances past it skips the row permanently. **Decision: the pull endpoint returns a `safe_horizon` and clients never advance past it.** The horizon lags the sequence tip by the longest in-flight ingest transaction, computed as `min(server_seq) over in-flight` with a floor of `tip − 100`.

### C.9 Versioning — how the app handles older firmware

1. **Read `DEVICE_INFO` before anything else.** If `device.proto_ver > APP_MAX_PROTO`, the app enters **read-only compatibility**: it may read `STATUS` and run bulk sync (records self-describe via `rec_len`) but must not write `CONFIG` or any `COMMAND` other than `SET_TIME`. It shows "This BatteryBuddy is running newer firmware than this app version — update the app."
2. If `APP_PROTO < device.min_app_proto`, the app refuses to connect and prompts for an app update.
3. **Unknown `rec_type` → skip `rec_len` bytes and store the raw blob** in `unknown_records` for later interpretation. Never abort a sync over an unrecognised record.
4. **Unknown TLV tag → the device ignores it silently and omits it from the read-back.** The app diffs what it wrote against what it reads back and surfaces any dropped field as "your firmware does not support X yet."
5. **`cap_flags` gates UI.** No `raw_capture_available` → the "Request full resolution" button is absent, not disabled with an error.
6. **Records are never reinterpreted retroactively by version.** `rec_ver` bumps on any layout change; the app keeps a decoder per `(rec_type, rec_ver)` pair forever. Old data must decode with old rules.
7. **Firmware minimum for commissioning: 1.0.0.** A device below it must OTA first; the wizard offers it at S-22.

---

## D. THE ESTIMATION SPEC

### D.1 Chemistry data tables

```c
typedef enum { CHEM_FLOODED=0, CHEM_EFB=1, CHEM_AGM=2, CHEM_GEL=3, CHEM_LIFEPO4=4 } chem_t;

// Rested OCV (V) at 25 C for SoC = 100/75/50/25/0 %.
// Flooded row is the BCI table and is defensible verbatim.
// AGM/GEL are manufacturer-dependent (+/- 0.1 V between brands) -> [ROT]
static const float OCV_TABLE[4][5] = {
  /* FLOODED */ {12.65f, 12.45f, 12.24f, 12.06f, 11.89f},   // [FIRM]
  /* EFB     */ {12.68f, 12.48f, 12.27f, 12.09f, 11.92f},   // flooded + 0.03 [WEAK]
  /* AGM     */ {12.85f, 12.60f, 12.35f, 12.10f, 11.85f},   // [ROT]
  /* GEL     */ {12.85f, 12.60f, 12.35f, 12.10f, 11.80f},   // [ROT]
};
static const float MV_PER_PCT[4]        = { 7.6f, 7.6f, 10.5f, 10.8f };
static const float PEUKERT_N[4]         = { 1.25f, 1.20f, 1.10f, 1.18f };
static const float SELF_DISCH_PCT_D[4]  = { 0.17f, 0.15f, 0.07f, 0.07f };  // %/day @25C
static const float L_REF_YEARS[4]       = { 5.5f, 6.0f, 7.0f, 6.5f };      // [ROT +/-30%]
static const float N_REF_50[4]          = { 45.f, 150.f, 275.f, 325.f };   // [ROT]
static const float OVERV_ALERT_V[4]     = { 15.0f, 15.0f, 14.8f, 14.4f };
static const float AGM_SURF_SCALE[4]    = { 1.0f, 1.0f, 0.5f, 0.5f };      // AGM/gel settle faster

// LIFEPO4: OCV carries no usable SoC information between ~20% and ~90%.
// Coulomb-count only, with endpoint sync. Refuse to report SoC until an
// endpoint (full charge or a defined low cutoff) has been observed.

#define K_OCV_12V        0.0013f   // V/degC, POSITIVE (+0.217 mV/C/cell).
                                   // NOT the -3..-5 mV/C/cell CHARGE coefficient.
#define BETA_R           1500.0f   // K, resistance Arrhenius   [ROT, +/-10%]
#define GAMMA_REQ        1300.0f   // K, cranking demand vs T   [ROT, learn per vehicle]
#define TAU_TH_HOURS     3.0f      // PCB -> electrolyte thermal lag
#define REST_MIN_S       1800      // 30 min. A DELIBERATE departure from the
                                   // published 4 h minimum, defensible ONLY because
                                   // D.3 models the residual surface charge and
                                   // attaches a confidence. Document it in the UI.
#define REST_DVDT_MAX    0.002f    // V/min
#define REST_I_MAX       0.5f      // A
#define SURF_A           0.120f
#define SURF_TAU1_H      0.6f
#define SURF_B           0.060f
#define SURF_TAU2_H      5.0f
#define SURF_K           0.20f
#define SURF_Q_SCALE_AH  3.0f
#define K_PULSE          1.20f     // Peukert pulse factor, crank < 10 s
#define PEUKERT_CLAMP_HI 3.0f
#define CE_LOW           0.98f     // coulombic efficiency below 70% SoC
#define CE_HIGH          0.75f     // above 70% SoC (acceptance falls off)
#define Q_GAIN_FRAC      0.02f     // capacity learning rate per accepted anchor
#define LAMBDA_OFF       0.20f     // offset learning rate
#define I_OFF_MAX_A      0.5f      // beyond this it is a hardware fault, not an offset

#define CRANK_I_TH_A     80.0f
#define CRANK_DVDT_TH_V  (-0.150f) // per 125 us == one sample at 8 kSPS. If the
                                   // capture rate is retuned, THIS CONSTANT CHANGES.
#define PRETRIGGER_MS     500
#define PLATEAU_OFFSET_MS 300
#define PLATEAU_WIN_MS    100
#define K_CCA_1S         3400.0f   // mOhm*A. CALIBRATE. +/-30% as shipped.
#define SOH_REF_CRANKS      8
#define QUAL_SOC_MIN     75.0f
#define QUAL_T_MIN       -5.0f
#define QUAL_T_MAX       45.0f
#define QUAL_FIT_MAX     0.05f     // sigma_R / R
#define QUAL_R2_MIN      0.90f

#define SOH_GOOD_IN  78.f
#define SOH_GOOD_OUT 75.f
#define SOH_REPL_IN  68.f          // must equal the D.6 extrapolation target
#define SOH_REPL_OUT 71.f
#define SOH_URGENT   60.f

#define DT_HALF      12.0f         // degC [ROT, honest range 8-15]. Cloud-tunable.
#define Z_WOHLER      1.7f         // [ROT, 1.5-2.0]
#define K_SULF        0.001f       // [ROT]
```

**Cranking-standard normalisation.** A label may carry SAE/BCI, EN, DIN or IEC amps and they are not interchangeable. Normalise to SAE before any comparison:

```c
// [ROT] vendor conversion rules of thumb, not standards.
float to_sae(float rated, uint8_t std) {
  switch (std) {
    case CCA_SAE: return rated;
    case CCA_EN:  return rated * 1.00f;        // EN ~= SAE numerically, different test
    case CCA_DIN: return rated * 1.60f;        // 1.5-1.7 spread
    case CCA_IEC: return rated * 1.00f;
    default:      return rated;                // and set provenance = unknown_standard
  }
}
```
If `cca_standard == unknown`, **SoH must be displayed as a band, never a point estimate.**

### D.2 Rest detection and OCV anchoring (runs on device)

> **SUPERSEDED (banner dated 2026-10-01).** The firmware does not implement this section. OCV anchoring is `OcvWindows.h` (the CDR's three-window extrapolation over 5-25, 25-45 and 45-65 minutes since the load came off, guarded by `looksLikeRelaxation()`) driven from `main.cpp` `pollEstimators`, with the plan in the firmware repo's `docs/PLAN_ESTIMATORS_AND_POWER.md`. That replaces the 30-minute rest rule, `surface_sigma_v()`, the innovation gating and the `K_OCV_12V` anchor below. The 30-minute figure survives only as the parked-draw `MIN_QUIESCENT_S` (app, `src/domain/parasitic.ts`) / `Soc.h` `kMinParkRestSeconds` (a dead `kRestForOcvMs` in firmware `main.cpp` was deleted in 0.28.0); it is **NOT** the OCV rest requirement, and nothing may anchor SOC on a 30-minute rest. Read the code below as the reasoning that was replaced, not as the specification.

```c
bool rest_qualifies(void) {
  return  rest_s >= REST_MIN_S
       && fabsf(i_a) < REST_I_MAX
       && fabsf(dv_dt_v_per_min) < REST_DVDT_MAX
       && fabsf(dT_dt_c_per_h)   < 0.5f
       && !charger_present;
}

// Residual surface charge sigma, hours since the last significant current.
float surface_sigma_v(float h, float q_recent_ah, chem_t c) {
  float scale = AGM_SURF_SCALE[c];
  float a = SURF_A * scale * expf(-h / SURF_TAU1_H);
  float b = SURF_B * scale * expf(-h / (SURF_TAU2_H * scale));
  float q = 1.0f + SURF_K * (q_recent_ah / SURF_Q_SCALE_AH);
  return (a + b) * q;                       // volts, 1-sigma
}

void ocv_anchor(void) {
  if (!rest_qualifies()) return;
  float h        = rest_s / 3600.0f;
  float ocv_25   = v_batt - K_OCV_12V * (t_batt_c - 25.0f);   // POSITIVE coefficient
  float sigma    = sqrtf(sq(surface_sigma_v(h, q_recent_ah, chem)) + sq(0.005f));
  float soc_ocv  = soc_from_ocv(ocv_25, chem);                // piecewise-linear, OCV_TABLE
  float sigma_soc= 100.0f * sigma / (MV_PER_PCT[chem] / 1000.0f) / 100.0f;

  float innovation = soc_ocv - soc_cc;
  // Reject wild anchors rather than let one bad rest destroy the estimate.
  if (fabsf(innovation) > 4.0f * fmaxf(sigma_soc, 3.0f)) { emit_rest_anchor(false); return; }

  float w  = sq(sigma_cc) / (sq(sigma_cc) + sq(sigma_soc));   // Kalman gain
  soc_cc   = soc_cc + w * innovation;
  sigma_cc = sqrtf((1.0f - w) * sq(sigma_cc));

  // Capacity + offset learning, but ONLY from high-confidence anchors.
  if (sigma_soc < 3.0f && q_since_last_anchor_ah > 0.2f * c_usable_ah) {
    float implied = q_since_last_anchor_ah / ((soc_prev_anchor - soc_cc) / 100.0f);
    c_usable_ah  += Q_GAIN_FRAC * (implied - c_usable_ah);
    float drift_a = (innovation / 100.0f) * c_usable_ah / (dt_since_anchor_s / 3600.0f);
    if (fabsf(drift_a) < I_OFF_MAX_A) i_off_hat += LAMBDA_OFF * drift_a;
    else raise_device_event(EV_OFFSET_OUT_OF_RANGE);
  }
  soc_conf = REST_CONF_RESTED;
  emit_rest_anchor(true);
}
```

### D.3 Coulomb counting (runs on device, inside awake windows only)

```c
// Called once per ADC block while awake. dt_s is derived from the MEASURED CLKIN.
void cc_integrate(float i_a, float dt_s, float soc) {
  float i = i_a - (i_off_hat);                      // offset-corrected
  float ah;
  if (i < 0.0f) {                                   // discharge: Peukert-derate
    float rate_c = fabsf(i) / c_usable_ah;
    float n = PEUKERT_N[chem];
    float k = powf(fmaxf(rate_c, 0.01f), n - 1.0f);
    k = fminf(k, PEUKERT_CLAMP_HI);
    if (dt_s < 10.0f && fabsf(i) > 80.0f) k *= K_PULSE;   // crank pulse
    ah = i * dt_s / 3600.0f * k;
  } else {                                           // charge: acceptance efficiency
    float ce = (soc > 70.0f) ? CE_HIGH : CE_LOW;
    ah = i * dt_s / 3600.0f * ce;
  }
  q_since_anchor_ah += ah;
  soc_cc = clampf(soc_cc + 100.0f * ah / c_usable_ah, 0.0f, 100.0f);
  sigma_cc = sqrtf(sq(sigma_cc) + sq(0.02f * fabsf(ah) / c_usable_ah * 100.0f));
  soc_conf = REST_CONF_TRACKING;
}

// Called ONCE on each wake, for the sleep gap the device did not observe.
void cc_apply_sleep_gap(float sleep_h, float t_mean_c) {
  float sd = SELF_DISCH_PCT_D[chem] * powf(2.0f, (t_mean_c - 25.0f) / 10.0f);
  float loss_pct = sd * sleep_h / 24.0f;
  float drain_pct = 100.0f * (i_quiescent_a_last * sleep_h) / c_usable_ah;
  soc_cc  = clampf(soc_cc - loss_pct - drain_pct, 0.0f, 100.0f);
  // Unobserved time is the dominant uncertainty term. Be pessimistic.
  sigma_cc = sqrtf(sq(sigma_cc) + sq(0.5f * drain_pct) + sq(0.3f * loss_pct));
  if (sigma_cc > 12.0f) soc_conf = REST_CONF_UNKNOWN;   // stop reporting a number
}
```

**Reporting rule:** `soc_conf = RESTED` only within 6 h of an accepted anchor with `sigma_cc < 4`. `SETTLING` when `1800 s <= rest_s < 14400 s` — **report a range, not a number, and state the clock time at which the estimate becomes trustworthy.** `TRACKING` while driving or within 7 days of the last anchor. `UNKNOWN` otherwise, and the UI shows no percentage at all.

### D.4 Crank capture and internal resistance (runs on device)

> **SUPERSEDED (banner dated 2026-10-01).** The shipped crank path is `Sampler.cpp` / `CrankGate.h` / `CrankAnalysis.h`: a fixed OSR of 1024 (3906 SPS), a pre-trigger ring, a gate that refuses a record before it is numbered, and `r_int` as a two-point secant plus the plateau `r_plateau`. The 8 kSPS / 32 kSPS OSR switching, the ULP ARMED state and the regression below were not built as written, and the `K_CCA_1S = 3400` CCA conversion (here and in D.1/D.4) is replaced by `Estimate.h` `kCcaDerate = 0.42`, i.e. `R_new = (12.6 - 7.2) * 0.42 / CCA`. The wire constants in this section are not the shipped ones either (`src/device/contract.ts` is). The simultaneity argument that justifies the architecture is evidenced in `docs/REPRODUCE.md`.

```
ARMED state: analog rail on, ADS at 8 kSPS free-running into a 32 kB circular
DMA buffer (500 ms x 8000 x 2ch x 4B). ESP32 in LIGHT sleep (0.8 mA).
Entered by the ULP on a rail step of 100-300 mV (door/ACC), holds 60 s.
Cost: 6 arms/day x 60 s @ 5.3 mA(12V) = 0.022 mA. Buy it.
```

```c
// Trigger, evaluated per sample at 8 kSPS (125 us).
bool crank_trigger(float i_a, float dv_per_sample) {
  return (i_a < -CRANK_I_TH_A) || (dv_per_sample < CRANK_DVDT_TH_V);
}

crank_result_t analyse_crank(const s16 *v, const s16 *i, int n, int t0_idx) {
  crank_result_t r = {0};
  r.v_pre    = median_v(v, t0_idx - 400, t0_idx - 40);      // 50..5 ms pre-trigger
  r.v_min    = min_v(v, t0_idx, t0_idx + 8 * 800);          // first 800 ms
  r.i_peak   = min_i(i, t0_idx, t0_idx + 8 * 200);
  r.duration = crank_end_ms(v, i, t0_idx);

  int p0 = t0_idx + ms_to_samples(PLATEAU_OFFSET_MS);
  int p1 = p0     + ms_to_samples(PLATEAU_WIN_MS);
  r.v_plateau = mean_v(v, p0, p1);
  r.i_plateau = mean_i(i, p0, p1);

  // The measurement: ordinary least squares of V against I over the plateau
  // window, using SIMULTANEOUS pairs. Slope = -R.
  fit_t f = ols(i + p0, v + p0, p1 - p0);
  r.r_ohm    = -f.slope;
  r.sigma_r  =  f.stderr_slope;
  r.r2       =  f.r2;
  r.n_points =  p1 - p0;

  // Normalise to 25 C. This is what makes November stop looking like death.
  r.r_25c = r.r_ohm * expf(-BETA_R * (1.0f/(t_batt_k) - 1.0f/298.15f));

  r.qualifying =
       (soc_at_crank >= QUAL_SOC_MIN)
    && (t_batt_c >= QUAL_T_MIN && t_batt_c <= QUAL_T_MAX)
    && (r.sigma_r / r.r_ohm <= QUAL_FIT_MAX)
    && (r.r2 >= QUAL_R2_MIN)
    && !charger_present
    && !i_clipped
    && engine_started;
  r.v_min_trustworthy = (capture_lag_ms <= 80);   // i.e. armed captures only
  return r;
}
```

**SoH (runs in the app / cloud, from `r_int_25c_nohm`):**

```
R_ref     = median( r_25c of the first SOH_REF_CRANKS qualifying cranks )
SoH_R     = clamp( 100 * R_ref / r_25c_current , 0, 120 )
CCA_est   = K_CCA_1S / (r_25c_current in mOhm)                 // mOhm*A / mOhm = A
SoH_CCA   = 100 * CCA_est / to_sae(rated_cca, cca_standard)

SoH       = SoH_CCA  when rated_cca provenance is 'ocr'|'user'|'catalog'
          = SoH_R    otherwise (self-referential, no rating needed)
```
Report **both** on the report screen: `410 of 650 CCA (SAE)` and `63 %`. When `rated_cca.source ∈ {group_default, upc_desc}` or `cca_standard == unknown`, **render a band (`Good — 70–85 %`) and prompt the user to confirm the label rating.** A 24-bit simultaneous front end deserves better than a guessed denominator, and the 820-vs-850 CCA error found in retail metadata is a silent 4 % permanent skew.

**Starter-drag separation (the ninth feature, and free):** if `r_25c` is flat within its confidence interval across the last N cranks but `i_plateau` has risen more than 15 %, the verdict is **Starting: Service**, not **Battery: Replace**.

### D.5 Aging model (runs in the cloud, daily, from `DAILY` records)

```python
# Recomputable at any DT_HALF from the shipped temperature histogram.
def daily_damage(day, chem, dt_half=12.0):
    L_ref_days = 365.25 * L_REF_YEARS[chem]
    # Arrhenius-weighted, NOT weighted-mean-temperature. 2^((T-25)/dT) is convex,
    # so a day swinging 20-48 C ages faster than a flat day at the same mean.
    arrh = sum(n * 2 ** ((bin_center_c - 25.0) / dt_half)
               for bin_center_c, n in day.temp_hist) / day.n_samples
    d_cal = arrh / L_ref_days
    d_cyc = sum((dod / 50.0) ** Z_WOHLER for dod in day.discharge_excursions) / N_REF_50[chem]
    d_soc = K_SULF * max(0.0, 80.0 - day.soc_mean) / 80.0
    return d_cal, d_cyc, d_soc

D_total = clamp(sum(d_cal) + sum(d_cyc) + sum(d_soc), 0, 1)
health_from_age = 100.0 * (1.0 - D_total)
```

Worked check (flooded, ΔT_half = 12): Phoenix at 38 °C mean → `(1/2008) × 2^(13/12) = 0.001052/day` → **951 days ≈ 2.6 yr**. Seattle at 20 °C → `0.000373/day` → **2681 days ≈ 7.3 yr**. Both land inside the published climate bands, which is the check that the model sits in the right place.

**ΔT_half is 12 °C by default and is a `settings` row, not a constant.** Honest range 8–15, and the spread is ±50 % on the headline number. It is a *fitted midpoint*, not the BCI 12 °C figure — the BCI number measures "extra heat that costs one year of life", which is a different quantity.

### D.6 Months remaining

```python
months_age  = inf if dD_dt <= 1e-9 else max(0.0, (1.0 - D_total) / dD_dt / 30.44)
slope       = theil_sen(soh_history_12mo)                 # %/month, expect negative
months_meas = inf if slope > -0.05 else max(0.0, (soh_current - 68.0) / (-slope))
months_remaining = min(months_age, months_meas)
```
Both branches clamp at 0 — a battery already below 68 % must not produce a negative "months remaining", and a device that has been powered off must not divide by zero.

**Confidence gate (do not display early):**

| Data available | Display |
|---|---|
| < 90 days **or** < 10 qualifying cranks | climate/chemistry prior only: "batteries like yours typically last N years in your area" |
| 90 days – 6 months | age model, band ±40 % |
| ≥ 6 months **and** ≥ 25 qualifying cranks **and** \|slope\| > 0.05 %/mo | measured trend, band ±25 % |
| SoH < 68 % | stop predicting; "replace now" |

**Always present as a range and a season**: *"Likely needs replacing between March and July next year."* Never "4.7 months remaining." Neither predictor alone is sufficient — `R_int` degradation is slow-then-sudden, so pure trend extrapolation is optimistic right up until it isn't, and the age model is what keeps the number honest during the flat part.

### D.7 Alert rules (evaluated identically on phone and server)

Every rule is `(fire, clear, N-of-M, dwell)`. Every threshold ships as a row in `alert_rules`, not a constant.

| key | Fire | Clear | Confirm | Sev | Snooze |
|---|---|---|---|---|---|
| `soh_low` | SoH ≤ 70 | ≥ 75 | 3 of 5, span ≥ 7 d | warn | 30 d |
| `soh_critical` | SoH ≤ 55 | ≥ 60 | 3 of 5, ≥ 7 d | crit | 7 d, re-notify ×3 |
| `soc_low` | rested SoC ≤ 40 | ≥ 55 | dwell 2 h | warn | 24 h |
| `soc_critical` | SoC ≤ 25 **or** V_rest < 12.00 (flooded/EFB) / 12.30 (AGM/gel) | ≥ 40 | dwell 1 h | crit | 6 h |
| `crank_weak` | V_min < 9.6 V temp-compensated | 3 cranks ≥ fire+0.4 | 2 of 3 | warn | 7 d |
| `crank_critical` | V_min < 8.5 V | as above | 2 of 3 | crit | 24 h |
| `parasitic_drain` | key-off I > 50 mA sustained 30 min, **measured ≥ 45 min after drive_end** | < 35 mA | 2 nights | warn | 14 d |
| `charging_fault` | engine-running V < 13.2 or > `OVERV_ALERT_V[chem]` for ≥ 60 s | 2 clean drives | 2 of 3 drives | warn | 7 d |
| `alternator_ripple` | 1× ratio > learned baseline + 12 dB | back within 6 dB | 2 of 3 bursts | warn | 14 d |
| `device_silent` | no record ≥ 7 d (fleet 3 d) | any record | — | info | 7 d |
| `battery_age` | age ≥ `warranty_months` else ≥ 48 mo | ack only | — | info | 90 d |
| `temp_extreme` | > 60 °C or < −25 °C | band + 5 °C | dwell 10 min | info | 24 h |

**Suppressions that matter more than the thresholds:**
- Nothing fires before `batteries.baseline_ready_at` (7 days of data). A new install must not open with a scare.
- `soh_*` and `crank_*` are suppressed while `soc_critical` is open. A flat battery cranks badly; telling someone to replace a battery that needs a charge is the fastest way to lose them.
- `crank_weak` skipped when `v_min_trustworthy = 0`.
- `charging_fault` is **gated behind `vehicles.smart_charging`** or requires the low reading to persist across a whole drive *with SoC also falling* — variable-voltage alternator management deliberately drops below 13.2 V and would false-positive across a large share of the modern fleet.
- `parasitic_drain` thresholds are clamped to the measured noise floor of the current OSR mode. A 5 mA threshold against a 10 mA floor is a random number generator wearing an alert's clothing.
- **A battery replacement closes every open alert** on the old `battery_id` as `resolved_by='battery_replaced'` and resets the baseline clock.
- `9.6 V` is a shop heuristic at ~21 °C, not a standard. The standards reference is SAE J537: ≥7.2 V after 30 s at −18 °C. The temperature compensation curve is `[UNVERIFIED]` — learn it per vehicle from `GAMMA_REQ` before shipping it as a default.

---

## E. DATA MODEL

One schema, two dialects. Identical table and column names in SQLite and Postgres; only six type mappings differ and the sync mapper is the only code that knows: `uuid↔TEXT`, `jsonb↔TEXT`, `boolean↔INTEGER 0/1`, `bytea↔BLOB`, `bigint↔INTEGER`, `timestamptz↔absent`.

**Design rules (normative):**
1. All time is `*_ms BIGINT` Unix epoch UTC. Postgres gets generated `timestamptz` for humans.
2. IDs are **UUIDv7**, generated by whoever creates the row. Sync is a merge, never an assignment.
3. **Every syncable row carries `org_id`**, denormalized on purpose — an RLS policy that joins three tables is one nobody can reason about.
4. Telemetry is append-only → `ON CONFLICT DO NOTHING`, no conflict resolution ever. Config rows are LWW on `updated_at_ms`.
5. Enums are `TEXT + CHECK`, never PG enum types.
6. **Pin associations at write time.** Every telemetry row carries `vehicle_id`, `device_id` *and* `battery_id`, resolved at ingest, never re-derived. This is what makes a battery replacement clean instead of retroactively corrupting five years of history.
7. **`t_mono_ms` is immutable and part of the record; `ts_ms` is derived and recomputable.** This is the resolution of the reports' central contradiction — the anchor-based re-mapping is legal precisely because `ts_ms` is in no key.

```sql
-- ============ TENANCY ============
orgs(id PK, name, kind CHECK IN ('personal','fleet'),
     created_at_ms, updated_at_ms, deleted_at_ms, server_seq)

memberships(id PK, org_id FK, user_id,
     role CHECK IN ('owner','manager','driver','viewer'),
     role_rank INTEGER CHECK IN (10,20,30,40),   -- viewer/driver/manager/owner
     created_at_ms, updated_at_ms, deleted_at_ms, server_seq,
     UNIQUE(org_id, user_id))
-- Never compare role NAMES: lexicographically 'driver'<'manager'<'owner'<'viewer',
-- so >= 'manager' grants every viewer and denies every driver. Compare role_rank.

-- ============ PHYSICAL ============
vehicles(id PK, org_id, label, make, model, year, vin, plate, photo_uri,
     timezone, smart_charging INT DEFAULT 0,
     ripple_pulse_number INT, ripple_1x_baseline_db REAL,
     created_at_ms, updated_at_ms, deleted_at_ms, server_seq)

devices(id PK, org_id, serial UNIQUE, ble_address, ipv4, hw_rev, fw_version,
     proto_ver INT, csa_gain_code INT,
     shunt_nohm INT NOT NULL, divider_ratio_ppm INT NOT NULL,
     v_offset_uv INT DEFAULT 0, i_offset_ua INT DEFAULT 0,
     f_clkin_hz INT, calibrated_at_ms, offset_trimmed_at_ms,
     last_seen_ms, last_boot_id INT, last_rec_id BIGINT,
     created_at_ms, updated_at_ms, deleted_at_ms, server_seq)

device_assignments(id PK, org_id, device_id FK, vehicle_id FK,
     started_at_ms, ended_at_ms, created_at_ms, updated_at_ms,
     deleted_at_ms, server_seq)
CREATE UNIQUE INDEX device_assign_current ON device_assignments(device_id)
  WHERE ended_at_ms IS NULL;

-- ============ THE BATTERY RECORD ============
-- A replacement INSERTS a new row and sets removed_at_ms on the old one.
-- Nothing is ever mutated in place, so SoH history cannot be corrupted by a swap.
batteries(id PK, org_id, vehicle_id FK,
     installed_at_ms NOT NULL, manufactured_at_ms, date_code_scheme,
     removed_at_ms, removal_reason CHECK IN
       ('failed','preventive','warranty','vehicle_sold','unknown'),
     chemistry CHECK IN ('flooded','efb','agm','gel','lifepo4','unknown'),
     rated_cca INT, cca_standard CHECK IN ('sae','en','din','iec','unknown'),
     rated_ah INT, rated_rc_min INT, group_size TEXT,
     brand, part_number, warranty_months INT, purchase_price_cents INT,
     -- PROVENANCE: one row per commissioned number. This decides whether SoH
     -- renders as a point estimate or a band.
     prov_cca      CHECK IN ('catalog','ocr','user','group_default','upc_api','upc_desc'),
     prov_group    CHECK IN (...), prov_chemistry CHECK IN (...),
     prov_ah       CHECK IN (...), prov_installed CHECK IN (...),
     confirmed_by_user INT DEFAULT 0,
     label_raw TEXT, label_symbology TEXT, label_photo_uri TEXT, label_parsed TEXT,
     baseline_ready_at_ms, baseline_r_nohm INT, soh_pct INT, soh_updated_at_ms,
     notes, created_at_ms, updated_at_ms, deleted_at_ms, server_seq)
CREATE UNIQUE INDEX batteries_current ON batteries(vehicle_id)
  WHERE removed_at_ms IS NULL AND deleted_at_ms IS NULL;

-- ============ TELEMETRY (immutable, append-only, NOT partitioned) ============
telemetry_samples(id PK, org_id, vehicle_id, device_id, battery_id,
     boot_id INT NOT NULL, rec_id BIGINT NOT NULL,
     t_mono_ms BIGINT NOT NULL,      -- IMMUTABLE, device monotonic
     ts_ms BIGINT,                   -- DERIVED from anchors, recomputable, in NO key
     ts_confidence INT DEFAULT 0,    -- 0 estimate, 1 anchored, 2 interpolated
     unc_s INT,                      -- 0xFFFF sentinel -> render "time unknown"
     sample_kind CHECK IN ('ocv_rest','periodic','parasitic','drive','crank_context'),
     v_mv INT NOT NULL, i_ma INT, temp_c10 INT, t_batt_c10 INT,
     rest_seconds INT, soc_pct INT, soc_conf INT, dq_mc INT,
     flags INT DEFAULT 0, created_at_ms, server_seq,
     UNIQUE(device_id, boot_id, rec_id))     -- THE idempotency key
CREATE INDEX tel_batt_ts ON telemetry_samples(battery_id, t_mono_ms DESC);
CREATE INDEX tel_rested  ON telemetry_samples(battery_id, t_mono_ms DESC)
  WHERE sample_kind = 'ocv_rest';
```
**Do not partition `telemetry_samples` by `ts_ms`.** Postgres requires every unique key on a partitioned table to include the partition key; both `PRIMARY KEY(id)` and `UNIQUE(device_id, boot_id, rec_id)` omit it, so the DDL fails outright — and widening the key to include `ts_ms` destroys the idempotency guarantee the moment an anchor re-maps a timestamp. BRIN is also useless here because sync inserts arrive batched per device after arbitrary offline gaps, so physical order does not correlate with time. At ~1.4 MB per vehicle per year (≈14 MB/yr for ten vehicles, ≈0.7 GB/yr for five hundred) this is not a big-data problem and must not be architected like one.

```sql
crank_events(id PK, org_id, vehicle_id, device_id, battery_id,
     boot_id INT, rec_id BIGINT, t_mono_ms, ts_ms, crank_index INT,
     v_pre_mv, v_min_mv, v_plateau_mv, i_peak_ma, i_plateau_ma, duration_ms,
     r_int_nohm, r_int_25c_nohm, sigma_r_nohm, r2_x1000, n_fit_points,
     temp_c10, soc_at_crank_pct, cca_estimate, sample_rate_sps,
     capture_lag_ms INT NOT NULL,
     v_min_trustworthy INT NOT NULL DEFAULT 0,     -- 0, never 1
     qualifying INT NOT NULL DEFAULT 0, gate_reason TEXT,
     i_clipped INT DEFAULT 0, engine_started INT DEFAULT 1,
     envelope_available INT, raw_available INT,
     created_at_ms, server_seq, UNIQUE(device_id, boot_id, rec_id))

crank_envelopes(crank_event_id PK FK, org_id, bins INT, bin_ms INT,
     t0_offset_ms INT, encoding TEXT DEFAULT 'minmax_i16_v1',
     v_min_blob BLOB, v_max_blob BLOB, i_min_blob BLOB, i_max_blob BLOB,
     created_at_ms, server_seq)

crank_raw(crank_event_id PK FK, org_id, sample_rate_sps INT, t0_offset_ms INT,
     window_ms INT, n_samples INT, encoding TEXT DEFAULT 'delta_zigzag_lz_v1',
     v_blob BLOB, i_blob BLOB, created_at_ms, server_seq)
-- Retention: last 100 envelopes per battery + one per calendar week forever.
--            Raw: last 5 on device, last 20 per battery in cloud.

drive_sessions(... started_at_ms, ended_at_ms, v_charge_avg/min/max_mv,
     ah_in_mc, ah_out_mc, temp_avg_c10, charging_ok,
     UNIQUE(device_id, boot_id, rec_id))

rest_anchors(id PK, org_id, battery_id, device_id, boot_id, rec_id,
     t_mono_ms, ts_ms, rest_hours REAL, ocv_raw_mv, ocv_25c_mv, sigma_ocv_mv,
     temp_c10, q_pre_2h_mah, soc_ocv_pct, soc_cc_pct, innovation_pct,
     accepted INT, UNIQUE(device_id, boot_id, rec_id))

drain_profiles(id PK, org_id, vehicle_id, battery_id, device_id,
     boot_id, rec_id, t_mono_ms, ts_ms, drive_end_t_mono_ms,
     steps_json TEXT,       -- [{t_s, i_ua}] the module-sleep staircase
     settle_s INT, floor_ua INT, offset_trim_age_s INT,
     UNIQUE(device_id, boot_id, rec_id))

ripple_bursts(id PK, org_id, vehicle_id, boot_id, rec_id, t_mono_ms, ts_ms,
     f6_hz REAL, ratio_1x_db REAL, ratio_2x_db REAL, pulse_number INT,
     rpm_est INT, UNIQUE(device_id, boot_id, rec_id))

time_anchors(id PK, org_id, device_id, boot_id, rec_id,
     t_s_at_anchor, t_ms_at_anchor, unix_ms BIGINT, unc_ms INT,
     source TEXT, tz_offset_min INT, supersedes INT,
     UNIQUE(device_id, boot_id, rec_id))

device_events(id PK, org_id, device_id, boot_id, rec_id, t_mono_ms, ts_ms,
     kind CHECK IN ('boot','wake','fw_update','cal_change','offset_trim',
       'low_batt_mode','wifi_sync_ok','wifi_sync_fail','ble_sync_ok',
       'error','reset_reason','charger_detected','battery_change_suspected'),
     detail TEXT, sleep_s_total BIGINT,
     UNIQUE(device_id, boot_id, rec_id))

-- ============ ROLLUPS (identical shape at both grains) ============
telemetry_hourly / telemetry_daily
  (id PK, org_id, vehicle_id, battery_id, bucket_ms,
   v_min_mv, v_max_mv, v_avg_mv, v_p10_mv,
   i_min_ma, i_max_ma, i_avg_ma, ah_in_mc, ah_out_mc,
   temp_min_c10, temp_max_c10, temp_avg_c10,
   arrh_ref12_x1000 INT, temp_hist TEXT,     -- 16 bins; enables DT_HALF retuning
   soc_min_pct, soc_max_pct, soc_end_pct, parasitic_ua,
   n_samples, n_cranks, rest_seconds, drive_seconds,
   source CHECK IN ('sampled','coulomb_ic'),
   created_at_ms, server_seq, UNIQUE(battery_id, bucket_ms))

-- ============ AGING (cloud only) ============
aging_state(battery_id PK, d_cal REAL, d_cyc REAL, d_soc REAL,
     dt_half_used REAL, l_ref_years REAL, computed_through_day_ms BIGINT,
     months_age REAL, months_meas REAL, soh_slope_pct_mo REAL,
     confidence_tier TEXT, updated_at_ms, server_seq)

-- ============ ALERTS ============
alert_rules(id PK, org_id, vehicle_id NULL, rule_key, enabled,
     fire_value REAL, clear_value REAL, confirm_n, confirm_of_m,
     dwell_seconds, severity, snooze_default_seconds, params,
     created_at_ms, updated_at_ms, server_seq)
-- vehicle_id is nullable and NULLs are DISTINCT in unique indexes in both
-- engines, so a plain UNIQUE(org_id, vehicle_id, rule_key) permits unlimited
-- duplicate org-wide defaults. Two partial indexes state the real invariant:
CREATE UNIQUE INDEX alert_rules_veh ON alert_rules(org_id, vehicle_id, rule_key)
  WHERE vehicle_id IS NOT NULL;
CREATE UNIQUE INDEX alert_rules_org ON alert_rules(org_id, rule_key)
  WHERE vehicle_id IS NULL;

alerts(id PK, org_id, vehicle_id, battery_id, rule_key,
     dedup_key, occurrence INT DEFAULT 1, severity, state,
     opened_at_ms, acked_at_ms, acked_by, snoozed_until_ms,
     resolved_at_ms, resolved_by, notify_count, last_notified_ms,
     observed_value REAL, detail, raised_by CHECK IN ('phone','server'),
     created_at_ms, updated_at_ms, server_seq)
-- NOT a global UNIQUE(dedup_key) with a week bucket: an acked alert that
-- clears and legitimately re-fires in the same week would be blocked forever.
-- State the actual invariant -- one LIVE occurrence per rule per battery:
CREATE UNIQUE INDEX alerts_one_live ON alerts(rule_key, battery_id)
  WHERE state IN ('open','snoozed','acked');

alert_deliveries(id PK, org_id, alert_id FK, channel, target_user_id,
     notify_round INT NOT NULL DEFAULT 1,
     sent_at_ms, status, error, created_at_ms, server_seq,
     UNIQUE(alert_id, channel, target_user_id, notify_round))
-- 4 columns, not 3: criticals re-notify up to 3 times and a 3-column key
-- would silently block rounds 2 and 3.

notification_targets(...)   -- same nullable-vehicle_id fix as alert_rules
vehicle_shares(vehicle_id, invited_email, role, token, expires_at_ms,
     revoked_at_ms, accepted_by)   -- SECURITY DEFINER resolver RE-APPLIES
                                   -- expiry and revocation server-side

-- ============ CATALOG (cloud, shared) ============
battery_catalog(id PK, brand, part_number, superseded_by, upc, ean,
     group_size, rated_cca INT, cca_standard, rated_ah, rated_rc_min,
     chemistry, source CHECK IN ('manufacturer_spec','user_confirmed'),
     confirm_count INT, updated_at_ms)
-- Seeded ONLY from manufacturer spec sheets. Growth accepts only rows with
-- prov IN ('ocr','user','catalog') AND confirmed_by_user = 1. Never
-- 'group_default' or 'upc_desc' -- feeding guesses back is how a seed
-- database quietly poisons itself.

bci_groups(group_size PK, l_mm, w_mm, h_mm, terminal, plus_side,
     cca_lo, cca_hi, ah_lo, ah_hi, rc_lo, rc_hi, en_equiv, common_on)
-- Shipped in the app bundle, offline. Aliases: H4=140R, H5=47, H6=48,
-- H7=94R, H8=49, T5=96R. Group 41 has no clean EN equivalent -- leave blank.

-- ============ LOCAL ONLY, NEVER SYNCED ============
sync_state(scope PK, pull_cursor, pull_safe_horizon, push_watermark,
     last_ok_ms, last_error, schema_version)
unknown_records(id PK, device_id, boot_id, rec_id, rec_type, rec_ver, blob)
```

**RLS, one shape everywhere:**
```sql
CREATE POLICY org_read  ON <t> FOR SELECT USING (org_id IN (SELECT org_id FROM private.my_orgs()));
CREATE POLICY org_write ON <t> FOR ALL
  USING (private.my_role_rank(org_id) >= 30) WITH CHECK (private.my_role_rank(org_id) >= 30);
```
`my_orgs()` is `SECURITY DEFINER STABLE`. Note that `STABLE` is not memoized in general — a subquery is hoisted into an InitPlan only when it does not reference the outer row, which is a planner decision, not a promise. Index `memberships(user_id, org_id)` and check the plan.

**Retention:** device flash — 500 days of samples at 40 B/record (~1.9 kB/day) in a 1 MB LittleFS partition, last 500 cranks, last 100 envelopes, last 5 raw. Phone — 90 d raw, 400 d hourly, daily forever, cranks forever. Cloud — same, plus raw on demand.

**Partition table (4 MB flash):** `nvs` 0x9000/24 kB · `otadata` 0xF000/8 kB · `phy_init` 0x11000/4 kB · `nvs_keys` 0x12000/4 kB · *(52 kB alignment gap — deliberate, app partitions start on 64 kB boundaries; annotate it or spend it)* · `ota_0` 0x20000/1536 kB · `ota_1` 0x1A0000/1536 kB · `storage` 0x320000/**896 kB**. This only fits because of NimBLE; a Bluedroid build can exceed 1.5 MB and will not fit two OTA slots.

---

## F. APP SCREEN LIST (ordered by build priority)

**P0 — demo-critical**

| # | Screen | Purpose |
|---|---|---|
| 1 | `S-55` Developer & Demo Mode | The synthetic fleet and record replayer; built first because it unblocks every screen below without hardware. |
| 2 | `S-10` Garage (fleet dashboard) | Answer "does anything need me today?" in two seconds, sorted worst-first, never alphabetical. |
| 3 | `S-30` Vehicle detail | The four separate verdicts — Battery, Starting, Charging, At Rest — plus Charge and Condition in deliberately different shapes. |
| 4 | `S-31` Crank events list | The log of the only event that matters, with a 40 px voltage-dip sparkline per row. |
| 5 | `S-32` Crank waveform | V and I overlaid, annotated, with `How we got this number` opening the dV/dI regression, R² and confidence band. |
| 6 | `S-39` Diagnostics / live raw | Measured CLKIN, actual ODR, live OSR register write, noise floor vs TI Table 7-2, offset drift, BLE MTU and measured throughput. |
| 7 | `S-20` → `S-21` Discover / Pair | Find and claim the device; `Blink the LED` solves "which one is which". |
| 8 | `S-26`–`S-28` Vehicle / Battery / Install date | Commissioning: group-size picker is the *primary* path, scanner is the accelerator. |
| 9 | `S-29` Calibration | The only mandatory step: shunt/gain constants, voltage trim, **zero-offset trim**, sensor location. |
| 10 | `S-29b` Baseline | "Start your engine — we'll capture your first crank." The best first-run moment the product has. |
| 11 | `S-03` Permissions primer | Sequential, in-context, with the "we never collect your location" claim backed by the manifest. |

**P1 — product**

| # | Screen | Purpose |
|---|---|---|
| 12 | `S-36` Health report (shareable) | The trust artifact — measured vs rated CCA with its standard, the decision word, the methodology footnote. Highest-leverage single screen. |
| 13 | `S-34` Rest & drain detail | The module-sleep staircase on a log axis, with the offset-trim state stated inline. |
| 14 | `S-35` Trends | Metric × range, with `Temperature-normalised` ON by default and event markers including offset re-trims. |
| 15 | `S-40`/`S-41` Alerts inbox + detail | Cause → evidence → action, with the delivery-reality banner. |
| 16 | `S-33` Charging system detail | Regulation envelope learned per vehicle, ripple FFT with the alternator harmonic marked. |
| 17 | `S-23`–`S-25` WiFi provisioning | Device-relayed SSID list, parking-spot signal check *before* the password, seven named failure states. |
| 18 | `S-60`–`S-63` Replace battery | Retire with a life-summary card, re-commission, mandatory recalibrate, new baseline. |
| 19 | `S-37` Battery record & past batteries | The battery as a first-class object with a lifespan. |
| 20 | `S-51` Alert rules & thresholds | Per-category × per-vehicle, quiet hours, sliders clamped to the measured noise floor. |
| 21 | `S-38` Device settings | Firmware, sample policy, deep-sleep policy, and **our own measured quiescent draw in mA**. |
| 22 | `S-32a` Request full-resolution | The Tier C state machine, honestly: Queued → Waiting for WiFi → Uploading → Ready. |
| 23 | `S-22` Firmware check | OTA gate before commissioning so calibration constants are interpreted correctly. |
| 24 | `S-01`/`S-02` Welcome / Auth | Value carousel and the `Use this phone only` path with its stated consequence. |
| 25 | `S-56` Help & glossary | The 2×2 Charge/Condition matrix; the single best teaching device in the product. |
| 26 | `S-50`/`S-52`/`S-54` Settings root / Units / Export | Units honoured everywhere; CSV streamed with `getEachAsync`, never concatenated. |

**P2 — scale**

| # | Screen | Purpose |
|---|---|---|
| 27 | `S-53` Account & sharing | Tokenised, expiring, revocable per-vehicle shares. |
| 28 | Sites / grouping / roles | Fleet structure; only after the single-vehicle story is airtight. |
| 29 | Fleet-wide reporting | One materialized view sorted by "most likely to strand someone". |

---

## G. DEPENDENCY LIST

```bash
npx create-expo-app@latest batterybuddy --template default   # expo 57.0.15, RN 0.86.2, react 19.2.3
cd batterybuddy

# SDK-managed. ALWAYS `npx expo install`, NEVER `npm install` -- npm-latest is
# ahead of the SDK pin for gesture-handler (3.2.1 vs ~2.32.0, a MAJOR),
# reanimated (4.5.3 vs 4.5.1) and svg (15.15.5 vs 15.15.4).
npx expo install \
  expo-dev-client expo-router expo-sqlite expo-camera \
  expo-notifications expo-task-manager expo-background-task \
  expo-file-system expo-sharing expo-network expo-device \
  expo-constants expo-linking expo-splash-screen expo-status-bar \
  react-native-svg react-native-safe-area-context react-native-screens

# NOT SDK-managed -- pin by hand
npm install react-native-ble-plx@3.5.1
npm install @orbital-systems/react-native-esp-idf-provisioning@0.5.6   # EXACT, pre-1.0
npm install @react-native-ml-kit/text-recognition@2.0.0
npm install react-native-gifted-charts@^1.4.78
npm install zustand@^5.0.15 @tanstack/react-query@^5.101.4
```

**Deliberately NOT installed:** `expo-barcode-scanner` (removed in SDK 52) · `expo-background-fetch` (deprecated, superseded by `expo-background-task`) · `@config-plugins/react-native-ble-plx@7.0.0` (peer `expo: ^49`; the library bundles its own plugin) · `@react-native-async-storage/async-storage` and `react-native-mmkv` (use `expo-sqlite/kv-store` — a drop-in AsyncStorage replacement already in a package you have) · `@shopify/react-native-skia` + `victory-native` (three extra native packages for "voltage over time") · `react-native-zeroconf` (mDNS deferred; the device reports its IP over `NET_INFO`) · `@react-native-community/netinfo` (use `expo-network`).

**`app.json` plugins:**
```json
["expo-router"],
["react-native-ble-plx", { "isBackgroundEnabled": true, "modes": ["central"],
    "neverForLocation": true,
    "bluetoothAlwaysPermission": "BatteryBuddy uses Bluetooth to talk to your battery monitor." }],
["@orbital-systems/react-native-esp-idf-provisioning", { "transport": "ble" }],
["expo-camera", { "cameraPermission": "BatteryBuddy scans your battery's label to read its specs.",
    "microphonePermission": false, "recordAudioAndroid": false }],
["expo-file-system", { "enableFileSharing": true, "supportsOpeningDocumentsInPlace": true }],
["expo-notifications"]
```

### Setup steps that are easy to get wrong

1. **`BleManager` is a JS singleton.** `BleManager.sharedInstance` — the constructor returns the existing instance and **silently discards your options**. Construct it once, at module scope, in one file, and export it. Grep for any second `new BleManager(`.
2. **Both crash-mitigation arguments must be non-null.** `new BleManager({ restoreStateIdentifier: 'batterybuddy-ble', restoreStateFunction })` *and* `startDeviceScan([BB_SERVICE_UUID], { allowDuplicates: false }, cb)` — `BleManager.js:378` forwards `options` straight to native, so `null` there is the second `NSNull` the community patch guards. This is mitigation, **not a proven fix** (the patch also moves off `self.methodQueue`), which is why a **Release build in week 1** is non-negotiable.
3. **Wrap ble-plx in a `BleTransport` interface on day one.** `scan/connect/readInfo/subscribeStatus/writeCommand/bulkPull/writeConfig`. If Release crashes, `react-native-ble-manager@12.5.1` (a real TurboModule, actively released, 9 open issues) drops in behind it in a day. Note its plugin does **not** write `UIBackgroundModes` — you add `bluetooth-central` yourself.
4. **Two BLE stacks in one app.** The provisioning library brings Espressif's own. **Never scan from both simultaneously** — Android's 5-scans-per-30-s limit returns a silent `SCAN_FAILED_SCANNING_TOO_FREQUENTLY`. `manager.destroy()` before the provisioning flow (it clears `sharedInstance`), then re-create **with the same options object** after.
5. **`transport: "ble"` means the provisioning plugin writes no `NSLocalNetworkUsageDescription` and no location key.** If you later add SoftAP, revisit `Info.plist`.
6. **`device.connect(pop, softApPassword, username)` — all three are required positional `string | null`.** `scanWifiList()` returns an array.
7. **Agree with firmware NOW**: PoP string, security level (0/1/2), BLE service UUID, device-name prefix. This is the most common integration stall.
8. **After `npx expo prebuild -p ios`, read the generated `Info.plist`** and confirm `NSBluetoothAlwaysUsageDescription`, `UIBackgroundModes: [bluetooth-central, processing]`, `BGTaskSchedulerPermittedIdentifiers: [com.expo.modules.backgroundtask.processing]`, and that **`NSMicrophoneUsageDescription` is absent** (`recordAudioAndroid: false` is Android-only; the iOS mic string is dropped only by `microphonePermission: false`).
9. **`expo-file-system` has a new object API.** The old string-URI methods live at `expo-file-system/legacy` and **throw at runtime** if imported from the main entry. Use `new File(Paths.document, name)` and write to `Paths.document`, not `Paths.cache`.
10. **`PRAGMA journal_mode = WAL` at DB creation.** Index `(battery_id, t_mono_ms)`. Batch inserts in `withTransactionAsync` with a prepared statement. **Decide seconds vs milliseconds for every time column and write it down** — a downsample bucket of `ts/300` is 5 minutes only if `ts` is in seconds; with `Date.now()` it buckets at 300 ms and returns your raw series.
11. **Throttle at the BLE boundary.** Buffer notifications in the module singleton, write SQLite in batches, update the Zustand store at ~4 Hz. Pushing every packet through Context re-renders every consumer at the notify rate.
12. **Barcode scanning: smoke-test on a real Release device build every time you bump `expo`, `expo-camera` or `expo-modules-autolinking`.** The precompiled-module / ZXingObjC modulemap failure compiles clean, passes CI, and ships broken with no error — it was fixed in 55.0.18 and is reported recurring on 57. SDK 57 workaround: `usePrecompiledModules: false` plus explicit `ZXingObjC` (`modular_headers: true`) and `ExpoCameraBarcodeScanning` pods.
13. **iOS UPC-A is reported as `ean13`.** Treat `upc_a` and `ean13` as one branch; expo-camera already strips the leading zero on iOS, so **do not strip it again**.
14. **Nothing core is testable in the iOS Simulator** — no BLE, no background tasks, no camera. A physical iPhone plus a dev build is mandatory from commit one. Free Personal Team works for BLE (7-day profile expiry, 3 devices, 10 App IDs) but **cannot enable Push Notifications** — remote push needs the $99/yr program.
15. **If `expo run:ios` misroutes a booted simulator to the physical-device path** ("No code signing certificates are available"), build with `xcodebuild -workspace ios/BatteryBuddy.xcworkspace -scheme BatteryBuddy -destination "platform=iOS Simulator,id=<udid>"`. `--device` for the physical phone is a different, working path.

---

## H. RISK REGISTER — top 10

| # | Risk | Why it is real | Mitigation |
|---|---|---|---|
| **1** | **The device drains the battery it monitors.** As built, ESP32 in deep sleep still leaves ~15 mA at 12 V — 91 % of a 60 Ah battery's usable reserve in a 30-day park, and an outright no-start on a 45 Ah battery at day 27. | One LM1117-3.3 (U4, corrected 2026-10-01 from "two LM1117s") behind the LM65625 buck, a 6 mA MAX40056 with no shutdown pin, an ADS131M02 left converting at 2.07 mA, and a 15.0 kΩ divider (R4 14.0 k + R5 1 k, corrected from 15.2 kΩ) drawing 840 µA straight off the battery — **the divider was invisible in every budget because it is passive.** | Firmware today: ADS to STANDBY before deep sleep (−2.07 mA, one SPI write). V2 hardware, in order: low-Iq LDOs (TPS7A02 on 5 V, TPS7B81-Q1 at 2.7 µA if fed from 12 V — **not** TLV767-Q1 at 50 µA); load-switch `+3V3_ANA` (mandatory, the CSA has no EN pin); raise the divider ~100× **with a buffer**, because the ADC's input impedance is 330 kΩ at gains 1/2/4 and would load a 93 kΩ leg by 22 %; bare ESP32-WROOM-32E instead of the DevKitC. Target 0.75 mA = 1.5 % of a 50 mA vehicle budget. **Hardware item 6 is non-negotiable: a voltage supervisor + P-FET that hard-disconnects below ~11.6 V.** A battery monitor that causes a no-start is the worst failure this product has. |
| **2** | **SoC is wrong right after a drive, and users judge the product on exactly that reading.** Surface charge inflates OCV by 60–180 mV for hours; coulomb counting cannot bridge sleep gaps; the published rest minimum is 4 h and we use 30 min. | The most common moment someone opens the app is when they just parked. | Never show a bare number in `SETTLING`. Show a **range plus the clock time it becomes trustworthy** — "70–85 %, accurate reading available around 9:40 PM". Model the residual with `surface_sigma_v()` and attach it. Gate `soc_*` alerts on `soc_conf >= SETTLING` and on `chemistry != unknown`. Document the 30-min departure from the standard method in Help rather than letting it be discovered. LiFePO4: refuse OCV inference in the flat band entirely. |
| **3** | **iOS background BLE will not do what the roadmap wants.** Background scans must specify a service UUID, duplicates are coalesced, the interval increases (Apple documents that it increases, not by how much), and **a force-quit stops relaunch permanently.** Background Tasks are simulator-unavailable and iOS may go days without granting a window. | The whole "unattended monitoring" story rests on it if you let it. | **Architect so the phone is never load-bearing for capture.** The device logs; the phone syncs on open or on an OS-granted window; the *cloud* raises alerts. Advertise the service UUID in the ADV packet, not the scan response. Configure `restoreStateIdentifier` + `restoreStateFunction`. Re-arm a scheduled local `device_silent` on every sync — **but cap it: iOS allows 64 pending local notification requests**, so schedule only the nearest N at fleet scale. Never put a background promise in the UI. |
| **4** | **Barcode lookup yields nothing, or worse, yields a confident wrong number.** No free API maps a battery UPC to CCA. Verified live: UPCitemdb's description for an Odyssey 35-PC1400T says 820 CCA / 125 RC; the manufacturer says **850 CCA / 130 RC**. Retailer listings for the same nominal battery span 675–900 CCA, and the part number has migrated to `ODP-AGM35`. | A wrong rated CCA silently and permanently skews every SoH reading that divides by it. | **The BCI group-size picker is the primary path and ships offline; the scanner pre-selects.** Never prefill from marketplace description text as a default — render it greyed and unconfirmed. Seed the catalog from manufacturer spec sheets only, with superseded part numbers as aliases. Every number carries `Provenance`; `group_default` and `upc_desc` force SoH to render as a band. Contribute back only `confirmed_by_user` rows with source `ocr|user|catalog`. |
| **5** | **The ADS131M02 external clock is 8.000 MHz, not 8.192, and its jitter affects SNR.** LEDC gives 8.000 or 10.000 MHz, not 8.192, and its fractional divider dithers with ~1 bit of duty resolution at that frequency; ΔΣ SNR degrades directly with clock jitter. *(CORRECTED 2026-10-01: the original added "a 2.4 % timebase error is a permanent 2.4 % Ah error". It is not: the firmware integrates amps over `millis()`/`micros()`, never over ADC conversions, and `kAdcPeriodUs = 256` already assumes 8.000 MHz. The real consequences are an output rate of 3906.25 SPS and about 0.55 % low battery-channel reading from PGA loading.)* | 80/8.192 = 2500/256 is an *exact* ratio, so the naive reasoning ("it doesn't divide evenly") is wrong and the real problem — dithering — is invisible on a scope at low time base. | **Bring-up step 1, before any protocol code: scope CLKIN and measure its frequency and jitter.** Preference order: discrete AEC-qualified MEMS oscillator (SiT8924BA-22-33E-8.192000G, ±25 ppm, behind the load switch) > I2S MCLK from APLL on GPIO1/GPIO3 (never GPIO0, a strapping pin) > LEDC at 8.000 MHz with every derived rate scaled. **The measured value goes in `DEVICE_INFO.f_clkin_hz` and the app displays it in Diagnostics.** Current-Detect Mode requires CLKIN stopped, so the source must be gateable. |
| **6** | **The `react-native-ble-plx` iOS New-Architecture Release crash.** Issue #1278 is open since Feb 2025 with 13 comments; the tarball for 3.5.1 contains **zero occurrences of `NSNull`** and `createClient:(NSString*)` is unchanged at `BlePlx.m:57`. RN 0.82 removed the old bridge, so "disable the New Architecture" is no longer available. | It is Release-only, so Debug testing never sees it, and it fires on the two calls every tutorial makes. | Non-null `restoreStateIdentifier` + an options object on scan (day one, free). **`BleTransport` interface from the first BLE commit.** **Build and run a Release configuration in week 1, not week 6.** If it reproduces, switch to `react-native-ble-manager@12.5.1` — budget one day, and decide in week 1. Do not put the single-maintainer `@sfourdrinier` fork under a product. |
| **7** | **The MAX40056 REF pin is a latent per-unit zero shift, and the CSA's offset is bigger than the entire signal it is meant to measure.** *(RESOLVED on the built board, 2026-10-01: the external-reference threshold concern applied to the pre-build schematic. On the ordered board REF is not externally driven: R11 is the 1 kΩ REF-to-AIN0N series resistor, R10 is the 270 Ω D2 LED ballast, R9 15 kΩ runs REF to CIP, and REF is bypassed by C15/C16. See `docs/HARDWARE_FINDINGS.md`.)* 5 µV typ input offset over a 100 µΩ shunt is **~50 mA of equivalent error**, larger than the whole parasitic-drain signal. | Both produce numbers that look plausible and are wrong. | **Bench gate: measure the REF-to-OUT offset at rest and its drift with temperature, then run `zero`, before trusting a single current reading.** **Firmware must never hardcode the offset** — the zero comes from `i_offset_ua` in NVS. Ship a factory offset trim with a temperature coefficient; offer `ZERO_OFFSET_NOW`; and run the automatic self-check (rest current cannot be physically negative — the residual *is* the error), guarded to require a sustained negative reading with no charge signature so a plugged-in maintainer does not trigger it. Enable **global-chop** in rest mode: √2 noise improvement and it removes the ADC's own offset drift outright. Distinguish **resolution** (~1 mA at 1 kSPS) from **accuracy** (offset-bound at tens of mA until trimmed) in every claim, on screen and in the demo. |
| **8** | **Crank capture misses the minimum.** Deep-sleep wake to application code is 100–300 ms; a crank is 300–800 ms. Waking *on* the crank means starting 150–400 ms in. | The v_min number the whole product advertises would be routinely fabricated. | Four mitigations, use all: (a) **ARMED pre-trigger** — ULP watches for the 100–300 mV door/ACC load step, enters ARMED for 60 s with the ADS free-running into a 32 kB circular DMA buffer and the ESP32 in light sleep (0.022 mA/day, buy it); (b) `CONFIG_BOOTLOADER_SKIP_VALIDATE_IN_DEEP_SLEEP`, which removes the dominant term in the wake path; (c) an `RTC_IRAM_ATTR` wake stub that asserts the analog rail before the bootloader; (d) **compute R from the plateau, not the minimum** — the plateau is more repeatable anyway, since the minimum is dominated by starter inrush and cable inductance. `capture_lag_ms` on every event, `v_min_trustworthy` defaulting to **0**. |
| **9** | **`charging_fault` and `alternator_ripple` false-positive across the modern fleet.** Smart/variable-voltage charge management deliberately drops below 13.2 V; and 12-pulse dual-3-phase alternators put the dominant ripple line at 12× f_e, so `f_e = f6/6` returns twice the true frequency and the detector looks for "1×" at what is really 2×. Real machines also leak −25 to −40 dB into 1×/2× from winding and diode asymmetry. | A monitor that cries alternator on healthy cars gets deleted. | Gate `charging_fault` behind `vehicles.smart_charging`, or require the low reading to persist across a whole drive *with SoC also falling*; better, **learn each vehicle's own regulation envelope over its first N drives** and alarm on departure from that. For ripple: **test both pulse hypotheses** (on a 6-pulse machine a strong line at f6/2 is the fault signature; on a 12-pulse machine it is the healthy 6× harmonic), persist `ripple_pulse_number` per vehicle, **learn a per-vehicle 1× baseline and alarm on +12 dB above it, not on a fixed −30 dB line**, and report "insufficient data" until a baseline exists. Run the burst at idle only — the voltage channel's anti-alias corner makes the shape test unreliable at cruise, and the amplitude correction at 5040 Hz is ×1.63, not ×1.35. Capture the raw burst on every alarm so the first field failure calibrates the threshold. |
| **10** | **The sync layer looks correct and loses data under concurrency.** `server_seq` from a bare sequence hands out values before commit, so a slow transaction holding 900 can commit after a fast one with 901; a puller that advances past 901 **permanently skips 900**, silently, only under load, never in single-user testing. Compounding it, retroactive `ts_ms` correction is incompatible with `ON CONFLICT DO NOTHING`, so the phone and cloud would permanently disagree about when a sample was taken. | Both failures are invisible in every test you would naturally write. | **`safe_horizon` on every pull response; clients never advance past it.** Write down which of the three mitigations you chose (safe horizon / single-writer stamping / commit-ordered CDC) in the repo, because "it worked in testing" is the failure mode. And **split the time columns**: `t_mono_ms` immutable and in the idempotency key, `ts_ms` derived and in no key, recomputed whenever a better anchor arrives. `unc_s` uses `0xFFFF` as an explicit "unbounded" sentinel rather than saturating a u16 at 18.2 h and claiming confidence exactly when confidence is lowest. |

---

## I. WHAT TO BUILD FIRST — a working demo with no hardware present

> **HISTORICAL (banner dated 2026-10-01).** This is the week-1 plan, not the repository layout. The files it names as `src/ble/BleTransport.ts`, `src/ble/codec.ts` and `src/ble/MockTransport.ts` are `src/device/bleTransport.ts`, `src/device/codec.ts` and `src/device/simTransport.ts` (with `simEngine.ts`). The "six-vehicle demo fleet" and its time-travel scrubber do not exist in the shipped app: the simulator is test-only and simulated rows are removed on launch.

**The goal of week 1 is a demo that is indistinguishable from a real device, built against the exact contract in section C, so that when hardware arrives the only thing that changes is one file.**

### Day 1 — the interface and the simulator

1. `npx create-expo-app`, install per section G, `npx expo prebuild -p ios`, build to the **simulator**.
2. Write `src/ble/BleTransport.ts` — the whole device contract as one interface:
   ```ts
   export interface BleTransport {
     scan(serviceUuid: string): Observable<DiscoveredDevice>;
     connect(id: string): Promise<Connection>;
   }
   export interface Connection {
     readDeviceInfo(): Promise<DeviceInfo>;      // C.2 56-byte struct
     readNetInfo(): Promise<NetInfo>;
     subscribeStatus(cb: (s: Status) => void): Unsubscribe;   // 20-byte struct
     subscribeLive(cb: (l: Live) => void): Unsubscribe;
     command(op: number, args: Uint8Array): Promise<CommandResult>;
     writeConfig(tlv: Uint8Array): Promise<void>;
     bulkPull(streamId: number, fromBoot: number, fromRec: number,
              onRecords: (r: DecodedRecord[]) => void): Promise<BulkResult>;
     disconnect(): Promise<void>;
   }
   ```
3. Write `src/ble/codec.ts` — **encode and decode every struct in section C, byte for byte, with a round-trip unit test per type.** This is the single highest-value artifact of week 1: the firmware team writes their C structs against these tests, and a mismatch fails in CI rather than on a driveway.
4. Write `src/ble/MockTransport.ts` implementing `BleTransport` over an in-process **device simulator** that emits *real wire bytes*, not JavaScript objects. It runs the actual state machine: SLEEP → OCV sample every 30 min → ARMED → CRANK BURST → DRIVE → parasitic staircase, with `boot_id`/`rec_id` increments, chunked bulk frames with real CRC16, windowed ACKs, and deliberate dropped chunks to exercise resume.

### Day 2 — the six-vehicle demo fleet

Generate synthetic history for six vehicles that between them reach every state in the app:

| Vehicle | State | Exercises |
|---|---|---|
| 2019 Tacoma | Good | happy path, clean waveform |
| 2014 Civic | Watch | R trend with temperature normalisation on and off |
| 2008 F-150 | Replace | 3.2 → 9.8 mΩ over 4 years, the projection crossing 68 % |
| 2021 Outback | Service (charging) | ripple FFT with a bad-diode 1× harmonic |
| 2016 Golf | Charge + drain | the module-sleep staircase and a 3:14 a.m. 2.1 A wake |
| 2026 Sienna | Learning | the honest "not enough data yet" state, no number |

Generate cranks from a physical model (`v(t) = v_pre − i(t)·R − polarisation`, per-compression current pulses at the engine's firing rate), not from noise — the waveform screen is the demo and it must survive being looked at. Add a **time-travel scrubber** so "show me six months from now" is a demonstration rather than a description. Demo Mode carries a persistent banner so nobody can claim you faked a live reading.

### Days 3–7 — build P0 against the mock

`S-10` Garage → `S-30` Vehicle detail → `S-31` list → `S-32` waveform → `S-39` Diagnostics, plus the commissioning wizard `S-26`–`S-29b` and the local-notification path. **All of this runs in the simulator**: charts, fleet list, navigation, SQLite with the section E schema, CSV export, local notifications, the provenance and confidence rendering. That is most of the app.

Also in week 1, in parallel: **build a Release configuration to a physical iPhone** and run the mock transport on it. This proves the ble-plx crash mitigation before any real device exists, and it costs one build.

### The seam

When hardware arrives, `MockTransport` is replaced by `BlePlxTransport` and nothing above the interface changes. The mock is not throwaway — it is how you develop on the simulator, how you demo without a car, how you write tests, and how the app team stops being blocked by the firmware team.

### Bring-up order once hardware exists

1. **ADC_CLKIN.** Scope it, measure frequency and jitter. Nothing else is measurable until this is known.
2. **Prove provisioning with Espressif's own "ESP BLE Provisioning" app** before any React Native is involved — it separates firmware bugs from app bugs.
3. **Custom GATT, `STATUS` only**, verified with nRF Connect. Confirm the 20-byte payload works at the default 23-byte ATT MTU before negotiating anything.
4. **Measure real MTU, connection interval and throughput** on your actual iPhone and Android device. Replace every throughput estimate in this document with the measured number and display it in `S-39`.
5. **Measure board quiescent current** with a µA-capable meter in every mode. Replace the estimates. This becomes the strongest slide in the design review.
6. **Bench the RTC slow clock over temperature** (heat gun and freezer, 60 °C span) to turn `K_sleep` from a guess into a number. This is the difference between a UI that says "±4 minutes" and one that says "±72 minutes".
7. Bulk transfer → time anchoring → WiFi burst → OTA.
8. **The bench crank rig** for the live demo: 12 V battery + contactor + a purpose-built load bank pulsed 600–800 ms. Do the energy arithmetic first — at ~200–220 A realistic (battery R plus cable plus contactor, not the ideal 252 A), the element dissipates 2.5–3 kW and absorbs ~2 kJ per shot. That is not a chassis resistor. Correct fusing, welding-gauge cable, a physical guard, and a pre-recorded real crank one tap away as the backup. **Run live first, cut to video within 10 seconds if it fails.**