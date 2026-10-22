/**
 * The cross-repo shared vectors (plan B2.4): __tests__/fixtures/shared/*.json, the same rows the firmware's host
 * suites run (its test/shared_vectors.h is generated from these files by scripts/backtest/emit-firmware-vectors.mjs,
 * and its scripts/check_shared_vectors.py --app <this checkout> compares the hashes).
 *
 * ⚠️ LABELS. Every real-data pin here is an IN-SAMPLE REGRESSION PIN on 441d644f733a: it pins that the app and
 * the firmware do the same thing with the same real inputs, and that neither drifts. None of it is accuracy
 * evidence. The drain grid is SYNTHETIC: it pins a property (more drain can only refuse more), not a number.
 *
 * ⚠️ AN EDITED ROW FAILS BOTH SIDES. Each file carries the sha256 of its canonical rows; this suite recomputes
 * it, the firmware suites hash their copy against their own `kSharedSha`, and check_shared_vectors.py ties the
 * two together.
 */
import * as fs from 'fs';
import * as path from 'path';
import { boardVerdict, ocvExtrapolate, type Verdict } from '../src/domain/restReadings';
import { internalResistance } from '../src/domain/sohEstimation';
import { frozenRunAround, frozenRuns, ocvTempValid, FROZEN_PARKED_RUN_S, FROZEN_RUN_MIN_S, type TempRow } from '../src/domain/frozenTemp';
import { deriveTrips } from '../src/domain/trips';
import { emptyPhoneCount, initialSocState, stepSoc, type SocState } from '../src/domain/socEstimation';
import { Chemistry } from '../src/device/contract';
import { canonicalSha, FILES, FORMATS, fromF32hex } from '../test-support/backtest/sharedCanon';
import { loadFixture, readManifest } from '../test-support/backtest/load';
import { tempFrom16 } from '../test-support/backtest/bbfxCodec';

jest.setTimeout(60_000);

const DIR = path.join(__dirname, 'fixtures', 'shared');
const read = (name: string) => JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8'));
const FIXTURE = '441d644f733a_20260929_20261020.bbfx.json.gz';
const word = (v: Verdict) => (v.kind === 'refused' ? `refused:${v.why}` : v.kind);

const STRETCHES = read('ocvStretchVerdicts_733a.json');
const WINDOWS = read('ocvWindowVectors.json');
const CRANK = read('crankRVectors.json');
const TEMP = read('tempStuckVectors.json');
const RAIL = read('railSliceVectors.json');
const ALL = [STRETCHES, WINDOWS, CRANK, TEMP, RAIL];

describe('every shared file verifies', () => {
  const manifestSha = readManifest().files.find((f) => f.file === FIXTURE)!.sha256;

  it('the directory holds exactly the files sharedCanon names (five from B2.4, crankGateVectors from B4.7)', () => {
    expect(fs.readdirSync(DIR).sort()).toEqual(Object.values(FILES).sort());
  });

  it.each(ALL.map((d) => [FILES[d.format], d]))('%s: sha256 of its canonical rows, and B1.1\'s fixture by its manifest sha', (_n, d) => {
    expect(canonicalSha(d)).toBe(d.sha256);
    expect(d.source.fixture).toBe(FIXTURE);
    expect(d.source.fixtureSha256).toBe(manifestSha);
  });

  it('a one-millivolt edit to one row changes the hash (so it fails here, and the firmware\'s copy no longer matches)', () => {
    const edited = JSON.parse(JSON.stringify(STRETCHES));
    edited.rows[40].sumMv[2] += 1;
    expect(canonicalSha(edited)).not.toBe(STRETCHES.sha256);
    const editedWindow = JSON.parse(JSON.stringify(WINDOWS));
    editedWindow.refused[0].verdict = 'settled';
    expect(canonicalSha(editedWindow)).not.toBe(WINDOWS.sha256);
  });

  it('the windows file names the stretch file it was cut from', () => {
    expect(WINDOWS.source.stretchesSha256).toBe(STRETCHES.sha256);
  });
});

