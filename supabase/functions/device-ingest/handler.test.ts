/**
 * device-ingest's every status, against a fake database (no server, no network).
 *
 *   deno test supabase/functions
 *
 * The fake implements IngestDeps the way index.ts's real one behaves: lookup
 * finds only ACTIVE tokens, and writeLive refuses a second write for one board
 * inside 5 s (device_live_ingest's WHERE, 20261022120000_wifi_uplink.sql).
 */
import assert from 'node:assert/strict';
import { handleIngest, type IngestDeps, type LiveRow, MAX_BODY_BYTES } from './handler.ts';
import { crc16, sha256Hex } from '../_shared/uplink.ts';
import { GOLDEN_DEVICE_ID, UPLINK_JSON } from '../_shared/uplink_golden.ts';

const OWNER = '6f1c1b1e-0000-4000-8000-000000000001';
const TOKEN = '0123456789abcdef'.repeat(4);
const OTHER_TOKEN = 'fedcba9876543210'.repeat(4);
const T0 = 1_792_687_800_000;

interface Fake extends IngestDeps {
  writes: LiveRow[];
  touched: string[];
  clock: { ms: number };
}

async function fake(opts: { revoked?: boolean; device?: string; failLookup?: boolean; failTouch?: boolean } = {}): Promise<Fake> {
  const tokens = new Map([[await sha256Hex(TOKEN), {
    owner_id: OWNER, device_id: opts.device ?? GOLDEN_DEVICE_ID, revoked: !!opts.revoked,
  }]]);
  const lastWrite = new Map<string, number>();
  const clock = { ms: T0 };
  const writes: LiveRow[] = [];
  const touched: string[] = [];
  return {
    writes, touched, clock,
    lookupToken(hash) {
      if (opts.failLookup) return Promise.reject(new Error('connection refused'));
      const t = tokens.get(hash);
      return Promise.resolve(t && !t.revoked ? { owner_id: t.owner_id, device_id: t.device_id } : null);
    },
    writeLive(row) {
      const key = `${row.owner_id}:${row.device_id}`;
      const last = lastWrite.get(key);
      if (last !== undefined && clock.ms - last < 5000) return Promise.resolve('rate_limited' as const);
      lastWrite.set(key, clock.ms);
      writes.push(row);
      return Promise.resolve('written' as const);
    },
    touchToken(hash) {
      if (opts.failTouch) return Promise.reject(new Error('timeout'));
      touched.push(hash);
      return Promise.resolve();
    },
    now: () => clock.ms,
  };
}

function post(body: BodyInit | null, headers: Record<string, string> = {}, method = 'POST'): Request {
  return new Request('https://x.supabase.co/functions/v1/device-ingest', {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', ...headers },
    body,
  });
}

const body = (patch: Record<string, unknown> = {}) => JSON.stringify({ ...JSON.parse(UPLINK_JSON), ...patch });

async function expectStatus(res: Response, status: number, error?: string): Promise<Record<string, unknown>> {
  const j = await res.json();
  assert.equal(res.status, status, JSON.stringify(j));
  assert.match(res.headers.get('content-type') ?? '', /^application\/json/);
  if (error) {
    assert.equal(j.ok, false);
    assert.equal(j.error, error);
  }
  return j;
}

/** Runs `fn` with console.error / log / warn captured, so a test can prove the token never reaches a log. */
async function capturingLogs<T>(fn: () => Promise<T>): Promise<{ out: T; logs: string }> {
  const lines: string[] = [];
  const saved = { error: console.error, log: console.log, warn: console.warn };
  const grab = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); };
  console.error = grab; console.log = grab; console.warn = grab;
  try {
    return { out: await fn(), logs: lines.join('\n') };
  } finally {
    Object.assign(console, saved);
  }
}

