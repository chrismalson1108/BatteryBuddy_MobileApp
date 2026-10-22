/**
 * The report renderer and the baseline recorder (plan B1.2): the rendered report is snapshot-pinned and
 * order-independent, duplicate metric ids are refused, record-baseline refuses every case the plan lists
 * (and C21's n/a rule), and nothing jest runs ever writes __tests__/backtest/baseline.json.
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { REPO_ROOT, baselineMode } from '../../test-support/backtest/adapters';
import { recordExclusionsTable } from '../../test-support/backtest/exclusions';
import { metric, resetRegistry } from '../../test-support/backtest/registry';
import { appendRecord, recordNeedsNewData, recordNote, recordQualifier, recordSynthetic } from '../../test-support/backtest/report';

/**
 * Every fs write made inside this test file's module registry (the harness modules included), recorded
 * and passed through. "Never writes baseline.json" is asserted on this list (plan B1.2: fs mock).
 */
const mockFsWrites: string[] = [];
jest.mock('fs', () => {
  const real = jest.requireActual('fs');
  const wrap = (k: string, at: number) => (...a: unknown[]) => { mockFsWrites.push(String(a[at])); return real[k](...a); };
  return {
    ...real,
    writeFileSync: wrap('writeFileSync', 0), appendFileSync: wrap('appendFileSync', 0), copyFileSync: wrap('copyFileSync', 1),
    renameSync: wrap('renameSync', 1), createWriteStream: wrap('createWriteStream', 0),
  };
});

const RENDER = path.join(REPO_ROOT, 'scripts', 'backtest', 'render-report.mjs');
const RECORD = path.join(REPO_ROOT, 'scripts', 'backtest', 'record-baseline.mjs');
const node = (args: string[], cwd = REPO_ROOT) => spawnSync(process.execPath, args, { cwd, encoding: 'utf8' });
/**
 * B5.3 (B2.5's note): every temp directory this suite makes is removed after it, so repeated runs do not leave
 * them in the OS temp directory. fs.rmSync is not one of the wrapped writers above, so removing them records
 * nothing in mockFsWrites.
 */
