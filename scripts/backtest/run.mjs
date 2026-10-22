#!/usr/bin/env node
/**
 * Run the real-data backtests and render their report (plan B1.2). Used instead of an npm script so
 * package.json - an EAS fingerprint input's neighbour - is untouched.
 *
 *   BACKTEST_REPORT_DIR=backtest-report node scripts/backtest/run.mjs [--baseline] [-- <extra jest args>]
 *   BACKTEST_REPORT_DIR=<dir> node scripts/backtest/run.mjs --baseline --archive-of <sha> --source-repo <repo> [--harness-of <sha>]
 *
 * 1. Empties <dir>/results.jsonl (a generated file) and sets BACKTEST_REPORT_DIR for jest.
 * 2. Runs jest on __tests__/backtest with --ci. --baseline also sets BACKTEST_BASELINE_MODE=1 (amendment
 *    C21): an app entry point absent on this checkout is recorded as n/a instead of failing.
 * 3. Writes <dir>/run.json: the commit, the uncommitted paths, jest's exit code, baseline mode and any
 *    extra jest arguments (record-baseline refuses a run that had them: a filtered run is partial).
 *    With --archive-of (B2.5: the main column is run on a `git archive` of main with the harness copied in,
 *    never on a pushable worktree of main - the session's safety rule for B2.5, not amendment C21, which asks
 *    only for the baseline mode and its n/a cells; B5.3 corrected the attribution) this checkout has no .git, so the commit
 *    and the uncommitted paths come from archive-provenance.mjs: the full sha of <sha> in <repo>, and the
 *    archive's difference from that commit's tree. run.json then carries checkout.kind 'git-archive'.
 *    --archive-of requires --baseline and --source-repo, and is refused (before jest runs) inside a git
 *    work tree or for a sha <repo> does not have. --harness-of <sha> (requires --archive-of) also proves
 *    the copied harness paths are exactly that commit's, before and after jest, and writes it as
 *    checkout.harnessOf, so the column says which harness measured it.
 * 4. Renders report.json and report.html (render-report.mjs, which also puts results.jsonl in canonical
 *    order).
 * Exits with jest's code if it failed, else the renderer's.
 *
 * ⚠️ It never writes __tests__/backtest/baseline.json; record-baseline.mjs does, by hand.
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { archiveProvenance } from './archive-provenance.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const argv = process.argv.slice(2);
const dashdash = argv.indexOf('--');
const own = dashdash >= 0 ? argv.slice(0, dashdash) : argv;
const extra = dashdash >= 0 ? argv.slice(dashdash + 1) : [];
const baseline = own.includes('--baseline');
const ownVal = (name) => {
  const i = own.indexOf(name);
  return i >= 0 && i + 1 < own.length ? own[i + 1] : null;
};
const archiveOf = ownVal('--archive-of');
const sourceRepo = ownVal('--source-repo');
const harnessOf = ownVal('--harness-of');
const dir = path.resolve(process.env.BACKTEST_REPORT_DIR || 'backtest-report');
// The report directory itself is not a change to the code under test.
const relDir = path.relative(ROOT, dir);
const insideReport = (p) => !relDir.startsWith('..') && !path.isAbsolute(relDir) && (p === relDir || p.startsWith(`${relDir}/`));

let archive = null;
if (own.includes('--harness-of') && (!harnessOf || !archiveOf)) {
  console.error('run.mjs refused: --harness-of <sha> names the harness copied into a git archive and requires --archive-of');
  process.exit(2);
}
if (own.includes('--archive-of') || own.includes('--source-repo')) {
  if (!archiveOf || !sourceRepo) {
    console.error('run.mjs refused: --archive-of <sha> and --source-repo <repo> go together');
    process.exit(2);
  }
  if (!baseline) {
    console.error('run.mjs refused: --archive-of is for the baseline main column and requires --baseline (C21)');
    process.exit(2);
  }
  // Checked before jest runs, so a wrong sha or a non-archive checkout costs nothing.
  archive = archiveProvenance({ root: ROOT, sourceRepo, of: archiveOf, excludeDir: relDir, harnessOf });
  if (!archive.ok) {
    console.error(`run.mjs refused: ${archive.reason}`);
    process.exit(2);
  }
}

fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'results.jsonl'), '');

// node_modules/.bin/jest is a link to jest's own bin script (jest's package exports do not expose it).
const jestBin = fs.realpathSync(path.join(ROOT, 'node_modules', '.bin', 'jest'));
const env = { ...process.env, BACKTEST_REPORT_DIR: dir };
if (baseline) env.BACKTEST_BASELINE_MODE = '1';
else delete env.BACKTEST_BASELINE_MODE;
const jest = spawnSync(process.execPath, [jestBin, '__tests__/backtest', '--ci', ...extra], { cwd: ROOT, env, stdio: 'inherit' });
const jestExit = jest.status ?? 1;

const git = (args) => {
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  return r.status === 0 ? r.stdout : null;
};
let sha;
let dirtyPaths;
let checkout;
if (archive) {
  // Re-measured after jest, so a file the run itself left behind is caught too.
  const after = archiveProvenance({ root: ROOT, sourceRepo, of: archiveOf, excludeDir: relDir, harnessOf });
  if (!after.ok) console.error(`run.mjs: provenance after jest failed: ${after.reason}`);
  sha = after.ok ? after.sha : null;
  dirtyPaths = after.ok ? after.dirtyPaths : null;
  checkout = { kind: 'git-archive', of: sha, ...(harnessOf ? { harnessOf: after.ok ? after.harnessOf : null } : {}) };
} else {
  sha = (git(['rev-parse', 'HEAD']) ?? '').trim() || null;
  const porcelain = git(['status', '--porcelain', '--untracked-files=all']);
  dirtyPaths = porcelain == null ? null
    : porcelain.split('\n').filter(Boolean).map((l) => l.slice(3).split(' -> ').pop().replace(/\/$/, '')).filter((p) => !insideReport(p)).sort();
  checkout = { kind: 'git' };
}
const run = { format: 'bb-backtest-run/1', sha, dirtyPaths, jestExit, baselineMode: baseline, extraJestArgs: extra, node: process.version, checkout };
fs.writeFileSync(path.join(dir, 'run.json'), `${JSON.stringify(run, null, 1)}\n`);

const render = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'backtest', 'render-report.mjs'), '--dir', dir], { cwd: ROOT, stdio: 'inherit' });
process.exit(jestExit !== 0 ? jestExit : render.status ?? 1);
