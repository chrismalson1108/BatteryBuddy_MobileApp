/**
 * device-uplink-token against a fake auth server and a fake token table.
 *
 *   deno test supabase/functions
 *
 * The fake rotateToken does what rotate_device_uplink_token does
 * (20261022120000_wifi_uplink.sql): revoke the pair's active rows, insert the
 * new hash. The fake deviceOwned answers for (ownerId, deviceId) only, as the
 * real query filters on owner_id = the caller as well as on RLS.
 */
import assert from 'node:assert/strict';
import { handleMintToken, type MintDeps } from './handler.ts';
import { sha256Hex } from '../_shared/uplink.ts';

const ALICE = '00000000-0000-4000-8000-00000000a11c';
const BOB = '00000000-0000-4000-8000-0000000000b0';
const JWT = { [ALICE]: 'Bearer alice.jwt.sig', [BOB]: 'Bearer bob.jwt.sig' };
const DEV = '441d644f733a';
const BOBS_DEV = 'aabbcc010203';

interface Row { owner_id: string; device_id: string; token_sha256: string; revoked_at: number | null }
interface Fake extends MintDeps { rows: Row[]; ownedCalls: [string, string][] }

function fake(randomBytes?: (n: number) => Uint8Array): Fake {
  const users = new Map([[JWT[ALICE], ALICE], [JWT[BOB], BOB]]);
  const devices = new Set([`${ALICE}:${DEV}`, `${BOB}:${BOBS_DEV}`]);
  const rows: Row[] = [];
  const ownedCalls: [string, string][] = [];
  let t = 0;
  return {
    rows, ownedCalls, randomBytes,
    getUserId: (authorization) => Promise.resolve(users.get(authorization) ?? null),
    deviceOwned(_authorization, ownerId, deviceId) {
      ownedCalls.push([ownerId, deviceId]);
      return Promise.resolve(devices.has(`${ownerId}:${deviceId}`));
    },
    rotateToken(ownerId, deviceId, tokenSha256) {
      t++;
      for (const r of rows) if (r.owner_id === ownerId && r.device_id === deviceId && r.revoked_at === null) r.revoked_at = t;
      rows.push({ owner_id: ownerId, device_id: deviceId, token_sha256: tokenSha256, revoked_at: null });
      return Promise.resolve();
    },
  };
}

function mint(payload: unknown, authorization: string | null = JWT[ALICE], method = 'POST'): Request {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (authorization !== null) headers.authorization = authorization;
  return new Request('https://x.supabase.co/functions/v1/device-uplink-token', {
    method, headers, body: method === 'GET' ? null : typeof payload === 'string' ? payload : JSON.stringify(payload),
  });
}

async function expectStatus(res: Response, status: number, error?: string): Promise<Record<string, unknown>> {
  const j = await res.json();
  assert.equal(res.status, status, JSON.stringify(j));
  assert.equal(res.headers.get('cache-control'), 'no-store');
  if (error) assert.equal(j.error, error);
  return j;
}

Deno.test('200: a 64-hex token, returned once; only its sha256 is stored', async () => {
  const db = fake();
  const j = await expectStatus(await handleMintToken(mint({ device_id: DEV }), db), 200);
  assert.deepEqual(Object.keys(j).sort(), ['device_id', 'token']);
  assert.equal(j.device_id, DEV);
  const token = j.token as string;
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.equal(db.rows.length, 1);
  assert.deepEqual(db.rows[0], { owner_id: ALICE, device_id: DEV, token_sha256: await sha256Hex(token), revoked_at: null });
  assert.ok(!JSON.stringify(db.rows).includes(token), 'the plaintext is never stored');
});

Deno.test('minting again revokes the previous token; one active row per board', async () => {
  const db = fake();
  const first = (await (await handleMintToken(mint({ device_id: DEV }), db)).json()).token;
  const second = (await (await handleMintToken(mint({ device_id: DEV }), db)).json()).token;
  assert.notEqual(first, second);
  assert.equal(db.rows.length, 2);
  assert.equal(db.rows[0].token_sha256, await sha256Hex(first));
  assert.notEqual(db.rows[0].revoked_at, null);
  assert.equal(db.rows[1].token_sha256, await sha256Hex(second));
  assert.equal(db.rows[1].revoked_at, null);
  assert.equal(db.rows.filter((r) => r.revoked_at === null).length, 1);
});

