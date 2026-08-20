# Hardware findings — BatteryBuddy V1

These came out of a research pass run against the **actual schematic** (traced
from `Senior Design/V1 PCB/BatteryBuddyV1.kicad_sch` via the exported netlist),
not against a generic ESP32 reference design. They are written for the hardware
and firmware side of the team.

Two of the three P0 items produce **numbers that look completely plausible and
are wrong**, which is the failure mode worth caring about most: a monitor that
reads 40 A of parasitic drain that is not there, or misses one that is, is worse
than no monitor.

Nothing here has been measured on a physical board yet. Every item below is a
**bench gate** — something to verify with a meter before the numbers are
trusted, not a defect to take on faith.

---

## P0 — The device drains the battery it is monitoring

**What.** **The device drains the battery it monitors.** As built, ESP32 in deep sleep still leaves ~15 mA at 12 V — 91 % of a 60 Ah battery's usable reserve in a 30-day park, and an outright no-start on a 45 Ah battery at day 27.

**Why it is real.** Two LM1117s at 5–10 mA each, a 6 mA MAX40056 with no shutdown pin, an ADS131M02 left converting at 2.07 mA, and a 15.2 kΩ divider drawing 830 µA straight off the battery — **the divider was invisible in every budget because it is passive.**

**What to do.** Firmware today: ADS to STANDBY before deep sleep (−2.07 mA, one SPI write). V2 hardware, in order: low-Iq LDOs (TPS7A02 on 5 V, TPS7B81-Q1 at 2.7 µA if fed from 12 V — **not** TLV767-Q1 at 50 µA); load-switch `+3V3_ANA` (mandatory, the CSA has no EN pin); raise the divider ~100× **with a buffer**, because the ADC's input impedance is 330 kΩ at gains 1/2/4 and would load a 93 kΩ leg by 22 %; bare ESP32-WROOM-32E instead of the DevKitC. Target 0.75 mA = 1.5 % of a 50 mA vehicle budget. **Hardware item 6 is non-negotiable: a voltage supervisor + P-FET that hard-disconnects below ~11.6 V.** A battery monitor that causes a no-start is the worst failure this product has.

---

## P0 — The MAX40056 REF pin sits exactly on a switching threshold

**What.** **The MAX40056 REF pin is a latent per-unit zero shift, and the CSA's offset is bigger than the entire signal it is meant to measure.** The external-reference switching threshold is 1.65–1.75 V and the R10/R11 divider lands at **exactly 1.65 V** — whether a given unit uses 1.5 V or 1.65 V is a function of part variation and temperature, a ~150 mV shift = ~75 A of apparent offset. Separately, 5 µV typ input offset over a 100 µΩ shunt is **~50 mA of equivalent error**, larger than the whole parasitic-drain signal.

**Why it is real.** Both produce numbers that look plausible and are wrong.

**What to do.** **P0 bench gate: measure REF on an assembled board across temperature before trusting a single current reading.** Recommend the internal 1.5 V reference, depop R10/R11, and drive the ADC's negative input from REF so CSA and ADC share a zero. **Firmware must never hardcode either value** — the zero comes from `i_offset_ua` in NVS. Ship a factory offset trim with a temperature coefficient; offer `ZERO_OFFSET_NOW`; and run the automatic self-check (rest current cannot be physically negative — the residual *is* the error), guarded to require a sustained negative reading with no charge signature so a plugged-in maintainer does not trigger it. Enable **global-chop** in rest mode: √2 noise improvement and it removes the ADC's own offset drift outright. Distinguish **resolution** (~1 mA at 1 kSPS) from **accuracy** (offset-bound at tens of mA until trimmed) in every claim, on screen and in the demo.

---

## P0 — The ADS131M02 external clock corrupts coulomb counting silently

