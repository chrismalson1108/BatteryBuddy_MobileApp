/**
 * E46 spec B.3a: no clock read is cached by the React Compiler.
 *
 * ⚠️ THE COMPILER IS ON IN PRODUCTION AND JEST NEVER RUNS IT. app.json experiments.reactCompiler, panicThreshold NONE
 * (babel-preset-expo/build/configs/expo.js). A compiled component memoises a value derived from Date.now() on its
 * reactive inputs only, so "Last checked 5 min ago" in the compiled AlertsScreen never advances on a device, while
 * staleClockResume.screens passes in Jest. This compiles every src/**\/*.tsx the way a release build does and fails on a
 * Date.now() / new Date() that runs inside a memo-guarded block (the method of design/scratch/eng/clock-in-memo.js,
 * on the AST rather than on lines, so an event handler that reads the clock when pressed is not a finding, while a
 * callback that runs during render - a .map over rows printing "N min ago" - is).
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

/** A function passed to one of these runs later (an effect, a timer, a promise), not while the block computes. */
const DEFERRED_CALLEES = new Set([
  'useEffect', 'useLayoutEffect', 'useInsertionEffect', 'useCallback', 'setTimeout', 'setInterval', 'requestAnimationFrame',
  'queueMicrotask', 'addEventListener', 'addListener', 'subscribe', 'then', 'catch', 'finally',
]);

/**
 * Clock reads (Date.now(), or new Date() with no argument) that run INSIDE a memo-guarded block of compiled output - the
 * consequent of an `if ($[n] !== dep)` or `if ($[n] === Symbol.for("react.memo_cache_sentinel"))`. Such a read is
 * computed once per change of the block's reactive inputs, so on a device the time it captured never moves (spec B.3a).
 *
 * A read inside a nested function counts when that function RUNS in a memo block: its uses are followed - directly, or
 * through the compiler temp it is assigned to (`t2 = (r) => ...` then `items.map(t2)`), or through a module-level
 * function the compiler hoisted (`_temp`) or the file declares - and any use that is not deferred and sits in a memo
 * block (or in another function that runs in one) is a finding. Deferred uses are a JSX `on[A-Z]*` attribute, an
 * `on[A-Z]*` object property, and an argument of DEFERRED_CALLEES: an event handler that reads the clock when pressed is
 * not a finding. Components (capitalised) and hooks (use[A-Z]) are not followed: each renders under its own cache, where
 * its own blocks are scanned.
 */
