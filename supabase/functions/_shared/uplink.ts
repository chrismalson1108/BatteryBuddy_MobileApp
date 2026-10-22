/**
 * The WiFi uplink's body: validation and decoding, with no I/O.
 *
 * The board (firmware 0.35.0, `batterybuddy_wifi16`) POSTs the JSON built by
 * the firmware's src/UplinkPayload.h `uplink::buildJson` to device-ingest. Its
 * keys are the contract:
 *
 *   v dev fw var seq boots up ep sync rssi heap fails tel raw st
 *
 * ⚠️ tel / raw / st ARE THE BLE FRAMES, BYTE FOR BYTE (Telemetry 28 B, RawState
 * 124 B, Status 40 B), base64-encoded with their own trailing CRC-16. The app
 * decodes the cloud copy with the same src/device/codec.ts it uses over BLE,
 * so there is no second encoding of the same numbers to drift. This file
 * checks each frame's length and CRC and decodes only Telemetry, into the
 * convenience columns of device_live.
 *
 * ⚠️ PURE AND IMPORT-FREE ON PURPOSE. The Deno tests (uplink.test.ts beside
 * this file) and the app's jest suite (__tests__/wifiUplinkCloud.test.ts) both
 * import it, offline: the jest test decodes the same frames with codec.ts and
 * fails if the two decoders disagree. Nothing here may use a Deno-only API.
 */

/* --------------------------------- sizes --------------------------------- */

export const PAYLOAD_VERSION = 1;
/** Telemetry, RawState and Status frame sizes: firmware wire::SIZE_*, app contract.ts SIZE.* */
export const FRAME_BYTES = { tel: 28, raw: 124, st: 40 } as const;
export type FrameKey = keyof typeof FRAME_BYTES;
/**
 * Telemetry versions whose bytes 0-27 have the layout decodeTelemetry reads
 * (the app's MIN_CONTRACT_VERSION..CONTRACT_VERSION). A frame of any other
 * version is stored, but its convenience columns are left NULL rather than
 * filled from offsets that may no longer mean what they meant.
 */
export const KNOWN_TELEMETRY_VERSIONS: readonly number[] = [1, 2];

const U32_MAX = 0xffffffff;
const DEVICE_ID = /^[0-9a-f]{12}$/;
const FIRMWARE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const BEARER = /^Bearer ([0-9a-f]{64})$/;

/* ------------------------------- CRC-16 ---------------------------------- */

/**
 * CRC-16/CCITT-FALSE: poly 0x1021, init 0xFFFF, no reflection, no xorout.
 * Check value: "123456789" -> 0x29B1. The same CRC as codec.ts crc16 and the
 * firmware's BleWire.h; every frame carries it little-endian in its last two bytes.
 */
