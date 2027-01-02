/**
 * Wire codec for the BatteryBuddy device contract.
 *
 * Every multi-byte field is little-endian. Every struct ends with a CRC-16/CCITT
 * (poly 0x1021, init 0xFFFF) over all preceding bytes — a mismatched CRC almost
 * always means the firmware and the app are built against different contract
 * versions, so we throw loudly rather than rendering plausible garbage.
 */

import {
  Command,
  CONTRACT_VERSION,
  MIN_CONTRACT_VERSION,
  AdcFlag,
  CFlag,
  CFLAG_CAPTURE_REV_MASK,
  CFLAG_CAPTURE_REV_SHIFT,
  CFLAG_LOST_LOG2_MASK,
  CFLAG_LOST_LOG2_SHIFT,
  CalFlag,
  Chemistry,
  RAW_STATE_LEGACY,
  SIZE,
  StatusFlag,
  TFlag,
  WifiState,
  type CrankEvent,
  type DeviceConfig,
  type DeviceInfo,
  type LastReset,
  CrashFlag,
  type DeviceStatus,
  type LogSample,
  type Telemetry,
  type WaveformPoint,
  OTA_STATUS_LAYOUT,
  type RawEstimatorState,
  OcvMethod,
  RawFlag,
  R_INT_NOT_MEASURED,
  SaveResult,
  WIFI_LINK_VERSION,
  WIFI_SCAN_VERSION,
  WifiLinkFlag,
  type UplinkHold,
  type UplinkResult,
  type WifiLink,
  type WifiLinkState,
  type WifiScan,
  type WifiScanEntry,
  type WifiScanState,
} from './contract';
import { accuracyRawFields, encodeAnchorByte } from '../domain/rawState';

/* ----------------------------- CRC-16/CCITT ----------------------------- */

const CRC_TABLE = (() => {
  const t = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i << 8;
    for (let b = 0; b < 8; b++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
    t[i] = c;
  }
  return t;
})();

export function crc16(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let crc = 0xffff;
  for (let i = start; i < end; i++) crc = ((crc << 8) ^ CRC_TABLE[((crc >> 8) ^ bytes[i]) & 0xff]) & 0xffff;
  return crc;
}

export class ContractError extends Error {
  constructor(what: string, detail: string) {
    super(`${what}: ${detail}`);
    this.name = 'ContractError';
  }
}

function checkFrame(name: string, bytes: Uint8Array, expected: number): DataView {
  if (bytes.length < expected) {
    throw new ContractError(name, `expected ${expected} bytes, got ${bytes.length}. Firmware/app contract mismatch?`);
  }
  const want = crc16(bytes, 0, expected - 2);
  const got = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(expected - 2, true);
  if (want !== got) {
    throw new ContractError(name, `CRC mismatch (computed 0x${want.toString(16)}, frame says 0x${got.toString(16)})`);
  }
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function seal(buf: Uint8Array): Uint8Array {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  dv.setUint16(buf.length - 2, crc16(buf, 0, buf.length - 2), true);
  return buf;
}

/* ------------------------------- base64 --------------------------------- */
/* react-native-ble-plx hands characteristic values over as base64 strings, and
 * neither atob nor Buffer is reliably present in a bare RN runtime. */

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_REV = (() => {
  const r = new Int16Array(256).fill(-1);
  for (let i = 0; i < B64.length; i++) r[B64.charCodeAt(i)] = i;
  return r;
})();

export function base64ToBytes(b64: string): Uint8Array {
  let clean = 0;
  for (let i = 0; i < b64.length; i++) if (B64_REV[b64.charCodeAt(i)] >= 0) clean++;
  const out = new Uint8Array((clean * 3) >> 2);
  let acc = 0, bits = 0, o = 0;
  for (let i = 0; i < b64.length; i++) {
    const v = B64_REV[b64.charCodeAt(i)];
    if (v < 0) continue;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) { bits -= 8; out[o++] = (acc >> bits) & 0xff; }
  }
  return out.subarray(0, o);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let s = '', i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    s += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
  }
  const rem = bytes.length - i;
  if (rem === 1) {
    const n = bytes[i] << 16;
    s += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + '==';
  } else if (rem === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    s += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + '=';
  }
  return s;
}

/* ----------------------------- DeviceInfo ------------------------------- */

export function decodeDeviceInfo(bytes: Uint8Array): DeviceInfo {
  const dv = checkFrame('DeviceInfo', bytes, SIZE.DEVICE_INFO);
  const id: string[] = [];
  for (let i = 0; i < 6; i++) id.push(bytes[6 + i].toString(16).padStart(2, '0'));
  return {
    contractVersion: dv.getUint8(0),
    hardware: `V${dv.getUint8(1)}`,
    firmware: `${dv.getUint8(2)}.${dv.getUint8(3)}.${dv.getUint8(4)}`,
    deviceId: id.join(''),
    sampleRateHz: dv.getUint16(12, true),
    crankCapacity: dv.getUint16(14, true),
    // 0 means "this firmware does not say", not "no flash".
    flashMb: dv.getUint8(5),
    lastReset: decodeLastReset(dv),
  };
}

/** 0xFFFF on the wire: not connected at death, or no bulk request this session. */
const DS_UNKNOWN = 0xffff;

/**
 * Bytes 16-29, the crash report (firmware 0.29.0, src/CrashReport.h).
 *
 * ⚠️ BYTE 17 BIT0 IS THE ONLY THING THAT SAYS THESE BYTES ARE A REPORT. Every
 * firmware before 0.29 sends zeros at 16-29, and the firmware sets PRESENT
 * unconditionally from 0.29, so a clear bit0 is "this board does not say" -
 * whatever else the bytes hold. Decoding the zeros instead would report every
 * 0.25.0 boot as "reset reason unknown, stuck in Idle / None / Top", which is
 * a plausible diagnosis built from nothing.
 */
function decodeLastReset(dv: DataView): LastReset | null {
  const flags = dv.getUint8(17);
  if (!(flags & CrashFlag.PRESENT)) return null;
  const pc = dv.getUint32(22, true);
  const ds = (o: number) => {
    const v = dv.getUint16(o, true);
    return v === DS_UNKNOWN ? null : v / 10;
  };
  return {
    resetReason: dv.getUint8(16) || null,
    flags,
    coreSummaryOk: !!(flags & CrashFlag.CORE_SUMMARY_OK),
    crumbsValid: !!(flags & CrashFlag.CRUMBS_VALID),
    starvedLoop: !!(flags & CrashFlag.STARVED_LOOP),
    starvedSampler: !!(flags & CrashFlag.STARVED_SAMPLER),
    starvedIdle0: !!(flags & CrashFlag.STARVED_IDLE0),
    coredumpStale: !!(flags & CrashFlag.COREDUMP_STALE),
    wasConnected: !!(flags & CrashFlag.WAS_CONNECTED),
    loopPhase: dv.getUint8(18),
    blePhase: dv.getUint8(19),
    samplerPhase: dv.getUint8(20),
    bulkOp: dv.getUint8(21),
    excPc: pc === 0 ? null : pc,
    sinceConnectS: ds(26),
    sinceBulkS: ds(28),
  };
}

function encodeLastReset(dv: DataView, r: LastReset): void {
  const ds = (s: number | null) =>
    s == null ? DS_UNKNOWN : Math.min(0xfffe, Math.max(0, Math.round(s * 10)));
  dv.setUint8(16, r.resetReason ?? 0);
  // `flags` is the wire byte; PRESENT is forced so a report always reads back as one.
  dv.setUint8(17, (r.flags | CrashFlag.PRESENT) & 0xff);
  dv.setUint8(18, r.loopPhase);
  dv.setUint8(19, r.blePhase);
  dv.setUint8(20, r.samplerPhase);
  dv.setUint8(21, r.bulkOp);
  dv.setUint32(22, r.excPc ?? 0, true);
  dv.setUint16(26, ds(r.sinceConnectS), true);
  dv.setUint16(28, ds(r.sinceBulkS), true);
}

export function encodeDeviceInfo(v: DeviceInfo): Uint8Array {
  const b = new Uint8Array(SIZE.DEVICE_INFO);
  const dv = new DataView(b.buffer);
  const [maj, min, pat] = v.firmware.split('.').map(Number);
  dv.setUint8(0, v.contractVersion);
  dv.setUint8(1, Number(v.hardware.replace(/\D/g, '')) || 1);
  dv.setUint8(2, maj || 0); dv.setUint8(3, min || 0); dv.setUint8(4, pat || 0);
  for (let i = 0; i < 6; i++) b[6 + i] = parseInt(v.deviceId.substr(i * 2, 2), 16) || 0;
  dv.setUint8(5, v.flashMb ?? 0);
  dv.setUint16(12, v.sampleRateHz, true);
  dv.setUint16(14, v.crankCapacity, true);
  // No report -> bytes 16-29 stay zero, exactly what firmware before 0.29 sends.
  if (v.lastReset) encodeLastReset(dv, v.lastReset);
  return seal(b);
}

/* ------------------------------ Telemetry ------------------------------- */

/** INT32_MIN is the wire's "not measured" for a micro-unit field: the encoder
 *  saturates real readings at ±2147483000, so this value is unreachable. */
