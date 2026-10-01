# Hardware findings — BatteryBuddy V1

> **BANNER (2026-10-01): written against the 2026-08-20 pre-build schematic, not
> the board that was built.** This document traced the 57-part pre-build schematic
> (`BatteryBuddyV1.kicad_sch`, now in the hardware repo's
> `_quarantine/2026-08-20-prebuild-schematic/`). The as-built V1 has 68 parts and
> differs. Where they differ the as-built board wins: its PCB is
> `releases/v1.0-ordered-2026-09-13/kicad/V1 PCB.kicad_pcb` in the hardware repo
> (`BatteryBuddy-Hardware`), and the authoritative write-ups are the **firmware
> repo's `docs/HARDWARE_FINDINGS.md`** and the hardware repo's
> `docs/V2-CHANGE-LIST.md`. Corrections below are marked **RESOLVED** or
> **CORRECTED** and quote the lines of `V1 PCB.kicad_sch` / the as-built
> `.kicad_pcb` they were checked against. The one item that is still live is the
> never-zeroed current channel.

These came out of a research pass run against the **actual schematic** (traced
from `Senior Design/V1 PCB/BatteryBuddyV1.kicad_sch` via the exported netlist),
not against a generic ESP32 reference design. They are written for the hardware
and firmware side of the team.

Some of these items produce **numbers that look completely plausible and are
wrong**, which is the failure mode worth caring about most: a monitor that reads
40 A of parasitic drain that is not there, or misses one that is, is worse than no
monitor.

When this was written nothing had been measured on a physical board. That is no
longer true: V1 has since been built, benched, voltage-scaled and driven in cars
(`docs/REPRODUCE.md` analyses 12 recorded cranks). What has **not** happened is
zeroing the current channel, and the power figures below remain datasheet-model
estimates (`docs/research/fleet-cloud-notifications.md` section 1.3), not
measurements. Items below are **bench gates** - things to verify with a meter
before the numbers are trusted - not defects to take on faith.

---

## P0 — The device drains the battery it is monitoring

**What.** **The device drains the battery it monitors.** As built, ESP32 in deep sleep still leaves ~15 mA at 12 V — 91 % of a 60 Ah battery's usable reserve in a 30-day park, and an outright no-start on a 45 Ah battery at day 27.

**Why it is real.** *(CORRECTED 2026-10-01; model estimates, not measurements.)* One LM1117-3.3 (U4, `LM111733QKVURQ1`, `V1 PCB.kicad_sch` line 15179) behind the LM65625 buck (U1, line 12090) — not two LM1117s — plus the DevKitC's own regulator, a 6 mA MAX40056 with no shutdown pin, an ADS131M02 left converting at 2.07 mA, and a **15.0 kΩ divider (R4 14.0 k, line 15885 + R5 1 k, line 15032) drawing 0.84 mA at 12.6 V** straight off the battery (the earlier "15.2 kΩ / 830 µA" paired R4 with the wrong value) — **the divider was invisible in every budget because it is passive.**

**What to do.** Firmware today: ADS to STANDBY before deep sleep (−2.07 mA, one SPI write). V2 hardware, in order: low-Iq LDOs (TPS7A02 on 5 V, TPS7B81-Q1 at 2.7 µA if fed from 12 V — **not** TLV767-Q1 at 50 µA); load-switch `+3V3_ANA` (mandatory, the CSA has no EN pin); raise the divider ~100× **with a buffer**, because the ADC's input impedance is 330 kΩ at gains 1/2/4 and would load a 93 kΩ leg by 22 %; bare ESP32-WROOM-32E instead of the DevKitC. Target 0.75 mA = 1.5 % of a 50 mA vehicle budget. **Hardware item 6 is non-negotiable: a voltage supervisor + P-FET that hard-disconnects below ~11.6 V.** A battery monitor that causes a no-start is the worst failure this product has.

---

