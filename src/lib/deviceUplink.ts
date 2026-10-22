/**
 * The cloud half of the WiFi uplink, as the app sees it: minting the board's
 * bearer token, and reading the newest snapshot the board posted.
 *
 * The server side is the app repo's supabase/ (migration
 * 20261022120000_wifi_uplink.sql and the device-uplink-token / device-ingest
 * edge functions, firmware docs/PLAN_WIFI_UPLINK.md section 4):
 *
 *   device-uplink-token   POST {device_id} with the signed-in user's JWT.
 *                         Confirms a `devices` row (auth.uid(), device_id)
 *                         exists, REVOKES that pair's active tokens, stores
 *                         sha256 of 32 fresh random bytes, and returns
 *                         {token: <64 hex>, device_id}. The plaintext token
 *                         exists only in this response and on the board.
 *   device_live           one row per (owner_id, device_id): the newest
 *                         snapshot, readable by its owner (RLS), written only
 *                         by device-ingest (service role).
 *
 * ⚠️ MINTING REVOKES THE BOARD'S CURRENT TOKEN. Call it only immediately
 * before sending the new one to the board (lib/wifiSetup.ts runs the order),
 * never speculatively: a token minted and not delivered leaves a working
 * uplink posting with a revoked token - TokenRejected on its next attempt.
 */

import { ensureSession, supabase } from './supabase';
import { base64ToBytes, decodeTelemetry } from '../device/codec';
import { isMissingRelation } from '../domain/transport';
import type { DeviceLiveSnapshot } from '../domain/wifiUplink';

export type UplinkTokenErrorCode =
  | 'not_configured'
  | 'not_signed_in'
  | 'device_not_found'
  | 'bad_request'
  | 'unavailable'
  | 'network'
  | 'server'
  | 'bad_response';

/** A minting failure, with a sentence for the setup screen and a code for the flow to branch on. */
export class UplinkTokenError extends Error {
  readonly code: UplinkTokenErrorCode;
  readonly status: number | null;
  constructor(code: UplinkTokenErrorCode, message: string, status: number | null = null) {
    super(message);
    this.name = 'UplinkTokenError';
    this.code = code;
    this.status = status;
  }
}

export const UPLINK_TOKEN_FUNCTION = 'device-uplink-token';

/** The body an edge function answered with, if it was JSON; null otherwise. Never throws. */
async function jsonBody(res: any): Promise<any> {
  try {
    if (!res || typeof res.json !== 'function') return null;
    // A Response body can be read once; clone when we can so a caller's log still sees it.
    const r = typeof res.clone === 'function' ? res.clone() : res;
    return await r.json();
  } catch {
    return null;
  }
}

/**
 * Ask the cloud for a fresh uplink token for this board. Resolves to the 64
 * hex digits; throws UplinkTokenError with a readable message otherwise.
 *
 * ⚠️ supabase-js RESOLVES { error } RATHER THAN THROWING (as postgrest does,
 * firmwareUpdate.ts), and a non-2xx answer arrives as FunctionsHttpError with
 * the Response in `context`. Its status and JSON body are what tell "this
 * board is not in your account yet" (404 {error:'device_not_found'}) apart
 * from "the function is not deployed" (a bare 404) - two different fixes.
 */
export async function mintUplinkToken(deviceId: string): Promise<string> {
  const sb = supabase();
  if (!sb) {
    throw new UplinkTokenError('not_configured',
      'This copy of the app has no cloud account set up, so it cannot register the monitor for WiFi.');
  }
  const uid = await ensureSession();
  if (!uid) {
    throw new UplinkTokenError('not_signed_in',
      'Sign in first: the monitor posts its WiFi snapshots to your account in the cloud.');
  }

  let out: { data: any; error: any; response?: any };
  try {
    out = await sb.functions.invoke(UPLINK_TOKEN_FUNCTION, { body: { device_id: deviceId } }) as any;
  } catch (e: any) {
    // invoke catches its own errors; this is belt and braces for a mocked or future client.
    throw new UplinkTokenError('network', `Could not reach the cloud: ${e?.message ?? String(e)}`);
  }
  const { data, error } = out;

  if (error) {
    const name = String(error?.name ?? '');
    if (name === 'FunctionsFetchError') {
      throw new UplinkTokenError('network', "Could not reach the cloud. Check the phone's internet connection and try again.");
    }
    if (name === 'FunctionsRelayError') {
      throw new UplinkTokenError('unavailable', 'The cloud could not run the WiFi setup service just now. Try again in a minute.');
    }
    const res = out.response ?? error?.context;
    const status: number | null = typeof res?.status === 'number' ? res.status : null;
    const body = await jsonBody(res);
    const said = typeof body?.error === 'string' ? body.error : null;
    if (status === 401 || status === 403) {
      throw new UplinkTokenError('not_signed_in',
        'The cloud did not accept your sign-in (it may have expired). Sign out and back in, then try again.', status);
    }
    if (status === 404 && said === 'device_not_found') {
      throw new UplinkTokenError('device_not_found',
        'This monitor is not saved to your account in the cloud yet. The app uploads it with your next cloud sync; '
        + 'make sure you are signed in and online, then try again.', status);
    }
    if (status === 404) {
      throw new UplinkTokenError('unavailable',
        "The cloud's WiFi setup service is not available yet (it has not been deployed). Nothing was changed on the monitor.",
        status);
    }
    if (status === 400) {
      throw new UplinkTokenError('bad_request',
        `The cloud refused the request${said ? ` (${said})` : ''}. Nothing was changed on the monitor.`, status);
    }
    throw new UplinkTokenError('server',
      `The cloud's WiFi setup service failed${status ? ` (HTTP ${status})` : ''}${said ? `: ${said}` : ''}. `
      + 'Nothing was changed on the monitor.', status);
  }

  const token = typeof data?.token === 'string' ? data.token : null;
  if (!token || !/^[0-9a-fA-F]{64}$/.test(token)) {
    throw new UplinkTokenError('bad_response', 'The cloud answered, but not with a usable token. Nothing was sent to the monitor.');
  }
  // ⚠️ A TOKEN FOR ANOTHER BOARD WOULD BE ACCEPTED BY THIS ONE AND THEN
  // REFUSED BY device-ingest (409) on every post. Checked here, before the
  // monitor is touched, whenever the function says which board it minted for.
  if (typeof data?.device_id === 'string' && data.device_id.toLowerCase() !== deviceId.toLowerCase()) {
    throw new UplinkTokenError('bad_response',
      `The cloud minted a token for ${data.device_id}, not this monitor (${deviceId}). Nothing was sent to the monitor.`);
  }
  return token.toLowerCase();
}