const NOT_MEASURED = -2147483648;
const micro = (v: number) => (v === NOT_MEASURED ? null : v / 1e6);
/** Crank r_int, an unsigned micro-ohm field: R_INT_NOT_MEASURED, and the 0 older firmware sent instead, are null. */
const rIntFromWire = (raw: number) => (raw === R_INT_NOT_MEASURED || raw === 0 ? null : raw / 1e6);

export function decodeTelemetry(bytes: Uint8Array, receivedAt = Date.now()): Telemetry {
  const dv = checkFrame('Telemetry', bytes, SIZE.TELEMETRY);
  const ver = dv.getUint8(0);
  // ⚠️ A RANGE, NOT AN EQUALITY. Bumping CONTRACT_VERSION to 2 for the longer
  // crank record would otherwise make every telemetry frame from a v1 board
  // throw - the app would connect, read DeviceInfo, and then show nothing at
  // all because of a field it does not even use here.
  if (ver < MIN_CONTRACT_VERSION || ver > CONTRACT_VERSION) {
    throw new ContractError('Telemetry', `contract v${ver} from device, app speaks v${MIN_CONTRACT_VERSION}-${CONTRACT_VERSION}`);
  }
  const flags = dv.getUint8(1);
  const socRaw = dv.getUint16(16, true);
  const sohRaw = dv.getUint16(18, true);
  return {
    uptimeMs: dv.getUint32(2, true),
    // ⚠️ null, NOT 0. INT32_MIN is the device's "no reading" - with no ADC
    // attached it used to send 0, and a battery monitor showing 0.000 V reads
    // as a dead battery rather than as a missing sensor.
    volts: micro(dv.getInt32(6, true)),
    amps: micro(dv.getInt32(10, true)),
    // ⚠️ INT16_MIN IS "NO SENSOR", NOT -327.68 °C. The firmware sends it when
    // TempSense does not answer - a bench dev kit, or a failed P3T1755 - and
    // the comment beside that line in Ble.cpp asserts "the app maps it to
    // null". It did not: volts and amps got the sentinel treatment and
    // temperature was left as a bare read, so a missing sensor arrived as a
    // real freezing reading. The health maths normalises resistance BY
    // temperature, so that is not a cosmetic wrong number - it silently
    // rewrites the battery's health.
    tempC: dv.getInt16(14, true) === -32768 ? null : dv.getInt16(14, true) / 100,
    soc: flags & TFlag.SOC_VALID ? socRaw / 1000 : null,
    soh: flags & TFlag.SOH_VALID ? sohRaw / 1000 : null,
    netAh: dv.getInt32(20, true) / 1000,
    crankCount: dv.getUint16(24, true),
    flags,
    receivedAt,
  };
}

// ⚠️ `version` EXISTS SO THE v1 GOLDEN VECTORS STAY BYTE-FOR-BYTE
// ASSERTIONS. The contract moved to v2 for the longer crank record, and
// without this every vector test would have had to be weakened to a
// round-trip - losing the one check that this encoder agrees with the
// firmware rather than merely with itself.
export function encodeTelemetry(t: Telemetry, version = CONTRACT_VERSION): Uint8Array {
  const b = new Uint8Array(SIZE.TELEMETRY);
  const dv = new DataView(b.buffer);
  dv.setUint8(0, version);
  dv.setUint8(1, t.flags);
  dv.setUint32(2, t.uptimeMs >>> 0, true);
  dv.setInt32(6, t.volts == null ? NOT_MEASURED : Math.round(t.volts * 1e6), true);
  dv.setInt32(10, t.amps == null ? NOT_MEASURED : Math.round(t.amps * 1e6), true);
  dv.setInt16(14, t.tempC == null ? -32768 : Math.round(t.tempC * 100), true);
  dv.setUint16(16, Math.round((t.soc ?? 0) * 1000), true);
  dv.setUint16(18, Math.round((t.soh ?? 0) * 1000), true);
  dv.setInt32(20, Math.round(t.netAh * 1000), true);
  dv.setUint16(24, t.crankCount, true);
  return seal(b);
}

/* -------------------------------- Config -------------------------------- */

export function decodeConfig(bytes: Uint8Array): DeviceConfig {
  const dv = checkFrame('Config', bytes, SIZE.CONFIG);
  const installed = dv.getUint32(8, true);
  // ⚠️ BYTE 30 BIT 7 SAYS WHETHER 31-37 MEAN ANYTHING. Every board before 0.28
  // sends zeros there, and "0 re-inits, 0 bad frames, CRC not proven" would be
  // a confident claim about a board that said nothing (fw:FW-08).
  const adc = dv.getUint8(30);
  const adcPresent = (adc & AdcFlag.FIELDS_PRESENT) !== 0;
  // ⚠️ BYTE 30 BIT 2 (ITC_REPORTED, firmware 0.34.0+) SAYS WHETHER 36-37 AND
  // BYTE 28 BITS 3-5 MEAN ANYTHING. Before 0.34 they are zero, and "itc 0,
  // shunt not verified, no forced zero" would be a confident claim about a
  // board that said nothing. Read only together with bit 7, which says byte 30
  // is a flag byte at all - stricter than bit 2 alone, never looser.
  const itcReported = adcPresent && (adc & AdcFlag.ITC_REPORTED) !== 0;
  const cal = dv.getUint8(28);
  return {
    // ⚠️ THE RAW BYTE, NOT A CORRECTED ONE. A value outside 0-3 is kept as it
    // arrived; the consumer validates with isChemistry() and says "chemistry
    // unknown". Substituting Flooded here would make a corrupt byte produce a
    // plausible state of charge (appB:APP-CHEM item 3, as the lane has it).
    chemistry: dv.getUint8(1) as Chemistry,
    ratedCca: dv.getUint16(2, true),
    ratedAh: dv.getUint16(4, true),
    reserveCapacityMin: dv.getUint16(6, true),
    installedAt: installed === 0 ? null : installed,
    shuntMicroOhm: dv.getUint32(12, true),
    vGainPpm: dv.getInt32(16, true),
    vOffsetUv: dv.getInt32(20, true),
    // ⚠️ 24-29 ARE PROVENANCE, NOT CURRENT TRIMS. This read iGainPpm at 24 and
    // iOffsetUa at 28 for as long as the firmware has written calibratedAt and
    // a flag byte there. Nothing consumed them, so the drift was silent.
    calibratedAt: dv.getUint32(24, true),
    voltsCalibrated: (dv.getUint8(28) & CalFlag.VOLTS_CALIBRATED) !== 0,
    zeroed: (dv.getUint8(28) & CalFlag.ZEROED) !== 0,
    calibrationComplete: (dv.getUint8(28) & CalFlag.COMPLETE) !== 0,
    // A zero taken with a dead temperature sensor stores -128 as "unknown";
    // reporting that as a real -128 degC would make every drift estimate wild.
    zeroTempC: dv.getInt8(29) === -128 ? null : dv.getInt8(29),
    adcFlagsPresent: adcPresent,
    crcProven: adcPresent ? (adc & AdcFlag.CRC_PROVEN) !== 0 : null,
    crcEnforced: adcPresent ? (adc & AdcFlag.CRC_ENFORCED) !== 0 : null,
    reinits: adcPresent ? dv.getUint8(31) : null,
    crcBad: adcPresent ? dv.getUint16(32, true) : null,
    zeroCounts: adcPresent ? dv.getInt16(34, true) : null,
    // int16 little-endian in 0.1 count/degC: byte 36 = 0x02, byte 37 = 0x03 is 770 -> 77.0 (C33).
    itcCountsPerC: itcReported ? dv.getInt16(36, true) / 10 : null,
    shuntVerified: itcReported ? (cal & CalFlag.SHUNT_VERIFIED) !== 0 : null,
    zeroForced: itcReported ? (cal & CalFlag.ZERO_FORCED) !== 0 : null,
    selfCurrentSet: itcReported ? (cal & CalFlag.SELF_CURRENT_SET) !== 0 : null,
    // Firmware 0.49.0 (automatic zero): four bits that were spare and 0 until then.
    zeroAuto: itcReported ? (cal & CalFlag.ZERO_AUTO) !== 0 : null,
    itcAuto: itcReported ? (cal & CalFlag.ITC_AUTO) !== 0 : null,
    autoZeroOn: itcReported ? (adc & AdcFlag.AUTO_ZERO_ON) !== 0 : null,
    restLoad: itcReported ? (adc & AdcFlag.REST_LOAD) !== 0 : null,
  };
}

// ⚠️ `version` EXISTS SO THE v1 GOLDEN VECTORS STAY BYTE-FOR-BYTE
// ASSERTIONS. The contract moved to v2 for the longer crank record, and
// without this every vector test would have had to be weakened to a
// round-trip - losing the one check that this encoder agrees with the
// firmware rather than merely with itself.
export function encodeConfig(c: DeviceConfig, version = CONTRACT_VERSION): Uint8Array {
  const b = new Uint8Array(SIZE.CONFIG);
  const dv = new DataView(b.buffer);
  dv.setUint8(0, version);
  dv.setUint8(1, c.chemistry);
  dv.setUint16(2, c.ratedCca, true);
  dv.setUint16(4, c.ratedAh, true);
  dv.setUint16(6, c.reserveCapacityMin, true);
  dv.setUint32(8, c.installedAt ?? 0, true);
  dv.setUint32(12, c.shuntMicroOhm, true);
  dv.setInt32(16, c.vGainPpm, true);
  dv.setInt32(20, c.vOffsetUv, true);
  // ⚠️ 24-37 ARE READ-ONLY PROVENANCE AND ARE SENT AS ZERO. The firmware
  // deliberately ignores everything past the nameplate on a write - "the
  // device is the authority on its own calibration, the app on the battery's
  // nameplate" (ConfigCallbacks) - so echoing the values back would be
  // pretending to set something that cannot be set from here. That includes
  // the 0.28 ADC provenance at 30-37: bit 7 of byte 30 stays clear.
  dv.setUint32(24, 0, true);
  dv.setUint8(28, 0);
  dv.setUint8(29, 0);
  dv.setUint16(30, 0, true);
  dv.setUint16(32, 0, true);
  dv.setUint32(34, 0, true);
  return seal(b);
}

