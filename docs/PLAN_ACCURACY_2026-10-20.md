# Accuracy plan: resting voltage, state of charge, coulomb counting, state of health and cranks

**Date:** 2026-10-20.
**Status:** plan, with the critic's amendments in section 14 (binding). Execution started 2026-10-20 on app branch `cc/20261020-accuracy-plan` and firmware branch `feat/accuracy-0.34`.
**Asked for by:** Chris, 2026-10-20 (OPEN_WORK E4).

**Baseline:**
- App: main `5fb267f` (JS build 58, not published).
- Firmware: main `6a53eb0` (0.32.0).
- PR #31 (0.33.0, stuck-temperature detector) and PR #29 (GPIO27 LDO enable) are open.

**Inputs:**
- `docs/DATA_REVIEW_2026-10-20.md`.
- The OCV-predictor and coulomb study (job artifact `analysis2/`), including its critic's gaps.
- The algorithm map (`plan-map/MAP.json`), including its critic's gaps.
- Five domain designs, integrated here:
  - resting voltage / OCV;
  - SoC and coulomb counting;
  - SoH, end of life and cranks;
  - temperature, calibration and data quality;
  - presentation and the validation harness.

**Package naming.** Package IDs are `B<batch>.<n>`. Where a package absorbs a domain design's package, that design's ID is given in brackets: OCV-n, SOC-n, SOH-n, TEM-n, PRE-n. Those IDs refer to the domain designs, and section 13 carries a cross-reference.

---

## 0. Contents

1. The rules every package obeys
2. What the data says (the numbers this plan rests on)
3. How the five designs were merged: conflicts and resolutions
4. Shared allocations: wire bits, data-quality flags, capture revisions, schema, the uncertainty numbers
5. Build batches and file ownership
6. Work packages (batch 0 to batch 5)
7. Rejected and deferred proposals
8. Procedures for Chris and Luke
9. What only new data can confirm
10. What the screens will say on 733a
11. Release sequence and "Needs Chris"
12. Decisions, with recommendations
13. Cross-reference: domain-design ID to package

---

## 1. The rules every package obeys

- **Never loosen.** Do not widen a qualifier, loosen a guard, or publish an unguarded number. The guards include:
  - `looksLikeRelaxation` and the CDR window guard;
  - `isMeasurementGrade` / `measurementRefusal`;
  - the 70 % SoC gate;
  - the frozen-temperature refusal;
  - the firmware SoH gate.

  Every package below tightens, labels, or holds a published value unchanged. The guard ratchet (B0.1) fails the gate when any guard constant moves in the loosening direction. Section 7 lists what was rejected for loosening.
- **Show competing methods; do not pick silently.** Competing methods appear side by side and labelled: CDR next to Arrhenius, the 6-hour projection next to the measured 12-hour value, raw next to 25 °C, the board's count next to the phone's.
- **Change the wire contract only in spare capacity.** Changes use spare bits and bytes only. No offset moves and no frame grows. The app decodes every new field before any firmware sends it. Each firmware packer change adds a firmware-emitted vector to `__tests__/fixtures/firmware_vectors.json` and the identical literal to `test/wire_vectors.cpp`.
- **Pin every numeric claim to real data.** Each pin is labelled as either:
  - an *in-sample regression pin*, which guards against drift; or
  - *evidence*: leave-one-out, time-ordered, or cross-board.

  Only evidence rows may be quoted as accuracy.
- **No OTA, no firmware merge, until the whole batch is built and tested.**
  - Firmware stacks on PR #31 in one branch, `feat/accuracy-0.34`, as one commit per package.
  - App work happens on branches.
  - Release order is in section 11.
- **Universality comes from how things are built.** The data cannot supply it. It rests on:
  - every figure scaled by the battery's own ratings and chemistry table;
  - offsets in physical units, divided by the reported shunt;
  - constants with cited provenance;
  - the cross-board (Falcon) checks;
  - synthetic perturbation over CCA 300-1000, Ah 35-100, flooded/AGM/EFB and -20..60 °C.

  Section 9 says plainly what only new batteries and winter data can confirm.

---

## 2. What the data says

**The data set.** Two batteries, both flooded 640 CCA / 50 Ah:
- 733a "Lukesmobile": 2015 Camry, 2023 battery, data 09-29..10-20.
- 7402 "Falcon": 2021 battery, data 09-25..10-02. Its clock is unreliable.

The board temperature has never been below about 15 °C. The minimum was 16.13 °C, while driving. The coldest valid crank was at 21.25 °C. The car is driven almost daily, so there are few long rests.

**Resting voltage (OCV)**
- **The voltage is still falling when the app calls it settled.** V(H) minus V(12 h after the engine stopped), over 13 primary rests:

  | Time after stop | V(H) − V(12 h) |
  |---|---|
  | 65 min | 122-245 mV |
  | 4 h | 78.5-164.5 mV |
  | 6 h | 55-111 mV |
  | 8 h | 34-73 mV |
  | 10 h | 12-41 mV |
  | 11 h | 5.5-18 mV |

  It falls a further 14/45/71 mV from 12 to 24 h, and 72/106/148 mV at 25 °C from 12 to 36 h (3 parks). Meanwhile `SETTLED_REST_S` = 4 h gives "Confirmed", and that path is live through the `refreshFleet` seed.
- **The CDR window guard is right on this car.**
  - Of 96 quiet stretches of 65 min or more, 12 were published and 84 refused (61 not-slowing, 12 first-step, 8 speeding-up, 3 turned).
  - 35 of 37 post-drive stretches were refused.
  - The refused values read 130-397 mV above V(12 h).
- **The board's TrueRested reading is late and lower.** It arrives 17.2-21.7 h after the stop, because each wake restarts the board's rest clock. It then reads 20-62 mV below V(12 h after stop).
- **The comparison panel's truth is wrong.** "Measured after 12 hours" reads 10.3-102.7 mV below V(12 h). *(B5.3: the range mixes two spaces: +9.5 to +91.0 mV at 25 °C (n 10), +11.5 to +102.7 mV raw (n 12), `ocv.backtest.test.ts`.)*
- **The 6-hour EMA-slope projection is accurate but has a guard hole.**
  - Accuracy: 8.7 mV RMS [5.6-11.4], bias -5.4 mV, n = 10.
  - The hole: a late pause gets through. With the +5 h wake moved, 110 of 170 cases are accepted, with a worst error of 47 mV.
- **The voltage channel has never been checked against a meter.** `v_gain_ppm` is 0 on all 86 reads. That leaves ±31-63 mV, or ±4-8 SoC points.
- **The OCV tempco is not pinned.**
  - Value used: 1.3 mV/°C.
  - Late-park fits: 2.0-4.3 mV/°C.
  - Board-air fits: 1-9 mV/°C, confounded by the lag between board and battery.

**State of charge and coulomb counting**
- **The current channel has never been zeroed.**
  - The parked offset follows board temperature: -468 + 11.0 mA/°C (r = 0.951, n = 272 h, slope CI 10.2-11.8).
  - The Falcon gives -371 + 9.4 mA/°C, so this is a property of the design, not of one board.
- **The published count has shown no skill against the 12-hour truths.**

  | Score against the 12-hour truths | Value |
  |---|---|
  | Published count | RMS 5.90, mean +1.92 points (n = 13) |
  | Running mean of earlier truths | 4.52 (n = 12) |
  | Paired difference | +1.55 [-1.6, +4.7] |
  | Replay with the rail fault removed | 9.1 |

  No alternative counter beats the baseline.
- **The 10-18 ground test was counted as charge.** It pinned +1200 A for 21-24 s, which was integrated as +11.9 points and held for 38 h.
- **Learning has not worked.** `learn()` made one update in 21 days, and that update was an artefact. Charge efficiency cannot be identified from this data (1.53 ± 0.62).
- **The phone's "Confirmed" reads high.**
  - At 4 h it reads +6.5 points high (0..+12.2).
  - Seeds carry `rested_s` across a reconnect, so the first quiet frame after a drive can be anchored as Confirmed.
- **Some figures never count disconnected time.** The headline Charge is the phone integrator, which does not count while the phone is disconnected.

**State of health, end of life and cranks**
- **Crank resistance repeats well.**
  - Back-to-back repeatability over 17 pairs: median 1.16 %, worst 3.3 %.
  - Coefficient of variation over 68 admitted cranks: raw 3.18 %, CDR 2.48 %, Arrhenius 13.65 %.
  - On 15 starts after 8 h or more of rest, Arrhenius is still 11.5-11.9 % against 2.0-2.4 % for the CDR curve.
- **The health label sits on the 65 % line.**
  - It changed band 5 times in 91 updates.
  - The bootstrap CI of the median is 64.6-66.1 %.
  - The CCA derate alone moves the percentage across 55-79 %.
- **The ground test produced six false crank records.** Records #79-84 at +1200 A pass the sign-blind firmware CrankGate. The app refuses them only later, as NO_START.
- **End of life cannot be published.** Day means give +51.8 ± 34.6 %/yr (t = 1.49, 14 days).
- **Capture versions are not recorded.** The 0.29 capture change is a step of +2.9 ± 0.7 % (model) or +4.6-5 % (review).

**Temperature, calibration and data quality**
- **733a's temperature sensor is frozen.** It has read 19.625 °C since 10-18 11:08:16Z (board clock), which is 11:12:37Z true time. There are 10,968 rows, all flagged TEMP_VALID.
- **Known faults are recorded only in an analysis folder.** The app stores none of them:
  - the frozen temperature and its 41.25 °C lead-up spike;
  - 2 rail rows;
  - the boot burst;
  - the +261 s clock shift;
  - interleaved streams;
  - the Falcon's bench rows;
  - the ground test.
- **Board temperature is engine-bay air, not the battery.** At cranks less than 0.5 h after a drive it reads a median +6.8 °C above a 3-hour low-pass of itself.

---

## 3. How the five designs were merged

