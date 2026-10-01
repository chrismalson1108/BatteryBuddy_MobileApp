# Reproducing the claims - what a third party can verify, and what no one can

Written 2026-10-01 against the app tree at the commit that adds this file and the
firmware tree `Senior-Design-2336-BatteryBuddy` at 0.27.1 plus the 0.28.0 work.
Every number below was produced by the command printed next to it. If a command
no longer prints that number, the number is stale, not the command wrong - say so
and re-run, do not edit the figure to match your memory.

Nothing here needs a board, an iPhone, or a credential, except the one section
that says it does (section 6, which reads the recorded cranks from the cloud).

## 1. What each gate proves, and what it does not

| Command | Run in | Proves | Does NOT prove |
|---|---|---|---|
| `pio run -e batterybuddy` | firmware repo | the firmware compiles for the ESP32 (`-std=gnu++11`, `-Wall -Wextra`); prints the flash use | that it runs, that the board measures correctly, anything about the hardware |
| `scripts/run_host_tests.sh` | firmware repo | every `test/*_vectors.cpp` suite passes on the host, the Python script tests pass, and every pure header compiles as gnu++11 | `Ble.cpp`, `Store.cpp`, `Ota.cpp`, `Sampler.cpp` are Arduino-bound: they have host coverage only for what was extracted into a pure header |
| `npx tsc --noEmit && npx jest` | app repo | the app type-checks and its suites pass (see section 4 for the count) | that any screen was opened; a green suite cannot see an unbound identifier on a screen nobody ran |
| `node scripts/check-rnmaps-defines.mjs`, `node scripts/check-ota-runtime.mjs` | app repo | the OTA preflights (read-only; `--record` is never part of a check) | that a publish will be installed by anyone |

The audit harness that produced this branch used two wrapper scripts, `fw_gate.sh`
and `app_gate.sh`. They are not in either repository. `app_gate.sh` is exactly
`npx tsc --noEmit && npx jest --silent`. `fw_gate.sh` is exactly: compile and run
every `test/*_vectors.cpp` with `g++ -std=gnu++17 -O1 -Wall -Wextra -I src -I lib`,
run every `scripts/test_*.py` as a script from the repo root, and build the ESP32
image with the real `platformio.ini`. A third party reproduces both by running the
commands in this table; nothing else is hidden in the wrappers.

## 2. The firmware binary

```bash
git clone https://github.com/LukeVoelker/Senior-Design-2336-BatteryBuddy
cd Senior-Design-2336-BatteryBuddy
pip install platformio==6.2.0
pio run -e batterybuddy        # .pio/build/batterybuddy/firmware.bin
```

What is pinned (read `platformio.ini`, it is the source of truth): PlatformIO
itself at 6.2.0 and the three libraries at exact versions. What is **not** yet
pinned: the `platform = espressif32` line, which resolves to whatever is current
on a cache miss. The header of `platformio.ini` records what CI resolved for the
last published image (Espressif 32 7.1.3, arduino-esp32 2.0.17,
toolchain-xtensa-esp32 8.4.0+2021r2-patch5). So the binary is reproducible to the
extent that toolchain stays put, and a byte-identical rebuild is not claimed.

`pio run` needs `api.registry.platformio.org`. A sandbox whose proxy returns 403
for that host cannot run it; the host suites below do not need it.

## 3. The host suites, and what each pins

```bash
bash scripts/run_host_tests.sh      # from anywhere; it cds to the repo root
ls test/*_vectors.cpp                # the authoritative list
```

On the firmware branch at 0.29.0 this prints `HOST TESTS: PASS` after 27 C++ suites,
one AddressSanitizer pass, three Python tests and a 23-header gnu++11 syntax check
(`bash scripts/run_host_tests.sh | grep -c PASS` to count them). The suites, in
the words of each file's own header:

