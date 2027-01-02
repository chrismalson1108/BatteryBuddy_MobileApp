/**
 * No credential is tracked in git.
 *
 * CLAUDE.md: credentials come from `.env.local` or a secret store, "and never commit them to make a session work". It was
 * prose only. The Supabase token administers the whole account and the App Store Connect key is Admin-scoped, and git
 * keeps a committed key for good: deleting the file does not take it back.
 *
 * It reads `git ls-files`, so a file counts as soon as it is staged. The shapes are the ones this project handles. It is
 * a net for an accident, not a secret scanner.
 *
 * The planted examples are put together at run time, so this file holds nothing a scanner would report.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

const ROOT = path.resolve(__dirname, '..');

const NAMES: [RegExp, string][] = [
  [/(^|\/)\.env(\.(?!.*example$).*)?$/, 'an environment file'],
  [/\.(p8|p12|pem|key|keystore|jks|mobileprovision)$/, 'a signing key or profile'],
  [/(^|\/)credentials\.json$/, 'an EAS credentials file'],
];
const SHAPES: [RegExp, string][] = [
  [/-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/, 'a private key'],
  // The three forms the Supabase CLI accepts.
  [/\bsbp_(?:oauth_|v0_)?[a-f0-9]{40}\b/, 'a Supabase access token'],
  [/\bsb_secret_[A-Za-z0-9_-]{20,}/, 'a Supabase secret key'],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})/, 'a GitHub token'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'an AWS access key'],
];
const JWT = /\beyJ[A-Za-z0-9_-]{10,}\.(eyJ[A-Za-z0-9_-]{10,})\.[A-Za-z0-9_-]{20,}/g;

const ADVICE = 'Take it out of the commit (git rm --cached) and keep it in .env.local. If it was ever pushed, tell Chris: the key must be replaced, because git keeps it.';

/** A Supabase JWT with the service role bypasses every row-level rule; the anon one is public by design. */
function hasServiceRole(text: string): boolean {
  return [...text.matchAll(JWT)].some((m) => {
    try { return JSON.parse(Buffer.from(m[1], 'base64url').toString()).role === 'service_role'; } catch { return false; }
  });
}

/** The finding never quotes the value: a CI log is public to everybody who can read the repo. */
function findings(file: string, text: string): string[] {
  const what = [
    ...NAMES.filter(([re]) => re.test(file)).map(([, w]) => w),
    ...SHAPES.filter(([re]) => re.test(text)).map(([, w]) => w),
    ...(hasServiceRole(text) ? ['a Supabase service-role key'] : []),
  ];
  return what.map((w) => `${file} is or holds ${w}. ${ADVICE}`);
}

describe('no credential is tracked in git', () => {
  it('no tracked file is, or holds, one', () => {
    const files = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);
    expect(files.length).toBeGreaterThan(500);   // an empty list would pass anything
    const found = files.flatMap((f) => {
      const p = path.join(ROOT, f);
      // latin1: every byte maps to one character, so a binary file is searched too and never throws.
      return findings(f, fs.existsSync(p) && fs.statSync(p).isFile() ? fs.readFileSync(p, 'latin1') : '');
    });
    expect(found).toEqual([]);
  });

  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const jwt = (role: string) => [b64({ alg: 'HS256', typ: 'JWT' }), b64({ iss: 'supabase', role }), 'x'.repeat(43)].join('.');

  it.each([
    ['.env', '', 'an environment file'],
    ['.env.local', '', 'an environment file'],
    ['app/.env.production', '', 'an environment file'],
    ['keys/AuthKey_ABC.p8', '', 'a signing key or profile'],
    ['a.ts', ['-----BEGIN', 'PRIVATE KEY-----'].join(' '), 'a private key'],
    ['a.ts', ['-----BEGIN', 'EC', 'PRIVATE KEY-----'].join(' '), 'a private key'],
    ['a.sh', `TOKEN=${'sb'}p_${'0a'.repeat(20)}`, 'a Supabase access token'],
    ['a.sh', `TOKEN=${'sb'}p_v0_${'0a'.repeat(20)}`, 'a Supabase access token'],
    ['a.sh', `TOKEN=${'sb'}p_oauth_${'0a'.repeat(20)}`, 'a Supabase access token'],
    ['a.ts', `'${'sb'}_secret_${'x1'.repeat(12)}'`, 'a Supabase secret key'],
    ['a.ts', `${'gh'}p_${'aB3'.repeat(12)}`, 'a GitHub token'],
    ['a.ts', `const k = '${jwt('service_role')}'`, 'a Supabase service-role key'],
  ])('finds a planted one: %s (%#)', (file, text, what) => {
    const found = findings(file, text);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(`is or holds ${what}.`);
    if (text) expect(found[0]).not.toContain(text);
  });

  it.each([
    ['.env.local.example', 'SUPABASE_ACCESS_TOKEN='],
    ['src/environment.ts', ''],
    ['a.ts', `const anon = '${jwt('anon')}'`],
    ['docs/a.md', 'the key is a .p8 file, and a token starts with sbp_'],
  ])('leaves %s alone (%#)', (file, text) => {
    expect(findings(file, text)).toEqual([]);
  });
});
