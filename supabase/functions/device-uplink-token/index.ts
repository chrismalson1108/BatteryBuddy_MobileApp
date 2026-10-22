/**
 * device-uplink-token's entry point: the real clients behind handler.ts.
 *
 * verify_jwt is ON (config.toml): the gateway refuses a request without a
 * valid project JWT before this runs, and handler.ts then requires a signed-in
 * USER (auth.getUser), which the bare anon key is not.
 *
 * Two clients, on purpose:
 *  - the CALLER's (anon key + their Authorization header) for the ownership
 *    check, so devices' row level security applies to it;
 *  - service_role for rotate_device_uplink_token, because no client role may
 *    touch device_uplink_tokens at all (20261022120000_wifi_uplink.sql).
 *
 * Deploy: npm run supabase -- functions deploy device-uplink-token
 * (docs/SUPABASE.md, "The WiFi uplink"). SUPABASE_URL, SUPABASE_ANON_KEY and
 * SUPABASE_SERVICE_ROLE_KEY are provided by the edge runtime.
 */
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { fail } from '../_shared/http.ts';
import { handleMintToken, type MintDeps } from './handler.ts';

const URL_ = Deno.env.get('SUPABASE_URL') ?? '';
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const NO_SESSION = { persistSession: false, autoRefreshToken: false };

const admin = URL_ && SERVICE_KEY ? createClient(URL_, SERVICE_KEY, { auth: NO_SESSION }) : null;

const asCaller = (authorization: string) =>
  createClient(URL_, ANON_KEY, { auth: NO_SESSION, global: { headers: { Authorization: authorization } } });

const deps = (service: NonNullable<typeof admin>): MintDeps => ({
  async getUserId(authorization) {
    const jwt = authorization.replace(/^Bearer /, '');
    const { data, error } = await asCaller(authorization).auth.getUser(jwt);
    return error || !data?.user ? null : data.user.id;
  },
  async deviceOwned(authorization, ownerId, deviceId) {
    const { data, error } = await asCaller(authorization).from('devices')
      .select('device_id')
      .eq('owner_id', ownerId)
      .eq('device_id', deviceId)
      .limit(1);
    if (error) throw new Error(`devices lookup: ${error.message}`);
    return (data ?? []).length > 0;
  },
  async rotateToken(ownerId, deviceId, tokenSha256) {
    const { error } = await service.rpc('rotate_device_uplink_token', {
      p_owner_id: ownerId, p_device_id: deviceId, p_token_sha256: tokenSha256,
    });
    if (error) throw new Error(`rotate_device_uplink_token: ${error.message}`);
  },
});

Deno.serve((req) =>
  admin && ANON_KEY ? handleMintToken(req, deps(admin)) : Promise.resolve(fail(503, 'not_configured')));
