/**
 * BatteryBuddy device contract — the single normative spec shared by the ESP32
 * firmware and this app. Changing anything here means changing firmware too.
 *
 * Hardware this is written against (BatteryBuddy V1, traced from the KiCad netlist):
 *   MCU   ESP32-WROOM-32D on a socketed ESP32-DEVKITC-32D (U3) — WiFi b/g/n + BLE 4.2
 *   ADC   TI ADS131M02 — 2ch, 24-bit, simultaneous-sampling, VSPI
 *           MOSI=GPIO23  MISO=GPIO19  SCLK=GPIO18  CS=GPIO5  DRDY=GPIO4
 *           AIN0 = current  (MAX40056 bidirectional CSA across the shunt)
 *           AIN1 = battery voltage, divider ratio 1/15.00 (R4 14.0k, R5 1.00k)
 *
 * ⚠️ THE RATIO IS 1/15.00, AND THIS COMMENT HAS BEEN WRONG TWICE. First ~0.0611
 * (= 1/16.36), from pairing R4 with R6 (931R) instead of with R5 — R6 is not
 * part of the divider at all, it matches the source impedance on AIN1N so the
 * two arms of the differential input are balanced. Then 1/15.30, from reading
 * R4 as 14.3k off the KiCad schematic on 2026-09-24.
 *
 * R4 IS 14.0k. The BOM that went to the fab says so —
 * releases/v1.0-ordered-2026-09-13/.../BatteryBuddyV1_bom.csv, `R4,0805,1,14k,
 * C2692774`, which is PTFR0805B14K0N9. The 14.3k came from the schematic's
 * *Description* field naming ERA-8ARW1432V, a 1206 part, when 0805 was ordered;
 * R5's old attribution (RNCF1206TKY1K00) has the same tell. Those Description
 * fields are stale across the schematic — R8 and R9 both read "1 kOhms ±0.01%"
 * while being 100k and 15k.
 *
 * ⚠️ Do NOT re-derive 14.3k from R6 again: 14.0k‖1k = 933.3R and 14.3k‖1k =
 * 934.6R, and 931R is the nearest E96 value to BOTH, so it discriminates
 * nothing. The settling measurement is a meter on R4, or the app against a
 * multimeter at the battery.
 *
 * Nothing in the app applies this ratio — the device reports engineering units
 * over the wire — so this is documentation only. It is corrected here because
 * this file calls itself the normative spec, and two firmwares have now derived
 * a wrong constant from it.
 *   TEMP  NXP P3T1755 on I2C — SDA=GPIO21 SCL=GPIO22, addr 0x48 (A0/A1/A2 = GND)
 *
 * Simultaneous V/I sampling is the reason a dV/dI internal-resistance measurement
 * during a crank is valid here and is not on a voltage-only monitor.
 *
 * Byte order is LITTLE-ENDIAN throughout (ESP32 is LE; no swapping either side).
 */

/**
 * The version this app SPEAKS. ⚠️ Devices may speak an older one and must keep
 * working: the crank record grew from 44 to 64 bytes at v2, and DeviceInfo
 * carries the device's own version so the decoder can pick the right layout.
 */
export const CONTRACT_VERSION = 2;
/** The oldest device contract this app can still read. */
export const MIN_CONTRACT_VERSION = 1;

/* ------------------------------------------------------------------ *
 * BLE GATT
 * ------------------------------------------------------------------ */

const B = (n: string) => `b0a7${n}-9e1f-4b3a-8c2d-1f4e5a6b7c8d`;

export const GATT = {
  /** Primary service. Advertised, so the app can filter scans on it. */
  SERVICE: B('0001'),
  /** READ — DeviceInfo. Static for the life of a boot. */
  DEVICE_INFO: B('0002'),
  /** NOTIFY — Telemetry, pushed at the configured stream rate. */
  TELEMETRY: B('0003'),
  /** READ | WRITE — Config (commissioning + calibration). */
  CONFIG: B('0004'),
  /** WRITE — Command. */
  COMMAND: B('0005'),
  /** WRITE — Bulk transfer control (request + flow-control ACKs). */
  BULK_CTRL: B('0006'),
  /** NOTIFY — Bulk transfer data. */
  BULK_DATA: B('0007'),
  /** READ | NOTIFY — Status (WiFi/provisioning state, last error). */
  STATUS: B('0008'),
  /**
   * WRITE — firmware image chunks: u32 offset, then the bytes.
   *
   * ⚠️ WRITE WITH RESPONSE, NOT WITHOUT. Write-without-response is faster and
   * silently lossy; a dropped chunk leaves a gap, the device refuses every
   * later offset, and the transfer stalls at a number the app can only find by
   * polling. With response iOS paces one write per connection event — roughly
   * 16 KB/s, so ~75 s for a 1.2 MB image. Right trade for something whose
   * failure mode is a board in an engine bay.
   *
   * ⚠️ ITS PRESENCE IS THE CAPABILITY CHECK. Firmware before 0.7.0 does not
   * publish this characteristic, so the app discovers whether a board can be
   * updated over the air rather than inferring it from a version number.
   */
  OTA_DATA: B('0009'),
  /** READ | NOTIFY — OTA progress. 12 bytes, see OTA_STATUS_LAYOUT. */
  OTA_STATUS: B('000a'),
  /**
   * READ — the RAW estimator accumulators. SIZE.RAW_STATE bytes today (124;
   * 80/96/104 on older firmware), see RawEstimatorState.
   *
   * ⚠️ ABSENT ON FIRMWARE BEFORE 0.9.0, so a read must be allowed to fail
   * without failing the sync around it. An older board is not broken; it just
   * has nothing to say here.
   */
  RAW_STATE: B('000b'),
  /**
   * READ | NOTIFY — the WiFi uplink's state. SIZE.WIFI_LINK bytes, see
   * WifiLink / decodeWifiLink. Firmware 0.35.0, wifi16 build only.
   *
   * ⚠️ ITS PRESENCE IS THE CAPABILITY CHECK, LIKE OTA_DATA. The 4 MB build
   * (`batterybuddy`, BB_WIFI 0) does not create it - WiFi + TLS does not fit
   * its 1.5 MiB slot - so a board without it has no radio code at all, and the
   * WiFi opcodes would only be logged as "unhandled command". The app sends
   * StartWifiProv / SetWifi / ForgetWifi / SetUplinkToken / WifiTestNow ONLY to
   * a board that publishes this characteristic.
   *
   * The password and the uplink token are never on it, or on any other read:
   * a BLE central can set them, not read them back.
   */
  WIFI: B('000c'),
  /**
   * READ — the networks the BOARD heard on its last scan (StartWifiProv).
   * SIZE.WIFI_SCAN bytes, see WifiScan / decodeWifiScan. Firmware 0.35.0,
   * wifi16 build only. 184 bytes is one ATT read at iOS's MTU of 185.
   */
  WIFI_SCAN: B('000d'),
  /**
   * NOTIFY — the remote console's reply to Command.ConsoleLine. Firmware
   * 0.36.0, both builds. Frames are [seq u8][flags u8][text, 0..128 B]; see
   * ConsoleFlag and device/consoleOut.ts, which reassembles them.
   *
   * ⚠️ ABSENT BEFORE 0.36.0. Monitoring it on an older board fails, and that
   * failure must not fail the connection (bleTransport.startConsoleOut).
   */
  CONSOLE_OUT: B('000e'),
  /**
   * READ - the sleep cycle, 26 bytes (device/sleep.ts). Firmware 0.48.0.
   * ⚠️ ABSENT BEFORE 0.48.0: its presence is the capability check, as GATT.WIFI's is.
   */
  SLEEP: B('000f'),
  /**
   * READ - diagnostics, 110 bytes (device/diag.ts): the newest start, the last
   * drive and the drive in progress. Firmware 0.50.0. Absent before it.
   */
  DIAG: B('0010'),
} as const;

/**
 * CHR_CONSOLE_OUT byte 1 (firmware Ble.cpp pumpConsoleOut). One reply per
 * ConsoleLine, as frames numbered from seq 0; a command that prints nothing
 * still gets exactly one empty LAST frame. TRUNCATED and REFUSED are set on
 * EVERY frame of their reply, not only the last.
 */
export const ConsoleFlag = {
  /** The final frame of this reply. */
  LAST: 0x01,
  /** The output passed the board's 4 KB capture and was cut. */
  TRUNCATED: 0x02,
  /** The board refused the line and never ran it (denylist, malformed, busy). */
  REFUSED: 0x04,
} as const;
/** The most text one CHR_CONSOLE_OUT frame carries. */
export const CONSOLE_OUT_TEXT_MAX = 128;
/** The longest line ConsoleLine sends (RemoteConsole.h kMaxLine); longer is refused, never cut. */
export const CONSOLE_LINE_MAX = 127;

/**
 * The inputs the device's estimates were computed FROM, rather than the
 * estimates.
 *
 * ⚠️ THIS EXISTS SO THE ALGORITHM CAN CHANGE LATER. A state of charge is a
 * conclusion; amp-seconds in and out, the learned gains and the rested voltage
 * behind an anchor are the evidence. Store only the conclusion and no future
 * version of the maths can ever be run over recorded history — which on a
 * project whose deliverable is the algorithm is the wrong way round.
 */
export interface RawEstimatorState {
  /** Packet version. 1 today. */
  version: number;
  /**
   * Is the coulomb counter anchored to a rested voltage? Decoded as byte 1 !==
   * 0, as it always has been; when the decoder is told the firmware is 0.34.0
   * or later it is byte 1 bit 0 (C8: 0.34 sends 0x00 exactly when unanchored,
   * so the two rules agree on every conforming frame). See rawStateMeaning.
   */
  anchored: boolean;

  /* ---- byte 1 bits 1-7: the anchor's kind and age, firmware 0.34.0+ ------ *
   * Allocation 4.1 (B2.6 packs, B1.4 decodes): bit 1 = kind (1 TrueRested 12 h,
   * 0 a 65-minute result OR an anchor restored from NVS after a reboot - C8),
   * bits 2-7 = age code (ANCHOR_AGE). Every firmware before 0.34 writes the
   * bool `anchored` into the whole byte, so it only ever sends 0x00 or 0x01 and
   * its age code is 0 = "not reported": both fields below are then null. They
   * are optional so the simulator and older fixtures need not state them; the
   * decoder always sets them.
   * ----------------------------------------------------------------------- */
  /**
   * RawState byte 1 exactly as sent, for estimator_state.anchor_byte (4.4).
   *
   * ⚠️ ONLY THE DECODER'S OUTPUT IS "AS SENT". withRawStateMeaning rebuilds
   * this byte from the anchor fields when a state was edited after decoding,
   * so its output can carry a byte the board never sent. Persistence of
   * anchor_byte (B1.3 / B3.2) must take it from decodeRawState's result, not
   * from withRawStateMeaning's result on an edited state.
   */
  anchorByte?: number;
  /** null = not reported (older firmware, or unanchored). */
  anchorKind?: AnchorKind | null;
  /**
   * Upper bound on the anchor's age in seconds ("at most"): the board rounds
   * the age UP, so the true age is never above this. null = not reported, or
   * age code 63 ("155 h or more, or the clock cannot say") - never 0.
   */
  anchorAgeMaxS?: number | null;

