/**
 * E46 spec B.3a: no clock read is cached by the React Compiler.
 *
 * ⚠️ THE COMPILER IS ON IN PRODUCTION AND JEST NEVER RUNS IT. app.json experiments.reactCompiler, panicThreshold NONE
 * (babel-preset-expo/build/configs/expo.js). A compiled component memoises a value derived from Date.now() on its
 * reactive inputs only, so "Last checked 5 min ago" in the compiled AlertsScreen never advances on a device, while
 * staleClockResume.screens passes in Jest. This compiles every src/**\/*.tsx the way a release build does and fails on a
 * Date.now() / new Date() that runs inside a memo-guarded block (the method of design/scratch/eng/clock-in-memo.js,
 * on the AST rather than on lines, so an event handler that reads the clock when pressed is not a finding).
 *
 * The fix is useNowS() (src/ui/clock.ts) in the screen, passed down as `nowS`: time in STATE is a reactive input.
 */
/* eslint-disable @typescript-eslint/no-require-imports */
import fs from 'fs';
import path from 'path';

const ROOT = path.join(__dirname, '..');

type CompilerEvent = { kind: string; fnName?: string | null; detail?: unknown; fnLoc?: unknown; memoSlots?: number };

function compile(file: string): { code: string; events: CompilerEvent[] } {
  const babel = require('@babel/core') as typeof import('@babel/core');
  const events: CompilerEvent[] = [];
  const res = babel.transformFileSync(file, {
    babelrc: false, configFile: false, filename: file,
    presets: [[require.resolve('@babel/preset-typescript'), { isTSX: true, allExtensions: true }]],
    plugins: [
      [require.resolve('babel-plugin-react-compiler'), {
        target: '19', panicThreshold: 'none',
        logger: { logEvent(_f: string, ev: CompilerEvent) { events.push(ev); } },
      }],
      require.resolve('@babel/plugin-syntax-jsx'),
    ],
  });
  return { code: res?.code ?? '', events };
}

/** Every .tsx under a directory, as repo-relative paths with forward slashes, sorted. */
function tsxUnder(dir: string): string[] {
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(d, e.name);
    if (e.isDirectory()) return walk(p);
    return /\.tsx$/.test(e.name) ? [p] : [];
  });
  return walk(path.join(ROOT, dir)).map((p) => path.relative(ROOT, p).split(path.sep).join('/')).sort();
}

type ClockRead = { line: number; text: string };

/**
 * Clock reads (Date.now(), or new Date() with no argument) that run INSIDE a memo-guarded block of compiled output -
 * the consequent of an `if ($[n] !== dep)` or `if ($[n] === Symbol.for("react.memo_cache_sentinel"))` - and not inside
 * a function defined there (an event handler reads the clock when it runs, which is fine). Such a read is computed
 * once per change of the block's reactive inputs, so on a device the time it captured never moves (spec B.3a).
 * Limit: a function defined in the block and CALLED while rendering is not followed.
 */
function clockReadsInMemoBlocks(compiled: string): ClockRead[] {
  const parser = require('@babel/parser') as typeof import('@babel/parser');
  const traverse = (require('@babel/traverse') as { default: typeof import('@babel/traverse').default }).default;
  const t = require('@babel/types') as typeof import('@babel/types');
  // The compiler leaves JSX in place (the JSX transform runs later in a real build).
  const ast = parser.parse(compiled, { sourceType: 'module', plugins: ['jsx'] });
  const lines = compiled.split('\n');
  const out: ClockRead[] = [];
  const isCacheRef = (n: import('@babel/types').Node | null | undefined): boolean =>
    !!n && t.isMemberExpression(n) && t.isIdentifier(n.object, { name: '$' }) && n.computed;
  const isMemoGuard = (test: import('@babel/types').Node): boolean =>
    t.isBinaryExpression(test) && (test.operator === '!==' || test.operator === '===') && (isCacheRef(test.left) || isCacheRef(test.right))
    || (t.isLogicalExpression(test) && (isMemoGuard(test.left) || isMemoGuard(test.right)));
  const isClockRead = (n: import('@babel/types').Node) =>
    (t.isCallExpression(n) && t.isMemberExpression(n.callee) && t.isIdentifier(n.callee.object, { name: 'Date' })
      && t.isIdentifier(n.callee.property, { name: 'now' }))
    || (t.isNewExpression(n) && t.isIdentifier(n.callee, { name: 'Date' }) && n.arguments.length === 0);
  traverse(ast, {
    enter(p) {
      if (!isClockRead(p.node)) return;
      // Walk up: stop at the first function boundary; flag if a memo guard's consequent is crossed before it.
      let cur: typeof p | null = p;
      while (cur && cur.parentPath) {
        const parent: typeof p = cur.parentPath;
        if (parent.isFunction()) return; // the nearest function is the component (or a handler); nothing guarded below it
        if (parent.isIfStatement() && cur.key === 'consequent' && isMemoGuard(parent.node.test)) {
          const line = p.node.loc?.start.line ?? 0;
          out.push({ line, text: (lines[line - 1] ?? '').trim().slice(0, 160) });
          return;
        }
        cur = parent;
      }
    },
  });
  return out;
}

