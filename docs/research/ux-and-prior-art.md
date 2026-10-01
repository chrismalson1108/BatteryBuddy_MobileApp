# Prior art and product/UX design

<!--
Generated from a multi-agent research pass on 2026-08-20. Every report was
written by a domain agent and then rewritten by an adversarial fact-checker
whose job was to catch hallucinated packages, wrong constants and claims stated
with false confidence; each carries its own "CORRECTIONS MADE" section.

Treat anything marked UNVERIFIED as exactly that. Where a document and the
measured hardware disagree, the hardware wins.
-->

I have everything I need. Here is the corrected report.

---

# BatteryBuddy — Product IA & Screen Specification
**Role: Product / UX Lead · v1.1 (fact-checked) · 2026-08-20**
**Grounded on the confirmed "BatteryBuddy V1" KiCad schematic (ESP32-WROOM-32D + ADS131M02QPWRQ1 + MAX40056 + P3T1755DP)**

---

## CORRECTIONS MADE

Verified against manufacturer datasheets (TI SBASAE7, Maxim/ADI MAX40056, NXP P3T1755) pulled and text-extracted directly, plus vendor and standards sources. Parts all exist; the numbers attached to them frequently did not.

### Blocking hardware errors (fix before the design review)

1. **ENOB claim was wrong by ~3 bits at the rate that matters.** §2.1(b) claimed "~19–21 effective bits." TI Table 7-2 for the ADS131M02-Q1 at gain 1: **16.8 bits @ 32 kSPS**, 19.4 @ 1 kSPS, 20.3 @ 250 SPS. You cannot have 600 A and 3 mA at one OSR — the 17.6-bit requirement the report derives is *greater* than the 16.8 bits available at crank rate. Rewrote §2.1(b) around **OSR switching** (crank mode vs rest mode), which is a stronger argument and is what the part is actually for.
> **RESOLVED ON THE BUILT BOARD (2026-10-01, audit W2-052/W2-104).** The REF-threshold hazard below belongs to the 2026-08-20 pre-build schematic. On the ordered V1 board nothing drives `CURR_SENSE_REF` externally: it touches only the MAX40056's REF pin, R11 (1 kOhm, REF to the ADC's AIN0N leg), R9 (15 kOhm, REF to CIP), and the bypass capacitors C15 10 nF and C16 1 uF; R10 is a 270 ohm LED ballast on +3.3V for D2 (as-built `V1 PCB.kicad_pcb`; see `docs/HARDWARE_FINDINGS.md` for the lines). **Do not follow the recommendation below to depopulate R10 or R11: depopulating R11 opens AIN0N.** What survives is that the current channel has never been zeroed on hardware.

