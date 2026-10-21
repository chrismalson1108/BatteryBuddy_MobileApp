/**
 * The 96 real window triples of 441d644f733a (plan B2.4, PRE-14): __tests__/fixtures/shared/ocvStretchVerdicts_733a.json.
 *
 * ⚠️ LABELS. Everything pinned here is an IN-SAMPLE REGRESSION PIN on one car's data. It pins that the app's
 * guard (restReadings.boardVerdict, ocvFit.looksLikeRelaxation, ocvFit.cdrWorkings) decides these real
 * triples exactly as the analysis did, and exactly as the firmware does (test/ocvwindows_vectors.cpp in the
 * firmware repo runs the same 96 through OcvWindows.h). It is NOT accuracy evidence: no number here may be
 * quoted as how accurate the resting voltage is. The "+130..+413 mV above V(12 h)" figures are a property of
 * the refused formula values on this car, which is why the guard stays exactly as it is (D46).
 *
 * ⚠️ THIS LOCKS THE GUARD. Changing 0.70 or 4 mV (or 0.5 mV, or the windows) moves a verdict and fails the
 * exact counts below, on both sides. A tightening is a decision with its own commit, never a test edit.
 */
import * as fs from 'fs';
import * as path from 'path';
import { boardVerdict, ocvExtrapolate, type Verdict } from '../src/domain/restReadings';
import { cdrWorkings, looksLikeRelaxation, type RestPoint } from '../src/domain/ocvFit';
import { canonicalSha, canonicalText, FORMATS, fromF32hex } from '../test-support/backtest/sharedCanon';
import { loadFixture, readManifest } from '../test-support/backtest/load';

jest.setTimeout(60_000);

type Row = {
  q0: number; endS: number; n: [number, number, number]; sumMv: [number, number, number]; v: [number, number, number];
  verdict: string; engineStopS: number | null; sinceStopS: number | null; postDrive: boolean; v12Uv: number | null;
  board65: { epoch: number; method: number; volts: number; voltsF32: string } | null;
  board12: { epoch: number; volts: number; voltsF32: string } | null;
};
const FILE = path.join(__dirname, 'fixtures', 'shared', 'ocvStretchVerdicts_733a.json');
const DOC = JSON.parse(fs.readFileSync(FILE, 'utf8'));
const ROWS: Row[] = DOC.rows;
const FIXTURE = '441d644f733a_20260929_20261020.bbfx.json.gz';

/** The analysis' verdict word for one of the app's Verdicts. */
const word = (v: Verdict) => (v.kind === 'refused' ? `refused:${v.why}` : v.kind);
/** The CDR formula itself, with no fallback: what a refused triple "would have said". */
const formula = ([v0, v1, v2]: [number, number, number]) => (v0 * v2 - v1 * v1) / (v0 - 2 * v1 + v2);
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
/** cdrWorkings takes logged points in minutes; one point per window gives exactly the window means. */
const triplePoints = ([v0, v1, v2]: [number, number, number]): RestPoint[] =>
  [{ t: 15, volts: v0, tempC: null }, { t: 35, volts: v1, tempC: null }, { t: 55, volts: v2, tempC: null }];

describe('the file is what it says it is', () => {
  it('carries the sha256 of its canonical rows (an edited row fails here and in the firmware)', () => {
    expect(DOC.format).toBe(FORMATS.stretches);
    expect(canonicalSha(DOC)).toBe(DOC.sha256);
    expect(canonicalText(DOC).split('\n').filter(Boolean)).toHaveLength(2 + 96);
  });

  it('names B1.1\'s fixture by the sha256 the manifest pins', () => {
    const entry = readManifest().files.find((f) => f.file === FIXTURE)!;
    expect(DOC.source.fixture).toBe(FIXTURE);
    expect(DOC.source.fixtureSha256).toBe(entry.sha256);
  });

  // B5.3 (B2.4 review note): a METADATA check - these are the agreement counts recorded in the file when it was
  // built against the analysis script; nothing here recomputes them (the rebuild below recomputes the stretches).
  it('METADATA (recorded at build, not recomputed): the file says the analysis script agreed on all 96 (window means within 2 ulp)', () => {
    expect(DOC.source.analysis.stretchesAgree).toBe(96);
    expect(DOC.source.analysis.verdictsAgree).toBe(96);
    expect(DOC.source.analysis.windowMeansMaxDiffV).toBeLessThanOrEqual(4e-15);
  });

  it('window means are the integer millivolt sums over n, one division', () => {
    for (const r of ROWS) r.v.forEach((v, i) => expect(v).toBe(r.sumMv[i] / (r.n[i] * 1000)));
  });
});