## P0 — MAX40056 offset: the current channel has never been zeroed (the REF-threshold half is RESOLVED on the built board)

> **RESOLVED (2026-10-01) for the REF-threshold hazard.** On the pre-build schematic
> a resistor divider (R10/R11) was thought to drive the MAX40056 REF pin to exactly
> 1.65 V, on its external-reference switching threshold. **That is not the board that
> was built.** In the as-built `V1 PCB.kicad_pcb` (hardware repo,
> `releases/v1.0-ordered-2026-09-13/kicad/`) net `CURR_SENSE_REF` touches exactly five
> pads and nothing drives it externally: `CurrentSense1` pin 5 (REF, pcb line 13233),
> **R11** pad 2 (line 3052; its other pad, line 3043, is on `Net-(U2-AIN0N)`, so R11
> is the 1 kΩ series resistor from REF into the ADC's AIN0N leg, part of the CH0
> anti-alias network with C18/C19/C20), **R9** pad 1 (line 17717; 15 kΩ, other pad
> on net `CIP`, with R8 100 kΩ from `CIP` to GND, the CIP/COP divider), and the
> bypass capacitors **C15 10 nF** (line 1269) and **C16 1 µF** (line 8200) to GND.
> **R10 is not part of any of this**: it is **270 Ω** (`V1 PCB.kicad_sch` line 23584),
> `+3.3V` to `Net-(D2-A)`, the ballast for status LED D2 (pcb lines 11730 and 11739).
> (A 1 k value for R10 appears only in the proposed
> `CHANGE-ORDER-status-leds.md`, not on the ordered board.) **Do not depopulate R10
> or R11.** Depopulating R11 would open the AIN0N path, and R10 would only turn off
> an LED. REF is not externally driven, so there is no external-reference threshold
> to straddle. The 1.65 V hazard belonged to the 2026-08-20 schematic.

**What.** The half that is still true: **the CSA's offset is bigger than the entire signal it is meant to measure.** 5 µV typ input offset over a 100 µΩ shunt is **~50 mA of equivalent error** (the datasheet's worst case through the shunt is about ±200 mA), larger than the whole parasitic-drain signal. A current channel that has never been zeroed reports that offset as current, and the coulomb counter integrates it.

**Why it is real.** It produces numbers that look plausible and are wrong, and **the current channel has never been zeroed on real hardware.**

**What to do.** **Firmware must never hardcode the offset** — the zero comes from `i_offset_ua` in NVS. **Bench item:** measure the REF-to-OUT offset at rest (shunt shorted, or the vehicle cable off the busbar) and its drift with temperature, then run `zero`; until that has been done every current and amp-hour figure carries the uncertainty. Ship a factory offset trim with a temperature coefficient; offer `ZERO_OFFSET_NOW`; and run the automatic self-check (rest current cannot be physically negative — the residual *is* the error), guarded to require a sustained negative reading with no charge signature so a plugged-in maintainer does not trigger it. Enable **global-chop** in rest mode: √2 noise improvement and it removes the ADC's own offset drift outright. Distinguish **resolution** (~1 mA at 1 kSPS) from **accuracy** (offset-bound at tens of mA until trimmed) in every claim, on screen and in the demo.

---

## The ADS131M02 external clock: what 8.000 MHz does and does not affect