2. **MAX40056 REF pin is a latent hardware bug.** The report says REF is driven to "~1.65 V from R10/R11." The part has an **internal 1.5 V reference**, and an external reference only overrides it above the **VREF_TH switching threshold of 1.65–1.75 V**. A 1.65 V divider sits exactly *on* the bottom edge of that window — the part may use 1.5 V or 1.65 V depending on the unit and temperature. Flagged as a stop-and-verify item; recommended the internal 1.5 V reference, which closes the signal chain cleanly.
3. **MAX40056 gains were never stated and the variants matter enormously.** F = **50 V/V**, T = **20 V/V**, U = **10 V/V** (datasheet §Detailed Description eq. 1). Added a worked signal chain with real numbers.
4. **The CSA's input offset is ~50 mA equivalent** (5 µV typ over a 100 µΩ shunt) — larger than the entire parasitic-drain signal. This makes S-29's zero-offset self-check mandatory rather than nice-to-have, and forces a distinction the report blurred between **resolution** (~1 mA, achievable) and **absolute accuracy** (offset-bound until corrected). Rewrote the S-39 demo claim accordingly.
5. **ESP32-WROOM-32D is NRND** (Not Recommended For New Designs, per Espressif's own datasheet cover). Worse, the report's V2 recommendation — WROVER — is **also NRND**. Changed the roadmap recommendation to **ESP32-S3**.
6. **The voltage divider draws ~827 µA continuously** (12.6 V / 15,231 Ω). That is a large share of the product's own parasitic budget and directly contradicts the S-38 promise. Added as a flagged design tension.

### Wrong numbers and misattributed facts

7. **ADS131M02-Q1 does 64 kSPS, not 32.** Nine OSR settings (64–16384); OSR 64 is unlocked by the **TBM bit** in the CLOCK register. The report's 32 kSPS figure is correct for OSR 128 but silently forgoes 2× headroom.
8. **Midtronics uses a small-signal AC excitation, not "millisecond low-current pulses."** The report also **contradicted itself** two paragraphs later by correctly calling it "AC conductance."
9. **SAE J537 conflated two different tests.** J537/BCI is 30 s at the CCA rate at −18 °C holding ≥7.2 V. The "15 s / 9.6 V" test is the separate conventional shop load test at half CCA and a warmer temperature. Also added that **EN/DIN/IEC 60095 rate CCA differently** — which matters for a product whose headline is "measured vs rated."
10. **Victron "30 discharge-cycle history records" is wrong** → 30 days of daily history (45 days of trends in newer firmware), plus cumulative discharge statistics. Cycle = dip below 65% then charge above 90% SoC. "1 Hz" is the **logging/reporting** rate, not the ADC rate (it medians ~128 samples internally).
11. **Ancel BM200 stores ~70 days, not 30**, is Bluetooth 4.2, and also does **GPS locating and trip route logging**. BM300 Pro is BT 5.3 and 6/12/24 V.
12. **Bluetti does not make coulomb-counting shunt monitors** (they make power stations). Replaced with Victron BMV-712 / Renogy / AiLi.
13. **Warranty statistic attributed and restated.** The real figure (Battery University, citing a German luxury carmaker) is that **1 in 2 warranty returns had no fault found**, and factory defects are 5–7% of claims — not "half are undercharged."
14. **Anti-alias band limit was attributed to the wrong filter.** The 14 kHz RC math is right, but the actual limiter at 32 kSPS is the **sinc3 digital filter at 0.262 × ODR = 8.4 kHz**. At 64 kSPS the RC becomes the limiter — which is the real reason to care about it.
15. **BLE throughput stated far too confidently.** "10–20 kB/s" is a plausible mid-estimate in a range that spans **~5 kB/s (reported on iOS) to ~90 kB/s (ideal)**. Widened and marked as must-measure. Also: ESP32 is BLE 4.2, so no 2M PHY — which *supports* the report's tiering argument.
16. **"~300 kB free heap with BLE + WiFi up" is too optimistic** — practical figures are well under 200 kB. Marked measure-before-designing.
17. **APLL cannot output 8.192 MHz directly** — its range is 16–128 MHz. The 8.192 MHz MCLK comes from dividing APLL in the I2S clock tree. Conclusion unchanged, mechanism corrected.
18. **ISO 7637-2 → ISO 16750-2** for load dump (moved in 2011).
19. **WPA2-Enterprise is supported by ESP-IDF** — calling it "unsupported" is a product decision, not a hardware limit. Reworded honestly.

### Internal contradictions

20. **Tier B arithmetic doesn't close**: 24 kB implies 2-byte samples while every other tier uses 3-byte. Fixed to 36 kB, or 24 kB with an explicit 16-bit envelope decision.
21. **Cross-reference error**: S-56 cites "the SoC/SoH explainer, §4" — it is §5.
22. **Mock-data inconsistencies**: "Start #128" against "Based on 14 starts"; an 800 A chart axis against a 600 A full-scale claim.
23. **"576 kB in 30 seconds to several minutes"** — at the stated 10–20 kB/s it is 29–58 s. "Several minutes" only holds at the low end of the real BLE range.

### Material additions

24. **The BM6 privacy scandal** — the strongest prior-art asset in the category and entirely absent. Reverse engineering showed the BM6 app exfiltrating GPS, cell tower IDs and WiFi beacon data to servers in Hong Kong and mainland China, contradicting its own app-store privacy labels, with the code obfuscated using libjiagu. This is a positioning gift and it reframes the Android location-permission copy.
25. **Global-chop mode** (√2 noise improvement, removes offset drift) and the **integrated negative charge pump** (inputs below ground — essential for a negative-post shunt). Both directly relevant, both missing.
26. **330 kΩ ADC input impedance at gains 1/2/4** loading the divider (~0.26% gain error) — which is precisely what the S-29 voltage trim corrects, so it strengthens that screen's justification.

### Verified correct (no change)

ADS131M02QPWRQ1 is a real orderable part (TSSOP-20 "PW", AEC-Q100 grade 1, tape-and-reel). P3T1755DP is real (NXP, I3C/I2C, 0.5 °C, 12-bit/0.0625 °C, TSSOP8). FSR = ±1.2 V at gain 1 with the internal 1.2 V reference. ODR = f_CLKIN/(2·OSR) and f_MOD = f_CLKIN/2. Divider ratio 0.0611 → 19.6 V full scale. 200,000:1 = 17.6 bits. 576 kB and 96 kB capture arithmetic. 30 µs × 500 A/ms = 15 A. RC corners 14 kHz / 284 kHz. ESP32 MCLK restricted to GPIO0/1/3 and GPIO0 being a strapping pin. LEDC giving 8.000/10.000 MHz but not 8.192. `NSBluetoothAlwaysUsageDescription`, Android 13+ `POST_NOTIFICATIONS`, Android 12+ `BLUETOOTH_SCAN` + `neverForLocation`. iOS cannot enumerate SSIDs. WCAG 7:1 AAA / 4.5:1 AA. ~8% male CVD prevalence. BM2 ~1–1.5 mA. Topdon BT100, Ancel BM200/BM300, CTEK Battery Sense, Midtronics MDX/GRX/DSS all real.

---

## 0. The one-sentence product

> **Every modern car already has a shunt-based battery sensor on the negative post. The owner never gets to see it.** BatteryBuddy is that sensor, plus the screen — and unlike every consumer BLE dongle on the market, it measures voltage *and* current *at the same instant* fast enough to capture the only moment that tells the truth about a starting battery: the crank.

Everything in this document flows from that positioning. If a screen does not either (a) earn trust in a number, or (b) turn a number into a decision, it does not ship in v1.

---

## 1. Prior art survey

### 1.1 The market, mapped

There are four distinct product classes, and they have almost no overlap. Our device sits in a gap that currently has nothing in it.

| Class | Examples | What it measures | Always-on? | Current sense? |
|---|---|---|---|---|
| Cheap BLE voltage monitor | BM2, BM6, Ancel BM200/BM300, CTEK Battery Sense | Terminal voltage (+ temp on some) | Yes | **No** |
| Handheld conductance tester | Topdon BT100, Foxwell, Autel | AC conductance, OCV, crank V | No (spot test) | Indirect |
| Professional tester | **Midtronics** (MDX/GRX/DSS), Bosch BAT | Conductance→CCA, SoH, SoC, starter test, charging test, ripple | No (spot test) | Some models, clamp |
| Coulomb-counting shunt monitor | **Victron SmartShunt / BMV-712**, Renogy, AiLi | V, I, Ah, SoC, time-to-go | Yes | **Yes**, but slow (≈1 Hz reported) |
| **BatteryBuddy** | — | V + I **simultaneous at kSPS**, temp, crank waveform, coulomb count | Yes | **Yes, fast** |

> **CORRECTED:** the original table listed **Bluetti** as a coulomb-counting shunt monitor. Bluetti makes portable power stations, not battery shunts. Replaced with Victron's BMV-712 (the display-equipped sibling of the SmartShunt) and AiLi, which are the actual category members alongside Renogy.

### 1.2 Product-by-product

**BM2 / BM6 (≈$20–30, the category volume leader)**
Surfaces live voltage, a "cranking test" (minimum voltage during start), a "charging test" (alternator voltage), a rolling ~30-day voltage chart, and a headline "battery health %". BM6 adds temperature.

- *Gets right:* the three-moment mental model — **rest / crank / charge** — is exactly correct and they shipped it first. Very low self-drain (BM2 is advertised around 1 mA and commonly measured near 1.5 mA average, which is a real engineering achievement and the reason people leave it installed). Price makes it disposable.
- *Users complain about:* very short BLE range, so you must stand at the car; connection failures on specific phones; a translated, cluttered UI; and — the killer — **wrong readings presented with total confidence.** One reviewer's monitor reported 6.5 V on a perfectly good battery *(single anecdote from the JustUseApp review corpus — treat as illustrative, not as a measured failure rate)*. The app had no way to express doubt, so the user's only options were "believe a lie" or "distrust the product forever."
- **⚠️ ADDED — the BM6 privacy story, and it is the single best positioning gift in this survey.** Independent reverse engineering of the BM6 app found it transmitting **GPS coordinates, cell tower IDs and WiFi beacon data to servers in Hong Kong and mainland China on a continuing basis**, while its Google Play and App Store privacy labels claimed no personal data was collected or shared. The app was obfuscated with **libjiagu**, which is hard to read as anything but deliberate. The community response was to write open tooling (`bm6-battery-monitor` on GitHub) that reads the device over BLE **without** the vendor app at all.
  Note also that **Ancel's BM200 markets GPS car locating and trip route logging** as features — so location collection in this category is normalised, not exceptional.
  *Design lesson:* a "we never collect your location, and here is the permission text that proves it" stance is a genuine, checkable differentiator in this exact product category, not boilerplate. Put it on a slide. It also means our Android `neverForLocation` decision (S-03) is a **competitive** claim, not just a compliance detail.
- *Design lesson for us:* **an unqualified number is a liability.** Our calibration step and our confidence display exist because of this exact review corpus.

**Ancel BM200 / BM300**
Same voltage-only physics, better packaging. Explicit Cranking Test / Charging Test / Voltage Test structure, real-time graphs, trip recording, alarms. BM200 markets sampling "each hundredth of a second when the engine is starting" — i.e. **100 Hz, voltage only.**

> **CORRECTED:** history is **~70 days** of tracking records (vendor claim), not 30. BM200 is **Bluetooth 4.2**; the current BM300 Pro is Bluetooth 5.3 and covers 6/12/24 V. BM200 also advertises GPS locating, trip logging, and monitoring up to 4 vehicles.

- *Gets right:* mirroring the shop's test sequence; graphing the crank at all; the multi-vehicle idea, which validates our fleet card.
- *Limits:* 100 Hz voltage with no current is not a crank measurement, it is a crank *symptom*. You cannot separate "weak battery" from "dragging starter" from "corroded ground" — which are three different repair bills. **We can, because we have the current channel.**

**Topdon BT100 (consumerized conductance tester)**
Clip on, run a test, get SoH %, SoC %, **measured CCA vs rated CCA**, internal resistance in mΩ, a cranking test (crank voltage + crank time) and a charging test (loaded/unloaded voltage + ripple). Covers Flooded / AGM flat-plate / AGM spiral / Gel / EFB across 100–2000 CCA and supports 10 international battery standards.

> **CORRECTED:** the original treated "BT Mobile" and "BT100" as two hardware products. **BT100 is a standalone unit with a 2-inch backlit LCD and no internal battery** (it powers from the vehicle); **"BT Mobile ProS" is TOPDON's Android app.** The **shareable report** claim therefore does not belong to the base BT100 — it belongs to the app-connected models (BT100W and the BT200/BT300 line). ⚠️ **UNVERIFIED:** which specific SKU produces the shareable PDF. Confirm before citing it as prior art in the deck, because a panel member who owns a BT100 will know.

- *Gets right:* the **measured-vs-rated pairing** is the single most persuasive number in this entire category, and a report is a trust artifact people screenshot and send to their mechanic. We should steal the report wholesale.
- *Limits:* it is a spot check. No trend, no history, no unattended detection, and you must go out to the car with a phone every time. It cannot see the 6 a.m. cold start that actually fails.

**CTEK Battery Sense / CTEK app**
Voltage + temperature, SoC %, a traffic light, brand trust.
- *Gets right:* ruthless minimalism. One number, one colour, no jargon. This is the correct **consumer** register, and we should be able to collapse to exactly this on the fleet card.
- *Limits:* voltage-only, thin history, connectivity complaints.

**NOCO Genius + app**
Charger-centric: charge stage, %, health checks *while plugged in*.
- *Gets right:* engaging the user at the moment they already care (they're charging because they're worried).
- *Limits:* knows nothing when unplugged, which is 99% of the battery's life.

**Victron SmartShunt + VictronConnect (the engineering gold standard)**
V, I, P, consumed Ah, SoC %, **time-to-go**, min/max, deepest discharge, last/average discharge, cumulative Ah drawn, cycle count, full/partial charge counters, alarms, and a deep settings tree (Peukert exponent, charge efficiency factor, tail current, charged-voltage threshold).

> **CORRECTED — three separate errors in the original:**
> - **History:** not "30 discharge-cycle history records." VictronConnect stores **30 days of daily history**, with recent firmware extending the Trends tab to **45 days**, alongside cumulative lifetime discharge statistics. Different thing, different shape.
> - **Cycle definition:** Victron counts one cycle when SoC dips **below 65% and is then charged above 90%**. Worth knowing, because we will be asked what *our* cycle definition is, and "we use Victron's" is a perfectly good answer.
> - **Sample rate:** "It is 1 Hz" describes the **logging and reporting** rate. Per Victron community documentation the ADC oversamples (on the order of 128 samples, median-filtered) and the processor reads, converts and stores once per second. The *exposed* resolution is 1 s. The report's conclusion is unaffected — **1 Hz storage still sleeps straight through a crank** — but state it as the logging rate, because someone who has read the forums will correct you otherwise.

- *Gets right:* **honesty and completeness.** It exposes "synchronise SoC" rather than pretending the estimate is magic. `Time-to-go` is the most-loved metric in the whole category because it is an *answer*, not a *measurement*. The history records are genuinely diagnostic.
- *Users complain about:* the settings tree is overwhelming for non-experts, and — critically — **SoC inaccuracy is almost always traced back to misconfiguration the app allowed.** The app does not defend the user from bad input. Also: BLE disconnects when the app is backgrounded and must be re-established (a repeated feature request is background refresh); the History tab does not lay out well on the smallest iPhones; and users with several devices can't tell them apart because naming is limited.
- *And the gap:* SmartShunt is built for house banks. It has **no starting-battery concepts at all** — no CCA, no internal resistance, no crank capture. It would sleep straight through the event we care most about.
- *Design lessons:* (1) expose the sync/anchor concept, don't hide it; (2) **never let the user enter a configuration that silently poisons the estimate** — validate, and show the consequence; (3) design the small-phone layout first; (4) name and photograph devices from the first screen.

**Midtronics — the professional standard, and our report template**
A Midtronics test produces, on one printout:

- measured **conductance (Siemens)**
- **measured CCA vs rated CCA** (e.g. "312 / 550 — 57%")
- **State of Health %**
- **State of Charge %** and open-circuit voltage
- battery type (flooded / AGM / EFB) and rated spec as entered
- temperature at time of test
- a **decision**: `GOOD` · `GOOD — RECHARGE` · `CHARGE & RETEST` · `REPLACE` · `BAD CELL`
- separately, a **starter test** (cranking voltage, crank time) and a **charging system test** (charging voltage at idle and under load, ripple detected)
- date, technician, VIN/mileage

> **CORRECTED — method.** The original said it "applies short (millisecond) low-current pulses, measures the voltage response." It does not. Midtronics conductance testing — the Champlin technique, originally developed at Motorola in the 1970s and licensed to Midtronics — **injects a small AC signal and measures the AC current response**, deriving conductance (the plate surface available to produce current) and mapping it to CCA through an empirical model. This matters twice over: it is the reason a conductance test works on a partly discharged battery, and **the original report contradicted itself two paragraphs later** by correctly describing "the AC conductance a Midtronics reports." Only the AC description is right.

- *Gets right — and this is the most important lesson in the document:* **it separates the verdicts.** Battery test, starter test, charging test are three answers, not one. The #1 misdiagnosis in this entire category is telling someone their battery is bad when their alternator is failing. Midtronics structurally cannot make that mistake. Neither will we.
  It also has `CHARGE & RETEST` — the state that distinguishes **flat** from **failed**. Consumer apps almost universally omit this and it is the single most common real-world condition.
  And the printed report is a *persuasion* object: "measured 312 of 550 CCA" beats "your battery is weak" every time.
- *Limits:* conductance is an inference, and it is known on enthusiast forums to mis-call batteries at the margins; it is a **spot test at one temperature and one SoC**, and results skew on a surface-charged or deeply discharged battery; and it cannot see parasitic drain or a battery that only fails at −10 °C at 6 a.m.

**OEM Intelligent Battery Sensors (IBS)**
Many European vehicles — broadly from the late 2000s onward, and effectively universal with start-stop *(approximate; adoption dates vary by manufacturer and model line, so do not put a hard year on a slide)* — carry a shunt + ADC + temperature sensor on the negative post feeding the ECU's smart-charging strategy. Same architecture as ours. The data goes to the alternator regulator and, on replacement, requires a scan-tool "battery registration."
- *The framing:* the manufacturer trusted this measurement enough to run the charging system off it. The owner just never gets to see it.

### 1.3 How the field visualises a crank event — and why it's thin

Nobody in the consumer space plots current during a crank, because nobody in the consumer space measures it.

- BM2/BM6/Ancel: a **single scalar** ("cranking voltage: 9.6 V") or a coarse voltage-vs-time line at ~100 Hz. Enough to see a dip; not enough to see *why*.
- Topdon/Midtronics starter test: crank voltage and crank duration as two numbers, sometimes crank amps from a clamp on pro units.
- Victron: nothing — 1 Hz logging averages the entire event into a single sag.
- Scope-based diagnostics (PicoScope + current clamp) in professional workshops **do** show V and I through a crank, with per-compression current pulses visible, and technicians use it for compression diagnosis. It is a four-figure tool *(price varies substantially by kit and clamp — do not quote a specific figure you have not checked)* with a laptop and a technician who knows what they're looking at.

**Our differentiator is bringing the PicoScope picture into a consumer app, automatically, on every start, with the interpretation already done.**

---

## 2. What our hardware unlocks that voltage-only monitors cannot

### 2.0 The verified parts list (read this before quoting any spec)

| Designator | Part | Verified specs that matter |
|---|---|---|
| ADC | **ADS131M02QPWRQ1** (TI, SBASAE7) | Real orderable part. 2-ch simultaneous 24-bit ΔΣ. **AEC-Q100 grade 1**, −40…+125 °C. **20-pin TSSOP (PW)**, tape-and-reel. **Programmable data rate up to 64 kSPS.** PGA gain 1–128. Internal **1.2 V** reference → **FSR = ±1.2 V / gain**. Input impedance **330 kΩ at gains 1/2/4**. AVDD/DVDD 2.7–3.6 V. **Integrated negative charge pump** allows inputs below ground. CRC on comms and register map. Global-chop mode. |
| CSA | **MAX40056** (Maxim/ADI) — **variant not specified in the schematic notes; specify it** | Gains: **F = 50 V/V · T = 20 V/V · U = 10 V/V**. CM range **−0.1 V to +65 V**, protected to −5 V. **Internal 1.5 V reference** (1.485–1.515 V, 30 ppm/°C). **BW −3 dB = 300 kHz.** Input offset **5 µV typ**. Noise **150 nV/√Hz @ 10 kHz**. Rail-to-rail output (VOH = VDD−45 mV, VOL = 35 mV typ). Packages: **8-µMAX and 8-WLP only**. |
| Temp | **P3T1755DP** (NXP) | Real. I3C (12.5 MHz) / I²C (3.4 MHz). **±0.5 °C**, **12-bit = 0.0625 °C**, −40…+125 °C, 1.4–3.6 V, TSSOP8. |
| MCU | **ESP32-WROOM-32D** (Espressif) | 520 kB SRAM, 4 MB flash, no PSRAM, **Bluetooth 4.2** (no 2M PHY). ⚠️ **NRND — Not Recommended For New Designs**, stated on the datasheet cover. |

⚠️ **Two procurement notes that will come up in review.**
- **Automotive-grade mismatch.** The ADC is the **-Q1, AEC-Q100** part. The MAX40056's automotive-qualified orderables are the **`/V+` suffixed** ones (`MAX40056FAUA/V+`, `MAX40056TAUA/V+`, `MAX40056UAUA/V+`). Pairing an AEC-Q100 ADC with a non-`/V` CSA is an inconsistency a faculty panel will notice and ask about. Either match them or have a reason.
- **The MCU module is NRND.** For a course project this is survivable and you should simply *say so* — "we inherited a WROOM-32D; it is NRND, here is the migration path." Silently shipping an NRND part in a design review is worse than owning it. See §2.4 for the corrected V2 recommendation.

### 2.1 The three physical advantages

**(a) Simultaneous sampling is the whole ballgame.**
The ADS131M02-Q1 samples AIN0 (current) and AIN1 (voltage) on the *same* modulator clock edge — the part has one modulator per channel, not a shared mux. During a crank, current slews fast. **Taking 500 A/ms as a working assumption** *(this is an assumed slew rate, not a measured one — measure it on the bench rig in §6.2 and replace this number with your own)*, a conventional multiplexed ADC with even 30 µs of channel skew mis-pairs V and I by **15 A** of phantom current — which, when you divide ΔV by ΔI to get internal resistance, is a tens-of-percent error on the exact number the product is selling. **Simultaneity is not a spec-sheet flourish; it is the precondition for a valid dV/dI.** Put this on a slide, with your measured slew rate on it.

The part additionally offers **channel-to-channel phase delay calibration** at 244 ns resolution (at f_CLKIN = 8.192 MHz), so any residual skew in the two analog paths — the CSA's 300 kHz bandwidth versus the divider's RC — is correctable in the ADC rather than in post-processing. Mention this; it is the answer to "but your two front ends have different group delay," which is a good question and one the original document had no answer to.

**(b) 24 bits buys dynamic range you spend by trading data rate — not decimal places, and not all at once.**

> **⚠️ THIS SECTION WAS WRONG AND THE CORRECTED VERSION IS A BETTER ARGUMENT. Read it before repeating the old one.**

The requirement is real: resolve **~600 A of crank current** and **~3 mA of parasitic drain** on the same channel. That is a 200,000:1 span = **17.6 bits** before you spend anything on noise. That is why the part is a 24-bit delta-sigma and not a 12-bit SAR — correct, and unchanged.

What was wrong is the claim that "the MAX40056 + ADC noise floor gives ~19–21 effective bits." **It does not, at the crank data rate.** TI's own Table 7-2 (gain 1, internal 1.2 V reference, 3.0 V AVDD, 25 °C):

| OSR | Data rate @ 8.192 MHz | Noise (µV RMS) | Dynamic range | **Effective resolution** |
|---|---|---|---|---|
| 64 | 64 kSPS | 75.34 | 81 dB | **15.0 bits** |
| 128 | 32 kSPS | 21.31 | 92 dB | **16.8 bits** |
| 256 | 16 kSPS | 10.68 | 98 dB | 17.8 bits |
| 1024 | 4 kSPS | 5.35 | 104 dB | 18.8 bits |
| 4096 | 1 kSPS | 3.38 | 108 dB | **19.4 bits** |
| 16384 | 250 SPS | 1.90 | 113 dB | **20.3 bits** |

So at 32 kSPS you have **16.8 bits — less than the 17.6 the span demands.** The original claim was not merely optimistic; it was self-defeating, because the requirement it derived exceeded the performance it asserted.

**The correct architecture, and the better story: the ADC changes OSR by mode.**

| Mode | When | OSR / rate | Why |
|---|---|---|---|
| **Crank capture** | Trigger fires | OSR 128 → **32 kSPS** (or OSR 64 → 64 kSPS) | Bandwidth is what you need; 16.8 bits is ample against a 600 A signal |
| **Drive / charge** | Engine running | OSR 1024 → 4 kSPS | Ripple analysis still resolved; power down |
| **Rest / drain** | Parked, asleep | OSR 4096–16384 → **1 kSPS – 250 SPS** | 19.4–20.3 bits, which is where the mA-level resolution actually lives |

This is a *feature of the part*, not a workaround: a delta-sigma lets you trade bandwidth for resolution **in firmware, without changing gain**, so the calibration constants stay valid across modes. A SAR would force a gain change and a discontinuity. That is the real answer to "why 24-bit delta-sigma," and it is more impressive than the original.

**A worked signal chain, since the original specified neither the CSA variant nor the shunt value:**

Take **MAX40056T (20 V/V)** and a **100 µΩ shunt**:
- ADC FSR ±1.2 V at gain 1 → CSA input full scale = ±1.2 / 20 = **±60 mV** → **±600 A**. Clean design point.
- Output at +600 A = 1.5 V (internal REF) + 1.2 V = **2.7 V**, inside the rail-to-rail output (VDD − 45 mV = 3.255 V). At −600 A = **0.3 V**, above VOL = 35 mV. **The chain closes with the internal reference and no headroom problem.**
- Shunt dissipation at 600 A = 36 W — brief, during crank only. Negligible at rest.

Resolution that chain actually delivers (ADC noise only, gain 1):

| Mode | Rate | ADC noise | At the shunt | **Current resolution (RMS)** |
|---|---|---|---|---|
| Crank | 32 kSPS | 21.31 µV | 1.07 µV | **≈10.7 mA** |
| Drive | 4 kSPS | 5.35 µV | 0.27 µV | ≈2.7 mA |
| Rest | 1 kSPS | 3.38 µV | 0.17 µV | **≈1.7 mA** |
| Rest (deep) | 250 SPS | 1.90 µV | 0.10 µV | **≈0.95 mA** |
| Rest (deep, global-chop) | 250 SPS | 1.34 µV | 0.07 µV | **≈0.67 mA** |

**Add global-chop mode.** TI: "In global-chop mode, noise is improved by a factor of √2" — and, more importantly for us, chopping removes the ADC's own offset and offset drift, which is the error term that matters most when the signal is 20 mA. The original document did not mention it. It belongs in the rest-mode configuration and in the S-39 register inspector demo.

**⚠️ And the finding that changes S-29 from nice-to-have to mandatory: resolution is not accuracy.**
The MAX40056's **input offset voltage is 5 µV typ**. Over a 100 µΩ shunt that is **50 mA of equivalent offset error** — larger than the entire parasitic-drain signal you are trying to measure, and that is the *typical* figure at 25 °C, before drift. Add the ADC's own offset (removable by global-chop) and the divider's tolerance.

So the honest statement, which is the one to put on screen and say to the panel, is:

> We can **resolve** changes of about 1 mA at rest. Our **absolute** zero is set by the front end's offset, which is tens of mA until it is trimmed — which is why the device trims it, and re-trims it automatically whenever the observed rest current goes physically negative.

That reframing does not weaken the demo. It is the difference between a project and a product, and it is exactly the calibrated humility §6.1(7) is asking for.

**(c) Bidirectional sensing — and a note on what "PWM rejection" is actually for.**

The MAX40056 gives one continuous **signed** measurement across charge and discharge: no range switching, no discontinuity at zero, and no blind spot at the moment the alternator takes over from the battery. Its common-mode range of **−0.1 V to +65 V** (protected to −5 V) comfortably covers a negative-post shunt, and the ADC's **integrated negative charge pump** handles inputs that swing slightly below ground — which a negative-post installation will do. **That combination is the real advantage and it is a good one.**

> **RESOLVED ON THE BUILT BOARD (2026-10-01, audit W2-052/W2-104).** The REF-threshold hazard below belongs to the 2026-08-20 pre-build schematic. On the ordered V1 board nothing drives `CURR_SENSE_REF` externally: it touches only the MAX40056's REF pin, R11 (1 kOhm, REF to the ADC's AIN0N leg), R9 (15 kOhm, REF to CIP), and the bypass capacitors C15 10 nF and C16 1 uF; R10 is a 270 ohm LED ballast on +3.3V for D2 (as-built `V1 PCB.kicad_pcb`; see `docs/HARDWARE_FINDINGS.md` for the lines). **Do not follow the recommendation below to depopulate R10 or R11: depopulating R11 opens AIN0N.** What survives is that the current channel has never been zeroed on hardware.

