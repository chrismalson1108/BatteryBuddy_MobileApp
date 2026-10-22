/**
 * The recorded baseline (plan B2.5, amendment C21): what each column is, where it was run, and every
 * difference between the "before" column (main 5fb267f) and the batch1 column, each attributed to the
 * package that caused it.
 *
 * This file only READS __tests__/backtest/baseline.json; record-baseline.mjs is the only writer, by hand.
 * The values in the file are in-sample regression pins and evidence rows exactly as the suites labelled
 * them; this test claims nothing about accuracy. It pins the RECORD: if a column is re-recorded and a
 * difference appears, disappears or changes direction, the attribution table below must be updated in
 * the same commit, with the package that caused it.
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { REPO_ROOT, baselineMode } from '../../test-support/backtest/adapters';

const FILE = path.join(REPO_ROOT, '__tests__', 'backtest', 'baseline.json');
const MAIN_SHA = '5fb267f7939e633f1e8a5930a1f812be067ce983';
/**
 * The integration head B2.5 was built on: cc/20261020-accuracy-plan after B2.1 and B2.2. The "batch1"
 * column is this head's src/, so besides batch 1 it carries B2.3, B2.4 and B2.6, the batch-3 packages
 * B3.4, B3.5 and B3.6 (B3.6 tightened restReadings.boardVerdict; B3.4 touched parasitic.ts and
 * chemistry.ts), and B2.1's own src change: provenance.SETTLING_KNOTS at 11 h raised 25 -> 27 mV (stricter,
 * re-derived on the EMA; B5.3 added this to the list). None of them moved a recorded metric: the columns
 * differ only in the attributed rows below, and a bisect at fc70470 (before B1.6) and b576b79 (the B1.6
 * merge) reproduces the freeze rows.
 */
const INTEGRATION_HEAD = '24b7b351e10cc2d218c192f0e55c8dce1cd52f58';
const HARNESS_PREFIXES = ['test-support/', 'scripts/backtest/', '__tests__/backtest/', '__tests__/fixtures/backtest/'];

interface Cell { id: string; value: number | null; ci: unknown; n: number; unit: string; status: string; label: string; reason?: string }
interface Column { sha: string; recorded: string; baselineMode: boolean; runDirtyPaths: string[]; checkout?: { kind: string; of?: string; harnessOf?: string }; metrics: Record<string, Cell> }

/**
 * Every metric whose cell differs between main_5fb267f and batch1, and why.
 * - 'absent': the entry point does not exist at 5fb267f, so main records n/a (C21).
 * - 'behaviour': the app's behaviour changed; both columns have a value.
 */
const ATTRIBUTION: Record<string, { pkg: string; kind: 'absent' | 'behaviour'; why: string }> = {
  'ocv.settlingKnotCoverage': { pkg: 'B1.5', kind: 'absent', why: 'bands.settlingBoundV (plan 4.5 settling knots)' },
  'ocv.settlingKnotCoverageTimeOrdered': { pkg: 'B1.5', kind: 'absent', why: 'bands.settlingBoundV' },
  'ocv.settlingKnotHeadroomMin': { pkg: 'B1.5', kind: 'absent', why: 'bands.settlingBoundV' },
  'ocv.falconSettlingCoverage': { pkg: 'B1.5', kind: 'absent', why: 'bands.settlingBoundV, checked on the Falcon' },
  'ocv.emaLagV': { pkg: 'B1.5', kind: 'absent', why: 'bands.EMA_LAG_V' },
  'counter.offsetBandCoversDrift': { pkg: 'B1.5', kind: 'absent', why: 'bands.counterTerms (unzeroed offset band)' },
  'soc.fusionRms': { pkg: 'B1.5', kind: 'absent', why: 'the SOC-9 fusion evaluation needs the B1.5 bands' },
  'soc.fusionAdoptionMet': { pkg: 'B1.5', kind: 'absent', why: 'the SOC-9 fusion evaluation needs the B1.5 bands' },
  'soc.freezeConvertedHoursConnected': { pkg: 'B1.6', kind: 'behaviour', why: 'frozen-temperature refusal: no voltage/last-rest conversion at the stuck temperature' },
  'soc.freezeConvertedHoursDisconnected': { pkg: 'B1.6', kind: 'behaviour', why: 'frozen-temperature refusal (pick verdicts, seed)' },
  'soc.freezeUncappedCountHoursConnected': { pkg: 'B1.6', kind: 'behaviour', why: 'batch1 shows no charge figure in any freeze hour: the count is not re-anchored at the stuck temperature, a newer last rest it cannot convert outranks it, and the card reads "not computed (temperature not measured)". The batch1 zero is vacuous (no count to cap).' },
  'soc.freezeNoFigureHoursConnected': { pkg: 'B1.6', kind: 'behaviour', why: 'main shows a figure in every freeze hour; batch1 in none: the anchored count is outranked by a newer last rest with no temperature, which is not converted, so the card reads "not computed (temperature not measured)"' },
  'soc.freezeNoFigureHoursDisconnected': { pkg: 'B1.6', kind: 'behaviour', why: 'main shows a figure in every freeze hour; batch1 in none: the seed refuses the stuck temperature and the card reads "not computed (temperature not measured)"' },
  'soc.freezeUncappedCountHoursDisconnected': { pkg: 'B1.6', kind: 'behaviour', why: 'batch1 shows no charge figure in any freeze hour: the seed is refused, there is no count, and the card reads "not computed (temperature not measured)". The batch1 zero is vacuous (no count to cap).' },
};