  /* ---- byte 2: validity flags, firmware 0.28+ ---------------------------- *
   * ⚠️ DECODED VERSION-FREE (lead amendment B02). Every 0.22-0.27 board sends
   * 0 here, and 0.28 initialises the byte with PARK_REST_IS_NET so a 0.28
   * frame is never 0. So byte 2 == 0 means "this firmware does not say", and
   * BOTH booleans below are null for it - the app still records that board's
   * estimator state (Chris's board runs 0.25.0). Anything else is read bit by
   * bit. See RawFlag.
   * ----------------------------------------------------------------------- */
  /** The raw byte, kept for the record. */
  flags: number;
  /**
   * Has the estimator block run at least once with finite volts this boot?
   * false is a virgin struct whose gains and accumulators are initialisers,
   * not measurements; null is firmware that cannot say.
   */
  estimatorsRan: boolean | null;
  /**
   * Is parkRestAs a SIGNED NET integral (0.28+, both signs of quiescent
   * current counted) or the older rectified "discharge passes only" sum, which
   * sensor noise inflates? null = cannot say, which the parasitic maths treats
   * exactly like rectified: an upper bound, never a 'high' verdict.
   */
  parkRestIsNet: boolean | null;
  /**
   * Byte 3: the board's car-state classifier (CarState), so "running, not
   * charging" can be shown by name. 0 (Unknown) decodes as null, which is also
   * what every pre-0.28 board sends.
   */
  carState: number | null;
  /** Amp-seconds INTO the battery since the trip began. */
  tripChgAs: number;
  /** Amp-seconds OUT, kept negative. */
  tripDsgAs: number;
  /** Learned coulombic efficiency per temperature band: <=-10, <=10, <=32, above. */
  gainsChg: number[];
  gainsDsg: number[];
  /** The rested terminal voltage the last anchor used, and its temperature. */
  lastOcvVolts: number | null;
  lastOcvTempC: number | null;
  /** 0 when never anchored, or when the device had no clock at the time. */
  lastOcvEpoch: number;
  lastOcvRestedS: number;
  /** When the device last persisted its estimator state to NVS. */
  stateSavedAt: number;
  /** How many times the board has booted. A jump means it lost power. */
  reboots: number;
  /** The CCA the tracker is scaled from, from commissioning. */
  ratedCca: number | null;
  /**
   * Bytes 73-74: the amp-hours the coulomb counter is actually scaled to -
   * the commissioned Ah, or CCA/10 when none was entered (cross:X-03). The
   * app's own fallback must make the same choice, and this is how it checks.
   * 0 on the wire (every 0.22-0.27 board) is null, not 0 Ah. Percent per
   * amp-second is AS_PER_PERCENT_PER_AH * capacityAh.
   */
  capacityAh: number | null;
  /**
   * Bytes 100-103: esp_get_minimum_free_heap_size() since boot, the low-water
   * mark that a free_heap snapshot cannot show (fw:FW-03). 0 = not reported.
   */
  minFreeHeap: number | null;
  /** Firmware 0.30.0+ (RawFlag.STORE_HEALTH); null from older boards. Optional
   *  so the simulator and older fixtures need not state it. */
  storage?: StorageHealth | null;
  /**
   * Firmware 0.31.0+ (RawFlag.RIN_JUMP): a sharp internal-resistance rise
   * between gated cranks. ⚠️ false IS "NO JUMP REPORTED", NOT "NO JUMP": a
   * 0.28-0.30 board never sets the bit, so only true is evidence of anything.
   * null when byte 2 is 0 (before 0.28). Optional like storage.
   */
  rinJump?: boolean | null;
  /** Firmware 0.33.0+ (RawFlag.TEMP_STUCK); false is "not reported" before 0.33.0. Optional like rinJump. */
  tempStuck?: boolean | null;
  /**
   * Firmware 0.34.0+ (RawFlag.OCV_UNANCHORED): the reading in lastOcv* did NOT
   * re-anchor the counter - its temperature was invalid, or it was a 65-minute
   * result while already anchored. ⚠️ STRICTER THAN rinJump: the decoder never
   * says false unless it was told the firmware reports the bit (0.34.0+), so a
   * clear bit from a board of unknown or older firmware is null. A set bit is
   * true on 0.34.0+ or unknown firmware; on firmware known not to report it,
   * it is null (not evidence). While RAW_FLAG_034_PACKED says the bit is not
   * packed yet, a clear bit is null on 0.34.0+ too. Optional.
   * ⚠️ false MEANS SOMETHING ONLY WHEN lastOcvVolts IS FINITE: it describes the
   * reading in lastOcv*, and with no reading there is nothing it could have
   * anchored. Consumers (B3.2) gate on a finite lastOcvVolts. Firmware 0.34.0
   * (B5.2, amendment C9) restores lastOcv* across a reboot from its OCV
   * snapshot, and a restored reading ALWAYS carries this bit set (it is
   * published, never anchored), with lastOcvEpoch the reading's own, older
   * epoch. Before B5.2 the bit was RAM-only and clear after a reboot (B5.3
   * corrected this comment).
   */
  ocvUnanchored?: boolean | null;
  /**
   * Firmware 0.34.0+ (RawFlag.CURRENT_REFUSED): the plausibility guard has
   * refused current since the last anchor, so the count has holes. Decoded
   * exactly like ocvUnanchored. Optional.
   */
  currentRefused?: boolean | null;

  /* ---- how the last OCV was arrived at, and from what ------------------- *
   * ⚠️ THE METHOD IS PART OF THE MEASUREMENT. An OCV extrapolated from three
   * 20-minute windows and one read after a 12-hour rest are different claims
   * with different errors. Storing the number without saying which makes them
   * indistinguishable later - which is exactly when it matters, because the
   * point of keeping both is measuring one against the other.
   *
   * ⚠️ ABSENT ON FIRMWARE BEFORE 0.11.0, where the packet was 80 bytes rather
   * than 96. Null, not zero: a V0 of zero is a dead short, not a missing
   * reading.
   */
  ocvMethod: OcvMethod;
  ocvV0: number | null;
  ocvV1: number | null;
  ocvV2: number | null;
  /** The extrapolation, kept even once a 12-hour reading supersedes it. */
  ocvExtrapolated: number | null;

  /* ---- the board's OWN rest clock, bytes 92-99 -------------------------- *
   * ⚠️ ABSENT BEFORE FIRMWARE 0.17.0, where the packet was 96 bytes. Null, not
   * zero, because "this board cannot tell me" and "resting for zero seconds"
   * are different answers and the screen says different things about them.
   *
   * ⚠️ THIS IS NOT lastOcvRestedS, which is the rest BEHIND the last reading
   * and is therefore zero until one exists. That made it useless as the one
   * number somebody standing at a parked car wants - how far through the 65
   * minutes the CDR extrapolation needs - and the app was reduced to inferring
   * it from its own timer, which only advances while the phone is connected.
   * ----------------------------------------------------------------------- */
  /** Is the board in Resting right now? */
  resting: boolean | null;
  /** Seconds it has been continuously resting. Zero on leaving rest, and on reboot. */
  restedS: number | null;

  /* ---- the park accumulators, bytes 104-120 ---------------------------- *
   * ⚠️ ABSENT BEFORE FIRMWARE 0.21.0, where the packet was 104 bytes. Null,
   * not zero: "this board cannot tell me how much has been drawn since you
   * parked" and "nothing has been drawn" are opposite answers, and the second
   * one is the reassuring one.
   *
   * ⚠️ THESE ARE INTEGRATED ON THE BOARD, AND THEY HAVE TO BE. The logged
   * sample series quantises current at 0.1 A, so a 200 mA parasitic fault is
   * two counts and a healthy 30 mA draw is zero - every resting sample on
   * 2026-09-27 read exactly 0.00 A. The board sees the real value every pass
   * and integrates in double; reconstructing this from the stored series would
   * be summing rounding error over days.
   *
   * ⚠️ AND THERE ARE TWO, WHICH IS THE POINT. parkAs is everything taken out
   * since the engine stopped, which is what state of charge needs. parkRestAs
   * counts only genuinely quiescent passes, which is what a parasitic fault
   * shows up in - so somebody sitting with the radio on does not read as a
   * fault, and a real fault is not buried inside a large legitimate draw.
   * ---------------------------------------------------------------------- */
  /** Amp-seconds OUT since the engine stopped, negative. Null before 0.21.0. */
  parkAs: number | null;
  /** Seconds since the engine stopped. */
  parkSeconds: number | null;
  /** Amp-seconds OUT during genuinely quiescent passes only, negative. */
  parkRestAs: number | null;
  /** Seconds counted into parkRestAs. */
  parkRestSeconds: number | null;
  /** Is a park in progress? False the moment the engine starts. */
  parkOpen: boolean | null;
}

/** Mirrors ocvw::Method in the firmware. Wire values - never renumber. */
export enum OcvMethod {
  /** Not rested long enough to say anything. Under 65 minutes. */
  None = 0,
  /** The CDR's three-window fit: V0 5-25 min, V1 25-45, V2 45-65. */
  Extrapolated = 1,
  /** Rested 12 hours or more, so the terminal voltage IS the OCV. */
  TrueRested = 2,
  /**
   * The three windows were flat (every step under the fit's minimum) and NOT
   * accelerating, so the 45-65 min terminal voltage is published as-is instead
   * of a fit through noise (cross:X-10, firmware 0.28). A weaker claim than
   * Extrapolated - the consumer caps its confidence - and a different one, so
   * it has its own value rather than borrowing 1.
   */
  SettledTerminal = 3,
}