/* -------------------------------- Status -------------------------------- */

export function decodeStatus(bytes: Uint8Array): DeviceStatus {
  const dv = checkFrame('Status', bytes, SIZE.STATUS);
  const ssidLen = Math.min(dv.getUint8(3), 20);
  let ssid = '';
  for (let i = 0; i < ssidLen; i++) ssid += String.fromCharCode(bytes[4 + i]);
  const ip = dv.getUint32(24, true);
  // ⚠️ BYTES 4-23 ARE THE SSID WHEN ssidLen > 0, AND THE 0.47 EXTENSION ONLY
  // WHEN IT IS 0 AND BYTE 4 SAYS SO (firmware BleWire.h packStatus). Each
  // group is read only under its own bit: absent is null, never 0.
  const f = ssidLen === 0 ? dv.getUint8(4) : 0;
  const ext = (f & StatusFlag.EXT_PRESENT) !== 0;
  const has = (bit: number) => ext && (f & bit) !== 0;
  return {
    wifi: dv.getUint8(1) as WifiState,
    rssi: dv.getInt8(2) === 0 ? null : dv.getInt8(2),
    ssid: ssidLen ? ssid : null,
    ip: ipv4FromWire(ip),
    // esp_reset_reason() on firmware >= 0.26.0; 0 = not reported, 1 = POWERON.
    lastErrorCode: dv.getUint16(28, true),
    uptimeMs: dv.getUint32(30, true),
    freeHeap: dv.getUint32(34, true),
    tempTrimC: has(StatusFlag.TEMP_TRIM) ? dv.getInt8(5) / 10 : null,
    unsyncedBoots: has(StatusFlag.UNSYNCED_BOOTS) ? dv.getUint16(6, true) : null,
    largestFreeBlock: has(StatusFlag.LARGEST_BLOCK) ? dv.getUint32(8, true) : null,
    minFreeHeap: has(StatusFlag.HEAP_MIN) ? dv.getUint32(12, true) : null,
    preSyncRestamped: has(StatusFlag.PRESYNC) ? dv.getUint16(16, true) : null,
    preSyncDropped: has(StatusFlag.PRESYNC) ? dv.getUint16(18, true) : null,
    preSyncHolding: has(StatusFlag.PRESYNC) ? (f & StatusFlag.PRESYNC_HOLDING) !== 0 : null,
  };
}

// ⚠️ `version` EXISTS SO THE v1 GOLDEN VECTORS STAY BYTE-FOR-BYTE
// ASSERTIONS. The contract moved to v2 for the longer crank record, and
// without this every vector test would have had to be weakened to a
// round-trip - losing the one check that this encoder agrees with the
// firmware rather than merely with itself.
export function encodeStatus(s: DeviceStatus, version = CONTRACT_VERSION): Uint8Array {
  const b = new Uint8Array(SIZE.STATUS);
  const dv = new DataView(b.buffer);
  dv.setUint8(0, version);
  dv.setUint8(1, s.wifi);
  dv.setInt8(2, s.rssi ?? 0);
  const ssid = (s.ssid ?? '').slice(0, 20);
  dv.setUint8(3, ssid.length);
  for (let i = 0; i < ssid.length; i++) b[4 + i] = ssid.charCodeAt(i) & 0xff;
  if (s.ip) {
    const p = s.ip.split('.').map(Number);
    dv.setUint32(24, ((p[3] << 24) | (p[2] << 16) | (p[1] << 8) | p[0]) >>> 0, true);
  }
  dv.setUint16(28, s.lastErrorCode, true);
  dv.setUint32(30, s.uptimeMs >>> 0, true);
  dv.setUint32(34, s.freeHeap, true);
  // The 0.47 extension, only where the SSID is not (and only what is known),
  // so the firmware's statusExt047 goldens round-trip byte for byte.
  if (!ssid.length) {
    let f = 0;
    if (s.tempTrimC != null) {
      f |= StatusFlag.TEMP_TRIM;
      dv.setInt8(5, Math.max(-127, Math.min(127, Math.round(s.tempTrimC * 10))));
    }
    if (s.unsyncedBoots != null) {
      f |= StatusFlag.UNSYNCED_BOOTS;
      dv.setUint16(6, Math.min(0xffff, s.unsyncedBoots), true);
    }
    if (s.largestFreeBlock != null) {
      f |= StatusFlag.LARGEST_BLOCK;
      dv.setUint32(8, s.largestFreeBlock >>> 0, true);
    }
    if (s.minFreeHeap != null) {
      f |= StatusFlag.HEAP_MIN;
      dv.setUint32(12, s.minFreeHeap >>> 0, true);
    }
    if (s.preSyncRestamped != null || s.preSyncDropped != null || s.preSyncHolding != null) {
      f |= StatusFlag.PRESYNC;
      if (s.preSyncHolding) f |= StatusFlag.PRESYNC_HOLDING;
      dv.setUint16(16, Math.min(0xffff, s.preSyncRestamped ?? 0), true);
      dv.setUint16(18, Math.min(0xffff, s.preSyncDropped ?? 0), true);
    }
    if (f) dv.setUint8(4, f | StatusFlag.EXT_PRESENT);
  }
  return seal(b);
}

/* ----------------------------- Crank events ----------------------------- */

/**
 * `size` selects the wire layout. v1 devices send 44 bytes and simply have none
 * of the v2 fields; pass SIZE.CRANK_RECORD_V1 for those and every extra field
 * comes back null rather than zero, because 0 A and 0 ms are real readings.
 */
export function decodeCrankEvent(
  bytes: Uint8Array,
  offset = 0,
  size: number = SIZE.CRANK_RECORD,
): CrankEvent {
  const frame = bytes.subarray(offset, offset + size);
  const dv = checkFrame('CrankEvent', frame, size);
  const v2 = size >= SIZE.CRANK_RECORD;
  const epoch = dv.getUint32(8, true);
  const flags = dv.getUint16(38, true);
  return {
    seq: dv.getUint32(0, true),
    uptimeMs: dv.getUint32(4, true),
    epochS: epoch === 0 ? null : epoch,
    vRest: dv.getInt32(12, true) / 1e6,
    vMin: dv.getInt32(16, true) / 1e6,
    iPeak: dv.getInt32(20, true) / 1e6,
    durationMs: dv.getUint32(24, true),
    rInt: rIntFromWire(dv.getUint32(28, true)),
    ccaEst: dv.getUint16(32, true),
    tempC: flags & CFlag.TEMP_VALID ? dv.getInt16(34, true) / 100 : null,
    sampleCount: dv.getUint16(36, true),
    // The waveform's time axis, from firmware that records one. 0 means the
    // device predates it and decodeWaveform falls back to its old estimate.
    // ⚠️ BYTE 40 IS IN UNITS OF 64 us, NOT MILLISECONDS. The device counts
    // buckets in ADC conversions (256 us each), so a width of 1.024 ms does not
    // fit a whole-millisecond field - it would round to 1 and put back the
    // ~2.4 % stretch this pair of bytes was added to remove. 64 us divides
    // every possible width exactly. 0 still means "this device reports no
    // axis", which is what the byte meant when it was padding.
    bucketMs: dv.getUint8(40) ? (dv.getUint8(40) * 64) / 1000 : null,
    // ⚠️ UNITS OF FOUR. kPreBuckets is 977 at one conversion per point and byte
    // 41 is a u8, so the firmware sends it quartered. Reading it raw put the
    // trigger 722 points early and shifted every time on the trace by 185 ms.
    prePoints: dv.getUint8(41) * 4,
    vMax:    v2 ? micro(dv.getInt32(42, true)) : null,
    iMax:    v2 ? micro(dv.getInt32(46, true)) : null,
    iAtVmin: v2 ? micro(dv.getInt32(50, true)) : null,
    // 0 means "this never happened" for recover and catch, and the firmware
    // says so explicitly. For tVmin it is a legitimate reading, so it is only
    // nulled when the whole axis is absent.
    tVminMs:    v2 ? dv.getInt16(54, true) : null,
    tIpeakMs:   v2 ? dv.getInt16(56, true) : null,
    tRecoverMs: v2 ? (dv.getInt16(58, true) || null) : null,
    tCatchMs:   v2 ? (dv.getInt16(60, true) || null) : null,
    flags,
  };
}

