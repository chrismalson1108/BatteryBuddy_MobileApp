/**
 * An edit an OTA cannot carry fails in the pull request, not at publish time.
 *
 * CLAUDE.md: "SOME EDITS MOVE THE EAS FINGERPRINT, AND AN OTA CANNOT CARRY THEM" - `.gitignore`, `eas.json`, app.json,
 * a native dependency. It was prose only: scripts/check-ota-runtime.mjs finds out when somebody publishes, by which
 * time the edit is on main and every later JavaScript fix is stuck behind a new native build.
 *
 * HOW IT WORKS. fixtures/otaNativeInputs.lock.json holds a sha256 of each fingerprint input THIS REPO OWNS, the version
 * of every installed package with native iOS code, and the real fingerprint those inputs gave when it was written. The
 * test compares them with the tree. It does not run Expo: the CI gate is Linux, and the lock has to read the same there.
 *
 * ⚠️ THE PREFLIGHT IS STILL THE AUTHORITY. A few inputs come from inside npm packages and are covered here only by the
 * package version. A green test is not permission to publish; scripts/ota.sh still runs check-ota-runtime.mjs.
 *
 * ⚠️ DO NOT MOVE .expected-runtime TO MAKE THIS PASS. That file is the runtime of the build on the phones. Moving it
 * before such a build exists makes the preflight accept an update nobody can install. A change that waits for the next
 * native build is recorded in the lock instead, with its reason (pendingNativeBuild).
 */
import { execFileSync } from 'child_process';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

const ROOT = path.resolve(__dirname, '..');
const LOCK = path.join(__dirname, 'fixtures', 'otaNativeInputs.lock.json');
const WRITE = process.env.OTA_INPUTS_WRITE === '1';
const WRITE_CMD = 'OTA_INPUTS_WRITE=1 npx jest __tests__/otaNativeInputs.test.ts';

interface Inputs { files: Record<string, string>; packages: Record<string, string> }
interface Lock extends Inputs { fingerprint: string; pendingNativeBuild: string | null }

const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel));
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex').slice(0, 16);
const filesIn = (dir: string) => fs.readdirSync(path.join(ROOT, dir)).sort().map((f) => `${dir}/${f}`);

/** A package with iOS native code: an Expo module, or a podspec where CocoaPods looks for one. */
function hasNativeCode(dir: string): boolean {
  if (fs.existsSync(path.join(dir, 'expo-module.config.json'))) return true;
  return ['', 'ios', 'apple'].some((sub) => {
    const d = path.join(dir, sub);
    return fs.existsSync(d) && fs.readdirSync(d).some((f) => f.endsWith('.podspec'));
  });
}

/** Packages whose installed version is not the one package-lock.json names. Pure, for the case below. */
function notInstalledAsLocked(locked: Record<string, string>, installed: Record<string, string>): string[] {
  return Object.keys(locked).sort().filter((k) => locked[k] !== installed[k])
    .map((k) => `${k} is ${installed[k] ?? 'missing'} in node_modules and ${locked[k]} in package-lock.json. Run npm ci first: the real `
      + 'fingerprint is measured on node_modules, so a lock written now would vouch for a version nobody measured.');
}

function installedVersions(names: string[]): Record<string, string> {
  return Object.fromEntries(names.map((k) => [k, JSON.parse(read(`node_modules/${k}/package.json`).toString()).version as string]));
}