/** RawEstimatorState byte 2 bits. Mirrors live::kRaw* in the firmware. */
export const RawFlag = {
  ESTIMATORS_RAN: 1 << 0,
  PARK_REST_IS_NET: 1 << 1,
  /** Firmware 0.30.0+: RawState bytes 75, 93-95 and 121 carry StorageHealth. */
  STORE_HEALTH: 1 << 2,
  /**
   * Firmware 0.31.0+ (live::kRawRinJump): the last crank that passed the SOH
   * gate read a temperature-normalised R25 more than 20 % (rintrend::kJumpPct)
   * ABOVE the board's persisted Rin baseline. Latched until the next gated
   * crank and persisted across reboots. Moves no byte: the size of the step is
   * on the console only, because RawState has no spare byte left.
   */
  RIN_JUMP: 1 << 3,
  /**
   * Firmware 0.33.0+ (live::kRawTempStuck, firmware PR #31): the board's own
   * stuck-temperature detector has tripped - no 1-LSB change for 30 min of
   * engine running or 3 h at any time - so it reports no temperature and
   * re-initialises the sensor. Moves no byte. The app's log check
   * (domain/frozenTemp.ts) finds the same fault on older firmware.
   */
  TEMP_STUCK: 1 << 4,
  /**
   * Firmware 0.34.0+ (live::kRawOcvUnanchored, B2.6): the last published OCV
   * reading did not re-anchor the counter (invalid temperature, or a 65-minute
   * result while anchored). Allocation 4.1. Moves no byte.
   */
  OCV_UNANCHORED: 1 << 5,
  /**
   * Firmware 0.34.0+ (B4.7): current has been refused by the plausibility guard
   * since the last anchor. Allocation 4.1. Moves no byte.
   *
   * ⚠️ BIT 7 IS THE LAST FREE BIT IN BYTE 2 and is reserved. The next flag needs
   * a RawState frame growth, app first (rawStateFrameGrowth.test.ts).
   */
  CURRENT_REFUSED: 1 << 6,
} as const;

/**
 * Whether the firmware that reports 0.34.0 actually packs each 0.34 byte-2 bit
 * yet. rawStateMeaning reads a clear bit as false only when this says true.
 *
 * ⚠️ AN INTERIM 0.34.0 BUILD IS NOT THE RELEASED 0.34.0. B1.8 set Version.h to
 * 0.34.0 on feat/accuracy-0.34 (0f61bfe) in batch 1, but OCV_UNANCHORED is
 * packed only from B2.6 and CURRENT_REFUSED only from B4.7. Reading a clear
 * bit from such a board as false would report "current never refused" for a
 * board that cannot say. While a field is false here, 0.34.0+ reads that bit
 * version-free: set = true, clear = null.
 *
 * Flip a field to true in the same change that adds a firmware-emitted
 * RawState vector carrying that bit to __tests__/fixtures/firmware_vectors.json
 * (B2.6 for OCV_UNANCHORED, B4.7 for CURRENT_REFUSED). wireNewFields.test.ts
 * fails if a vector sets a bit this still says is unpacked.
 *
 * Not frozen only so the tests can exercise the released behaviour with
 * jest.replaceProperty; nothing else may write it (it is readonly in TS).
 */
export const RAW_FLAG_034_PACKED: { readonly OCV_UNANCHORED: boolean; readonly CURRENT_REFUSED: boolean } = {
  // Packed since B2.6 (feat/accuracy-0.34): est::ocvAnchorDecision sets
  // kRawOcvUnanchored, and firmware_vectors.json rawStateOcvUnanchored is the
  // firmware's own frame carrying it.
  OCV_UNANCHORED: true,
  // Packed since B4.7 (feat/accuracy-0.34): the tracker's refusals since the
  // anchor (src/CurrentGuard.h) set kRawCurrentRefused, and firmware_vectors.json
  // rawStateCurrentRefused is the firmware's own frame carrying it.
  CURRENT_REFUSED: true,
};

/** RawState byte 1 anchor kind (bit 1), firmware 0.34.0+. */
export type AnchorKind =
  /** Bit 1 set: anchored by a TrueRested (12 h) reading. */
  | 'rested12h'
  /** Bit 1 clear: a 65-minute result, or any anchor restored from NVS after a reboot (C8). */
  | 'rested65orRestored';

/**
 * RawState byte 1 layout from firmware 0.34.0 (allocation 4.1, B2.6 packs it):
 * anchored | kind << 1 | ageCode << 2. Older firmware writes 0 or 1 only.
 */
export const ANCHOR_BYTE = {
  ANCHORED: 1 << 0,
  KIND_TRUE_RESTED: 1 << 1,
  AGE_SHIFT: 2,
  AGE_MASK: 0xfc,
} as const;

/**
 * The six-bit anchor age code (RawState byte 1 bits 2-7). Every code is an
 * UPPER bound. The board rounds the age up; ages an anchor taken this boot
 * from millis() alone, latched at 63 once past 155 h (so the 49.7-day wrap
 * cannot read small); and for a restored anchor widens the wall-clock ends by
 * the RC clock's derived worst case since the last phone sync - the stamp by
 * 10 % (soc::clockAllowanceS), the read by f/(1-f) = 11.1 %
 * (soc::clockAllowanceReadS, firmware B3.6). Within that clock bound the age
 * is not under-reported:
 *   0       not reported (older firmware, or unanchored)
 *   1-31    at most N hours
 *   32-62   at most 31 + 4(N - 31) hours (4-hour steps to 155 h)
 *   63      155 h or more, or the clock cannot support an age claim
 */
export const ANCHOR_AGE = {
  NOT_REPORTED: 0,
  LAST_HOURLY: 31,
  LAST_BOUNDED: 62,
  UNKNOWN: 63,
  /** The bound of code 62, hours. */
  MAX_BOUNDED_H: 155,
} as const;

/** RawState byte 94 (firmware store::SaveResult). */
export enum SaveResult {
  None = 0,
  Ok = 1,
  /** The waveform was not written: not enough free flash. */
  RefusedSpace = 2,
  /** The write itself failed (bad block, short write). */
  WriteFailed = 3,
  /** The waveform saved, its 96-byte summary did not. */
  SummaryRefused = 4,
}

/**
 * The board's own storage health, firmware 0.30.0+ (RawFlag.STORE_HEALTH).
 *
 * ⚠️ WHY THIS EXISTS. From late September every crank on Lukesmobile panicked
 * the board ~10 s later: the flash filled up and esp_littlefs's littlefs
 * crashes instead of reporting it (firmware docs/CRASH_2026-10-01_LFS_NOSPC.md).
 * Nothing on the wire could have said "the board's flash is full", so it was
 * found from a core dump. Blocks are 4 KB; the partition has 224.
 */
export interface StorageHealth {
  /** Free 4 KB blocks now (saturates at 255). */
  freeBlocks: number;
  /** The lowest free count the board has seen since it booted. */
  freeMinBlocks: number;
  /** Waveform slots holding a crank (of 12). */
  wavesStored: number;
  lastSaveResult: SaveResult;
  /** Writes refused for lack of space since boot (saturates at 255). */
  savesRefused: number;
}

/** The partition the board's LittleFS lives on, in 4 KB blocks. */
export const STORAGE_TOTAL_BLOCKS = 224;

/**
 * Amp-seconds per percent of state of charge, per amp-hour of capacity:
 * 1 % of C Ah is C/100 Ah = 36 C As. Soc::k25FromAh(ah) = 36 * ah on the board.
 */
export const AS_PER_PERCENT_PER_AH = 36;

/**
 * Mirrors car::State in the firmware's CarState.h. Wire values (RawState byte
 * 3) - never renumber. Unknown (0) is also what every pre-0.28 board sends.
 */
export enum CarState {
  Unknown = 0,
  Resting = 1,
  ParkedActive = 2,
  KeyOn = 3,
  Cranking = 4,
  Charging = 5,
  RunningNotCharging = 6,
}

export const CAR_STATE_LABEL: Record<CarState, string> = {
  [CarState.Unknown]: 'unknown',
  [CarState.Resting]: 'resting',
  [CarState.ParkedActive]: 'parked, something drawing',
  [CarState.KeyOn]: 'key on, engine off',
  [CarState.Cranking]: 'cranking',
  [CarState.Charging]: 'running, charging',
  [CarState.RunningNotCharging]: 'running, NOT charging',
};

/**
 * Alternator clearly up: the board's car::Thresholds::chargingVolts (CarState.h).
 * The one app copy - trips.ts re-exports it and ocvFit.ts defaults to it.
 * The firmware emits its own value into fixtures/firmware_vectors.json
 * (chargingVolts) and oneConstantPerQuantity.test.ts reads it, so an edit on
 * either side fails that side's suite.
 */
export const CHARGING_VOLTS = 13.2;

/**
 * The telemetry flag bits a 0.28 board derives from its car state - a copy of
 * car::telemetryFlags(State) so the semantics are pinned on this side too and
 * the simulator emits what hardware does (cross:X-05).
 *
 *   ENGINE_RUNNING  Cranking | Charging | RunningNotCharging
 *   CHARGING        Charging only - so ENGINE_RUNNING without it is the
 *                   dead-alternator signature, unreachable on 0.22-0.27 boards
 *                   which set the two together from a voltage threshold
 *   AT_REST         Resting | ParkedActive, and NEVER while cranking
 *   KeyOn           neither
 *   Unknown         the old voltage fallback: > CHARGING_VOLTS -> CHARGING |
 *                   ENGINE_RUNNING, otherwise AT_REST when volts is finite
 *
 * CRANK_IN_PROGRESS, SOC_VALID, SOH_VALID, TIME_SYNCED and CONFIG_VALID are
 * set from other state and are not this function's business.
 */
export function telemetryFlagsForCarState(state: CarState, volts: number | null): number {
  switch (state) {
    case CarState.Resting:
    case CarState.ParkedActive:
      return TFlag.AT_REST;
    case CarState.KeyOn:
      return 0;
    case CarState.Cranking:
    case CarState.RunningNotCharging:
      return TFlag.ENGINE_RUNNING;
    case CarState.Charging:
      return TFlag.ENGINE_RUNNING | TFlag.CHARGING;
    default:
      if (volts == null || !Number.isFinite(volts)) return 0;
      return volts > CHARGING_VOLTS ? TFlag.CHARGING | TFlag.ENGINE_RUNNING : TFlag.AT_REST;
  }
}

/**
 * OTA status packet, 12 bytes.
 *
 * The device's 48-byte error string is deliberately NOT carried: it changes
 * once and this packet is notified throughout a transfer. Byte 10 is its
 * length, so the app can say "it failed, with a reason in the device log"
 * rather than pretending there was none.
 */
export const OTA_STATUS_LAYOUT = {
  SIZE: 12,
  STATE: 0,      // u8, OtaState
  RECEIVED: 2,   // u32
  TOTAL: 6,      // u32
  ERR_LEN: 10,   // u8
} as const;

/** Mirrors ota::State in the firmware's src/Ota.h. Wire values — never renumber. */
export enum OtaState {
  Idle = 0,
  Receiving = 1,
  Verifying = 2,
  /** Verified and armed; the device reboots into the new image. */
  Ready = 3,
  Failed = 4,
}

/** Advertised local-name prefix. Scan filter falls back to this if the
 *  service UUID is absent from the advertisement (iOS caches aggressively). */
export const ADV_NAME_PREFIX = 'BBUD-';

/**
 * The telemetry packet is 28 bytes, so the link MUST negotiate an ATT MTU above
 * the 23-byte default. iOS negotiates 185 automatically; Android needs an
 * explicit requestMTU(247). There is no compact fallback frame on the firmware:
 * a link stuck at 23 bytes delivers runt notifications, which the codec rejects.
 * (A MIN_MTU constant used to sit here; nothing read it - appB:APP-DEAD.)
 */
