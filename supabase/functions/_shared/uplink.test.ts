/**
 * The uplink body's validator and decoder, against the firmware's own bytes.
 *
 *   deno test supabase/functions          (no permissions, no network)
 *
 * ⚠️ UPLINK_JSON IS A SHARED LITERAL (uplink_golden.ts): the firmware's
 * uplink::buildJson output, pinned in the firmware repo's
 * test/uplinkpayload_vectors.cpp as kUplinkJson, whose comment names this
 * file. This file parses that exact string with the function's own validator
 * and asserts the numbers the firmware packed. Change one side, change both.
 */
import assert from 'node:assert/strict';
import {
  base64Decode, crc16, decodeTelemetry, FRAME_BYTES, frameCrcOk, parseBearer, sha256Hex, toHex,
  validatePayload, type FrameKey,
} from './uplink.ts';
import { TELEMETRY_PARKED_HEX, UPLINK_JSON } from './uplink_golden.ts';

const golden = () => JSON.parse(UPLINK_JSON) as Record<string, unknown>;
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromHex = (h: string) => new Uint8Array(h.match(/../g)!.map((x) => parseInt(x, 16)));

/** Re-seal: write the CRC of bytes [0, len-2) into the last two, little-endian. */
function seal(frame: Uint8Array): Uint8Array {
  const crc = crc16(frame, 0, frame.length - 2);
  frame[frame.length - 2] = crc & 0xff;
  frame[frame.length - 1] = crc >> 8;
  return frame;
}

function rejects(body: Record<string, unknown>, error: string, field?: string) {
  const v = validatePayload(body);
  assert.equal(v.ok, false, `expected ${error}${field ? ` on ${field}` : ''}`);
  if (!v.ok) {
    assert.equal(v.error, error);
    assert.equal(v.field, field);
  }
}

Deno.test('CRC-16/CCITT-FALSE check value: "123456789" -> 0x29B1', () => {
  assert.equal(crc16(new TextEncoder().encode('123456789')), 0x29b1);
  assert.equal(crc16(new Uint8Array(0)), 0xffff);
});

Deno.test('the firmware golden validates, and every frame has its length and a good CRC', () => {
  const v = validatePayload(golden());
  assert.ok(v.ok);
  if (!v.ok) return;
  const p = v.payload;
  assert.deepEqual(
    [p.v, p.dev, p.fw, p.var, p.seq, p.boots, p.up, p.ep, p.sync, p.rssi, p.heap, p.fails],
    [1, '441d644f733a', '0.35.0', 1, 7, 42, 123456000, 1792687796, true, -63, 81234, 0]);
  for (const k of Object.keys(FRAME_BYTES) as FrameKey[]) {
    assert.equal(p.frames[k].length, FRAME_BYTES[k], k);
    assert.ok(frameCrcOk(p.frames[k]), k);
    assert.equal(p[k], golden()[k], `${k} kept as received`);
  }
  assert.equal(toHex(p.frames.tel), TELEMETRY_PARKED_HEX);
});

Deno.test('the golden Telemetry decodes to the numbers the firmware packed', () => {
  const v = validatePayload(golden());
  assert.ok(v.ok);
  if (!v.ok) return;
  assert.deepEqual(decodeTelemetry(v.payload.frames.tel), {
    version: 2,
    flags: 0xd2,
    uptimeMs: 123456000,
    volts: 12.61,
    amps: -0.12,
    tempC: 18.5,
    socPct: 82.4,
    sohPct: null, // SOH_VALID (0x20) is not in 0xd2
    crankCount: 79,
  });
});

Deno.test('Telemetry sentinels are null, not numbers', () => {
  const t = fromHex(TELEMETRY_PARKED_HEX);
  const dv = new DataView(t.buffer);
  dv.setInt32(6, -0x80000000, true);   // volts: no ADC
  dv.setInt32(10, -0x80000000, true);  // amps: no ADC
  dv.setInt16(14, -0x8000, true);      // temp: no sensor
  dv.setUint8(1, 0x02);                // AT_REST only: SoC bytes 0x0338 present but not valid
  dv.setUint16(18, 900, true);         // SoH bytes present, SOH_VALID clear
  const d = decodeTelemetry(seal(t));
  assert.deepEqual([d.volts, d.amps, d.tempC, d.socPct, d.sohPct], [null, null, null, null, null]);

  dv.setUint8(1, 0x30);                // SOC_VALID | SOH_VALID
  const e = decodeTelemetry(seal(t));
  assert.equal(e.socPct, 82.4);
  assert.equal(e.sohPct, 90);
});

Deno.test('a flipped bit anywhere in any frame is a CRC error naming that frame', () => {
  const v = validatePayload(golden());
  assert.ok(v.ok);
  if (!v.ok) return;
  for (const k of Object.keys(FRAME_BYTES) as FrameKey[]) {
    for (let i = 0; i < FRAME_BYTES[k]; i++) {
      for (const bit of [0x01, 0x80]) {
        const f = v.payload.frames[k].slice();
        f[i] ^= bit;
        rejects({ ...golden(), [k]: b64(f) }, 'bad_crc', k);
      }
    }
  }
});