function currentInputs(): Inputs {
  const files: Record<string, string> = {};
  const app = JSON.parse(read('app.json').toString()).expo;
  const splash = (app.plugins as unknown[]).flatMap((p) => (Array.isArray(p) && p[1]?.image ? [p[1].image as string] : []));
  const images = [app.icon as string, ...splash].map((p) => p.replace(/^\.\//, ''));
  for (const f of ['.gitignore', 'eas.json', 'app.json', ...images, ...filesIn('plugins'), ...filesIn('patches')]) files[f] = sha(read(f));
  // npm scripts are a fingerprint input too, and nothing else in package.json is.
  files['package.json "scripts"'] = sha(JSON.stringify(JSON.parse(read('package.json').toString()).scripts));

  const packages: Record<string, string> = {};
  const locked = JSON.parse(read('package-lock.json').toString()).packages as Record<string, { version?: string }>;
  for (const [key, entry] of Object.entries(locked)) {
    const dir = path.join(ROOT, key);
    if (key && fs.existsSync(dir) && hasNativeCode(dir)) packages[key.replace(/^node_modules\//, '')] = entry.version ?? '?';
  }
  return { files, packages };
}

/** One line per input that differs, each naming the input. Pure, so the cases below can plant a difference. */
function changedInputs(lock: Inputs, now: Inputs): string[] {
  const out: string[] = [];
  for (const kind of ['files', 'packages'] as const) {
    for (const k of [...new Set([...Object.keys(lock[kind]), ...Object.keys(now[kind])])].sort()) {
      const was = lock[kind][k]; const is = now[kind][k];
      if (was === is) continue;
      const how = was === undefined ? 'was added' : is === undefined ? 'was removed' : kind === 'packages' ? `went from ${was} to ${is}` : 'changed';
      out.push(`${k} ${how}. An OTA cannot carry an edit that moves the EAS fingerprint: every installed build would stop `
        + `receiving updates. Undo it, or keep it for the next native build. If it is meant, run ${WRITE_CMD} - that measures `
        + 'the real fingerprint and says what to do. Do not edit .expected-runtime to pass this test.');
    }
  }
  return out;
}

const expectedRuntime = () => read('.expected-runtime').toString().trim();

/** The lock names the build it belongs to, or says why it is ahead of it. */
function runtimeProblem(lock: Pick<Lock, 'fingerprint' | 'pendingNativeBuild'>, expected: string): string | null {
  if (lock.fingerprint === expected || lock.pendingNativeBuild?.trim()) return null;
  return `The lock was written for fingerprint ${lock.fingerprint}, but .expected-runtime (the build on the phones) is ${expected}. `
    + `Run ${WRITE_CMD}; if the change waits for a native build, give the reason in NATIVE_BUILD_REASON.`;
}

describe('the inputs of the OTA runtime do not move unnoticed', () => {
  if (WRITE) {
    it('writes the lock from the real fingerprint', () => {
      const now = currentInputs();
      const stale = notInstalledAsLocked(now.packages, installedVersions(Object.keys(now.packages)));
      if (stale.length) throw new Error(stale.join('\n'));
      const raw = execFileSync('npx', ['expo-updates', 'fingerprint:generate', '--platform', 'ios'],
        { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
      const fingerprint = JSON.parse(raw).hash as string;
      const reason = process.env.NATIVE_BUILD_REASON?.trim() || null;
      if (fingerprint !== expectedRuntime() && !reason) {
        throw new Error(`The fingerprint is now ${fingerprint}, and the build on the phones is ${expectedRuntime()}: an OTA from this `
          + 'tree reaches nobody. Undo the edit, or set NATIVE_BUILD_REASON="why it waits for the next native build" and run this again.');
      }
      const lock: Lock = { fingerprint, pendingNativeBuild: fingerprint === expectedRuntime() ? null : reason, ...now };
      fs.writeFileSync(LOCK, `${JSON.stringify(lock, null, 2)}\n`);
    }, 120_000);
    return;
  }

  const lock = JSON.parse(fs.readFileSync(LOCK, 'utf8')) as Lock;

  it('no fingerprint input this repo owns, and no native package, differs from the lock', () => {
    expect(changedInputs(lock, currentInputs())).toEqual([]);
  });

  it('node_modules holds the native packages package-lock.json names', () => {
    const { packages } = currentInputs();
    expect(notInstalledAsLocked(packages, installedVersions(Object.keys(packages)))).toEqual([]);
  });

  it('the lock belongs to the build on the phones, or says which change waits for the next one', () => {
    expect(runtimeProblem(lock, expectedRuntime())).toBeNull();
  });

  it('covers what CLAUDE.md names, and finds the native packages (an empty list would pass anything)', () => {
    expect(Object.keys(lock.files)).toEqual(expect.arrayContaining(['.gitignore', 'eas.json', 'app.json', 'package.json "scripts"']));
    expect(Object.keys(lock.packages)).toEqual(expect.arrayContaining(['react-native', 'react-native-ble-plx', 'expo-updates', 'expo-modules-jsi']));
  });

  it('every patch is for the version that is installed, and the install applies it', () => {
    // CLAUDE.md: patches/ is load-bearing (Xcode rejects the unpatched file), and patch-package applies it on postinstall.
    expect(JSON.parse(read('package.json').toString()).scripts.postinstall).toContain('patch-package');
    const patches = fs.readdirSync(path.join(ROOT, 'patches')).filter((f) => f.endsWith('.patch'));
    expect(patches.length).toBeGreaterThan(0);
    for (const f of patches) {
      const [, name, version] = /^(.+)\+([^+]+)\.patch$/.exec(f) ?? [];
      const pkg = name.replace('+', '/');
      expect(`${pkg}@${lock.packages[pkg]}`).toBe(`${pkg}@${version}`);
    }
  });

  describe('planted differences are found', () => {
    const base: Inputs = { files: { '.gitignore': 'a' }, packages: { 'expo-camera': '57.0.4' } };
    it.each([
      ['an edited file', { ...base, files: { '.gitignore': 'b' } }, /^\.gitignore changed\./],
      ['a new native package', { ...base, packages: { ...base.packages, 'expo-video': '57.0.0' } }, /^expo-video was added\./],
      ['a native package upgrade', { ...base, packages: { 'expo-camera': '57.0.5' } }, /^expo-camera went from 57\.0\.4 to 57\.0\.5\./],
      ['a removed native package', { ...base, packages: {} }, /^expo-camera was removed\./],
    ])('%s', (_what, now, message) => {
      const found = changedInputs(base, now);
      expect(found).toHaveLength(1);
      expect(found[0]).toMatch(message);
    });

    it('a package-lock.json that was pulled without npm ci is not measured', () => {
      expect(notInstalledAsLocked({ 'expo-camera': '57.0.5', 'expo-gl': '1' }, { 'expo-camera': '57.0.4', 'expo-gl': '1' }))
        .toEqual([expect.stringMatching(/^expo-camera is 57\.0\.4 in node_modules and 57\.0\.5 in package-lock\.json\. Run npm ci first/)]);
    });

    it('a lock ahead of the installed build needs a reason', () => {
      expect(runtimeProblem({ fingerprint: 'new', pendingNativeBuild: null }, 'old')).toMatch(/NATIVE_BUILD_REASON/);
      expect(runtimeProblem({ fingerprint: 'new', pendingNativeBuild: ' ' }, 'old')).toMatch(/NATIVE_BUILD_REASON/);
      expect(runtimeProblem({ fingerprint: 'new', pendingNativeBuild: 'camera upgrade, build 12' }, 'old')).toBeNull();
      expect(runtimeProblem({ fingerprint: 'same', pendingNativeBuild: null }, 'same')).toBeNull();
    });
  });
});