/** `size` mirrors decodeCrankEvent: pass SIZE.CRANK_RECORD_V1 for a v1 frame. */
export function encodeCrankEvent(e: CrankEvent, size: number = SIZE.CRANK_RECORD): Uint8Array {
  const b = new Uint8Array(size);
  const dv = new DataView(b.buffer);
  dv.setUint32(0, e.seq, true);
  dv.setUint32(4, e.uptimeMs >>> 0, true);
  dv.setUint32(8, e.epochS ?? 0, true);
  dv.setInt32(12, Math.round(e.vRest * 1e6), true);
  dv.setInt32(16, Math.round(e.vMin * 1e6), true);
  dv.setInt32(20, Math.round(e.iPeak * 1e6), true);
  dv.setUint32(24, e.durationMs, true);
  // ⚠️ NOT Math.round(e.rInt * 1e6) ALONE: NaN and null both reach setUint32
  // as NaN, which it silently writes as 0 - the "0 ohm" crank this sentinel
  // replaced.
  dv.setUint32(28, e.rInt != null && Number.isFinite(e.rInt) && e.rInt > 0
    ? Math.min(R_INT_NOT_MEASURED - 1, Math.round(e.rInt * 1e6)) : R_INT_NOT_MEASURED, true);
  dv.setUint16(32, Math.min(65535, Math.round(e.ccaEst)), true);
  dv.setInt16(34, Math.round((e.tempC ?? 0) * 100), true);
  dv.setUint16(36, e.sampleCount, true);
  dv.setUint8(40, Math.max(0, Math.min(255, Math.round(((e.bucketMs ?? 0) * 1000) / 64))));
  // ⚠️ ONLY IN A v2 FRAME. A 44-byte record has its CRC at 42-43, which is
  // exactly where v_max begins - writing these into one would overwrite the
  // seal with measurement data and produce a frame that fails its own checksum.
  if (size >= SIZE.CRANK_RECORD) {
    const um = (v: number | null | undefined) =>
      v == null ? NOT_MEASURED : Math.max(-2147483000, Math.min(2147483000, Math.round(v * 1e6)));
    dv.setInt32(42, um(e.vMax), true);
    dv.setInt32(46, um(e.iMax), true);
    dv.setInt32(50, um(e.iAtVmin), true);
    dv.setInt16(54, e.tVminMs ?? 0, true);
    dv.setInt16(56, e.tIpeakMs ?? 0, true);
    dv.setInt16(58, e.tRecoverMs ?? 0, true);
    dv.setInt16(60, e.tCatchMs ?? 0, true);
  }
  dv.setUint8(41, Math.max(0, Math.min(255, Math.round((e.prePoints ?? 0) / 4))));
  dv.setUint16(38, e.flags, true);
  return seal(b);
}

/* ------------------------------- Waveform ------------------------------- */

/** A waveform blob is a bare array of WAVEFORM_SAMPLE structs — no CRC per
 *  sample; the bulk-transfer layer CRCs each chunk instead. */
/**
 * ⚠️ THE TIME AXIS COMES FROM THE DEVICE NOW, NOT FROM A GUESS.
 *
 * This used to spread the points evenly across durationMs
 * (`tMs = i * durationMs / (n - 1)`), which assumed the waveform spans exactly
 * the record's duration. It does not: the points are fixed-width buckets and
 * durationMs runs past the last one, so every trace was stretched — by about
 * 2.3 % on a real 1587 ms crank whose 194 buckets covered 1552 ms.
 *
 * It is now flatly wrong rather than slightly wrong, because the firmware
 * records the leading edge from a PRE-TRIGGER ring and halves its bucket width
 * when the buffer fills. So the device sends both numbers and this uses them:
 * point i sits at `(i - prePoints) * bucketMs` ms from the trigger, and the
 * pre-trigger points carry NEGATIVE times — which is what they are.
 *
 * `bucketMs` is null from firmware older than that, and the old estimate is
 * kept for exactly those records.
 */
export function decodeWaveform(
  bytes: Uint8Array,
  durationMs: number,
  bucketMs?: number | null,
  prePoints = 0,
): WaveformPoint[] {
  const n = Math.floor(bytes.length / SIZE.WAVEFORM_SAMPLE);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: WaveformPoint[] = new Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = {
      tMs: bucketMs
        ? (i - prePoints) * bucketMs
        : (n > 1 ? (i * durationMs) / (n - 1) : 0),
      volts: dv.getUint16(i * 4, true) / 1000,
      amps: dv.getInt16(i * 4 + 2, true) / 10,
    };
  }
  return out;
}

export function encodeWaveform(points: WaveformPoint[]): Uint8Array {
  const b = new Uint8Array(points.length * SIZE.WAVEFORM_SAMPLE);
  const dv = new DataView(b.buffer);
  points.forEach((p, i) => {
    dv.setUint16(i * 4, Math.max(0, Math.min(65535, Math.round(p.volts * 1000))), true);
    dv.setInt16(i * 4 + 2, Math.max(-32768, Math.min(32767, Math.round(p.amps * 10))), true);
  });
  return b;
}

/* ------------------------------ Log samples ----------------------------- */

export function decodeLogSamples(bytes: Uint8Array): LogSample[] {
  const n = Math.floor(bytes.length / SIZE.LOG_SAMPLE);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: LogSample[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * SIZE.LOG_SAMPLE;
    const soc = dv.getUint16(o + 10, true);
    const tcc = dv.getInt16(o + 8, true);
    out[i] = {
      epochS: dv.getUint32(o, true),
      volts: dv.getUint16(o + 4, true) / 1000,
      amps: dv.getInt16(o + 6, true) / 10,
      // ⚠️ INT16_MIN IS "NO SENSOR" (firmware 0.28+), the same sentinel
      // telemetry has carried since 0.1x. 0.22-0.27 wrote 0 for the same
      // condition; that stays 0 - the decoder reads the wire, it does not guess.
      tempC: tcc === -32768 ? null : tcc / 100,
      soc: soc === 0xffff ? null : soc / 1000,
    };
  }
  return out;
}

export function encodeLogSamples(samples: LogSample[]): Uint8Array {
  const b = new Uint8Array(samples.length * SIZE.LOG_SAMPLE);
  const dv = new DataView(b.buffer);
  samples.forEach((s, i) => {
    const o = i * SIZE.LOG_SAMPLE;
    dv.setUint32(o, s.epochS, true);
    dv.setUint16(o + 4, Math.max(0, Math.min(65535, Math.round(s.volts * 1000))), true);
    dv.setInt16(o + 6, Math.max(-32768, Math.min(32767, Math.round(s.amps * 10))), true);
    dv.setInt16(o + 8, s.tempC == null ? -32768 : Math.round(s.tempC * 100), true);
    dv.setUint16(o + 10, s.soc == null ? 0xffff : Math.round(s.soc * 1000), true);
  });
  return b;
}

/* ------------------------------- Commands ------------------------------- */

export function encodeCommand(cmd: number, arg?: Uint8Array): Uint8Array {
  const argLen = arg?.length ?? 0;
  const b = new Uint8Array(2 + argLen + 2);
  b[0] = cmd;
  b[1] = argLen;
  if (arg) b.set(arg, 2);
  return seal(b);
}

/**
 * OTA progress, 12 bytes. See OTA_STATUS_LAYOUT.
 *
 * ⚠️ NOT PUT THROUGH checkFrame, AND A SHORT READ IS null, NOT ZEROS. Every
 * other packet here is a fixed size the device has always sent, so a wrong
 * length means a contract mismatch worth throwing over. This one is read in a
 * loop DURING a transfer, and throwing mid-update over a short read would
 * abandon an image that is landing fine.
 *
 * It used to return {state: 0, received: 0, ...} for a short buffer, and the
 * comment beside it claimed the driver treated that as "no information". It
 * did not: received = 0 is a real answer (the device has nothing yet), so the
 * driver rewound `sent` to 0 and re-sent the whole image into a device that
 * only accepts the exact next offset (W1-061). null is unambiguous, and the
 * driver skips the resync entirely on it.
 */
export function decodeOtaStatus(bytes: Uint8Array): { state: number; received: number; total: number; errLen: number } | null {
  if (bytes.length < OTA_STATUS_LAYOUT.SIZE) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    state: dv.getUint8(OTA_STATUS_LAYOUT.STATE),
    received: dv.getUint32(OTA_STATUS_LAYOUT.RECEIVED, true),
    total: dv.getUint32(OTA_STATUS_LAYOUT.TOTAL, true),
    errLen: dv.getUint8(OTA_STATUS_LAYOUT.ERR_LEN),
  };
}

/** The inverse, for the golden vector (contractVectors.test.ts). No CRC: the firmware
 *  sends this packet bare (notifyOtaStatus), 12 bytes, nothing after errLen. */
export function encodeOtaStatus(s: { state: number; received: number; total: number; errLen: number }): Uint8Array {
  const b = new Uint8Array(OTA_STATUS_LAYOUT.SIZE);
  const dv = new DataView(b.buffer);
  dv.setUint8(OTA_STATUS_LAYOUT.STATE, s.state);
  dv.setUint32(OTA_STATUS_LAYOUT.RECEIVED, s.received >>> 0, true);
  dv.setUint32(OTA_STATUS_LAYOUT.TOTAL, s.total >>> 0, true);
  dv.setUint8(OTA_STATUS_LAYOUT.ERR_LEN, s.errLen);
  return b;
}

