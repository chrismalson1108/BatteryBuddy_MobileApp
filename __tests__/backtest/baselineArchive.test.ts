/**
 * The baseline's main column is run on a `git archive` of main 5fb267f, never on a pushable worktree of
 * main (plan B2.5; the session's safety rule, not amendment C21, which asks only for the baseline mode's n/a
 * cells - B5.3 corrected the attribution). An archive has no .git, so its commit and its changes are measured
 * against the source repository's objects (scripts/backtest/archive-provenance.mjs), and record-baseline
 * refuses an archive run in a non-main column or under another commit's name.
 *
 * Everything here runs on throwaway repositories in the OS temp directory, removed after the suite;
 * nothing touches this checkout.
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
const made: string[] = [];
const tmp = (p: string) => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
  made.push(d);
  return d;
};
afterAll(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});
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

describe('archive-provenance.mjs (B2.5: the main column runs on a git archive)', () => {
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
    // ignored.log matches the commit's own .gitignore. It is listed anyway: an ignored added file is
    // still an added file (B2.5 review round 2; before, --exclude-standard hid it).
    fs.writeFileSync(path.join(dir, 'ignored.log'), 'x\n');
    const r = provenance(dir, repo, first);
    expect(r.out?.dirtyPaths).toEqual(['ignored.log', 'src/app.ts', 'src/keep.ts', 'test-support/h.ts']);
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

/** first: src only. second: adds the harness file test-support/h.ts (and changes src). */
function harnessRepo(): { repo: string; first: string; second: string } {
  const repo = tmp('bb-archive-hsrc-');
  git(repo, ['init', '-q']);
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'app.ts'), 'export const a = 1;\n');
  git(repo, ['add', '-A']);
  commit(repo, 'first');
  const first = git(repo, ['rev-parse', 'HEAD']).stdout.trim();
  fs.writeFileSync(path.join(repo, 'src', 'app.ts'), 'export const a = 2;\n');
  fs.mkdirSync(path.join(repo, 'test-support'));
  fs.writeFileSync(path.join(repo, 'test-support', 'h.ts'), 'harness v2\n');
  git(repo, ['add', '-A']);
  commit(repo, 'second');
  const second = git(repo, ['rev-parse', 'HEAD']).stdout.trim();
  return { repo, first, second };
}

describe('archive-provenance.mjs --harness-of (which commit the copied harness came from)', () => {
  it('names the harness commit when the archive\'s harness paths are exactly that commit\'s', () => {
    const { repo, first, second } = harnessRepo();
    const dir = extract(repo, first);
    fs.mkdirSync(path.join(dir, 'test-support'));
    fs.writeFileSync(path.join(dir, 'test-support', 'h.ts'), 'harness v2\n');
    const r = provenance(dir, repo, first, ['--harness-of', second.slice(0, 8)]);
    expect([r.status, r.stderr]).toEqual([0, '']);
    expect(r.out).toEqual({ sha: first, dirtyPaths: ['test-support/h.ts'], harnessOf: second });
    // Without --harness-of nothing is claimed about the harness.
    expect(provenance(dir, repo, first).out).toEqual({ sha: first, dirtyPaths: ['test-support/h.ts'] });
  });

  it.each([
    ['a harness file that differs from that commit', (d: string) => fs.writeFileSync(path.join(d, 'test-support', 'h.ts'), 'harness edited\n'), /test-support\/h\.ts differ/],
    ['a harness file that commit does not have', (d: string) => fs.writeFileSync(path.join(d, 'test-support', 'extra.ts'), 'x\n'), /test-support\/extra\.ts differ/],
    ['a harness file of that commit missing from the archive', (d: string) => fs.rmSync(path.join(d, 'test-support', 'h.ts')), /test-support\/h\.ts differ/],
  ])('refuses %s', (_n, mutate, msg) => {
    const { repo, first, second } = harnessRepo();
    const dir = extract(repo, first);
    fs.mkdirSync(path.join(dir, 'test-support'));
    fs.writeFileSync(path.join(dir, 'test-support', 'h.ts'), 'harness v2\n');
    mutate(dir);
    const r = provenance(dir, repo, first, ['--harness-of', second]);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/harness is not/);
    expect(r.stderr).toMatch(msg);
  });

  it('refuses an extra harness file that a .gitignore or the source repository\'s info/exclude would hide', () => {
    const { repo, first, second } = harnessRepo();
    const dir = extract(repo, first);
    fs.mkdirSync(path.join(dir, 'test-support', 'dist'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'test-support', 'h.ts'), 'harness v2\n');
    // Hidden three ways at once: the archive's own .gitignore, a nested one, and the source repo's info/exclude.
    fs.writeFileSync(path.join(dir, '.gitignore'), 'dist/\n*.log\n');
    fs.writeFileSync(path.join(dir, 'test-support', '.gitignore'), 'zz.test.ts\n');
    fs.mkdirSync(path.join(repo, '.git', 'info'), { recursive: true });
    fs.appendFileSync(path.join(repo, '.git', 'info', 'exclude'), 'override.log\n');
    fs.writeFileSync(path.join(dir, 'test-support', 'dist', 'zz.test.ts'), 'x\n');
    fs.writeFileSync(path.join(dir, 'test-support', 'override.log'), 'x\n');
    const r = provenance(dir, repo, first, ['--harness-of', second]);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/harness is not/);
    expect(r.stderr).toMatch(/test-support\/dist\/zz\.test\.ts/);
    expect(r.stderr).toMatch(/test-support\/override\.log/);
    // And the plain provenance lists them too (record-baseline then refuses a non-harness extra).
    const plain = provenance(dir, repo, first);
    expect(plain.out?.dirtyPaths).toEqual(expect.arrayContaining(['.gitignore', 'test-support/dist/zz.test.ts', 'test-support/override.log']));
  });

  it('refuses a harness commit the source repository does not have', () => {
    const { repo, first } = harnessRepo();
    const r = provenance(extract(repo, first), repo, first, ['--harness-of', 'deadbeefdeadbeef']);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/--harness-of deadbeefdeadbeef is not a commit/);
  });
});