const read = (): { format: string; columns: Record<string, Column> } => JSON.parse(fs.readFileSync(FILE, 'utf8'));
const same = (a: Cell, b: Cell) => JSON.stringify([a.value, a.ci, a.n, a.status, a.unit, a.label]) === JSON.stringify([b.value, b.ci, b.n, b.status, b.unit, b.label]);
const git = (args: string[]) => spawnSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' });
const hasObject = (sha: string) => git(['cat-file', '-e', `${sha}^{commit}`]).status === 0;

describe('the recorded baseline (B2.5, C21)', () => {
  const b = read();
  const main = b.columns.main_5fb267f;
  const batch1 = b.columns.batch1;

  it('has both columns in the bb-backtest-baseline/1 format', () => {
    expect(b.format).toBe('bb-backtest-baseline/1');
    expect(main).toBeDefined();
    expect(batch1).toBeDefined();
  });

  it('main_5fb267f was run in baseline mode on a git archive of 5fb267f, with only harness paths changed', () => {
    expect(main.sha).toBe(MAIN_SHA);
    // harnessOf is proved by archive-provenance (the archive's harness paths are exactly that commit's),
    // and it is the batch1 commit: both columns were measured by the same harness.
    expect(main.checkout).toEqual({ kind: 'git-archive', of: MAIN_SHA, harnessOf: batch1.sha });
    expect(main.baselineMode).toBe(true);
    expect(main.runDirtyPaths.length).toBeGreaterThan(0);
    expect(main.runDirtyPaths.filter((p) => !HARNESS_PREFIXES.some((h) => p.startsWith(h)))).toEqual([]);
  });

  it('batch1 was run on a clean git checkout, outside baseline mode, with no n/a', () => {
    expect(batch1.checkout).toEqual({ kind: 'git' });
    expect(batch1.baselineMode).toBe(false);
    expect(batch1.runDirtyPaths).toEqual([]);
    expect(Object.entries(batch1.metrics).filter(([, c]) => c.status === 'n/a').map(([k]) => k)).toEqual([]);
  });

  // Needs the commits; skipped on a shallow clone and on a foreign checkout (baseline mode).
  const withHistory = !baselineMode() && hasObject(INTEGRATION_HEAD) && hasObject(batch1.sha) ? it : it.skip;
  withHistory('batch1 descends from the integration head and its src/ is that head\'s, byte for byte', () => {
    expect(git(['merge-base', '--is-ancestor', INTEGRATION_HEAD, batch1.sha]).status).toBe(0);
    expect(git(['diff', '--quiet', INTEGRATION_HEAD, batch1.sha, '--', 'src']).status).toBe(0);
  });

  it('both columns hold the same metrics', () => {
    expect(Object.keys(main.metrics).sort()).toEqual(Object.keys(batch1.metrics).sort());
    expect(Object.keys(main.metrics).length).toBeGreaterThan(100);
  });

  it('every difference between the columns is listed and attributed, and nothing else differs', () => {
    const differing = Object.keys(main.metrics).filter((k) => !same(main.metrics[k], batch1.metrics[k])).sort();
    expect(differing).toEqual(Object.keys(ATTRIBUTION).sort());
    for (const [k, a] of Object.entries(ATTRIBUTION)) {
      if (a.kind === 'absent') {
        expect([k, main.metrics[k].status, main.metrics[k].reason]).toEqual([k, 'n/a', 'n/a (absent at this checkout)']);
        expect([k, batch1.metrics[k].status]).toEqual([k, 'ok']);
      } else {
        expect([k, main.metrics[k].status, batch1.metrics[k].status]).toEqual([k, 'ok', 'ok']);
      }
    }
  });

  it('B1.6: main showed a converted or uncapped figure in every freeze hour; batch1 shows no figure in any (in-sample, 733a)', () => {
    for (const mode of ['Connected', 'Disconnected']) {
      const v = (c: Column, m: string) => c.metrics[`soc.${m}${mode}`].value;
      const n = batch1.metrics[`soc.freezeConvertedHours${mode}`].n;
      expect(main.metrics[`soc.freezeConvertedHours${mode}`].n).toBe(n);
      // main: every hour is a conversion at the stuck temperature or a count above Rough.
      expect(v(main, 'freezeConvertedHours')! + v(main, 'freezeUncappedCountHours')!).toBe(n);
      expect([v(main, 'freezeRoughCountHours'), v(main, 'freezeNoFigureHours')]).toEqual([0, 0]);
      // batch1: no figure at all in any hour, so the zero "above Rough" is vacuous, and no Rough count either.
      expect([v(batch1, 'freezeConvertedHours'), v(batch1, 'freezeUncappedCountHours'), v(batch1, 'freezeRoughCountHours'), v(batch1, 'freezeNoFigureHours')])
        .toEqual([0, 0, 0, n]);
    }
    // The health replay's frozen marking is not a difference on this fixture: 11 at #95 on both.
    expect([main.metrics['soh.frozenMarkedAt95'].value, batch1.metrics['soh.frozenMarkedAt95'].value]).toEqual([11, 11]);
  });
});