| # | Conflict | Resolution |
|---|---|---|
| 1 | **Three qualifier schemes.** OCV time ladder; SoC band with 12/25/50-point thresholds; presentation bars of 3/6/15/30 points. | **One core (`qualifier.ts`).** Tier = the lower of (bar tier on the larger half-width) and every cap's ceiling. The OCV ladder becomes caps, the SoC band becomes terms, and the bars are 3/6/15/30 points, the strictest. D1, D2. |
| 2 | **Three uncertainty catalogues.** OCV used root-sum-square, SoC a linear sum, the temperature design physical units. | **One `bands.ts`.** Where designs differ, each term takes the most conservative magnitude. Combination: GUM root-sum-square across independent groups, linear sum inside a correlated group (relaxation to 12 h plus beyond 12 h; time-integrated offset). If a real-data or synthetic coverage bar fails, that quantity falls back to a fully linear sum. D1. |
| 3 | **Three settling bounds.** 25 mV/h rate bound; 1.25 × max(EMA − V12) table; SoH step table. | **One `settlingBoundV(h)`** = the maximum of the rate bound and the table (knots in 4.5). Per battery it only adapts upward. It is used everywhere, including the SoH gate. D25. |
| 4 | **What a percentage from a resting voltage claims.** "12 h = Good" against the equilibrium state of charge. | **Equilibrium (strict).** A one-sided "beyond 12 h" term of 161 mV stays unresolved until it is re-derived after the zero. D3. |
| 5 | **RawState byte 2 bit 5 was claimed three times** (OCV-6, SOC-2, TEM-2). | OCV-6 and TEM-2 are the same flag, merged as `OCV_UNANCHORED` (bit 5) to cover every reason a reading did not anchor. `CURRENT_REFUSED` takes bit 6. Anchor-age presence uses age code 0, so it needs no bit. Bit 7 stays as the last spare. Table 4.1. |
| 6 | **Config byte 28 bits 3-4 and bytes 36-37** (SOC-5 against TEM-7). | Merged allocation in table 4.1: itc in units of 0.1 count/°C, `ITC_REPORTED` presence bit, `SHUNT_VERIFIED`, `ZERO_FORCED`, `SELF_CURRENT_SET`. |
| 7 | **Crank flag bits 12-15** (SOH-4 lost-sample class against TEM-8 capture revision). | `REST_8H` bit 7, `CAPTURE_REV` bits 8-11 (TEM-8's numbering), `LOST_LOG2` bits 12-15. SOH-4's `fw_at_sync` column is rejected because it mislabels cranks captured before an OTA and synced after it. |
| 8 | **`main.cpp` anchor block** (OCV-6, SOC-3, TEM-2 firmware, SOC-4). | One firmware package, B2.6 FW-ANCHOR. |
| 9 | **Fault windows** (`faultWindows.ts`, `dataQuality.ts`, fixture flags). | One store and one bit table (`dataQuality.ts`, 4.2). Fixtures carry the same annotations. GROUND_TEST takes the widest window proposed. |
| 10 | **Six overlapping real-data fixture files.** | One compact canonical fixture per device (`bbfx`), with derived views in `test-support/`. Small sha-pinned shared vectors exist only where the firmware needs literals. |
| 11 | **Current-offset band.** 0.2 A; 37.5 µV + 1.2 µV/°C; a two-board envelope. | **37.5 µV + 1.2 µV/°C** on the two boards in the fit; it scales with the shunt, but the 1.2 µV/°C is a two-board data-fit (C10), so other boards take the datasheet envelope and the cap `outside-validated-domain`. Merging was gated on checking the ADC offset against SBASAE7 (B1.5: ±175 µV is a typical; no maximum is published). Zeroed floors stay conservative until measured. D23. |
| 12 | **OCV tempco.** 0.6-1.8; 1.0-4.3 with a lag gap; [0, 4.3] with a gap box. | Point value 1.3 mV/°C unchanged. Uncertainty box K ∈ [0, 4.3] mV/°C, crossed with a battery-board gap box that depends on time since the stop. The lagged estimate never narrows it. D24. |
| 13 | **Health interval.** SOH-8 keeps the derate outside the interval; PRE-4 puts it inside. | **Both, with different jobs.** The precision interval (rank interval) drives band state and alerts. The full interval (with derate) drives the displayed range, tier and label. D12. |
| 14 | **SoH-gate anchor correction.** SOH-5 compares charges with a step table; OCV-7 compares volts with a slide bound. | SOH-5's comparison of charges at the anchor's own temperature, with the single settling bound. |
| 15 | **End of life.** PRE-2's months-from-slope against SOH-11's `wearTrend`. | `wearTrend` computes the range. The qualifier decides whether it is shown: withheld when hi/lo > 10 or open-ended. |
| 16 | **Parked draw.** SOC-5's 5 °C cap against TEM-5's interval verdict. | TEM-5's interval verdict. It is derived from the band and is at least as strict. |
| 17 | **Offset-measuring console command:** `zero check` against `zero measure`. | `zero measure [n=1024]`. It stores nothing. |
| 18 | **Phone seeds and phone OCV rows.** OCV-1 seeds from 65 min or 4-12 h; SOC-7 refuses below 12 h. The live row at 4 h against 12 h. | SOC-7: no seed below 12 h. OCV-10: a phone row only after 12 h of quiet the phone itself observed. |
| 19 | **Alert gates.** PRE-3 leaves them unchanged; SOC-6 adds W ≤ 25; SOH-10 adds a "threshold" raise. | SoH: SOH-10, which only adds raises. SoC: threshold unchanged, W ≤ 25 rejected, verified by an alert replay against the 12-hour truths. D39. |
| 20 | **Data-quality bit numbering** (PRE-6 against TEM-1). | One table, 4.2. |
| 21 | **Where to put the meter probes** for `cal volts`: posts against the board's input points. | Calibrate at the board's own measurement points (its B+ input and the S- lug). Record the post reading as well. At rest the two must agree within 2 mV, otherwise suspect wiring drop. |
| 22 | **Capture revision of 0.34.0.** | Rev 4, because the crank temperature source changes (TEM-3). The app's resistance segment is shared with revs 2 and 3, subject to a check after flashing. |
| 23 | **Firmware file contention.** | One branch stacked on PR #31, one firmware package per batch. |
| 24 | **App file contention.** | Batch-0 mechanical seams (`estimation.ts`, `methods.ts`, `refreshFleet`, two test files), then one owner per contended file per batch (5.2). |
| 25 | **Where the harness lives.** | `test-support/`, outside `__tests__`, because jest-expo's default `testMatch` would run helper files as suites. No `package.json` change, to keep the expo fingerprint unchanged. |
| 26 | **Gaps no design covered** (MAP critic). | Added: <ul><li>the alternator-low current test, using the interval verdict (B4.4);</li><li>a cross-check of the board's `capacityAh` against the battery row (B3.2);</li><li>the `main.cpp` and `Soc.h` comments that disagree about NaN in the divisor (B2.6);</li><li>hourly-average `soc_avg` straddling anchors, labelled on the chart (B4.2).</li></ul> |

---

## 4. Shared allocations

### 4.1 Wire allocations

These are spare capacity only. No offset moves and no frame grows.

**RawState**

| Location | Today | Allocation | Package |
|---|---|---|---|
| Byte 1 bit 0 | `anchored` | Unchanged | — |
| Byte 1 bit 1 | Spare | Anchor kind: 1 = TrueRested (12 h), 0 = 65-minute result or restored from NVS | B2.6 |
| Byte 1 bits 2-7 | Spare | Anchor age code (see below) | B2.6 |
| Byte 2 bit 5 | Spare | `OCV_UNANCHORED`: the reading in `lastOcv*` did not re-anchor the counter, either because the temperature was invalid or because it was a 65-minute result while already anchored | B2.6 |
| Byte 2 bit 6 | Spare | `CURRENT_REFUSED`: current has been refused by the plausibility guard since the last anchor | B4.7 |
| Byte 2 bit 7 | Spare | Reserved. **This is the last free bit.** The next flag needs a RawState frame growth, app first. | — |

Anchor age code:
- 0 means not reported (older firmware, or unanchored).
- 1-31 means at most N hours.
- 32-62 means at most 31 + 4(N − 31) hours.
- 63 means 155 h or more, or unknown.

**Config**

| Location | Today | Allocation | Package |
|---|---|---|---|
| Byte 28 bit 3 | Spare | `SHUNT_VERIFIED`: set only by `cal shunt <ohm> --ref` | B3.6 |
| Byte 28 bit 4 | Spare | `ZERO_FORCED` | B3.6 |
| Byte 28 bit 5 | Spare | `SELF_CURRENT_SET` | B3.6 |
| Byte 28 bits 6-7 | Spare | Reserved | — |
| Byte 30 bit 2 | Spare | `ITC_REPORTED`: bytes 36-37 and byte 28 bits 3-5 are meaningful | B3.6 |
| Bytes 36-37 | Spare | int16 current-offset tempco (itc) in units of 0.1 count/°C. **These are the last Config spare bytes.** | B3.6 |

**Crank record**

| Location | Today | Allocation | Package |
|---|---|---|---|
| Flags bit 7 | Spare | `REST_8H`: 8 h or more since the engine last ran (clock synced) | B4.7 |
| Flags bits 8-11 | Spare | `CAPTURE_REV` (4.3) | B4.7 |
| Flags bits 12-15 | Spare | `LOST_LOG2`: 0 if no samples were lost, else min(15, 1 + floor(log2 lost)) | B4.7 |

**Decoding rule:** a bit is meaningful only on firmware 0.34.0 or later. The new `rawStateMeaning(firmware)` (B1.4) says which bits each version reports. Before that version, consumers use `null` ("not reported"), never `false`. This follows the pattern already used for TEMP_STUCK.

### 4.2 Data-quality kinds, bits and exclusion policy

There is one table, `DQ_POLICY` in `src/domain/dataQuality.ts`. It is used by:
- every algorithm (`excludedAt`);
- the export (`dq_flags` column);
- the fixtures;
- the harness.

| Bit | Kind | Excluded from (purposes) | Source today |
|---|---|---|---|
| 1 | TEMP_FROZEN | temperature | Detector (B1.6), plus a seeded 733a interval |
| 2 | TEMP_INVALID | temperature | Spike detector (B1.3): one row more than 5.0 °C from both neighbours within 130 s |
| 4 | RAIL | current, charge, crank_r | Detector: \|I\| ≥ 0.95 × full scale, not a crank (a crank means I < 0 and V < 10.5 V); a crank record with i_at_vmin ≥ +0.95 × full scale |
| 8 | CLOCK_SHIFTED | time (rows are re-timed with `params.offset_s`, never dropped) | Seeded (+261 s); detector in B4.6 |
| 16 | BOOT_BURST | temperature, current, charge, crank_r, ocv | Detector: [boot, boot + 360 s] after a WDT, PANIC or BROWNOUT reset |
| 32 | INTERLEAVED | time, temperature, current, charge, ocv | Seeded; detector in B4.6 |
| 64 | BENCH | every purpose | Seeded (7402 rows with V < 6 V) |
| 128 | MULTISTREAM_WINDOW | ocv, charge | Seeded |
| 256 | GROUND_TEST | current, charge, crank_r, trend_boundary | Seeded, provisional: [2026-10-18T02:50:00Z, 2026-10-20T05:00:00Z) |
| 512 | INSTALL_CHANGE | current, charge, crank_r, trend_boundary | Owner entry (Diagnostics, B4.3) |
| 1024 | TEMP_STUCK_REPORTED | temperature | Firmware 0.33+ RawFlag.TEMP_STUCK |
| 2048 | TEMP_ABSENT | temperature | No finite temperature for 30 min or more since a boot while volts are valid |
| 4096 | EARLY_FW_ERA | trend_boundary | Seeded: 733a before 2026-10-02T04:38:53Z |
| 8192 | CLOCK_UNRELIABLE | time, ocv, charge | Seeded: every 7402 car-period row |
| — | CALIBRATION_CHANGE (point) | trend_boundary | Detector: `device_calibration` read-to-read differences |
| — | CAPTURE_CHANGE (point) | trend_boundary | Detector: capture-revision boundaries (B3.3) |

**Purposes.** `temperature` means any temperature-normalised figure: R25, OCV-to-SoC, the capacity factor, tempco fits, temperature features. `trend_boundary` means fits must split there. Nothing is excluded for it.

**Rows are never deleted.** An annotation excludes rows for the purposes listed. Retracting an annotation sets `retracted_at`.

### 4.3 Capture revisions

| Rev | Firmware | Notes |
|---|---|---|
| 0 | — | Not stamped (older records) |
| 1 | Before 0.29.0 | |
| 2 | 0.29.0-0.30.x | The capture change: +2.9 to +5 % step in R |
| 3 | 0.31.0-0.33.x | The board's `r_int` subtracts the pre-crank current (+0.12-1.38 %) |
| 4 | 0.34.0 (first stamped) | The crank temperature now comes from the cached median (TEM-3) |

**When to bump.** `kCaptureRev` is bumped on any change to the trigger, the buckets, how v_rest / v_min / i_at_vmin are chosen, the `r_int` arithmetic, or the crank temperature source. This rule is written into the firmware's CLAUDE.md.

**Segments.** The app's own resistance (dV/|I| from zero) is used everywhere (B3.3).
- App resistance: `APP_R_SEGMENT` = {1: A, 2: B, 3: B, 4: C} (amendment C17; B5.3 corrected this line, which had 4: B). Rev 4 joins segment B only by a later code change citing a passing post-flash check: the median R25 of the first 10 rested starts falls inside the rev-3 rank interval.
- The board's `r_int`: each revision is its own segment.

**Unstamped records.** These take their revision from the firmware timeline (B3.3). A record inside the ambiguity window around an OTA gets `null` and is never pooled with known revisions.

### 4.4 Schema additions

These go in one local migration (v22) and one Supabase migration, `supabase/migrations/20261021000000_accuracy_batch.sql`. Both belong to B1.3. All new columns are nullable, nothing is backfilled in the cloud, and no stored value is rewritten.

| Table | Change | For |
|---|---|---|
| `data_annotations` (new, local and cloud) | id TEXT PK `${device_id}:${kind}:${from_s}`, device_id, kind, from_s, to_s, source CHECK ('detector','owner','analysis'), detector, detector_version, params JSON, note, retracted_at, created_at, updated_at; index (device_id, from_s). Cloud: owner_id plus RLS select/insert/update, **no delete policy**. | B1.3 |
| `temp_references` (new, local and cloud) | device_id, epoch_s, case_c, method TEXT, note | B3.5, B4.3 |
| `crank_events` | capture_rev INTEGER, capture_rev_source TEXT CHECK ('record','timeline') | B3.3 |
| `ocv_readings` | cloud: soc_method TEXT (local already has it); local and cloud: firmware TEXT | B3.2, B3.3 |
| `estimator_state` | cloud: flags INTEGER (local already has `flags`); local and cloud: anchor_byte INTEGER (raw RawState byte 1), firmware TEXT | B1.4, B3.2 |
| `device_calibration` | itc_counts_per_c REAL, shunt_verified BOOLEAN, zero_forced BOOLEAN, self_current_set BOOLEAN. All NULL means "not reported", never 0 or false. | B3.6, B4.3 |
| `batteries` | rated_cca_source TEXT CHECK ('label','user','catalog-midpoint','barcode-title'), rating_standard TEXT CHECK ('SAE','EN','DIN','JIS') | B3.3, B4.3 |
| `soc_state` (local; cloud mirror only if `cloudSchemaDrift` lists it as mirrored) | anchor_kind TEXT, anchor_epoch_s INTEGER, anchor_parked_s INTEGER, anchor_temp_c REAL, anchor_temp_valid INTEGER, anchor_volts_cal INTEGER | B3.2 |

**Repository functions.** B1.3 adds these to `src/db/index.ts`, so that no later batch touches that file except B4.6:
- `upsertAnnotation`, `listAnnotations`, `retractAnnotation`;
- `insertTempReference`, `listTempReferences`;
- `setCaptureRev(deviceId, seq, rev, source)`;
- read and write of the new `soc_state`, `estimator_state`, `device_calibration` and `batteries` columns.

`listCranksForBattery` already exists.

### 4.5 The uncertainty numbers everyone uses

These are defined once, in `src/domain/bands.ts` (B1.5), with provenance in `src/domain/provenance.ts`. The ratchet pins each one and fails if any moves in the loosening direction.

**Settling to 12 h.** A one-sided low term: the reading is high. Group `relaxation`.

`settlingBoundV(h)`, with h in hours since the engine stopped, linear between knots:

| h | 1.0833 | 2 | 4 | 6 | 8 | 10 | 11 | ≥ 12 |
|---|---|---|---|---|---|---|---|---|
| mV | 312 | 281 | 211 | 150 | 100 | 51 | 25 | 0 |

- **Where the knots come from.** Each knot is the larger of:
  - 1.25 × the maximum of (EMA(h) − V12) over 733a's 13 primary rests: 312, 281, 211, 142, 96 at 65 min, 2, 4, 6, 8 h. Leave-one-out coverage is 13/13 at every horizon; time-ordered coverage is 10, 10, 10, 9, 9 of 10.
  - the rate bound 25 mV/h × (12 − h). The worst observed slide rate was 22.4 mV/h, plus a 12 % margin.

  The 10 h and 11 h knots use 1.25 × the quiet-median maximum (41 and 18 mV), rounded up to the rate bound. B2.1 recomputes them on the EMA and may only raise them.
- **Special cases.** h < 1.0833 means "settling", and the percentage is withheld. If the stop time is unknown, 312 mV applies.
- **Per battery.** bound_b(h) = max(generic(h), 1.25 × that battery's own max(V_h − V12)). It is **never lowered**.

**Beyond 12 h.** A one-sided low term, group `relaxation`, 0.161 V, `resolved: false`.
- 161 = 1.25 × (148 − 19). 148 mV is the largest 12-to-36 h fall at 25 °C (3 parks). 19 mV is the drain of the industry-normal 0.05 A over 24 h.
- It adds the cap `unresolved-term`, so nothing can be Confirmed until the term is re-derived after the zero and at least two parks of 36 h or more.

**Voltage gain**

| State | Term |
|---|---|
| Uncalibrated | ±0.5 % × V, plus cap `uncalibrated-volts` |
| Calibrated (`voltsCalibrated`) | ±0.16 % × V |

The calibrated figure is a 4.5-digit DMM (±(0.05 % + 2 counts)) plus chain drift of up to 0.4 mV/°C over 30 °C. P4's two-temperature check may replace it with a measured value, in a code change that cites the measurement.

**EMA lag.** One-sided low, 3 mV, applied when the reading is the EMA.

**OCV tempco.** The point value stays 1.3 mV/°C. The uncertainty is the extreme of δ = K·(T_batt − 25) − 0.0013·(T_board − 25) over:
- K ∈ [0, 0.0043] V/°C;
- T_batt ∈ [T_board − 24, T_board + 8] less than 6 h after the stop, and [T_board − 10, T_board + 4] at 6 h or more.

A positive δ means the corrected value reads high, so it adds to the low side.

**Chemistry table.** Flooded 0, EFB ±30 mV, AGM ±50 mV, Gel ±50 mV.

**Current offset**, in amps. R is the reported shunt in ohms; with no shunt reported, 100 µΩ is used and the cap `unverified-shunt` is added.

| State | Offset band |
|---|---|
| Unzeroed | (37.5 µV + 1.2 µV/°C × \|T − 25\|) / R |
| Zeroed, no itc | (5.0 µV + 1.2 µV/°C × \|T − T0\|) / R |
| Zeroed with itc | (5.0 µV + 0.24 µV/°C × \|T − T0\|) / R |
| Temperature invalid | \|ΔT\| := 35 |
| T0 unknown | Unzeroed formula |

- **Where 37.5 µV comes from.** The MAX40056's 20 µV maximum, plus the ADS131M02's 175 µV offset at its input divided by the amplifier gain of 10. **The 175 µV must be confirmed against SBASAE7 before merge.** If the datasheet maximum differs, use it.
- **1.2 µV/°C** is the upper CI of 733a's field slope. At 100 µΩ that is 12 mA/°C.
- **5.0 µV (50 mA)** is the zeroed floor until the post-zero clamp check measures it.
- **0.24** is the 20 % residual left after the tempco correction.

**Counter terms**
- **Self-current:** one-sided, the count reads high, 0.030 A × hours until measured; ±0.003 A afterwards.
- **Current gain:** an assumption of 3 % of throughput, 2 % once `SHUNT_VERIFIED`. It adds the cap `unverified-shunt` until then.
- **Charge efficiency:** ±0.10 × charge Ah.
- **Capacity:**
  - rated capacity: true capacity ∈ [0.60, 1.05] × rated;
  - capacity taken as CCA/10: [0.5, 1.5], plus cap `capacity-from-cca`;
  - no rating: cap `no-rating`, and the figure is withheld.
- **Cold capacity:** 0.5 × (1 − capacityFactor(T_min)) × \|ΔSoC\|.

**Crank resistance terms**
- Repeatability: σ 1.22 %, from the 17-pair median of 1.16 %.
- Condition: σ 2.36 %.
- Shunt: unbounded, so the cap `unverified-shunt` applies.
- Implied CCA range: 5.4 × d / R25 for d ∈ [0.35, 0.50].

**Health terms**
- Precision: the rank interval of the median of 10 rested starts, with a per-crank cold-curve width u_i = 0 at 21 °C or warmer, else 0.5 × (cdrTempFactor(T)/cdrTempFactor(21) − 1).
- Derate (rated basis): lo = v × (1 − 0.35/0.42), hi = v × (0.50/0.42 − 1).
- Temperature curve: ±0.024 × v.
- Catalogue-midpoint rating: ±(ccaMax − ccaMin)/(ccaMax + ccaMin) × v.

---

## 5. Build batches and file ownership

### 5.1 Batches

The packages in a batch can be built in parallel. Where two packages in the same batch share an interface, the plan gives that interface, and the merge order is stated. A batch starts only when the batch before it is merged to the batch integration branch (`cc/accuracy-batch`, app) and to `feat/accuracy-0.34` (firmware). Nothing is merged to `main` until section 11.

| Batch | Purpose | Packages |
|---|---|---|
| **0** | Gate and seams | B0.1 RATCHET, B0.2 SEAMS |
| **1** | Foundations: fixtures, harness, data quality, wire decode, qualifier and bands, temperature validity | B1.1 FIXTURES, B1.2 HARNESS, B1.3 DQ-SCHEMA, B1.4 WIRE, B1.5 QUAL, B1.6 TEMPV, B1.7 TEXT, B1.8 FW-TEMP |
| **2** | Pin today's behaviour and record the baseline; firmware anchor policy | B2.1 BT-OCVSOC, B2.2 BT-SOH, B2.3 SYNTH, B2.4 SHARED-VEC, B2.5 BASELINE, B2.6 FW-ANCHOR |
| **3** | Algorithms (pure logic and their tests) | B3.1 ALG-OCV, B3.2 ALG-SOC, B3.3 ALG-SOH, B3.4 ALG-PARK, B3.5 ALG-TLAG, B3.6 FW-CAL |
| **4** | Surfaces, alerts, export, ingest; firmware sampler | B4.1 UI-VEHICLE, B4.2 UI-SECONDARY, B4.3 UI-DIAG, B4.4 ALERTS, B4.5 EXPORT, B4.6 INGEST-CLOCK, B4.7 FW-SAMPLER, B4.8 PERTURB |
| **5** | Ledger, firmware P2, batch report and release preparation | B5.1 LEDGER, B5.2 FW-LOG, B5.3 RELEASE-PREP |

**Status, 2026-10-21 (recorded by B5.3).** App: the merge commit of each package on `cc/20261020-accuracy-plan` (the batch integration branch the plan calls `cc/accuracy-batch`). Firmware: the package's last commit on `feat/accuracy-0.34` (unmerged, stacked on PR #31).

| Batch | Merged (app merge sha; firmware head) |
|---|---|
| 0 | B0.1 d562218; B0.2 5dbe408 |
| 1 | B1.1 b760eea; B1.2 909288a; B1.3 d339265; B1.4 6504663; B1.5 2dcfac3; B1.6 b576b79; B1.7 475f42f; B1.8 firmware 4350816 |
| 2 | B2.1 24b7b35; B2.2 7966bd3; B2.3 2406f78; B2.4 6b9c56b (firmware 9ca6c22); B2.5 349b78c; B2.6 727baec (firmware 3643d98) |
| 3 | B3.1 861cc01; B3.2 8091825; B3.3 4535035; B3.4 1cd3772; B3.5 9dea5e8; B3.6 fc70470 (firmware 15f882e) |
| 4 | B4.1 78720ab; B4.2 f46ea88; B4.3 bfd2142; B4.4 b220f53; B4.5 36b0368; B4.6 8f6ef93; B4.7 b50390c (firmware 803c44c); B4.8 9a12b74 |
| 5 | B5.1 a7164a6; B5.2 firmware 74abdf8 (no app change); B5.3 77ee570; B5.4 UI-FIXES 22638dc (added by the orchestrator after the Simulator check); firmware 2d9dee3 and c797d1c (PR #29 folded into 0.34.0) by the integrator. The procedural parts of B5.3 (report, preflights, PRs, JS_BUILD) are the session's. |

**Deviation recorded for B5.2 (amendment C9).** C9 says the snapshot restore sets `g_last_ocv_method` to the restored method. As built it does NOT: the anchor block compares the LIVE windows' result (`g_ocv.evaluate`) with `g_last_ocv_method`, and a restored reading never enters those windows, so the hazard C9 names (a restored method read as a change and re-anchoring from an hours-old reading) cannot occur through that path. Everything else in C9 is built: `g_ocv_unanchored = true`, no `ocvAnchorDecision` or `setSoc` on the restore, the ocvsnapshot vector and the mainwiring grep. The restore also ignores the snapshot's own "unanchored" flag and always sets the bit (B5.2 notes, deviation 1-2).

**Merge order inside a batch:**
- Batch 1: B1.1 → B1.2 → B1.3 → B1.6 → B1.7. B1.4, B1.5 and B1.8 can merge at any time.
- Batch 2: B2.1 and B2.2 before B2.5.
- Batch 3: B3.1 first, because it adds `MethodResult.qualified` in `methodsCore.ts`. B3.5 before B3.3. The rest in any order.
- Batch 4: B4.1 last, because it reconciles `screens.smoke.test.tsx`.

### 5.2 Who owns each contended file, batch by batch

No two packages in one batch edit the same file.

| File | B0 | B1 | B2 | B3 | B4 | B5 |
|---|---|---|---|---|---|---|
| `src/domain/estimation.ts` (barrel after B0.2) | B0.2 | — | — | — | — | — |
| `src/domain/socEstimation.ts` | B0.2 | B1.6 | — | B3.2 | — | — |
| `src/domain/sohEstimation.ts` | B0.2 | B1.6 (`impliedSocPct` only) | — | B3.3 | — | — |
| `src/domain/methods*.ts` | B0.2 | B1.7 (`methodsRest`) | — | B3.1 (`methodsRest`, `methodsCore`), B3.2 (`methodsSoc`), B3.3 (`methodsSoh`) | — | — |
| `src/state/store.ts` | B0.2 | B1.6 | — | B3.2 | B4.6 | — |
| `src/state/fleetHealth.ts` / `fleetCharge.ts` | B0.2 | — | — | B3.3 / B3.2 | — | — |
| `src/domain/restReadings.ts` | — | B1.6 | — | B3.1 | — | — |
| `src/domain/ocvFit.ts`, `ocvEma.ts` | — | B1.7 | — | B3.1 (`ocvFit`) | — | — |
| `src/domain/history.ts` | — | B1.6 | — | — | B4.2 | — |
| `src/domain/chemistry.ts` | — | B1.6 | — | B3.3 | — | — |
| `src/domain/frozenTemp.ts`, `src/lib/tempHealth.ts` | — | B1.6 | — | B3.3 (`tempHealth`) | B4.6 (`frozenTemp`) | — |
| `src/db/schema.ts`, `src/db/index.ts`, `src/lib/sync.ts` | — | B1.3 | — | — | B4.6 (`db/index` rollup only) | — |
| `src/lib/dq/index.ts` | — | B1.3 | — | B3.3 (one line) | B4.6 | — |
| `src/device/contract.ts`, `codec.ts` | — | B1.4 | — | — | — | — |
| `__tests__/contractVectors.test.ts`, `fixtures/firmware_vectors.json` | — | B1.4 | B2.6 | B3.6 | B4.7 | — |
| `src/domain/bands.ts`, `qualifier.ts`, `provenance.ts` | — | B1.5 | — | — | — | — |
| `src/app/vehicle/[id].tsx`, `(tabs)/index.tsx`, `src/ui/theme.ts` | — | — | — | — | B4.1 | — |
| `src/domain/alerts.ts` | — | — | — | — | B4.4 | — |
| `src/domain/exportBuilder.ts` | — | — | — | — | B4.5 | — |
| `src/app/diagnostics.tsx` | — | — | — | — | B4.3 | — |
| `__tests__/oneConstantPerQuantity.test.ts` | — | B1.6 | — | B3.4 | B4.1 | — |
| `__tests__/screens.smoke.test.tsx` | — | B1.7 | — | — | B4.1 | — |
| `__tests__/fixtures/guardRatchet.lock.json` | B0.1 | each package adds its own constants in its own PR. Entries are append-only, so these merges do not conflict. | | | | |
| Firmware `src/main.cpp` | — | — | B2.6 | — | B4.7 | B5.2 |
| Firmware `src/Sampler.cpp` | — | B1.8 | — | — | B4.7 | — |
| Firmware `src/Soc.h`, `SocStore.*` | — | — | B2.6 | — | B4.7 | B5.2 (`SocStore`) |
| Firmware `lib/Ble/src/BleWire.h` | — | — | B2.6 (`packRawState`) | B3.6 (`packConfig`) | — | — |
| Firmware `lib/Ble/src/Ble.cpp` | — | B1.8 | — | B3.6 | — | — |
| Firmware `src/AdcSense.cpp` | — | B1.8 | — | B3.6 | — | — |
| Firmware `src/Version.h` | — | B1.8 (sets 0.34.0) | — | — | — | — |

### 5.3 Dependency graph

| Package | Depends on |
|---|---|
| B0.1, B0.2 | Nothing |
| B1.1 | B0.2 |
| B1.2 | B1.1 |
| B1.3 | B0.2 |
| B1.4 | Nothing |
| B1.5 | B0.1 |
| B1.6 | B0.2, B1.3 |
| B1.7 | B1.6 |
| B1.8 | PR #31 branch |
| B2.1 | B1.1, B1.2, B1.5, B1.6 |
| B2.2 | B1.1, B1.2, B1.6 |
| B2.3 | B1.1 |
| B2.4 | B1.1 |
| B2.5 | B2.1, B2.2 |
| B2.6 | B1.4, B1.8 |
| B3.1 | B1.5, B1.6, B2.1, B2.5 |
| B3.2 | B1.4, B1.5, B1.6, B2.1, B2.3, B2.5, B2.6 |
| B3.3 | B1.3, B1.5, B1.6, B2.2, B2.5, B3.5 |
| B3.4 | B1.3, B1.5 |
| B3.5 | B1.3 |
| B3.6 | B2.6 |
| B4.1, B4.2 | B3.1-B3.5 |
| B4.3 | B1.3, B3.3, B3.5, B3.6 |
| B4.4 | B1.6, B3.2, B3.3, B3.4 |
| B4.5 | B1.3, B3.1-B3.5 |
| B4.6 | B1.3 |
| B4.7 | B3.2, B3.6 |
| B4.8 | B2.3, B3.1-B3.3 |
| B5.1 | B4.8 |
| B5.2 | B4.7 |
| B5.3 | Everything |

---

## 6. Work packages

Each package lists: problem, exact change, where each number comes from, how it holds across ratings and temperature, validation with acceptance thresholds, what it must refuse, wire and firmware impact, risk, and any decision.

The line numbers are at main `5fb267f`. After B0.2 they move, so packages name functions instead.

### Batch 0: gate and seams

#### B0.1 RATCHET: guard and threshold ratchet (PRE-12)

> **Amended by section 14:** C22.

**Layer:** app (tests). **Priority/effort:** P0, S.

**Files:**
- `__tests__/guardRatchet.test.ts` (new)
- `__tests__/fixtures/guardRatchet.lock.json` (new)

**Problem.** CLAUDE.md forbids loosening a guard, but nothing enforces it. A constant edit, with the test expectation edited beside it, passes the gate today. Examples: 0.70 → 0.75 decay cap, `MIN_SOC_FOR_SOH` 0.70 → 0.65, a tier bar 15 → 20.

**Change.**
- **Lock entry format:** `{id, module, export, value, looserIs: 'higher'|'lower'|'narrower'|'wider'|'removed'|'any-change', why}`.
  - `module` uses the barrel path (`src/domain/estimation`, `src/domain/methods`), so B0.2's split cannot break it.
- **The pure function.** `checkRatchet(lock, current)` returns a list of violations. The test resolves `current` from the live exports and asserts there are none. A tightening passes and prints "tighten the lock".
- **Initial entries**, at the values in main (the implementer reads each from source):
  - **CDR guard:**
    - minimum window step 4 mV (looser if lower);
    - settled-growth tolerance 0.5 mV (higher);
    - decay cap 0.70 (higher);
    - `OCV_MAX_TRAVEL_PAST_V2` 0.5 V (higher);
    - windows 5-25 / 25-45 / 45-65 min (any change);
    - `MIN_LOGGED_PER_WINDOW` 30 (lower).
  - **Rest:**
    - `REST.currentThresholdA` 0.5 (higher);
    - `REST.minSeconds` 1800 (lower);
    - `TRUE_REST_S` 43200 (any change);
    - `SETTLED_REST_S` 14400 (lower);
    - `OCV_EMA_TAU_S` (any change);
    - EMA wake-pause limits 180 s and 2 A (higher).
  - **SoH gate:**
    - `MIN_SOC_FOR_SOH` 0.70 (lower);
    - `MIN_REST_V` 11.0 (lower);
    - `CRANK_FLOOR_V` 9.6 (lower);
    - a snapshot of `measurementRefusal`'s reason list (removing a reason is looser).
  - **Frozen-temperature detector:**
    - `FROZEN_RUN_MIN_S` 7200 (higher);
    - `FROZEN_ENGINE_MIN_S` 600 (higher);
    - `SAME_TEMP_C` 0.02 (lower).
  - **SoH thresholds and minimums:**
    - `MIN_CRANKS_FOR_A_BAND` 3 (lower);
    - `MONTHS_REMAINING_MIN_CRANKS` 10 (lower);
    - `MONTHS_REMAINING_MIN_SPAN_DAYS` 90 (lower);
    - `SOH_REPLACE_BELOW` 0.65 (lower);
    - `SOH_WATCH_BELOW` 0.80 (lower).
  - **Alerts:** confidence gates 0.4 (SoH) and 0.5 (SoC) (any change).
  - **Bands and draw:**
    - `CCA_DERATE_PLAUSIBLE` {0.35, 0.50} (narrower);
    - `CRANK_R_UNCERTAINTY` 0.05 (lower);
    - `PARASITIC_*` 0.050 / 0.085 / 0.150 (any change).
  - **Verdict vectors.** `looksLikeRelaxation` and `isMeasurementGrade` verdicts on a pinned set of 40 inputs. Any refuse-to-accept flip fails. The set:
    - the 13 primary-rest window triples (from `ocvEmaRests_733a.json` and `rests_2026-10-02.json`);
    - 10 refused post-drive triples;
    - cranks #79-84;
    - frozen cranks #85-95;
    - the three Falcon low-charge cranks.
- **Later packages add their own constants in their own PR:** tier bars, cap ceilings, every band term, projection constants, the backtest acceptance thresholds.

**Validation.**
- A mutation self-test runs over each lock entry. Feeding `checkRatchet` the looser value must report a violation; the tighter value must pass.
- The live test passes at main.

**Refusals.** The test fails on loosening whatever other test edits come with it. Changing a lock value in the looser direction needs a separate commit whose message cites a decision recorded in OPEN_WORK.md. That is enforced by review.

**Wire/firmware.** None. An optional firmware mirror (`test/guardratchet_vectors.cpp` for `kSohRejectCflags`, CrankGate and OcvWindows constants) is added by B2.4.

**Risk.** Over-rigid by design.

---

#### B0.2 SEAMS: mechanical module split, no behaviour change

**Layer:** app. **Priority/effort:** P0, S.

**Files:**
- `src/domain/estimation.ts` (becomes a barrel)
- `src/domain/socEstimation.ts` (new), `src/domain/sohEstimation.ts` (new)
- `src/domain/methods.ts` (becomes a barrel)
- `src/domain/methodsCore.ts`, `methodsSoc.ts`, `methodsSoh.ts`, `methodsRest.ts` (new)
- `src/state/store.ts`
- `src/state/fleetHealth.ts` (new), `src/state/fleetCharge.ts` (new)
- `__tests__/estimation.test.ts` → `__tests__/socEstimation.test.ts` + `__tests__/sohEstimation.test.ts`
- `__tests__/methods.test.ts` → `__tests__/methodsSoc.test.ts` + `methodsSoh.test.ts` + `methodsRest.test.ts`

**Problem.** Without a split, every later batch would need two packages editing `estimation.ts` (1,484 lines: SoC at lines 1-469, crank/SoH/EOL at 470-1470), `methods.ts` and `refreshFleet`.

**Change.** Move code verbatim. Only imports change.
- **`estimation.ts`:**
  - lines 1-469, plus `shouldRecordOcv` and its helpers, go to `socEstimation.ts`;
  - lines 470-1470 go to `sohEstimation.ts`;
  - `estimation.ts` becomes `export * from './socEstimation'; export * from './sohEstimation';`;
  - a symbol both halves need lives in `socEstimation.ts`.
- **`methods.ts`:**
  - `MethodResult`, `fmtAge` and shared types go to `methodsCore.ts`;
  - `socMethods` goes to `methodsSoc.ts`;
  - `sohCdrLinearPct`, `sohMethods`, `eolMethods` and `tempMethods` go to `methodsSoh.ts`;
  - `ocvMethods` and `restVoltageMethods` go to `methodsRest.ts`;
  - `methods.ts` re-exports everything.
- **`refreshFleet`:**
  - the per-vehicle health block (cranks, `markFrozenTemps`, `qualifiedRestedAnchors`, `preCrankLogAnchors`, `computeSoh`, `provisionalSoh`) becomes `vehicleHealth(args)` in `fleetHealth.ts`;
  - the charge and seed block becomes `vehicleCharge(args)` in `fleetCharge.ts`;
  - both bodies move verbatim.
- **Test files** split by describe block, verbatim.

**Validation.**
- `npx tsc --noEmit && npx jest` pass with zero test expectations edited.
- The test count is the same before and after.
- `git diff --color-moved=zebra` shows only moved blocks and import lines.
- `node scripts/check-ota-runtime.mjs` reports the fingerprint unchanged.

**Refusals.** No renamed export, no logic edit.

**Risk.** An unbound identifier on a screen nobody opened. tsc catches import errors. Chris opens Home, Vehicle and Diagnostics at release.

---

### Batch 1: foundations

#### B1.1 FIXTURES: real-data fixture builder and loader (PRE-6, with the data parts of SOC-1 and SOH-0)

> **Amended by section 14:** C34.

**Layer:** app (tests and scripts). **Priority/effort:** P0, M.

**Files:**
- `scripts/backtest/build_dataset.py`, `scripts/backtest/test_build_dataset.py`, `scripts/backtest/pack_fixture.mjs` (new)
- `__tests__/fixtures/backtest/441d644f733a_20260929_20261020.bbfx.json.gz`
- `__tests__/fixtures/backtest/<7402 id>_20260925_20261002.bbfx.json.gz`
- `__tests__/fixtures/backtest/MANIFEST.json`
- `test-support/backtest/types.ts`, `test-support/backtest/load.ts` (new)
- `__tests__/backtest/fixtureIntegrity.test.ts`, `__tests__/backtestFixtureBudget.test.ts`

**Problem.** No test replays the real data. The suite holds 3 rests, 1 crank fixture and 1 frozen slice. The 87k-row series, 105 crank records, 90 waveforms, 811 estimator reads and the fault intervals exist only in `analysis2/dataset`.

**Change.**
- **`build_dataset.py`**, run with `python3 -I`. It is a committed port of `analysis2/dataset/scripts/build.py`:
  - stream tracker;
  - CLOCK_SHIFTED +261 s;
  - freeze, rail, boot-burst, interleave and spike detection;
  - the rest definitions behind `rests.json`.

  Input is either a directory of raw `bb-read` GET results (owner_id stripped), or an extracted in-app export. The export is preferred, per CLAUDE.md: it needs no database token.
- **`pack_fixture.mjs`** writes gzip-9 `bbfx/1` files with these sections:
  - **header:** device, battery {id, chemistry, rated_cca, rated_ah, installed_at}, vehicle, source, pulled_at, period, row_counts, sha256_rows;
  - **samples:** columnar, delta-encoded integers:
    - t (s);
    - v (mV, null-aware);
    - i (0.1 A);
    - T (1/16 °C; null when not a measurement);
    - soc (‰, run-length);
    - dq (bits from 4.2, run-length);
  - **cranks:** every `crank_events` field plus `ctx`:
    - epochTrueS, firmware, captureRev (from the timeline);
    - tempFrozen, railFault, groundTest;
    - hSinceEngine: hours since the last row at 13.2 V or above in [t − 30 h, t − 120 s];
    - preQuietV: median of quiet rows in [t − 660, t − 60] s;
    - soaked (6 h or more), rested8h (8 h or more), pairId (back-to-back, 20 min or less apart);
  - **waveforms:** trimmed to [trigger − 50 ms, trigger + 500 ms] at full rate;
  - **estimator reads**, **calibration reads**, **ocvReadings**;
  - **annotations:** from `faults.json`, plus GROUND_TEST [2026-10-18T02:50:00Z, 2026-10-20T05:00:00Z).
- **Never packed:** locations, GPX, owner_id, email, and the simulator devices `aabbcc010203` and `441d645096ae`.
- **One file per device per pull**, 31 days or less. A new pull adds a file and never rewrites an old one.
- **Interface for B1.2,** in `types.ts`:

```ts
export interface Fixture {
  header: { format: 'bbfx/1'; device: string;
    battery: { id: string; chemistry: Chemistry; rated_cca: number; rated_ah: number; installed_at: number | null };
    vehicle: { make_model_year: string }; period: { from_s: number; to_s: number };
    source: 'bb-read' | 'export'; pulled_at: string; row_counts: Record<string, number>; sha256_rows: string };
  samples: { epoch_s: number; volts: number | null; amps: number | null; temp_c: number | null; soc: number | null; dq: number }[];
  cranks: (CrankEvent & { ctx: CrankCtx })[];
  waveforms: { seq: number; tMs: number[]; v: number[]; i: number[] }[];
  estimator: (RawEstimatorState & { read_at: number })[];
  calibration: { read_at: number; zeroed: boolean; zero_counts: number | null; zero_temp_c: number | null; v_gain_ppm: number; firmware: string | null }[];
  ocvReadings: OcvReadingRow[];
  annotations: { kind: DqKind; from_s: number; to_s: number | null; params?: Record<string, number>; source: 'analysis' | 'owner' }[];
}
```

- **`load.ts`:** `loadFixture(name): Fixture`. It gunzips with node zlib, decodes, memoises per worker, and throws if the sha256 does not match the manifest.
- **Budget**, asserted by the budget test:
  - each `.gz` ≤ 400 KB;
  - each decoded JSON ≤ 1.5 MB;
  - all fixtures ≤ 4 MB;
  - waveforms ≤ 300 KB gzipped per file.

  Measured today: 733a is 111 KB gzipped, 7402 about 7 KB.

**Derivation.** The flag semantics and counts are exactly those of `analysis2/dataset/README.md`. The GROUND_TEST start comes from the parked-current residual step: -0.026 to -0.068 A on 10-18 03-10Z, against -0.006 to -0.019 A the night before. The end is the latest time that fits "that night or the next day", plus margin.

**Universality.** Ratings, chemistry and vehicle travel in the header, so a new battery or season is a new file. The minimum content for a fixture to count toward a "validated" claim is in B5.1.

**Validation and acceptance.**
- **Python (`test_build_dataset.py`)** reproduces `analysis2/dataset/counts.json` exactly:
  - 103 rests, primary set 71;
  - horizon reach 27/19/16/3/3;
  - 12 rests touching the freeze;
  - 6 board TrueRested readings at 17.2-21.7 h after the stop.
- **Fixture flag counts:** TEMP_FROZEN 10,968; CLOCK_SHIFTED 3,279; interleave-dropped 227 (733a) and 2,062 (7402); BENCH 2,812; RAIL rows 2.
- **Board clock check:** every board TrueRested value is within -1.2..+5.1 mV of the logged quiet median at that moment (6/6).
- **Round trip:** decode(encode(rows)) equals rows.
- **Reproducibility:** rebuilding from the same raw pull gives an identical sha256.
- **Fingerprint:** `check-ota-runtime.mjs` reports it unchanged after adding fixtures.

**Refusals.** The packer refuses:
- a row with no true-clock time;
- a device with no ratings;
- any file over budget;
- any location or owner column.

**Wire/firmware.** None.

**Risk.**
- A wrong flag would bias every metric. The counts are pinned against the independently built dataset.
- Repo visibility: the fixtures carry device IDs and timings, but no location or owner. Chris should confirm the repo is private.

**Decision.** D20: the GROUND_TEST window.

---

#### B1.2 HARNESS: metric library, replay, registry, report (PRE-7, SOC-1 harness, PRE-13 tooling)

> **Amended by section 14:** C20.

**Layer:** app (tests and scripts). **Priority/effort:** P0, M.

**Files:**
- `test-support/backtest/` (new): `truth.ts`, `rests.ts`, `metrics.ts`, `baselines.ts`, `replay.ts`, `exclusions.ts`, `registry.ts`, `report.ts`, `adapters.ts`, `prng.ts`
- `scripts/backtest/render-report.mjs`, `scripts/backtest/record-baseline.mjs`, `scripts/backtest/run.mjs` (new)
- `__tests__/backtest/harnessCore.test.ts`, `__tests__/backtest/reportRender.test.ts`
- `.github/workflows/app-test.yml` (one added step)

**Problem.** Every validation number came from scripts outside the suite. The study's critic found mislabelled headlines: 6.1 should have been 5.90, and "valid-T 5.9" should have been 5.7. Named metrics in the gate prevent that.

**Change.**
- **`truth.ts`:**
  - `v12Truth(rest)`: median of the quiet rows (|I| < 0.5 A, V < 13.2 V) within ±300 s of engine stop + 12 h. Null if any load row is in the window or there are fewer than 3 quiet rows.
  - `socTruth(rest, chem)`: `socFromOcv(v12, chem, T12)`, only when T12 is valid and not frozen.
  - `horizonValue(rest, h, 'raw'|'ema')`: EMA through the app's `ocvEma` and `emaAt`.
- **`rests.ts`:** `restsOf(fixture)` calls the app's `buildRests` and `parkedPeriods` (no reimplementation) and adds `engineStopS`, `stopGapS` and flags (primary, temp_ok, clock_ok).
- **`metrics.ts`:**
  - rms, bias, worst, coverage;
  - `bootstrap` with seeded mulberry32, 2,000 draws, percentile CI;
  - `pairedDiff`, `loo`, `timeOrdered(minTrain = 3)`;
  - `clusterBootstrap(by day)`, used because same-day correlation (ICC) is 0.51-0.63;
  - `wilsonLower(k, n, 0.95)`.
- **`baselines.ts`:** `runningMeanOfEarlierTruths`, `lastTruth`, `constantV12` (causal), `offsetBaseline(h)`.
- **`replay.ts`:**
  - `replayAt(fixture, tS)`: what the phone held at tS (cranks ≤ tS, the 14-day raw log window, board OCV rows visible by reads ≤ tS).
  - `replaySohAtEachCrank` mirrors `fleetHealth.ts` exactly.
  - `replayChargeHourly(fixture, 'connected'|'disconnected')`.
  - `replayCounter(hours, anchors, policy)`, from SOC-1.
- **`exclusions.ts`:** one table of the faults in 4.2 plus the 0.29 capture step, with a treatment per algorithm ('excluded', 'flagged', 'withheld-expected', 'irrelevant'). The report prints it.
- **`registry.ts`:** `metric(id, {algorithm, unit, value, ci?, n, threshold?, direction, inSample, baselineKey})`. Ids are unique, and B1.5's provenance test cross-references them.
- **`report.ts`:** appends JSONL to `$BACKTEST_REPORT_DIR/results.jsonl` only when that variable is set.
- **`adapters.ts`:** reaches new entry points by feature detection (`typeof mod.fn === 'function'`), so that the same harness runs against a checkout of main `5fb267f` to record the baseline.
- **`render-report.mjs`** writes `report.json` and a self-contained `report.html` with these sections:
  - summary per algorithm;
  - metric tables, each row labelled "regression pin (in-sample)" or "evidence (LOO / time-ordered / cross-board)";
  - qualifier outcomes on the real data;
  - the exclusions table;
  - synthetic results, labelled synthetic;
  - "What only new data can confirm";
  - the fixture manifest.
- **`record-baseline.mjs`** writes `__tests__/backtest/baseline.json`. It is never run by jest or CI. It refuses:
  - a dirty tree;
  - any failing refusal pin;
  - any metric missing relative to the previous baseline.
- **`run.mjs`** sets the environment, runs jest on `__tests__/backtest`, and renders the report. It is used instead of npm scripts, so `package.json` is untouched.
- **CI** gains a step after `jest --ci`: `BACKTEST_REPORT_DIR=backtest-report node scripts/backtest/run.mjs`, then `actions/upload-artifact`.

**Validation and acceptance.**
- Metric functions match hand-computed arrays. The seeded bootstrap is byte-deterministic. `wilsonLower(9, 10)` is 0.596.
- The renderer snapshot passes. A test asserts jest never writes `baseline.json` (fs mock).
- The whole `__tests__/backtest` suite runs in 40 s or less on CI.
- The reproduction pins against the analysis are in B2.1 and B2.2.

**Refusals.**
- Truth is null when the 12-hour window has a load or fewer than 3 quiet rows, when the temperature is needed but invalid, or when the stop is unknown or more than 30 s uncertain.
- A metric with n < 3 is reported as "insufficient", never asserted.
- CLOCK_UNRELIABLE fixtures (7402) are excluded from accuracy metrics. They are used for refusal and cross-board checks.

**Wire/firmware.** None. The workflow change is not a fingerprint input. `check-ota-runtime.mjs` confirms it.

**Risk.** A harness that reimplements app logic would only validate itself. It imports the app's own functions instead, and the reproduction pins against the independent Python analyses catch drift on either side.

---

#### B1.3 DQ-SCHEMA: data-quality annotation store and every schema addition (TEM-1 core, plus the schema parts of OCV-10, SOH-9, TEM-2, TEM-7/SOC-5, TEM-8, TEM-9, SOC-7/PRE-3)

**Layer:** app (and a Supabase migration). **Priority/effort:** P0, L.

**Files:**
- `src/domain/dataQuality.ts` (new)
- `src/lib/dq/` (new): `index.ts`, `detectRail.ts`, `detectBootBurst.ts`, `detectSpike.ts`, `detectStuckReported.ts`, `detectAbsent.ts`, `detectCalibrationChange.ts`, and a stub `detectFrozen.ts` that returns `[]`
- `src/db/schema.ts` (v22), `src/db/index.ts`, `src/lib/sync.ts`
- `supabase/migrations/20261021000000_accuracy_batch.sql`
- `__tests__/cloudSchemaDrift.test.ts`, `__tests__/dataQuality.test.ts`, `__tests__/dqDetectors.test.ts`, `__tests__/schemaV22.test.ts`

B1.6 replaces the `detectFrozen.ts` stub.

**Problem.** Seven fault classes, plus the ground test, are stored nowhere. Only cranks and rested anchors get an app-side frozen flag, and it is never pushed. Every analysis re-derives its exclusions, so backtests across domains cannot be compared.

**Change.**
- **`dataQuality.ts`:**
  - `DqKind` (4.2) and `DqPurpose` = 'temperature'|'current'|'charge'|'voltage_abs'|'crank_r'|'ocv'|'time'|'trend_boundary';
  - `DQ_POLICY` (4.2), a snapshot-tested table;
  - `excludedAt(anns, deviceId, epochS, purpose)`;
  - `excludedOverlap(anns, deviceId, fromS, toS, purpose)`;
  - `trueEpoch(anns, deviceId, boardEpochS)`, which applies the CLOCK_SHIFTED offset;
  - `boundaries(anns, deviceId)`;
  - `dqFlagsFor(anns, deviceId, epochS)`, using the bits in 4.2;
  - `KNOWN_ANNOTATIONS`, the 733a and 7402 faults from `faults.json` plus the provisional GROUND_TEST. They are written as `source='analysis'` with deterministic ids by `seedKnownAnnotations()` on first run, and are retractable.
- **Local table and schema:** everything in 4.4, plus the repository functions listed there.
- **Supabase migration:** the same tables and columns, owner RLS select/insert/update, **no delete policy**, column comments. `sync.ts` pushes and pulls watermark-style, like `device_calibration`, including:
  - `estimator_state.flags` and `anchor_byte`;
  - `ocv_readings.soc_method`;
  - the `device_calibration` additions.
- **Detectors.** Each upserts by deterministic id, so running twice creates no duplicates.
  - **RAIL:** a sample with |I| ≥ 0.95 × I_FS that is not a crank. I_FS = 1.2 V / 10 / R_shunt from Config. A crank means I < 0 and V < 10.5 V. Also any crank record with i_at_vmin ≥ +0.95 × I_FS.
  - **BOOT_BURST:** [boot, boot + 360 s] after each `link_events` 'up' whose reset reason is WDT, PANIC or BROWNOUT.
  - **TEMP_INVALID:** a single row more than `DQ_SPIKE_C` = 5.0 °C from both neighbours within 130 s.
  - **TEMP_STUCK_REPORTED:** from the estimator flags bit 4 (first read with the bit to first read without).
  - **TEMP_ABSENT:** no finite temperature for 30 min or more since a boot while volts are valid.
  - **CALIBRATION_CHANGE:** a point annotation wherever `zero_counts`, `v_gain_ppm`, `v_offset_uv`, `shunt_micro_ohm`, `zeroed` or itc differs from the previous read.
- **Runner.** `runDetectors(deviceId, window)` is called from the end of the `sync.ts` pull, over the newly inserted window. A detector never closes an open interval because of wall-clock time alone; it needs moved rows on the phone.

**Derivation.**
- 5.0 °C: over 75,936 valid row triples, the largest natural single-row spike is 1.69 °C (99.99th percentile 1.07 °C). The one known garbage read was a 21.5 °C spike.
- 0.95 × full scale: the largest real crank is 902 A, 75 % of the 1,200 A rail.
- 360 s: the one observed burst lasted 5.6 min, rounded up.
- The policy table follows from physics: a temperature fault invalidates only temperature-normalised quantities.
- GROUND_TEST includes crank_r because the board ground position can move the voltage reference by up to 85 mV (850 A × 100 µΩ).

**Universality.**
- The rail threshold scales with the reported shunt.
- The spike threshold comes from one warm board. A colder or steadier environment produces fewer natural spikes, so the threshold stays conservative.

**Validation and acceptance**, on the B1.1 fixture extracts:
- RAIL contains exactly the 2 logged rows and records #79-84, and no other crank.
- BOOT_BURST covers board time 02:52:23-02:58:00 on 10-18.
- TEMP_INVALID contains the 41.25 °C row.
- 2,812 of 2,812 7402 rows below 6 V are BENCH.
- Perturbation: 200 synthetic single-row spikes of 6-40 °C are all flagged; spikes of 1.7 °C are not.
- Policy snapshot: every kind has a policy.
- Determinism: running twice adds no rows.
- A source scan finds no `DELETE` against `data_annotations` in `src/`.
- `cloudSchemaDrift.test.ts` passes.
- The local migration applies on a v21 database and rewrites no existing row.

**Refusals.**
- No row is silently corrected or deleted. CLOCK_SHIFTED re-times rows and never drops them.
- An annotation can be retracted but never deleted.
- A detector failure decides nothing: there is no "clear" verdict without coverage.

**Wire/firmware.** None. The Supabase migration is pushed at release (section 11) and is additive.

**Risk.** Consumers come in batch 3. B1.6 lands the equivalence test that must show an identical refused-crank set before the old frozen path is removed.

**Decisions.** D20 (ground-test window), D40 (GROUND_TEST excludes crank_r).

---

#### B1.4 WIRE: app-first decode of every new wire field

> **Amended by section 14:** C33.

**Layer:** app. **Priority/effort:** P0, S.

**Files:**
- `src/device/contract.ts`, `src/device/codec.ts`, `src/domain/rawState.ts`
- `__tests__/contractVectors.test.ts` (new synthetic decode cases only)
- `__tests__/wireNewFields.test.ts` (new)

**Problem.** Four designs add bits. The app must decode all of them, backward-compatibly, before any firmware sends them.

**Change** (allocations in 4.1):
- **RawState:**
  - `RawFlag.OCV_UNANCHORED = 1 << 5`, `RawFlag.CURRENT_REFUSED = 1 << 6`.
  - `decodeAnchorByte(b1)` returns {anchored, kind: 'rested12h'|'rested65orRestored'|null, ageCode, ageMaxS}:
    - code 0 → null (not reported);
    - 1-31 → code × 3600;
    - 32-62 → (31 + 4(code − 31)) × 3600;
    - 63 → null, meaning "155 h or more, or unknown".
  - `RawEstimatorState` gains `anchorKind`, `anchorAgeMaxS`, `ocvUnanchored`, `currentRefused`.
  - `anchored` keeps decoding as `byte !== 0`.
- **Config:**
  - `CalFlag.SHUNT_VERIFIED = 1 << 3`, `ZERO_FORCED = 1 << 4`, `SELF_CURRENT_SET = 1 << 5`;
  - `AdcFlag.ITC_REPORTED = 1 << 2`;
  - `DeviceConfig` gains `itcCountsPerC` (int16 at 36-37, divided by 10), `shuntVerified`, `zeroForced`, `selfCurrentSet`. All are null unless byte 30 bit 2 is set.
- **Crank flags:**
  - `CFlag.REST_8H = 1 << 7`;
  - `CFLAG_CAPTURE_REV_SHIFT = 8`, `MASK = 0x0F00`;
  - `CFLAG_LOST_LOG2_SHIFT = 12`, `MASK = 0xF000`;
  - `captureRevFromFlags` returns null for 0;
  - `lostClassFromFlags`.
- **`rawStateMeaning(firmware)`** in `rawState.ts` says which bits a firmware version reports (0.34.0 and later: anchor byte, OCV_UNANCHORED, CURRENT_REFUSED, crank bits 7-15, Config additions). Consumers map a non-reported bit to null.
- **Comment fixes** in `contract.ts`:
  - zero drift: "datasheet ~5 mA/°C; measured 9.4-11.0 mA/°C on two boards (DATA_REVIEW 2.3)";
  - `netAh`: "since boot or ZeroCoulomb; not reset by an anchor";
  - ZeroCoulomb: "stored by the firmware, never applied".
- **Audit result:** no crank-flags equality comparison exists in `src/`. The RawState `flags === 0` tests mean "older firmware" and stay correct.

**Validation and acceptance.**
- Every existing golden hex is unchanged.
- Old frames decode every new field as null.
- Synthetic app-encoded vectors decode:
  - byte 1 = 0x0F → anchored, kind rested12h, age at most 3 h;
  - 0xFD → anchored, kind 65, age unknown;
  - 0x01 from old firmware → anchored, age not reported;
  - crank flags 0x24C6 → REST_8H, SAMPLES_LOST, TEMP_VALID, WAVEFORM_STORED, rev 4, lost class 2;
  - Config with byte 30 bit 2 and bytes 36-37 = 0x0302 → itc 77.0.
- `lostClass`: 0 → 0, 1 → 1, 39 → 6, 65535 → 15.
- Property test: random byte-1 values decode to an age upper bound at least the encoder's age.

**Refusals.** No new field decodes as false or 0 on a board that does not report it.

**Wire/firmware.** The decode side of 4.1 only. The firmware-emitted vectors arrive with B2.6, B3.6 and B4.7.

**Risk.** None; nothing reads the fields yet.

---
#### B1.5 QUAL: qualifier core, provenance registry and band catalogue (PRE-1, PRE-2, TEM-4, OCV-5 band function, SOC-6 term algebra, OCV-1 settling bound, SOH-6 cold-curve width, SOH-8 rank interval)

> **Amended by section 14:** C10, C11, C31.

**Layer:** app. **Priority/effort:** P0, L.

**Files:**
- `src/domain/qualifier.ts`, `src/domain/provenance.ts`, `src/domain/bands.ts` (new)
- `src/ui/QualifiedFigure.tsx` (new)
- `src/ui/components.tsx` (`ArcGauge` gains `band?: [number, number]`)
- `__tests__/qualifierCore.test.ts`, `__tests__/provenanceRegistry.test.ts`, `__tests__/bands.test.ts`, `__tests__/bandsUniversality.test.ts`

**Problem.**
- Only Charge has a qualifier, and it is a confidence heuristic. 4-hour readings reach "Confirmed".
- Health has an invented "N% confident" score.
- End of life and resting voltage have no qualifier.
- The bands that do exist use datasheet numbers the data exceeds, or omit terms such as calibration, tempco and anchor bias.

**Change: `qualifier.ts`**
- **Types:**
  - `Tier` = 'confirmed'|'good'|'estimated'|'rough'|'withheld'.
  - `Quantity` = 'charge_pct'|'health_pct'|'rest_volts'|'eol_months'|'cca'|'r_mohm'|'amps'|'amp_hours'.
  - `Term {id: ProvenanceId; label; kind: 'bound'|'sigma'; lo; hi; group?: string; resolved: boolean}`. lo and hi are non-negative magnitudes, and a one-sided term has 0 on one side.
- **`combine(terms)`.** Inside a group, each side sums linearly, with a bound as-is and a sigma counted as 2σ. Each ungrouped term is its own group. U_side = sqrt(Σ_groups B²).
  - Groups used: `relaxation` (settling to 12 h plus beyond 12 h) and `offset` (time integration inside one term).
- **`TIER_BARS`**, on the larger half-width:

  | Quantity | Confirmed / Good / Estimated / Rough |
  |---|---|
  | `charge_pct`, `health_pct` | 3 / 6 / 15 / 30 points |
  | `rest_volts` | local OCV slope (mV per point, from `OCV_TABLE` at the value) × [3, 6, 15, 30] |
  | `cca`, `r_mohm`, `amps`, `amp_hours` (relative) | 1 % / 3 % / 10 % / 25 % |

  `eol_months` is different: Estimated if lo > 0 and hi/lo ≤ 3; Rough if lo > 0 and hi/lo ≤ 10; otherwise withheld.
- **Caps and their ceilings** (`CAP_CEILING`):

  | Ceiling | Caps |
  |---|---|
  | Good | `uncalibrated-volts`, `unresolved-term`, `rest-under-24h` |
  | Estimated | `unzeroed-current`, `projection`, `no-skill-vs-baseline`, `rated-basis`, `unverified-shunt`, `rest-under-12h` |
  | Rough | `outside-validated-domain`, `temperature-invalid`, `single-observation`, `board-65-prediction`, `capacity-from-cca`, `unwatched-time` (B5.3), `few-starts` (B5.3) |
  | Withheld | `fault-in-window`, `settling-under-65min`, `no-rating` |

  `unwatched-time` (added by B5.3) is time the phone did not watch inside a count's window: a disconnected gap, a seed's age, time with no record. It is banded exactly as an invalid temperature (the same offset term, the same −20 °C capacity floor, the same share outside the offset box) and carries the same Rough ceiling. Only its words differ: before B5.3 that time carried `temperature-invalid`, which told a user with a working sensor to fix or replace it.

  `few-starts` (added by B5.3) caps a provisional health figure taken from 1-2 starts after 8 h of rest. Before B5.3 that figure had no Qualified at all (the only figure shown without a tier); it now carries the reference terms, one start's resistance scatter (`r-repeat`, `r25-condition`) in place of the rank interval it cannot have, and this cap.

- **`qualify(quantity, value, terms, caps, ctx?)`** returns `Qualified {quantity, value|null, lo|null, hi|null, tier, caps, terms, reason, unlocks[]}`.
  - Tier = the lower of the bar tier and every cap's ceiling.
  - lo and hi are clamped: 0-100 for percentages, ≥ 0 otherwise.
  - The figure is withheld (value null, '—' plus the reason) when the value is not finite, when a withheld cap is present, or when the larger half-width is above the Rough bar.
  - Confirmed is never returned with any cap or any term where `resolved` is false.
  - `unlocks` lists the remedy text of the dominant terms (largest first) and of every cap, from `PROVENANCE[id].remedy`.
- **`outsideValidated(id, ctx)`** adds the cap `outside-validated-domain` when ctx lies outside a data-fit entry's validated box:
  - temperature;
  - CCA, Ah and chemistry;
  - vehicle.

  Today every data-fit box is flooded / 600-700 CCA / 45-63 Ah / board temperature 16-60 °C / 2015 Camry.
- **`TIER_CONFIDENCE`** = {confirmed 0.90, good 0.75, estimated 0.50, rough 0.30, withheld 0}. Alert gates and seeds use it.
- **`displayText(q)`:**
  - Confirmed, Good and Estimated show whole percent.
  - Rough rounds to the nearest 5 %.
  - Estimated and Rough get a '≈' prefix.
  - `rest_volts` shows 3 decimals only when U < 5 mV, otherwise 2.
  - `eol_months` is always a range, floor(lo) to ceil(hi).
  - `cca` rounds to the nearest 5.
  - Withheld shows '—' with the reason.
- **`TIER_TEXT`**, one sentence per tier:
  - Confirmed: "Measured directly at its reference condition with every input calibrated."
  - Good: "Measured directly; an uncalibrated input is included in the range."
  - Estimated: "Calculated by a model or away from its reference condition; the range is what validation supports."
  - Rough: "An indication only; the true value may lie outside the range on this battery."
  - Withheld: "No number: <reason>."

**Change: `provenance.ts`**
- `PROVENANCE: Record<ProvenanceId, {value, unit, kind: 'datasheet'|'literature'|'cdr'|'design'|'data-fit'|'assumption', citation, n?, fixture?, metric?, validated?: {tempC?, cca?, ah?, chem?, vehicles?}, remedy?, date}>`.
- It holds every id used by `bands.ts`:
  - voltage: `v-gain-uncal`, `v-gain-cal`, `ema-lag`;
  - OCV: `settling-to-12h`, `relax-beyond-12h`, `ocv-tempco`, `ocv-table-flooded`, `ocv-table-efb`, `ocv-table-agm`, `ocv-table-gel`;
  - current offset: `offset-csa-max`, `offset-adc-max`, `offset-drift-field`, `offset-zeroed-floor`, `offset-itc-residual`;
  - counter: `self-current`, `current-gain`, `charge-eff`, `capacity`, `capacity-cold`;
  - health: `soh-precision`, `derate`, `temp-curve`, `cold-curve`, `catalog-rating`;
  - cranks and end of life: `r-repeat`, `r25-condition`, `eol-trend`, `projection-method-error`.
- `COUNTER_SKILL_DEMONSTRATED = false`. It is flipped only by evidence (B2.1 rule; see SOC-9 in B2.1).

**Change: `bands.ts`.** These are pure functions that return `Term[]`, with the constants in 4.5.
- `voltsTerms({voltsCalibrated, volts, isEma})`.
- `settlingBoundV(h, ownMaxByHorizon?)` and `settlingTerm(h, own?)`.
- `beyond12hTerm()`.
- `tempcoTerm(tBoard, hSinceStop)`.
- `chemistryTableTerm(chem)`.
- `socFromVoltsBand(volts, vTerms, chem, tempC)`. It is exact and non-linear: lo = `socFromOcv(volts − U_lo)`, hi = `socFromOcv(volts + U_hi)`. It returns one charge_pct term `ocv-band`, plus its constituents for display.
- `currentOffsetBandA(cal, tempC|null)`.
- `counterTerms({anchorTerms, intervals: {dtS, tC|null}[], chargeAh, dischargeAh, netDeltaPct, ratedAh, capacitySource, cal, selfCurrentSet, shuntVerified, tMinC, faultInWindow})`. It returns terms and caps:
  - offset: Σ U(T_i)·dt_i/3600/C × 100, group `offset`;
  - self-current, gain, efficiency, capacity and cold capacity;
  - caps: `unzeroed-current`; `outside-validated-domain` when more than 25 % of the interval is below 19.8 °C, above 60 °C, or invalid; `fault-in-window`; `no-skill-vs-baseline` while `COUNTER_SKILL_DEMONSTRATED` is false.
- `sohTerms({precisionLo, precisionHi, value, basis, ratedCcaSource, groupRange?, chem, crankTemps})`.
- `cdrCurveUncertainty(tC)`.
- `medianInterval(r25s, u)`, from SOH-8:
  - ranks for n ≥ 6: the largest k with P(Bin(n, 0.5) < k) ≤ 0.025, giving x(k) to x(n−k+1); for n = 10 that is x(2)..x(9), coverage 97.9 %;
  - n = 3-5: [min, max], with coverage 75 / 87.5 / 93.75 % reported;
  - the lower R bound is ranked on r25_i·(1 − u_i), the upper on r25_i·(1 + u_i).
- `crankRTerms()`, `impliedCcaRange(r25)`, `ampsTerms(cal, tempC)`.
- `bandVerdict(value, U, line)` returns 'above' when value − U ≥ line, 'below' when value + U < line, otherwise 'inconclusive'.

**Change: `QualifiedFigure.tsx`.** It renders the number, the range and a tier pill. Tapping it opens a sheet listing each term (label, ± value, source kind, citation) and "To improve: <unlocks>". `ArcGauge` draws `band` as a 30 %-opacity arc under the value arc.

**Derivation.**
- **Combination:** JCGM 100:2008 (GUM) §5.1, root-sum-square of uncorrelated inputs, with expanded uncertainty at k = 2. Bounds count as about 95 % limits.
- **Tier bars:**
  - 3 points is about what the BCI OCV table supports (8 mV per point on flooded, against the 1 mV log LSB and 0.3 mV noise);
  - 6 is twice that;
  - 15 sits just above 733a's rated-basis health half-width (derate: -11.1/+12.6 points);
  - 30 is the widest band still worth a number.
- **Relative bars:** 1 % is the measured crank repeatability.
- **Every other constant:** see 4.5.

**Universality.**
- Bars in points do not depend on chemistry. Voltage bars scale with each chemistry's OCV slope (flooded 6.8-8.4, AGM about 10.5 mV per point).
- Offsets are in µV divided by the reported shunt. Counter terms divide by the battery's own Ah. The temperature terms are explicit in T over -20..60 °C.
- The validated box caps every data-fit constant at Rough outside the range it was fitted on.

**Validation and acceptance.**
- **Hand-computed cases:**
  - bounds 3 and 4 combine to 5; σ 2 contributes 4; a one-sided term touches only its side; a group sums linearly;
  - the bar boundaries at exactly 3/6/15/30 are inclusive;
  - each cap's ceiling holds, and withheld beats everything;
  - rounding works per tier, with the volts decimal switch at U = 4.9 and 5.0 mV;
  - an EOL range is never a single point;
  - lo and hi clamp to 0-100.
- **Worked examples:**
  - 733a rated-basis health 0.648: derate lo 0.108, hi 0.123;
  - unzeroed board, 30 °C, 24 h, 50 Ah: offset term = (37.5 + 6) µV / 100 µΩ × 24 h / 50 Ah × 100 = 20.9 points;
  - `socFromVoltsBand` at 12.62 V, 45 °C, uncalibrated, flooded, read 12 h or more after the stop: the low side includes the 161 mV relaxation term, giving tier Rough.
- **Cross-board offset pin:** |−0.468 + 0.011·T| ≤ U_unzeroed(T) for T in 19.8-60 °C, and |−0.371 + 0.0094·T| likewise. The fit coefficients are entered as constants here; B2.1 recomputes them from the fixture.
- **Perturbation sweep** over CCA 300-1000, Ah 35-100, shunt 50-300 µΩ, Flooded/AGM/EFB/Gel and T -20..60:
  - results are finite and positive, with no NaN;
  - bands never shrink as |T − 25| or |T − T0| grows;
  - halving the shunt doubles the amps band;
  - doubling Ah halves the points band;
  - for the same mV, AGM gives fewer points than flooded.
- **Registry test:** every term id used in `src/` exists in `PROVENANCE`. Every data-fit entry names a fixture and a metric id registered by the B2 suites (this cross-check activates once B2.1 lands). Every entry has a citation. Assumption entries are exported to the report's "unvalidated" list.
- **Ratchet:** entries for `TIER_BARS`, `CAP_CEILING` and every constant in 4.5, with directions.
- **Rendering:** `QualifiedFigure` renders the range, the pill and the term sheet.

**Refusals.** `qualify` never narrows a band supplied by a caller, never raises a tier above a cap, and never returns Confirmed with a cap present.

**Wire/firmware.** None.

**Risk.**
- The ADC offset (175 µV) comes from a secondary document (hardware-repo `docs/SWEEP-FINDINGS.md:368`). **Merge gate:** confirm it against SBASAE7's offset-error table and cite the row. If the datasheet maximum is smaller, the band narrows, and that change must go through the ratchet as a deliberate edit.
- Figures will look worse. That is intended.

**Decisions.** D1, D2, D23, D24, D25.

---

#### B1.6 TEMPV: temperature validity everywhere; never assume 25 °C (OCV-4, TEM-1 frozen detector, TEM-2 app part, SOH-5(e), TEM-6(1), OCV-8 items 7-11)

> **Amended by section 14:** C7.

**Layer:** app. **Priority/effort:** P0, M.

**Files:**
- `src/domain/frozenTemp.ts`, `src/lib/tempHealth.ts`, `src/lib/dq/detectFrozen.ts` (replaces the stub)
- `src/domain/chemistry.ts`, `src/domain/socEstimation.ts`, `src/domain/sohEstimation.ts` (`impliedSocPct` only)
- `src/state/store.ts`, `src/domain/restReadings.ts`, `src/domain/history.ts`, `src/device/simEngine.ts`
- `__tests__/tempUnavailable.test.ts`, `__tests__/ocvTempValidity.test.ts`, `__tests__/frozenRuns.test.ts`, `__tests__/oneConstantPerQuantity.test.ts`

**Problem.**
- **Every OCV-to-SoC path reads an absent temperature as 25 °C:**
  - `ocvAt25C` (NaN becomes 25);
  - `ocvFit.at25C` (null gives raw volts);
  - `store.ts:1168` (`?? 25`);
  - `seedSocFromOcv` (`?? 25`).

  Frozen temperatures pass straight through. Firmware 0.33.0 deliberately sends NaN for a stuck sensor, so "assume 25 °C" is about to become the normal fault path.
- **The phone's telemetry handler returns early on a null `tempC`** (`store.ts:1656`), before `pullIfCrankCountMoved` and `followTheEngine`. So a stuck or missing sensor also stops crank sync and trip tracking, and freezes the phone counter on its last value.
- **`frozenRunAround` needs 10 minutes of engine running inside the run.** It cannot flag a freeze that began during the current rest.

**Change.**
- **`frozenTemp.ts`:**
  - `FROZEN_PARKED_RUN_S = 10800`, matching the firmware's `tempstuck::kAnyStuckMs`.
  - `parkedRunAround(rows, atS)`: a run of identical temperature (± `SAME_TEMP_C`), 3 h or longer, in any engine state.
  - `frozenRuns(rows): FrozenRun[]`: every run qualifying under the engine rule (unchanged: 2 h with 10 min of engine) or the parked rule, as intervals, open while the run continues.
  - `ocvTempValid({tempC, rows, atS, tempStuck})` returns `{valid, reason: 'none'|'stuck-flag'|'frozen-engine'|'frozen-parked'|'annotation'|null}`. It is invalid when the temperature is null or non-finite, `RawFlag.TEMP_STUCK` is set, a run rule fires, or a temperature-purpose annotation covers atS.
  - `markRowValidity(rows, anns)`.
- **`detectFrozen.ts`** emits TEMP_FROZEN annotations from `frozenRuns` over the newly synced window. It closes an interval only when moved rows exist.
- **`tempHealth.ts`:**
  - `markFrozenTemps` and `markFrozenAnchors` read the temperature-purpose annotations (TEMP_FROZEN, TEMP_STUCK_REPORTED, TEMP_INVALID, TEMP_ABSENT) as well as running the current per-crank judgement.
  - Cranks inside a TEMP_STUCK_REPORTED interval are marked `tempFrozen` (SOH-5(e)).
  - The old per-crank path is removed in this PR only after the equivalence test passes.
- **`chemistry.ts`:**
  - Add `socFromOcvChecked(volts, chem, tempC, tempValid): number | null`, null when not valid. `socFromOcv` keeps its pure signature, for the golden vectors.
  - **Delete `CHARGING_VOLTAGE` (13.3 V).** `simEngine.ts` imports `CHARGING_VOLTS` and tests `volts > CHARGING_VOLTS`.
  - `SETTLED_REST_S` doc: "BU-903's minimum rest. On 733a a 4-hour reading was still 79-165 mV above its 12-hour value; qualifiers come from ocvQuality.ts."
- **`socEstimation.ts`:**
  - `seedSocFromOcv`: a null temperature returns null.
  - `seedSocFromLiveEstimator`: returns null when `lastOcvTempC` is null or TEMP_STUCK is set.
  - `stepSoc` gains `tempValid: boolean`. When false it integrates current with capacity factor 1.0, applies **no OCV pull and no re-anchor**, and outputs `tempValid: false`.
  - `socQuality` caps the label at "Estimated" and appends "temperature unavailable since <time>" when `tempValid` is false. This is interim; B3.2 replaces the qualifier.
  - `shouldRecordLiveOcv(restedS, flags, tempValid)` returns false when the temperature is invalid.
  - `MAX_OCV_SEED_AGE_S` doc gains: "holds only for a zeroed current channel; unzeroed boards have read 0.18-0.27 A parked."
- **`sohEstimation.ts`:** `impliedSocPct` uses `socFromOcvChecked`.
- **`store.ts`:**
  - **Telemetry handler:** if `t.volts` or `t.amps` is null, set telemetry, call `pullIfCrankCountMoved()` and `followTheEngine()`, then return. Otherwise compute `tempValid` (null `tempC`, `tempStuckFromFlags(raw)`, or an open temperature annotation) and call `stepSoc` with it. Crank sync and the engine follower always run.
  - `recordOcv` (`:1168`): soc is null when the temperature is invalid.
  - Remove `t.tempC ?? 25` (`:1752`). The live row is refused instead.
  - Comment text at `:541` and `:1141`, per OCV-8 items 8 and 9: "wakes at about +0.5, +5.0, +7.0 and +9.5 h"; "a reading at 65 minutes and again after 12 h of uninterrupted quiet".
- **`restReadings.ts`:**
  - `Best` withholds the percentage with the reason "temperature not measured". The volts are still shown.
  - Header and `:883` text per OCV-8 item 7: "The voltage sat 79-165 mV above its 12-hour value at 4 hours on every long rest of 733a. That car wakes at about +0.5, +5.0, +7.0 and +9.5 h after key-off; each wake of 0.5 A or more restarts the board's rest clock, so its 12-hour readings arrived 17-22 h after the engine stopped (6 in 21 days)."
- **`history.ts` `socHistory`:** no dot for an invalid-temperature reading (today it is hollow at 25 °C). The caption counts them: "1 resting reading not plotted: its temperature was not measured".
- **Source-scan tests** (`ocvTempValidity.test.ts`, `oneConstantPerQuantity.test.ts`):
  - no OCV call site in `src/` uses `?? 25` on a temperature or passes NaN into `socFromOcv`;
  - `chemistry.ts` exports no `CHARGING_VOLTAGE`;
  - there is no `13.3` literal under `src/` outside comments.

**Derivation.**
- The 25 °C error is 1.3 mV/°C × |T − 25|: 26 mV, or 3.1-3.8 points, at 5 °C. With the data's 4.3 mV/°C upper value it is 86 mV, about 10 points.
- The 3 h parked rule is the firmware's own rule, about 11 times longer than the longest natural constant run on 733a (16 min).
- Capacity factor 1.0 is what `Soc.h` already does on NaN, and the qualifier says so.

**Universality.** This is fault handling and does not depend on ratings. It matters most for V2.8 boards, where JLC fits no P3T1755 and GPIO27 never enables the LDO on main. Without it they silently stop syncing cranks; with it they keep counting and show exactly what is paused. A garage-parked car whose sensor really holds one LSB for more than 3 h gets volts with no percentage. That is a false refusal, the safe direction.

**Validation and acceptance.**
- **Real fixtures** (`frozenTemp_733a_2026-10-18.json`, `ocvEmaRests_733a.json` #89):
  - the 10-19 board 12-hour reading has soc null, no history dot, no seed, and no 25 °C rows;
  - the review's stored "90.9 %" becomes "not computed (temperature not measured)";
  - the five earlier 12-hour readings are unchanged: 85.0 / 82.4 / 95.8 / 88.6 / 84.4 %.
- **Detector:**
  - the TEMP_FROZEN start is within ±60 s of board time 10-18 11:08:16Z, and it is open at the last row;
  - zero TEMP_FROZEN intervals on 733a from 09-29 to 10-18 11:00Z;
  - 200 synthetic 3-hour freezes containing 10 min or more of engine running: 100 % detected;
  - 12-hour parks moving ±1 LSB: 0 detected;
  - a parked run of exactly one value for 2 h 59 min is valid; for 3 h 01 min it is invalid;
  - nulls inside a run do not break it;
  - the TEMP_STUCK flag alone invalidates.
- **Equivalence:** on the fixture, the refused crank set through annotations equals today's (#85-95). The difference is 0.
- **`tempUnavailable.test.ts`**, driving the store with SimTransport frames whose `tempC` is null:
  - `pullIfCrankCountMoved` fires when the crank count advances;
  - `followTheEngine` starts and stops tracking;
  - 3,600 s at -1.0 A on 50 Ah lowers the SoC by 2.0 ± 0.05 points;
  - no re-anchor happens even after `REST.minSeconds` of quiet;
  - the label is "Estimated" or worse;
  - no `ocv_readings` row is written.

  The same assertions hold with `tempC` = 19.625 under an open frozen annotation.
- **Real replay**, 10-18 11:12Z to 10-20 18:23Z, with `tempC` null:
  - 0 live OCV rows;
  - 11 crank-sync triggers (#85-95);
  - counted Ah equals the trapezoid of logged amps within 1 %, excluding the rail rows.
- **Property:** with `tempValid` false, every checked conversion returns null.
- **Simulator:** 13.25 V is CHARGING; 13.2 V exactly is not.

**Refusals.**
- No OCV-derived SoC, stored soc, seed, history dot or 25 °C figure from a null, NaN, flagged, engine-frozen or parked-frozen temperature.
- Volts are still shown, labelled.
- Counting continues, capped at "Estimated".

**Wire/firmware.** None. TEMP_STUCK is already decoded. The firmware counterpart is B2.6.

**Risk.**
- More refusals during sensor faults, which is intended.
- **Ordering risk:** if 0.33.0 is flashed before this app ships, the early return in the telemetry handler stops crank sync. Section 11 orders it: app first.

**Decision.** D6: refuse; never assume 25 °C.

---

#### B1.7 TEXT: stale OCV text in the method panels and fits (OCV-8 items 1-6)

**Layer:** app. **Priority/effort:** P0, S.

**Files:**
- `src/domain/methodsRest.ts`, `src/domain/ocvFit.ts`, `src/domain/ocvEma.ts`
- `__tests__/staleOcvText.test.ts` (new)
- `__tests__/screens.smoke.test.tsx` (label strings)

Merge after B1.6.

**Change.** Exact replacements:
1. **The `rest-65min` caveat:** "Taken once, at 65 minutes. On this car it read 17-42 mV above the voltage 4 h later, 42-116 mV above 8 h and 75-186 mV above 12 h (11 rests, data review 2026-10-20)." *(B5.3: as shipped, `methodsRest.REST_65MIN_CAVEAT` reads "4 h after the rest began", "above it at 8 h", "above it at 12 h" and **10 rests**, the 10 with a 25 °C truth.)*
2. **The `ocvMethods` doc:** "Five rows are the 12-hour OCV at 25 °C; the CDR-as-specified row and its truth are raw."
3. **The power-law caveat:** "Fits the first hours closely, but fitted to the first 65 minutes it read 76-205 mV above the 12-hour value and fitted to 4 h 60-170 mV (13 rests, one car). Its infinite-time value is not meaningful - a power law never settles." *(B5.3: as shipped, `ocvFit.POWER_LAW_CAVEAT` says **10 rests**: the fits are scored on the 10 primary rests with a 25 °C truth, not 13.)*
4. **The stretched-exponential caveat** gains: "Reads high at 12 h like the power law (76-205 mV from 65 minutes)." *(B5.3: as shipped, `ocvFit.STRETCHED_HIGH_TEXT` says **77-206 mV**, the stretched fit's own range; 76-205 is the power law's.)*
5. **The `measured-12h` basis** becomes: "The voltage 12 h after the engine stopped; it is still falling 5-17 mV/h then." B3.1 later replaces the truth definition itself. *(Corrected 2026-10-21 by B3.1: this item first said "2-10 mV/h". 1.9-9.7 mV/h is the average fall from 12 h to the next start; the slope AT 12 h, by least squares over 11.5-12.5 h, is -5.2 to -16.8 mV/h on 12 rests. `staleOcvText.test.ts` part 3 pins it.)*
6. **The `cdr-aitken-raw` "first-step" refusal** gains: "(the board's own settled branch may still publish V2 here - see the 65-minute row)".
7. **The `ocvEma.ts` header** gets the same wake-schedule text as B1.6's `restReadings.ts` header.

**Validation.** `staleOcvText.test.ts` fails if any of these strings appears anywhere in `src/`:
- '20-115'
- 'every two hours'
- 'never comes'
- 'Best fit measured so far'
- 'genuinely rested'
- 'after 30 minutes of quiet'
- 'All six estimate'

The screens smoke test is updated for the new strings.

**Refusals.** None.

**Risk.** The text becomes less reassuring, which is intended.

---

#### B1.8 FW-TEMP: firmware temperature-read hygiene (TEM-3); starts branch `feat/accuracy-0.34`

> **Amended by section 14:** C24, C26.

**Layer:** firmware. **Priority/effort:** P1, M.

**Branch:** `feat/accuracy-0.34`, from `fix/stuck-temp-sensor` (PR #31).

**Files:**
- `src/TempSense.h`, `src/TempSense.cpp`
- `src/Sampler.cpp` (the `finishCrank` temperature line only)
- `src/Store.cpp` (`buildRow`)
- `lib/Ble/src/Ble.cpp` (`notifyTelemetry`)
- `src/AdcSense.cpp` (the zero-stamp temperature)
- `src/Version.h` (0.34.0)
- `test/tempstuck_vectors.cpp`, `test/mainwiring_vectors.cpp`

**Problem.** Five consumers read temperature at five different moments:
- `g_temp_c`, cached at about 1 Hz;
- the crank record, a fresh blocking read;
- each log row;
- each 2 Hz telemetry push;
- the zero stamp.

So a single garbage transfer, like the 41.25 °C read, lands in whichever consumer read it. A shutdown latch (SD = 1) can be checked deterministically from Conf, but only boot and the console do that.

**Change.**
1. **Filter:** `TempSense::poll()` keeps the last 3 good raw counts and publishes their median as `cachedCelsius()`. A read more than `kSpikeC` = 2.0 °C from both neighbours counts as a glitch for PR #31's recovery logic: it neither extends nor ends a stuck run.
2. **One source.** `finishCrank`, `Store::buildRow`, `Ble::notifyTelemetry` and `AdcSense::zeroCurrent` all use `cachedCelsius()`.
   - The crank sets TEMP_VALID only for a finite, not-stuck value that is 5 s old or less.
   - The zero is stored unstamped when the value is NaN or stuck, as PR #31 already does.
3. **Conf readback.** Every `kConfCheckMs` = 10 min, read Conf (0x01) through I2cRegs.
   - A failed read is counted and decides nothing.
   - If SD = 1 or Conf ≠ 0x28, set stuck at once (reason `conf`), re-initialise (write 0x28, wait 55 ms), and require `kRecoverReads` = 3 moved reads.
   - The console `temp` prints the stuck reason: none / engine-30min / any-3h / conf.
   - The check sits behind a per-part `configOk()`, because a TMP1075 swap is planned (V2-CHANGE-LIST.md:91).
4. **Version:** `Version.h` = 0.34.0. This is the first commit of the batch branch.

**Derivation.**
- 2.0 °C at 1 Hz: the largest natural spike at 10-60 s spacing is 1.69 °C, and spikes at 1 s spacing are smaller.
- Median-of-3 never invents a value.
- 10 min matches `kReinitRetryMs`.
- Conf 0x28 and the SD bit: P3T1755 datasheet Rev 1.3.
- 5 s age = 5 poll periods.

**Universality.** Independent of battery and vehicle. Boards without a sensor (V2.8 DNP) give NaN to every consumer, consistently.

**Validation and acceptance** (host vectors, `scripts/run_host_tests.sh`):
- the sequence 19.75, 41.25, 19.75 publishes 19.75;
- a real 1.7 °C step passes after 2 reads;
- a 1 °C/min ramp lags by 1 s or less;
- Conf 0x29 (SD set) trips stuck at once and re-initialises;
- `finishCrank`, `buildRow` and `notifyTelemetry` call `cachedCelsius` and never `readCelsius` (source grep). This replaces the old pin "SP_CrankTemp before readCelsius";
- **mutation:** removing the median, or reverting `finishCrank`, fails at least one vector;
- every PR #31 vector stays green, and `pio run` builds;
- **real sequence:** the 733a 10-18 10:50-11:15Z temperatures, interpolated to 1 Hz with the 41.25 °C read inserted, never publish above 20.0 °C;
- the 10-17 heat-soak drive (+16 °C in 18 min) is tracked with RMS error ≤ 0.1 °C;
- after flashing (Chris): `temp conf` shows Conf 0x28, SD = 0.

**Refusals.** No TEMP_VALID on a crank whose median is stuck, NaN or stale. No stamped zero from an invalid temperature.

**Wire/firmware.** Firmware only. No wire change.

**Risk.** At most 1 s of lag on crank temperatures, which is negligible. It changes the crank temperature source, hence capture revision 4 (4.3).

---
### Batch 2: pin today's behaviour, record the baseline, firmware anchor policy

**What every batch-2 test package is.** Each one pins today's algorithms (batch-1 head) on the real fixtures. Every number it asserts is labelled **in-sample (regression pin)**, unless it is a leave-one-out (LOO), time-ordered or cross-board figure.

**How a batch-3 algorithm PR may change these pins.** It must satisfy the acceptance rule below, and it must show before/after numbers in its PR. **The acceptance rule (D44)** applies to every OCV, SoC, SoH, crank and EOL change from batch 3 on:
1. Every refusal pin holds.
2. No metric gets worse by more than max(paired-CI half-width, 1 mV or 0.2 points).
3. A method claimed as an improvement must have a paired CI that excludes 0, in both LOO and time-ordered validation.
4. Every shown band covers the truth at ≥ 90 %, with the Wilson lower bound reported.
5. Fault intervals are withheld 100 %.

#### B2.1 BT-OCVSOC: OCV and SoC backtests, derivations, and the fusion evaluation (PRE-8, SOC-1 pins, SOC-9)

> **Amended by section 14:** C12.

**Layer:** app (tests). **Priority/effort:** P0, L.

**Files:**
- `__tests__/backtest/ocv.backtest.test.ts`
- `__tests__/backtest/soc.backtest.test.ts`
- `__tests__/backtest/derivations.backtest.test.ts`
- `test-support/backtest/socFusionEval.ts`

**Change and pins.** All pins are on the 733a primary set, n = 13 rests (n = 10 with a valid temperature).

**OCV pins:**
- **Per method and per horizon:** answered/refused counts, RMS, bias, worst error, bootstrap CI, LOO and time-ordered results for anything fitted, and the paired difference against `constantV12`.
  - Methods: raw, EMA, CDR raw, CDR 25 °C, power-law 25 °C, stretched 25 °C, exponential 25 °C, measured-12h, constant, offset.
  - Horizons: 65 min, 2, 4, 6, 8, 10 and 11 h.
- **EMA against V12, RMS:** 174 / 155 / 120 / 84 / 54 mV (± 1) at 65 min / 2 / 4 / 6 / 8 h.
- **Constant guess:** 39 ± 1 mV.
- **CDR answers:** 1 of 13 raw, 2 of 13 at 25 °C.
- **Post-drive refusals:** 35 of 37 refused. Most refused formula values sit above V2 (28 of 35 on B2.4's stretch set; 33 of 37 refused on B2.1's harness port, 37 of 39 refused there), and 130-397 mV above V12 on the 10 rests where that can be checked (the study's 10 rests; B2.4's 10 in-band stretches, a different set, give 130-413 mV, line 1535). *(B5.3: this said "every refused formula value sits above V2"; the others are slow decelerating falls that only the 0.70 cap refuses, D46.)*
- **Board TrueRested:** 20-62 mV below V12 (n = 6).
- **Old panel truth:** reads 10.3-102.7 mV low *(mixed spaces; +9.5 to +91.0 mV at 25 °C, n 10; +11.5 to +102.7 mV raw, n 12; B5.3)*.
- **Projection prototype** (harness port): per-rest errors -8.8, -8.0, +1.7, +1.4, +1.6, +4.7, -11.0, -12.1, -16.3, -7.5 mV, each ± 0.2.

**Derivations.** These feed the 4.5 provenance entries. A failure means the constant must change, and the ratchet allows a change only in the tightening direction.
- **Settling:** for h ∈ {1.0833, 2, 4, 6, 8, 10, 11}, 1.25 × max(EMA(h) − V12) must be ≤ the knot in 4.5.
  - LOO coverage of the knot must be ≥ 12 of 13 at every horizon.
  - Time-ordered coverage is reported.
- **Offset fit**, hourly quiet parked current against board temperature, excluding GROUND_TEST and RAIL:
  - slope 11.0 ± 0.2 mA/°C;
  - intercept -468 ± 10 mA;
  - r ≥ 0.94;
  - n = 272 ± 5;
  - residual sd ≤ 25 mA.
- **Falcon slope** ≤ 12 mA/°C.
- **Offset band holds:** |fit(T)| ≤ U_unzeroed(T) over each board's observed temperature range.
- **Offset band covers the counter's drift:** over each of the 12 inter-anchor intervals (counter-only drift −19.6..+9.8 points), `counterTerms` with the unzeroed offset covers 12 of 12.

**SoC pins:**
- **Published count:** n = 13, RMS 5.90 ± 0.05, mean +1.92 ± 0.05.
- **Valid temperature only:** n = 10, RMS 5.7 ± 0.05.
- **Running mean:** n = 12, 4.52 ± 0.05.
- **Paired difference:** +1.55 [-1.6, +4.7] ± 0.1.
- **Rail fault removed:** replay 9.1 ± 0.2. The test documents that this is higher than 5.9, and that the rise is the correct, honest effect.
- **Day-to-day correlation:** r = +0.12 ± 0.02.
- **Skill:** `counterHasSkill` = (paired CI against the running mean has its upper bound < 0) is false today.
- **Efficiency fit** (critic gap): re-run on the full-rate trip totals (`trip_chg_as`/`trip_dsg_as`) instead of the 0.1 A logged rows, and record whether 1.53 ± 0.62 moves. Not gated.

**SOC-9 (fusion evaluation, built for evaluation only):**
- `socFusionEval.ts` is a 2-state [SoC, offset] filter.
  - Process noise comes from B1.5's offset and throughput terms.
  - Measurements: 12-hour anchors with σ = anchor half-width / 2, and 65-minute readings with σ = 12 points.
- It runs prequentially beside the published count and the running mean. Its RMS is pinned (about 6.3).
- **Pre-registered adoption rule, asserted *not met* today:** on ≥ 20 post-zero 12-hour truths, its RMS beats both the published count and the running mean, each with a paired-CI upper bound < 0, and band coverage is ≥ 90 %.

**Universality.** Every metric is reported per battery, in mV and in that battery's own SoC points. The Falcon is excluded from accuracy (CLOCK_UNRELIABLE). It is checked qualitatively: its slides of 16-72 mV fall inside the settling bound.

**Validation.**
- Determinism: two runs give byte-identical `results.jsonl`.
- Self-test: adding +5 mV to every V12 changes no CDR verdict, so truth cannot leak into a guard.

**Refusals.**
- No scoring outside the primary set, or outside temp_ok where temperature is needed.
- No current metric inside GROUND_TEST.
- No 7402 accuracy.

**Risk.** Pinning in-sample numbers could freeze bad behaviour. Pins are regressions, not targets; a change moves them under the acceptance rule.

**Decisions.** D27 (fusion), D44 (acceptance rule).

---

#### B2.2 BT-SOH: SoH, crank and end-of-life backtests (PRE-9, SOH-0 pins)

> **Amended by section 14:** C35.

**Layer:** app (tests). **Priority/effort:** P0, M.

**Files:**
- `__tests__/backtest/soh.backtest.test.ts`
- `__tests__/backtest/cranks.backtest.test.ts`
- `__tests__/backtest/eol.backtest.test.ts`

**Pins.**
- **733a gate tally:** admitted 68, temp-frozen 11, rest-uncertain 9, no-start 6, below the SoC gate 1.
- **7402 gate tally:** no-start 7, below the SoC gate 3.
- **Scatter (coefficient of variation):**

  | Set | Raw | CDR | Arrhenius |
  |---|---|---|---|
  | 68 admitted | 3.18 % | 2.48 % | 13.65 % |
  | 58 after 0.29 | 2.53 % | 1.79 % | 14.53 % |
  | 15 rested starts | 2.45 % | 2.42 % | 11.51 % |

  CVs are pinned to ± 0.02.
- **Back-to-back repeatability:** 17 pairs, median 1.16 %, worst 3.30 %.
- **Board `r_int` / app R − 1, by era:**
  - before 0.29: median 0.001 %;
  - 0.29-0.30: median 0.002 %;
  - 0.31 and later: median 0.195 % (0.123-1.375 %, n = 29).
- **Headline replay** (today's code, frozen cranks refused): 91 updates, 5 band flips, 26 "replace" and 65 "watch", final value 64.8 %.
- **Other pins:**
  - soaked against warm starts: +4.8 %;
  - capture-era step: recorded;
  - clip headroom: largest admitted |I| is 902.2 A, ≤ 0.98 × 1200 A;
  - #79-84 have no R in `internalResistance`, `resistanceTrendPoints`, `computeSoh` or the export;
  - Falcon: 3 of 3 below the SoC gate;
  - EOL: withheld (null) at 100 % of replay points;
  - day-mean wear slope: +51.8 ± 34.6 %/yr (t = 1.49) recorded.
- **Acceptance bars for batch-3 SoH PRs:**
  - refusal pins hold 100 %;
  - repeatability median ≤ 1.5 % and worst ≤ 4.0 %;
  - CDR CV on the admitted set ≤ 2.8 %;
  - label flips per 30 days ≤ 1, after B3.3;
  - the EOL refusal holds on the real data;
  - no admitted crank comes from a CLOCK_UNRELIABLE, GROUND_TEST or frozen window.

**Validation.**
- Reproduction pin against the data review's 6.1 replay: on the fixture truncated at seq 90, with the review-era code path through adapters, 6 flips and "replace" on 18 of 86.
- Repeatability pairs never cross a capture boundary.

**Refusals.** No crank is scored from TEMP_FROZEN, GROUND_TEST, RAIL or CLOCK_UNRELIABLE windows.

**Risk.** None to the product.

---

#### B2.3 SYNTH: synthetic battery and vehicle generator (PRE-10)

**Layer:** app (test support). **Priority/effort:** P1, L.

**Files:**
- `test-support/synth/battery.ts`, `relax.ts`, `thermal.ts`, `vehicle.ts`, `noise.ts`, `faults.ts`, `scenario.ts` (new)
- `__tests__/synthTwin.test.ts`

**Change.**
- **`makeBattery({cca, ah, chem, sohTrue, derateTrue, capFactorTrue, curveVariant, kTrue, seed})`:**
  - R25_true = 2.268 × (derateTrue / 0.42) / cca / sohTrue, with derateTrue ∈ [0.35, 0.50]. The algorithm never sees it.
  - R(T) = R25 × the curve variant, one of: CDR; CDR with its 0-25 °C slope × 0.5; CDR with that slope × 1.5.
  - R(SoC) multiplier: 1 + 0.3 × max(0, 0.8 − SoC), perturbed ± 50 %. This is an assumption.
  - OCV_eq = `OCV_TABLE` + kTrue × (T_batt − 25), with kTrue ∈ [0, 4.3] mV/°C.
  - Capacity = ah × capFactorTrue × the firmware `capacityFactor(T)`.
- **`relax.ts`:** two-exponential relaxation plus drain. Parameters are drawn from per-rest fits to 733a's 13 primary rests, stored with provenance `synth-relax-733a`. Chemistry scaling (AGM τ × 0.5-1, EFB × 0.75-1.25) is an assumption, so these runs test robustness, not AGM accuracy.
- **`thermal.ts`:**
  - board heat soak: +16.4 °C median rise, peaking at 18 min, decay τ 215 min [170-275];
  - battery temperature: a first-order lag of ambient with τ ∈ [2, 8] h;
  - ambient daily profile: minimum in {-20, -10, 0, 10, 20, 30} °C, amplitude 8-15 °C.
- **`vehicle.ts`, profiles:**
  - 'camry': wakes at +0.5, +5.0, +7.0 and +9.5 h; shutdown steps;
  - 'quiet';
  - 'chatty': every 2 h, 3 min at 1 A;
  - 'smart-alt': 12.8-13.0 V while running.
  - Starter peak current = displacement in litres × 340 A × a demand factor, clipped at 1,200 A.
- **`noise.ts`:**
  - volts quantised to 1 mV with 0.3 mV white noise; amps quantised to 0.1 A;
  - offset e(T) = a + bT + N(0, 25 mA), with (a, b) drawn from the 733a and Falcon fits within their CIs, plus zeroed variants;
  - temperature quantised to 0.0625 °C;
  - crank R noise: N(0, 1.22 %) + N(0, 2.36 %), plus +4.8 % when soaked;
  - log cadence: 10 s for the first 70 min of a rest, 60 s after.
- **`faults.ts`:** injectors for each kind in 4.2.
- **`makeScenario({battery, vehicle, climate, days, drivesPerDay, seed})`** emits a `Fixture`-shaped object plus ground truth: the true SoC series, V12, R25, SoH, and months to the condemn line.
- Every random draw is seeded (mulberry32).

**Derivation.**
- **Physics:**
  - the OCV table and K (research doc, Appendix A/C);
  - R_new endpoints (SAE J537, D3);
  - the CDR temperature gains;
  - `capacityFactor` from firmware `Soc.h`.
- **Empirical:** the 733a numbers quoted above.
- **Assumptions, flagged as such:** the R(SoC) shape, chemistry relaxation scaling, and 340 A per litre. The last one reproduces the Camry's measured 795-902 A.

**Validation.** A synthetic 733a twin (640 CCA / 50 Ah / flooded / camry / October north Texas) must reproduce, through the B2.1/B2.2 metric code:
- EMA(h) − V12 medians of 174/150/109/77/49 mV, within ± 20 %;
- an offset slope of 11.0 ± 1 mA/°C;
- a crank CV of 2.6 ± 0.5 %;
- a back-to-back median of 1.1 ± 0.3 %;
- the wake count and the heat-soak peak.

The same seed gives the same bytes.

**Refusals.**
- No CCA/Ah ratio outside 3-28, no temperature outside -30..70 °C.
- The generator never writes into `__tests__/fixtures`.
- A source scan asserts that nothing in `src/` imports `test-support`.

**Risk: circularity.** The truth uses perturbed models the algorithm does not know (derate, curve variant, K, offset). Synthetic results are labelled "synthetic, model-conditional" in every report row.

---

#### B2.4 SHARED-VEC: cross-repo real-data vectors (PRE-14, OCV-9)

**Layer:** both (tests only). **Priority/effort:** P1, M.

**App files:**
- `__tests__/fixtures/shared/ocvWindowVectors.json`, `ocvStretchVerdicts_733a.json`, `crankRVectors.json`, `tempStuckVectors.json`, `railSliceVectors.json`
- `__tests__/sharedVectors.test.ts`, `__tests__/ocvStretchVerdicts.test.ts`
- `scripts/backtest/emit-firmware-vectors.mjs`

**Firmware files** (branch `feat/accuracy-0.34`):
- `test/ocvwindows_vectors.cpp` (extended)
- `test/crankanalysis_vectors.cpp` (real waveforms)
- `test/tempstuck_vectors.cpp` (real sequence)
- `test/guardratchet_vectors.cpp` (new)
- `scripts/check_shared_vectors.py` (new)

**Problem.** The CDR guard is right on this car, but it is pinned only on synthetic exponentials and 4 real triples. The 96-stretch verdicts live in uncommitted scripts. Algorithms that exist on both sides have only partial vector parity.

**Change.**
- **`ocvStretchVerdicts_733a.json`:** the 96 real window triples from `analysis/ocv/stretch_733a.json`, with raw V0/V1/V2, the per-window n, the board verdict, and the board 12-hour value where one exists. Built from B1.1's fixture by `emit-firmware-vectors.mjs`, with a sha256.
- **App tests:**
  - `restReadings.boardVerdict` reproduces 61 not-slowing / 12 first-step / 8 speeding-up / 3 turned / 10 settled / 2 fitted **exactly**;
  - `looksLikeRelaxation` agrees on every fit;
  - `ocvFit.cdrWorkings` refuses the 10 settled triples as "first-step". This is the documented difference between the CDR-as-specified row and the board's settled branch;
  - every in-band refused formula value is above V2, and 130-413 mV above V12, where a later V12 exists (10 stretches; as built by B2.4). Over all 35 refused stretches the formula is above V2 on 28 only (B5.3 corrected "every refused formula value is above V2").
- **Drain perturbation (OCV-9):** the single exponential (VINF 12.3514, A 0.30, τ 18 min) plus a drain term, over I ∈ {0, 0.05, 0.1, 0.3} A, Ah ∈ {35, 50, 100} and slopes {7.6, 10.5} mV per %. Decisions may only move from accept to refuse as I/Ah grows.
- **Other shared files:**
  - `ocvWindowVectors.json`: the 12 board readings' windows and 20 refused triples;
  - `crankRVectors.json`: real #40, one back-to-back pair, and one post-0.31 crank with pre-crank current;
  - `tempStuckVectors.json`: the real 10-18 10:50-11:30Z sequence (stable 19.75, 44 nulls, the 41.25 spike, then 0x13A0 constant) and the longest natural run (16 min);
  - `railSliceVectors.json`: rows from true 10-18 02:56:30-02:58:30Z.
- **sha256 pins.** Each file carries the sha256 of its canonical rows. The firmware tests declare `static const char* kSharedSha = "<sha>"`, and `check_shared_vectors.py --app <checkout>` compares them. **The #79 crank-gate vector is added with the CrankGate fix (B4.7)**, so no vector ever asserts the bug.
- **`guardratchet_vectors.cpp`** pins `kSohRejectCflags`, the CrankGate thresholds and the OcvWindows constants: 4 mV, 0.70, 0.5 mV, 60 samples per window.

**Validation and acceptance.**
- Exact verdict counts on both sides, with zero app/firmware mismatches on the 96.
- The monotone-refusal property holds on the drain grid.
- Crank R matches between the two sides within 0.01 % for #1-60. For the post-0.31 crank, the difference equals the pre-current term within 0.05 %.
- Freeze sequence: the app flags after `FROZEN_RUN_MIN_S`; the firmware flags within its own thresholds; neither flags the natural run.
- Rail slice: 0 A·s in any app integrator.
- Firmware: `scripts/run_host_tests.sh` and `check_shared_vectors.py` pass. Editing one app row fails both.

**Refusals.** None beyond the existing guards. The existing mutation pins stay: k 0.95 / 0.8 / 0.85 / 0.89, the 59/60-sample boundary, and the millis wrap.

**Risk.** This locks the guard: changing 0.70 or 4 mV breaks 96 real-data assertions on both sides.

**Decision.** D46: keep the CDR guard exactly. Do not restart the windows after the shutdown steps, and do not widen the cap for drain-dominated rests. Both are loosenings.

---

#### B2.5 BASELINE: record the "before" numbers (PRE-13 step)

> **Amended by section 14:** C21.

**Layer:** procedure, done by the session. **Priority/effort:** P0, S.

**Files:** `__tests__/backtest/baseline.json`.

**Change.**
1. Create a `git worktree` at main `5fb267f`. Copy `test-support/`, `scripts/backtest/`, `__tests__/backtest/` and the fixtures into it.
2. Run `node scripts/backtest/run.mjs` there. The adapters reach main's own functions.
3. Run the same at batch-1 head.
4. `node scripts/backtest/record-baseline.mjs` writes both columns, `main_5fb267f` and `batch1`, with the git sha and date, in its own commit.

**Validation.** `record-baseline` refuses a dirty tree, a failing refusal pin, or a missing metric. The main-column values equal the B2.1/B2.2 pins wherever B1.6 did not change behaviour. Where B1.6 did change behaviour (frozen-temperature refusals), the differences are listed.

**Refusals.** The baseline is never written by jest or CI.

**Risk.** None.

---

#### B2.6 FW-ANCHOR: anchor policy, anchor kind and age, learning off (SOC-3, OCV-6, TEM-2 firmware part, SOC-4 items 1-4, OCV-8 firmware text)

> **Amended by section 14:** C8, C24, C28.

**Layer:** both (firmware, plus the app vector files). **Priority/effort:** P0, M.

**Firmware files:**
- `src/main.cpp` (the anchor block, the learn call, line 737)
- `src/Estimate.h`, `src/Soc.h`, `src/SocStore.h`, `src/SocStore.cpp`, `src/Live.h`
- `lib/Ble/src/BleWire.h` (`packRawState` byte 1)
- `src/OcvWindows.h` (comments)
- `test/ocvanchor_vectors.cpp` (new), `test/socwiring_vectors.cpp`, `test/mainwiring_vectors.cpp`, `test/socstore_vectors.cpp`, `test/wire_vectors.cpp`

**App files:** `__tests__/fixtures/firmware_vectors.json`, `__tests__/contractVectors.test.ts`.

**Problem.**
- **Every OCV-method change calls `setSoc`.** In `main.cpp:833-875` (PR #31) that includes 65-minute results, which read 17-186 mV high (9 accepted in 21 days, 4 of them ending at exactly 100 %).
- **A NaN temperature means 25 °C.** 0.33.0 makes NaN the stuck-sensor path, which puts 20-45 mV (2.4-6 points) of error into an anchor in winter.
- **`learn()` runs on those anchors** and has produced only an artefact (0.880 → 0.848).
- **`anchored` never clears**, and the wire carries neither the anchor's age nor its kind. The count ran 91.7 h with no anchor, invisibly.
- **The firmware's own comments contradict the code.** "The ADC is duty cycled while resting" and "k between 0.29 and 0.51" are both wrong.

**Change.**
- **`Estimate.h`:** pure `est::ocvAnchorDecision(ocvw::Method m, float volts, float tempC, bool anchored)` returns {publish, anchor, kind, reason}:
  - publish = m ≠ None && isfinite(volts);
  - anchor = publish && isfinite(tempC) && (m == TrueRested || !anchored);
  - kind = TrueRested ? Rested12h : Rested65;
  - reason ∈ {Anchored, RefusedTempInvalid, Refused65WhileAnchored, None}.
- **`main.cpp` anchor block,** on a method change:
  - always publish the reading to RawState `lastOcv*`; `lastOcvTempC` may be NaN;
  - if anchor, call `g_soc.setSoc(est::socFromOcv(volts, chem, tempC), kind)`;
  - set `g_ocv_unanchored = !anchor`;
  - LOG the reason;
  - set `g_last_ocv_method = method`, so it does not retry every pass;
  - `pollEstimators` ORs in `live::kRawOcvUnanchored` (0x20) while `g_ocv_unanchored` is set.
- **Learning off (SOC-4):**
  - `soc::Tracker::kLearnEnabled = false`, and the learn call is wrapped in `if (soc::Tracker::kLearnEnabled && ...)`;
  - `learn()` stays compiled and host-tested, with the SE derivation in a comment;
  - SocStore gains-blob version 2: loading a version below 2 resets the gains to the seeds {0.70, 0.80, 0.90, 0.88} / {1, 1, 1, 1}, writes them back, and LOGs the discarded values (733a: 0.848);
  - trip totals are not restored across reboots. This is documented as intended.
- **Anchor state in `Tracker`:**
  - `setSoc(pct, kind)` stores `anchorKind_`, `anchorMs_` = millis() and `anchorEpoch_` = `Store.epochNow()` when the clock is trustworthy, else 0;
  - SocStore keys `anc_ep` (u32) and `anc_k` (u8). A snapshot without them restores with age unknown.
- **`packRawState` byte 1** = anchored | kind<<1 | ageCode<<2, where:
  - ageCode = 0 if not anchored;
  - otherwise the age is millis() − `anchorMs_` within this boot, else nowEpoch − `anchorEpoch_` when the clock is synced and `anchorEpoch_` > 0, else unknown;
  - h = max(1, ceil(age / 3600));
  - code = h ≤ 31 ? h : min(62, 31 + ceil((h − 31) / 4));
  - unknown or > 155 h gives 63.
- **O5:** `Store.setSoc(g_soc.soc(), g_soc.anchored() && g_soc.capacityAh() > 0)`, so the log writes 0xffff whenever the estimator's socPct would be NaN.
- **Comments:**
  - `OcvWindows.h:53-54` and `main.cpp:821`: "duty cycling is disabled (CarState.h dutyFor); a window can still be thin after a reboot or a busy loop".
  - `OcvWindows.h:65`: "On 733a the post-drive median d2/d1 is 1.27 (IQR 0.99-1.71); 35 of 37 refused; the refused values read 130-397 mV above V(12 h)". *(B5.3: B2.4 measured the median as 1.25, quartiles 1.00 / 1.62, on the 37 post-drive stretches (`ocvStretchVerdicts.test.ts`); the firmware comment's 1.27 is the data review's figure. Correcting it is a firmware comment-only change, handed to the firmware owner.)*
  - Check whether `main.cpp:1101-1103` or `Soc.h:117-132` is right about NaN in the window divisor, and fix the wrong one.

**Derivation.**
- **Temperature refusal:** the assumed-25 °C error is 1.3 mV/°C × |T − 25| (D1), and the tempco itself is uncertain up to 4.3 mV/°C, so the error has no useful bound.
- **65-minute results anchor only an unanchored counter:** their bias of +17..+186 mV (2-23 points) is larger than a day of counter drift. A fresh or stale board still gets a labelled, low-grade first anchor.
- **Learning off:**
  - one trip's gain has SE = √2 × 2.8 / ΔSoC_chg, which is ≥ 0.79 even at the 5 % floor;
  - the EMA (α 0.1) then wanders ± 0.18, more than the seed's own ± 0.10;
  - the study's learned-efficiency counter scored 0.0 [-2.6, +2.7] against the published count.
- **Age code:** 1-hour resolution to 31 h, then 4-hour steps to 155 h (beyond the longest observed gap, 91.7 h). Rounding up means the age is never under-reported.

**Universality.** Rating- and chemistry-free. The TrueRested clock, the board's continuous-quiet clock, is unchanged.

**Validation and acceptance.**
- **`ocvanchor_vectors.cpp`:**
  - (Extrapolated, 12.60, NaN) → publish, no anchor;
  - (TrueRested, 12.60, 30.0) → anchor, kind 12 h;
  - (Extrapolated, 12.6, 30, anchored) → publish, no anchor;
  - (Extrapolated, 12.6, 30, unanchored) → anchor, kind 65;
  - (None, …) → nothing;
  - (…, NaN volts) → nothing;
  - mutation pins: remove `isfinite`; change `&&` to `||`.
- **`socwiring_vectors.cpp`:**
  - the age-code table: 0 s → 1, 3600 s → 1, 3601 s → 2, 31 h → 31, 31 h + 1 s → 32, 155 h → 62, 155 h + 1 s → 63, 10 days → 63, unknown → 63, unanchored → 0;
  - PR #31's stuck vector drives NaN, and the anchor is refused;
  - with learning off, a 2-hour charge trip followed by TrueRested leaves the gains at the seeds;
  - the existing `learn()` tests are kept, calling it directly.
- **`socstore_vectors.cpp`:** a v1 blob with chg[3] = 0.848 loads as the seeds and reads back as v2. A v2 blob is untouched. Anchor keys round-trip.
- **`mainwiring_vectors.cpp`:** the source calls `ocvAnchorDecision`, gates learn on `kLearnEnabled`, and sets `kRawOcvUnanchored`. The stale strings are gone.
- **Wire:**
  - new firmware-emitted RawState vectors: byte 1 = 0x0F (12 h, 3 h), 0xFD (65-minute, unknown), and byte 2 with bit 5;
  - the app's `firmware_vectors.json` and `contractVectors.test.ts` decode them;
  - **every existing golden hex is unchanged.**
- **Host and build:** `scripts/run_host_tests.sh` and `pio run` pass.
- **What it would have done** (app-side policy replay, in B3.2): the 9 accepted 65-minute anchors are dropped, and the 10-19 TrueRested anchor at the frozen temperature is refused.

**Refusals.**
- No `setSoc` or `learn` from a non-finite temperature.
- No re-anchor from a 65-minute result once anchored.
- No age claim the clock cannot support (code 63).
- The reading itself is still published.

**Wire/firmware.**
- Firmware 0.34.0 branch.
- RawState byte 1 bits 1-7 and byte 2 bit 5 (4.1). No offset moves; older apps decode `anchored` correctly.
- New NVS keys only.

**Risk.**
- Anchors become rarer, so the band grows. That is intended, and it is visible through the anchor age and B3.2's band.
- During a sensor fault the counter stays unanchored. On 10-19 that would have left a larger error than anchoring at 25 °C did. This is stated plainly in the PR.

**Decisions.** D6, D7, D8, D33.

---
### Batch 3: algorithms

#### B3.1 ALG-OCV: rest clock and caps for every resting-voltage reading, the 12-hour truth, the 6-hour projection, phone/board classification (OCV-1 logic, OCV-2, OCV-3, OCV-10 ingest, PRE-5 logic)

> **Amended by section 14:** C19, C20, C36.

**Layer:** app. **Priority/effort:** P0, L.

**Files:**
- New: `src/domain/ocvQuality.ts`, `src/domain/ocvProjection.ts`.
- Changed: `src/domain/ocvFit.ts`, `src/domain/restReadings.ts`, `src/domain/methodsRest.ts`, `src/domain/methodsCore.ts`, `src/ui/MethodComparison.tsx`.
- Tests: `__tests__/ocvQuality.test.ts`, `__tests__/ocvProjection.test.ts`, `__tests__/ocvTruth.test.ts`, `__tests__/restReadings.test.ts`, `__tests__/ocvCdrWorkings.test.tsx`, `__tests__/backtest/ocv.backtest.test.ts` (pin updates).
- New fixture: `__tests__/fixtures/ocvRests_733a_2026-10.json`. It holds the 13 primary rests as raw rows, over [stop − 10 min, stop + 6 h 10 min] and [stop + 11.5 h, stop + 24.5 h], about 400 KB, unedited. Alternatively it is derived from the bbfx fixture through the loader; whichever is used, its sha is pinned.

**Problem.**
- `SETTLED_REST_S` = 4 h drives "Confirmed".
- Rest time is counted four ways:
  1. the board's continuous-quiet clock;
  2. time since engine stop;
  3. quiet time since the last load;
  4. the phone seed's carried-over `rested_s`.
- The panel truth is a mean of everything after 720 min, with no current filter. It reads 10-103 mV low, and is labelled as at 25 °C even beside raw rows. *(B5.3: the range mixes two spaces. Like for like at 25 °C it reads +9.5 to +91.0 mV low (n 10); against the raw 12-hour truth +11.5 to +102.7 mV (n 12) (`ocv.backtest.test.ts`).)*
- The 6-hour projection has a guard hole, and the panel can show a refused formula value only through `m.cdr`.
- Phone-written OCV rows can be misread as board readings.

**Change: `ocvQuality.ts`**
- **Constants:**
  - `OCV_ROUGH_FROM_S` = `WINDOWS_END_S` (3900);
  - `OCV_GOOD_FROM_S` = `TRUE_REST_S` (43200);
  - `OCV_CONFIRMED_FROM_S` = 86400;
  - `OCV_QUIET_MIN_S` = `REST.minSeconds` (1800).
- **`readingCaps({source: 'board-65'|'board-12h'|'log'|'phone', parkedS, quietS, restedS, tempValid, tempC, voltsCalibrated, chemistry})`** returns {caps, clockS, reasons}.
  - The clock: `clockS` = parkedS (time since engine stop, from the log). If there is no log it is the board's `rested_s`, which is a lower bound.
  - **Source caps:**
    - 'board-65' (Extrapolated or SettledTerminal) gets `board-65-prediction`.
    - A direct reading with quietS < 1800 gets `settling-under-65min` (no percentage).
  - **Time caps:**
    - clockS < 3900: `settling-under-65min`;
    - clockS < 43200: `rest-under-12h`;
    - clockS < 86400: `rest-under-24h`.
  - **Condition caps:** an invalid temperature gives `temperature-invalid`, and the percentage is withheld (B1.6). A temperature or chemistry outside the provenance box gives `outside-validated-domain`.
  - **Confirmed** is possible only with clockS ≥ 86400, `voltsCalibrated`, a valid in-box temperature and a flooded battery. Even then the `relax-beyond-12h` term (`unresolved-term`) holds it at Good until that term is resolved (D4).
- **`observedSettling(restsWithV12)`** returns this battery's own max(V_h − V12) at each settling horizon, for `bands.settlingBoundV`. It only ever raises the bound.
- **`qualifiedReading(volts, ctx)`** returns {voltsQ, socQ}:
  - `voltsQ` (rest_volts) uses the voltage-gain and EMA-lag terms.
  - `socQ` (charge_pct) uses `socFromVoltsBand` with the voltage, settling, beyond-12 h, tempco and chemistry terms, plus the caps above.

**Change: `restReadings.ts`**
- `bestOf` attaches `quality: {voltsQ, socQ, clockS}` to Best. The selection order and `SETTLED_REST_S` as the "direct" floor are **unchanged**, so no reading changes value.
- `settledFully` = socQ tier good or confirmed.
- `finish()` grades the first 65-minute reading against the "at-12h" direct reading first: 12 h after the stop, 30 min or more of quiet, parkedS ≤ 12 h + 5 min. Only without one does it use the board's 12-hour reading, labelled with its true parkedS ("the board's reading 19.4 h after the engine stopped").
- `parkedPeriods` adds `stopGapS`: the seconds from the last row at 13.2 V or above to the rest's first row.
- **OCV-10 ingestion.** A stored row is "board" only if both hold:
  - `soc_method` is not a phone method;
  - it matches an `estimator_state` board reading within `SAME_READING_S` (2 s), or there are no board reads for that period and `rested_s` falls in the 3900 / 43200 ± 60 bands.

  Otherwise it is "phone", and its parkedS comes from the log.

**Change: `ocvFit.ts` (OCV-3)**
- `RestPoint` gains `amps?: number|null` and `tempValid?: boolean`. `currentRest` and `allRests` pass them through.
- **`measured12h(rest, corrected)`:**
  - rows with t in [720 − 5, 720 + 5] min that are quiet (|I| < 0.5 A or amps null, and V < 13.2 V);
  - refused as `load-near-12h` if any row with |I| ≥ 0.5 A lies in [T − 35, T + 5] min;
  - refused with fewer than 3 rows;
  - the value is the median;
  - the corrected value is the median of `at25C(row)`, and requires `tempValid` on every row used, else null `temperature-invalid`.
- **Constants:** `OCV_TRUTH_HALF_WINDOW_MIN` = 5, `OCV_TRUTH_QUIET_BEFORE_MIN` = 30, `OCV_TRUTH_MIN_ROWS` = 3.
- **Two truth rows replace one:**
  - 'measured-12h', labelled "Measured 12 h after the engine stopped (raw)";
  - 'measured-12h-25c'.
  - Basis for both: "The quiet terminal voltage 12 h after the engine stopped (median of the readings within 5 minutes). Not the settled OCV: on this car it was still falling 5-17 mV/h at 12 h and fell another 14-71 mV by 24 h." *(Corrected 2026-10-21 by B3.1: this first said "2-10 mV/h at 12 h", which is the average fall from 12 h to the next start (1.9-9.7 mV/h); the slope at 12 h by least squares over 11.5-12.5 h is -5.2 to -16.8 mV/h on 12 rests. The 14-71 mV is 3 rests.)*
- `OcvEstimate` gains `basis: 'raw'|'25c'` and `role: 'method'|'truth'`.
- **25 °C computations** (`window()`, `lsq()`, `cdrWorkings(corrected)`) exclude points whose `tempValid` is false or whose `tempC` is null. They refuse `temperature-invalid` when more than 10 % of any window's points, or of the fit set, are excluded, or when a minimum (20 points for fits) is no longer met.
- `at25C` returns null for a null temperature.
- **Both screens** exclude rows with |I| ≥ 0.5 A, and rows within `REST.minSeconds` after one, from fits and windows. t is still measured from the engine stop.

**Change: `ocvProjection.ts` (OCV-2)**
- **Constants:**

  | Constant | Value |
  |---|---|
  | `PROJECTION_AT_S` | 21600 |
  | `PROJECTION_WINDOW_S` | 3600 |
  | `PROJECTION_K_S` | `TRUE_REST_S` − `PROJECTION_AT_S` = 21600 |
  | `PROJECTION_MIN_RUN_S` | 5400 |
  | `PROJECTION_MAX_STOP_GAP_S` | 30 |
  | `PROJECTION_MAX_LOG_GAP_S` | 300 |
  | `PROJECTION_RAIL_A` | 1000 |
  | `PROJECTION_PAUSE_START_MAX_S` | 300 |
  | `PROJECTION_PAUSE_GUARD_S` | 1800 |
  | `PROJECTION_SLOPE_SANE_V_PER_H` | [-0.030, -0.005] |
  | `PROJECTION_NB_MIN` | 5 |
  | `PROJECTION_NB_DT_C` | 5 |
  | `PROJECTION_NB_DS_V_PER_H` | 0.004 |
  | `PROJECTION_NB_DV` | 0.040 |
  | `PROJECTION_BAND_FLOOR_V` | 0.023 |
  | `CHI2_025` (lower quantiles, linear interpolation) | {5: 0.831, 6: 1.237, 7: 1.690, 8: 2.180, 9: 2.700, 10: 3.247, 12: 4.404, 15: 6.262, 20: 9.591, 30: 16.791} |

- **`projectionInputs(rest, stopGapS, tempRows, tempStuck)`**: the first rule that fires is the refusal.
  1. The engine stop was observed and stopGapS ≤ 30, else `no-stop` / `stop-gap`.
  2. Rows exist at or after t6 = stop + 6 h, else `too-early`.
  3. Up to t6:
     - no row gap over 300 s, else `log-gap`;
     - no |I| ≥ 1000 A, else `rail`;
     - the last row at or before t6 is quiet, else `wake-at-6h`.
  4. The EMA:
     - it is computed causally on rows ≤ t6;
     - `emaAt(t6)` and `emaAt(t5)` both exist, else `no-ema`;
     - they are in the same segment, else `window-broken`;
     - if that segment is a restart, it began at or before t6 − 5400, else `run-too-young`.
  5. **Pause position.** Every logged disturbance (a run of |I| ≥ 0.5 A rows) that starts in [t5 − 1800, t6] must start in [t5, t5 + 300], else `pause-in-window`. `disturbanceClass` is 'clean' or 'start-pause'. `formulaVolts` = EMA6 + 6 h × S60 is set from this step on.
  6. S60 ∈ [-30, -5] mV/h, else `slope-not-falling`.
  7. The temperature at t6 is valid per `ocvTempValid` (median of the valid quiet rows in (t6 − 600, t6]), else `temp-invalid`.
  8. **Self-validation against comparable earlier rests.** Neighbours are this battery's earlier completed rests with:
     - the same `disturbanceClass`;
     - a valid T6;
     - steps 1-7 passed;
     - a measured raw V12;
     - |ΔT6| ≤ 5 °C, |ΔS60| ≤ 4 mV/h, |ΔEMA6| ≤ 40 mV.

     Then:
     - n < 5 → `too-few-comparable`;
     - any neighbour with |error| > 23 mV → `comparable-outside-band`;
     - otherwise volts = `formulaVolts` and bandV = max(0.023, 2 × RMS_nb × √(n / CHI2_025[n])).
- `Projection12h {volts|null, formulaVolts|null, emaAtH, emaBack, slopeVPerH, tempAtH, disturbanceClass, neighbours|null, bandV|null, refusal}`. The value is null on every refusal.

**Change: `methodsCore.ts`, `methodsRest.ts`, `MethodComparison.tsx` (PRE-5)**
- `MethodResult` gains `qualified?: Qualified` and `shownNotUsed?: {volts, reason}`.
- `restVoltageMethods(r65, ema, proj)` gets a third row, `rest-proj12h`, "Projected 12-hour voltage (EMA slope at 6 h)". It is **not primary** and shows no percentage. Its `qualified` has:
  - terms: method error ± bandV, plus volts ± 0.5 %;
  - caps: `projection`, and `outside-validated-domain` outside the neighbour box.
- `shownNotUsed` is set only for refusals 6-8, where the window was intact.
- `MethodComparison.refusedFormula` returns `m.value == null ? (m.cdr?.refusal != null ? m.cdr.formulaVolts : m.shownNotUsed?.volts ?? null) : null`, rendered as "(formula X.XXX V - not accepted: <reason>)".
- **Projection caveat:** "Straight line through the last hour of the 10-minute average, read at 12 h after the engine stopped. Shown only when at least 5 earlier rests of this battery like this one (board temperature ±5 °C, slope ±4 mV/h, voltage ±40 mV) were checked against their 12-hour reading and all fell within ±23 mV; band ±{bandV} mV. Developed on one car (2015 Camry, short wake at +5 h), October 2026. Raw volts at 12 h - not the settled OCV, which keeps falling - and the voltage channel has not been checked against a meter (±31-63 mV possible)."
- **Row tiers from B1.5:**
  - CDR rows: cap `single-observation`, plus a method-error bound of +130 mV (the worst observed on answered rests). Result: Rough.
  - Fits (power-law, stretched, exponential): a one-sided method-error bound of 1.25 × max(fit − V12) at the fitted horizon, computed by B2.1. Result: Rough or withheld.
  - EMA row: labelled "tracking average (a reading, not a forecast)".

**Derivation.**
- **Time thresholds:**
  - 65 min is the end of the CDR windows;
  - 12 h is the CDR's TrueRested;
  - 24 h is BU-903's recommended rest;
  - 30 min of quiet is the measured wake recovery: within a median +2.2 mV of the pre-wake trend by +30 min.
- **The projection:**
  - k = 6 h, a straight line, with nothing fitted to the rests it is scored on;
  - the 6-hour horizon, the 60-minute window and the 90-minute age guard *were* chosen on the same 10 rests. This is disclosed;
  - 300 s: the validated pauses start 5.001-5.018 h after the stop, rounded up to 5 minutes;
  - the pause rule cuts the sweep from 110 to 31 accepted cases of 170, and the worst error from 47.3 to 37.3 mV;
  - the 3 accepted cases beyond ± 23 mV are wakes that fell between 60-second log rows. B5.2 closes that gap in firmware;
  - neighbour limits are design choices: about 1/6, 1/2 and 2/5 of the validated spans;
  - the 23 mV floor = 2 × the 11.4 mV bootstrap upper bound;
  - the χ² factor is the standard one-sided 95 % upper bound on an RMS.
- **Truth:** the study's target (a), the CDR's 12 hours. 3 rows tolerates gaps at the 60-second cadence.

**Universality.**
- The caps depend only on time, chemistry and temperature; there is no CCA or Ah term.
- The settling bound only adapts upward.
- The projection ships no battery-specific constant. A battery earns acceptance from its own earlier rests, separately for each disturbance class and each neighbourhood. A car without the +5 h wake ('clean') is validated separately; 733a has 0 clean rests today.

**Validation and acceptance (real data):**
- **Caps on the 13-rest fixture, at 65 min, 4, 6, 8, 11, 12 and 24 h:**
  - no SoC figure on 733a is above Rough;
  - every 'board-65' reading is at most Rough;
  - nothing is Confirmed.
- **SoC band coverage.** At H ∈ {65 min, 2, 4, 6, 8, 10, 11 h}, wherever the figure is not withheld, the band must contain the SoC implied by the same rest's own V12. Required: 13 of 13 in-sample, and 12 of 13 or better per horizon in LOO, with the knots refitted from the other 12. The Falcon 09-28 rest (graded -114.2 mV) gets its tier at its true clocks, and its slides lie inside the bound.
- **OCV-3 truth:**
  - measured-12h raw = 12.637 (#40), 12.587 (#57), 12.610 (#89), each ± 0.5 mV;
  - #89 at 25 °C is null (`temperature-invalid`);
  - on all 13 rests the raw truth equals the dataset's v_at(stop + 12 h) ± 0.5 mV;
  - the PR prints the old and new truth for each rest (expected change -10..-103 mV) and every method's old and new error;
  - no raw method is scored against a 25 °C truth, or the reverse;
  - the `ocvFit` golden values on the Falcon `rest20260927.json` are unchanged except for null-temperature rows;
  - synthetic refusals: a load at 11 h 40 min; 2 rows; 11 % null temperatures, which refuses the 25 °C rows while the raw rows still answer;
  - the vehicle and rest screens produce identical estimates for one rest (`restLinkWindow` fixture).
- **OCV-2 regression pins** (in-sample, labelled as such):
  - #40: `formulaVolts` 12.62898, `emaAtH` 12.70097, S60 -0.01200 V/h, T6 33.63, class start-pause;
  - #57: 12.58857, -0.01717, 43.38;
  - #89: `window-broken`;
  - #102: `temp-invalid`, `formulaVolts` 12.61554 (measured 12.623).
- **OCV-2 prequential results on the 13 rests:**
  - #33, #91, #95: `window-broken`;
  - #45, #50, #55, #68, #73: `too-few-comparable` (0 neighbours);
  - #63 (2 neighbours), #71 (3), #78 (1): `too-few-comparable`;
  - **#82 accepted: 12.59375 V, band 0.029 V;**
  - every accepted |error| ≤ bandV.
- **OCV-2 mutation sweep** (ported from `pause_rule3.py`):
  - exactly 31 of 170 accepted;
  - every case with a logged load row in [t5 − 1800, t6] outside [t5, t5 + 300] is refused `pause-in-window`;
  - every accepted case beyond ± 23 mV has no logged load row.
- **OCV-2 study mutations:**

  | Mutation | Expected refusal |
  |---|---|
  | Truncate at 5.9 h | `too-early` |
  | Stop gap 60 s | `stop-gap` |
  | A 1,200 A row at 3 h | `rail` |
  | A 4-minute 1.0 A load at 5.5 h | `window-broken` |
  | A 50 s 0.6 A load at 5.8 h | `pause-in-window` |
  | A +30 mV ramp over 5-6 h | `slope-not-falling` |
  | Temperature frozen at 19.63, or TEMP_STUCK | `temp-invalid` |

- **OCV-2 synthetic** (B2.3 generator, Ah 35-100, I 0.02-0.3 A, T -20..60):
  - no value without at least 5 neighbours;
  - 5 neighbours all inside the band → accepted;
  - one neighbour at 24 mV → refused.
- **OCV-2 cross-board:** the Falcon is refused, with no accepted value on 7402.
- **OCV-2 isolation:**
  - the value is null on every refusal, and `formulaVolts` never reaches it;
  - a source scan shows that `socEstimation.ts`, `sohEstimation.ts`, `store.ts`, `restReadings.ts`, `history.ts`, `alerts.ts` and `lib/crankAnchors.ts` never import `ocvProjection`;
  - the constants are in the ratchet.
- **OCV-10 classification:** on `rests_2026-10-02.json`, all 12 733a board rows are still classified as board rows.
- **Backtest:** the B2.1 acceptance rule holds, with before/after numbers in the PR.

**Refusals.**
- No percentage before 65 minutes, or while a wake is recovering (under 30 minutes of quiet).
- No Good before 12 hours. No Confirmed without a calibrated voltage, 24 hours, a flooded battery, a valid in-box temperature and the beyond-12 h term resolved.
- A board-only reading never gets a longer clock than its own `rested_s`.
- A 65-minute prediction is never above Rough.
- The projection shows a value only when accepted, and the formula only for refusals 6-8. It is never primary, never a percentage, and never feeds a seed, an anchor, the SoC gate, a dot or a headline.

**Wire/firmware.** None.

**Risk.**
- Raising the panel truth makes every method look 10-103 mV better on long parks (B5.3: +9.5 to +91.0 mV at 25 °C, n 10; +11.5 to +102.7 mV raw, n 12). The PR shows a before/after table.
- The tiers get worse. That is intended.

**Decisions.** D3, D4, D5, D26, D43.

---

#### B3.2 ALG-SOC: phone integrator, seeding, the board count as headline, the charge-figure qualifier, and the log-integral current guard (SOC-6 logic, SOC-7, PRE-3 logic, SOC-8 logic, OCV-1 seeds, OCV-10 live-row threshold, board-capacity cross-check)

> **Amended by section 14:** C1, C5, C13.

**Layer:** app. **Priority/effort:** P0, L.

**Files:**
- `src/domain/socEstimation.ts`, `src/state/store.ts`, `src/state/fleetCharge.ts`, `src/domain/methodsSoc.ts`, `src/domain/plausibility.ts`, `src/domain/trips.ts`
- Tests: `__tests__/socCharge.test.ts` (new), `socSeed.test.ts`, `socProvenance.test.ts`, `chargeSurvivesAFreshPhone.test.ts`, `displayFigures.test.ts`, `fleetLastRest.test.ts`, `plausibility.test.ts`, the trips tests, `__tests__/backtest/soc.backtest.test.ts` (pin updates)

**Problem.**
- **The phone pulls toward a voltage that reads high.** From 30 minutes of quiet it pulls toward the live terminal voltage, and reaches Confirmed at 4 hours, where it reads +6.5 points high on average.
- **Rest time leaks across disconnects.** Seeds carry `rested_s`; `loadSocState` restores `rested_seconds`; any persisted state of any age wins.
- **A null temperature freezes the counter** (B1.6 fixed the call; the semantics are here).
- **An unknown capacity falls back to 60 Ah.**
- **The headline is the phone integrator,** which never counts while disconnected.
- **The "voltage" tier is unlabelled** for how long since the engine stopped.
- **Log-derived trip Ah integrates the +1,200 A rail rows.**
- **The board's `capacityAh` is never cross-checked.**

**Change: `socEstimation.ts`**
- **SOC-7, when the phone may pull toward the OCV:**
  - `SOC_ANCHOR_REST_S` = `TRUE_REST_S`;
  - `stepSoc` applies the OCV pull only when quiet, `restedSeconds` ≥ 43200 of **phone-observed** quiet, and `tempValid`. It is then the existing hard re-anchor;
  - before that it only integrates;
  - with `tempValid` false it integrates and does not pull.
- **SOC-7, seeding and persistence:**
  - `socStateFromOcv` sets `restedSeconds` to 0, always;
  - `seedSocFromOcv` returns null unless `rested_s` ≥ 43200 − 60. That also covers `seedSocFromLiveEstimator` and the `refreshFleet` and connect fallbacks;
  - seed confidence = `TIER_CONFIDENCE` of the seed reading's tier;
  - `freshenLoadedSocState(row, nowS)` sets `rested_seconds` to 0, refuses (null) a row with now − `updated_at` > `MAX_OCV_SEED_AGE_S`, and otherwise adds the gap to the band's drift.
- **SocState** gains `anchorKind` ('rested12h'|'seed12h'|null), `anchorEpochS`, `anchorParkedS`, `anchorTempC`, `anchorTempValid` and `anchorVoltsCalibrated`, persisted in the B1.3 `soc_state` columns.
- **`capacityFor(battery)`:**
  - `rated_ah` → 'rated';
  - else `rated_cca`/10 → 'cca';
  - else null, and there is no phone step.
- **`shouldRecordLiveOcv(restedS, flags, tempValid)`:**
  - the threshold becomes `TRUE_REST_S`, counted in phone-observed quiet (OCV-10);
  - a phone row uses `soc_method` 'phone-live-v2' and `socFromOcvChecked`.
- **`chargeFigure` returns `{...ChargeFigure, q: Qualified}`, choosing the first tier that applies:**
  1. **Board count (new, SOC-6).** Used when the board reports the anchor byte (`rawStateMeaning` says 0.34.0 or later), its soc is anchored, and the B3.2 band is not withheld.
     - Terms come from `bands.counterTerms`:
       - anchor terms from the anchor kind. rested12h means the reading terms at clock ≥ 12 h: voltage, beyond-12 h, tempco, table. rested65 or restored means cap `board-65-prediction` plus 312 mV settling plus beyond-12 h; this is effectively withheld;
       - drift over the hourly board temperatures since the anchor, from the log.
     - A value older than 6 h is labelled "last count, X h ago".
     - **Board capacity cross-check:** if RawState `capacityAh` differs from `capacityFor(battery)` by more than 1 Ah, this tier is refused with "board counting with N Ah, battery says M Ah - re-send the battery to the board".
  2. **Phone measured.** An anchored SocState with `counterTerms` since its anchor.
  3. **Voltage (SOC-8).**
     - Terms: settling from the hours since the engine stopped (`RawState.parkSeconds` when live, else the log's last row at 13.2 V or above; unknown means the 65-minute bound), plus voltage, tempco, table and beyond-12 h.
     - Label: "estimate, reads high · N h after engine off".
     - With today's terms this is withheld below about 10 h.
  4. **Last rest.** The anchor band plus cap `single-observation`. If any engine row is newer, the caption says "has been driven since".
- **`socQuality`** stays exported for the current alert code until B4.4 switches the gates. It is then documented as legacy.

**Change: other files**
- **`store.ts`:**
  - `stepSoc` uses `capacityFor`; there is no 60 Ah fallback;
  - connect seeding uses `pickSocSeed` over `freshenLoadedSocState`;
  - `recordOcv` from the live path uses the phone `soc_method`;
  - `estimator_state.anchor_byte` and `firmware` are stored on each read.
- **`fleetCharge.ts`:** seeds only from readings of 12 h or more, with confidence from the tier.
- **`methodsSoc.ts`:** every row carries `qualified`.
- **`plausibility.ts`:** `isImplausibleCurrentSample(volts, amps, shuntMicroOhm)` with B4.7's exact rules and constants:
  - kRailFrac 0.95, kRFloorOhm 0.001, kOcvFloorV 11.6, kOcvCeilV 13.1, kNoiseA 5.0;
  - full scale = 1.2 / (10 × R).

  They are local constants with a provenance comment. B4.7 adds the cross-repo equality test against `firmware_vectors.json` `currentGuard`.
- **`trips.ts`:** skips flagged rows, as it does gaps, and counts them.

**Derivation.**
- **12 h** is the CDR's rested definition. Removing the earlier pull removes the mechanism behind the +6.5-point bias.
- **Counting without temperature:** the integrator's current term has no temperature dependence, so refusing to count would be the error. Refusing to pull is the guard.
- **Band constants:** 4.5.
- **The board count runs all the time at full rate;** the phone misses every disconnected hour.

**Universality.**
- Everything scales with `capacityFor` (1/Ah), the chemistry's OCV slope, temperature through the offset band and the capacity factor, and each board's calibration state.
- With no rating there is no counter at all, rather than an assumed 60 Ah.

**Validation and acceptance.**
- **Unit tests:**
  - the first quiet frame after a 43200 s seed is **not** Confirmed. This is the untested gap the study found at `chargeSurvivesAFreshPhone.test.ts:563`;
  - a seed's `restedSeconds` is 0;
  - a 3900 s live reading returns null. The existing 3900 s seed pin is updated with the reason, not deleted;
  - a 13-hour-old persisted state is refused;
  - a null temperature still integrates: 36 A for 60 s gives -0.6 Ah, with no pull;
  - no rating means no step;
  - the `fleetLastRest` 5-hour reading no longer seeds. The expectation moves toward refusal, with the reason in the test name;
  - tier 2 at 3 h after engine off is labelled "reads high · 3h after engine off" and is withheld or Rough;
  - with no stop time it is treated as 65 minutes;
  - a board count with mismatched capacity is refused.
- **Real replays:**
  - `stepSoc` at 2 Hz over the real rests (`ocvEmaRests_733a.json`, `rests_2026-10-02.json`): no pull and no Confirmed before 12 h; the first anchor equals `socFromOcv(V)` ± 0.5 points; its bias is reported against target (a) and against the board's TrueRested;
  - **counter band coverage on 733a:** at the 12-hour truth times, the band covers ≥ 11 of 12 truths, separately for the published count, the rail-removed replay and the B2.6 anchor-policy replay;
  - the faulted interval (10-18 02:50Z to the 10-19 anchor) is withheld 100 %;
  - no Good or Confirmed figure anywhere on 733a;
  - the counter-alone drift between consecutive truths is covered 100 %.
- **Anchor-policy replay (B2.6 in TypeScript):**
  - all 9 accepted 65-minute anchors are dropped, and the count of first anchors after a stale restore is pinned (expected 0-1);
  - the 10-19 TrueRested anchor is refused;
  - RMS, mean and paired deltas against the published count and the running mean are reported with CIs;
  - **acceptance is the event pins plus coverage, not an RMS gain.**
- **Synthetic Monte Carlo** (B2.3 generator): 2,000 seeded 7-day histories over CCA 300-1000, Ah 35-100, flooded/AGM/EFB, seasonal mean -20..40 °C ± 10 °C diurnal, true offset within the band, gain ± 3 %, efficiency 0.8-0.98, capacity 0.7-1.0, self-current 10-30 mA, anchors every 1-5 days with truth noise σ 2.8 points × (8 mV / chemistry slope).
  - Required: ≥ 95 % of hourly true SoC within the band.
  - Required: Confirmed never issued without (12 h kind, calibrated, valid temperature, resolved terms).
  - Reported: the over-coverage ratio.
- **Plausibility:** the two real rail rows (10-18 02:56:44, 11.478 V / +1200 A and 02:57:03, 11.912 V / +1200 A) are flagged; none of the other 87,431 733a log rows are; trip Ah on `lukesmobile_2026-10-02_drive.json` is unchanged.
- **Backtest:** the B2.1 acceptance rule holds.

**Refusals.**
- No OCV pull before 12 h of phone-observed quiet, or without a valid temperature.
- No seed from a reading under 12 h. No resurrection of a phone state older than 12 h. No rest-clock carry-over across disconnects.
- No phone counter without a rating.
- No board count shown when its band is withheld, or when its capacity disagrees.
- No rail rows in log-derived Ah.

**Wire/firmware.** Reads B1.4's decoded fields. It degrades to the phone tier on firmware without the anchor byte.

**Risk.**
- The Charge headline will read Rough or "—" on 733a until the zero and `cal volts`. That is honest, and the screen names the procedure (section 10).
- Switching the headline to the board count changes the displayed number. Both sources are shown in the methods panel with their basis.

**Decisions.** D9, D10, D3, D39.

---
#### B3.3 ALG-SOH: the health gate, temperature normalisation, headline eligibility, intervals, reference, wear trend, capture revisions, one resistance (SOH-1 app, SOH-4/TEM-8 app, SOH-5, SOH-6, SOH-7, SOH-8, SOH-9, SOH-11, SOH-12, SOH-13 accepted parts, SOH-14 logic, OCV-7, TEM-1 refusals, TEM-9 method row)

> **Amended by section 14:** C2, C3, C4, C11, C16, C17, C18, C27, C29, C35.

**Layer:** app. **Priority/effort:** P0, L.

**Files:**
- **Changed:** `src/domain/sohEstimation.ts`, `src/domain/crankAdmission.ts`, `src/domain/crankQuality.ts`, `src/domain/methodsSoh.ts`, `src/domain/chemistry.ts` (`CRANK_FLOOR_V` doc only), `src/lib/crankAnchors.ts`, `src/lib/tempHealth.ts` (`markRestClass`, capture-revision backfill), `src/state/fleetHealth.ts`.
- **One line:** `src/lib/dq/index.ts` (registers the capture detector).
- **New:** `src/domain/restClass.ts`, `src/domain/wearTrend.ts`, `src/domain/firmwareTimeline.ts`, `src/lib/dq/detectCapture.ts`.
- **Tests:** `__tests__/sohEstimation.test.ts`, `tempMethods.test.ts`, `crankQuality.test.ts`, `wearTrend.test.ts` (new), `restClass.test.ts` (new), `captureRev.test.ts` (new), `sohUniversality.test.ts` (new), `methodsSoh.test.ts`, and the `__tests__/backtest/soh|cranks|eol.backtest.test.ts` pins.

**Merge order:** after B3.5.

**Problem.**
- **The SoC gate trusts high anchors.** The R3 anchors from 4-12 h of rest read 79-165 mV high, so the 70 % gate leans toward admitting cranks. Anchors are also converted at the crank's temperature, not their own.
- **The app grades cold cranks.** It admits cranks at 0 °C and below, which the CDR and the firmware refuse.
- **A single spurious temperature read would be normalised in.**
- **Arrhenius is primary,** and the headline caption prints its range.
- **The headline mixes rested starts with warm restarts.**
- **The headline label sits on the 65 % line.** It is a point estimate compared with literals.
- **There is no rating guard.** A null `rated_cca` is graded as 600 CCA.
- **The end-of-life slope is not robust.** It is per-crank OLS across capture breaks, on a 30-record window.
- **Two screens show two different resistances.**
- **No row records its capture version.**
- **#79-84 pass the app's sign-blind admission mirror.**

**Change, by part.**

**SOH-1 (app mirror)**
- In `crankAdmission.ts`, a record is admissible only if i ≤ −`MIN_CRANK_AMPS`: `if (!(i <= -MIN_CRANK_AMPS)) return false`.
- A record carrying `CFlag.PRE_SIGN_FIX` returns false.

**TEM-1 refusals**
- `measurementRefusal` gains `dq-temperature` first. Once equivalence on the fixture holds, it replaces the `tempFrozen`-only path.
- It also gains `dq-rail`, `dq-setup` (GROUND_TEST and INSTALL_CHANGE for crank_r) and `dq-boot`.

**SOH-5 and OCV-7 (the gate)**
- `restedVoltsBefore` returns the whole `RestedAnchor {volts, tempC, tempValid, clockS, epochS}`. Log anchors carry clockS = time since the engine stopped.
- The two charges, each at its own temperature:
  - socAnchor = `socFromOcvChecked(volts − bands.settlingBoundV(clockS/3600), chem, anchor.tempC, anchor.tempValid)`;
  - socCrank = `socFromOcvChecked(c.vRest, chem, c.tempC, valid)`.
- The gate is `max(socAnchor, socCrank) ≥ MIN_SOC_FOR_SOH`. It compares charges, not volts.
- Anchors under 4 h are still not anchors.
- New refusal **`too-cold`** when `c.tempC` ≤ 0.
- New refusal **`temp-implausible`** when |c.tempC − median(log temp_c over [t − 600, t − 5])| > 15 °C, with 5 or more log rows.
- Hints for both. The `MIN_SOC_FOR_SOH` comment is updated (the Falcon reads 19-28 % on the current curve).
- The test "five cold and five warm starts read 41 %" keeps proving that normalisation happens before the median. Its cold set moves to +5 °C, and a separate test asserts that -20 °C cranks are refused as `too-cold`. Neither assertion is weakened.

**SOH-6 (temperature normalisation)**
- `CDR_CHECKED_MIN_C` = 21 and `CDR_CHECKED_MAX_C` = 60. `cdrCurveUncertainty` lives in `bands.ts`.
- In `tempMethods`, `temp-cdr` becomes primary.
- `temp-arrhenius` becomes non-primary, labelled "Arrhenius (beta 1500 K) - rejected by this battery's data", with the caveat: "Crank-to-crank scatter 13.7 % against 2.5 % for the CDR curve on 68 starts, and 11.5 % against 2.4 % on starts after 8 h or more of rest; it assumes about 1.5 %/°C where the data show under 0.2 %/°C at 21-67 °C."
- The `r0-endpoint-arrhenius` row gets the same label.
- The text "~40 min lag" becomes "follows engine-bay air within minutes; the battery lags by hours", together with the stale comments about normalising with Arrhenius.
- `tempMethods.test.ts`: the pin "Arrhenius leads only as the default" changes deliberately to "CDR is primary", citing the data.

**SOH-7 (rested starts)**
- `restClass.ts`, `restedStart(c, logRows)`:
  - `CFlag.REST_8H` set (firmware 0.34.0 and later) → 'rested';
  - else any row at 13.2 V or above in [t − 8 h, t − 120 s] → 'restart';
  - else full coverage by kept rows with no gap over 1200 s and no row at 13.2 V or above → 'rested';
  - else 'unknown'.
- `markRestClass` in `tempHealth.ts` stores the result as app-only `restClass`, with a rollup fallback.
- The headline's band set = measurement-grade **and** 'rested'.
- `sohMethods` gains three labelled rows, each with its interval:
  - "Overnight starts (8 h or more, the headline)";
  - "All measurement-grade starts";
  - "Restarts within 8 h".

**SOH-8 (headline interval and window)**
- `HEADLINE_WINDOW_DAYS` = 45. `headlineWindow(cranks, atS)` keeps epochs in (atS − 45 d, atS], newest first. `computeSoh` uses the newest 10 eligible.
- `SohResult` gains:
  - `precisionLo` / `precisionHi`: R_ref/R_hi and R_ref/R_lo from `bands.medianInterval`, capped at 1;
  - `coverage`, `asOfEpochS`;
  - `q`: the full Qualified figure from `bands.sohTerms`.
- **`band`**, on the precision interval:
  - 'replace' if precisionHi < 0.65;
  - 'threshold' if precisionLo < 0.65 ≤ precisionHi;
  - 'watch' if precisionHi < 0.80, or if the interval straddles 0.80;
  - 'good' only if precisionLo ≥ 0.80;
  - 'unknown' if n < 3.
- `sohBand(soh)` is exported, so the theme stops using literals (TEM-6(2)).
- `fleetHealth.ts` uses `DB.listCranksForBattery(device, battery, 500)` filtered by `headlineWindow`.

**SOH-9 (reference)**
- `CCA_DERATE_BY_CHEM` = {Flooded, AGM, EFB, Gel: 0.42}, plus `DERATE_CHECKED` = {Flooded: 'rule of thumb', others: null}. `expectedNewResistance(cca, chem)` uses it.
- A non-flooded chemistry gets the caption "reference not checked for <chem>" and the cap `outside-validated-domain`.
- `fleetHealth` passes `rated_cca` as it is. With no rating and no baseline, the band is 'unknown' with "Set the battery's CCA rating to grade health".
- `baselineFromCranks` requires 5 rested starts in one capture segment, each at 21-60 °C. The 60-day `NEW_ENOUGH_S` stays.
- New row "Change since monitoring began": the median R25 of the newest 10 rested starts over that of the first 10 in the same segment, with an interval. Labelled "relative, not health".
- A 'catalog-midpoint' rating widens the interval through `bands.sohTerms`.
- A non-SAE rating standard gets a caption only.

**SOH-11 (wear trend), `wearTrend.ts`**
- Signature: `wearTrend(cranks, {rRef, ratedCca, chemistry, anchors, nowS})` returns `{status, reason, slopePctPerYr, sePctPerYr, t, nDays, spanDays, usedCovariate, monthsLo, monthsMid, monthsHi, atThresholdNow}`.
- **Data:**
  - all battery cranks (`listCranksForBattery` with no limit);
  - measurement-grade, rested, and the newest capture segment only;
  - day means of ln R25, by the phone's local day.
- **Fit:**
  - if at least 10 day means have T_day < 25 °C and min(0, T_day − 25) spans 8 °C or more, X = [1, t_yr, min(0, T_day − 25)];
  - otherwise drop day means below 21 °C and use X = [1, t_yr];
  - OLS, with the SE from the residuals.
- **Publish only if:** nDays ≥ 20, span ≥ 90 days, slope > 0 and t ≥ 2.0.
- **Months to the condemn line:**
  - R_now = exp(fit at the last day);
  - R_cond(d) = (baseline ?? 5.4·d/CCA)/0.65;
  - months(s, d) = 12·ln(R_cond(d)/R_now)/s;
  - mid uses (s, 0.42), lo uses (s + 2SE, 0.35), hi uses (s − 2SE, 0.50).
- `atThresholdNow` = R_now ≥ R_cond(0.42), and it is shown only when the band is 'threshold' or 'replace'.
- `projectMonthsRemaining`, `SohResult.monthsRemaining` and the `eolMethods` 'soh-regression' row are removed. `eolMethods` takes a `WearTrend`, and the qualifier decides whether it is shown (B1.5).

**SOH-12 (provisional health)**
- Soft sources, in order:
  1. 1-2 rested starts;
  2. measurement-grade restarts, captioned "from restarts after a drive";
  3. below-gate and rest-uncertain cranks.
- Only from the newest segment.
- Never from no-start, no-temperature, temp-frozen, too-cold, temp-implausible, rest-too-low or clipped cranks.
- It reports lo/hi from `medianInterval`, and never sets a band or an alert.

**SOH-13 (accepted parts)**
- `CRANK_FLOOR_V` = 9.6 is documented as the BCI load-test floor: half the rated CCA for 15 s, battery at 21 °C or warmer.
- `isWeakCrank` keeps 9.6 V flat. The temperature table is **rejected** (D18).

**SOH-14 (one resistance)**
- `lastMeasurableCrank`, the `sohMethods` inputs and the `eolMethods` R0 all use `internalResistance(c)` with CDR R25. The board's `r_int` becomes its own row: "Board's dV/dI (subtracts the pre-crank current)".
- `resistanceTrendPoints` plots only `isMeasurementGrade` cranks, as CDR R25 with u, plus a segment id and `restClass`.

**SOH-4 and TEM-8 (capture revisions), `firmwareTimeline.ts`**
- `firmwareTimeline(deviceId, calibrationRows, appEvents, otaOutcomes)` returns `{version, fromS, toS, ambiguousBeforeS}[]`.
- `captureRevFor(crank, timeline)`:
  - record bits first, `source = 'record'`;
  - else the timeline version mapped to rev 1/2/3, `source = 'timeline'`;
  - else null inside an ambiguity window.
- `APP_R_SEGMENT` and `BOARD_R_SEGMENT` follow 4.3.
- `detectCapture.ts` writes CAPTURE_CHANGE annotations.
- On first run, `DB.setCaptureRev` backfills the derived columns only; measured fields are not touched.

**TEM-9 (method row)**
- Adds "R25 on lagged board temperature (3 h), estimate", using `batteryTemp.lagTempAt` (B3.5).
- Non-primary, captioned "unvalidated against a battery-case sensor".
- It never feeds the headline.

**Derivation.**
- **Settling bound and terms:** 4.5. B2.1's derivation gives LOO coverage of 13/13 per horizon on V(h) − V(12 h).
- **Cold refusal:** the CDR admission condition "Temp > 0 °C".
- **15 °C implausibility limit:** over 67 admitted cranks, crank minus pre-crank log temperature has median 0.4 °C and maximum 11.06 °C. The heat soak, +16.4 °C peaking 18 min after stop, explains the largest.
- **Scatter:** B2.2.
- **8 h rest:** the CDR's resistance-measurement condition.
- **45 days:** 10 rested starts take 11.4 days at 0.88 a day, or about 23 days for a car driven three times a week, so 45 days leaves a 2× margin. Ageing at 10 %/yr over 45 days is 1.2 %, about one crank sigma.
- **Rank interval:** distribution-free. Forward check: 44 of 48 next-window medians inside (nominal 97.9 %). Same-day correlation costs the rest.
- **Derate decomposition:** d = 1/(f_T·f_pol·f_margin). f_T = 1.515 on the CDR curve. f_pol ∈ [1.2, 1.6] and f_margin ∈ [1.0, 1.2] are ASSUMED. That brackets about 0.34-0.55, which supports the 0.35-0.50 band, not 0.42 itself.
- **Wear-trend Monte Carlo** (`eol_mc.py`, 4,000 seeds):
  - false publish: 1.8 / 2.6 / 2.1 % at 90 / 120 / 180 days;
  - power at 10 %/yr over 120 days: 99.8 %;
  - a 50 %-wrong cold curve from autumn into winter: false publish falls from 100 % without the covariate to 2.9 % with it.

**Universality.**
- SoH = R_ref/R25 with R_ref proportional to 1/CCA, so it is invariant to CCA by construction, and Ah never enters it.
- The window is in days, so start frequency changes only n, and n shows in the coverage.
- A car never parked 8 h gets no band, only a provisional figure. That is an honest loss.
- In winter, rested starts are exactly the thermally settled cold starts the review asks for.

**Validation and acceptance (real data, on the fixture).**
- **SOH-1:** the old gate admits #79-84; the new one rejects exactly those 6. Real starts lost: 0. Falcon #4, #9 and #10 are kept; #1-3 and #5-8 stay rejected.
- **SOH-5 / OCV-7:**
  - expected 67 admitted (from 68), with #71 (anchor at 7.1 h) moving to below the SoC gate;
  - the test pins the actual admitted set, and lists any difference from SOH-5's step table at anchors of 10-12 h;
  - **property: gateV_new ≤ gateV_old for every crank, so no crank is newly admitted versus today;**
  - Falcon: 3 of 3 still below the gate;
  - 0 `too-cold` and 0 `temp-implausible` on the real data;
  - perturbations: an anchor at 10 °C with the crank at 40 °C gates at the anchor's temperature (a 39 mV difference); -0.1 °C is refused and +0.1 °C admitted; a crank 20 °C from the log median is refused.
- **SOH-6:** `cdrCurveUncertainty(21)` = 0, `(10)` = 0.0428 ± 1e-4, `(0.1)` = 0.0806. The primary flag sits on the CDR row, and the Arrhenius label contains "rejected".
- **SOH-7 and SOH-8 replay** (45 days, newest 10):

  | Headline set | Updates | Band changes | Final value [interval] |
  |---|---|---|---|
  | Rested only | 75 | 1 (mean step 0.03 points) | 64.1 % [63.0-66.1], threshold |
  | All admitted | 79 | 5 | 64.8 % [63.6-66.6] |
  | Restarts only | — | — | 64.9 % [64.1-66.6] |

  Each to ± 0.05 points. `restedStart` matches ctx.hSinceEngine ≥ 8 on 67 of 67, with 1 'unknown' allowed (#19 has no log).
- **SOH-8 acceptance:**
  - band changes ≤ 3 (today 5), achieved 1;
  - 0 updates labelled 'replace' while the interval reaches 65 %;
  - forward coverage ≥ 44 of 48;
  - property tests over CCA 300-1000 in steps of 50 and h ∈ {0.5, 0.64, 0.66, 0.8, 1.0}, using 10 synthetic cranks R = R_new/h × cdr(T) × (1 + N(0, 1.22 %)) at T ∈ [21, 60]: the band is correct in ≥ 95 % of 1,000 seeds;
  - the coverage table for n = 3..10 is pinned.
- **SOH-9:**
  - property: soh = h to 1e-9 over CCA, Ah and chemistry, and Ah changes nothing;
  - rated null gives 'unknown';
  - a catalogue-midpoint rating (group 34, 600-800) widens the interval by 14.3 %;
  - `baselineFromCranks` returns null for 733a and for mixed segments.
- **SOH-11:**
  - 733a is refused as `span` (16 days); with a test-only switch that skips the span gate it is `not-significant`, with t in [1.3, 1.7] on 14 day means;
  - the Falcon is `too-few-days`;
  - synthetic (1,000 seeds each):
    - false publish ≤ 5 % at 0 %/yr over 120 days;
    - power ≥ 95 % at 10 %/yr over 120 days with 4 cranks a day, median slope within ± 1.5 %/yr;
    - seasonal 50 %-curve error with the covariate: false publish ≤ 5 %;
    - two segments with a +3 % step and 0 %/yr: never published from the step;
  - unit test: months for R_now 5.45 mΩ, 640 CCA and 10 %/yr equal the formula.
- **SOH-12:** Falcon provisional 37.8 % [37.1-39.8] from R25 of 9.367, 9.540 and 8.900 mΩ, captioned "tested at ~25 % charge".
- **SOH-14:** `resistanceTrendPoints` returns exactly the admitted set, with no frozen, rail or rest-uncertain points, and segments #1-13 then #14 onward. The primary `sohMethods` row equals `internalResistance`.
- **TEM-8:**
  - `captureRevFor` gives rev 1 for #1-13, rev 2 for #14-60 and rev 3 for #61-95, on 95 of 95, matching the dataset's firmware field;
  - a synthetic crank inside the 10-02 03:45-04:38Z window gets null;
  - 7402 cranks are rev 1 or null;
  - an ln R fit with a rev-2 indicator reproduces +4.6 ± 1 %.
- **TEM-1 equivalence:** an identical refused set through annotations.
- **Backtest:** B2.2's acceptance bars hold.

**Refusals.**
- **No crank from:** current flowing into the battery; ≤ 0 °C; an implausible, frozen, stuck or absent temperature; a rail, ground-test or boot window.
- **No band from:** fewer than 3 rested starts; no rating and no baseline; restarts alone.
- **No baseline from:** an aged battery, mixed segments, restarts, or cranks outside 21-60 °C.
- **No single "replace", "watch" or "good"** while the precision interval spans that line.
- **No EOL figure** under 20 day means or a 90-day span, with a flat or falling slope, with t < 2, or across mixed or unknown segments.
- **No date** from two points or one crank.
- **No rating-standard conversion.**

**Wire/firmware.** None. It reads the B1.4 crank bits when they are present.

**Risk.**
- 733a's label becomes "At replace line". That is the review's own conclusion, and alerts follow B4.4.
- Fewer band updates. Cars that are never rested get no band.
- Removing the 600 CCA default hides a figure that was graded against an invented rating.

**Decisions.** D12, D13, D14, D15, D16, D17, D18, D22.

---

#### B3.4 ALG-PARK: parked draw, with one definition, sign-correct and interval-banded; offset captions from the band (TEM-5, TEM-6(3))

> **Amended by section 14:** C4, C14.

**Layer:** app. **Priority/effort:** P1, M.

**Files:**
- `src/domain/parasitic.ts`, `src/domain/tripStory.ts`, `src/domain/currentCaveat.ts`
- `__tests__/parasitic.test.ts`, `__tests__/tripStory.test.ts`, `__tests__/currentCaveat.test.ts`, `__tests__/oneConstantPerQuantity.test.ts`

**Problem.** There are four parked-draw figures from three sources:
1. the board accumulator, but banded with no temperature term once zeroed;
2. a single instantaneous telemetry value (LiveCard);
3. the alert, also on instantaneous telemetry, using `Math.abs` so that a charging offset reads as drain;
4. the trip screen's median of 0.1 A-quantised, unzeroed log amps, with no 30-minute gate.

Captions disagree as well: "8 %/day of 64 Ah", "a few percent a day", against a measured 9-13 %/day.

**Change.**
- **`parasitic.ts`:** one function replaces `assessParasitic`, `liveDrainConcern` and `quiescentDrawAmps`:
  - `parkedDraw({parkRestAs, parkRestSeconds, parkRestIsNet, cal, parkTempRows, annotations, ratedAh})` returns `{kind: 'unavailable'|'settling'|'excluded'|'inconclusive'|'assessed', drawA, bandA, band?, daysToFlat?, detail}`.
  - **Order of evaluation:**
    1. null → unavailable;
    2. under `MIN_QUIESCENT_S` (1800) → settling;
    3. a current-purpose annotation overlaps → excluded;
    4. U = the time-weighted mean of `currentOffsetBandA(cal, T(t))` over the park. If the temperature is invalid for more than 50 % of the park, use the invalid formula;
    5. draw = −parkRestAs / parkRestSeconds, signed, **never abs**;
    6. the verdict:
       - 'high' only if net and draw − U ≥ 0.150;
       - 'elevated' only if draw − U ≥ 0.050;
       - 'normal' only if draw + U < 0.050;
       - otherwise 'inconclusive': "Measured N mA ± U mA; the current channel's uncertainty at this temperature is too large to judge";
       - a negative draw beyond U is 'inconclusive': "reads as charging while parked - an offset, not a car fault".
  - Thresholds unchanged: 0.050, 0.085 and 0.150 A.
- **`tripStory.ts`:** `parkedDrawA` is removed. In its place: `parkedDraw` for that park when an estimator read brackets it, else "not measured: the log's 0.1 A resolution cannot resolve parked current".
- **`currentCaveat.ts`:**
  - every drift and offset sentence is generated from `bands.currentOffsetBandA` at the latest board temperature: "can be out by up to N mA either way at the current temperature (about P points a day of this battery)", with P = 100·U·24/ratedAh;
  - a zeroed board without itc keeps a drift caveat: "zeroed at X °C; drifts about 12 mA per °C away from it until the temperature coefficient is set".
- **`oneConstantPerQuantity.test.ts`:** no caption in `src/` restates '200 mA', 'few percent' or '8 %'.

**Derivation.**
- The band is from 4.5.
- The time-weighted mean is used because the accumulator is a time average.
- The 0.1 A quantisation is a property of the wire format (LogSample int16 deci-amps).

**Universality.**
- The band scales with 1/shunt and with temperature.
- `daysToFlat` uses the battery's Ah.
- The thresholds are about the car's modules, so they stay absolute.
- A maintainer or solar trickle reads "reads as charging", which is correct.

**Validation and acceptance.**
- **733a, real data:** of 18 parks with accumulator reads, 100 % are 'inconclusive' or 'settling', and 0 are 'assessed'.
- **Hot parks:** the 9 hot parks that published a negative draw get the charging text, with 0 accusations.
- **Ground-test parks:** 'excluded'.
- **Synthetic** (zeroed at T0 = 30 °C, no itc, 100 µΩ):
  - 31 °C at 0.200 A gives U ≈ 62 mA, 'high' if net;
  - 20 °C at 0.120 A gives U ≈ 170 mA, 'inconclusive'.
- **Sign:** +0.08 A parked is never 'drain'.
- **Sweep:** across shunts of 50-300 µΩ and Ah of 35-100, the verdict does not depend on Ah apart from `daysToFlat`, and the band scales as 1/shunt.
- **Source scan:** `tripStory` exports no `parkedDrawA`.

**Refusals.**
- No verdict from instantaneous telemetry or from log amps.
- No verdict while the band straddles a line.
- No figure over an annotated park.
- No "drain" for a current flowing into the battery.

**Wire/firmware.** None.

**Risk.** It tightens. The trip screen loses a figure that was a wrong number that looked right.

**Decision.** D31.

---

#### B3.5 ALG-TLAG: battery-temperature estimate from the lagged board temperature, shown side by side only (TEM-9 logic)

> **Amended by section 14:** C35.

**Layer:** app. **Priority/effort:** P2, S.

**Files:**
- `src/domain/batteryTemp.ts` (new)
- `__tests__/batteryTemp.test.ts` (new)

**Change.**
- **Constants:**
  - `BATTERY_TAU_S` = 10800;
  - `LAG_MIN_HISTORY_S` = 2·τ;
  - `LAG_RESTART_GAP_S` = 21600;
  - `SETTLED_GAP_C` = 5.
- **`lagTempAt(rows, atS, anns)`:**
  - an exact first-order filter, y += (1 − e^(−dt/τ))·(T − y);
  - it skips rows excluded for temperature and does not bridge them;
  - it restarts after a gap of more than 6 h;
  - it returns null until there is 2τ of contiguous valid history.
- **`thermallySettled(board, lag)`** = |board − lag| ≤ 5 °C.

**Derivation.**
- τ = 3 h is a data fit. Over 65 post-0.29 cranks, the leave-one-day-out RMSE is:

  | Temperature input | Leave-one-day-out RMSE |
  |---|---|
  | Low-pass, τ = 2-3 h | 1.55-1.59 % |
  | Board at the crank | 1.91 % |
  | Overnight minimum (rejected) | 2.26-2.59 % |

- 5 °C separates restarts (median +6.7 °C) from soaked starts (median -0.3 °C) by their medians only. *(B5.3, from B3.5's measurement: it is not a clean separator for soaked starts. 4 of 16 cranks 6 h or more after a stop (#40, #45, #53, #60, afternoon starts with the board at 39-45 °C and the lag at 32-38 °C) sit more than 5 °C from the lag; `SETTLED_GAP_C` stays 5, a display and export label only, never a gate.)*

**Universality.**
- τ probably scales with battery mass, roughly (Ah/50)^(1/3). That is a hypothesis and is not applied.
- The estimate assumes an engine-bay battery next to the board.

**Validation and acceptance** (pins on the 65-crank fixture):
- the low-pass improves leave-one-day-out RMSE over board-at-crank by ≥ 0.2 points, with and without a days term (observed 0.32 and 0.22);
- the grid minimum lies within 2-4 h;
- the overnight-minimum candidates (6, 12 and 24 h) score worse than board-at-crank;
- of cranks 6 h or more after the stop, ≥ 80 % are settled; of cranks less than 1 h after, ≤ 40 % are. *(B5.3 restates the first bar as observed: **12 of 16 = 75 %** settled on 733a, under the planner's 80 %, which was not derived from the data; the restart bar holds, 5 of 23. Widening `SETTLED_GAP_C` to pass would be a loosening and was not done. Pinned in `batteryTemp.test.ts`.)*
- synthetic first-order batteries (τ 2/3/5 h) are recovered within 1 °C RMS when τ matches, with the bias reported when it does not.

**Refusals.**
- Never labelled as a measured battery temperature.
- Never a normalisation input for the headline, an alert trigger or a qualifier input.
- Null without enough history.

**Wire/firmware.** None.

**Risk.** It could be misread as a battery temperature. Labels prevent that, and a source scan checks that no string says "battery temperature" next to the value.

**Decision.** D50.

---

#### B3.6 FW-CAL: calibration provenance on the wire, `zero measure`, `cal self`, `cal shunt --ref`, `calibratedAt`, 256-frame BLE zero, zero hold (SOC-5, TEM-7, SOC-4 item 5)

> **Amended by section 14:** C15, C24.

**Layer:** both (firmware, plus the app vector files). **Priority/effort:** P1, M.

**Firmware files:**
- `lib/Ble/src/BleWire.h` (`packConfig`), `lib/Ble/src/Ble.cpp` (CMD_ZERO_CURRENT)
- `src/Calib.h`, `src/Calib.cpp`, `src/Console.cpp`, `src/AdcSense.h`, `src/AdcSense.cpp`
- `test/wire_vectors.cpp`, `test/calib_vectors.cpp` (new), `test/adcsense_vectors.cpp` (new or extended)

**App files:** `__tests__/fixtures/firmware_vectors.json`, `__tests__/contractVectors.test.ts`.

**Problem.**
- `cal itc` exists, but it is console-only and off the wire. A zeroed board would silently still drift 11 mA/°C.
- Nobody can measure the offset at a second temperature without overwriting the zero.
- `Calib::setCalibratedAt` has no caller.
- Whether the shunt value was verified is not reported, and neither is a forced zero.
- The board's own supply current bypasses the shunt.
- The BLE zero averages 64 frames where the console uses 256.
- With itc set, `AdcSense::updateZeroForTempAt` snaps to the stamped zero on an invalid temperature. At 77 counts/°C and 20 °C from the stamp, that is a 220 mA step.

**Change.**
- **`packConfig`** (allocations in 4.1):
  - bytes 36-37 = round(itc × 10), int16;
  - byte 30 bit 2 always set by 0.34.0;
  - byte 28 bit 3 `SHUNT_VERIFIED`, bit 4 `ZERO_FORCED`, bit 5 `SELF_CURRENT_SET`.
- **`Calib`:**
  - NVS keys `shver` (bool), `izforce` (bool) and `iself` (0..0.2 A, default 0 = not measured). Missing keys read as false or 0.
  - `setCalibratedAt(epoch)` is called on a successful `cal volts`, a zero (console or BLE), `cal shunt` or `cal itc`. It is refused while the clock is unsynced, leaving 0.
  - `cal shunt <ohm> --ref` sets `SHUNT_VERIFIED`. Without `--ref` it clears it.
  - A forced zero sets `ZERO_FORCED`. The next unforced zero clears it.
- **Console** (`Console.cpp`):
  - `zero measure [n=1024]` averages n raw frames and prints:
    - counts;
    - mA at the current shunt;
    - the cached median temperature;
    - counts relative to the stored zero;
    - with |T − T0| ≥ 10 °C, the implied itc = (counts − zero)/(T − T0).

    It **stores nothing**.
  - `cal self <mA>` stores the self-current.
- **BLE zero:** CMD_ZERO_CURRENT averages 256 frames, like the console.
- **`AdcSense::updateZeroForTempAt`:**
  - when the temperature is invalid or out of range, it holds the last corrected `zeroNow_` instead of snapping to the stamp;
  - `zeroNow_` = z at boot;
  - held seconds are counted, and the console `cal` prints them.
- **Comments:** the `BleWire.h` drift comment becomes "datasheet ~5 mA/°C; measured 9.4-11.0 mA/°C".

**Derivation.**
- **The 0.1 count/°C unit:** the measured itc is about 77 counts/°C (11.0 mA/°C ÷ 143.05 µA per count), and the setter bound is ± 1000, so int16 at 0.1 resolution covers ± 3276.7.
- **256 frames:** 65 ms at 3906 SPS, with a noise of 0.33 mA rms.
- **The zero hold:** at minute scales, the offset at the last valid temperature is closer to the truth than the offset at the stamp temperature.

**Universality.** itc is per installation; its origin (amplifier spread, thermal EMF, ground return) is unknown, and the field value is 2.1 times the datasheet typical. So it is measured per board, never compiled in. The two boards already differ: 11.0 against 9.4 mA/°C.

**Validation and acceptance.**
- **Wire:**
  - new firmware-emitted Config vector: itc 77.0 (0x0302), `SHUNT_VERIFIED`, `SELF_CURRENT_SET`, byte 30 bit 2;
  - **every existing golden hex is byte-identical;**
  - the app decodes 77.0 / true / false / true, and null/null/null for every vector from before 0.34.
- **`calib_vectors.cpp`:**
  - `zero measure` does not modify NVS (mock Calib);
  - `calibratedAt` is refused while unsynced;
  - `--ref` sets and clears `SHUNT_VERIFIED`.
- **`adcsense_vectors.cpp`** (O13, previously untested), with tc = 77 and T0 = 25:
  - T = 35 gives z + 770;
  - NaN next gives z + 770, held;
  - T = 20 gives z − 385;
  - T = 140 holds.
- **Host and build:** `run_host_tests.sh` and `pio run` pass.
- **On hardware** (Chris, at release):
  - after `cal itc 0`, byte 30 bit 2 is set and itc reads 0.0;
  - `calibratedAt` is non-zero after `zero`;
  - two `zero measure` runs agree within 10 counts.

**Refusals.**
- Old boards decode the new fields as null, never 0 or false.
- The app never assumes itc is applied unless itc ≠ 0 and a zero stamp exists.
- `zero measure` cannot store anything.
- No self-current correction from a design estimate.

**Wire/firmware.**
- Config spare capacity, 4.1. This claims the **last Config spare bytes**.
- Firmware 0.34.0 branch.

**Risk.**
- No measurement changes; it reports provenance.
- The BLE zero now takes 65 ms.

**Decisions.** D21, D32.

---
### Batch 4: surfaces, alerts, export, ingest, firmware sampler, perturbation

**A note for every UI package.** A green suite cannot catch a screen nobody opened. Each package lists the screens Chris must open after release (section 11).

#### B4.1 UI-VEHICLE: the vehicle screen, the fleet home and the theme (PRE-3/PRE-4 surfaces, OCV-1 card, OCV-2 caller, OCV-6/SOC-6 re-anchor marks, SOH-3 Phase A card, SOH-6 caption, SOH-8 card, SOH-11 card, TEM-5 cards, TEM-6(2))

**Layer:** app. **Priority/effort:** P0, L.

**Files:**
- `src/app/vehicle/[id].tsx`, `src/app/(tabs)/index.tsx`, `src/ui/theme.ts`
- `__tests__/screens.smoke.test.tsx`, `__tests__/oneConstantPerQuantity.test.ts` (theme rule)

**Change.**
- **Charge gauge.**
  - It shows `displayText(q)`, with the `ArcGauge` band [q.lo, q.hi], the tier pill, `TIER_TEXT` and `q.reason`.
  - When withheld it shows "—" with the reason and the `unlocks` list (for example: "Zero the current channel (cable off the busbar); check the voltage against a meter").
  - The board-count detail names the anchor kind and age, for example "counted since a 12-hour rested reading 31 h ago".
- **Resting-voltage card,** following "what the resting voltage is at each moment" (OCV-1). Each line is: what the headline shows, then its qualifier.

  | Time since engine stop | Headline | Qualifier |
  |---|---|---|
  | 0-65 min | "Terminal now (10-min average) - settling" | No percentage |
  | 65 min-4 h | The board's 65-minute reading if accepted, else the EMA | Rough at best; percentage only if not withheld |
  | 4-12 h | The newest direct reading | volts Q plus "N h after engine stop"; percentage withheld while over the Rough bar |
  | 12 h or more | Volts | socQ; percentage only through `socFromVoltsBand` |

  The 6-hour projection never headlines.
- **Health gauge.**
  - It shows `q` with its band. The label comes from the **full interval** [q.lo, q.hi]:
    - 'Good' if lo ≥ 0.80;
    - 'At watch line' if lo < 0.80 ≤ hi and lo ≥ 0.65;
    - 'Watch' if 0.65 ≤ lo and hi < 0.80;
    - 'At replace line' if lo < 0.65 ≤ hi < 0.80;
    - 'Watch or replace - undetermined' if lo < 0.65 and hi ≥ 0.80;
    - 'Replace' if hi < 0.65;
    - 'Unknown' when withheld.
  - Colour is `t.bad` whenever the interval reaches below 0.65, `t.watch` in 0.65-0.80, and `t.good` otherwise.
  - The sub-caption is the CCA range, for example "cranks like 355-505 CCA".
- **"Why N %" card.**
  - The tier pill replaces "N% confident".
  - The term list replaces the Arrhenius range line, for example: "CCA rule-of-thumb constant 0.35-0.50: -11/+13 points; spread of the newest 10 overnight starts: ±0.8; temperature curve: ±1.6".
  - Temperature caption, by case:
    - every headline crank at 21 °C or warmer: "Temperature correction checked against this battery's starts at 21-67 °C";
    - otherwise: "N of these starts were colder than 21 °C, outside the range the correction has been checked in; the range shown is widened for that".
  - The as-of date is shown. When it is more than 14 days old: "No measurement-grade start since <date>: <count> refused, mostly <top reason>".
- **Projected-life card and fleet card.**
  - With an accepted `WearTrend`: "Between A and B months (central C), a projection of the measured trend, not a failure date".
  - When refused: the reason plus the days left to 90 days of data.
  - If lo ≤ 0: "May already be at the replacement threshold - no date can be given yet".
  - The fleet card shows nothing rather than "~N mo".
- **rin_jump card (SOH-3 Phase A).** "No sharp rise reported" appears only when telemetry `SOH_VALID` is set. Otherwise: "Not evaluated: the board's own health gate has not admitted a start since it restarted (every start since #14 carries SAMPLES_LOST)."
- **ParkedDrawCard** uses `parkedDraw`.
- **LiveCard** shows "instant reading, N mA (not a verdict)" with the band. It has no colour and no "drawing with everything off" claim.
- **Re-anchor marks.** `reanchorsS` takes its times from the decoded anchor byte when present, and excludes epochs whose reads carried `OCV_UNANCHORED`.
- **Methods panel:** passes `proj` (OCV-2).
- **Small fixes:**
  - the `yMax={13.2}` literal becomes `CHARGING_VOLTS`;
  - `rated_cca ?? 600` (`:190`) is removed;
  - the `SETTLED_REST_S` import is removed.
- **Fleet home** (`(tabs)/index.tsx`): the same Charge and Health rendering, and "≈N CCA" becomes the range.
- **`theme.ts`:** `healthColor(t, q)` and `healthLabel(q)` use the rules above and import `SOH_REPLACE_BELOW` and `SOH_WATCH_BELOW`. There are no numeric literals, and a source test asserts that `src/ui` contains no 0.65 or 0.8.

**Validation and acceptance (screens smoke):**
- The band renders. "—" appears with the reason when withheld.
- Labels at the interval boundaries: [0.54, 0.77] gives 'At replace line'; [0.61, 0.86] gives 'Watch or replace - undetermined'; [0.81, 0.95] gives 'Good'.
- No text "Confirmed" with caps present. No "depending on the temperature curve". No "N% confident". No "~N mo".
- A firmware without the anchor byte falls back to the phone tier.

**Refusals.**
- No figure is shown without its tier.
- No health label claims a side of a threshold that its interval spans.

**Wire/firmware.** None.

**Risk.**
- 733a will read "≈65 % (54-77 %), Estimated, At replace line" for health, and "—" or Rough for Charge. That is honest.
- **Needs Chris:** open Home and Vehicle on the phone.

**Decision.** D12.

---

#### B4.2 UI-SECONDARY: crank, history, rest, rests, trip and trips screens, plus history logic (OCV-1 dots, SOC-6 band, SOH-14 charts, TEM-5 trip, SOC-8 trip, PRE-4 crank, TEM-9 column)

**Layer:** app. **Priority/effort:** P1, M.

**Files:**
- `src/app/crank/[id].tsx`, `src/app/history/[id].tsx`, `src/app/rest/[id].tsx`, `src/app/rests/[id].tsx`, `src/app/trip/[id].tsx`, `src/app/(tabs)/trips.tsx`
- `src/domain/history.ts`
- `__tests__/history.test.ts`, `__tests__/screensSecondary.smoke.test.tsx` (new)

**Change.**
- **`history.ts`, `socHistory`:**
  - The band is `counterTerms` integrated hour by hour over the board's logged temperature. It breaks (null) at faults and reboots.
  - Anchor times come from the anchor byte when present, otherwise the existing inference.
  - Dots are filled only for tier Good or better, so none on 733a today. Estimated and Rough dots are hollow. There is no dot for a withheld or invalid-temperature reading.
  - The caption comes from the terms. Points drawn from rollups are labelled "hourly average", because `soc_avg` can straddle an anchor (MAP critic gap).
- **`history.ts`, `sohHistory`:**
  - Each point carries q.
  - A ribbon draws [lo, hi] for both the precision and the full interval.
  - The line breaks at capture-segment boundaries.
  - Frozen-temperature gaps are annotated.
  - It uses `headlineWindow`, so history and the headline cannot disagree.
- **`history/[id].tsx`, resistance chart.**
  - Only measurement-grade cranks, as CDR R25 "at 25 °C", with whiskers of ± (2 × 1.22 %) plus u_i.
  - The line breaks at segments, rested starts are marked, and the caption names the 0.29 break.
- **`crank/[id].tsx`:**
  - R in mΩ with q. The tier is Estimated because of the shunt cap. The "± 5 %" text stays until the shunt is verified (D49).
  - Implied CCA as a range.
  - **The `ccaFactor` "% easier than -18 °C" line is deleted** (D49).
  - The lagged temperature is shown as "estimate (3 h lag), unvalidated".
  - The refusal reason is shown.
- **`rest/[id].tsx` and `rests/[id].tsx`:**
  - Tier pills ("Estimated", "Rough - still settling") replace "Settled" and "Rested 4 h+ - may read high". *(B5.3, from B4.2: on 733a "Rough - still settling" is rare - 2 of 54 rests. Most 4-10 h readings are withheld, because the settling bound plus the unresolved beyond-12 h term exceed the Rough bar, so the pill reads "No charge figure - still settling" (8 of 54). No percentage is printed where the qualifier withholds one.)*
  - Each reading shows "N h after engine stop".
  - The projection row caller is wired (`:186`).
- **`trip/[id].tsx` and `(tabs)/trips.tsx`:**
  - Parked draw from `parkedDraw`, or "not measured".
  - `voltsAtStop` and `voltsLater` are relabelled "Terminal voltage (not rested)".
  - Amps and Ah are shown with the band.
  - "N implausible readings excluded" (SOC-8).

**Validation and acceptance.**
- `history.test`:
  - an epoch marked unanchored does not reset the band;
  - the band breaks at the 10-18 rail interval;
  - no filled dot on 733a;
  - the history and the headline agree on the same window.
- `resistanceTrendPoints` count equals the admitted set.
- Smoke: no "Settled" pill on any 733a rest; no `ccaFactor` text.

**Refusals.**
- No chart point from a crank the headline gate refuses.
- No parked draw from log amps.

**Wire/firmware.** None.

**Risk.** **Needs Chris:** open History, a crank, a rest, the rests list and a trip.

---

#### B4.3 UI-DIAG: Diagnostics and commissioning (TEM-1 owner annotations, TEM-7 display and zero refusal, TEM-9 reference entry, SOC-8 diagnostics fixes, PRE-3 diagnostics fields, SOH-3 Phase A, SOH-9 rating source)

**Layer:** app. **Priority/effort:** P1, M.

**Files:**
- `src/app/diagnostics.tsx`, `src/app/commission.tsx`
- `src/domain/batteryCatalog.ts`, `src/domain/productLookup.ts`
- `__tests__/screensDiag.smoke.test.tsx` (new), `__tests__/commissionRatingSource.test.ts` (new)

**Change.**
- **"Record a setup change":** pick a kind (GROUND_TEST, INSTALL_CHANGE or other), a start, an end or "still open", and a note. It writes `source='owner'`, and an annotation can be retracted. *(B5.3, from B4.3: "other" is stored as INSTALL_CHANGE with `params.setup` 'other' - there is no OTHER kind in DQ_POLICY or the cloud's kind set - so an unclassified change excludes current, charge and crank resistance and splits trends, the safe direction. Every owner entry restarts the 90-day wear trend (an interval adds boundaries at its start and its end + 1); only the Calibration-step help says so. Recorded for Chris in OPEN_WORK E4.)*
- **"Reference battery-case temperature":** an epoch plus °C, written to `temp_references`.
- **Calibration display:**
  - current tempco: off, or "N counts/°C ≈ N × 0.143 mA/°C at the reported shunt";
  - shunt: verified or assumed;
  - "zero forced" when it is;
  - self-current: measured or not.
- **The zero flow refuses to start** when the temperature is invalid: "Fix the temperature sensor first: a zero without a temperature cannot be corrected for drift". It otherwise keeps the strict ZeroGuard band.
- **The "Re-anchor charge counter to 100 %" button is removed** (D11).
- **Caption fixes:**
  - `:285`: "the app runs its own counter while connected; the board counts all the time";
  - "Net charge since boot", to 2 decimals, with the offset caveat;
  - "App SoC" shows "—" unless anchored;
  - the OCV method line gains the reading's tier.
- **SOH-3 Phase A:** "No sharp rise reported" only with `SOH_VALID`, otherwise "not evaluated" (`:500-502`).
- **Commissioning:**
  - `commission.tsx` saves `rated_cca_source`: 'label' when typed from the label, 'user' otherwise;
  - `batteryCatalog.groupDefaults` sets 'catalog-midpoint';
  - `productLookup` sets 'barcode-title';
  - an optional rating-standard picker.

**Validation and acceptance.**
- Smoke: there is no re-anchor button; "App SoC" shows "—" when unanchored; all three calibration states render.
- The zero flow refuses under an open TEMP_FROZEN annotation.
- Annotation entry writes a row, and retract sets `retracted_at`.
- Commissioning from a group default stores 'catalog-midpoint'.

**Refusals.**
- No operator-declared SoC.
- No zero with an invalid temperature.

**Wire/firmware.** Reads the B1.4 and B3.6 fields.

**Risk.** It loses a control that never worked: the firmware stores ZeroCoulomb and never applies it. **Needs Chris:** open Diagnostics and Commission.

**Decision.** D11.

---

#### B4.4 ALERTS: alerts follow the qualified figures (SOH-10, PRE-3/PRE-4 bodies, TEM-5 parasitic, TEM-2 temperature sensor, TEM-6(4) wording, SOH-13 wording, the alternator-low interval verdict, the SoC gate mapping)

> **Amended by section 14:** C1, C2, C6, C14.

**Layer:** app. **Priority/effort:** P0, M.

**Files:**
- `src/domain/alerts.ts`
- `__tests__/alertLifecycle.test.ts`, `__tests__/alerts*.test.ts`, `__tests__/tripAlternator.test.ts`, `__tests__/alertReplay.backtest.test.ts` (new)

**Change.**
- **SoH (SOH-10).** The confidence ≥ 0.4 gate is retained, using `computeSoh`'s internal confidence. It is not displayed.

  | Band | Alert | Title and body |
  |---|---|---|
  | `replace` | `soh_replace` (critical) | "<v>: replace the battery"; "Health N % (range lo-hi %), cranking like a C CCA battery." |
  | `threshold` | `soh_replace` (critical) | "<v>: battery is at the replace threshold"; "Health N % (range lo-hi %): on the replacement line within measurement uncertainty. The rule-of-thumb reference alone moves it A-B %." |
  | `watch` | `soh_watch` (warn) | Months only as a range, or omitted |

  - When `soh_replace` fires, an open `soh_watch` resolves as superseded (`kindsToKeepOpen`).
  - `shouldClear` is unchanged: both clear only above 0.85.
  - No body prints a single months figure.
- **`no_start`.** It stays **critical**. When the log shows 13.2 V or more within 120 s after the crank, the body adds: "The board did not see charging current right after this start, but the voltage shows the engine running N s later; this vehicle may delay charging after a start." The severity does not change (D19).
- **SoC alerts.**
  - The source is the displayed Charge figure (`chargeFigure.q`).
  - The gate is `TIER_CONFIDENCE[q.tier]` ≥ 0.5 (the same number as today), and the figure must not be withheld.
  - The raise and clear thresholds are unchanged.
  - The body appends "about N % (lo-hi %, <tier>)".
- **`parasitic_drain` (TEM-5):**
  - evaluated on the latest RawState accumulator through `parkedDraw`, refreshed at connect and on the 120 s autosync;
  - warn on 'elevated', critical on 'high', nothing otherwise;
  - **`Math.abs` is removed.**
- **`temp_sensor_fault` (warn, new):**
  - raised while an open TEMP_FROZEN, TEMP_STUCK_REPORTED or TEMP_ABSENT annotation exists;
  - body: "The monitor's temperature sensor has not produced a reading since <time>. Health and resting-charge figures that need temperature are paused.";
  - for TEMP_ABSENT on a non-V1 board, it adds "If this is a V2.8 board, its temperature sensor may not be fitted.";
  - it clears when the annotation closes.
- **`temperature_extreme`.**
  - Title: "<vehicle>: engine bay hot at the monitor".
  - Body: "N °C at the monitor in the engine bay. This is air temperature, not the battery's; heat soak after a drive is normal. Sustained heat shortens battery life."
  - The trip (55 °C), clear (48 °C) and severity are unchanged.
- **`crank_weak` body:** "Terminal voltage held X V while the starter turned, below the 9.6 V a battery should sustain on the standard load test. A start is a different load from that test, so this flags the start, not the battery's health."
- **`alternator_low` (MAP critic gap).** `ALTERNATOR_LOW_NOT_CHARGING_A` (0.2 A) was judged on unzeroed current. The current may now **suppress** the alert only when `bandVerdict(amps, U, 0.2)` is 'above', meaning the whole band shows charging. An 'inconclusive' result no longer suppresses it. The alert can only fire as often as today or more.

**Validation and acceptance (replay of `evaluateAlerts` over the 733a fixture):**
- **SoH:**
  - 0 updates with `soh_watch` and `soh_replace` both open;
  - `soh_replace` is raised at the first 'threshold' update and never cleared;
  - the ranges in the bodies equal `SohResult`.
- **SoC:** every alert that changes against the B2.5 baseline is listed with its 12-hour truth.
  - **Acceptance: no alert is lost whose low was confirmed by a 12-hour truth below the threshold.**
  - If this fails, also raise on the legacy rule. Either rule raises, so alerts never become rarer than today's truth-confirmed lows.
- **`temperature_extreme`:** the same 7 alerts, with the new text.
- **`parasitic_drain`:** 0 alerts on unzeroed 733a; +0.08 A never raises it.
- **`alternator_low`:** count before ≤ count after.
- **Lifecycle tests:**
  - watch then threshold resolves the watch;
  - threshold then watch (point 66 %, interval 65.2-67) keeps `soh_replace` open;
  - a synthetic no-start followed by 13.6 V at +40 s keeps critical, with the evidence sentence.

**Refusals.**
- No alert from a withheld figure, an 'unknown' band, or SoH confidence below 0.4.
- `soh_replace` is never cleared below 0.85.
- No alert severity is lowered.

**Wire/firmware.** None.

**Risk.** SoC alerts on 733a become rarer, because the figure is Rough or withheld. The replay acceptance above guards against losing a real low.

**Decisions.** D12, D19, D39.

---

#### B4.5 EXPORT: the export carries tiers, bands, faults and provenance (PRE-15, plus the export parts of SOC-1, SOC-8, OCV-2, OCV-3, SOH-14, TEM-1, TEM-4, TEM-8, TEM-9)

> **Amended by section 14:** C30.

**Layer:** app. **Priority/effort:** P1, M.

**Files:**
- `src/domain/exportBuilder.ts`
- `__tests__/exportBuilder*.test.ts`

**Change.**
- **Companion columns.** Every figure column gains `<col>_tier`, `<col>_lo`, `<col>_hi` and `<col>_terms` (the provenance ids). This covers:
  - charge (soc_state, ocv implied %);
  - health (soh history);
  - crank `r_int_at25_cdr`;
  - `cca_from_r_cdr`. The old name `cca_from_r_arrhenius` is kept for one release, marked deprecated;
  - EOL;
  - `ocv_methods`.
- **Refused cranks.** Crank-derived columns are blank for **every** `measurementRefusal`, with a `refusal_reason` column. Derived columns use `internalResistance`; the raw board `r_int` column is kept.
- **`ocv_methods`:**
  - `error_mv` pairs raw with raw and 25 °C with 25 °C;
  - new columns `measured_12h_raw_v` and `measured_12h_25c_v`;
  - `old_truth_error_mv` is kept for one release.
- **New files:**
  - `ocv_projection/<device>.csv`: every rest scored, refused or not, with the OCV-2 columns;
  - `annotations.csv`;
  - `soc_band.csv`: W per hour and every term;
  - `qualifiers/README.txt`, generated from `TIER_TEXT` and `PROVENANCE`.
- **New columns:**
  - `dq_flags` on samples, cranks, ocv, estimator and rollups;
  - `fault` on samples;
  - `current_implausible` on samples;
  - on estimator rows: `anchor_kind`, `anchor_age_max_s`, `current_refused`, `ocv_unanchored`, `itc_counts_per_c`;
  - on cranks: `capture_rev`, `capture_rev_source`, `t_lag3h_c`, `thermally_settled`, `rest_class`;
  - `v_abs_unc_mv`, `ocv_temp_band_mv_lo/hi`, `soc_band_pts_lo/hi`, `i_offset_unc_ma`.
- **README fixes:**
  - "Sampler.cpp:329" becomes 366-371;
  - the ground-test window is listed as a separate measurement setup.

**Validation and acceptance.**
- Every figure column has its `_tier` companion.
- Refused cranks have blank derived columns and a reason.
- The README lists every provenance id used.
- On an export built from the fixture:
  - #79-84 have blank R and CCA with reason "not-a-start";
  - frozen cranks have blank R25 with "temp-frozen";
  - the 10-18 fault windows are populated;
  - parsing `annotations.csv` back equals the table.

**Refusals.**
- No derived column for a refused crank.
- No implied percentage from a withheld reading.

**Wire/firmware.** None.

**Risk.** Column renames could break Chris's sheets, so the old names stay for one release. The sheet-export edge function reads cloud tables, not the export.

---

#### B4.6 INGEST-CLOCK: clock-shift detection and de-duplication of interleaved streams at ingest (TEM-11)

> **Amended by section 14:** C6.

**Layer:** app. **Priority/effort:** P2, M.

**Files:**
- `src/domain/clockShift.ts`, `src/domain/streamTracker.ts` (new)
- `src/lib/dq/detectClock.ts`, `src/lib/dq/detectInterleave.ts` (new), `src/lib/dq/index.ts`
- `src/state/store.ts` (one insert), `src/db/index.ts` (rollup skips INTERLEAVED), `src/domain/frozenTemp.ts` (skips INTERLEAVED)
- `__tests__/clockShift.test.ts`, `__tests__/streamTracker.test.ts`

**Change.**
- **Record the time sync.** `store.ts`: right after a successful SetTime, write a `link_events` row with event 'settime', stamped with the phone's time.
- **`detectClockShift(rows, boots, settimes)`.** For each settime after a boot:
  - gap = (first row with epoch ≥ settime − 5) − (last row before it);
  - c = the modal cadence of the 20 rows before;
  - if |gap − c| > 30 s, emit CLOCK_SHIFTED over [boot_true, settime], with `offset_s` = gap − c and `uncertainty_s` = c.
  - Also emit when a post-boot row is stamped before boot_true − 30 s.
- **`streamTracker`** is a port of the dataset's tracker:
  - cadence 10 or 60 s ± 3 s;
  - temperature continuity |ΔT| ≤ 1 °C;
  - quiet-voltage continuity |ΔV| ≤ 20 mV;
  - where two streams overlap, keep the one that continues past the overlap.

  It emits INTERLEAVED for the discarded stream's span.
- **Rollups and the freeze detector** skip INTERLEAVED rows.

**Derivation.**
- 30 s = 3 × the 10 s cadence, well below the observed 261 s fault.
- The tracker tolerances separated 733a's 4 overlap windows. The Falcon's kept stream matched its 12-hour reading to 4 mV.

**Validation and acceptance.**
- Detects an offset of 261 ± 10 s on 733a over board time 02:52:23-16:22:54Z, covering 3,279 ± 1 % of rows.
- No shift detected on 10-05 or 10-11, which were software reboots with the phone connected.
- The tracker reproduces the drop sets: 227 ± 5 rows (733a) and 2,062 ± 3 % (7402).
- Synthetic second streams offset by 2-6 s with a 4 °C step: detected 100 %. A single stream with natural wakes: 0.
- Re-syncing the same window creates no duplicate annotations.

**Refusals.**
- No sample is deleted or overwritten.
- No re-timing across a boot the phone did not observe.
- No tracker decision on fewer than 20 rows.

**Wire/firmware.** None.

**Risk.** A false re-time misplaces rows by at most one cadence, and the uncertainty is carried in the annotation.

---

#### B4.7 FW-SAMPLER: plausibility guard on the integrator, CrankGate discharge-only, pre-trigger clip, crank stamping, self-current subtraction (SOC-2, SOH-1, SOH-2, SOH-4/TEM-8 stamping, SOC-5 subtraction)

> **Amended by section 14:** C15, C16, C24, C32.

**Layer:** both (firmware, plus app vectors and the plausibility pin). **Priority/effort:** P0, L.

**Firmware files:**
- `src/CurrentGuard.h` (new), `src/CrankGate.h`, `src/CrankAnalysis.h`, `src/CrankRecord.h`
- `src/Sampler.cpp`, `src/main.cpp`, `src/Soc.h`, `src/SocStore.h`, `src/SocStore.cpp`, `src/Live.h`
- `CLAUDE.md` (the `kCaptureRev` rule)
- Tests:
  - `test/currentguard_vectors.cpp` (new);
  - `test/crankgate_vectors.cpp`, `test/crankgate_shared_vectors.cpp` (#79);
  - `test/crankanalysis_vectors.cpp`, `test/socwiring_vectors.cpp`, `test/mainwiring_vectors.cpp`, `test/wire_vectors.cpp`;
  - `test/fixtures/*.csv`: real crank (tMs, V, I) for 733a #79, #75, #1 and 7402 #4, #9.

**App files:** `__tests__/fixtures/firmware_vectors.json` (crank vector, RawState bit 6 vector, and the `currentGuard` block), `__tests__/contractVectors.test.ts`, `__tests__/plausibility.test.ts` (equality with `currentGuard`).

**Problem.**
- **Nothing guards the integrator.** The 10-18 ground test, at +1,200 A for 21-24 s, was integrated as +11.9 points.
- **CrankGate is sign-blind** (`fabsf`), so it stored #79-84.
- **`g_clipped_this_crank` is reset at the trigger,** after the pre-trigger scan. On all 84 real starts the peak current comes before the trigger, so a real clipped inrush would go unflagged.
- **The comment at `Sampler.cpp:159-162` is backwards.** A clipped |I| understates dI, so R reads **high**.
- **No crank records its capture revision,** its rest context or its lost-sample class.
- **The board's own supply current bypasses the shunt.**

**Change: `CurrentGuard.h` (SOC-2)**
- `enum class IVerdict {Accept, PosRail, NegRailNoCollapse, ChargeImplausible, Blanked}`, and `currentVerdict(volts, amps, fsAmps)`, with rules applied in order:
  1. amps ≥ kRailFrac·fs → PosRail;
  2. amps ≤ −kRailFrac·fs and volts ≥ kOcvCeilV − kRailFrac·fs·kRFloorOhm (11.96 V at 1200 A) → NegRailNoCollapse;
  3. amps > max(kNoiseA, (volts − kOcvFloorV)/kRFloorOhm) → ChargeImplausible;
  4. otherwise Accept.
- **Constants:** kRailFrac 0.95, kRFloorOhm 0.001, kOcvFloorV 11.6, kOcvCeilV 13.1, kNoiseA 5.0, kBlankConversions 8. fs = kAdcFsrV (1.2) / (10 × Calib.shuntOhms()).

**Change: `Sampler.cpp` and `main.cpp`**
- **The guard, per conversion:**
  - the first 8 conversions after start or ADC re-init are Blanked;
  - Blanked and refused conversions go to `g_soc_refused_as` / `g_soc_refused_s`, never to `g_soc_as`;
  - `g_net_as` is unchanged;
  - `chargeInterval(as, s, refusedAs, refusedS)`.
- **The counter call in `main.cpp`:**
  - if s == 0 and refusedS > 0, it skips `sample()` and calls `noteRefused`;
  - otherwise it calls `sample(as/s, T, dt·s/(s + refusedS))`, so refused time is not filled with the accepted mean;
  - the park accumulators and trip sums get the same filtered amps.
- **Refused-current state:**
  - `Tracker` keeps `refusedAs_` and `refusedSeconds_` since the last `setSoc`, persisted under SocStore key `refs` and reset by `setSoc`;
  - RawState byte 2 bit 6 `kRawCurrentRefused` is set while non-blanked refused seconds since the anchor exceed 1;
  - console `soc` prints the refused As, seconds and verdict counts.
- **CrankGate (SOH-1).** Add `Reject::ChargeNotDraw` ("current into battery"), tested first:
  - if isfinite(iAtVmin) and iAtVmin ≥ kMinCrankAmps, return ChargeNotDraw;
  - the magnitude test becomes `if (!(iAtVmin <= -kMinCrankAmps)) return NoStarter`, which keeps NaN failing closed;
  - log "CRANK REJECTED: current into battery";
  - 3 ChargeNotDraw in a row at |I| > 300 A raise Fault "current sign reversed?".
- **Pre-trigger clip (SOH-2):**
  - `g_clipped_this_crank = false` moves above the pre-trigger loop;
  - in the loop, `if (fabsf(pa) >= kClipAmpsPre) g_clipped_this_crank = true`, with kClipAmpsPre = 0.98 × kAdcClipCounts × kAmpsPerCount (about 1175 A);
  - the scan moves into pure `crank::scanPreTrigger(...)` in `CrankAnalysis.h`;
  - the comment is rewritten: "a clipped current understates dI, so dV/dI reads high (pessimistic); it is still refused because the current is a bound, not a measurement".
- **Crank stamping (SOH-4/TEM-8):**
  - `kCflagRest8h` = 1<<7 when (epoch − `g_last_engine_run_epoch`) ≥ 28800 and the clock is synced. `g_last_engine_run_epoch` is saved to NVS (key `eng_ep`) at each ENGINE_RUNNING → off transition, about 10 writes a day;
  - `kCaptureRev` = 4 goes in bits 8-11;
  - LOST_LOG2 goes in bits 12-15;
  - `kSohRejectCflags` is unaffected;
  - CLAUDE.md gains the `kCaptureRev` bump rule from 4.3.
- **Self-current (SOC-5):** `Tracker::sample` uses (amps − selfA) for `w_` and the trip sums. The park accumulators keep the raw shunt amps, because the park figure is the car's draw.

**Derivation.**
- **1 mΩ** is half the lowest internal resistance of any 12 V starter battery: 2.268/CCA gives 2.27 mΩ at 1000 CCA and 1.9 at 1200.
- **11.6 V** is below the lowest 0 % OCV in any table (Gel 11.77).
- **13.1 V** is above a surface-charged rest.
- **0.95** is clipping.
- **5 A** is more than 8 times the worst unzeroed offset predicted at -20 °C, plus noise.
- **8 conversions** covers the sinc3 settling of 3-4 conversion periods. Confirm in SBASAE7.
- **The 0.98 clip margin** covers the offset and the 0.1 A quantisation of the pre-ring.
- **A rejected alternative:** a symmetric discharge-side rule refused 1,116 real driving rows, so it is not built.

**Universality.**
- The guard is free of ratings and chemistry, and full scale follows the calibrated shunt.
- A diesel that exceeds 0.95 × full scale is accepted as a clipped crank and refused from health.
- Smart-alternator regeneration (positive current at high V) is allowed.

**Validation and acceptance.**
- **`currentguard_vectors.cpp`, real data** (733a: 78 genuine cranks, 413,408 full-rate points; 7402: 50,950 points):
  - **0 refusals on genuine points.** The minimum charge-side headroom is 147 A;
  - **100 % of #79's 17,790 rail points refused;**
  - logs: exactly the 2 rail rows on 733a and the 1 bench row on 7402.
- **`currentguard_vectors.cpp`, synthetic sweep:**
  - inputs: CCA 300-1000 in steps of 50; R = 2.268/CCA × {1, 1.5, 3} × {1.0, 1.6, 2.5}; OCV 11.8-12.9 V; crank and alternator profiles; shunts of 50, 100 and 200 µΩ;
  - no genuine sample refused;
  - every positive rail refused;
  - a negative rail at ≥ 11.96 V refused, and one at 8 V accepted.
- **Tracker:** replaying #79 plus 60 s of quiet adds 0 As; refused seconds ≥ 20; bit 6 is set; `setSoc` clears it.
- **Self-current:** 0.020 A over 24 h at 0 A shunt current moves the SoC by -0.96 points on 50 Ah, while `parkRestAs` stays 0.
- **CrankGate:**
  - +50.0 A is rejected as ChargeNotDraw (this changes the line-76 vector deliberately);
  - -50.0 A is kept;
  - real #79 (+1200.0, 12.654882, 11.800864) gives ChargeNotDraw;
  - real Falcon #4 (-599.3, 12.070623, 6.502) is kept;
  - over 105 records, exactly #79-84 are rejected, and 0 real starts are lost.
- **Clip:** a synthetic -1190 A pre-ring bucket is flagged; #1's profile (-873.8 A) is not; the flag survives the trigger; 0 of 89 real starts are flagged.
- **Stamping:** Rest8h is set at 8 h + 1 s and clear at 8 h − 1 s, and clear after a reboot with no NVS value. Lost class: 0 → 0, 1 → 1, 39 → 6, 65535 → 15.
- **Wire:**
  - new firmware-emitted crank vector, flags 0x24C6;
  - RawState vector with bit 6;
  - the `currentGuard` constants block;
  - the app's `plausibility.test` asserts equality with `currentGuard`;
  - **old golden hex unchanged.**
- **`mainwiring_vectors.cpp`:** the four-argument `chargeInterval` feeds `sample()`, and refused passes do not call `sample()`.
- **Host and build:** `run_host_tests.sh` and `pio run` pass.
- **After flashing,** the post-flash capture check (4.3): the first 10 rested starts' median R25 lies within the rev-3 rank interval. If not, `APP_R_SEGMENT` gives rev 4 its own segment.

**Refusals.**
- No integration of a positive rail, of a negative rail without a voltage collapse, or of charge the battery could not accept.
- No filling of refused time.
- No crank stored from current flowing into the battery.
- No self-current subtraction until measured.

**Wire/firmware.**
- Firmware 0.34.0.
- RawState byte 2 bit 6, and crank flags bits 7-15 (4.1).
- New NVS keys `refs` and `eng_ep`.

**Risk.**
- Removing the rail event makes the honest error larger (5.9 becomes 9.1). That is stated.
- A board with reversed current sense would stop recording starts. The Fault makes that visible.

**Decisions.** D22, D32.

---

#### B4.8 PERTURB: perturbation and universality suite (PRE-11, plus the synthetic EOL checks from PRE-9)

> **Amended by section 14:** C11, C13.

**Layer:** app (tests). **Priority/effort:** P1, M.

**Files:** `__tests__/backtest/perturbation.test.ts`.

**Change.**
1. **Exact metamorphic invariances,** for k ∈ {0.5, 0.8, 1.25, 2}. Each must hold to |difference| < 1e-9:
   - (amps × k, ratedAh × k) gives an identical `stepSoc` trajectory and identical counter q;
   - (R/k, ratedCca × k) gives an identical `computeSoh` result: soh, band, q and label;
   - the same scaling gives an identical `wearTrend` months range;
   - `socFromVoltsBand` does not depend on Ah or CCA;
   - a waveform with (I × k) gives R/k.
2. **Latin-hypercube coverage:** 512 cases per algorithm, fixed seeds.
   - **The space sampled:**
     - CCA 300-1000 and Ah 35-100;
     - Flooded / AGM / EFB;
     - ambient minimum -20..30 °C;
     - vehicle: camry / quiet / chatty / smart-alt;
     - true SoH 0.5-1.0 and true derate 0.35-0.50;
     - true K 0-4.3 mV/°C, and the curve variant;
     - zero state: unzeroed / zeroed / zeroed with itc.
   - **What runs:** 21 days through the app chain (`buildRests`, `ocvEma`, `chargeFigure`, `computeSoh`, `wearTrend`).
   - **What must hold:**
     - truth inside the shown band for ≥ 93 % of answered figures per quantity;
     - for Good or Confirmed figures, ≥ 97 %;
     - the median band half-width per quantity is reported.
3. **Out-of-domain refusals,** 100 % (each injected fault must be withheld, or Rough with the truth inside its band):
   - frozen temperature, rail rows, a ground-test step, a log hole, a clock shift or an interleaved stream;
   - a smart alternator: the "voltage" tier is withheld because the stop is unknown;
   - below 21 °C lagged temperature: health capped at Rough;
   - more than 25 % of an interval below 19.8 °C: the counter capped at Rough.
4. **No tier inflation,** 100 %:
   - nothing above Good while the voltage is uncalibrated;
   - no Charge above Rough within 4 h of the engine stop;
   - no amps or Ah above Estimated while unzeroed;
   - no EOL above Estimated.
5. **No bias with rating:**
   - median relative SoH error trend |slope| < 0.5 points per 100 CCA;
   - median counter error per day independent of Ah within 0.3 points a day.
6. **Synthetic EOL:**
   - 4 cranks a day for 120 days at 10 %/yr with 1.9 % day-mean scatter: published, and the months range covers the truth in ≥ 90 % of 200 seeds;
   - 1 crank a day for 20 days: withheld;
   - a single crank above the condemn line never gives "0 months".
7. **Full mode, not in the gate:** `BACKTEST_FULL=1` runs the factorial (5 CCA × 4 Ah × 3 chemistries × 7 temperatures × 4 vehicles × 4 SoH × 3 seeds = 20,160 cases). It is run by B5.3.

**Validation.** The suite must fail on known-bad mutations, injected through dependency injection:
- restoring the 600 CCA default;
- a settling term of 0;
- removing `fault-in-window`;
- a constant R_new of 3.5 mΩ.

Gate-mode runtime ≤ 25 s.

**Refusals.** Scenarios outside the physical range are skipped and counted, never scored. An answer outside its validated box without a cap fails the suite.

**Risk.** The bands could be inflated to make coverage pass. The median half-width is reported, and the terms are pinned by the ratchet. Results are labelled synthetic and are never quoted as accuracy.

---
### Batch 5: ledger, firmware P2, batch report and release preparation

#### B5.1 LEDGER: validation ledger and data-refresh procedure (PRE-16)

> **Amended by section 14:** C23.

**Layer:** app (docs and tests). **Priority/effort:** P1, S.

**Files:**
- `docs/VALIDATION_LEDGER.md` (new)
- `scripts/backtest/render-report.mjs` (gains `--ledger`)
- `__tests__/validationLedger.test.ts` (new)

**Change.**

The ledger has one row per claim: the claim, its current evidence (fixture, n, metric), its validated box, what would confirm it, the acceptance for widening, and its owner. It is generated in part from the `PROVENANCE` boxes and the assumption entries.

The rows, and what each needs before its box may widen:
- **(a) Cold OCV tempco and settling below 16 °C.**
  - Needs: 10 or more primary rests with the board below 10 °C at 12 h, plus a case probe.
  - Widen if the settling LOO coverage is ≥ 9/10 and the tempco CI excludes both 0 and 4.3.
- **(b) The CDR curve below 21 °C.**
  - Needs: 20 or more cold starts below 10 °C, and 30 or more soaked starts spanning 0-20 °C.
  - Widen if the residual CV is ≤ 2.8 %.
- **(c) The offset below 19.8 °C.**
  - Needs: 2 weeks or more of post-zero parks spanning 10-45 °C.
  - Replace the unzeroed term if the residual sd is ≤ 25 mA.
- **(d) Voltage gain.** A DMM check and `cal volts`.
- **(e) The shunt.** A clamp or DMM reference, then `cal shunt --ref`.
- **(f) The derate.** A reference CCA test, or the replacement battery's first gated starts.
- **(g) Drain against relaxation beyond 12 h.**
  - Needs: the zero, a clamp check, and 2 or more parks of 36 h or more.
  - Re-derive `relax-beyond-12h`, and set it resolved if the drain is pinned within ± 20 mA.
- **(h) Another battery or chemistry.** A fixture meeting the minimum content below. A box widens only to the ratings actually covered.
- **(i) Another vehicle's wake profile.** 10 or more primary rests.
- **(j) Counter skill.** After (c), the paired CI upper bound is < 0 on 12 or more intervals. That flips `COUNTER_SKILL_DEMONSTRATED`.
- **(k) The ground-test restore time.**

**Minimum fixture content** for a fixture to count toward a "validated" claim:
- 10 or more primary rests reaching 12 h;
- 20 or more admitted cranks;
- 3 or more parks of 36 h or more after the zero;
- the board temperature span recorded.

**The refresh procedure:**
1. Pull with `bb-read` GETs, or use the in-app export.
2. Run `build_dataset.py`.
3. Run `pack_fixture.mjs`, which writes a new file and never rewrites an old one.
4. Run `node scripts/backtest/run.mjs`.
5. Review the report.
6. Run `record-baseline` only after acceptance, in its own commit.
7. Update the ledger rows whose evidence changed.

**Validation.** The test asserts that every assumption entry, and every validated box narrower than the B4.8 perturbation range, has a ledger row. A box that widens without a ledger row citing a fixture fails.

**Refusals.** No box widens on synthetic data alone.

**Decision.** D45.

---

#### B5.2 FW-LOG: a row at every parked load transition; persist the last OCV reading across reboots (OCV-11, OCV-12)

> **Amended by section 14:** C9, C24.

**Layer:** firmware. **Priority/effort:** P2, S.

**Files:**
- `src/Store.h`, `src/Store.cpp` (`requestRow`)
- `src/LogTrigger.h` (new)
- `src/main.cpp`
- `src/SocStore.h`, `src/SocStore.cpp` (OCV snapshot)
- `test/logtrigger_vectors.cpp`, `test/ocvsnapshot_vectors.cpp` (new), `test/mainwiring_vectors.cpp`

**Problem.**
- **Short wakes can fall between log rows.** After the 70-minute rest capture, the board logs every 60 s. A typical 53 s Camry wake falls entirely between rows about 12 % of the time. Its 4-7 mV recovery residual is inside row-to-row noise, and it is the only way a late-window wake still passes OCV-2's guard (3 cases: +27, +37, -37 mV).
- **The last OCV reading is lost on reboot.** `lastOcv*` lives only in RAM: 33 % of estimator reads held no reading, across about 35 reboots in 21 days.

**Change.**
- **The trigger rule:** `logtrigger::shouldRequestRow(prev, now, engineOff, msSinceLast)` is true when the engine is off and the state changes between Resting and {ParkedActive, KeyOn}, in either direction. It is rate-limited to one per `kRestLogIntervalS` (10 s).
- **The row:**
  - `main.cpp` calls it after `g_car.update`;
  - `Store.requestRow()` writes the next row regardless of `log_interval_s_`, respecting the flash hold and the queue;
  - the row format is unchanged.
- **OCV snapshot:**
  - SocStore saves {lastOcvVolts, lastOcvTempC, lastOcvEpoch, lastOcvRestedS, method, V0, V1, V2, extrapolated, unanchored} with a magic and a version on every method change;
  - at boot, it restores them into RawState only if the epoch is ≥ the plausible floor and not in the future, deferring until the clock syncs;
  - **the rest clock and windows are NOT restored.** A reboot still ends the rest.

**Derivation.**
- The miss probability is about max(0, 1 − d/c), which is 12 % for 53 s at 60 s.
- The cost is about 8 extra rows a day against 1,440 (+0.6 %).
- 10 s caps a flapping load at 360 rows an hour.

**Universality.** Vehicle-agnostic. It makes the EMA, rest splitting and the projection's pause guard exact for any wake schedule.

**Validation and acceptance (host).**
- Resting → ParkedActive with the engine off gives true, and the reverse gives true.
- Charging → Resting gives false.
- A second request within 10 s gives false.
- Engine on gives false.
- The snapshot codec round-trips; a corrupt magic, a future epoch and an unsynced clock (deferred) are all rejected.
- The mainwiring grep finds the call. `run_host_tests.sh` and `pio run` pass.

**Validation after flashing** (3 nights on 733a):
- every board rest-clock restart has a logged load row within 1 s;
- the +5.0 h wake is logged on 100 % of nights, against about 88 % today;
- a console `reboot` after a 65-minute reading shows the same `lastOcvEpoch` and V0-V2;
- re-running OCV-2's sweep on the new rests gives 0 accepted cases with a late-window wake.

**Refusals.**
- No restore of an implausible or future epoch.
- No restored rest clock.

**Wire/firmware.** None on the wire.

**Risk.**
- Wakes that were missed before now appear. That can only add EMA restarts and refusals, which is a tightening.
- A restored reading keeps its own epoch, so the app ages and de-duplicates it.

---

#### B5.3 RELEASE-PREP: batch report, baseline, release preparation (done by the session)

> **Amended by section 14:** C25.

**Layer:** procedure. **Priority/effort:** P0, M.

**Files:**
- `__tests__/backtest/baseline.json` (re-recorded after acceptance)
- `docs/PLAN_ACCURACY_2026-10-20.md` (status updates)
- `OPEN_WORK.md`

**Change.**
1. Run `BACKTEST_FULL=1 node scripts/backtest/run.mjs`.
2. Render `report.html`, with a before (main) / after (batch head) column for every metric.
3. Publish it as a private artifact for Chris. It shows:
   - each change: what it was, what it is, and how it is calculated and derived;
   - how it compares on our data;
   - the qualifier states on 733a;
   - the exclusions table;
   - synthetic results, labelled synthetic;
   - "only new data can confirm".
4. Re-record the baseline after Chris accepts, in its own commit.
5. Run the release preflights: `npx tsc --noEmit && npx jest`, `node scripts/check-rnmaps-defines.mjs`, `node scripts/check-ota-runtime.mjs`. Bump `JS_BUILD`.
6. Open the PRs:
   - the app branch against `main`;
   - the firmware `feat/accuracy-0.34` PR stacked on #31.

   Each PR body lists the "Needs Chris" items in section 11.
7. Propose (Chris approves) a one-line CLAUDE.md correction in its own commit: "8 % of a 64 Ah battery per day" becomes "about 18 points a day of a 50 Ah battery at the 375 mA datasheet-plus-ADC bound, and 9-13 %/day observed on 733a's cool nights".

**Validation.** Every batch package's acceptance appears as a row in the report. Any row that failed is listed, and its package does not ship.

**Refusals.**
- No OTA and no firmware merge from this package. That is section 11, done by Chris and the session together.
- The baseline is never recorded by automation.

---

## 7. Rejected and deferred proposals

**Rejected**

| Proposal (from) | Status | Reason |
|---|---|---|
| Temperature-adjusted weak-crank floor, 9.6 → 8.5 V in the cold (SOH-13) | **Rejected** | It lowers the weak-crank threshold, which loosens an alert. Kept: 9.6 V flat, with honest provenance and wording. Revisit with winter data. |
| `no_start` downgraded to warn when the log shows the engine running (SOH-10) | **Rejected** (the severity change) | It lowers an alert's severity. Kept: critical, with the contradicting evidence stated in the body. |
| SoC alerts additionally require W ≤ 25 (SOC-6) | **Rejected** | It makes a protective alert rarer. Kept: today's gate number on the displayed figure, verified by an alert replay against the truths. |
| Per-battery settling bound may shrink to 0.5 × generic after 10 rests (PRE-2) | **Rejected for this batch** | It narrows a band on one battery's data. Kept: upward-only adaptation. |
| `fw_at_sync` column (SOH-4) | **Rejected** | It mislabels cranks captured before an OTA and synced after it. Kept: record bits, plus the timeline with ambiguity windows. |
| Parasitic 5 °C cap (SOC-5) | **Superseded** | Replaced by TEM-5's interval verdict, which is derived from the band and at least as strict. |
| SoH-gate step table (SOH-5's ANCHOR_BIAS_V) | **Superseded** | Replaced by the one data-derived settling bound (13/13 coverage). Any admission difference at 10-12 h is listed, and no crank is newly admitted versus today. |
| OCV-1's "12 h = Good" and "4-12 h Estimated with range" | **Superseded** | Strict equilibrium claim (D3). |
| A firmware wake pause on the rest clock | **Rejected** (the review measured it) | Loosening: +20..+73 mV. |
| Restarting the CDR windows after the shutdown steps | **Rejected** | Loosening: 3 rests read 118-175 mV high. |
| Widening the CDR decay cap for drain-dominated rests | **Rejected** | Loosening. |
| Symmetric discharge-side current guard (SOC-2 alternative) | **Rejected** | It refused 1,116 real driving rows. |
| Trip totals restored across reboots (SOC-4) | **Rejected** | A reboot loses integration time, so a restored balance is wrong. With learning off, nothing consumes it. |
| Compiling the current-path PGA loading (-0.59 %) into firmware (TEM-4) | **Rejected for now** | It would create a new capture break. It is absorbed into the shunt check instead (P5). |
| npm scripts for the backtest (PRE-13) | **Rejected** | `package.json` hygiene for the expo fingerprint. Uses `node scripts/backtest/run.mjs` instead. |

**Deferred (not in this batch)**

| Proposal | Why deferred | When to revisit |
|---|---|---|
| SOH-3 Phase B: the firmware SoH gate stops refusing SAMPLES_LOST and uses the board's own anchor | It loosens a firmware guard. | After P9's lost-sample counts show that R25 differs by under 1 % between lost-count classes, and that every real start has 39 or fewer lost samples. Phase A (honest "not evaluated" text) ships now. |
| SOC-10: count chemical SoC (capacity derate moved to display) and taper charge efficiency | It changes the published count by about 2 points a day on a battery that lives near full. Its real-data acceptance (n = 12, CI about ± 3) cannot detect harm, and its benefit is in cold weather we cannot test. | After 20 or more post-zero truths. Keep its derivation in OPEN_WORK. |
| SOC-9 Kalman fusion in the product | Evaluation only (B2.1). | Pre-registered adoption rule (D27). |
| TEM-12: battery-case temperature sensor on V2 hardware, with frame growth | Hardware spin and contract growth. | Recommended yes (D35). V2 hardware decision. |
| Projection promotion beyond the panel | Not enough evidence. | 30 or more accepted-pattern rests, 10 or more below 20 °C, and another battery. |
| Capacity test on Lukesmobile (SOC-P5) | A deliberate 15 Ah discharge of a 3.4-year-old battery. | Chris's call (D34). |

---

## 8. Procedures for Chris and Luke

These need hands at the car. All of them except P13 can start **now**, in parallel with the software. They use existing commands; where a step needs 0.34.0, a fallback is given. Record each step in OPEN_WORK.md and in the calibration log (board, time, values, instrument model).

After batch 4, also record each one as a Diagnostics "setup change". `CALIBRATION_CHANGE` is detected automatically from the `device_calibration` differences.

**P1. Tell us the ground-test restore time.** The exact time the board ground went back to S- after the 10-18 test, and whether the board was unplugged. This narrows GROUND_TEST.

**P2. Power-cycle the board.**
1. Pull the B+ fuse for 30 s or more.
2. Within 30 min, the app's temperature must move by at least 2 LSB (0.125 °C).
3. If it does not move, **stop**: do not zero. At release, flash 0.34.0 and use `temp conf`.

The sensor has not been power-cycled since 10-02 04:38Z; WDT resets do not power-cycle it.

**P3. Zero the current channel on S-, with the vehicle cable off the busbar.**
1. Keep the car locked, key out, for 60 min or more.
2. Lift the vehicle ground cable off the busbar. The board stays powered from B+ and S-. Expect to lose radio presets and the clock.
3. Wait 2 minutes.
4. Run console `zero` (256 frames; better than the app's 64-frame BLE zero until 0.34.0).
5. Record `zero_counts` and `zero_temp_c`.

Acceptance:
- **(a)** |zero counts| ≤ 4000, with `zeroed` true and `zeroTempC` not null;
- **(b)** with the cable off, the 60 s mean |I| is ≤ 0.010 A;
- **(c)** reconnect and wait 60 min or more. Then compare a DC clamp meter (1 mA resolution, zeroed in place) on the vehicle cable with the board, over the same 60 s. They must agree within the clamp spec + 10 mA.

Never zero with a frozen or invalid temperature, with any load through the shunt, or with `zero force` in the car.

**P4. DMM check and `cal volts`.**
1. Use a 4.5-digit DMM, ±(0.05 % + 2 counts) on the 20 V range.
2. Put the leads on the **board's own measurement points** (its B+ input and the S- lug). Also record the post-to-post reading: at rest it must be within 2 mV of the board points, otherwise suspect wiring drop.
3. The car must be parked 2-4 h or more, with |I| < 0.5 A and no wake in the last 30 min.
4. Take 3 simultaneous readings, 1 minute apart.
5. Run `cal volts <mean>`, then read 3 more.

Acceptance:
- the residual after calibration is ≤ 2 mV at rest;
- second point, engine running at a steady 13.8-14.5 V, without recalibrating: within 0.05 % + 3 mV;
- a repeat at least 15 °C away, within the same 48-72 h park: within 0.2 mV/°C.

Record `v_gain_ppm` before and after, so the calibration can be reverted.

**P5. Check the current gain (the shunt).**
1. Use either a 15-30 A load (headlights, blower, rear defrost) with a clamp on the vehicle cable, or a DMM on its 10 A range in series with a 4-8 A lamp from the busbar to battery negative (cable off).
2. Take 60 s simultaneous means.
3. If |board/reference − 1| > reference spec + 0.5 %, record it, and set `cal shunt <100e-6 × board/ref> --ref` once 0.34.0 is flashed.
4. Repeat while charging, to check the sign.

Never from a clamp reading under 10 A, and never from a clamp worse than 1 %.

**P6. Measure the current-offset tempco (itc).**
1. Take two cable-off offset measurements at least 15 °C apart: right after a drive (avoiding the 18-minute heat-soak peak) and the next cool morning.
   - On 0.34.0, use `zero measure 1024`.
   - Before that, use counts = mean amps / 143.05e-6 + the stored zero.
2. itc = (c2 − c1)/(T2 − T1). Expect about 70-80 counts/°C; the sign comes from the measurement.
3. A third point must lie within 10 % of the line.
4. Run `cal itc` once 0.34.0 is flashed.
5. After 2 weeks, check that the regression of quiet parked hourly current against board temperature has |b| ≤ 2 mA/°C. If not, refit itc = itc + b/0.14305 and repeat.

**P7. Measure the board's own supply current, and whether it bypasses the shunt (amendment C15).**
1. Put a DC mA meter in series with the board's fused B+ feed.
2. Average for 10 min or more in two states: connected and streaming, and advertising only.
3. Two runs in the same state must agree within 2 mA.
4. **Path test (C15).** In the same two states, with the car parked and quiet, also take the BOARD's own
   mean current over the same 10 min: the change in RawState parkRestAs divided by the change in
   parkRestSeconds between two reads that bracket the period (for the advertising-only period, connect, read,
   disconnect for 10 min, reconnect and read again), or the console monitor's amps over USB. Compare
   Δboard = board(streaming) − board(advertising) with Δmeter = meter(streaming) − meter(advertising).
   - Δboard ≈ Δmeter (within 2 mA plus the board's noise): the board's draw already flows through the shunt.
     Its draw is already in the count, so nothing may subtract it. Run `cal self <advertising mA>`
     WITHOUT `--bypass` (the value is recorded, SELF_CURRENT_SET stays clear, firmware 0.34.0 subtracts nothing).
     The app cannot tell this verdict from "not measured": the wire has no field for "measured, in the shunt
     path", so with SELF_CURRENT_SET clear `bands.ts` keeps the one-sided 0.030 A × hours unmeasured term (the
     wider, safe direction) until a wire field records the in-path verdict (hand-off in OPEN_WORK.md E4,
     B4.7 section).
   - Δboard ≈ 0 while Δmeter is several mA: the board's draw bypasses the shunt. Run
     `cal self <advertising mA> --bypass` on 0.34.0. That sets Config byte 28 bit 5 (SELF_CURRENT_SET), and from
     then on the counter subtracts the measured value from the count and the trip sums (never from the park
     figure, which is the car's draw) - B4.7.
   - Anything in between: record both deltas and do not use `--bypass`. The app keeps the one-sided
     0.030 A × hours term, marked 'assumption' in provenance.

**P8. Battery-case temperature reference, for about 2 weeks.**
1. Tape a DS18B20 or thermocouple to the middle of the battery case.
2. Record a reading at each start and at hour marks.
3. Target 20 or more pairs, including at least 5 hot restarts (under 1 h) and at least 5 cold starts (6 h or more).
4. Enter them in Diagnostics after batch 4, or in a sheet until then.
5. For 2-3 parked nights, also put a reference thermometer beside the board.

**P9. Serial `crank list` lost-sample counts for #14-95.** This is the evidence for deferred SOH-3 Phase B.

**P10. Reference CCA or conductance test of Lukesmobile's battery.** Fully charged, rested 12 h or more, case temperature recorded. Derate d = CCA_measured × R25_rested_median / 5.4.
- If d is within 0.35-0.50, keep 0.42.
- If not, record it and widen the stated band. Never change the constant from one battery.

**P11. Data to collect after the zero.**
- 2-3 parks of 36-48 h.
- 20 or more post-zero 12-hour truths, about 4 weeks of normal use.
- Winter: 20 or more rested starts with the board below 10 °C, and 10 or more primary rests with the board below 10 °C at 12 h.
- A daytime park, to see whether V rises while the bay warms.
- If any team car allows: a second vehicle or battery of another CCA class or chemistry.

**P12 (decision D34). Controlled capacity test.** Once, warm, after the zero:
1. Start at 85 % or more.
2. Rest 12 h or more.
3. Apply about 10 A for about 90 min, measured by the zeroed board **and** a clamp.
4. Rest 12 h or more.
5. Capacity = Ah / ΔSoC, reported with its ± 13 % interval.

Acceptance: board Ah within 3 % of the clamp. Defer the cold repeat until the warm result is in.

**P13. At batch end.** Read the PRs. Follow the release sequence in section 11, and open the listed screens on the phone.

---

## 9. What only new data can confirm

- **The cold.** The board has never been below about 15 °C. So these are unvalidated below 16-21 °C, and are capped at Rough there:
  - the OCV tempco on battery-case temperature;
  - the settling bound and the 12 h / 24 h ladder below 15 °C (relaxation slows in the cold);
  - the CDR temperature curve below 21 °C;
  - the current-offset slope below 19.8 °C;
  - capacity and charge efficiency in the cold;
  - whether the 3-hour any-state stuck rule ever false-trips in a cold garage.
- **Other batteries.** Both batteries are flooded 640 CCA / 50 Ah. Untested on real data:
  - AGM, EFB and Gel OCV tables and relaxation;
  - 35 Ah and 100 Ah batteries;
  - other CCA classes and rating standards (EN, DIN);
  - the 0.42 derate for any chemistry;
  - the R × CCA relation across sizes.

  The synthetic suite shows scaling and honest refusal over those ranges. It cannot show that the physics models are right for them.
- **Other vehicles.** One vehicle's wake schedule (+0.5 / +5 / +7 / +9.5 h). Untested:
  - the 6-hour projection on any other car;
  - smart-alternator and start-stop charge behaviour;
  - diesel or large-starter capture beyond the 1,200 A rail.
- **An over-discharged battery being recharged (B4.7 review).** Neither board has rested below 11.8 V. The current guard's rule 3 refuses a charge above max(5 A, (V − 11.6)/1 mΩ), so a battery whose OCV is under 11.6 V (after a jump start, say) charging at V = OCV + I·R has its charge refused for 5 A < I < (11.6 − OCV)/(R − 1 mΩ): at OCV 11.0 V and 600 CCA, 5-216 A. That charge is a real one the counter does not take, so the count reads low and CURRENT_REFUSED is set: flagged, never filled. Pinned in firmware `test/currentguard_vectors.cpp` ("known gap"); whether it happens on a real car needs a recorded deep-discharge recovery.
- **Absolute calibration.** These are unknown until P3-P7:
  - the voltage gain;
  - the shunt value and the current-path gain;
  - the current zero and its tempco;
  - the board's own supply current.
- **After the zero:**
  - how far below V(12 h) a settled value sits, and how much of the 12-36 h fall is drain (P11);
  - whether any counter shows skill against the running-mean baseline (needs 20 or more post-zero truths);
  - the post-zero residual terms (the zeroed floor 5.0 µV and the itc residual).
- **The battery's real temperature.** The battery-temperature lag (τ = 3 h fitted by crank scatter) has no ground truth until the case probe (P8).
- **Wear.** No wear slope can be resolved before about 66-83 clean days with a working temperature sensor. The earliest is mid to late December.

---

## 10. What the screens will say on 733a

These are approximate. B5.3's report computes the exact values.

| Figure | Today (build 58) | After the batch, before any procedure | After P3 + P4 + P5 (zero, volts, shunt) | After P6 + P11 (itc, 36 h parks, re-derived beyond-12 h) |
|---|---|---|---|---|
| Charge headline | Phone integrator, "Confirmed" at 4 h | Board count. About Rough right after a 12-hour board anchor; "—" after about a day of drift, with "current not zeroed; voltage not checked against a meter" | Rough to Estimated for days (drift about 50 mA, roughly 2.4 points a day) | Good for about 1.5 days after a 12-hour anchor, Estimated after |
| Resting voltage, 4 h after stop | "12.70 V - under 12 h, may read high", with a percentage | "12.70 V, 4.2 h after engine stop (Estimated)". Charge withheld: "still settling, reads high by up to 0.37 V" | Same; the voltage tier improves | Same until the settling bound is re-derived |
| Resting voltage, 12 h or more after stop | "settled (12 h+)" with a percentage | "≈85 % (63-93 %), Rough" | Low side narrows with calibration; still Rough (the beyond-12 h term is unresolved) | Estimated or Good |
| Health | "65 %", Watch/Replace flipping, "N% confident" | "≈65 % (54-77 %), Estimated, At replace line"; the alert says "at the replace threshold" | Unchanged unless the shunt check rescales R (shown before and after) | A reference CCA test (P10) narrows the derate term |
| End of life | Single months figure or null | Withheld: "16 days of data, needs 90; slope not significant" | Same | Possible from about late December |
| Parked draw | Band from unzeroed current; a trip figure from log amps | "Inconclusive: measured N mA ± U mA"; trip figure removed | Verdicts become possible near the zero temperature | Verdicts across temperatures |
| Crank resistance | "5.45 mΩ ± 5 %" | Same text, tier Estimated (shunt unverified) | Tier unchanged until `--ref` | — |

---

## 11. Release sequence and "Needs Chris"

**Release sequence, at batch end only:**
1. **Supabase.** `supabase db push` the accuracy-batch migration, per `docs/SUPABASE.md` (the CLI defaults to the wrong account). It is additive.
2. **App OTA first.** Run `scripts/ota.sh "accuracy batch"`, bumping `JS_BUILD`. It runs `check-rnmaps-defines`, then `check-ota-runtime`, then `eas update --platform ios`, then `--record` only on success. **This must precede any 0.33.0 or 0.34.0 flash.** It decodes every new field and keeps crank sync and the counter running on a null temperature.
3. **Firmware.** ⚠️ **MERGING FIRMWARE `main` IS ITSELF AN OTA PUBLISH** (amendment C25): CI publishes main to the `stable` channel, so a merge is held under "no OTA until the batch is done" exactly as `eas update` is. A phone picks up an app OTA only on its next launch, so **before merging firmware, confirm with `bb-read` (`app_events` or `devices`) that both phones report the new `JS_BUILD`**; a phone still on the build it reports now (`devices.js_build`: 57 on all three boards in a 2026-10-21 bb-read, while `JS_BUILD` and `.last-published-build` read 56 on main and on B5.3's branch; the orchestrator settles which build is installed) returns early from the telemetry handler on a null temperature, which stops crank sync against a 0.33+ board. Then merge and flash, in order:
   - PR #31 (0.33.0);
   - PR #29 (GPIO27 LDO), rebased;
   - the `feat/accuracy-0.34` PR (0.34.0).

   Then `temp conf` and `cal` on the console.
4. **Post-flash checks:**
   - the capture-revision check (4.3);
   - the B5.2 3-night checks;
   - the gains read back as the seeds;
   - `calibratedAt` is non-zero after the next calibration step.

**Needs Chris:**
- Answer P1 (the ground-test restore time).
- Do P2-P8 at the car; P9-P12 as decided.
- ~~Confirm the repo is private before the fixtures land.~~ Confirmed: both repositories are private (section 14.0, C34); dropped.
- Decide how 'Replace' is judged (B4.1 review round 4; OPEN_WORK E4). Today the label is read from the SHOWN range, so a health figure whose computed band lies wholly under 65 % but whose upper edge rounds onto 65 % reads 'At replace line' (colour already bad; no alert reads the label). The alternative: judge 'Replace' on the computed hi < 0.65 and print the upper edge as "<65%". Not changed by B5.3.
- Decide whether the export's estimator scoreboard (`ocv_methods/*.csv`, B3.1's three fits on every rest of 20 min or more; about 35-60 s in node on 733a, slower on a phone) keeps scoring every such rest, or scores only rests of 65 min or more, where a fit is not withheld anyway (fast, but it stops scoring the 20-65 min rests). B4.5; OPEN_WORK E4. Not changed by B5.3.
- Confirm the ADS131M02 settling time in SBASAE7 against `iguard::kBlankConversions` = 8 (the plan's "3-4 conversion periods" doubled; nobody has checked it against the datasheet; a longer figure raises it). From B4.7.
- If B5.2 had not taken it, the zero refusal on a stuck or NaN temperature would be here: **B5.2 took it** (firmware 0.34.0 refuses a zero with no usable temperature unless forced; forced sets ZERO_FORCED).
- Approve or amend the decisions in section 12. Each one marked "Chris's call" changes what a screen says.
- Approve the CLAUDE.md drift-sentence correction (B5.3).
- Read each PR. Flash the firmware PRs in the order above.
- Open these screens on the phone after the OTA: Home, Vehicle, Diagnostics, Commission, History, a crank, a rest, the rests list, a trip.
- **The following cannot be done remotely:** BLE behaviour on the board, any flash, the console checks, the car-side procedures.

---
## 12. Decisions, with recommendations

Chris delegated judgement ("do what you think is best"). Each decision below has a recommended choice, and the plan is built on that recommendation. Where the designs offered alternatives, the recommendation is the one that never loosens a guard. Items marked **Chris's call** change what a screen or alert says, and are shown for his approval.

| ID | Question | Recommendation | Why |
|---|---|---|---|
| D1 | How are uncertainty terms combined? | GUM root-sum-square across independent groups. Linear sum inside a correlated group (relaxation to 12 h plus beyond 12 h; time-integrated offset). Fall back to a fully linear sum for any quantity that fails its real-data or synthetic coverage bar. | It is the documented international method. A linear sum of everything over-states, so nothing could ever reach Good. Correlated relaxation terms are not independent. The fallback keeps the choice falsifiable. **Chris's call.** |
| D2 | What are the tier bars, and how are figures rounded? | Confirmed / Good / Estimated / Rough at ≤ 3 / 6 / 15 / 30 points of half-width; withheld above 30. Rough rounds to 5 % and carries '≈'. | It is stricter than SOC-6's 12 / 25 / 50, and grounded in the resolution of the OCV table. A ± 50-point "estimate" is not a measurement. **Chris's call.** |
| D3 | What does a percentage from a resting voltage claim? | The equilibrium state of charge, with a one-sided 161 mV "beyond 12 h" term (unresolved) until it is re-derived after the zero and at least two parks of 36 h or more. | 12 h is not settled: the voltage fell another 14-71 mV by 24 h and 72-148 mV by 36 h. Drain and relaxation cannot be separated before the zero. Calling a 12-hour reading Good at ± 8 points would be a wrong number that looks right. **Chris's call:** 733a's 12-hour readings become Rough. |
| D4 | When can an OCV figure be Confirmed? | Only at 24 h or more after the stop, with a calibrated voltage, a valid temperature inside the validated box, a flooded battery, and the beyond-12 h term resolved. | Each condition removes a measured error source of 4-20 points. Today nothing qualifies, and that is honest. |
| D5 | Which rest clocks? | Keep the board's continuous-quiet clock (no wake pause) and the CDR t = 0 (no restart after the shutdown steps). The app's qualifiers use the time since engine stop plus 30 min of quiet. | Both alternatives were measured as loosenings (+20..+73 mV; 118-175 mV). The board's later reading stays visible at its true time since the stop. |
| D6 | What happens when the temperature is invalid (null, NaN, stuck, frozen)? | Refuse: no SoC, no stored soc, no seed, no 25 °C row, and no board anchor or learn. Volts are still shown. | Assuming 25 °C is as wrong in winter as the frozen 19.6 °C was in autumn: 2.5-10 points. The error grows in exactly the conditions we have no data for. |
| D7 | Should 65-minute board results keep re-anchoring the count? | No. They anchor only an unanchored counter, labelled 'rested65'. They ship together with the anchor-age band. | They read 17-186 mV high (2-23 points), and 5 of 9 ended at exactly 100 % (B5.3 recount on the 733a samples; the study's 4 came from `rests.json` `soc_jumps`, which keeps only steps of 0.4 points or more and misses the +0.3-point step to 100 % at 10-12 05:24Z, 65 min after the 7.01 h wake of that rest; DATA_REVIEW line 72). **Chris's call.** |
| D8 | Should per-trip gain learning continue? | Turn it off and reset the gains to the seeds (NVS migration). Keep `learn()` compiled and tested. | The per-trip SE is ≥ 0.79, so the EMA wanders ± 0.18, more than the seed's own uncertainty. The one learned value is an artefact, and turning learning off costs 0.0 [-2.6, +2.7] in the study. **Chris's call.** |
| D9 | What is the source of the headline Charge figure? | The board's count with its band, whenever the board reports the anchor byte (0.34.0 and later). The phone integrator is the fallback. | The board counts all the time at full rate. The phone misses every disconnected hour, and its first "Confirmed" read +6.5 points high. **Chris's call:** the displayed number changes. |
| D10 | When may the phone pull toward the OCV, seed, or write a live OCV row? | Only at 12 h or more: phone-observed quiet for the pull and the live row; `rested_s` ≥ 12 h for seeds. Rest time never carries over a disconnect. | The early pull is the measured source of the +6.5-point bias. A carried-over clock let a reconnect anchor as Confirmed minutes after a drive. |
| D11 | What happens to "Re-anchor charge counter to 100 %"? | Remove it. | The firmware stores ZeroCoulomb and never applies it, and a declared 100 % would be an unguarded number. **Chris's call.** |
| D12 | Which health interval drives which output? | The precision interval (rank interval plus cold-curve width) drives the band state and the alerts. The 'threshold' state raises `soh_replace` (critical) and supersedes watch. The full interval (precision plus derate plus temperature curve plus catalogue rating) drives the displayed range, the tier and the label. | The derate is a real uncertainty in the absolute percentage, so the label must not claim a side it spans. Alerts keep today's raise rule as a subset and gain the threshold case, so they are never looser. **Chris's call:** 733a reads "At replace line". |
| D13 | Which starts count toward the headline? | Starts after 8 h or more of rest (the CDR condition), newest 10, within 45 days. Restarts are a labelled comparison row. | It changes band once in 75 updates, against 5 in 79. No fitted correction constant is needed. It matches the CDR. |
| D14 | Which temperature curve normalises R? | CDR primary. Arrhenius stays visible, labelled "rejected by this battery's data". Below 21 °C, a stated cold-curve uncertainty applies instead of the Arrhenius range. | CV 13.65 % against 2.48 %, and 11.5 % against 2.4 % on rested starts. This keeps Chris's "show both" while reversing "Arrhenius leads". **Chris's call.** |
| D15 | Should the app refuse cranks at 0 °C or colder? | Yes. | It aligns with the CDR ("Temp > 0 °C") and the firmware's Cold gate. The cold segment has never been checked. |
| D16 | What happens when a battery has no CCA rating? | Withhold health ("Set the battery's CCA rating"). Never assume 600. | The firmware already refuses (NoCca), and an invented reference is an unguarded number. |
| D17 | What derate applies to non-flooded chemistries? | Keep 0.42 for all, with a "reference not checked" caption and the cap `outside-validated-domain`. No rating-standard conversion. | There is no chemistry-specific measurement. Do not change a constant on no data. |
| D18 | Should the weak-crank floor be temperature-adjusted? | No. Keep 9.6 V flat, with correct provenance and wording. | Lowering the floor in the cold loosens an alert. Revisit with winter data. |
| D19 | Should `no_start` severity drop when the log shows the engine running? | No. Keep it critical, and state the contradicting evidence in the body. | Lowering severity loosens an alert. Honest text fixes the misleading part. |
| D20 | What window does the 10-18 ground test cover? | Provisionally [2026-10-18T02:50Z, 2026-10-20T05:00Z), until Chris or Luke give the restore time. | Exclusion is the safe direction. The end cannot be found from data while the temperature is frozen. |
| D21 | How is the remaining spare wire capacity used? | Config bytes 36-37 for itc (the last Config spare bytes). RawState byte 2 bits 5-6; bit 7 is the last spare. Anchor-age presence through code 0, not a bit. Crank flag bits 7-15 fully used. | itc is the one calibration value that changes the meaning of every current figure. Merging the three bit-5 claims saved two bits. The next additions need frame growth, app first. |
| D22 | How are capture revisions numbered? | 1 / 2 / 3 as in 4.3; 0.34.0 stamps rev 4. App-R segment B covers revs 2-3; rev 4 is its own segment C until a later code change cites a passing post-flash check (amended by C17, as the code does: `crankSegmentKey` gives rev 4 'C'; B5.3 corrected this row, which said B covers revs 2-4). No `fw_at_sync` column. | The revision dates a capture honestly. Firmware-at-sync mislabels cranks captured before an OTA. |
| D23 | How big is the current-offset band? | Unzeroed: 37.5 µV + 1.2 µV/°C × \|T − 25\| over the shunt for the two boards in the fit; other boards take max(1.5 µV/°C, the MAX40056 over-temperature envelope 4.34 µV/°C) and `outside-validated-domain` (C10). Merging is gated on confirming the ADC offset against SBASAE7 (done by B1.5: ±175 µV typical, no maximum published). Zeroed floor 5.0 µV until measured. | It scales with the shunt, it covers both boards' fits, and it explains the observed 9-13 %/day. Only its 37.5 µV is datasheet; the drift is a two-board fit (C10). A narrower floor needs a measurement. |
| D24 | What OCV tempco and uncertainty? | Point 1.3 mV/°C unchanged. Uncertainty box K ∈ [0, 4.3] mV/°C, crossed with a battery-board gap box that depends on time since the stop. The lagged estimate never narrows it. | Literature 0.6-1.8, late-park data 2.0-4.3; the 1-9 apparent range is confounded with lag. No centre value moves. |
| D25 | Which settling bound, and how does it adapt? | One bound: the maximum of 25 mV/h × (12 − h) and 1.25 × the EMA table, with knots in 4.5. It adapts upward only, per battery. | Covers 13/13 in-sample, and LOO per horizon. Shrinking it on one battery's rests would narrow a band without independent evidence. |
| D26 | Should the 6-hour projection ship? | Yes, as a non-primary panel row only, with the pause-position guard and all three neighbour constraints (1 of 9 accepted today). No promotion until 30 or more rests, 10 or more below 20 °C, and another battery. | It is the only method that beats the no-information baseline, and it refuses honestly. The strict neighbours never extrapolate in slope or voltage. |
| D27 | Should Kalman fusion of count and OCV be built? | Not in the product. An evaluation only, under a pre-registered adoption rule (≥ 20 post-zero truths; beats both the published count and the running mean, with CI upper bound < 0). | Both Kalman variants were worse than the no-counting baseline on this data. |
| D28 | Should the counter model be unified (chemical SoC, tapered efficiency, SOC-10)? | Defer until there are post-zero data. | It changes the published count about 2 points a day, with a validation too weak (n = 12) to detect harm. |
| D29 | Should the firmware SoH gate accept SAMPLES_LOST (SOH-3 Phase B)? | Defer until P9's lost counts pass. Ship Phase A (honest "not evaluated") now. | It is the only step that loosens a guard. Until then the honest state is "the board does not evaluate wear". |
| D30 | What happens to the second engine-on threshold (13.3 V `CHARGING_VOLTAGE`)? | Delete it. Use the firmware's 13.2 V (`CHARGING_VOLTS`) everywhere. | Its only consumer asks the board's question. Two thresholds for one fact is how the simulator and the board came to disagree. |
| D31 | Where does the parked-draw alert come from? | The board's accumulator, with the interval verdict, sign-correct. The trip screen's log-median figure is removed. | Only the accumulator can resolve the 50 mA range. The log figure is 0.1 A-quantised and unzeroed. |
| D32 | When does self-current subtraction apply, and when is the shunt "verified"? | Subtract self-current only once measured (`cal self`); carry it in the band until then. `SHUNT_VERIFIED` only via `cal shunt --ref`. | An unmeasured correction is an unguarded number. |
| D33 | Should trip totals be restored across a reboot, and what does the zero do on an invalid temperature? | Do not restore trip totals. Hold the last corrected zero rather than snapping to the stamp. | A restored trip is wrong after lost integration time. The hold avoids a 220 mA step. |
| D34 | Should Lukesmobile get a controlled 15 Ah capacity test? | Yes: once, warm, after the zero, starting at 85 % or more. Defer the cold repeat. | It is the only capacity evidence. It deliberately discharges a 3.4-year-old battery. **Chris's call.** |
| D35 | Should V2 get a battery-case temperature sensor? | Yes, a header for a DS18B20, with frame growth (app first). Not in this batch. | It is the only way to make winter SoH and the OCV tempco defensible. |
| D36 | When should the physical procedures happen? | Start P1-P8 now, in the order P1, P2, P3, P4, P5, P6, P7, P8, in parallel with the software. | They need no new firmware (fallbacks are given), and post-zero evidence takes about 4 weeks to accumulate. |
| D37 | In what order does it ship? | Supabase push, then the app OTA, then flash #31, #29 and 0.34.0. | The app must decode the new fields and handle a null temperature before any 0.33.0+ board sends one. |
| D38 | Should files be split mechanically before the work starts? | Yes: split `estimation.ts`, `methods.ts`, `refreshFleet` and two test files in batch 0, with no behaviour change. | Without it, every batch would have two packages in the same 1,484-line file. tsc plus jest verify a pure move. |
| D39 | What gates the SoC alerts? | **As shipped (rewritten by B5.3 per C1 and D51; B4.4 built it):** soc_low / soc_critical (thresholds 50 % / 35 %, unchanged) raise on ANY of: (1) today's legacy rule on the top-level SocState (confidence ≥ 0.5, rested > 30 min, below the line); (2) the band rule: the displayed Charge figure is not withheld and its whole band is below the line (`bandVerdict`, at any tier, Rough included); (3) the point rule at Estimated or better (`TIER_CONFIDENCE[q.tier]` ≥ 0.5); plus two OR rules taken provisionally on Chris's behalf (OPEN_WORK E4, B4.4): (4) the ceiling rule (a phone count withheld only for width whose upper edge is below the line) and (5) today's seed (an unanchored state read against the newest reading taken after 4 h or more of rest, no older than 12 h). An alert never quotes a figure the screen withholds; (4) and (5) quote none. The W ≤ 25 gate is rejected. *(The first text gated on the displayed figure at Estimated+ alone, with a legacy fallback used only if the replay lost a truth-confirmed low.)* | A protective alert must not get rarer (D51). An alert must not quote a figure the screen withholds. |
| D40 | Should GROUND_TEST exclude crank resistance? | Yes, until Chris confirms whether the divider reference crosses the shunt. | It costs no usable crank: the only cranks in the window are rail-fault or frozen. |
| D41 | What is the current-gain term? | An assumption of 3 % of throughput (2 % once verified), plus the cap `unverified-shunt`, until a reference check. | A counter band needs a number. The assumption is labelled 'assumption', listed as unvalidated, and capped at Estimated. |
| D43 | Should the panel's 12-hour truth be raw or at 25 °C? | Both, side by side. Raw methods are scored against raw, 25 °C against 25 °C. | It keeps unlike quantities apart and needs no assumed temperature for the raw comparison. |
| D44 | What must an algorithm change show to be accepted? | No metric worse than its paired CI. An improvement must have a paired CI excluding 0, in both LOO and time-ordered validation. Band coverage ≥ 90 %. Faults withheld 100 %. | It is the strictest rule n = 10-13 rests can support without failing on noise. |
| D45 | What standard applies to any future "works in winter / on other batteries" claim? | Ledger rows (a)-(k) in B5.1. | They reuse the acceptance bars that admitted today's constants, and never let a box widen on simulation alone. |
| D46 | Should the CDR window guard change? | No: keep it exactly. No restart after the shutdown steps, and no cap widening. | It is right on this car (the refused values read 130-397 mV high), and both proposals are loosenings. |
| D48 | What does the phone counter use as capacity with no rating? | Withheld with no rating. CCA/10 only with the cap `capacity-from-cca`. Never 60 Ah. | An assumed capacity is an unguarded number. |
| D49 | What happens to the crank-detail text? | Keep "± 5 %" until a shunt reference check. Delete the `ccaFactor` line. | Narrowing to the 2.4 % repeatability would claim accuracy the unverified shunt does not support. The `ccaFactor` line contradicts the CDR curve beside it. |
| D50 | How is the lagged board-temperature estimate used? | Side by side only. Never the headline input, until a case probe shows an RMS under 3 °C over 20 or more pairs. | It is unvalidated against the quantity it estimates. |

---

## 13. Cross-reference: domain-design ID to package

| Domain ID | Where it went |
|---|---|
| OCV-1 | B1.5 (settling bound), B3.1 (caps and logic), B3.2 (seed confidence), B4.1 / B4.2 (surfaces) |
| OCV-2 | B3.1, B4.1 / B4.2 (callers), B4.5 (export) |
| OCV-3 | B3.1, B4.5 |
| OCV-4 | B1.6 |
| OCV-5 | B1.5 (band function), B4.1 / B4.2 |
| OCV-6 | B2.6 (merged with TEM-2 firmware and SOC-3), B1.4, B4.1 / B4.2 |
| OCV-7 | B3.3 (merged into SOH-5 with the single settling bound) |
| OCV-8 | B1.6 (items 7-11), B1.7 (items 1-6), B2.6 (firmware items 12-13), B5.3 (OPEN_WORK item 14) |
| OCV-9 | B2.4 |
| OCV-10 | B1.3 (schema), B3.1 (ingest), B3.2 (live-row threshold) |
| OCV-11, OCV-12 | B5.2 |
| OCV-13 | P3, P4, P8, P11 |
| SOC-1 | B1.1, B1.2, B1.3, B2.1, B4.5 |
| SOC-2 | B4.7 (firmware), B3.2 (app log guard) |
| SOC-3 | B2.6, B1.4, B3.2 (replay), B4.1 |
| SOC-4 | B2.6 (items 1-4), B3.6 (item 5) |
| SOC-5 | B3.6, B4.7 (subtraction), B3.4 (caption), B4.3; its 5 °C parasitic cap superseded by B3.4 |
| SOC-6 | B1.5 (terms), B3.2, B4.1, B4.4 (its W ≤ 25 alert gate rejected) |
| SOC-7 | B3.2, B1.6 (null temperature) |
| SOC-8 | B3.2, B4.3, B4.5, B1.4 (contract docs) |
| SOC-9 | B2.1 (evaluation only) |
| SOC-10 | Deferred (D28) |
| SOC-P1 / P2 / P3 / P4 / P5 | P3 / P4 / P6 / P5 and P7 / P11 and P12 |
| SOH-0 | B1.1, B2.2 |
| SOH-1 | B4.7, B3.3 |
| SOH-2 | B4.7 |
| SOH-3 | Phase A B4.1 / B4.3; Phase B deferred (D29) |
| SOH-4 | B4.7, B1.4, B3.3 (merged with TEM-8; `fw_at_sync` rejected) |
| SOH-5 | B3.3 (item (e) in B1.6) |
| SOH-6 | B3.3, B1.5, B4.1 |
| SOH-7 | B3.3 |
| SOH-8 | B3.3, B1.5 (`medianInterval`), B4.1 (theme) |
| SOH-9 | B3.3, B4.3, B1.3 |
| SOH-10 | B4.4 (its severity downgrade rejected) |
| SOH-11 | B3.3, B4.1 |
| SOH-12 | B3.3 |
| SOH-13 | B3.3 (provenance), B4.4 (wording); its temperature table rejected (D18) |
| SOH-14 | B3.3, B4.2, B4.5 |
| SOH-15 | P5, P4, P9, P10, P11 |
| TEM-1 | B1.3, B1.6, B3.3, B4.3, B4.5 |
| TEM-2 | B1.6, B2.6, B1.3, B4.4 |
| TEM-3 | B1.8 |
| TEM-4 | B1.5, B3.4 |
| TEM-5 | B3.4, B4.1 / B4.2, B4.4 |
| TEM-6 | B1.6 (13.3 V), B3.3 (`sohBand`, lag wording), B3.4 (captions), B4.1 (theme), B4.4 (alert text) |
| TEM-7 | B3.6, B4.3 |
| TEM-8 | B4.7, B1.4, B1.3, B3.3 |
| TEM-9 | B3.5, B3.3, B4.2, B4.3, B4.5 |
| TEM-10 | P2-P8 |
| TEM-11 | B4.6 |
| TEM-12 | Deferred (D35) |
| PRE-1, PRE-2 | B1.5 |
| PRE-3 | B3.2, B4.1, B4.4 |
| PRE-4 | B3.3, B4.1, B4.2 |
| PRE-5 | B3.1 |
| PRE-6 | B1.1 |
| PRE-7 | B1.2 |
| PRE-8 | B2.1 |
| PRE-9 | B2.2, B4.8 |
| PRE-10 | B2.3 |
| PRE-11 | B4.8 |
| PRE-12 | B0.1 |
| PRE-13 | B1.2, B2.5, B5.3 |
| PRE-14 | B2.4 |
| PRE-15 | B4.5 |
| PRE-16 | B5.1 |

---

## 14. Critic amendments (binding)

An Opus extra-high critic reviewed sections 1-13 on 2026-10-20. Every fix below is **binding**: where it conflicts with a package spec above, the fix wins. Each package header above carries a pointer to the amendments that apply to it. Severity: block = the package must not merge without it; fix = required; note = required unless the builder records why not.

### 14.0 Decisions taken on Chris's behalf for the critic's "decision needed" items

- **D51 (alerts never get rarer).** Every alert keeps today's raise rule as an OR beside the new qualified rule, so a raise can only become more frequent and no severity is lowered. Applies to soc_low/soc_critical (C1), soh_replace/soh_watch (C2) and the parasitic alerts (C14). Pinned in the ratchet as gate semantics.
- **D52 (parasitic severity, C14).** critical: today's point rule (zeroed, point > 0.150 A) OR (net, draw >= 0.150 A and draw - U >= 0.085 A); warn: today's point rule (zeroed, point > 0.085 A) OR draw - U >= 0.050 A. Sign bug fixed either way: no Math.abs, a negative draw is "inconclusive".
- **D53 (provisional health at low charge, C18).** A below-gate provisional figure carries cap Rough and a one-sided low term for the state-of-charge effect; no rank interval is shown for it, and the narrow Falcon interval is never pinned as an acceptance value. Caption: "measured at about N % charge - not a health measurement; charge and re-test".
- **D54 (load exclusion against D44 rule 2, B3.1; recorded by the integrator at merge 861cc01, 2026-10-21).** B3.1's rule leaves loads, and the 30 minutes after each, out of every OCV fit and window. That rule takes precedence over D44 rule 2 for the 12 fit cells it worsens: power, stretched and exp at 6, 8, 10 and 11 h, measured on the app's points against B2.1's points, n = 10. Example: power at 6 h goes from 74.4 to 81.6 mV RMS, a paired difference of +7.2 mV with CI half-width 5.1. Cells from 65 min to 4 h improve slightly. The CDR rows answer fewer rests (1 -> 0 raw, 2 -> 0 at 25 °C), and a refusal is not a D44 worsening. The reasons for the ruling:
  - The old figures were better only because the recovery dips after the +5, +7 and +9.5 h wakes pulled a high-reading fit toward the truth. That was right for the wrong reason.
  - FIT_METHOD_ERROR_MV keeps the larger of the two derivations in every cell, so no band gets narrower.
  - Fit rows are capped as single observations (Rough at best).
  - The regression is disclosed in the backtest table and in the final report.

  This is a ruling on Chris's behalf, and he can reverse it. If he does, the fits keep the load rows and the method-error table is re-derived; it is not reversed by loosening the window rule.
- **D20 stays provisional.** GROUND_TEST [2026-10-18T02:50Z, 2026-10-20T05:00Z) until Chris or Luke give the restore time (Chris: "probably sometime that night or the next day, relatively quickly"). Excluding too much is the safe direction.
- **Repo privacy (C34)** is confirmed: both repositories are PRIVATE. Dropped from "Needs Chris".

### 14.1 The amendments

#### C1 [block] B4.4/B3.2/D39 (SoC alert gate)

Applies to: B3.2, B4.4.

**Problem.** The plan switches off low-charge alerts, and the test meant to catch that cannot fail. The new gate is TIER_CONFIDENCE[chargeFigure.q.tier] >= 0.5, which means Estimated or better. Section 10 and B3.2 say every OCV-anchored charge figure is Rough or withheld: the unresolved 161 mV beyond-12h term alone is about 20 points, over the 15-point Estimated bar. That holds on every battery until P6+P11, not only 733a. B3.2 also sets seed confidence to TIER_CONFIDENCE(Rough) = 0.30, so the legacy socState rule (alerts.ts:380) never fires either. The fallback in D39 ('also raise on the legacy rule if the replay loses a truth-confirmed low') is checked only on 733a. There, the 12-h truths are 87.5-100 % (analysis2/coulomb/align.json) and the lowest board SoC is 78.3 %, against thresholds of 50 % and 35 %, so the check can never trip. The Falcon really was at about 25 % charge (vRest 12.07 V; 3 of 3 cranks below the gate). Under this plan it would get no soc_critical.

**Fix.** Treat the protective direction separately. Raise soc_low or soc_critical when bandVerdict(q.value, U_hi, threshold) === 'below', meaning the whole band is under the line, at any tier that is not withheld. Rough counts. The body quotes the range and the tier. Keep the point rule at Estimated or better as an OR, so an alert can only become more frequent. Rewrite D39 to say so. Replay acceptance must include: (1) the Falcon fixture, which is allowed for refusal and cross-board use; expect soc_low or soc_critical while it sits at 12.0-12.1 V; (2) B2.3 synthetic low-SoC histories at 20-45 % true SoC, where the raise rate must be at least the batch-1-head rule's. Add a ratchet entry that pins the gate's input semantics, not just the 0.5 number.

#### C2 [block] B4.4/B3.3 (SoH alert clears on 'unknown')

Applies to: B3.3, B4.4.

**Problem.** An 'unknown' health figure silently clears an open soh_replace. shouldClear('soh_replace'|'soh_watch') returns ctx.soh.soh > 0.85 (alerts.ts:613-615), and computeSoh returns soh: 1 with band 'unknown' when data is insufficient (estimation.ts:1168, :1208). B4.4 keeps shouldClear unchanged. B3.3 makes 'unknown' far more frequent: rested starts only, a 45-day window, and no rating means unknown. On 733a the sensor has been frozen since 10-18, so every crank since is refused. Once the last good rested start leaves the 45-day window, the critical soh_replace resolves itself. The B4.4 replay ends on 10-20 and cannot see this. D12's claim that 'alerts keep today's raise rule as a subset' holds only for the same crank set. B3.3 changes that set, so a car with fewer than 3 eight-hour rests in 45 days loses an alert it gets today.

**Fix.** shouldClear for soh_* requires soh.band !== 'unknown', a non-withheld q, and precisionLo > SOH_WATCH_BELOW + 0.05. An unknown or withheld figure never clears. Add a lifecycle test: open soh_replace, then advance the clock 60 days with no admitted crank (or with frozen cranks only); it must stay open. Close the subset gap: when the rested headline is unknown but the 'All measurement-grade starts' row has n >= 3 and its precision band is replace or threshold, raise soh_replace with the caption 'from restarts after a drive'. The B4.4 replay must compare its raise set against batch-1 head on the 733a fixture and on a synthetic vehicle that never rests 8 h, and lose nothing.

#### C3 [block] B3.3 (SOH-5 gate temperature swap)

Applies to: B3.3.

**Problem.** The new 70 % gate can admit cranks that today's gate refuses. Today: socFromOcv(max(anchorV, vRest), chem, c.tempC), so the anchor's volts are converted at the CRANK's temperature (estimation.ts:921-923). The new socAnchor uses the anchor's own temperature. When the anchor is colder than the crank, for example a 20 °C overnight anchor before a 40 °C restart, the anchor's implied V25 rises by 0.0013 × ΔT (26 mV, about 3 points). The plan's own perturbation case (anchor 10 °C, crank 40 °C, '39 mV difference') moves in exactly that loosening direction. The acceptance 'property: gateV_new <= gateV_old' is stated in volts and cannot see a change in the conversion temperature.

**Fix.** socAnchor = min(socFromOcvChecked(Va − settlingBoundV(h), chem, Ta, TaValid), socFromOcvChecked(Va − settlingBoundV(h), chem, c.tempC, valid)), so neither temperature can raise the gate. Replace the volts property with set inclusion on all 105 real crank records: admitted_new ⊆ admitted_batch1. Also add a property test over random (Va, Ta, vRest, Tc) asserting socGate_new <= socGate_old. Pin every record's admission verdict in the B0.1 verdict vectors.

#### C4 [block] B3.3/B3.4 (batch-3 export removals break batch-4 files)

Applies to: B3.3, B3.4.

**Problem.** Batch 3 cannot merge with a green tsc, because it removes or changes exports that files owned by batch-4 packages still import. B3.3 removes SohResult.monthsRemaining and projectMonthsRemaining, and implicitly MONTHS_REMAINING_*. Consumers: vehicle/[id].tsx:14,314-332,850-856; (tabs)/index.tsx:216-220; history.ts:41,256; alerts.ts:356. B3.3 also changes restedVoltsBefore to return a RestedAnchor and changes measurementRefusal's third parameter. Callers: vehicle/[id].tsx:268,301; history.ts:74; lib/crankAnchors.ts:44; __tests__/sohAdmission.test.ts:136-216, which is not in B3.3's file list. B3.4 replaces assessParasitic and liveDrainConcern (vehicle/[id].tsx:17,1208,1352) and removes tripStory.parkedDrawA (trip/[id].tsx:335-343). The B0.1 ratchet entries MONTHS_REMAINING_MIN_CRANKS and MONTHS_REMAINING_MIN_SPAN_DAYS would also fail as 'removed'.

**Fix.** Batch 3 deprecates in place and adds new names alongside: restedAnchorBefore(), parkedDraw(), and wearTrend constants. The old exports stay as thin wrappers: restedVoltsBefore returns .volts; monthsRemaining is always null; assessParasitic delegates to parkedDraw. The batch-4 owners (B4.1, B4.2, B4.4) remove them, with a source scan in B4.1 asserting the deprecated names are gone. Alternatively, B3.3 and B3.4 take the listed call sites explicitly; none of those files is owned by another batch-3 package. Add sohAdmission.test.ts to B3.3's file list. Add a ratchet 'supersededBy' entry (see B0.1) mapping MONTHS_REMAINING_* to WEAR_MIN_DAYS = 20 and span = 90.

#### C5 [block] B3.2 (phone tier across disconnected gaps)

Applies to: B3.2.

**Problem.** The phone tier can publish a charge figure whose band claims to cover a gap it does not. freshenLoadedSocState 'adds the gap to the band's drift', but the phone integrator never counts disconnected time (db/index.ts:1174). A drive or charge during a gap of up to 12 h changes SoC by real Ah, not offset drift: 30 min at 20-40 A is 10-20 points on 50 Ah. The phone tier is the headline on every board until 0.34.0 is flashed, and permanently on old firmware.

**Fix.** freshenLoadedSocState returns null (phone re-anchor required) when the log synced on reconnect shows any row at 13.2 V or above, any |I| >= 0.5 A, or any crank record inside the gap. Otherwise the gap term is the offset band plus a one-sided worst-case parked draw (PARASITIC_ELEVATED_A × gap), never offset drift alone. Add tests: a 30-min drive inside a 2-h gap refuses the phone tier; a quiet 2-h gap widens the band by at least 0.150 A × 2 h / C.

#### C6 [fix] B4.4/B4.6 (store.ts ownership in batch 4)

Applies to: B4.4, B4.6.

**Problem.** B4.4 lists only alerts.ts, but evaluateAlerts is called from store.ts:1940, where the AlertContext is built. Four of B4.4's changes require editing that block: the SoC source becomes chargeFigure.q; the parasitic verdict uses the RawState accumulator, refreshed at connect and on the 120 s autosync; temp_sensor_fault needs the open annotations; and SoH needs the precision band. store.ts belongs to B4.6 in batch 4 ('one settime insert'), and no merge order is given between them.

**Fix.** Add store.ts (the alert-context block only) to B4.4's files. Set the batch-4 merge order: B4.4 before B4.6, with B4.6's settime insert rebased after it. Alternatively, move B4.6's store edit to batch 5. Update table 5.2.

#### C7 [fix] B1.6 (capacity factor 1.0 on an invalid temperature)

Applies to: B1.6.

**Problem.** When the temperature is invalid, stepSoc integrates with capacityFactor 1.0. That is a 25 °C capacity assumption, which D6 forbids. counterTerms' cold-capacity term, 0.5 × (1 − capacityFactor(Tmin)) × |ΔSoC|, has no defined Tmin when the temperature is invalid, so the band silently drops that term.

**Fix.** Keep the 1.0 point value, as Soc.h already does. For any interval with an invalid temperature, compute the cold-capacity term at capacityFactor(−20 °C), the domain floor, and add the cap temperature-invalid (Rough). Extend tempUnavailable.test: −1.0 A for 3600 s with null T keeps the point at −2.0 points, while the band's lower edge reflects the −20 °C capacity term.

#### C8 [fix] B2.6 (anchor kind after a reboot)

Applies to: B2.6.

**Problem.** Table 4.1 says kind bit 0 means '65-minute OR restored from NVS', and B3.2 treats a restored anchor as effectively withheld. But B2.6 persists anc_k and anc_ep, so a restored TrueRested anchor would keep kind 1 with an age counted from the epoch. socstore::applyTo restores an anchored SoC up to 12 h old (kMaxRestoreAgeS) while losing up to 10 min of integration (kSaveIntervalMs = 600000). During a drive that is 5-10 Ah, which the app would present as a 12-hour anchor. Separately, if anchorKind_ survives un-anchoring, byte 1 could be non-zero with bit 0 clear, and older apps (codec.ts:703, byte !== 0) would read it as 'anchored'.

**Fix.** On applyTo, report kind 0 ('restored') whatever anc_k says. Use anc_k and anc_ep only for the console and the age code. Add vectors: restore with anc_k = 1 gives byte 1 bit 1 = 0; unanchored with anchorKind_ = Rested12h gives byte 1 == 0x00 exactly. B1.4 decodes 0.34+ as b1 & 1 and older firmware as byte !== 0, documented in rawStateMeaning.

#### C9 [fix] B5.2 (restored OCV reading must not anchor)

Applies to: B5.2.

**Problem.** The main.cpp anchor block fires 'on a method change'. B5.2 restores lastOcv* and the method into RawState at boot. If g_last_ocv_method starts at None, the restored method looks like a change, and setSoc could re-anchor the counter from a reading that may be hours old, taken before the reboot.

**Fix.** The snapshot restore sets g_last_ocv_method to the restored method and g_ocv_unanchored = true, and never calls ocvAnchorDecision or setSoc. Add an ocvsnapshot_vectors case: boot with a valid snapshot and an unanchored tracker; no setSoc, and byte 2 bit 5 is set. Add a mainwiring grep that the restore path does not call setSoc.

#### C10 [fix] B1.5/D23 (offset drift called universal)

Applies to: B1.5.

**Problem.** The unzeroed band is (37.5 µV + 1.2 µV/°C × |T − 25|)/R, and D23 calls it 'universal (it scales with the shunt)'. Only the 37.5 µV is datasheet: 20 µV MAX40056 at 25 °C plus 175 µV ADS131M02 divided by 10. The 1.2 µV/°C is the upper CI of one board's field slope. The MAX40056 guarantees only 300 µV maximum over −40..125 °C, with TCVOS 0.5 µV/°C typical (hardware-repo docs/SWEEP-FINDINGS.md:368-370). The observed 9.4-11.0 mA/°C is twice the datasheet typical, and B3.6 admits its mechanism is unknown. A third board can exceed it, and the shunt-scaling argument does not hold for, for example, thermal EMF.

**Fix.** In provenance, mark offset-drift-field as 'data-fit, n = 2 boards, board 16-60 °C', not datasheet. Any device without its own parked-offset regression gets outside-validated-domain on amps, Ah and the counter. Use the larger of the two boards' CI upper bounds × 1.25 (about 1.5 µV/°C), or the datasheet over-temperature envelope, for boards outside the fit. Extend the B1.5 merge gate to confirm the MAX40056 over-temperature row as well as SBASAE7's 175 µV. Remove 'universal' from D23's rationale.

#### C11 [fix] B1.5/B3.3/B4.8 (validated box and the cold cap)

Applies to: B1.5, B3.3, B4.8.

**Problem.** The single box 'flooded / 600-700 CCA / 45-63 Ah / board 16-60 °C / 2015 Camry' is wider than the data: both batteries are 640 CCA / 50 Ah, and no reason is given for 600-700 or 63 Ah. Its 16 °C floor contradicts SoH, validated only at 21.25 °C and above; the offset, validated at 19.8 °C and above; and section 9 ('capped at Rough below 16-21 °C'). B3.3 only widens the band below 21 °C through cdrCurveUncertainty, whose 0.5 factor is an assumption, and applies no cap. B4.8(3) asserts 'below 21 °C lagged temperature: health capped at Rough', which contradicts B3.5 (the lagged temperature is never a qualifier input) and fails against B3.3 as specified.

**Fix.** Use per-quantity validated boxes in PROVENANCE: SoH crank board temperature 21-67 °C, so any headline crank below 21 °C adds outside-validated-domain (Rough); offset 19.8-60 °C; OCV 16-60 °C; CCA and Ah exactly as observed, or with a cited tolerance. Mark cold-curve as 'assumption'. Rewrite B4.8(3) on crank board temperature, not the lagged estimate. Make B4.1's caption range (21-67 °C) match the box.

#### C12 [fix] B2.1 (settling derivation is in-sample)

Applies to: B2.1.

**Problem.** '1.25 × max(EMA(h) − V12) <= knot' is checked on the same 13 rests the knots were derived from, so it is an identity. 'LOO coverage of the knot >= 12/13' as written uses the fixed knot, which already contains the left-out rest, so it is not leave-one-out.

**Fix.** Define LOO as: refit knot_h = max(1.25 × max over the other 12, rate bound) and test the left-out rest, as B3.1 already specifies. Do the same for time-ordered, refitting on earlier rests only. Label the <= knot check an in-sample regression pin. Report Wilson lower bounds.

#### C13 [fix] B3.2/B4.8 (synthetic coverage is circular)

Applies to: B3.2, B4.8.

**Problem.** B3.2's Monte Carlo draws 'true offset within the band'. B4.8 draws K from [0, 4.3], derate from [0.35, 0.50] and the curve variant at ×0.5/×1.5, the same boxes the bands are built from. Coverage of 93-97 % then holds by construction, and only the mutation list gives the suite any power. B3.2's 733a counter coverage (>= 11 of 12) is close to vacuous for the same reason: the band is about ±20 points a day.

**Fix.** Draw offsets from the two real fits, not 'within the band'. Add a 15-20 % out-of-box stratum (K 4.3-6 mV/°C, derate 0.30 and 0.55, offset slope 1.5×, relaxation τ × 2) and report its coverage separately. It must be capped, withheld, or visibly lower, never silently in-band. Add a power mutation (every band × 0.5) that must fail the coverage bar. Report median half-width next to every coverage figure, and never cite in-box coverage as evidence.

#### C14 [fix] B4.4/B3.4 (parasitic alert severity lowered)

Applies to: B3.4, B4.4.

**Problem.** Today: zeroed only; warn when the point is above 0.085 A, critical above 0.150 A, with no 'net' requirement (alerts.ts:527-546). New: critical needs net and draw − U >= 0.150, which is draw >= 0.200 A at the 50 mA zeroed floor. Warn needs draw − U >= 0.050. Draws of 150-200 mA drop from critical, and a rectified accumulator can never be critical. That contradicts B4.4's own refusal, 'No alert severity is lowered'.

**Fix.** Decision needed. Recommended: critical when net, draw >= 0.150 and draw − U >= 0.085, which keeps today's critical point and requires the band floor to clear today's warn line; warn when draw − U >= 0.050. Fix the sign bug either way: no Math.abs, and negative draws are 'inconclusive'. Add a synthetic zeroed replay listing every alert whose severity changes against batch-1 head.

#### C15 [fix] B3.6/B4.7/P7 (self-current topology)

Applies to: B3.6, B4.7.

**Problem.** Both packages state as fact that 'the board's own supply current bypasses the shunt', and size a one-sided 30 mA × h term on that basis (the count reads high). The hardware repo says the shunt topology is not recorded anywhere (docs/SWEEP-FINDINGS.md:505). If the board's ground return passes through the shunt, its draw is already measured: the term's direction is wrong, and the B4.7 subtraction after `cal self` double counts.

**Fix.** Add a path test to P7. Compare the board-reported parked current between advertising-only and streaming. If Δboard ≈ Δmeter, the self-current is in the shunt path: set the term to 0 and never subtract. Gate the B4.7 subtraction and SELF_CURRENT_SET on a recorded 'bypass confirmed'. Mark self-current 'assumption' in provenance until then.

#### C16 [fix] B3.3/B4.7 (rested-start test on smart-alternator cars)

Applies to: B3.3, B4.7.

**Problem.** restedStart treats a car as having run only if a row reached 13.2 V or above in [t − 8 h, t − 120 s]. The firmware's REST_8H relies on ENGINE_RUNNING, which comes from CarState's chargingVolts 13.2 and runningVolts 13.0. A smart-alternator car that runs at 12.8-13.0 V, which B2.3 itself models, never crosses that line. Its warm restarts are classified 'rested' and enter the headline set: a guard loosening on a vehicle class the data does not contain.

**Fix.** App: classify as a restart if any crank record, any ENGINE_RUNNING telemetry flag, or any |I| >= 5 A row falls in [t − 8 h, t − 120 s]. Firmware: compute REST_8H from max(last crank-end epoch, last ENGINE_RUNNING epoch). Add a B4.8 smart-alt scenario asserting 0 restarts classified as rested.

#### C17 [fix] B3.3 (rev 4 pooled before its check)

Applies to: B3.3.

**Problem.** APP_R_SEGMENT = {1: A, 2: B, 3: B, 4: B} pools rev-4 cranks with segment B before the post-flash check has passed. The check needs 10 rested starts, which cannot happen while 733a's sensor is frozen. Until then, unverified data feeds the headline and the wear trend.

**Fix.** Default rev 4 to its own segment C. Join it to B only by a later code change that cites a passing check: the median R25 of the first 10 rested starts inside the rev-3 rank interval. Pin the default in the ratchet.

#### C18 [fix] B3.3 (SOH-12 provisional health at low charge)

Applies to: B3.3.

**Problem.** The plan pins the Falcon's provisional health at 37.8 % [37.1-39.8] from cranks taken at about 25 % charge. The interval leaves out the largest error: R inflated by low SoC. The app's own refusal text says 'a part-discharged battery genuinely reads higher, and that is not wear', and B2.3 assumes about 1.17× at 25 %. A narrow range on a number that is biased low is false precision.

**Fix.** Decision needed (build 45 chose 'always a figure'). Recommended: below-gate provisional figures carry a Qualified with cap Rough and a one-sided low term for the SoC effect, or show no rank interval at all. Caption: 'measured at ~25 % charge - not a health measurement; charge and re-test'. Never pin the narrow interval as an acceptance value.

#### C19 [fix] B3.1 (formula value shown for refusal 6)

Applies to: B3.1.

**Problem.** shownNotUsed is set for refusals 6-8. Refusal 6 (slope-not-falling, S60 outside [-30, -5] mV/h) is exactly the out-of-domain extrapolation the study critic warned against displaying (STUDY_RESULT critique, gap 11).

**Fix.** Set shownNotUsed only for refusals 7 (temp-invalid) and 8 (neighbour refusals). Add a test that a +30 mV ramp gives a null value and no displayed formula.

#### C20 [fix] B1.2/B3.1 (two definitions of the 12-hour truth)

Applies to: B1.2, B3.1.

**Problem.** v12Truth in the harness refuses only a load within ±5 min of stop + 12 h. The app's measured12h refuses any load in [T − 35, T + 5] min. Methods would be scored against a truth taken while the voltage is still recovering from a load, which the app's own truth refuses.

**Fix.** Use one shared constant set: OCV_TRUTH_QUIET_BEFORE_MIN = 30 and the 5-min half-window, exported from ocvFit and imported by test-support/truth.ts. Add a test that the two truths are equal on all 13 rests and both null on the synthetic load at 11 h 40 min.

#### C21 [fix] B2.5 (baseline cannot run on main)

Applies to: B2.5.

**Problem.** The B2.1 and B2.2 backtests import batch-1 modules that do not exist at 5fb267f: bands.counterTerms, dataQuality.excludedAt, and frozenTemp.ocvTempValid. On main they fail to import, and record-baseline refuses any failing pin. The 'before' column cannot be recorded without editing tests.

**Fix.** Add a baseline mode. Each test asks adapters for its entry points and records 'n/a (absent at 5fb267f)' instead of failing. record-baseline treats n/a as allowed for the main column only. List which metrics have a main value.

#### C22 [fix] B0.1 (ratchet gaps)

Applies to: B0.1.

**Problem.** (a) There is no supersession mechanism. B3.3's 'temp-frozen' becoming 'dq-temperature' trips the reason-list snapshot, and removing MONTHS_REMAINING_* trips 'removed'. Both invite editing the lock. (b) The 40 verdict vectors miss gate-input changes such as the B3.3 anchor-temperature swap, and the ratchet cannot see a semantic change behind an unchanged number, such as the SoC alert gate.

**Fix.** Lock entries get {supersededBy, stricterProof}, allowed only in a separate commit citing an OPEN_WORK decision, and the successor must be at least as strict. Extend the verdict vectors to every real crank record's admission verdict (105) and all 96 stretch verdicts; any refuse-to-accept flip fails. Add entries pinning gate semantics, for example 'SoC alert gate input = displayed q', 'shouldClear requires band known'.

#### C23 [fix] B5.1 (ledger rows (c) and (g) resolve globally from one board)

Applies to: B5.1.

**Problem.** Row (c) replaces 'the unzeroed term' after 2 weeks on one board. Row (g) marks relax-beyond-12h resolved from 2 parks on one car. Applied globally, that narrows bands and lifts the unresolved-term cap for every battery and chemistry on one battery's data, which D25 forbids.

**Fix.** Make the resolution per device. (c) sets that board's zeroed floor and itc residual only. (g) resolves relax-beyond-12h only for that battery, within its observed temperature range; all other batteries stay 'unresolved'. The ledger test asserts there are no global constant changes from a single-device fixture.

#### C24 [fix] Firmware batch (flash budget)

Applies to: B1.8, B2.6, B3.6, B4.7, B5.2.

**Problem.** 0.33.0 measures 1,383,157 B, 87.9 % of the 1.5 MiB app slot (firmware CLAUDE.md flash table). B1.8, B2.6, B3.6, B4.7 and B5.2 all add code, and none has a size acceptance.

**Fix.** Each firmware package reports the `pio run` image size and its delta in the PR. The batch must stay at or below a stated ceiling (for example 90 %). Append each build's row to the firmware CLAUDE.md flash table.

#### C25 [fix] Section 11/D37 (release order)

Applies to: B5.3.

**Problem.** A phone picks up an app OTA only on its next launch, while merging firmware main publishes to stable through CI. Merging firmware right after `eas update` can let a phone still on build 58 receive or talk to a 0.33+/0.34 board. On build 58 the telemetry handler returns early on a null temperature, which stops crank sync.

**Fix.** Before merging firmware, confirm with bb-read (app_events or devices) that both phones report the new JS_BUILD. Say plainly in section 11 that merging firmware main is itself an OTA publish, held under 'no OTA until the batch is done'.

#### C26 [note] B1.8 (Conf readback)

Applies to: B1.8.

**Problem.** 'Conf ≠ 0x28 sets stuck' would false-trip after a deliberate setConversionTime or startContinuous call (TempSense.cpp:226-243); nothing calls them today, but the API exists. Also, 'the real 10-18 sequence, interpolated to 1 Hz with the 41.25 °C read inserted' is synthetic: the true 1 Hz sequence is unknown, and median-of-3 removes a single inserted spike by construction.

**Fix.** Compare Conf against the last value written (expectedConf_), masked to SD|CR|F|POL|TM; SD = 1 alone trips. Label the interpolated sequence 'synthetic, from logged rows'. Add a multi-sample garbage-burst vector (3 consecutive bad reads) to show what the median does then.

#### C27 [note] B3.3 (the moved '41 %' test)

Applies to: B3.3.

**Problem.** Moving the test's cold set from −20 °C to +5 °C shrinks the normalisation effect it exists to catch. Skipping the normalisation could then still pass within tolerance, which weakens a test.

**Fix.** Add a mutation assertion: with temperature normalisation disabled, the +5 °C test must fail. Or keep the error magnitude with a 21 °C / 60 °C pair. The separate −20 °C too-cold test stays.

#### C28 [note] B2.6 (learned gains overwritten)

Applies to: B2.6.

**Problem.** The v2 migration overwrites the learned NVS gains (733a chg[3] = 0.848) and records them only in a serial LOG line nobody captures. That conflicts with the spirit of 'never delete data'.

**Fix.** Copy the v1 gains blob to a backup key (gains_v1) before resetting the active gains, and print it in console `soc`. Add a socstore vector that the backup round-trips.

#### C29 [note] B3.3 (SOH-11 removes a method row)

Applies to: B3.3.

**Problem.** Removing the eolMethods 'soh-regression' row drops a competing method instead of showing it labelled.

**Fix.** Keep the row with no number: 'superseded: per-crank OLS across capture breaks - refused (not robust)', beside the wear-trend row.

#### C30 [note] B4.5 (derived export columns blanked)

Applies to: B4.5.

**Problem.** Derived crank columns are blanked for every refusal. The export is the project's sanctioned analysis path (CLAUDE.md), and earlier analyses used R25 on refused cranks.

**Fix.** Keep the derived values in clearly named columns (r25_cdr_unadmitted, cca_from_r_cdr_unadmitted) next to refusal_reason. Keep the admitted columns blank.

#### C31 [note] B1.5/D2 (Estimated bar provenance)

Applies to: B1.5.

**Problem.** The 15-point Estimated bar is justified as 'just above 733a's rated-basis health half-width (−11.1/+12.6)'. That places the bar so 733a lands in Estimated.

**Fix.** Justify 15 independently of 733a, or record it as a design choice with its own ratchet entry. Report in B5.3 what 733a's tier would be at a 10-point bar.

#### C32 [note] B4.7 (guard-constant provenance)

Applies to: B4.7.

**Problem.** 'kNoiseA 5 A is more than 8 times the worst unzeroed offset at −20 °C' is wrong. The band at −20 °C is (37.5 + 54) µV / 100 µΩ = 0.915 A, about 5.5×; at a 50 µΩ shunt it is 1.83 A, about 2.7×. '13.1 V is above a surface-charged rest' has no data citation.

**Fix.** Correct the arithmetic, or scale the noise floor with full scale. Cite 733a's and the Falcon's maximum post-drive quiet voltage for kOcvCeilV, and add a vector at that observed maximum.

#### C33 [note] B1.4 (vector byte order and simulator encoder)

Applies to: B1.4.

**Problem.** 'Bytes 36-37 = 0x0302' does not say the byte order. codec.ts:764 encodes RawState byte 1 as anchored ? 1 : 0 for the simulator, so the simulator cannot exercise the new fields.

**Fix.** State byte 36 = 0x02 and byte 37 = 0x03 (little-endian, put_i16). Extend the app encoder to emit the anchor byte and the new flag bits, so simTransport can drive B3.2 and B4.1.

#### C34 [note] B1.1/Section 11 (repo privacy)

Applies to: B1.1.

**Problem.** The plan asks Chris to confirm the repos are private before the fixtures land.

**Fix.** Already confirmed: `gh repo view` reports PRIVATE for both chrismalson1108/BatteryBuddy and LukeVoelker/Senior-Design-2336-BatteryBuddy. Drop it from 'Needs Chris' and keep the never-packed list (no locations or owner).

#### C35 [note] B2.2/B3.3/D13/B3.5 (rules chosen on the data that scores them)

Applies to: B2.2, B3.3, B3.5.

**Problem.** D13's headline rule (rested only, newest 10, 45 days) was picked by its flip count on the same replay used to accept it, and the bars disagree (B2.2: at most 1 flip per 30 days; B3.3: at most 3). B3.5's τ is chosen by the same leave-one-day-out RMSE that validates it.

**Fix.** Label these in-sample. Add a split: choose on the cranks before 10-08 and score after. For τ, use nested leave-one-day-out with the grid search inside each fold. Harmonise the flip bar.

#### C36 [note] B3.1 (projection isolation scan)

Applies to: B3.1.

**Problem.** The projection isolation scan omits modules that could feed a headline: fleetCharge.ts, fleetHealth.ts, methodsSoc.ts and parasitic.ts.

**Fix.** Add them to the source scan that asserts no import of ocvProjection.

