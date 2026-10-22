/**
 * device-uplink-token: mint the bearer token a wifi16 board posts with.
 *
 *   POST /functions/v1/device-uplink-token
 *   Authorization: Bearer <the signed-in app's Supabase JWT>
 *   body: {"device_id":"<12 hex>"}
 *
 *   200 {"token":"<64 lowercase hex>","device_id":"<12 hex>"}
 *   400 bad_json | bad_device_id
 *   401 unauthorized              no JWT, or not a signed-in user (the bare anon key is not one)
 *   404 device_not_found          no devices row (caller, device_id)
 *   405 method_not_allowed
 *   413 body_too_large
 *   500 server_error
 *
 * The app sends the token to the board over BLE (SetUplinkToken, 0x11) and
 * the board sends it back in every device-ingest request.
 *
 * ⚠️ THE PLAINTEXT EXISTS ONLY IN THIS RESPONSE. device_uplink_tokens stores
 * sha256 of it; nothing logs it. A lost token is replaced, never recovered:
 * each mint REVOKES the pair's previous token, so re-running setup in the app
 * is how a leaked token is killed.
 *
 * ⚠️ OWNERSHIP IS CHECKED WITH THE CALLER'S OWN JWT, so row level security
 * applies, AND with owner_id = the caller in the filter. The second half is
 * not redundant: devices_select also lets a fleet sharer READ a device
 * (can_read_vehicle), and a sharer must not be able to point another owner's
 * board at a token they hold. Possession of the board is not proven - the
 * accepted BLE risk (CLAUDE.md D2), see docs/SUPABASE.md.
 */
import { fail, json, parseJsonBody, readCapped } from '../_shared/http.ts';
import { sha256Hex, toHex } from '../_shared/uplink.ts';

export const TOKEN_BYTES = 32;
const MAX_BODY_BYTES = 1024;
const DEVICE_ID = /^[0-9a-f]{12}$/;

export interface MintDeps {
  /** The signed-in user's id for this Authorization header, or null. */
  getUserId(authorization: string): Promise<string | null>;
  /** Whether a devices row (owner_id = ownerId, device_id) is visible to the caller. */
  deviceOwned(authorization: string, ownerId: string, deviceId: string): Promise<boolean>;
  /** Revoke the pair's active tokens and store this hash, atomically (service role). */
  rotateToken(ownerId: string, deviceId: string, tokenSha256: string): Promise<void>;
  /** Cryptographically random bytes; crypto.getRandomValues unless a test injects one. */
  randomBytes?(n: number): Uint8Array;
}

const secureRandom = (n: number) => crypto.getRandomValues(new Uint8Array(n));

export async function handleMintToken(req: Request, deps: MintDeps): Promise<Response> {
  if (req.method !== 'POST') return fail(405, 'method_not_allowed', {}, { allow: 'POST' });

  const authorization = req.headers.get('authorization') ?? '';
  if (!/^Bearer \S+$/.test(authorization)) return fail(401, 'unauthorized');

  const body = await readCapped(req, MAX_BODY_BYTES);
  if (!body) return fail(413, 'body_too_large', { max: MAX_BODY_BYTES });
  const parsed = parseJsonBody(body);
  if (parsed === undefined) return fail(400, 'bad_json');
  const raw = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>).device_id : undefined;
  const deviceId = typeof raw === 'string' ? raw.toLowerCase() : '';
  if (!DEVICE_ID.test(deviceId)) return fail(400, 'bad_device_id');

  try {
    const uid = await deps.getUserId(authorization);
    if (!uid) return fail(401, 'unauthorized');
    if (!(await deps.deviceOwned(authorization, uid, deviceId))) return fail(404, 'device_not_found');

    const bytes = (deps.randomBytes ?? secureRandom)(TOKEN_BYTES);
    if (bytes.length !== TOKEN_BYTES || bytes.every((b) => b === 0)) throw new Error('random source failed');
    const token = toHex(bytes);
    await deps.rotateToken(uid, deviceId, await sha256Hex(token));
    return json(200, { token, device_id: deviceId });
  } catch (e) {
    console.error('device-uplink-token: failed', deviceId, e instanceof Error ? e.message : String(e));
    return fail(500, 'server_error');
  }
}