describe('run.mjs --archive-of refuses before jest runs', () => {
  it.each([
    ['without --baseline', ['--archive-of', 'abc1234', '--source-repo', REPO_ROOT], /requires --baseline/],
    ['without --source-repo', ['--baseline', '--archive-of', 'abc1234'], /go together/],
    ['--harness-of without --archive-of', ['--baseline', '--harness-of', 'abc1234'], /requires --archive-of/],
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

  it('records the harness commit the archive run proved', () => {
    const out = path.join(tmp('bb-archive-o-'), 'b.json');
    const H = '0cae87516948e88ccb0489219329a209269584ff';
    const r = record('main_5fb267f', runDir({ checkout: { kind: 'git-archive', of: SHA, harnessOf: H } }), out);
    expect([r.status, r.stderr]).toEqual([0, '']);
    expect(JSON.parse(fs.readFileSync(out, 'utf8')).columns.main_5fb267f.checkout).toEqual({ kind: 'git-archive', of: SHA, harnessOf: H });
  });

  it('keeps the note of a metric recorded with no value (why the cell is empty), and only then', () => {
    const out = path.join(tmp('bb-archive-o-'), 'b.json');
    const withheld = JSON.stringify({ ...JSON.parse(LINE), id: 'soc.w', baselineKey: 'soc.w', value: null, n: 4, status: 'insufficient', note: 'withheld: only 4 of 5' });
    const valued = JSON.stringify({ ...JSON.parse(LINE), note: 'a valued note' });
    const dir = runDir({});
    fs.writeFileSync(path.join(dir, 'results.jsonl'), `${valued}\n${withheld}\n`);
    const r = record('main_5fb267f', dir, out);
    expect([r.status, r.stderr]).toEqual([0, '']);
    const m = JSON.parse(fs.readFileSync(out, 'utf8')).columns.main_5fb267f.metrics;
    expect([m['soc.w'].value, m['soc.w'].status, m['soc.w'].note]).toEqual([null, 'insufficient', 'withheld: only 4 of 5']);
    expect(m['ocv.x'].note).toBeUndefined();
    // The summary does not count a withheld cell as "with a value" (C21: which metrics have a main value).
    expect(r.stdout).toMatch(/1 with a value, 1 withheld \(no value\), 0 n\/a/);
    expect(r.stdout).toMatch(/^with a value: ocv\.x$/m);
    expect(r.stdout).toMatch(/^withheld \(no value\): soc\.w$/m);
  });

  it.each([
    ['into a non-main column', 'batch1', { dirtyPaths: [] }, /git archive can only be recorded into a main_ column/],
    ['under another commit\'s name', 'main_70ad7d5', {}, /names commit 70ad7d5, but the archive is of 5fb267f/],
    ['whose sha disagrees with its checkout', 'main_5fb267f', { sha: 'abc' }, /names commit 5fb267f/],
    ['with an unknown archived commit', 'main_5fb267f', { checkout: { kind: 'git-archive', of: null } }, /an unknown commit/],
    ['into a main_ column not named by a commit', 'main_before', {}, /must be named main_<7-40 hex/],
    ['whose harness commit was not proved', 'main_5fb267f', { checkout: { kind: 'git-archive', of: SHA, harnessOf: null } }, /harness commit it could not prove/],
    ['(a plain git run) into a main_ column named for another commit', 'main_5fb267f', { sha: '70ad7d5aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', checkout: { kind: 'git' } }, /names commit 5fb267f, but the run was on 70ad7d5/],
  ])('refuses an archive run %s and writes nothing', (_n, column, run, msg) => {
    const out = path.join(tmp('bb-archive-o-'), 'b.json');
    const r = record(column, runDir({ ...run, baselineMode: column.startsWith('main_') }), out);
    expect(r.status).toBe(3);
    expect(r.stderr).toMatch(msg);
    expect(fs.existsSync(out)).toBe(false);
  });
});
