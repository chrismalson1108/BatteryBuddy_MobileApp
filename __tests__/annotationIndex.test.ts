/**
 * perf/smooth-screens: the indexed forms answer EXACTLY what the per-row forms answered.
 *
 * spanIndex, exclusionIndex and tempValidityJudge exist only for speed (the Trips tab, a drive, the vehicle screen and
 * refreshFleet asked these questions once per logged row). Each is checked here against the original function on
 * random annotations - live and retracted, this device and another, open-ended, point kinds, unknown kinds - and
 * random queries, including the edges (a query exactly on a bound, NaN and infinite bounds, a null temperature).
 */
import {
  DQ_KINDS, DQ_PURPOSES, coveringAnnotations, exclusionIndex, spanIndex, type DqAnnotation, type DqKind,
} from '../src/domain/dataQuality';
import { ocvTempValid, tempValidityJudge, type FrozenInterval } from '../src/domain/frozenTemp';

/** A small deterministic PRNG, so a failure reproduces. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

const DEV = 'aaaaaaaaaaaa';
const OTHER = 'bbbbbbbbbbbb';

function randomAnnotations(r: () => number, n: number): DqAnnotation[] {
  const kinds: string[] = [...DQ_KINDS, 'NOT_A_KIND'];
  return Array.from({ length: n }, (_, i) => {
    const from = Math.floor(r() * 1000);
    const open = r() < 0.15;
    return {
      id: `a${i}`, device_id: r() < 0.8 ? DEV : OTHER, kind: kinds[Math.floor(r() * kinds.length)] as DqKind,
      from_s: from, to_s: open ? null : from + Math.floor(r() * 120),
      source: 'detector', detector: null, detector_version: null, params: null, note: null,
      retracted_at: r() < 0.2 ? 5 : null, created_at: 0, updated_at: 0,
    } as DqAnnotation;
  });
}

function randomQuery(r: () => number): [number, number] {
  const edge = r();
  if (edge < 0.03) return [NaN, 10];
  if (edge < 0.06) return [10, NaN];
  if (edge < 0.08) return [-Infinity, 500];
  if (edge < 0.10) return [500, Infinity];
  const a = Math.floor(r() * 1200) - 100;
  return r() < 0.5 ? [a, a] : [a, a + Math.floor(r() * 200) - 50];   // sometimes reversed
}

describe('spanIndex', () => {
  test('equals spans.some(from <= hi && end >= lo) on random spans and queries', () => {
    const r = rng(1);
    for (let trial = 0; trial < 200; trial++) {
      const spans = Array.from({ length: Math.floor(r() * 30) }, () => {
        const from = r() < 0.05 ? NaN : Math.floor(r() * 500);
        const end = r() < 0.1 ? Infinity : r() < 0.05 ? NaN : from + Math.floor(r() * 60) - 5;
        return { from, end };
      });
      const idx = spanIndex(spans);
      for (let q = 0; q < 100; q++) {
        const [lo, hi] = randomQuery(r);
        expect(idx(lo, hi)).toBe(spans.some((s) => s.from <= hi && s.end >= lo));
      }
    }
  });
});

describe('exclusionIndex', () => {
  test('equals coveringAnnotations(...).length > 0 and .some(kind) for every purpose', () => {
    const r = rng(2);
    for (let trial = 0; trial < 60; trial++) {
      const anns = randomAnnotations(r, Math.floor(r() * 60));
      for (const purpose of DQ_PURPOSES) {
        const any = exclusionIndex(anns, DEV, purpose);
        const bench = exclusionIndex(anns, DEV, purpose, 'BENCH');
        const inter = exclusionIndex(anns, DEV, purpose, 'INTERLEAVED');
        for (let q = 0; q < 40; q++) {
          const [a, b] = randomQuery(r);
          const cov = coveringAnnotations(anns, DEV, a, b, purpose);
          expect(any(a, b)).toBe(cov.length > 0);
          expect(bench(a, b)).toBe(cov.some((x) => x.kind === 'BENCH'));
          expect(inter(a, b)).toBe(cov.some((x) => x.kind === 'INTERLEAVED'));
        }
      }
    }
  });
});

describe('tempValidityJudge', () => {
  test('returns exactly ocvTempValid({ tempC, atS, runs, annotations, deviceId })', () => {
    const r = rng(3);
    for (let trial = 0; trial < 150; trial++) {
      const anns = randomAnnotations(r, Math.floor(r() * 40));
      const runs: FrozenInterval[] = Array.from({ length: Math.floor(r() * 4) }, () => {
        const fromS = Math.floor(r() * 900);
        return {
          fromS, toS: fromS + Math.floor(r() * 200), tempC: 20 + Math.floor(r() * 4) * 0.5, engineS: 0,
          rule: r() < 0.5 ? 'engine' : 'parked', open: r() < 0.2,
        } as FrozenInterval;
      });
      const deviceId = r() < 0.2 ? undefined : DEV;
      const annotations = r() < 0.1 ? null : anns;
      // Built once and asked many times, as the screens use it.
      const judge = tempValidityJudge({ runs, annotations, deviceId });
      for (let q = 0; q < 80; q++) {
        const atS = r() < 0.03 ? NaN : Math.floor(r() * 1200) - 100;
        const tempC = r() < 0.05 ? null : r() < 0.03 ? NaN : 20 + Math.floor(r() * 5) * 0.5 + (r() < 0.3 ? 0.01 : 0);
        expect(judge(tempC, atS)).toEqual(ocvTempValid({ tempC, atS, runs, annotations, deviceId }));
      }
    }
  });

  test('null annotations: only the runs and the temperature decide', () => {
    const judge = tempValidityJudge({ runs: [], annotations: null });
    expect(judge(null, 5)).toEqual({ valid: false, reason: 'none' });
    expect(judge(21, 5)).toEqual({ valid: true, reason: null });
  });
});
