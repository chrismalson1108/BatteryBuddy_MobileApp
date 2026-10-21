/**
 * The baseline's main column is run on a `git archive` of main 5fb267f, never on a pushable worktree of
 * main (plan B2.5, amendment C21). An archive has no .git, so its commit and its changes are measured
 * against the source repository's objects (scripts/backtest/archive-provenance.mjs), and record-baseline
 * refuses an archive run in a non-main column or under another commit's name.
 *
 * Everything here runs on throwaway repositories in the OS temp directory; nothing touches this checkout.
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { REPO_ROOT } from '../../test-support/backtest/adapters';

const PROVENANCE = path.join(REPO_ROOT, 'scripts', 'backtest', 'archive-provenance.mjs');
const RECORD = path.join(REPO_ROOT, 'scripts', 'backtest', 'record-baseline.mjs');
const RUN = path.join(REPO_ROOT, 'scripts', 'backtest', 'run.mjs');
const node = (args: string[], cwd = REPO_ROOT) => spawnSync(process.execPath, args, { cwd, encoding: 'utf8' });
const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const git = (cwd: string, args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf8' });
const commit = (repo: string, msg: string) =>
  git(repo, ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', msg]);

/** A repository with two commits; returns the repo and both shas. */
function sourceRepo(): { repo: string; first: string; second: string } {
  const repo = tmp('bb-archive-src-');
  git(repo, ['init', '-q']);
  fs.writeFileSync(path.join(repo, '.gitignore'), 'ignored.log\n');
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'app.ts'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(repo, 'src', 'keep.ts'), 'export const k = 1;\n');
  git(repo, ['add', '-A']);
  commit(repo, 'first');
  const first = git(repo, ['rev-parse', 'HEAD']).stdout.trim();
  fs.writeFileSync(path.join(repo, 'src', 'app.ts'), 'export const a = 2;\n');
  git(repo, ['add', '-A']);
  commit(repo, 'second');
  const second = git(repo, ['rev-parse', 'HEAD']).stdout.trim();
  return { repo, first, second };
}

/** `git archive <sha> | tar -x` into a fresh directory outside any work tree. */
function extract(repo: string, sha: string): string {
  const dir = tmp('bb-archive-out-');
  const tarPath = path.join(tmp('bb-archive-tar-'), 'a.tar');
  expect(git(repo, ['archive', '--format=tar', '-o', tarPath, sha]).status).toBe(0);
  expect(spawnSync('tar', ['-xf', tarPath, '-C', dir]).status).toBe(0);
  return dir;
}

const provenance = (root: string, repo: string, of: string, extra: string[] = []) => {
  const r = node([PROVENANCE, '--root', root, '--source-repo', repo, '--of', of, ...extra]);
  return { status: r.status, stderr: r.stderr, out: r.status === 0 ? JSON.parse(r.stdout) as { sha: string; dirtyPaths: string[] } : null };
};

describe('archive-provenance.mjs (C21: the main column runs on a git archive)', () => {
  it('an untouched archive is clean and resolves to the full sha of the commit it came from', () => {
    const { repo, first } = sourceRepo();
    const dir = extract(repo, first);
    const r = provenance(dir, repo, first.slice(0, 7));
    expect([r.status, r.stderr]).toEqual([0, '']);
    expect(r.out).toEqual({ sha: first, dirtyPaths: [] });
  });

  it('lists every changed, deleted and added path against THAT commit (not the repository HEAD)', () => {
    const { repo, first } = sourceRepo();
    const dir = extract(repo, first);
    fs.writeFileSync(path.join(dir, 'src', 'app.ts'), 'export const a = 99;\n');
    fs.rmSync(path.join(dir, 'src', 'keep.ts'));
    fs.mkdirSync(path.join(dir, 'test-support'));
    fs.writeFileSync(path.join(dir, 'test-support', 'h.ts'), 'x\n');
    fs.writeFileSync(path.join(dir, 'ignored.log'), 'x\n');
    const r = provenance(dir, repo, first);
    expect(r.out?.dirtyPaths).toEqual(['src/app.ts', 'src/keep.ts', 'test-support/h.ts']);
    // The source repository's own index and HEAD are untouched by the comparison.
    expect(git(repo, ['status', '--porcelain']).stdout).toBe('');
    expect(git(repo, ['rev-parse', 'HEAD']).stdout.trim()).not.toBe(first);
  });

  it('an archive of the other commit is not clean against this one (a wrong --of cannot pass)', () => {
    const { repo, first, second } = sourceRepo();
    const dir = extract(repo, second);
    expect(provenance(dir, repo, first).out?.dirtyPaths).toEqual(['src/app.ts']);
    expect(provenance(dir, repo, second).out?.dirtyPaths).toEqual([]);
  });

  it('leaves out the report directory and the node_modules link, and nothing else', () => {
    const { repo, first } = sourceRepo();
    const dir = extract(repo, first);
    fs.mkdirSync(path.join(dir, 'report'));
    fs.writeFileSync(path.join(dir, 'report', 'results.jsonl'), '');
    fs.symlinkSync(tmp('bb-archive-nm-'), path.join(dir, 'node_modules'));
    fs.writeFileSync(path.join(dir, 'reportish.ts'), 'x\n');
    expect(provenance(dir, repo, first, ['--exclude-dir', 'report']).out?.dirtyPaths).toEqual(['reportish.ts']);
    expect(provenance(dir, repo, first).out?.dirtyPaths).toEqual(['report/results.jsonl', 'reportish.ts']);
  });

  it('refuses a sha the source repository does not have, and a directory inside a git work tree', () => {
    const { repo, first } = sourceRepo();
    const dir = extract(repo, first);
    const bad = provenance(dir, repo, 'deadbeefdeadbeef');
    expect(bad.status).toBe(2);
    expect(bad.stderr).toMatch(/is not a commit/);
    const inTree = provenance(path.join(repo, 'src'), repo, first);
    expect(inTree.status).toBe(2);
    expect(inTree.stderr).toMatch(/inside a git work tree/);
  });
});

