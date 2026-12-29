/**
 * What a start's waveform says about the starter and the engine
 * (src/domain/startDiagnostics.ts), on the SAME four real stored starts the
 * firmware's test/crankdiag_vectors.cpp reads, and with the same faults injected.
 * The two implementations must give the same numbers: change them together.
 *
 * The waveforms are in __tests__/fixtures/starts/ (copied from the firmware
 * repo's test/fixtures): one row per stored point, `t_us, mv, da`. 733a #79 is
 * the +1200 A rail fault, which is not a start.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { WaveformPoint } from '../src/device/contract';
import { StartFlag, decodeDiag } from '../src/device/diag';
import { MIN_STROKES, analyseStart, crankingSpeed, startFindings, startReport } from '../src/domain/startDiagnostics';

function load(name: string, bucketMs: number): WaveformPoint[] {
  const rows = readFileSync(join(__dirname, 'fixtures', 'starts', name), 'utf8')
    .split(/\r?\n/).filter((l) => l && l[0] !== '#' && l[0] !== 't').map((l) => l.split(',').map(Number));
  const pre = rows.filter((r) => r[0] < 0).length;
  // As decodeWaveform builds them when it is given the record's bucketMs and prePoints.
  return rows.map((r, i) => ({ tMs: (i - pre) * bucketMs, volts: r[1] / 1000, amps: r[2] / 10 }));
}
const copy = (w: readonly WaveformPoint[]) => w.map((p) => ({ ...p }));
const START_75 = load('crank_733a_75.csv', 0.256);

describe('the four real starts: the numbers the monitor gets', () => {
  it('733a #75: one turn of the key, no restrike, no dropout, three strokes 122 ms apart', () => {
    const a = analyseStart(START_75);
    expect(a).toMatchObject({ valid: true, attempts: 1, restrikes: 0, dropouts: 0, dropoutsLookedFor: true, strokes: 3, flags: StartFlag.FEW_STROKES });
    expect(a.strokeMs).toBeCloseTo(122.0, 0);
    expect(a.inrushA).toBeCloseTo(820.1, 1);
    expect(Math.round(a.levelA)).toBe(196);
    expect(a.bars).toEqual([177, 100, 85]);
    expect(a.weakestPct).toBeNull();
  });

  it('733a #75: the marks, in time order, in whole milliseconds as the monitor counts them', () => {
    expect(analyseStart(START_75).marks.map((m) => `${m.kind}@${Math.trunc(m.tMs)}`))
      .toEqual(['inrush@-4', 'stroke@275', 'stroke@406', 'stroke@519', 'release@578']);
  });

  it('733a #1 and 7402 #9', () => {
    const a1 = analyseStart(load('crank_733a_1.csv', 0.256));
    expect(a1).toMatchObject({ attempts: 1, restrikes: 0, dropouts: 0, strokes: 2, flags: StartFlag.FEW_STROKES });
    expect(a1.strokeMs).toBeCloseTo(103.7, 0);
    const a9 = analyseStart(load('crank_7402_9.csv', 0.256));
    expect(a9).toMatchObject({ attempts: 1, restrikes: 0, dropouts: 0, strokes: 4 });
    expect(a9.strokeMs).toBeCloseTo(148.5, 0);
  });

  it('7402 #4 (1.024 ms a point): the key was turned twice, and dropouts were not looked for', () => {
    const a = analyseStart(load('crank_7402_4.csv', 1.024));
    expect(a).toMatchObject({ attempts: 2, restrikes: 0, strokes: 5, dropoutsLookedFor: false, flags: StartFlag.FEW_STROKES | StartFlag.NOT_RESOLVED });
    expect(a.strokeMs).toBeCloseTo(136.7, 0);
    const again = a.marks.filter((m) => m.kind === 'attempt');
    expect(again).toHaveLength(1);
    expect(again[0].tMs).toBeGreaterThan(1700);
  });

  it('733a #79, the +1200 A rail fault, and an empty waveform are not starts', () => {
    expect(analyseStart(load('crank_733a_79.csv', 2.048))).toMatchObject({ valid: false, marks: [] });
    expect(analyseStart([]).valid).toBe(false);
  });
});

describe('faults injected into real start #75 (no faulty start has been recorded)', () => {
  const pre = START_75.findIndex((p) => p.tMs >= 0);

  it('the starter circuit opens for 40 ms and closes again: one restrike, marked, one warning', () => {
    const w = copy(START_75);
    const a = pre + Math.round(200 / 0.256), b = pre + Math.round(240 / 0.256);
    for (let k = a; k < b; k++) w[k].amps = -25;
    for (let k = b; k < b + 117; k++) w[k].amps -= 300 * Math.exp((-(k - b) * 0.256) / 8);
    const r = analyseStart(w);
    expect(r).toMatchObject({ restrikes: 1, attempts: 1 });
    expect(r.flags & StartFlag.RESTRIKE).not.toBe(0);
    const marks = r.marks.filter((m) => m.kind === 'restrike');
    expect(marks).toHaveLength(1);
    expect(Math.abs(marks[0].tMs - 240)).toBeLessThan(3);
    const found = startFindings('Camry', r);
    expect(found.map((x) => x.kind)).toEqual(['starter_restrike']);
    expect(found[0]).toMatchObject({ severity: 'warn', title: 'Camry: the starter cut out and came back' });
    expect(found[0].body).toContain('once');
  });

  it('27 notches down to 40 %: 27 dropouts, 27 marks, one warning', () => {
    const w = copy(START_75);
    let made = 0;
    for (let t = 120; t < 520; t += 15) {
      const a = pre + Math.round(t / 0.256);
      for (let k = a; k < a + 2; k++) w[k].amps = Math.round(w[k].amps * 10 * 0.4) / 10;
      made++;
    }
    const r = analyseStart(w);
    expect(made).toBe(27);
    expect(r.dropouts).toBe(27);
    expect(r.flags & StartFlag.DROPOUTS).not.toBe(0);
    expect(r.marks.filter((m) => m.kind === 'dropout')).toHaveLength(27);
    expect(startFindings('Camry', r).map((x) => x.kind)).toEqual(['starter_dropout']);
  });

  it('the real start, untouched, raises nothing', () => {
    expect(startFindings('Camry', analyseStart(START_75))).toEqual([]);
  });
});

describe('cranking speed, compression and the report', () => {
  it('strokes a minute, and rpm only when the cylinders are known', () => {
    expect(crankingSpeed(120, 4)).toEqual({ strokesPerMin: 500, rpm: 250 });
    expect(crankingSpeed(120, 6)!.rpm).toBeCloseTo(166.67, 2);
    expect(crankingSpeed(120)!.rpm).toBeNull();
    expect(crankingSpeed(null)).toBeNull();
  });

  it('a normal start is too short to judge compression, and the report says so', () => {
    expect(MIN_STROKES).toBe(8);
    expect(startReport(analyseStart(START_75), 4)).toEqual([
      'One turn of the key.',
      'Starter circuit: closed once and stayed closed.',
      'Starter current dropouts: none.',
      'Cranking speed: 492 compression strokes a minute (about 246 rpm), from 3 strokes.',
      'Compression balance: not judged. 3 strokes seen, and 8 are needed: a normal start is too short.',
    ]);
  });

  it('the monitor\'s own frame for a start with one weak cylinder of four', () => {
    const un = (h: string) => new Uint8Array((h.match(/../g) ?? []).map((x) => parseInt(x, 16)));
    const start = decodeDiag(un('010f02010000040100020cb00434040c836434656364336466633561'
      + '02010000b0042d000e001637e6370c00000000001f0078009900ffff6901dc002b006f0000000000'
      + '030100004b000000fffffe33d0343c0000000000fc0c36012c01ffffe7ff0a00ff7ffeff1600a631' + 'c0c7')).start!;
    const found = startFindings('Camry', start);
    expect(found.map((x) => x.kind)).toEqual(['compression_uneven']);
    expect(found[0].body).toContain('every 4th');
    expect(found[0].body).toContain('48 % less');
    expect(startReport(start, 4)).toEqual([
      'One turn of the key.',
      'Starter circuit: closed once and stayed closed.',
      'Starter current dropouts: 2 (too few to call a fault).',
      'Cranking speed: 500 compression strokes a minute (about 250 rpm), from 12 strokes.',
      'Compression balance: the weakest stroke took 52 % of the usual effort, repeating every 4 strokes.',
    ]);
  });
});
