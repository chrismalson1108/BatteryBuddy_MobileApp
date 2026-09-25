import {
  joinRoute, routeSegments, metresBetween, routeDistanceM, boundsOf,
  MAX_MATCH_S, MAX_JUMP_M,
} from '../src/domain/route';
import type { LogPoint } from '../src/domain/trips';

const log = (epoch_s: number, amps: number, volts = 13.8): LogPoint =>
  ({ epoch_s, amps, volts, temp_c: 25, soc: 90 } as LogPoint);
const pt = (epoch_s: number, lat = 32.5, lng = -92.1) => ({ epoch_s, lat, lng });

describe('joinRoute', () => {
  it('takes the nearest log row in time, not the one at the same index', () => {
    // Location every 10s from t=0; log every 60s. Index pairing would put the
    // 300s log row against the 40s fix.
    const points = [0, 10, 20, 30, 40].map((t) => pt(t));
    const l = [0, 60, 120, 180, 240, 300].map((t) => log(t, t / 10));
    const joined = joinRoute(points, l);
    expect(joined.map((p) => p.amps)).toEqual([0, 0, 0, 6, 6]);
  });

  it('leaves amps null when no log row is within the bound', () => {
    const joined = joinRoute([pt(1000)], [log(0, 5), log(1000 + MAX_MATCH_S + 1, 5)]);
    expect(joined[0].amps).toBeNull();
    expect(joined[0].volts).toBeNull();
  });

  it('matches exactly at the bound', () => {
    const joined = joinRoute([pt(1000)], [log(1000 - MAX_MATCH_S, 7)]);
    expect(joined[0].amps).toBe(7);
  });

  it('survives an empty log and an empty route', () => {
    expect(joinRoute([pt(5)], [])[0].amps).toBeNull();
    expect(joinRoute([], [log(0, 1)])).toEqual([]);
  });

  it('keeps every point, matched or not', () => {
    const points = [pt(0), pt(100000), pt(20)];
    expect(joinRoute(points, [log(0, 1), log(20, 2)])).toHaveLength(3);
  });
});

describe('routeSegments', () => {
  it('makes one segment per consecutive pair', () => {
    const joined = joinRoute([pt(0), pt(10), pt(20)], [log(0, 5), log(10, 5), log(20, 5)]);
    expect(routeSegments(joined)).toHaveLength(2);
  });

  it('colours by the sign of the mean, so a crossing is one segment not a gap', () => {
    const joined = joinRoute([pt(0), pt(10)], [log(0, -20), log(10, 5)]);
    const [seg] = routeSegments(joined);
    expect(seg.charging).toBe(false);          // mean is -7.5
  });

  it('reports unknown rather than guessing when neither end matched', () => {
    const joined = joinRoute([pt(0), pt(10)], []);
    expect(routeSegments(joined)[0].charging).toBeNull();
  });

  it('uses the one known end when only one matched', () => {
    const joined = joinRoute([pt(0), pt(100000)], [log(0, 12)]);
    expect(routeSegments(joined)[0].charging).toBe(true);
  });

  it('has no segments for a single point', () => {
    expect(routeSegments(joinRoute([pt(0)], [log(0, 1)]))).toEqual([]);
  });
});

describe('metresBetween', () => {
  it('measures a known short hop', () => {
    // 0.001 deg of latitude is ~111.2 m anywhere.
    expect(metresBetween({ lat: 32.5, lng: -92.1 }, { lat: 32.501, lng: -92.1 }))
      .toBeCloseTo(111.2, 0);
  });
  it('is zero for the same point', () => {
    expect(metresBetween({ lat: 32.5, lng: -92.1 }, { lat: 32.5, lng: -92.1 })).toBe(0);
  });
});

describe('routeDistanceM', () => {
  it('sums consecutive hops', () => {
    const d = routeDistanceM([
      { lat: 32.5, lng: -92.1 }, { lat: 32.501, lng: -92.1 }, { lat: 32.502, lng: -92.1 },
    ]);
    expect(d).toBeCloseTo(222.4, 0);
  });

  it('DROPS a jump longer than the bound rather than adding kilometres nobody drove', () => {
    const withGlitch = routeDistanceM([
      { lat: 32.5, lng: -92.1 },
      { lat: 32.501, lng: -92.1 },
      { lat: 33.9, lng: -93.5 },       // a bad first fix, ~200 km away
      { lat: 33.901, lng: -93.5 },
    ]);
    expect(withGlitch).toBeCloseTo(222.4, 0);
    expect(withGlitch).toBeLessThan(MAX_JUMP_M);
  });

  it('is zero for fewer than two points', () => {
    expect(routeDistanceM([])).toBe(0);
    expect(routeDistanceM([{ lat: 1, lng: 2 }])).toBe(0);
  });
});

describe('boundsOf', () => {
  it('is null with no points', () => {
    expect(boundsOf([])).toBeNull();
  });

  it('centres on the route', () => {
    const b = boundsOf([{ lat: 32.0, lng: -92.0 }, { lat: 33.0, lng: -93.0 }])!;
    expect(b.latitude).toBeCloseTo(32.5, 6);
    expect(b.longitude).toBeCloseTo(-92.5, 6);
    expect(b.latitudeDelta).toBeGreaterThan(1);
  });

  it('floors the span so one point does not zoom to the atom', () => {
    const b = boundsOf([{ lat: 32.5, lng: -92.1 }])!;
    expect(b.latitudeDelta).toBeGreaterThanOrEqual(0.004);
    expect(b.longitudeDelta).toBeGreaterThanOrEqual(0.004);
  });
});

describe('joinRoute ordering contract', () => {
  // The single forward pass is only correct on ascending input. Both callers
  // are SQL-ordered; this pins that the ordered case is exact, so a future
  // caller that sorts differently has something to fail against.
  it('is exact when both streams are ascending, at every point', () => {
    const points = Array.from({ length: 50 }, (_, i) => pt(i * 7));
    const l = Array.from({ length: 40 }, (_, i) => log(i * 9, i));
    const joined = joinRoute(points, l);
    for (const p of joined) {
      // brute-force nearest, which is what the fast walk must agree with
      let best = l[0];
      for (const r of l) {
        if (Math.abs(r.epoch_s - p.epoch_s) < Math.abs(best.epoch_s - p.epoch_s)) best = r;
      }
      const want = Math.abs(best.epoch_s - p.epoch_s) <= MAX_MATCH_S ? best.amps : null;
      expect(p.amps).toBe(want);
    }
  });
});
