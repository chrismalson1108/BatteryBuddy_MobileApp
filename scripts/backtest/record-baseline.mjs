#!/usr/bin/env node
/**
 * Record one column of the backtest baseline (plan B1.2 tooling, used by B2.5 with amendment C21).
 *
 *   node scripts/backtest/record-baseline.mjs --column batch1 --dir backtest-report
 *   node scripts/backtest/record-baseline.mjs --column main_5fb267f --dir /tmp/main-report
 *
 * Reads <dir>/results.jsonl and <dir>/run.json (written by run.mjs) and writes that column into
 * __tests__/backtest/baseline.json (or --out), keeping every other column. Run it by hand; it is NEVER
 * run by jest or CI, and nothing else writes baseline.json.
 *
 * It REFUSES (exit 3, nothing written):
 *   - a dirty recording checkout (--repo, default this repository): any uncommitted path other than the
 *     baseline file itself and the report directory;
 *   - a run whose jest exited non-zero (a failing pin), or any refusal pin recorded as not held (an n/a
 *     refusal pin in a main_ column has neither held nor failed and is recorded as n/a; it may not claim
 *     held: true);
 *   - a run with extra jest arguments (run.mjs -- ...): a filtered run is a partial result set;
 *   - a run with uncommitted code: none allowed for a non-main column; for a "main_" column only the
 *     harness paths copied in by B2.5 (test-support/, scripts/backtest/, __tests__/backtest/,
 *     __tests__/fixtures/backtest/);
 *   - n/a metrics (or a baseline-mode run) in a column whose name does not start with "main_" (C21);
 *   - a "main_" column whose name is not "main_<7-40 hex>" (B2.5 review): the name says which commit it is;
 *   - a run into a "main_<hex>" column whose sha does not start with <hex>, on either checkout kind;
 *   - a run on a `git archive` checkout (run.mjs --archive-of, B2.5) recorded into a column that does not
 *     start with "main_", or whose sha disagrees with the archived commit, or whose checkout.harnessOf
 *     (run.mjs --harness-of) is present but not a full sha;
 *   - a metric id or baselineKey recorded twice;
 *   - any metric missing relative to the previous baseline: every key in any existing column must be in
 *     the new one (as a value, or as n/a in a main_ column).
 * It prints which metrics have a value in the column (C21: "list which metrics have a main value").
 * A cell with no value keeps the metric's `reason` (n/a) and its `note` (e.g. a withheld derivation's
 * reason), so the file says why it is empty.
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const HARNESS_PREFIXES = ['test-support/', 'scripts/backtest/', '__tests__/backtest/', '__tests__/fixtures/backtest/'];

function arg(name, dflt) {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : dflt;
}

function refuse(msg) {
  console.error(`record-baseline refused: ${msg}`);
  process.exit(3);
}

function stable(v) {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable(v[k])]));
  return v;
}

const column = arg('--column');
if (!column || !/^[a-z0-9_]+$/.test(column)) refuse('--column <name> is required (lower-case letters, digits, underscore)');
const isMain = column.startsWith('main_');
const mainNamed = isMain ? column.slice('main_'.length) : null;
if (isMain && !/^[0-9a-f]{7,40}$/.test(mainNamed)) refuse(`column ${column}: a main_ column must be named main_<7-40 hex of the commit it was run on>`);
const dir = path.resolve(arg('--dir', process.env.BACKTEST_REPORT_DIR || 'backtest-report'));
const out = path.resolve(arg('--out', path.join(ROOT, '__tests__', 'backtest', 'baseline.json')));
const repo = path.resolve(arg('--repo', ROOT));
const date = arg('--date', new Date().toISOString().slice(0, 10));

// 1. The recording checkout must be clean (apart from the baseline file and the report directory).
const st = spawnSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: repo, encoding: 'utf8' });
if (st.status !== 0) refuse(`git status failed in ${repo}`);
const rel = (p) => path.relative(repo, p).split(path.sep).join('/');
const outRel = rel(out);
const dirRel = rel(dir);
const dirty = st.stdout.split('\n').filter(Boolean).map((l) => l.slice(3).split(' -> ').pop().replace(/\/$/, ''))
  .filter((p) => p !== outRel && !(dirRel && !dirRel.startsWith('..') && (p === dirRel || p.startsWith(`${dirRel}/`))));
if (dirty.length) refuse(`the recording checkout has uncommitted changes: ${dirty.join(', ')}`);

// 2. The run.
const runPath = path.join(dir, 'run.json');
if (!fs.existsSync(runPath)) refuse(`${runPath} is missing (run scripts/backtest/run.mjs first)`);
const run = JSON.parse(fs.readFileSync(runPath, 'utf8'));
if (run.jestExit !== 0) refuse(`the backtest run failed (jest exit ${run.jestExit}): a failing pin is never recorded`);
if (run.baselineMode && !isMain) refuse('a baseline-mode run can only be recorded into a main_ column (C21)');
if (!Array.isArray(run.extraJestArgs)) refuse('run.json does not say whether jest ran with extra arguments');
if (run.extraJestArgs.length) refuse(`the run passed extra jest arguments (${run.extraJestArgs.join(' ')}): a filtered run is never recorded`);
const runDirty = Array.isArray(run.dirtyPaths) ? run.dirtyPaths : null;
if (runDirty == null) refuse('run.json does not say whether the run checkout was clean');
const badDirty = isMain ? runDirty.filter((p) => !HARNESS_PREFIXES.some((h) => p.startsWith(h))) : runDirty;
if (badDirty.length) refuse(`the run checkout had uncommitted code: ${badDirty.join(', ')}`);
const checkout = run.checkout ?? null;
if (checkout?.kind === 'git-archive') {
  if (!isMain) refuse('a run on a git archive can only be recorded into a main_ column (C21)');
  if (!(typeof checkout.of === 'string' && checkout.of.startsWith(mainNamed) && run.sha === checkout.of)) {
    refuse(`column ${column} names commit ${mainNamed}, but the archive is of ${checkout.of ?? 'an unknown commit'}`);
  }
  if ('harnessOf' in checkout && !(typeof checkout.harnessOf === 'string' && /^[0-9a-f]{40}$/.test(checkout.harnessOf))) {
    refuse('the archive run names a harness commit it could not prove (checkout.harnessOf is not a full sha)');
  }
}
if (isMain && !(typeof run.sha === 'string' && run.sha.startsWith(mainNamed))) {
  refuse(`column ${column} names commit ${mainNamed}, but the run was on ${run.sha ?? 'an unknown commit'}`);
}

// 3. The metrics.
const resultsPath = path.join(dir, 'results.jsonl');
if (!fs.existsSync(resultsPath)) refuse(`${resultsPath} is missing`);
const metrics = fs.readFileSync(resultsPath, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)).filter((r) => r.type === 'metric');
const ids = new Set();
const keys = new Set();
for (const m of metrics) {
  if (ids.has(m.id)) refuse(`metric id ${m.id} recorded twice`);
  if (keys.has(m.baselineKey)) refuse(`baselineKey ${m.baselineKey} recorded twice`);
  ids.add(m.id);
  keys.add(m.baselineKey);
  if (m.role === 'refusal' && m.status !== 'n/a' && m.held !== true) refuse(`refusal pin ${m.id} did not hold`);
  if (m.status === 'n/a' && m.held === true) refuse(`metric ${m.id} is n/a but claims its refusal held`);
  if (m.status === 'n/a' && !isMain) refuse(`metric ${m.id} is n/a; n/a is allowed only in a main_ column (C21)`);
}

// 4. Nothing missing relative to the previous baseline.
const prev = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : null;
if (prev && prev.format !== 'bb-backtest-baseline/1') refuse(`${out} is not a bb-backtest-baseline/1 file`);
const prevKeys = new Set(Object.values(prev?.columns ?? {}).flatMap((c) => Object.keys(c.metrics ?? {})));
const missing = [...prevKeys].filter((k) => !keys.has(k)).sort();
if (missing.length) refuse(`metrics missing relative to the previous baseline: ${missing.join(', ')}`);

const col = {
  sha: run.sha,
  recorded: date,
  baselineMode: !!run.baselineMode,
  runDirtyPaths: runDirty,
  ...(checkout ? { checkout } : {}),
  metrics: Object.fromEntries(metrics.map((m) => [m.baselineKey, {
    id: m.id, value: m.value ?? null, ci: m.ci ?? null, n: m.n, unit: m.unit, status: m.status, label: m.label,
    ...(m.reason ? { reason: m.reason } : {}),
    ...(m.value == null && m.note ? { note: m.note } : {}),
  }])),
};
const next = {
  format: 'bb-backtest-baseline/1',
  note: 'Written by scripts/backtest/record-baseline.mjs by hand (plan B1.2/B2.5); never by jest or CI. A main_ column may carry n/a for entry points absent at that commit (amendment C21).',
  columns: { ...(prev?.columns ?? {}), [column]: col },
};
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, `${JSON.stringify(stable(next), null, 1)}\n`);
// Three disjoint lists (C21 asks which metrics have a main value): a withheld cell (status insufficient,
// value null, e.g. soc.etaFitTripTotals) is neither a value nor n/a, so it is listed on its own.
const withValue = metrics.filter((m) => m.status !== 'n/a' && m.value != null).map((m) => m.baselineKey).sort();
const withheld = metrics.filter((m) => m.status !== 'n/a' && m.value == null).map((m) => m.baselineKey).sort();
const na = metrics.filter((m) => m.status === 'n/a').map((m) => m.baselineKey).sort();
console.log(`recorded column ${column} (${run.sha ?? 'no sha'}): ${withValue.length} with a value, ${withheld.length} withheld (no value), ${na.length} n/a -> ${out}`);
console.log(`with a value: ${withValue.join(', ') || 'none'}`);
if (withheld.length) console.log(`withheld (no value): ${withheld.join(', ')}`);
if (na.length) console.log(`n/a: ${na.join(', ')}`);