export const PREFERRED_MTU = 247;

/* ------------------------------------------------------------------ *
 * Enumerations — these integer values are wire values. Never renumber.
 * ------------------------------------------------------------------ */

export enum Chemistry {
  Flooded = 0,
  AGM = 1,
  EFB = 2,
  Gel = 3,
}

export const CHEMISTRY_LABEL: Record<Chemistry, string> = {
  [Chemistry.Flooded]: 'Flooded / wet cell',
  [Chemistry.AGM]: 'AGM',
  [Chemistry.EFB]: 'EFB',
  [Chemistry.Gel]: 'Gel',
};

/**
 * Telemetry flag bits. Mirrors TF_* in the firmware's Ble.cpp.
 *
 * On CHARGING: the firmware sets it from its car-state classifier; the 0.22-0.27
 * voltage fallback used 13.2 V. The app uses CHARGING_VOLTS (13.2 V, above)
 * only: chemistry.ts's separate 13.3 V CHARGING_VOLTAGE, which the simulator
 * used, was deleted in plan B1.6, and oneConstantPerQuantity.test.ts fails if
 * a second charging threshold comes back - cross:APP-01.
 */
export const TFlag = {
  ENGINE_RUNNING: 1 << 0,
  AT_REST: 1 << 1,
  CHARGING: 1 << 2,
  CRANK_IN_PROGRESS: 1 << 3,
  SOC_VALID: 1 << 4,
  SOH_VALID: 1 << 5,
  TIME_SYNCED: 1 << 6,
  CONFIG_VALID: 1 << 7,
} as const;

/** Crank record flag bits. */
export const CFlag = {
  CURRENT_CLIPPED: 1 << 0,
  WAVEFORM_STORED: 1 << 1,
  TEMP_VALID: 1 << 2,
  /** Rest voltage was taken after < REST_MIN_S of quiet, so R_int is soft. */
  REST_UNCERTAIN: 1 << 3,
  /** Engine did not start (extended / repeated crank). */
  NO_START: 1 << 4,
  /**
   * The record was captured after the current-sign fix (firmware
   * kCflagPreSignFix is set on records from BEFORE it, i.e. the bit means
   * "pre-fix" on the board; the app keeps the firmware's bit position and
   * name). Listed so the next free bit is visibly 1 << 6.
   */
  PRE_SIGN_FIX: 1 << 5,
  /**
   * The sampler missed conversions during the capture (DRDY gaps), so the
   * waveform has holes and dV/dI from it is not measurement grade (A12,
   * firmware 0.28). The app's isMeasurementGrade refuses records carrying it.
   */
  SAMPLES_LOST: 1 << 6,
  /**
   * Firmware 0.34.0+ (kCflagRest8h, B4.7; allocated app-first in 4.1): 8 h or
   * more since the engine last ran, with the clock synced. ⚠️ CLEAR IS NOT
   * "RESTED LESS THAN 8 h" - it is also an unsynced clock or a reboot with no
   * stored engine-off time. And before 0.34 the bit is not reported at all:
   * read it through rest8hFromFlags, which is null on an unstamped record.
   */
  REST_8H: 1 << 7,
} as const;

/**
 * Crank flags bits 8-11: CAPTURE_REV (section 4.3), stamped from firmware
 * 0.34.0 (kCaptureRev = 4). 0 = not stamped. Read with captureRevFromFlags.
 * A non-zero revision is also what marks a record as coming from firmware
 * that reports REST_8H and LOST_LOG2, so those bits are self-describing.
 */
export const CFLAG_CAPTURE_REV_SHIFT = 8;
export const CFLAG_CAPTURE_REV_MASK = 0x0f00;
/**
 * Crank flags bits 12-15: LOST_LOG2, firmware 0.34.0+ - 0 if no samples were
 * lost, else min(15, 1 + floor(log2 lost)). Read with lostClassFromFlags.
 */
export const CFLAG_LOST_LOG2_SHIFT = 12;
export const CFLAG_LOST_LOG2_MASK = 0xf000;

/**
 * Crank record bytes 28-31 (r_int, micro-ohms) when the board could not
 * measure a resistance - the current amplifier clipped, or dI was too small.
 *
 * ⚠️ BEFORE THIS SENTINEL THE FIRMWARE SENT 0 FOR "NOT MEASURED". packCrank
 * cast its NaN straight to uint32, which is 0, and a lead-acid battery under a
 * crank never reads 0 ohms - so the app decodes 0 as not measured too, which
 * is what every board flashed before the change still sends. The firmware
 * change (BleWire.h packCrank, branch fix/rint-nan-sentinel, NOT yet on firmware
 * main as of 2026-10-20) writes the identical value. Once it lands, add its
 * emitted record to __tests__/fixtures/firmware_vectors.json.
 */
export const R_INT_NOT_MEASURED = 0xffffffff;

/**
 * A stored or pulled r_int (ohms) as a measurement, or null.
 *
 * ⚠️ THE SENTINEL CAN ARRIVE ALREADY DIVIDED. A phone still on a JS build
 * from before R_INT_NOT_MEASURED decodes it as 0xFFFFFFFF / 1e6 = 4294.97
 * ohm, stores it, and pushes it to the cloud - for as long as a board on the
 * new firmware syncs to that phone before its app updates. So a row is
 * "not measured" when it is NULL, non-finite, <= 0 (the old encoding), or at
 * the sentinel's value in ohms (the firmware saturates real values one
 * micro-ohm below it, so nothing a battery can produce comes near).
 */
export function measuredRInt(ohm: number | null | undefined): number | null {
  if (ohm == null || !Number.isFinite(ohm) || ohm <= 0) return null;
  if (ohm >= (R_INT_NOT_MEASURED - 1) / 1e6) return null;
  return ohm;
}

/**
 * Config byte 28, the calibration provenance flags, as Ble.cpp publishConfig
 * packs them: voltsCalibrated 0x01 | hasZero 0x02 | complete 0x04. Named so the
 * decoder stops carrying them as literals (cross:APP-01, W2-099).
 */
export const CalFlag = {
  VOLTS_CALIBRATED: 1 << 0,
  ZEROED: 1 << 1,
  COMPLETE: 1 << 2,
  /**
   * Firmware 0.34.0+ (B3.6): set only by `cal shunt <ohm> --ref`. Bits 3-5 are
   * meaningful only when Config byte 30 carries AdcFlag.ITC_REPORTED; before
   * that they decode as null, never false (allocation 4.1).
   */
  SHUNT_VERIFIED: 1 << 3,
  /**
   * Firmware 0.34.0+: the stored zero was forced (`zero force`) - EITHER past the amplifier-offset band (the
   * worst-case refusal), OR stored with no usable board temperature (unstamped, so its drift cannot be corrected;
   * B5.2). The two can be told apart only partly: T0 unknown (Config byte 29 = 0x80) beside this bit means the
   * temperature case is possible. The next unforced zero clears it. B5.3 added the second meaning here.
   */
  ZERO_FORCED: 1 << 4,
  /**
   * Firmware 0.34.0+: a measured self-current is stored (`cal self <mA>`) AND
   * P7's path test recorded that it bypasses the shunt (`--bypass`, amendment
   * C15). A value stored without that record leaves this bit clear: until the
   * path is confirmed the self-current is an assumption, and nothing may
   * subtract it (it would double count if the board's ground return runs
   * through the shunt).
   */
  SELF_CURRENT_SET: 1 << 5,
  /**
   * Firmware 0.49.0+: the stored zero was taken automatically from the car's own
   * rest, not by hand with the cable off. ⚠️ THE REST READING WAS SET, SO IT SAYS
   * NOTHING ABOUT THE CAR'S STANDING DRAW: with this bit a parked-draw figure is
   * the draw ABOVE the car's usual, and a healthy car reads about 0.
   */
  ZERO_AUTO: 1 << 6,
  /** Firmware 0.49.0+: the tempco in bytes 36-37 was fitted from rest, not typed in. */
  ITC_AUTO: 1 << 7,
} as const;

/**
 * Config byte 30, the ADC provenance flag byte (firmware 0.28+, fw:FW-08).
 * FIELDS_PRESENT says bytes 31-37 are populated at all; every earlier board
 * sends a zero byte.
 */
export const AdcFlag = {
  CRC_PROVEN: 1 << 0,
  CRC_ENFORCED: 1 << 1,
  /**
   * Firmware 0.34.0+ (B3.6, always set by 0.34): bytes 36-37 (itc) and byte
   * 28 bits 3-5 are meaningful. Read only together with FIELDS_PRESENT.
   */
  ITC_REPORTED: 1 << 2,
  /** Firmware 0.49.0+: automatic zero is switched on (`zero auto on`, the default). Read only with ITC_REPORTED. */
  AUTO_ZERO_ON: 1 << 3,
  /**
   * Firmware 0.49.0+: at the last long rest the car drew MORE than the automatic
   * zero allows (about 60 mA), and the board did NOT absorb it. This is the
   * evidence a parked-draw alert can stand on. Read only with ITC_REPORTED.
   */
  REST_LOAD: 1 << 4,
  FIELDS_PRESENT: 1 << 7,
} as const;

