/**
 * Repo hygiene: the claims the documentation makes about the repo, pinned so
 * they cannot drift back. Not a measurement test - a truthfulness test.
 *
 * Every pin here exists because a document once asserted something the tree
 * contradicted (the audit's W2-xxx findings), and a document that is wrong once
 * gets discounted whole.
 */
import * as fs from 'fs';
import * as os from 'os';
import { execFileSync, spawnSync } from 'child_process';
import * as path from 'path';

const ROOT = path.resolve(__dirname, '..');
// A missing file reads as '' so the assertion that needs it fails by name, not as a suite crash.
const read = (rel: string) => {
  try {
    return fs.readFileSync(path.join(ROOT, rel), 'utf8');
  } catch {
    return '';
  }
};

describe('ARCHITECTURE.md does not claim security the firmware lacks (W2-027, W2-090, W2-106)', () => {
  const arch = read('docs/ARCHITECTURE.md');

  it('no longer says bonding is required', () => {
    expect(arch).not.toContain('Numeric Comparison bonding is required');
  });

  it('says plainly that security is not implemented, and where the proposal lives', () => {
    expect(arch).toMatch(/Security: NOT IMPLEMENTED in V1/);
    expect(arch).toContain('D2 - BLE/OTA authentication proposal (not built)');
  });

  it('is no longer marked normative, and names the one normative spec', () => {
    expect(arch).not.toContain('Status: normative');
    expect(arch).toContain('src/device/contract.ts');
    expect(arch).toContain('lib/Ble/src/Ble.cpp');
  });

  it('marks the superseded estimation sections, and says 30 minutes is not the OCV rest rule', () => {
    const d2 = arch.slice(arch.indexOf('### D.2 '), arch.indexOf('### D.3 '));
    const d4 = arch.slice(arch.indexOf('### D.4 '), arch.indexOf('### D.5 '));
    expect(d2).toContain('SUPERSEDED');
    expect(d2).toContain('OcvWindows.h');
    expect(d2).toMatch(/NOT\*\* the OCV rest requirement/);
    expect(d4).toContain('SUPERSEDED');
  });
});

describe('the divider figures in the research notes carry a correction (W2-010)', () => {
  const files = ['docs/research/fleet-cloud-notifications.md', 'docs/research/ux-and-prior-art.md'];
  it.each(files)('%s names the as-built divider', (f) => {
    const t = read(f);
    expect(t).toContain('audit W2-010');
    expect(t).toContain('C2692774');
    expect(t).toContain('15.0828');
  });

  it('every stale 0.06113 / 14300 site in the fleet note is preceded by a banner', () => {
    const t = read(files[0]);
    const sites = ['Battery divider R = 14300 + 931', 'divider_ratio_ppm INTEGER NOT NULL', '931/(14300+931) = 0.06113'];
    for (const s of sites) {
      const at = t.indexOf(s);
      expect(at).toBeGreaterThan(0);
      expect(t.lastIndexOf('CORRECTION (2026-10-01, audit W2-010)', at)).toBeGreaterThan(at - 6000);
    }
  });
});

