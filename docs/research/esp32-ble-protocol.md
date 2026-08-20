# ESP32 connectivity — BLE provisioning, GATT design and the WiFi path

<!--
Generated from a multi-agent research pass on 2026-08-20. Every report was
written by a domain agent and then rewritten by an adversarial fact-checker
whose job was to catch hallucinated packages, wrong constants and claims stated
with false confidence; each carries its own "CORRECTIONS MADE" section.

Treat anything marked UNVERIFIED as exactly that. Where a document and the
measured hardware disagree, the hardware wins.
-->

# CORRECTIONS MADE

**Package / API verification (all checked against the npm registry and vendor docs on 2026‑08‑20)**

| # | What was wrong | Correction |
|---|---|---|
| 1 | `@orbital-systems/react-native-esp-idf-provisioning` was treated as an open question ("last publish, RN peer range, New Architecture status") | **It exists and is actively maintained.** Latest `0.5.6`, published **2026‑08‑18** (two days ago). Peers `expo/react/react-native`; dev-tested against **RN 0.84.1**; ships a root `app.plugin.js` Expo config plugin. Q8 is largely answered — do not budget for writing your own Expo Module. |
| 2 | `react-native-zeroconf` "maintenance sporadic" | Sharpened with real data: latest **0.14.0, published 2025‑12‑31** — ~8 months stale as of today. Peer `react-native >=0.60`. README confirms the iOS 14+ `NSBonjourServices` / `NSLocalNetworkUsageDescription` requirement exactly as the report states. |
| 3 | `react-native-ble-plx` "v3.x New Architecture status" left vague | Latest **3.5.1, published 2026‑02‑18** (one release in the preceding 12 months). **It has no `codegenConfig`** — it is *not* a TurboModule; under the New Architecture it runs through the legacy-module **interop layer**. Since **RN 0.82 removed the old bridge entirely**, this is now a "test it, don't assume it" item rather than an "is it compatible" item. |
| 4 | "`mdns` component" | On **ESP‑IDF v5.0+ mDNS is no longer in core IDF**. It is a managed component: `idf.py add-dependency "espressif/mdns"`. A build that just `#include "mdns.h"` fails. |
| 5 | `react-native-mqtt` "unmaintained" | **Confirmed and worse than stated** — last publish **2016‑02‑22**, version `0.1.0-beta4`. Also named the maintained native alternatives that do exist (`sp-react-native-mqtt`, `@taoqf/react-native-mqtt`) rather than implying MQTT.js is the only path. |
| 6 | MQTT.js polyfill list | `mqtt` is healthy (**5.15.2, published 2026‑07‑06**). Polyfill list corrected: `@craftzdog/react-native-buffer` is the RN-appropriate buffer, and MQTT.js v5 needs an **`AbortController`** polyfill on older RN runtimes — that was missing. |

**Numbers**

| # | What was wrong | Correction |
|---|---|---|
| 7 | `storage` partition **"~880 kB"** | **896 kB exactly** (0x400000 − 0x320000 = 0xE0000 = 917 504 B). Also flagged the **52 kB unused gap** between `nvs_keys` end (0x13000) and `ota_0` (0x20000). |
| 8 | "20.8 mA" to stay associated | Misleading. **20–25 mA is Modem-sleep with the CPU at 80 MHz.** The ESP32 datasheet's *association sleep pattern* (Wi‑Fi light-sleep, DTIM3) is **1–4 mA**. Option (a) is therefore not as power-hopeless as the table implies — the argument for (c) has to rest on reachability, not on that number. Also flagged that it is ambiguous whether the table's figures are radio-only or board-total. |
| 9 | "±3–5 % [RTC RC drift] … after a week could be off by half a day" | **5 % of a week is 8.4 hours, not 12.** More importantly, ±5 % is the *uncalibrated* RC tolerance — **ESP‑IDF calibrates RTC_SLOW_CLK against the 40 MHz XTAL at every boot/wake**, and field reports for the calibrated 150 kHz RC cluster around **+23 s/hour ≈ 0.64 %**, not 5 %. Rewritten to give both bounds honestly. |
| 10 | "roughly doubling the vehicle's own parasitic load" | **Wrong by a wide margin.** Typical parasitic draw is **20–50 mA (older vehicles) and 50–85 mA (modern)**. 6–9 mA is a **~10–40 % increase**, not a doubling. Replaced the "~120 days" device-in-isolation figure with the *marginal* effect on a real vehicle, which is the number a reviewer will actually want. |
| 11 | `unc_s` as a `u16` | **Saturates at 65 535 s = 18.2 h, reached after only ~15 days of sleep at 5 %.** Recommendation changed. |
| 12 | `u32 sleep_ms_total` in the `BOOT` record | **Overflows at 49.7 days.** A parked car exceeds that. Changed to `u32 sleep_s_total` (136 years) or `u64` ms. |
| 13 | `esp_crt_bundle` "~60 kB" | Approximately right for the **full** Mozilla bundle (130+ roots); IDF's **default "common certificates" subset is ~38 roots** and materially smaller. Marked as approximate — measure, don't quote. |
| 14 | Q4 says **LM1117**, Q7 says **AMS1117** for the same regulator | **Internal contradiction.** Both are "1117-class" but they are different vendors' parts with different quiescent specs, and cheap AMS1117 clones vary wildly (one measured unit: 1.63 mA against a 5 mA typical). Resolve which is on *your* board. |

**Correctness / API-behaviour**

