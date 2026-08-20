/**
 * Two different people load the same demo fleet and press "Sync now".
 *
 * The simulated fleet's device ids are compiled into the app binary and are
 * IDENTICAL on every install. While devices.device_id was a global primary key,
 * the second person to sync collided with the first person's rows — rows RLS
 * would not let them touch — and the app showed a raw Postgres error with no
 * recovery path. A reinstall did the same thing to a single person, because it
 * mints a new anonymous identity while the old rows keep the ids.
 *
 * This reproduces exactly that, with two real anonymous identities against the
 * real database, and cleans up after itself.
 *
 *   node scripts/test-demo-collision.mjs
 */
import { createClient } from '@supabase/supabase-js';

const URL = process.env.EXPO_PUBLIC_SUPABASE_URL;
const ANON = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
if (!URL || !ANON) { console.error('Set EXPO_PUBLIC_SUPABASE_URL and _ANON_KEY'); process.exit(1); }

let pass = 0, fail = 0;
const ok = (c, label, detail = '') => {
  console.log(`  ${c ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`);
  c ? pass++ : fail++;
  return c;
};

// The real ids from src/device/simTransport.ts — not invented for this test.
const DEMO_DEVICE = 'aabbcc010203';
const NOW = Math.floor(Date.now() / 1000);
const HOUR = Math.floor(Date.now() / 3600000) * 3600;

async function person(label) {
  const sb = createClient(URL, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await sb.auth.signInAnonymously();
  if (error) { console.error(`${label}: ${error.message}`); process.exit(1); }
  console.log(`  ${label} = ${data.user.id.slice(0, 8)}…`);
  return { sb, uid: data.user.id };
}

async function loadDemoAndSync(p) {
  const vid = crypto.randomUUID();
  const e1 = (await p.sb.from('vehicles').upsert({ id: vid, owner_id: p.uid, name: 'Daily driver', created_at: NOW, updated_at: NOW }, { onConflict: 'id' })).error;
  const e2 = (await p.sb.from('devices').upsert({ device_id: DEMO_DEVICE, owner_id: p.uid, vehicle_id: vid, transport: 'sim', created_at: NOW }, { onConflict: 'owner_id,device_id' })).error;
  const e3 = (await p.sb.from('crank_events').upsert({ owner_id: p.uid, device_id: DEMO_DEVICE, seq: 1, v_rest: 12.6, v_min: 10.2, i_peak: -250 }, { onConflict: 'owner_id,device_id,seq' })).error;
  const e4 = (await p.sb.from('sample_rollups').upsert({ owner_id: p.uid, device_id: DEMO_DEVICE, hour_s: HOUR, n: 1 }, { onConflict: 'owner_id,device_id,hour_s' })).error;
  return { vid, err: e1 || e2 || e3 || e4 };
}

console.log('\n1. Two people install the app and load the demo fleet');
const A = await person('person A');
const B = await person('person B');

console.log('\n2. Person A syncs first (this always worked)');
const ra = await loadDemoAndSync(A);
ok(!ra.err, 'person A syncs the demo fleet', ra.err?.message ?? '');

console.log('\n3. Person B syncs the SAME demo device id — the reported failure');
const rb = await loadDemoAndSync(B);
ok(!rb.err, 'person B syncs the same demo fleet', rb.err?.message ?? 'blocked: ' + rb.err);

console.log('\n4. Neither person can see or affect the other');
const { data: bDev } = await B.sb.from('devices').select('device_id,owner_id');
ok(bDev?.length === 1 && bDev[0].owner_id === B.uid, 'person B sees exactly their own device row', `rows=${bDev?.length}`);
const { data: aCr } = await A.sb.from('crank_events').select('seq,owner_id').eq('device_id', DEMO_DEVICE);
ok(aCr?.length === 1 && aCr[0].owner_id === A.uid, 'person A still sees exactly their own crank', `rows=${aCr?.length}`);

console.log('\n5. Re-syncing is still idempotent (the property the old key provided)');
const again = await loadDemoAndSync(B);
ok(!again.err, 'person B re-syncs without error', again.err?.message ?? '');
const { data: bCr } = await B.sb.from('crank_events').select('seq').eq('device_id', DEMO_DEVICE);
ok(bCr?.length === 1, 'still exactly one crank row, not two', `rows=${bCr?.length}`);

console.log('\n6. Cleanup');
for (const [p, r] of [[A, ra], [B, rb]]) {
  await p.sb.from('crank_events').delete().eq('device_id', DEMO_DEVICE).eq('owner_id', p.uid);
  await p.sb.from('sample_rollups').delete().eq('device_id', DEMO_DEVICE).eq('owner_id', p.uid);
  await p.sb.from('devices').delete().eq('device_id', DEMO_DEVICE).eq('owner_id', p.uid);
  await p.sb.from('vehicles').delete().eq('id', r.vid);
}
const { data: left } = await A.sb.from('devices').select('device_id').eq('device_id', DEMO_DEVICE);
ok((left?.length ?? 0) === 0, 'test rows removed');

console.log(`\n${fail ? '✗ ' + fail + ' FAILED' : '✓ ALL CHECKS PASSED'}  (${pass} passed)\n`);
process.exit(fail ? 1 : 0);