Deno.test('200: the golden body is written with the decoded columns and the frames as sent', async () => {
  const db = await fake();
  const j = await expectStatus(await handleIngest(post(body()), db), 200);
  assert.deepEqual(j, { ok: true, server_epoch: Math.floor(T0 / 1000) });

  assert.equal(db.writes.length, 1);
  const g = JSON.parse(UPLINK_JSON);
  assert.deepEqual(db.writes[0], {
    owner_id: OWNER,                 // from the token's row, never from the body
    device_id: GOLDEN_DEVICE_ID,
    firmware: '0.35.0',
    variant: 1,
    uplink_seq: 7,
    boots: 42,
    uptime_ms: 123456000,
    device_epoch_s: 1792687796,
    time_synced: true,
    rssi: -63,
    free_heap: 81234,
    consecutive_fails: 0,
    volts: 12.61,
    amps: -0.12,
    temp_c: 18.5,
    soc_pct: 82.4,
    soh_pct: null,
    telemetry_flags: 0xd2,
    crank_count: 79,
    telemetry_b64: g.tel,
    raw_state_b64: g.raw,
    status_b64: g.st,
  });
  assert.deepEqual(db.touched, [await sha256Hex(TOKEN)]);
});

Deno.test('200: the response carries server_epoch in the form the firmware parses', async () => {
  const db = await fake();
  const text = await (await handleIngest(post(body()), db)).text();
  // uplink::parseServerEpoch looks for `"server_epoch":` followed by digits.
  assert.match(text, /"server_epoch":\d+/);
});

Deno.test('rssi 0 is the firmware\'s "unknown" and is stored as null', async () => {
  const db = await fake();
  await expectStatus(await handleIngest(post(body({ rssi: 0 })), db), 200);
  assert.equal(db.writes[0].rssi, null);
});

Deno.test('a Telemetry version the server does not know: frames stored, decoded columns null', async () => {
  const db = await fake();
  const tel = Uint8Array.from(atob(JSON.parse(UPLINK_JSON).tel), (c) => c.charCodeAt(0));
  tel[0] = 9;
  const crc = crc16(tel, 0, tel.length - 2);
  tel[26] = crc & 0xff; tel[27] = crc >> 8;
  const b64 = btoa(String.fromCharCode(...tel));
  await expectStatus(await handleIngest(post(body({ tel: b64 })), db), 200);
  const w = db.writes[0];
  assert.deepEqual([w.volts, w.amps, w.temp_c, w.soc_pct, w.soh_pct, w.telemetry_flags, w.crank_count],
    [null, null, null, null, null, null, null]);
  assert.equal(w.telemetry_b64, b64);
});

Deno.test('405: anything but POST', async () => {
  const db = await fake();
  for (const m of ['GET', 'PUT', 'DELETE', 'OPTIONS']) {
    const res = await handleIngest(post(null, {}, m), db);
    await expectStatus(res, 405, 'method_not_allowed');
    assert.equal(res.headers.get('allow'), 'POST');
  }
  assert.equal(db.writes.length, 0);
});

Deno.test('401: a missing or malformed bearer never reaches the database', async () => {
  let looked = 0;
  const db = await fake();
  const counting: IngestDeps = { ...db, lookupToken: (h) => { looked++; return db.lookupToken(h); } };
  for (const authorization of ['', 'Bearer', `bearer ${TOKEN}`, `Bearer ${TOKEN.toUpperCase()}`, `Bearer ${TOKEN.slice(2)}`,
    'Bearer eyJhbGciOiJIUzI1NiJ9.e30.sig', `Basic ${TOKEN}`]) {
    await expectStatus(await handleIngest(post(body(), { authorization }), counting), 401, 'bad_bearer');
  }
  const noHeader = new Request('https://x/functions/v1/device-ingest', { method: 'POST', body: body() });
  await expectStatus(await handleIngest(noHeader, counting), 401, 'bad_bearer');
  assert.equal(looked, 0);
  assert.equal(db.writes.length, 0);
});

Deno.test('401: an unknown token, and a revoked one, are both token_rejected', async () => {
  const db = await fake();
  await expectStatus(await handleIngest(post(body(), { authorization: `Bearer ${OTHER_TOKEN}` }), db), 401, 'token_rejected');
  const revoked = await fake({ revoked: true });
  await expectStatus(await handleIngest(post(body()), revoked), 401, 'token_rejected');
  assert.equal(db.writes.length + revoked.writes.length, 0);
  assert.equal(revoked.touched.length, 0);
});

Deno.test('409: a body whose dev is not the token\'s device is refused, not filed under it', async () => {
  const db = await fake({ device: 'aabbcc010203' });
  await expectStatus(await handleIngest(post(body()), db), 409, 'device_mismatch');
  assert.equal(db.writes.length, 0);
});

