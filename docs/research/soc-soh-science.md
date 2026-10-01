# Battery estimation science — OCV/SoC, coulomb counting, cranking and SoH

> **Implementation status (2026-10-01):** this is a dated research snapshot, not the specification of what the firmware does. The shipped OCV anchor is `OcvWindows.h` (three windows, guarded by `looksLikeRelaxation()`) with the plan in the firmware repo's `docs/PLAN_ESTIMATORS_AND_POWER.md`; the 30-minute rest rule discussed here is **not** used for OCV anchoring. See the banners on `docs/ARCHITECTURE.md` D.2 and D.4.

<!--
Generated from a multi-agent research pass on 2026-08-20. Every report was
written by a domain agent and then rewritten by an adversarial fact-checker
whose job was to catch hallucinated packages, wrong constants and claims stated
with false confidence; each carries its own "CORRECTIONS MADE" section.

Treat anything marked UNVERIFIED as exactly that. Where a document and the
measured hardware disagree, the hardware wins.
-->

# soc-soh-science — fact-checked and corrected

> **Note on scope:** the report as supplied begins mid-table (a fragment of the alternator ripple-frequency table) and covers §8.x (ripple/diode diagnostic) through §9 (aging) plus Appendices A–C. Earlier sections (§0–§7) were not supplied and are referenced but not checked here. Cross-references into them are preserved verbatim and marked where a checked value depends on an unchecked one.

---

## CORRECTIONS MADE

**Arithmetic / physics errors**

1. **Anti-alias correction at 5040 Hz: `×1.35` → `×1.63`.** With a single-pole corner at 3.9 kHz, `sqrt(1 + (5040/3900)²) = sqrt(2.670) = 1.634`. The stated 1.35 corresponds to ~3540 Hz, not 5040 Hz. The 1176 Hz figure (×1.044) was correct and is kept.
2. **Burst length: `6553 samples` → `6400 samples`.** 200 ms × 32.000 kSPS = 6400. 6553 assumes 32.768 kSPS, which this part does not produce: with f_CLKIN = 8.192 MHz and OSR = 128, f_DATA = 8.192e6/(2×128) = **32 000 SPS exactly** (confirmed against the datasheet, below).
3. **FFT working memory: `~1 kB` → `~32–50 kB`.** A 4096-point float32 real FFT needs 16 kB for the input block alone, plus the output block and twiddle tables. The 6400-sample capture buffer is itself ~25.6 kB at 4 bytes/sample. `~1 kB` is off by roughly 30×, and on an ESP32-class part that is the difference between "free" and "needs a plan".
4. **V2 hardware note: `R5 → 220 Ω with C_CM 22 nF gives ~6.6 kHz` → `~17–18 kHz`.** This was both wrong and self-contradicting: the paragraph's stated goal is "corner to ≥15 kHz", and it then offered an option that allegedly fails that goal. Whatever topology produces the measured 3.9 kHz baseline, scaling R by 1000/220 = 4.55× scales the corner to 3.9 × 4.55 ≈ **17.7 kHz** — which is consistent with the report's own second option (22 nF → 4.7 nF, ×4.68 → ~18 kHz). Both options land in the same place; the 6.6 kHz figure is an outlier with no derivation behind it.
5. **Open stator phase signature: `strong 1× AND 3×` → `strong 2× and even harmonics`.** With one phase open the remaining two phases feed the bridge as a single-phase full-wave rectifier, giving two pulses per electrical cycle → dominant **2×**, plus 4×, 6×. The 1× signature belongs to the *open diode* case (one pulse missing per cycle → period is one full electrical cycle → 1× appears). This is the distinction the whole diagnostic rests on, and getting it backwards would make the two faults indistinguishable in code. Corroborated by the harmonic-detection prior art (US 4133017 / US 8513951): a removed diode "distorts or eliminates two ripple pulses in succession during each line cycle… a significant first harmonic component can be generated," while twice-per-cycle pulsing generates a second harmonic.
6. **Per-crank DoD: `0.2–0.5 %` → `~0.05–0.5 %`.** A warm crank (150–250 A for 0.5–1.5 s ≈ 0.02–0.10 Ah on a 60 Ah battery) is 0.03–0.17 %. 0.5 % is the cold-crank upper bound (≈400 A × 3 s). The conclusion — shallow, thousands of cycles, only matters for start-stop — is unaffected.
7. **Waveform storage: `≈112 kB compressed` → `≈112 kB uncompressed at 32 bit/sample`.** 3.5 s × 4 kSPS × 2 ch = 28 000 samples: 112 kB at 4 B/sample, 84 kB packed 24-bit, 56 kB at 16-bit. Realistic delta+LZ compression lands at 30–50 kB. Also flagged: 5 × that does **not** belong in NVS (a key-value store sized for settings) — it needs a LittleFS/FAT partition or external flash.
8. **§9.4 worked example uses 34 °C for Phoenix while the §9.2 table assigns Phoenix ~38 °C.** Both are now shown, because the difference is 3.3 yr vs 2.6 yr — i.e. the whole width of the claim.

**Overconfident / misattributed**

9. **`ΔT_half = 12 °C` demoted from `[FIRM]` to `[ROT/fitted]`, and its justification corrected.** Battery University BU-806a does **not** support 12 °C as a halving interval. Its actual words: *"each 8°C (15°F) rise in temperature cuts the life of a sealed lead acid battery in half."* The BCI figure the report leans on is a different quantity entirely — *"In the 2000 study, a rise in temperature of 7°C (12°F) affected battery life by roughly one year; in 2010 the heat tolerance has been widened to 12°C (22°F)."* That is a **one-year-of-life** sensitivity, not a halving interval. Treating "12 °C" as ΔT_half is a unit-category error. It may still be a *reasonable* number for modern SLI, but it is an inference of the author's, not a cited fact.
10. **"The classic Arrhenius rule: life halves for every 10 °C" corrected to 8 °C** where cited to BU-806a. The report's own worked example (10 yr @ 25 °C → 5 yr @ 33 °C) is an **8 K** halving, so the prose and the example contradicted each other on the same line.
11. **Internal contradiction resolved:** Appendix A/§9.2 marked `DT_HALF = 12 [FIRM]`, while Appendix C says *"ΔT_half is somewhere between 10 and 15 °C"* and the §9.6 honest-statement box calls the whole model *"poorly calibrated in magnitude."* A constant cannot be FIRM and admittedly ±25 % at the same time. Now stated once, honestly, with a sensitivity table.
12. **"Near-zero-false-positive test" softened.** True only for an ideal balanced machine. Real alternators show residual 1×/2× from winding asymmetry, pole-piece asymmetry, diode V_f mismatch, and load imbalance. A per-vehicle learned baseline is required; a fixed −30 dB threshold shipped blind will produce false positives on some vehicles.
13. **Added: 12-diode / dual-3-phase alternators exist**, and on those the dominant ripple line is at **12×** f_e, not 6×. `f_e = f6/6` then reports half the true electrical frequency. This is a real manufacturer variation and it silently breaks the derivation.
14. **`AGM rests higher, 12.8–13.0 V at 100 %`** — BU-903 says only that AGM "produce a slightly higher voltage than the flooded equivalent"; it publishes no AGM table. 12.8–12.9 V is the common manufacturer figure; 13.0 V is at the extreme edge. Marked as manufacturer-dependent.
15. **BU-903 rest time** is *"at least four hours"* minimum with *"24 hours"* recommended by manufacturers — not "specified after a 24 h rest". Corrected in Appendix C.
16. **EN vs SAE** — the difference is not only "duration and cutoff": IEC 60095-1 / EN 50342-1 use a **7.5 V @ 10 s** first criterion plus a second-stage discharge, against SAE's single 7.2 V @ 30 s. EN ≈ SAE numerically (typically within a few percent), but they are not the same test. Softened.
17. **EN 50342-6 "17.5 % DoD" and the four cycle-count figures marked UNVERIFIED.** EN 50342-6 (*Lead-acid starter batteries – Part 6: Batteries for micro-cycle applications*) is a real standard and the 17.5 % micro-cycle profile is widely quoted, but the specific cycle counts (250 / 1200 / 2500 / 1500) could not be traced to the standard or to a manufacturer datasheet and are heavily product-dependent.

