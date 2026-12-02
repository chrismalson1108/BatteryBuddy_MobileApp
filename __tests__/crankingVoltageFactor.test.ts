/**
 * E46 D1: the health factor "Cranking voltage" judges the SUSTAINED voltage, by isWeakCrank, as the start's own
 * Weak / Normal pill does - never the instantaneous vMin.
 *
 * Why (crankQuality.ts's header, and the real-data table in __tests__/crankingFactorRealData.test.ts): the 9.6 V floor
 * is a sustained criterion, and locked-rotor inrush takes every healthy car below it for about 16 ms. The factor
 * compared the worst vMin, so every vehicle showed "Health evidence: 1 item to review" under a healthy status - Luke
 * v2.2's crank #24 (1c8f5733cfae) dipped to 7.669 V while averaging 10.80 V.
 *
 * Synthetic fixtures throughout (the arithmetic is the subject); the real rows are the opt-in test above.
 */
import fs from 'fs';
import path from 'path';
import { Chemistry, type WaveformPoint } from '../src/device/contract';
import {
  CRANKING_NOT_JUDGED, cdrTempFactor, computeSoh, expectedNewResistance, type GradedCrank,
} from '../src/domain/estimation';
import { CRANK_FLOOR_V } from '../src/domain/chemistry';
import { crankQuality, crankVerdict, isWeakCrank, INRUSH_MS, type CrankVerdict } from '../src/domain/crankQuality';
import { factorMark } from '../src/domain/vehicleView';

const T0 = 1_790_000_000;
const NOW = T0 + 12 * 86400;
const DIP_V = 7.65;
/** 1c8f5733cfae #13's flags: capture rev 4, LOST_LOG2 class 13 - partly recorded (partlyRecorded.test.ts). */
const PARTLY = 0xd44e;

/** Ten rested, measurement-grade starts whose inrush dips to 7.65 V (uiFixesB54's D5 fixture). */
function starts(): GradedCrank[] {
  const r = (expectedNewResistance(640) / 0.64) * cdrTempFactor(30);
  return Array.from({ length: 10 }, (_, i) => ({
    seq: 10 - i, uptimeMs: 0, epochS: T0 + (10 - i) * 86400, vRest: 12.6, vMin: DIP_V, iPeak: -800,
    iAtVmin: -(12.6 - DIP_V) / r, durationMs: 600, rInt: r, ccaEst: 0, tempC: 30, sampleCount: 0, flags: 0x04,
    bucketMs: null, prePoints: 0, vMax: null, iMax: null, tVminMs: 0, tIpeakMs: 0, tRecoverMs: null, tCatchMs: 600,
    restClass: 'rested' as const, captureRev: 3,
  }));
}

/** A start's trace: rest before the trigger, the inrush dip to 7.65 V for 16 ms, then `sustained` while cranking. */
function trace(sustained: number): WaveformPoint[] {
  const pts: WaveformPoint[] = [];
  for (let t = -40; t < 0; t += 2) pts.push({ tMs: t, volts: 12.6, amps: -1 });
  for (let t = 0; t < 16; t += 2) pts.push({ tMs: t, volts: DIP_V, amps: -800 });
  for (let t = 16; t < INRUSH_MS; t += 2) pts.push({ tMs: t, volts: (DIP_V + sustained) / 2, amps: -400 });
  for (let t = INRUSH_MS; t < 600; t += 2) pts.push({ tMs: t, volts: sustained, amps: -150 });
  for (let t = 600; t < 700; t += 2) pts.push({ tMs: t, volts: 13.9, amps: 30 });
  return pts;
}

const factorOf = (s: ReturnType<typeof computeSoh>) => s.factors.find((f) => f.label === 'Cranking voltage')!;
const grade = (verdictOf?: (c: GradedCrank) => CrankVerdict | null | undefined) =>
  computeSoh({ cranks: starts(), ratedCca: 640, chemistry: Chemistry.Flooded, now: NOW, crankVerdictOf: verdictOf });

describe('the synthetic traces mean what they say', () => {
  it('a 7.65 V inrush dip with 10.80 V sustained: crankQuality reads 10.80 V, isWeakCrank says not weak', () => {
    const [c] = starts();
    expect(c.vMin).toBeLessThan(CRANK_FLOOR_V);
    expect(crankQuality(c, trace(10.8)).sustained).toBeCloseTo(10.8, 6);
    expect(isWeakCrank(c, trace(10.8))).toBe(false);
    expect(isWeakCrank(c, trace(9.2))).toBe(true);
  });
  it('crankVerdict is isWeakCrank plus the number it decided on; no verdict, no number', () => {
    const [c] = starts();
    expect(crankVerdict(c, trace(10.8))).toEqual({ weak: false, sustained: expect.closeTo(10.8, 6) });
    expect(crankVerdict(c, trace(9.2))).toEqual({ weak: true, sustained: expect.closeTo(9.2, 6) });
    expect(crankVerdict(c, null)).toEqual({ weak: null, sustained: null });
    // Partly recorded (flags 0xd44e, LOST_LOG2 class 13: 1c8f5733cfae #13's stamp): isWeakCrank refuses, so no
    // sustained figure either.
    const partly = { ...c, flags: PARTLY };
    expect(isWeakCrank(partly, trace(10.8))).toBeNull();
    expect(crankVerdict(partly, trace(10.8))).toEqual({ weak: null, sustained: null });
  });
});

