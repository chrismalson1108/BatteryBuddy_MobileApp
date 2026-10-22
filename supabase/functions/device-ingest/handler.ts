/**
 * device-ingest: one live snapshot from a wifi16 board, into device_live.
 *
 *   POST /functions/v1/device-ingest
 *   Authorization: Bearer <64 lowercase hex>      (the board's uplink token)
 *   body: uplink::buildJson (firmware src/UplinkPayload.h), at most 4096 bytes
 *
 *   200 {"ok":true,"server_epoch":<unix s>}   written
 *   400 {"ok":false,"error":<code>,"field"?}  bad_json | not_object | bad_version | bad_field
 *                                             | bad_base64 | bad_length | bad_crc
 *   401 bad_bearer | token_rejected           no token / not 64 hex / unknown or revoked
 *   405 method_not_allowed                    not POST
 *   409 device_mismatch                       `dev` is not the token's device
 *   413 body_too_large
 *   429 rate_limited                          that board already posted within 5 s
 *   500 server_error
 *
 * ⚠️ THE TOKEN IS THE AUTHENTICATION (verify_jwt = false in config.toml): a
 * board holds no Supabase session. The owner and the device come from the
 * token's ROW, never from the body; `dev` is only compared, so a token copied
 * onto another board is refused (409) instead of filing one car under another.
 * The firmware maps 401 to TokenRejected and stops until the app re-provisions.
 *
 * ⚠️ NEVER LOG THE TOKEN, OR THE AUTHORIZATION HEADER. Its hash is what is
 * stored; a log line with the plaintext would be the only copy anywhere.
 *
 * This module is the handler with its database injected (IngestDeps), so
 * handler.test.ts drives every status above with no server. index.ts wires
 * the real service-role client.
 */
import { fail, json, parseJsonBody, readCapped } from '../_shared/http.ts';
import {
  decodeTelemetry, KNOWN_TELEMETRY_VERSIONS, parseBearer, sha256Hex, validatePayload, type UplinkPayload,
} from '../_shared/uplink.ts';

/** The firmware's largest body is ~560 bytes (UplinkPayload.h kJsonMax 768). */
export const MAX_BODY_BYTES = 4096;
/** device_live_ingest refuses a second write for one board inside this window. */
export const RATE_LIMIT_S = 5;

/** One device_live row, by column name (the RPC takes each as p_<column>). */
export interface LiveRow {
  owner_id: string;
  device_id: string;
  firmware: string;
  variant: number;
  uplink_seq: number;
  boots: number;
  uptime_ms: number;
  device_epoch_s: number;
  time_synced: boolean;
  rssi: number | null;
  free_heap: number;
  consecutive_fails: number;
  volts: number | null;
  amps: number | null;
  temp_c: number | null;
  soc_pct: number | null;
  soh_pct: number | null;
  telemetry_flags: number | null;
  crank_count: number | null;
  telemetry_b64: string;
  raw_state_b64: string;
  status_b64: string;
}

export interface IngestDeps {
  /** The ACTIVE (revoked_at is null) token row with this sha256, or null. */
  lookupToken(tokenSha256: string): Promise<{ owner_id: string; device_id: string } | null>;
  /** Upsert, unless that board's row was written within RATE_LIMIT_S. */
  writeLive(row: LiveRow): Promise<'written' | 'rate_limited'>;
  /** Stamp last_used_at on the token row. */
  touchToken(tokenSha256: string): Promise<void>;
  /** Milliseconds since the epoch. */
  now(): number;
}

/**
 * The row for a validated payload. The decoded Telemetry columns are a
 * convenience for queries and are NULL for a Telemetry version this server
 * does not know (KNOWN_TELEMETRY_VERSIONS); the three frames are always
 * stored, and the app decodes those itself.
 */
export function liveRow(p: UplinkPayload, owner: { owner_id: string; device_id: string }): LiveRow {
  const t = decodeTelemetry(p.frames.tel);
  const known = KNOWN_TELEMETRY_VERSIONS.includes(t.version);
  return {
    owner_id: owner.owner_id,
    device_id: owner.device_id,
    firmware: p.fw,
    variant: p.var,
    uplink_seq: p.seq,
    boots: p.boots,
    uptime_ms: p.up,
    device_epoch_s: p.ep,
    time_synced: p.sync,
    // 0 dBm is the firmware's "unknown", not a signal stronger than any real one.
    rssi: p.rssi === 0 ? null : p.rssi,
    free_heap: p.heap,
    consecutive_fails: p.fails,
    volts: known ? t.volts : null,
    amps: known ? t.amps : null,
    temp_c: known ? t.tempC : null,
    soc_pct: known ? t.socPct : null,
    soh_pct: known ? t.sohPct : null,
    telemetry_flags: known ? t.flags : null,
    crank_count: known ? t.crankCount : null,
    telemetry_b64: p.tel,
    raw_state_b64: p.raw,
    status_b64: p.st,
  };
}

export async function handleIngest(req: Request, deps: IngestDeps): Promise<Response> {
  if (req.method !== 'POST') return fail(405, 'method_not_allowed', {}, { allow: 'POST' });

  const token = parseBearer(req.headers.get('authorization'));
  if (!token) return fail(401, 'bad_bearer');

  const body = await readCapped(req, MAX_BODY_BYTES);
  if (!body) return fail(413, 'body_too_large', { max: MAX_BODY_BYTES });

  const parsed = parseJsonBody(body);
  if (parsed === undefined) return fail(400, 'bad_json');
  const v = validatePayload(parsed);
  if (!v.ok) return fail(400, v.error, v.field ? { field: v.field } : {});

  try {
    const hash = await sha256Hex(token);
    const owner = await deps.lookupToken(hash);
    if (!owner) return fail(401, 'token_rejected');
    if (owner.device_id !== v.payload.dev) return fail(409, 'device_mismatch');

    const result = await deps.writeLive(liveRow(v.payload, owner));
    if (result === 'rate_limited') {
      return fail(429, 'rate_limited', { retry_after_s: RATE_LIMIT_S }, { 'retry-after': String(RATE_LIMIT_S) });
    }

    // The snapshot is stored; a failed stamp must not turn that into an error
    // the board would retry and back off on.
    await deps.touchToken(hash).catch((e) => console.error('device-ingest: last_used_at not stamped', errText(e)));
    return json(200, { ok: true, server_epoch: Math.floor(deps.now() / 1000) });
  } catch (e) {
    console.error('device-ingest: failed', v.payload.dev, errText(e));
    return fail(500, 'server_error');
  }
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
