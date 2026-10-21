#!/usr/bin/env node
/**
 * Provenance of a `git archive` checkout (plan B2.5, amendment C21).
 *
 * The "before" column of the baseline is run on a `git archive` of main 5fb267f with the harness paths
 * copied in - never on a `git worktree` of main, which shares the real repository and could be pushed.
 * An archive has no .git, so `git rev-parse HEAD` and `git status` cannot say which commit it is or what
 * was changed in it, and record-baseline.mjs refuses a run that does not say whether it was clean.
 *
 * This answers both from the SOURCE repository's objects without touching its index or any ref:
 *   1. resolve `of` to a full commit sha in the source repository;
 *   2. read that commit's tree into a throwaway index file (GIT_INDEX_FILE in a temp directory);
 *   3. compare the archive directory against it: `diff-files` lists every tracked path that was changed
 *      or deleted, `ls-files --others --exclude-standard` every path that was added.
 * The result is the archive's true difference from the commit, which record-baseline then judges (for a
 * main_ column only the harness paths may differ).
 *
 * `node_modules` is excluded explicitly: the archive borrows the integration checkout's dependency tree
 * through a symlink (the same one every worktree uses), and that tree is not code under test.
 *
 *   node scripts/backtest/archive-provenance.mjs --root <archive dir> --source-repo <repo> --of <sha>
 *        [--exclude-dir <repo-relative dir>]
 * prints {"sha": "<full sha>", "dirtyPaths": [...]} on stdout, or exits 2 with a reason on stderr.
 * run.mjs imports archiveProvenance() for `--archive-of`.
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * @param {{ root: string, sourceRepo: string, of: string, excludeDir?: string | null }} o
 * @returns {{ ok: true, sha: string, dirtyPaths: string[] } | { ok: false, reason: string }}
 */
export function archiveProvenance({ root, sourceRepo, of, excludeDir = null }) {
  const run = (args, opts = {}) => spawnSync('git', args, { encoding: 'utf8', ...opts });
  const absRoot = path.resolve(root);
  if (!fs.existsSync(absRoot)) return { ok: false, reason: `${absRoot} does not exist` };
  // The archive must not itself sit inside a git work tree: then `git status` there would describe some
  // other checkout, and the provenance below would be ambiguous.
  const inside = run(['rev-parse', '--is-inside-work-tree'], { cwd: absRoot });
  if (inside.status === 0 && inside.stdout.trim() === 'true') {
    return { ok: false, reason: `${absRoot} is inside a git work tree; --archive-of is for an extracted git archive` };
  }
  const gd = run(['-C', path.resolve(sourceRepo), 'rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (gd.status !== 0) return { ok: false, reason: `${sourceRepo} is not a git repository` };
  const gitDir = gd.stdout.trim();
  const full = run(['--git-dir', gitDir, 'rev-parse', '--verify', '--quiet', `${of}^{commit}`]);
  if (full.status !== 0) return { ok: false, reason: `${of} is not a commit in ${sourceRepo}` };
  const sha = full.stdout.trim();

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-archive-index-'));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: path.join(tmp, 'index') };
    delete env.GIT_DIR;
    delete env.GIT_WORK_TREE;
    const g = (args) => run(['--git-dir', gitDir, '--work-tree', absRoot, ...args], { cwd: absRoot, env });
    const rt = g(['read-tree', sha]);
    if (rt.status !== 0) return { ok: false, reason: `read-tree ${sha} failed: ${rt.stderr.trim()}` };
    // Fills the throwaway index's stat data by comparing content; exits 1 when a path differs, which
    // diff-files then lists.
    g(['update-index', '-q', '--refresh']);
    const changed = g(['diff-files', '--name-only', '-z']);
    const added = g(['ls-files', '--others', '--exclude-standard', '--exclude=/node_modules', '-z']);
    if (changed.status !== 0 || added.status !== 0) return { ok: false, reason: 'git could not compare the archive with the commit' };
    const ex = excludeDir ? excludeDir.replace(/\/$/, '') : null;
    const within = (p) => ex != null && ex !== '' && !ex.startsWith('..') && !path.isAbsolute(ex) && (p === ex || p.startsWith(`${ex}/`));
    const dirtyPaths = [...new Set([...changed.stdout.split('\0'), ...added.stdout.split('\0')])]
      .filter(Boolean).filter((p) => !within(p)).sort();
    return { ok: true, sha, dirtyPaths };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (n) => {
    const i = process.argv.indexOf(n);
    return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
  };
  const root = arg('--root');
  const sourceRepo = arg('--source-repo');
  const of = arg('--of');
  if (!root || !sourceRepo || !of) {
    console.error('usage: archive-provenance.mjs --root <dir> --source-repo <repo> --of <sha> [--exclude-dir <dir>]');
    process.exit(2);
  }
  const r = archiveProvenance({ root, sourceRepo, of, excludeDir: arg('--exclude-dir') });
  if (!r.ok) {
    console.error(`archive-provenance refused: ${r.reason}`);
    process.exit(2);
  }
  process.stdout.write(`${JSON.stringify({ sha: r.sha, dirtyPaths: r.dirtyPaths })}\n`);
}