export enum Command {
  SetTime = 0x01,        // u32 epoch_s
  /**
   * u16 soc_permille. Zeroes the board's netAh integral (Sampler.anchorCoulomb).
   * The permille argument is stored by the firmware, never applied - nothing
   * on the board computes SoC from it (Sampler::setSocAnchorPermille).
   */
  ZeroCoulomb = 0x02,
  ForceOcv = 0x03,       // no arg
  Reboot = 0x04,
  /**
   * Declared on both sides; LOGGED, NOT IMPLEMENTED on the board (Ble.cpp has
   * a case that prints "factory reset is not implemented" and does nothing -
   * lead amendment A09). The simulator reboots on it. Wiring socstore::clear()
   * to it is a product decision recorded in OPEN_WORK, not a bug.
   */
  FactoryReset = 0x05,
  /**
   * No argument: the board scans and publishes what it heard on
   * GATT.WIFI_SCAN. Handled by the firmware's wifi16 build from 0.35.0; a 4 MB
   * build still logs it as an unhandled command. The app sends it only when
   * the WIFI characteristic exists.
   */
  StartWifiProv = 0x06,
  /**
   * u8 ssidLen, ssid[], u8 pskLen, psk[] - codec.argSetWifi builds it and
   * refuses what the board would refuse (wifipol::parseSetWifi). Stores the
   * SSID and password, resets the failure count, and tests in 2 s. Handled by
   * the wifi16 build from 0.35.0; still unhandled by 4 MB builds. Sent only
   * when the WIFI characteristic exists.
   *
   * ⚠️ THE PASSWORD TRAVELS IN CLEAR. The GATT server is unauthenticated
   * (CLAUDE.md, D2), so a passive sniffer in range at the moment of setup can
   * read it. The setup screen says so.
   */
  SetWifi = 0x07,
  ClearCranks = 0x08,
  SetStreamRate = 0x09,  // u16 ms  (0 = stop streaming); codec.argStreamRate builds the argument
  /**
   * u32 total_bytes, u32 crc32. Both come from the published release row, so
   * the image is validated against what was PUBLISHED rather than against
   * whatever happened to arrive. The device refuses a size that cannot fit its
   * inactive partition, here rather than after a multi-minute transfer.
   */
  OtaBegin = 0x0a,
  /**
   * No argument. ⚠️ ON SUCCESS THE DEVICE REBOOTS AND THE LINK DROPS — that
   * is the success signal, not a failure. The device notifies OTA_STATUS
   * before restarting, so wait for state Ready before treating a disconnect
   * as completion.
   */
  OtaFinish = 0x0b,
  /** No argument. Nothing to undo — the partial image never left the inactive partition. */
  OtaAbort = 0x0c,
  /**
   * u32 seq. The phone has RECEIVED every crank up to this. Does not authorise
   * anything. Implemented on the board (Store::setAckedSeq, diagnostics only).
   * Sent by store.sync() after a pass that landed the crank list, the history
   * and every wanted trace; SetDurableSeq is still the only one that frees
   * anything.
   */
  SetAckedSeq = 0x0d,
  /**
   * u32 seq. The phone has confirmed the CLOUD holds every crank up to this.
   *
   * ⚠️ THE DEVICE CANNOT SEE SUPABASE — it has no WiFi, and there are two hops.
   * This is the phone vouching for the second one, and it is the only thing
   * that lets the device treat a stored waveform as recoverable. Send it only
   * after a push has actually succeeded, never after a local write.
   *
   * Both watermarks only move forward on the device, so a phone restored from
   * a backup cannot wind them back.
   */
  SetDurableSeq = 0x0e,
  /**
   * ⚠️ THIS WAS 0x0a, WHICH IS OtaBegin. A duplicate value compiles without
   * complaint, so `Command.ForgetWifi` would have written the opcode that
   * STARTS A FIRMWARE TRANSFER, with whatever bytes happened to follow read as
   * its size and CRC. Nothing sent it, so it never fired - but the whole point
   * of an enum is that you cannot make that mistake. Moved to a free opcode.
   *
   * No argument: erase the SSID, the password and the uplink token; radio
   * off. Handled by the wifi16 build from 0.35.0; a 4 MB build still logs it
   * as unhandled. Sent only when the WIFI characteristic exists.
   */
  ForgetWifi = 0x0f,
  /**
   * No argument. Measure the current channel's amplifier offset and store it.
   *
   * ⚠️ THE SHUNT MUST CARRY NO CURRENT, and on a board bolted in-line at the
   * battery terminal that means physically disconnecting the vehicle cable
   * from the busbar - the car's parasitic draw runs through the shunt
   * continuously otherwise. The device REFUSES an offset beyond the
   * amplifier's worst case (~1400 counts) precisely because that is real
   * current, not offset.
   *
   * ⚠️ THE REFUSAL HAS NO RESPONSE CHANNEL. Commands are fire-and-forget, so a
   * caller must re-read Config and check `zeroed` rather than assume the write
   * worked. Typing `zero` on the serial console failed silently for exactly
   * this reason on 2026-09-26 - the explanation went to a log nobody was
   * watching.
   */
  ZeroCurrent = 0x10,
  /**
   * 32 raw bytes (codec.argUplinkToken): the bearer token the board presents
   * to the device-ingest edge function. Minted by the device-uplink-token edge
   * function for (owner, device); only its SHA-256 is kept server side, and
   * minting a new one REVOKES the old. Clears AuthRejected and tests in 2 s.
   * wifi16 build from 0.35.0 only; sent only when the WIFI characteristic exists.
   */
  SetUplinkToken = 0x11,
  /**
   * No argument: one uplink attempt now, even with a phone connected (the
   * setup screen's "Test again"). It still waits for an OTA, a bulk transfer
   * or a crank, and completes with LowMemory rather than waiting on heap.
   * wifi16 build from 0.35.0 only; sent only when the WIFI characteristic exists.
   */
  WifiTestNow = 0x12,
  /*
   * ---- calibration over BLE, firmware 0.36.0+, both builds ----------------
   * The serial console's `cal ...` and `zero force`, for the Developer Mode
   * screen (bench bring-up with no serial cable). Mirrors the firmware's
   * lib/Ble/src/Opcodes.h CMD_CAL_* exactly. Floats are IEEE-754 binary32
   * little-endian, flags one byte 0 or 1, argLen exact - the board refuses
   * anything else (calcmd::parse, CalCmd.h). codec.argCal* build the args.
   *
   * ⚠️ FIRE-AND-FORGET LIKE EVERY OTHER COMMAND. The board's range checks
   * (Calib / AdcSense) refuse silently over BLE; the only way to know whether
   * one took is to re-read Config and compare (developer.tsx). An older board
   * logs these as unhandled and changes nothing.
   */
  /** f32 applied volts (`cal volts <V>`). Trims vGainPpm; sets VOLTS_CALIBRATED. */
  CalVolts = 0x13,
  /** f32 ohms, u8 ref (`cal shunt <ohm> [--ref]`). ref = 1 sets SHUNT_VERIFIED. */
  CalShunt = 0x14,
  /** f32 milliamps, u8 bypass (`cal self <mA> [--bypass]`). Only SELF_CURRENT_SET is read back; 0 clears. */
  CalSelf = 0x15,
  /** f32 counts/degC (`cal itc <n>`), may be negative. Read back as itcCountsPerC (0.1 count resolution). */
  CalItc = 0x16,
  /** No argument (`cal reset`): every calibration back to defaults, in NVS. */
  CalReset = 0x17,
  /**
   * No argument (`zero force`). ⚠️ REVERSES A DELIBERATE CONSOLE-ONLY RULE:
   * until firmware 0.36.0 the forced zero was console-only on purpose (an
   * operator at a serial cable can see the bench; a phone in a car park
   * cannot - Console.cpp). It stores an offset outside the normal band, up to
   * the 2 A / 14000-count ceiling, and sets CalFlag.ZERO_FORCED. ZeroCurrent
   * (0x10) keeps the strict band. Sent only from the hidden Developer Mode.
   */
  ZeroCurrentForce = 0x18,
  /**
   * One console line as typed at the serial prompt: 1-127 printable ASCII
   * bytes (0x20-0x7E), no CR/LF/NUL/tab; argLen is its length. Firmware 0.36.0.
   * The board runs it through Console's own dispatch and replies on
   * GATT.CONSOLE_OUT. codec.argConsoleLine builds it and refuses what the
   * board would refuse - never truncating, because a cut line could be a
   * different command.
   *
   * ⚠️ THE BOARD, NOT THE APP, IS THE SAFETY BOUNDARY. `crash erase`,
   * `zero force` and the bulk exports (`log csv`, `crank csv`, `crank dump`)
   * are refused there (RemoteConsole.h) and come back REFUSED. ONE AT A TIME:
   * a line sent while a reply is in flight can be answered "busy" and not run.
   */
  ConsoleLine = 0x19,
  /**
   * No argument. Firmware 0.37.0, both builds (CMD_ZERO_CURRENT_NO_TEMP):
   * ZeroCurrent (0x10) with ONE refusal waived - the missing board
   * temperature - for a board whose sensor is absent or not answering. With
   * no usable temperature the zero is stored unstamped (zeroTempC null) with
   * ZERO_FORCED set, as `zero force` does for that case; WITH one it stamps
   * exactly as 0x10 and is not forced. ⚠️ THE OFFSET BAND IS NOT WAIVED: an
   * offset outside it is refused exactly as by 0x10 (calpol::ZeroMode::AllowNoTemp).
   */
  ZeroCurrentNoTemp = 0x1a,
  /**
   * No argument. Firmware 0.38.0, both builds (CMD_ZERO_CURRENT_BENCH_OVERRIDE):
   * stores whatever the current channel reads as the zero with BOTH the offset
   * band AND `zero force`'s 2 A / 14000-count ceiling waived - no plausibility
   * check at all; refused only with the ADC offline. ALWAYS sets ZERO_FORCED;
   * stamps the board temperature when there is one, unstamped otherwise.
   *
   * ⚠️ A NEW OPCODE, NOT 0x18 REVIVED. 0x18 stays retired and refused. On
   * 2026-10-25 Chris kept `zero force` console-only (an operator at a serial
   * cable can see the bench; a phone cannot, and an app UI gate does not stop
   * any other central in range). On 2026-10-26 he reversed that, knowingly,
   * for ONE case: a bench board with no shunt fitted on H1/H2, whose floating
   * input reads near the rail (-1147 A apparent on 0.37.0) where no check is
   * meaningful. The zero it stores is bogus once a shunt is fitted. Config
   * carries zeroCounts as i16 (BleWire.h clamps), so such a zero reads back as
   * -32768 or 32767. Sent only from the hidden Developer Mode.
   *
   * ⚠️ ZEROS COALESCE ON THE BOARD: a 0x10, 0x1a and 0x1b written before one
   * loop pass run ONCE, as the widest asked for (Ble.cpp) - so a plain zero
   * from anywhere that lands with a bench override is a bench override.
   */
  ZeroCurrentBenchOverride = 0x1b,
  /**
   * f32 applied degC (`cal temp <degC>`), firmware 0.39.0 (CMD_CAL_TEMP,
   * firmware branch cc/20261026-104810-58a9-cal-temp; an older board logs it as
   * unhandled). Corrects the BOARD TEMPERATURE SENSOR's own reading - not the
   * current channel's drift slope, which is CalItc (`cal itc`). A plain
   * additive offset, no gain: the board stores offset = applied - its own
   * un-offset median reading and adds it to every later reading, live
   * telemetry included. It REFUSES (silently, over BLE) an applied value
   * outside -45..85 degC, a stuck or offline sensor, a fresh read off the
   * median, or an offset over 10 degC (TempSense::calibrateTemp,
   * Calib::setTempOffsetC). The stored zero's T0 is rebased with the offset,
   * so the current zero does not move. `cal reset` clears it.
   *
   * ⚠️ NO CONFIG FIELD CARRIES THE OFFSET (a firmware scope decision, to keep
   * the wire format unchanged). Only calibratedAt moves, which says something
   * was stored and nothing about the value; the correction itself shows in
   * Telemetry.tempC. Fire-and-forget like every calibration opcode.
   */
  CalTemp = 0x1c,
  /**
   * The automatic sleep settings, 7 bytes (sleep.argSleepConfig). Firmware
   * 0.48.0. ONLY to a board that publishes GATT.SLEEP. The board ignores the
   * whole command if any field is out of range and sends no reply: read
   * GATT.SLEEP back and compare.
   */
  SetSleepConfig = 0x1d,
  /**
   * No argument. Firmware 0.48.0. The link drops about 1.5 s later if the board
   * accepts it; if it is still up after 5 s, it was refused.
   */
  SleepNow = 0x1e,
}