**Code defects**

18. **`N_REF_50`, `L_REF_YEARS`, `PEUKERT_N`, `SELF_DISCH_PCT_D`, `OVERV_ALERT` are `#define`d brace-initialiser lists and are used in §9.4 as if they were arrays** (`/ N_REF_50`, `L_ref_days` from `L_REF_YEARS`). That does not compile. Converted to `static const float […]` arrays, matching `MV_PER_PCT`, which was already correct — so the appendix was inconsistent with itself.
19. **`months_meas` can go negative** once `soh_current < 68`. Clamped, even though the §9.5 gating table is supposed to catch it first — belt and braces on a number shown to a customer.
20. **dB convention unstated** in the detector pseudocode: `P()` is power, so the thresholds must be `10·log10`. If someone implements them as `20·log10` of an amplitude ratio every threshold is off by 2×.
21. **Hann scalloping loss** (up to −1.44 dB) will corrupt a dB ratio read from a single bin. Added: sum power over ±2 bins around each peak.

**Verified correct — no change**

- TI ADS131M02-Q1: literature number **SBASAE7, August 2022** ✓; **FSR = ±1.2 V / Gain** ✓ (datasheet Table 8-1); **f_MOD = f_CLKIN/2, OSR = f_MOD/f_DATA** ⇒ f_DATA = f_CLKIN/(2·OSR) ✓; **8.192 MHz nominal in high-resolution mode** ✓; max data rate 64 kSPS ✓; 1.2 V internal reference ✓; 330 kΩ input impedance at gains 1/2/4 ✓.
- MAX40056: gain variants **50 / 20 / 10 V/V** ✓ (F / T / U respectively — suffixes added, they were missing), 300 kHz BW ✓, internal 1.5 V reference ✓, PWM-edge rejection ✓. Offset corrected from "±20 µV" to "±5 µV typ, < ±20 µV max". URL `analog.com/MAX40056T/datasheet` resolves ✓.
- BCI OCV table 12.65 / 12.45 / 12.24 / 12.06 / 11.89 ✓ exactly as published.
- SAE J537: −18 °C, 30 s, ≥ 7.2 V ✓. DIN 43539: 30 s ≥ 9.0 V (and 6.0 V endpoint within 2.5 min) ✓.
- Champlin, **1975**, linear correlation between load test and conductance ✓; **~90 Hz** injection frequency ✓ (both quoted directly from BU-902).
- BCI 2000 → 2010 heat-tolerance figures 7 °C → 12 °C ✓ (quoted verbatim; it is the *interpretation* that was wrong, not the numbers).
- SiT8924BA-22-33E-8.192000G is a real, orderable part ✓ — AEC-Q qualified, ±25 ppm, 3.3 V, −40 to +125 °C, 3.2 × 2.5 mm, LVCMOS, with OE pin.
- Self-consistency of `N_REF_50` with the §9.3 range midpoints ✓. `K_OCV_12V = 0.0013 V/°C` ≡ 0.217 mV/°C/cell ✓ consistent with Appendix C. `MV_PER_PCT[0] = 7.6` ≡ (12.65 − 11.89)/100 ✓. §9.4 arithmetic ✓ (both worked examples recomputed and correct to 3 significant figures).

---

| 3000 | 8400 | 5040 Hz |

> **[Assumption made explicit]** This row implies a **2.8:1 crank-to-alternator pulley ratio** and a **12-pole (6 pole-pair) rotor**: 8400 rpm / 60 = 140 rev/s × 6 pole pairs = 840 Hz electrical × 6 pulses = 5040 Hz. Both vary by vehicle (pulley ratios 2.2–3.2, rotors 12 or 14 poles are both common). The detector below is deliberately immune to this — it derives f_e from the measured ripple line rather than from rpm — but the **search band** and the idle-ripple estimate below do depend on it.

**Band of interest: ~500 Hz to 6 kHz. To resolve waveform *shape* (not just amplitude) you want 5–10 samples per cycle → ≥30 kSPS.** Your 32 kSPS burst mode (OSR 128) gives Nyquist = 16 kHz — sufficient. (32 kSPS is exact: f_DATA = f_CLKIN/(2·OSR) = 8.192 MHz/(2×128).)

**But the voltage channel's anti-alias corner is ~3.9 kHz (§0.4c).** Consequences:

```
Run the ripple diagnostic AT IDLE, where f_ripple ~ 1.2 kHz, well inside the passband.
Correct the measured amplitude for the known single-pole rolloff:
    A_true = A_meas * sqrt(1 + (f_ripple / 3900)^2)
At 1176 Hz the correction is x1.044 (4.4 %) — small and reliable.
At 5040 Hz it would be x1.63 (63 %)  [CORRECTED from x1.35]
and the phase distortion makes the SHAPE test unreliable regardless of how
well the amplitude is corrected. Do not attempt the diode signature at
cruise on V1 hardware.
```

Note the correction is only trustworthy if the rolloff really is single-pole. If §0.4c's network is second-order (R–C followed by the ADC's own input network, or a differential C plus two common-mode Cs), the true rolloff is steeper and the 4.4 % figure is an underestimate. **Measure the response with a swept sine into the actual board before relying on any correction factor** — which is the same instruction already attached to `AAF_V_CORNER_HZ` in Appendix A, and it applies to the *order* as much as the corner.

**The detector — specific and implementable:**

