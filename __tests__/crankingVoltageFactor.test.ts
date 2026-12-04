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
  CRANKING_NOT_JUDGED, cdrTempFactor, computeSoh, expectedNewResistance, HEADLINE_WINDOW_DAYS, measurementRefusal, type GradedCrank,
} from '../src/domain/estimation';
import { CFlag } from '../src/device/contract';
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
    expect(f.value).toBe(`weakest start in the last ${HEADLINE_WINDOW_DAYS} days averaged 10.80 V once the starter was turning`);
    expect(f.state).toBeUndefined();
    expect(factorMark(f)).toEqual({ text: 'ok', tone: 'good' });
    // The instant dip appears nowhere in it.
    expect(f.value).not.toMatch(/7\.65|dips|below/);
  });

  it('a genuinely weak sustained voltage: a warning, with the sustained figure and the floor', () => {
    const f = factorOf(grade((c) => crankVerdict(c, trace(9.2))));
    expect(f.value).toBe(`weakest start in the last ${HEADLINE_WINDOW_DAYS} days averaged 9.20 V once the starter was turning — below the ${CRANK_FLOOR_V} V floor`);
    expect(f.state).toBe('warn');
    expect(factorMark(f)).toEqual({ text: 'check', tone: 'watch' });
  });

  it('one weak start among healthy ones warns, and quotes the lowest sustained voltage', () => {
    const f = factorOf(grade((c) => crankVerdict(c, trace(c.seq === 7 ? 9.4 : 11.2))));
    expect(f.value).toBe(`weakest start in the last ${HEADLINE_WINDOW_DAYS} days averaged 9.40 V once the starter was turning — below the ${CRANK_FLOOR_V} V floor`);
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
    expect(healthy.value).toBe(`weakest start in the last ${HEADLINE_WINDOW_DAYS} days averaged 10.90 V once the starter was turning (1 of 10 starts in the last ${HEADLINE_WINDOW_DAYS} days had a full trace)`);
    expect(healthy.state).toBeUndefined();
    // A partly recorded start's tail can read anything; it gives no verdict and so moves nothing.
    const partly = factorOf(grade((c) => (c.seq === 3
      ? crankVerdict({ ...c, flags: PARTLY }, trace(8.0)) : crankVerdict(c, trace(10.9)))));
    expect(partly.value).toBe(`weakest start in the last ${HEADLINE_WINDOW_DAYS} days averaged 10.90 V once the starter was turning (9 of 10 starts in the last ${HEADLINE_WINDOW_DAYS} days had a full trace)`);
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

/*
 * E46 D1 review: the factor judges every start of the last HEADLINE_WINDOW_DAYS that the caller hands computeSoh, not
 * only the headline's. The headline keeps measurement-grade rested starts, which leaves out exactly the mornings a weak
 * battery fails on - judged over the headline, each case below read "ok" at 10.80 V beside the start's own Weak pill.
 */
describe('the factor judges the starts the headline leaves out', () => {
  const NEWEST = 11;
  /** The ten healthy rested starts at 10.80 V, plus a newer start sustaining only 9.00 V, changed by `over`. */
  const withNewest = (over: Partial<GradedCrank>) => {
    const base = starts();
    const newest: GradedCrank = { ...base[0], ...over, seq: NEWEST, epochS: T0 + 11 * 86400 };
    return { newest, base, cranks: [newest, ...base] };
  };
  const waveOf = (c: GradedCrank) => trace(c.seq === NEWEST ? 9.0 : 10.8);
  const gradeAll = (cranks: GradedCrank[], wave = waveOf) => computeSoh({
    cranks, ratedCca: 640, chemistry: Chemistry.Flooded, now: NOW, crankVerdictOf: (c) => crankVerdict(c, wave(c)),
  });
  const WEAK_9 = `weakest start in the last ${HEADLINE_WINDOW_DAYS} days averaged 9.00 V once the starter was turning — below the ${CRANK_FLOOR_V} V floor`;

  it.each([
    ['too cold (-5 °C)', { tempC: -5 }, 'too-cold'],
    ['under the SOC gate (rested at 12.0 V)', { vRest: 12.0 }, 'below-soc-gate'],
  ] as const)('a weak start %s: "check", quoting its 9.00 V, though the health figure refuses it', (_n, over, reason) => {
    const { newest, base, cranks } = withNewest(over);
    // The scenario is what it says: the health figure refuses the start, and its own pill calls it Weak.
    expect(measurementRefusal(newest, Chemistry.Flooded, null)?.reason).toBe(reason);
    expect(isWeakCrank(newest, waveOf(newest))).toBe(true);
    const s = gradeAll(cranks);
    expect(s.subsets.rested.seqs).not.toContain(NEWEST);
    expect(s.soh).toBe(gradeAll(base).soh);
    const f = factorOf(s);
    expect(f.value).toBe(WEAK_9);
    expect(factorMark(f)).toEqual({ text: 'check', tone: 'watch' });
  });

  it('a weak restart (within 8 h of a drive): "check", quoting its 9.00 V, though the headline takes rested starts only', () => {
    const { newest, cranks } = withNewest({ restClass: 'restart' });
    expect(measurementRefusal(newest, Chemistry.Flooded, null)).toBeNull();
    expect(isWeakCrank(newest, waveOf(newest))).toBe(true);
    const s = gradeAll(cranks);
    expect(s.headlineSet).toBe('rested');
    expect(s.subsets.rested.seqs).not.toContain(NEWEST);
    const f = factorOf(s);
    expect(f.value).toBe(WEAK_9);
    expect(factorMark(f).text).toBe('check');
  });

  it('a no-start and a record that is not a start are left out: their own pills speak for them', () => {
    // NO_START: the engine never caught, and the screen says "No start", not Weak. notAStart: the current read into
    // the battery, and the pill says "Not a start". Neither is judged, nor counted in "n of m".
    for (const over of [{ flags: 0x04 | CFlag.NO_START }, { iAtVmin: 50, iPeak: 50 }]) {
      const f = factorOf(gradeAll(withNewest(over).cranks));
      expect(f.value).toBe(`weakest start in the last ${HEADLINE_WINDOW_DAYS} days averaged 10.80 V once the starter was turning`);
      expect(factorMark(f).text).toBe('ok');
    }
  });

  it('the window is the one the value names: a weak start older than that is not judged', () => {
    const base = starts();
    const old: GradedCrank = { ...base[0], seq: NEWEST, epochS: NOW - (HEADLINE_WINDOW_DAYS + 1) * 86400 };
    const f = factorOf(gradeAll([...base, old]));
    expect(f.value).toBe(`weakest start in the last ${HEADLINE_WINDOW_DAYS} days averaged 10.80 V once the starter was turning`);
  });
});

/*
 * E46 D1 review: a v1 record has no tVminMs and no tCatchMs (contract.ts), so crankQuality averages from 50 ms after
 * the trigger to the end of the trace, alternator charge included (441d645096ae #1: 11.54 V that way, 10.76 V before
 * the current turned to charge). crankVerdict gives it no verdict.
 */
describe('a record with no phase timing is not judged', () => {
  /** Cranks at 9.3 V from the trigger to 1000 ms, then the alternator at 13.9 V to 1400 ms. */
  const v1Trace = (): WaveformPoint[] => {
    const pts: WaveformPoint[] = [];
    for (let t = -40; t < 0; t += 2) pts.push({ tMs: t, volts: 12.6, amps: -1 });
    for (let t = 0; t < 16; t += 2) pts.push({ tMs: t, volts: DIP_V, amps: -800 });
    for (let t = 16; t < 1000; t += 2) pts.push({ tMs: t, volts: 9.3, amps: -150 });
    for (let t = 1000; t < 1400; t += 2) pts.push({ tMs: t, volts: 13.9, amps: 30 });
    return pts;
  };
  const v1 = () => starts().map((c) => ({ ...c, tVminMs: null, tCatchMs: null }));

  it('the window would take in the alternator: isWeakCrank reads 9.3 V cranking as not weak', () => {
    // Why the guard exists: the averaged figure is pulled over the floor by the charge after the catch.
    const [c] = v1();
    expect(crankQuality(c, v1Trace()).sustained!).toBeGreaterThan(CRANK_FLOOR_V);
    expect(isWeakCrank(c, v1Trace())).toBe(false);
    expect(crankVerdict(c, v1Trace())).toEqual({ weak: null, sustained: null });
    expect(crankVerdict({ ...c, tVminMs: 0 }, v1Trace())).toEqual({ weak: null, sustained: null });
  });

  it('ten such starts: "not judged", as context - never "ok"', () => {
    const s = computeSoh({ cranks: v1(), ratedCca: 640, chemistry: Chemistry.Flooded, now: NOW,
      crankVerdictOf: (c) => crankVerdict(c, v1Trace()) });
    const f = factorOf(s);
    expect(f.value).toBe(CRANKING_NOT_JUDGED);
    expect(f.state).toBe('context');
    expect(factorMark(f).text).toBe('context');
  });
});

test('[source-text] sohEstimation.ts compares no minimum voltage against CRANK_FLOOR_V', () => {
  // weakVerdictOneDefinition.test.ts looks for the bare identifier `vMin`; the factor's `worstVMin` slipped past it.
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'domain', 'sohEstimation.ts'), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  expect(code).not.toMatch(/[vV]Min\w*[^\n]{0,40}<[^\n]{0,20}CRANK_FLOOR_V|CRANK_FLOOR_V[^\n]{0,20}>[^\n]{0,40}[vV]Min/);
  expect(code).toMatch(/crankVerdictOf/);
});
