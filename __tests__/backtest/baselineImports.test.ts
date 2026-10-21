/**
 * The harness loads on main 5fb267f (amendment C21): no harness file statically imports an app module or
 * export that main does not have.
 *
 * Why: the "before" column of the baseline (B2.5) is recorded by copying test-support/, scripts/backtest/,
 * __tests__/backtest/ and __tests__/fixtures/backtest/ into a checkout of main and running
 * `run.mjs --baseline` there. A static import of a module main lacks fails the whole file there ("Cannot
 * find module"), jest exits 1, and record-baseline.mjs refuses the run. That happened once: the B1.6
 * integration imported src/domain/dataQuality into replay.ts. Entry points that only the branch has go
 * through test-support/backtest/adapters.ts (need/needValue/entry/exported) instead.
 *
 * MAIN_5FB267F below is the list of what main exports, for the modules the harness imports statically. It
 * was read from `git show 5fb267f:<file>` on 2026-10-20, and the second test re-reads it from git
 * whenever the object is present (skipped on a shallow clone and in baseline mode, which runs on a foreign
 * checkout). Adding a static import of something not on the list fails the first test: route it through
 * adapters.ts, or, if main really has it, add it to the list (the git test then checks you).
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { REPO_ROOT, baselineMode } from '../../test-support/backtest/adapters';

const MAIN_SHA = '5fb267f';

/** Repo-relative module (no extension) -> the value exports main 5fb267f has that the harness may import. */
const MAIN_5FB267F: Record<string, readonly string[]> = {
  'src/db': ['rowToCrank'],
  'src/device/contract': ['CFlag', 'CHARGING_VOLTS', 'Chemistry', 'measuredRInt'],
  'src/domain/chemistry': ['OCV_TABLE', 'REST', 'isChemistry', 'ocvAt25C', 'socFromOcv'],
  'src/domain/estimation': [
    'HEADLINE_CRANK_WINDOW', 'MAX_OCV_SEED_AGE_S', 'chargeFigure', 'computeSoh', 'displaySoh', 'initialSocState',
    'measurementRefusal', 'provisionalSoh', 'qualifiedRestedAnchors', 'restedOcvForDisplay', 'restedVoltsBefore',
    'seedSocFromOcv', 'stepSoc',
    // B2.2 (SoH, crank and EOL backtests):
    'MONTHS_REMAINING_MIN_CRANKS', 'MONTHS_REMAINING_MIN_SPAN_DAYS', 'internalResistance', 'notAStart',
    'resistanceAt25C', 'resistanceAt25C_Cdr', 'resistanceTrendPoints',
  ],
  'src/domain/exportBuilder': ['buildExport'],
  'src/domain/exportSelection': ['DEFAULT_SELECTION'],
  'src/domain/frozenTemp': ['FROZEN_LOOK_S', 'frozenHoursAround', 'frozenRunAround'],
  'src/domain/methods': ['eolMethods'],
  'src/domain/ocvEma': ['emaAt', 'ocvEma'],
  'src/domain/ocvFit': ['OCV_TARGET_MINUTES', 'cdrWorkings', 'ocvEstimates'],
  'src/domain/plausibility': ['MIN_PLAUSIBLE_VOLTS'],
  'src/domain/restReadings': [
    'LOG_GAP_S', 'boardVerdict', 'buildRests', 'latestBest', 'latestSettledBest', 'logWindows', 'parkedPeriods', 'preCrankRestReading',
  ],
  // B2.2 fix: the per-crank CSV, the second export path that prints #79-84's board r_int.
  'src/lib/export': ['buildCrankCsv'],
};

interface StaticImport { file: string; module: string; names: string[] }

/**
 * Every value (not type-only) import of an app module in one harness file's text: `import ... from`, the
 * re-export forms `export ... from` (a re-export loads the module just as an import does), and a bare
 * side-effect `import '...'` (it loads the module too; it names nothing, so only the module is checked).
 * Added by B3.2 (from the B2.5 review): the scan used to see only `import ... from`. The specifier part may
 * not contain a quote or a semicolon, so a bare import can never be read as the start of the next
 * statement's `from` clause.
 */
