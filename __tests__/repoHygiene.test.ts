/**
 * Repo hygiene: the claims the documentation makes about the repo, pinned so
 * they cannot drift back. Not a measurement test - a truthfulness test.
 *
 * Every pin here exists because a document once asserted something the tree
 * contradicted (the audit's W2-xxx findings), and a document that is wrong once
 * gets discounted whole.
 */
import * as fs from 'fs';
import { execFileSync } from 'child_process';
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
