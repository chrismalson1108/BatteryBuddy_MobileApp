/**
 * Minimal App Store Connect API client.
 *
 * Exists because Apple's Certificates/Identifiers/Profiles web UI 404s for this
 * account, but the API serves the same resources. Authenticates with the team's
 * App Store Connect API key (ES256 JWT). The private key is read from disk and
 * never printed.
 *
 *   node scripts/asc-api.mjs GET  /v1/bundleIds
 *   node scripts/asc-api.mjs POST /v1/bundleIds '{"data":{...}}'
 */
import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';

const KEY_PATH  = process.env.ASC_KEY_PATH;
const KEY_ID    = process.env.ASC_KEY_ID;
const ISSUER_ID = process.env.ASC_ISSUER_ID;

if (!KEY_PATH || !KEY_ID || !ISSUER_ID) {
  console.error('Set ASC_KEY_PATH, ASC_KEY_ID and ASC_ISSUER_ID (see .env.local)');
  process.exit(1);
}

const b64url = (buf) =>
  Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function token() {
  const header = { alg: 'ES256', kid: KEY_ID, typ: 'JWT' };
  const now = Math.floor(Date.now() / 1000);
  const payload = { iss: ISSUER_ID, iat: now, exp: now + 900, aud: 'appstoreconnect-v1' };
  const signing = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const signer = createSign('SHA256');
  signer.update(signing);
  // ES256 requires a raw r||s signature, not the DER form Node emits by default.
  const sig = signer.sign({ key: readFileSync(KEY_PATH), dsaEncoding: 'ieee-p1363' });
  return `${signing}.${b64url(sig)}`;
}

const [, , method = 'GET', path = '/v1/bundleIds', body] = process.argv;
const res = await fetch(`https://api.appstoreconnect.apple.com${path}`, {
  method,
  headers: {
    Authorization: `Bearer ${token()}`,
    ...(body ? { 'Content-Type': 'application/json' } : {}),
  },
  ...(body ? { body } : {}),
});
const text = await res.text();
console.log(`HTTP ${res.status}`);
try { console.log(JSON.stringify(JSON.parse(text), null, 2)); }
catch { console.log(text.slice(0, 2000)); }
process.exit(res.ok ? 0 : 1);