export function crc16(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let crc = 0xffff;
  for (let i = start; i < end; i++) {
    crc ^= bytes[i] << 8;
    for (let b = 0; b < 8; b++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

/** True when `frame`'s last two bytes (LE) are the CRC of everything before them. */
export function frameCrcOk(frame: Uint8Array): boolean {
  if (frame.length < 3) return false;
  const got = frame[frame.length - 2] | (frame[frame.length - 1] << 8);
  return crc16(frame, 0, frame.length - 2) === got;
}

/* ------------------------------- base64 ---------------------------------- */

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_STRICT = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/**
 * RFC 4648 base64 WITH padding, as the firmware's uplink::base64 writes it.
 * Returns null for anything else (whitespace, URL-safe alphabet, missing
 * padding), rather than decoding leniently: the frames are checked byte for
 * byte afterwards, and a lenient decoder only moves the error somewhere less clear.
 */
export function base64Decode(s: string): Uint8Array | null {
  if (typeof s !== 'string' || !B64_STRICT.test(s)) return null;
  const pad = s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((s.length / 4) * 3 - pad);
  let o = 0;
  for (let i = 0; i < s.length; i += 4) {
    const a = B64.indexOf(s[i]);
    const b = B64.indexOf(s[i + 1]);
    const c = s[i + 2] === '=' ? 0 : B64.indexOf(s[i + 2]);
    const d = s[i + 3] === '=' ? 0 : B64.indexOf(s[i + 3]);
    const v = (a << 18) | (b << 12) | (c << 6) | d;
    if (o < out.length) out[o++] = (v >> 16) & 0xff;
    if (o < out.length) out[o++] = (v >> 8) & 0xff;
    if (o < out.length) out[o++] = v & 0xff;
  }
  return out;
}

/* ------------------------------ the body --------------------------------- */

export interface UplinkPayload {
  v: 1;
  dev: string;
  fw: string;
  var: number;
  seq: number;
  boots: number;
  up: number;
  ep: number;
  sync: boolean;
  /** dBm; 0 means the board did not know it, and is stored as NULL. */
  rssi: number;
  heap: number;
  fails: number;
  /** The base64 strings exactly as received, stored in device_live. */
  tel: string;
  raw: string;
  st: string;
  /** The decoded, length- and CRC-checked frames. */
  frames: Record<FrameKey, Uint8Array>;
}

export type UplinkError =
  | 'not_object'   // the JSON is not an object
  | 'bad_version'  // v is not 1
  | 'bad_field'    // a key is missing, has the wrong type, or is out of range
  | 'bad_base64'   // a frame is not padded RFC 4648 base64
  | 'bad_length'   // a frame decodes to the wrong number of bytes
  | 'bad_crc';     // a frame's trailing CRC-16 does not match its bytes

export type Validation =
  | { ok: true; payload: UplinkPayload }
  | { ok: false; error: UplinkError; field?: string };

const isObject = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);
const intIn = (x: unknown, lo: number, hi: number): x is number =>
  typeof x === 'number' && Number.isInteger(x) && x >= lo && x <= hi;

/**
 * Checks a parsed body against the v1 schema. Every key is required; a key
 * this version does not know is ignored. Ranges are the firmware's C types
 * (UplinkPayload.h `Payload`), so the widest body the firmware can build -
 * every u32 at 0xFFFFFFFF, rssi -128, fw 255.255.255 - is accepted and fits
 * its column.
 */
export function validatePayload(json: unknown): Validation {
  if (!isObject(json)) return { ok: false, error: 'not_object' };
  if (json.v !== PAYLOAD_VERSION) return { ok: false, error: 'bad_version', field: 'v' };
  const bad = (field: string): Validation => ({ ok: false, error: 'bad_field', field });

  const { dev, fw, sync } = json;
  if (typeof dev !== 'string' || !DEVICE_ID.test(dev)) return bad('dev');
  const fwm = typeof fw === 'string' ? fw.match(FIRMWARE) : null;
  if (!fwm || fwm.slice(1).some((p) => Number(p) > 255)) return bad('fw');
  if (!intIn(json.var, 0, 255)) return bad('var');
  for (const k of ['seq', 'boots', 'up', 'ep', 'heap'] as const) {
    if (!intIn(json[k], 0, U32_MAX)) return bad(k);
  }
  if (typeof sync !== 'boolean') return bad('sync');
  if (!intIn(json.rssi, -128, 127)) return bad('rssi');
  if (!intIn(json.fails, 0, 0xffff)) return bad('fails');

  const frames = {} as Record<FrameKey, Uint8Array>;
  for (const k of Object.keys(FRAME_BYTES) as FrameKey[]) {
    const s = json[k];
    if (typeof s !== 'string') return bad(k);
    const bytes = base64Decode(s);
    if (!bytes) return { ok: false, error: 'bad_base64', field: k };
    if (bytes.length !== FRAME_BYTES[k]) return { ok: false, error: 'bad_length', field: k };
    if (!frameCrcOk(bytes)) return { ok: false, error: 'bad_crc', field: k };
    frames[k] = bytes;
  }

  return {
    ok: true,
    payload: {
      v: PAYLOAD_VERSION, dev: dev as string, fw: fw as string,
      var: json.var as number, seq: json.seq as number, boots: json.boots as number,
      up: json.up as number, ep: json.ep as number, sync: sync as boolean,
      rssi: json.rssi as number, heap: json.heap as number, fails: json.fails as number,
      tel: json.tel as string, raw: json.raw as string, st: json.st as string,
      frames,
    },
  };
}

/* ------------------------------ Telemetry -------------------------------- */

/** Telemetry flag bits used here (contract.ts TFlag, firmware TF_*). */
export const TEL_SOC_VALID = 0x10;
export const TEL_SOH_VALID = 0x20;
const INT32_MIN = -0x80000000;
const INT16_MIN = -0x8000;

export interface TelemetryDecoded {
  version: number;
  flags: number;
  uptimeMs: number;
  volts: number | null;
  amps: number | null;
  tempC: number | null;
  socPct: number | null;
  sohPct: number | null;
  crankCount: number;
}

/**
 * The 28-byte Telemetry frame, little-endian (codec.ts decodeTelemetry):
 *
 *   0 version   1 flags   2-5 uptimeMs u32
 *   6-9 volts i32 uV (INT32_MIN = none)   10-13 amps i32 uA (INT32_MIN = none)
 *   14-15 temp i16 centi-degC (INT16_MIN = none)
 *   16-17 SoC u16 permille, only with SOC_VALID   18-19 SoH u16 permille, only with SOH_VALID
 *   20-23 netAh i32 mAh   24-25 crankCount u16   26-27 CRC
 *
 * ⚠️ THE SENTINELS ARE NULL, NOT NUMBERS. INT32_MIN volts is "no ADC", not
 * -2147 V; INT16_MIN is "no temperature sensor", not -327.68 C; a SoC without
 * SOC_VALID is not a state of charge. Callers check length and CRC first
 * (validatePayload); this only reads offsets.
 */
export function decodeTelemetry(bytes: Uint8Array): TelemetryDecoded {
  if (bytes.length < FRAME_BYTES.tel) throw new Error(`telemetry: ${bytes.length} bytes, need ${FRAME_BYTES.tel}`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const flags = dv.getUint8(1);
  const volts = dv.getInt32(6, true);
  const amps = dv.getInt32(10, true);
  const temp = dv.getInt16(14, true);
  return {
    version: dv.getUint8(0),
    flags,
    uptimeMs: dv.getUint32(2, true),
    volts: volts === INT32_MIN ? null : volts / 1e6,
    amps: amps === INT32_MIN ? null : amps / 1e6,
    tempC: temp === INT16_MIN ? null : temp / 100,
    socPct: flags & TEL_SOC_VALID ? dv.getUint16(16, true) / 10 : null,
    sohPct: flags & TEL_SOH_VALID ? dv.getUint16(18, true) / 10 : null,
    crankCount: dv.getUint16(24, true),
  };
}

/* ------------------------------ the token -------------------------------- */

/**
 * The 64 lowercase hex characters of `Authorization: Bearer <token>`, or null.
 * Exactly the firmware's uplink::bearer form: one space, lowercase, no
 * trailing whitespace. Anything else is not a board's token.
 */
export function parseBearer(header: string | null | undefined): string | null {
  if (typeof header !== 'string') return null;
  const m = header.match(BEARER);
  return m ? m[1] : null;
}

/** Lowercase hex of `bytes`. */
export function toHex(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += b.toString(16).padStart(2, '0');
  return s;
}

/**
 * SHA-256 of the token's 64-character hex TEXT (not of its 32 raw bytes), as
 * 64 lowercase hex. That text is what the app receives, what the board sends,
 * and what device_uplink_tokens.token_sha256 is the hash of: the plaintext is
 * never stored.
 */
export async function sha256Hex(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return toHex(new Uint8Array(digest));
}
