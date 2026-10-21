# BatteryBuddy field data review, 2026-10-20

> **Status and corrections, added by the lead session after the completeness
> critic (2026-10-20):**
> - The freeze is still going: a sync at 10-20 18:14-18:25Z shows 19.63 C
>   through 10-20 18:19Z (55 h, 10,955 rows, 1,090 with the engine running).
>   On that fresher data the headline was 66.95 % "watch" with 9 of its 10
>   cranks frozen-temperature ones (#85-95).
> - **#22 (null r_int/cca_est for 733a #79-84 and 7402 #5-8) is DROPPED.**
>   It overwrites raw evidence, and Chris's standing rule is that no data is
>   ever deleted. The display fix (#6) removes those points with no write.
> - Resistance *precision* (about 1 % repeatability) is not *accuracy*: the
>   100 microohm shunt value is assumed, not measured (firmware
>   HARDWARE_FINDINGS 2), so every R and SoH figure also carries that
>   systematic term.
> - "Voltage never calibrated" means never checked against a meter; the PGA
>   loading and the 0.1 % divider are compiled in (VoltScale.h), so the
>   +/-4-8 SoC-point figure is an upper estimate, not a measured error.
> - Recommendation #26(b) (restart the CDR clock after the shutdown steps) is
>   a loosening: simulated, it publishes 3 rests that read 118-175 mV high.
> - The 10-18 02:52Z "+1200 A" records and reboot cluster were a temporary
>   ground test (board ground moved from S- to battery negative, then back);
>   see 4.2.
> - Built the same day: the app half of #3, #4, #5 and #6, plus the EMA's
>   12-hour "settled" (#13 in part) - see OPEN_WORK E3.


**Subject:** board `441d644f733a` in Lukesmobile (2015 Camry). Battery `36b6a175`: flooded, 640 CCA, 50 Ah, installed 2023-06-01 (3.4 years old). Firmware 0.31.2.
**Data:** 2026-09-29 to 2026-10-19. 90 crank records, 83,075 samples, 611 estimator reads, 11 board OCV readings, 85 calibration reads.
**Comparison board:** `441d644f7402` (Millennium Falcon), 09-25 to 10-02 only. The simulator and 96AE are excluded.

**How this was made.** There were five domain analyses: coulomb counting, OCV, cranks, temperature and health. A separate verifier re-ran each one from a fresh read-only pull of the same data (`bb-read`), and where it mattered, on the app's own code transpiled from `origin/main`. This report uses only findings the verifiers confirmed or corrected, with the corrections applied. Refuted claims are left out. A tag such as **[coulomb-2]** points to the finding behind a number. The scripts sit under `analysis/<dimension>/` and `analysis/<dimension>-verify*/` next to this file.

**Checked again while writing this (2026-10-20):**
- `origin/main` is at `fb3caca`. PR #52 (the "state of charge and state of health over time" charts) merged at 13:03 CDT today. `JS_BUILD` is 56, the same as `.last-published-build` (published 10-09), so today's PRs #50-#52 are on main but **not yet on any phone**.
- The newest sample from 733a is 2026-10-19 21:11:47Z and reads 19.63 °C. Nothing has synced since, so I can't tell whether the temperature sensor is still stuck.

Times are UTC (Z) unless marked CDT.

---

## 1. Bottom line

- **The crank resistance measurement holds up.** There are 84 real starts, with raw R between 4.85 and 5.71 mΩ. Two starts within 20 minutes of each other agree to a median of 1.08% (16 pairs, worst 3.3%), and the app and board compute the same R to 4 significant figures. This is the strongest measurement the project has. [cranks-8]
- **The temperature sensor has been broken since 2026-10-18 11:08Z, and nothing caught it.** It has returned exactly 19.625 °C for 34 h: 6,621 samples, 761 of them with the engine running, still flagged `TEMP_VALID`. That value feeds 6 of the 10 cranks behind today's health figure, and the latest 12-hour OCV reading. Every temperature-corrected number since then is unknown. Fix this first, and add a check so it can't happen silently again. [temperature-1, cranks-1, health-2]
- **The health reading of "66.6%, watch" really means "on the replace line, and we can't tell which side".** If the frozen-temperature cranks are dropped or re-normalised at plausible temperatures, the headline comes out between 64.6 and 65.7%. Replaying the app's own computation, it was in the replace band from 10-17 until those cranks entered the median late on 10-18. A critical "replace" alert has been open since 10-08. The 95% interval on the median is 64.6-66.1%. The CCA rule of thumb alone moves the same resistance anywhere from 55 to 79%. So we know the resistance to about ±1%, but the percentage only to about ±12 points. [health-1, health-2, health-7]
- **End of life: there is not enough data, and the app couldn't compute it even if there were.** The 16 days of clean cranks give a slope of +30 ± 17 %/yr, which is not significant and not plausible as ageing. Resolving a 10 %/yr rise needs about 66-83 days of clean cranks, so mid-to-late December at the earliest, and that clock has been paused since the sensor froze. Both end-of-life code paths only ever see the newest 30 or 40 cranks (7-12 days), and the date depends more on an unmeasured reference constant than on the slope. [health-4, health-8, cranks-6]
- **The state of charge can't be defended as a measurement yet.** Each 12-hour reading corrected the published figure by between -14.1 and +7.6 points. Between those readings, the counter on its own drifted between -19.6 and +9.8 points over 1-4 days. The main cause is the current channel, which has never been zeroed: its offset follows board temperature at about 11 mA/°C (r = 0.95 over 269 parked hours). On cool nights that looks like 9-13 % of the battery draining per day. A current-channel fault on 10-18 also added 11.9 points of charge that never happened. [coulomb-1, coulomb-2, coulomb-6]
- **The resting voltage is measured well, but what it means is uncertain.** The board's three-window fit refuses 35 of 37 rests that follow a drive, and it is right to: the values it refused would have read 130-397 mV high. Every 65-minute reading and every curve fit reads high against later readings, and the voltage is still falling 36 hours into a park. The board's 12-hour readings put the battery at 82-96% charge with no trend. The voltage channel has never been calibrated, and an error of ±4-8 SoC points is plausible. [ocv-1, ocv-2, ocv-3, ocv-9, ocv-10]
- **Winter is untested.** The data rule out the Arrhenius temperature curve on board temperature: it makes crank-to-crank scatter 13.9% against 2.6% for the CDR curve. The CDR curve is supported only above about 21 °C. The coldest valid crank was 21.25 °C, and no sample has read below 15 °C. Once it gets cold, the gap between board and battery temperature will push health readings **too low**, which risks a false "replace". [cranks-3, temperature-3, temperature-5, temperature-6]
- **Two charts on main claim things this data contradicts. Fix them before the next OTA.** The new state-of-charge chart's caption says the board resets its count at every rest, so the line steps at each rest. On this car the 65-minute fit was refused on every rest that reached 12 hours, and the counter ran for up to 91.7 hours without an anchor. Separately, the resistance history chart switches its caption to "wearing out" on 10-29, over a raw, un-normalised series that includes five false points at 0.64-0.72 mΩ. [coulomb-10, cranks-7, health-12]
- **Four physical jobs would unlock most of what's missing:**
  - zero the current channel with the cable off the busbar, and take one clamp-meter reading of the parked draw;
  - compare against a DMM and run `cal volts`;
  - power-cycle the board and read the temperature sensor's configuration;
  - get one reference CCA or conductance test of the battery.

---

## 2. Coulomb counting / state of charge

### 2.1 What the board publishes: a counter that jumps at anchors and drifts between them

`samples.soc` is the board's coulomb count, re-anchored whenever its OCV method changes (`main.cpp`: `setSoc()` on every method change, including the 65-minute methods 1 and 3) [coulomb-1].

**12-hour (TrueRested) anchors** pulled the published figure by **-3.8, -14.1, -0.1, -9.1, -9.9, +7.6 points** (10-03, 10-10, 10-12, 10-13, 10-15, 10-19). The mean absolute correction across the five non-zero ones is 8.9 points. [coulomb-1]

**65-minute anchors** (corrected count): 9 were accepted in 21 days. [coulomb-1]
- 4 raised the figure by 6.2-15.6 points.
- 3 raised it by 0.3-1.3 points to a clamped 100%.
- 2 lowered it.
- 5 of the 9 ended at exactly 100%. *(B5.3 recount, 2026-10-21: this holds. The steps in `samples_441d644f733a_clean.csv` (kept rows, `t_s`, steps over 120 s or less) are 10-06 02:08Z +6.2, 10-06 06:39Z +0.6, 10-07 01:55Z +1.3, 10-12 03:24Z +15.6 and 10-12 05:24Z +0.3 points, each to exactly 1.000. The "4 of 9" in the study, and in firmware `main.cpp` at `ocvAnchorDecision`, came from `rests.json` `soc_jumps`, which lists only steps of 0.4 points or more and so misses the +0.3 step at 10-12 05:24Z, 8.1 h after the stop. The firmware comment is the one to correct.)*
- 7 of the 9 fired about 65 minutes after a ~0.5 A wake-up load, not after a drive. So on this car the "65-minute reading" is mostly a late-rest reading taken after a wake-up.

On **every** rest that reached 12 hours, the board **refused** the 65-minute fit: its own V0/V1/V2 decay ratios were 0.84-1.89 against the 0.70 cap. A 12-hour correction therefore removes 1-4 days of counter drift plus anchors taken in *other* rests. It does not undo a 65-minute anchor from the same rest. [coulomb-1]

*Note (my reconciliation, not a verified finding):* `estimator_state` shows no 65-minute reading after 10-07 [ocv-1], yet the SoC series shows 65-minute anchors on 10-12 and 10-13. Readings are held only in RAM, and 202 of 611 reads held none at all [ocv-1], so some 65-minute results probably never reached a phone read.

Other properties of the published series:
- It sat at ≥ 99.95% for 30.6 h of 426.5 h (7.2%) since 10-01 23:12. [coulomb-10]
- The `anchored` flag never clears (`Soc.h`). The longest gaps between anchors were **91.7 h** (10-15 21:33 to 10-19 17:13) and 90.0 h. [coulomb-10]
- `sample_rollups.soc_avg` covers only 10-01 09:00 to 10-05 20:00 and averages across anchor jumps. [coulomb-10]

### 2.2 Where the error comes from

The verifier split the published error at each 12-hour truth into the part from anchors and the part from the counter itself [coulomb-1, corrected]:

| Interval | Published minus truth (points) | From anchors | From the counter |
|---|---|---|---|
| 10-03 to 10-10 | +14.1 | +14.9 | -0.8 |
| 10-10 to 10-12 | about 0 | +15.9 | -15.9 |
| 10-12 to 10-13 | +9.1 | -0.6 | +9.6 |
| 10-13 to 10-15 | +9.9 | 0 | +9.8 |
| 10-15 to 10-19 | -7.6 | +12.0 (rail fault, see 2.6) | **-19.6** |

The counter's own drift (mean |error| about 11 points) is at least as large as the anchor effect. The analyst's claim that anchors set most of the figure does not hold. [coulomb-1, corrected]

**Sequencing consequence:** on 10-10 to 10-12 the 65-minute anchors *rescued* a counter that had drifted 15.9 points low. Removing them before the current channel is zeroed would have made the published figure about 16 points worse there. Stopping `setSoc()` on 65-minute results is right on honesty grounds, but it has to ship together with the zero and the temperature coefficient (2.3), or with an uncertainty that grows with time since the anchor. [coulomb-1, verifier missed item]

### 2.3 The current offset tracks board temperature (confirms OPEN_WORK R5, with 3x the data)

Hourly mean current in quiet parked hours, at least 2 h into a park, no sample above 0.45 A, before the temperature froze [coulomb-2]:
- Analyst: **amps = -471 mA + 11.1 mA/°C × T_board** (n = 251 h, r = 0.953).
- Verifier's independent fit: **-468 + 11.0 mA/°C** (n = 269, r = 0.951, residual sd 25 mA, zero crossing 42.5 °C). The slope stays at 10.8-11.2 mA/°C across threshold choices.
- R5's window alone reproduces as -436 + 10.3 mA/°C, against R5's -433 + 10.2.

| Board temperature (°C) | 20-25 | 25-30 | 30-35 | 35-40 | 40-45 | 45-50 | 50-55 |
|---|---|---|---|---|---|---|---|
| Mean parked current (mA) | -222 | -165 | -112 | -49 | +4 | +46 | +80 |

These are readings, meaning true draw plus offset. The true draw is unknown, but it does not change by 11 mA per degree of engine-bay air.

- **Cool nights:** the firmware's park accumulators read 0.189 A at 30.3 °C, 0.265 A at 22.5 °C, and 0.181 A (frozen temperature). That is **9-13 % per day** of apparent drain, against 1.0-2.4 % per day for a normal 20-50 mA Camry draw. [coulomb-2]
- **Hot evenings:** nine parks of 1.3-5.4 h published *negative* parked draw, -0.053 to -0.155 A, at mean board temperatures of 50-59 °C. That would mean net charging with the engine off. [coulomb-2]
- **Same park, reheating:** on 10-13 the reading was -0.067 A at 35.6 °C at 16:04, then +0.055 A at 44.5 °C at 21:04. It follows the sensor's temperature, not time since shutdown. [coulomb-2]
- **New: the firmware already has the fix built.** `cal itc <counts/°C>` (`Calib::currentTcCountsPerC`, applied in `AdcSense::updateZeroForTempAt` before integration) is off by default (0), can be set only from the console, and needs a zero taken with a temperature stamp. The data imply about **77 counts/°C** (11.0 mA/°C ÷ 143.05 µA per count). That is 2.2x the 35 counts/°C the code comment assumes, so the drift is larger than the amplifier figure the firmware was written for. The sign has to be measured after the zero. OPEN_WORK R5's statement that the temperature coefficient is "unbuilt" is out of date. [coulomb-2, corrected]
- **The Falcon is not evidence that zeroing works.** It was zeroed on a bench with no battery: samples read 0.002-0.003 V on 10-01 and 10-02. Its 53 mA "park" is not a parked draw. [coulomb-2, coulomb-11, corrected]
- **Forward risk (extrapolation):** the fit predicts -0.30 A at 15 °C and -0.36 A at 10 °C. Below about 15 °C the offset alone may exceed the app's stated ±200 mA worst case (`CURRENT_OFFSET_WORST_CASE_A`), unless the real draw is above about 0.1-0.16 A. No data below 19.8 °C backs this. [coulomb, verifier missed item]
- **Logged samples:** over multi-hour parks, logged means agree with the firmware accumulator within 0-20 mA (18 parks). Amps are logged at 0.1 A resolution, so sub-hour or small-draw work needs the accumulators. [coulomb-11, corrected; ocv verifier missed item]

### 2.4 The reference truth is weaker than assumed

- **The voltage keeps falling after 24 h.** On all three parks longer than 38 h (43.4, 38.1 and 39.8 h), regressing voltage on time and temperature from hour 24 to the end of the park gives **-3.2 to -4.9 mV/h**, about 10-15 SoC points a day, with no plateau. Between hours 10 and 20 it is -8 to -12 mV/h. [coulomb-3, corrected]
- In those windows voltage moves with board temperature at +2.0 to +4.3 mV/°C, against the +1.3 mV/°C the OCV-to-SoC correction uses, so the "truth" carries several points of temperature-dependent bias. The coefficient is unstable over 10-hour windows; treat it as indicative. [coulomb-3]
- **The real parked loss is unknown.** The one pair of 12-hour readings matched on time since the last drive implies about 0.13 A. The 10-15 to 10-19 pair implies about 0.055 A. They disagree, and that disagreement is the finding. The data can't separate three explanations: a real drain 2-5x normal, high self-discharge (an ageing sign), or slow relaxation. [coulomb-3, corrected]

### 2.5 Gain learning: one update, and it is an artefact

- The gains are **not null**, contrary to the brief. They are populated on 599 of 611 reads, at the seeds [0.70, 0.80, 0.90, 0.88] for charge and [1, 1, 1, 1] for discharge. [coulomb-4, ocv verifier missed item]
- One update in 21 days: band-3 charge went **0.880 → 0.848** (implied 0.558), first seen 10-14 14:32. The trip closed at a 99.1% "truth" from a 65-minute reading taken 65 minutes after a wake-up; the next 12-hour truth was 88.6%. Hot-park positive offset counted as charge also pulled it down. The corrected reconstruction brackets 0.51-0.62. [coulomb-4, corrected]
- **Learning is starved by design.** `Soc.h sample()` adds to `tripChg_`/`tripDsg_` on every sample, so parked current piles into the trip totals. Every multi-day trip landed in the "entangled" band (pChg 0.37-0.66), and `learn()` refuses those. [coulomb-5]
- **New:** `SocStore` saves the trip totals, but `applyTo()` never restores them, and `g_trip_open` starts false at boot. Each of the 35 reboots in the window (counter 424 → 459) silently dropped an open trip. [coulomb-5, verifier]

### 2.6 Data-integrity faults that reached the SoC

- **Rail fault, 10-18 02:52Z (10-17 21:52 CDT).** About 21-24 s at **+1200 A** (the positive full-scale rail) at 11.8-11.9 V, in the first ~90 s after a board boot, was integrated as charge: **+11.9 points ≈ 6 Ah**. The error stayed in the published SoC until the 10-19 17:13 anchor. Nothing in `Soc.h` or `main.cpp` guards against implausible current. The board then had a watchdog reset at 02:56:44Z. [coulomb-6, cranks-2, temperature-13 corrected]
- **Interleaved sample streams.** During the burst, the samples table holds two interleaved series 2-6 s apart (pre- and post-reboot clocks). The same happens on 09-29 to 10-02, where 61 samples deviate by more than 3 °C from a 5-point median, up to 22.6 °C. Anything that integrates samples must dedupe them. [cranks verifier missed item, temperature-13]
- **The frozen temperature** (Section 5) also feeds the capacity factor, the gain band, and the correction of the 10-19 12-hour anchor. At a plausible 25-40 °C board temperature that anchor would read 0.7-3.3 points lower. [coulomb-7, corrected]

### 2.7 What the data cannot show yet

- **Capacity and its temperature dependence.** The counter ranged 78.3-100%, the 12-hour truths 82.4-95.8%, and the lowest hourly OCV was 73.9% (10-16 13:55). There was no deep discharge, and a ±0.2 A offset over a day (±4.8 Ah) is larger than any capacity signal in the data. `capacity_ah` is the rated 50 Ah on every read. [coulomb-8, corrected]
- **Charge efficiency.** The cleanest bracket (10-13 to 10-15) is consistent with any efficiency from 0.5 to 1.0. Logged samples overstate gross charge and discharge during driving: 27.1% of samples at ≥ 13.5 V read negative. Net figures agree with the firmware accumulators within 4%. Hot-park offset also inflates the trip charge, by about +3,000 As on 10-14. [coulomb-9]

### 2.8 What works

- The current sign is right: charging reads positive, and i_peak is below zero on 90/90 cranks.
- The counter divides by the commissioned 50 Ah.
- The anchor survived 35 reboots.
- The firmware park accumulators are the right instrument for small draws. [coulomb-11]

---

## 3. Resting voltage (OCV)

### 3.1 The CDR three-window fit rarely answers on this car, and refusing is correct

- Across 96 quiet stretches of 65 min or more, the board's rules publish **12** (10 "settled", 2 "fitted") and refuse **84** (61 not slowing, 12 first-step, 8 speeding up, 3 turned). [ocv-1]
- **The first stretch after a drive is refused 35 of 37 times.** Its 20-minute steps grow instead of shrinking: median d2/d1 = 1.25 (quartiles 1.00 / 1.62; B2.4, `ocvStretchVerdicts.test.ts`, on the 37 post-drive stretches; this line said 1.27, IQR 0.99-1.71, corrected by B5.3). [ocv-1, corrected]
- On the 10 rests where it can be checked, the refused formula value sits **+130 to +397 mV above V(12 h)** (median +194 mV, about 24 SoC points; the study's figure on its 10 rests). B2.4's pinned set of 10 in-band stretches, a different population, gives +129.7 to +412.5 mV (median +208.1 mV; `ocvStretchVerdicts.test.ts`), which is the 130-413 mV the plan quotes in its later sections; the two ranges are not one measurement. **Most, not all, refused post-drive values lie above V2**, the wrong side of a falling curve: 28 of 35 on B2.4's stretch set and 33 of 37 on B2.1's harness port (37 of 39 refused there). The rest are falls that decelerate too slowly (0.70 < k < 1); their formula lands below V2, on the right side, and only the 0.70 cap refuses them, which is why the cap must not be loosened (D46). This line said "every refused post-drive value lies above V2", corrected by B5.3. **Keep the guard exactly as it is.** [ocv-1, corrected]
- **New: why the post-drive stretches fail.** The car shuts down in steps *inside* the CDR windows. In all 37 first stretches, the voltage jumps up two or three times, at about 9, 19 and 30 minutes, by +8-28 mV each (median +12.2 mV). Each jump comes with a current step of about +0.12 A, which is a load releasing, below the 0.5 A load detector. The jumps add up to 35-50 mV, more than the window steps themselves. The windows assume the load came off at t = 0; on this car it keeps coming off for about 30 minutes. Starting the rest clock after the last step would be a definitional decision for Chris, not a loosening. [ocv verifier missed item]
- Over 21 days the board published **11 readings**: 5 at 65 minutes (none visible after 10-07) and 6 at 12 hours. 202 of 611 estimator reads (33%) held no reading at all, because readings are kept only in RAM. [ocv-1]

### 3.2 Every 65-minute reading, and every curve fit, reads high

- **65-minute reading minus the later direct reading** (rebuilt by rule plus board-published): **+17..+42 mV at 4 h, +42..+116 mV at 8 h, +75..+186 mV at 12 h.** For the rule-rebuilt set the medians are +29, +64 and +89 mV. 9 of the 11 rebuilt readings are "settled" stretches 5-15 h into a rest; only 2 come from post-drive fits. [ocv-2]
- In the six rests that produced a 12-hour reading, V2 was still 50-120 mV above that reading. [ocv-2]
- **The app's alternative fits in `ocvFit.ts` are just as biased.** Fitted to 65 minutes, the power law and stretched exponential overpredict the 12-hour value by +76..+205 mV (mean about +130). The single exponential gives -2..+159 mV. Fitted to 4 h: +60..+170 mV, and +5..+126 for the exponential. In the app's actual mode, the single exponential reads low on two rests. [ocv-2]
- On the Falcon, the 65-minute fits that passed the guard read +55 and +111 mV against 12 h. [ocv-2]
- **The in-app method table's "Measured after 12 hours" is not a 12-hour value.** `ocvEstimates` averages every sample at t ≥ 720 min with no current filter, which on parks of 20 h or more sits 37-91 mV below V(12 h). The app therefore overstates every method's error on long parks. [ocv verifier missed item]

### 3.3 Not settled at 4 h, and still moving at 12 h

- **V(4 h) − V(12 h) = 79-165 mV** across 15 rests (62-156 mV corrected to 25 °C). Board cooling explains only 10-20 mV of that. [ocv-3]
- **From 12 h to 36 h the voltage falls another 72, 106 and 148 mV** (at 25 °C) on the three long parks, which is 79.4 / 81.1 / 75.1 % SoC at 36 h. [ocv-3]
- **The board's "12-hour" readings are taken 17.2-21.7 h after the engine stopped**, i.e. 12 h after the last wake-up. That is why they land at the afternoon peak in board temperature (43-47 °C on 10-10, 10-13 and 10-15). [ocv-3, ocv verifier missed item]
- **A latent problem in the app:** `stepSoc` hard-anchors at 4 h of quiet with confidence ≥ 0.9, which `socQuality` labels "Confirmed". The EMA's "settled" flag uses the same 4 h. No phone-written OCV rows exist in the cloud (all 11 have `rested_s` of 3900 or 43200), so this hasn't fired yet. [ocv-3]
- A slope test is not a reliable substitute today. A 2-hour slope below 2 mV/h (at 25 °C) appeared on only 4 of 15 rests, all at 18-21 h and all during warming. [ocv-3, verifier]

### 3.4 Where the 65 min → 12 h slide comes from

The mean fall is **-162 mV** (-120 to -245) while board temperature falls 16-30 °C. [ocv-4, corrected]
- Board cooling accounts for about 19% at the app's +1.3 mV/°C, or 43% if the true coefficient is nearer +3.
- The car's wake-ups account for about 1% (0.02-0.20 Ah per night, or 0.3-3 mV).
- **Parasitic drain cannot be separated from relaxation using voltage alone.** The analyst's "0-90 mA" bound was refuted: the residuals have both signs, and a plausible tempco error is as large as the whole bound. Only the ceiling survives: if every late millivolt were drain, it would be about **0.19-0.29 A**. [ocv-4, corrected]

### 3.5 The car's wake-up schedule (corrects the "every 2 h" premise)

- Wake-ups come at fixed times after key-off: **+0.5 h** (n = 5, brief), **+5.0 h** (16 of 17 nights), **+7.0 h** (12), **+9.5 h** (8). There is nothing after +10 h on 15 of 17 nights.
- One long wake per night: median 656 s, max 864 s, at most 1.6 A.
- The voltage is back within a median +2.2 mV of its pre-wake trend by +30 min. [ocv-8, corrected]
- This contradicts OPEN_WORK's claim that "the 12-hour reading can never happen on that car": it fired 6 times, on parks of about 17-22 h. [ocv-8]
- **The proposed pause rule (< 15 min, < 2 A, plus a 30-minute exclusion) is a loosening in practice.** It would move the board's TrueRested reading from 17-22 h after engine stop to 12 h after. On the same six parks that reads **+20..+73 mV higher (2.5-9 SoC points)**, and it would be stored as `rested_s` 43200, which counts as "Confirmed". Bring it to Chris only with that cost stated, and only together with the tightening in 3.3. [ocv-8, corrected]

### 3.6 Temperature coefficient of OCV

- **The sign (+) is supported.** The voltage rises when the bay warms during a rest; on 10-10 it went from 12.527 to 12.557 V as the board reached 47.6 °C. Every fit with a lag of 2 h or more comes out positive, and late-rest fits are positive on 10 or 11 of 11 rests, depending on the model. The brief's "-0.2 to -0.3 mV/cell/°C" is the charging-compensation sign and does not apply here. [ocv-5, temperature-11]
- **The magnitude is not pinned.** The apparent coefficient ranges from about 1 to 9 mV/°C depending on the lag, against +1.3 used. The voltage chain's own drift could add up to about 0.4 mV/°C. Keep +1.3 (decision D1) until a battery-case temperature exists. [ocv-5, temperature-11 verifier]

### 3.7 The new 10-minute EMA works as a display

- Across all 26 rests of 4 h or more, it tracks the logged curve to **1.6-10.2 mV RMS (median 3.6)**, against 23-229 mV (median 117) for a value frozen at 65-85 min.
- It reads about +2-3 mV high from lag.
- It restarts about once a night on the long wake-up; with a 15-minute pause it would restart only on log-hole or artefact nights.
- It is still 79-165 mV above the 12-hour value when its 4-hour "settled" flag turns on, so it must never feed a charge figure. [ocv-7, ocv-3]

### 3.8 Calibration and what OCV says about health

- **The voltage channel has never been calibrated.** `v_gain_ppm` = 0 on all 85 reads, so the gain is exactly 1.0 and was never fitted. A plausible ±0.25-0.5% scale error (the analyst's estimate, not sourced) is ±31-63 mV, or **±4-8 SoC points**. Applied to the 12-hour readings, -0.5% gives 74.6-87.9% and +0.5% gives 90.2-100%. Trends and day-to-day differences are unaffected. [ocv-9]
- **12-hour readings:** 10-03 85.0%, 10-10 82.4%, 10-12 95.8%, 10-13 88.6%, 10-15 84.4%, 10-19 90.9% (the last at the frozen temperature). There is no trend. At +4 mV/°C the range would be 74.9-93.4%. The daily drive keeps the battery charged. [ocv-10]
- **OCV is not a health signal.** It measures charge, and the capacity experiment it could anchor is blocked by the unzeroed shunt. [ocv-10]
- The Falcon's rested readings (12.10-12.16 V) are about **29-38%** on the app's flooded curve; its old firmware stored 53-64%. Its battery is chronically undercharged, so the two batteries can't be compared on OCV. [ocv-10, health-13, corrected]

---

## 4. Cranks and internal resistance

### 4.1 Measurement quality

- There are **84 real starts and 6 false records** (#79-84). Raw R0 runs 4.848-5.712 mΩ, mean 5.24. [cranks]
- **Repeatability:** in 16 back-to-back pairs (≤ 20 min apart) the median |ΔR| is **1.08%**, the mean 1.26% and the worst 3.30%, so one crank has sigma ≈ 1.1%. `CRANK_R_UNCERTAINTY` = 5% is a sound envelope (about 1.5-1.9 sigma of the cross-condition scatter). [cranks-8]
- **App against board:** they are identical (±0.01%) for #1-60. From #61 (firmware 0.31.x, which subtracts the pre-crank current) the board's r_int reads 0.12-0.64% higher. The headline uses the app's value and is unaffected, but the vehicle-screen end-of-life card and the firmware's RinTrend use the board's, which is a second, small capture break. [cranks-8, health verifier missed item]
- Three alternative estimators computed from the waveforms (onset regression, pre-onset step, 30-120 ms plateau) have CVs of 3.16-3.36%, against 3.44% for the dip estimator. They are no better. [cranks-8]
- No real crank clipped: the largest |I| was 902 A against the 1200 A rail. [cranks-8]
- R = dV/dI is insensitive to a constant current offset (about 0.4 A in 850 A), so the unzeroed shunt doesn't affect resistance. [cranks data sufficiency]

### 4.2 Six false "cranks" (#79-84) on 10-18 02:52Z

- In each record i_at_vmin = i_max = **+1200 A** (the positive rail, into the battery), i_peak is -0.4 A and v_min is 11.79-11.89 V.
- #79's waveform sits at the rail for 7,723 of 8,073 points with V flat at 11.89-11.91 V, then steps back to 12.65 V within 2 ms with no relaxation tail. That is a front-end fault, not a load.
- The records happened in the first ~90 s after a board boot, and the board had a watchdog reset at 02:56:44Z. [cranks-2, temperature-13 corrected]
- **`CrankGate.h:62` tests `fabsf(iAtVmin) >= 50`, which ignores sign.** [cranks-2]
- Both SoH gates refuse these records (NO_START). However, `resistanceTrendPoints` plots #79, 81, 82, 83 and 84 at **0.635-0.718 mΩ** on the history chart; #80 drops out because its r_int is 0. Falcon #8 (a 22.8 A transient at 37.9 mΩ) plots the same way. [cranks-2, health-12]
- **Explained (Chris, 2026-10-20):** at 21:52 CDT on 10-17 Chris and Luke were testing moving the board's ground from the shunt's S- to the battery negative terminal; it was moved back to S- (the permanent ground) that night or the next day. The six records and the reboot cluster are that test. While it was on battery negative, parked current read about 40-68 mA more negative at the same board temperature, so that window is a separate measurement setup for any current analysis.

### 4.3 Resistance depends on the battery's recent history

- By time since the engine last ran: **< 1 h 5.186 mΩ** (n = 28), 1-6 h 5.244 (n = 35), **> 6 h 5.431 mΩ** (n = 19). Starts after a 6 h+ rest ("soaked" starts) read **4.8% higher** than warm restarts.
- Waveform estimators that are blind to the baseline show the same gap: +4.3% (onset regression), +4.8% (step), +4.8% (plateau). So the effect is in the battery, not the v_rest baseline. [cranks-4, corrected]
- **Correction:** the "SoC gate preferentially drops soaked starts" claim applies only to analyses that use the cloud OCV rows alone. Since build 48 the live app also uses log anchors (R3), and those admit all 10 soaked starts the cloud-only replay refused. The live headline set has 3 soaked starts out of 10, close to the population's 19 of 84. A soaked-start class for the *trend* is still justified by the state dependence alone. [cranks-4, cranks-10, corrected]

### 4.4 Temperature normalisation

- **CV across 78 cranks with valid temperature: 3.29% raw, 2.61% CDR, 13.90% Arrhenius.** On the 59 admitted cranks: 2.74 / 2.30 / 12.92%. Within back-to-back pairs, Arrhenius has a median |ΔR| of 6.77% (worst 15.6%), against 1.08% raw. [cranks-3]
- The data's sensitivity to board temperature is -0.19 %/°C raw and -0.12 %/°C with other factors controlled. **Arrhenius at 1500 K assumes -1.44 to -1.69 %/°C, which is 7-14x too steep for this proxy.** [cranks-3, corrected]
- The rolling Arrhenius SoH swung **44-69%** while the CDR headline held at 65-67%. The 68.9-69.6% at the end is itself an artefact of the frozen temperature; it would be about 64% if those cranks were at 25 °C. [cranks-3, cranks-1]
- **Caveat 1:** this rules out Arrhenius *on board temperature*. It does not prove the CDR curve is right for electrolyte temperature. On warm restarts the board measures engine-bay heat soak, not the battery. [cranks-3 verifier, health-6 verifier]
- **Caveat 2:** Arrhenius is usually the more pessimistic edge (44-56%), so removing it without putting a stated uncertainty in its place would drop the low end of the range shown beside the headline. That is a decision for Chris. [cranks-3 verifier]

### 4.5 The three-week rise is mostly season and capture changes, not wear

- With temperature and v_rest controlled, raw R rose **+0.27 %/day** (all cranks), or **+0.12 %/day** on post-0.29 cranks only. A real 0.1-0.3 %/day would be 35-100 %/yr, which is implausible for a battery starting this cleanly. [cranks-5]
- **The 10-16 cold front:** soaked starts averaged 5.371 mΩ (10-01..05, overnight board minimum 26.4 °C), 5.434 (10-07..14, 29.6 °C), and **5.572 (10-16..19, 20.2 °C)**. That is +3.7% (3.5 sigma), or 5.585 mΩ with the frozen-temperature cranks removed. It implies about 0.3-0.6 %/°C for soaked starts, close to the CDR curve's 0-25 °C segment and 2-4x its 25-60 °C slope. [cranks-5, corrected]
- **The firmware 0.29 capture step (R7)** is +0.198 mΩ (3.8%) in that model. It is also +5% at matched temperature, and +4.6% (about 6.5 sigma) with time, rest and temperature controlled. Its cause is still open. [cranks-5, health-5]

### 4.6 Gates

- **The firmware's SoH gate has not admitted a crank since #13.** All 71 real cranks from #14 to #90 carry `SAMPLES_LOST`, which `Estimate.h kSohRejectCflags` still rejects; the app stopped rejecting it in build 45. **New consequence:** `noteRinTrend()` runs after that gate, so the board's 0.31.0 sharp-rise latch has **never been fed** on this car. Meanwhile Diagnostics prints "No sharp rise reported" for firmware ≥ 0.31.0, a reassuring line with no measurement behind it. Dropping bit 6 alone would still refuse 12 of the post-0.29 app-usable cranks on raw v_rest (LowSoc). [health-3, cranks-10]
- **`CURRENT_CLIPPED` can't see a real crank's peak.** On all 84 cranks, peak current and v_min occur *before* the trigger (t_ipeak -7..0 ms, t_vmin -6..0 ms), and `g_clipped_this_crank` is reset at the trigger (`Sampler.cpp:596`). The app's `measurementRefusal` doesn't refuse the flag even when it is set. The comment at `Sampler.cpp:161` has the sign backwards: a clipped current inflates R, which reads pessimistic. The risk is low on this car (25% headroom). [cranks-9]

### 4.7 CCA and the Falcon

- The app's estimate is **426 CCA** (415-440 since 3+ cranks), or 355-507 across derates of 0.35-0.50. The board's `cca_est` of 884-1133 A uses an endpoint of v_rest − 7.2 V and is not a rating. Neither has been checked against a tester. [cranks-11]
- The Falcon has only 3 real cranks (8.72-9.48 mΩ at 570-606 A), all at 19-28% SoC and correctly refused. **The two batteries can't be compared.** [cranks-11, health-13]

---

## 5. Temperature and the coming winter

### 5.1 The stuck sensor

- **What:** from **2026-10-18 11:08:16Z** to the last sample (10-19 21:11:47Z), every sample reads 19.625 °C: 34.1 h, 6,621 rows, 761 with the engine running (up to 14.31 V), six engine runs. Before that, the longest natural run of one value was 16 minutes (70 s while charging). [temperature-1, cranks-1, verifier]
- **What carries the value:** cranks #85-90 (flags 70, `TEMP_VALID` set), the 10-19 12-hour OCV row (19.625), and `estimator_state.last_ocv_temp_c`. [temperature-1]
- **Lead-up:** a stable 19.75 °C from 10:58 to 11:03, then 44 nulls between 10:54 and 11:08, including one spurious **41.25 °C** at 11:06:56 (the ping passed, the value was garbage), then the freeze. The board clock ran about 4.5 minutes behind until the 16:27Z sync, so the true onset was about 11:12:40Z. [temperature-1, temperature verifier missed items]
- **No reboot since:** link_events show a WDT reset at 02:56:44Z on 10-18 and continuous uptime through 10-20 00:01. The freeze started about 8 h into that boot. **The 02:52 rail event was not shown to cause it:** the sensor read cleanly for 8 h afterwards, smoothly falling from 33.3 °C to 19.75 °C. The 456 → 459 jump in the reboot counter belongs to the 02:52 event. A WDT reset doesn't power-cycle the sensor, so recovery hasn't been tested yet. [temperature-13 corrected, cranks-1 corrected, ocv-6 corrected]
- **Why it wasn't caught:** `TempSense::poll()` caches any value read after a successful ping, `configure()` writes no registers, and `Sampler.cpp:374` sets `TEMP_VALID` for any finite value between -45 and 130 °C. The app's `measurementRefusal` checks only for null or non-finite temperatures. [temperature-1]
- **Mechanism, two candidates, neither proven:**
  - (a) The P3T1755 stopped converting (shutdown bit set or an internal fault), leaving its Temp register frozen.
  - (b) `I2C_device::read_r16` returns an uninitialised stack buffer when `requestFrom` fails, and `ping()` only checks the address ACK.

  The value is bit-identical (0x13A0) across three independent read paths for 34 h, which **favours (a)** but doesn't prove it. The `read_r16` defect is real and should be fixed regardless. The console `temp` command doesn't show the SD bit; `printConfig()` exists but no command calls it. [temperature-1, cranks-1 verifier, temperature verifier missed items]

### 5.2 How the board actually behaves (before the freeze)

- **Heat soak:** after engine-off the board rises a median **16.4 °C**, peaking 18 min later. It then decays with τ ≈ 215 min (IQR 170-275) and reaches the overnight minimum a median **13.3 h** after shutdown. [temperature-7]
- **Board temperature at crank,** by time since engine-off: < 0.5 h 52.4 °C, 0.5-2 h 46.2, 2-6 h 43.8, ≥ 6 h 31.4 °C. 53% of cranks come within 2 h of a drive. [temperature-7]
- **A 3-hour lag of board temperature explains crank resistance better than the instantaneous reading:** R² goes from 0.632 to 0.787, residual SD from 1.68% to 1.28%, holdout RMSE from 2.08% to 1.76%, and leave-one-out RMSE from 1.68% to 1.35%. Hours since engine-off adds nothing once the lag is in the model. τ is bounded only to 2-8 h. On the lagged temperature the slope is about **-0.20 %/°C**, between -0.155 and -0.26 depending on model and half of the data. [temperature-2, temperature-3 verifier]
- **In warm weather the board-vs-battery gap costs little.** The median gap is +2.6 °C (range -8.1 to +24.4). Because the CDR curve is nearly flat above 25 °C, that is a median 0.4% (max 3.1%) on each crank's R25 and at most 1.3 points on OCV-SoC. Temperature is not the limiting error today. [temperature-4, corrected]
- **The parked board reads a median 2.7 °C (0-9 °C) above the air drawn in once driving starts.** The cause (board self-heating or sun-heated trapped air) can't be separated without a reference thermometer. The claim that it reads "at least 2-5 °C" above was refuted. [temperature-10, corrected]

### 5.3 Winter

- **There is no cold data.** There are 0 samples below 15 °C (the minimum was 16.13 °C, read while driving), and the coldest valid crank was 21.25 °C (#75). The lagged estimate never went below 22.5 °C at a crank. The "19.6 °C" minimum in the brief is the stuck value. [temperature-6]
- **Untested on real data:** the CDR curve's 0-25 °C segment (0.8 %/°C, 5.6x steeper), the capacity factor below 25 °C, the coulomb gain band at ≤ 10 °C, the firmware's Cold gate, and the OCV tempco far from 25 °C. [temperature-6, health-6]
- **Direction of the winter error (sign corrected): health will read *too low*.** Below 25 °C, a board warmer than the electrolyte makes R25 too high, so SoH reads low and risks a false "replace". In a simulation shifting this record 15-25 °C colder, the median per-crank error is 1.5-2.5%, the median for hot restarts 1.5-3.7%, and the worst cases 8-11%. If the cold segment is ±50% wrong, cooling from 25 to 10 °C alone produces a ±6% artefact in R25. A slope fitted across October to January would mostly measure the temperature curve. [temperature-5, corrected]
- Location rounds to 33 N, -97 W (north Texas). From approximate climatology (not looked up), board readings below 10 °C should come from roughly late November to February. [temperature-6]

### 5.4 Smaller issues

- **`temperature_extreme` alerts blame the battery for engine-bay air.** All 7 were raised at a board temperature of 55-58.7 °C: five during a drive and two within 6 min of engine-off. The lagged estimate at those moments was 43.5-50.9 °C. Over the record the board was above 55 °C for 1,981 minutes, the lagged estimate for 124. The alert text says "°C at the battery". The rule only runs on live telemetry, i.e. mostly while driving, and it cannot fire while the sensor is frozen. [temperature-8]
- **"engine-bay air, ~40 min lag"** (`estimation.ts:1179`, `methods.ts:390`) is wrong. The board follows bay air within minutes; the battery lags by hours. The fix is text only. [temperature-9]

---

## 6. State of health and end of life

### 6.1 What the app shows, reproduced with the app's own code

**Today:** **66.6%, "watch"**. Median CDR R25 is 5.324 mΩ against R_new = 2.268 / 640 = 3.544 mΩ, which is 426 CCA. The Arrhenius figure is 69.6%, the derate sensitivity 55.5-79.2%, and confidence 0.64. It uses 22 usable of the newest 30 cranks; the top 10 are #90, 89, 88, 87, 86, 85, 78, 77, 75, 74. `monthsRemaining` is null. [health-1]

Across all 90 records, 74 are measurement-grade: 6 no-start, 9 rest-uncertain, 1 below the SoC gate (#4). [health-1, corrected]

**Replay, crank by crank:**
- 68.75% on 09-29, falling to 65.59% by 10-04. That drop is the 0.29 capture step rolling through the window [health-5].
- Since then, 64.78-66.57%.
- The band flipped **6 times** (#54, 56, 60, 61, 73, 88) and read "replace" on 18 of 86 updates.
- It first read "replace" at #54 (10-08 18:48Z, 64.90%), which matches the phone's alert at 20:16Z ("65%, 415 CCA").
- It read "replace" from 10-17 (#73) through #87 (10-18 23:04Z), and returned to "watch" only when the frozen-temperature restarts entered the median. [health-1, cranks-6, corrected]

**Two contradictory alerts are open:** `soh_watch` (09-30, "Health is 73%", acknowledged 10-01) and `soh_replace` (critical, 10-08, acknowledged 10-20 16:45Z). Both stay open because the hysteresis clears only above 85%. [health-1, health-7]

### 6.2 What the frozen temperature does to it

[health-2 corrected, cranks-1 corrected, temperature-1]
- 6 of the 10 headline cranks carry 19.63 °C. A replay without the phone's log anchors refuses #85, leaving 5.
- **Drop #85-90:** 64.8% (replace) in the live-app replay; 65.7% (watch) in a cloud-only replay.
- **Re-normalise all six at 25 / 35 / 45 °C:** 64.6 / 64.6 / 64.1%.
- **Re-normalise only the four warm restarts (#86, 87, 88, 90), with the soaked #85 and #89 left at about 20 °C:** 65.7% at 25-30 °C, 65.3% at 35 °C, **64.9% at 40 °C**, 64.6% at 45 °C. Comparable restarts before the freeze (#72-78) read 34-44 °C.
- **So the band is undetermined, not "replace".** Every variant is within about 1 point of the 65% line. Inverting the temperature fit to "recover" the true temperatures is noise: one sigma is about 12 °C per crank.

### 6.3 Why the band means nothing at 65%

- The bootstrap 95% CI of the median-of-10 is **64.6-66.1%**. It ignores same-day clustering, so the real spread is wider: the replay ranged 64.8-66.6%. [health-7, corrected]
- **The reference dominates.** The same 5.40 mΩ is 54.7% at a derate of 0.35, 65.6% at 0.42 and 78.1% at 0.50. The resistance is known to about ±1%; the percentage to about ±12 points. [health-7]
- 21 of the 74 measurement-grade cranks are individually above the condemn line, R_ref / 0.65 = 5.452 mΩ. [health-4, corrected]
- `baseline_resistance` is NULL on all 5 batteries. **Do not set it from this battery's cranks.** The monitor arrived 3.3 years after install, and anchoring "new" to an aged battery would report 100% for the rest of its life. `store.ts` already refuses this (`NEW_ENOUGH_S` = 60 d). [health-10]

### 6.4 Do we have enough data for an end-of-life conclusion?

**No. We don't today, and won't for at least 2-3 more months of clean data. Even then, the date will depend on a reference constant we haven't measured.**

**Statistics (post-0.29, measurement-grade cranks with valid temperature, 10-01 to 10-17)** [health-8, health verifier missed item]:

| Quantity | Value |
|---|---|
| Qualifying cranks | 58 (54 in the analyst's hand-built set; the app's real log anchors admit 4 more) |
| Span | 16.0 days, 14 driving days |
| Same-day correlation | ICC 0.51-0.63, so effective n ≈ 19-22 |
| Residual scatter | 1.8% per crank, 1.9% per day-mean |
| Slope, per crank | **+30.5 ± 17.2 %/yr**: under 2 sigma, not significant |
| Slope, day means | **+53 ± 36 %/yr**: not significant |
| Slope including pre-0.29 cranks | +87 ± 18 %/yr: "significant" but spurious, because it is the capture step [health-5] |

A real 30-60 %/yr ageing rate is not physical for a battery that still starts like this one: v_min 7.65-8.54 V at 795-902 A, cranking 1.0-1.2 s [health-9]. What the slope actually reflects is the 10-16 cold front, the mix of restarts and soaked starts, and capture changes [cranks-5, health-11].

**How long until a trend is resolvable**, counting from 10-01, assuming one day-mean per driving day at 1.9% [health-8]:

| True ageing rate | Days of clean cranks (2 sigma / 80% power) | Calendar, if no days were lost |
|---|---|---|
| 20 %/yr | 42 / 52 | 11-12 to 11-22 |
| 10 %/yr (end-of-life regime) | 66 / 83 | **12-06 to 12-23** |
| 5 %/yr | 105 / 131 | 2027-01-14 to 02-09 |

These dates are optimistic, for three reasons:
1. **The clock has been paused since 10-18**, because every new crank carries the frozen temperature [health-8 verifier]. Each day until the sensor is fixed pushes them out.
2. The window runs into winter, where the CDR curve below 20 °C is untested [temperature-5, temperature-6]. A defensible slope then needs either a validated cold curve or a joint fit of ln R on lagged temperature, v_rest and time.
3. The 0.29 and 0.31 capture breaks have to be modelled or excluded [health-5].

A wear trend that is free of seasonal effects needs either a battery-case temperature (the V2 thermistor) or a year-over-year comparison at matched temperature (autumn 2027) [cranks data sufficiency].

**Even a perfectly known slope doesn't give a date for this battery** [health-8]:

| Assumed ageing rate | Derate 0.35 | Derate 0.42 (the app's) | Derate 0.50 |
|---|---|---|---|
| 10 %/yr | already past | 1.1 months | 24 months |
| 20 %/yr | already past | 0.6 months | 12 months |

The **fastest lever is one reference measurement**, a CCA, conductance or load test at a recorded temperature. It takes a day and narrows the ±12-point uncertainty more than months of crank data would. The strongest calibration is the *replacement* battery's first gated cranks on the same car, shunt and wiring. They give R_new directly, from which derate = R_new × CCA / 5.4, and the old battery's whole history can then be re-scored. [health-10, cranks-6]

**As built, the app can't publish an end-of-life figure for this car** [health-4, cranks-6, corrected]:
- `computeSoh.monthsRemaining` gets the newest 30 cranks (`store.ts:521`, `HEADLINE_CRANK_WINDOW`). At 4.3 starts a day that is about 7.1 days, against a 90-day requirement. It is null forever.
- The vehicle-screen "dr0" path uses 40 cranks (11.9 days), against a > 14-day rule. It is null at this car's rate, but **it opens for any car under about 2.9 cranks a day**, and then it publishes from a **two-point slope** (standard error about 66 %/yr). It also compares a **single** crank's R25 with the condemn line and returns 0 months if that one crank exceeds it, which 21 of 74 cranks here already do. For a once-a-day commuter that is a near-term risk.

**Age context, not a deduction:** at 3.4 years, the battery is at **76-136%** of the expected 2.5-4.5-year life for a flooded battery in a warm-to-hot climate (`docs/research/soc-soh-science.md` §9.2, flagged [ROT]). Being near the replace line is plausible for its age, but the prior is as broad as the derate band and can't decide within it. [health-9]

**What to tell people:** "At the replace threshold, within uncertainty. No measured trend yet." Keep the alert. My practical view, which is not a measurement: budgeting for a replacement this winter is reasonable. When it happens, record the new battery's first gated cranks as the calibration described above.

---

## 7. What to change, prioritized

**P0** = now, this week or before the next OTA. **P1** = next. **P2** = later.
The "Needs Chris/Luke" column means physically at the car or board, or a product decision, as marked. Every firmware change ships as a PR that Chris reads and then flashes.

| # | Pri | Change | Why (numbers) | Where | Effort | Needs Chris/Luke |
|---|---|---|---|---|---|---|
| 1 | P0 | Power-cycle the board (lead off, then on) and check whether the temperature moves again. Read the P3T1755 Conf register: add a console command that reaches `printConfig()`. | Stuck at 19.625 °C since 10-18 11:08Z (6,621 samples). No reboot since 10-18 02:56Z, and a WDT reset doesn't power-cycle the sensor. Separates a latched sensor from a firmware read fault [temperature-1, cranks-1]. | Board; firmware console / `src/TempSense.cpp` | S | **Yes, physical** (Luke) |
| 2 | P0 | Firmware: return NaN when the I2C read fails (`read_r16` ignores the `rx()` failure). Add a stuck-value check: no change of one LSB (0.0625 °C) for more than ~30 min while charging, or more than ~1-3 h at any time, clears `TEMP_VALID`, raises a fault and re-initialises the sensor (re-assert continuous mode). | The longest natural constant run before the freeze was 16 min (70 s while charging), so these thresholds leave a wide margin [temperature-1 verifier]. | `src/TempSense.cpp` (poll, readCelsius, configure), `src/Sampler.cpp:374`, `I2C_device::read_r16` | S-M | Flash (Chris) |
| 3 | P0 | App: refuse a crank's temperature (the existing "no-temperature" refusal) when the log's `temp_c` is constant across an engine run around it. Flag #85-90 and the 10-19 OCV row. This tightens the gate. | 6 of 10 headline cranks carry the stuck value. The honest headline is 64.6-65.7%, not 66.6% [health-2]. Chris should expect the band may move to "replace". | `src/domain/estimation.ts` measurementRefusal, `src/domain/plausibility.ts` | S | No |
| 4 | P0 | Fix the SoC history chart before the next OTA (PR #52 is merged, unpublished). Delete the false premise in the `history.ts` header and `socHistoryCaption` ("resets ... at every rest ... steps at each rest"). Plot settled direct readings as "Measured" dots with their qualifier, marking 4-12 h dots as reading high. Draw the counter as "Estimated", with a band widening about 0.4 points/h since the last anchor (0.2 A on 50 Ah), broken at reboots and rail events, and never joined through a 65-minute anchor. | Every rest that reached 12 h had its 65-minute fit refused. Only 9 accepted 65-minute anchors in 21 days; up to 91.7 h without an anchor. The gaps of -14.1 to +7.6 points beside the dots are accumulated drift [coulomb-1, coulomb-10]. 4-h readings are 79-165 mV high [ocv-3]. | `src/domain/history.ts`, `src/app/vehicle/[id].tsx` | M | No |
| 5 | P0 | Fix the SoH history chart before the next OTA. Annotate the 0.29 capture step (10-01..10-04, 68.7 → 65.6%) and the frozen-temperature points (from #85). Don't present the Arrhenius edge as a plausible spread (see #16). | The chart replays the headline, so it draws a capture artefact and a sensor artefact as health changes [health-5, health verifier missed item]. | `src/domain/history.ts` sohHistory / sohHistoryCaption | S | No |
| 6 | P0 | Resistance history chart: plot only measurement-grade cranks (drop NO_START, CURRENT_CLIPPED, i_at_vmin ≥ 0). Don't switch to the "wearing out" caption on day count alone; keep "too short to show wear" until a temperature-controlled slope exists. | The caption flips about 10-29 00:42Z over a raw series that includes five false points at 0.635-0.718 mΩ and the ~5% capture step [cranks-7, health-12]. | `src/app/history/[id].tsx:112-150`, `estimation.ts` resistanceTrendPoints | S | No |
| 7 | P0 | Zero the current channel with the vehicle cable off the busbar, stamping the temperature. Then take one clamp-meter reading of the parked draw more than 1 h after key-off. | Offset = -468 + 11.0 mA/°C × T (r = 0.95, 269 h), i.e. 9-13 %/day apparent drain on cool nights. Implied parked loss is 0.055-0.13 A and unresolved [coulomb-2, coulomb-3]. This unlocks SoC, drain, capacity and efficiency. | Board (`zero` command) | 1 evening | **Yes, physical** |
| 8 | P0 | Voltage calibration: read the posts with a 4.5-digit DMM during a quiet rest, at the same moment as the live reading, then run `cal volts`. | `v_gain_ppm` = 0 on all 85 reads. A plausible ±0.25-0.5% error is ±4-8 SoC points [ocv-9]. | Board (`cal volts`) | 10 min | **Yes, physical** |
| 9 | P1 | After the zero, fit and set the current-offset tempco with the existing `cal itc` from 1-2 weeks of parked hours. Update OPEN_WORK R5, which still says "unbuilt". | The data imply about 77 counts/°C, 2.2x the 35 the code comment assumes. The sign has to be measured after the zero [coulomb-2]. | Board console; `Calib::currentTcCountsPerC`; OPEN_WORK.md | S + 2 weeks | **Yes** (console on the board) |
| 10 | P1 | Firmware: guard the integrator and the crank gate. Don't integrate current at or near the rail (≥ ~0.98 × full scale) without a confirmed crank, or positive current while V is below rest. Make CrankGate discharge-only (`iAtVmin ≤ -50 A`) and reject records pinned at the rail. Add a host vector from #79. | A rail fault added +11.9 points (about 6 Ah) of phantom charge, and 6 false cranks passed the sign-blind gate [coulomb-6, cranks-2]. | `src/CrankGate.h:62`, `src/Soc.h`, `src/main.cpp`, `test/crankgate_vectors.cpp` | S-M | Flash (Chris) |
| 11 | P1 | Stop `setSoc()` on 65-minute (Extrapolated / SettledTerminal) results. Ship this **only with #7 and #9**, or with an uncertainty that grows with time since the anchor. Keep publishing the readings as predictions. | The 65-minute readings are biased high (+17..+186 mV) [ocv-2], but on 10-10 to 10-12 they rescued a counter that was 15.9 points low [coulomb-1]. | `src/main.cpp` anchor block | S | Flash (Chris) |
| 12 | P1 | Coulomb learning fixes. `learn()` refuses a truth ≥ 95% or ≤ 5%, a trip whose counter touched a clamp, or a truth that is not a settled direct reading; it uses the trip-average temperature. Integrate trips only while the engine runs and freeze them at engine-off. Restore trip totals across reboots (`SocStore::applyTo`). Reset band-3 charge to 0.88 with an NVS migration. | One update in 21 days (0.88 → 0.848) and it was an artefact. Multi-day trips sit at pChg 0.37-0.66. 35 reboots each dropped an open trip [coulomb-4, coulomb-5]. | `src/Soc.h`, `src/main.cpp`, `src/SocStore.cpp`, `test/soc_vectors.cpp` | M | Flash (Chris) |
| 13 | P1 | Tighten the OCV qualifiers (never widen). Under 12 h after engine stop is at most "Estimated (reads high)"; reserve Good/Confirmed for ≥ 12 h. Fix `stepSoc`'s 4-hour "Confirmed" (latent) and the EMA's 4-hour "settled". Show time since engine stop. Update the stale "20-115 mV" caveats to +17..+42 (4 h), +42..+116 (8 h), +75..+186 (12 h). Note that a 12-hour reading is still "not yet 36 h". | V(4 h) − V(12 h) = 79-165 mV, and another 72-148 mV falls between 12 and 36 h [ocv-2, ocv-3]. | `chemistry.ts`, `estimation.ts` (stepSoc, socQuality), `ocvEma.ts`, `store.ts` shouldRecordLiveOcv, `methods.ts`, `restReadings.ts` | S-M | No |
| 14 | P1 | SoH display: give the band the same conservative hysteresis the alert has, add an explicit "at the replace threshold" state when the CI straddles 65%, show the derate band (55-79%) by default, and reconcile the two open SoH alerts. | Six band flips in three weeks; CI 64.6-66.1%; a critical alert open while the gauge reads "watch" [health-7]. | `estimation.ts` computeSoh, `alerts.ts`, `vehicle/[id].tsx`, `(tabs)/index.tsx` | S-M | **Decision** (Chris) |
| 15 | P1 | Get one reference CCA, conductance or load test of Lukesmobile's battery: fully charged, rested ≥ 4 h, temperature recorded. | The derate is the dominant uncertainty: 54.7-78.1% on the same resistance [health-7, health-10]. | Parts store / tester | 1 h | **Yes, physical** |
| 16 | P1 | Temperature curves: stop marking Arrhenius as primary and stop using it as the headline's range. Replace it with a stated empirical uncertainty rather than nothing, because it is usually the low edge. | CV 13.9% against 2.6% for CDR; Arrhenius is 7-14x too steep for board temperature [cranks-3, temperature-3, health-6]. | `methods.ts:399`, `estimation.ts` sohByArrhenius, `vehicle/[id].tsx:781`, `history.ts` | S | **Decision** (Chris; it reverses his 09-25 "show both") |
| 17 | P1 | One end-of-life trend function for both screens. Use all measurement-grade cranks for the battery (not a 30/40 window), within one capture version, on day means, fitted by OLS or Theil-Sen. Publish only when D.6 is met (≥ 10 cranks, ≥ 90 days) **and** slope/SE ≥ 2. Print months as a range from the slope CI and the derate band. Remove the two-point `r0PerDay` and the single-crank condemn test. Add a test where 4 cranks/day for 120 days reaches a projection. | Neither path can publish at 4.3 starts a day; the dr0 path would publish noise (SE about 66 %/yr) for cars under 2.9 starts a day [health-4, cranks-6]. | `estimation.ts` projectMonthsRemaining, `methods.ts` eolMethods, `vehicle/[id].tsx`, `store.ts` | M | No |
| 18 | P1 | Stamp each crank with firmware or capture version, in the local DB and in cloud `crank_events`. | The 0.29 step (about 5%) reads as +87 %/yr of ageing in a naive fit, and there is a second 0.27% r_int break at 0.31 [health-5, health verifier missed item]. | `src/db`, a Supabase migration | M | No (needs `supabase db push`) |
| 19 | P1 | Board SoH gate and `SAMPLES_LOST`: gate on the lost-sample count or where the loss falls, or drop bit 6. App: show "not evaluated by the board" instead of "No sharp rise reported". | 77 of 77 records since 0.29 carry the flag, so RinTrend has never been fed [health-3]. | `src/Estimate.h:256`, `src/main.cpp`; app `diagnostics.tsx:500-502` | S (app), S-M (firmware) | **Decision** (Chris + Luke) |
| 20 | P1 | `CURRENT_CLIPPED`: the app refuses it in `measurementRefusal` (as the firmware already does). Firmware seeds the clip test from the pre-trigger ring and fixes the backwards comment. | Peaks occur before the trigger on 84 of 84 cranks, so the flag is blind to a real clip [cranks-9]. | `estimation.ts`; `src/Sampler.cpp:596, :161` | S | Flash (Chris) |
| 21 | P1 | Text fixes. Change the `temperature_extreme` body to "engine bay at the monitor reached N °C", triggered on a sustained or lagged value. Replace "~40 min lag" with "follows engine-bay air within minutes; the battery lags by hours". | All 7 alerts fired on bay air (board 55-58.7 °C, lagged estimate 43.5-50.9 °C) [temperature-8, temperature-9]. | `alerts.ts`, `estimation.ts:1179`, `methods.ts:390` | S | **Decision** (alert trigger) |
| 22 | P1 | Reviewed cloud write: null `r_int` and `cca_est` for 733a #79-84 and 7402 #5-8, as was done for 7402 #1-3. | False records sit at 0.64-0.72 mΩ and 32-60 mΩ [cranks-2]. | Cloud `crank_events` | S | **Approval** (Chris) |
| 23 | P1 | Fix the in-app method table's truth: use V at 12 h, not the mean of everything after 12 h. | The current truth sits 37-91 mV low on long parks, so every method's error is overstated [ocv verifier missed item]. | `src/domain/ocvFit.ts` ocvEstimates | S | No |
| 24 | P2 | Battery-temperature estimate = 3-hour low-pass of board temperature, labelled as an estimate. Validate it against a battery-case probe before it feeds any graded figure. | R² 0.63 → 0.79; holdout RMSE 2.08 → 1.76% [temperature-2]. | New helper in `src/domain/`; firmware spare byte if the board carries it | M | Probe (see Section 8) |
| 25 | P2 | Winter grading. While the board is below 25 °C, grade health only from thermally settled cold starts (board within 5 °C of the lagged estimate), or fit ln R jointly on lagged temperature, v_rest and time. Add a soaked-start class for the trend. | The winter bias pushes SoH low (median 1.5-2.5%, up to 8-11%); soaked starts read 4.8% above restarts [temperature-5, cranks-4]. | `estimation.ts` (admission, projectMonthsRemaining) | M | No |
| 26 | P2 | Rest-clock definitions, for Chris to decide, never as silent changes: (a) a wake pause of < 15 min and < 2 A, which reads 2.5-9 points higher, so only with #13; (b) start the rest clock after the last shutdown step (~30 min); (c) a slope-based anchor rule once the tempco is known. | [ocv-8, ocv verifier missed item, ocv-3] | `CarState.h`/`main.cpp`, `ocvEma.ts`, `restReadings.ts` | M | **Decision** (Chris) |
| 27 | P2 | Persist OCV readings in NVS (known follow-up #2). | 33% of estimator reads held no reading [ocv-1]. | Firmware `main.cpp` RawState persistence | S-M | Flash (Chris) |
| 28 | P2 | Spare-byte wire additions: lost-sample count, pre-crank amps, seconds since anchor, reboot reason. Update both sides of the contract and the vector tests. | Lets both sides weigh `SAMPLES_LOST`, matches the board's pre-current dI (≤ 0.64%), and drives the SoC uncertainty band [cranks-8, cranks-10, coulomb-10]. | `contract.ts`, `lib/Ble/src/Ble.cpp`, vectors | M | Flash (Chris) |
| 29 | P2 | Add a `reference_at_install` battery field, separate from `baseline_resistance`. Report ΔR% since monitoring began, with a CI. Re-base the history once the replacement battery calibrates the derate. | [health-10] | `src/db`, `store.ts`, `estimation.ts` | M | No |
| 30 | P2 | Dedupe interleaved sample streams on ingest. | Two streams during the 10-18 burst; 61 samples more than 3 °C off on 09-29..10-02 [cranks/temperature verifiers]. | App sync / repository | S | No |

### Needs Chris / Luke: short list
1. Power-cycle the board and read the temperature sensor's configuration (#1).
2. Zero the current channel with the cable off the busbar, then take a clamp-meter reading of the parked draw (#7). Later, set `cal itc` (#9).
3. DMM comparison and `cal volts` (#8).
4. A reference CCA or conductance test of the battery (#15).
5. Decisions: SoH band hysteresis and the "at threshold" state (#14), the Arrhenius presentation (#16), the `SAMPLES_LOST` gate (#19), the temperature-alert trigger (#21), the rest-clock definitions (#26).
6. Approve the cloud write nulling the false-crank resistances (#22).
7. ~~Ask Luke what happened at the car at 21:52 CDT on 10-17.~~ Answered: a temporary ground test (S- -> battery negative, then back to S-). See 4.2.
8. Review and flash the firmware PRs (#2, #10, #11, #12, #20).
9. Publish an OTA once #3-#6 land, since today's merged history charts should not reach phones as they are.

---

## 8. Data we should start collecting

**Physical measurements (each settles a specific open question):**
- **Clamp-meter parked draw** after the zero, more than 1 h after key-off. This settles whether the implied 0.055-0.13 A parked loss is real draw, and helps separate drain from relaxation and self-discharge. About 1 hour. [coulomb-3, ocv-4]
- **DMM terminal voltage** at the start and end of one 48-72 h park. This calibrates the voltage channel and checks its temperature behaviour. [coulomb-3, ocv-9]
- **Battery-case temperature:** an insulated thermocouple or DS18B20 taped to the case, or IR spot readings at each start, for about 2 weeks. Aim for ≥ 20 paired readings, including ≥ 5 hot restarts and ≥ 5 cold starts. Accept the lagged estimate if its RMS error is under 3 °C, and refit τ (currently bounded only to 2-8 h). The same data would pin the OCV tempco magnitude, which today could be anywhere from about 1 to 9 mV/°C. The V2 external-sensor header is the permanent fix. [temperature-2, ocv-5, temperature-11]
- **A reference thermometer beside the board** for 2-3 parked nights, to size the board's self-heating against trapped-air heating (median 2.7 °C, range 0-9). [temperature-10]
- **A reference CCA or conductance test** of the current battery. When it is replaced, **the new battery's first gated cranks**, which calibrate the derate for this car and wiring. [health-10]
- **A controlled capacity test** after the zero: rest ≥ 12 h, apply a ~10 A load (headlights plus blower) for about 1.5 h (about 15 Ah), measured by the zeroed channel and a clamp meter, then rest ≥ 12 h. Capacity = Ah / ΔSoC_OCV, to about ±7%. Do it once warm and once with the board below 10 °C. [coulomb-8]

**Field data to accumulate (once the temperature sensor is fixed):**
- **Two weeks of parks after the zero**, spanning 15-45 °C board temperature, to fit the offset tempco. [coulomb-2]
- **Two or three parks of 36 h or more after the zero**, to split the late OCV fall into drain and relaxation (drain in mV = Ah × about 16 mV/Ah). [ocv-4]
- **≥ 20 cold starts with the board below 10 °C** (roughly late November to February), and about 30 more soaked starts across a ≥ 15 °C spread between 0 and 20 °C. These validate or refit the CDR curve's 0-25 °C segment and give a soaked-start temperature coefficient. About 4-6 weeks at the current rate of about one soaked start a day. [temperature-6, cranks-5]
- **5-10 matched rest-drive-rest pairs** (settled direct readings at the same time since the last drive and similar board temperature, using the firmware's trip accumulators), spread across SoC bands below 80% and above 90%, for charge efficiency. That is 4-8 weeks after the zero. [coulomb-9]
- **About 66-83 days of clean cranks** for a 10 %/yr trend (Section 6.4), counted only from when the sensor works.
- **Optional, for the Falcon comparison:** one or two starts from a charged battery (rested ≥ 12.4 V) on a zeroed board. Its data stops at 10-02 and its cranks at 09-27. [cranks-11, health-13]

**Data the system should record that it doesn't today:**
- Firmware or capture version on every crank row (#18).
- Lost-sample count and pre-crank amps on the wire (#28).
- Seconds since the SoC anchor, so the counter's age is visible and its uncertainty can grow (#28, #4).
- Reboot reason recorded alongside crank, SoC and temperature anomalies (see firmware `docs/RESET_INVESTIGATION_2026-10-01.md`).
- A temperature-fault flag, distinct from `TEMP_VALID` (#2).
- OCV readings kept across restarts (#27).

---

## Appendix A: corrections to the brief and to stale docs

- **Gains are not null.** They are populated on 599 of 611 reads, with one update (band-3 charge 0.88 → 0.848). [coulomb-4]
- **The car doesn't wake every ~2 h.** Wake-ups come at +5.0, +7.0 and +9.5 h after key-off, and the 12-hour tier fired 6 times, contrary to OPEN_WORK. [ocv-8]
- **The board's "12-hour" readings are 17-22 h after engine stop.** [ocv-3]
- **The 19.6 °C minimum in the brief is the stuck value.** The coldest valid crank was 21.25 °C. [temperature-6]
- **The Falcon was zeroed on a bench with no battery.** It reports `zeroed` = true on 17 of 18 reads, so "never zeroed" applies only to 733a, and its parked-draw figures are not parked draws. [coulomb-2, ocv verifier missed item]
- **The firmware already has an offset tempco** (`cal itc`, off by default). OPEN_WORK R5's "unbuilt" is stale. [coulomb-2]
- **The R3 log anchors are live in the SoH path** (since build 48). Any cloud-only replay misstates which cranks the app admits. [cranks-4, cranks-10, health-1]
- **The Falcon's OCV is 29-38% on the app's own curve**, not 53-64%. The `MIN_SOC_FOR_SOH` comment in `estimation.ts` ("about 45% and 48%") is stale too. [ocv-10, health-13]
- **`history.ts` on main** (header lines 20-25, caption line 145) states a firmware behaviour that this data contradicts (#4).

## Appendix B: open questions (not established by this data)

- Why the temperature sensor froze: a sensor-side register freeze or a failing I2C read. #1 and #2 settle it.
- What happened at 10-18 02:52Z: the boot, the +1200 A rail, the 36-69 °C temperature spikes, and the watchdog reset at 02:56:44Z.
- Whether the implied 0.055-0.13 A parked loss is real draw, high self-discharge, or relaxation.
- The magnitude of the OCV tempco (about 1-9 mV/°C apparent) and of the battery's thermal lag (2-8 h).
- The cause of the 0.29 capture step (R7). OPEN_WORK says it needs lost-sample counts from serial.
- Whether the CDR curve's 0-25 °C segment holds for this battery.
- The verifiers' port of the app's R3 log anchors is approximate. It reproduces the phone's 10-08 alert exactly, but marginal rests could differ.

## Appendix C: where the work is

Everything lived under the analysis job's artifacts folder (`analysis/`, not committed):
- `coulomb/`, `coulomb-verify/`
- `ocv/`, `ocv-verify/`, `ocv-verify-b/`
- `cranks/`, `cranks-verify/`, `verify-cranks/`
- `temperature/`, `temperature-verify/`, `verify-temperature/`
- `health/`, `health-verify/`, `health-verify2/` (`soh_replay.js` runs `origin/main`'s own `computeSoh`)

All data came from read-only `bb-read` GETs. Nothing was written to either repository or to the database.
