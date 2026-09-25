/**
 * BatteryBuddy device contract — the single normative spec shared by the ESP32
 * firmware and this app. Changing anything here means changing firmware too.
 *
 * Hardware this is written against (BatteryBuddy V1, traced from the KiCad netlist):
 *   MCU   ESP32-WROOM-32E (DevKitC) — WiFi b/g/n + BLE 4.2
 *   ADC   TI ADS131M02 — 2ch, 24-bit, simultaneous-sampling, VSPI
 *           MOSI=GPIO23  MISO=GPIO19  SCLK=GPIO18  CS=GPIO5  DRDY=GPIO4
 *           AIN0 = current  (MAX40056 bidirectional CSA across the shunt)
 *           AIN1 = battery voltage, divider ratio 1/15.30 (R4 14.3k, R5 1.00k)
 *
 * ⚠️ THE RATIO IS 1/15.30 AND THIS COMMENT USED TO SAY ~0.0611, WHICH IS 1/16.36.
 * That number comes from pairing R4 with R6 (931R) instead of with R5. R6 is not
 * part of the divider at all — it matches the source impedance on AIN1N so the
 * two arms of the differential input are balanced, and 931R is simply the
 * nearest E96 value to R4‖R5 = 934.6R. Traced 2026-09-24 from the KiCad
 * netlist: R4 is ERA-8ARW1432V = 14.3k, not the 14k its schematic Value field
 * claims, and R5 is 1.00k. The 0.0611 figure is already compiled into
 * firmware/main/bb_sensors.c, where it reads every voltage 6.93% HIGH.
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
} as const;

/** Advertised local-name prefix. Scan filter falls back to this if the
 *  service UUID is absent from the advertisement (iOS caches aggressively). */
export const ADV_NAME_PREFIX = 'BBUD-';

/**
 * The telemetry packet is 28 bytes, so the link MUST negotiate an ATT MTU of at
 * least 31. iOS negotiates 185 automatically; Android needs an explicit
 * requestMTU(247). If MTU stays at the 23-byte default the device falls back to
 * TELEMETRY_COMPACT (see flags) — the app detects this by payload length.
 */
export const MIN_MTU = 31;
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

/** Telemetry flag bits. */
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
} as const;

export enum Command {
  SetTime = 0x01,        // u32 epoch_s
  ZeroCoulomb = 0x02,    // u16 soc_permille to anchor the integrator to
  ForceOcv = 0x03,       // no arg
  Reboot = 0x04,
  FactoryReset = 0x05,
  StartWifiProv = 0x06,
  SetWifi = 0x07,        // u8 ssidLen, ssid[], u8 pskLen, psk[]
  ClearCranks = 0x08,
  SetStreamRate = 0x09,  // u16 ms  (0 = stop streaming)
  ForgetWifi = 0x0a,
}

export enum BulkOp {
  ListCranks = 0x01,     // u32 sinceSeq
  CrankWaveform = 0x02,  // u32 seq
  Samples = 0x03,        // u32 sinceEpoch, u32 untilEpoch
  Ack = 0x10,            // u16 chunkIndex  (flow control)
  Abort = 0x1f,
}

export enum BulkFrameType {
  Header = 0x01,
  Chunk = 0x02,
  End = 0x03,
  Error = 0xff,
}

export enum WifiState {
  Disabled = 0,
  Provisioning = 1,
  Connecting = 2,
  Connected = 3,
  Failed = 4,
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
} as const;

/** Waveform points stored per crank event. The device samples the crank at full
 *  rate and decimates to this many points, preserving the voltage minimum in
 *  each bucket so the dip survives decimation. */
export const WAVEFORM_POINTS = 256;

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
  /** Capacity of the on-device crank ring buffer. */
  crankCapacity: number;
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
  /** Net charge since the coulomb counter was last anchored, in amp-hours. */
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
  iGainPpm: number;
  iOffsetUa: number;
  flags: number;
}

export interface DeviceStatus {
  wifi: WifiState;
  ssid: string | null;
  rssi: number | null;
  ip: string | null;
  lastErrorCode: number;
  uptimeMs: number;
  freeHeap: number;
}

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
  /** Internal resistance in ohms, computed as ΔV/ΔI from simultaneous samples. */
  rInt: number;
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

/** One row of the device's slow log — written every LOG_INTERVAL_S while awake. */
export interface LogSample {
  epochS: number;
  volts: number;
  amps: number;
  tempC: number;
  soc: number | null;
}

/* ------------------------------------------------------------------ *
 * WiFi (LAN) API — served by the ESP32 once provisioned.
 * mDNS service: _batterybuddy._tcp on port 80, TXT record id=<deviceId>
 * ------------------------------------------------------------------ */

export const MDNS_SERVICE = '_batterybuddy._tcp';
export const HTTP_PORT = 80;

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