Deno.test('device_id is lowercased, then must be 12 hex', async () => {
  const db = fake();
  const j = await expectStatus(await handleMintToken(mint({ device_id: DEV.toUpperCase() }), db), 200);
  assert.equal(j.device_id, DEV);
  assert.equal(db.rows[0].device_id, DEV);
});

Deno.test('400: a body that is not JSON, or a device_id that is not 12 hex', async () => {
  const db = fake();
  await expectStatus(await handleMintToken(mint('{device_id:'), db), 400, 'bad_json');
  for (const payload of [{}, { device_id: '441d644f733' }, { device_id: '441d644f733ag' }, { device_id: '441d644f733g' },
    { device_id: 441644733 }, { device_id: null }, null, [DEV], JSON.stringify(DEV)]) {
    await expectStatus(await handleMintToken(mint(payload), db), 400, 'bad_device_id');
  }
  assert.equal(db.rows.length, 0);
});

Deno.test('401: no JWT, a malformed header, or a JWT that is not a signed-in user', async () => {
  const db = fake();
  await expectStatus(await handleMintToken(mint({ device_id: DEV }, null), db), 401, 'unauthorized');
  await expectStatus(await handleMintToken(mint({ device_id: DEV }, 'alice.jwt.sig'), db), 401, 'unauthorized');
  // The bare anon key is a valid project JWT (the gateway lets it through) but no user.
  await expectStatus(await handleMintToken(mint({ device_id: DEV }, 'Bearer anon.key.jwt'), db), 401, 'unauthorized');
  assert.equal(db.rows.length, 0);
  assert.equal(db.ownedCalls.length, 0);
});

Deno.test('404: a board the caller does not own, including one another account owns', async () => {
  const db = fake();
  await expectStatus(await handleMintToken(mint({ device_id: 'ffffffffffff' }), db), 404, 'device_not_found');
  await expectStatus(await handleMintToken(mint({ device_id: BOBS_DEV }), db), 404, 'device_not_found');
  // The ownership question is asked for the CALLER, never for whoever owns the board.
  assert.deepEqual(db.ownedCalls, [[ALICE, 'ffffffffffff'], [ALICE, BOBS_DEV]]);
  assert.equal(db.rows.length, 0);
  // Bob can mint for his own board.
  await expectStatus(await handleMintToken(mint({ device_id: BOBS_DEV }, JWT[BOB]), db), 200);
});

Deno.test('405 for anything but POST; 413 for an oversized body', async () => {
  const db = fake();
  const res = await handleMintToken(mint(null, JWT[ALICE], 'GET'), db);
  await expectStatus(res, 405, 'method_not_allowed');
  await expectStatus(await handleMintToken(mint({ device_id: DEV, pad: 'x'.repeat(2000) }), db), 413, 'body_too_large');
  assert.equal(db.rows.length, 0);
});

Deno.test('500, storing nothing, when the random source returns zeros (the board refuses an all-zero token)', async () => {
  const db = fake((n) => new Uint8Array(n));
  const saved = console.error;
  console.error = () => {};
  try {
    await expectStatus(await handleMintToken(mint({ device_id: DEV }), db), 500, 'server_error');
  } finally {
    console.error = saved;
  }
  assert.equal(db.rows.length, 0);
});

Deno.test('a failed rotation is a 500 and returns no token', async () => {
  const db = fake();
  const failing: MintDeps = { ...db, rotateToken: () => Promise.reject(new Error('unique violation')) };
  const saved = console.error;
  const logs: string[] = [];
  console.error = (...a: unknown[]) => { logs.push(a.map(String).join(' ')); };
  try {
    const j = await expectStatus(await handleMintToken(mint({ device_id: DEV }), failing), 500, 'server_error');
    assert.equal(j.token, undefined);
  } finally {
    console.error = saved;
  }
  assert.ok(logs.length > 0);
  assert.ok(!logs.some((l) => /[0-9a-f]{64}/.test(l)), 'no token-shaped string is logged');
});