describe('ocvWindowVectors: the board\'s own 12 readings, 20 refused triples, and the drain grid', () => {
  const fx = loadFixture(FIXTURE);

  it('the 12 readings are the distinct readings in the fixture\'s estimator reads, with the board\'s float32 windows', () => {
    const seen = new Map<string, (typeof fx.estimator)[number]>();
    for (const r of fx.estimator) {
      if (!r.last_ocv_epoch || !r.ocv_method) continue;
      const k = `${r.last_ocv_epoch}:${r.ocv_method}`;
      if (!seen.has(k)) seen.set(k, r);
    }
    const want = [...seen.values()].sort((a, b) => a.last_ocv_epoch! - b.last_ocv_epoch!);
    expect(WINDOWS.boardReadings).toHaveLength(12);
    WINDOWS.boardReadings.forEach((b: Record<string, any>, k: number) => {
      expect(b.epoch).toBe(want[k].last_ocv_epoch);
      expect(b.method).toBe(want[k].ocv_method);
      expect(Math.fround(want[k].ocv_v0!)).toBe(fromF32hex(b.v0F32));
      expect(Math.fround(want[k].ocv_v1!)).toBe(fromF32hex(b.v1F32));
      expect(Math.fround(want[k].ocv_v2!)).toBe(fromF32hex(b.v2F32));
      expect(Math.fround(want[k].last_ocv_volts!)).toBe(fromF32hex(b.voltsF32));
    });
  });

  it('today\'s boardVerdict on the board\'s own windows: 4 settled, 1 fitted, 7 refused', () => {
    const got = WINDOWS.boardReadings.map((b: Record<string, string>) =>
      word(boardVerdict(fromF32hex(b.v0F32), fromF32hex(b.v1F32), fromF32hex(b.v2F32))));
    expect(got).toEqual(WINDOWS.boardReadings.map((b: Record<string, string>) => b.verdict));
    expect(got).toEqual([
      'refused:speeding-up', 'settled', 'refused:not-slowing', 'settled', 'settled', 'fitted',
      'refused:not-slowing', 'refused:speeding-up', 'refused:not-slowing', 'refused:not-slowing',
      'refused:not-slowing', 'settled',
    ]);
  });

  it('every 65-minute reading the board published that today\'s rule still accepts carries the same value', () => {
    const fittedDiff: number[] = [];
    for (const b of WINDOWS.boardReadings) {
      if (b.method === 2) continue;           // a 12-hour reading: its windows were the 65-minute stage
      const v = boardVerdict(fromF32hex(b.v0F32), fromF32hex(b.v1F32), fromF32hex(b.v2F32));
      if (v.kind === 'refused') continue;     // published under an older rule (the 09-29 reading)
      const d = Math.abs(v.volts - fromF32hex(b.voltsF32));
      if (v.kind === 'settled') expect(d).toBe(0);   // V2 itself, bit for bit
      else fittedDiff.push(d);
    }
    // ⚠️ FOUND HERE, NOT FIXED HERE: the board's fitted value (10-07, 12.7351 V) is 0.90 mV from the same
    // formula in double on its own float32 windows. Estimate.h ocvExtrapolate works in float32, and
    // v0*v2 - v1^2 (about 162 V^2, float ulp 1.5e-5) over a 3.7 mV denominator carries ~1 mV of rounding. The
    // published value is exactly the board's float32 order (fused (v0*v2) - v1*v1), bit for bit - pinned in
    // the parity block below. The verdict is the same on both sides; the value differs by that rounding.
    expect(fittedDiff).toHaveLength(1);
    expect(fittedDiff[0] * 1000).toBeCloseTo(0.899, 2);
  });

  it('the 20 refused triples are rows of the stretch file, chosen by the stated rule', () => {
    expect(WINDOWS.refused).toHaveLength(20);
    const byQ0 = new Map(STRETCHES.rows.map((r: { q0: number }) => [r.q0, r]));
    for (const r of WINDOWS.refused) {
      const s = byQ0.get(r.q0) as Record<string, any>;
      expect(s).toBeDefined();
      expect([r.n, r.sumMv, r.verdict]).toEqual([s.n, s.sumMv, s.verdict]);
      expect(word(boardVerdict(...(r.v as [number, number, number])))).toBe(r.verdict);
    }
    const why: Record<string, number> = {};
    for (const r of WINDOWS.refused) why[r.why] = (why[r.why] ?? 0) + 1;
    expect(why).toEqual({ 'all-turned': 3, 'all-speeding-up': 8, 'first-step-largest-d1': 4, 'not-slowing-smallest-k': 5 });
    // The nearest not-slowing triple to the 0.70 cap is still well over it: no real triple sits on the edge.
    const k = (v: number[]) => Math.abs(v[2] - v[1]) / Math.abs(v[1] - v[0]);
    const ns = WINDOWS.refused.filter((r: { why: string }) => r.why === 'not-slowing-smallest-k');
    expect(Math.min(...ns.map((r: { v: number[] }) => k(r.v)))).toBeGreaterThan(0.70);
  });

  describe('drain perturbation (OCV-9, synthetic)', () => {
    const g = WINDOWS.drain;
    const windowsOf = (p: Record<string, number>) => {
      const v: number[] = [];
      for (const [a, b] of [[300, 1500], [1500, 2700], [2700, 3900]]) {
        let s = 0;
        for (let t = a; t < b; t++) {
          s += g.vinfUv / 1e6 - p.sign * (p.ampMv / 1000) * Math.exp(-t / g.tauS)
            - (p.slopeDeciMvPerPct / 10 / 1000) * 100 * ((p.drainMa / 1000) * t / 3600) / p.capacityAh;
        }
        v.push(s / (b - a));
      }
      return v as [number, number, number];
    };

    it('covers the plan\'s grid: A 0.30 V (plus 0.03 and 0.01 V), I {0, .05, .1, .3} A, Ah {35, 50, 100}, {7.6, 10.5} mV/%', () => {
      const uniq = (k: string) => [...new Set(g.points.map((p: Record<string, number>) => p[k]))].sort((a: any, b: any) => a - b);
      expect(uniq('ampMv')).toEqual([10, 30, 300]);
      expect(uniq('sign')).toEqual([-1, 1]);
      expect(uniq('slopeDeciMvPerPct')).toEqual([76, 105]);
      expect(uniq('drainMa')).toEqual([0, 50, 100, 300]);
      expect(uniq('capacityAh')).toEqual([35, 50, 100]);
      expect(g.points).toHaveLength(3 * 2 * 2 * 4 * 3);
      expect([g.vinfUv, g.tauS]).toEqual([12351400, 1080]);
    });

    it('boardVerdict on the app\'s own window means gives the pinned decision at every point', () => {
      for (const p of g.points) {
        const v = windowsOf(p);
        v.forEach((x, i) => expect(Math.abs(x - p.v[i])).toBeLessThan(1e-12));
        expect(word(boardVerdict(...v))).toBe(p.verdict);
      }
    });

    it('PROPERTY: ordered by I/Ah, a decision only ever moves from published to refused', () => {
      const groups = new Map<string, Record<string, any>[]>();
      for (const p of g.points) {
        const k = `${p.ampMv}/${p.sign}/${p.slopeDeciMvPerPct}`;
        groups.set(k, [...(groups.get(k) ?? []), p]);
      }
      const violations: string[] = [];
      for (const [k, ps] of groups) {
        const ordered = [...ps].sort((a, b) => a.drainMa / a.capacityAh - b.drainMa / b.capacityAh);
        let refusedYet = false;
        for (const p of ordered) {
          const refused = p.verdict.startsWith('refused');
          if (refusedYet && !refused) violations.push(`${k} at ${p.drainMa} mA / ${p.capacityAh} Ah`);
          refusedYet = refusedYet || refused;
        }
      }
      expect(violations).toEqual([]);
    });

    it('at the plan\'s A = 0.30 V nothing on the grid moves a decision; at 0.01 V rising, drain refuses (turned)', () => {
      const at = (a: number, s: number) => g.points.filter((p: Record<string, number>) => p.ampMv === a && p.sign === s);
      expect(at(300, 1).every((p: { verdict: string }) => p.verdict === 'fitted')).toBe(true);
      expect(at(300, -1).every((p: { verdict: string }) => p.verdict === 'fitted')).toBe(true);
      const r = at(10, 1);
      expect(r.filter((p: { verdict: string }) => p.verdict === 'refused:turned').length).toBe(5);
      // Falling at 0.01 V the drain moves 'settled' to 'fitted' - both published, so the property holds - and
      // the fit then reads below VINF by the drain's slope: a bias, which B2.1/B3.1 bound, not a refusal.
      const f = at(10, -1).filter((p: { verdict: string }) => p.verdict === 'fitted');
      expect(f.length).toBe(6);
      for (const p of f) expect(p.fitV).toBeLessThan(g.vinfUv / 1e6);
    });
  });
});