const TMP_DIRS: string[] = [];
const tmp = (p: string) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); TMP_DIRS.push(d); return d; };
afterAll(() => {
  for (const d of TMP_DIRS.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const M = (o: Record<string, unknown>) => JSON.stringify({
  type: 'metric', algorithm: 'ocv', unit: 'mV', direction: 'lower-is-better', baselineKey: o.id, n: 13, ci: null,
  status: 'ok', pass: null, ...o,
});

/** A fixed set of records covering every section and label. */
const LINES = [
  M({ id: 'ocv.emaRms65m', value: 174.2, ci: { lo: 154, hi: 193 }, inSample: true, label: 'regression pin (in-sample)' }),
  M({ id: 'ocv.offsetLoo65m', value: 38.1, inSample: false, evidence: 'loo', label: 'evidence (loo)', threshold: { op: '<=', value: 39 }, pass: true }),
  M({ id: 'ocv.cdrAnswers', value: 1, n: 2, status: 'insufficient', inSample: true, label: 'regression pin (in-sample)', unit: 'rests' }),
  M({ id: 'soc.counterSkill', value: null, n: 0, status: 'n/a', reason: 'n/a (absent at this checkout)', algorithm: 'soc', inSample: true, label: 'regression pin (in-sample)', unit: 'points' }),
  M({ id: 'soc.frozenWithheld', value: 1, algorithm: 'soc', role: 'refusal', held: true, inSample: true, label: 'regression pin (in-sample)', unit: 'fraction' }),
  M({ id: 'soh.synthCoverage', value: 0.93, algorithm: 'soh', inSample: false, evidence: 'synthetic', label: 'synthetic, model-conditional', unit: 'fraction', threshold: { op: '>=', value: 0.95 }, pass: false }),
  JSON.stringify({ type: 'qualifier', id: 'ocv.tiers733a', algorithm: 'ocv', figure: 'resting voltage %', fixture: 'f.gz', counts: { rough: 7, withheld: 4, estimated: 2 } }),
  JSON.stringify({ type: 'exclusions', id: 'harness.exclusions', rule: 'the rule <b>', algorithms: ['ocv', 'soh'], rows: [
    { kind: 'TEMP_FROZEN', bit: 1, purposes: ['temperature'], treatment: { ocv: 'withheld-expected', soh: 'withheld-expected' }, source: 'Detector' },
    { kind: 'CAPTURE_STEP_029', bit: null, purposes: ['trend_boundary'], treatment: { ocv: 'irrelevant', soh: 'flagged' }, source: 'Plan 4.3' }] }),
  JSON.stringify({ type: 'synthetic', id: 'soh.twinCv', algorithm: 'soh', scenario: '733a twin', value: 2.61, unit: '%', label: 'synthetic, model-conditional' }),
  JSON.stringify({ type: 'needs-new-data', id: 'ocv.winter', algorithm: 'ocv', text: 'Rests below 15 °C.' }),
  JSON.stringify({ type: 'note', id: 'soc.note', algorithm: 'soc', text: 'The rail fault flatters the count.' }),
];

const MANIFEST = {
  format: 'bbfx-manifest/1',
  files: [{
    file: 'dev_20260929_20261020.bbfx.json.gz', device: 'dev', period: { from_s: 1790642189, to_s: 1792520631 }, source: 'bb-read',
    pulled_at: '2026-10-20T19:04:29Z', sha256: 'a'.repeat(64), sha256_rows: 'b'.repeat(64), json_bytes: 1, gz_bytes: 2,
    waveforms_gz_bytes: 0, row_counts: { samples: 87433 }, dq_counts: {}, clock_unreliable: false,
  }],
};

function renderIn(lines: string[]): { dir: string; status: number | null; stderr: string } {
  const dir = tmp('bb-render-');
  fs.writeFileSync(path.join(dir, 'results.jsonl'), `${lines.join('\n')}\n`);
  fs.writeFileSync(path.join(dir, 'MANIFEST.json'), JSON.stringify(MANIFEST));
  const r = node([RENDER, '--dir', dir, '--manifest', path.join(dir, 'MANIFEST.json')]);
  return { dir, status: r.status, stderr: r.stderr };
}

describe('render-report.mjs', () => {
  it('renders every section, labelled (snapshot)', () => {
    const { dir, status, stderr } = renderIn(LINES);
    expect([status, stderr]).toEqual([0, '']);
    const json = fs.readFileSync(path.join(dir, 'report.json'), 'utf8');
    const html = fs.readFileSync(path.join(dir, 'report.html'), 'utf8');
    const rep = JSON.parse(json);
    expect(rep.summary.map((s: { algorithm: string }) => s.algorithm)).toEqual(['ocv', 'soc', 'soh']);
    expect(rep.summary.find((s: { algorithm: string }) => s.algorithm === 'soh').thresholdsFailed).toEqual(['soh.synthCoverage']);
    for (const t of ['regression pin (in-sample)', 'evidence (loo)', 'synthetic, model-conditional', 'Summary per algorithm',
      'Qualifier outcomes on the real data', 'Exclusions', 'Synthetic results', 'What only new data can confirm', 'Fixture manifest',
      'n/a: n/a (absent at this checkout)', 'refusal held', 'The cold', 'Rests below 15 °C.', 'the rule &lt;b&gt;']) {
      expect([t, html.includes(t)]).toEqual([t, true]);
    }
    expect(json).toMatchSnapshot('report.json');
    expect(html).toMatchSnapshot('report.html');
  });

  it('never counts a qualitative cross-board check as evidence (B5.3)', () => {
    const { dir, status, stderr } = renderIn([...LINES,
      M({ id: 'ocv.falconSettlingCoverage', value: 1, inSample: false, evidence: 'qualitative', label: 'qualitative check (cross-board, not evidence)', unit: 'fraction' })]);
    expect([status, stderr]).toEqual([0, '']);
    const rep = JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8'));
    const ocv = rep.summary.find((s: { algorithm: string }) => s.algorithm === 'ocv');
    // ocv carries two in-sample pins, one loo row (evidence) and the qualitative row.
    expect({ metrics: ocv.metrics, pins: ocv.regressionPins, evidence: ocv.evidence, qualitative: ocv.qualitative, synthetic: ocv.synthetic })
      .toEqual({ metrics: 4, pins: 2, evidence: 1, qualitative: 1, synthetic: 0 });
    const html = fs.readFileSync(path.join(dir, 'report.html'), 'utf8');
    expect(html).toContain('<th>Qualitative (not evidence)</th>');
    // The row itself is styled as a pin, never as evidence.
    expect(html).toContain('<td class="pin">qualitative check (cross-board, not evidence)</td>');
    expect(html).not.toContain('<td class="ev">qualitative check');
  });

  it('is independent of the order jest appended the lines in, and rewrites results.jsonl canonically', () => {
    const a = renderIn(LINES);
    const b = renderIn([...LINES].reverse());
    for (const f of ['results.jsonl', 'report.json', 'report.html']) {
      expect([f, fs.readFileSync(path.join(a.dir, f), 'utf8') === fs.readFileSync(path.join(b.dir, f), 'utf8')]).toEqual([f, true]);
    }
  });

  it('refuses a metric id registered twice across the suite', () => {
    const r = renderIn([...LINES, M({ id: 'ocv.emaRms65m', value: 1, inSample: true, label: 'regression pin (in-sample)' })]);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/ocv\.emaRms65m/);
  });

  it('refuses a line that is not JSON', () => {
    expect(renderIn([...LINES, '{not json']).status).toBe(2);
  });
});

/* ------------------------------------------------------------- record-baseline */

const git = (cwd: string, args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf8' });

function cleanRepo(): string {
  const repo = tmp('bb-baseline-repo-');
  git(repo, ['init', '-q']);
  fs.writeFileSync(path.join(repo, 'README'), 'x\n');
  git(repo, ['add', 'README']);
  git(repo, ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '-m', 'init']);
  return repo;
}

function reportDirWith(lines: string[], run: Record<string, unknown>): string {
  const dir = tmp('bb-baseline-run-');
  fs.writeFileSync(path.join(dir, 'results.jsonl'), `${lines.join('\n')}\n`);
  fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ format: 'bb-backtest-run/1', sha: 'abc123', dirtyPaths: [], jestExit: 0, baselineMode: false, extraJestArgs: [], ...run }));
  return dir;
}