/** Every column the vehicle screen and Diagnostics read from device_live. */
export const DEVICE_LIVE_COLUMNS = [
  'owner_id', 'device_id', 'received_at', 'firmware', 'variant', 'uplink_seq', 'boots', 'uptime_ms',
  'device_epoch_s', 'time_synced', 'rssi', 'free_heap', 'consecutive_fails', 'volts', 'amps', 'temp_c',
  'soc_pct', 'soh_pct', 'telemetry_flags', 'crank_count', 'telemetry_b64', 'raw_state_b64', 'status_b64',
].join(',');

/** received_at as ms: a timestamptz string from PostgREST, or (defensively) epoch seconds / ms. */
export function receivedAtMs(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v < 1e12 ? v * 1000 : v;
  if (typeof v === 'string') {
    const t = Date.parse(v);
    if (Number.isFinite(t)) return t;
  }
  return NaN;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * One device_live row, decoded.
 *
 * ⚠️ THE READING IS DECODED FROM THE BOARD'S OWN 28-BYTE TELEMETRY FRAME
 * (telemetry_b64), NOT FROM THE CONVENIENCE COLUMNS. volts/amps/temp_c are
 * the edge function's decode of the same bytes; using the frame means the
 * app's one decoder (codec.decodeTelemetry, with its sentinel handling - no
 * sensor is null, not 0 V) is the only one the screen trusts, and the CRC is
 * checked again here.
 */
export function snapshotFromRow(row: any, deviceId: string): DeviceLiveSnapshot | null {
  if (!row) return null;
  const at = receivedAtMs(row.received_at);
  if (!Number.isFinite(at)) return null;
  let telemetry: DeviceLiveSnapshot['telemetry'] = null;
  let telemetryError: string | null = null;
  if (typeof row.telemetry_b64 === 'string' && row.telemetry_b64.length > 0) {
    try {
      telemetry = decodeTelemetry(base64ToBytes(row.telemetry_b64), at);
    } catch (e: any) {
      telemetryError = `the board's reading could not be decoded by this app version (${e?.message ?? String(e)})`;
    }
  } else {
    telemetryError = 'the snapshot carried no reading';
  }
  return {
    deviceId: typeof row.device_id === 'string' ? row.device_id : deviceId,
    receivedAtMs: at,
    telemetry,
    telemetryError,
    rssi: num(row.rssi) === 0 ? null : num(row.rssi),
    firmware: typeof row.firmware === 'string' ? row.firmware : null,
    variant: num(row.variant),
    consecutiveFails: num(row.consecutive_fails),
    timeSynced: typeof row.time_synced === 'boolean' ? row.time_synced : null,
    freeHeap: num(row.free_heap),
  };
}

/**
 * The newest snapshot this board posted over WiFi, or null when there is none
 * to show: no cloud configured, not signed in (RLS returns nothing), no row,
 * or - quietly - no device_live table yet because the migration has not been
 * pushed. Any other failure throws, so the caller can keep what it last
 * showed and say it could not refresh.
 */
export async function fetchDeviceLive(deviceId: string): Promise<DeviceLiveSnapshot | null> {
  const sb = supabase();
  if (!sb) return null;
  const { data, error, status } = await sb
    .from('device_live')
    .select(DEVICE_LIVE_COLUMNS)
    .eq('device_id', deviceId)
    .order('received_at', { ascending: false })
    .limit(1) as any;
  if (error) {
    // ⚠️ A MISSING TABLE IS "NOT DEPLOYED YET", NOT A FAULT. The app ships as
    // an OTA that can land before `supabase db push`; until then every vehicle
    // screen would otherwise wear an error about a feature nobody has set up.
    if (isMissingRelation(error) || status === 404) return null;
    throw new Error(error.message ?? 'could not read device_live');
  }
  return snapshotFromRow(Array.isArray(data) ? data[0] : null, deviceId);
}