describe('the 96 rebuild from the fixture itself (an independent implementation of the stretch rule)', () => {
  // Every stored row with volts >= 6 on the BOARD clock, up to the analysis cut: the analysis' row set.
  const fx = loadFixture(FIXTURE);
  const rows = fx.samples
    .filter((s) => s.volts != null && s.volts >= 6 && s.board_epoch_s <= DOC.source.cutBoardS)
    .map((s) => ({ t: s.board_epoch_s, v: s.volts as number, a: s.amps ?? 0 }))
    .sort((p, q) => p.t - q.t);
  const stretches: { q0: number; endS: number; n: number[]; sumMv: number[] }[] = [];
  let cur: typeof rows = [];
  const close = () => {
    if (cur.length && cur[cur.length - 1].t - cur[0].t >= 3900) {
      const q0 = cur[0].t;
      const n = [0, 0, 0];
      const sumMv = [0, 0, 0];
      for (const r of cur) {
        const k = r.t - q0 < 300 ? -1 : r.t - q0 < 1500 ? 0 : r.t - q0 < 2700 ? 1 : r.t - q0 < 3900 ? 2 : -1;
        if (k >= 0) { n[k]++; sumMv[k] += Math.round(r.v * 1000); }
      }
      if (Math.min(...n) > 0) stretches.push({ q0, endS: cur[cur.length - 1].t, n, sumMv });
    }
    cur = [];
  };
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const quiet = Math.abs(r.a) < 0.5 && r.v < 13.2;
    const gap = i > 0 && r.t - rows[i - 1].t > 1200;
    if (!quiet || gap) close();
    if (quiet) cur.push(r);
  }
  close();

  it('finds exactly the 96 stretches, with the same starts, ends, counts and millivolt sums', () => {
    expect(stretches).toHaveLength(96);
    expect(stretches).toEqual(ROWS.map((r) => ({ q0: r.q0, endS: r.endS, n: r.n, sumMv: r.sumMv })));
  });

  it('is the same triple set B0.1\'s ratchet vectors pin (analysis means, within 2 ulp)', () => {
    const vec = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'guardRatchet.vectors.json'), 'utf8'));
    expect(vec.stretches.map((s: { q0: number }) => s.q0)).toEqual(ROWS.map((r) => r.q0));
    vec.stretches.forEach((s: { raw: number[]; n: number[]; analysisVerdict: string }, k: number) => {
      expect(s.n).toEqual(ROWS[k].n);
      expect(s.analysisVerdict).toBe(ROWS[k].verdict);
      s.raw.forEach((x, i) => expect(Math.abs(x - ROWS[k].v[i])).toBeLessThanOrEqual(4e-15));
    });
  });
});

describe('restReadings.boardVerdict reproduces the board rule on every real triple', () => {
  it('row by row: verdict and reason', () => {
    const mismatches = ROWS.filter((r) => word(boardVerdict(...r.v)) !== r.verdict).map((r) => r.q0);
    expect(mismatches).toEqual([]);
  });

  it('61 not-slowing / 12 first-step / 8 speeding-up / 3 turned / 10 settled / 2 fitted, exactly', () => {
    const counts: Record<string, number> = {};
    for (const r of ROWS) { const w = word(boardVerdict(...r.v)); counts[w] = (counts[w] ?? 0) + 1; }
    expect(counts).toEqual({
      'refused:not-slowing': 61, 'refused:first-step': 12, 'refused:speeding-up': 8, 'refused:turned': 3,
      'settled': 10, 'fitted': 2,
    });
    expect(DOC.counts).toEqual(counts);
  });

  it('a settled reading is V2; a fitted one is the formula, on the far side of V2 in the direction of travel', () => {
    for (const r of ROWS) {
      const v = boardVerdict(...r.v);
      if (v.kind === 'settled') expect(v.volts).toBe(r.v[2]);
      if (v.kind === 'fitted') {
        expect(v.volts).toBe(ocvExtrapolate(...r.v));
        expect(r.v[1] > r.v[0] ? v.volts >= r.v[2] : v.volts <= r.v[2]).toBe(true);
      }
    }
  });
});