describe('REPRODUCE.md exists and states what cannot be reproduced (W2-143, W2-134)', () => {
  const doc = read('docs/REPRODUCE.md');
  it('gives the commands a third party runs', () => {
    expect(doc).toContain('pio run -e batterybuddy');
    expect(doc).toContain('scripts/run_host_tests.sh');
    expect(doc).toContain('npx tsc --noEmit && npx jest');
  });
  it('states the simultaneity evidence without overclaiming it', () => {
    expect(doc).toContain('two-point secant');
    expect(doc).toMatch(/NOT\*\* demonstrate sub-microsecond|not\*\* demonstrate sub-microsecond/i);
    expect(doc).not.toMatch(/compression ripple["`]? is/i);
  });
  it('says the pre-0.28 provenance cannot be reconstructed', () => {
    expect(doc).toMatch(/cannot be reconstructed/);
    expect(doc).toContain('never been zeroed');
  });
});

describe('the abandoned ESP-IDF firmware/ tree is not tracked (W2-063, W2-087, W2-103)', () => {
  // ⚠️ WHY THIS ASSERTS THE INDEX AND NOT .gitignore. firmware/ held 1,476
  // tracked build outputs (sdkconfig, an arm64 gen_vectors binary, a 545 KB
  // batterybuddy.bin) swept in by 2e4552d, contradicting the CLAUDE.md line that
  // says the tree is gone and re-arming the two-firmware-trees trap. The root
  // .gitignore is an expo-updates fingerprint input (check-ota-runtime.mjs): adding
  // /firmware/ to it would change the runtime hash and strand every installed
  // build. So the guard is on what git tracks, and the .gitignore stays untouched.
  const git = (args: string[]): string | null => {
    try {
      return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return null; // not a git checkout (a tarball): nothing to assert
    }
  };

  it('git tracks no file under firmware/', () => {
    const out = git(['ls-files', 'firmware']);
    if (out === null) return;
    expect(out.trim()).toBe('');
  });

  it('the real firmware lives in the other repository (no src/Version.h here)', () => {
    expect(fs.existsSync(path.join(ROOT, 'src', 'Version.h'))).toBe(false);
  });
});

describe('the app has a CI workflow that runs the documented gate (W2-031)', () => {
  const wf = read('.github/workflows/app-test.yml');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const parsed = wf ? require('js-yaml').load(wf) : null;

  it('exists and parses as a workflow that runs on pull requests and on pushes to main', () => {
    expect(parsed).not.toBeNull();
    expect(Object.keys(parsed.on)).toEqual(expect.arrayContaining(['pull_request', 'push']));
    expect(parsed.on.push.branches).toContain('main');
  });

  it('runs the same gate CLAUDE.md names, in order, with the patched install', () => {
    const steps: string[] = Object.values(parsed.jobs).flatMap((j: any) => j.steps.map((s: any) => s.run ?? s.uses ?? ''));
    const at = (needle: string) => steps.findIndex((s) => s.includes(needle));
    expect(at('npm ci')).toBeGreaterThanOrEqual(0);
    expect(at('check-rnmaps-defines.mjs')).toBeGreaterThan(at('npm ci'));
    expect(at('npx tsc --noEmit')).toBeGreaterThan(at('npm ci'));
    expect(at('npx jest')).toBeGreaterThan(at('npx tsc --noEmit'));
  });

  it('never publishes, never records, never needs a secret', () => {
    expect(wf).not.toBe(''); // a missing workflow must not pass by matching nothing
    // ⚠️ check-ota-runtime.mjs --record is a SEPARATE step because a check must not
    // mark its own homework; CI must not run it, and must not run eas at all.
    const code = wf.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n'); // the header comments name them
    expect(code).not.toMatch(/--record/);
    expect(code).not.toMatch(/check-ota-runtime/);
    expect(code).not.toMatch(/eas-cli|eas update|eas build/);
    expect(code).not.toMatch(/secrets\./);
  });
});

describe('scripts/ota.sh runs the preflights, and records only after a successful publish (W2-120e)', () => {
  const script = path.join(ROOT, 'scripts', 'ota.sh');

  // ⚠️ EVERY RUN HERE PUTS STUB `npx` AND `node` FIRST ON PATH. This test executes
  // a script whose job is to publish to production; a regression that ignored the
  // dry-run guard must not be able to reach a network or an account. The stubs log
  // what they were asked to do and let the test choose how each step ends.
  const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ota-stub-'));
  const stub = (name: string, body: string) => {
    fs.writeFileSync(path.join(stubDir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  };
  beforeAll(() => {
    stub('npx', 'echo "STUB npx $*"; case "$*" in *eas-cli*) exit "${STUB_EAS_EXIT:-0}";; esac; exit 0');
    // STUB_NODE_FAIL_ARGS: fail ONLY the node call whose arguments are exactly this
    // string, so a test can make one named preflight refuse while the other passes.
    stub('node', 'echo "STUB node $*"; case "$*" in "${STUB_NODE_FAIL_ARGS:-__none__}") exit 1;; esac; exit 0');
  });
  afterAll(() => fs.rmSync(stubDir, { recursive: true, force: true }));

  const run = (env: Record<string, string | undefined>) =>
    spawnSync('/bin/bash', [script, 'a message'], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30000,
      env: { PATH: `${stubDir}:/usr/bin:/bin`, HOME: os.tmpdir(), ...env } as unknown as NodeJS.ProcessEnv,
    });
  const out = (r: ReturnType<typeof run>) => `${r.stdout}\n${r.stderr}`;
  const idx = (text: string, needle: string) => text.split('\n').findIndex((l) => l.includes(needle));
  // Exact-line index: the preflight line and the --record line share a prefix.
  const lineIdx = (text: string, line: string) => text.split('\n').findIndex((l) => l === line);
  const PRE1 = 'STUB node scripts/check-rnmaps-defines.mjs';
  const PRE2 = 'STUB node scripts/check-ota-runtime.mjs';

  it('parses', () => {
    expect(spawnSync('/bin/bash', ['-n', script], { encoding: 'utf8' }).status).toBe(0);
  });

  it('a dry run prints the preflights, the publish and the record, in that order, and runs none of them', () => {
    const r = run({ EAS_DRY: '1' });
    const t = out(r);
    expect(r.status).toBe(0);
    const a = idx(t, 'check-rnmaps-defines.mjs');
    const b = idx(t, 'check-ota-runtime.mjs');
    const c = idx(t, 'eas-cli@latest update');
    const d = idx(t, 'check-ota-runtime.mjs --record');
    expect(a).toBeGreaterThanOrEqual(0);
    expect(b).toBeGreaterThan(a);
    expect(c).toBeGreaterThan(b);
    expect(d).toBeGreaterThan(c);
    expect(t).not.toContain('STUB'); // dry means dry
  });

  it('a real run records after, and only after, a successful publish', () => {
    const t = out(run({ STUB_EAS_EXIT: '0' }));
    const pre1 = lineIdx(t, PRE1);
    const pre2 = lineIdx(t, PRE2);
    const publish = idx(t, 'STUB npx -y eas-cli@latest update');
    const record = idx(t, 'STUB node scripts/check-ota-runtime.mjs --record');
    // ⚠️ BOTH preflights must be seen to run, in order, before the publish: a real
    // run that skipped check-ota-runtime (the pre-W2-120e wrapper) must fail here.
    expect(pre1).toBeGreaterThanOrEqual(0);
    expect(pre2).toBeGreaterThan(pre1);
    expect(publish).toBeGreaterThan(pre2);
    expect(record).toBeGreaterThan(publish);
  });

  it('does NOT record when the publish fails', () => {
    // ⚠️ THE 2026-09-27 LESSON: a stamp naming a version nobody can install was
    // committed twice because "record" ran without "publish" having succeeded.
    for (const env of [{ EAS_DRY: '1', EAS_DRY_EAS_EXIT: '1' }, { STUB_EAS_EXIT: '1' }]) {
      const r = run(env);
      const t = out(r);
      expect(r.status).not.toBe(0);
      expect(idx(t, 'eas-cli@latest update')).toBeGreaterThanOrEqual(0);
      expect(t).not.toMatch(/check-ota-runtime\.mjs --record/);
      expect(t).toMatch(/NOT recording/);
    }
  });

  it('refuses to publish when the runtime preflight fails, and the runtime preflight is what refused', () => {
    // check-rnmaps-defines passes; ONLY check-ota-runtime.mjs (exact args, so --record
    // is not caught) exits non-zero. If the script ignored its exit status, or never
    // ran it, the publish line would appear.
    const r = run({ STUB_NODE_FAIL_ARGS: 'scripts/check-ota-runtime.mjs' });
    const t = out(r);
    expect(r.status).not.toBe(0);
    expect(lineIdx(t, PRE1)).toBeGreaterThanOrEqual(0);
    expect(lineIdx(t, PRE2)).toBeGreaterThan(lineIdx(t, PRE1));
    expect(t).not.toContain('STUB npx -y eas-cli@latest update');
    expect(t).not.toMatch(/--record/);
  });

  it('refuses to publish when the first preflight fails, without reaching the second', () => {
    const r = run({ STUB_NODE_FAIL_ARGS: 'scripts/check-rnmaps-defines.mjs' });
    const t = out(r);
    expect(r.status).not.toBe(0);
    expect(lineIdx(t, PRE1)).toBeGreaterThanOrEqual(0);
    expect(lineIdx(t, PRE2)).toBe(-1);
    expect(t).not.toContain('STUB npx -y eas-cli@latest update');
  });

  it('no longer replaces the shell with the publish, which made a record step impossible', () => {
    const code = fs.readFileSync(script, 'utf8').split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
    expect(code).not.toMatch(/^\s*exec\s/m);
  });
});

describe('documented commands exist (W2-120)', () => {
  const testflight = read('docs/TESTFLIGHT.md');
  const supabase = read('docs/SUPABASE.md');

  it('TESTFLIGHT.md sends a USB flash to the firmware repo, not to a build.sh that does not exist', () => {
    expect(testflight).not.toContain('cd firmware');
    expect(testflight).not.toContain('build.sh');
    expect(testflight).toContain('pio run -t upload');
  });

  it('TESTFLIGHT.md has no REPLACE_WITH_* placeholder instruction: eas.json already carries the ids', () => {
    expect(testflight).not.toContain('REPLACE_WITH');
    const eas = JSON.parse(read('eas.json'));
    expect(eas.submit.production.ios.appleTeamId).toMatch(/^[A-Z0-9]{10}$/);
    expect(eas.submit.production.ios.ascAppId).toMatch(/^\d+$/);
  });

  it('SUPABASE.md links the project before the doctor runs', () => {
    const link = supabase.indexOf('supabase link --project-ref nykujnarummkpzvabcqc');
    const doctor = supabase.indexOf('npm run supabase:doctor');
    expect(link).toBeGreaterThan(0);
    expect(doctor).toBeGreaterThan(link);
  });
});

describe('TESTFLIGHT.md says how to withdraw a firmware release (W1-039)', () => {
  const doc = read('docs/TESTFLIGHT.md');

  it('names the exact statement, the filter that makes it work, and who runs it', () => {
    expect(doc).toContain('Withdrawing a firmware release');
    expect(doc).toContain("update firmware_releases set withdrawn_at = now() where version = '<x>'");
    expect(doc).toContain('latestRelease()');
    expect(doc).toContain('withdrawn_at is null');
  });

  it('is true: latestRelease() really filters withdrawn_at is null', () => {
    expect(read('src/lib/firmwareUpdate.ts')).toMatch(/\.is\('withdrawn_at', null\)/);
  });

  it('records the three versions that were never published, not the consecutive 0.21-0.23 run', () => {
    expect(doc).toMatch(/0\.8\.0, 0\.20\.0 and 0\.24\.0 were never published/);
  });
});

describe('the guides say only true, derivable things (W1-105, W2-123, W2-113, W2-109)', () => {
  const brief = read('docs/AGENT_BRIEF.md');
  const readme = read('README.md');

  it('AGENT_BRIEF names the real firmware gate, not a nonexistent PlatformIO env', () => {
    expect(brief).toContain('scripts/run_host_tests.sh');
    expect(brief).not.toMatch(/pio test(?! -e native\`)/);
    expect(brief).toContain('there is no `pio test -e native`');
  });

  it('AGENT_BRIEF derives versions with commands and carries no frozen "true today" block', () => {
    expect(brief).not.toContain('Facts that are true today');
    expect(brief).toContain('grep JS_BUILD src/version.ts');
    expect(brief).toContain('ls supabase/migrations | wc -l');
    expect(brief).toMatch(/kMajor\|kMinor\|kPatch/);
  });

  it('the CDR windows say what they are measured from', () => {
    expect(brief).toContain('since the load came off');
    expect(brief).not.toContain('after a five-minute settle');
  });

  it('AGENT_BRIEF keeps --record as its own step after the publish', () => {
    expect(brief.indexOf('--record')).toBeGreaterThan(brief.indexOf('eas-cli update'));
  });

  it('flash figures use one unit: the 1.5 MiB slot, never "1.888 MB against 1.5 MB"', () => {
    expect(brief).not.toMatch(/1\.888 MB/);
    expect(brief).toContain('1,887,965 B (1.80 MiB)');
    expect(brief).toContain('120.0 %');
  });

  it('README no longer sends a reader to a demo button that does not exist', () => {
    expect(readme).not.toContain('Then **Load demo fleet**');
    expect(readme).toMatch(/no hardware-free demo path/);
    expect(readme).not.toMatch(/and WiFi once provisioned/);
  });

  it('README calls ARCHITECTURE design history and does not advertise the P0 bench gates', () => {
    expect(readme).toContain('Design history');
    expect(readme).not.toContain('Three P0 bench gates');
  });
});

describe('HARDWARE_FINDINGS no longer instructs the app repo to damage the built board (W2-052, W2-104)', () => {
  const hw = read('docs/HARDWARE_FINDINGS.md');
  const arch = read('docs/ARCHITECTURE.md');

  it('nowhere tells anyone to depopulate R10/R11 (depopulating R11 opens AIN0N)', () => {
    for (const t of [hw, arch]) {
      expect(t).not.toContain('depop R10/R11');
      expect(t).not.toMatch(/divider lands at \*\*exactly 1\.65 V/);
    }
    expect(hw.replace(/\s*\n>?\s*/g, ' ')).toMatch(/Do not depopulate R10 or R11/); // the sentence wraps inside a blockquote
  });

  it('is bannered as written against the pre-build schematic, and points at the as-built sources', () => {
    expect(hw).toMatch(/pre-build schematic/);
    expect(hw).toContain('docs/V2-CHANGE-LIST.md');
    expect(hw).toContain('RESOLVED');
  });

  it('keeps the live half: the zero is NVS data and the current channel has never been zeroed', () => {
    expect(hw).toContain('i_offset_ua');
    expect(hw).toMatch(/never been zeroed/);
    expect(hw).toMatch(/REF-to-OUT offset/);
  });

  it('strikes the coulomb-timebase claim and states the real consequences of 8.000 MHz', () => {
    // The corrections quote the old claim to refute it; what must be gone is the claim AS A CLAIM.
    expect(hw).not.toContain('A 2.4 % timebase error is a permanent 2.4 % Ah error nobody will ever notice.');
    expect(arch).not.toContain('A 2.4 % timebase error is a permanent 2.4 % Ah error nobody will ever notice.');
    expect(hw).toContain('does NOT corrupt coulomb counting');
    expect(hw).toContain('3906.25 SPS');
    expect(hw).toMatch(/0\.55 % low/);
  });

  it('uses the as-built divider and regulator count', () => {
    expect(hw).toContain('15.0 kΩ');
    expect(hw).toContain('0.84 mA');
    expect(hw).not.toMatch(/Two LM1117s/);
    expect(arch).not.toMatch(/15\.2 kΩ voltage divider draws/);
  });
});

describe('ARCHITECTURE and SUPABASE say what was built (W2-111, W2-112, W2-118, W2-124)', () => {
  const arch = read('docs/ARCHITECTURE.md');
  const sb = read('docs/SUPABASE.md');
  const allDocs = ['docs/ARCHITECTURE.md', 'docs/AGENT_BRIEF.md', 'docs/SUPABASE.md', 'docs/TESTFLIGHT.md', 'README.md', 'docs/REPRODUCE.md']
    .map(read)
    .join('\n');

  it('has a what-shipped table that says the server notifier, WiFi and aging model were not built', () => {
    expect(arch).toContain('## WHAT SHIPPED, SECTION BY SECTION');
    const shipped = arch.slice(arch.indexOf('## WHAT SHIPPED'), arch.indexOf('## A. EXECUTIVE SUMMARY'));
    expect(shipped).toMatch(/A\.1 device WiFi uplink \| \*\*Not shipped/);
    expect(shipped).toMatch(/A\.2 .*\*\*Not built\.\*\*/);
    expect(shipped).toMatch(/A\.4 aging model.*\*\*Not built\.\*\*/);
    expect(shipped).toContain('is** installed'); // async-storage: the design said it is not
    expect(shipped).toMatch(/E data model \| \*\*Not superseded/);
  });

  it('marks decision 2 (mandatory cloud, push) as intent that was not built', () => {
    expect(arch).toMatch(/DESIGN INTENT, NOT BUILT, 2026-10-01/);
  });

  it('WiFi flash and power figures agree and use one unit: no mixed-unit "1.888 MB"', () => {
    expect(allDocs).not.toMatch(/1\.888 MB/);
    expect(allDocs).not.toMatch(/109\.3 % \(over by 146 KB\)/);
    expect(arch).toContain('1,887,965 B (1.80 MiB, 120.0 %)');
    expect(read('docs/research/fleet-cloud-notifications.md')).toContain('ESTIMATES, NOT MEASUREMENTS');
    // the claim that "a 60 Ah battery dies in a week" is replaced by days-to-no-start against the 12 Ah reserve
    expect(arch).not.toMatch(/kills a 60 Ah battery in a week/);
  });

  it('SUPABASE.md is written from the live schema, not the 2026-08 design', () => {
    expect(sb).not.toContain('Raw samples never leave the phone');
    expect(sb).not.toContain('14 policies');
    expect(sb).not.toMatch(/Crank events are keyed `\(device_id, seq\)`/);
    expect(sb).not.toContain('The **phone is the source of truth**');
    expect(sb).toContain('(owner_id, device_id, seq)');
    expect(sb).toContain('the phone is a cache of it');
    expect(sb).toMatch(/purge_old_samples.*called by nothing/s);
    expect(sb).toContain('`samples` table');
    // RE-PINNED 2026-10-01: the 20261001 migrations were applied to the live project
    // (device_calibration adds a table and a policy). Read-only check that day:
    // 17 tables and 25 policies in public. The doc must state the live counts.
    expect(sb).toMatch(/17 tables/);
    expect(sb).toMatch(/25\s+policies/);
  });

  it('SUPABASE.md names the migration files it cites, and they exist', () => {
    for (const f of sb.match(/\d{14}_[a-z_]+\.sql/g) ?? []) {
      expect(fs.existsSync(path.join(ROOT, 'supabase', 'migrations', f))).toBe(true);
    }
  });
});

describe('the OTA runtime guard reads EXPECTED_RUNTIME from a file, not a constant someone has to remember (2026-10-07)', () => {
  // ⚠️ build 10 shipped (commit a2825ac) and nobody edited the old hardcoded
  // EXPECTED_RUNTIME in check-ota-runtime.mjs, so the next OTA preflight
  // correctly refused - the script did its job; nothing had reminded anyone
  // there was a job to do. The fix is not "remember better next time", it is
  // "there is nothing to remember": testflight.sh now writes
  // .expected-runtime from the exact tree it is about to ship, every time.
  const guard = read('scripts/check-ota-runtime.mjs');
  const testflight = read('scripts/testflight.sh');

  it('[source-text] check-ota-runtime.mjs no longer hardcodes a fingerprint hex string', () => {
    // The old shape: `const EXPECTED_RUNTIME = '<40 hex chars>';`. Any other
    // hex-looking assignment (a comment showing a past value, a URL fragment)
    // is fine; what must be gone is a literal string assigned straight to it.
    expect(guard).not.toMatch(/const EXPECTED_RUNTIME\s*=\s*['"][0-9a-f]{40}['"]/);
    expect(guard).toMatch(/expected-runtime/);
    expect(guard).toMatch(/readFileSync\(expectedRuntimeFile/);
  });

  it('[source-text] a missing or empty .expected-runtime refuses loudly, the same as every other "cannot measure" case', () => {
    expect(guard).toMatch(/REFUSING: no \.expected-runtime file/);
    expect(guard).toMatch(/process\.exit\(2\)/);
  });

  it('[source-text] testflight.sh records the fingerprint of the tree it is actually about to archive', () => {
    const prebuild = testflight.indexOf('npx expo prebuild -p ios');
    const record = testflight.indexOf('.expected-runtime', prebuild);
    const archive = testflight.indexOf('xcodebuild -workspace', prebuild);
    expect(prebuild).toBeGreaterThanOrEqual(0);
    // Recorded strictly between the prebuild it reflects and the archive it is
    // meant to describe, never after - a fingerprint taken post-archive could
    // be measuring something a later step already changed.
    expect(record).toBeGreaterThan(prebuild);
    expect(archive).toBeGreaterThan(record);
    expect(testflight).toMatch(/fingerprint:generate --platform ios/);
  });

  it('[source-text] a successful build ends with a loud, actionable reminder to commit it', () => {
    const upload = testflight.indexOf('Uploading to App Store Connect');
    const reminder = testflight.indexOf('.expected-runtime', upload);
    expect(upload).toBeGreaterThanOrEqual(0);
    expect(reminder).toBeGreaterThan(upload);
    expect(testflight.slice(upload)).toMatch(/git add \.expected-runtime/);
  });

  it('[source-text] .expected-runtime is tracked, not ignored', () => {
    const gi = read('.gitignore');
    expect(gi).not.toMatch(/^\.expected-runtime$/m);
  });
});