/**
 * RawState byte 2 bit 3 (RawFlag.RIN_JUMP, firmware 0.31.0+), read the same
 * version-free way as the other byte-2 bits: 0 or a missing byte (before 0.28,
 * or a stored row with no flags column) is null. Shared by the decoder and by
 * the alert pass, which reads the stored estimator_state.flags.
 */
export function rinJumpFromFlags(flags: number | null | undefined): boolean | null {
  if (flags == null || flags === 0) return null;
  return (flags & RawFlag.RIN_JUMP) !== 0;
}

/** RawState byte 2 bit 4 (RawFlag.TEMP_STUCK, firmware 0.33.0+), read like rinJumpFromFlags. */
export function tempStuckFromFlags(flags: number | null | undefined): boolean | null {
  if (flags == null || flags === 0) return null;
  return (flags & RawFlag.TEMP_STUCK) !== 0;
}

/* ---------------- crank flag stamps, firmware 0.34.0+ (B4.7) -------------- *
 * Allocation 4.1: bit 7 REST_8H, bits 8-11 CAPTURE_REV, bits 12-15 LOST_LOG2.
 * ⚠️ A NON-ZERO CAPTURE_REV IS WHAT SAYS THE OTHER TWO ARE REPORTED. Every
 * record before 0.34 has zeros in bits 7-15, which would otherwise read as
 * "rested under 8 h, no samples lost" - two reassuring claims from a board
 * that made neither. 0.34 always stamps kCaptureRev (4), so an unstamped
 * record yields null for all three.
 * ------------------------------------------------------------------------ */

/** Crank flags bits 8-11 (section 4.3); 0 = not stamped = null. */
export function captureRevFromFlags(flags: number | null | undefined): number | null {
  if (flags == null) return null;
  const rev = (flags & CFLAG_CAPTURE_REV_MASK) >> CFLAG_CAPTURE_REV_SHIFT;
  return rev === 0 ? null : rev;
}

/**
 * Crank flags bit 7 on a stamped record: true = 8 h or more since the engine
 * last ran (clock synced); false = not established (less, an unsynced clock,
 * or no stored engine-off time after a reboot); null = not reported.
 */
export function rest8hFromFlags(flags: number | null | undefined): boolean | null {
  if (captureRevFromFlags(flags) == null) return null;
  return ((flags as number) & CFlag.REST_8H) !== 0;
}

/** Crank flags bits 12-15 on a stamped record (see lostClass); null = not reported. */
export function lostClassFromFlags(flags: number | null | undefined): number | null {
  if (captureRevFromFlags(flags) == null) return null;
  return ((flags as number) & CFLAG_LOST_LOG2_MASK) >> CFLAG_LOST_LOG2_SHIFT;
}

/**
 * The firmware's LOST_LOG2 class of a lost-sample count: 0 if none were lost,
 * else min(15, 1 + floor(log2 lost)). 0 -> 0, 1 -> 1, 39 -> 6, 65535 -> 15.
 * A count that is not a finite number >= 0 (NaN, +/-Infinity, negative) is
 * unknowable and gets the worst class, 15 - never 0, "none lost".
 */
export function lostClass(lost: number): number {
  if (!Number.isFinite(lost) || lost < 0) return 15;
  if (lost < 1) return 0;
  const n = Math.floor(lost);
  if (n >= 2 ** 31) return 15;
  return Math.min(15, 1 + (31 - Math.clz32(n)));
}

/**
 * The lost-sample counts a class stands for, inclusive: class 0 is [0, 0],
 * class k in 1-14 is [2^(k-1), 2^k - 1], class 15 is [16384, Infinity).
 */
export function lostRangeFromClass(cls: number): [number, number] | null {
  if (!Number.isInteger(cls) || cls < 0 || cls > 15) return null;
  if (cls === 0) return [0, 0];
  if (cls === 15) return [2 ** 14, Infinity];
  return [2 ** (cls - 1), 2 ** cls - 1];
}

/**
 * Stamp the 0.34 bits onto crank flags the way B4.7's firmware will, for the
 * simulator and synthetic records. Bits 7-15 of `flags` are replaced; a
 * captureRev of null/0 leaves the record unstamped (and then REST_8H and
 * LOST_LOG2 are zeroed too, because an unstamped record cannot report them).
 */
export function stampCrankFlags(
  flags: number,
  s: { captureRev: number | null; rest8h?: boolean; lostSamples?: number },
): number {
  const low = flags & 0x7f;
  const rev = s.captureRev ?? 0;
  if (!Number.isInteger(rev) || rev < 0 || rev > 15) throw new RangeError(`capture revision ${rev} is not 0-15`);
  if (rev === 0) return low;
  return low
    | (s.rest8h ? CFlag.REST_8H : 0)
    | (rev << CFLAG_CAPTURE_REV_SHIFT)
    | (lostClass(s.lostSamples ?? 0) << CFLAG_LOST_LOG2_SHIFT);
}

/**
 * The raw estimator accumulators, SIZE.RAW_STATE bytes (see the length note
 * inside for the three older sizes).
 *
 * ⚠️ NaN IS THE "NOT COMPUTED" MARKER AND MUST BECOME null, NOT 0. A gain of
 * zero is a meaningful (catastrophic) efficiency and a rested voltage of zero
 * is a dead short; letting NaN coerce would put both in the database as facts.
 * The device writes NaN deliberately — see live::Estimates.
 *
 * `firmware` (DeviceInfo.firmware), when known, decides how byte 1 and the
 * 0.34 byte-2 bits are read - see rawStateMeaning. Without it, `anchored` is
 * byte 1 !== 0 as it has always been, the anchor kind and age are read
 * self-describingly (an older board's 0x01 carries no age code), and
 * ocvUnanchored / currentRefused are true when set and null when clear -
 * never false for a board that may not report them.
 */
export function decodeRawState(bytes: Uint8Array, firmware?: string | null): RawEstimatorState {
  // ⚠️ TWO LENGTHS ARE VALID. The packet grew from 80 to 96 when the OCV
  // provenance was added in firmware 0.11.0, and a board on 0.9.0 or 0.10.0 is
  // not broken - it simply has less to say. Refusing the short frame would
  // make every older board look like it had no estimator state at all.
  // ⚠️ THREE LENGTHS ARE VALID NOW. 80 before 0.11.0, 96 before 0.17.0, 104
  // since - the board's own rest clock was appended. Only ever append; an
  // existing offset must never move, or every older app misreads every field
  // after the shift.
  // ⚠️ FOUR LENGTHS ARE VALID NOW. 80 before 0.11.0, 96 before 0.17.0, 104
  // before 0.21.0, 124 since - the park accumulators were appended. Only ever
  // append; an existing offset must never move, or every older app misreads
  // every field after the shift.
  //
  // ⚠️ THIS MAKES A NEW APP TOLERANT OF AN OLD BOARD. IT DOES NOT MAKE AN OLD
  // APP TOLERANT OF A NEW ONE, because the CRC is sealed at SIZE-2 and moves
  // with the frame. A build expecting 104 reads the checksum at offset 102,
  // which on a 124-byte frame is padding, and throws. So the OTA carrying a
  // new length must reach phones BEFORE the firmware that emits it is flashed
  // - see __tests__/rawStateFrameGrowth.test.ts.
  const [LEN_80, LEN_96, LEN_104] = RAW_STATE_LEGACY;
  const park_ = bytes.length >= SIZE.RAW_STATE;
  const rest_ = bytes.length >= LEN_104;
  const long_ = bytes.length >= LEN_96;
  const dv = checkFrame('RawState', bytes,
    park_ ? SIZE.RAW_STATE : rest_ ? LEN_104 : long_ ? LEN_96 : LEN_80);
  const f = (o: number): number | null => {
    const v = dv.getFloat32(o, true);
    return Number.isFinite(v) ? v : null;
  };
  const arr = (o: number) => [0, 1, 2, 3].map((i) => f(o + i * 4) ?? NaN);
  // ⚠️ BYTE 2 IS DECODED VERSION-FREE (lead amendment B02). 0 means "this
  // firmware does not say" - every 0.22-0.27 board sends 0 and 0.28 never
  // does, because it initialises the byte with PARK_REST_IS_NET. So 0 yields
  // null for both booleans and the frame is STILL a valid estimator state.
  const flags = dv.getUint8(2);
  const carState = dv.getUint8(3);
  const u16orNull = (o: number) => { const v = dv.getUint16(o, true); return v === 0 ? null : v; };
  const u32orNull = (o: number) => { const v = dv.getUint32(o, true); return v === 0 ? null : v; };
  const acc = accuracyRawFields(dv.getUint8(1), flags, firmware);
  return {
    version: dv.getUint8(0),
    anchored: acc.anchored,
    anchorByte: acc.anchorByte,
    anchorKind: acc.anchorKind,
    anchorAgeMaxS: acc.anchorAgeMaxS,
    flags,
    estimatorsRan: flags === 0 ? null : (flags & RawFlag.ESTIMATORS_RAN) !== 0,
    parkRestIsNet: flags === 0 ? null : (flags & RawFlag.PARK_REST_IS_NET) !== 0,
    rinJump: rinJumpFromFlags(flags),
    tempStuck: tempStuckFromFlags(flags),
    ocvUnanchored: acc.ocvUnanchored,
    currentRefused: acc.currentRefused,
    carState: carState === 0 ? null : carState,
    // The trip accumulators are never "unknown" — zero is a real answer, so
    // these two do NOT go through f().
    tripChgAs: dv.getFloat32(4, true),
    tripDsgAs: dv.getFloat32(8, true),
    gainsChg: arr(12),
    gainsDsg: arr(28),
    lastOcvVolts: f(44),
    lastOcvTempC: f(48),
    lastOcvEpoch: dv.getUint32(52, true),
    lastOcvRestedS: dv.getUint32(56, true),
    stateSavedAt: dv.getUint32(60, true),
    reboots: dv.getUint32(64, true),
    ratedCca: f(68),
    ocvMethod: long_ ? (dv.getUint8(72) as OcvMethod) : OcvMethod.None,
    // Bytes 73-74 were padding after ocvMethod until 0.28 (cross:X-03).
    capacityAh: long_ ? u16orNull(73) : null,
    ocvV0: long_ ? f(76) : null,
    ocvV1: long_ ? f(80) : null,
    ocvV2: long_ ? f(84) : null,
    ocvExtrapolated: long_ ? f(88) : null,
    resting: rest_ ? dv.getUint8(92) !== 0 : null,
    restedS: rest_ ? dv.getUint32(96, true) : null,
    // Bytes 100-103 were the hole between restedS and parkAs until 0.28 (fw:FW-03).
    minFreeHeap: park_ ? u32orNull(100) : null,
    parkAs: park_ ? dv.getFloat32(104, true) : null,
    parkSeconds: park_ ? dv.getUint32(108, true) : null,
    parkRestAs: park_ ? dv.getFloat32(112, true) : null,
    parkRestSeconds: park_ ? dv.getUint32(116, true) : null,
    parkOpen: park_ ? dv.getUint8(120) !== 0 : null,
    // Bytes 75, 93-95 and 121 were padding (always 0) before 0.30.0; the flag
    // says they mean something. Without it there is no storage report at all,
    // which is different from "0 blocks free".
    storage: park_ && (flags & RawFlag.STORE_HEALTH) !== 0 ? {
      freeBlocks: dv.getUint8(121),
      freeMinBlocks: dv.getUint8(75),
      wavesStored: dv.getUint8(93),
      lastSaveResult: dv.getUint8(94) as SaveResult,
      savesRefused: dv.getUint8(95),
    } : null,
  };
}

