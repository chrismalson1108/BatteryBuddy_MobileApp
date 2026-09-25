#!/usr/bin/env node
/**
 * Ask App Store Connect what it has actually done with our uploads.
 *
 * !! THE DASHBOARD AND `eas submit` DISAGREE, AND BOTH ARE MISLEADING. On
 * 2026-09-25 `eas submit` reported "Something went wrong when submitting your
 * app" twice while BOTH uploads were sitting in App Store Connect perfectly
 * fine — EAS gives up waiting on Apple's processing and calls that a failure.
 * Meanwhile the TestFlight Builds table stays EMPTY until processing finishes,
 * so the obvious place to look says the build never arrived. The truth is in
 * the Build Uploads panel, or here.
 *
 * Read-only. Uses the same App Store Connect API key the submit path already
 * uses, from .env.local. Nothing here writes to Apple.
 *
 *   node scripts/asc-build-status.mjs           # once
 *   node scripts/asc-build-status.mjs --watch   # until it stops processing
 */
import { readFileSync } from 'node:fs';
import { createSign } from 'node:crypto';

const env = {};
try {
  for (const line of readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) env[m[1]] = m[2].trim();
  }
} catch { /* fall through to the check below */ }

const KEY_PATH = env.ASC_KEY_PATH;
const KEY_ID   = env.ASC_KEY_ID;
const ISSUER   = env.ASC_ISSUER_ID;
const APP_ID   = env.ASC_APP_ID;
if (!KEY_PATH || !KEY_ID || !ISSUER || !APP_ID) {
  console.error('asc-build-status: .env.local needs ASC_KEY_PATH, ASC_KEY_ID, ASC_ISSUER_ID, ASC_APP_ID');
  process.exit(2);
}

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

/** ES256, which is the only algorithm App Store Connect accepts. */
function token() {
  const header  = { alg: 'ES256', kid: KEY_ID, typ: 'JWT' };
  const payload = { iss: ISSUER, exp: Math.floor(Date.now() / 1000) + 600,
                    aud: 'appstoreconnect-v1' };
  const body = `${b64(header)}.${b64(payload)}`;
  const sig = createSign('SHA256')
    .update(body).end()
    .sign({ key: readFileSync(KEY_PATH, 'utf8'), dsaEncoding: 'ieee-p1363' })
    .toString('base64url');
  return `${body}.${sig}`;
}

async function builds() {
  const url = `https://api.appstoreconnect.apple.com/v1/builds`
    + `?filter[app]=${APP_ID}&limit=6&sort=-uploadedDate`
    + `&fields[builds]=version,processingState,uploadedDate,expired`;
  const r = await fetch(url, { headers: { Authorization: `Bearer ${token()}` } });
  if (!r.ok) throw new Error(`ASC ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return (await r.json()).data ?? [];
}

const watch = process.argv.includes('--watch');
const awaitIdx = process.argv.indexOf('--await');
const awaited = awaitIdx !== -1 ? process.argv[awaitIdx + 1] : null;
const stamp = () => new Date().toLocaleTimeString();

// !! A BUILD THAT IS STILL BEING INGESTED IS ABSENT, NOT "PROCESSING". Measured
// 2026-09-25: App Store Connect's Build Uploads panel showed build 8 twice as
// Processing while /v1/builds returned only 4, 5 and 6. So "no row is
// processing" does NOT mean the upload finished - for the first stretch after
// delivery there is no build record to have a state at all, and a watcher that
// only counted PROCESSING rows would have declared success immediately and
// been wrong. --await names the build we are actually waiting for.

// PROCESSING is the only state worth waiting on. VALID means it is ready to
// test; INVALID means Apple rejected it and an email went to the account
// holder, which is the outcome the dashboard never shows you.
async function once() {
  const rows = await builds();
  const live = rows.filter((b) => b.attributes.processingState === 'PROCESSING');
  for (const b of rows) {
    const a = b.attributes;
    console.log(`  build ${String(a.version).padEnd(4)} ${a.processingState.padEnd(11)} uploaded ${a.uploadedDate}`);
  }
  return live.length;
}

async function settled() {
  const rows = await builds();
  for (const b of rows) {
    const a = b.attributes;
    console.log(`  build ${String(a.version).padEnd(4)} ${a.processingState.padEnd(11)} uploaded ${a.uploadedDate}`);
  }
  if (!awaited) return rows.every((b) => b.attributes.processingState !== 'PROCESSING');
  const target = rows.find((b) => String(b.attributes.version) === String(awaited));
  if (!target) { console.log(`  (build ${awaited} has no record yet — still being ingested)`); return false; }
  return target.attributes.processingState !== 'PROCESSING';
}

console.log(`[${stamp()}] App Store Connect build states:`);
let done = await settled();
if (!watch) process.exit(0);

while (!done) {
  await new Promise((r) => setTimeout(r, 60_000));
  console.log(`\n[${stamp()}] re-checking:`);
  done = await settled();
}
console.log(`\n[${stamp()}] SETTLED — VALID is ready to install; INVALID means Apple rejected it and emailed the account holder.`);