describe('the firmware decides in float32: the app/firmware parity report', () => {
  // ⚠️ FOUND BY B2.4, REPORTED, NOT HIDDEN. Estimate.h ocvExtrapolate is float32: v0*v2 - v1^2 (about 160 V^2,
  // float ulp 1.5e-5) over a few-mV denominator carries ~1 mV of rounding, and whether the compiler fuses a
  // multiply changes it. Where a fit lies within that of V2 the firmware's wrong-side test is decided by
  // rounding. Each triple is judged under the three float32 orders a compiler may emit (plain; fused
  // v0*v2 - (v1*v1); fused (v0*v2) - v1*v1), computed in double (a product of two floats is exact there, and one
  // rounding to float reproduces the float operation). The same classification runs in C++ in the firmware's
  // test/ocvwindows_vectors.cpp and pins the same sets. The app's verdicts (double) are not changed by this.
  //
  // ⚠️ "UNDECIDABLE" IS ABOUT HOST BUILDS, NOT THE BOARD. The board's compiler emits one order: order 2, fused
  // (v0*v2) - v1*v1. The 0.34.0 ELF's ocvw::Windows::evaluate disassembles to `mul.s f0,f2,f3` (v0*v2) then
  // `msub.s f0,f1,f1` (minus v1^2, fused) then a correctly rounded software divide, and the board's own
  // published 10-07 fit is order 2 bit for bit (pinned below). Host test builds compile order 0 (x86) or order 1
  // (Apple clang), so only they can refuse a triple the board fits. BOARD_ORDER models the board itself.
  const BOARD_ORDER = 2;
  const f = Math.fround;
  // The raw formula under one order (est::ocvFormula: NaN under the floor), and est::ocvFormulaInBand.
  const rawF = (v0: number, v1: number, v2: number, mode: number) => {
    const den = f(f(v0 - 2 * v1) + v2);
    if (!(Math.abs(den) >= f(1e-4))) return NaN;
    const num = mode === 0 ? f(f(v0 * v2) - f(v1 * v1)) : mode === 1 ? f(v0 * v2 - f(v1 * v1)) : f(f(v0 * v2) - v1 * v1);
    return f(num / den);
  };
  const inBandF = (e: number) => Number.isFinite(e) && e >= f(10.5) && e <= f(13.5);
  const extF = (v0: number, v1: number, v2: number, mode: number) => {
    const e = rawF(v0, v1, v2, mode);
    return inBandF(e) ? e : v2;
  };
  // B3.6: `fit` is false when e is ocvExtrapolate's V2 fallback; the board (OcvWindows.h evaluate) and the
  // app (boardVerdict) refuse that as 'band', checked last so no other word moves.
  const wordF = (v0: number, v1: number, v2: number, e: number, fit = true) => {
    const d1 = f(v1 - v0);
    const d2 = f(v2 - v1);
    if (Math.abs(d1) < f(0.004) && Math.abs(d2) < f(0.004)) {
      const same = d1 === 0 || d2 === 0 || (d1 > 0) === (d2 > 0);
      if (same && Math.abs(d2) <= f(Math.abs(d1) + f(0.0005))) return 'settled';
      return same ? 'refused:speeding-up' : 'refused:turned';
    }
    if (!(e > 10 && e < 14)) return 'refused:band';
    if (Math.abs(d1) < f(0.004)) return 'refused:first-step';
    if ((d1 > 0) !== (d2 > 0)) return 'refused:turned';
    if (!(f(Math.abs(d2) / Math.abs(d1)) < f(0.70))) return 'refused:not-slowing';
    if (!(d1 > 0 ? e >= v2 : e <= v2)) return 'refused:wrong-side';
    if (!fit) return 'refused:band';
    return 'fitted';
  };
  const wordAt = (v: number[], m: number) => wordF(v[0], v[1], v[2], extF(v[0], v[1], v[2], m), inBandF(rawF(v[0], v[1], v[2], m)));
  const judge = (v: number[], app: string) => {
    const ws = [0, 1, 2].map((m) => wordAt(v, m));
    if (new Set(ws).size > 1) return { kind: 'undecidable', word: null };
    return { kind: ws[0] === app ? 'agree' : 'disagree', word: ws[0] };
  };
  const meanF = (sumMv: number, n: number) => f(sumMv / (n * 1000));

  const boardWordOf = (v: number[]) => wordAt(v, BOARD_ORDER);

  it('the board\'s order is pinned by its own output: the published 10-07 fit is order 2 bit for bit', () => {
    const b = WINDOWS.boardReadings.find((x: { epoch: number }) => x.epoch === 1791338120);
    expect([b.method, b.verdict, b.voltsF32]).toEqual([1, 'fitted', '0x414bc305']);
    const v = [b.v0F32, b.v1F32, b.v2F32].map(fromF32hex);
    const pub = fromF32hex(b.voltsF32);
    expect(extF(v[0], v[1], v[2], BOARD_ORDER)).toBe(pub);
    expect(extF(v[0], v[1], v[2], 0)).toBe(fromF32hex('0x414bc8a4'));   // plain: not what the board sent
    expect(extF(v[0], v[1], v[2], 1)).toBe(fromF32hex('0x414bc4f6'));   // fused v0*v2 - (v1*v1): not either
  });

  it('on the BOARD\'s order all 96 real triples get the app\'s word (96/96, zero board/app mismatches)', () => {
    const mism: number[] = [];
    const tally: Record<string, number> = {};
    for (const r of STRETCHES.rows as { q0: number; n: number[]; sumMv: number[]; verdict: string }[]) {
      const w = boardWordOf(r.sumMv.map((s, i) => meanF(s, r.n[i])));
      tally[w] = (tally[w] ?? 0) + 1;
      if (w !== r.verdict) mism.push(r.q0);
    }
    expect(mism).toEqual([]);
    expect(tally).toEqual({ 'refused:not-slowing': 61, 'refused:first-step': 12, 'refused:speeding-up': 8,
      'refused:turned': 3, settled: 10, fitted: 2 });
  });

  it('host portability: 95 real triples decided identically by every float32 order; 1 is not, and the board fits it', () => {
    const j = STRETCHES.rows.map((r: { q0: number; n: number[]; sumMv: number[]; verdict: string }) =>
      ({ q0: r.q0, ...judge(r.sumMv.map((s, i) => meanF(s, r.n[i])), r.verdict) }));
    expect(j.filter((x: { kind: string }) => x.kind === 'agree')).toHaveLength(95);
    expect(j.filter((x: { kind: string }) => x.kind === 'disagree')).toEqual([]);
    // 10-02 04:50Z: d1 +17.76 mV, d2 +0.56 mV, so the exact fit is V2 + 0.018 mV, inside float32's ~1 mV.
    // Order 2 (the board) gives V2 + 0.39 mV and fits it, as the app does; orders 0 and 1 give V2 - 0.03 and
    // V2 - 0.40 mV and refuse it as wrong-side, so x86 and Apple-clang HOST builds refuse it. The board does not.
    expect(j.filter((x: { kind: string }) => x.kind === 'undecidable').map((x: { q0: number }) => x.q0)).toEqual([1790916617]);
    const r = STRETCHES.rows.find((x: { q0: number }) => x.q0 === 1790916617);
    expect((ocvExtrapolate(...(r.v as [number, number, number])) - r.v[2]) * 1000).toBeCloseTo(0.018, 3);
    const v = r.sumMv.map((s: number, i: number) => meanF(s, r.n[i]));
    expect((extF(v[0], v[1], v[2], BOARD_ORDER) - v[2]) * 1000).toBeCloseTo(0.391, 2);
    expect(boardWordOf(v)).toBe('fitted');
    expect([0, 1].map((m) => wordAt(v, m))).toEqual(['refused:wrong-side', 'refused:wrong-side']);
  });

  it('the board\'s 12 readings and the 20 refused triples: every one decided identically, and so on the board\'s order', () => {
    for (const b of WINDOWS.boardReadings) {
      expect(judge([b.v0F32, b.v1F32, b.v2F32].map(fromF32hex), b.verdict).kind).toBe('agree');
      expect(boardWordOf([b.v0F32, b.v1F32, b.v2F32].map(fromF32hex))).toBe(b.verdict);
    }
    for (const r of WINDOWS.refused) {
      const v = r.sumMv.map((s: number, i: number) => meanF(s, r.n[i]));
      expect(judge(v, r.verdict).kind).toBe('agree');
      expect(boardWordOf(v)).toBe(r.verdict);
    }
  });

  it('the drain grid in float32: 8 undecidable, 2 refused by every order, the property fails once (group 30/1/76); on the board\'s order 5 refused that the app fits', () => {
    const g = WINDOWS.drain;
    const und: string[] = [];
    const dis: string[] = [];
    const groups = new Map<string, { x: number; refused: boolean }[]>();
    const boardDis: string[] = [];
    const undOnBoard: string[] = [];
    const boardGroups = new Map<string, { x: number; refused: boolean; id: string }[]>();
    for (const p of g.points) {
      const v: number[] = [];
      for (const [a, b] of [[300, 1500], [1500, 2700], [2700, 3900]]) {
        let s = 0;
        for (let t = a; t < b; t++) {
          s += f(g.vinfUv / 1e6 - p.sign * (p.ampMv / 1000) * Math.exp(-t / g.tauS)
            - (p.slopeDeciMvPerPct / 10 / 1000) * 100 * ((p.drainMa / 1000) * t / 3600) / p.capacityAh);
        }
        v.push(f(s / (b - a)));
      }
      const key = `${p.ampMv}/${p.sign}/${p.slopeDeciMvPerPct}`;
      const id = `${key}/${p.drainMa}/${p.capacityAh}`;
      const bw = boardWordOf(v);
      if (bw !== p.verdict) boardDis.push(id);
      boardGroups.set(key, [...(boardGroups.get(key) ?? []), { x: p.drainMa / p.capacityAh, refused: bw.startsWith('refused'), id }]);
      const jj = judge(v, p.verdict);
      if (jj.kind === 'undecidable') { und.push(id); undOnBoard.push(`${id} ${bw}`); continue; }
      if (jj.kind === 'disagree') dis.push(id);
      groups.set(key, [...(groups.get(key) ?? []), { x: p.drainMa / p.capacityAh, refused: jj.word!.startsWith('refused') }]);
    }
    expect(und).toEqual(['30/1/76/100/50', '30/1/76/300/35', '30/1/105/50/35', '30/1/105/50/100', '30/1/105/300/35',
      '30/1/105/300/100', '10/-1/76/300/50', '10/-1/105/100/35']);
    expect(dis).toEqual(['30/1/76/300/100', '30/1/105/300/50']);
    const violations: string[] = [];
    for (const [k, ps] of groups) {
      let refusedYet = false;
      for (const q of [...ps].sort((a, b) => a.x - b.x)) {
        if (refusedYet && !q.refused) violations.push(k);
        refusedYet = refusedYet || q.refused;
      }
    }
    expect(violations).toEqual(['30/1/76']);

    // ON THE BOARD'S ORDER (SYNTHETIC; no real triple involved - the 96 agree above). The 8 host-undecidable
    // points are decided: 5 fitted as the app, 3 refused wrong-side (the fit lands 0.18-0.95 mV below V2 on a
    // rising curve whose exact fit is 0.0002-1.04 mV above it). With the 2 every order refuses, the board
    // refuses 5 drain points the app fits, all on the rising A = 30 mV shape and all in the safe direction
    // (refused, never published), and more-drain-only-refuses fails on the board in groups 30/1/76 and 30/1/105.
    expect(undOnBoard).toEqual(['30/1/76/100/50 fitted', '30/1/76/300/35 refused:wrong-side',
      '30/1/105/50/35 refused:wrong-side', '30/1/105/50/100 fitted', '30/1/105/300/35 refused:wrong-side',
      '30/1/105/300/100 fitted', '10/-1/76/300/50 fitted', '10/-1/105/100/35 fitted']);
    expect(boardDis).toEqual(['30/1/76/300/35', '30/1/76/300/100', '30/1/105/50/35', '30/1/105/300/35', '30/1/105/300/50']);
    for (const id of boardDis) {
      const p = g.points.find((q: Record<string, number>) => `${q.ampMv}/${q.sign}/${q.slopeDeciMvPerPct}/${q.drainMa}/${q.capacityAh}` === id);
      expect(p.verdict).toBe('fitted');   // the board never publishes what the app refuses
    }
    const boardViolations: string[] = [];
    for (const ps of boardGroups.values()) {
      let refusedYet = false;
      for (const q of [...ps].sort((a, b) => a.x - b.x)) {
        if (refusedYet && !q.refused) boardViolations.push(q.id);
        refusedYet = refusedYet || q.refused;
      }
    }
    expect(boardViolations).toEqual(['30/1/76/300/50', '30/1/105/100/50', '30/1/105/100/35', '30/1/105/300/100']);
  });
});