export enum BulkOp {
  ListCranks = 0x01,     // u32 sinceSeq
  CrankWaveform = 0x02,  // u32 seq
  Samples = 0x03,        // u32 sinceEpoch, u32 untilEpoch
  /**
   * RESERVED. The firmware discards it (`if (op == BULK_ACK) return;`) and the
   * app no longer sends it - the device paces itself. Kept in the enum so the
   * value cannot be reassigned to something the board WOULD act on. Its
   * argument width on the wire is u32 like every bulk argument, not u16.
   */
  Ack = 0x10,
  /**
   * Cancel the transfer in progress. Honoured by 0.25.0+ (sets g_bulk_cancel);
   * a harmless no-op on 0.22. The app sends it ONLY when it abandons a
   * transfer, never on success - an Abort after a completed transfer would
   * cancel the board's NEXT one.
   */
  Abort = 0x1f,
}

export enum BulkFrameType {
  Header = 0x01,
  Chunk = 0x02,
  End = 0x03,
  Error = 0xff,
}

/**
 * Status byte 1. ⚠️ NOT THE WiFi UPLINK'S STATE. Every firmware sends 0 here,
 * the wifi16 build included (plan 3.4): its radio is duty-cycled, "off" most
 * of the time, and this old Disabled/Connected enum would describe it wrongly.
 * The uplink's state is WifiLinkState, on GATT.WIFI.
 */
export enum WifiState {
  Disabled = 0,
  Provisioning = 1,
  Connecting = 2,
  Connected = 3,
  Failed = 4,
}

/* ------------------------------------------------------------------ *
 * WiFi uplink (firmware 0.35.0, wifi16 build only) - GATT.WIFI and
 * GATT.WIFI_SCAN. Every value below is pinned by the firmware's
 * src/WifiPolicy.h (wifipol::State / Result / Hold) and
 * lib/Ble/src/BleWire.h (WLF_*, kVariantWifi16, kScan*), and by the
 * firmware-emitted goldens wifiLinkOk / wifiLinkUnconfigured / wifiScan3
 * in __tests__/fixtures/firmware_vectors.json.
 * ------------------------------------------------------------------ */

/** CHR_WIFI byte 0. decodeWifiLink refuses any other version rather than guess its layout. */
export const WIFI_LINK_VERSION = 1;
/** CHR_WIFI_SCAN byte 0. */
export const WIFI_SCAN_VERSION = 1;

/** CHR_WIFI byte 1: which image the board runs. Only wifi16 exists; a 4 MB build has no CHR_WIFI at all. */
export const WifiVariant = {
  /** `batterybuddy_wifi16`: 16 MB module, 2 x 3 MiB app slots, publishes to `<channel>-wifi16`. */
  WIFI16: 1,
} as const;

/** CHR_WIFI byte 2 (wifipol::State). */
export enum WifiLinkState {
  /** No SSID, or no uplink token: the app's setup screen has not run (or ForgetWifi did). */
  Unconfigured = 0,
  /** Configured; radio off; the next attempt is scheduled (nextAttemptInS). */
  Idle = 1,
  /** A scan the app asked for (StartWifiProv). */
  Scanning = 2,
  /** Associating / DHCP. */
  Connecting = 3,
  /** DNS, TLS, HTTP. */
  Uploading = 4,
  /** An attempt is due but something holds it - `hold` says what. */
  Held = 5,
  /** The server refused the stored token: run setup in the app again. */
  AuthRejected = 6,
}

/** CHR_WIFI byte 3 (wifipol::Result): how the LAST attempt this boot ended. */
export enum UplinkResult {
  None = 0,
  Ok = 1,
  NoSsid = 2,
  AuthFail = 3,
  ConnectTimeout = 4,
  DnsFail = 5,
  TlsFail = 6,
  /** A non-2xx answer other than 401/403; lastHttp carries it. */
  HttpError = 7,
  Timeout = 8,
  /** Refused before the radio went on: not enough free heap. */
  LowMemory = 9,
  /** 401/403: the token is unknown or revoked. */
  TokenRejected = 10,
  /** A phone connected, a crank started, or an OTA began mid-attempt. Not counted as a failure for backoff. */
  Aborted = 11,
}

/** CHR_WIFI byte 46 (wifipol::Hold), in the order the firmware checks them. */
export enum UplinkHold {
  None = 0,
  Ble = 1,
  Ota = 2,
  Crank = 3,
  LowBattery = 4,
  LowMemory = 5,
  Bulk = 6,
}

/** CHR_WIFI byte 4 (BleWire.h WLF_*). */
export const WifiLinkFlag = {
  SSID_SET: 1 << 0,
  TOKEN_SET: 1 << 1,
  /** The app asked for an attempt (SetWifi, SetUplinkToken, WifiTestNow) and it has not finished. */
  TEST_PENDING: 1 << 2,
  /** GATT.WIFI_SCAN holds a finished scan. */
  SCAN_READY: 1 << 3,
  /** The radio is associated right now. */
  ASSOCIATED: 1 << 4,
  /** Always set: this image carries the uplink. */
  UPLINK_BUILD: 1 << 5,
} as const;

/** CHR_WIFI_SCAN byte 1. */
export enum WifiScanState {
  Never = 0,
  Scanning = 1,
  Done = 2,
  Failed = 3,
}

/**
 * ESP-IDF's wifi_auth_mode_t, verbatim, as CHR_WIFI_SCAN carries it. 0 is an
 * open network; everything else needs a password (or, for WPA2-Enterprise,
 * a login this board cannot do).
 */
export const WIFI_AUTH_LABEL: Record<number, string> = {
  0: 'open',
  1: 'WEP',
  2: 'WPA',
  3: 'WPA2',
  4: 'WPA/WPA2',
  5: 'WPA2-Enterprise',
  6: 'WPA3',
  7: 'WPA2/WPA3',
  8: 'WAPI',
};
/** wifi_auth_mode_t WIFI_AUTH_WPA2_ENTERPRISE: needs a username, which SetWifi cannot carry. */
export const WIFI_AUTH_ENTERPRISE = 5;

/** CHR_WIFI, decoded. Ages and the next attempt are null when the board says "not this boot" / "none". */
export interface WifiLink {
  version: number;
  /** WifiVariant; 1 = wifi16. */
  variant: number;
  state: WifiLinkState;
  result: UplinkResult;
  /** Byte 4 as sent; the booleans below are its bits (WifiLinkFlag). */
  flags: number;
  ssidSet: boolean;
  tokenSet: boolean;
  testPending: boolean;
  scanReady: boolean;
  associated: boolean;
  uplinkBuild: boolean;
  /** dBm of the last association; null when the board sent 0 (none this boot). */
  rssi: number | null;
  /** The last HTTP status the server answered; null when 0 (no answer this boot). */
  lastHttp: number | null;
  /** Seconds since the last attempt / last success; null at 0xFFFFFFFF ("not this boot"). */
  lastAttemptAgeS: number | null;
  lastSuccessAgeS: number | null;
  /** Attempts that succeeded / failed THIS BOOT - a reboot zeroes both. */
  okCount: number;
  failCount: number;
  consecutiveFails: number;
  /** Seconds to the next scheduled attempt; 0 = due now; null at 0xFFFF (none scheduled). */
  nextAttemptInS: number | null;
  /** IPv4 of the last association, dotted; null when 0. */
  ip: string | null;
  /**
   * Bytes in the RUNNING app slot - the largest OTA image this board can take
   * (3 MiB on wifi16). 0 = not reported: no size limit is applied on it.
   */
  appSlotBytes: number;
  /** Free heap when the last attempt started, and the lowest seen during it; null at 0 (no attempt this boot). */
  heapBefore: number | null;
  heapMin: number | null;
  /** Radio-on time of the last attempt, deciseconds. */
  lastDurationDs: number;
  hold: UplinkHold;
  /** The stored SSID, UTF-8 decoded; '' when none. */
  ssid: string;
}

/** One network the board heard. */
export interface WifiScanEntry {
  rssi: number;
  /** wifi_auth_mode_t (WIFI_AUTH_LABEL). */
  auth: number;
  ssid: string;
}

/** CHR_WIFI_SCAN, decoded. */
export interface WifiScan {
  version: number;
  state: WifiScanState;
  /** Entries packed in the frame (networks.length when the frame is well formed). */
  count: number;
  /** Named networks the board saw after de-duplication; may exceed count when 184 bytes could not hold them all. */
  seen: number;
  /** Strongest first, one per SSID, hidden networks left out (the board's order). */
  networks: WifiScanEntry[];
}

/* ------------------------------------------------------------------ *
 * Wire struct sizes — asserted by the codec's unit tests.
 * ------------------------------------------------------------------ */

export const SIZE = {
  DEVICE_INFO: 32,
  TELEMETRY: 28,
  CONFIG: 40,
  STATUS: 40,
  /** v1 wire record — no v_max, no i_max, no phase times. */
  CRANK_RECORD_V1: 44,
  /** v2 onward. See decodeCrankEvent. */
  CRANK_RECORD: 64,
  /** u16 v_mv + i16 i_da */
  WAVEFORM_SAMPLE: 4,
  /** u32 epoch + u16 v_cv + i16 i_da + i16 t_cc + u16 soc */
  LOG_SAMPLE: 12,
  /**
   * RawEstimatorState as firmware 0.21.0+ sends it. ⚠️ THE CRC IS SEALED AT
   * SIZE-2 AND MOVES WITH THE FRAME, so the app build that understands a new
   * length must reach phones BEFORE the firmware that emits it is flashed -
   * see __tests__/rawStateFrameGrowth.test.ts.
   */
  RAW_STATE: 124,
  /** CHR_WIFI, wifi16 builds (0.35.0+). CRC at 82-83. */
  WIFI_LINK: 84,
  /** CHR_WIFI_SCAN, wifi16 builds (0.35.0+). Entries end by byte 181; CRC at 182-183. */
  WIFI_SCAN: 184,
} as const;

/**
 * The older RawState lengths decodeRawState still accepts: 80 before firmware
 * 0.11.0, 96 before 0.17.0, 104 before 0.21.0. A board on any of them is not
 * broken - it has less to say - and every field it does carry keeps its offset.
 */
export const RAW_STATE_LEGACY: readonly number[] = [80, 96, 104];