describe('run.mjs --archive-of refuses before jest runs', () => {
  it.each([
    ['without --baseline', ['--archive-of', 'abc1234', '--source-repo', REPO_ROOT], /requires --baseline/],
    ['without --source-repo', ['--baseline', '--archive-of', 'abc1234'], /go together/],
  ])('%s', (_n, args, msg) => {
    const report = tmp('bb-archive-run-');
    const r = spawnSync(process.execPath, [RUN, ...args], { cwd: REPO_ROOT, encoding: 'utf8', env: { ...process.env, BACKTEST_REPORT_DIR: report } });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(msg);
    expect(fs.readdirSync(report)).toEqual([]);
  });
});

describe('record-baseline.mjs and a git-archive run', () => {
  const SHA = '5fb267f7939e633f1e8a5930a1f812be067ce983';
  const LINE = JSON.stringify({
    type: 'metric', id: 'ocv.x', baselineKey: 'ocv.x', algorithm: 'ocv', unit: 'mV', value: 1, n: 3, ci: null, status: 'ok',
    direction: 'lower-is-better', inSample: true, label: 'regression pin (in-sample)', pass: null,
  });
  function cleanRepo(): string {
    const repo = tmp('bb-archive-rec-');
    git(repo, ['init', '-q']);
    fs.writeFileSync(path.join(repo, 'README'), 'x\n');
    git(repo, ['add', 'README']);
    commit(repo, 'init');
    return repo;
  }
  function runDir(run: Record<string, unknown>): string {
    const dir = tmp('bb-archive-runjson-');
    fs.writeFileSync(path.join(dir, 'results.jsonl'), `${LINE}\n`);
    fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({
      format: 'bb-backtest-run/1', sha: SHA, dirtyPaths: ['test-support/backtest/x.ts'], jestExit: 0, baselineMode: true, extraJestArgs: [],
      checkout: { kind: 'git-archive', of: SHA }, ...run,
    }));
    return dir;
  }
  const record = (column: string, dir: string, out: string) =>
    node([RECORD, '--column', column, '--dir', dir, '--out', out, '--repo', cleanRepo(), '--date', '2026-10-21']);

  it('records the archive run into the main column it names, with its checkout', () => {
    const out = path.join(tmp('bb-archive-o-'), 'b.json');
    const r = record('main_5fb267f', runDir({}), out);
    expect([r.status, r.stderr]).toEqual([0, '']);
    const col = JSON.parse(fs.readFileSync(out, 'utf8')).columns.main_5fb267f;
    expect(col.sha).toBe(SHA);
    expect(col.checkout).toEqual({ kind: 'git-archive', of: SHA });
  });

  it.each([
    ['into a non-main column', 'batch1', { dirtyPaths: [] }, /git archive can only be recorded into a main_ column/],
    ['under another commit\'s name', 'main_70ad7d5', {}, /names commit 70ad7d5, but the archive is of 5fb267f/],
    ['whose sha disagrees with its checkout', 'main_5fb267f', { sha: 'abc' }, /names commit 5fb267f/],
    ['with an unknown archived commit', 'main_5fb267f', { checkout: { kind: 'git-archive', of: null } }, /an unknown commit/],
  ])('refuses an archive run %s and writes nothing', (_n, column, run, msg) => {
    const out = path.join(tmp('bb-archive-o-'), 'b.json');
    const r = record(column, runDir({ ...run, baselineMode: column.startsWith('main_') }), out);
    expect(r.status).toBe(3);
    expect(r.stderr).toMatch(msg);
    expect(fs.existsSync(out)).toBe(false);
  });
});