describe('crankRVectors: the app\'s and the board\'s crank resistance on real records', () => {
  const fx = loadFixture(FIXTURE);
  const bySeq = new Map(fx.cranks.map((c) => [c.seq, c]));
  const app = (c: { vRestUv: number; vMinUv: number; iAtVminMa: number }) =>
    internalResistance({ vRest: c.vRestUv / 1e6, vMin: c.vMinUv / 1e6, iPeak: c.iAtVminMa / 1000, iAtVmin: c.iAtVminMa / 1000 });

  it('the canonical integers are the fixture\'s crank rows', () => {
    for (const c of [...CRANK.dip, ...CRANK.preCurrent]) {
      const f = bySeq.get(c.seq)!;
      expect(c.vRestUv).toBe(Math.round(f.vRest * 1e6));
      expect(c.vMinUv).toBe(Math.round(f.vMin * 1e6));
      expect(c.iAtVminMa).toBe(Math.round(f.iAtVmin! * 1000));
      expect(c.rIntUohm).toBe(f.rInt == null ? null : Math.round(f.rInt * 1e6));
    }
    expect(CRANK.dip.map((c: { seq: number }) => c.seq)).toEqual(Array.from({ length: 60 }, (_, k) => k + 1));
  });

  it('#1-60 (before 0.31, dI from zero on both sides): the app\'s R is the board\'s arithmetic, and the stored r_int within one wire quantum', () => {
    let worst = 0;
    for (const c of CRANK.dip) {
      const r = app(c)!;
      expect(r).not.toBeNull();
      expect(Math.abs(r / c.rAppOhm - 1)).toBeLessThan(1e-12);
      const d = Math.abs(c.rIntUohm - r * 1e6);
      worst = Math.max(worst, d);
      expect(d).toBeLessThanOrEqual(1);      // r_int travels as whole micro-ohms
      expect(Math.abs(c.rIntUohm / 1e6 / r - 1)).toBeLessThan(2e-4);
    }
    expect(worst).toBeCloseTo(0.4957, 3);    // in-sample: the board rounds to the nearest micro-ohm
  });

  it('0.31.x (29 records): the board\'s r_int over the app\'s R minus one IS the pre-crank current term, within 0.05 %', () => {
    expect(CRANK.preCurrent).toHaveLength(29);
    let worst = 0;
    for (const c of CRANK.preCurrent) {
      const r = app(c)!;
      const preA = c.sumIda / c.take / 10;
      expect(c.take).toBe(Math.floor(c.prePoints / 4));
      const term = Math.abs(c.iAtVminMa / 1000) / Math.abs(c.iAtVminMa / 1000 - preA) - 1;
      const stored = c.rIntUohm / 1e6 / r - 1;
      worst = Math.max(worst, Math.abs(stored - term));
      expect(Math.abs(stored - term)).toBeLessThanOrEqual(5e-4);
      expect(term).toBeGreaterThan(0.001);   // every one drew current before the crank: the term is real
    }
    expect(worst).toBeLessThan(1e-4);        // in-sample: 0.0087 percentage points at worst
  });

  it('named: #40, the back-to-back pair #43/#44, and #61 with its 976 pre-trigger points', () => {
    expect(CRANK.named.single).toBe(40);
    expect(CRANK.named.pair).toEqual([43, 44]);
    expect(bySeq.get(43)!.ctx.pairId).toBe(43);
    expect(bySeq.get(44)!.ctx.pairId).toBe(43);
    const w = CRANK.named.post031;
    const p = CRANK.preCurrent.find((c: { seq: number }) => c.seq === w.seq);
    expect([w.prePoints, w.vMv.length, w.iDa.length]).toEqual([976, 976, 976]);
    expect(w.vMv.slice(0, p.take).reduce((s: number, x: number) => s + x, 0)).toBe(p.sumVmv);
    expect(w.iDa.slice(0, p.take).reduce((s: number, x: number) => s + x, 0)).toBe(p.sumIda);
    // The board's v_rest is the mean voltage of that same quarter (float sums on the board: within 0.05 mV).
    expect(Math.abs(p.sumVmv / p.take / 1000 - p.vRestUv / 1e6)).toBeLessThan(5e-5);
    // The pair: the same battery minutes apart - the app's two figures, for the record.
    const [a, b] = CRANK.named.pair.map((s: number) => app(CRANK.dip.find((c: { seq: number }) => c.seq === s))!);
    expect(Math.abs(a / b - 1)).toBeCloseTo(0.00321, 4);
  });
});