| # | What was wrong | Correction |
|---|---|---|
| 15 | Rule 2: "`t_run_ms` … from `esp_timer_get_time()`" | **`esp_timer_get_time()` resets to zero on every deep-sleep wake** — deep sleep is a CPU reset. As written, `t_run_ms` silently loses every prior wake. Must be accumulated into `RTC_DATA_ATTR` before each sleep. Added. |
| 16 | `boot_id` semantics vs deep sleep | Not addressed in the original, and it breaks the scheme: if `boot_id` increments on every reset it increments on **every deep-sleep wake**, which shatters the anchor model into thousands of unanchored "boots". Added the `esp_reset_reason() == ESP_RST_DEEPSLEEP` rule. |
| 17 | "`rec_id` … high-water mark persisted in NVS" | An NVS write **per wake** is flash wear and energy you do not need. Changed to RTC-memory counter with periodic/cold-boot NVS checkpointing, and explained why the checkpoint must be conservative (skip forward, never back). |
| 18 | TLS "pin the leaf's SPKI hash" | Two problems added: (a) **ESP‑IDF has no first-class SPKI-pinning option** — `esp_http_client`/`esp-tls` give you `cert_pem` / `crt_bundle_attach`; SPKI pinning needs an mbedTLS verify callback you write. (b) With ACME/Let's Encrypt the **leaf key rotates on every renewal** unless you deliberately reuse it — pin something you control. |
| 19 | `TIME_ANCHOR` layout | Layout arithmetic is **correct** (sums to 24). But the `u64 unix_ms` sits at **offset 12 — not 8-byte aligned**, and Xtensa LX6 has no unaligned load. Needs `__attribute__((packed))` or a field reorder. Added. |
| 20 | Bonjour/multicast entitlement claim | **Correct, and now stated with its condition**: no entitlement is needed *provided you declare the exact service types in `NSBonjourServices`*. Browsing for undeclared or arbitrary service types **does** require `com.apple.developer.networking.multicast`. |
| 21 | MQTT "QoS 1 + retained messages let it be bursty" | Conflates two mechanisms. **Persistent sessions (`cleanStart=false` + non-zero session expiry)** buffer QoS‑1 messages for an offline subscriber; **retained messages** give a *newly subscribing* client the last value on a topic. Corrected. |
| 22 | `CONFIG_SECURE_SIGNED_APPS_NO_SECURE_BOOT` | **Real, correctly named, and the right recommendation** — but with a documented footgun now added: an *unsigned* initial image boots fine and then **every OTA fails**. The first flashed image must be signed. |
| 23 | Debug HTTP path "costs ~15 kB" | Optimistic. `esp_http_server` **plus** the mDNS component is realistically **30–50 kB**. Marked as measure-with-`idf.py size`. |
| 24 | Merge key `(device_id, boot_id, rec_id)` vs "`rec_id` monotonic across reboots" | Not a contradiction, but the redundancy is load-bearing and was unexplained — `boot_id` is what saves you when the NVS high-water mark is lost. Explained inline. |

Everything not listed above survived checking and is reproduced intact. Confirmed-correct-as-written: the `MAX40056` part family and the "letter before `AUA`" gain-variant question (F = 50 V/V, T = 20 V/V, U = 10 V/V); `LM65625-Q1` (TI, real part, automotive 3–65 V / 2.5 A synchronous buck); the WROOM-32D having no 32.768 kHz crystal; `esp_https_ota()`, `CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE`, `esp_ota_mark_app_valid_cancel_rollback()`; the OTA partition arithmetic; 5 % of 24 h = 72 min; 50 ppm ≈ 4.3 s/day; 20 ppm vs 5 % = 2500×; 1.2 MB ÷ 12 kB/s = 100 s; the 24‑byte anchor layout; and the 20‑byte-at-default-MTU BLE fact.

---

### 7.5 The three WiFi transport options