```c
// 200 ms burst at 32 kSPS (= 6400 samples), engine at idle, WiFi suspended.
// 1. Remove DC, window (Hann), FFT.
//    6400 samples -> capture 8192 (256 ms) and use a full 8192-pt FFT for
//    3.91 Hz bins, OR use 4096 of the 6400 for 7.81 Hz bins and accept that
//    you are discarding 36 % of the burst. Do not zero-pad a 4096 window to
//    8192 and then claim 3.91 Hz resolution -- that is interpolation, not
//    resolution.
// 2. Find the 6-pulse fundamental f6 = argmax over [600 Hz, 3000 Hz].
// 3. Derive the rotor electrical fundamental f_e = f6 / 6.
//    *** See the 12-pulse caveat below before trusting this. ***
// 4. Measure energy at f_e (1x) and 2*f_e (2x) relative to f6.
//
// P() is POWER. Sum power over the peak bin +/- 2 bins to defeat Hann
// scalloping loss (up to -1.44 dB on a single bin, which is a third of the
// margin between the healthy and faulted bands). Ratios are 10*log10.

ratio_1x = 10.0f * log10f(P(f_e)   / P(f6));
ratio_2x = 10.0f * log10f(P(2*f_e) / P(f6));

// Healthy:            ratio_1x < -30 dB, ratio_2x < -30 dB   [SEE CAVEAT]
// One open diode:     ratio_1x  -6 to -12 dB   <-- the diagnostic signature
// Shorted diode:      broadband elevation + large 2x
// Open stator phase:  strong 2x and even harmonics (4x, 6x)   [CORRECTED]
```

**Why the subharmonic is the signature:** a balanced, healthy 6-pulse rectifier produces ripple energy only at multiples of 6× the rotor electrical frequency — the sixth harmonic is the lowest present. Lose one diode and two ripple pulses in succession are distorted or eliminated per electrical cycle, so the ripple period becomes one full electrical cycle and energy appears at 1× and 2× — frequencies that are *absent by construction* in an ideal healthy alternator. Lose a whole stator phase and the remaining two phases behave as a single-phase full-wave bridge: two pulses per cycle, so the dominant new line is **2×** with even harmonics above it. That difference in parity is what separates the two faults, and it is worth more than any amplitude threshold.

**[CORRECTED — was stated as "near-zero-false-positive"]** In practice, "absent by construction" is an idealisation. Winding asymmetry, pole-piece manufacturing tolerance, diode forward-voltage mismatch across the bridge, and unbalanced electrical load all leak some energy into 1× and 2× on a perfectly healthy machine. Published/observed residuals land roughly in the **−25 to −40 dB** band and vary by alternator design. **Therefore:**

- Learn a per-vehicle healthy baseline over the first N qualifying runs and alarm on **deviation from that baseline** (e.g. +12 dB above the learned 1× floor), not on a fixed −30 dB line.
- Until a baseline exists, report "insufficient data", not "healthy". Same discipline as §9.5's confidence gating.
- The 6–12 dB open-diode band is a plausible order of magnitude and is consistent with "one of six pulses missing", but it is **UNVERIFIED against instrumented failed-alternator data**. Capture the raw burst on every alarm so the first field failure calibrates the threshold.

**[NEW CAVEAT — 12-pulse machines]** Some alternators (notably higher-output and dual-3-phase / hairpin-stator designs) rectify six phases through 12 main diodes, producing a dominant ripple line at **12× f_e**. On such a machine `f_e = f6/6` returns **twice** the true electrical frequency, and the code will then look for "1×" at what is really 2×. Detect and disambiguate before trusting the ratios:

- Test both hypotheses. Under the 6-pulse hypothesis, check whether a strong line exists at f6/2 — on a 12-pulse machine that line is the real 6× harmonic and will be present at healthy-machine levels; on a true 6-pulse machine it is the fault signature and should be absent.
- Or cross-check f_e against engine rpm (if available) and a plausible pole-pair count, and reject the hypothesis that implies an impossible rotor.
- Whichever you use, **persist the resolved pulse number per vehicle**. It does not change over the life of the install.