describe('ocvFit.looksLikeRelaxation agrees on every fit', () => {
  it('accepts the board\'s value exactly where the board fitted, and nowhere else', () => {
    for (const r of ROWS) {
      expect(looksLikeRelaxation(...r.v, ocvExtrapolate(...r.v))).toBe(r.verdict === 'fitted');
    }
  });

  it('...and accepts the raw formula value nowhere a board refused or settled', () => {
    const accepted = ROWS.filter((r) => looksLikeRelaxation(...r.v, formula(r.v))).map((r) => r.verdict);
    expect(accepted).toEqual(['fitted', 'fitted']);
  });
});

describe('ocvFit.cdrWorkings: the CDR-as-specified row', () => {
  it('accepts the same 2 the board fits, with the same value', () => {
    const acc = ROWS.filter((r) => cdrWorkings(triplePoints(r.v), false).volts != null);
    expect(acc.map((r) => r.verdict)).toEqual(['fitted', 'fitted']);
    for (const r of acc) expect(cdrWorkings(triplePoints(r.v), false).volts).toBeCloseTo(ocvExtrapolate(...r.v), 12);
  });

  it('refuses all 10 settled triples (the documented difference from the board\'s settled branch)', () => {
    const settled = ROWS.filter((r) => r.verdict === 'settled');
    expect(settled).toHaveLength(10);
    const why = settled.map((r) => cdrWorkings(triplePoints(r.v), false));
    expect(why.every((w) => w.volts == null)).toBe(true);
    // DEVIATION FROM THE PLAN TEXT, RECORDED NOT HIDDEN: the plan says "as first-step". 8 are. On 2 the
    // second difference is under 0.1 mV, so the CDR row refuses earlier, as flat-curvature (cdrWorkings
    // checks the denominator before looksLikeRelaxation). Both are refusals; neither publishes.
    const reasons: Record<string, number> = {};
    for (const w of why) reasons[w.refusal!] = (reasons[w.refusal!] ?? 0) + 1;
    expect(reasons).toEqual({ 'first-step': 8, 'flat-curvature': 2 });
    expect(settled.filter((r, k) => why[k].refusal === 'flat-curvature').map((r) => r.q0)).toEqual([1790668067, 1792323317]);
  });

  it('refuses 94 of 96 in all', () => {
    expect(ROWS.filter((r) => cdrWorkings(triplePoints(r.v), false).volts == null)).toHaveLength(94);
  });
});