| Suite | What it pins |
|---|---|
| `bulkpack_vectors` | frame packing for a bulk log transfer: every byte once, exactly the announced frame count, driven through the real `wire::Stager` in `BulkStage.h` |
| `carstate_vectors` | the car-state classifier driven through whole scenarios |
| `clock_vectors` | the clock's decisions: SetTime plausibility window (2020..2100), step versus drift |
| `crankanalysis_vectors` | the plateau resistance stored in `CrankMeta.r_plateau`, on synthetic waveforms with a known answer |
| `crankgate_vectors` | the gate `finishCrank` applies before a record exists, asserted against the real false cranks that made it necessary |
| `crankmigrate_vectors` | the crank-ring migration, also under AddressSanitizer |
| `crankslots_vectors` | which waveform is overwritten and in what order they are read back |
| `crashreport_vectors` | the 0.29 crash report: which task starved, the phase enums the app copies, and the DeviceInfo bytes 16-29 golden |
| `crc_vectors` | the OTA CRC-32 of the code that ships, not a copy |
| `estimate_vectors` | the Critical Design Review's own worked examples run through `Estimate.h` |
| `logcodec_vectors` | how a measurement becomes a `LogSample` field |
| `mainwiring_vectors` | the `main.cpp` wiring no host build can execute, pinned as source text (cannot prove the board behaves; proves the wiring was not dropped) |
| `ocvsoc_vectors` | the OCV to SOC curve, pinned to the same golden rows as the app's `__tests__/fixtures/ocvSocVectors.json` |
| `ocvwindows_vectors` | the CDR's three-window OCV extrapolation against its own recovery curve, and the refusal of a fit that is not a relaxation |
| `opcodes_vectors` | every command, bulk op and frame type value, pinned individually |
| `ota_vectors` | the OTA rollback decisions and the begin refusal of `crc32 == 0` |
| `park_vectors` | the parked-draw accumulator is a signed net mean |
| `platformpin_vectors` | `platformio.ini` pins the exact Espressif 32 platform release CI resolved (7.1.3), so a cold cache cannot float the toolchain |
| `restwindow_vectors` | the crank baseline, asserted against four real cranks recorded 2026-09-29 |
| `seqlock_vectors` | the live raw-state seqlock and the 0.28 fields |
| `soc_vectors` | the CDR's coulomb-counting worked example |
| `socwiring_vectors` | the wiring `soc::Tracker` never had, and the ordering trap inside it |
| `soh_vectors` | one SOH formula, one `R_new`, and a gate that fails closed, on the app's golden rows |
| `storepolicy_vectors` | when the slow log may write flash |
| `trip_vectors` | the coulomb trip window: what opens it, closes it, and what may teach the gains |
| `voltscale_vectors` | the voltage chain's compiled-in gain and the stored-trim migrations |
| `wire_vectors` | the packers in `BleWire.h` against the identical hex literals in the app's `__tests__/fixtures/firmware_vectors.json`, plus the two constants the app mirrors (the 12 h SOC restore bound and the 13.2 V charging threshold) |

## 4. The app gate

```bash
npm ci
npx tsc --noEmit && npx jest
```

On the tip of the 2026-10-01 audit branch (before any other work merged) this prints
`Test Suites: 61 passed, 61 total` and `Tests: 1088 passed, 1088 total`
(`npx jest --silent | tail -6`). The count moves with every commit; the figure to trust is the one your run prints.

## 5. The estimator maths, on a host, with no board

`OcvWindows.h`, `Estimate.h` and `Soc.h` are pure headers. They compile with
plain g++ and nothing else:

```bash
c++ -std=c++17 -O1 -Wall -o /tmp/ocv   test/ocvwindows_vectors.cpp && /tmp/ocv
c++ -std=c++17 -O1 -Wall -o /tmp/estv  test/estimate_vectors.cpp   && /tmp/estv
c++ -std=c++17 -O1 -Wall -o /tmp/socv  test/soc_vectors.cpp        && /tmp/socv
```

So the OCV extrapolation `V_OCV = (V0*V2 - V1^2) / (V0 - 2*V1 + V2)` over the
5-25, 25-45 and 45-65 minute windows, the guard that refuses a fit that is not a
relaxation, the BCI curve and the SOH formula are all reproducible without
hardware. What the host cannot say is whether the board's measurements feeding
them are right; that is section 7.

## 6. The primary figure: simultaneous sampling shows up in the data

The claim that distinguishes this project is that voltage and current come out of
the same conversion of a simultaneously-sampled two-channel ADC (TI ADS131M02),
so `R = dV/dI` during a crank is a measurement and not timing error. Here is the
evidence the recorded data already holds.