describe('computeSoh\'s "Cranking voltage" factor', () => {
  it('a deep inrush dip with a healthy sustained voltage: no warning', () => {
    const s = grade((c) => crankVerdict(c, trace(10.8)));
    expect(s.band).not.toBe('unknown');
    const f = factorOf(s);
    expect(f.value).toBe('weakest start averaged 10.80 V once the starter was turning');
    expect(f.state).toBeUndefined();
    expect(factorMark(f)).toEqual({ text: 'ok', tone: 'good' });
    // The instant dip appears nowhere in it.
    expect(f.value).not.toMatch(/7\.65|dips|below/);
  });

  it('a genuinely weak sustained voltage: a warning, with the sustained figure and the floor', () => {
    const f = factorOf(grade((c) => crankVerdict(c, trace(9.2))));
    expect(f.value).toBe(`weakest start averaged 9.20 V once the starter was turning — below the ${CRANK_FLOOR_V} V floor`);
    expect(f.state).toBe('warn');
    expect(factorMark(f)).toEqual({ text: 'check', tone: 'watch' });
  });

  it('one weak start among healthy ones warns, and quotes the lowest sustained voltage', () => {
    const f = factorOf(grade((c) => crankVerdict(c, trace(c.seq === 7 ? 9.4 : 11.2))));
    expect(f.value).toBe(`weakest start averaged 9.40 V once the starter was turning — below the ${CRANK_FLOOR_V} V floor`);
    expect(factorMark(f).text).toBe('check');
  });

  it('the warning is isWeakCrank\'s, not a second comparison: 9.61 V sustained is not weak, 9.59 V is', () => {
    // (A mean of many 9.6 V points can land a hair under 9.6 in floating point, so the edge itself is not pinned.)
    expect(factorMark(factorOf(grade((c) => crankVerdict(c, trace(CRANK_FLOOR_V + 0.01))))).text).toBe('ok');
    expect(factorMark(factorOf(grade((c) => crankVerdict(c, trace(CRANK_FLOOR_V - 0.01))))).text).toBe('check');
  });

  it('no verdict on any start (no stored trace, or no verdicts passed): "not judged", as context - never vMin', () => {
    for (const s of [grade(), grade(() => undefined), grade((c) => crankVerdict(c, null))]) {
      const f = factorOf(s);
      expect(f.value).toBe(CRANKING_NOT_JUDGED);
      expect(f.state).toBe('context');
      expect(factorMark(f)).toEqual({ text: 'context', tone: 'neutral' });
    }
  });

  it('a start without a verdict is left out, not counted as weak or as fine, and the value says how many were judged', () => {
    // Only start 3 has a trace, and it is healthy; the other nine have none.
    const healthy = factorOf(grade((c) => (c.seq === 3 ? crankVerdict(c, trace(10.9)) : crankVerdict(c, null))));
    expect(healthy.value).toBe('weakest start averaged 10.90 V once the starter was turning (1 of 10 starts had a full trace)');
    expect(healthy.state).toBeUndefined();
    // A partly recorded start's tail can read anything; it gives no verdict and so moves nothing.
    const partly = factorOf(grade((c) => (c.seq === 3
      ? crankVerdict({ ...c, flags: PARTLY }, trace(8.0)) : crankVerdict(c, trace(10.9)))));
    expect(partly.value).toBe('weakest start averaged 10.90 V once the starter was turning (9 of 10 starts had a full trace)');
    // Every start judged: no count.
    expect(factorOf(grade((c) => crankVerdict(c, trace(10.9)))).value).not.toMatch(/of 10 starts/);
  });

  it('the factor changes no figure: health, band and every other factor are the same with or without verdicts', () => {
    const a = grade();
    const b = grade((c) => crankVerdict(c, trace(9.2)));
    expect(b.soh).toBe(a.soh);
    expect(b.band).toBe(a.band);
    expect(b.q).toEqual(a.q);
    const others = (s: typeof a) => s.factors.filter((f) => f.label !== 'Cranking voltage');
    expect(others(b)).toEqual(others(a));
    expect(factorOf(b).impact).toBe(0);
  });
});

test('[source-text] sohEstimation.ts compares no minimum voltage against CRANK_FLOOR_V', () => {
  // weakVerdictOneDefinition.test.ts looks for the bare identifier `vMin`; the factor's `worstVMin` slipped past it.
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'domain', 'sohEstimation.ts'), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  expect(code).not.toMatch(/[vV]Min\w*[^\n]{0,40}<[^\n]{0,20}CRANK_FLOOR_V|CRANK_FLOOR_V[^\n]{0,20}>[^\n]{0,40}[vV]Min/);
  expect(code).toMatch(/crankVerdictOf/);
});
