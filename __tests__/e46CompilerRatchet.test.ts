/**
 * E46 spec B.3a: the shared UI files compile under the React Compiler with no CompileError.
 *
 * ⚠️ WITH panicThreshold NONE A FUNCTION THE COMPILER REFUSES IS SKIPPED SILENTLY. A render-time ref write, or
 * useRef(PanResponder.create(...)).current, makes it skip a whole component ("Cannot access refs during render"), and
 * TrendChart would lose its 172 memo slots without any test or build noticing. This is the logger method of
 * design/scratch/eng/compile-check.js.
 *
 * The list only grows: F1 adds components.tsx's new siblings (ChartFrame.tsx), P3 its chart files (added), P1a src/ui/vehicle/*.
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


const RATCHET: readonly string[] = [
  'src/ui/charts.tsx',
  'src/ui/ResistanceChart.tsx',
  'src/ui/components.tsx',
  'src/ui/ChartFrame.tsx',
  // P3 (spec C.5): the plot layer, the stacked engine-start graph and the scrub hook.
  'src/ui/TrendPlot.tsx',
  'src/ui/CrankStackedChart.tsx',
  'src/ui/chartScrub.ts',
  // P1a (spec B.3a): every component moved out of the vehicle screen (src/ui/vehicle/*.tsx), whatever is added there.
  ...fs.readdirSync(path.join(ROOT, 'src/ui/vehicle')).filter((f) => f.endsWith('.tsx')).sort().map((f) => `src/ui/vehicle/${f}`),
];

const errorsOf = (events: { kind: string; fnName?: string | null; detail?: unknown }[]) => events
  .filter((e) => e.kind === 'CompileError' || e.kind === 'PipelineError')
  .map((e) => {
    const d = (e.detail ?? {}) as { reason?: string; options?: { reason?: string }; message?: string };
    return `${e.kind} ${e.fnName ?? '(anonymous)'}: ${String(d.reason ?? d.options?.reason ?? d.message ?? JSON.stringify(d)).slice(0, 200)}`;
  });

describe('the shared UI compiles under the React Compiler', () => {
  it.each(RATCHET)('%s: no CompileError, and at least one component compiled', (rel) => {
    const { events } = compile(path.join(ROOT, rel));
    expect(errorsOf(events)).toEqual([]);
    expect(events.filter((e) => e.kind === 'CompileSuccess').length).toBeGreaterThan(0);
  }, 60_000);

  it('keeps TrendChart compiled (its memo slots are the reason this test exists)', () => {
    const { events } = compile(path.join(ROOT, 'src/ui/charts.tsx'));
    const names = events.filter((e) => e.kind === 'CompileSuccess').map((e) => e.fnName);
    expect(names).toEqual(expect.arrayContaining(['TrendChart', 'CrankWaveformChart', 'RestCurveChart']));
  }, 60_000);

  // P3 moved MarkerLines into the plot layer (TrendPlot.tsx, spec C.5 item 1); it is pinned there, with the plots and the
  // scrub hook. A component that held its PanResponder in useRef(...).current, or wrote a ref in render, would drop out.
  it.each([
    ['src/ui/TrendPlot.tsx', ['TrendPlot', 'MarkerLines', 'ZoneLabel']],
    ['src/ui/CrankStackedChart.tsx', ['CrankStackedChart', 'CrankStackedPlot']],
    ['src/ui/ResistanceChart.tsx', ['ResistanceChart', 'ResistancePlot']],
    ['src/ui/chartScrub.ts', ['useChartScrub']],
  ] as const)('%s keeps %j compiled', (rel, expected) => {
    const { events } = compile(path.join(ROOT, rel));
    const names = events.filter((e) => e.kind === 'CompileSuccess').map((e) => e.fnName);
    expect(names).toEqual(expect.arrayContaining([...expected]));
  }, 60_000);

  it('the check sees a skipped component (a render-time ref read)', () => {
    const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'e46ratchet-'));
    const f = path.join(dir, 'Probe.tsx');
    fs.writeFileSync(f, [
      "import React, { useRef } from 'react';",
      "import { Text } from 'react-native';",
      'export function Probe({ n }: { n: number }) {',
      '  const r = useRef(0);',
      '  r.current = n;',
      '  return <Text>{r.current}</Text>;',
      '}',
    ].join('\n'));
    try {
      expect(errorsOf(compile(f).events).length).toBeGreaterThan(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
