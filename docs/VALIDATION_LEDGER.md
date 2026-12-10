# Validation ledger

Plan B5.1 (PRE-16), decision D45, amendment C23 (`docs/PLAN_ACCURACY_2026-10-20.md`). Started 2026-10-21 on the
accuracy batch (app branch `acc/B5.1`, firmware `feat/accuracy-0.34`).

Every number the app publishes is only as good as the data behind it, and today that data is two flooded
640 CCA / 50 Ah batteries, a board that has never been below about 15 °C, and a current channel that has never
been zeroed on 733a. This file says, for each claim, what that evidence is, the box it holds in, what new data
would confirm it, and the bar that data must clear before the box widens. It is the standard any future "works in
winter" or "works on other batteries" claim is held to (D45): the same acceptance bars that admitted today's
constants.

Rules, enforced by `__tests__/validationLedger.test.ts`:

- **No box widens on synthetic data alone.** A widening must cite a real fixture listed in
  `__tests__/fixtures/backtest/MANIFEST.json` (sources `bb-read` or the in-app export; synthetic data is generated
  at run time and is never a fixture). The B4.8 perturbation suite shows scaling and honest refusal; it cannot show
  the physics is right outside the data.
- **Every fixture a widening cites must meet the minimum content** (below), and the widened range must lie inside
  what those fixtures actually cover: a temperature box only to the board temperatures recorded, a rating box only
  to the ratings and chemistries present, a device list only to the devices present.
- **C23: no global constant changes from a single-device fixture.** Ledger rows (c), (g) and (j) resolve per device
  or per battery. A global constant listed in the generated table below may move in its looser direction only
  through a "Global resolutions" entry citing qualifying fixtures from two or more devices. A box that names devices
  widens only on fixtures from every device the WIDENED box names: the devices already in it as well as any being
  added. So no second vehicle or battery joins `OCV_BOX` or `SOH_BOX` until 733a itself has a qualifying fixture
  (that is, until 733a is zeroed and has three post-zero 36 h parks).
- **Labels.** "In-sample" is a regression pin: it guards against drift and claims nothing. Only rows labelled
  evidence (LOO, time-ordered or cross-board) may be quoted as accuracy. Synthetic figures are labelled synthetic.
- Every assumption and datasheet-typical entry, every entry that carries a validated box, every box dimension
  narrower than the B4.8 perturbation range, and every global constant below has a row. The generated block at the
  end is rebuilt from the code and must match it.

## How to read a row

- **Claim:** what the app says, in one line.
- **Provenance:** the `src/domain/provenance.ts` ids and the global constants the row governs.
- **Boxes:** the validated-box dimensions (C11) the row would widen. `none` when it widens no box.
- **Metrics:** the backtest metric ids that carry its current evidence (values from the 2026-10-21 run of
  `node scripts/backtest/run.mjs` at `9a12b74`, 181 metrics; `render-report.mjs --ledger` shows them live).
- **Evidence:** fixture, n, metric and label, as merged.
- **Pinned by:** the tests that pin the evidence. A `firmware:` path is in the firmware repo, branch
  `feat/accuracy-0.34`.
- **Validated box:** where the claim holds today.
- **Needs:** what would confirm it (the procedure numbers are plan section 8).
- **Widen when:** the acceptance bar for widening.
- **Scope:** per device, per battery, per vehicle or global (C23).
- **Owner:** Chris, Luke or the app.
- **Status:** open, not met, provisional, pinned gap, decision needed, or resolved.

## Minimum fixture content

A fixture counts toward a "validated" claim only if it has all of:

- 10 or more primary rests reaching 12 h;
- 20 or more admitted cranks;
- 3 or more parks of 36 h or more after the zero;
- the board temperature span recorded;

and a reliable clock (a `CLOCK_UNRELIABLE` fixture serves refusal and cross-board checks only, plan B1.2). The test
computes these counts from each fixture with the backtest harness (`primaryRestsReaching`, `crankVerdicts`, the
calibration rows); the table in the generated block shows them. **On 2026-10-21 no fixture meets the minimum:
733a has never been zeroed, so it has no post-zero park at all, and the Falcon's clock is unreliable.** The boxes
below were derived from 733a's data and stay exactly as observed; nothing can widen until a qualifying fixture
exists.

