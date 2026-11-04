/**
 * device-ingest's entry point: the real database behind handler.ts.
 *
 * verify_jwt is OFF (config.toml): the board authenticates with its own
 * revocable token, which handler.ts checks against device_uplink_tokens. Every
 * query here runs as service_role, because no client role may read the token
 * table or write device_live (20261022120000_wifi_uplink.sql).
 *
 * Deploy: npm run supabase -- functions deploy device-ingest --no-verify-jwt
 * (docs/SUPABASE.md, "The WiFi uplink"). SUPABASE_URL and
 * SUPABASE_SERVICE_ROLE_KEY are provided by the edge runtime; nothing else is
 * configured.
 */
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { fail } from '../_shared/http.ts';
import { handleIngest, type IngestDeps, type LiveRow } from './handler.ts';

const URL_ = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

const db = URL_ && SERVICE_KEY
  ? createClient(URL_, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } })
  : null;

/** device_live_ingest's arguments are the row's columns, each prefixed p_. */
const rpcArgs = (row: LiveRow) =>
  Object.fromEntries(Object.entries(row).map(([k, v]) => [`p_${k}`, v]));

const deps = (client: NonNullable<typeof db>): IngestDeps => ({
  async lookupToken(hash) {
    const { data, error } = await client.from('device_uplink_tokens')
      .select('owner_id, device_id')
      .eq('token_sha256', hash)
      .is('revoked_at', null)
      .maybeSingle();
    if (error) throw new Error(`token lookup: ${error.message}`);
    return data;
  },
  async writeLive(row) {
    // The rate limit is the RPC's conditional upsert, so two posts racing each
    // other cannot both pass a check made before either wrote.
    const { data, error } = await client.rpc('device_live_ingest', rpcArgs(row));
    if (error) throw new Error(`device_live_ingest: ${error.message}`);
    return data === true ? 'written' : 'rate_limited';
  },
  async touchToken(hash) {
    const { error } = await client.from('device_uplink_tokens')
      .update({ last_used_at: new Date().toISOString() })
      .eq('token_sha256', hash);
    if (error) throw new Error(`token touch: ${error.message}`);
  },
  now: () => Date.now(),
});

Deno.serve((req) => (db ? handleIngest(req, deps(db)) : Promise.resolve(fail(503, 'not_configured'))));
