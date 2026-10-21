/**
 * B4.1 x B4.2 integration: the vehicle screen's health history draws what its caption describes
 * (history.sohHistoryCaption: "The darker ribbon is each median's own precision ...; the lighter one adds the
 * rated-basis and temperature-curve terms", and "The line breaks ... where the monitor's crank capture changed").
 * TrendChart's inner ribbon (ilo/ihi) and explicit breaks (breakBefore). SYNTHETIC inputs.
 */
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { TrendChart, type TrendPoint } from '../src/ui/charts';

const H = 3600;
const paths = (tree: TestRenderer.ReactTestRenderer) => tree.root
  .findAll((n) => (n.type as unknown) === 'Path' || (typeof n.type === 'function' && n.type.name === 'Path'), { deep: true })
  .filter((n, i, a) => a.findIndex((m) => m.props === n.props) === i);
const draw = (data: TrendPoint[]) => {
  let tree: TestRenderer.ReactTestRenderer;
  act(() => { tree = TestRenderer.create(<TrendChart data={data} width={300} color="#00f" />); });
  return tree!;
};
const moves = (d: string) => (d.match(/M /g) ?? []).length;

describe('TrendChart: the inner ribbon and explicit breaks', () => {
  const pts: TrendPoint[] = [0, 1, 2, 3].map((k) => ({ t: k * H, v: 70 + k, lo: 55 + k, hi: 90 + k, ilo: 68 + k, ihi: 73 + k }));

  test('both ribbons are drawn, the inner one darker; without ilo/ihi only the outer one', () => {
    const fills = paths(draw(pts)).filter((p) => p.props.fill === '#00f').map((p) => p.props.opacity);
    expect(fills).toEqual([0.14, 0.22]);
    const plain = paths(draw(pts.map(({ ilo: _a, ihi: _b, ...p }) => p))).filter((p) => p.props.fill === '#00f').map((p) => p.props.opacity);
    expect(plain).toEqual([0.14]);
  });

  test('breakBefore breaks the line and both ribbons there, with no gap in time', () => {
    const joined = paths(draw(pts));
    const broken = paths(draw(pts.map((p, i) => (i === 2 ? { ...p, breakBefore: true } : p))));
    const line = (ps: ReturnType<typeof paths>) => ps.find((p) => p.props.fill === 'none')!.props.d as string;
    expect(moves(line(joined))).toBe(1);
    expect(moves(line(broken))).toBe(2);
    // Each ribbon is one closed shape per unbroken segment.
    for (const p of broken.filter((x) => x.props.fill === '#00f')) expect((p.props.d.match(/Z/g) ?? []).length).toBe(2);
  });

  test('the axis takes the inner ribbon in: an inner edge above every outer edge is not drawn off the top', () => {
    const tall = pts.map((p) => ({ ...p, ihi: 120 }));
    const ys = (ps: ReturnType<typeof paths>) => ps.flatMap((p) => (p.props.d as string).match(/-?\d+\.\d/g)!.map(Number).filter((_, i) => i % 2 === 1));
    for (const y of ys(paths(draw(tall)))) expect(y).toBeGreaterThanOrEqual(0);
  });
});