A fresh read-only `bb-read` on 2026-10-21 (17:32Z) confirms nothing has changed since the 10-20 pull: 733a's newest
calibration row still says `zeroed false`, `volts_calibrated false`, `v_gain_ppm 0`, `shunt_micro_ohm 100`; its
four new cranks (#96-99) read 19.63 °C or null (the temperature is still stuck at 19.63 °C on every row since the
pull, so P2's power-cycle has not happened); every battery row in the cloud carries a CCA rating.

## Plan rows (a)-(k)

### (a) Cold OCV tempco and settling below 16 °C
- **Claim:** a resting-voltage charge figure keeps its settling bound, EMA lag and tempco box at any board temperature.
- **Provenance:** `ocv-tempco`, `settling-to-12h`, `settling-correction`, `ema-lag`, `ocv-band`, `SETTLING_KNOTS`, `EMA_LAG_V`
- **Boxes:** `OCV_BOX.tempC`
- **Metrics:** `ocv.settlingKnotCoverage`, `ocv.settlingKnotCoverageTimeOrdered`, `ocv.settlingKnotHeadroomMin`, `ocv.settlingCorrectionRms`, `ocv.emaLagV`, `ocv.tempcoLatePark`
- **Evidence:** 733a fixture. Settling knots cover 12 of 12 primary rests with a 12-hour truth under leave-one-out
  refitting (evidence, LOO) and 9 of 9 time-ordered (evidence); the smallest knot headroom is 0.15 mV (in-sample).
  EMA lag max 3.24 mV, n 12 (in-sample). The largest late-park tempco is 3.92 mV/°C, n 3 (in-sample), inside the
  K box 0-4.3 mV/°C (D24). No rest has the board below 16 °C; none below 10 °C at 12 h (generated table).
  E52 (2026-12-05): the value is the reading less the typical settling still to come (`settling-correction`, the
  median of 47 in-car rests on boards 733a, cfae and ce4a, flooded and AGM, board 6-69.8 °C; those fixtures are not
  in the repo). On 733a's 10 truths with a 25 °C value it lowers the pooled RMS against the 12-hour truth from 94.4
  to 35.5 mV, on the 119 horizon readings the tier would correct (in-sample: they are among the 47). Leave-one-battery-out at 1-2 h after the stop: 51 mV RMS on the 47
  against 122 mV uncorrected, and 46 against 111 mV on the 26 rests of the two batteries in use. The settling bound is
  unchanged: the band's top edge is the same and its low edge the same or lower, and the figure's tier, caps and
  reason are the uncorrected figure's. A parked reading is corrected only after 10 minutes without a load before it
  (`SETTLING_QUIET_S`), as the knots' readings were taken, and only time the log or the live frames saw counts: a log
  hole over 2 minutes (`QUIET_RUN_GAP_S`), a gap over 5 s in the live frames (`QUIET_FRAME_GAP_S`) or a stretch before
  a reconnect breaks the quiet run.
- **Pinned by:** `__tests__/backtest/derivations.backtest.test.ts`, `__tests__/validationLedger.test.ts`
- **Validated box:** board 16-60 °C, 640 CCA / 50 Ah flooded, 733a only. Below 16 °C every figure carries
  `outside-validated-domain` and is Rough at best (B4.8 checks 335 synthetic figures for that cap).
- **Needs:** 10 or more primary rests with the board below 10 °C at 12 h, plus a battery-case probe (P8, D35).
- **Widen when:** the settling LOO coverage on those rests is at least 9 of 10 and the tempco CI excludes both 0 and
  4.3 mV/°C. `OCV_BOX.tempC` then widens down to the coldest board temperature those rests recorded, and no further.
  `SETTLING_KNOTS` and `EMA_LAG_V` are global: a refit that lowers either needs a "Global resolutions" entry from two
  or more devices (C23). `settling-correction` shares `OCV_BOX`, but its own rests reach only 6 °C: a box widened
  below 6 °C needs it re-derived on the colder rests too (the guard ratchet pins its knots against any change).
- **Scope:** per device: `OCV_BOX` names only 733a, so a colder box on 733a's rests leaves every other board outside it.
- **Owner:** Chris (winter rests), Luke (733a is his car), app (re-derivation)
- **Status:** open: no rest below 16 °C yet.

### (b) The CDR temperature curve below 21 °C
- **Claim:** health read through the CDR temperature curve keeps its curve, repeatability and condition terms at any crank temperature.
- **Provenance:** `temp-curve`, `cold-curve`, `r-repeat`, `r25-condition`, `soh-precision`, `restart-r-bias`, `learned-scatter`, `learned-restart-offset`, `arrhenius-scatter`, `CRANK_R_SIGMA.repeat`, `CRANK_R_SIGMA.condition`, `HEALTH_TEMP_CURVE_FRACTION`, `RESTART_R_BIAS`
- **Boxes:** `SOH_BOX.tempC`
- **Metrics:** `soh.tempCurveResidual`, `crank.cvPlanAdmitted`, `crank.cvPlanRested15`, `crank.repeatPlanMedian`, `crank.repeatMedian`, `crank.conditionSigma`, `crank.soakedVsWarm`
- **Evidence:** 733a fixture, all in-sample. CDR residual CV 2.48 % on 68 plan-admitted cranks (the plan's admission,
  `crank.cvPlanAdmitted`; B3.3's stricter gate, which the generated table counts, admits 67), 2.42 % on the plan's 15
  rested starts; net of the back-to-back repeat term 2.27 %, under the 2.4 % constant. Repeat median 1.16 % on 17
  pairs (0.94 % on the 13 compliant pairs). Condition sigma 2.27 % on 68, under 2.36 %. Soaked against warm starts
  +4.57 %, n 42. The coldest valid crank is 21.25 °C; no admitted crank below 21 °C (generated table).
  The rejected Arrhenius curve (D14) scatters 13.65 % on the same 68 (`crank.cvPlanAdmitted`'s note), rounded up to
  13.7 % as `arrhenius-scatter`: the comparison rows that show an Arrhenius figure carry it instead of the CDR
  curve's terms (B5.4 review round 2). That puts the mΩ row past the Rough bar at every temperature and the health
  ratio past it except at low health; past the bar a row is shown untiered and "not used".
  E45 (d): a replaced battery's learned reference (the median R25 of its first 5-20 warm starts) carries that set's own
  rank interval (`learned-scatter`) and, when the set holds restarts, a two-sided restart term on the reference
  (`learned-restart-offset`): up to 8.4 % high (E44 on the new Camry battery: restarts +1.8..+8.4 % over that morning's
  cold start; its rested starts 3.6-7.6 % below the learned reference; n = 3 mornings, confounded with this curve below
  25 °C) and up to 4.57 % low (the soaked-over-warm offset above). It is capped Estimated (`learned-basis`) and, off
  733a, Rough by this box.
- **Pinned by:** `__tests__/backtest/derivations.backtest.test.ts`, `__tests__/backtest/cranks.backtest.test.ts`, `__tests__/validationLedger.test.ts`
- **Validated box:** crank board temperature 21-67 °C, 640 CCA / 50 Ah flooded, 733a. Below 21 °C the cold-curve
  term (an assumption, factor 1.0 from OPEN_WORK E45, was 0.5) applies and the figure is Rough.
- **Needs:** 20 or more cold starts below 10 °C, and 30 or more soaked starts spanning 0-20 °C.
- **Widen when:** the residual CV on those starts is 2.8 % or less. `SOH_BOX.tempC` then widens to the coldest
  admitted crank in them. The crank-resistance sigmas, the curve fraction and the restart bias are global: a refit
  that lowers any of them needs a "Global resolutions" entry from two or more devices (C23).
- **Scope:** per device: `SOH_BOX` names only 733a.
- **Owner:** Chris (winter starts), Luke, app
- **Status:** open: no admitted crank below 21 °C.

### (c) The current offset below 19.8 °C, and after the zero
- **Claim:** the current-offset band (unzeroed 37.5 µV plus 1.2 µV/°C, zeroed floor 5.0 µV, itc residual) covers the real offset.
- **Provenance:** `offset-drift-field`, `offset-zeroed-floor`, `offset-itc-residual`, `offset-adc-max`, `offset-csa-max`, `OFFSET_UV.zeroedFloor`, `OFFSET_UV.itcResidualPerC`, `OFFSET_UV.unzeroedFloor`, `OFFSET_UV.driftFieldPerC`, `OFFSET_DRIFT_FIT_CI_UPPER_UV_PER_C`
- **Boxes:** `OFFSET_BOX.tempC`
- **Metrics:** `counter.offsetTempSlope`, `counter.offsetTempSlopeFalcon`, `counter.offsetBandCoversDrift`
- **Evidence:** 733a's parked offset slope 10.83 mA/°C, CI 10.16-11.52, n 266 parked hours (in-sample); the Falcon
  9.40 mA/°C, n 36 (a qualitative cross-board check, not evidence: its clock is unreliable and few rests give quiet
  hours; no CI; relabelled by the integrator after B5.3, baseline.json keeps the old label until a re-record). The band covers the drift on 9 of 9 intervals (in-sample). Both
  are UNZEROED offsets. 733a has never been zeroed (bb-read 2026-10-21). The Falcon's calibration rows show a zero on
  2026-10-01 21:40Z (zero counts 1011, then 3147 and 475 the same evening); its fixture ends on 10-02 and its clock
  is unreliable, so there is no post-zero park to score. The zeroed floor and the itc residual are assumptions.
- **Pinned by:** `__tests__/backtest/derivations.backtest.test.ts`, `__tests__/provenanceRegistry.test.ts`
- **Validated box:** board 19.8-60 °C, the two boards in the fit (733a, the Falcon). Every other board takes the
  4.34 µV/°C envelope (row h) and `outside-validated-domain`.
- **Needs:** the zero on that board with the vehicle cable off the busbar (P3), the itc measurement (P6), then 2 weeks
  or more of post-zero parks spanning 10-45 °C.
- **Widen when:** the residual sd of quiet parked hourly current against board temperature is 25 mA or less. That
  replaces the unzeroed term FOR THAT BOARD ONLY (C23): it sets that board's zeroed floor and itc residual. The global
  `OFFSET_UV` constants do not move; the code has no per-device override for them yet, so one must be built before
  this row can act (OPEN_WORK E4, B5.1 hand-off).
- **Scope:** per device (C23).
- **Owner:** Chris (P3, P6 on his board), Luke (733a), app (per-device override, re-derivation)
- **Status:** open: 733a never zeroed.

### (d) Voltage gain
- **Claim:** the voltage reading is within 0.5 % (uncalibrated) or 0.16 % (after `cal volts`).
- **Provenance:** `v-gain-uncal`, `v-gain-cal`, `V_GAIN.uncalibrated`
- **Boxes:** none
- **Metrics:** none
- **Evidence:** `v_gain_ppm` is 0 on every calibration row of both fixtures (86 on 733a, 18 on the Falcon; pinned in
  the generated table) and on 733a's newest row (bb-read 2026-10-21): never fitted. The 0.5 % is the upper end of an
  analyst's estimate, not sourced (an assumption).
- **Pinned by:** `__tests__/validationLedger.test.ts`, `__tests__/provenanceRegistry.test.ts`
- **Validated box:** none: no board has been checked against a meter.
- **Needs:** a 4.5-digit DMM check at the board's own B+ input and S- lug, then `cal volts` (P4).
- **Widen when:** P4's acceptance holds: residual 2 mV or less at rest; a second point at 13.8-14.5 V within
  0.05 % + 3 mV; a repeat at least 15 °C away within 0.2 mV/°C. That board's readings then carry the calibrated term
  (its Config says calibrated); `V_GAIN.uncalibrated` stays for every other board.
- **Scope:** per device.
- **Owner:** Chris, Luke
- **Status:** open: no board calibrated.

### (e) The shunt
- **Claim:** the current-path gain is within 3 % of throughput (2 % once the shunt is verified).
- **Provenance:** `current-gain`, `CURRENT_GAIN.unverified`
- **Boxes:** none
- **Metrics:** none
- **Evidence:** the shunt is external and its 100 µΩ is assumed (`shunt_micro_ohm` 100 on every calibration row,
  bb-read 2026-10-21; AdcSense.cpp "CHANGE TO MATCH YOUR SHUNT"). No reference check exists. The crank resistance tier
  stays Estimated for that reason (`unverified-shunt`).
- **Pinned by:** `__tests__/provenanceRegistry.test.ts`, `__tests__/validationLedger.test.ts`
- **Validated box:** none.
- **Needs:** a clamp (1 % or better, 10 A or more) or a DMM in series with a 4-8 A lamp (P5), then `cal shunt <ohm> --ref`
  on 0.34.0.
- **Widen when:** the 60 s simultaneous means agree within the reference's spec + 0.5 %, with the sign checked while
  charging. That board becomes SHUNT_VERIFIED (2 %); `CURRENT_GAIN.unverified` stays for every other board.
- **Scope:** per device.
- **Owner:** Chris, Luke
- **Status:** open.

### (f) The CCA derate
- **Claim:** a rated-basis health figure (no baseline yet) uses derate 0.42 with plausible edges 0.35-0.50.
- **Provenance:** `derate`, `catalog-rating`, `CCA_DERATE`, `CCA_DERATE_PLAUSIBLE`
- **Boxes:** none
- **Metrics:** none
- **Evidence:** no battery has calibrated the derate (W2-139); it is an assumption. SYNTHETIC (B4.8, model-conditional):
  at the validated rating with a true derate of 0.55, 8 of 8 Estimated health figures miss, reading 16-25 points
  low (`RATED_OUT_OF_BOX_GAP`; row x).
- **Pinned by:** `__tests__/backtest/perturbation.test.ts`, `__tests__/provenanceRegistry.test.ts`
- **Validated box:** none.
- **Needs:** a reference CCA or conductance test of a fully charged battery rested 12 h or more, case temperature
  recorded (P10), or the replacement battery's first gated starts (its own baseline).
- **Widen when:** d = CCA_measured x R25_rested_median / 5.4 lies within 0.35-0.50: keep 0.42. Outside it: record it
  and widen the stated band. Never change the constant from one battery (C23).
- **Scope:** per battery (a baseline is per battery already; the constant is global and needs two or more batteries).
- **Owner:** Luke (733a is his battery), Chris
- **Status:** open.

### (g) Drain against relaxation beyond 12 h
- **Claim:** a 12-hour resting voltage can still sit up to 162 mV above the settled value (unresolved).
- **Provenance:** `relax-beyond-12h`, `BEYOND_12H_V`, `BEYOND_12H_RESOLVED`
- **Boxes:** none
- **Metrics:** `ocv.beyond12hFall`
- **Evidence:** the largest 12-to-36 h fall at 25 °C is 147.5 mV over 3 parks (733a, in-sample); 1.25 x (148 - 19)
  rounded up is 162 mV. Drain and relaxation cannot be separated before the zero. 733a has 0 parks of 36 h or more
  after a zero (generated table).
- **Pinned by:** `__tests__/backtest/derivations.backtest.test.ts`, `__tests__/bands.test.ts`
- **Validated box:** the term applies everywhere, unresolved; nothing can be Confirmed while it stands.
- **Needs:** the zero, a clamp check of the parked draw, and 2 or more parks of 36 h or more.
- **Widen when:** re-derive `relax-beyond-12h` on those parks, and mark it resolved if the drain is pinned within
  ± 20 mA. Per C23 it resolves ONLY for that battery, within its observed temperature range; every other battery
  stays unresolved, and the global `BEYOND_12H_RESOLVED` stays false (a per-battery store must be built first).
- **Scope:** per battery (C23).
- **Owner:** Chris, Luke (P3, P11), app (re-derivation)
- **Status:** open: blocked on the zero.

### (h) Another battery or chemistry
- **Claim:** the OCV tables, the offset envelope and every rating-scaled figure hold on any battery.
- **Provenance:** `ocv-table-efb`, `ocv-table-agm`, `ocv-table-gel`, `offset-drift-envelope`
- **Boxes:** `OCV_BOX.cca`, `OCV_BOX.ah`, `OCV_BOX.chem`, `SOH_BOX.cca`, `SOH_BOX.ah`, `SOH_BOX.chem`, `SOH_BOX.devices`
- **Metrics:** none
- **Evidence:** both fixtures are flooded 640 CCA / 50 Ah (generated table). The EFB, AGM and Gel table offsets
  (±30 / ±50 / ±50 mV) and the 4.34 µV/°C offset envelope for boards outside the fit are assumptions. SYNTHETIC:
  B4.8 runs CCA 300-1000, Ah 35-110, flooded / AGM / EFB and shows scaling and capping; every answer outside a box
  carries `outside-validated-domain`. That is plumbing, not physics.
- **Pinned by:** `__tests__/backtest/perturbation.test.ts`, `__tests__/validationLedger.test.ts`
- **Validated box:** 640 CCA, 50 Ah, flooded, 733a (OCV and health).
- **Needs:** a fixture on another battery that meets the minimum content (P11: "a second vehicle or battery of
  another CCA class or chemistry").
- **Widen when:** the new battery's figures meet the same bars as 733a's (settling LOO coverage, CDR CV 2.8 % or
  less, band coverage 90 % or more). A box widens only to the ratings and chemistries actually covered by the cited
  fixtures; the test enforces that. Because `OCV_BOX` and `SOH_BOX` name 733a, the entry must also cite a qualifying
  733a fixture (C23, test-enforced), so this row waits on row (c)'s zero and 733a's post-zero parks as well.
- **Scope:** per battery.
- **Owner:** Chris, Luke (if any team car allows), app
- **Status:** open.

### (i) Another vehicle's wake profile
- **Claim:** the 6-hour projection, the comparison rows' method errors and the settling bound hold on any vehicle.
- **Provenance:** `projection-method-error`, `cdr-method-error`, `fit-method-error`, `PROJECTION_RMS_V`
- **Boxes:** `OCV_BOX.devices`
- **Metrics:** `ocv.projectionRms`, `ocv.cdrMethodErrorMax`, `ocv.fitMethodErrorMax`, `ocv.falconSettlingCoverage`
- **Evidence:** one wake schedule (+0.5 / +5 / +7 / +9.5 h, 733a's 2015 Camry). Projection 8.70 mV RMS, CI 5.83-11.28,
  n 10 (in-sample). CDR worst +130.3 mV, n 3; fits worst 205.5 mV, n 10 (in-sample). The Falcon's settling check
  covers 14 of 14: a qualitative check, not evidence (its clock is unreliable). B5.3 relabelled it in the harness
  ("qualitative check (cross-board, not evidence)"); baseline.json keeps the old "evidence (cross-board)" label
  until a re-record Chris accepts.
- **Pinned by:** `__tests__/backtest/ocv.backtest.test.ts`
- **Validated box:** 733a only.
- **Needs:** 10 or more primary rests on another vehicle.
- **Widen when:** the settling knots cover those rests under LOO at every horizon (12 of 12 on 733a), the projection
  and comparison-row method errors hold on them, and the fixture meets the minimum content; `OCV_BOX.devices` then
  adds that device only. The widened box names 733a too, so the entry must also cite a qualifying 733a fixture (C23,
  test-enforced): no second vehicle joins until 733a is zeroed and has three post-zero 36 h parks. A refit that lowers
  the global `PROJECTION_RMS_V` needs a "Global resolutions" entry from two or more devices.
- **Scope:** per vehicle.
- **Owner:** Chris, Luke, app
- **Status:** open.

### (j) Counter skill
- **Claim:** the charge counter beats the no-counting baseline (it does not yet: `COUNTER_SKILL_DEMONSTRATED` is false and every count carries `no-skill-vs-baseline`).
- **Provenance:** `COUNTER_SKILL_DEMONSTRATED`
- **Boxes:** none
- **Metrics:** `soc.publishedRms`, `soc.runningMeanRms`, `soc.publishedVsRunningMean`
- **Evidence:** 733a, pre-zero: published count 5.70 points RMS, n 10 (in-sample); running mean 4.93, n 9 (evidence,
  time-ordered); paired difference +0.99, CI -3.04 to +5.04, n 9 (in-sample): no skill shown. (provenance.ts's comment
  still quotes the batch-1 run, 5.90 / 4.52 / +1.55 on n 13; the flag is the same.)
- **Pinned by:** `__tests__/backtest/soc.backtest.test.ts`
- **Validated box:** none.
- **Needs:** row (c) first, then 12 or more post-zero 12-hour intervals.
- **Widen when:** the paired CI upper bound is below 0 on 12 or more intervals. Per C23 that shows skill on that board
  only; the global flag flips only on fixtures from two or more devices, so one board's skill needs a per-device flag
  first.
- **Scope:** per device (C23 applied to this row too: the flag is global).
- **Owner:** app, Chris (data after the zero)
- **Status:** open: blocked on the zero.

### (k) The ground-test restore time
- **Claim:** the 10-18 ground test is excluded over [2026-10-18T02:50Z, 2026-10-20T05:00Z) on 733a (D20, provisional).
- **Provenance:** none
- **Boxes:** none
- **Metrics:** `soc.groundTestScored`, `crank.groundTestExportRCells`
- **Evidence:** the window is `GROUND_TEST_733A`; 0 of 10 charge truths are scored inside it and the 6 ground-test cranks
  (#79-84) carry no unflagged resistance cell (in-sample). The end cannot be found from data while the temperature is
  frozen.
- **Pinned by:** `__tests__/dataQuality.test.ts`, `__tests__/backtest/soc.backtest.test.ts`, `__tests__/backtest/cranks.backtest.test.ts`
- **Validated box:** none (an exclusion window: wider is safer).
- **Needs:** the exact time the board ground went back to S-, and whether the board was unplugged (P1).
- **Widen when:** (here: narrow the exclusion) an owner states the time; it goes in as a supersession entry in
  `__tests__/fixtures/guardRatchet.lock.json` (supersededBy plus a stricterProof citing the OPEN_WORK decision), in its
  own commit, never by editing the locked value.
- **Scope:** per device (733a).
- **Owner:** Chris, Luke
- **Status:** provisional.

## Assumption rows

### (l) The board's own supply current
- **Claim:** the count may read high by up to 0.030 A x hours (one-sided) until the board's draw and its path are measured.
- **Provenance:** `self-current`, `SELF_CURRENT_A.unmeasured`
- **Boxes:** none
- **Metrics:** none
- **Evidence:** none measured. The shunt topology is not recorded, so whether the board's draw bypasses the shunt is
  unknown (C15). An assumption.
- **Pinned by:** `__tests__/provenanceRegistry.test.ts`
- **Validated box:** none.
- **Needs:** P7: a series mA meter in two states, two runs agreeing within 2 mA, and the C15 path test.
- **Widen when:** the path verdict is clear and `cal self` is set on that board (with `--bypass` only when the draw
  bypasses the shunt). An in-path verdict has no wire field yet, so the 0.030 A term stays until one exists (B4.7
  hand-off).
- **Scope:** per device.
- **Owner:** Chris, Luke
- **Status:** open.

### (m) Capacity and charge efficiency
- **Claim:** true capacity is 0.60-1.05 x rated (0.5-1.5 x CCA/10 without a rating) and charge efficiency is within ±0.10.
- **Provenance:** `capacity`, `charge-eff`
- **Boxes:** none
- **Metrics:** `soc.etaFitLoggedRows`
- **Evidence:** charge efficiency cannot be identified from this data: the fit on logged rows gives 0.65, n 9
  (in-sample), the study 1.53 ± 0.62. Both terms are assumptions.
- **Pinned by:** `__tests__/backtest/soc.backtest.test.ts`
- **Validated box:** none.
- **Needs:** the controlled capacity test (P12, D34: warm, after the zero, from 85 % or more, about 10 A for about
  90 min with a clamp), and 20 or more post-zero 12-hour truths.
- **Widen when:** the board's Ah agrees with the clamp within 3 %; capacity = Ah / ΔSoC is reported with its ± 13 %.
  The battery's own capacity then replaces the range for that battery only.
- **Scope:** per battery.
- **Owner:** Chris (D34 decision), Luke
- **Status:** open.

### (n) Capacity in the cold
- **Claim:** the cold-capacity term is 0.5 x (1 - capacityFactor(T_min)) of the charge moved, from the firmware's seed curve.
- **Provenance:** `capacity-cold`
- **Boxes:** none
- **Metrics:** none
- **Evidence:** the curve (0.60 / 0.80 / 1.00 / 1.02 at -20 / 0 / 25 / 40 °C) is a seed from published discharge curves,
  not measured here; the 0.5 is an assumption. No data below about 15 °C.
- **Pinned by:** `__tests__/provenanceRegistry.test.ts`
- **Validated box:** none.
- **Needs:** winter data with a battery-case probe (P8) and a cold repeat of P12 after the warm result.
- **Widen when:** a cold capacity test on that battery agrees with the curve within its stated term.
- **Scope:** per battery.
- **Owner:** Chris, Luke
- **Status:** open.

### (o) The draw over a disconnected gap
- **Claim:** over a gap the phone did not count, the battery may have been drawn at up to 0.150 A (one-sided).
- **Provenance:** `unobserved-gap`
- **Boxes:** none
- **Metrics:** none
- **Evidence:** a design bound equal to the elevated-draw line (PARASITIC_ELEVATED_A, C5); no measurement. An assumption.
- **Pinned by:** `__tests__/provenanceRegistry.test.ts`
- **Validated box:** none.
- **Needs:** a zeroed board on 0.34.0, whose own count never stops, compared with the phone over 20 or more gaps.
- **Widen when:** a zeroed board's count over those gaps never exceeds a lower line (with the zeroed offset band
  added); only then may the term shrink, for that board.
- **Scope:** per device.
- **Owner:** app, Chris
- **Status:** open.

### (p) The charge effect on crank resistance
- **Claim:** a provisional health read below the 70 % gate is biased low by up to R x (1 + 0.45 x (0.8 - s)) (D53).
- **Provenance:** `soc-r-effect`
- **Boxes:** none
- **Metrics:** none
- **Evidence:** no measurement; B2.3's synthetic model (g = 0.3 ± 50 %, upper edge 0.45). An assumption.
- **Pinned by:** `__tests__/provenanceRegistry.test.ts`
- **Validated box:** none.
- **Needs:** 10 or more pairs of rested starts on one battery, one below the gate and one after a full charge (charge
  and re-test, the D53 caption's advice).
- **Widen when:** the measured g, with its CI, lies inside 0-0.45 on those pairs; the term may then narrow for that
  battery only.
- **Scope:** per battery.
- **Owner:** Chris, Luke
- **Status:** open.

## Open items the data could not settle

### (q) SOH-8 forward coverage
- **Claim:** the health rank interval holds the next rested starts' median (SOH-8: 44 of 48).
- **Provenance:** `soh-precision`
- **Boxes:** none
- **Metrics:** `soh.forwardCoverageDisjoint`, `soh.forwardCoverage`
- **Evidence:** on disjoint starts 2 of 8 distinct rested windows hold the next starts' median (733a, in-sample): the bar
  is NOT met. The next starts read higher (wear and season). The overlapping check's 66 of 66 is a stability check only.
- **Pinned by:** `__tests__/backtest/soh.backtest.test.ts`
- **Validated box:** none.
- **Needs:** enough rested starts for 48 distinct rested windows each followed by 3 or more new rested starts (733a has
  17 rested starts in its segment).
- **Widen when:** never by lowering the bar. If it still fails on that data, the interval is the precision of the
  current median, not a prediction: Chris decides between widening the band interval and restating SOH-8.
- **Scope:** per battery.
- **Owner:** Chris (decision), app
- **Status:** not met.

### (r) The settled soaked-start bar
- **Claim:** 5 °C separates thermally settled soaked starts (plan B3.5: 80 % or more of starts 6 h after a stop).
- **Provenance:** none
- **Boxes:** none
- **Metrics:** none
- **Evidence:** 12 of 16 soaked starts are settled, 75 %, under the bar; the four that are not (#40, #45, #53, #60) are
  afternoon starts with the board at 39-45 °C. Restarts: 5 of 23 settled, inside the 40 % bar. The C35 time split:
  with a days term the lagged estimate loses (2.958 % against 2.276 %). In-sample, 733a. `SETTLED_GAP_C` stays 5 and
  "thermally settled" stays a label, never a gate.
- **Pinned by:** `__tests__/batteryTemp.test.ts`
- **Validated box:** none.
- **Needs:** the battery-case probe (P8): 20 or more pairs with 5 or more hot restarts and 5 or more cold starts.
- **Widen when:** never by widening the gap to pass (a loosening). With the probe, restate the bar as observed or drop
  it (plan amendment, Chris).
- **Scope:** per battery.
- **Owner:** Chris
- **Status:** not met.

### (s) D54: the 12 fit cells the load exclusion worsens
- **Claim:** B3.1's load exclusion (loads and the 30 min after each left out of every OCV fit) takes precedence over D44 rule 2.
- **Provenance:** `fit-method-error`
- **Boxes:** none
- **Metrics:** `ocv.fitMethodErrorMax`
- **Evidence:** power, stretched and exp at 6, 8, 10 and 11 h read worse on the app's points than on B2.1's (n 10): power
  at 6 h 74.4 -> 81.6 mV RMS, paired +7.2 mV, CI half-width 5.1 (in-sample; note `ocv.fitLoadExclusionD44`).
  65 min-4 h improve slightly. FIT_METHOD_ERROR_MV keeps the larger of the two derivations in every cell (worst fit
  error 205.5 mV, n 10, in-sample).
- **Pinned by:** `__tests__/backtest/ocv.backtest.test.ts`
- **Validated box:** none.
- **Needs:** rests whose late wakes are logged (B5.2: a row at every parked load transition), 10 or more primary rests
  reaching 12 h after 0.34.0, to re-derive the fit cells on both point sets.
- **Widen when:** Chris confirms or reverses D54. Reversed, the fits keep the load rows and the method-error table is
  re-derived; never by loosening the window rule.
- **Scope:** global (a method choice, not a constant).
- **Owner:** Chris
- **Status:** decision needed (ruled on Chris's behalf, reversible).

### (t) D16 against D51: the provisional alert rule
- **Claim:** an unrated battery keeps today's soh alert graded at an assumed 600 CCA; every displayed figure follows D16 (withheld).
- **Provenance:** none
- **Boxes:** none
- **Metrics:** none
- **Evidence:** `LEGACY_ASSUMED_RATED_CCA` = 600 reaches the alert input only; the body says the rating is assumed and
  asks for it, and never prints the grade. Every battery row in the cloud is rated today (5 rows, bb-read
  2026-10-21), so the rule fires on no real battery.
- **Pinned by:** `__tests__/alertsQualified.test.ts`
- **Validated box:** none.
- **Needs:** no data settles it: a product call. A real unrated battery would show how often the fallback alert fires.
- **Widen when:** Chris rules. Either way an alert never becomes rarer than today's (D51).
- **Scope:** global.
- **Owner:** Chris
- **Status:** provisional.

### (u) The firmware zero hold has no time limit
- **Claim:** firmware 0.34.0 holds the last temperature-corrected zero for as long as the temperature is unusable.
- **Provenance:** none
- **Boxes:** none
- **Metrics:** none
- **Evidence:** on 733a's real data the only long run of unusable temperature is the 10-18 freeze, 55.4 h (11,064 kept
  rows): a board with itc set would hold one zero for 55 h. No board has itc applied, so today the hold changes nothing.
- **Pinned by:** `firmware:test/adcsense_vectors.cpp`, `firmware:src/ZeroTemp.h`
- **Validated box:** none.
- **Needs:** a product call (bound the hold and fall back to the stamp, or report "holding" in Config byte 28 bits 6-7);
  data that would inform it: post-itc parks with a temperature outage, compared with a clamp.
- **Widen when:** Chris decides; the Diagnostics "Zero hold" row shows it meanwhile.
- **Scope:** global (firmware behaviour).
- **Owner:** Chris, app (Diagnostics row), Luke
- **Status:** decision needed.

### (v) The 32-bit uptime wrap in the zero-predates-boot check
- **Claim:** Diagnostics credits net charge to a zero only when the zero is known to precede the boot (boot = now - uptimeMs).
- **Provenance:** none
- **Boxes:** none
- **Metrics:** none
- **Evidence:** uptimeMs is a 32-bit millis() that wraps after 49.7 days; a wrapped uptime puts the boot later, so a zero
  made in the lost stretch would be credited. The longest uptime seen at any crank in the cloud is 531,672,621 ms,
  6.15 days (733a #78, bb-read 2026-10-21): 12 % of the wrap.
- **Pinned by:** `__tests__/diagnosticsView.test.ts`
- **Validated box:** none.
- **Needs:** a board running 49.7 days without a reset, or a firmware change (a 64-bit uptime or the boot epoch in a
  spare Status range).
- **Widen when:** the wire carries a wrap-proof boot time; until then the limit is stated.
- **Scope:** global.
- **Owner:** app, Luke (firmware)
- **Status:** open.

### (w) The 12-hour truth row is Good at best
- **Claim:** the measured 12-hour row (raw and 25 °C) is capped at Good: caps `rest-under-24h` and `unresolved-term`.
- **Provenance:** `relax-beyond-12h`
- **Boxes:** none
- **Metrics:** `ocv.beyond12hFall`
- **Evidence:** on 733a's 13 primary rests reaching 12 h, raw calibrated went Confirmed 12 -> Good 12 (B4.2); 25 °C
  calibrated Good 7, Estimated 3 (in-sample).
- **Pinned by:** `__tests__/ocvTruthRowTier.test.ts`, `__tests__/backtest/derivations.backtest.test.ts`
- **Validated box:** none.
- **Needs:** row (g) resolved for that battery, and readings at 24 h or more.
- **Widen when:** the beyond-12 h term is resolved for that battery (g); never by dropping a cap.
- **Scope:** per battery.
- **Owner:** app, Chris
- **Status:** open.

### (x) C13 is not met at the validated rating (synthetic)
- **Claim:** an out-of-box battery is capped, withheld or visibly lower, never silently in band.
- **Provenance:** `derate`, `ocv-tempco`
- **Boxes:** none
- **Metrics:** `ocv.tempcoLatePark`
- **Evidence:** SYNTHETIC (B4.8). At 640 CCA / 50 Ah / flooded on 733a, out-of-box physics gives 128 figures above Rough,
  12 of which miss (`RATED_OUT_OF_BOX_GAP`): rated-basis health at derate 0.55 (8 of 8 Estimated miss, 16-25 points low)
  and figures clipped at 100 % with K = 5 mV/°C, above the 0-4.3 mV/°C box whose top the largest real late-park K
  (3.92 mV/°C, n 3, in-sample) sits under.
- **Pinned by:** `__tests__/backtest/perturbation.test.ts`, `__tests__/backtest/derivations.backtest.test.ts`
- **Validated box:** none.
- **Needs:** a decision, not data: cap rated-basis health at Rough until a battery's own baseline exists, and judge a
  tier clipped at 100 % on its unclipped half-width. Real data cannot be chosen to sit outside the box.
- **Widen when:** never; the pin shrinks only when a fix removes a miss.
- **Scope:** global.
- **Owner:** Chris (decision), app
- **Status:** pinned gap.

### (y) The count reaches Estimated within 4 h of a stop (synthetic)
- **Claim:** no charge figure of any kind is above Rough within 4 h of the engine stop (plan B4.8 item 4).
- **Provenance:** none
- **Boxes:** none
- **Metrics:** none
- **Evidence:** SYNTHETIC (B4.8). On the warm quiet car at the validated rating the count is Estimated within 4 h: 18
  figures (in-box physics) and 50 (out-of-box), all at 98.7-100 %, 67 of 68 covering the truth (`WITHIN_4H_GAP`). A scratch
  sweep also found the voltage tier Estimated within 4 h (not in the gate).
- **Pinned by:** `__tests__/backtest/perturbation.test.ts`
- **Validated box:** none.
- **Needs:** post-zero real counts within 4 h of stops scored against the 12-hour truth (P11: 20 or more post-zero truths).
- **Widen when:** never; a 4 h cap on the count and the voltage tier, or a restated rule, is Chris's call (B3.2 owner).
- **Scope:** global.
- **Owner:** Chris (decision), app
- **Status:** pinned gap.

### (z) Bands the synthetic suite has no power over
- **Claim:** the perturbation suite checks the voltage, last-rest and OCV bands.
- **Provenance:** none
- **Boxes:** none
- **Metrics:** none
- **Evidence:** SYNTHETIC (B4.8). With every band halved, the voltage and last-rest tiers still cover 100 %; rest charge
  91.8 %, resting-voltage unit 92.6 %. The 162 mV beyond-12 h term dominates the OCV bands and the generator's
  beyond-12 h tail is milder than the worst real park. No in-box Good or Confirmed figure appears, so the 97 %
  Good-or-better bar has never been judged.
- **Pinned by:** `__tests__/backtest/perturbation.test.ts`
- **Validated box:** none.
- **Needs:** real post-zero 12-hour and 36-hour truths (P11); the generator cannot supply them.
- **Widen when:** never on synthetic data; the bands narrow only through rows (c), (g) and (a).
- **Scope:** global.
- **Owner:** app
- **Status:** open.

### (aa) What the REST_8H generator does not model
- **Claim:** the synthetic board's rested-start bit matches firmware 0.34.0's.
- **Provenance:** none
- **Boxes:** none
- **Metrics:** none
- **Evidence:** B4.8 ports `crank::EngineClock` and its allowance-0 vectors pass, but the generator leaves out the clock
  residual (`soc::clockAllowanceS`), reboots with NVS's 720 s restore lag, an unsynced clock, parked rows above 13.2 V
  (CarState's dwell) and the board's per-pass evidence between 10 s log rows; each is the direction where the
  generator stamps rested more often than the board.
- **Pinned by:** `__tests__/backtest/perturbation.test.ts`
- **Validated box:** none.
- **Needs:** after flashing 0.34.0, the REST_8H bits on real cranks against the app's own rested judgement.
- **Widen when:** the real bits agree with the app's judgement on 20 or more cranks; then the generator is checked against them.
- **Scope:** global.
- **Owner:** app
- **Status:** open.

### (ab) The alert chain's raising side is not exercised
- **Claim:** the perturbation chain scores the charge and parked-draw alerts.
- **Provenance:** none
- **Boxes:** none
- **Metrics:** none
- **Evidence:** SYNTHETIC (B4.8). 1,440 evaluations with true charge never below 50 %: 0 raised; 264 parks, every one
  inconclusive (the synthetic boards are unzeroed): 0 raised. No false alarm is seen, and no miss can be. B4.4's
  alert replay on the real data covers the raising side meanwhile.
- **Pinned by:** `__tests__/backtest/perturbation.test.ts`, `__tests__/alertReplay.backtest.test.ts`
- **Validated box:** none.
- **Needs:** a synthetic scenario with a deep discharge (true charge under 35 %) on a zeroed board with a 100-200 mA drain;
  on real data, a zeroed board on a car with a clamp-measured drain.
- **Widen when:** the raising side is scored and no alert is rarer than today's (D51).
- **Scope:** global.
- **Owner:** app
- **Status:** open.

## Box widenings

Every widening of a validated box, with the real fixtures that justify it. The test refuses a box wider than on
2026-10-20 without a line here, a cited fixture that is not in the manifest or misses the minimum content, a range
the fixtures do not cover, or (C23) fixtures that do not cover every device the widened box names (733a included).
The matching `__tests__/fixtures/guardRatchet.lock.json` entry (`bands.ocvBox*`, `bands.sohBox*`,
`bands.offsetBoxTempC`) changes in its own commit, citing an `OPEN_WORK.md` decision as the ratchet header requires,
next to the line here.

| Box dimension | From | To | Fixtures | Ledger row | Date |
|---|---|---|---|---|---|
| none | | | | | |

## Global resolutions

Every move of a global constant (generated table below) in its looser direction. The test refuses one without a line
here citing qualifying fixtures from two or more devices (C23). The matching `__tests__/fixtures/guardRatchet.lock.json`
entry changes in its own commit, citing an `OPEN_WORK.md` decision as the ratchet header requires, next to the line
here.

| Constant | From | To | Fixtures | Ledger row | Date |
|---|---|---|---|---|---|
| none | | | | | |

## Refresh procedure

Exactly as plan B5.1 states it, with the real commands (each script exists on this branch; the test checks every path
named here):

1. **Pull** with `bb-read` GETs (`python3 -I scripts/backtest/build_dataset.py fetch <raw_dir> [--devices ...]`, read
   only), or use the in-app export (preferred: it needs no database token).
2. **Run build_dataset.py:** `python3 -I scripts/backtest/build_dataset.py build <input_dir> <out_dir>`.
3. **Run pack_fixture.mjs,** which writes a new file and never rewrites an old one:
   `node scripts/backtest/pack_fixture.mjs <out_dir>/pack_input_<device>.json` (one file per device and 31 days at most;
   it appends to MANIFEST.json and refuses to edit an existing entry).
4. **Run** `node scripts/backtest/run.mjs` (writes `backtest-report/`).
5. **Review the report:** `node scripts/backtest/render-report.mjs --dir backtest-report --ledger docs/VALIDATION_LEDGER.md`
   adds the ledger section, each row beside its cited metrics' values in this run.
6. **Run** `node scripts/backtest/record-baseline.mjs --column <name> --dir backtest-report` **only after acceptance, in
   its own commit.** Nothing automated records the baseline: no workflow or script runs it (the ledger test checks
   the scripts and the workflows), and the tests that exercise it (`__tests__/backtest/reportRender.test.ts`,
   `__tests__/backtest/baselineArchive.test.ts`) write only to a temporary `--out`, never to `__tests__/backtest/baseline.json`.
7. **Update the ledger rows whose evidence changed,** then `LEDGER_REGENERATE=1 npx jest __tests__/validationLedger.test.ts`
   to rebuild the generated block (a new fixture changes its table), and run the gate. A widening or resolution also
   adds its "Box widenings" or "Global resolutions" line and, in its own commit citing an `OPEN_WORK.md` decision, the
   matching `__tests__/fixtures/guardRatchet.lock.json` change.

## Generated: boxes, entries, fixtures and global constants

<!-- BEGIN GENERATED: node scripts/backtest/render-report.mjs --ledger-generate (do not edit by hand) -->
Generated from `src/domain/provenance.ts` (PROVENANCE, its boxes and its unvalidated entries), the B4.8 perturbation range (`test-support/synth/perturb.ts SPACE, BOARD_OF_FIT`) and the fixtures in `__tests__/fixtures/backtest/MANIFEST.json`. `__tests__/validationLedger.test.ts` fails when this block differs from what the code generates.

B4.8 perturbation range: ambient temperature -20 to 45 °C (the board reaches about 60 °C with heat soak; the boxes are board temperatures), CCA 300 to 1000, Ah 35 to 110, chemistry Flooded, AGM, EFB, boards 441d644f733a, 441d644f7402.

#### Validated boxes against the perturbation range

| Box | Board °C | CCA | Ah | Chemistry | Devices | Narrower than the range in | Used by | Ledger rows |
|---|---|---|---|---|---|---|---|---|
| `OCV_BOX` | 16 to 60 | 640 | 50 | Flooded | 441d644f733a | tempC, cca, ah, chem, devices | `ema-lag`, `settling-to-12h`, `settling-correction`, `relax-beyond-12h`, `ocv-tempco`, `ocv-band`, `projection-method-error`, `cdr-method-error`, `fit-method-error` | tempC: (a); cca: (h); ah: (h); chem: (h); devices: (i) |
| `OFFSET_BOX` | 19.8 to 60 | any | any | any | 441d644f733a, 441d644f7402 | tempC | `offset-drift-field` | tempC: (c) |
| `SOH_BOX` | 21 to 67 | 640 | 50 | Flooded | 441d644f733a | tempC, cca, ah, chem, devices | `soh-precision`, `temp-curve`, `r-repeat`, `r25-condition`, `restart-r-bias`, `learned-scatter`, `learned-restart-offset`, `arrhenius-scatter` | tempC: (b); cca: (h); ah: (h); chem: (h); devices: (h) |

#### Entries that carry a validated box

| Entry | Kind | Value | Unit | n | Metric | Box | Ledger rows |
|---|---|---|---|---|---|---|---|
| `ema-lag` | data-fit | 0.0041 | V | 12 | `ocv.emaLagV` | `OCV_BOX` | (a) |
| `settling-to-12h` | data-fit | {"hours":[1.0833333333333333,2,4,6,8,10,11,12],"mV":[313,282,212,150,100,52,27,0]} | mV at h hours since stop | 12 | `ocv.settlingKnotCoverage` | `OCV_BOX` | (a) |
| `settling-correction` | data-fit | {"hours":[1.0833333333333333,1.5,2,3,4,5,6,7,8,9,10,11,12],"mV":[107,100,94,81,71,63,52,42,30,21,14,7,0]} | mV at h hours since stop | 47 | `ocv.settlingCorrectionRms` | `OCV_BOX` | (a) |
| `relax-beyond-12h` | data-fit | 0.162 | V | 3 | `ocv.beyond12hFall` | `OCV_BOX` | (g) (w) |
| `ocv-tempco` | data-fit | {"kVPerC":{"lo":0,"hi":0.0043},"gapEarlyC":{"lo":-24,"hi":8},"gapLateC":{"lo":-10,"hi":4},"switchH":6} | V/°C and °C | - | `ocv.tempcoLatePark` | `OCV_BOX` | (a) (x) |
| `ocv-band` | design | socFromOcv(V - U_lo) .. socFromOcv(V + U_hi) | points | - | - | `OCV_BOX` | (a) |
| `offset-drift-field` | data-fit | 1.2 | µV/°C at the shunt | 2 | `counter.offsetTempSlope` | `OFFSET_BOX` | (c) |
| `soh-precision` | literature | {"alphaPerSide":0.025,"minN":3} | rank interval | - | - | `SOH_BOX` | (b) (q) |
| `temp-curve` | data-fit | 0.024 | fraction of R25 | 68 | `soh.tempCurveResidual` | `SOH_BOX` | (b) |
| `r-repeat` | data-fit | 0.0122 | fraction (1 sigma) | 17 | `crank.repeatPlanMedian` | `SOH_BOX` | (b) |
| `r25-condition` | data-fit | 0.0236 | fraction (1 sigma) | 68 | `crank.conditionSigma` | `SOH_BOX` | (b) |
| `projection-method-error` | data-fit | 0.0087 | V RMS | 10 | `ocv.projectionRms` | `OCV_BOX` | (i) |
| `restart-r-bias` | data-fit | 0.0457 | fraction of R (soaked over warm, minus 1) | 42 | `crank.soakedVsWarm` | `SOH_BOX` | (b) |
| `learned-scatter` | literature | {"alphaPerSide":0.025,"minN":3} | rank interval of the learned R_ref | - | - | `SOH_BOX` | (b) |
| `learned-restart-offset` | design | {"lo":0.084,"hi":0.0457} | fraction of R_ref (two-sided: reference high by up to lo, low by up to hi) | - | - | `SOH_BOX` | (b) |
| `arrhenius-scatter` | data-fit | 0.137 | fraction (1 sigma) | 68 | `crank.cvPlanAdmitted` | `SOH_BOX` | (b) |
| `cdr-method-error` | data-fit | 0.131 | V (one-sided, reads high) | 3 | `ocv.cdrMethodErrorMax` | `OCV_BOX` | (i) |
| `fit-method-error` | data-fit | ocvQuality.FIT_METHOD_ERROR_MV | mV by hours of data (one-sided, reads high) | 10 | `ocv.fitMethodErrorMax` | `OCV_BOX` | (i) (s) |

#### Unvalidated entries (assumption and datasheet-typical)

| Entry | Kind | Value | Unit | To improve | Ledger rows |
|---|---|---|---|---|---|
| `v-gain-uncal` | assumption | 0.005 | fraction of V | Check the voltage against a 4.5-digit meter at the board's B+ input and S- lug (`cal volts`). | (d) |
| `ocv-table-efb` | assumption | 0.03 | V | A capacity-referenced OCV curve for EFB. | (h) |
| `ocv-table-agm` | assumption | 0.05 | V | A capacity-referenced OCV curve for AGM. | (h) |
| `ocv-table-gel` | assumption | 0.05 | V | A capacity-referenced OCV curve for Gel. | (h) |
| `offset-adc-max` | datasheet-typical | 17.5 | µV at the shunt | Zero the current channel with the vehicle cable off the busbar (`zero`), then measure the offset tempco (`cal itc`). | (c) |
| `offset-drift-envelope` | assumption | 4.337692307692308 | µV/°C at the shunt | Zero the current channel with the vehicle cable off the busbar (`zero`), then measure the offset tempco (`cal itc`). | (h) |
| `offset-zeroed-floor` | assumption | 5 | µV at the shunt | A clamp-meter reading of the parked draw after the zero. | (c) |
| `offset-itc-residual` | assumption | 0.24 | µV/°C at the shunt | A second parked-offset regression after `cal itc`. | (c) |
| `self-current` | assumption | {"unmeasured":0.03,"measured":0.003} | A | Compare a series meter with the monitor's own reading, streaming and idle, to see whether its own draw passes through the shunt; then measure it (`cal self`). | (l) |
| `current-gain` | assumption | {"unverified":0.03,"verified":0.02} | fraction of throughput | Check the shunt against a reference clamp meter (`cal shunt --ref`). | (e) |
| `charge-eff` | assumption | 0.1 | fraction of charge Ah | Post-zero identification against 20 or more 12-hour readings. | (m) |
| `capacity` | assumption | {"rated":{"lo":0.6,"hi":1.05},"fromCca":{"lo":0.5,"hi":1.5}} | fraction of capacity used | Enter the battery's rated Ah, or run a controlled capacity test. | (m) |
| `capacity-cold` | assumption | 0.5 | fraction of (1 - capacityFactor) | Winter data with a battery-case probe. | (n) |
| `unobserved-gap` | assumption | 0.15 | A (one-sided, x hours unobserved) | Keep the phone connected while parked, or flash firmware 0.34.0+ so the board's own count (which never stops) is the headline. | (o) |
| `derate` | assumption | {"lo":0.35,"hi":0.5,"point":0.42} | CCA derate | Record a baseline resistance on a new battery, or test one battery of known CCA. | (f) (x) |
| `cold-curve` | assumption | {"checkedMinC":21,"factor":1} | fraction | Cranks below 21 °C with a battery-case probe. | (b) |
| `soc-r-effect` | assumption | {"gainMax":0.45,"kneeSoc":0.8} | R gain per unit of charge below the knee | Charge the battery fully and re-test after 8 h of rest. | (p) |

#### Fixtures against the minimum content (10 or more primary rests reaching 12 h, 20 or more admitted cranks, 3 or more parks of 36 h or more after the zero, the board temperature span recorded, a reliable clock)

| Fixture | Device | Battery | Clock | Primary rests reaching 12 h | Of those, board < 10 °C at 12 h | Admitted cranks (B3.3 gate) | Of those, < 10 °C / < 21 °C | Soaked starts 0-20 °C | Parks of 36 h or more after a zero | Board °C span (valid rows) | Calibration rows: zeroed / v_gain_ppm not 0 | Counts toward "validated" |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `441d644f733a_20260929_20261020.bbfx.json.gz` | 441d644f733a | Flooded 640 CCA / 50 Ah | reliable | 13 | 0 | 67 | 0 / 0 | 0 | 0 | 16.13 to 70.44 | 86: 0 / 0 | no: 0 of 3 post-zero 36 h parks |
| `441d644f7402_20260925_20261002.bbfx.json.gz` | 441d644f7402 | Flooded 640 CCA / 50 Ah | UNRELIABLE | 0 | 0 | 0 | 0 / 0 | 0 | 0 | 27.38 to 48.06 | 18: 17 / 0 | no: clock unreliable; 0 of 10 rests reaching 12 h; 0 of 20 admitted cranks; 0 of 3 post-zero 36 h parks |

#### Global constants the ledger holds (C23: never changed from a single-device fixture)

| Constant | Value now | Value on 2026-10-20 | Loosened by | Ledger rows |
|---|---|---|---|---|
| `SETTLING_KNOTS` | {"hours":[1.0833333333333333,2,4,6,8,10,11,12],"mV":[313,282,212,150,100,52,27,0]} | {"hours":[1.0833333333333333,2,4,6,8,10,11,12],"mV":[313,282,212,150,100,52,27,0]} | lowered or re-knotted | (a) |
| `EMA_LAG_V` | 0.0041 | 0.0041 | lowered | (a) |
| `CRANK_R_SIGMA.repeat` | 0.0122 | 0.0122 | lowered | (b) |
| `CRANK_R_SIGMA.condition` | 0.0236 | 0.0236 | lowered | (b) |
| `HEALTH_TEMP_CURVE_FRACTION` | 0.024 | 0.024 | lowered | (b) |
| `RESTART_R_BIAS` | 0.0457 | 0.0457 | lowered | (b) |
| `OFFSET_DRIFT_FIT_CI_UPPER_UV_PER_C` | 1.18 | 1.18 | lowered | (c) |
| `PROJECTION_RMS_V` | 0.0087 | 0.0087 | lowered | (i) |
| `BEYOND_12H_RESOLVED` | false | false | set true | (g) |
| `BEYOND_12H_V` | 0.162 | 0.162 | lowered | (g) |
| `OFFSET_UV.zeroedFloor` | 5 | 5 | lowered | (c) |
| `OFFSET_UV.itcResidualPerC` | 0.24 | 0.24 | lowered | (c) |
| `OFFSET_UV.unzeroedFloor` | 37.5 | 37.5 | lowered | (c) |
| `OFFSET_UV.driftFieldPerC` | 1.2 | 1.2 | lowered | (c) |
| `COUNTER_SKILL_DEMONSTRATED` | false | false | set true | (j) |
| `V_GAIN.uncalibrated` | 0.005 | 0.005 | lowered | (d) |
| `CURRENT_GAIN.unverified` | 0.03 | 0.03 | lowered | (e) |
| `SELF_CURRENT_A.unmeasured` | 0.03 | 0.03 | lowered | (l) |
| `CCA_DERATE` | 0.42 | 0.42 | moved | (f) |
| `CCA_DERATE_PLAUSIBLE` | {"lo":0.35,"hi":0.5} | {"lo":0.35,"hi":0.5} | narrowed | (f) |
<!-- END GENERATED -->