**Schedule:** once per drive, 60 s after the engine has been at stable idle, with an rpm-stability gate (from the ripple frequency itself — you don't need the CAN bus). Cost: 200–256 ms of 32 kSPS, **~32–50 kB of RAM** (capture buffer ~25.6 kB at 6400 × 4 B, plus the FFT working set; a 4096-pt CMSIS-DSP `arm_rfft_fast_f32` needs 16 kB in + 16 kB out, twiddles in flash) **[CORRECTED from ~1 kB]**, one WiFi suspension. On an ESP32-class part, budget this against the WiFi/BLE stack's heap or the burst will fail intermittently and only in the field.

**V2 hardware note:** if the ripple diagnostic should work above idle, R5/C_CM on the voltage channel must move the corner to ≥15 kHz. Both of the following do that, and by the same scaling that produced the measured 3.9 kHz:

- **R5 1 kΩ → 220 Ω** (C_CM unchanged at 22 nF): corner ×4.55 → **≈17.7 kHz** *[CORRECTED — the report said ~6.6 kHz, which is both wrong and below the stated ≥15 kHz target]*
- **C_CM 22 nF → 4.7 nF** (R5 unchanged at 1 kΩ): corner ×4.68 → **≈18.3 kHz**

Note the trade: raising the corner reduces the common-mode filtering that protects against the automotive transient environment. Do not change it without checking **ISO 7637-2** pulse survivability on the modified network. Secondary consideration in favour of the 220 Ω option: the ADS131M02-Q1's input impedance is 330 kΩ at gains 1/2/4, so a lower series R reduces the gain error from the R–Z_in divider (1 kΩ into 330 kΩ is ~0.3 %; 220 Ω is ~0.07 %) — at the cost of loading the resistor divider harder. Whichever is chosen, **re-measure the corner on the built board** rather than computing it; `AAF_V_CORNER_HZ` exists for exactly that reason.

---

## 9. Aging: calendar, cycle, and "months remaining"

### 9.1 What actually kills a starter battery

Ranked by field prevalence:

1. **Positive grid corrosion** — the dominant true end-of-life mechanism. Strongly Arrhenius (temperature-driven), largely irreversible, and it shows up as steadily rising `R_int`.
2. **Sulfation** from chronic undercharge (§8.1) — the dominant *premature* failure. Partly reversible if caught.
3. **Active material shedding** from cycling — matters for start-stop duty (EFB/AGM), rarely for conventional SLI.
4. **Water loss / dry-out** — flooded batteries in hot climates; VRLA if overcharged.

Your device sees (1) and (3) as `R_int` trend, (2) as the §8.1 signature, and can *predict* all of them from temperature and SoC history.

### 9.2 Calendar aging — the temperature law, honestly

The Arrhenius rule as Battery University actually states it: **"each 8 °C (15 °F) rise in temperature cuts the life of a sealed lead acid battery in half."** *[CORRECTED — the report said 10 °C and then gave an 8 °C example on the next line.]* Its worked examples: a VRLA rated 10 years at 25 °C lives 5 years at 33 °C, and ~2.5 years at ~42 °C. *(The report's "30 months at 41 °C" is the same point within rounding; BU's published step is 42 °C.)* The further claim that "a 20-year battery is a 10-year battery at 35 °C and a 5-year battery at 45 °C" implies a **10 K** halving and could not be located on BU-806a — **UNVERIFIED**, and note it disagrees with BU's own 8 K figure.

**Modern SLI starter batteries are more heat-tolerant than a stationary VRLA.** The BCI Failure Mode Study, quoted exactly: *"In the 2000 study, a rise in temperature of 7 °C (12 °F) affected battery life by roughly one year; in 2010 the heat tolerance has been widened to 12 °C (22 °F)."*

⚠️ **Read that carefully — it is not a halving interval.** It says how much extra heat costs *one year* of life. The report converted it directly into `ΔT_half = 12 °C`, which is a unit-category error: a "years lost per °C" sensitivity and a "°C per doubling" interval are different quantities and only coincide by accident. The *direction* of the BCI finding (modern SLI tolerates more heat than the older population) genuinely supports using a **larger** ΔT_half than the 8 K VRLA figure. The specific value 12 does not follow from it.

**Use ΔT_half = 12 °C as the shipped default `[ROT — author's fitted choice, not a cited constant]`** *[DEMOTED from `[FIRM]`]*, **and expose it** — it is the single parameter that most changes the "months remaining" output, and you will want to tune it against your own fleet telemetry once you have any. Honest bound: **8–15 °C**. The sensitivity is large enough that you should know it before shipping:

| ΔT_half | Flooded life at 34 °C mean T_batt | at 38 °C |
|---|---:|---:|
| 8 °C | 2.5 yr | 1.9 yr |
| 12 °C (default) | 3.3 yr | 2.6 yr |
| 15 °C | 3.7 yr | 3.1 yr |

That is a ~50 % spread on the headline number from one contested constant. Do not present the output as a point estimate (§9.5 already says this — this is why).

**Baseline life at 25 °C mean battery temperature `[ROT — vendor-dependent, ±30 % between manufacturers per Appendix C]`:** *[demoted from `[FIRM]`; the report's own Appendix C says L_ref varies by 30 %, which is not compatible with a FIRM label]*

| Chemistry | L_ref (25 °C) |
|---|---:|
| Flooded SLI | 5.5 years |
| EFB | 6.0 years |
| AGM | 7.0 years |
| Gel | 6.5 years |

**Expected outcomes by climate** (mean *battery* temperature, which runs above ambient — §0.5):

| Climate | Mean T_batt | Flooded | AGM |
|---|---:|---:|---:|
| Northern / temperate (Minneapolis, Seattle) | ~20 °C | 6.5–8 yr | 8–10 yr |
| Moderate (mid-Atlantic, UK) | ~25 °C | 5–6 yr | 6.5–8 yr |
| Warm (Texas, Southern Europe) | ~32 °C | 3.5–4.5 yr | 4.5–6 yr |
| Hot (Phoenix, Gulf states) | ~38 °C | **2.5–3.5 yr** | 3–4.5 yr |

These match the widely-reported field pattern (~3 years in the US Southwest, ~5–6 in the North) — which is the check that the model is calibrated in roughly the right place. **Caveat: that field pattern is aggregated warranty/replacement data, not a controlled study, and "replacement" includes batteries killed by parasitic drain and undercharge rather than heat.** It is a sanity check on the order of magnitude, not a validation.

**This table is itself a product feature.** At commissioning you know the install date and the vehicle's location; from day one you can say "batteries in your climate typically last 3 years" before you have measured anything. Then the measurements refine it.

### 9.3 Cycle aging

SLI duty is shallow: a single crank on a 60 Ah battery is roughly a **0.05–0.5 % DoD** cycle *[CORRECTED from 0.2–0.5 %]* — 0.03–0.17 % for a warm crank (150–250 A for 0.5–1.5 s), rising toward 0.5 % for a long cold crank (~400 A for ~3 s). Conventional flooded SLI survives thousands of those. Cycle aging only becomes material for **start-stop vehicles** (dozens of engine restarts per journey) and for cars with heavy key-off loads. **Note for the accumulator in §9.4:** the cycle term should be driven by the measured discharge excursion (crank *plus* key-off accessory drain *plus* any recharge deficit), not by a per-crank constant.

Cycle life at reference depth **`[ROT — ranges, vendor-dependent]`**:

| Chemistry | Cycles @ 50 % DoD | Cycles @ 17.5 % DoD (EN 50342-6 micro-cycle test) |
|---|---:|---:|
| Flooded SLI | 30–60 | ~250 **[UNVERIFIED]** |
| EFB | 100–200 | ~1200 (designed for this) **[UNVERIFIED]** |
| AGM | 200–350 | ~2500 **[UNVERIFIED]** |
| Gel | 250–400 | ~1500 **[UNVERIFIED]** |

**EN 50342-6** is real — *Lead-acid starter batteries – Part 6: Batteries for micro-cycle applications* (with an A1 amendment), covering start-stop duty. The **17.5 % DoD** micro-cycle profile is widely quoted for it and is plausible, but neither the DoD figure nor any of the four cycle counts could be traced to the standard text or to a manufacturer datasheet in this pass. The **relative ordering** (AGM ≫ EFB ≫ flooded at micro-cycle depth; gel best at 50 % but beaten by AGM at micro-cycle) is the part worth relying on. If a number in this column ends up in a customer-facing claim, buy the standard first.

### 9.4 The damage-accumulation model

Three independent damage terms, summed. Accumulate daily; persist to NVS.

```c
// --- constants as ARRAYS, not brace-list macros ---------------------------
// [CORRECTED] Appendix A #define'd these as brace-initialiser lists, which
// cannot be indexed or divided. MV_PER_PCT was already a proper array; these
// were not, and the code below indexes them.
static const float L_REF_YEARS[4] = { 5.5f, 6.0f,  7.0f,  6.5f };
static const float N_REF_50[4]    = { 45.0f, 150.0f, 275.0f, 325.0f };

// --- (a) Calendar / temperature -------------------------------------------
// T_day = the mean BATTERY temperature over the day (§0.5 thermal model).
// Use the mean of the *Arrhenius-weighted* samples, not the mean temperature,
// if you have the samples: 2^((T-25)/dT) is convex, so a day that swings
// 20-48 C ages faster than a flat day at the same mean. Averaging T first
// under-counts hot-climate damage -- which is the exact regime this model
// exists to predict.
const float L_ref_days = 365.25f * L_REF_YEARS[chem];
D_cal += (1.0f / L_ref_days) * powf(2.0f, (T_day - 25.0f) / DT_HALF);
// DT_HALF = 12.0 C   [ROT -- fitted; honest range 8-15. See 9.2.]

// --- (b) Cycle ------------------------------------------------------------
// Accumulate per discharge excursion, not per crank.
D_cyc += powf(DoD_i / 50.0f, Z_WOHLER) / N_REF_50[chem];
// Z_WOHLER = 1.7   [ROT]   // 1.5-2.0 in the literature

// --- (c) Low-SoC dwell (sulfation) ----------------------------------------
D_soc += K_SULF * fmaxf(0.0f, (80.0f - soc_avg_day)) / 80.0f;
// K_SULF = 1.0/1000.0 per day   [ROT]
//   i.e. living continuously at 0 % SoC destroys the battery in ~1000 days,
//   which is about right for a chronically flat battery.
//   Note this term is temperature-independent as written; sulfation is not.
//   Left as-is deliberately -- adding a second Arrhenius factor here would
//   double-count with (a) unless the two are fitted together.

D_total = D_cal + D_cyc + D_soc;
health_from_age = 100.0f * (1.0f - fminf(D_total, 1.0f));    // %
```

Worked check (flooded, Phoenix, normally charged, light cycling):

- **At 34 °C mean battery temperature:** `D_cal/day = (1/2008) × 2^((34−25)/12) = 0.000498 × 1.682 = 0.000838` → reaches 1.0 in **1193 days ≈ 3.3 years.**
- **At 38 °C**, which is what the §9.2 table actually assigns to Phoenix: `0.000498 × 2^(13/12) = 0.000498 × 2.113 = 0.001052` → **951 days ≈ 2.6 years.** *[The report's worked example silently used 34 °C while its own climate table says 38 °C — both are shown now because the answer differs by 8 months.]*

Both fall inside the §9.2 Phoenix band of 2.5–3.5 yr. Good.

Same battery in Seattle at 20 °C: `(1/2008) × 2^(−5/12) = 0.000498 × 0.749 = 0.000373` → **2681 days ≈ 7.3 years.** Also consistent with the 6.5–8 yr band. `1/2008` is `1/(5.5 × 365.25)` — arithmetic verified.

### 9.5 Months remaining — fuse the model with the measurement, and prefer the measurement

Two predictors, take the earlier, present a range:

```c
// --- Predictor 1: age model extrapolation ---------------------------------
float dD_dt = mean_daily_damage_over_last_90_days();
float months_age = (dD_dt > 1e-9f)
                 ? fmaxf(0.0f, (1.0f - D_total) / dD_dt / 30.44f)
                 : INFINITY;

// --- Predictor 2: measured SoH_R trend ------------------------------------
// Robust (Theil-Sen or Huber) linear fit of SoH_R vs time over the last
// 12 months of QUALIFYING cranks (§5.4). Extrapolate to the 68 % threshold.
float slope = theil_sen_slope(soh_history);        // %/month, expect negative
float months_meas = (slope < -0.05f)
                  ? fmaxf(0.0f, (soh_current - 68.0f) / (-slope))
                  : INFINITY;                       // not declining measurably
//   [CORRECTED] both branches clamped at 0 -- soh_current < 68 previously
//   produced a negative "months remaining", and dD_dt == 0 (a device that
//   has been powered off, or a cold garage) previously produced a divide.

float months_remaining = fminf(months_age, months_meas);
```

**Confidence gating — do not display this number early:**

| Data available | Display |
|---|---|
| < 90 days history **or** < 10 qualifying cranks | **Climate/chemistry prior only:** "batteries like yours typically last N years in your area" |
| 90 days – 6 months | Age model, shown as a **wide band** (±40 %) |
| ≥ 6 months **and** ≥ 25 qualifying cranks **and** \|slope\| > 0.05 %/mo | **Measured trend**, band ±25 % |
| SoH already < 68 % | Stop predicting; say "replace now" |

The ±40 % / ±25 % bands are **`[ROT]`** — they are presentation choices, not fitted confidence intervals. Given the §9.2 sensitivity table (a ±50 % spread from ΔT_half alone), **±40 % on the age-model branch is if anything optimistic.** Once you have fleet data, replace both with an actual predictive interval.

Present as a **range and a season**, never a point estimate: *"Likely needs replacing between March and July next year"* is honest, actionable, and survives being wrong by a month. *"4.7 months remaining"* is none of those things.

### 9.6 Why install date + temperature history is a genuinely predictive input

Two things make this real rather than decorative:

1. **Heat damage is cumulative and irreversible, and it happens long before it is measurable.** A battery that spent one Phoenix summer has lost life that no present-tense measurement can see — `R_int` will still look fine. The temperature integral is the *only* observable that carries that information, and your device is one of the very few things that has it.
2. **`R_int` degradation is not linear — it is slow, then sudden.** A battery can sit at 85 % SoH for two years and drop to 60 % in four months. A pure trend extrapolation will therefore be optimistic right up until it isn't. The age model is what keeps the prediction honest during the flat part of the curve, and the measured trend is what takes over once the knee arrives. **Neither alone is sufficient; `min()` of the two is.**

> **[The "slow then sudden" curve shape is well-attested qualitatively — it follows from grid corrosion increasing resistance super-linearly once the positive grid loses cross-section — but the specific "85 % for two years then 60 % in four months" trajectory is illustrative, not a measured example. Marked UNVERIFIED.]**

**Honest statement for the docs:**

> The calendar/temperature model is **well-founded in direction and poorly calibrated in magnitude.** ΔT_half is somewhere between 8 and 15 °C — published lead-acid figures span an 8 K halving for stationary VRLA up to the wider heat tolerance the BCI failure-mode studies observed in modern automotive product, and the 12 °C used here is a fitted midpoint rather than a citation. L_ref varies by ~30 % between manufacturers, and the mapping from PCB temperature to electrolyte temperature (§0.5) adds its own error. Treat the age model as a **prior that the measurements override**, not as a prediction in its own right. Its real job is to be right on day one, when you have no measurements at all, and to catch the pre-knee period when the measurements look reassuring and aren't.

---

## Appendix A — Consolidated constants block

**[CORRECTED throughout: every per-chemistry constant is now a `static const float […]` array rather than a `#define`d brace list. As written, `#define N_REF_50 { … }` cannot be indexed or divided, and §9.4 did both. `MV_PER_PCT` was already correct, which is what made the inconsistency easy to miss.]**

```c
// ===== Chemistry ==========================================================
typedef enum { CHEM_FLOODED, CHEM_EFB, CHEM_AGM, CHEM_GEL } chem_t;

// OCV tables: §1.1 - §1.4. mV per 1 % SoC:
static const float MV_PER_PCT[4] = { 7.6f, 7.6f, 10.5f, 10.8f };
// [flooded 7.6 == (12.65 - 11.89) / 100, verified against the BCI table]

// ===== Temperature ========================================================
#define K_OCV_12V        0.0013f   // V/degC, POSITIVE. == +0.217 mV/degC/cell.
                                   // NOT the -3..-5 mV/degC/cell CHARGE coeff.
                                   // Magnitude varies with acid specific
                                   // gravity; ~+0.2 mV/K/cell at SG ~1.28.
#define BETA_R           1500.0f   // K, resistance Arrhenius (also drives CCA derate)
#define GAMMA_REQ        1300.0f   // K, engine cranking demand vs temperature
#define TAU_TH_HOURS     3.0f      // PCB -> electrolyte thermal lag
#define C_TH_PER_AH      250.0f    // J/K per rated Ah

// ===== Rest detection / OCV confidence (§3) ===============================
#define SIG_FLOOR        0.005f
#define SURF_A           0.120f    // 0.040 if the §3.5 bias correction is applied
#define SURF_TAU1_H      0.6f
#define SURF_B           0.060f    // 0.030 for AGM/gel
#define SURF_TAU2_H      5.0f      // 3.0 for AGM/gel
#define SURF_K           0.20f
#define SURF_Q_SCALE_AH  3.0f
#define REST_DVDT_MAX    0.002f    // V/min
#define REST_DTDT_MAX    0.5f      // degC/h
#define REST_MIN_S       1800      // 30 min. NOTE: BU-903 wants >=4 h for a
                                   // spec-grade OCV and manufacturers want 24 h.
                                   // 30 min is only defensible BECAUSE §3.4
                                   // models the residual surface charge and
                                   // §3 attaches a confidence to it.

// ===== Coulomb counting (§4) ==============================================
static const float PEUKERT_N[4]        = { 1.25f, 1.20f, 1.10f, 1.18f };
static const float SELF_DISCH_PCT_D[4] = { 0.17f, 0.15f, 0.07f, 0.07f }; // %/day @25C
#define K_PULSE          1.20f     // crank pulses < 10 s
#define PEUKERT_CLAMP_HI 3.0f
#define Q_GAIN_FRAC      0.02f
#define LAMBDA_OFF       0.20f
#define I_OFF_MAX        0.5f      // A; beyond this it is a hardware fault

// ===== Cranking (§5) ======================================================
#define CRANK_I_TH       80.0f     // A
#define CRANK_DVDT_TH   (-0.150f)  // V per 2 ms  -- parenthesised; and 2 ms
                                   // presumes the 4 kSPS crank capture (8
                                   // samples). State the sample interval this
                                   // is evaluated over, or it silently changes
                                   // meaning if the capture rate is retuned.
#define PRETRIGGER_MS    500
#define PLATEAU_OFFSET_MS 300
#define PLATEAU_WIN_MS   100
#define K_CCA_1S         3400.0f   // mOhm*A -- CALIBRATE. +/-30 % as shipped.
                                   // (600 CCA -> 5.67 mOhm expected at 1 s.)
#define SOH_REF_CRANKS   8         // median of the first N qualifying cranks
#define QUAL_SOC_MIN     75.0f
#define QUAL_T_MIN       -5.0f
#define QUAL_T_MAX       45.0f
#define QUAL_FIT_MAX     0.05f     // sigma_R / R

// ===== SoH bands (§7.3), with hysteresis ==================================
#define SOH_GOOD_IN      78.0f
#define SOH_GOOD_OUT     75.0f
#define SOH_REPL_IN      68.0f     // must match the §9.5 extrapolation target
#define SOH_REPL_OUT     71.0f
#define SOH_URGENT       60.0f

// ===== Faults (§8) ========================================================
static const float OVERV_ALERT[4] = { 15.0f, 15.0f, 14.8f, 14.4f }; // by chem_t
#define DRAIN_WARN_MA    80.0f
#define DRAIN_FAULT_MA   150.0f
#define DRAIN_SETTLE_S   3600
#define RIPPLE_WARN_MVRMS 50.0f
#define RIPPLE_FAULT_MVPP 500.0f
#define AAF_V_CORNER_HZ  3900.0f   // measure this; do not trust the schematic
                                   // value -- and measure the ORDER too, the
                                   // §8 correction assumes a single pole.

// ===== Aging (§9) =========================================================
#define DT_HALF          12.0f     // degC  [ROT, honest range 8-15; see §9.2]
#define Z_WOHLER         1.7f      // [ROT, 1.5-2.0 in the literature]
#define K_SULF           0.001f    // [ROT]
// L_REF_YEARS[] and N_REF_50[] are declared in §9.4 above.
```

---

## Appendix B — What to persist, and telemetry shape

**NVS on the device (survives reset; this is your accuracy):**
`I_off_hat`, `sigma_I_off`, `k_gain_v`, `C_usable`, `R_ref`, `soh_history[]` (one median per month, 24 months), `D_cal/D_cyc/D_soc`, `I_quiescent`, `I_req_25`, `chem`, `cca_rating`, `cca_standard`, `install_date`, `f_clkin_hz`, `T_source`, **`ripple_pulse_number`** (6 or 12, resolved once per vehicle — see the 12-pulse caveat in §8), **`ripple_1x_baseline_db`** (the learned healthy 1× floor).

**Per crank event (upload; ~200 bytes each, a few per day):**
`t`, `T_batt`, `SoC_at_crank`, `V_pre`, `V_min`, `I_peak`, `I_plateau`, `R_1s`, `sigma_R`, `duration_ms`, `rpm_crank`, `qualifying` (bool + gate reason).

**Per rest anchor (upload; a few per week):**
`t_rest_start`, `t_rest_hours`, `OCV_raw`, `T_batt`, `Q_pre_2h`, `OCV_25_corrected`, `sigma_OCV`, `soc_ocv`, `soc_cc_before`, `innovation`, `accepted` (bool).

**Daily rollup (upload):**
`T_batt` min/mean/max, `SoC` min/mean/max, Ah in / Ah out, `I_quiescent` median + settling time, charge-voltage mean/max, crank count, `D_cal/D_cyc/D_soc` increments. **Add the Arrhenius-weighted daily mean** (`mean of 2^((T−25)/ΔT_half)`), not just mean temperature — see the note in §9.4; it is the quantity the model actually needs and it cannot be reconstructed from min/mean/max after the fact.

**Keep the raw crank waveform for the 5 most recent events.** Size, corrected: 500 ms pre + 3 s post at 4 kSPS × 2 ch = 28 000 samples ≈ **112 kB uncompressed at 4 bytes/sample** (84 kB packed 24-bit, 56 kB at 16-bit); realistically **30–50 kB each after delta coding + LZ**, so ~150–250 kB for five. *[The report labelled 112 kB as the **compressed** figure — it is the raw 32-bit figure.]* At that size this does **not** belong in NVS, which is a key-value store for settings and will fragment badly; give it a LittleFS/FAT partition or external SPI flash. Upload on demand only. It is what you will need the first time a SoH number is disputed — and, per §8, the first time a ripple alarm fires — and once you have discarded it you cannot get it back.

---

## Appendix C — Confidence summary: what to defend vs. what to calibrate

**Well-established — defend these:**
- BCI OCV/SG table for flooded (**12.65 / 12.45 / 12.24 / 12.06 / 11.89** at 100/75/50/25/0 %). Rest requirement: **at least 4 hours minimum, 24 hours as recommended by manufacturers** *[corrected — the report said "specified after a 24 h rest"; BU-903 gives both figures]*.
- AGM rests higher than the flooded equivalent. **The commonly quoted 100 % figure is 12.8–12.9 V; 13.0 V is at the top of the manufacturer spread.** *[softened — BU-903 states the direction but publishes no AGM table.]*
- The OCV temperature coefficient is small and **positive** (~+0.2 mV/°C/cell at typical acid SG) and is **not** the −3 to −5 mV/°C/cell charging coefficient. *(Magnitude falls toward zero at low specific gravity — the sign is the defensible part.)*
- Lead-acid coulombic efficiency ≈ 90 % overall, degrading sharply above ~70 % SoC.
- Peukert 1.05–1.15 AGM, 1.2–1.3 flooded SLI. (Gel and EFB are less consistently published; the 1.18/1.20 defaults sit inside the commonly quoted 1.10–1.25 lead-acid band.)
- **SAE J537: −18 °C, 30 s, ≥ 7.2 V. DIN 43539: 30 s ≥ 9.0 V** (plus a 6.0 V endpoint reached no sooner than 2.5 min) — the higher endpoint is why DIN numbers are much smaller. **DIN × ~1.5–1.7 ≈ SAE `[ROT]`.** **EN/IEC ≈ SAE numerically, but not the same test:** IEC 60095-1 / EN 50342-1 use a 7.5 V @ 10 s criterion plus a second-stage discharge, not merely a different duration and cutoff. *[corrected — the report characterised the standards as "differ only in duration and cutoff".]*
- 9.6 V minimum cranking voltage at ~21 °C (70 °F), with the standard temperature table down to 8.5 V at −18 °C (0 °F).
- Replacement threshold **65–70 % of rated CCA** (manufacturer warranty language tends to 65 %, shop practice to 70 %) — a soft, source-dependent split, not a standard.
- Parasitic drain 20–50 mA normal, > 80 mA investigate, and that modules take 20–60 min to sleep.
- Alternator ripple > 50 mV_rms is suspect; > 500 mV p-p is disruptive. A **healthy** balanced 6-pulse bridge's lowest ripple harmonic is the 6th; an open diode injects a **1×** component; a lost phase injects a **2×** component.
- **Champlin, 1975** — first reported linear correlation between load test and conductance; conductance testers inject **~90 Hz**, where capacitive and inductive reactance roughly cancel for a 70–90 Ah lead-acid battery.
- **ADS131M02-Q1 (SBASAE7, August 2022):** FSR = **±1.2 V / gain** (Table 8-1), f_MOD = f_CLKIN/2 and OSR = f_MOD/f_DATA so **f_DATA = f_CLKIN/(2·OSR)**, **8.192 MHz nominal CLKIN in high-resolution mode** (4.096 LP, 2.048 VLP), max **64 kSPS**, 1.2 V internal reference, 330 kΩ input impedance at gains 1/2/4 and ≥1 MΩ above.
- **MAX40056 (ADI/Maxim):** gain by suffix — **MAX40056F = 50 V/V, MAX40056T = 20 V/V, MAX40056U = 10 V/V** *[suffixes added; the report listed bare "50/20/10"]*; input offset **±5 µV typ, < ±20 µV** via chopper stabilisation *[corrected — ±20 µV is the max, not the typical]*; 300 kHz bandwidth; internal 1.5 V reference for bidirectional offset; −0.1 V to +65 V common mode with −5 V kickback tolerance; PWM edge rejection ~60 dB with 500 ns recovery.
- **SiT8924BA-22-33E-8.192000G** is a real orderable part: AEC-qualified MEMS oscillator, 8.192 MHz, ±25 ppm, 3.3 V, −40 to +125 °C, 3.2 × 2.5 mm, LVCMOS with OE.

**Calibrate before you trust — these are mine, fitted, or contested:**
- `K_CCA` (±30 % as shipped — which is why §5.6 self-references instead).
- `BETA_R = 1500 K` and `GAMMA_REQ = 1300 K` (fitted; β cross-checks against the BCI chart to 10 %, γ does not cross-check against anything and should be learned per vehicle).
- The whole §3.4 surface-charge σ model (fitted to reproduce the published 30 min / 4 h / 24 h spread — the *shape* is right, the constants are mine).
- `f_SoC` resistance-vs-SoC correction.
- EFB's +0.03 V offset (weakest number in §1).
- **Every constant in §9.4 — and `DT_HALF` most of all.** It is a fitted midpoint of an 8–15 K range, *not* the BCI 12 °C figure, which measures a different quantity. *[This line previously implied 12 was a cited constant while calling the range 10–15; both are now stated one way.]*
- **The §9.3 micro-cycle column** (17.5 % DoD cycle counts) — UNVERIFIED against EN 50342-6.
- **The alternator 1×/2× thresholds in §8** — the −30 dB healthy line and the −6 to −12 dB fault band are physically reasoned, not measured on failed hardware. Learn a per-vehicle baseline; ship "insufficient data" until you have one.
- `I_req_25` — but this one the device *measures*, which is the point.

**Additional implementation cautions added by this pass:**
- **ESP32 clock generation for CLKIN:** 8.192 MHz from the 80 MHz APB is an *exact* fractional divide (80/8.192 = 9.765625 = 2500/256), so the problem is not a non-integer ratio per se — it is that LEDC's fractional divider **dithers**, producing cycle-to-cycle jitter, and duty resolution collapses to ~1 bit at that frequency. Clock jitter on a ΔΣ ADC degrades SNR directly. The dedicated MEMS oscillator (SiT8924BA above, which is what the TI EVM uses) is the correct answer for a shipping product; if you must synthesise it, characterise the jitter rather than assuming a clean divide.
- **`REST_MIN_S = 1800`** is 30 min against a 4 h published minimum. That is defensible only because §3.4 models the residual and §3 attaches a confidence — but it should be called out in the docs as a deliberate departure from the standard method, not left to be discovered.

---

**Sources (verified in this pass unless marked):**
- [Battery University BU-903: How to Measure State-of-charge](https://batteryuniversity.com/article/bu-903-how-to-measure-state-of-charge) — BCI OCV/SG table (12.65/12.45/12.24/12.06/11.89), 4 h minimum / 24 h recommended rest, AGM rests slightly higher, quasi-CCV condition in modern vehicles. **Verified.**
- [Battery University BU-806a: How Heat and Loading Affect Battery Life](https://batteryuniversity.com/article/bu-806a-how-heat-and-loading-affect-battery-life) — **8 °C** (not 10 °C) halving for sealed lead acid; VRLA 10 yr @ 25 °C → 5 yr @ 33 °C; BCI 2000 vs 2010 failure-mode studies (7 °C → 12 °C heat tolerance, *for one year of life*, not for a halving). **Verified verbatim.**
- [Battery University BU-902: How to Measure Internal Resistance](https://batteryuniversity.com/article/bu-902-how-to-measure-internal-resistance) — Champlin **1975** conductance/load-test correlation; **~90 Hz** injection frequency. **Verified verbatim.**
- [Battery University BU-902a: How to Measure CCA](https://www.batteryuniversity.com/article/bu-902a-how-to-measure-cca/) — SAE/IEC/DIN comparison.
- [Battery University BU-403: Charging Lead Acid](https://batteryuniversity.com/article/bu-403-charging-lead-acid) — −3 mV/°C/cell **charging** coefficient (the one K_OCV_12V is not).
- [Battery University BU-808c: Coulombic and Energy Efficiency](https://batteryuniversity.com/article/bu-808c-coulombic-and-energy-efficiency-with-the-battery) — lead-acid CE ~90 %, acceptance loss above 70 % SoC.
- [TI ADS131M02-Q1 datasheet, **SBASAE7, August 2022**](https://www.ti.com/lit/ds/symlink/ads131m02-q1.pdf) — FSR ±1.2 V/gain (Table 8-1), f_MOD = f_CLKIN/2, OSR = f_MOD/f_DATA (Table 8-2), 8.192 MHz HR / 4.096 LP / 2.048 VLP, 64 kSPS max, 1.2 V reference, 330 kΩ / ≥1 MΩ input impedance, 20-TSSOP, AEC-Q100 grade 1. **Verified against the PDF.**
- [Analog Devices MAX40056T datasheet](https://www.analog.com/MAX40056T/datasheet) and the [MAX40056F](https://www.analog.com/en/products/max40056f.html) / [MAX40056U](https://www.analog.com/en/products/max40056u.html) product pages — gain 50/20/10 V/V by F/T/U suffix, ±5 µV typ (<±20 µV) offset, 0.05 % gain error, 300 kHz BW, internal 1.5 V reference, −0.1 to +65 V CMR, PWM rejection. **Verified.**
- [SiTime SIT8924BA-22-33E-8.192000](https://www.sitime.com/parts/sit8924ba-22-33e-8192000) — the 8.192 MHz automotive MEMS oscillator. **Verified as a real, orderable part.**
- [TI E2E: ADS131M02 external clock source](https://e2e.ti.com/support/data-converters-group/data-converters/f/data-converters-forum/1045947/ads131m02-about-external-clock-source) — the 8.192 MHz oscillator on the EVM.
- [NF EN 50342-6/A1 — Lead-acid starter batteries, Part 6: Batteries for micro-cycle applications (AFNOR)](https://www.boutique.afnor.org/en-gb/standard/nf-en-503426-a1/leadacid-starter-batteries-part-6-batteries-for-microcycle-applications/fa192294/83295) — standard confirmed to exist and to cover start-stop micro-cycle duty. **The 17.5 % DoD profile and the cycle counts in §9.3 are NOT verified against the standard text.**
- [Victron: Battery capacity and Peukert exponent](https://www.victronenergy.com/media/pg/SmartShunt/en/battery-capacity-and-peukert-exponent.html) and [SmartGauge: Peukert's Equation](http://www.smartgauge.co.uk/peukert2.html) — exponent ranges by chemistry.
- [Midtronics: Key Indicators of a Healthy Battery Test](https://www.midtronics.com/blog/key-indicators-of-a-healthy-battery-test/) — 70 % of rated CCA pass threshold.
- [Engineer Fix: At What Percentage of CCA Should Vehicle Batteries Be Replaced?](https://engineerfix.com/at-what-percentage-of-cca-should-vehicle-batteries-be-replaced/) — 65 % manufacturer warranty threshold, 40 % end-of-life. *(Trade blog, not a standard — treat the 65/70 split as practice, not spec.)*
- [InfinitaLab: Lead-Acid Battery Testing Guide (IEC 60095)](https://infinitalab.com/blog/lead-acid-battery-testing-guide/) and [testinglab.com: SAE J537](https://www.testinglab.com/sae-j537-automotive-lead-acid-battery-testing-for-cranking-performance) — SAE J537 −18 °C / 30 s / 7.2 V; DIN 43539 30 s / 9.0 V with a 6.0 V endpoint within 2.5 min. **Verified.**
- [CTEK DIN↔CCA conversion table](https://www.scribd.com/document/349391165/CTEK-Conversion-Table-From-DIN-to-CCA) — SAE ≈ (DIN × 1.5) + 40. *(Vendor conversion table, a rule of thumb.)*
- [Fluke: How to Test Alternator Ripple Voltage](https://www.fluke.com/en-us/learn/blog/digital-multimeters/how-to-test-alternator-ripple-voltage-with-a-multimeter) and [PicoScope: Alternator AC ripple guided test](https://www.picoauto.com/library/automotive-guided-tests/charging-starting/charging/AGT-002-alternator-ripple-without-ecm-control/) — 50 mV limit, 500 mV p-p disruption threshold, diode-failure waveform asymmetry.
- [MOTOR: Alternator Ripple Effect](https://www.motor.com/magazine-summary/alternator-ripple-effect/) and US Patents [4133017](https://image-ppubs.uspto.gov/dirsearch-public/print/downloadPdf/4133017) / [8513951](https://image-ppubs.uspto.gov/dirsearch-public/print/downloadPdf/8513951) (rectifier fault detection by harmonic content) — **the basis for the corrected 1× (open diode) vs 2× (open phase) parity distinction.** Confirms: lowest harmonic is the 6th in a balanced unfaulted system; a removed diode eliminates two successive ripple pulses per line cycle and generates a first-harmonic component; twice-per-cycle pulsing generates a second harmonic.
- [Innova: How to test for a Parasitic Draw](https://www.innova.com/blogs/fix-advices/how-to-test-for-a-parasitic-draw) and [Warwick Test Supplies: Vehicle Parasitic Current Drain Diagnostics](https://warwickts.com/4349/Vehicle-Battery-Parasitic-Drain-Testing) — 20–50 mA normal, sleep settling 20+ min, <80 mA target.
- [Global Batteries: How to Perform a Cranking Voltage Test](https://www.global-batteries.com/how-to-perform-a-cranking-voltage-test-a-comprehensive-guide/) — 9.6 V at 70 °F, temperature relationship.
- [ESP32 Forum: generating a clock for an external component](https://esp32.com/viewtopic.php?t=13882) and [EDAboard: 11 MHz square wave on ESP32](https://www.edaboard.com/threads/issues-with-generating-11-mhz-square-wave-on-esp32-esp32-wrover-board.401727/) — LEDC behaviour at high output frequencies. *(Forum sources; the corrected characterisation is fractional-divider dithering plus collapsed duty resolution, not a non-integer divide — 80/8.192 is exactly 2500/256.)*