> **CORRECTED (2026-10-01): this does NOT corrupt coulomb counting.** The earlier
> text claimed a 2.4 % timebase error was "a permanent 2.4 % Ah error". On the
> firmware that shipped it is not: `main.cpp`'s `pollEstimators` integrates amps over
> `millis()` (the ESP32's own clock) and the sampler integrates over `micros()`;
> neither counts ADC conversions, so the ADC's output rate never enters an
> amp-hour. And `kAdcPeriodUs = 256` (`Sampler.h` on 0.27; `CrankRecord.h` since
> 0.28) is exactly 2 × 1024 / 8.000 MHz, so the waveform time axis already uses the
> real 3906.25 SPS and is correct as long as LEDC really produces 8.000 MHz. Do not
> say this matters for the waveform time axis.

**What.** LEDC gives 8.000 or 10.000 MHz, not 8.192, and its fractional divider dithers with ~1 bit of duty resolution at that frequency; ΔΣ SNR degrades directly with clock jitter.

**The real consequences of 8.000 MHz.** (1) The output data rate is 8.0e6 / 2 / 1024 = **3906.25 SPS**, not the datasheet's 4 kSPS. (2) The PGA's input impedance scales with the modulator clock: about 338 kΩ at gains 1-4, so the battery channel reads about **0.55 % low** (derived in the firmware repo's `VoltScale.h`, `kPgaLoadingTrim`, and discussed in the hardware repo's `docs/SWEEP-FINDINGS.md` (section M2)). (3) Clock jitter affects SNR.

**Why it is real.** 80/8.192 = 2500/256 is an *exact* ratio, so the naive reasoning ("it doesn't divide evenly") is wrong and the real problem — dithering — is invisible on a scope at low time base.

**What to do.** **Scope CLKIN and record its frequency and jitter** (`f_clkin_hz` in `DEVICE_INFO`, shown in Diagnostics). That is physical bench work and remains Chris's. Preference order for V2: discrete AEC-qualified MEMS oscillator (SiT8924BA-22-33E-8.192000G, ±25 ppm, behind the load switch) > I2S MCLK from APLL on GPIO1/GPIO3 (never GPIO0, a strapping pin) > LEDC at 8.000 MHz with every derived rate scaled. Current-Detect Mode requires CLKIN stopped, so the source must be gateable.

---

## Design consequence — waking *on* the crank means missing the start of it

**What.** **Crank capture misses the minimum.** Deep-sleep wake to application code is 100–300 ms; a crank is 300–800 ms. Waking *on* the crank means starting 150–400 ms in.

**Why it is real.** The v_min number the whole product advertises would be routinely fabricated.

**What to do.** Four mitigations, use all: (a) **ARMED pre-trigger** — ULP watches for the 100–300 mV door/ACC load step, enters ARMED for 60 s with the ADS free-running into a 32 kB circular DMA buffer and the ESP32 in light sleep (0.022 mA/day, buy it); (b) `CONFIG_BOOTLOADER_SKIP_VALIDATE_IN_DEEP_SLEEP`, which removes the dominant term in the wake path; (c) an `RTC_IRAM_ATTR` wake stub that asserts the analog rail before the bootloader; (d) **compute R from the plateau, not the minimum** — the plateau is more repeatable anyway, since the minimum is dominated by starter inrush and cable inductance. `capture_lag_ms` on every event, `v_min_trustworthy` defaulting to **0**.

---

## The three quickest wins

1. **One SPI write.** Command the ADS131M02 to STANDBY before every deep sleep.
   Worth ~2.07 mA today for a one-line firmware change.
2. **Measure the REF-to-OUT offset at rest, and its drift with temperature, then
   run `zero`** with the vehicle cable off the busbar, before trusting a single
   current or amp-hour figure. (The pre-build schematic's REF-threshold worry is
   resolved on the built board; the never-zeroed offset is not.)
3. **Put a µA-capable meter on the board in every power mode** and replace the
   estimated current budget with measured numbers. Per the research: "this
   becomes the strongest slide in the design review."

## The one that is easy to miss

The **15.0 kΩ voltage divider (R4 14.0 k + R5 1 k) draws 0.84 mA continuously**
at 12.6 V (0.80 mA at 12.0 V), straight off the battery, forever. It is invisible
in a power budget because it is passive — there is no part number to look up and no
datasheet line item. It is also on the sense path, so raising its impedance is not
free: the ADS131M02's input impedance is ~330 kΩ at gains 1/2/4 and would load a
high-value divider noticeably. Raising it needs a buffer.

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