describe('what the guard refuses after a drive (why it stays exactly as it is, D46)', () => {
  const post = ROWS.filter((r) => r.postDrive);
  const refused = post.filter((r) => r.verdict.startsWith('refused'));

  it('postDrive (not hashed) is exactly what the hashed engineStopS and q0 say: q0 - engineStopS <= 600 s', () => {
    for (const r of ROWS) expect(r.postDrive).toBe(r.engineStopS != null && r.q0 - r.engineStopS <= 600);
  });

  it('the first stretch after a drive is refused 35 of 37 times', () => {
    expect(post).toHaveLength(37);
    expect(refused).toHaveLength(35);
    expect(post.filter((r) => !r.verdict.startsWith('refused')).map((r) => r.verdict)).toEqual(['fitted', 'fitted']);
  });

  it('its steps grow rather than shrink: median d2/d1 1.25 (quartiles 1.00 / 1.62)', () => {
    const k = post.map((r) => Math.abs(r.v[2] - r.v[1]) / Math.abs(r.v[1] - r.v[0])).sort((a, b) => a - b);
    expect(k[18]).toBeCloseTo(1.2504, 3);
    expect(k[9]).toBeCloseTo(0.9974, 3);
    expect(k[27]).toBeCloseTo(1.6167, 3);
  });

  it('where a later V(12 h) exists, every in-band refused value reads 130-413 mV above it, and above V2', () => {
    const checked = refused.filter((r) => r.v12Uv != null);
    expect(checked).toHaveLength(11);
    const inBand = checked.filter((r) => formula(r.v) >= 10.5 && formula(r.v) <= 13.5);
    expect(inBand).toHaveLength(10);
    for (const r of inBand) expect(formula(r.v)).toBeGreaterThan(r.v[2]);
    const mv = inBand.map((r) => (formula(r.v) - (r.v12Uv as number) / 1e6) * 1000);
    expect(Math.min(...mv)).toBeCloseTo(129.744, 2);
    expect(Math.max(...mv)).toBeCloseTo(412.526, 2);
    expect(median(mv)).toBeCloseTo(208.144, 2);
    // The eleventh: a near-linear fall (k = 0.999, second difference 0.008 mV), so the formula's asymptote lands
    // 4.05 V below V2 at 8.70 V, which the board's ocvExtrapolate replaces with V2 - and then refuses as
    // not-slowing.
    const out = checked.filter((r) => !inBand.includes(r));
    expect(out.map((r) => r.q0)).toEqual([1790644338]);
    expect(formula(out[0].v)).toBeCloseTo(8.7018, 3);
    expect(ocvExtrapolate(...out[0].v)).toBe(out[0].v[2]);
  });

  it('of all 35, the raw formula sits above V2 on 28; the other 7 fall and decelerate too slowly (0.70 < k < 1), their formula is below V2 on the right side, and only the 0.70 cap refuses them', () => {
    const below = refused.filter((r) => !(formula(r.v) > r.v[2]));
    expect(refused.length - below.length).toBe(28);
    expect(below.map((r) => r.q0)).toEqual([
      1790644338, 1790703843, 1791074114, 1791560967, 1791581775, 1791989711, 1791995690,
    ]);
    // ⚠️ THESE 7 ARE WHAT A LOOSER CAP WOULD PUBLISH (D46). Monotone falling, decelerating (k 0.726-0.999), the
    // formula 35 mV to 4.05 V below V2 - the right side of a falling curve - so the shape tests pass and only
    // kMaxDecayRatio = 0.70 stands between them and a published reading.
    for (const r of below) {
      const d1 = r.v[1] - r.v[0];
      const d2 = r.v[2] - r.v[1];
      expect(d1).toBeLessThan(0);
      expect(d2).toBeLessThan(0);
      const k = Math.abs(d2) / Math.abs(d1);
      expect(k).toBeGreaterThan(0.70);
      expect(k).toBeLessThan(1);
      expect(r.verdict).toBe('refused:not-slowing');
    }
  });
});

describe('the board\'s own readings of these stretches', () => {
  it('3 stretches carry the board\'s 65-minute reading and 6 its 12-hour reading', () => {
    expect(ROWS.filter((r) => r.board65)).toHaveLength(3);
    expect(ROWS.filter((r) => r.board12)).toHaveLength(6);
  });

  it('each board value is the float32 the board sent (bit pattern and stored double agree)', () => {
    for (const r of ROWS) {
      for (const b of [r.board65, r.board12]) if (b) expect(fromF32hex(b.voltsF32)).toBeCloseTo(b.volts, 6);
    }
  });

  it('today\'s rule refuses all six stretches that later got a 12-hour reading (recomputed with boardVerdict, and as recorded)', () => {
    const six = ROWS.filter((r) => r.board12);
    expect(six).toHaveLength(6);
    // B5.3: recomputed, not only the recorded verdict field (the B2.4 review's note).
    expect(six.map((r) => word(boardVerdict(...r.v))).every((v) => v.startsWith('refused'))).toBe(true);
    expect(six.map((r) => r.verdict).every((v) => v.startsWith('refused'))).toBe(true);
  });
});

describe('the whole fixture, past the analysis cut (for the record; METADATA recorded at build, not recomputed here)', () => {
  it('METADATA: the file records 101 stretches either way, the 5 after the cut all refused', () => {
    expect(DOC.wholeFixture.boardClockAllRows.stretches).toBe(101);
    expect(DOC.wholeFixture.trueClockKeptRows.stretches).toBe(101);
    expect(DOC.wholeFixture.boardClockAllRows.counts).toEqual({
      'refused:not-slowing': 63, 'settled': 10, 'refused:speeding-up': 11, 'refused:first-step': 12,
      'refused:turned': 3, 'fitted': 2,
    });
  });
});