/**
 * Waveform points per crank in the SIMULATOR ONLY. The firmware stores 8192
 * points (kWaveformPoints) at one ADC conversion per point and halves the
 * bucket width when that fills, so a real record's point count is whatever the
 * crank needed - see CrankEvent.bucketMs. This constant sizes synthetic traces
 * in simEngine.ts and nothing on the wire depends on it (cross:APP-01, W2-092).
 */
export const WAVEFORM_POINTS = 256;

/**
 * Waveforms the board keeps on flash: kMaxCranksOnDisk = 12 in the firmware's
 * Store.h. This is the RETRIEVABLE depth - a trace not collected before twelve
 * more cranks is overwritten - and it is distinct from DeviceInfo.crankCapacity,
 * which is the RAM summary ring (kCrankCapacity = 8) and keeps that meaning so
 * older firmware stays correct. 512 crank summaries also exist on flash and are
 * served by firmware 0.28+ (FW-02); they are not advertised here until the app
 * reads them.
 */
export const DEVICE_WAVEFORM_SLOTS = 12;

/* ------------------------------------------------------------------ *
 * Decoded shapes — what the rest of the app actually consumes.
 * Every transport (BLE, WiFi, simulator) produces exactly these.
 * ------------------------------------------------------------------ */

export interface DeviceInfo {
  contractVersion: number;
  /** 6-byte device id, rendered as 12 hex chars. Derived from the ESP32 MAC. */
  deviceId: string;
  firmware: string;   // "1.2.3"
  hardware: string;   // "V1"
  /** Max simultaneous-sample rate the firmware is configured for, Hz. */
  sampleRateHz: number;
  /**
   * Slots in the device's RAM summary ring (kCrankCapacity = 8), NOT how many
   * starts it remembers: twelve waveforms (DEVICE_WAVEFORM_SLOTS) and 512
   * summaries live on flash. Byte 14 keeps this meaning for older firmware.
   */
  crankCapacity: number;
  /**
   * SPI flash on the module, in MB. 0 on firmware before 0.19.0.
   *
   * ⚠️ IT DECIDES WHETHER WiFi IS POSSIBLE AT ALL. The image with WiFi + TLS
   * measures 1,887,965 B (1.80 MiB) against the 1.5 MiB (1,572,864 B) slot,
   * so a 4 MB module cannot carry it with dual OTA. The module is SOCKETED
   * (U3 is an ESP32-DEVKITC-32D on two 19-pin headers), so this can change
   * without touching the PCB - which makes it worth reporting rather than
   * assuming.
   *
   * ⚠️ 16 MB MEANS THE MODULE COULD CARRY WiFi, NOT THAT THIS FIRMWARE DOES.
   * Only the `batterybuddy_wifi16` build (0.35.0+, flashed over USB once)
   * has the radio code, and it says so by publishing GATT.WIFI. The 4 MB
   * build runs on a 16 MB module too, with no WiFi at all.
   */
  flashMb: number;
  /**
   * Why the board last reset, as it worked out at boot (bytes 16-29, firmware
   * 0.29.0+). null when byte 17 bit0 is clear - every firmware before 0.29
   * sends zeros there - which means "this firmware does not say", never "no
   * reset". Optional so a hand-built DeviceInfo (the simulator, a test) need
   * not carry one; the decoder always sets it.
   */
  lastReset?: LastReset | null;
}

/**
 * DeviceInfo byte 17: what the crash report contains. The values are the
 * firmware's crash::kFlag* (src/CrashReport.h), pinned one by one in
 * __tests__/crashReport.test.ts against the firmware's own JSON.
 */
export const CrashFlag = {
  /** Always set from 0.29.0. Clear = older firmware, the other 13 bytes are not a report. */
  PRESENT: 0x01,
  /** esp_core_dump_get_summary() succeeded, so excPc is real. */
  CORE_SUMMARY_OK: 0x02,
  /** The phases, bulk op and deciseconds describe THIS death. */
  CRUMBS_VALID: 0x04,
  STARVED_LOOP: 0x08,
  STARVED_SAMPLER: 0x10,
  /** Neither of ours starved: IDLE0, reported by elimination. */
  STARVED_IDLE0: 0x20,
  /** A core dump exists but this reset writes none: it is from an EARLIER crash. */
  COREDUMP_STALE: 0x40,
  WAS_CONNECTED: 0x80,
} as const;

/** DeviceInfo bytes 16-29: the board's own account of its last reset. */
export interface LastReset {
  /** esp_reset_reason() this boot (byte 16); null for 0 (ESP_RST_UNKNOWN). */
  resetReason: number | null;
  /** Byte 17 as sent; the booleans below are its bits. */
  flags: number;
  coreSummaryOk: boolean;
  crumbsValid: boolean;
  starvedLoop: boolean;
  starvedSampler: boolean;
  starvedIdle0: boolean;
  coredumpStale: boolean;
  wasConnected: boolean;
  /** crash::LoopPhase / BlePhase / SamplerPhase (bytes 18-20); names in domain/crashReport.ts. */
  loopPhase: number;
  blePhase: number;
  samplerPhase: number;
  /** BulkOp in flight at death (byte 21), 0 = none. */
  bulkOp: number;
  /** The core dump's exception PC (bytes 22-25), null when 0 (no summary). */
  excPc: number | null;
  /**
   * Seconds from the last connect / the last bulk request to death (bytes
   * 26-29 are deciseconds). null at 0xFFFF: not connected, or no request this
   * session. 0xFFFE is saturation, so 6553.4 s means "at least".
   */
  sinceConnectS: number | null;
  sinceBulkS: number | null;
}

export interface Telemetry {
  /** Device monotonic uptime in ms. Survives nothing; see TFlag.TIME_SYNCED. */
  uptimeMs: number;
  /** V, or null when the device has no voltage reading (no ADC attached). */
  volts: number | null;
  /** A, signed: + = INTO the battery. null when there is no reading. */
  amps: number | null;
  /** °C, or null when the device has no temperature reading. */
  tempC: number | null;
  /** 0..1, or null when the device says its estimate is not yet valid. */
  soc: number | null;
  soh: number | null;
  /**
   * Net charge in amp-hours since boot or the last ZeroCoulomb command - NOT
   * reset by an OCV anchor (the firmware's g_net_as is only written by
   * Sampler.anchorCoulomb, which only CMD_ZERO_COULOMB calls).
   */
  netAh: number;
  crankCount: number;
  flags: number;
  /** Wall-clock stamped by the phone on receipt. */
  receivedAt: number;
}

export interface DeviceConfig {
  chemistry: Chemistry;
  ratedCca: number;         // A
  ratedAh: number;          // Ah (C20)
  reserveCapacityMin: number;
  installedAt: number | null;  // epoch seconds, null if uncommissioned
  shuntMicroOhm: number;
  /** Calibration trims, applied by firmware before it reports engineering units. */
  vGainPpm: number;
  vOffsetUv: number;

  /* ---- calibration provenance, bytes 24-29 ------------------------------ *
   * ⚠️ THE DECODER READ iGainPpm AND iOffsetUa FROM HERE AND THEY HAVE NOT
   * BEEN AT THESE OFFSETS SINCE THE FIRMWARE GAINED PROVENANCE. Nothing
   * consumed them, so nothing looked wrong - the packet simply carried two
   * numbers the app misread and one fact it needed and never saw.
   *
   * That fact is `zeroed`. The current channel's amplifier offset is +/-20 uV
   * worst case, which through a 100 uOhm shunt is +/-200 mA - larger than the
   * entire parasitic draw the board exists to measure. Integrated by the
   * coulomb counter that is ~0.3% of a 64 Ah battery per hour, or 8% a day of
   * pure drift. A board that has never been zeroed produces a state of charge
   * that looks completely reasonable and is accumulating error the whole time.
   * ----------------------------------------------------------------------- */
  /** Epoch seconds of the last bench calibration. 0 = never. */
  calibratedAt: number;
  /** Voltage has been measured against a meter rather than assumed. */
  voltsCalibrated: boolean;
  /** ⚠️ The current channel has been zeroed. Coulomb counting is unreliable without it. */
  zeroed: boolean;
  /** Both of the above. What commissioning should gate on. */
  calibrationComplete: boolean;
  /**
   * Board temperature when the zero was taken; the offset drifts from it -
   * datasheet ~5 mA/degC; measured 9.4-11.0 mA/degC across the two boards'
   * headline fits, the range firmware BleWire.h states: the Falcon 9.4
   * (qualitative) and 733a 11.0 (r 0.95, 269 parked hours; its other fits
   * span 10.0-12.0 mA/degC with a slope CI of 10.2-11.8 - the within-rest
   * fits reach 11.2-12.0, and the offset band (provenance.ts, bands.ts) uses
   * 1.2 uV/degC = 12 mA/degC at 100 uOhm as its upper end - DATA_REVIEW
   * 2.3 and OCV_PREDICTOR_AND_COULOMB_2026-10-20). Byte 29 as int8; -128 (0x80) is
   * "unknown" and decodes null.
   * ⚠️ 0.22-0.27 boards clamp a NaN zero temperature to 127, not 0x80, so a
   * reading of 127 C from one of them is the sentinel the firmware got wrong;
   * 0.28 writes 0x80 and clamps real values to -127..127.
   */
  zeroTempC: number | null;

  /* ---- ADC provenance, bytes 30-37, firmware 0.28+ (fw:FW-08) ------------ *
   * Byte 30 is a flag byte whose bit 7 says the rest are populated; every
   * earlier board sends zeros here, so without bit 7 the fields below are null
   * rather than a confident "0 reinits, 0 bad frames".
   * ----------------------------------------------------------------------- */
  /** Byte 30 bit 7. False on every board before 0.28. */
  adcFlagsPresent: boolean;
  /** Byte 30 bit 0: the ADS131M02's frame CRC was proven against real frames. */
  crcProven: boolean | null;
  /** Byte 30 bit 1: the firmware is enforcing that CRC on every frame. */
  crcEnforced: boolean | null;
  /** Byte 31: ADC re-initialisations since boot (the zero-frames watchdog), saturating. */
  reinits: number | null;
  /** Bytes 32-33: frames rejected by CRC since boot, saturating. */
  crcBad: number | null;
  /** Bytes 34-35: the current-channel zero in ADC counts (Calib.currentZeroCounts), int16. */
  zeroCounts: number | null;