function importsIn(text: string, abs: string, file: string): StaticImport[] {
  const out: StaticImport[] = [];
  const re = /^(import|export)\s+(type\s+)?([^;'"]*?)\s+from\s+'([^']+)';/gm;
  const bare = /^import\s+'([^']+)';/gm;
  const targetOf = (spec: string) => path.relative(REPO_ROOT, path.resolve(path.dirname(abs), spec)).split(path.sep).join('/');
  for (const m of text.matchAll(re)) {
    if (m[2]) continue; // `import type` / `export type` is erased
    const target = targetOf(m[4]);
    if (!target.startsWith('src/')) continue;
    const spec = m[3];
    const names = spec.includes('{')
      ? spec.slice(spec.indexOf('{') + 1, spec.lastIndexOf('}')).split(',').map((n) => n.trim())
        .filter((n) => n && !n.startsWith('type ')).map((n) => n.split(/\s+as\s+/)[0].trim())
      : [`<${spec.trim()}>`]; // a default, namespace or `export *`: never allowed (the list holds names only)
    out.push({ file, module: target, names });
  }
  for (const m of text.matchAll(bare)) {
    const target = targetOf(m[1]);
    if (target.startsWith('src/')) out.push({ file, module: target, names: [] });
  }
  return out;
}

/** importsIn over every .ts file of the harness. */
function harnessValueImports(): StaticImport[] {
  const dirs = ['test-support/backtest', '__tests__/backtest'];
  const out: StaticImport[] = [];
  for (const d of dirs) {
    for (const f of fs.readdirSync(path.join(REPO_ROOT, d)).filter((x) => /\.tsx?$/.test(x) && !x.endsWith('.d.ts'))) {
      const abs = path.join(REPO_ROOT, d, f);
      out.push(...importsIn(fs.readFileSync(abs, 'utf8'), abs, `${d}/${f}`));
    }
  }
  return out;
}

describe('the harness loads on main 5fb267f (C21)', () => {
  it('the scan sees re-exports and bare imports too, and a bare import never swallows the next line (B3.2; synthetic)', () => {
    const abs = path.join(REPO_ROOT, 'test-support/backtest/x.ts');
    const text = [
      "export { stepSoc } from '../../src/domain/estimation';",
      "export * from '../../src/domain/socCharge';",
      "import '../../src/domain/dataQuality';",
      "export type { SocState } from '../../src/domain/estimation';",
      "import { need } from './adapters';",
    ].join('\n');
    expect(importsIn(text, abs, 'x.ts')).toEqual([
      { file: 'x.ts', module: 'src/domain/estimation', names: ['stepSoc'] },
      { file: 'x.ts', module: 'src/domain/socCharge', names: ['<*>'] },
      { file: 'x.ts', module: 'src/domain/dataQuality', names: [] },
    ]);
    // Each of these would fail the main-5fb267f check: socCharge and dataQuality are not on the list.
    expect(MAIN_5FB267F['src/domain/socCharge']).toBeUndefined();
    expect(MAIN_5FB267F['src/domain/dataQuality']).toBeUndefined();
  });

  it('finds the static imports it is meant to check (the scan is not vacuous)', () => {
    const imps = harnessValueImports();
    expect(imps.some((i) => i.file === 'test-support/backtest/replay.ts' && i.module === 'src/domain/estimation')).toBe(true);
    // replay.ts reaches dataQuality only as types; the values come through adapters.
    expect(imps.some((i) => i.module === 'src/domain/dataQuality')).toBe(false);
  });

  it('every app module and export the harness imports statically is one main 5fb267f has', () => {
    const missing: string[] = [];
    for (const i of harnessValueImports()) {
      const have = MAIN_5FB267F[i.module];
      if (!have) { missing.push(`${i.file}: module ${i.module}`); continue; }
      for (const n of i.names) if (!have.includes(n)) missing.push(`${i.file}: ${i.module}.${n}`);
    }
    expect(missing).toEqual([]);
  });

  const gitHas = !baselineMode()
    && spawnSync('git', ['cat-file', '-e', `${MAIN_SHA}^{commit}`], { cwd: REPO_ROOT }).status === 0;
  (gitHas ? it : it.skip)('MAIN_5FB267F is what main exports (read back from git)', () => {
    const show = (file: string): string | null => {
      const r = spawnSync('git', ['show', `${MAIN_SHA}:${file}`], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 << 20 });
      return r.status === 0 ? r.stdout : null;
    };
    const sourceOf = (mod: string): { file: string; text: string } | null => {
      for (const file of [`${mod}.ts`, `${mod}.tsx`, `${mod}/index.ts`]) {
        const text = show(file);
        if (text != null) return { file, text };
      }
      return null;
    };
    const exportsOf = (mod: string, seen = new Set<string>()): Set<string> => {
      const names = new Set<string>();
      if (seen.has(mod)) return names;
      seen.add(mod);
      const src = sourceOf(mod);
      if (!src) return names;
      for (const m of src.text.matchAll(/^export\s+(?:declare\s+)?(?:async\s+)?(?:function\*?|const|let|var|class|enum)\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1]);
      for (const m of src.text.matchAll(/^export\s*\{([^}]*)\}/gm)) {
        for (const part of m[1].split(',')) {
          const p = part.trim();
          if (!p || p.startsWith('type ')) continue;
          names.add(p.split(/\s+as\s+/).pop()!.trim());
        }
      }
      for (const m of src.text.matchAll(/^export\s+\*\s+from\s+'([^']+)'/gm)) {
        const next = path.posix.normalize(path.posix.join(path.posix.dirname(src.file), m[1]));
        for (const n of exportsOf(next, seen)) names.add(n);
      }
      return names;
    };
    const wrong: string[] = [];
    for (const [mod, want] of Object.entries(MAIN_5FB267F)) {
      const have = exportsOf(mod);
      if (!have.size) { wrong.push(`${mod}: no such module at ${MAIN_SHA}`); continue; }
      for (const n of want) if (!have.has(n)) wrong.push(`${mod}.${n}: not exported at ${MAIN_SHA}`);
    }
    expect(wrong).toEqual([]);
    // And the module this pin exists for is indeed absent there.
    expect(sourceOf('src/domain/dataQuality')).toBeNull();
  });
});
