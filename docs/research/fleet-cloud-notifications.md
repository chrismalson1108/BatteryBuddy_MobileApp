# Fleet architecture, power budget and notification delivery

<!--
Generated from a multi-agent research pass on 2026-08-20. Every report was
written by a domain agent and then rewritten by an adversarial fact-checker
whose job was to catch hallucinated packages, wrong constants and claims stated
with false confidence; each carries its own "CORRECTIONS MADE" section.

Treat anything marked UNVERIFIED as exactly that. Where a document and the
measured hardware disagree, the hardware wins.
-->

# BatteryBuddy — Backend / Systems Architecture
### *(adversarially fact-checked revision)*

---

## CORRECTIONS MADE

**Component facts that were wrong (verified against primary datasheets):**

| # | Was | Now | Why it matters |
|---|---|---|---|
| C1 | "LM65625-Q1 quiescent 138 µA" | **2.1 µA typ** (fixed 3.3 V out, no switching, Auto Mode, BIAS from output); 2.5 µA adjustable; 0.85 µA shutdown | Off by ~60×. Was the single largest fixed term in the V2 sleep budget; it is now negligible. Source: TI SNVSCH2A §5.5 |
| C2 | "ADS131M02 has no threshold comparator or alarm output; DRDY is just data-ready" | **False.** The part has **Current-Detect Mode** — a 24-bit programmable digital threshold comparator (`CD_THRSH[23:0]`), N-of-M confirmation (`CD_LEN` 128–3584 samples, `CD_NUM`), per-channel or all-channel arming (`CD_ALLCH`), running at ~2.7 kSPS off an **internal oscillator with CLKIN stopped**, notifying the host via a **DRDY falling edge** and returning to standby | The report's flat "cannot be a wake source" is not true. The *conclusion* survives, but on cost (0.6 mA), not capability. Source: ADS131M02 datasheet §8.4.6, §8.5.1.5 |
| C3 | "MAX40056 — I could not confirm a shutdown/enable pin" (open question #3) | **Resolved: there is none.** The 8-pin µMAX/WLP pinout is fully accounted for: RS+, COP, VDD, OUT, RS−, CIP, GND, REF | Hardware item #2 (external load switch) is now **mandatory and closed**, not an open question |
| C4 | *(missing entirely)* | **MAX40056 has an overcurrent comparator**: pin 2 `COP` (active-low push-pull comparator output, "output low indicates fault condition") and pin 7 `CIP` (comparator input / overcurrent threshold input) | A second hardware wake source the report says doesn't exist. Free in the ARMED state |
| C5 | "ADS131M02 very-low-power (2.048 MHz) 2.3 mW ⇒ 0.77 mA" | **1.9 mW ⇒ 0.65 mA** (IAVDD 0.57 + IDVDD 0.08). The 2.3 mW figure is the marketing headline, not a mode | |
| C6 | *(missing)* | **ADS131M02 STANDBY = 3.9 µW (~1.3 µA)**; current-detect mode = 1.8 mW (~0.60 mA); low-power mode (4.096 MHz) = 3.4 mW (~1.14 mA) | A firmware-only, no-board-spin saving of 2.1 mA from the as-built parked draw |
| C7 | "TPS7B81-Q1 / TLV767-Q1 ~15 µA" | **TPS7B81-Q1: 2.7 µA typ / 4.5 µA max** (40 V, 150 mA). **TLV767-Q1: 50 µA typ** (16 V, 1 A) | These are not peers. TPS7B81-Q1 is ~18× better and runs straight off 12 V |
| C8 | "P3T1755 ~3 µA shutdown" | **~0.2 µA typ shutdown** | Active figure (~50 µA) left as an estimate, marked UNVERIFIED |
| C9 | "ADS ~32 kSPS at 8.192 MHz" (implied ceiling) | **Up to 64 kSPS** (OSR 64). 32 kSPS is OSR 128 | |
| C10 | "MAX17261 (fuel gauge) for true SoC" | **Wrong chemistry.** MAX17261 implements ModelGauge m5 EZ, a **Li-ion/LiFePO4** model. **LTC2944** (3.6–60 V, chemistry-agnostic coulomb counter + V/I/T) is the correct part for a 12 V lead-acid SLI battery | |
| C11 | "load dump ISO 7637-2, ~87 V unclamped" | **ISO 16750-2 Test A** (pulses 5a/5b were removed from ISO 7637-2 and moved to ISO 16750-2). **US up to 101 V for 12 V systems**, ≤400 ms, minimum 10 pulses. Test B (centralized suppression) is the clamped case | Both the standard and the number were wrong, in the unsafe direction |
| C12 | "ESP32 ADC1 6 dB attenuation = 0–1.35 V" | **6 dB full scale ≈ 2.2 V** (ESP-IDF suggested input range 150–1750 mV). 2.5 dB is the ~1.5 V setting | The design still fits — but at 2.5 dB, not 6 dB, if you want the tightest LSB |
| C13 | "12.0 V (rested, ~50 %)" | **12.0 V ≈ 25 % SoC** for flooded lead-acid (12.6–12.8 = 100 %, 12.4 ≈ 75 %, 12.2 ≈ 50 %, 12.0 ≈ 25 %). AGM full-charge rest is **12.8–13.0 V** | Also an **internal contradiction**: §4.2's `soc_critical` correctly treats ≤25 % and <12.0 V as equivalent |

**Arithmetic that was wrong:**

> **CORRECTION (2026-10-01, audit W2-010): the voltage-divider figures at the marked place below describe a divider the board does not have.** As built: R4 = 14.0 k (LCSC C2692774), R5 = 1 k, and R6 = 931 ohm sits on AIN1N to balance the source impedance - it is **not** part of the divider. The ratio is 15.000 (1/15) and `kVoltageScale` = 15.0828 once the ADC's PGA loading is included (`VoltScale.h` in the firmware repo). The 14.3 k pairing, the 931/(14300+931) = 0.06113 ratio and the 19.6 V full scale are about 8.3 % off the true 1/15 ratio (the real full scale is about 18 V) and must not seed V2 ULP wake thresholds or the per-unit calibration default. The divider's own current is 15.0 k across 12.6 V = 0.84 mA (0.80 mA at 12.0 V), about 1.5 % below the 0.83 mA figure quoted here, so that budget line survives. The text below is left as originally written; do not re-derive anything from it.

| # | Was | Now |
|---|---|---|
| C14 | **The resistor divider's own current is absent from every budget.** | 14300 + 931 = **15.231 kΩ across 12 V = 0.79–0.95 mA continuous**, straight off the battery, bypassing the buck. It is the **largest single term in the V2 budget** and it was invisible. Every V2 number below is re-derived. |
| C15 | "10 vehicles × 48 samples/day × ~80 B ≈ 1.4 MB/year" (stated twice) | **1.4 MB/vehicle/year ⇒ ~14 MB/year for 10 vehicles.** Off by 10×. Conclusion ("not a big-data problem") is unchanged and in fact still holds at 100 vehicles |
| C16 | Device flash "~2 KB/day" vs DB row "~80 B" | Contradiction: 48 × 80 B = 3.84 KB/day. Either the on-device packed record is ~40 B (and the 500-day figure holds in 1 MB) or the flash figure halves to ~260 days. Reconciled below with an explicit packed-record budget |
| C17 | `crank_waveforms.v_blob ≤ 2 KB` | 8 kSPS × 3 s = **24,000 samples/channel**. 2 KB = 0.68 bits/sample — not achievable. Corrected to a **300 ms stored window** (2400 samples ≈ 1.2–1.8 KB/channel) or a **10–25 KB/channel** full-burst budget |
| C18 | Worked example: "η 0.5 → 0.083 mW/V ÷12" | Garbled notation (the result was right). Now: 1.0 mW ÷ 0.5 = 2.0 mW drawn at 12 V ⇒ 0.167 mA |
| C19 | Worked example sums stated as 0.89 mA | The listed terms sum to **0.903 mA**; and with C14 the corrected total is **1.57 mA** |
| C20 | §1.2 states η = 0.85–0.88, but the deep-sleep and worst-case rows are computed at η ≈ 0.75 | Made explicit: 0.87 for the tens-of-mA rows, 0.75 for the ~20 mA rows, 0.5 for sub-mA. Not wrong — undocumented |
| C21 | "crank dip is a 2.6 V swing" | The table in the same section shows 12.6 → 9.0 V = **3.6 V**. Reconciled |

**SQL/schema defects (would fail or misbehave in review):**

| # | Defect |
|---|---|
| C22 | `alert_deliveries` has `UNIQUE (alert_id, channel, target_user_id, notify_round)` but **`notify_round` is never declared**, and §4.1 states the key as the 3-column form. Column added and the two reconciled |
| C23 | **`telemetry_samples` cannot be `PARTITION BY RANGE (ts_ms)` as written.** Postgres requires every unique/primary key on a partitioned table to include all partition key columns — `PRIMARY KEY (id)` and `UNIQUE (device_id, device_seq)` both violate this. And including `ts_ms` in the dedup key destroys the idempotency guarantee, which §5.3 then actively attacks by retroactively drift-correcting `ts_ms` |
| C24 | **§5.1 rule 5 ("telemetry is immutable") directly contradicts §5.3's retroactive drift correction of `ts_ms`.** You cannot both `ON CONFLICT DO NOTHING` forever and rewrite timestamps after the fact. Resolved by stamping exactly once, on the device, before first transmission |
| C25 | `private.my_role(org_id) >= 'manager'` is a **lexicographic text comparison**: `'viewer' > 'owner' > 'manager' > 'driver'`. `>= 'manager'` grants **viewer** and denies **driver**. A privilege bug that reads as correct. Replaced with an integer rank |
| C26 | `alert_rules UNIQUE (org_id, vehicle_id, rule_key)` and `notification_targets UNIQUE (org_id, vehicle_id, user_id)` — `vehicle_id` is nullable and **NULLs are distinct in unique indexes in both Postgres (<15 default) and SQLite**, so unlimited duplicate org-wide defaults can be inserted. Fixed |
| C27 | `CREATE TABLE telemetry_daily ( /* comment only */ );` — **not valid SQL** in either engine |
| C28 | **`server_seq` as a change-feed cursor is unsafe under concurrency.** Sequence values are handed out *before* commit, so a slow transaction holding a low `server_seq` can commit after a fast one with a higher value; a puller that advances past the high value permanently skips the low row. Mitigation added |
| C29 | BRIN on `ts_ms` assumes physical order correlates with time. Sync inserts arrive batched per device after arbitrary offline gaps, so correlation will be poor and BRIN near-useless. Noted |
| C30 | `crank_events.v_min_trustworthy` defaults to `1` while §2.3 establishes that non-armed wake latency is 100–300 ms — i.e. **every non-armed capture fails the `> 80 ms` test.** Default flipped to computed-at-insert |
| C31 | `alerts UNIQUE (dedup_key)` with a week-bucketed key (`…:2026-W34`) means an **acked** alert that clears and legitimately re-fires in the same week cannot be raised again — in tension with §4.3's "Ack is terminal for this occurrence… until the condition clears and re-fires" |
| C32 | `device_assignments` is the only syncable table missing `deleted_at_ms` |

**Overstated confidence, corrected to what the source actually says:**

| # | |
|---|---|
| C33 | **The BLE citation does not support the number it is cited for.** The Hubble guide does exist, but it reports advertising at ~3–8 mA (100 ms interval) and ~0.5–1.5 mA (1000 ms interval) *with light sleep enabled*, and identifies the ~100 mA idle baseline as the power-management-disabled case. So "~70 mA BLE advertising" is the **PM-disabled worst case**, not "BLE advertising." §1.5's claim that always-on BLE is "the single most expensive thing we would choose to do" is only true if you ship with power management off |
| C34 | ESP32 wake-to-app latency "100–300 ms" is right for a default build but is **configurable** — `CONFIG_BOOTLOADER_SKIP_VALIDATE_IN_DEEP_SLEEP` removes the image-validation pass and typically brings it well under 100 ms. Added as a fourth mitigation |
| C35 | "Industry key-off target ~50 mA" is a **rule of thumb that varies by OEM** (commonly quoted 20–85 mA). Marked as such |
| C36 | `crank_weak` at 9.6 V is a **shop heuristic at ~21 °C**, not a standard. The formal reference is SAE J537 / BCI CCA: ≥7.2 V (1.2 V/cell) after 30 s at −18 °C. The "−0.4 V per 10 °C" compensation is invented — marked UNVERIFIED |
| C37 | `charging_fault` firing below 13.2 V will **false-positive on modern smart-charging / variable-voltage alternators** (start-stop, regenerative charge management), which deliberately drop to ~12.5 V. Gating added |
| C38 | ESP32-C6/-H2 "~45–60 µA average advertising" left as UNVERIFIED (it is entirely interval-dependent), **plus a correction the report missed: ESP32-H2 has no Wi-Fi at all** (802.15.4 + BLE only), so an H2 re-spin deletes architecture (c) |
| C39 | "Move to a bare WROOM-32D" — **-32E is the current production module**; -32D is legacy. Same silicon family, prefer -32E/-32UE for a new layout |
| C40 | 4 MB flash "holds ~500 days" assumes ~1 MB free. With dual OTA slots on a 4 MB part there is very little spare. Flagged as a partition-table decision, not a given |
| C41 | TS881 has **no internal reference and no internal hysteresis** — the external reference/feedback network is additional always-on current the 200 nA figure does not include |
| C42 | iOS caps **pending local notifications at 64**. The §3(a) "re-arm a scheduled `device_silent`" trick is safe at fleet-of-one scale but is a real ceiling for a fleet app scheduling per-vehicle |

**Verified correct, left unchanged:** every ESP32 datasheet figure (Wi-Fi TX 180–240 mA, Wi-Fi/BT RX 95–100 mA, BT/BLE TX 130 mA @ 0 dBm, modem-sleep 20–68 mA, light-sleep 0.8 mA, deep-sleep+ULP 150 µA, RTC-timer 10 µA, hibernation 5 µA); ADS131M02 high-resolution 6.2 mW / 2.07 mA and the 8.192/4.096/2.048 MHz CLKIN ladder; MAX40056 6 mA typ; LM1117 5 mA typ / 10 mA max; TPS7A02 25 nA; TS881 ~210 nA typ, 2 µs propagation; LM65625-Q1 3–65 V (70 V transient <100 ms), 2.5 A; the divider ratio 0.0611 and all four tap voltages; the 32.768 kHz crystal requirement for BLE modem sleep alongside light sleep; the iOS/Android notification capability matrix; all ESP-IDF API names (`esp_wifi_scan_start`, `gpio_deep_sleep_hold_en`, `RTC_IRAM_ATTR` wake stub, ext0/ext1, GPIO4 = RTC_GPIO10, ADC1 RTC GPIOs 34/35/36/39); Supabase Pro at $25/mo; Expo push free; `expo-notifications`; UUIDv7 (RFC 9562).

---

**Recommendation up front:** build **(b) local-first + cloud sync on Supabase**, with the device **BLE-only** and **(c) device-to-cloud demoted to an opportunistic accelerator**, not the transport of record. That choice is forced by the power arithmetic, not by taste — and the arithmetic also says **the board as drawn cannot ship**. A monitor that leaves the ESP32 in deep sleep on the current hardware still draws **~14 mA** and eats **84 % of a 60 Ah battery's usable reserve in a 30-day park** (it outright causes a no-start on a 45 Ah battery at day 27). The ESP32 is not the problem. Two LM1117s, a 6 mA current-sense amp, and — newly identified — **a 15.2 kΩ resistor divider nobody budgeted** are.

---

## 1. THE POWER BUDGET — the arithmetic that drives everything

### 1.1 Measured/datasheet load inventory

> **CORRECTION (2026-10-01, audit W2-010): the voltage-divider figures at the marked place below describe a divider the board does not have.** As built: R4 = 14.0 k (LCSC C2692774), R5 = 1 k, and R6 = 931 ohm sits on AIN1N to balance the source impedance - it is **not** part of the divider. The ratio is 15.000 (1/15) and `kVoltageScale` = 15.0828 once the ADC's PGA loading is included (`VoltScale.h` in the firmware repo). The 14.3 k pairing, the 931/(14300+931) = 0.06113 ratio and the 19.6 V full scale are about 8.3 % off the true 1/15 ratio (the real full scale is about 18 V) and must not seed V2 ULP wake thresholds or the per-unit calibration default. The divider's own current is 15.0 k across 12.6 V = 0.84 mA (0.80 mA at 12.0 V), about 1.5 % below the 0.83 mA figure quoted here, so that budget line survives. The text below is left as originally written; do not re-derive anything from it.

| Load | Rail | Current | Source |
|---|---|---|---|
| ESP32 Wi-Fi TX (802.11b, +19.5 dBm) | 3V3 | 240 mA typ (190 mA 11g, 180 mA 11n) | ESP32 datasheet Table 5-4 |
| ESP32 Wi-Fi RX / associated | 3V3 | 95–100 mA | same |
| ESP32 modem-sleep (assoc., DTIM) | 3V3 | 20–68 mA (30–68 at 240 MHz dual-core; 20–31 at 80 MHz) | same, Table 5-2 |
| ESP32 light-sleep | 3V3 | 0.8 mA | same |
| ESP32 deep-sleep (RTC timer + RTC mem) | 3V3 | 10 µA | same |
| ESP32 deep-sleep + **ULP powered on** | 3V3 | **150 µA** (ULP *sensor-monitored pattern*: 100 µA @ 1 % duty) | same |
| ESP32 hibernation (RTC timer only) | 3V3 | 5 µA | same |
| ESP32 power-off (CHIP_PU low) | 3V3 | 1 µA | same |
| ESP32 BT/BLE TX @ 0 dBm | 3V3 | **130 mA typ** | same, Table 5-4 |
| ESP32 BT/BLE RX | 3V3 | 95–100 mA | same |
| ESP32 BLE advertising, **power management DISABLED** | 3V3 | **~70–100 mA** (this is the *idle baseline*, not an advertising cost) | Hubble measurements — see §1.5 |
| ESP32 BLE advertising, **light sleep enabled** | 3V3 | ~3–8 mA @ 100 ms interval · **~0.5–1.5 mA @ 1000 ms interval** | same |
| **ADS131M02**, high-resolution (8.192 MHz CLKIN) | 3V3_ANA | 6.2 mW ⇒ **2.07 mA** (IAVDD 1.8 + IDVDD 0.27) | TI ADS131M02 datasheet §5.5 |
| ADS131M02, low-power (4.096 MHz) | 3V3_ANA | 3.4 mW ⇒ 1.14 mA | same |
| ADS131M02, very-low-power (2.048 MHz) | 3V3_ANA | **1.9 mW ⇒ 0.65 mA** | same |
| ADS131M02, **current-detect mode** | 3V3_ANA | **1.8 mW ⇒ 0.60 mA** | same |
| ADS131M02, **STANDBY** | 3V3_ANA | **3.9 µW ⇒ ~1.3 µA** | same |
| **MAX40056U** | 3V3_ANA | **6 mA typ** (max UNVERIFIED — ADI's page confirms 6 mA; the 9 mA max figure could not be re-confirmed from the extracted table) | ADI MAX40056F/T/U datasheet |
| P3T1755 temp sensor | 3V3 | ~50 µA active *(UNVERIFIED — order-of-magnitude estimate)* / **0.2 µA shutdown** | NXP P3T1755 |
| **LM1117-3.3 quiescent — ×2** | — | **5 mA typ, 10 mA max each** | TI LM1117 datasheet |
| DevKitC overhead (AMS1117 + CP2102N + power LED) | 5V/3V3 | ~5–10 mA | board-vs-chip caveat |
| LM65625-Q1 quiescent, no switching | 12V | **2.1 µA** (fixed 3.3 V, BIAS from output, Auto Mode; 2.5 µA adjustable; 0.85 µA shutdown) | TI SNVSCH2A |
| ⚠️ **Battery divider R = 14300 + 931 = 15.231 kΩ** | **12V direct** | **0.79 mA @ 12.0 V · 0.83 mA @ 12.6 V · 0.95 mA @ 14.4 V** | schematic, previously unbudgeted |

**Read that table again.** With the ESP32 in deep sleep at 10 µA, the rest of the board is still burning **~18 mA on the 5 V rail plus 0.83 mA straight off the battery**. Four of the five biggest consumers in the parked state are not the MCU, and one of them is a pair of resistors.

**Free win available today, no board spin:** the ADS131M02 has a **STANDBY mode at 1.3 µA**. If firmware currently leaves it converting, commanding STANDBY before deep sleep removes 2.07 mA of the as-built parked draw for the cost of one SPI write.

### 1.2 The conversion chain (do not skip this — it cuts the 5 V numbers in half, and does *not* apply to the divider)

Most of the board hangs off 12 V → LM65625-Q1 buck → 5 V → LDO → 3.3 V. An LDO passes load current unchanged, so 3V3 load current appears 1:1 at 5 V. The **buck**, however, trades voltage for current:

```
I_12V  =  (5 V × I_5V) / (η_buck × 12 V)  +  I_q_buck(2.1 µA)  +  I_divider(≈0.83 mA)
```

η ≈ 0.85–0.88 at tens of mA, ~0.75 in the 20–40 mA range, and degrades toward ~0.5 in PFM at sub-mA loads. **Efficiency used per row is now stated explicitly** rather than left implicit: 0.87 for the ≥100 mA rows, 0.75 for the ~20–40 mA rows, 0.50 for the sub-mA rows. A 143 mA draw at 5 V is only ~68 mA at 12 V. People routinely forget this and over-estimate the drain by 2×.

⚠️ **The divider is not behind the buck.** It sits across the raw battery, so its ~0.83 mA is added *after* the conversion, at full weight. This is why it dominates once the LDOs are fixed.

### 1.3 Days-to-no-start

> **ESTIMATES, NOT MEASUREMENTS (banner dated 2026-10-01, audit W2-124).** Every current in this table is a datasheet-model figure (rows built from the conversion chain in 1.2). No WiFi firmware has ever run on a board, so none of the WiFi rows was measured. The only measured WiFi figures in the project are three image sizes from probe builds: against the 1.5 MiB (1,572,864 B) app slot, WiFi alone is 1,718,637 B (109.3 %) and WiFi + TLS + HTTPClient is 1,887,965 B (1.80 MiB, 120.0 %), so device WiFi does not fit a 4 MB module. `OPEN_WORK.md` section G quotes a different set of average currents (120 mA associated, 13 mA BLE-only) on a different basis; the two sets disagree and neither is a measurement. The conclusion that continuous association is not viable (days to no-start against a 12 Ah reserve) holds under both.

Design case: **60 Ah battery, 20 % usable before no-start ⇒ 12 Ah reserve** (the 20 % is the *cold* assumption — a warm battery cranks down further, a cold one doesn't; design against cold). Bracket rows for 45 Ah (9 Ah) and 70 Ah (14 Ah) where it changes the verdict. The benchmark event is **a 30-day airport park**, and the harder real case is the car that only gets driven on Sundays.

| Mode | I @ 5 V | η | + divider | **I @ 12 V** | **Days to no-start (12 Ah)** | 30-day park | Verdict |
|---|---|---|---|---|---|---|---|
| Wi-Fi associated 24/7, board as built | 143 mA | 0.87 | +0.83 | **69 mA** | **7.3 d** (45 Ah: 5.4 d) | 50 Ah — dead in a week | **Disqualified** |
| BLE advertising 24/7, **PM disabled**, board as built | 70 mA | 0.87 | +0.83 | **34.4 mA** | **14.5 d** | 25 Ah — dead | **Disqualified** |
| ESP32 **deep sleep**, rest of board as built, ADS running | 25.8 mA | 0.75 | +0.83 | **15.2 mA** | **33 d** | **10.9 Ah = 91 % of reserve** | **45 Ah: no-start at day 27** |
| Same, but ADS commanded to STANDBY (firmware only) | 23.7 mA | 0.75 | +0.83 | **14.0 mA** | **36 d** | 10.1 Ah = 84 % | Still fails |
| Same, worst-case Iq (LDOs 10 mA ea., MAX40056 9 mA) | 41.3 mA | 0.75 | +0.83 | **23.8 mA** | **21 d** | 17.1 Ah | Fails outright |
| **V2 HW, recommended duty cycle, divider AS DRAWN** | — | — | +0.83 | **1.57 mA** | **318 d** | **1.13 Ah = 9.4 %** | **Ships** |
| **V2 HW + high-Z/buffered divider** | — | — | +0.008 | **0.75 mA** | **667 d** | 0.54 Ah = 4.5 % | **Ship this** |
| V2 HW + high-Z divider + 32.768 kHz xtal (BLE modem sleep) | — | — | +0.008 | **0.30 mA** | **1667 d** | 0.22 Ah | Better |
| V2 HW floor (sleep only, nothing scheduled, high-Z divider) | 0.175 mA | 0.50 | +0.008 | **0.156 mA** | **3200 d (8.8 y)** | 0.11 Ah | Self-discharge-limited long before this |

Worked example for the recommended row, so the number is auditable:

```
baseline sleep (ULP 150µA + temp shutdown 0.2µA + 2× TPS7A02 0.05µA
                + ADS standby 1.3µA + board leakage 20µA)
   = 0.175 mA @5V → 0.875 mW → η 0.5 → 1.75 mW drawn at 12 V
                              ⇒ 1.75/12 = 0.146 mA, + 2.1 µA buck Iq   = 0.148 mA
OCV wake:   3 s / 1800 s @ 23.6 mA(12V)                                = 0.039 mA
crank arm + capture: 6×60 s armed @5.3 mA + 6×10 s @23.6 mA            = 0.038 mA
BLE adv:    1280 s/day @ 33.5 mA(12V), i.e. 1.48 % duty                = 0.500 mA
Wi-Fi burst: 20 s/day @ 69 mA(12V)                                     = 0.016 mA  ← essentially free
                                                          subtotal       0.741 mA
DIVIDER, as drawn, continuous, not behind the buck                     = 0.830 mA  ← LARGEST LINE ITEM
                                                             TOTAL       1.571 mA
```

⚠️ **The divider is now the biggest line item in the whole V2 budget.** It is bigger than BLE. Fixing it is cheaper than fixing BLE (see hardware item #4a).

The BLE line remains budgeted at the **pessimistic PM-disabled-ish** value of 0.50 mA. If light sleep + a 32.768 kHz crystal work as documented, the measured range for 1 s advertising intervals is 0.5–1.5 mA **at 3.3 V**, i.e. roughly 0.25–0.7 mA at 12 V, and with slave latency far less. **Measure before spending the crystal** — see open question #4.

### 1.4 Our share of the parasitic budget

A commonly quoted key-off target is **~50 mA for the entire vehicle** — but this is **a rule of thumb, not a standard**; published OEM limits range roughly 20–85 mA and depend on the sleep state and how many modules are on the bus. Whatever the number, it is already spoken for by BCM/telematics/immobiliser, plus whatever aftermarket the owner has added (dashcam, alarm, OBD dongle). **An aftermarket accessory's defensible share is ≤ 2 mA (4 % of 50 mA); ≤ 5 mA is the absolute ceiling.**

- 0.75 mA (V2 with a fixed divider) = **1.5 %** of a 50 mA vehicle budget. Defensible next to a dashcam.
- 1.57 mA (V2 with the divider as drawn) = **3.1 %**. Still inside the target, but you have spent most of your headroom on two resistors.
- 14–15 mA = **~30 %** of the whole vehicle's allowance for one sensor. Indefensible, and it is what the current board does while "asleep."

### 1.5 What the arithmetic disqualifies — and what it *doesn't*

Four conclusions fall straight out:

1. **A persistent Wi-Fi association is dead.** Not because Wi-Fi is expensive per byte, but because *association* is a continuous ~69 mA. Architecture (c) cannot be the primary transport.
2. **A short Wi-Fi burst is nearly free.** 20 s/day = 0.016 mA. Even **hourly** bursts cost 0.38 mA. So (c) is not *banned* — it is demoted from "the transport" to "an accelerator we enable when a known BSSID is in range." That distinction is the whole design.
3. **Always-discoverable BLE is expensive only if you ship with power management off.** ⚠️ **This is where the original report overstated its case.** The cited measurements show that the ~70–100 mA figure is the **PM-disabled idle baseline**, and that enabling light sleep collapses it: ~3–8 mA at a 100 ms advertising interval, **~0.5–1.5 mA at 1000 ms**, and ~0.05–0.2 mA in a connection at 1000 ms interval with slave latency 4. Classic ESP32 BLE is not *inherently* high-power; a default ESP-IDF build with `CONFIG_PM_ENABLE` off is. Duty-cycle it *and* turn on power management — and note that on classic ESP32, light sleep alongside BLE requires the external 32.768 kHz crystal (item #4).
4. **The divider is a design defect, not a rounding error.** 0.83 mA continuous is more than the entire recommended duty cycle of everything else combined. It was invisible because it is passive.

### 1.6 Hardware changes required before ship (V2 ask list, priority order)

| # | Change | Saves | Why |
|---|---|---|---|
| 0 | **Firmware only, ship today: command the ADS131M02 to STANDBY before deep sleep** | **2.07 mA → 1.3 µA** | Costs one SPI write. Confirmed 3.9 µW standby. Do this before the board spin |
| 1 | **Replace both LM1117s** with low-Iq LDOs. On the 5 V rail: **TPS7A02** (25 nA Iq, 3 nA shutdown, 200 mA, **Vin 1.5–6.0 V — cannot be fed from 12 V**). If you want a 12 V-direct path: **TPS7B81-Q1** (40 V in, 150 mA, **2.7 µA typ / 4.5 µA max**). Avoid TLV767-Q1 for the sleep path — its Iq is **50 µA**, ~18× the TPS7B81-Q1 | **10–20 mA → <0.1 mA** | Single biggest *active* win. Nothing else matters until this is done |
| 2 | **Load-switch the +3V3_ANA rail** (or drive the analog LDO's EN from an RTC GPIO with `gpio_deep_sleep_hold_en`) | **~8 mA** whenever not measuring | ✅ **Now confirmed mandatory:** the MAX40056's 8-pin µMAX/WLP pinout (RS+, COP, VDD, OUT, RS−, CIP, GND, REF) has **no EN or SHDN pin**. The rail must be cut externally. This closes open question #3 |
| 3 | **Move off the DevKitC to a bare module on the PCB — specify ESP32-WROOM-32E (or -32UE), not -32D** (-32D is legacy; -32E is the current production part, pin-compatible, same silicon family) | **5–10 mA** | Deletes a third LDO, the CP2102N and the power LED |
| **4a** | ⚠️ **NEW — Fix the battery divider.** Options, in order of preference: (a) **raise the divider impedance ~100×** (1.43 MΩ + 93.1 kΩ, same ratio, ~8 µA) **and add a low-Iq buffer** — required, because the ADS131M02's input impedance is only **330 kΩ at gains 1/2/4** and would load a 93.1 kΩ lower leg by ~22 %; (b) keep the divider high-Z and **run the ADS at gain ≥ 8, where input impedance is ≥ 1 MΩ** — cheapest, but costs you input range; (c) **switch the divider** with a small FET and accept that it is only live during sample windows — but this **kills the always-on ULP/comparator crank trigger**, so it is incompatible with items 5/#2's wake story | **0.83 mA → ~0.01 mA** | **The largest single term in the V2 budget.** Cheaper than the crystal and saves more |
| 4b | **Add a 32.768 kHz crystal** | BLE 0.50 → ~0.055 mA *(UNVERIFIED — measure)* | Required for **BLE modem sleep alongside light sleep** on classic ESP32. Configure `CONFIG_BTDM_CTRL_LPCLK_SEL_EXT_32K_XTAL` (the BTDM controller symbol; the `BT_CTRL_*` spelling is the C3/S3 naming). ⚠️ **ESP-IDF silently falls back to the main XTAL if the crystal is not detected at BLE init — and with the main XTAL, light sleep cannot be used at all.** Also fixes RTC drift (the internal 150 kHz RC drifts several % and is strongly temperature-dependent), which corrupts inter-sync timestamps. ~$0.30 |
| 5 | **Single-ended tap of the (now high-Z, buffered) battery divider → an ADC1/RTC GPIO (34/35/36/39)**, or a nanopower comparator (TS881, **~210 nA typ**, 0.85–5.5 V supply, **2 µs** propagation) → ext0. ⚠️ TS881 has **no internal reference and no internal hysteresis** — budget the external reference/feedback network's current too | enables §2 | Without a wake source we can only wake on a timer, and we miss every crank |
| 6 | **Self-preservation cutoff**: voltage supervisor + P-FET that hard-disconnects the monitor below ~11.6 V | product-saving | *A battery monitor that causes a no-start is the worst failure this product can have.* Non-negotiable; firmware alone is not a sufficient backstop |
| 7 | 12 V input protection: reverse-polarity FET + TVS for **ISO 16750-2 load dump (Test A/B — the pulses formerly called ISO 7637-2 5a/5b)** | survival | LM65625-Q1 is rated 3–65 V with a **70 V transient <100 ms**. ⚠️ **Unsuppressed load dump on a 12 V system reaches US ≈ 101 V for up to 400 ms, minimum 10 pulses** — well past both the 65 V rating and the 70 V/100 ms transient allowance. The TVS is not optional |
| 8 | (V3) Dedicated coulomb-counter IC. ⚠️ **Use LTC2944** (3.6–60 V, chemistry-agnostic 14-bit ΔΣ measuring charge, voltage, current and temperature — it can sit directly on the 12 V rail). **Do NOT use MAX17261** — ModelGauge m5 EZ is a **Li-ion/LiFePO4** model and does not apply to a lead-acid SLI battery | enables true SoC | See §2.4 — the only way to integrate current while the MCU sleeps |

Items 0–4a alone take the parked draw from ~15 mA to ~0.16 mA. **They are the project.**

---

## 2. DUTY-CYCLE AND WAKE ARCHITECTURE

### 2.1 State machine

```
                    ┌──────────────────────────────────────────┐
                    │  SLEEP (default, 99 % of life)           │
                    │  ESP32 deep-sleep + ULP FSM              │
                    │  ADS in STANDBY, analog rail OFF,        │
                    │  radios OFF                              │
                    │  0.148 mA @12V  (+0.83 if divider unfixed)│
                    └───┬───────────┬───────────┬──────────────┘
       RTC timer 30 min │           │ ULP: ΔV step / V > 13.2 V │ RTC timer 6 h
                        ▼           ▼                           ▼
                 ┌────────────┐ ┌──────────────┐        ┌──────────────┐
                 │ OCV SAMPLE │ │ ARMED (60 s) │        │ UPLINK       │
                 │ 3 s        │ │ ESP32 light- │        │ scan stored  │
                 │ analog on, │ │ sleep, ADS   │        │ BSSID+chan;  │
                 │ 1 sample,  │ │ free-running │        │ if hit burst │
                 │ log, sleep │ │ 5.3 mA       │        │ 20 s else    │
                 └────────────┘ └──┬────────┬──┘        │ sleep        │
                                   │        │ V > 13.2 V sustained     │
                          crank    │        ▼           └──────────────┘
                          detected │  ┌─────────────────────────────┐
                                   ▼  │ DRIVE                       │
                        ┌─────────────┤ full rate logging @ 1 Hz    │
                        │ CRANK BURST │ + BLE advertising (user is  │
                        │ 8 kSPS × 3 s│   present by definition)    │
                        │ then 10 s   │ exits on V < 13.0 V for 30 s│
                        │ recovery    └─────────────────────────────┘
                        └─────────────┘
                                   │
                        ┌──────────▼──────────────────────────────┐
                        │ LOW-BATTERY HIBERNATE  (V_rest < 12.0)  │
                        │ 1 wake / 6 h, no BLE, no Wi-Fi, flag set │
                        │ V_rest < 11.6 → hibernation, ULP only,   │
                        │ wake only on V > 13.0 (alternator)       │
                        └──────────────────────────────────────────┘
```

*(Threshold reconciled: the ULP's "engine running" wake is **13.2 V**, matching the ARMED→DRIVE transition and `charging_fault`'s lower bound. The original diagram used 12.9 V here and 13.2 V two boxes later.)*

### 2.2 Wake sources — what actually works

⚠️ **Correction to the original report.** It stated flatly that "the ADS131M02 cannot be the wake source — it has no threshold comparator or alarm output; DRDY is just a data-ready pulse." **That is false.** The datasheet documents **Current-Detect Mode** (§8.4.6): a special low-power mode, enterable only from standby via a short negative pulse on `SYNC/RESET`, in which the device collects a configurable number of samples at a nominal **2.7 kSPS** and compares their absolute value against a programmable 24-bit threshold (`CD_THRSH[23:0]` in `THRSHLD_MSB`/`THRSHLD_LSB`). `CD_LEN[2:0]` sets the measurement length (128 to 3584 samples), `CD_NUM[2:0]` sets how many must exceed the threshold, and `CD_ALLCH` selects any-channel vs. all-channels. On detection **the host is notified by a DRDY falling edge** and the device returns to standby. It runs from an **internal oscillator with CLKIN stopped** (the datasheet explicitly says not to toggle CLKIN in this mode, to minimise power).

So the ADS *can* be a hardware wake source with built-in N-of-M debouncing. **The recommendation is unchanged, but for the correct reason: it costs 1.8 mW (~0.60 mA) in current-detect mode**, versus 150 µA for the ULP and ~210 nA for a TS881 — and using it for a *current* trigger also requires the MAX40056 (6 mA) to be alive, which is the real disqualifier. **The ADS is the instrument once we are awake; current-detect mode is a viable ARMED-state trigger; neither is the parking trigger.**

⚠️ **Second missed wake source: the MAX40056 has its own comparator.** Pin 2 `COP` is an *active-low push-pull comparator output* ("output low indicates fault condition") and pin 7 `CIP` is the *comparator input / overcurrent threshold input*. Routed to an RTC GPIO, `COP` gives a hardware overcurrent trip — ideal for catching starter inrush during ARMED, and for a hardware-backed parasitic-drain threshold. It costs the MAX40056's 6 mA, so again: **useful awake, useless parked.**

Route `DRDY→GPIO4` stays exactly as drawn — GPIO4 is RTC_GPIO10 so it is ext0/ext1-capable, which is what makes both the ARMED-state DRDY path and current-detect notification usable.

Available wake sources on classic ESP32: `ext0` (one RTC GPIO, level), `ext1` (several RTC GPIOs, any-high / all-low), RTC timer, touch, UART, and the **ULP FSM**.

> **CORRECTION (2026-10-01, audit W2-010): the voltage-divider figures at the marked place below describe a divider the board does not have.** As built: R4 = 14.0 k (LCSC C2692774), R5 = 1 k, and R6 = 931 ohm sits on AIN1N to balance the source impedance - it is **not** part of the divider. The ratio is 15.000 (1/15) and `kVoltageScale` = 15.0828 once the ADC's PGA loading is included (`VoltScale.h` in the firmware repo). The 14.3 k pairing, the 931/(14300+931) = 0.06113 ratio and the 19.6 V full scale are about 8.3 % off the true 1/15 ratio (the real full scale is about 18 V) and must not seed V2 ULP wake thresholds or the per-unit calibration default. The divider's own current is 15.0 k across 12.6 V = 0.84 mA (0.80 mA at 12.0 V), about 1.5 % below the 0.83 mA figure quoted here, so that budget line survives. The text below is left as originally written; do not re-derive anything from it.

**Recommended: ULP FSM + SAR ADC1 (V1, firmware-only) → nanopower comparator on ext0 (V2, better).**

The ULP polls a single-ended tap of the divider at ~4 Hz, compares against thresholds held in RTC slow memory, and wakes the SoC on a crossing — at **150 µA** with both Xtensa cores off (the datasheet's "ULP sensor-monitored pattern" figure of **100 µA @ 1 % duty** is the closer match for a 4 Hz poll; 150 µA is the conservative continuous-ULP number and is what is budgeted). Sanity-check the levels against the confirmed divider ratio 931/(14300+931) = **0.06113**:

| Battery | Tap voltage | Note |
|---|---|---|
| 14.4 V (charging) | 0.880 V | |
| 12.6–12.8 V (rested, full, flooded) | 0.770–0.782 V | AGM full-charge rest is **12.8–13.0 V** ⇒ 0.782–0.795 V |
| 12.2 V (rested, ~50 %) | 0.746 V | ⚠️ **corrected** |
| **12.0 V (rested, ~25 %)** | 0.734 V | ⚠️ **corrected — was labelled ~50 %.** Matches §4.2's `soc_critical` (≤25 % **or** <12.0 V), which the old table contradicted |
| 9.0 V (crank dip) | 0.550 V | |

⚠️ **Attenuation corrected: ESP32 ADC1 at 6 dB has a full scale of ≈2.2 V, with an ESP-IDF *suggested* input range of 150–1750 mV — not "0–1.35 V."** The 0.55–0.88 V working band sits comfortably inside it. If you want the finest LSB for this band, **2.5 dB (≈1.5 V full scale, suggested 100–1250 mV) is the tighter fit** and is what I would set.

eFuse-calibrated, 16× averaged, the SAR is good to roughly ±20 mV at the pin = **±0.33 V at the battery** *(±20 mV is a working estimate, UNVERIFIED as a spec — ESP32 ADC accuracy is notoriously part- and attenuation-dependent; measure per unit)*. Far too coarse for a reported measurement, but entirely sufficient to distinguish *engine running* (>13.2 V) from *parked* (<12.8 V), and a crank dip from 12.6 V rested to 9.0 V is a **3.6 V swing = 220 mV at the pin** *(the original text said "2.6 V / 160 mV", which does not match its own table)* that no amount of SAR sloppiness will hide. **The ULP decides; the ADS131M02 measures.** Never report a ULP number to the user.

A TS881 with external hysteresis into `ext0` is strictly better in V2: **~210 nA typ** instead of 150 µA, **2 µs** propagation delay, 0.85–5.5 V supply, and no ULP assembly to maintain. ⚠️ Budget the external reference and feedback network separately — the TS881 has **neither an internal reference nor internal hysteresis**, so the resistor network you add around it is additional always-on current (keep it ≥1 MΩ, or you will have re-created the divider problem). Keep the ULP path as the fallback so V1 needs no board spin beyond the divider tap.

### 2.3 The crank-capture latency problem (and why "arming" is the answer)

A crank lasts 300–800 ms *(typical; varies with engine, temperature and starter — treat as a design range, not a constant)*. Deep-sleep wake to running application code on ESP32 is **100–300 ms** in a default build (ROM bootloader + second-stage bootloader image validation + app init). The ADS131M02 then needs to leave standby and settle — its sinc3 filter needs ~3 conversions, ≈750 µs at 4 kSPS, negligible by comparison. Net: waking *on* the crank means you start sampling 150–400 ms in. **You will capture the recovery slope and probably miss the minimum.**

Four mitigations, use all of them:

1. **Pre-arm.** The ULP watches for the *load step* that precedes cranking — door open / dome light / ignition-to-ACC pulls the rail down 100–300 mV *(magnitude is vehicle-dependent; calibrate per install)*. On any step, enter ARMED for 60 s: analog rail on, ADS free-running at 8 kSPS into a circular DMA buffer, ESP32 in **light-sleep** (0.8 mA). When the crank fires, the buffer already contains the pre-trigger. Cost: 6 arms/day × 60 s at 5.3 mA(12V) = **0.022 mA**. Arming is cheap; buy it.
2. **Shorten the wake path.** ⚠️ *(new)* Set **`CONFIG_BOOTLOADER_SKIP_VALIDATE_IN_DEEP_SLEEP`** — image validation is the dominant term in the 100–300 ms figure, and skipping it on a deep-sleep wake typically brings the path well under 100 ms. Cheap, firmware-only, and it directly moves the `capture_lag_ms` distribution.
3. **Deep-sleep wake stub.** Put a minimal capture routine in RTC-fast memory (`RTC_IRAM_ATTR`, installed via `esp_set_deep_sleep_wake_stub`) that runs in tens of µs, before the bootloader, purely to assert the analog-rail enable and kick the ADS. Cuts the miss window substantially even without arming.
4. **Accept the plateau.** For internal-resistance purposes the *recovery* slope and the loaded plateau are more repeatable than the instantaneous minimum anyway — the minimum is dominated by starter inrush and cable inductance. Record `v_min` as a quality-flagged field, and compute `r_internal` from the plateau ΔV/ΔI. Store `capture_lag_ms` on every crank event so the analysis layer knows whether the minimum is trustworthy.

⚠️ **Consequence for the schema:** since the non-armed wake path is 100–300 ms and the trustworthiness threshold is 80 ms, `v_min_trustworthy` **must default to 0**, not 1. Only armed captures (which carry a *negative* `t0_offset_ms` from the pre-trigger ring) should ever set it to 1. The original DDL had this backwards and would have silently blessed every missed minimum.

This is exactly what the simultaneous-sampling ADS131M02 buys you and a muxed ADC could not: V and I sampled at the same instant, so ΔV/ΔI has no phase error during a 500 A transient. Do not undermine it by computing IR across samples from different bursts.

### 2.4 The coulomb-counting problem — say this out loud now, not at integration

**True coulomb counting is incompatible with the power budget.** You cannot both sleep and integrate current; a 30-minute sampled current reading tells you nothing about the 1799 seconds you weren't looking. Therefore:

- **SoC comes primarily from rested OCV**, temperature-compensated, and requires ≥ 4 h rest (**6–24 h is the range the reference tables are actually specified over**, at ~25 °C / 77–80 °F). Every sample carries `rest_seconds`; only samples above the threshold feed the OCV→SoC curve, and the app must show SoC as *stale* with an age when no rested sample exists.
- ⚠️ **The OCV→SoC curve is chemistry-specific and manufacturer-variable.** Flooded ≈ 12.6–12.8 V full / 12.2 V half / 12.0 V quarter; **AGM sits 0.2–0.3 V higher** (12.8–13.0 V full). EFB and gel differ again. This is why `batteries.chemistry` is a first-class column — a single hardcoded curve will systematically mis-report every AGM in the fleet, and AGM is now the default in most start-stop vehicles.
- **Coulomb counting is a correction term only**, accumulated *within* awake windows (drives, armed windows) and shipped as a delta. It is computed **on the device at full rate** — never derived on the phone from sparse samples.
- **Parasitic drain** is a *sampled* measurement, not a continuous one: wake at T+45 min after `drive_end` (module-sleep settling), enable analog, allow the MAX40056 chopper to settle, sample 200 ms, sleep. Repeat 3× across the night. That is both cheaper and more honest than a continuous integral. (The MAX40056's `COP`/`CIP` comparator can also latch a hardware over-threshold event during these windows for free.)
- If the product later needs real Ah accounting, that is hardware item #8 — **LTC2944**, which integrates on the 12 V rail while the ESP32 sleeps. Design the schema so it can drop in (see `ah_in_c`/`ah_out_c` and `source` on the rollups). **Not MAX17261** — that is a Li-ion model.

### 2.5 Wi-Fi policy

Wi-Fi is only worth waking for if a known SSID is present. `esp_wifi_scan_start` for a passive scan costs ~100 mA for ~250 ms/channel; a targeted scan of the stored channel is ~120 ms *(both figures are working estimates — UNVERIFIED against measurement, and scan-time-per-channel is configurable via `wifi_scan_config_t`)*. Store the **BSSID + channel** at provisioning so the scan is a single-channel probe, not a full sweep. Schedule: once per 6 h while parked, plus immediately after `drive_end` (the car has just arrived somewhere — most likely home). If no known BSSID, go straight back to sleep; four failed scans a day cost well under 0.01 mA.

---

## 3. THE THREE ARCHITECTURES, HONESTLY

### (a) Local-only — phone + BLE + SQLite, local notifications

| | |
|---|---|
| **Delivers** | Full history. ⚠️ **Flash sizing corrected:** at 48 samples/day and a **packed ~40 B on-device record**, that is ~1.9 KB/day ⇒ ~500 days in a 1 MB data partition. At the 80 B figure used for the DB row it is ~3.8 KB/day ⇒ ~260 days. Pick one and put it in the record definition. **Also check the partition table**: a 4 MB module carrying two OTA app slots has very little spare — budget the data partition explicitly, drop to factory+single-OTA, or specify an 8 MB part. Live view. Crank history. Zero recurring cost, zero accounts, zero privacy surface. Best possible power story — device never runs Wi-Fi at all. |
| **Breaks** | **Fleet across people is impossible.** Phone lost = history lost. Second phone = second, divergent database. A notification can only fire based on data the phone has *already* seen. iOS background BLE (`bluetooth-central` + State Preservation & Restoration) will wake the app when the peripheral appears — but it is throttled, gives you a few seconds, and **does not fire at all if the user force-quits the app**. Android needs a foreground service (persistent notification) or `CompanionDeviceManager` (+ `CompanionDeviceService` / `REQUEST_COMPANION_RUN_IN_BACKGROUND` for presence-based wake on API 31+). |
| **Redeeming trick** | Local notifications can be *scheduled into the future*. On every sync the phone cancels and re-arms a "haven't heard from your car in 7 days" notification. So even `device_silent` works local-only. ⚠️ **Ceiling: iOS allows at most 64 pending local notification requests per app.** Fine for one vehicle; plan for it at fleet scale (schedule only the nearest N, re-arm on each sync). |
| **Cost** | $0/mo. |
| **Effort** | ~2 weeks. BLE GATT client, SQLite, notification scheduling. |
| **Demos** | **Best of the three.** Walk to the car, app connects, live gauge moves, crank the engine, IR appears. No network, no login, nothing to explain. |

### (b) Local-first + cloud sync (Supabase) — **RECOMMENDED**

| | |
|---|---|
| **Delivers** | Everything in (a), plus: true push notifications (server decides, app closed, phone in a pocket), fleet across vehicles *and* people, multi-device, backup, a web view later, and server-side alert evaluation that doesn't depend on the phone being opened. Device stays **BLE-only** — no device certificates, no MQTT broker, no cloud attack surface on a thing bolted to a car, no fleet-wide OTA risk. |
| **Breaks** | Still cannot notify about data nobody has collected — if the phone hasn't been near the car in 3 weeks, the server knows only that the device is silent (which is itself a valid, useful alert). Requires accounts, RLS, and a sync layer that must be got right (idempotency, cursors, clock skew — see §5.3, where the original design had two real defects). |
| **Cost** | Supabase Pro **$25/mo** covers this comfortably at small-to-mid scale. ⚠️ **Volume corrected:** 48 samples/day × ~80 B ≈ **1.4 MB/vehicle/year**, so 10 vehicles ≈ **14 MB/year** (the report divided by ten). Even at 500 vehicles that is ~0.7 GB/year. Push via Expo is free. |
| **Effort** | ~+2 weeks on top of (a) — and materially less for *this* developer, who already runs Postgres + Auth + RLS + Realtime + Edge Functions daily. The sync layer is the only genuinely new piece. |
| **Demos** | Same as (a), plus: hand a second phone to someone, they see the fleet. Kill the app, trigger a threshold, the push lands. That second demo is what sells a fleet product. |

### (c) Device-to-cloud (ESP32 → MQTT/HTTPS over Wi-Fi)

| | |
|---|---|
| **Delivers** | Alerts with no phone present — **but only when the car is within range of a provisioned Wi-Fi network.** For a garage-parked commuter car, that's most of the time. For a fleet in a yard with one AP, also fine. For anything else it is dead weight. |
| **Breaks** | The power arithmetic (§1.3) kills persistent association at ~69 mA / 7 days. Burst-only is affordable (0.016 mA/day at 1×/day; 0.38 mA at 1×/hour) — but bursts mean **latency measured in hours**, which removes the entire justification. You also inherit: device credential provisioning and rotation, a broker or an authenticated ingest endpoint, per-device rate limiting, firmware OTA (now safety-critical — a bad OTA bricks monitors on customers' cars), TLS on a 4 MB flash budget **that is already tight before you add a second OTA slot**, and the certificate-expiry class of outage. |
| **Cost** | Broker/ingest ~$10–40/mo *(order-of-magnitude, UNVERIFIED — depends entirely on provider)*, plus the ongoing cost of owning device identity. |
| **Effort** | ~+3–4 weeks and a permanent operational burden. |
| **Demos** | Weakly. "Watch this alert arrive with my phone in airplane mode" is a good 10 seconds — but it needs the demo car parked next to the demo AP, which is a fragile stage setup. |

### Verdict

**Build (b). Ship (a) first as its own milestone, because (a) is (b) minus the sync worker running against the same schema.** Add the (c) uplink as a *feature flag on the device* — an opportunistic 20 s burst when a known BSSID is in range, posting to a single authenticated Edge Function that writes into the exact same tables the phone writes to. It costs 0.016 mA/day, it is genuinely useful for the garage-parked case, and because it is an accelerator rather than the transport, nothing breaks when it never connects.

⚠️ **One part-selection caveat that changes this section:** if a V2 re-spin to a newer SoC is on the table (see open question #5), **ESP32-C6 keeps Wi-Fi 6 + BLE 5 + 802.15.4 and would preserve architecture (c). ESP32-H2 has no Wi-Fi at all** — it is BLE 5 + 802.15.4 only. Choosing H2 for its BLE power silently deletes (c) as an option forever. Decide that before the layout is frozen, not after.

**Phasing:**
- **v0.1** — schema (below) in SQLite only, BLE sync, local notifications, single user. Demoable.
- **v0.5** — turn on Supabase sync + Expo push + org/membership. Same tables, one new worker.
- **v1.0** — device Wi-Fi burst uplink, fleet views, sharing.

---

## 4. NOTIFICATION DELIVERY

### 4.1 When each channel can actually fire

| Channel | Fires when | Fails when |
|---|---|---|
| **Local notification** (`expo-notifications`, scheduled) | At a wall-clock time you chose, app open, backgrounded, or killed. Reliable on both platforms. | Content is frozen at schedule time. Cannot reflect anything the phone hasn't already synced. **iOS caps pending requests at 64.** |
| **Local notification** (immediate, on sync) | The instant the phone finishes a BLE sync. | Only when the app runs. |
| **iOS background BLE wake** | App is backgrounded, `bluetooth-central` background mode declared, State Preservation & Restoration configured, scanning **with a service-UUID filter** (an unfiltered background scan is not delivered). Gives a few seconds of runtime. | **User force-quit the app** → never (until device restart or manual relaunch). Also throttled by iOS, unpredictable cadence. Do not put a promise in the UI that depends on it. |
| **iOS `BGAppRefreshTask`** (`BGTaskScheduler`) | Opportunistically, more often for users who open the app regularly. | Never guaranteed. Useless for a safety-adjacent alert. |
| **Android foreground service / `CompanionDeviceManager`** | Reliably, at the cost of a persistent notification (or the companion-device association UX; `CompanionDeviceService` gives presence callbacks on API 31+). | OEM battery optimisers still kill it on some devices. |
| **Expo push (APNs/FCM)** | Whenever the **server** decides. App closed, phone locked, different phone, second user. | Requires (b). User can revoke permission. |

**Design consequence:** evaluate the same rules in **both** places against the same thresholds, and let each channel do what only it can.

- **Phone**, on every sync: evaluate → raise a **local** notification immediately (instant feedback, works offline) → re-arm the scheduled `device_silent` notification → push the data up.
- **Server** (`pg_cron`, hourly, exactly the `controls`-registry pattern): evaluate over uploaded data → raise **push**. This is the only path that reaches a fleet manager, a second phone, or a user whose app is closed.
- **Dedup across both** on `alerts.dedup_key`; `alert_deliveries` is the idempotency ledger, unique on **`(alert_id, channel, target_user_id, notify_round)`** — ⚠️ the original text stated the 3-column form in prose and the 4-column form in DDL, **and never declared `notify_round`**. It has to be 4 columns, because criticals re-notify up to 3 times and a 3-column key would block rounds 2 and 3. Column added below.

### 4.2 Alert rules — defaults, hysteresis, confirmation

Every rule is (fire threshold, clear threshold, N-of-M confirmation, minimum dwell). Two separated thresholds plus N-of-M is what stops flapping; a single threshold with a timer does not, because a value sitting on the line will oscillate.

⚠️ **Every threshold in this table is a product default, not a physical constant.** They are shipped as rows in `alert_rules` precisely so they can be tuned per fleet without a release. Where a number has a real standards basis, it is cited; where it does not, it is marked.

| key | Fire | Clear | Confirm | Sev | Default snooze | Notes |
|---|---|---|---|---|---|---|
| `soh_low` | SoH ≤ 70 % | SoH ≥ 75 % | 3 of last 5 estimates, spanning ≥ 7 d | warn | 30 d | Needs ≥ 3 crank events; suppress otherwise. *SoH thresholds are a product judgement, UNVERIFIED against any standard* |
| `soh_critical` | SoH ≤ 55 % | SoH ≥ 60 % | 3 of 5, ≥ 7 d | crit | 7 d | Re-notify daily ×3 unless acked |
| `soc_low` | rested SoC ≤ 40 % | ≥ 55 % | dwell ≥ 2 h | warn | 24 h | Requires `rest_seconds ≥ 4 h`. **Curve is per-`chemistry`** |
| `soc_critical` | rested SoC ≤ 25 % **or** V_rest < 12.0 V (flooded) / < 12.3 V (AGM) | ≥ 40 % | dwell ≥ 1 h | crit | 6 h | ✅ 12.0 V ≈ 25 % for flooded — this rule was right and §2.2's table was wrong. **AGM rests ~0.2–0.3 V higher, so a single 12.0 V constant under-reports AGM by ~25 points** |
| `crank_weak` | V_min < 9.6 V, temp-compensated | 3 consecutive cranks ≥ fire + 0.4 V | 2 of last 3 | warn | 7 d | Skip if `v_min_trustworthy = 0`. ⚠️ **9.6 V is a widely used shop heuristic at ~21 °C, not a standard.** The standards reference is SAE J537 / BCI CCA: **≥7.2 V (1.2 V/cell) after 30 s at −18 °C**. The "−0.4 V per 10 °C below 0 °C" compensation in the original is **invented — UNVERIFIED**; derive the curve from your own fleet data or from the battery maker's cold-crank spec before shipping it as a default |
| `crank_critical` | V_min < 8.5 V, same temp comp | as above | 2 of 3 | crit | 24 h | Note 8.5 V is still *above* the J537 30-second floor of 7.2 V, so a battery can fail this and still be within cold-crank spec on a cold morning. That is intentional (early warning), but say so in the UI copy |
| `parasitic_drain` | key-off I > 50 mA sustained ≥ 30 min, measured ≥ 45 min after `drive_end` | < 35 mA | 2 consecutive nights | warn | 14 d | The 45 min is module-sleep settling; without it every car looks broken. ⚠️ 50 mA is the **rule-of-thumb** whole-vehicle figure (OEM limits range ~20–85 mA) — make it per-vehicle configurable, and **remember our own monitor is inside the measurement** |
| `charging_fault` | engine-running V < 13.2 V or > 15.0 V for ≥ 60 s | 2 clean drives | 2 of last 3 drives | warn | 7 d | This is an alternator alert, not a battery alert — label it that way. ⚠️ **False-positive risk: vehicles with smart/variable-voltage charge management (start-stop, regenerative charging) deliberately drop below 13.2 V for extended periods.** Gate this rule behind a per-vehicle `smart_charging` flag, or require the low reading to persist across a whole drive with SoC also falling |
| `device_silent` | no sample for ≥ 7 d (fleet default 3 d) | any sample | — | info | 7 d | Server-side *and* phone-scheduled |
| `battery_age` | now − `installed_at` ≥ `warranty_months`, else ≥ 48 mo | never (ack only) | — | info | 90 d | 48 mo is a product default; real SLI service life varies 3–6 y and is strongly climate-dependent |
| `temp_extreme` | pack > 60 °C or < −25 °C | back inside band + 5 °C | dwell ≥ 10 min | info | 24 h | *Bands are a product judgement, UNVERIFIED* |

**Suppression rules that matter more than the thresholds:**
- No alert fires until the battery record has ≥ 7 days of data (`batteries.baseline_ready_at`). A brand-new install must not open with a scary notification.
- `soh_*` and `crank_*` are suppressed while `soc_critical` is open — a flat battery cranks badly, and telling someone to replace a battery that just needs a charge is the fastest way to lose their trust.
- A **battery replacement closes every open alert** on the old `battery_id` as `resolved_by='battery_replaced'` and resets the baseline clock. This is exactly why batteries are their own rows (§5).

### 4.3 Ack / snooze model

`alerts.state ∈ {open, acked, snoozed, resolved}`.
- **Snooze** sets `snoozed_until`; the rule keeps evaluating and the row stays open, we just don't deliver. Snoozing a `critical` is capped at 24 h.
- **Ack** is terminal *for this occurrence*: no further delivery until the condition **clears** and re-fires. Ack does not resolve.
- **Resolve** is automatic when the clear threshold is met, or manual (`"I replaced the battery"` → creates the new `batteries` row).
- Criticals re-notify every 24 h, max 3 times (`notify_count`, and `notify_round` on the delivery ledger), then go quiet with a persistent in-app banner. An alert that pages forever gets the app deleted.

⚠️ **Contradiction to resolve before implementing:** `alerts` is `UNIQUE (dedup_key)` and the worked example key is week-bucketed (`soh_low:<battery_id>:2026-W34`). An **acked** alert that then clears and legitimately re-fires **in the same week** collides with the existing row and cannot be raised. Either (a) put an occurrence counter in the key (`…:2026-W34:2`), or (b) make the key `(rule_key, battery_id, opened_epoch_bucket)` where the bucket advances on every clear, or (c) drop the global unique and use a partial unique index `ON alerts(rule_key, battery_id) WHERE state IN ('open','snoozed','acked')` — which enforces "one live occurrence" directly and lets history accumulate. **(c) is the one I would ship**, because it states the actual invariant.

---

## 5. DATA MODEL

### 5.1 Design rules

1. **One schema, two dialects.** Identical table and column names in SQLite and Postgres. Only six type mappings differ, and the sync mapper is the only code that knows: `uuid`↔`TEXT`, `jsonb`↔`TEXT`, `boolean`↔`INTEGER 0/1`, `bytea`↔`BLOB`, `bigint`↔`INTEGER`, `timestamptz`↔ *(absent)*.
2. **All time is `*_ms BIGINT` (Unix epoch ms, UTC) in both dialects.** Postgres gets generated `timestamptz` columns for humans. Never store a local timestamp; the device's RTC drifts and the phone crosses timezones.
3. **IDs are UUIDv7** (RFC 9562, which obsoleted RFC 4122), **generated by whoever creates the row** (device, phone, or server). Sync is a merge, never an assignment. UUIDv7's time prefix keeps B-tree inserts sequential. *Note: Postgres has a native `uuidv7()` only from PG18; on Supabase's current major, generate client-side or add a small SQL/PLpgSQL implementation.*
4. **Every syncable row carries `org_id`** — denormalized on purpose. An RLS policy that joins three tables is a policy nobody can reason about and Postgres cannot index well.
5. **Telemetry is append-only and immutable** ⇒ sync is `ON CONFLICT DO NOTHING`, no conflict resolution ever. **Config rows are mutable** ⇒ row-level LWW on `updated_at_ms` with `origin` as tiebreak. Keep mutable rows narrow so a lost field is cheap. ⚠️ **This rule and §5.3's retroactive clock-drift correction are mutually exclusive as originally written** — see §5.3 for the resolution.
6. **`server_seq BIGINT`** is assigned only by Postgres and is the pull cursor. NULL on rows that haven't synced yet. ⚠️ **Not a bare sequence — see §5.3.**
7. **Enums are `TEXT` + `CHECK`, never PG enum types** — adding a value to a PG enum needs a migration the SQLite side cannot mirror.
8. **Pin associations at write time.** Every telemetry row carries `vehicle_id`, `device_id` *and* `battery_id`, resolved at ingest and never re-derived. This is what makes a battery replacement clean instead of retroactively corrupting five years of history.

### 5.2 DDL

> **CORRECTION (2026-10-01, audit W2-010): the voltage-divider figures at the marked place below describe a divider the board does not have.** As built: R4 = 14.0 k (LCSC C2692774), R5 = 1 k, and R6 = 931 ohm sits on AIN1N to balance the source impedance - it is **not** part of the divider. The ratio is 15.000 (1/15) and `kVoltageScale` = 15.0828 once the ADC's PGA loading is included (`VoltScale.h` in the firmware repo). The 14.3 k pairing, the 931/(14300+931) = 0.06113 ratio and the 19.6 V full scale are about 8.3 % off the true 1/15 ratio (the real full scale is about 18 V) and must not seed V2 ULP wake thresholds or the per-unit calibration default. The divider's own current is 15.0 k across 12.6 V = 0.84 mA (0.80 mA at 12.0 V), about 1.5 % below the 0.83 mA figure quoted here, so that budget line survives. The text below is left as originally written; do not re-derive anything from it.

```sql
-- ============ IDENTITY & TENANCY ============
CREATE TABLE orgs (
  id            TEXT PRIMARY KEY,           -- uuid in PG
  name          TEXT NOT NULL,
  kind          TEXT NOT NULL DEFAULT 'personal'
                CHECK (kind IN ('personal','fleet')),
  created_at_ms BIGINT NOT NULL,
  updated_at_ms BIGINT NOT NULL,
  deleted_at_ms BIGINT,
  server_seq    BIGINT
);

-- PG only: user_id REFERENCES auth.users(id). SQLite: one row, the local user.
CREATE TABLE memberships (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL REFERENCES orgs(id),
  user_id       TEXT NOT NULL,
  role          TEXT NOT NULL
                CHECK (role IN ('owner','manager','driver','viewer')),
  -- Integer rank, because TEXT comparison of role names is lexicographic
  -- and would rank 'viewer' > 'owner' > 'manager' > 'driver'.  See §6.
  role_rank     INTEGER NOT NULL
                CHECK (role_rank IN (10,20,30,40)),   -- viewer/driver/manager/owner
  created_at_ms BIGINT NOT NULL,
  updated_at_ms BIGINT NOT NULL,
  deleted_at_ms BIGINT,
  server_seq    BIGINT,
  UNIQUE (org_id, user_id)
);

-- ============ PHYSICAL OBJECTS ============
CREATE TABLE vehicles (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL REFERENCES orgs(id),
  label         TEXT NOT NULL,              -- "Dad's F-150"
  make          TEXT, model TEXT, year      INTEGER,
  vin           TEXT,                       -- optional; scanned or typed
  plate         TEXT,
  photo_uri     TEXT,
  timezone      TEXT,                       -- IANA, for "rested overnight" logic
  smart_charging INTEGER NOT NULL DEFAULT 0,-- gates `charging_fault` (see §4.2)
  created_at_ms BIGINT NOT NULL,
  updated_at_ms BIGINT NOT NULL,
  deleted_at_ms BIGINT,
  server_seq    BIGINT
);
CREATE INDEX vehicles_org ON vehicles(org_id) WHERE deleted_at_ms IS NULL;

CREATE TABLE devices (
  id             TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL REFERENCES orgs(id),
  serial         TEXT NOT NULL UNIQUE,      -- from the device, immutable
  ble_address    TEXT,                      -- may rotate; not identity
  hw_rev         TEXT,
  fw_version     TEXT,
  shunt_uohm     INTEGER NOT NULL,          -- calibrated; drives every current reading
  divider_ratio_ppm INTEGER NOT NULL,       -- BENCH-CALIBRATED. 61130 ≈ 931/(14300+931)
  v_offset_uv    INTEGER NOT NULL DEFAULT 0,
  i_offset_ua    INTEGER NOT NULL DEFAULT 0,
  calibrated_at_ms BIGINT,
  last_seen_ms   BIGINT,
  last_seq       BIGINT NOT NULL DEFAULT 0, -- device-side monotonic record counter
  created_at_ms  BIGINT NOT NULL,
  updated_at_ms  BIGINT NOT NULL,
  deleted_at_ms  BIGINT,
  server_seq     BIGINT
);

-- A monitor can be moved between cars. History must not move with it.
CREATE TABLE device_assignments (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL,
  device_id     TEXT NOT NULL REFERENCES devices(id),
  vehicle_id    TEXT NOT NULL REFERENCES vehicles(id),
  started_at_ms BIGINT NOT NULL,
  ended_at_ms   BIGINT,                     -- NULL = current
  created_at_ms BIGINT NOT NULL,
  updated_at_ms BIGINT NOT NULL,
  deleted_at_ms BIGINT,                     -- was missing; every other syncable table has it
  server_seq    BIGINT
);
CREATE UNIQUE INDEX device_assign_current
  ON device_assignments(device_id) WHERE ended_at_ms IS NULL;

-- ============ THE BATTERY RECORD (the point of the whole design) ============
-- A replacement INSERTS a new row and sets removed_at_ms on the old one.
-- Nothing is ever mutated in place, so SoH history can never be corrupted
-- by a swap, and the old battery's record stays a complete, readable story.
CREATE TABLE batteries (
  id                TEXT PRIMARY KEY,
  org_id            TEXT NOT NULL REFERENCES orgs(id),
  vehicle_id        TEXT NOT NULL REFERENCES vehicles(id),
  installed_at_ms   BIGINT NOT NULL,
  removed_at_ms     BIGINT,                 -- NULL = the battery in the car now
  removal_reason    TEXT CHECK (removal_reason IN
                      ('failed','preventive','warranty','vehicle_sold','unknown')),
  -- Drives the OCV->SoC curve. AGM rests ~0.2-0.3 V above flooded at the same
  -- SoC, so a single hardcoded curve mis-reports every AGM in the fleet.
  chemistry         TEXT NOT NULL DEFAULT 'flooded'
                    CHECK (chemistry IN ('flooded','agm','efb','gel','lifepo4','unknown')),
  rated_cca         INTEGER,                -- SAE J537: A at -18 C for 30 s, >= 7.2 V
  rated_ah          INTEGER,
  group_size        TEXT,                   -- BCI: "H6", "35", "65"
  brand             TEXT, part_number TEXT,
  warranty_months   INTEGER,
  purchase_price_cents INTEGER,
  -- Barcode commissioning: keep the raw scan forever, parse best-effort.
  label_raw         TEXT,
  label_format      TEXT,                   -- 'code128','qr','datamatrix','manual'
  label_parsed      TEXT,                   -- jsonb in PG
  -- Derived, maintained by the analysis layer:
  baseline_ready_at_ms BIGINT,              -- no alerts before this
  baseline_r_mohm   INTEGER,                -- IR at install, temp-normalised to 25 C
  soh_pct           INTEGER,
  soh_updated_at_ms BIGINT,
  notes             TEXT,
  created_at_ms     BIGINT NOT NULL,
  updated_at_ms     BIGINT NOT NULL,
  deleted_at_ms     BIGINT,
  server_seq        BIGINT
);
CREATE UNIQUE INDEX batteries_current
  ON batteries(vehicle_id) WHERE removed_at_ms IS NULL AND deleted_at_ms IS NULL;
CREATE INDEX batteries_vehicle_hist ON batteries(vehicle_id, installed_at_ms DESC);

-- ============ TELEMETRY (immutable, append-only) ============
-- NOT partitioned.  See the note below: partitioning by ts_ms is incompatible
-- with both the primary key and the idempotency key as written, and at
-- ~1.4 MB/vehicle/year it buys nothing until several thousand vehicles.
CREATE TABLE telemetry_samples (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL,
  vehicle_id    TEXT NOT NULL,
  device_id     TEXT NOT NULL,
  battery_id    TEXT NOT NULL,              -- PINNED at ingest, never re-derived
  device_seq    BIGINT NOT NULL,            -- device's own counter: gap detection
  ts_ms         BIGINT NOT NULL,            -- stamped ONCE on-device before first TX
  sample_kind   TEXT NOT NULL CHECK (sample_kind IN
                  ('ocv_rest','periodic','parasitic','drive','crank_context')),
  v_mv          INTEGER NOT NULL,
  i_ma          INTEGER,                    -- signed: + charge, - discharge
  temp_c10      INTEGER,                    -- 0.1 C
  rest_seconds  INTEGER,                    -- since |i| last exceeded the rest threshold
  soc_pct       INTEGER,                    -- NULL unless rest_seconds >= threshold
  ts_confidence INTEGER NOT NULL DEFAULT 0, -- 0=drift-corrected estimate, 1=phone-set
  flags         INTEGER NOT NULL DEFAULT 0, -- bitfield: low_batt_mode, cal_suspect, ...
  created_at_ms BIGINT NOT NULL,
  server_seq    BIGINT,
  UNIQUE (device_id, device_seq)            -- THE idempotency key. Re-sync is free.
);
CREATE INDEX tel_batt_ts   ON telemetry_samples(battery_id, ts_ms DESC);
CREATE INDEX tel_veh_ts    ON telemetry_samples(vehicle_id, ts_ms DESC);
CREATE INDEX tel_rested    ON telemetry_samples(battery_id, ts_ms DESC)
                             WHERE sample_kind = 'ocv_rest';
```

> ⚠️ **Why this table is not partitioned, contrary to the original design note.**
> The original said "PG: `PARTITION BY RANGE (ts_ms)`, monthly, + BRIN on `ts_ms`." Three problems, in ascending order of severity:
> 1. **It will not compile.** Postgres requires that *every* unique constraint and primary key on a partitioned table include all partition key columns. `PRIMARY KEY (id)` and `UNIQUE (device_id, device_seq)` both omit `ts_ms`. `CREATE TABLE` fails outright.
> 2. **The obvious fix destroys the idempotency guarantee.** Widening to `UNIQUE (device_id, device_seq, ts_ms)` means the same logical record re-synced with a corrected timestamp inserts a *second* row — precisely the duplicate the key exists to prevent, and precisely what §5.3's drift correction would cause.
> 3. **BRIN needs physical/logical order correlation**, which sync destroys: rows arrive batched per device after arbitrary offline gaps, so a block range covering one insert batch spans months of `ts_ms`. BRIN would degrade to a sequential scan while looking like an index.
> At 1.4 MB/vehicle/year, **do not partition.** If volume ever justifies it, partition on a **stable ingest bucket** that is fixed at first write and never corrected, and carry it in both keys.

```sql
-- ============ CRANK EVENTS (never downsampled, never expired) ============
CREATE TABLE crank_events (
  id                 TEXT PRIMARY KEY,
  org_id             TEXT NOT NULL,
  vehicle_id         TEXT NOT NULL,
  device_id          TEXT NOT NULL,
  battery_id         TEXT NOT NULL,
  device_seq         BIGINT NOT NULL,
  ts_ms              BIGINT NOT NULL,
  v_pre_mv           INTEGER NOT NULL,      -- rested voltage immediately before
  v_min_mv           INTEGER NOT NULL,
  v_plateau_mv       INTEGER,               -- the repeatable number
  i_peak_ma          INTEGER,
  i_plateau_ma       INTEGER,
  duration_ms        INTEGER,
  r_internal_uohm    INTEGER,               -- dV/dI from SIMULTANEOUS samples
  r_internal_25c_uohm INTEGER,              -- temperature-normalised
  temp_c10           INTEGER,
  soc_at_crank_pct   INTEGER,
  cca_estimate       INTEGER,
  sample_rate_sps    INTEGER NOT NULL,
  capture_lag_ms     INTEGER NOT NULL,      -- ms after trigger the first sample landed;
                                            -- NEGATIVE for armed captures (pre-trigger ring)
  -- Default 0, NOT 1: the non-armed deep-sleep wake path is 100-300 ms (SS2.3),
  -- so an un-armed capture can never be trustworthy.  Set to 1 only when
  -- capture_lag_ms <= 80, which in practice means "this was an armed capture".
  v_min_trustworthy  INTEGER NOT NULL DEFAULT 0,
  started            INTEGER NOT NULL DEFAULT 1,   -- did the engine actually start
  created_at_ms      BIGINT NOT NULL,
  server_seq         BIGINT,
  UNIQUE (device_id, device_seq)
);
CREATE INDEX crank_batt_ts ON crank_events(battery_id, ts_ms DESC);

CREATE TABLE crank_waveforms (
  crank_event_id TEXT PRIMARY KEY REFERENCES crank_events(id),
  org_id         TEXT NOT NULL,
  sample_rate_sps INTEGER NOT NULL,
  t0_offset_ms   INTEGER NOT NULL,          -- negative = pre-trigger from the armed ring
  window_ms      INTEGER NOT NULL,          -- how much of the burst is stored
  n_samples      INTEGER NOT NULL,
  encoding       TEXT NOT NULL DEFAULT 'delta_zigzag_v1',
  v_blob         BLOB NOT NULL,
  i_blob         BLOB NOT NULL,
  created_at_ms  BIGINT NOT NULL,
  server_seq     BIGINT
);
-- Retention: keep the last 100 waveforms per battery + one per calendar week forever.
```

> ⚠️ **Waveform size, corrected.** The original specified `v_blob <= 2 KB` for a 3-second burst at 8 kSPS. That is **24,000 samples per channel** — 2 KB would be 0.68 bits/sample, which no delta+zigzag+RLE scheme achieves on a real transient. Two workable budgets:
> - **Stored window (recommended):** keep **300 ms centred on the trigger** (2400 samples) at ~4–6 bits/sample after delta+zigzag ⇒ **1.2–1.8 KB/channel**. This is where all the diagnostic information is; the 10 s recovery tail is adequately described by `v_plateau_mv` and the periodic samples.
> - **Full burst:** budget **10–25 KB/channel**, and note that at a 244-byte MTU this is 40–100 BLE notifications per channel — fine for an occasional upload, not fine at every crank.
> Record `window_ms` explicitly so the analysis layer never has to infer which of these it is holding.

```sql
-- ============ DRIVE SESSIONS (needed for rest logic + alternator alerts) ============
CREATE TABLE drive_sessions (
  id               TEXT PRIMARY KEY,
  org_id           TEXT NOT NULL,
  vehicle_id       TEXT NOT NULL,
  battery_id       TEXT NOT NULL,
  device_id        TEXT NOT NULL,
  device_seq       BIGINT NOT NULL,
  started_at_ms    BIGINT NOT NULL,
  ended_at_ms      BIGINT,
  v_charge_avg_mv  INTEGER,
  v_charge_min_mv  INTEGER,
  v_charge_max_mv  INTEGER,
  ah_in_c          BIGINT,                  -- coulombs, device-integrated at full rate
  ah_out_c         BIGINT,
  temp_avg_c10     INTEGER,
  charging_ok      INTEGER,                 -- 13.2 <= V <= 15.0 for the session
  created_at_ms    BIGINT NOT NULL,
  server_seq       BIGINT,
  UNIQUE (device_id, device_seq)
);

-- ============ ROLLUPS ============
-- Identical shape at both grains; bucket_ms is the truncated period start.
CREATE TABLE telemetry_hourly (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL,
  vehicle_id    TEXT NOT NULL,
  battery_id    TEXT NOT NULL,
  bucket_ms     BIGINT NOT NULL,
  v_min_mv INTEGER, v_max_mv INTEGER, v_avg_mv INTEGER, v_p10_mv INTEGER,
  i_min_ma INTEGER, i_max_ma INTEGER, i_avg_ma INTEGER,
  ah_in_c BIGINT, ah_out_c BIGINT,
  temp_min_c10 INTEGER, temp_max_c10 INTEGER, temp_avg_c10 INTEGER,
  soc_min_pct INTEGER, soc_max_pct INTEGER, soc_end_pct INTEGER,
  parasitic_ma  INTEGER,
  n_samples INTEGER NOT NULL, n_cranks INTEGER NOT NULL DEFAULT 0,
  rest_seconds INTEGER, drive_seconds INTEGER,
  source        TEXT NOT NULL DEFAULT 'sampled'
                CHECK (source IN ('sampled','coulomb_ic')),
  created_at_ms BIGINT NOT NULL,
  server_seq    BIGINT,
  UNIQUE (battery_id, bucket_ms)
);

-- The original wrote this as a comment-only body, which is not valid SQL in
-- either engine.  Spell the columns out (or generate both from one definition).
CREATE TABLE telemetry_daily (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL,
  vehicle_id    TEXT NOT NULL,
  battery_id    TEXT NOT NULL,
  bucket_ms     BIGINT NOT NULL,
  v_min_mv INTEGER, v_max_mv INTEGER, v_avg_mv INTEGER, v_p10_mv INTEGER,
  i_min_ma INTEGER, i_max_ma INTEGER, i_avg_ma INTEGER,
  ah_in_c BIGINT, ah_out_c BIGINT,
  temp_min_c10 INTEGER, temp_max_c10 INTEGER, temp_avg_c10 INTEGER,
  soc_min_pct INTEGER, soc_max_pct INTEGER, soc_end_pct INTEGER,
  parasitic_ma  INTEGER,
  n_samples INTEGER NOT NULL, n_cranks INTEGER NOT NULL DEFAULT 0,
  rest_seconds INTEGER, drive_seconds INTEGER,
  source        TEXT NOT NULL DEFAULT 'sampled'
                CHECK (source IN ('sampled','coulomb_ic')),
  created_at_ms BIGINT NOT NULL,
  server_seq    BIGINT,
  UNIQUE (battery_id, bucket_ms)
);

-- ============ ALERTS ============
CREATE TABLE alert_rules (
  id             TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL,
  vehicle_id     TEXT,                      -- NULL = org-wide default
  rule_key       TEXT NOT NULL,             -- 'soh_low', 'parasitic_drain', ...
  enabled        INTEGER NOT NULL DEFAULT 1,
  fire_value     REAL, clear_value REAL,
  confirm_n      INTEGER NOT NULL DEFAULT 1,
  confirm_of_m   INTEGER NOT NULL DEFAULT 1,
  dwell_seconds  INTEGER NOT NULL DEFAULT 0,
  severity       TEXT NOT NULL CHECK (severity IN ('info','warn','critical')),
  snooze_default_seconds INTEGER NOT NULL,
  params         TEXT,                      -- jsonb in PG
  created_at_ms  BIGINT NOT NULL,
  updated_at_ms  BIGINT NOT NULL,
  server_seq     BIGINT
);
-- NOT `UNIQUE (org_id, vehicle_id, rule_key)`: vehicle_id is nullable, and NULLs
-- are DISTINCT in unique indexes in both PG (<15 default) and SQLite, so that
-- constraint permits unlimited duplicate org-wide defaults.  Two partial
-- indexes state the real invariant in both engines:
CREATE UNIQUE INDEX alert_rules_veh ON alert_rules(org_id, vehicle_id, rule_key)
  WHERE vehicle_id IS NOT NULL;
CREATE UNIQUE INDEX alert_rules_org ON alert_rules(org_id, rule_key)
  WHERE vehicle_id IS NULL;
-- (PG 15+ alternative: UNIQUE NULLS NOT DISTINCT (org_id, vehicle_id, rule_key)
--  -- but SQLite has no equivalent, so the partial-index form keeps one schema.)

CREATE TABLE alerts (
  id             TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL,
  vehicle_id     TEXT NOT NULL,
  battery_id     TEXT NOT NULL,             -- pinned: a swap closes the old ones
  rule_key       TEXT NOT NULL,
  -- Stable across phone and server so both can raise the same alert once.
  -- e.g. 'soh_low:<battery_id>:2026-W34:1'  <- occurrence counter appended,
  -- so an acked alert that clears and re-fires in the same week is not blocked.
  dedup_key      TEXT NOT NULL,
  occurrence     INTEGER NOT NULL DEFAULT 1,
  severity       TEXT NOT NULL CHECK (severity IN ('info','warn','critical')),
  state          TEXT NOT NULL DEFAULT 'open'
                 CHECK (state IN ('open','acked','snoozed','resolved')),
  opened_at_ms   BIGINT NOT NULL,
  acked_at_ms    BIGINT, acked_by TEXT,
  snoozed_until_ms BIGINT,
  resolved_at_ms BIGINT,
  resolved_by    TEXT CHECK (resolved_by IN
                   ('auto_cleared','user','battery_replaced','device_removed')),
  notify_count   INTEGER NOT NULL DEFAULT 0,
  last_notified_ms BIGINT,
  observed_value REAL,
  detail         TEXT,                      -- jsonb in PG
  raised_by      TEXT NOT NULL CHECK (raised_by IN ('phone','server')),
  created_at_ms  BIGINT NOT NULL,
  updated_at_ms  BIGINT NOT NULL,
  server_seq     BIGINT,
  UNIQUE (dedup_key)
);
-- The invariant that actually matters, stated directly:
CREATE UNIQUE INDEX alerts_one_live ON alerts(rule_key, battery_id)
  WHERE state IN ('open','snoozed','acked');
CREATE INDEX alerts_open ON alerts(org_id, severity, opened_at_ms DESC)
  WHERE state IN ('open','snoozed');

CREATE TABLE alert_deliveries (
  id             TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL,
  alert_id       TEXT NOT NULL REFERENCES alerts(id),
  channel        TEXT NOT NULL CHECK (channel IN ('local','push','email')),
  target_user_id TEXT NOT NULL,
  notify_round   INTEGER NOT NULL DEFAULT 1,-- was referenced by the UNIQUE and never declared
  sent_at_ms     BIGINT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('sent','failed','suppressed')),
  error          TEXT,
  created_at_ms  BIGINT NOT NULL,
  server_seq     BIGINT,
  -- THIS is what stops a phone-raised and a server-raised alert notifying twice,
  -- while still permitting the 3 scheduled re-notifications of a critical.
  UNIQUE (alert_id, channel, target_user_id, notify_round)
);

CREATE TABLE notification_targets (
  id             TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL,
  vehicle_id     TEXT,                      -- NULL = all vehicles in the org
  user_id        TEXT NOT NULL,
  severity_min   TEXT NOT NULL DEFAULT 'warn'
                 CHECK (severity_min IN ('info','warn','critical')),
  channels       TEXT NOT NULL DEFAULT 'push,local',
  quiet_hours    TEXT,                      -- '22:00-07:00' local; criticals ignore it
  created_at_ms  BIGINT NOT NULL,
  updated_at_ms  BIGINT NOT NULL,
  server_seq     BIGINT
);
-- Same nullable-column problem as alert_rules; same fix.
CREATE UNIQUE INDEX notif_tgt_veh ON notification_targets(org_id, vehicle_id, user_id)
  WHERE vehicle_id IS NOT NULL;
CREATE UNIQUE INDEX notif_tgt_org ON notification_targets(org_id, user_id)
  WHERE vehicle_id IS NULL;

-- ============ DEVICE DIAGNOSTICS ============
CREATE TABLE device_events (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL,
  device_id     TEXT NOT NULL,
  device_seq    BIGINT NOT NULL,
  ts_ms         BIGINT NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN
                  ('boot','wake','fw_update','cal_change','low_batt_mode',
                   'wifi_sync_ok','wifi_sync_fail','ble_sync_ok','error','reset_reason')),
  detail        TEXT,
  created_at_ms BIGINT NOT NULL,
  server_seq    BIGINT,
  UNIQUE (device_id, device_seq)
);

-- ============ SYNC BOOKKEEPING (local only, never synced) ============
CREATE TABLE sync_state (
  scope             TEXT PRIMARY KEY,       -- 'cloud' | 'device:<serial>'
  pull_cursor       BIGINT NOT NULL DEFAULT 0,
  -- Rows with server_seq above this may exist but are not yet known to be
  -- committed.  See the concurrency note in SS5.3.
  pull_safe_horizon BIGINT NOT NULL DEFAULT 0,
  push_watermark    BIGINT NOT NULL DEFAULT 0,
  last_ok_ms        BIGINT,
  last_error        TEXT,
  schema_version    INTEGER NOT NULL
);
```

### 5.3 Sync layer — deliberately thin

**Device → phone (BLE).** GATT service with four characteristics:

| Char | Props | Payload |
|---|---|---|
| `status` | notify | 20 B packed: `v_mv, i_ma, temp_c10, soc_pct, soh_pct, flags, device_seq` — fits the default 23-byte ATT MTU (20 B payload), no negotiation needed |
| `sync_cursor` | read/write | phone writes the highest `device_seq` it holds; device rewinds its stream |
| `sync_stream` | notify | length-prefixed records, chunked to (MTU−3). Request MTU 247 ⇒ 244 B payload, a **12× payload ratio** over the 20 B default (realised throughput gain is lower, roughly 8–10×, because packing is bounded by the connection interval); fall back gracefully |
| `command` | write | `{nonce, opcode, args, hmac}` — set clock, recalibrate, set schedule, factory reset |

`device_seq` is a **monotonic counter per device that never resets**, and `UNIQUE(device_id, device_seq)` on every telemetry table means resync is idempotent and interruption-safe. Ack every 32 records so a dropped link resumes at the last ack, not from zero.

**Phone → cloud.** Two Edge Functions:
- `sync-push` — batches of ≤ 500 rows. Immutable tables: `ON CONFLICT (device_id, device_seq) DO NOTHING`. Mutable tables: `ON CONFLICT (id) DO UPDATE ... WHERE excluded.updated_at_ms > t.updated_at_ms`. Validates that every row's `org_id` is one the caller belongs to (never trust the client's `org_id`), assigns `server_seq`, enqueues rollup recompute for touched buckets.
- `sync-pull` — `WHERE org_id = ANY(my_orgs()) AND server_seq > $cursor AND server_seq <= $safe_horizon ORDER BY server_seq LIMIT 1000`. Returns the new cursor *and* the new horizon.

> ⚠️ **`server_seq` from a bare sequence is not a safe change cursor.** Postgres hands out sequence values **before commit** and does not order commits by them. A transaction that grabs `server_seq = 900` and takes 300 ms to commit will become visible *after* one that grabbed 901 and committed immediately. A puller that reads up to 901 and advances its cursor **permanently skips row 900** — silently, with no error, and only on a loaded server. Three workable fixes:
> 1. **Safe horizon (shown above):** never pull past `(SELECT COALESCE(min(...), last_value) ...)` of the oldest in-flight value — in practice, hold the cursor back by a bounded lag and re-scan an overlap window. Simple; costs a little latency.
> 2. **Assign `server_seq` in a single-writer step** — a small `AFTER` job or a serialized ingest worker that stamps committed rows, so a value never exists uncommitted.
> 3. **Use a commit-ordered marker** — `pg_current_snapshot()`/`xmin` visibility, or a logical-decoding feed, which is what change-data-capture systems do for exactly this reason.
> Whichever you pick, **write down which one**, because "it worked in testing" is the failure mode here: single-user testing never produces the interleaving.

Because `server_seq` comes from one global sequence, one cursor covers every table — the puller still queries each table, but the ordering is global and resumable.

Both endpoints carry `min_supported_schema`; a mismatch returns a typed error and the app prompts to update, rather than silently mis-mapping columns.

**Device → cloud (the (c) accelerator).** One authenticated POST to the same `sync-push` handler with a device JWT. Same idempotency keys, same tables. **Nothing in the schema knows or cares which path a row arrived by** — that is the property that makes (c) safe to add later and safe to leave off.

**Clock skew — and the immutability contradiction, resolved.** The device RTC drifts (badly, on the internal 150 kHz RC — see hardware item #4b). The original design said `ts_ms` is stored "*drift-corrected* by linear interpolation between clock-set points," which means an already-synced row's timestamp changes retroactively. ⚠️ **That is incompatible with §5.1 rule 5 (telemetry immutable, `ON CONFLICT DO NOTHING`)**: the correction can never reach the server, so the phone and the cloud permanently disagree about when a sample was taken. The resolution:

- The device stores each record with `device_seq` + a **monotonic tick**, not a wall-clock time.
- On sync, the phone writes wall-clock; the device converts ticks to `ts_ms` by interpolating between the two nearest clock-set points and **emits each record exactly once, already stamped**. A record is never transmitted before it can be stamped.
- Records that must be transmitted before a clock-set point exists (first boot) are stamped with the best available estimate and flagged `ts_confidence = 0`.
- `device_seq` is the ordering authority; `ts_ms` is a best estimate that is fixed at first transmission and never rewritten. A drifting device must never produce a `ts_ms` that goes backwards relative to `device_seq`.

### 5.4 Retention and downsampling

| Grain | Device flash | Phone SQLite | Postgres |
|---|---|---|---|
| Raw samples | ~500 d at a **40 B packed record** (~1.9 KB/day) in a 1 MB partition; ~260 d at 80 B — **pick one and put it in the record spec** | 90 d | 90 d |
| Hourly | — | 400 d | 400 d |
| Daily | — | forever | forever |
| Crank events | last 500 | forever | forever |
| Crank waveforms | last 100 | last 100/battery | last 100 + 1/week forever |
| Drive sessions | last 500 | forever | forever |
| Alerts | — | forever | forever |

Rollups are plain `GROUP BY` with min/max/avg/count — **write the aggregation once and run it in both engines**, phone-side during sync (so it works offline) and server-side nightly via `pg_cron` (so it is authoritative). Divergence between the two is itself a useful control: a nightly job that compares a sampled bucket's phone-computed and server-computed values and files a finding when they disagree.

Volume sanity, **corrected**: 48 samples/day × ~80 B ≈ **1.4 MB per vehicle per year** ⇒ **~14 MB/year for 10 vehicles**, ~140 MB/year for 100, ~0.7 GB/year for 500. This is not a big-data problem at any scale this product will reach, and should not be architected like one. (The original divided by ten and reached the right conclusion from the wrong number.)

---

## 6. MULTI-USER / FLEET

**Everything belongs to an `org`, including a single consumer — an "org of one" created at signup.** This is the one decision that stops us painting into a corner: the day a user says "my wife needs to see the truck too," or a shop says "we manage 40 vans," there is nothing to migrate.

**Roles** (ranked):

| Role | `role_rank` | Can |
|---|---|---|
| `viewer` | 10 | Read vehicles, batteries, telemetry, alerts |
| `driver` | 20 | + acknowledge/snooze alerts on vehicles assigned to them |
| `manager` | 30 | + add/edit vehicles, commission devices, record battery replacements, edit alert rules |
| `owner` | 40 | + invite/remove members, transfer ownership, delete the org |

⚠️ **Do not compare role names as text.** The original wrote the write-policy check as `private.my_role(org_id) >= 'manager'`. In both Postgres and SQLite that is a **lexicographic string comparison**, and the alphabetical order of these four names is `driver < manager < owner < viewer`. So `>= 'manager'` **grants write access to every `viewer`** and **denies it to `driver`** — it happens to admit `owner` by accident, which is exactly why it would pass a casual test. Compare the integer rank.

**RLS.** Every table has `org_id`. One policy shape, everywhere:

```sql
CREATE POLICY org_read ON <table> FOR SELECT
  USING (org_id IN (SELECT org_id FROM private.my_orgs()));

CREATE POLICY org_write ON <table> FOR ALL
  USING      (private.my_role_rank(org_id) >= 30)   -- manager
  WITH CHECK (private.my_role_rank(org_id) >= 30);
```

`private.my_orgs()` is `SECURITY DEFINER STABLE`, reading `memberships` for `auth.uid()`. One function, an indexable predicate, and — critically — **a policy a human can read in one line**.

*Precision note on a claim in the original:* "cached per statement" overstates what Postgres guarantees. A `STABLE` function is **not** memoized in general; what actually happens is that a subquery which does not reference the outer row can be hoisted into an **InitPlan** and evaluated once per statement. That hoisting is a planner decision, not a promise. The reliable idiom (and the one Supabase documents) is to wrap the correlated call so it is unambiguously row-independent — e.g. `(SELECT private.my_role_rank(org_id))` will *not* hoist because it references `org_id`, so for the write path prefer a join against a materialized per-request membership set, or accept a per-row call and make sure `memberships(user_id, org_id)` is indexed. **Check the plan; do not assume.**

**Sharing one vehicle without an org.** Not everyone wants to be added to a fleet. `vehicle_shares(vehicle_id, invited_email, role, token, expires_at_ms, revoked_at_ms, accepted_by)` — a tokenised, expiring, revocable grant, resolved through a `SECURITY DEFINER` function that **re-applies the expiry and revocation checks server-side** (a definer function that skipped them would be a way to read a stranger's vehicle history). Same shape as `gig_shares` in the gohustle codebase, and the same reason.

**Assignment vs. access are different things.** `vehicle_assignments(vehicle_id, user_id, started_at_ms, ended_at_ms)` records the driver of record. It drives **notification routing and reporting**, not permissions — a driver who hands the van back shouldn't lose the ability to see last month's alerts, and a manager who isn't driving still needs criticals. Keeping these separate is the difference between a fleet product and a fleet product that gets rebuilt in year two.

**Fleet view.** One query against `telemetry_daily` + open `alerts`, grouped by vehicle: current SoC, SoH, worst open alert severity, days since last contact. Sortable by "most likely to strand someone." A Postgres materialized view refreshed on the hourly sweep keeps it to a single indexed read even at a few hundred vehicles — *note that `REFRESH MATERIALIZED VIEW CONCURRENTLY` requires a unique index on the view, so add one on `vehicle_id` or the refresh will take an `ACCESS EXCLUSIVE` lock and block readers.*

**Notification routing.** `notification_targets` with `severity_min` per (org, vehicle, user): the fleet manager takes `critical` across all vehicles, the driver takes `warn` on theirs. Quiet hours apply to `info` and `warn`; **`critical` ignores quiet hours** — the whole point is that the van won't start at 6 a.m.

---

## 7. Open questions and the bench-calibration list

Things I have deliberately **not** treated as settled. **Two of the original six are now closed** and two new ones are added.

> **CORRECTION (2026-10-01, audit W2-010): the voltage-divider figures at the marked place below describe a divider the board does not have.** As built: R4 = 14.0 k (LCSC C2692774), R5 = 1 k, and R6 = 931 ohm sits on AIN1N to balance the source impedance - it is **not** part of the divider. The ratio is 15.000 (1/15) and `kVoltageScale` = 15.0828 once the ADC's PGA loading is included (`VoltScale.h` in the firmware repo). The 14.3 k pairing, the 931/(14300+931) = 0.06113 ratio and the 19.6 V full scale are about 8.3 % off the true 1/15 ratio (the real full scale is about 18 V) and must not seed V2 ULP wake thresholds or the per-unit calibration default. The divider's own current is 15.0 k across 12.6 V = 0.84 mA (0.80 mA at 12.0 V), about 1.5 % below the 0.83 mA figure quoted here, so that budget line survives. The text below is left as originally written; do not re-derive anything from it.

1. **The divider ratio — and now, the divider itself.** 931/(14300+931) = 0.06113 is the schematic value. Tolerance stack (0.05 % + 0.1 %) plus the R5 1 kΩ series element and the ADS's input impedance means **the real ratio must be measured per unit and written to `devices.divider_ratio_ppm`.** Two-point calibration at 12.0 V and 14.4 V against a 5½-digit meter. ⚠️ **New, and more urgent:** the divider draws **0.79–0.95 mA continuously off the battery** and was absent from every budget in the original. Fixing it (hardware item #4a) requires resolving the loading problem — **the ADS131M02's input impedance is 330 kΩ at gains 1/2/4 and ≥1 MΩ at gains 8–128**, so a 100×-higher-impedance divider either needs a buffer or a gain ≥8 operating point. Decide this before the V2 layout. The full-scale ~19.6 V at ±1.2 V FSR gain=1 is likewise a starting point — check headroom against a 15 V charging system plus alternator ripple, **and against the ISO 16750-2 clamped load-dump level**, before committing to gain=1.
2. **ADC_CLKIN sourcing.** The ADS131M02 needs an external master clock: **8.192 MHz** for high-resolution mode (max 8.4 MHz), **4.096 MHz** for low-power (max 4.15), **2.048 MHz** for very-low-power (max 2.08). Maximum data rate is **64 kSPS** at OSR 64; 32 kSPS is OSR 128; the 8 kSPS crank burst is OSR 512. On classic ESP32, **LEDC cannot reach 8.192 MHz cleanly** (its APB-derived divider quantises badly up there); MCPWM and RMT are worse. Realistic options: (a) run at **4.096 MHz** (low-power mode, **1.14 mA instead of 2.07 mA**, still 32 kSPS max — which suits us), (b) `I2S` master clock output (MCLK) which can hit 8.192 MHz from the APLL with good jitter, or (c) a discrete 8.192 MHz MEMS oscillator (~$0.50, ~1.5 mA — must sit behind the load switch or it costs more than it's worth). **Recommendation: I2S/APLL MCLK at 8.192 MHz for crank bursts, and accept 4.096 MHz if APLL jitter degrades the noise floor.** The R13 33 Ω series is already there for edge-rate control. Measure ENOB both ways before choosing. *(Note that **current-detect mode explicitly requires CLKIN to be stopped** — it runs off the internal oscillator — so whichever clock source you pick must be cleanly gateable.)*
3. ~~**MAX40056 shutdown.**~~ ✅ **CLOSED.** The 8-pin µMAX/WLP pinout is fully enumerated in the datasheet — RS+, COP, VDD, OUT, RS−, CIP, GND, REF — and contains **no EN or SHDN pin**. Hardware item #2 (load switch on +3V3_ANA) is **mandatory**. Bonus finding: `COP`/`CIP` give you a free programmable overcurrent comparator with a push-pull digital output, usable as an ARMED-state wake and as a hardware parasitic-drain trip.
4. **BLE modem sleep without a 32.768 kHz crystal.** ESP-IDF can run the BLE low-power clock from the main XTAL, but **light sleep cannot be used in that configuration at all**, and if the external crystal is selected in menuconfig but not physically detected at BLE init, **the stack silently falls back to the main XTAL** — you get the degraded behaviour with no error. The internal RC path exists but has poor accuracy. I budgeted the pessimistic case (0.50 mA for BLE). ⚠️ **The published measurements suggest the pessimistic case is very pessimistic**: advertising at a 1000 ms interval with light sleep is reported at ~0.5–1.5 mA *at 3.3 V*, i.e. roughly a quarter of that at 12 V. **Measure it on our board, with `CONFIG_PM_ENABLE` on, before deciding.** If it works, item #4b's crystal is still worth $0.30 for the RTC-drift fix alone (see §5.3).
5. **The ESP32-E / DevKitC-32D naming, and the re-spin question.** Treated as classic ESP32 throughout — WROOM-32D and -32E are pin-compatible, both Bluetooth 4.2, same constraints. ⚠️ **-32D is legacy; specify -32E/-32UE for a new layout.** If there is *any* chance of a re-spin to a newer SoC, that changes the BLE power line item substantially and would be the highest-leverage part swap available — **but pick carefully: ESP32-C6 keeps Wi-Fi 6 + BLE 5 + 802.15.4, while ESP32-H2 has NO Wi-Fi at all** (BLE 5 + 802.15.4 only) and would delete architecture (c) permanently. The "~45–60 µA average advertising" figure quoted for these parts is **UNVERIFIED and entirely interval-dependent**; get a real number at our advertising interval before it becomes a design assumption. Worth 30 minutes of the team's time before the V2 layout is frozen.
6. **Barcode commissioning.** Battery labels are not standardised. Group size, CCA and Ah are usually *printed* but rarely *encoded*. Plan: store `label_raw` + `label_format` verbatim, parse best-effort into `label_parsed`, and always show the user an editable confirmation form pre-filled from a group-size lookup table. Do not promise "scan and done."
7. **NEW — the OCV→SoC curve per chemistry.** `batteries.chemistry` exists; the curve behind it does not yet. Flooded and AGM differ by 0.2–0.3 V at the same SoC, EFB and gel differ again, and every published table carries a "varies by manufacturer, temperature, age and condition" caveat. Ship the flooded curve first, **gate `soc_*` alerts on `chemistry != 'unknown'`**, and collect data before claiming a percentage to a user.
8. **NEW — `server_seq` cursor safety.** Pick one of the three mitigations in §5.3 and write it down. This will not surface in single-user testing.
9. **Pinning discipline applies here too.** The four immutable inputs on a telemetry row (`vehicle_id`, `device_id`, `battery_id`, `device_seq`) are pinned at ingest for exactly the reason booking fees are pinned in gohustle: a value re-derived later from "current state" silently rewrites history, and nobody notices until the number is already wrong in front of a customer. ⚠️ **`ts_ms` must join that list** — §5.3 originally had it mutable, which is the same mistake in a different column.

---

### Sources

**Primary datasheets (fetched and read for this revision):**
- [ESP32 Series Datasheet v5.3 (Espressif)](https://www.espressif.com/sites/default/files/documentation/esp32_datasheet_en.pdf) — Table 5-2 power modes, Table 5-4 RF current
- [TI ADS131M02 datasheet, SBAS853A](https://www.ti.com/lit/ds/symlink/ads131m02.pdf) — §5.5 power supply table (6.2 / 3.4 / 1.9 / 1.8 mW, 3.9 µW standby), §8.4.6 Current-Detect Mode, §8.5.1.5 DRDY
- [TI ADS131M02 product page](https://www.ti.com/product/ADS131M02)
- [ADI MAX40056F/T/U datasheet](https://www.analog.com/media/en/technical-documentation/data-sheets/MAX40056F-MAX40056U.pdf) — supply current, 8-pin µMAX/WLP pin description (COP, CIP, no SHDN)
- [ADI MAX40056U product page](https://www.analog.com/en/products/max40056u.html)
- [TI LM656x5-Q1 datasheet, SNVSCH2A](https://www.ti.com/lit/gpn/LM65625-Q1) — 3–65 V (70 V transient <100 ms), IQ 2.1 µA fixed / 2.5 µA adjustable / 0.85 µA shutdown
- [TI LM65625-Q1 product page](https://www.ti.com/product/LM65625-Q1)
- [TI LM1117 datasheet](https://www.ti.com/lit/ds/symlink/lm1117.pdf) — 5 mA typ / 10 mA max quiescent
- [TI TPS7A02 datasheet](https://www.ti.com/lit/ds/symlink/tps7a02.pdf) — 25 nA IQ, 3 nA shutdown, Vin 1.5–6.0 V
- [TI TPS7B81-Q1 datasheet](https://www.ti.com/lit/ds/symlink/tps7b81-q1.pdf) — 40 V, 150 mA, **2.7 µA typ / 4.5 µA max** IQ
- [TI TLV767-Q1 datasheet](https://www.ti.com/lit/ds/symlink/tlv767-q1.pdf) — 16 V, 1 A, **50 µA typ** IQ
- [ST TS881 datasheet](https://www.st.com/resource/en/datasheet/ts881.pdf) — ~210 nA typ, 0.85–5.5 V, 2 µs propagation
- [ADI LTC2944 datasheet](https://www.analog.com/media/en/technical-documentation/data-sheets/2944fa.pdf) — 3.6–60 V, chemistry-agnostic coulomb counter
- [ADI MAX17261 product page](https://www.analog.com/en/products/max17261.html) — ModelGauge m5 EZ (Li-ion; **not** applicable to lead-acid)
- [NXP P3T1755 datasheet](https://www.nxp.com/docs/en/data-sheet/P3T1755.pdf) — ~0.2 µA shutdown

**Standards and references:**
- [ESP-IDF ADC API reference (ESP32)](https://docs.espressif.com/projects/esp-idf/en/v4.4/esp32/api-reference/peripherals/adc.html) — 6 dB attenuation full scale ≈2.2 V, suggested ranges
- [ESP-IDF: Low Power Mode in Bluetooth LE Scenarios](https://docs.espressif.com/projects/esp-idf/en/stable/esp32/api-guides/low-power-mode/low-power-mode-ble.html) — 32.768 kHz crystal requirement, `CONFIG_BTDM_CTRL_LPCLK_SEL_EXT_32K_XTAL`, main-XTAL/light-sleep incompatibility
- [Espressif ESP-FAQ — Bluetooth LE](https://docs.espressif.com/projects/esp-faq/en/latest/software-framework/bt/ble.html) — silent fallback to main XTAL if the crystal is not detected
- [TI Application Brief: Protection against Unsuppressed Load Dump (SNOAAA1)](https://www.ti.com/lit/pdf/snoaaa1)
- [MCC: Quick Guide on Automotive Load Dump Protection (ISO 16750-2)](https://solutions.mccsemi.com/news/application-note-quick-guide-on-automotive-load-dump-protection-iso-16750-2) — Test A up to 101 V for 12 V systems; pulses 5a/5b moved out of ISO 7637-2
- [Vishay/EDN: Load dump protection — old vs. new ISO standards](https://www.vishay.com/docs/49748/49748.pdf)
- [Footprint Hero — Lead Acid Battery Voltage Charts](https://footprinthero.com/lead-acid-battery-voltage-charts) — flooded vs AGM rest-voltage tables
- [Battery University BU-403: Charging Lead Acid](https://www.batteryuniversity.com/article/bu-403-charging-lead-acid/)

**Measurement blogs (secondary — treat as indicative, not spec):**
- [ESP32 power consumption in BLE mode — advertising, scanning, connected (Hubble)](https://hubble.com/community/guides/esp32-power-consumption-in-ble-mode-what-to-expect-from-advertising-scanning-and-connected-states/) — ⚠️ this page exists but **does not support the ~70 mA advertising figure it was cited for**; see C33
- [ESP32 deep-sleep: datasheet vs. measured on dev boards (Hubble)](https://hubble.com/community/guides/esp32-deep-sleep-current-what-the-datasheet-says-vs-what-you-ll-actually-measure/) — UNVERIFIED, not re-fetched for this revision
- [ESP32 Power Consumption & Sleep Modes (DeepBlueMbedded)](https://deepbluembedded.com/esp32-sleep-modes-power-consumption/) — board-vs-chip overhead caveat