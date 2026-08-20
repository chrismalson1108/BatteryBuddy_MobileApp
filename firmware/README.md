# BatteryBuddy firmware

ESP-IDF firmware for the BatteryBuddy V1 board. Implements the device contract
in `main/bb_contract.h`, which is the same normative spec as the app's
`src/device/contract.ts`.

## Build and flash

```bash
./build.sh flash
```

That builds, flashes over USB, and opens the serial monitor. `./build.sh` alone
just builds. Requires ESP-IDF v5.4.x (already installed at `~/esp/v5.4.1`).

> The script exists because ESP-IDF derives its Python venv name from whatever
> `python3` resolves to. This machine's venv was built for Python 3.9 and system
> Python is now 3.14, so plain `export.sh` fails with "virtual environment not
> found. Please run the install script". The script points `IDF_PYTHON_ENV_PATH`
> at the venv that exists. **You do not need to reinstall ESP-IDF.**

## You can flash this to a bare DevKitC right now

With no sensor board attached, `CONFIG_BB_SIMULATE_SENSORS` (on by default) makes
the firmware synthesise a plausible battery — including a crank event every two
minutes. The phone app will find it, connect, read device info and config,
stream live telemetry, and pull crank records over the bulk channel.

**That is the point: it proves the entire phone↔device link before the PCB is
populated.** Attach the real board and the same firmware switches to real
measurements with no code change — it detects the ADS131M02 on SPI and logs
which mode it is in at boot.

Turn the option off (`idf.py menuconfig` → BatteryBuddy) for a production build.
A device that invents readings when its ADC is missing is worse than one that
reports nothing.

## Pin map

Traced from the KiCad netlist, not assumed:

| Signal | GPIO | Part |
|---|---|---|
| SPI MOSI / MISO / SCLK / CS | 23 / 19 / 18 / 5 | ADS131M02 (VSPI) |
| ADC DRDY | 4 | ADS131M02 data-ready interrupt |
| ADC CLKIN | 25 | LEDC output → R13 → ADS131M02 |
| I²C SDA / SCL | 21 / 22 | P3T1755 @ 0x48 |

ADC channel 0 is **current** (MAX40056 across the shunt); channel 1 is **battery
voltage** (precision divider).

## Layout

| File | |
|---|---|
| `bb_contract.h` | The wire contract. Packed structs, `_Static_assert` on every size and offset. |
| `bb_crc.c` | CRC-16/CCITT-FALSE, table-driven. |
| `bb_state.c` | Config in NVS, crank ring buffer, slow log, live telemetry. No radio, no sensors. |
| `bb_ble.c` | NimBLE GATT server, command dispatch, chunked bulk transfer. |
| `bb_sensors.c` | ADS131M02 + P3T1755 drivers, sampling loop, crank detection. |
| `main.c` | Wires the three together. |

The split is deliberate: `bb_ble.c` never reads a sensor and `bb_sensors.c` never
touches a characteristic, so the radio and the sampling loop cannot block each
other.

## The contract is verified against the app, without hardware

`test/gen_vectors.c` emits golden byte vectors from these very structs.
`__tests__/contractVectors.test.ts` in the app encodes the same values with the
TypeScript codec and asserts identical bytes.

```bash
cd test && cc -I../main -o gen_vectors gen_vectors.c ../main/bb_crc.c && ./gen_vectors
cd ../.. && npm test
```

Compiling `gen_vectors.c` also runs every `_Static_assert` in the header, so a
size or offset drift fails at the compiler before it can reach a phone. If you
change the contract on one side and not the other, a test goes red instead of
the app connecting successfully to real hardware and rendering nonsense.

## What is not implemented yet

- **WiFi provisioning.** `BB_CMD_SET_WIFI` is accepted, logged, and reports
  `BB_WIFI_FAILED` so the app's flow can be walked end to end. The WiFi path
  itself is next.
- **SoC on-device.** The firmware reports voltage, current, temperature and the
  raw coulomb count; the app does the OCV/coulomb fusion. `soh_permille` is
  always 0 — the device does not guess at health.
- **Deep sleep / duty cycling.** See `docs/HARDWARE_FINDINGS.md`: as built, the
  board draws ~15 mA continuously, which is most of a 60 Ah battery's usable
  reserve over a 30-day park. The one-line win available today is commanding the
  ADS131M02 to STANDBY before sleeping.

## Two hardware caveats that live in this code

1. **The current zero is calibration data, never a constant.** It comes from
   `config.i_offset_ua` in NVS. The MAX40056's REF divider sits on the
   1.65–1.75 V switching threshold, so which reference a given unit picks is a
   per-unit, per-temperature accident worth roughly 75 A of apparent offset.
2. **CLKIN is 8.000 MHz, not the 8.192 MHz the datasheet assumes.** LEDC cannot
   synthesise 8.192 cleanly from an 80 MHz APB. Derived rates are scaled, but a
   timebase error is a permanent amp-hour error — scope CLKIN during bring-up
   and fit a MEMS oscillator before trusting coulomb counting.