/**
 * The inverse of decodeRawState for the 124-byte layout, written so the
 * simulator produces the bytes hardware does and so the goldens in
 * __tests__/fixtures/firmware_vectors.json can be built from the contract
 * offsets. Mirrors Ble.cpp publishRawState field for field: null floats go out
 * as NaN (the device's own "not computed"), null integers as 0.
 *
 * Byte 1 and the 0.34 byte-2 bits (C33) are emitted from the decoded fields,
 * so the simulator can drive them: byte 1 is encodeAnchorByte(anchored,
 * anchorKind, anchorAgeMaxS) - 0x00/0x01 exactly when no kind is given, as
 * every older board sends - and OCV_UNANCHORED / CURRENT_REFUSED are ORed into
 * `flags` when true. A frame with none of the new fields encodes byte for
 * byte as before.
 */
export function encodeRawState(r: RawEstimatorState): Uint8Array {
  const b = new Uint8Array(SIZE.RAW_STATE);
  const dv = new DataView(b.buffer);
  const f32 = (o: number, v: number | null | undefined) => dv.setFloat32(o, v == null ? NaN : v, true);
  dv.setUint8(0, r.version);
  dv.setUint8(1, encodeAnchorByte(r.anchored, r.anchorKind, r.anchorAgeMaxS));
  dv.setUint8(2, (r.flags
    | (r.ocvUnanchored ? RawFlag.OCV_UNANCHORED : 0)
    | (r.currentRefused ? RawFlag.CURRENT_REFUSED : 0)) & 0xff);
  dv.setUint8(3, r.carState ?? 0);
  dv.setFloat32(4, r.tripChgAs, true);
  dv.setFloat32(8, r.tripDsgAs, true);
  for (let i = 0; i < 4; i++) {
    f32(12 + i * 4, r.gainsChg[i]);
    f32(28 + i * 4, r.gainsDsg[i]);
  }
  f32(44, r.lastOcvVolts);
  f32(48, r.lastOcvTempC);
  dv.setUint32(52, r.lastOcvEpoch >>> 0, true);
  dv.setUint32(56, r.lastOcvRestedS >>> 0, true);
  dv.setUint32(60, r.stateSavedAt >>> 0, true);
  dv.setUint32(64, r.reboots >>> 0, true);
  f32(68, r.ratedCca);
  dv.setUint8(72, r.ocvMethod);
  dv.setUint16(73, r.capacityAh == null ? 0 : Math.max(0, Math.min(65535, Math.round(r.capacityAh))), true);
  f32(76, r.ocvV0);
  f32(80, r.ocvV1);
  f32(84, r.ocvV2);
  f32(88, r.ocvExtrapolated);
  dv.setUint8(92, r.resting ? 1 : 0);
  dv.setUint32(96, (r.restedS ?? 0) >>> 0, true);
  dv.setUint32(100, (r.minFreeHeap ?? 0) >>> 0, true);
  dv.setFloat32(104, r.parkAs ?? 0, true);
  dv.setUint32(108, (r.parkSeconds ?? 0) >>> 0, true);
  dv.setFloat32(112, r.parkRestAs ?? 0, true);
  dv.setUint32(116, (r.parkRestSeconds ?? 0) >>> 0, true);
  dv.setUint8(120, r.parkOpen ? 1 : 0);
  if (r.storage) {
    dv.setUint8(75, r.storage.freeMinBlocks & 0xff);
    dv.setUint8(93, r.storage.wavesStored & 0xff);
    dv.setUint8(94, r.storage.lastSaveResult & 0xff);
    dv.setUint8(95, r.storage.savesRefused & 0xff);
    dv.setUint8(121, r.storage.freeBlocks & 0xff);
  }
  return seal(b);
}

/** u32 total + u32 crc32, the argument to Command.OtaBegin. */
export const argOtaBegin = (total: number, crc: number) => {
  const b = new Uint8Array(8);
  const dv = new DataView(b.buffer);
  dv.setUint32(0, total >>> 0, true);
  dv.setUint32(4, crc >>> 0, true);
  return b;
};

// argWifi (SetWifi) was deleted as a dead export (appB:APP-DEAD); its
// successor argSetWifi (below, with the WiFi uplink) has a caller and the
// board's own refusal rules. argU16 is back for SetStreamRate (Luke-feedback audit #2): the board still handles
// CMD_SET_STREAM_RATE and without it the app has no way to change its push rate.
export const argU32 = (v: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v >>> 0, true); return b; };
export const argU16 = (v: number) => { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, v & 0xffff, true); return b; };

/*
 * The calibration args (Command.CalVolts..CalItc, firmware 0.36.0): f32 LE,
 * then a u8 flag 0/1 where the opcode has one - the layout calcmd::parse
 * (firmware CalCmd.h) reads. A NaN or infinity is refused here, as the board
 * would; the RANGE checks are the board's own (Calib / AdcSense), so a value
 * it refuses is sent and the refusal shows as an unchanged Config.
 */
function argF32(what: string, v: number, flag?: boolean): Uint8Array {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new RangeError(`${what}: ${v} is not a finite number`);
  const b = new Uint8Array(flag === undefined ? 4 : 5);
  const dv = new DataView(b.buffer);
  dv.setFloat32(0, v, true);
  if (flag !== undefined) b[4] = flag ? 1 : 0;
  return b;
}
export const argCalVolts = (appliedVolts: number) => argF32('CalVolts', appliedVolts);
export const argCalShunt = (ohms: number, ref: boolean) => argF32('CalShunt', ohms, ref);
export const argCalSelf = (milliamps: number, bypass: boolean) => argF32('CalSelf', milliamps, bypass);
export const argCalItc = (countsPerC: number) => argF32('CalItc', countsPerC);
export const argCalTemp = (appliedC: number) => argF32('CalTemp', appliedC);

/** The exact argLen of each calibration opcode (calcmd::argLenFor); undefined for any other. */
export const CAL_ARG_LEN: Partial<Record<Command, number>> = {
  [Command.CalVolts]: 4, [Command.CalShunt]: 5, [Command.CalSelf]: 5,
  [Command.CalItc]: 4, [Command.CalReset]: 0, [Command.ZeroCurrentForce]: 0, [Command.CalTemp]: 4,
};

/**
 * The board's side of argCal*, for the simulator: the same refusals as
 * calcmd::parse (wrong argLen, NaN/inf, a flag byte other than 0/1). null = refused.
 */
export function parseCalArg(cmd: Command, arg: Uint8Array | undefined): { value: number; flag: boolean } | null {
  const want = CAL_ARG_LEN[cmd];
  const a = arg ?? new Uint8Array(0);
  if (want === undefined || a.length !== want) return null;
  if (want === 0) return { value: 0, flag: false };
  const value = new DataView(a.buffer, a.byteOffset, a.byteLength).getFloat32(0, true);
  if (!Number.isFinite(value)) return null;
  if (want === 5 && a[4] !== 0 && a[4] !== 1) return null;
  return { value, flag: want === 5 && a[4] === 1 };
}

/** The fastest telemetry push SetStreamRate will ask for. */
export const MIN_STREAM_RATE_MS = 100;