Deno.test('a frame of the wrong length is refused even when its CRC is right', () => {
  const v = validatePayload(golden());
  assert.ok(v.ok);
  if (!v.ok) return;
  for (const k of Object.keys(FRAME_BYTES) as FrameKey[]) {
    const n = FRAME_BYTES[k];
    const short = seal(v.payload.frames[k].slice(0, n - 1));
    const long = new Uint8Array(n + 1);
    long.set(v.payload.frames[k].subarray(0, n - 2));
    rejects({ ...golden(), [k]: b64(short) }, 'bad_length', k);
    rejects({ ...golden(), [k]: b64(seal(long)) }, 'bad_length', k);
    rejects({ ...golden(), [k]: '' }, 'bad_length', k);
  }
  // The frames are not interchangeable: Status where Telemetry belongs.
  rejects({ ...golden(), tel: golden().st }, 'bad_length', 'tel');
});

Deno.test('frames must be padded RFC 4648 base64 strings', () => {
  const tel = golden().tel as string;
  rejects({ ...golden(), tel: tel.replace(/=+$/, '') }, 'bad_base64', 'tel');           // padding dropped
  rejects({ ...golden(), tel: tel.replace(/\//g, '_').replace(/\+/g, '-') }, 'bad_base64', 'tel'); // URL-safe
  rejects({ ...golden(), raw: ` ${golden().raw}` }, 'bad_base64', 'raw');
  rejects({ ...golden(), st: 'A=AA' }, 'bad_base64', 'st');
  rejects({ ...golden(), st: 42 }, 'bad_field', 'st');
  const { raw: _raw, ...noRaw } = golden();
  rejects(noRaw, 'bad_field', 'raw');
});

Deno.test('base64Decode agrees with atob on every length, and refuses what atob would bend', () => {
  for (let n = 0; n <= 10; n++) {
    const bytes = crypto.getRandomValues(new Uint8Array(n));
    assert.deepEqual(base64Decode(b64(bytes)), bytes, `n=${n}`);
  }
  for (const bad of ['A', 'AA', 'AAA', 'AA=A', '====', 'AAAA====', 'AA\nAA', 'é']) {
    assert.equal(base64Decode(bad), null, JSON.stringify(bad));
  }
});

Deno.test('v must be exactly the number 1', () => {
  for (const v of [0, 2, '1', 1.5, null, true]) rejects({ ...golden(), v }, 'bad_version', 'v');
  const { v: _v, ...noV } = golden();
  rejects(noV, 'bad_version', 'v');
});

Deno.test('dev must be 12 lowercase hex characters', () => {
  for (const dev of ['441D644F733A', '441d644f733', '441d644f733a0', '441d644f733g', ' 441d644f733a', 441644733, null]) {
    rejects({ ...golden(), dev }, 'bad_field', 'dev');
  }
});

Deno.test('every other field is checked against the firmware\'s C type', () => {
  const cases: [string, unknown][] = [
    ['fw', '0.35'], ['fw', '0.35.0.1'], ['fw', '256.0.0'], ['fw', 'v0.35.0'], ['fw', 35],
    ['var', -1], ['var', 256], ['var', 1.5], ['var', '1'],
    ['seq', -1], ['seq', 2 ** 32], ['seq', '7'],
    ['boots', 2 ** 32], ['up', -1], ['ep', 1.25], ['heap', 2 ** 32],
    ['sync', 'true'], ['sync', 1],
    ['rssi', -129], ['rssi', 128], ['rssi', -63.5],
    ['fails', -1], ['fails', 65536],
  ];
  for (const [field, value] of cases) rejects({ ...golden(), [field]: value }, 'bad_field', field);
  for (const k of ['fw', 'var', 'seq', 'boots', 'up', 'ep', 'sync', 'rssi', 'heap', 'fails']) {
    const body = golden();
    delete body[k];
    rejects(body, 'bad_field', k);
  }
});

Deno.test('the widest body the firmware can build is accepted (uplinkpayload_vectors "w")', () => {
  const max = 0xffffffff;
  const v = validatePayload({
    ...golden(), fw: '255.255.255', var: 255, seq: max, boots: max, up: max, ep: max, rssi: -128, heap: max, fails: 0xffff,
  });
  assert.ok(v.ok);
});

Deno.test('a key this version does not know is ignored; a body that is not an object is refused', () => {
  assert.ok(validatePayload({ ...golden(), later: 'field' }).ok);
  for (const body of [null, [], 'x', 1, true]) {
    const v = validatePayload(body);
    assert.equal(v.ok, false);
    if (!v.ok) assert.equal(v.error, 'not_object');
  }
});

Deno.test('parseBearer takes exactly "Bearer " + 64 lowercase hex', () => {
  const tok = 'ab'.repeat(32);
  assert.equal(parseBearer(`Bearer ${tok}`), tok);
  for (const h of [
    null, undefined, '', tok, `bearer ${tok}`, `Bearer  ${tok}`, `Bearer ${tok} `, `Bearer ${tok}\n`,
    `Bearer ${tok.toUpperCase()}`, `Bearer ${tok.slice(1)}`, `Bearer ${tok}a`, `Bearer ${'g'.repeat(64)}`,
    'Bearer eyJhbGciOiJIUzI1NiJ9.e30.x',
  ]) {
    assert.equal(parseBearer(h), null, JSON.stringify(h));
  }
});

Deno.test('sha256Hex is SHA-256 of the text, as 64 lowercase hex', async () => {
  assert.equal(await sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.match(await sha256Hex('ab'.repeat(32)), /^[0-9a-f]{64}$/);
});