describe('tempStuckVectors: the real 10-18 freeze and the natural runs', () => {
  const fx = loadFixture(FIXTURE);
  const asApp = (rows: { t: number; count: number | null; mv: number }[]): TempRow[] =>
    rows.map((r) => ({ epoch_s: r.t, temp_c: r.count == null ? null : tempFrom16(r.count), volts: r.mv / 1000 }));
  /** frozenRunAround (the crank check's engine rule) on the rows up to and including each row, at that row: what the app knew then. */
  const firstFlag = (rows: TempRow[]) => {
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].temp_c == null) continue;
      if (frozenRunAround(rows.slice(0, i + 1), rows[i].epoch_s, rows[i].temp_c!)) return rows[i].epoch_s;
    }
    return null;
  };
  /** As firstFlag, with ocvTempValid (B1.6: either rule, engine or >= FROZEN_PARKED_RUN_S parked) - the OCV / SoC path's verdict. */
  const firstOcvFlag = (rows: TempRow[]) => {
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].temp_c == null) continue;
      if (!ocvTempValid({ tempC: rows[i].temp_c, atS: rows[i].epoch_s, rows: rows.slice(0, i + 1) }).valid) return rows[i].epoch_s;
    }
    return null;
  };

  it('the rows are the fixture\'s kept rows (true clock, temperature as logged)', () => {
    const kept = new Map(fx.samples.filter((s) => (s.dq & (32 | 64)) === 0).map((s) => [s.epoch_s, s]));
    for (const r of [...TEMP.freeze.rows, ...TEMP.natural.flatMap((n: { rows: unknown[] }) => n.rows)]) {
      const s = kept.get(r.t)!;
      expect([s.board_epoch_s, s.temp_raw == null ? null : Math.round(s.temp_raw * 16), Math.round(s.volts! * 1000)])
        .toEqual([r.tBoard, r.count, r.mv]);
    }
  });

  it('the sequence holds what the review saw: 44 nulls, the 41.25 C read, then 0x13A0 (count 314)', () => {
    const rows = TEMP.freeze.rows as { t: number; count: number | null }[];
    const lead = rows.filter((r) => r.t < TEMP.freeze.freezeStartT);
    expect(lead.filter((r) => r.count == null)).toHaveLength(44);
    expect(lead.filter((r) => r.count === 660)).toHaveLength(1);       // 41.25 C x 16
    expect(rows.filter((r) => r.t >= TEMP.freeze.freezeStartT).every((r) => r.count === 314 || r.count == null)).toBe(true);
    expect(0x13a0 >> 4).toBe(314);
  });

  it('the app\'s crank check (engine rule) flags only after FROZEN_RUN_MIN_S of the run, at the pinned row, never before', () => {
    const t = firstFlag(asApp(TEMP.freeze.rows));
    expect(t).toBe(TEMP.freeze.appFlagT);
    expect(t! - TEMP.freeze.freezeStartT).toBeGreaterThanOrEqual(FROZEN_RUN_MIN_S);
    expect((t! - TEMP.freeze.freezeStartT) / 60).toBeCloseTo(317.17, 1);   // it needs a drive: 10 min of engine
  });

  it('...and the firmware\'s own rule (pinned here, asserted in tempstuck_vectors.cpp) withholds earlier than the crank check: 3 h parked', () => {
    expect((TEMP.freeze.firmwareTripT - TEMP.freeze.freezeStartT) / 60).toBeCloseTo(180.17, 1);
    expect(TEMP.freeze.firmwareTripT).toBeLessThan(TEMP.freeze.appFlagT);
  });

  it('the app\'s OCV / SoC path (ocvTempValid, parked rule included; B1.6) flags 10 s before the firmware trips (in-sample pin)', () => {
    // IN-SAMPLE REGRESSION PIN on the one real freeze, not evidence of timing in general. The parked rule
    // needs FROZEN_PARKED_RUN_S of one value; the firmware's TEMP_STUCK needs 3 h of identical reads. On
    // this sequence the app's rule is satisfied one 10 s row before the firmware's, so the phone stops
    // converting at the stuck value no later than the board would flag it.
    const rows = asApp(TEMP.freeze.rows);
    const t = firstOcvFlag(rows);
    expect(FROZEN_PARKED_RUN_S).toBe(3 * 3600);
    expect(t).toBe(TEMP.freeze.firmwareTripT - 10);
    expect(t! - TEMP.freeze.freezeStartT).toBeGreaterThanOrEqual(FROZEN_PARKED_RUN_S);
    expect(t!).toBeLessThan(TEMP.freeze.appFlagT);
    // Never before: no row earlier than t is refused by it.
    expect(firstOcvFlag(rows.filter((r) => r.epoch_s < t!))).toBeNull();
  });

  it('B3.1 carried item: the OCV path refuses the freeze no later than the firmware trips, and frozenRuns finds no run in the natural sequences (in-sample pin)', () => {
    // IN-SAMPLE REGRESSION PIN on the one real freeze and the two longest natural runs before it, not
    // evidence about other sensors. After B1.6 the OCV-path validity (ocvTempValid over frozenRuns, the
    // parked rule) is the stricter of the app's two checks: its first refused row is at or before the
    // firmware's own TEMP_STUCK trip, while the crank check's engine rule (FROZEN_RUN_MIN_S plus 10 min of
    // engine) waits for a drive.
    const rows = asApp(TEMP.freeze.rows);
    const t = firstOcvFlag(rows);
    expect(t).not.toBeNull();
    expect(t!).toBeLessThanOrEqual(TEMP.freeze.firmwareTripT);
    expect(t).toBe(1792332757);
    // The whole freeze sequence holds exactly one run, from the freeze's first row (the sequence runs on
    // past the crank check's flag, so by its end the run qualifies by the engine rule too).
    const fr = frozenRuns(rows);
    expect(fr.map((r) => r.fromS)).toEqual([TEMP.freeze.freezeStartT]);
    // Cut at the firmware trip, the run is already there - by the parked rule alone.
    const early = frozenRuns(rows.filter((r) => r.epoch_s <= TEMP.freeze.firmwareTripT));
    expect(early.map((r) => [r.fromS, r.rule])).toEqual([[TEMP.freeze.freezeStartT, 'parked']]);
    // No run, by either rule, anywhere in the natural sequences.
    for (const n of TEMP.natural) expect([n.id, frozenRuns(asApp(n.rows))]).toEqual([n.id, []]);
  });

  it('neither natural run is flagged by the app, at any row, by either rule', () => {
    expect(TEMP.natural.map((n: { id: string; watchedS: number; engineS: number }) => [n.id, n.watchedS, n.engineS]))
      .toEqual([['longest-watched', 960, 0], ['longest-engine', 70, 70]]);
    for (const n of TEMP.natural) expect(firstFlag(asApp(n.rows))).toBeNull();
    for (const n of TEMP.natural) expect(firstOcvFlag(asApp(n.rows))).toBeNull();
  });
});