/**
 * The argument to Command.SetStreamRate: u16 milliseconds between telemetry
 * notifications, little-endian (Ble.cpp: `memcpy(&ms, arg, 2)`). 0 stops the
 * stream. The board's default is 500 ms (Ble.h) and it is not persisted.
 *
 * ⚠️ THE BOARD CLAMPS NOTHING, SO THIS DOES. Ble::setStreamRateMs stores the
 * value as given, and a blocking notify() can stall the main loop
 * (docs/RESET_INVESTIGATION_2026-10-01.md) - a 1 ms rate would ask for that a
 * thousand times a second. Anything that is not 0 or an integer from
 * MIN_STREAM_RATE_MS to 65535 is refused here rather than sent.
 */
export function argStreamRate(ms: number): Uint8Array {
  if (!Number.isInteger(ms) || ms < 0 || ms > 0xffff || (ms !== 0 && ms < MIN_STREAM_RATE_MS)) {
    throw new RangeError(`SetStreamRate: ${ms} ms is not 0 or ${MIN_STREAM_RATE_MS}..65535`);
  }
  return argU16(ms);
}

/* --------------------------- Bulk transfer ------------------------------ */

export interface BulkFrame {
  type: number;
  xferId: number;
  chunkIndex: number;
  totalChunks: number;
  payload: Uint8Array;
}

export const BULK_HEADER_BYTES = 8;

export function decodeBulkFrame(bytes: Uint8Array): BulkFrame {
  if (bytes.length < BULK_HEADER_BYTES + 2) throw new ContractError('BulkFrame', `runt frame (${bytes.length} bytes)`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const len = dv.getUint8(7);
  const total = BULK_HEADER_BYTES + len + 2;
  if (bytes.length < total) throw new ContractError('BulkFrame', `declared len ${len} exceeds frame (${bytes.length} bytes)`);
  const want = crc16(bytes, 0, BULK_HEADER_BYTES + len);
  const got = dv.getUint16(BULK_HEADER_BYTES + len, true);
  if (want !== got) throw new ContractError('BulkFrame', `CRC mismatch on chunk ${dv.getUint16(3, true)}`);
  return {
    type: dv.getUint8(0),
    xferId: dv.getUint16(1, true),
    chunkIndex: dv.getUint16(3, true),
    totalChunks: dv.getUint16(5, true),
    payload: bytes.subarray(BULK_HEADER_BYTES, BULK_HEADER_BYTES + len),
  };
}

export function encodeBulkFrame(f: BulkFrame): Uint8Array {
  const len = f.payload.length;
  if (len > 255) throw new ContractError('BulkFrame', `payload ${len} exceeds 255`);
  const b = new Uint8Array(BULK_HEADER_BYTES + len + 2);
  const dv = new DataView(b.buffer);
  dv.setUint8(0, f.type);
  dv.setUint16(1, f.xferId, true);
  dv.setUint16(3, f.chunkIndex, true);
  dv.setUint16(5, f.totalChunks, true);
  dv.setUint8(7, len);
  b.set(f.payload, BULK_HEADER_BYTES);
  return seal(b);
}

export function encodeBulkRequest(op: number, ...args: number[]): Uint8Array {
  const b = new Uint8Array(1 + args.length * 4 + 2);
  const dv = new DataView(b.buffer);
  dv.setUint8(0, op);
  args.forEach((a, i) => dv.setUint32(1 + i * 4, a >>> 0, true));
  return seal(b);
}

/* ------------------------- WiFi uplink (0.35.0) -------------------------- *
 * GATT.WIFI (84 B) and GATT.WIFI_SCAN (184 B), published by the wifi16 build
 * only. The layouts are the firmware's lib/Ble/src/BleWire.h packWifiLink /
 * packWifiScan, and the goldens in __tests__/fixtures/firmware_vectors.json
 * (wifiLinkOk, wifiLinkUnconfigured, wifiScan3) were EMITTED by those packers -
 * the firmware's test/wire_vectors.cpp asserts the identical literals.
 * ------------------------------------------------------------------------- */

/**
 * UTF-8, by hand.
 *
 * ⚠️ NOT TextEncoder / TextDecoder. Hermes has had TextEncoder for a while,
 * but TextDecoder's presence depends on the engine build, and an SSID decoder
 * that throws on one phone and not another is worse than twenty lines. An
 * unpaired surrogate encodes as U+FFFD (argSetWifi refuses a name that does
 * not survive the round trip, so that never reaches the board), and every
 * malformed byte decodes as U+FFFD - an SSID is 32 arbitrary bytes, and some
 * real networks are not valid UTF-8.
 */
export function utf8Encode(s: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) {
    let c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) { c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00); i++; } else c = 0xfffd;
    } else if (c >= 0xd800 && c <= 0xdfff) c = 0xfffd;
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return Uint8Array.from(out);
}

export function utf8Decode(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length;) {
    const c = b[i];
    let n = 0;
    let cp = 0;
    if (c < 0x80) { n = 1; cp = c; } else if (c >= 0xc2 && c <= 0xdf) { n = 2; cp = c & 0x1f; } else if (c >= 0xe0 && c <= 0xef) { n = 3; cp = c & 0x0f; } else if (c >= 0xf0 && c <= 0xf4) { n = 4; cp = c & 0x07; }
    let ok = n > 0 && i + n <= b.length;
    for (let k = 1; ok && k < n; k++) {
      const x = b[i + k];
      if ((x & 0xc0) !== 0x80) ok = false; else cp = (cp << 6) | (x & 0x3f);
    }
    // Overlong forms, surrogates and anything past U+10FFFF are not UTF-8.
    if (ok && n === 3 && (cp < 0x800 || (cp >= 0xd800 && cp <= 0xdfff))) ok = false;
    if (ok && n === 4 && (cp < 0x10000 || cp > 0x10ffff)) ok = false;
    if (!ok) { s += '�'; i++; continue; }
    s += String.fromCodePoint(cp);
    i += n;
  }
  return s;
}

/** IPv4 as Status and CHR_WIFI carry it: a u32 with the FIRST octet in the LOW byte. 0 = none. */
export function ipv4FromWire(ip: number): string | null {
  return ip === 0 ? null : [ip & 255, (ip >> 8) & 255, (ip >> 16) & 255, (ip >>> 24) & 255].join('.');
}

function ipv4ToWire(ip: string | null): number {
  if (!ip) return 0;
  const p = ip.split('.').map(Number);
  return ((p[3] << 24) | (p[2] << 16) | (p[1] << 8) | p[0]) >>> 0;
}

const WIFI_AGE_NEVER = 0xffffffff;
const WIFI_NEXT_NONE = 0xffff;
const WIFI_SSID_MAX = 32;
/** CHR_WIFI_SCAN: entries must end before the CRC at 182. */
const WIFI_SCAN_END = SIZE.WIFI_SCAN - 2;

/**
 * CHR_WIFI, 84 bytes. See WifiLink for the fields.
 *
 * ⚠️ A VERSION OTHER THAN 1 THROWS. A later layout decoded at version 1's
 * offsets would pass the CRC and read as plausible numbers - the failure this
 * codec exists to refuse. The caller says "update the app" instead.
 */
export function decodeWifiLink(bytes: Uint8Array): WifiLink {
  const dv = checkFrame('WifiLink', bytes, SIZE.WIFI_LINK);
  const version = dv.getUint8(0);
  if (version !== WIFI_LINK_VERSION) {
    throw new ContractError('WifiLink', `version ${version} from device, this app reads version ${WIFI_LINK_VERSION}. Update the app.`);
  }
  const flags = dv.getUint8(4);
  const age = (o: number) => { const v = dv.getUint32(o, true); return v === WIFI_AGE_NEVER ? null : v; };
  const next = dv.getUint16(26, true);
  const heapBefore = dv.getUint32(36, true);
  const heapMin = dv.getUint32(40, true);
  const ssidLen = Math.min(dv.getUint8(47), WIFI_SSID_MAX);
  return {
    version,
    variant: dv.getUint8(1),
    state: dv.getUint8(2) as WifiLinkState,
    result: dv.getUint8(3) as UplinkResult,
    flags,
    ssidSet: (flags & WifiLinkFlag.SSID_SET) !== 0,
    tokenSet: (flags & WifiLinkFlag.TOKEN_SET) !== 0,
    testPending: (flags & WifiLinkFlag.TEST_PENDING) !== 0,
    scanReady: (flags & WifiLinkFlag.SCAN_READY) !== 0,
    associated: (flags & WifiLinkFlag.ASSOCIATED) !== 0,
    uplinkBuild: (flags & WifiLinkFlag.UPLINK_BUILD) !== 0,
    rssi: dv.getInt8(5) === 0 ? null : dv.getInt8(5),
    lastHttp: dv.getUint16(6, true) === 0 ? null : dv.getUint16(6, true),
    lastAttemptAgeS: age(8),
    lastSuccessAgeS: age(12),
    okCount: dv.getUint32(16, true),
    failCount: dv.getUint32(20, true),
    consecutiveFails: dv.getUint16(24, true),
    nextAttemptInS: next === WIFI_NEXT_NONE ? null : next,
    ip: ipv4FromWire(dv.getUint32(28, true)),
    appSlotBytes: dv.getUint32(32, true),
    heapBefore: heapBefore === 0 ? null : heapBefore,
    heapMin: heapMin === 0 ? null : heapMin,
    lastDurationDs: dv.getUint16(44, true),
    hold: dv.getUint8(46) as UplinkHold,
    ssid: utf8Decode(bytes.subarray(48, 48 + ssidLen)),
  };
}