/**
 * Known failures, each removed by the package that fixes it. ⚠️ THIS LIST MAY ONLY SHRINK: a new entry is a clock that
 * will stand still on a device. The test fails both on a finding not listed here and on a listed file that is clean
 * (so a fixed file leaves the list in the same PR).
 */
const EXPECTED_FAILURES: readonly string[] = [
  // P4 (spec C.6): alertsEmptyBody(alertsCheckedAt, Date.now()) is cached on [alertsCheckedAt, showAll].
  'src/app/(tabs)/alerts.tsx',
];

describe('no clock read inside a memo-guarded block of compiled code', () => {
  const files = tsxUnder('src');
  const findings = new Map<string, ClockRead[]>();
  beforeAll(() => {
    for (const f of files) {
      const reads = clockReadsInMemoBlocks(compile(path.join(ROOT, f)).code);
      if (reads.length) findings.set(f, reads);
    }
  }, 120_000);

  it('compiles every screen and component (the scan is not vacuous)', () => {
    expect(files.length).toBeGreaterThan(30);
    expect(files).toContain('src/app/(tabs)/alerts.tsx');
    expect(files).toContain('src/ui/charts.tsx');
  });

  it('finds the known AlertsScreen cache, so the method still sees what it is for', () => {
    // If the compiler or this scan changes so that it no longer sees this, every other pass below means nothing.
    if (EXPECTED_FAILURES.includes('src/app/(tabs)/alerts.tsx')) {
      expect((findings.get('src/app/(tabs)/alerts.tsx') ?? []).map((r) => r.text).join('\n')).toMatch(/Date\.now\(\)/);
    }
  });

  it('has exactly the expected failures', () => {
    const unexpected = [...findings.entries()].filter(([f]) => !EXPECTED_FAILURES.includes(f))
      .map(([f, rs]) => `${f}: ${rs.map((r) => `compiled line ${r.line}: ${r.text}`).join('; ')}`);
    expect(unexpected).toEqual([]);
    const nowClean = EXPECTED_FAILURES.filter((f) => !findings.has(f));
    // A fixed file must leave EXPECTED_FAILURES: the list only shrinks.
    expect(nowClean).toEqual([]);
    expect(EXPECTED_FAILURES.length).toBeLessThanOrEqual(1);
  });

  it('the scan flags a read in a memo block and ignores one in an event handler', () => {
    const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'e46clock-'));
    const f = path.join(dir, 'Probe.tsx');
    fs.writeFileSync(f, [
      "import React from 'react';",
      "import { Text } from 'react-native';",
      'export function Stale({ at }: { at: number }) {',
      '  const age = Math.round((Date.now() / 1000 - at) / 60);',
      '  return <Text>{`${age} min ago`}</Text>;',
      '}',
      'export function Fresh({ at, nowS, onPress }: { at: number; nowS: number; onPress: (t: number) => void }) {',
      '  const age = Math.round((nowS - at) / 60);',
      '  return <Text onPress={() => onPress(Date.now())}>{`${age} min ago`}</Text>;',
      '}',
    ].join('\n'));
    try {
      const reads = clockReadsInMemoBlocks(compile(f).code);
      expect(reads).toHaveLength(1);
      expect(reads[0].text).toMatch(/Date\.now\(\)/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