describe('railSliceVectors: true 10-18 02:56:30-02:58:30Z', () => {
  const fx = loadFixture(FIXTURE);
  const RAIL_BIT = 4;
  const rows = RAIL.rows as { t: number; tBoard: number; mv: number; da: number; dq: number }[];

  it('the rows are every fixture row in the slice', () => {
    const want = fx.samples.filter((s) => s.epoch_s >= 1792292190 && s.epoch_s <= 1792292310)
      .sort((a, b) => a.epoch_s - b.epoch_s)
      .map((s) => ({ t: s.epoch_s, tBoard: s.board_epoch_s, mv: Math.round(s.volts! * 1000), da: Math.round(s.amps! * 10), dq: s.dq }));
    expect(rows).toEqual(want);
    expect(rows).toHaveLength(11);
  });

  it('the plan 4.2 RAIL rule (|I| >= 0.95 full scale, not a crank) flags exactly the RAIL-bit rows: the two +1200 A rows', () => {
    const rule = rows.filter((r) => Math.abs(r.da / 10) >= 0.95 * RAIL.fullScaleA && !(r.da < 0 && r.mv < 10500));
    expect(rule.map((r) => r.t)).toEqual(rows.filter((r) => r.dq & RAIL_BIT).map((r) => r.t));
    expect(rule.map((r) => r.da)).toEqual([12000, 12000]);
  });

  it('every row carries a bit whose 4.2 purposes include charge, so a policy-honouring integrator counts 0 A.s', () => {
    const chargeBits = Object.values(RAIL.policy as Record<string, { bit: number; excludedFrom: string[] }>)
      .filter((p) => p.bit != null && p.excludedFrom.includes('charge')).reduce((m, p) => m | p.bit, 0);
    const counted = rows.filter((r) => (r.dq & chargeBits) === 0);
    expect(counted).toEqual([]);
    const as = counted.reduce((s, r, k) => (k ? s + ((r.da + counted[k - 1].da) / 20) * (r.t - counted[k - 1].t) : s), 0);
    expect(as).toBe(0);
  });

  it('trips.deriveTrips finds no trip in the slice, so it integrates 0 A.s (NOT evidence that rail rows are excluded)', () => {
    // ⚠️ VACUOUS AS AN EXCLUSION TEST: the slice holds no charging run (the rail rows sit at rest voltage), so
    // deriveTrips opens no trip and would report 0 A.s even if it counted rail rows. It pins only that no trip
    // appears. The real acceptance - 0 A.s in the coulomb counter - is the stepSoc it.todo below (B3.2).
    const trips = deriveTrips('441d644f733a', rows.map((r) => ({ epoch_s: r.t, volts: r.mv / 1000, amps: r.da / 10, temp_c: null, soc: null })), []);
    expect(trips).toEqual([]);
    expect(trips.reduce((s, t) => s + t.chargeAs + t.dischargeAs, 0)).toBe(0);
  });

  const dq = path.join(__dirname, '..', 'src', 'domain', 'dataQuality.ts');
  (fs.existsSync(dq) ? it : it.skip)('the policy copied from plan 4.2 matches src/domain/dataQuality.ts (B1.3) once it exists', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('../src/domain/dataQuality');
    const policy = mod.DQ_POLICY as Record<string, { bit: number; excludedFrom?: string[]; purposes?: string[] }>;
    for (const [k, p] of Object.entries(RAIL.policy as Record<string, { bit?: number; excludedFrom?: string[] }>)) {
      if (p.bit == null) continue;
      expect(policy[k].bit).toBe(p.bit);
      expect([...(policy[k].excludedFrom ?? policy[k].purposes ?? [])].sort()).toEqual([...p.excludedFrom!].sort());
    }
  });

  // B3.2: the phone's SOC-7 count (socEstimation PhoneCount) takes the plan 4.2 'charge' verdict per sample
  // (SocStepInput.chargeExcluded, which the store sets from the live annotations) and refuses on its own any
  // sample the current guard refuses (plausibility.ts, B4.7's rules). Over the slice it adds 0 A.s: the two
  // +1200 A rows are refused by the guard alone, and the rest by their 'charge'-purpose bits.
  it('socEstimation.stepSoc: the phone count adds 0 A.s over the rail slice (B3.2; in-sample regression pin)', () => {
    const chargeBits = Object.values(RAIL.policy as Record<string, { bit: number; excludedFrom: string[] }>)
      .filter((p) => p.bit != null && p.excludedFrom.includes('charge')).reduce((m, p) => m | p.bit, 0);
    const anchoredCount = (soc: number) => ({
      ...emptyPhoneCount(), soc, anchored: true, anchorKind: 'rested12h' as const, anchorEpochS: rows[0].t - 3600,
      anchorParkedS: 43200, anchorTempC: 20, anchorTempValid: true, anchorVoltsCalibrated: false, anchorVolts: 12.65, anchorSoc: soc,
    });
    const run = (excludedFor: (r: (typeof rows)[number]) => boolean) => {
      let s: SocState = { ...initialSocState(0.8, 0.9, true), count: anchoredCount(0.8) };
      for (let k = 1; k < rows.length; k++) {
        const r = rows[k - 1];
        s = stepSoc(s, {
          volts: r.mv / 1000, amps: r.da / 10, tempC: 20, tempValid: true, dtSeconds: rows[k].t - r.t, chemistry: Chemistry.Flooded,
          capacityAh: 50, counterCapacityAh: 50, chargeExcluded: excludedFor(r), shuntMicroOhm: null, nowS: r.t,
        });
      }
      return s.count!;
    };
    const honoured = run((r) => (r.dq & chargeBits) !== 0);
    expect(honoured.soc).toBe(0.8);
    expect(honoured.chargeAh + honoured.dischargeAh).toBe(0);
    expect(honoured.refusedS).toBe(rows[rows.length - 1].t - rows[0].t);
    // The guard alone (no annotation): the two +1200 A rows add nothing; the boot-burst rows' -0.1..-0.3 A
    // are real-looking current and are integrated (their exclusion is the annotation's job).
    const guardOnly = run(() => false);
    expect(guardOnly.chargeAh).toBe(0);
    expect(guardOnly.dischargeAh).toBeGreaterThan(0);
    expect(guardOnly.dischargeAh).toBeLessThan(0.01);
    expect(guardOnly.refusedS).toBe((rows[1].t - rows[0].t) + (rows[3].t - rows[2].t));
    // And the counterfactual the old todo described: with no guard (a row the guard accepted) the +1200 A
    // row alone would add 1200 A x 9 s = 3.0 Ah.
    expect(1200 * (rows[1].t - rows[0].t) / 3600).toBeCloseTo(3.0, 1);
  });
});

describe('the shared verdict words are the app\'s own', () => {
  it('every verdict in the files is one boardVerdict can return', () => {
    const words = new Set(['fitted', 'settled', ...['turned', 'speeding-up', 'first-step', 'not-slowing', 'wrong-side', 'band']
      .map((w) => `refused:${w}`)]);
    for (const v of [...STRETCHES.rows, ...WINDOWS.refused, ...WINDOWS.boardReadings, ...WINDOWS.drain.points]) {
      expect(words.has(v.verdict)).toBe(true);
    }
    expect(FORMATS.windows).toBe(WINDOWS.format);
    expect(ocvExtrapolate(12.3151, 12.2712, 12.255)).toBeLessThan(12.255);
  });
});