  /* ---- calibration provenance, firmware 0.34.0+ (B3.6, allocation 4.1) ---- *
   * ⚠️ ALL NULL UNLESS BYTE 30 CARRIES BOTH FIELDS_PRESENT AND ITC_REPORTED.
   * Before 0.34 bytes 36-37 are zero and byte 28 bits 3-5 are clear, and
   * "itc 0, shunt not verified" would be a confident claim about a board that
   * said nothing. Optional so hand-built configs (the simulator, tests) need
   * not state them; decodeConfig always sets them.
   * ----------------------------------------------------------------------- */
  /**
   * Bytes 36-37: the current-offset temperature coefficient, int16 in units of
   * 0.1 count/degC, decoded to counts/degC. 0.0 when reported means "no itc set"
   * (`cal itc 0`); see itcApplied. These are the last Config spare bytes.
   */
  itcCountsPerC?: number | null;
  /** Byte 28 bit 3 (CalFlag.SHUNT_VERIFIED). */
  shuntVerified?: boolean | null;
  /** Byte 28 bit 4 (CalFlag.ZERO_FORCED). */
  zeroForced?: boolean | null;
  /** Byte 28 bit 5 (CalFlag.SELF_CURRENT_SET). */
  selfCurrentSet?: boolean | null;
  /** Byte 28 bit 6 (CalFlag.ZERO_AUTO), firmware 0.49.0+. false on 0.34-0.48, null before 0.34. */
  zeroAuto?: boolean | null;
  /** Byte 28 bit 7 (CalFlag.ITC_AUTO). */
  itcAuto?: boolean | null;
  /** Byte 30 bit 3 (AdcFlag.AUTO_ZERO_ON). */
  autoZeroOn?: boolean | null;
  /** Byte 30 bit 4 (AdcFlag.REST_LOAD). */
  restLoad?: boolean | null;
}

/**
 * Is the board correcting its current zero for temperature? Only when itc is
 * reported AND non-zero AND a zero stamp exists (zeroed, with a known zero
 * temperature) - B3.6's refusal "the app never assumes itc is applied unless
 * itc != 0 and a zero stamp exists". Never true for a board that did not say.
 */
export function itcApplied(c: Pick<DeviceConfig, 'itcCountsPerC' | 'zeroed' | 'zeroTempC'>): boolean {
  return c.itcCountsPerC != null && Number.isFinite(c.itcCountsPerC) && c.itcCountsPerC !== 0
    && c.zeroed === true && c.zeroTempC != null;
}

/**
 * ⚠️ STATUS BYTES 1-27 ARE RETIRED WiFi FIELDS - never fill them with WiFi
 * state; WiFi is on GATT.WIFI. Every firmware sends wifi 0, rssi 0, ssidLen 0
 * and ip 0 (still decoded below), and bytes 4-23 - the old ssid[20] - carry the
 * firmware 0.47.0 extension when ssidLen is 0 (BleWire.h packStatus).
 */
export interface DeviceStatus {
  wifi: WifiState;
  ssid: string | null;
  rssi: number | null;
  ip: string | null;
  /**
   * Bytes 28-29: esp_reset_reason() of the running boot, on firmware >= 0.26.0.
   * 0 = not reported (and ESP_RST_UNKNOWN); 1 POWERON is a normal power-up;
   * 4 PANIC, 5 INT_WDT, 6 TASK_WDT, 7 WDT and 9 BROWNOUT are faults. The name
   * is historical - it was a WiFi error slot - and src/domain/resetReason.ts
   * owns the mapping to words (lead amendment A18).
   */
  lastErrorCode: number;
  uptimeMs: number;
  freeHeap: number;

  /* ---- bytes 4-23, firmware 0.47.0+ (OPEN_WORK E45 F2) -------------------- *
   * ⚠️ NULL UNLESS BYTE 4 CARRIES StatusFlag.EXT_PRESENT AND ssidLen (byte 3)
   * IS 0. The bytes were ssid[20]; every firmware sent zeros there, so a
   * board that did not say must read "not reported", never "trim 0" or
   * "0 rows dropped". Optional so hand-built statuses (the simulator, tests)
   * need not state them; decodeStatus always sets them.
   * ----------------------------------------------------------------------- */
  /**
   * Byte 5: the board's `cal temp` trim, degC ADDED to the P3T1755 reading
   * before ANY consumer sees it (Calib.tempOffsetC), int8 in 0.1 degC. Every
   * temperature the board reports already includes it. 0 when reported means
   * "no trim". No Config byte was free for it.
   */
  tempTrimC?: number | null;
  /**
   * Bytes 6-7: boots since the last accepted SetTime that started on a clock no
   * phone set, this one included (firmware NVS count). The held log rows of all
   * but the newest were lost to a reset or power loss before a phone connected.
   */
  unsyncedBoots?: number | null;
  /**
   * Bytes 8-11: heap_caps_get_largest_free_block, sampled by the board only
   * while parked, at most once a minute (so it can be minutes old); null until
   * the first parked sample of the boot. Free heap minus this is fragmentation.
   */
  largestFreeBlock?: number | null;
  /** Bytes 12-15: esp_get_minimum_free_heap_size() since boot (RawState 100-103 holds the same, read at another moment). */
  minFreeHeap?: number | null;
  /** Bytes 16-17: log rows restamped from uptime at this boot's first SetTime (firmware PreSync.h). */
  preSyncRestamped?: number | null;
  /** Bytes 18-19: log rows thinned or unstampable before that SetTime - NOT kept by the board. */
  preSyncDropped?: number | null;
  /** Byte 4 bit 3: rows are being held right now, waiting for this boot's first SetTime. */
  preSyncHolding?: boolean | null;
}

/**
 * Status byte 4 (firmware 0.47.0+): which of bytes 5-23 mean something.
 * Mirrors SF_* in the firmware's lib/Ble/src/BleWire.h.
 */
export const StatusFlag = {
  /** Byte 4 is a flag byte; every earlier firmware sends 0x00. */
  EXT_PRESENT: 1 << 7,
  /** Byte 5. */
  TEMP_TRIM: 1 << 0,
  /** Bytes 12-15. */
  HEAP_MIN: 1 << 1,
  /** Bytes 16-19. */
  PRESYNC: 1 << 2,
  PRESYNC_HOLDING: 1 << 3,
  /** Bytes 8-11 (a parked sample exists this boot). */
  LARGEST_BLOCK: 1 << 4,
  /** Bytes 6-7. */
  UNSYNCED_BOOTS: 1 << 5,
} as const;

export interface CrankEvent {
  seq: number;
  uptimeMs: number;
  /** Epoch seconds. 0/null when the device had no time sync at capture; the app
   *  reconciles these against the uptime delta at sync time. */
  epochS: number | null;
  vRest: number;      // V, immediately before the crank
  vMin: number;       // V, lowest point of the dip
  iPeak: number;      // A, most-negative current (reported as a negative number)
  durationMs: number;
  /**
   * Internal resistance in ohms, computed as ΔV/ΔI from simultaneous samples.
   * Null when the board could not measure one (R_INT_NOT_MEASURED on the wire).
   */
  rInt: number | null;
  /**
   * APP-ONLY, never on the wire: the log shows the board's temperature reading
   * frozen at this crank's value (domain/frozenTemp.ts), so tempC is not a
   * measurement and measurementRefusal refuses the crank ('temp-frozen').
   * Set by lib/tempHealth.ts markFrozenTemps; absent everywhere else.
   */
  tempFrozen?: boolean;
  /** Device's own CCA estimate. The app recomputes this too and prefers its own. */
  ccaEst: number;
  tempC: number | null;
  sampleCount: number;
  /**
   * Milliseconds per stored waveform point — FRACTIONAL, because the device
   * stores one point per ADC conversion (256 µs) by default, so the common
   * value is 0.256 rather than a whole number. It doubles each time the 8192
   * point buffer fills, so a crank under 2.1 s is captured with no decimation
   * at all and a longer one is halved in resolution rather than truncated.
   *
   * On the wire this is byte 40 in units of 64 µs, not milliseconds — see
   * decodeCrankEvent. null from firmware that predates the field.
   */
  bucketMs: number | null;
  /** Highest voltage in the record — the alternator, once the engine caught. null on a v1 device. */
  vMax: number | null;
  /** Most POSITIVE current: the peak charge. null on a v1 device. */
  iMax: number | null;
  /**
   * The current from the SAME conversion that produced vMin.
   *
   * ⚠️ THIS, NOT iPeak, IS THE DENOMINATOR OF A HONEST dV/dI. iPeak is the
   * largest draw at whatever instant it happened; dividing this dip's voltage
   * by that instant's current is not a resistance of anything. null on v1.
   */
  iAtVmin: number | null;
  /** ms from the trigger to each phase. NEGATIVE is legal — the fall begins before the detector fires. null on v1. */
  tVminMs: number | null;
  tIpeakMs: number | null;
  /** ms to the voltage returning near rest, or null if it never did / v1 device. */
  tRecoverMs: number | null;
  /** ms to the current reversing — the engine catching. null means it never did, or v1. */
  tCatchMs: number | null;
  /**
   * How many leading waveform points were captured BEFORE the trigger fired.
   * The detector recognises a crank by an 80 ms average falling below a 3 s
   * average, so it cannot fire until the event is already ~80 ms old; the
   * device keeps a rolling history and puts it in front of the record. These
   * points carry negative tMs and are where the true resting voltage is.
   */
  prePoints: number;
  flags: number;
}

export interface WaveformPoint {
  /** ms from the start of the crank record. */
  tMs: number;
  volts: number;
  amps: number;
}

/**
 * One row of the device's slow log — written every LOG_INTERVAL_S while awake.
 * 12 bytes on the wire and on flash: u32 epoch, u16 millivolts, i16 deci-amps,
 * i16 centi-degrees, u16 permille SOC (0xffff = not computed).
 */
export interface LogSample {
  epochS: number;
  volts: number;
  /**
   * Amps, from a DECI-AMP field: the LSB is 100 mA (cross:X-09, D7). A 200 mA
   * parasitic fault is two counts and a healthy 30 mA draw is zero, so this
   * series is NOT where parasitic draw is measured - the board integrates that
   * in double (RawEstimatorState.parkRestAs). Rounded to nearest on the board.
   */
  amps: number;
  /**
   * Degrees C, or null when the board had no temperature sensor answering:
   * firmware 0.28+ writes INT16_MIN (-32768) for that, the same sentinel
   * telemetry uses. ⚠️ 0.22-0.27 BOARDS WRITE 0 INSTEAD, which cannot be told
   * from a real 0.00 C; the decoder keeps it as 0 rather than guess.
   */
  tempC: number | null;
  soc: number | null;
}

/* ------------------------------------------------------------------ *
 * WiFi (LAN) API — a design sketch, not a shipped surface, and NOT what the
 * wifi16 build does: that board posts snapshots OUT to Supabase (GATT.WIFI,
 * device_live) and serves nothing on the LAN. Nothing in the app reads these
 * routes. MDNS_SERVICE and HTTP_PORT were deleted as dead exports
 * (appB:APP-DEAD); the route table stays as the record of the old plan.
 * ------------------------------------------------------------------ */

export const HTTP = {
  info: '/api/info',
  telemetry: '/api/telemetry',
  config: '/api/config',
  cranks: '/api/cranks',
  waveform: (seq: number) => `/api/cranks/${seq}/waveform`,
  samples: '/api/samples',
  command: '/api/command',
  wsTelemetry: '/ws/telemetry',
} as const;
