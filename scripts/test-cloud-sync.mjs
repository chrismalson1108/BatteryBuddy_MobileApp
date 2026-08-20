/**
 * Live integration test against the real Supabase project.
 *
 * Exercises the things that can only fail in production: anonymous auth, the
 * RLS policies, and the idempotency the sync layer depends on. Everything it
 * writes is cleaned up at the end, and it writes only under its own anonymous
 * identity so it can never touch another user's rows.
 *
 *   node scripts/test-cloud-sync.mjs
 */
import { createClient } from '@supabase/supabase-js';
import { readFileSync } from 'node:fs';

const URL = process.env.EXPO_PUBLIC_SUPABASE_URL;
const ANON = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
if (!URL || !ANON) { console.error('Set EXPO_PUBLIC_SUPABASE_URL and _ANON_KEY'); process.exit(1); }

let pass = 0, fail = 0;
const ok = (cond, label, detail = '') => {
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`);
  cond ? pass++ : fail++;
  return cond;
};
const uuid = () => crypto.randomUUID();

const sb = createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } });

console.log('\n1. Anonymous sign-in (the app uses this for a stable owner_id under RLS)');
const { data: auth, error: authErr } = await sb.auth.signInAnonymously();
if (authErr) {
  ok(false, 'signInAnonymously', authErr.message);
  if (/anonymous/i.test(authErr.message)) {
    console.log('\n  ⚠️  Enable it: Supabase dashboard → Authentication → Sign In / Providers → Anonymous');
  }
  process.exit(1);
}
const uid = auth.user.id;
ok(!!uid, 'signInAnonymously', `owner_id ${uid.slice(0, 8)}…`);

const now = Math.floor(Date.now() / 1000);
const vId = uuid(), bId = uuid(), devId = 'testdev' + now.toString(16);

console.log('\n2. Insert a vehicle (the shape the sync layer pushes)');
{
  const { error } = await sb.from('vehicles').upsert({
    id: vId, owner_id: uid, name: 'Live test vehicle', make: 'Test', model: 'Rig',
    year: 2026, created_at: now, updated_at: now,
  }, { onConflict: 'id' });
  ok(!error, 'vehicles upsert', error?.message);
}

console.log('\n3. Read it back (proves the SELECT policy lets an owner see their own row)');
{
  const { data, error } = await sb.from('vehicles').select('*').eq('id', vId).single();
  ok(!error && data?.name === 'Live test vehicle', 'owner can read own vehicle', error?.message);
}

console.log('\n4. RLS: owner_id is enforced, not merely accepted');
{
  const { error } = await sb.from('vehicles').insert({
    id: uuid(), owner_id: uuid(), name: 'Someone else’s car',
    created_at: now, updated_at: now,
  });
  ok(!!error, 'cannot insert a row owned by another user', error ? 'rejected' : 'ACCEPTED — RLS HOLE');
}

console.log('\n5. Device + battery (foreign keys and the battery-history model)');
{
  const { error: dErr } = await sb.from('devices').upsert({
    device_id: devId, owner_id: uid, vehicle_id: vId, transport: 'sim', created_at: now,
  }, { onConflict: 'owner_id,device_id' });
  ok(!dErr, 'devices upsert', dErr?.message);

  const { error: bErr } = await sb.from('batteries').upsert({
    id: bId, owner_id: uid, vehicle_id: vId, device_id: devId,
    chemistry: 0, rated_cca: 650, rated_ah: 60, installed_at: now,
    created_at: now, updated_at: now,
  }, { onConflict: 'id' });
  ok(!bErr, 'batteries upsert', bErr?.message);
}

console.log('\n6. Crank events — idempotency is what a half-finished sync depends on');
{
  const rows = [1, 2, 3].map((seq) => ({
    owner_id: uid, device_id: devId, seq, battery_id: bId,
    epoch_s: now - seq * 3600, uptime_ms: seq * 1000,
    v_rest: 12.6, v_min: 11.0, i_peak: -196, duration_ms: 700,
    r_int: 0.00816, cca_est: 408, temp_c: 22, sample_count: 256, flags: 4,
  }));
  const a = await sb.from('crank_events').upsert(rows, { onConflict: 'owner_id,device_id,seq' });
  ok(!a.error, 'first upsert of 3 crank events', a.error?.message);
  const b = await sb.from('crank_events').upsert(rows, { onConflict: 'owner_id,device_id,seq' });
  ok(!b.error, 'identical re-upsert succeeds', b.error?.message);
  const { count, error } = await sb.from('crank_events')
    .select('*', { count: 'exact', head: true }).eq('device_id', devId);
  ok(!error && count === 3, 'still exactly 3 rows, not 6', `count=${count}`);
}

console.log('\n7. Hourly rollups (the only telemetry that leaves the phone)');
{
  const { error } = await sb.from('sample_rollups').upsert([{
    owner_id: uid, device_id: devId, hour_s: Math.floor(now / 3600) * 3600,
    v_min: 12.4, v_max: 12.7, v_avg: 12.55, a_avg: -0.03, temp_avg: 22, soc_avg: 0.83, n: 60,
  }], { onConflict: 'owner_id,device_id,hour_s' });
  ok(!error, 'sample_rollups upsert', error?.message);
}

console.log('\n8. Alerts');
{
  const { error } = await sb.from('alerts').insert({
    id: uuid(), owner_id: uid, vehicle_id: vId, device_id: devId,
    kind: 'soh_watch', severity: 'warn', title: 'Live test alert',
    body: 'inserted by the integration test', created_at: now,
  });
  ok(!error, 'alerts insert', error?.message);
}

console.log('\n9. fleet_overview view resolves');
{
  const { data, error } = await sb.from('fleet_overview').select('*').eq('vehicle_id', vId);
  ok(!error && data?.length === 1, 'fleet_overview returns the vehicle', error?.message ?? `rows=${data?.length}`);
  if (data?.[0]) {
    const r = data[0];
    ok(r.rated_cca === 650 && r.device_id === devId,
       'view joins battery + device correctly', `cca=${r.rated_cca} device=${r.device_id}`);
  }
}

console.log('\n10. Cleanup');
{
  await sb.from('alerts').delete().eq('vehicle_id', vId);
  await sb.from('crank_events').delete().eq('device_id', devId);
  await sb.from('sample_rollups').delete().eq('device_id', devId);
  await sb.from('batteries').delete().eq('id', bId);
  await sb.from('devices').delete().eq('device_id', devId);
  await sb.from('vehicles').delete().eq('id', vId);
  const { count } = await sb.from('vehicles').select('*', { count: 'exact', head: true }).eq('id', vId);
  ok(count === 0, 'test rows removed', `remaining=${count}`);
}

console.log(`\n${fail === 0 ? '✓ ALL LIVE CHECKS PASSED' : '✗ ' + fail + ' FAILED'}  (${pass} passed)\n`);
process.exit(fail ? 1 : 0);