> **⚠️ CORRECTED — REF pin. Treat this as a stop-and-verify hardware item.**
> The original states: *"The MAX40056's REF pin sits at mid-rail (~1.65 V from R10/R11 off +3V3_ANA)."* Per the datasheet:
> - The part has an **internal 1.5 V reference** (1.485–1.515 V, 30 ppm/°C, 1% trimmed), and **the output's common-mode point is VREF**: `VOUT = (ISENSE × RSENSE) × GAIN + VREF`.
> - An external reference **only overrides the internal one above the reference-switching threshold `VREF_TH`, specified as 1.65 V min / 1.75 V max.**
> - **A divider set to 1.65 V therefore sits exactly on the bottom edge of that window.** Whether any given unit uses 1.5 V or 1.65 V as its zero point is then a function of part-to-part variation and temperature. That is a ~150 mV zero shift = **75 A of apparent offset** on the chain above, appearing and disappearing between units and across a temperature sweep.
> - Driving REF from a passive divider is additionally questionable because REF is an *output* for the internal reference; a high-impedance divider and a 1.5 V source will fight. Absolute max continuous current into REF is 5 mA.
>
> **Recommendation:** use the **internal 1.5 V reference**, depopulate R10/R11, and (per the datasheet's own suggestion) use REF to drive the ADC's negative input so the CSA and the ADC share a zero point and common-mode noise on that node cancels differentially. The worked chain in §2.1(b) assumes exactly this and closes cleanly. If the schematic as fabricated has the divider fitted, **measure REF on a real board across temperature before trusting a single current reading.**

> **⚠️ CORRECTED — "PWM rejection" is being mis-sold.** The MAX40056's headline feature is 500 ns recovery from ±500 V/µs common-mode PWM edges, and the datasheet is explicit that this is for **"phase current monitoring of inductive loads, such as motors and solenoids, where pulse width modulation is used to control the drive voltage."** A shunt on a battery post sees no PWM common-mode edges. The feature is harmless and you inherited it by choosing a good bidirectional part — but do not put it on a slide as a product advantage, because the first person who knows what it is will ask why a battery monitor needs motor-drive edge rejection. **Sell the bidirectionality, the 65 V common-mode range and the 5 µV offset. Those are the specs doing the work here.**

### 2.2 The nine features this unlocks

| # | Feature | Why only we can do it | User-facing headline |
|---|---|---|---|
| 1 | **True internal resistance** (mΩ) from a real crank, by dV/dI regression | Needs simultaneous V+I at kSPS | "6.1 mΩ — up 34% since new" |
| 2 | **Measured CCA vs rated CCA**, temperature-corrected, **every start** | Midtronics gives you this once, at the shop; we give it hundreds of times over the battery's life | "410 of 650 CCA" |
| 3 | **Real coulomb counting** — Ah in/out, charge acceptance, cycle count | Needs a calibrated shunt | Trustworthy SoC on a start-stop car |
| 4 | **Chronic-undercharge detection** ("recharge deficit") | Needs signed Ah integration across trips | "Your battery hasn't been full in 18 days. Short trips are killing it." |
| 5 | **Parasitic drain detection** with the module-sleep staircase | Needs mA resolution at rest, unattended, for 45+ minutes — i.e. **rest mode at OSR 4096+**, not crank mode | "Something woke up at 3:14 a.m. and drew 2.1 A for 40 min" |
| 6 | **Alternator ripple analysis** | Needs kSPS voltage + FFT; diode failure is a spectral signature | "Charging system: diode ripple abnormal" |
| 7 | **Captured crank waveform** with per-compression current pulses | Needs kSPS current | The screen that sells the product |
| 8 | **Cold-start prediction** | Needs R + its temperature coefficient + SoC + this engine's historical crank demand | **"Tomorrow's low is 18 °F. Predicted crank dip 9.1 V — marginal."** |
| 9 | **Starter-drag separation** | Rising crank *current* with flat battery R = the starter, not the battery | "Battery good. Starter draw up 22% — have it checked." |

**#8 is the consumer headline. #4 is the one that saves batteries.** Everything else is evidence.

### 2.3 What we must NOT claim (and should say so on screen)

Credibility with a faculty panel comes from the disclaimers as much as the claims:

- We have **no load bank.** We cannot perform an **SAE J537 / BCI cold-cranking test** — that test discharges the battery at its full rated CCA at **−18 °C for 30 seconds** and requires terminal voltage to stay at or above **7.2 V**. Our CCA is a **calibrated estimate** from measured dynamic resistance during a naturally occurring event.
  > **CORRECTED:** the original said "SAE J537 30-second/15-second load test," which fuses two different tests. J537/BCI is the **30 s / 7.2 V / −18 °C** procedure. The **15 s / 9.6 V** test is the separate conventional **shop load test**, run at *half* rated CCA and at ≥10 °C. Citing them as one standard is the kind of error that costs you the room.
- **⚠️ ADDED — "rated CCA" is not one number.** SAE/BCI, EN, DIN and IEC 60095 each define cranking performance with different currents, durations and end voltages, and a battery label may carry any of them (Topdon's BT100 supports ten standards for exactly this reason). Since **"measured CCA vs rated CCA" is our headline pairing**, the rating standard must be captured at S-27 and displayed alongside the number, or we will confidently compare our measurement against a rating computed under different rules. This is a functional requirement, not a footnote.
- We cannot test a battery **out of the vehicle**, and we cannot see **individual cells**.
- Our temperature sensor is on the **PCB**, not the battery post. We model the offset; we do not measure plate temperature. (The P3T1755DP itself is ±0.5 °C with 0.0625 °C resolution — the sensor is not the error term; its *location* is.)
- Internal resistance measured during a crank is **dynamic** resistance at high current — a different quantity from the **small-signal AC conductance** a Midtronics reports. Correlated, not identical. **Validation plan: correlate against a reference tester across ≥20 batteries and publish the scatter plot.**
- SoC on **LiFePO4** cannot be inferred from OCV in the flat mid-range; those packs are coulomb-count-only with endpoint sync, and the UI must say so when the user selects that chemistry.
- **⚠️ ADDED:** our **absolute** current accuracy at rest is bounded by front-end offset (tens of mA typ, before trim), not by the ADC. Say "resolves ~1 mA changes," never "accurate to 1 mA," until you have bench data that supports the stronger claim.

### 2.4 Hardware realities that shape the IA (flagged for the team)

**ADC_CLKIN (R13, 33 Ω series):**
The ADS131M02-Q1 requires an external master clock; the 33 Ω series resistor reads as source termination on an MCU-driven output, i.e. the intent is ESP32-sourced. Options, in order of preference:

1. **Discrete 8.192 MHz CMOS oscillator** — cleanest, decoupled from firmware, exact rates. Costs a part and a rail.
2. **ESP32 I²S MCLK derived from APLL** on GPIO0/GPIO1/GPIO3 — these are the *only* three pins that can carry MCLK on the classic ESP32; confirmed in ESP-IDF's I²S documentation. ⚠️ **GPIO0 is a strapping pin**; an oscillating output on it can break boot and download mode. GPIO1/GPIO3 are UART0 TX/RX on a DevKitC — check they are free on the actual board. APLL is shared with I²S and constrains other peripherals.
   > **CORRECTED — mechanism.** The original said "APLL can land on 8.192 MHz essentially exactly." The *conclusion* is right but the mechanism is not: **APLL_CLK's own output range is 16–128 MHz**, so it cannot produce 8.192 MHz directly. You get there by setting `use_apll = true` and `fixed_mclk = 8192000`, and the I²S clock tree divides APLL down. The achievable error is single-digit ppm. Say it that way, because "APLL outputs 8.192 MHz" is checkable and wrong.
3. **LEDC PWM** — trivial to implement, but only integer division of the 80 MHz APB clock: you get **8.000 MHz or 10.000 MHz, not 8.192**. Perfectly usable; every derived rate just scales. Note the duty-cycle resolution collapses to ~3 bits at these frequencies, which is fine for a clock but makes it visibly not a precision source.
4. **RMT** — don't. Wrong peripheral, coarse resolution, bursty.

**Consequence for the product, not just the firmware:** ODR = f_CLKIN / (2 · OSR), where f_MOD = f_CLKIN / 2 — both confirmed in the datasheet. At 8.192 MHz with OSR 128 → **32 kSPS**; at 8.000 MHz → **31.25 kSPS**. Either is fine — *but the firmware must know the true CLKIN*, because coulomb counting integrates I·dt and a 2.4% timebase error becomes a permanent 2.4% Ah error. If CLKIN derives from the ESP32's 40 MHz crystal it inherits the crystal's tolerance (typically ±10 ppm on a good module part, ⚠️ **UNVERIFIED for this specific module — check the WROOM-32D crystal spec**), which is excellent. A free-running discrete oscillator needs its own ppm spec. **The Diagnostics screen must display measured CLKIN and the resulting ODR** — see S-39.

> **⚠️ ADDED — you have 2× the headroom the document assumed.** The ADS131M02-**Q1** is specified for a **programmable data rate up to 64 kSPS**, via **OSR 64**, which is unlocked by the **TBM bit in the CLOCK register** (the base non-Q1 ADS131M02 tops out at 32 kSPS, which is probably where the 32 kSPS assumption came from). Nine OSR settings are available: 64, 128, 256, 512, 1024, 2048, 4096, 8192, 16384. At 64 kSPS you buy per-compression pulse resolution at the cost of dropping to 15.0 bits — a trade worth having on the table for the demo capture, and a good answer to "could you go faster?"

**Anti-aliasing — the RC is not what limits your band.**
From the BOM values shown: with 1 kΩ in each leg (R3/R11) and C19 = 5.6 nF differential, the **differential RC corner is ≈14.2 kHz** (1/(2π·2kΩ·5.6nF)), and the common-mode corner is **≈284 kHz** via the 560 pF caps. Both numbers check out.

> **CORRECTED — but the conclusion "the honest usable band is DC to roughly 10 kHz" attributes the limit to the wrong filter.** At 32 kSPS the band is set by the ADC's **sinc3 digital filter**, whose −3 dB point is **0.262 × ODR** (solve `[sin(u)/u]³ = 1/√2` on the datasheet's Equation 7) = **8.4 kHz**. The 14 kHz RC is not the binding constraint; the digital filter is.
> This matters in three ways: (i) quote **8.4 kHz**, not 10 kHz, and be able to derive it; (ii) the RC's real job in a delta-sigma is suppressing energy near f_MOD = 4.096 MHz and its multiples, not near ODR/2, so do not describe it as "the anti-alias filter for the sample rate"; (iii) **at 64 kSPS the sinc3 corner moves to 16.8 kHz and the 14 kHz RC becomes the limiter** — which is the actual, correct reason to care about those component values.
> Either way the band is ample for crank transients (sub-kHz) and alternator ripple (hundreds of Hz to low kHz). *Verify on the bench; do not quote from the BOM.*

> **CORRECTION (2026-10-01, audit W2-010/W2-104): the divider is R4 14.0 k + R5 1 k = 15.0 k, not 14.3 k + 931 ohm = 15.231 k.** R6 = 931 ohm is on AIN1N and is not part of the divider. The continuous divider draw is 0.84 mA at 12.6 V (0.80 mA at 12.0 V), about 1.5 % above the 827 uA quoted below; the loading error and the 0.26 % figure use the wrong source impedance too (the real divider's differential source impedance is 1865.6 ohm and the PGA loading is about 0.55 %, `VoltScale.h`). The text below is left as written.

**⚠️ ADDED — the divider is a continuous parasitic load, and it collides with your own product promise.**
R = 14.3 kΩ + 931 Ω = 15,231 Ω across the battery. At 12.6 V that is **827 µA drawn continuously, forever**, from the battery you are protecting — comparable to a BM2's *entire* self-drain, before the ESP32, the CSA and the ADC have drawn anything. S-38 promises to "state our own measured quiescent draw"; this is most of it.

There is a real design tension here and it is worth showing the panel rather than hiding it:
- Raising the divider 10× (143 kΩ + 9.31 kΩ) cuts it to **83 µA** — but the divider's Thévenin impedance rises to ~8.7 kΩ against the ADC's **330 kΩ input impedance at gains 1/2/4**, giving a ~2.6% gain error plus a temperature-dependent one.
- At the present values the Thévenin impedance is 874 Ω, so the loading error is **~0.26%** — small, stable, and **exactly what the S-29 voltage trim removes**. That is a good justification for S-29 that the original document did not have.
- A third option: gate the divider with a MOSFET and sample voltage duty-cycled at rest. Costs a part; kills the 827 µA; adds a settling requirement.

Whichever you choose, **measure the total device draw and put the number on S-38.** "The monitor must never be the reason the battery dies" is a promise with an arithmetic obligation attached.

**BLE 4.2 + 4 MB flash + no PSRAM — this forces a three-tier data model:**

A 3-second full-rate crank capture is 3 s × 32 kSPS × 2 ch × 3 B ≈ **576 kB**. WROOM-32D has 520 kB SRAM total and no PSRAM, so it **cannot hold 576 kB under any circumstances** — that part of the argument is unassailable and unchanged.

> **CORRECTED — the two supporting numbers were both optimistic.**
> - **"≈300 kB free with BLE + WiFi stacks up"** is not supportable. With both stacks initialised on a classic ESP32 without PSRAM, practical free heap is well under 200 kB and is frequently reported in the low hundreds of kilobytes at best; Espressif's own guidance is that moving Bluedroid's `.bss`/`.data`/heap into PSRAM recovers roughly 40–50 kB, which tells you how tight the internal-RAM budget is. ⚠️ **Measure `esp_get_free_heap_size()` on your own board with your own config and use that number.** The conclusion (you cannot buffer a full-rate capture) holds with enormous margin either way.
> - **"a realistic 10–20 kB/s sustained"** is stated far too confidently for a figure this variable. The honest range: Espressif documents ESP32↔ESP32 BLE 4.2 throughput up to ~700 kbps (~90 kB/s); a real-world Espressif issue reports **iOS transfers at ~5 kB/s**; iOS caps ATT MTU at 185 bytes and controls the connection interval. **Actual sustained throughput to a phone is a function of platform, connection interval, MTU, DLE and RF environment, and spans well over an order of magnitude.** Measure it in S-21/S-39 and *display* it, which the design already does. Note that the 1.4 Mbps figure sometimes quoted requires **BLE 5.0's 2M PHY, which the classic ESP32 does not have** — a fact that supports the tiering argument rather than undermining it.
> - Consequently: 576 kB is **≈30–60 s at 10–20 kB/s, and genuinely several minutes at the 5 kB/s end.** The original's "30 seconds to several minutes" is right only if you say which end of the range you are on. Unacceptable as a tap-to-view either way.

**Therefore, three tiers, and the UI must show which one you're looking at:**

| Tier | Content | Size | Transport | Latency |
|---|---|---|---|---|
| **A — Features** | ~20 scalars: V_rest, V_min, t_below_10V, I_peak, I_avg, duration, Ah, R (+CI), est. CCA, temp, verdict | ~200 B | BLE, always | Instant |
| **B — Envelope** | 1 kHz **min/max-per-bin** decimation, 3 s, both channels | **~36 kB at 3 B/sample; ~24 kB if the envelope is stored 16-bit** | BLE, on open | 2–10 s (link-dependent) |
| **C — Raw** | ~1 s window at full ODR around trigger | ~192 kB (≈200 kB) | **WiFi only**, on request | Next time the car is on WiFi |

> **CORRECTED — internal contradiction.** The original gave Tier B as "~24 kB," which only works at 2 bytes per value (1000 bins × 3 s × 2 ch × 2 values × 2 B = 24 kB) while every other tier is costed at **3 bytes**. At 3 B it is **36 kB**. Either is defensible — a 16-bit envelope is fine because a min/max envelope is a display artifact, not the analysis input — but **make it an explicit decision and state it**, rather than letting the arithmetic disagree with itself on the same page.

⚠️ **Decimate with min/max envelopes, never averaging.** Averaging destroys V_min, which is the number the entire product is about.

A **500 ms pre-trigger ring buffer** (0.5 s × 32 kSPS × 2 ch × 3 B = **96 kB**, always running) is mandatory — you cannot know a crank has started until it already has. Note this is already ~19% of total SRAM before the BLE stack, which is the practical reason Tier C is capped at ~1 s.

*Hardware roadmap note for the team:*
> **CORRECTED — do not spec a WROVER.** The original suggests "a WROVER (PSRAM) or larger flash in V2." **ESP32-WROVER is also NRND**, alongside the WROOM-32D you already have. Specifying one NRND part to replace another is the kind of thing that gets caught in review.
> **Recommend the ESP32-S3 instead** (e.g. ESP32-S3-WROOM-1 with PSRAM options): it is current silicon, offers integrated PSRAM variants, more internal SRAM, and — decisively for this product — **Bluetooth 5.0 with the 2M PHY**, which is the single change that would move Tier C from "WiFi only" toward "BLE, if you're patient." ⚠️ **UNVERIFIED:** the exact PSRAM/flash SKU and its BLE throughput on iOS in *your* configuration — benchmark before promising it. Ship V1 with Tier A + B as the product and Tier C as the engineering path.

**And one honesty consequence that shapes every screen:** WiFi draws on the order of 80–150 mA average on this silicon *(approximate; ESP32 Wi-Fi TX peaks are specified far higher and the average is entirely duty-cycle dependent — measure yours)* and cannot stay up; the device is **BLE-first, WiFi duty-cycled**. A car parked at an airport for a week has neither. Therefore **every reading in this app carries its age and its source**, and a stale value is never rendered green. This is the exact failure the BM2 reviews describe.

---

## 3. Information architecture

### 3.1 Object model (the IA is the object graph)

```
Account
 └── Site (optional, fleet only — "North Yard", "Home")
      └── Vehicle          name, YMM, VIN, plate, photo, odometer, driver
           ├── Device      MAC, firmware, calibration set, WiFi creds, health
           └── BatteryRecord   ← exactly ONE active, N retired
                ├── identity   brand, SKU, group size, chemistry,
                │              rated CCA + RATING STANDARD (SAE/BCI · EN · DIN · IEC), rated Ah
                ├── lifecycle  install date, purchase price, warranty end, retire date+reason
                └── Events
                     ├── CrankEvent      (Tier A/B/C capture)
                     ├── ChargeSession   (drive: Ah in, ripple, regulation)
                     ├── RestSession     (OCV anchor, drain profile)
                     ├── DrainEvent      (anomalous rest current)
                     └── Alert
```

> **ADDED:** `rating standard` on the battery identity, per §2.3. Without it, "410 of 650 CCA" compares a measurement to a rating whose definition you do not know.

**The `BatteryRecord` is the pivotal object.** SoH, CCA baselines, cycle counts and Ah throughput belong to the *battery*, not the vehicle — otherwise replacing a battery corrupts every trend forever. This is the mistake almost every competitor makes.

### 3.2 Navigation map

```
RootNavigator
├── AuthStack (first run only)
│   ├── S-01 Welcome / value carousel
│   ├── S-02 Sign in · Create account · Continue without an account
│   └── S-03 Permissions primer
│
└── MainTabs                                  [3 tabs — resist a 4th]
    ├── 🚗 Garage      → S-10 Fleet dashboard
    │     └── S-30 Vehicle detail
    │           ├── S-31 Crank events  →  S-32 Crank waveform  →  S-32a Request raw
    │           ├── S-33 Charging system detail
    │           ├── S-34 Rest & drain detail
    │           ├── S-35 Trends
    │           ├── S-36 Health report (shareable)
    │           ├── S-37 Battery record + past batteries
    │           ├── S-38 Device settings
    │           └── S-39 Diagnostics / live raw      [dev-toggle or demo mode]
    ├── 🔔 Alerts      → S-40 Inbox → S-41 Alert detail
    └── ⚙️ Settings    → S-50 root
          ├── S-51 Alert rules & thresholds
          ├── S-52 Units, theme, outdoor mode
          ├── S-53 Account & sharing
          ├── S-54 Data export
          ├── S-55 Developer & Demo mode
          └── S-56 Help & glossary  (incl. the SoC/SoH explainer, §5)

MODAL FLOWS (full-screen, dismissible, resumable)
  ADD DEVICE   S-20 Discover → S-21 Pair → S-22 Firmware
             → S-23 WiFi pick → S-24 WiFi password → S-25 WiFi progress
             → S-26 Vehicle → S-27 Battery → S-28 Install date
             → S-29 Calibrate → S-29b Baseline
  REPLACE BATTERY   S-60 Retire → S-61 New battery → S-62 Recalibrate → S-63 Done
  RECALIBRATE (standalone re-entry to S-29)
```

> **CORRECTED:** S-56 cited "the SoC/SoH explainer, **§4**." §4 is Screen specifications; the explainer is **§5**. Fixed.

### 3.3 Six information-design laws (enforced app-wide)

1. **No number without its age and its source.** Every value carries a provenance chip: `● Live BLE` · `☁ 2 h ago` · `⚠ 4 days ago`.
2. **No precision we don't have.** SoC rounds to 5%. R to 0.1 mΩ. CCA to 10. Never `78.34%`. **Rest current to 1 mA, never finer** — that is the resolution floor from §2.1(b), and quoting 0.1 mA would claim accuracy the offset budget cannot support.
3. **Measurement and inference are visually distinct.** Measured = solid. Inferred/predicted = **hatched**. One grammar, everywhere.
4. **Three verdicts, never one.** Battery · Starting · Charging (+ Drain when present). We will never tell someone to buy a battery when the alternator is the fault.
5. **Every verdict is one tap from its evidence.** A "Replace" badge that can't show you the 14 cranks behind it is an opinion.
6. **Degrade honestly.** Stale data goes **grey**, never stale-green. A spinner never replaces a last-known value.

### 3.4 The status taxonomy (one word + one glyph + one colour, never colour alone)

| State | Glyph | Meaning | Action |
|---|---|---|---|
| **Good** | ✓ | Within spec | none |
| **Watch** | ◐ | Degrading, still functional | monitor |
| **Charge** | ⚡ | **Flat, not failed** | drive it / put it on a charger |
| **Replace** | ✕ | Confirmed below threshold over N events | replace |
| **Service** | ⚑ | Charging system / starter / drain fault | diagnose the *vehicle* |
| **Unknown** | — | Insufficient data or stale | reconnect / wait |

`Charge` as a first-class state is lifted directly from Midtronics' `CHARGE & RETEST` and it is the most common real condition in the field.

---

## 4. Screen specifications

> Format for each: **Purpose · Key data · Primary action · Empty & error states**

### Onboarding & permissions

---

**S-01 · Welcome / value carousel**
- **Purpose:** establish in 15 seconds that this is not another voltage dongle.
- **Key data:** three cards — (1) *"Know before it strands you"* with the cold-start prediction mock; (2) *"See the actual start"* with a live-animating crank waveform; (3) *"Every vehicle, one screen"* with the fleet list. Real screenshots, not illustrations.
- **Primary action:** `Get started` · secondary `I already have an account`.
- **Empty/error:** none. Skippable. Never shown again after completion.

---

**S-02 · Sign in / Create account / Continue without an account**
- **Purpose:** account is required only for cloud alerts and multi-phone access; it must not gate first use.
- **Key data:** email + password / Apple / Google. A plainly worded third option: **`Use this phone only`** — full BLE functionality, no cloud, no push alerts when away from the car, and the app says exactly that.
- **Primary action:** `Continue`.
- **Empty/error:** offline → allow local-only path and queue account creation; invalid credentials → inline, never a modal; account exists → offer sign-in with the email prefilled.

---

**S-03 · Permissions primer**
- **Purpose:** ask *in context*, with reasons, before the OS dialog. Every permission we ask for badly costs us a one-star review; this is the cheapest screen in the app.
- **Key data:** four rows, each with a one-line reason and a `Why?` disclosure:
  - **Bluetooth** — "to talk to your BatteryBuddy." *(iOS: `NSBluetoothAlwaysUsageDescription`, required since iOS 13. Older deployment targets additionally want `NSBluetoothPeripheralUsageDescription`.)*
  - **Notifications** — "to warn you before a battery leaves you stranded." *(Android 13+: `POST_NOTIFICATIONS`)*
  - **Camera** — "to scan your battery's label." Asked later, at S-27, not here.
  - **Nearby devices / Location (Android only)** — ⚠️ On Android 12+ declare `BLUETOOTH_SCAN` with **`android:usesPermissionFlags="neverForLocation"`** so location is *not* required. If a legacy target API forces `ACCESS_FINE_LOCATION`, the copy must read: *"Android requires location permission to scan for Bluetooth devices. We never read, store, or transmit your location."* This is a top-5 complaint driver across every competitor app.
- **⚠️ ADDED — make the privacy stance explicit and competitive.** Given the documented BM6 behaviour (§1.2) and the fact that Ancel's BM200 ships GPS tracking as a *feature*, a single line here — *"We never collect your location. Unlike some monitors in this category, we mean it — see how we handle data."* — is a real differentiator, and it is the kind of claim a panel can verify by reading your manifest. Back it with an Info.plist / manifest screenshot on the privacy slide.
- **Primary action:** `Allow Bluetooth` (sequential, one at a time — never fire three OS dialogs in a row).
- **Empty/error:** denied → a persistent, dismissible banner on Garage with a deep link to OS settings, plus a clear statement of what's degraded ("we can't reach your device — history still works").

---

### Device discovery, pairing, and WiFi provisioning

---

**S-20 · Discover devices**
- **Purpose:** find the ESP32 advertising over BLE.
- **Key data:** live list of BatteryBuddy advertisements — device name, last 4 of MAC, **RSSI as a proximity bar** (`Very close · Close · Far`, not dBm), and a "not yet set up" badge.
- **Primary action:** tap a device → `Pair`.
- **Empty/error:**
  - *Scanning, nothing found (10 s):* "Make sure the device is connected to the battery and the LED is blinking blue. Stand within a few feet." + `Troubleshoot`.
  - *Bluetooth off:* one-tap OS prompt.
  - *Permission denied:* rationale + settings link.
  - *Already-claimed device:* "This device belongs to another account" → transfer flow.
  - *Multiple identical devices:* offer `Blink the LED` on the selected one to identify it physically. **This solves the exact "which device is which" complaint from VictronConnect reviews.**

---

**S-21 · Pairing**
- **Purpose:** establish the GATT connection, exchange keys, claim the device.
- **Key data:** progress with named steps (`Connecting → Verifying → Claiming`), device serial, firmware version. **Negotiate max MTU and request Data Length Extension here, then record both plus the measured throughput** — on iOS expect an ATT MTU capped around 185 bytes, and expect the negotiated connection interval to be set by the phone, not by you. Show all of it in Diagnostics; these three numbers are what determine whether Tier B feels instant or broken, and they are the numbers you will be asked for.
- **Primary action:** automatic; `Cancel` available.
- **Empty/error:** timeout → retry with a "move closer" hint; auth reject → factory-reset instructions; **connection dropped mid-claim** → the flow is resumable, not restarted from S-20.

---

**S-22 · Firmware check**
- **Purpose:** get onto a known-good firmware before commissioning, so calibration constants are interpreted correctly.
- **Key data:** current vs available version, changelog summary, size, estimated time. Warn: **firmware over BLE is slow** — at the throughputs in §2.4 a several-hundred-kB image is minutes, not seconds; offer "do this later over WiFi."
- **Primary action:** `Update now` / `Later`.
- **Empty/error:** offline → skip with a note; update failure → device must remain on the old image (A/B OTA slots — ESP-IDF's standard OTA layout supports this, and the 4 MB flash is the constraint on how large each slot can be ⚠️ **verify your partition table has room for two app slots plus NVS plus any local capture storage**); low-power warning → "don't disconnect the battery."

---

**S-23 · WiFi network picker**
- **Purpose:** get the device onto the home/yard network for bulk upload and cloud alerts.
- **Key data:** ⚠️ **the list comes from the device's own scan, relayed over BLE** — an iOS app cannot enumerate SSIDs (there is no public API; `NEHotspotHelper` requires a special Apple entitlement that is not generally granted). Each row: SSID, **the device's RSSI at the car's parking spot**, lock icon, band. **Grey out 5 GHz-only networks** with the reason inline: *"Your BatteryBuddy uses 2.4 GHz. Most routers share one name for both — if yours doesn't, pick the 2.4 GHz one."* Plus `Enter a hidden network` and `Skip — use Bluetooth only`.
- **Primary action:** select a network.
- **Empty/error:**
  - *No networks:* "Your car may be parked out of range of your router." Show the scan again and the strongest result even if unusable.
  - **The parking-spot signal check (differentiator):** if the chosen network is weaker than ≈−75 dBm, warn *before* the password: *"Signal at your parking spot is weak (−78 dBm). Setup may work but daily syncing will be unreliable."* *(−75 dBm is a reasonable rule-of-thumb threshold for marginal 2.4 GHz links, not a standard — tune it against your own field data.)* This pre-empts the single most common "it worked in the kitchen and not in the driveway" support ticket.
  - *WPA3-only:* flag if firmware lacks SAE support (ESP-IDF has supported WPA3-SAE since v4.1, so this is a build-configuration question, not a silicon one).
  - *WPA2-Enterprise:* **not supported in v1 — a product decision, not a platform limit.** ⚠️ **CORRECTED:** the original said "explicitly unsupported," implying the hardware can't. ESP-IDF *does* provide a WPA2/WPA3-Enterprise API; we are declining it because provisioning an identity, a username and a CA certificate through a BLE relay is a genuinely bad first-run experience. Say *"we don't support enterprise networks like campus or office WiFi yet"* — honest and specific — rather than implying an incapability someone can disprove.

---

**S-24 · WiFi password**
- **Purpose:** capture the credential once, correctly.
- **Key data:** SSID (locked, with a `change` link), password field with a **show/hide toggle defaulted to shown** (this is a driveway, not a bank — typos here cost a 90-second retry loop), and a character-count hint. Optional QR-code import.
- **Primary action:** `Connect`.
- **Empty/error:** password shorter than the 8-character WPA2-PSK minimum → inline before submit.
- **Security note:** credentials go over the BLE link **encrypted with a session key from the pairing exchange**, and are never logged, never sent to our cloud, and never displayed after commissioning. ⚠️ **This is a design commitment, not yet a verified implementation** — it requires BLE bonding with an appropriate pairing method (LE Secure Connections, not Just Works, if you want to claim MITM protection). State which one you implemented; a panel with a security-minded member will ask, and "encrypted" without naming the association model is not an answer.

---

**S-25 · Provisioning progress & failure states**
- **Purpose:** the highest-abandonment screen in any IoT product. Every failure gets a *named cause* and a *specific next step*.
- **Key data:** four named stages with live status: `Sending credentials → Joining network → Getting an address → Reaching the internet`.
- **Primary action:** automatic; `Cancel` and `Try a different network` always available.
- **Error states — each distinct, each with its own copy:**

| Device reports | Screen says | Next step |
|---|---|---|
| Auth failure | "Wrong WiFi password" | Re-enter (password prefilled) |
| AP not found | "Couldn't find that network from where the car is parked" | Re-scan · move car · use BLE only |
| Association timeout | "Network found but wouldn't let us in" | Check MAC filtering / guest-network isolation |
| DHCP failure | "Joined the network but didn't get an address" | Reboot router · check DHCP pool |
| DNS/gateway fail | "On the network, but no internet" | **Captive portal** — most likely a hotel/guest network; not supported |
| Cloud unreachable | "Internet works, our servers didn't answer" | Retry · status page · continue in BLE-only |
| BLE dropped mid-flow | "Lost the connection to your BatteryBuddy" | **Resume** — do not restart |

- **Always-available exit:** `Skip WiFi — use Bluetooth only`, with an honest consequence line: *"You'll see everything when you're near the car, but we can't alert you when you're away."*

---

### Commissioning wizard

> Design rule: **five steps, a persistent progress bar, every step skippable except calibration, and the whole wizard resumable from Garage if interrupted.** A half-commissioned device shows as `Setup incomplete` on the fleet card with a resume CTA.

---

**S-26 · Step 1 — Vehicle**
- **Purpose:** give the device a human identity.
- **Key data:** nickname (required — default suggestion from make/model), year/make/model (picker or **VIN scan/decode** via the windshield barcode or the door-jamb sticker), plate (optional), odometer, driver assignment (fleet), **photo** (optional but strongly encouraged — a photo makes a 20-vehicle fleet list scannable in a way text never does).
- **Primary action:** `Next`.
- **Empty/error:** VIN decode failure → manual pickers, prefilled with whatever decoded; camera denied → manual entry, no dead end.
- ⚠️ **UNVERIFIED:** which VIN decode source you intend to use. NHTSA's vPIC API is the usual free choice for US-market vehicles and returns make/model/year reliably, but coverage of trim and of non-US vehicles is uneven, and it is an online dependency in an app whose whole thesis is offline-first. Decide and document the offline fallback.

---

**S-27 · Step 2 — Battery identity (the barcode step)**
- **Purpose:** capture rated CCA, **the rating standard**, rated Ah, group size and chemistry — the constants every SoH number is measured against.
- **Reality check the team needs:** **there is no universal standard that encodes CCA or group size in a battery barcode.** Retail batteries carry a UPC/EAN plus a date-code sticker. So we build **three paths, in order:**

  1. **Scan the label barcode (UPC/EAN/Code128/QR)** → look up in our SKU catalog → prefill brand, model, group, CCA, Ah, chemistry. Show what was found and let the user correct it.
  2. **OCR the label** (on-device text recognition) as a parallel capture from the same photo — catches `650 CCA`, `Group 35`, `AGM`, `RC 100` even when the UPC is unknown. **Also catch the standard marker** — a label reading `650 CCA (SAE)` versus `600 A (EN)` is describing different tests.
  3. **Manual / guided** — group size picker **filtered by the vehicle's year/make/model** from step 1, then CCA, standard, and Ah.

  When the SKU is unknown: capture the label photo + the user's typed values and offer **`Help us add this battery`** — the catalog grows from the field, which is a legitimate moat and a nice thing to tell a panel.

- **Key data on screen:** live camera with a label-shaped guide, a torch toggle (engine bays are dark), and after capture a confirmation card: brand · model · group · **rated CCA + standard** · rated Ah · chemistry (Flooded / EFB / AGM / Gel / **LiFePO4**).
- **Primary action:** `Confirm`.
- **Empty/error:**
  - *No barcode found in 8 s:* auto-offer OCR, then manual. Never trap the user in a scanner.
  - *Unknown UPC:* manual form, prefilled from OCR.
  - *Chemistry = LiFePO4:* immediately show a notice — *"Lithium batteries hold a nearly flat voltage, so we'll rely on charge counting rather than voltage. Your first reading will take a full charge cycle to settle."*
  - *Rated CCA implausible for group size:* soft warning, not a block. **(This is the "Victron let me misconfigure it" lesson — validate and explain, but don't refuse.)**
  - *Standard not captured:* default to SAE/BCI **and label the assumption on every derived number**, because an EN rating compared against an SAE-calibrated model is a systematic error, not noise.

---

**S-28 · Step 3 — Install date & history**
- **Purpose:** age is a first-class SoH input and it is the number users most often don't know.
- **Key data:** date picker defaulted to today, plus a **`Decode the date code`** helper with an illustrated guide, plus `I don't know` → estimate from the vehicle's age with an explicit uncertainty flag on all age-derived outputs. Optional: purchase price, retailer, warranty length (months) → drives a warranty countdown and a "still under warranty" alert.
- ⚠️ **CORRECTED — do not present one date-code scheme as the rule.** The original gave "letter = month, digit = year — `C5` = March 2025" flatly. The letter-month/digit-year convention is common (and `C` = the third month under it), but **date-code formats vary substantially by manufacturer**: some reverse the order, some use a numeric month, some encode the shipping date rather than the manufacturing date, some print a separate hot-stamped code on the case. Present the helper as *"most batteries use one of these formats — here are the common ones, tell us which yours looks like,"* and let the user confirm the decoded result. Getting this wrong silently shifts every age-derived claim by up to a year.
- **Primary action:** `Next`.
- **Empty/error:** unknown date → allowed; every age-based claim thereafter is hatched and labelled *estimated*.

---

**S-29 · Step 4 — Calibration (the only mandatory step)**
- **Purpose:** this is the step that separates us from the BM2 that confidently reported 6.5 V. **Four trims, each with a visible before/after.**

  1. **Shunt & gain constants** — shunt value in µΩ, **the MAX40056 variant and its gain (50 / 20 / 10 V/V for F / T / U — the field must offer exactly these three)**, divider ratio. Defaults from the BOM (931/(14300+931) ≈ 0.0611, giving ≈19.6 V full scale at ±1.2 V FSR, gain 1). ⚠️ **Presented as a starting point requiring bench verification, never as gospel.** Advanced disclosure — most users never open it.
     > **⚠️ CORRECTED:** the original left the CSA gain unnamed, which meant the calibration screen had no defined domain for the field. It also carried the divider default without noting the **330 kΩ ADC input impedance** loading it (~0.26% gain error at present values) — which is precisely the error trim 2 removes, and is worth saying out loud in the `Why?` disclosure.
     > **CORRECTION (2026-10-01, audit W2-010): the voltage-divider figures in step 1 above describe a divider the board does not have.** As built: R4 = 14.0 k (LCSC C2692774), R5 = 1 k, and R6 = 931 ohm sits on AIN1N to balance the source impedance - it is **not** part of the divider. The ratio is 15.000 (1/15) and `kVoltageScale` = 15.0828 once the ADC's PGA loading is included (`VoltScale.h` in the firmware repo). The 14.3 k pairing, the 931/(14300+931) = 0.06113 ratio and the 19.6 V full scale are about 8.3 % off the true 1/15 ratio (the real full scale is about 18 V) and must not seed V2 ULP wake thresholds or the per-unit calibration default. The divider's own current is 15.0 k across 12.6 V = 0.84 mA (0.80 mA at 12.0 V), about 1.5 % above the 0.83 mA figure quoted here, so that budget line survives. The step 1 text above is left as originally written; do not re-derive anything from it.

  2. **Voltage trim (30 seconds, enormous payoff).** "Touch a multimeter to the battery terminals and type in what it reads." We compute a correction factor, then show `Before 12.41 V → After 12.58 V (reference 12.58 V)`. Offer `Skip — I don't have a meter`, which sets a lower confidence flag on every voltage-derived number.
  3. **Zero-current offset — and this is now MANDATORY, not advisory.**
     > **⚠️ ELEVATED IN PRIORITY.** Per §2.1(b): the MAX40056's input offset is **5 µV typ**, which over a 100 µΩ shunt is **≈50 mA of equivalent offset** — *larger than the entire parasitic-drain signal the product is trying to measure*, at typical, at 25 °C, before drift. Uncorrected, S-34 does not merely lose precision; it can report a healthy 21 mA vehicle as a 70 mA problem or a 70 mA problem as healthy. There is no version of this product where offset correction is optional.

     True zero requires the vehicle asleep with all loads off, which takes 30–45 minutes. So:
     - Factory-trimmed offset ships as the default, **with a temperature coefficient**, since the offset drifts and the board lives in an engine bay.
     - `Zero now` is available with a checklist ("ignition off, doors closed, nothing plugged in, wait for the interior lights to go out").
     - **Automatic self-check (a genuinely nice diagnostic):** while parked and not charging, current can never be physically negative under our sign convention. If the observed rest current goes below zero, the residual **is** the offset error — the app detects it, quantifies it, and offers a one-tap correction. Surface this in Diagnostics as `Offset drift: −4.2 mA`. *(Guard the inference: a plugged-in maintainer, a solar panel, or a trickle charger legitimately produces charge current while parked, so the self-check must require a sustained negative reading with no charge signature, not a single sample.)*
     - **Enable global-chop mode in rest configuration** — it removes the ADC's contribution to offset and drift outright, and improves noise by √2. It costs data rate, which at rest you do not need. This was missing from the original and it is free.
  4. **Temperature sensor location** — `On the battery` / `Under the hood` / `In the cabin`. Sets the correction model and the confidence on all temperature-compensated values. Say plainly: *"The sensor is on the circuit board, not the battery post. We correct for it, but readings run warm right after a drive."*

- **Primary action:** `Save calibration`.
- **Empty/error:** entered reference wildly out of range (>±2 V) → "That doesn't look like a 12 V battery reading — check your meter's range." Calibration write failure → retry, never silently succeed.

---

**S-29b · Step 5 — Baseline**
- **Purpose:** set expectations honestly about the learning period, and make the first crank an *event the user looks forward to*.
- **Key data:** a checklist of what happens next — *"Start your engine. We'll capture your first crank and use it as the baseline for everything that follows. Health readings need about 5 starts before we'll show you a number."* Live status: `Waiting for your first start…` with a pulsing indicator.
- **Primary action:** `Done` (returns to Garage; the card shows `Learning`).
- **Empty/error:** if the user is standing at the car, offer `I'll start it now` and stay on screen with a live capture animation. **Capturing the first crank live, in the wizard, is the best first-run moment this product has — build it.**

---

### The core loop

---

**S-10 · Garage (fleet dashboard) — the home screen**
- **Purpose:** answer "does anything need me today?" in under two seconds, at 1 vehicle or 50.
- **Key data:**
  - **Summary bar:** tappable state counts — `2 need attention · 1 watch · 9 good · 1 offline`. Tapping filters the list.
  - **Sorted by attention, always:** `Replace` → `Service` → `Drain` → `Charge` → `Watch` → `Unknown/Stale` → `Good`. Within a tier, by predicted days-to-failure, then by SoH. Manual pin available; **the default sort is never alphabetical.**
  - **Vehicle card:** photo/avatar · nickname · **status glyph + word + colour** · the single most relevant number for that state (SoH % for Watch/Replace, SoC % for Charge, rest current for Drain) · **provenance chip** (`● now` / `☁ 2 h` / `⚠ 4 d`) · a 7-day rest-voltage sparkline.
  - **The prediction line**, when it applies and only when it applies: *"Tomorrow 18 °F — marginal start."*
- **Primary action:** tap a vehicle → S-30. Secondary: `+ Add vehicle`.
- **Scaling:** ≤ 8 vehicles → cards. > 8 → dense rows with a sticky summary bar, search, and grouping by Site/driver/type.
- **Empty/error:**
  - *No vehicles:* a real empty state — a single illustration, one line ("Add your first BatteryBuddy"), one button, and a `See a demo fleet` link into Demo Mode (§6).
  - *All offline:* grey the whole list, banner explains BLE vs WiFi reach, `Last synced` timestamp per card.
  - *Bluetooth off / permission denied:* persistent banner.
  - *Sync in progress:* per-card shimmer on the chip only — **never blank a card that has cached data.**

---

**S-30 · Vehicle detail — the four verdicts**
- **Purpose:** one screen that tells the truth about the battery *and* the vehicle around it.
- **Structure — this layout is the product:**

```
┌─ HERO ────────────────────────────────────────────┐
│  2019 Tacoma  ·  ● Live over Bluetooth            │
│                                                    │
│   CHARGE                    CONDITION              │
│   ╭────────╮                ▓▓▓▓▓▓▓░░░  63%        │
│   │  ~80%  │                410 of 650 CCA (SAE)   │
│   ╰────────╯                ↑ replace below 400    │
│   Resting · high confidence  Based on 14 starts    │
│                                                    │
│   12.58 V   −0.021 A   19 °C                       │
└────────────────────────────────────────────────────┘

┌ BATTERY ✓ Good ─────┐ ┌ STARTING ✓ Good ────┐
│ 6.1 mΩ  ↑34% since  │ │ Last dip 10.2 V      │
│ new · 3.9 yrs old   │ │ 512 A peak · 0.8 s   │
│              [Why?] │ │        [See waveform]│
└─────────────────────┘ └──────────────────────┘
┌ CHARGING ⚑ Service ─┐ ┌ AT REST  ✓ Good ────┐
│ Ripple abnormal     │ │ 21 mA · normal       │
│ Have alternator     │ │ Slept in 34 min      │
│ checked      [Why?] │ │            [Details] │
└─────────────────────┘ └──────────────────────┘

▸ Charge balance:  −11 Ah over 10 trips
  Hasn't been full in 18 days.        [What to do]

[ Crank events ]  [ Trends ]  [ Health report ]
[ Battery record ]  [ Device settings ]
```

> **ADDED:** the rating standard `(SAE)` beside rated CCA, per §2.3. It costs five characters and it is the difference between a comparison and a category error.

- **Key data, in priority order:** SoC (with confidence), SoH (measured vs rated CCA), live V/I/T, the four verdict cards, the charge-balance insight, navigation to evidence.
- **Primary action:** context-dependent — whatever the worst verdict demands (`See the failing crank`, `Find the drain`, `Replace this battery`).
- **Empty/error:**
  - *Learning (< 5 cranks):* Condition card shows `Learning — 2 of 5 starts` with a progress bar and **no number**. Do not fabricate a percentage from one data point.
  - *Stale:* whole hero greys, timestamp promoted to the top, a `Reconnect` button, and the last-known values remain readable. **Never blank the screen.**
  - *Device offline & never connected:* setup-incomplete state with a resume CTA.
  - *Jump-start or charger detected:* an inline notice — *"An external charger was connected. Health readings are paused until the battery rests."* (Prevents the classic false-good reading — and note this is the same condition that must suppress the S-29 negative-current self-check.)

---

**S-31 · Crank events list**
- **Purpose:** the log of the only event that matters, made scannable.
- **Key data:** rows of `date + time · ambient temp · V_min · R (mΩ) · verdict glyph`, each with an inline **micro-waveform sparkline of the voltage dip** — the shape is recognisable at 40 px and users learn to read it fast. Grouped by day. Sticky filter bar: `All · Cold (<5 °C) · Worst 5 · Since last charge`.
- **Primary action:** tap → S-32.
- **Secondary:** `Compare` mode — select two cranks for overlay.
- **Empty/error:**
  - *No cranks yet:* "We'll capture your next start automatically."
  - *Only warm cranks and it's summer:* an honest note — *"We haven't seen a cold start yet. Condition estimates get much sharper below 5 °C."*
  - *Capture missed (device asleep / buffer full):* show the gap explicitly as a greyed row rather than silently omitting it.

---

**S-32 · Crank waveform detail — the money screen**
- **Purpose:** show the thing nobody else in the consumer market can show, and prove the headline number in one tap.
- **Key data:**
  - **Header:** date/time, ambient temp, `Start #128`, verdict pill, and the **tier chip** — `1 kHz envelope · full-rate capture available →`.
  - **Dual-axis chart**, time in ms with t=0 at trigger: voltage on the left axis (6–15 V), **current on the right, axis maximum set to the configured full scale** — with the worked chain in §2.1(b) that is **±600 A**, so plot 0–600 A, not 0–800 A. Sign convention stated on the axis label: *"current out of the battery."*
    > **CORRECTED:** the original specified an 800 A axis against a stated 600 A sensing span. An axis that extends past full scale draws a region the instrument cannot report and invites exactly the clipping confusion the error state below is trying to prevent. Pick one number, derive it from the shunt and gain, and let the axis follow it.
  - **Automatic annotations** (this is the interpretation layer that makes it consumer-grade): `rest voltage before crank` · `inrush peak` · **`V_min` with a callout** · `per-compression current pulses` · `crank end` · `alternator turn-on`.
  - **Scrub cursor** → live readout of V, I, and instantaneous R at that instant. **Tap-to-place plus stepper arrows — never pinch-only.**
  - **Feature grid:** V_rest · V_min · ΔV · I_peak · I_avg · duration · Ah consumed · **R (mΩ) with confidence interval** · estimated CCA · temperature.
  - **`How we got this number` disclosure → the dV/dI scatter plot** with the fitted regression line, R², and the confidence band on R. Collapsed by default for consumers; **one tap for the panel.** No competitor shows its own work like this.
  - **Compare / ghost overlay:** against the baseline crank *or the nearest temperature-matched crank* — ⚠️ default to temperature-matched, because comparing a −5 °C crank to a 25 °C baseline manufactures a fake decline every winter.
- **Primary action:** `Compare to baseline`. Secondary: `Share`, `Request full-resolution capture` (S-32a).
- **Empty/error:**
  - *Tier B still downloading:* progressive render — draw Tier A scalars immediately, stream the envelope in, with a real progress indicator (not a spinner).
  - *Envelope unavailable (BLE out of range):* show the scalar features alone with a clear note; don't show an empty chart frame.
  - *Suspected false trigger* (winch, big accessory load, no engine start): flagged as `Not a start?` with a one-tap `Ignore this event` so it doesn't poison the SoH trend.
  - *Clipped channel:* if I_peak hit full scale, say so — **"Current exceeded the sensor's range; peak is a lower bound."** Never silently plot a flat top.
- ⚠️ **Mock-data consistency:** this screen shows `Start #128` while S-30 for the same vehicle says `Based on 14 starts over 62 days`, and §5.4 says "Started your engine 128 times." Pick one narrative and make every mock agree — a panel member who reads carefully will spot it, and it undermines exactly the numerical credibility the screen exists to establish.

---

**S-32a · Request full-resolution capture (sheet)**
- **Purpose:** manage the Tier C reality honestly.
- **Key data:** what you'll get (≈1 s at the configured ODR — 32 kSPS by default, 64 kSPS if the capture used OSR 64 — both channels, ~192 kB), what it needs (the vehicle on WiFi), and current status.
- **Primary action:** `Request`. State machine shown plainly: `Queued → Waiting for WiFi → Uploading (43%) → Ready`.
- **Empty/error:** device never provisioned for WiFi → explain and offer S-23; device out of storage → explain the ring buffer overwrote it; expired → "This capture is no longer on the device."

---

**S-33 · Charging system detail**
- **Purpose:** protect the user from the category's #1 misdiagnosis.
- **Key data:** charging voltage at idle and under load, plotted against the last N drives; **temperature-compensated regulation setpoint** with the expected band shaded; **ripple RMS trend** and an FFT of the last charge session with the expected alternator harmonic marked; Ah returned per trip; time-to-recharge.
- ⚠️ **Smart-charging vehicles deliberately vary the setpoint.** Voltage-based alternator management / regenerative charging strategies drop charging voltage under some conditions to reduce engine load, then raise it on overrun. We must detect and label that pattern, not alarm on it. *(The specific setpoints vary by manufacturer and strategy — do not hard-code a number like "~12.5 V" as though it were universal; learn each vehicle's own regulation envelope over its first N drives and alarm on departure from that, which is also a better product.)* Getting this wrong produces false "alternator failing" alerts on a large share of the modern fleet.
- **Primary action:** `Share with my mechanic`.
- **Empty/error:** fewer than 3 drives → "Learning your charging system." Engine never observed running → prompt.

---

**S-34 · Rest & drain detail (the parasitic staircase)**
- **Purpose:** show, unattended, what an auto-electrician spends 45 minutes with a clamp meter to see.
- **Key data:** current vs time since key-off on a **log Y axis**, which renders the classic module-sleep staircase beautifully: `5 A → 500 mA → 45 mA → 21 mA` over roughly 20–45 minutes *(vehicle-dependent; some take considerably longer to fully sleep)*. Markers for each step. The settled floor with the spec band overlaid — **20–50 mA is the widely used shop rule of thumb for a fully-asleep modern vehicle**, and it should be presented as such rather than as a standard. A 7-day rest-current timeline with anomalies flagged (*"3:14 a.m. — something drew 2.1 A for 40 minutes"* — that is a body module waking, and it is exactly the evidence a shop needs).
- **⚠️ Required annotation, from §2.1(b):** this screen must display the **current offset-correction state**, because the measurement's absolute accuracy depends on it entirely. A staircase drawn from an uncorrected front end can be tens of mA out at the floor — which is the whole judgement. Show `Zero trimmed 3 days ago` / `Zero not trimmed — floor may be ±50 mA` inline, not buried in Diagnostics.
- **Primary action:** `Export drain report`.
- **Empty/error:** vehicle hasn't rested 45 min uninterrupted → "We need one uninterrupted overnight park to measure this." Offset suspect (sustained negative rest current with no charge signature) → the self-check from S-29 fires here with a `Recalibrate zero` CTA.

---

**S-35 · Trends**
- **Purpose:** turn a battery's decline into a visible slope instead of a surprise.
- **Key data:**
  - **Metric picker:** Internal resistance · Estimated CCA · Rest voltage · SoC · Charge balance (Ah) · Rest current · Charging voltage · Temperature.
  - **Range chips:** `24 h · 7 d · 30 d · 1 y · All`.
  - ⚠️ **`Temperature-normalised` toggle, ON by default for R and CCA.** Raw resistance is dominated by seasonal temperature; without normalisation every battery appears to be dying each November and recovering each May. This one toggle is the difference between a trend chart and a false-alarm generator.
  - **Event markers on every series:** battery replaced · calibration · **zero-offset re-trim** · firmware update · jump start · charger connected. Annotated timelines are what make trends interpretable — and a re-trim is exactly the kind of step change that would otherwise read as a physical event.
  - Projected trajectory drawn **hatched**, with the crossing point labelled ("projected to reach replace threshold around March 2027").
- **Primary action:** range/metric selection; long-press → value readout.
- **Empty/error:** insufficient points → show the points you have with a note ("3 readings — too few to draw a trend"). Never draw a regression through two points.

---

**S-36 · Health report (shareable)**
- **Purpose:** the trust artifact. This is our Midtronics printout, and it is what the user sends to a mechanic, a warranty desk, or a fleet manager.
- **Key data, in the professional order:** vehicle + VIN + odometer · battery identity + **rated CCA with its standard** + rated Ah + install date + age · **measured CCA vs rated** · SoH % · SoC % + OCV · internal resistance + trend · temperature at test · **the decision** (`GOOD` / `GOOD — RECHARGE` / `CHARGE & RETEST` / `REPLACE` / `SERVICE CHARGING SYSTEM`) · starting-system summary · charging-system summary · rest-current summary **with its offset-trim state** · the last crank waveform as an image · number of starts observed and the date range · **a methodology footnote.**
- **The methodology footnote, corrected — this exact wording matters because a warranty desk may read it:**
  > *Estimated CCA is derived from dynamic internal resistance measured during a normal engine start, temperature-corrected, and calibrated against reference testers. **This is not an SAE J537 / BCI cold-cranking test**, which discharges the battery at its full rated current at −18 °C for 30 seconds and requires terminal voltage to remain at or above 7.2 V. It is also not equivalent to the small-signal AC conductance measurement used by professional testers such as Midtronics; the two quantities are correlated but not identical. Rated CCA as recorded: [value] ([standard]).*
- **Primary action:** `Share` → PDF (Share sheet), `Export CSV`.
- **Empty/error:** insufficient data → the report generates anyway with `INSUFFICIENT DATA` in the verdict field and the observation count stated. A report that refuses to exist is useless at a parts counter.

---

**S-37 · Battery record & past batteries**
- **Purpose:** make the battery a first-class object with a lifespan.
- **Key data:** active battery — identity, install date, days in service, warranty countdown, lifetime starts, lifetime Ah throughput, cycles **(state your cycle definition — Victron's "below 65% then above 90% SoC" is a reasonable one to adopt and cite)**, deepest discharge, days since last full charge, SoH history from day one. Below: **`Past batteries`**, each with a life summary card (installed → retired, lifespan, reason, final CCA).
- **Primary action:** `Replace battery` → S-60.
- **Empty/error:** no prior batteries → "This is the first battery we've tracked on this vehicle."

---

**S-38 · Device settings**
- **Purpose:** the device as a device.
- **Key data:** firmware + OTA, WiFi network + signal at parking spot + `change network`, **sampling policy** (`Balanced` / `Detailed — more data, more self-drain` / `Storage mode` — note these map directly onto the OSR modes in §2.1(b), so the setting is real, not cosmetic), **deep-sleep policy** (⚠️ *"If the vehicle is parked more than N days, we'll sleep to protect the battery"*), LED behaviour, `Blink to identify`, calibration (→ S-29), diagnostics (→ S-39), `Unpair` and `Factory reset` with typed confirmation.
- **⚠️ The self-drain number is a promise with arithmetic attached.** State our own **measured** quiescent draw here in mA, broken out — and remember from §2.4 that **the voltage divider alone is ~827 µA at 12.6 V** before the MCU, CSA and ADC draw anything. If the headline figure is going to compete with a BM2's ~1–1.5 mA, that divider is most of your budget and you need to have decided what to do about it. Measure the assembled board; do not compute it from datasheet typicals.
- **Primary action:** varies.
- **Empty/error:** offline → all writes queue and show `Pending — will apply when connected`, never fail silently.

---

**S-39 · Diagnostics / live raw view — the engineering screen**
- **Purpose:** prove the instrument is real. **This screen wins the demo.** Behind a Developer toggle for consumers; two taps away in Demo Mode.
- **Key data:**
  - **Live numerics at high refresh:** V, I, T, computed power, running R estimate, sample counter, **actual ODR**, **measured CLKIN**, **current OSR and power mode**, ADS131M02-Q1 status + **CRC error count** (the part has CRC on both comms and the register map — show both), **DRDY interrupt rate** *(the original names GPIO4; ⚠️ **UNVERIFIED against the schematic — confirm the actual net before printing a pin number on a demo screen**)*, BLE MTU / connection interval / measured throughput, WiFi RSSI, free heap, uptime, firmware git hash.
    > Note on `V (6 significant figures)`: the original specified six. At 32 kSPS the ADC delivers ~16.8 effective bits over a 19.6 V full scale — about 150 µV of real resolution — so **five significant figures is the honest maximum and four is defensible**. Printing six digits on the screen whose entire purpose is proving instrumental honesty is a bad look. Show the digits you have and let the noise-floor tool justify them.
  - **Rolling oscilloscope strip** — 5 s of V and I with a **freeze** button.
  - **Register inspector** — read/write MODE, CLOCK, GAIN1, CFG. **Change OSR or gain live and watch the noise floor move.** This is the single most impressive 20 seconds available to you in front of faculty — and it is *more* impressive now, because you can show the OSR/ENOB trade from §2.1(b) happening in real time: step OSR 128 → 4096 and watch the rest-current noise band collapse from ~10 mA to ~1.7 mA on screen. **Also toggle global-chop and show the √2 improvement.** That is three demonstrable, datasheet-predicted effects from one register pane.
  - **Noise-floor tool** — a 10 s zero-current capture reporting RMS noise in µV, **effective number of bits**, and the equivalent resolution in mA at the shunt.
    > **⚠️ CORRECTED — the demo line.** The original says *"We resolve 3.1 mA"* stated flatly. Two fixes: (i) **state the OSR it was measured at**, because at 32 kSPS the ADC alone gives ~10.7 mA on the §2.1(b) chain and single-digit mA only appears at 1 kSPS or slower; (ii) **say "resolve," never "accurate to,"** because absolute accuracy is offset-bound at tens of mA until trimmed. The correct, unassailable form is: *"At 1 kSPS with global chop we resolve about 1.2 mA at the shunt — here it is, measured live. Absolute zero is set by front-end offset, which we trim automatically; here's the current trim."* That is a stronger claim than the original because it is one you can defend under questioning.
    > Compare your measured ENOB against **TI's Table 7-2 on screen** — showing measured-vs-datasheet, side by side, at the OSR you just selected, is the single most credible thing in this entire document.
  - **FFT view** of the voltage channel (alternator ripple spectrum). Label the usable band honestly: **8.4 kHz at 32 kSPS** (sinc3 −3 dB = 0.262 × ODR), 16.8 kHz at 64 kSPS where the 14 kHz analog RC takes over.
  - **Offset drift readout** from the S-29 self-check.
  - `Export raw CSV`, log console.
- **Primary action:** `Freeze` / `Export`.
- **Empty/error:** device disconnected → last frozen frame retained with a clear "frozen at HH:MM" label. **Never a blank scope.**

---

### Alerts

---

**S-40 · Alerts inbox**
- **Purpose:** the asynchronous half of the product.
- **Key data:** grouped `Needs attention` / `Earlier`, each row: severity glyph, vehicle, plain-English title, relative time, unread dot. Severity tiers:
  - **Critical** — predicted no-start; voltage collapse; charging system failure.
  - **Warning** — SoH crossed threshold (confirmed over N events); parasitic drain; chronic undercharge; battery approaching warranty expiry.
  - **Info** — monthly summary; firmware available; battery age milestone.
- **Primary action:** tap → S-41. Swipe to archive.
- **Empty/error:** empty is a *good* state — say so warmly ("Nothing needs your attention"). **A dedicated banner explains delivery reality:** *"Alerts reach you when your BatteryBuddy can reach the internet — over your home WiFi, or over Bluetooth when your phone is near the car. Parked away from both, we'll tell you as soon as it reconnects."* This single paragraph pre-empts the most damaging class of review.

---

**S-41 · Alert detail**
- **Purpose:** cause → evidence → action, in that order, every time.
- **Key data:** what happened (one sentence, plain English) · **why we think so, with a tappable link to the evidence** (the crank, the drain timeline, the ripple FFT) · what to do (concrete, ranked) · `Why am I seeing this?` (the exact rule that fired and its threshold) · `Mute this alert for this vehicle`.
- **Primary action:** the recommended action — `Replace battery` (→ S-60), `Find the drain` (→ S-34), `Share with my mechanic` (→ S-36).
- **Empty/error:** condition already resolved → show it as resolved with the recovery evidence, don't just delete it.

---

**S-51 · Alert rules & thresholds**
- **Purpose:** control, and the anti-nag contract.
- **Key data:** per-category toggles × per-vehicle, quiet hours, delivery channels (push / email / in-app), threshold sliders for advanced users with the current measured value marked on each slider so they can see where they sit.
- **Anti-nag rules, stated on screen so users trust us:** hysteresis on every threshold; **N-of-M confirmation before any Replace verdict** (never a single sample); suppression during known charging/jump-start; deduplication; escalation ladder rather than repetition.
- **⚠️ Threshold floors must respect measurement reality.** Do not let a user set a parasitic-drain alarm below the resolution the current OSR mode supports — a 5 mA threshold against a ~10 mA noise floor is a random-number generator wearing an alert's clothing. Clamp the slider to the measured floor and say why.
- **Primary action:** save.
- **Empty/error:** all alerts off → a persistent warning; this product's value is the alert.

---

### Battery replacement

---

**S-60 → S-63 · Replace battery flow**

**S-60 · Retire the old battery**
- **Purpose:** close out the record and make it feel like an accomplishment, not a form.
- **Key data:** a **life summary card** — installed date, days in service, total starts, total Ah throughput, deepest discharge, first vs final internal resistance and CCA, and the retirement reason. Reason picker: `Failed` / `Preventive` / `Vehicle sold` / `Warranty` / `Other`.
- **Primary action:** `Retire this battery`.

**S-61 · New battery** — identical to S-27 (scan / OCR / manual), plus optional price, retailer, warranty months. **Capture the rating standard again** — a replacement is frequently a different brand and may be rated under a different standard than the one it replaces, which would otherwise produce a phantom step change in SoH.

**S-62 · Recalibrate**
- ⚠️ **Mandatory and explicit:** reset the coulomb counter, clear the SoC anchor, reset the SoH baseline, re-run the voltage trim, re-zero the offset. **Warn plainly: "Trends restart. Your old battery's history is preserved under Past batteries."**
- **Primary action:** `Recalibrate`.

**S-63 · Done** — "Start your engine when you're ready; we'll capture the new baseline."
- **Error states across the flow:** interrupted → resumable, and until it completes the vehicle shows `Battery change in progress`.

**Critical adjacent behaviour — detect an untracked battery change.** A voltage discontinuity plus a step change in internal resistance after a long zero-current gap almost certainly means the battery was swapped without telling us. The app should notice and ask: **"Did you change the battery?"** A device that spots this earns more trust than one that just reports numbers.

---

## 5. Communicating SoC vs SoH to a non-expert

### 5.1 The naming decision

**Consumer labels: "Charge" and "Condition." Technical terms as secondary text.**

`State of Charge` and `State of Health` are industry-correct and mutually confusable — they share three of four words. Renaming them to two words that are not related in English removes the confusion at the root. Show the technical term underneath in small caps (`STATE OF CHARGE`) so the rigour is visible to a technician and to the panel.

### 5.2 The plain-English framing

> **Charge** is how full the battery is right now. Like fuel in the tank. It changes every time you drive.
>
> **Condition** is how much of the battery's original strength is left. Like the size of the tank. It only goes one direction, slowly, over years.

Secondary metaphor for when the fuel one runs out (it does — a tank doesn't shrink):

> **Charge** is how rested you are today. **Condition** is how fit you are this year. A tired athlete and an unfit one look the same on one bad morning — and they need completely different things.

### 5.3 The 2×2 — the single best teaching device in this product

Ship this in Help (S-56), and optionally as a "you are here" dot on S-30:

|  | **Condition GOOD** | **Condition POOR** |
|---|---|---|
| **Charge HIGH** | ✓ **Good.** Nothing to do. | ✕ **Replace.** It's full and still weak. This is a dying battery, and only a device like ours can tell you. |
| **Charge LOW** | ⚡ **Charge it.** The battery is fine — it just hasn't been getting a full charge. Take a longer drive or use a charger. | ✕ **Replace.** Flat *and* weak. |

The top-right and bottom-left cells are the two the whole category gets wrong. A voltage-only monitor sees "low voltage" in both and says "bad battery" in both.

> **⚠️ CORRECTED AND ATTRIBUTED — the warranty statistic.** The original asserted: *"Half the batteries replaced under warranty are simply undercharged."* The verifiable industry figure is adjacent but not identical, and the difference matters if anyone checks. Battery University, citing a German luxury-car manufacturer, reports that **one in two starter batteries returned under warranty had no fault found**; separately, a German battery manufacturer reports that **factory defects account for only 5–7% of all warranty claims**. Deep discharge is a leading cause of no-fault returns, but "no fault found" is not a synonym for "undercharged."
> **Safe wording for the deck:** *"A German luxury-car maker found that one in two starter batteries returned under warranty had nothing wrong with them, and battery manufacturers put genuine factory defects at 5–7% of claims. Distinguishing flat from failed is not a nice-to-have."* That is true, sourced, and just as persuasive.

### 5.4 Visual treatment — deliberately different shapes

| | **Charge (SoC)** | **Condition (SoH)** |
|---|---|---|
| **Form** | Filling **arc** / gauge | Horizontal **bar** with a rated-CCA tick and a shaded "replace below" zone |
| **Colour** | Cool (blue→teal), *not* red/green — a low charge is not a failure | Green → amber → red |
| **Unit shown** | `~80%` + `12.58 V` | `410 of 650 CCA (SAE)` **+** `63%` — the concrete pair, always both, with the standard |
| **Motion** | Animates; it changes minute to minute | Static; it changes over months |
| **Sub-line** | Confidence state + reason | `Based on 14 starts over 62 days` |

⚠️ **Never render them in the same ring, the same colour, or the same shape.** They are constantly confused precisely because competitors draw them identically. Different geometry does more work than any label.

**Translate Condition into a consequence, not just a percentage:**
> *"Started your engine 128 times. At today's condition, expect reliable starts down to about 10 °F."*

That sentence is worth more than the percentage above it. *(Keep the start count consistent with S-30 and S-32 — see the mock-data note under S-32.)*

### 5.5 The confidence system

**Charge confidence — four states, and always give the *time* it becomes trustworthy:**

| State | Trigger | Display |
|---|---|---|
| **Resting — high confidence** | ≥4 h since \|I\| > 0.5 A, stable temp | `~80%` · solid arc |
| **Settling** | 30 min – 4 h rest | `70–85%` **as a range** · hatched arc segment · *"Accurate reading available around 9:40 PM."* |
| **Tracking** | Engine running / recently driven | `~78%` · hatched · *"Counted since your last full charge 3 days ago."* |
| **Needs a rest** | No anchor in >7 days, or LiFePO4 without an endpoint sync | **No number.** *"We need a few hours of rest to give you an accurate reading."* |

*(The 4 h / 30 min surface-charge decay thresholds are conventional rules of thumb for flooded lead-acid and are chemistry- and temperature-dependent — AGM settles differently. Tune against your own data and do not present them as physical constants.)*

Giving the *time at which the estimate becomes good* instead of a vague warning is the difference between a caveat and a feature.

**Condition confidence:**
- `n < 5` cranks → **no number**, show `Learning — 2 of 5 starts`.
- `n ≥ 5` → number + `Based on 14 starts between −2 °C and 24 °C over 62 days`.
- If no cold crank has ever been observed, say so — cold cranks carry far more information and the estimate is correspondingly wider.
- Show the confidence interval on internal resistance (`6.1 ± 0.3 mΩ`) in the detail views. It comes free from the dV/dI regression, it is honest, and it is exactly the sort of thing a faculty panel notices.

**One visual grammar, enforced everywhere: solid = measured, hatched = inferred, grey = stale.** Three textures, no exceptions, and the legend appears once in Help.

**And the hard rule:** never show a spinner where a number belongs. Show the last good value, greyed, with its age.

---

## 6. Senior design demo checklist

### 6.1 What must be on screen (the non-negotiables)

1. **A real crank waveform** — V and I overlaid, annotated, with the per-compression current pulses visible. If the panel remembers one image, it's this.
2. **The dV/dI regression** behind the internal resistance number, with R² and the confidence interval. *Showing your work is the difference between a demo and a project.*
3. **A real number with a real unit**: `6.1 ± 0.3 mΩ`, `410 of 650 CCA (SAE)`, `21 mA at rest`.
4. **The noise-floor measurement, run live** on S-39 — 10 s zero-current capture → RMS µV → ENOB → mA at the shunt, **with the OSR stated and compared against TI's Table 7-2 on screen**. Measured-vs-datasheet, side by side, is the moment the ADC selection justifies itself.
5. **The live register write** — change OSR on S-39 and watch the rest-current noise band collapse from ~10 mA to ~1.7 mA as you step 128 → 4096, then toggle global-chop for the √2. Three datasheet-predicted effects, twenty seconds, unforgettable.
6. **The four separated verdicts** on S-30, with an explicit statement of why Battery and Charging must never be one light.
7. **The uncertainty display** — a Charge estimate that says "I don't know yet, ask me at 9:40 PM," and a rest current that distinguishes *resolution* from *absolute accuracy*. Panels reward calibrated humility far more than they reward a confident wrong number.
8. **The three-tier data model** (§2.4) drawn on one slide, with the arithmetic: 576 kB against 520 kB of total SRAM and a BLE 4.2 link whose real throughput you measured yourself.
9. **The prior-art slide** — competitors on one axis (always-on vs spot test) and the other (voltage-only vs V+I fast), with the empty quadrant you occupy.
10. **The limits slide** — what we cannot claim (§2.3) and the validation plan against a reference tester.
11. **⚠️ ADDED — the privacy slide.** The documented BM6 location-exfiltration finding, next to your own manifest showing `neverForLocation`. It takes thirty seconds, it is checkable, and it is the only ethical differentiator in the category that a competitor cannot copy without admitting what they were doing.

### 6.2 Demoing without a car

**Build both. Demo the first, keep the second loaded.**

**(a) App-level Simulator (`Demo Mode`, S-55)**
A synthetic backend that replays recorded and generated sessions. Ship a **six-vehicle demo fleet** so every screen is populated and every state is reachable:

| Vehicle | State | Demonstrates |
|---|---|---|
| 2019 Tacoma | ✓ Good | the happy path, clean waveform |
| 2014 Civic | ◐ Watch | the R trend with temperature normalisation on/off |
| 2008 F-150 | ✕ Replace | 3.2 mΩ → 9.8 mΩ over 4 years, the projection crossing |
| 2021 Outback | ⚑ Service | alternator ripple FFT with a bad diode harmonic |
| 2016 Golf | ⚡ Charge + drain | the parasitic staircase and the 3 a.m. wake event |
| 2026 Sienna | Learning | the honest "not enough data yet" state |

Include a **time-travel scrubber** ("show me 6 months from now") so you can demonstrate the prediction rather than describe it. Demo Mode must be visually labelled — a persistent banner — so nobody can accuse you of faking a live reading.

**(b) Hardware-in-the-loop bench rig (the one that actually impresses)**
Real board, real shunt, real current. A 12 V battery + a contactor + a low-value load bank pulsed for 600–800 ms produces a genuine 200 A+ transient through your real shunt, captured by your real ADC, rendered on your real app, **live, on stage.**

⚠️ **Do the energy arithmetic before you buy the resistor.** At 12.6 V into 0.05 Ω the *ideal* current is 252 A, but the battery's own internal resistance (~5 mΩ on a healthy starting battery) plus cable and contactor resistance realistically puts you nearer **200–220 A**. At that current the load element dissipates on the order of **2.5–3 kW**, and over a 0.8 s pulse that is roughly **2 kJ per shot**. That is not a 50 W chassis resistor. Use a purpose-built load bank, a bank of paralleled high-pulse-rated power resistors, or a length of resistance wire with real thermal mass, and let it cool fully between pulses.

Safety on the bench is part of the demo: correct fusing, cable gauge rated for the pulse (welding cable is the usual answer at these currents), a physical guard, eye protection, and a battery in good condition secured against tipping. Be ready to explain **load-dump protection (ISO 16750-2 — note that load dump moved out of ISO 7637-2 in the 2011 revision; ISO 7637-2 now covers pulses 1, 2a, 2b, 3a, 3b)** and reverse-polarity behaviour. Faculty will ask, and citing the superseded standard is a small error that reads as a large one.

If a shop will lend a bench starter motor, even better — the compression pulses appear and the demo becomes theatre.

**(c) The backup, non-negotiable**
**Pre-record a real crank on a real car**, screen-captured, and keep it one tap away. **Rule: run the live attempt first, cut to video within 10 seconds if it fails.** Never demo live-only. Also: airplane mode with cloud features stubbed, so a dead conference-room WiFi cannot kill your presentation.

### 6.3 The 8-minute script

| Time | Beat | Screen |
|---|---|---|
| 0:00 | "Your car already has this sensor. You've never seen its data." | Slide |
| 0:45 | Fleet, sorted worst-first. "Two need attention." | S-10 |
| 1:15 | Tap the F-150. Four verdicts. "Battery bad — *and* the alternator is fine, which is the distinction that saves people $400." | S-30 |
| 2:00 | Crank list → the failing crank. **The waveform.** Annotate live. | S-31→S-32 |
| 3:00 | "How do we know it's 9.8 mΩ?" → **the regression.** | S-32 |
| 3:45 | Trends with temperature normalisation toggled off and on. "This is why every competitor false-alarms in November." | S-35 |
| 4:30 | The Golf: parasitic staircase on a log axis. "Forty-five minutes of a technician's time, unattended." | S-34 |
| 5:15 | **Live bench crank.** Real current, real capture, appears on the phone. | rig → S-32 |
| 6:15 | **Diagnostics:** measured CLKIN, ODR, live OSR step with the noise floor collapsing, ENOB against TI's table. | S-39 |
| 7:15 | The limits slide. What we don't claim, and the validation plan. | Slide |
| 7:45 | The health report, shared as a PDF. "This is what you hand the parts counter." | S-36 |

### 6.4 The questions they will ask, and the screen that answers each

| Question | Answer | Where |
|---|---|---|
| "How do you know your CCA is right?" | It's a calibrated estimate with a stated CI; here's the validation plan against a reference tester across 20 batteries. And it is not an SAE J537 test — J537 is 30 s at rated current at −18 °C holding 7.2 V, which needs a load bank we don't have. | S-32 regression + limits slide |
| "Why 24 bits?" | 600 A crank and 3 mA drain = 200,000:1 = 17.6 bits. At 32 kSPS the part gives 16.8 — *less than we need* — so we **trade data rate for resolution by mode**: 32 kSPS for the crank, 1 kSPS or slower at rest where 19.4–20.3 bits lives. A delta-sigma lets us do that in firmware without touching gain. A SAR could not. | §2.1(b) + S-39 live |
| "So can you really see 3 mA?" | We *resolve* about 1 mA at rest with global chop — here it is, live. Absolute zero is offset-bound at tens of mA until trimmed, which is why we trim it and re-check it automatically. | S-39 noise tool + S-29 |
| "Why simultaneous sampling?" | At our measured slew rate, 30 µs of skew is ~15 A of phantom current — tens of percent of the R error. Plus we have 244 ns phase-delay calibration for residual front-end skew. | §2.1(a) |
| "What's your sample rate and why?" | ODR = f_CLKIN/(2·OSR); the part goes to 64 kSPS at OSR 64; usable band is the sinc3 corner at 0.262 × ODR = 8.4 kHz at 32 kSPS, with a 14 kHz analog RC behind it. Crank content is sub-kHz, ripple to a few kHz. | S-39 live |
| "Where does the ADC clock come from?" | The four options in §2.4, the trade-offs, and why the timebase matters for coulomb counting. | §2.4 |
| "How much does *your* device drain the battery?" | **Have the measured mA — including the ~827 µA the voltage divider takes on its own — and have the deep-sleep policy.** | S-38 |
| "What if the phone isn't there?" | BLE-first, WiFi duty-cycled, and the UI is explicit about staleness. | S-40 banner |
| "Isn't this what the car already does?" | Yes — and the owner never sees it. | opening slide |
| "What happens on a jump start?" | Detected, flagged, health readings paused, offset self-check suppressed. | S-30 notice |
| "Is that module still available?" | The WROOM-32D is NRND; we inherited it, it is still in supply, and the migration path is the ESP32-S3 — which also brings PSRAM and BLE 5.0's 2M PHY, and would move Tier C off WiFi. | §2.4 roadmap |

---

## 7. Accessibility, dark mode, and the driveway

This app is used **outdoors, in bright sun, next to a car, with cold or dirty hands, possibly with gloves on, possibly at 6 a.m. in the dark, by an audience that skews older than the average app's.** Every one of those is a design constraint, not a footnote.

### 7.1 Sunlight — and the dark-mode trap

⚠️ **Dark mode is *worse* in direct sunlight, not better.** In high ambient light, reflected light off the glass dominates; a dark UI has almost no emitted light to overcome it, so contrast collapses. The correct sunlight answer is a **high-luminance light theme at maximum brightness.**

- Ship an **Outdoor mode**: near-white background, near-black text, boosted stroke weights, larger type, chart lines at ≥3 px, and no thin fonts anywhere.
- **Auto-switch** on the ambient light sensor where available, with a manual pin so the app never fights the user. *(⚠️ Ambient-light sensor access differs by platform: Android exposes `TYPE_LIGHT` through the sensor framework; iOS has no public ambient-light API, so on iOS this must key off screen brightness or a manual toggle. Do not design a flow that assumes the sensor exists on both.)*
- Prompt to raise screen brightness when entering an at-the-car flow.
- Avoid large saturated colour fields (they wash out), low-contrast grey-on-grey (invisible outdoors), and any information carried by a subtle tint.
- **Dark mode still ships** — for garages, night work under the hood, and preserving night vision — plus a **red-shift night mode** as a genuinely appreciated touch for anyone working with a headlamp.

### 7.2 Contrast and colour

- **7:1 minimum for primary numerics**, 4.5:1 everywhere else. These map to WCAG 2.x **1.4.3 Contrast (Minimum, AA) = 4.5:1** for normal text and **1.4.6 Contrast (Enhanced, AAA) = 7:1** — so the policy is "AA floor everywhere, AAA on the numbers that matter." Both verified correct as stated.
- **Never colour alone.** Every status is `colour + glyph + word`. Roughly 8% of men of Northern European descent have a colour vision deficiency (the figure is lower in some other populations), and this product's audience skews male — a red/green traffic light is an accessibility failure *and* a demographic one. This is also WCAG **1.4.1 Use of Color**. Say it to the panel; it lands.
- Chart series distinguished by **shape and pattern**, not hue alone: voltage solid, current dashed, with distinct marker shapes.

### 7.3 Touch, gloves, and one-handed use

- **Minimum 48×48 dp targets** — this is Material Design's guidance and a good internal floor. For reference on the other platforms: **Apple's HIG asks for 44×44 pt**, and **WCAG 2.2 requires 24×24 CSS px (2.5.8 Target Size Minimum, AA)** with **44×44 for 2.5.5 (Enhanced, AAA)**. 48 dp satisfies all three; just don't cite it as though it were the standard.
- **≥60 dp** for primary actions in at-the-car flows.
- **≥8 dp** separation between destructive and benign controls. `Factory reset` never sits adjacent to `Refresh`.
- **Primary actions live in the bottom third** — the other hand is holding a wrench or a light.
- **No long-press-only actions.** Capacitive touch is unreliable through most gloves and with wet hands; every long-press has a visible alternative.
- **No precision gestures required.** Charts are readable without pinch-zoom; provide range chips, tap-to-place cursor, and stepper arrows. Never require two fingers to read a value.
- Confirmations for destructive actions use **typed confirmation or a two-step**, never a single tap that a jostled thumb can trigger.

### 7.4 Screen readers and dynamic type

- **Every chart carries an accessibility label that states the finding, not the format.** Not "line chart." Instead: *"Crank on August 14 at 6:12 a.m. Minimum voltage 9.8 volts, peak current 512 amps, internal resistance 6.1 milliohms. Verdict: good."*
- Every chart has a **table view** alternative reachable from its overflow menu.
- **Dynamic Type / font scaling to 200% without truncation** — which is also WCAG **1.4.4 Resize Text (AA)**. Test at the largest setting; this audience includes people who cannot read 11 pt in a driveway.
- Respect **Reduce Motion** — no information conveyed solely by animation.
- Logical focus order; no keyboard/switch traps in the wizard.

### 7.5 Environmental and situational

- **Noise:** an engine running is loud. Never rely on audio cues. Use **haptics + visual** for "capture complete."
- **Offline-first:** the app must be fully usable at the car with no internet — cached state, BLE-only operation, queued writes that apply on reconnect. A cellular dead spot in a parking garage must not produce a blank screen.
- **Don't require the screen on** for a long capture; background BLE where the platform allows, notify on completion. ⚠️ **Platform reality check:** iOS background BLE is real but constrained — it requires the `bluetooth-central` background mode, state restoration, and it will not sustain high-throughput transfers indefinitely; Android needs a foreground service with a visible notification for sustained background BLE on recent API levels. Design the Tier B fetch to survive being suspended and resumed, not to assume it won't be.
- **Gloves nice-to-have:** a volume-button shortcut for `Capture now`.

### 7.6 Language

- Plain words. No unexplained jargon — every technical term is tappable to a one-sentence definition, and the glossary (S-56) is a real screen, not a legal appendix.
- Target roughly an 8th-grade reading level for consumer strings; technical precision lives in the secondary text and in Diagnostics.
- **Units are a setting, honoured everywhere:** V / A / Ah / mΩ, °C or °F, with localised number formats. Get temperature units wrong once in a cold-start prediction and you've lost the user.

---

## 8. Build order recommendation

| Phase | Ships | Why |
|---|---|---|
| **P0 — demo-critical** | S-20→S-29b (pairing + commissioning + calibration), S-10, S-30, S-31, S-32, S-39, Demo Mode | This is the senior-design demo. The waveform and the diagnostics view are the thesis. |
| **P1 — product** | S-33, S-34, S-35, S-36, S-40, S-41, S-51, S-60→S-63 | Turns a measurement into a product. S-36 (the report) is the highest-leverage single screen. |
| **P2 — scale** | Sites/grouping, roles, fleet-wide reporting, catalog contribution, cloud analytics | Only after the single-vehicle story is airtight. |

**The three things that will sink this if skipped:** the calibration step (S-29 — and specifically the zero-offset trim, which §2.1(b) shows is not optional), the provenance/staleness system (§3.3 law 1), and temperature normalisation on trends (S-35). Each of them is the difference between a product that is trusted and one that gets a one-star review saying "it told me my battery was dead and it wasn't."

**Add a P0 hardware gate before any of it:** verify the MAX40056 REF pin behaviour on a real assembled board across temperature (§2.1(c)), and measure the total device quiescent draw including the divider (§2.4). Both are cheap to check now and expensive to discover in the demo.

---

**Sources:**

*Datasheets (text-extracted and read directly, not summarised):*
- [ADS131M02-Q1 datasheet, TI SBASAE7 (Aug 2022)](https://www.ti.com/lit/ds/symlink/ads131m02-q1.pdf) — 64 kSPS max, OSR table 8-2, noise Tables 7-1/7-2, FSR eq. 3, sinc3 eq. 7, f_MOD = f_CLKIN/2
- [ADS131M02QPWRQ1 orderable part page, TI](https://www.ti.com/product/ADS131M02-Q1/part-details/ADS131M02QPWRQ1)
- [ADS131M02 (non-Q1) datasheet, TI](https://www.ti.com/lit/ds/symlink/ads131m02.pdf)
- [MAX40056F/T/U datasheet (Maxim/ADI), via Farnell](https://www.farnell.com/datasheets/2865982.pdf) — gains 50/20/10 V/V, internal 1.5 V REF, VREF_TH 1.65–1.75 V, 300 kHz BW, 5 µV offset, 150 nV/√Hz
- [MAX40056F product page, Analog Devices](https://www.analog.com/en/products/max40056f.html)
- [P3T1755 datasheet, NXP](https://www.nxp.com/docs/en/data-sheet/P3T1755.pdf)
- [ESP32-WROOM-32D / -32U datasheet, Espressif — NRND cover](https://www.espressif.com/sites/default/files/documentation/esp32-wroom-32d_esp32-wroom-32u_datasheet_en.pdf)

*Platform documentation:*
- [I2S — ESP-IDF Programming Guide (ESP32): MCLK on GPIO0/1/3, APLL 16–128 MHz](https://docs.espressif.com/projects/esp-idf/en/latest/esp32/api-reference/peripherals/i2s.html)
- [Bluetooth LE — ESP-FAQ (Espressif): BLE throughput figures](https://docs.espressif.com/projects/esp-faq/en/latest/software-framework/bt/ble.html)
- [ESP32-S3 iOS Bluetooth transfer speed ~5 kB/s — espressif/arduino-esp32 #8540](https://github.com/espressif/arduino-esp32/issues/8540)

*Standards:*
- [SAE J537 automotive lead-acid battery cranking performance testing](https://www.testinglab.com/sae-j537-automotive-lead-acid-battery-testing-for-cranking-performance)
- [BU-902a: How to Measure CCA — Battery University (30 s/7.2 V vs 15 s/9.6 V load test)](https://www.batteryuniversity.com/article/bu-902a-how-to-measure-cca/)
- [Load dump protection: old vs. new ISO standards — EDN / Vishay (load dump moved to ISO 16750-2 in 2011)](https://www.edn.com/load-dump-protection-old-vs-new-iso-standards/)
- [LTspice models of ISO 7637-2 & ISO 16750-2 transients — Analog Devices](https://www.analog.com/en/resources/technical-articles/ltspice-models-of-iso-7637-2-iso-16750-2-transients.html)

*Prior art:*
- [Reverse engineering the BM6 BLE battery monitor — tarball.ca (GPS/cell/WiFi exfiltration to HK & mainland China, libjiagu obfuscation)](https://www.tarball.ca/posts/reverse-engineering-the-bm6-ble-battery-monitor/)
- [bm6-battery-monitor — JeffWDH on GitHub (reads BM6 without the vendor app)](https://github.com/JeffWDH/bm6-battery-monitor)
- [Reverse engineering the BM2 BLE car battery monitor — CocoonTech](https://cocoontech.com/threads/reverse-engineering-the-popular-bm2-ble-car-battery-monitor.33370/)
- [Battery Monitor BM2 reviews (JustUseApp)](https://justuseapp.com/en/app/1115492033/battery-monitor-bm2/reviews)
- [BM2 Battery Monitor review — Car Battery Geek](https://carbatterygeek.co.uk/bm2-battery-monitor-review-12v-bluetooth/)
- [BM6 Battery Monitor review — Car Battery Geek](https://carbatterygeek.co.uk/bm6-battery-monitor-review-12v-car/)
- [Key indicators of a healthy battery test — Midtronics](https://www.midtronics.com/blog/key-indicators-of-a-healthy-battery-test/)
- [The hidden clues in battery test printouts — Midtronics](https://www.midtronics.com/blog/the-hidden-clues-in-battery-test-printouts-that-techs-might-miss/)
- [Battery test results that can be misleading — Midtronics](https://www.midtronics.com/blog/battery-test-results-that-can-be-misleading/)
- [Conductance testing Q&A — small AC signal method, Champlin/Motorola origin](http://www.skylark.co.uk/CONDUCTANCEQ-A.htm)
- [Conductance Testing for VRLA Batteries (FAQ)](https://totalpowersolutions.ie/wp-content/uploads/Battery-Conductance-FAQ.pdf)
- [Limitations of battery conductance testing — BobIsTheOilGuy forum](https://bobistheoilguy.com/forums/threads/limitations-of-battery-conductance-testing.281267/)
- [BU-901: Fundamentals in Battery Testing — Battery University (1-in-2 warranty returns with no fault; 5–7% factory defects)](https://www.batteryuniversity.com/article/bu-901-fundamentals-in-battery-testing/)
- [SmartShunt — all features and settings (Victron)](https://www.victronenergy.com/media/pg/SmartShunt/en/all-features-and-settings.html)
- [Manual — SmartShunt Battery Monitor, Victron (rev 17, 07/2025)](https://www.victronenergy.com/upload/documents/SmartShunt/9172-Manual_BMV_and_SmartShunt-pdf-en.pdf)
- [SmartShunt logging frequency — Victron Community (1 s storage resolution)](https://community.victronenergy.com/questions/156640/smartshunt-logging-frequency.html)
- [How battery cycle count works on the SmartShunt — Victron Community (<65% → >90%)](https://community.victronenergy.com/questions/192328/how-battery-cycle-count-works-on-the-smartshunt.html)
- [VictronConnect reviews (JustUseApp)](https://justuseapp.com/en/app/943840744/victronconnect/reviews)
- [How to fix Victron SmartShunt state of charge — DIY Solar Forum](https://diysolarforum.com/threads/how-to-fix-victron-smartshunt-state-of-charge.113988/)
- [ANCEL BM200 product page (70-day history, BT 4.2, GPS/trip logging)](https://www.ancel.com/products/ancel-bm200)
- [ANCEL BM300 (Amazon listing)](https://www.amazon.com/ANCEL-BM300-Bluetooth-Automotive-Motorcycles/dp/B07WCW49YM)
- [TOPDON BT100 product page](https://www.topdon.com/products/battery-tester-bt100)
- [TOPDON battery testers knowledge base (BT Mobile ProS app)](https://service.topdon.com/portal/en/kb/articles/battery-testers-22-5-2025)