**What the board reports.** `r_int` is a two-point secant: the dip voltage divided
by the current at that instant (`g_live.r_int = dv / di` in `Sampler.cpp`, at
`Sampler.cpp:313-315` in the 0.27.1 base; grep for it, the line moves). One
conversion, one number. A voltage-only monitor with a current clamp could produce
a number like that too, so the secant alone proves nothing about simultaneity.

**What the waveforms add.** Every crank also stores its whole waveform, V and I
sample by sample at 256 us (`bucket_ms` 0.256). Those 12 cranks are device
`441d644f733a`, seq 1-12 (read from the cloud tables `waveforms` and
`crank_events`, query below). Two independent regressions on the stored points
reproduce the resistance the secant reported:

- OLS of V on I over the discharge side of each crank (samples with I < -100 A):
  the in-crank slope.
- First differences between consecutive 256 us samples (pairs with |dI| > 5 A):
  the slope of the ripple, which is what a pairing error would destroy.

All values are milliohm. "Secant vs OLS" is `(secant / OLS - 1)`; "secant vs
first difference" likewise.

| seq | secant | OLS slope | OLS r2 | first-diff slope | first-diff r2 | secant vs OLS | secant vs first diff |
|---|---|---|---|---|---|---|---|
| 1 | 4.848 | 4.336 | 0.9963 | 4.591 | 0.9917 | +11.8 % | +5.6 % |
| 2 | 4.877 | 4.553 | 0.9960 | 4.572 | 0.9926 | +7.1 % | +6.7 % |
| 3 | 4.972 | 4.333 | 0.9959 | 4.790 | 0.9992 | +14.7 % | +3.8 % |
| 4 | 5.144 | 4.575 | 0.9948 | 4.782 | 0.9939 | +12.4 % | +7.6 % |
| 5 | 5.000 | 4.433 | 0.9956 | 4.701 | 0.9930 | +12.8 % | +6.4 % |
| 6 | 4.881 | 4.417 | 0.9968 | 4.647 | 0.9920 | +10.5 % | +5.0 % |
| 7 | 4.909 | 4.457 | 0.9966 | 4.697 | 0.9916 | +10.1 % | +4.5 % |
| 8 | 5.032 | 4.423 | 0.9955 | 4.627 | 0.9928 | +13.8 % | +8.7 % |
| 9 | 5.096 | 4.574 | 0.9945 | 4.876 | 0.9832 | +11.4 % | +4.5 % |
| 10 | 5.132 | 4.488 | 0.9967 | 4.799 | 0.9924 | +14.4 % | +6.9 % |
| 11 | 4.965 | 4.437 | 0.9960 | 4.732 | 0.9933 | +11.9 % | +4.9 % |
| 12 | 4.996 | 4.486 | 0.9973 | 4.795 | 0.9913 | +11.4 % | +4.2 % |
| range | | 4.33-4.58 | 0.9945-0.9973 | 4.57-4.88 | 0.9832-0.9992 | +7.1 to +14.7 % | +3.8 to +8.7 % |

Read it honestly:

- The secant is **higher** than the in-crank OLS slope on every crank, by 7.1 to
  14.7 %, mostly 10-14 %. It is a two-point estimate at the deepest instant of the
  dip; a plausible contributor to the gap is the starter's inrush and the cable
  inductance, but that cause was not tested here. It is not wrong; it is a
  different, larger quantity. Do not quote the secant as "the
  resistance" without saying which slope you mean.
- Against the first-difference slope the gap is smaller, 3.8 to 8.7 %.
- OLS r2 is 0.9945-0.9973 on all 12 cranks and the first-difference r2 is
  0.983-0.999. The sample-to-sample V/I relationship is linear, with a slope within
  a few percent of the in-crank slope.

**The test that bears on simultaneity.** Pool every first difference of all 12
cranks (pairs with |dI| > 5 A) and regress dV(t) on dI(t+k) for k = -2..+2
samples:

| lag k (samples of 256 us) | n | r2 | slope (mOhm) |
|---|---|---|---|
| -2 | 6776 | 0.1759 | 1.151 |
| -1 | 6777 | 0.2548 | 2.191 |
| **0** | **6780** | **0.9932** | **4.729** |
| +1 | 6780 | 0.4261 | 2.486 |
| +2 | 6780 | 0.1057 | 1.232 |

Shift current against voltage by a single conversion in either direction and r2
falls from 0.993 to 0.25-0.43. So V and I in these records are paired to better
than one 256 us conversion.

**What this does and does not demonstrate.** It shows V/I skew well under one
256 us conversion. It does **not** demonstrate sub-microsecond simultaneity: the
sample grid cannot see that. That property rests on the ADS131M02's architecture
(two delta-sigma channels sampled together and delivered in one frame, per the
datasheet), which is a datasheet fact and not something these data can confirm or
refute. Also, do not call the high-frequency component of these waveforms
"compression ripple": its frequency has not been measured, and the label implies a
cause (engine compression pulses) that this analysis never tested.

**The queries** (read-only; they need read access to project
`nykujnarummkpzvabcqc`, which a third party does not have. The app's own export
carries the same waveforms on their real `tMs` axis, which is the credential-free
way to repeat this):

```sql
-- per-crank table: OLS on the discharge side and first-difference slope
with p as (select w.seq, e.ord, (e.pt->>1)::float v, (e.pt->>2)::float i
           from waveforms w, jsonb_array_elements(w.points) with ordinality e(pt,ord)
           where w.device_id = '441d644f733a'),
d as (select seq, ord, v, i,
             v - lag(v) over (partition by seq order by ord) dv,
             i - lag(i) over (partition by seq order by ord) di from p),
ols as (select seq, regr_slope(v,i) s, regr_r2(v,i) r2 from p where i < -100 group by seq),
fd  as (select seq, regr_slope(dv,di) s, regr_r2(dv,di) r2 from d where abs(di) > 5 group by seq)
select o.seq, c.r_int*1000 secant, o.s*1000 ols, o.r2 ols_r2, f.s*1000 fd, f.r2 fd_r2
from ols o join fd f using (seq)
join crank_events c on c.seq = o.seq and c.device_id = '441d644f733a' order by o.seq;
```

The lag table uses the same `p` and `d`, with `lag(di, k)` / `lead(di, k)` over
the same window. Note the OLS filter is `i < -100` (the discharge side), not
`abs(i) > 100`: seq 5 contains 35 samples above +100 A (the alternator catching),
which have a different slope and, included, pull that crank's OLS r2 down to
0.947. The 12 recorded cranks are all from one board in one car; this is
evidence for the architecture, not a population statistic.

## 7. What cannot be reproduced, and will not be

- **Provenance of the recorded cranks.** At the time of writing the cloud holds
  223 crank rows and 11,969 sample rows (`select count(*) from crank_events`,
  `select count(*) from samples`; 12 of the crank rows are the 441d644f733a cranks
  above). No row from before app build 38 carries whether the board's current
  channel had been zeroed at the time, or which app build wrote it. Build 38 starts
  recording both, per sync rather than per row: every Config read is pushed to
  `device_calibration` (with `zeroed` and the 0.28 zero/CRC counters), and the sync
  writes `devices.js_build` (`src/lib/sync.ts`; migration 20261001170000, applied
  2026-10-01). A per-row firmware or app-build column is deferred (`OPEN_WORK.md`
  Z4, "Per-row provenance"). For the rows already in the cloud that provenance is
  absent, and it **cannot be reconstructed afterwards**: a zero run tomorrow does not tell you the state of a board last week. Every current and amp-hour figure in
  the existing archive is therefore unqualified, and must be read with the
  warning below.
- **The current channel has never been zeroed on real hardware.** The amplifier's
  worst-case offset through the 100 microhm shunt is +/-200 mA, larger than the
  parasitic draw the board exists to measure, and the coulomb counter integrates it
  into about 8 % of a 64 Ah battery per day of pure drift. No analysis in this
  repository removes that. Treat every amp and amp-hour figure as carrying it until
  `zero` has been run with the vehicle cable off the busbar.
- **Anything that needs the board, a car or an iPhone**: BLE behaviour, flash
  timing, the reset fault, whether a screen renders. Those are Chris's to verify.