**What.** **The ADS131M02 external clock is wrong or jittery, and it corrupts coulomb counting silently.** LEDC gives 8.000 or 10.000 MHz, not 8.192, and its fractional divider dithers with ~1 bit of duty resolution at that frequency; ΔΣ SNR degrades directly with clock jitter. A 2.4 % timebase error is a permanent 2.4 % Ah error nobody will ever notice.

**Why it is real.** 80/8.192 = 2500/256 is an *exact* ratio, so the naive reasoning ("it doesn't divide evenly") is wrong and the real problem — dithering — is invisible on a scope at low time base.

**What to do.** **Bring-up step 1, before any protocol code: scope CLKIN and measure its frequency and jitter.** Preference order: discrete AEC-qualified MEMS oscillator (SiT8924BA-22-33E-8.192000G, ±25 ppm, behind the load switch) > I2S MCLK from APLL on GPIO1/GPIO3 (never GPIO0, a strapping pin) > LEDC at 8.000 MHz with every derived rate scaled. **The measured value goes in `DEVICE_INFO.f_clkin_hz` and the app displays it in Diagnostics.** Current-Detect Mode requires CLKIN stopped, so the source must be gateable.

---

## Design consequence — waking *on* the crank means missing the start of it

**What.** **Crank capture misses the minimum.** Deep-sleep wake to application code is 100–300 ms; a crank is 300–800 ms. Waking *on* the crank means starting 150–400 ms in.

**Why it is real.** The v_min number the whole product advertises would be routinely fabricated.

**What to do.** Four mitigations, use all: (a) **ARMED pre-trigger** — ULP watches for the 100–300 mV door/ACC load step, enters ARMED for 60 s with the ADS free-running into a 32 kB circular DMA buffer and the ESP32 in light sleep (0.022 mA/day, buy it); (b) `CONFIG_BOOTLOADER_SKIP_VALIDATE_IN_DEEP_SLEEP`, which removes the dominant term in the wake path; (c) an `RTC_IRAM_ATTR` wake stub that asserts the analog rail before the bootloader; (d) **compute R from the plateau, not the minimum** — the plateau is more repeatable anyway, since the minimum is dominated by starter inrush and cable inductance. `capture_lag_ms` on every event, `v_min_trustworthy` defaulting to **0**.

---

## The three quickest wins

1. **One SPI write.** Command the ADS131M02 to STANDBY before every deep sleep.
   Worth ~2.07 mA today for a one-line firmware change.
2. **Measure REF on an assembled board, across temperature,** before trusting a
   single current reading. The external-reference switching threshold is
   1.65–1.75 V and the R10/R11 divider lands at *exactly* 1.65 V.
3. **Put a µA-capable meter on the board in every power mode** and replace the
   estimated current budget with measured numbers. Per the research: "this
   becomes the strongest slide in the design review."

## The one that is easy to miss

The **15.2 kΩ voltage divider draws roughly 830 µA continuously**, straight off
the battery, forever. It is invisible in a power budget because it is passive —
there is no part number to look up and no datasheet line item. It is also on the
sense path, so raising its impedance is not free: the ADS131M02's input
impedance is ~330 kΩ at gains 1/2/4 and would load a high-value divider
noticeably. Raising it needs a buffer.

## Where the app already accounts for this

- `DeviceConfig` carries `iOffsetUa`, `vOffsetUv`, `iGainPpm` and `vGainPpm`, so
  **the zero is calibration data in NVS, never a hardcoded constant.** That is
  the direct mitigation for the REF-pin issue — a per-unit trim is a field the
  app writes, not a number baked into firmware.
- `shuntMicroOhm` is likewise configuration, so a shunt change does not need a
  firmware release.
- The app's estimation layer normalises internal resistance to 25 °C in exactly
  one place, so a temperature-dependent offset shows up as a trend rather than
  being silently absorbed into the health score.

See `docs/ARCHITECTURE.md` §H for the full ten-item risk register, and
`docs/research/fleet-cloud-notifications.md` for the power arithmetic.