| | (a) LAN HTTP/REST + WebSocket, mDNS discovery | (b) MQTT client to a broker | (c) HTTPS batch push to a cloud endpoint |
|---|---|---|---|
| **Device code** | `esp_http_server` + WebSocket (`CONFIG_HTTPD_WS_SUPPORT`) + the **`espressif/mdns` managed component** (`idf.py add-dependency "espressif/mdns"` — mDNS was **removed from core ESP‑IDF at v5.0** and lives in the component registry). Moderate. | `esp-mqtt` (`mqtt_client.h`) + TLS. Moderate. | `esp_http_client` + TLS. **Smallest.** |
| **Works when phone and car are on different networks** | **No** | Yes | Yes |
| **Works when the car is nowhere near the AP** | No | No | No — *nothing* solves this without cellular |
| **Device must stay associated** | **Yes** — a server that is asleep is not a server. **Cost, corrected:** the ESP32 datasheet gives **20–25 mA for Modem-sleep with the CPU at 80 MHz**, but **1–4 mA for the association sleep pattern (Wi‑Fi light-sleep, DTIM3)**. The original "20.8 mA" quoted the worse of the two as if it were the only one. The real objection to (a) is not current, it is **reachability and latency**: in association power-save the device only listens at DTIM boundaries, so an inbound connection waits, and any NAT/DHCP churn or AP roam breaks the phone's cached address. | Yes for live delivery; **persistent sessions** (`cleanStart=false`, non-zero session expiry) let the broker buffer QoS‑1 messages for an offline device, so delivery can be bursty. *Retained* messages are a different mechanism — they give a newly-subscribing client the last value on a topic. | **No.** Wake, POST, disassociate. ~20 s of radio per sync. |
| **Push notification "replace this battery"** | Impossible — needs the app open on the same LAN | Needs a cloud-side bridge to APNs/FCM anyway | **Natural** — the endpoint that receives the batch triggers the push |
| **Fleet of vehicles** | Six mDNS discoveries, all failing when you are at work | Works | Works |
| **RN client support** | `react-native-zeroconf` — **latest `0.14.0`, published 2025‑12‑31**, peer `react-native >=0.60`; roughly 8 months since the last release as of 2026‑08. Recent work covers Android 15+ 16 kB page alignment and a dual Android backend (NSD vs bundled DNSSD). **New Architecture status not asserted by the package — verify on your RN version. [C-MED]** Plus **iOS 14+ Local Network Privacy**: `NSLocalNetworkUsageDescription` *and* `NSBonjourServices` listing your exact service type. Using Bonjour APIs with those service types declared does **not** require `com.apple.developer.networking.multicast`; **browsing for service types you did not declare, or hand-rolled raw multicast, does.** **[C-HIGH — verified against Apple's entitlement docs]** | **MQTT.js (`mqtt` on npm) is healthy — `5.15.2`, published 2026‑07‑06.** Over WSS in RN it needs polyfills: `@craftzdog/react-native-buffer` (not plain `buffer`), `readable-stream`, `events`, `react-native-url-polyfill`, and an **`AbortController` polyfill** on older RN runtimes. Finicky but maintained. **[C-MED-HIGH]** **Avoid `react-native-mqtt` — last published 2016‑02‑22 at `0.1.0-beta4`. It is dead, not merely stale.** If you want a native client instead of polyfilled JS, the maintained options are `sp-react-native-mqtt` (`0.6.1`, 2025‑05) and `@taoqf/react-native-mqtt` **[maintenance UNVERIFIED beyond publish date]**. | `fetch`. Nothing to install. |
| **Ops burden** | None | You run or rent a broker; per-device credentials | You run a small endpoint (a serverless function is fine) |

> **Ambiguity to resolve before this table goes in front of a reviewer:** it is not stated whether these current figures are *radio-only deltas* or *board totals*. §7.1 puts the board's deep-sleep floor at 6–9 mA. If (a)'s associated cost is a delta, the board total is 7–13 mA (light-sleep/DTIM3) or 26–34 mA (modem-sleep at 80 MHz). Label the units.

**Recommendation: (c) as the product path, (a) as a bench/debug path, (b) as the documented upgrade.**

The decisive argument is D1 plus §7.3: because the device must not stay associated, **any design in which the phone initiates a connection to the device over IP is dead on arrival** — the device is asleep the overwhelming majority of the time (one 20 s sync per day is 0.02 % duty cycle). Only device-initiated bursts work. (c) is device-initiated, has the smallest firmware, needs no client library, and is the only one that makes "notify the owner when the battery needs replacing" work when the owner's phone is not near the car — which is the entire point of that feature.

Note the argument stands on **reachability**, not on the current figure. Correcting 20.8 mA down to 1–4 mA does not rescue (a): a device that is only listening at DTIM boundaries, on one specific LAN, whose IP the phone has to rediscover, is not a dependable request/response endpoint for a consumer product.

Keep (a) behind a debug flag: a `/status`, `/records`, and `/scope` endpoint reachable at `bb-<id>.local` while the device is deliberately held awake is enormously useful during bring-up. **Cost: budget 30–50 kB, not ~15 kB** — `esp_http_server` alone is roughly 10–20 kB and the mDNS component adds a comparable amount. **[C-MED — measure with `idf.py size-components`.]** Also note that Android's `NsdManager` has a long history of resolution flakiness; `react-native-zeroconf`'s bundled-DNSSD backend exists precisely because of that, and which backend you pick is a per-device-fleet decision.

### 7.6 The HTTPS sync contract

Device-initiated, idempotent, resumable — deliberately the same semantics as §6 so the app can merge BLE-sourced and cloud-sourced records without special-casing either.

```
POST {sync_url}/v1/batch
Authorization: Bearer {sync_token}
Content-Type: application/octet-stream
X-BB-Device: {device_id hex}
X-BB-Boot: {boot_id}
X-BB-Range: {first_rec_id}-{last_rec_id}
X-BB-FW: {major.minor.patch}

Body: concatenated records in the §6.1 wire format, then a u32 CRC-32 over the whole body.

200 {"committed_up_to": 91002, "time_ms": 1755648000123, "time_unc_ms": 50,
     "ota": {"version":"1.4.0","url":"https://.../fw.bin","sig":"base64..."} }
409 {"committed_up_to": 90480}   -> device rewinds and resends
```

(`X-BB-Range` is a custom header and does **not** collide with HTTP's `Range` semantics — good. A body on a 409 is legal.)

Three properties worth naming:
1. **`committed_up_to` is the only thing that authorises the device to reclaim flash** — same rule as `BULK COMMIT`. Never free on a 200 alone if the field is absent.
2. **The response carries the time anchor** (§8.3), so every successful sync is also a clock correction, from a source far better than a phone.
3. **The response carries the OTA offer**, so there is no separate poll. One request per wake.

**TLS — corrected.** Pinning is the right call for a device that talks to exactly one host, but be precise about what ESP‑IDF actually gives you:

- `esp_http_client` / `esp-tls` expose **`cert_pem` / `cacert_buf`** (a full CA certificate you embed) and **`crt_bundle_attach`** (the `esp_crt_bundle` root store). **There is no built-in SPKI-pinning option** — true SPKI hash pinning requires supplying your own mbedTLS verify callback. Budget that work, or embed a full CA cert, which is the path of least resistance. **[C-MED-HIGH]**
- `esp_crt_bundle` size: the **full** Mozilla bundle is 130+ roots and is the ~60 kB figure quoted; IDF's **default "common certificates" filter is ~38 roots** and is materially smaller (claimed ~93 % absolute / 99 % market-share coverage). A single embedded root PEM is ~1–2 kB. **[approximate — `idf.py size` it]**
- **If you do pin a leaf SPKI, note that ACME/Let's Encrypt rotates the leaf key on every renewal** unless you deliberately reuse the key pair. Pin something whose lifecycle you control — your own intermediate, or a key you commit to reusing.
- Budget for rotation regardless: ship **two** pinned values so you can roll without bricking the fleet, and make the second one activatable by OTA before the first expires.

Merge rule on the app/cloud side: records are keyed `(device_id, boot_id, rec_id)` and are **immutable**, so re-delivery is a no-op. This is what makes "the phone pulled records 90501–91002 over BLE while the device also pushed them over WiFi" harmless instead of a duplicate-data bug. The apparent redundancy of `boot_id` in that key (given that `rec_id` is meant to be globally monotonic) is deliberate and load-bearing: it is the thing that keeps the key unique if the persisted `rec_id` high-water mark is ever lost or rolled back — see §8.4.

---

## 8. Time without an RTC

### 8.1 The problem, quantified

The ESP32's deep-sleep timekeeping runs from the **RTC slow clock**. If the WROOM-32D module has no populated 32.768 kHz crystal — **no ESP32-WROOM-32x variant ships one; only the 40 MHz crystal is on-module [C-HIGH, but VERIFY your exact module and any carrier-board crystal]** — that is the internal **150 kHz RC oscillator**.

**Two numbers, and the original conflated them:**

- **Raw RC tolerance: on the order of ±3–5 %**, strongly temperature-dependent. This is the figure to use if you never calibrate.
- **Calibrated: ESP‑IDF measures RTC_SLOW_CLK against the 40 MHz XTAL at startup and after each wake** (`CONFIG_RTC_CLK_CAL_CYCLES`), so the *usable* error is much smaller. Widely reported field behaviour on ESP32 with the internal 150 kHz RC is around **+23 s/hour ≈ 0.64 %**, not 5 %. **[C-MED — this is community measurement, not a datasheet spec, and it will not hold across a 60 °C bonnet swing.]**

So the honest statement is: **somewhere between ~0.5 % and ~5 %, depending on whether you recalibrate and how far the temperature moves between calibration and wake.** Under a car bonnet, temperature swings 60 °C, and the residual after calibration is dominated by *drift since the last calibration*, not by initial tolerance.

Worked bounds, since these are what a reviewer will check:
- 5 % of 24 hours is **72 minutes**. 0.64 % of 24 hours is **9.2 minutes**.
- Over a week of parking: 5 % is **8.4 hours** — *not* "half a day", which the original overstated by ~40 %. At 0.64 % it is **64 minutes**.

Either way the conclusion holds: that is not a rounding error, it is a wrong answer.

**Two mitigations worth costing before you accept the RC at all:**
1. **`RTC_CLK_SRC_INT_8MD256`** — the internal 8 MHz RC divided by 256 (≈31.25 kHz). Slower to calibrate and slightly more power, but more stable than the 150 kHz RC. **[UNVERIFIED for a quantified improvement on this silicon — bench it if timestamp quality matters more than µA.]**
2. **Recalibrate immediately before every `esp_deep_sleep_start()`**, not just at boot, so the calibration reflects the temperature you are about to sleep at.

Meanwhile the **running** clock (`esp_timer`, ultimately derived from the 40 MHz crystal) is good to roughly **±10 ppm typical for the module's crystal**, call it ±20–50 ppm once you allow for temperature and ageing — about **1–4 seconds per day**. Two clocks, two to three orders of magnitude apart in quality.

### 8.2 The scheme

**Rule 1: the device never stores a wall-clock time.** Every record carries `(boot_id, t_s, t_ms)` — §6.1 — and nothing else. A device that has never been told the time still produces perfectly ordered, perfectly valid data; it simply cannot label it. This is the whole trick, and it makes the system honest by construction: there is no field in which the device can lie about when something happened.

**Rule 2: keep the two clocks separate.** The device maintains:

- `t_run_ms` — accumulated milliseconds the CPU was awake. Good to ~50 ppm (conservative; the crystal itself is typically ±10 ppm).
- `t_sleep_ms` — accumulated milliseconds spent in deep sleep, from the RTC slow clock. Good to ~0.5–5 % per §8.1.
- `t_s`/`t_ms` in a record = the sum of both.

> ⚠️ **Implementation correction — this is the bug that would have shipped.** `esp_timer_get_time()` **resets to zero on every deep-sleep wake**, because a deep-sleep wake is a full CPU reset and the application restarts from scratch. Reading it naively means `t_run_ms` silently discards every previous wake period.
>
> The correct construction:
> - Keep `t_run_us_total` in **`RTC_DATA_ATTR`** (RTC slow memory survives deep sleep) and add `esp_timer_get_time()` into it **immediately before** `esp_deep_sleep_start()`, plus once more at wake for the pre-sleep tail.
> - Get sleep duration from the **RTC timer**, not `esp_timer` — IDF advances the RTC-backed system time (`gettimeofday` / `esp_rtc_get_time_us`) across deep sleep, which is exactly the accumulator `t_sleep_ms` wants. In *light* sleep the distinction disappears: IDF automatically advances the `esp_timer` counter by the sleep duration on wake, which is a second reason to be explicit about which sleep mode a given accumulation path assumes.
> - **`boot_id` must NOT increment on a deep-sleep wake.** Increment it only when `esp_reset_reason() != ESP_RST_DEEPSLEEP` (power-on, brownout, watchdog, OTA reboot). If it increments per wake, a parked car generates thousands of single-record "boots", every one of them unanchored, and §8.4's whole reconciliation model collapses into Case 3 forever.

**Rule 3: every record can state its own uncertainty.** Computed on device:

```
unc_s = 0.00005 * (t_run_ms / 1000) + K_sleep * (t_sleep_ms / 1000)
```

where `K_sleep` is your measured, calibrated sleep-clock error — **use 0.05 only if you are not recalibrating**; if you recalibrate before each sleep, measure it and use the real figure (0.005–0.01 is a plausible starting point, **UNVERIFIED until you bench it over temperature**). Being pessimistic here is cheap; being wrong in the optimistic direction is not.

> ⚠️ **`u16 unc_s` saturates.** 65 535 s = 18.2 hours, reached after only **~15 days of sleep at 5 %** (or ~5 months at 0.5 %). For a vehicle that can sit for a season, either widen it to `u32` or define an explicit saturation sentinel meaning "unbounded", and make sure the app renders that as "time unknown" rather than "±18 h".

The recommendation stands but with the field widened: rather than spending two bytes per record, **add a sleep total to the `BOOT` record and let the app interpolate.** Use **`u32 sleep_s_total` (seconds — 136 years of headroom) or `u64 sleep_ms_total`. A `u32` in *milliseconds* overflows at 49.7 days**, which a parked car will exceed, and it would fail silently by wrapping to a small number — i.e. by claiming *high* confidence exactly when confidence is lowest. That is the worst possible failure direction for this field.

The payoff is a UI that can say **"cranked at approximately 07:12, ±4 minutes"** instead of asserting 07:12 and being wrong by an hour. Users forgive a stated uncertainty; they do not forgive a confident wrong number.

### 8.3 `TIME_ANCHOR` record — 24 bytes

Written by `CMD_SET_TIME` (phone) or generated internally after SNTP or after a sync response.

| Off | Size | Type | Field |
|---|---|---|---|
| 0 | 1 | u8 | `source` — 0 phone · 1 SNTP · 2 cloud sync response · 3 manual |
| 1 | 1 | u8 | `flags` — bit0 supersedes_previous · bit1 device_clock_stepped |
| 2 | 2 | i16 | `tz_offset_min` |
| 4 | 4 | u32 | `t_s_at_anchor` — device seconds since boot at the anchor instant |
| 8 | 2 | u16 | `t_ms_at_anchor` |
| 10 | 2 | u16 | `boot_id` (echoed, so an anchor is self-contained) |
| 12 | 8 | u64 | `unix_ms` — UTC milliseconds since epoch |
| 20 | 4 | u32 | `unc_ms` — claimed uncertainty of `unix_ms` |
| | **24** | | |

The offsets and sizes are arithmetically consistent and sum to 24 — verified.

> ⚠️ **Alignment:** the `u64 unix_ms` sits at offset **12**, which is 4-byte but **not 8-byte aligned**. Xtensa LX6 has no unaligned-access hardware, so a plain `struct` overlay will either be silently padded by the compiler (breaking the 24-byte wire size) or fault. Either declare the struct `__attribute__((packed))` — which forces byte-wise access, correct but slower — or reorder to put `unix_ms` first at offset 0 and keep the record naturally aligned. Reordering is free; do it now rather than after the format is deployed.

**Anchors are records.** They live in the same ring buffer, in time order, and they are transferred by the same bulk protocol. That means historical data is **re-mappable**: if the app later gets a better anchor, it can recompute the wall-clock times of records it already holds, because the anchors travel with the data.

Source priority: SNTP (`unc_ms` ~50) beats cloud (~200, HTTP RTT-bounded) beats phone (~500, BLE write latency plus the fact that phone clocks can be user-set and wrong). The device stores the best anchor per boot and does not let a phone anchor overwrite an SNTP one. **[The specific `unc_ms` values are engineering estimates, not measurements — SNTP over a consumer link is commonly tens of ms but is not guaranteed; treat them as defaults to be replaced by measured RTT-derived bounds. UNVERIFIED as constants.]**

### 8.4 How the app reconciles

**Case 1 — one anchor in this boot.** Linear offset:
```
unix_ms(rec) = anchor.unix_ms + (rec.t_ms_total − anchor.t_ms_at_anchor_total)
```

**Case 2 — two or more anchors in the same `boot_id`.** Fit the drift and interpolate:
```
k = (A2.unix_ms − A1.unix_ms) / (A2.device_ms − A1.device_ms)
unix_ms(rec) = A1.unix_ms + k * (rec.device_ms − A1.device_ms)
```
Records **between** two anchors get interpolation (tight bounds). Records **after** the last anchor get extrapolation using the last known `k`, with uncertainty growing per §8.2. Cache `k` per `boot_id`; it is a property of that boot's sleep/wake mix, not of the device — which is also why it must not be reused across boots with a different duty cycle, and why `k` should be sanity-clamped (reject anything outside, say, 0.9–1.1) before it is applied to real data.

**Case 3 — an unanchored boot** (device rebooted in the field, never contacted since). The app still knows a lot:
- The device was **last seen** at wall time `T_last`.
- It is seen **now** at `T_now` with `uptime_s = U` — where "uptime" must be defined as **time since this `boot_id` began, sleep included**, i.e. `t_run + t_sleep`, not CPU-awake time.
- Therefore this boot began at approximately `T_now − U`, clamped to `≥ T_last`.
- Every record in that boot lands in the interval `[T_now − U, T_now]`, with the ordering exactly correct.

Present it as a bounded range in the UI. Then write a fresh anchor and, on the *next* sync, the same records are re-mapped precisely — because the anchor is now in the stream ahead of them. This is the payoff of Rule 1.

Note that `U` itself inherits the sleep-clock error, so the lower bound `T_now − U` is soft by the same percentage. Widen the interval accordingly rather than drawing a hard edge.

**Case 4 — the phone's clock is wrong.** Use `Date.now()` but attach `unc_ms = 500` for a phone-sourced anchor and let any SNTP or cloud anchor supersede it. If the app detects a large disagreement between its own clock and a cloud sync response, it should stop writing anchors and warn.

**Ordering is never in doubt.** `rec_id` is monotonic across reboots. Even with no anchor ever, the sequence of events is exact. Only the labels are uncertain, and only by a stated amount.

> ⚠️ **How to persist the `rec_id` high-water mark — the original said "NVS", which is the right store but the wrong write cadence.** An NVS commit on **every deep-sleep wake** is unnecessary flash wear and unnecessary energy on a device whose whole design premise is that wakes are cheap. Instead:
> - Hold the live counter in **`RTC_DATA_ATTR`**, which survives deep sleep at zero cost.
> - Checkpoint to NVS on **cold boot**, on **clean shutdown paths**, and every **N records** (or before OTA).
> - Make the checkpoint **conservative**: on cold boot, restore `rec_id = checkpoint + N` so a lost tail can only ever skip ids forward, never reissue one. A gap in `rec_id` is harmless; a **reused** `rec_id` with different content is a silent data-corruption bug that the immutability assumption in §7.6 would happily paper over.
> - This is precisely why `boot_id` earns its place in the merge key: if the checkpoint is ever lost entirely and `rec_id` restarts, the new `boot_id` still keeps `(device_id, boot_id, rec_id)` unique.

---

## 9. OTA — yes, include it

### 9.1 The 4 MB partition arithmetic

| Partition | Offset | Size |
|---|---|---|
| `nvs` | 0x9000 | 24 kB → ends 0xF000 ✓ |
| `otadata` | 0xF000 | 8 kB → ends 0x11000 ✓ |
| `phy_init` | 0x11000 | 4 kB → ends 0x12000 ✓ |
| `nvs_keys` (NVS encryption) | 0x12000 | 4 kB → ends 0x13000 ✓ |
| *(unallocated gap)* | 0x13000 | **52 kB — see note** |
| `ota_0` | 0x20000 | 1 536 kB → ends 0x1A0000 ✓ |
| `ota_1` | 0x1A0000 | 1 536 kB → ends 0x320000 ✓ |
| `storage` (LittleFS) | 0x320000 | **896 kB** (0x400000 − 0x320000 = 0xE0000 = 917 504 B) |
| **Total** | | 4 096 kB |

**Two corrections.** The `storage` partition is **896 kB, not ~880 kB**. And there is a **52 kB unallocated gap** between `nvs_keys` and `ota_0` — this is not a mistake (app partitions must start on a 64 kB boundary, and 0x20000 is the first one after 0x13000) but it *is* 52 kB you could reclaim by growing `nvs` or `storage`, and a reviewer who adds the column up will ask. Either annotate it as deliberate alignment padding or spend it.

896 kB of storage against the ~473 kB retention plan in §6.9 — **comfortable headroom, and OTA with rollback fits.** This is only true because of D2: a NimBLE build with WiFi, provisioning, mbedTLS and LittleFS lands around 1.1–1.3 MB. **A Bluedroid build can exceed 1.5 MB and will not fit two OTA slots on 4 MB flash.** **[C-MED-HIGH — measure with `idf.py size`.]** If you find yourself deleting the rollback slot to make firmware fit, you have chosen the wrong BLE host.

*(Typo in the original: "LitteFS" → LittleFS.)*

### 9.2 Mechanism

- `esp_https_ota()` against the URL from the sync response (§7.6). One code path, triggered only when WiFi is already up for a batch push — never a dedicated wake.
- **Rollback enabled** (`CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE`). The new image must call `esp_ota_mark_app_valid_cancel_rollback()` only after it has proven itself: BLE advertising up, ADC responding, filesystem mounted, one successful telemetry notification. Anything less and the bootloader reverts on the next reset. A field-unreachable device is not recoverable by any protocol in this document.
- **Refuse OTA below `v_cutout_mv`** and refuse while a bulk transfer or crank capture is in progress. A brownout mid-write is exactly how you brick a unit, and the device that measures the battery has no excuse for not checking it.
- **Signature verification**: ESP-IDF supports verifying a signed app image without full Secure Boot (`CONFIG_SECURE_SIGNED_APPS_NO_SECURE_BOOT`) — **verified, correctly named**. Combined with the pinned TLS cert this is a defensible V1 posture; full Secure Boot v2 + flash encryption is a V2 manufacturing decision, and saying so is better than pretending.

  > ⚠️ **Documented footgun, added:** with this option set, an **unsigned image still boots normally**, but **every subsequent OTA fails signature verification** — you get a unit that works and can never be updated again. The image you flash at manufacture must be signed, and your factory test must assert that it is. Note also that only the **first** signature block position is used to verify an update.

### 9.3 BLE OTA as the rescue path

If the fleet reality turns out to be "these cars never see WiFi", BLE OTA is not optional. Cost it honestly: 1.2 MB at the §6.8 design number of 12 kB/s = **100 seconds** best case (verified: 1 200 000 ÷ 12 000 = 100), realistically 2–4 minutes with the user standing next to the car holding the phone — which implies a sustained 5–10 kB/s and is a reasonable pessimism for iOS. Tolerable for a rescue, unacceptable as the routine path.

**It costs almost nothing to build**, because it is §6.6 reversed: same chunk frame, same `session_id`/`seq`/`crc16`, same windowed ACK, same resume-by-offset — with the phone as sender and the device writing into the inactive OTA partition. Add two Bulk Control opcodes (`0x09 OTA_BEGIN {u32 image_len, u32 crc32, u8 sig[64]}`, `0x0A OTA_END`) and reuse everything else. That reuse is the argument for having designed the bulk protocol generically in the first place.

One caveat on the `u8 sig[64]` field: a 64-byte signature is right for Ed25519, but **ESP-IDF Secure Boot v2 / signed-app verification on ESP32 uses RSA-3072-PSS, whose signature block is 216 bytes within a 4 kB block appended to the image** — so if you intend the same key material and the same bootloader-side check to cover both the HTTPS and BLE paths, this field is the wrong size. Either carry the whole signature block in the image (recommended — then `OTA_BEGIN` needs no `sig` at all, and the bootloader is the single verifier) or be explicit that this is a *separate, application-level* Ed25519 check layered on top. **[C-MED-HIGH — resolve before implementing; do not build two independent trust roots by accident.]**

---

## 10. Bring-up order and open questions

### 10.1 Build in this order

Each step is independently verifiable, and each de-risks the next.

1. **ADC_CLKIN first.** Nothing else is measurable until CLKIN is stable and its exact frequency is known. Scope it. Resolve §1.2 before writing protocol code.
2. **Prove provisioning with Espressif's own "ESP BLE Provisioning" app** (published by Espressif Systems on both stores) before any React Native exists. Separates firmware bugs from app bugs.
3. **Custom GATT service, telemetry only**, verified with nRF Connect (Nordic). Confirm the 20-byte packet works at the default ATT MTU of 23 before negotiation.
4. **Measure real MTU and real throughput** on your actual iPhone and your actual Android device. Replace every number in §6.8 with a measured one.
5. **Measure actual board quiescent current** with a µA-capable meter in each mode of §7.1. Replace my estimates. If the deep-sleep figure comes in near 6 mA as predicted, that table is your strongest design-review slide.
6. **Bench the RTC slow clock over temperature** — heat-gun/freezer, log `esp_clk_slowclk_cal_get()` and measured wall-clock error across a 60 °C span. This is what turns `K_sleep` in §8.2 from a guess into a number, and it is the difference between a UI that says "±4 minutes" and one that says "±72 minutes".
7. Bulk transfer, then time anchoring, then WiFi sync, then OTA.

### 10.2 Open questions — verify, do not assume

| # | Question | Why it matters | Status after fact-check |
|---|---|---|---|
| Q1 | Does the schematic have a discrete oscillator on ADC_CLKIN, or does it expect the ESP32 to drive it? | Decides §1.2 entirely, and whether light sleep is available while sampling | Open — board-specific |
| Q2 | Exact MAX40056 gain variant (the letter before `AUA`) | Every current reading scales by it | **Question is well-posed. The variants are MAX40056**F** = 50 V/V, **T** = 20 V/V, **U** = 10 V/V** — a 5× spread between the extremes, so this matters more than the original implied. Bidirectional, −0.1 V to +65 V CM range, gain error <0.5 % over −40 to +125 °C. |
| Q3 | Actual external shunt value | Same | Open — board-specific |
| Q4 / Q7 | **Which 1117 is actually fitted, and is the board fed at 5 V or 3.3 V?** | The dominant power term | ⚠️ **The original contradicted itself — Q4 says LM1117, Q7 says AMS1117.** These are different vendors' parts. AMS1117 datasheet quiescent is **5–10 mA typical/max**, but real-world clone variance is large (one measured unit came in at **1.63 mA** against a 5 mA typical). LM/AZ/NCP/LD/LDL1117 variants all differ. **Measure the part on your board; do not quote a datasheet for a part number you have not confirmed by marking.** Merge Q4 and Q7 into one question. |
| Q5 | Is a 32.768 kHz crystal populated on the WROOM module? | ±20 ppm vs ±0.5–5 % sleep drift | **Almost certainly not — no ESP32-WROOM-32x variant carries one on-module.** The real question is whether your *carrier board* adds one on GPIO32/33, and whether the ESP32 reliably starts it (a well-documented flaky area). Reframe as: "do we add one in V2, and have we validated startup?" The 2500× figure in the original assumed the uncalibrated 5 %; against a calibrated ~0.6 % the advantage is nearer **300×**, still decisive. |
| Q6 | LM65625-Q1 light-load behaviour — PFM or forced PWM? | If forced PWM, add mA to every row of §7.1 | **Part verified real** (TI, automotive synchronous buck, 3–65 V in / 70 V transient <100 ms, 2.5 A, functional-safety features). **The PFM-vs-FPWM answer is variant- and MODE-pin-dependent — check your exact orderable and the MODE/SYNC pin state. [UNVERIFIED — do not assume from the family datasheet's headline.]** |
| Q8 | `@orbital-systems/react-native-esp-idf-provisioning` — last publish, RN peer range, New Architecture status | Decides whether you write your own Expo Module | **✅ LARGELY ANSWERED. Latest `0.5.6`, published 2026‑08‑18. Peers `expo`, `react`, `react-native`; built and tested against RN 0.84.1 with `react-native-builder-bob`. Ships a root `app.plugin.js` config plugin that adds the iOS/Android BLE + SoftAP permission keys during prebuild** (`npx expo install @orbital-systems/react-native-esp-idf-provisioning`). Wraps Espressif's own `esp-idf-provisioning-android` / `-ios`. **BLE is the maintainer's stated production path; SoftAP is implemented but less validated** (their issue #6). QR scanning is deliberately out of scope. **Do not budget for writing your own module.** Remaining sub-question: exercise it on *your* RN version before committing. |
| Q9 | `react-native-ble-plx` v3.x New Architecture status on your RN version | Same | **Sharpened. Latest `3.5.1`, published 2026‑02‑18; the previous release was 3.5.0 in Feb 2025 — one release in twelve months. It declares no `codegenConfig`, so it is not a TurboModule; under the New Architecture it runs via the legacy-module interop layer.** Since **RN 0.82 removed the old bridge outright**, "disable the New Architecture" is no longer an available workaround, and there is at least one reported New-Arch BLE-connection crash (dotintent#1277 era) that was historically resolved that way. **Treat this as a bring-up risk to prove on device at step 3, not a box to tick.** |
| Q10 | Android long-write behaviour on your target devices | The spec is safe either way, but confirm before someone "optimises" a chunked write into a single one | Open — device-specific |
| Q11 *(new)* | Which mDNS backend does `react-native-zeroconf` use on your Android targets — NSD or the bundled DNSSD? | The package ships both because `NsdManager` resolution is historically unreliable; only matters if you keep path (a) | New |
| Q12 *(new)* | Is the initial factory image **signed**? | With `CONFIG_SECURE_SIGNED_APPS_NO_SECURE_BOOT`, an unsigned first image boots fine and then can never be OTA'd | New — add to factory test |

### 10.3 The three things a design reviewer will ask

**"Why not just write the SSID over a GATT characteristic?"** — §3.1, five specific attacks, and the answer that the home WiFi PSK is a far more valuable asset than anything else in the system.

**"How long can this sit on a car?"** — §7.1's table, and the honest headline. **The original headline was wrong in a way a reviewer will catch, so here it is corrected:**

- **6–9 mA quiescent.** Device in isolation against a 60 Ah battery: assume ~20 Ah usable before a reliable engine start is no longer possible (a healthy warm battery is typically unable to crank somewhere around 50 % SoC, and the margin is *much* worse in cold). That gives **139 days at 6 mA, 93 days at 9 mA** — so "~120 days" is a fair midpoint **for the device on its own.**
- **But the device is not on its own, and "roughly doubling the vehicle's own parasitic load" is not true.** Published guidance puts normal parasitic draw at **20–50 mA for older vehicles and 50–85 mA for modern ones**, with 75–100 mA the threshold for "go find the fault". Against 20–85 mA, our 6–9 mA is a **~10–40 % increase**, not 100 %.
- **The number that actually matters is the marginal one.** Take a mid-case vehicle at 30 mA plus ~3 mA-equivalent of lead-acid self-discharge (3–5 %/month at 25 °C on a flooded battery is roughly 2.4 Ah/month ≈ 3.3 mA): 33 mA → 0.79 Ah/day → **~25 days** of standing time on 20 Ah usable. Add our 7.5 mA and it becomes 40.5 mA → 0.97 Ah/day → **~21 days**. **The device costs the owner roughly 15–25 % of their standing time**, and on a heavier-draw modern vehicle proportionally less.
- Present it that way. "We shorten how long the car can sit by about a fifth" is a claim a reviewer can check and will accept; "we double the parasitic load" is a claim that is both alarming and false, and getting caught on it costs you the room.
- Followed immediately by §7.2: the fix is a **$0.12 LDO and a gated divider in V2**, targeting **~120 µA** — a 50–75× improvement that reduces the marginal cost of the device to under 1 % of standing time. **[Design target, UNVERIFIED — 120 µA requires the module's own deep-sleep floor (~10–20 µA with flash), a sub-5 µA-Iq LDO, and a divider that is genuinely gated; budget each term before quoting the total.]** Firmware alone can only recover 2.6 mA of the present 6–9 mA, which is the argument for the hardware change rather than another sprint of software.

**"How do you know when the crank happened?"** — §8: the device never claims a wall-clock time, records carry monotonic time plus a stated uncertainty, anchors travel in the data stream so history is re-mappable, and ordering is exact even for a device that has never been told the date. The uncertainty is **±0.5–5 % of elapsed sleep depending on whether we recalibrate**, we recalibrate before every sleep, and we will have the measured temperature curve from bring-up step 6 rather than a datasheet guess.

---

**Sources**

- [@orbital-systems/react-native-esp-idf-provisioning — npm](https://www.npmjs.com/package/@orbital-systems/react-native-esp-idf-provisioning) · [GitHub](https://github.com/orbital-systems/react-native-esp-idf-provisioning)
- [react-native-zeroconf — GitHub](https://github.com/balthazar/react-native-zeroconf) · [npm](https://www.npmjs.com/package/react-native-zeroconf)
- [react-native-ble-plx — GitHub](https://github.com/dotintent/react-native-ble-plx) · [New Architecture compatibility issue #1277](https://github.com/dotintent/react-native-ble-plx/issues/1277)
- [MQTT.js — npm](https://www.npmjs.com/package/mqtt) · [GitHub](https://github.com/mqttjs/MQTT.js/) · [react-native-buffer](https://github.com/craftzdog/react-native-buffer)
- [MAX40056F/T/U datasheet — Analog Devices](https://www.analog.com/media/en/technical-documentation/data-sheets/MAX40056F-MAX40056U.pdf)
- [LM65625-Q1 — Texas Instruments](https://www.ti.com/product/LM65625-Q1)
- [ESP-IDF: mDNS Service (component registry note)](https://docs.espressif.com/projects/esp-idf/en/stable/esp32/api-reference/protocols/mdns.html)
- [ESP-IDF: ESP x509 Certificate Bundle](https://docs.espressif.com/projects/esp-idf/en/stable/esp32/api-reference/protocols/esp_crt_bundle.html)
- [ESP-IDF: ESP Timer (deep-sleep reset behaviour)](https://docs.espressif.com/projects/esp-idf/en/stable/esp32/api-reference/system/esp_timer.html) · [System Time](https://docs.espressif.com/projects/esp-idf/en/stable/esp32/api-reference/system/system_time.html)
- [ESP-IDF: Secure Boot v2](https://docs.espressif.com/projects/esp-idf/en/stable/esp32/security/secure-boot-v2.html) · [SECURE_SIGNED_APPS_NO_SECURE_BOOT OTA caveat, esp-idf#10917](https://github.com/espressif/esp-idf/issues/10917)
- [ESP-WROOM-32 datasheet (current consumption table)](https://www.mouser.com/datasheet/2/891/esp-wroom-32_datasheet_en-1223836.pdf) · [ESP-IDF low-power mode guide (Wi-Fi)](https://docs.espressif.com/projects/esp-idf/en/stable/esp32/api-guides/low-power-mode/low-power-mode-wifi.html)
- [ESP32 external 32.768 kHz crystal / internal 150 kHz RC drift, esp-idf#16778](https://github.com/espressif/esp-idf/issues/16778)
- [Apple: com.apple.developer.networking.multicast entitlement](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.networking.multicast) · [How to use multicast networking in your app](https://developer.apple.com/news/?id=0oi77447)
- [AMS1117 datasheet (Advanced Monolithic)](http://www.advanced-monolithic.com/pdf/ds1117.pdf) · [Gough's Tech Zone: 1117 regulator variance](https://goughlui.com/2021/03/27/note-linear-regulator-woes-when-is-an-ams1117-not-an-ams1117/)
- [OPTIMA Batteries: what is normal parasitic draw](https://www.optimabatteries.com/experience/blog/what-is-normal-for-parasitic-draw) · [NOCO: parasitic battery drain](https://no.co/support/parasitic-battery-drain)