/** The inverse, for the simulator and the round-trip tests. Mirrors packWifiLink, including the 32-byte SSID clamp. */
export function encodeWifiLink(l: WifiLink): Uint8Array {
  const b = new Uint8Array(SIZE.WIFI_LINK);
  const dv = new DataView(b.buffer);
  dv.setUint8(0, WIFI_LINK_VERSION);
  dv.setUint8(1, l.variant);
  dv.setUint8(2, l.state);
  dv.setUint8(3, l.result);
  dv.setUint8(4, l.flags);
  dv.setInt8(5, l.rssi ?? 0);
  dv.setUint16(6, l.lastHttp ?? 0, true);
  dv.setUint32(8, l.lastAttemptAgeS ?? WIFI_AGE_NEVER, true);
  dv.setUint32(12, l.lastSuccessAgeS ?? WIFI_AGE_NEVER, true);
  dv.setUint32(16, l.okCount >>> 0, true);
  dv.setUint32(20, l.failCount >>> 0, true);
  dv.setUint16(24, l.consecutiveFails & 0xffff, true);
  dv.setUint16(26, l.nextAttemptInS ?? WIFI_NEXT_NONE, true);
  dv.setUint32(28, ipv4ToWire(l.ip), true);
  dv.setUint32(32, l.appSlotBytes >>> 0, true);
  dv.setUint32(36, (l.heapBefore ?? 0) >>> 0, true);
  dv.setUint32(40, (l.heapMin ?? 0) >>> 0, true);
  dv.setUint16(44, l.lastDurationDs & 0xffff, true);
  dv.setUint8(46, l.hold);
  const ssid = utf8Encode(l.ssid).subarray(0, WIFI_SSID_MAX);
  dv.setUint8(47, ssid.length);
  b.set(ssid, 48);
  return seal(b);
}

/**
 * CHR_WIFI_SCAN, 184 bytes: [version][state][count][seen], then entries
 * [rssi i8][auth u8][ssidLen u8][ssid] back to back, CRC at 182.
 *
 * ⚠️ IT STOPS RATHER THAN READ PAST THE FRAME. Decoding ends at `count`, at
 * an entry that would cross byte 182, or at an SSID length of 0 or over 32
 * (the board drops hidden networks and clamps to 32, so either means the
 * bytes are not an entry) - whichever comes first. A short list is honest; a
 * network invented from padding is not.
 */
export function decodeWifiScan(bytes: Uint8Array): WifiScan {
  const dv = checkFrame('WifiScan', bytes, SIZE.WIFI_SCAN);
  const version = dv.getUint8(0);
  if (version !== WIFI_SCAN_VERSION) {
    throw new ContractError('WifiScan', `version ${version} from device, this app reads version ${WIFI_SCAN_VERSION}. Update the app.`);
  }
  const count = dv.getUint8(2);
  const networks: WifiScanEntry[] = [];
  let o = 4;
  while (networks.length < count && o + 3 <= WIFI_SCAN_END) {
    const len = dv.getUint8(o + 2);
    if (len === 0 || len > WIFI_SSID_MAX || o + 3 + len > WIFI_SCAN_END) break;
    networks.push({ rssi: dv.getInt8(o), auth: dv.getUint8(o + 1), ssid: utf8Decode(bytes.subarray(o + 3, o + 3 + len)) });
    o += 3 + len;
  }
  return { version, state: dv.getUint8(1) as WifiScanState, count, seen: dv.getUint8(3), networks };
}

/**
 * The inverse, for the simulator and tests. Mirrors packWifiScan: entries in
 * the order given, a nameless one skipped, packing stops at the first that
 * would not fit, and `count` is how many were packed.
 */
export function encodeWifiScan(state: WifiScanState, entries: readonly WifiScanEntry[], seen = entries.length): Uint8Array {
  const b = new Uint8Array(SIZE.WIFI_SCAN);
  const dv = new DataView(b.buffer);
  dv.setUint8(0, WIFI_SCAN_VERSION);
  dv.setUint8(1, state);
  dv.setUint8(3, Math.min(255, seen));
  let o = 4;
  let packed = 0;
  for (const e of entries) {
    const s = utf8Encode(e.ssid).subarray(0, WIFI_SSID_MAX);
    if (s.length === 0) continue;
    if (o + 3 + s.length > WIFI_SCAN_END) break;
    dv.setInt8(o, e.rssi);
    dv.setUint8(o + 1, e.auth);
    dv.setUint8(o + 2, s.length);
    b.set(s, o + 3);
    o += 3 + s.length;
    packed++;
  }
  dv.setUint8(2, packed);
  return seal(b);
}

/**
 * The argument to Command.SetWifi: [ssidLen u8][ssid][pskLen u8][psk].
 *
 * ⚠️ THE BOARD REFUSES RATHER THAN TRUNCATES (wifipol::parseSetWifi), AND
 * COMMANDS HAVE NO RESPONSE CHANNEL. A name or password it would refuse is
 * simply dropped on the board, and the setup screen would wait 45 s for a
 * test that never runs. So every rule is enforced HERE, with a sentence a
 * person can act on:
 *   - SSID: 1 to 32 BYTES of UTF-8 (not characters: "Café" is 5), no NUL;
 *   - password: empty (an open network), 8 to 63 printable ASCII characters
 *     (0x20-0x7E, a WPA passphrase), or exactly 64 hex digits (a raw key).
 */
export function argSetWifi(ssid: string, psk: string): Uint8Array {
  const s = utf8Encode(ssid);
  if (s.length === 0) throw new Error('Enter the network name (SSID).');
  if (utf8Decode(s) !== ssid) throw new Error('The network name contains a character that cannot be sent exactly.');
  if (s.indexOf(0) >= 0) throw new Error('The network name cannot contain a NUL character.');
  if (s.length > WIFI_SSID_MAX) {
    throw new Error(`The network name is ${s.length} bytes long; WiFi allows at most ${WIFI_SSID_MAX} `
      + '(accented letters take 2 bytes each, emoji 4).');
  }
  if (psk.length === 64) {
    if (!/^[0-9a-fA-F]{64}$/.test(psk)) {
      throw new Error('A 64-character password must be a raw key of 64 hex digits (0-9, a-f). '
        + 'A normal WiFi password is 8 to 63 characters.');
    }
  } else if (psk.length !== 0) {
    for (let i = 0; i < psk.length; i++) {
      const c = psk.charCodeAt(i);
      if (c < 0x20 || c > 0x7e) {
        throw new Error('The password can only contain plain letters, digits, punctuation and spaces '
          + '(printable ASCII); the monitor refuses anything else.');
      }
    }
    if (psk.length < 8 || psk.length > 63) {
      throw new Error(`A WiFi password is 8 to 63 characters (or 64 hex digits); this one is ${psk.length}. `
        + 'Leave it empty only for an open network.');
    }
  }
  const b = new Uint8Array(2 + s.length + psk.length);
  b[0] = s.length;
  b.set(s, 1);
  b[1 + s.length] = psk.length;
  for (let i = 0; i < psk.length; i++) b[2 + s.length + i] = psk.charCodeAt(i);
  return b;
}

/**
 * The board's side of argSetWifi (wifipol::parseSetWifi), for the simulator:
 * the same refusals, so the simulated board drops exactly what a real one
 * would. null = refused.
 */
export function parseSetWifiArg(arg: Uint8Array): { ssid: string; psk: string } | null {
  if (arg.length < 2) return null;
  const sl = arg[0];
  if (sl < 1 || sl > WIFI_SSID_MAX || sl + 2 > arg.length) return null;
  const pl = arg[1 + sl];
  if (2 + sl + pl !== arg.length) return null;
  if (pl !== 0 && (pl < 8 || pl > 64)) return null;
  const s = arg.subarray(1, 1 + sl);
  const p = arg.subarray(2 + sl);
  if (s.indexOf(0) >= 0) return null;
  const hex = (c: number) => (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);
  for (const c of p) if (pl === 64 ? !hex(c) : c < 0x20 || c > 0x7e) return null;
  return { ssid: utf8Decode(s), psk: String.fromCharCode(...p) };
}

/** Bytes in an uplink token (wifipol::kTokenBytes). */
export const UPLINK_TOKEN_BYTES = 32;

/**
 * The argument to Command.SetUplinkToken: the 64-hex token the
 * device-uplink-token edge function returned, as its 32 raw bytes. Refuses
 * anything else, and all-zero (the board refuses that as an erased buffer).
 */
export function argUplinkToken(hex64: string): Uint8Array {
  if (typeof hex64 !== 'string' || !/^[0-9a-fA-F]{64}$/.test(hex64)) {
    throw new Error('The uplink token from the cloud is not 64 hex digits; run setup again.');
  }
  const b = new Uint8Array(UPLINK_TOKEN_BYTES);
  for (let i = 0; i < UPLINK_TOKEN_BYTES; i++) b[i] = parseInt(hex64.slice(i * 2, i * 2 + 2), 16);
  if (b.every((x) => x === 0)) throw new Error('The uplink token from the cloud is all zeros, which the monitor refuses.');
  return b;
}
