/**
 * perf/smooth-screens: a long drive draws a few hundred map polylines and two SVG paths instead of one native view
 * per pair of points - and every pair keeps exactly the colour and the line it had.
 */
import { routeRuns, routeSegments, type RoutePoint } from '../src/domain/route';
import { signPathData, signSegments } from '../src/domain/trace';

function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

const points = (r: () => number, n: number): RoutePoint[] => Array.from({ length: n }, (_, i) => ({
  lat: 32.7 + r() / 100, lng: -96.8 + r() / 100, epoch_s: 1_794_000_000 + i * 2,
  amps: r() < 0.1 ? null : (r() - 0.45) * 20, volts: 13.5,
}));

describe('routeRuns', () => {
  test('expanded back into pairs, the runs are routeSegments: same fixes, same order, same colour', () => {
    const r = rng(7);
    for (let trial = 0; trial < 100; trial++) {
      const pts = points(r, Math.floor(r() * 300));
      const runs = routeRuns(pts);
      const pairs = runs.flatMap((run) => run.points.slice(1).map((to, i) => ({ from: run.points[i], to, charging: run.charging })));
      expect(pairs).toEqual(routeSegments(pts));
      // Continuous: each run starts on the fix the previous one ended on.
      for (let i = 1; i < runs.length; i++) expect(runs[i].points[0]).toBe(runs[i - 1].points[runs[i - 1].points.length - 1]);
      // And merged: no two neighbouring runs share a colour.
      for (let i = 1; i < runs.length; i++) expect(runs[i].charging).not.toBe(runs[i - 1].charging);
    }
  });

  test('a drive that charges throughout is one polyline; fewer than two fixes is none', () => {
    const pts = Array.from({ length: 5000 }, (_, i) => ({ lat: 32 + i / 1e5, lng: -96, epoch_s: i, amps: 5, volts: 14 }));
    expect(routeRuns(pts)).toHaveLength(1);
    expect(routeRuns(pts)[0].points).toHaveLength(5000);
    expect(routeRuns(pts.slice(0, 1))).toEqual([]);
  });
});

describe('signPathData', () => {
  test('each colour is the per-piece path strings the trace drew, in order, as subpaths of one path', () => {
    const r = rng(9);
    const pts = Array.from({ length: 800 }, (_, i) => ({ epoch_s: i * 10, amps: (r() - 0.5) * 40 }));
    const segs = signSegments(pts);
    const x = (e: number) => 34 + (e / 8000) * 300;
    const y = (a: number) => 4 + (1 - (a + 20) / 40) * 122;
    const per = segs.map((g) => ({ d: `M${x(g.x1).toFixed(1)} ${y(g.y1).toFixed(1)} L${x(g.x2).toFixed(1)} ${y(g.y2).toFixed(1)}`, charging: g.charging }));
    const got = signPathData(segs, x, y);
    expect(got.charging).toBe(per.filter((p) => p.charging).map((p) => p.d).join(' '));
    expect(got.drawing).toBe(per.filter((p) => !p.charging).map((p) => p.d).join(' '));
    expect(got.charging.split('M').length - 1 + got.drawing.split('M').length - 1).toBe(segs.length);
  });
});