function clockReadsInMemoBlocks(compiled: string): ClockRead[] {
  const parser = require('@babel/parser') as typeof import('@babel/parser');
  const traverse = (require('@babel/traverse') as { default: typeof import('@babel/traverse').default }).default;
  const t = require('@babel/types') as typeof import('@babel/types');
  type Node = import('@babel/types').Node;
  type AnyPath = import('@babel/traverse').NodePath;
  // The compiler leaves JSX in place (the JSX transform runs later in a real build).
  const ast = parser.parse(compiled, { sourceType: 'module', plugins: ['jsx'] });
  const lines = compiled.split('\n');
  const out: ClockRead[] = [];
  const isCacheRef = (n: Node | null | undefined): boolean =>
    !!n && t.isMemberExpression(n) && t.isIdentifier(n.object, { name: '$' }) && n.computed;
  const isMemoGuard = (test: Node): boolean =>
    t.isBinaryExpression(test) && (test.operator === '!==' || test.operator === '===') && (isCacheRef(test.left) || isCacheRef(test.right))
    || (t.isLogicalExpression(test) && (isMemoGuard(test.left) || isMemoGuard(test.right)));
  const isClockRead = (n: Node) =>
    (t.isCallExpression(n) && t.isMemberExpression(n.callee) && t.isIdentifier(n.callee.object, { name: 'Date' })
      && t.isIdentifier(n.callee.property, { name: 'now' }))
    || (t.isNewExpression(n) && t.isIdentifier(n.callee, { name: 'Date' }) && n.arguments.length === 0);
  const calleeName = (n: Node): string | null =>
    t.isIdentifier(n) ? n.name : t.isMemberExpression(n) && t.isIdentifier(n.property) ? n.property.name : null;

  /** The paths where a function value is used: itself, or every reference to the name it is bound or assigned to. */
  const usesOf = (fn: AnyPath): AnyPath[] => {
    const name = (id: Node | null | undefined) => (t.isIdentifier(id) ? id.name : null);
    let bound: string | null = null;
    let scope = fn.parentPath?.scope;
    if (fn.isFunctionDeclaration()) bound = name(fn.node.id);
    else if (fn.parentPath?.isVariableDeclarator() && fn.key === 'init') bound = name(fn.parentPath.node.id);
    else if (fn.parentPath?.isAssignmentExpression() && fn.key === 'right' && fn.parentPath.node.operator === '=') {
      bound = name(fn.parentPath.node.left);
      scope = fn.parentPath.scope;
    }
    if (bound == null) return [fn];
    return scope?.getBinding(bound)?.referencePaths ?? [];
  };
  /** A use that does not run the function now: a handler, an effect, a timer, a cache store, an export, a JSX name. */
  const isInertUse = (u: AnyPath): boolean => {
    const p = u.parentPath;
    if (!p) return true;
    if (p.isJSXExpressionContainer() && p.parentPath?.isJSXAttribute()) {
      const attr = p.parentPath.node.name;
      return t.isJSXIdentifier(attr) && /^on[A-Z]/.test(attr.name);
    }
    if (p.isObjectProperty() && u.key === 'value') {
      const k = p.node.key;
      return (t.isIdentifier(k) && /^on[A-Z]/.test(k.name)) || (t.isStringLiteral(k) && /^on[A-Z]/.test(k.value));
    }
    if ((p.isCallExpression() || p.isNewExpression()) && u.listKey === 'arguments') {
      const c = calleeName(p.node.callee);
      return c != null && DEFERRED_CALLEES.has(c);
    }
    if (p.isAssignmentExpression() && u.key === 'right' && isCacheRef(p.node.left)) return true; // $[n] = t2
    if (p.isExportSpecifier() || p.isExportDefaultDeclaration() || p.isJSXOpeningElement() || p.isJSXClosingElement()) return true;
    return false;
  };

  const seen = new Set<Node>();
  /** Does code at `p` run inside a memo-guarded block (directly, or in a function that runs in one)? */
  const runsInMemoBlock = (p: AnyPath): boolean => {
    let cur: AnyPath = p;
    while (cur.parentPath) {
      const parent: AnyPath = cur.parentPath;
      if (parent.isIfStatement() && cur.key === 'consequent' && isMemoGuard(parent.node.test)) return true;
      if (parent.isFunction()) return functionRunsInMemoBlock(parent);
      cur = parent;
    }
    return false;
  };
  const functionRunsInMemoBlock = (fn: AnyPath): boolean => {
    if (seen.has(fn.node)) return false;
    seen.add(fn.node);
    const own = (fn.isFunctionDeclaration() || fn.isFunctionExpression()) && t.isIdentifier(fn.node.id) ? fn.node.id.name
      : fn.parentPath?.isVariableDeclarator() && t.isIdentifier(fn.parentPath.node.id) ? fn.parentPath.node.id.name : null;
    if (own != null && (/^[A-Z]/.test(own) || /^use[A-Z]/.test(own))) return false;
    return usesOf(fn).some((u) => !isInertUse(u) && runsInMemoBlock(u));
  };

  traverse(ast, {
    enter(p) {
      if (!isClockRead(p.node)) return;
      seen.clear();
      if (runsInMemoBlock(p as AnyPath)) {
        const line = p.node.loc?.start.line ?? 0;
        out.push({ line, text: (lines[line - 1] ?? '').trim().slice(0, 160) });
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
  // (empty) P4 removed the last one, 'src/app/(tabs)/alerts.tsx' (spec C.6): its alertsEmptyBody(alertsCheckedAt,
  // Date.now()) was cached on [alertsCheckedAt, showAll]; the screen now reads nowS from useNowS().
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

  it('still finds the AlertsScreen cache it was written for: the call as it stood at 3f57e5b is flagged, as it is now is not', () => {
    // If the compiler or this scan changes so that it no longer sees this, every other pass below means nothing.
    // ⚠️ THE BUG IS WRITTEN OUT HERE, NOT LOOKED UP IN EXPECTED_FAILURES (P7). It was asserted only while alerts.tsx was on
    // that list, so once P4 fixed the screen this test asserted nothing. Nor can it be put back into today's screen: the
    // compiler skips AlertsScreen whole ("TryStatement with a finalizer"), so nothing there is cached either way; if that
    // ever changes, 'has exactly the expected failures' reads it like every other screen.
    const screen = (clock: string) => [
      "import { useState } from 'react';",
      "import { Text } from 'react-native';",
      "import { useApp } from './store';",
      "import { useNowS } from './clock';",
      "import { alertsEmptyBody } from './body';",
      'export default function AlertsScreen() {',
      '  const nowS = useNowS();',
      '  const alertsCheckedAt = useApp((s: any) => s.alertsCheckedAt);',
      '  const [showAll, setShowAll] = useState(false);',
      `  return <Text onPress={() => setShowAll((v) => !v)} accessibilityLabel={String(nowS)}>{showAll ? 'Nothing has been raised yet.' : alertsEmptyBody(alertsCheckedAt, ${clock})}</Text>;`,
      '}',
    ].join('\n');
    const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'e46clock-'));
    const readsOf = (clock: string) => {
      const f = path.join(dir, 'AlertsScreen.tsx');
      fs.writeFileSync(f, screen(clock));
      const { code } = compile(f);
      expect(code).toContain('react/compiler-runtime'); // compiled, not skipped
      return clockReadsInMemoBlocks(code).map((r) => r.text);
    };
    try {
      expect(readsOf('Date.now()').join('\n')).toMatch(/alertsEmptyBody\(alertsCheckedAt, Date\.now\(\)\)/);
      expect(readsOf('nowS')).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    // The real screen's one call takes the clock state.
    const src = fs.readFileSync(path.join(ROOT, 'src/app/(tabs)/alerts.tsx'), 'utf8');
    expect([...src.matchAll(/alertsEmptyBody\(([^)]*)\)[,\s]/g)].map((m) => m[1]).filter((a) => !a.includes(':'))).toEqual(['alertsCheckedAt, nowS']);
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

  it('the scan flags a read in a memo block or in a callback that runs there, and ignores handlers and effects', () => {
    const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'e46clock-'));
    const f = path.join(dir, 'Probe.tsx');
    fs.writeFileSync(f, [
      "import React, { useEffect, useState } from 'react';",
      "import { Text, View } from 'react-native';",
      // Findings: a read in the component's own block, ...
      'export function Stale({ at }: { at: number }) {',
      '  const age = Math.round((Date.now() / 1000 - at) / 60);',
      '  return <Text>{`STALE ${age} min ago`}</Text>;',
      '}',
      // ... a read in a .map callback that captures a prop (the compiler keeps it in the block as a temp), ...
      'export function Rows({ items, unit }: { items: { id: string; at: number }[]; unit: number }) {',
      '  return <View>{items.map((r) => <Text key={r.id}>{`ROWS ${Math.round((Date.now() / 1000 - r.at) / unit)} min ago`}</Text>)}</View>;',
      '}',
      // ... and one that captures nothing (the compiler hoists it to a module-level _temp).
      'export function Hoisted({ items }: { items: { id: string; at: number }[] }) {',
      '  return <View>{items.map((r) => <Text key={r.id}>{`HOISTED ${Math.round((Date.now() / 1000 - r.at) / 60)} min ago`}</Text>)}</View>;',
      '}',
      // Not findings: an event handler, and an effect.
      'export function Fresh({ at, nowS, onPress }: { at: number; nowS: number; onPress: (t: number) => void }) {',
      '  const age = Math.round((nowS - at) / 60);',
      '  return <Text onPress={() => onPress(Date.now())}>{`FRESH ${age} min ago`}</Text>;',
      '}',
      'export function Ticker({ at }: { at: number }) {',
      '  const [nowS, setNowS] = useState(0);',
      '  useEffect(() => { const id = setInterval(() => setNowS(Date.now() / 1000), 1000); return () => clearInterval(id); }, [at]);',
      '  return <Text>{`TICKER ${Math.round((nowS - at) / 60)} min ago`}</Text>;',
      '}',
    ].join('\n'));
    try {
      const { code } = compile(f);
      // The probe exercises what it claims to: the .map callback is a memoised temp, the other one a hoisted _temp.
      expect(code).toMatch(/t\d+ = r => <Text key=\{r\.id\}>\{`ROWS/);
      expect(code).toMatch(/function _temp\d*\(r\)/);
      const reads = clockReadsInMemoBlocks(code);
      // Stale's read compiles to its own line (`t1 = Math.round((Date.now() / 1000 - at) / 60);`); the others carry a tag.
      const which = (text: string) => text.match(/ROWS|HOISTED|FRESH|TICKER/)?.[0] ?? (/Date\.now\(\) \/ 1000 - at\)/.test(text) ? 'STALE' : text);
      expect(reads.map((r) => which(r.text)).sort()).toEqual(['HOISTED', 'ROWS', 'STALE']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