const OK_LINES = [LINES[0], LINES[1], LINES[2], LINES[4]];
/** A main_<hex> column must be run on the commit it names (B2.5 review: record-baseline checks run.sha). */
const MAIN_SHA = '5fb267f7939e633f1e8a5930a1f812be067ce983';

/** A refusal pin whose entry point is absent at the main commit (C21): n/a, held not claimed. */
const NA_REFUSAL = M({ id: 'soc.voltageWithheld', value: null, n: 0, status: 'n/a', reason: 'n/a (absent at this checkout)', algorithm: 'soc', role: 'refusal', held: false, inSample: true, label: 'regression pin (in-sample)', unit: 'fraction' });

describe('record-baseline.mjs', () => {
  const record = (column: string, dir: string, out: string, repo: string) =>
    node([RECORD, '--column', column, '--dir', dir, '--out', out, '--repo', repo, '--date', '2026-10-20']);

  it('records a column and keeps the others', () => {
    const repo = cleanRepo();
    const out = path.join(tmp('bb-baseline-out-'), 'baseline.json');
    const r1 = record('batch1', reportDirWith(OK_LINES, {}), out, repo);
    expect([r1.status, r1.stderr]).toEqual([0, '']);
    const r2 = record('main_5fb267f', reportDirWith([...OK_LINES, LINES[3]], {
      sha: MAIN_SHA, baselineMode: true, dirtyPaths: ['test-support/backtest/metrics.ts', '__tests__/backtest/harnessCore.test.ts'],
    }), out, repo);
    expect([r2.status, r2.stderr]).toEqual([0, '']);
    expect(r2.stdout).toMatch(/n\/a: soc\.counterSkill/);
    const b = JSON.parse(fs.readFileSync(out, 'utf8'));
    expect(b.format).toBe('bb-backtest-baseline/1');
    expect(Object.keys(b.columns).sort()).toEqual(['batch1', 'main_5fb267f']);
    expect(b.columns.batch1.metrics['ocv.emaRms65m']).toEqual({
      ci: { hi: 193, lo: 154 }, id: 'ocv.emaRms65m', label: 'regression pin (in-sample)', n: 13, status: 'ok', unit: 'mV', value: 174.2,
    });
    expect(b.columns.main_5fb267f.metrics['soc.counterSkill'].status).toBe('n/a');
    expect(b.columns.batch1.recorded).toBe('2026-10-20');
  });

  it('records an n/a refusal pin into a main_ column (C21: absent is not failed)', () => {
    const repo = cleanRepo();
    const out = path.join(tmp('bb-baseline-out-'), 'baseline.json');
    const r = record('main_5fb267f', reportDirWith([...OK_LINES, NA_REFUSAL], { sha: MAIN_SHA, baselineMode: true }), out, repo);
    expect([r.status, r.stderr]).toEqual([0, '']);
    expect(r.stdout).toMatch(/n\/a: soc\.voltageWithheld/);
    expect(JSON.parse(fs.readFileSync(out, 'utf8')).columns.main_5fb267f.metrics['soc.voltageWithheld'].status).toBe('n/a');
  });

  const refusals: [string, () => { column: string; dir: string; repo: string; out?: string }, RegExp][] = [
    ['an n/a refusal pin outside a main_ column (C21)', () => ({ column: 'batch1', dir: reportDirWith([...OK_LINES, NA_REFUSAL], {}), repo: cleanRepo() }), /soc\.voltageWithheld is n\/a; n\/a is allowed only in a main_ column/],
    ['an n/a refusal pin that claims it held', () => ({
      column: 'main_5fb267f', dir: reportDirWith([...OK_LINES, NA_REFUSAL.replace('"held":false', '"held":true')], { sha: MAIN_SHA, baselineMode: true }), repo: cleanRepo(),
    }), /n\/a but claims its refusal held/],
    ['a run with extra jest arguments (a filtered run)', () => ({ column: 'batch1', dir: reportDirWith(OK_LINES, { extraJestArgs: ['-t', 'truth'] }), repo: cleanRepo() }), /extra jest arguments \(-t truth\)/],
    ['a run.json that does not record the jest arguments', () => ({ column: 'batch1', dir: reportDirWith(OK_LINES, { extraJestArgs: undefined }), repo: cleanRepo() }), /does not say whether jest ran with extra arguments/],
    ['a failing jest run', () => ({ column: 'batch1', dir: reportDirWith(OK_LINES, { jestExit: 1 }), repo: cleanRepo() }), /failing pin/],
    ['a refusal pin that did not hold', () => ({
      column: 'batch1', dir: reportDirWith([...OK_LINES.slice(0, 3), LINES[4].replace('"held":true', '"held":false')], {}), repo: cleanRepo(),
    }), /did not hold/],
    ['n/a outside a main_ column (C21)', () => ({ column: 'batch1', dir: reportDirWith([...OK_LINES, LINES[3]], {}), repo: cleanRepo() }), /allowed only in a main_ column/],
    ['a baseline-mode run outside a main_ column', () => ({ column: 'batch1', dir: reportDirWith(OK_LINES, { baselineMode: true }), repo: cleanRepo() }), /baseline-mode/],
    ['uncommitted code in the run (non-main)', () => ({ column: 'batch1', dir: reportDirWith(OK_LINES, { dirtyPaths: ['test-support/backtest/x.ts'] }), repo: cleanRepo() }), /uncommitted code/],
    ['uncommitted app code in a main_ run', () => ({ column: 'main_5fb267f', dir: reportDirWith(OK_LINES, { sha: MAIN_SHA, dirtyPaths: ['src/domain/ocvFit.ts'] }), repo: cleanRepo() }), /uncommitted code: src\/domain\/ocvFit\.ts/],
    ['a dirty recording checkout', () => {
      const repo = cleanRepo();
      fs.writeFileSync(path.join(repo, 'stray.txt'), 'x');
      return { column: 'batch1', dir: reportDirWith(OK_LINES, {}), repo };
    }, /uncommitted changes: stray\.txt/],
    ['a metric recorded twice', () => ({ column: 'batch1', dir: reportDirWith([...OK_LINES, LINES[0]], {}), repo: cleanRepo() }), /recorded twice/],
    ['a metric missing relative to the previous baseline', () => {
      const out = path.join(tmp('bb-baseline-out-'), 'baseline.json');
      fs.writeFileSync(out, JSON.stringify({ format: 'bb-backtest-baseline/1', columns: { batch1: { metrics: { 'ocv.gone': {}, 'ocv.emaRms65m': {} } } } }));
      return { column: 'batch1', dir: reportDirWith(OK_LINES, {}), repo: cleanRepo(), out };
    }, /missing relative to the previous baseline: ocv\.gone/],
  ];

  it.each(refusals)('refuses %s and writes nothing', (_name, setup, msg) => {
    const s = setup();
    const out = s.out ?? path.join(tmp('bb-baseline-out-'), 'baseline.json');
    const before = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : null;
    const r = record(s.column, s.dir, out, s.repo);
    expect(r.status).toBe(3);
    expect(r.stderr).toMatch(msg);
    expect(fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : null).toBe(before);
  });
});