Deno.test('429: a second post inside 5 s; accepted again once 5 s have passed', async () => {
  const db = await fake();
  await expectStatus(await handleIngest(post(body()), db), 200);
  db.clock.ms += 4999;
  const res = await handleIngest(post(body({ seq: 8 })), db);
  const j = await expectStatus(res, 429, 'rate_limited');
  assert.equal(res.headers.get('retry-after'), '5');
  assert.equal(j.retry_after_s, 5);
  db.clock.ms += 1;
  await expectStatus(await handleIngest(post(body({ seq: 9 })), db), 200);
  assert.deepEqual(db.writes.map((w) => w.uplink_seq), [7, 9]);
  assert.equal(db.touched.length, 2);
});

Deno.test('413: over 4096 bytes, by Content-Length or by what actually arrives', async () => {
  const db = await fake();
  const big = body({ pad: 'x'.repeat(MAX_BODY_BYTES) });
  await expectStatus(await handleIngest(post(big), db), 413, 'body_too_large');
  // A declared length over the cap is refused before the body is read.
  await expectStatus(await handleIngest(post(body(), { 'content-length': String(MAX_BODY_BYTES + 1) }), db), 413, 'body_too_large');
  // A chunked body declares nothing; the cap still holds.
  const chunk = new TextEncoder().encode('x'.repeat(1000));
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(c) { if (sent++ < 10) c.enqueue(chunk); else c.close(); },
  });
  await expectStatus(await handleIngest(post(stream), db), 413, 'body_too_large');
  assert.equal(db.writes.length, 0);
});

Deno.test('a body of exactly 4096 bytes is read (the cap is inclusive)', async () => {
  const db = await fake();
  const base = body();
  const padded = base.slice(0, -1) + ',"pad":"' + 'x'.repeat(MAX_BODY_BYTES - base.length - 9) + '"}';
  assert.equal(new TextEncoder().encode(padded).length, MAX_BODY_BYTES);
  await expectStatus(await handleIngest(post(padded), db), 200);
});

Deno.test('400: malformed JSON, and every validator code, with the field it names', async () => {
  const db = await fake();
  await expectStatus(await handleIngest(post('{"v":1,'), db), 400, 'bad_json');
  await expectStatus(await handleIngest(post(''), db), 400, 'bad_json');
  await expectStatus(await handleIngest(post(new Uint8Array([0x7b, 0xff, 0x7d])), db), 400, 'bad_json'); // not UTF-8
  await expectStatus(await handleIngest(post('[1,2]'), db), 400, 'not_object');
  await expectStatus(await handleIngest(post(body({ v: 2 })), db), 400, 'bad_version');

  const cases: [Record<string, unknown>, string, string][] = [
    [{ dev: '441D644F733A' }, 'bad_field', 'dev'],
    [{ rssi: 200 }, 'bad_field', 'rssi'],
    [{ tel: 'not base64!' }, 'bad_base64', 'tel'],
    [{ raw: JSON.parse(UPLINK_JSON).st }, 'bad_length', 'raw'],
  ];
  const g = JSON.parse(UPLINK_JSON);
  const st = Uint8Array.from(atob(g.st), (c) => c.charCodeAt(0));
  st[3] ^= 0x10;
  cases.push([{ st: btoa(String.fromCharCode(...st)) }, 'bad_crc', 'st']);
  for (const [patch, error, field] of cases) {
    const j = await expectStatus(await handleIngest(post(body(patch)), db), 400, error);
    assert.equal(j.field, field);
  }
  assert.equal(db.writes.length, 0);
});

Deno.test('500 when the database fails, and the token is in no response and no log', async () => {
  const db = await fake({ failLookup: true });
  const { out: res, logs } = await capturingLogs(() => handleIngest(post(body()), db));
  const text = await res.text();
  assert.equal(res.status, 500);
  assert.equal(JSON.parse(text).error, 'server_error');
  assert.ok(!text.includes(TOKEN));
  assert.ok(logs.length > 0, 'the failure is logged');
  assert.ok(!logs.includes(TOKEN), 'the token must never be logged');
});

Deno.test('a failed last_used_at stamp does not fail a stored snapshot', async () => {
  const db = await fake({ failTouch: true });
  const { out: res, logs } = await capturingLogs(() => handleIngest(post(body()), db));
  await expectStatus(res, 200);
  assert.equal(db.writes.length, 1);
  assert.ok(!logs.includes(TOKEN));
});