/* ------------------------------------------------------------- baseline.json is never written by jest */

describe('jest never writes __tests__/backtest/baseline.json', () => {
  it('no fs write from the harness targets it (fs mock)', () => {
    const saved = process.env.BACKTEST_REPORT_DIR;
    process.env.BACKTEST_REPORT_DIR = tmp('bb-spy-');
    mockFsWrites.length = 0;
    try {
      resetRegistry();
      metric('harness.spyCheck', { algorithm: 'harness', unit: 'x', value: 1, n: 3, direction: 'none', inSample: true, baselineKey: 'harness.spyCheck' });
      recordExclusionsTable();
      recordQualifier({ id: 'harness.q', algorithm: 'harness', figure: 'f', fixture: 'x', counts: { rough: 1 } });
      recordSynthetic({ id: 'harness.s', algorithm: 'harness', scenario: 's', value: 1, unit: 'x' });
      recordNeedsNewData({ id: 'harness.n', algorithm: 'harness', text: 't' });
      recordNote({ id: 'harness.o', algorithm: 'harness', text: 't' });
      appendRecord('note', { id: 'harness.p', algorithm: 'harness', text: 't' });
    } finally {
      resetRegistry();
      if (saved == null) delete process.env.BACKTEST_REPORT_DIR; else process.env.BACKTEST_REPORT_DIR = saved;
    }
    const targets = [...mockFsWrites];
    expect(targets.length).toBe(7);
    expect(targets.every((t) => t.endsWith('results.jsonl'))).toBe(true);
    expect(targets.filter((t) => /baseline\.json$/.test(t))).toEqual([]);
  });

  it('only record-baseline.mjs names baseline.json in code (comments aside)', () => {
    const files = [
      ...fs.readdirSync(path.join(REPO_ROOT, 'test-support', 'backtest')).map((f) => path.join(REPO_ROOT, 'test-support', 'backtest', f)),
      ...fs.readdirSync(path.join(REPO_ROOT, 'scripts', 'backtest')).map((f) => path.join(REPO_ROOT, 'scripts', 'backtest', f)),
    ].filter((f) => /\.(ts|js|mjs)$/.test(f) && !f.endsWith('record-baseline.mjs'));
    const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
    const hits = files.filter((f) => /baseline\.json/.test(code(fs.readFileSync(f, 'utf8'))));
    expect(hits).toEqual([]);
  });

  // run.mjs defaults its report directory to backtest-report/ inside the repo, which .gitignore cannot
  // ignore (it is an EAS fingerprint input). A `git add -A` would sweep it in, as it once swept firmware/.
  // Baseline mode may run on an exported tree with no git index; the branch checkout always asserts it.
  (baselineMode() ? it.skip : it)('no report output is tracked in git', () => {
    const r = spawnSync('git', ['ls-files', 'backtest-report', '--', ':(glob)**/results.jsonl', ':(glob)**/report.html', ':(glob)**/run.json'], { cwd: REPO_ROOT, encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
  });

  // A baseline-mode run happens on a foreign checkout (main 5fb267f, C21), whose CI file predates this step.
  //
  // The CI step itself is held back: the session's push credential has no `workflow` scope, so a
  // commit touching .github/workflows makes the branch unpushable. The exact change is tracked as
  // docs/ci/app-test-backtest-report.patch for Chris to apply (`git apply` it, then commit and push
  // with his own credential). Until then this test pins that patch: it must add the report step
  // straight after jest, followed by the upload, and never a baseline. Once applied, the same order
  // is asserted on the live CI file. Either way CI never records a baseline.
  (baselineMode() ? it.skip : it)('CI runs the report after the suite (live or in the held patch), and never records a baseline', () => {
    const REPORT = 'run: BACKTEST_REPORT_DIR=backtest-report node scripts/backtest/run.mjs';
    const stepsOf = (lines: string[]) => lines.filter((l) => /^\s*(run|uses):/.test(l)).map((l) => l.trim());
    const wf = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'app-test.yml'), 'utf8');
    const live = stepsOf(wf.split('\n'));
    expect(live.filter((l) => /record-baseline|baseline\.json/.test(l))).toEqual([]);
    const jestAt = live.indexOf('run: npx jest --ci');
    expect(jestAt).toBeGreaterThan(-1);
    const liveReportAt = live.indexOf(REPORT);
    if (liveReportAt > -1) {
      expect(liveReportAt).toBe(jestAt + 1);
      expect(live[liveReportAt + 1]).toBe('uses: actions/upload-artifact@v4');
      return;
    }
    const patch = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'ci', 'app-test-backtest-report.patch'), 'utf8');
    expect(patch).toMatch(/^diff --git a\/\.github\/workflows\/app-test\.yml b\/\.github\/workflows\/app-test\.yml$/m);
    // The patched file's steps: context and added lines, removed lines dropped.
    const patched = stepsOf(patch.split('\n').filter((l) => /^[ +]/.test(l) && !l.startsWith('+++')).map((l) => l.slice(1)));
    const added = stepsOf(patch.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).map((l) => l.slice(1)));
    expect(added).toEqual([REPORT, 'uses: actions/upload-artifact@v4']);
    expect(patched.indexOf(REPORT)).toBe(patched.indexOf('run: npx jest --ci') + 1);
  });
});
