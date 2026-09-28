/**
 * The OCV extrapolators, against a real relaxation.
 *
 * The fixture is the Millennium Falcon's rest of 2026-09-27 — engine off at
 * 18:48, 137 minutes of logged samples, the board cooling 51 °C to 38 °C
 * through it. It is here rather than synthesised because the whole question is
 * whether these models describe a real lead-acid battery, and a curve generated
 * from one of the models would answer that by construction.
 */
import {
  ocvEstimates, aitken, powerLaw, stretched, singleExponential, at25C,
  OCV_TARGET_MINUTES, type RestPoint,
} from '../src/domain/ocvFit';
import raw from './fixtures/rest20260927.json';

const REST: RestPoint[] = (raw as number[][]).map(([t, volts, tempC]) => ({ t, volts, tempC }));
const upTo = (m: number) => REST.filter((p) => p.t <= m);
const actualAt = (m: number) => {
  const near = REST.filter((p) => Math.abs(p.t - m) < 2);
  return near.reduce((s, p) => s + p.volts, 0) / near.length;
};
const by = (id: string, rest = REST) => ocvEstimates(rest).find((e) => e.id === id)!;

describe('the fixture is the real thing', () => {
  it('is a post-charge relaxation that is still falling at the end', () => {
    expect(REST.length).toBeGreaterThan(200);
    expect(REST[REST.length - 1].t).toBeGreaterThan(130);
    expect(actualAt(137)).toBeLessThan(actualAt(65));
  });

  it('cools by more than 10 C, which is why correcting matters', () => {
    // ⚠️ PEAK TO FINAL, NOT FIRST TO FINAL. The board keeps heating for a
    // minute or two after the engine stops - the regulators are still warm and
    // the airflow has gone - so the first sample is not the hottest. Anchoring
    // on REST[0] understates the swing by about 5 C.
    const peak = Math.max(...REST.map((p) => p.tempC!));
    expect(peak - REST[REST.length - 1].tempC!).toBeGreaterThan(10);
  });
});

describe('the CDR method, and why it reads high', () => {
  it('reproduces the number the board reported that evening', () => {
    // The board showed 12.276 V on the Live diagnostics screen.
    expect(aitken(upTo(65), false)!).toBeCloseTo(12.276, 3);
  });

  it('the battery falls THROUGH its answer well before 12 hours', () => {
    // ⚠️ THE COMPLAINT, AS A TEST. It claims to predict the 12-hour rested
    // voltage; the battery was already below it after about 78 minutes.
    const claimed = aitken(upTo(65), false)!;
    expect(actualAt(100)).toBeLessThan(claimed);
    expect(actualAt(137)).toBeLessThan(claimed);
  });

  it('refuses a fit that sits above its own windows', () => {
    // Windows at 45/65/85/105 min on this curve produce 12.3705 V - higher
    // than every window it was built from. That is the vanishing second
    // difference, and it gets MORE likely the longer the battery rests.
    const late = REST.filter((p) => p.t >= 45).map((p) => ({ ...p, t: p.t - 40 }));
    const v = aitken(late, false);
    if (v != null) expect(v).toBeLessThanOrEqual(12.32);
  });
});

describe('the single-exponential assumption is wrong, measurably', () => {
  it('fits several times worse than the alternatives', () => {
    const e = singleExponential(upTo(65))!;
    const p = powerLaw(upTo(65))!;
    const s = stretched(upTo(65))!;
    expect(e.rmsMv).toBeGreaterThan(2 * p.rmsMv);
    expect(e.rmsMv).toBeGreaterThan(2 * s.rmsMv);
    expect(p.rmsMv).toBeLessThan(1.5);          // sub-millivolt on 60 min of data
  });
});

describe('predicting out of sample', () => {
  it('the power law beats the CDR method at 137 minutes', () => {
    // Fit on the first 65 minutes only; score against what actually happened
    // at 137. Both are compared on the 25 C-corrected curve, because that is
    // the quantity they all claim to estimate.
    const truth25 = (() => {
      const near = REST.filter((p) => Math.abs(p.t - 136.5) < 2);
      return near.reduce((s, p) => s + at25C(p), 0) / near.length;
    })();
    const p = powerLaw(upTo(65))!;
    const pred = p.vInf + p.a * Math.pow(136.5, -p.shape);
    const cdr = aitken(upTo(65), true)!;
    expect(Math.abs(pred - truth25)).toBeLessThan(Math.abs(cdr - truth25));
  });
});

describe('the comparison the screen renders', () => {
  it('offers every method as the same quantity - the 12 hour OCV', () => {
    expect(OCV_TARGET_MINUTES).toBe(720);
    const all = ocvEstimates(upTo(65));
    expect(all.map((e) => e.id)).toEqual([
      'cdr-aitken-raw', 'cdr-aitken-25c', 'power-25c',
      'stretched-25c', 'exp-25c', 'measured-12h',
    ]);
  });

  it('withholds a method until it has the rest it needs', () => {
    // ⚠️ null, NOT A NUMBER FROM TOO LITTLE DATA. Ten minutes into a rest the
    // CDR windows do not exist, and a value invented from the first window
    // would be the confident-wrong-number this whole comparison exists to
    // expose in the method that already ships.
    const early = ocvEstimates(upTo(10));
    expect(by('cdr-aitken-raw', upTo(10)).volts).toBeNull();
    expect(early.find((e) => e.id === 'measured-12h')!.volts).toBeNull();
  });

  it('never claims a measured 12-hour reading from a 137-minute rest', () => {
    expect(by('measured-12h').volts).toBeNull();
  });

  it('gives the fitted methods a residual so a reader can rank them', () => {
    expect(by('power-25c').fitRmsMv).toBeGreaterThan(0);
    expect(by('exp-25c').fitRmsMv).toBeGreaterThan(0);
    // Aitken has no residual - it interpolates three points exactly.
    expect(by('cdr-aitken-raw').fitRmsMv).toBeUndefined();
  });
});

describe('finding the rest in a plain sample series', () => {
  const { currentRest } = require('../src/domain/ocvFit');
  const s = (epoch_s: number, volts: number) => ({ epoch_s, volts, temp_c: 25 });

  it('starts where the alternator lets go, not where the log starts', () => {
    const rest = currentRest([
      s(1000, 12.2), s(1010, 14.1), s(1020, 14.0),   // a drive
      s(1030, 12.7), s(1040, 12.6), s(1050, 12.55),  // then rest
    ]);
    expect(rest).toHaveLength(3);
    expect(rest[0].t).toBe(0);
    expect(rest[0].volts).toBe(12.7);
  });

  it('returns nothing while the engine is still running', () => {
    expect(currentRest([s(1000, 12.2), s(1010, 14.1)])).toEqual([]);
  });

  it('takes the LAST rest, not the first', () => {
    // Two drives in the series; only the current rest may be fitted, or the
    // fit spans a drive and t=0 lands hours before the battery was disturbed.
    const rest = currentRest([
      s(1000, 12.6), s(1010, 14.0), s(1020, 12.5),
      s(1030, 14.0), s(1040, 12.4), s(1050, 12.39),
    ]);
    expect(rest).toHaveLength(2);
    expect(rest[0].volts).toBe(12.4);
  });

  it('is unbothered by rows arriving out of order', () => {
    const rest = currentRest([s(1040, 12.4), s(1010, 14.0), s(1050, 12.39)]);
    expect(rest.map((r: any) => r.volts)).toEqual([12.4, 12.39]);
  });
});

describe('every rest in the history, for the scoreboard', () => {
  const { allRests } = require('../src/domain/ocvFit');
  const s = (epoch_s: number, volts: number) => ({ epoch_s, volts, temp_c: 25 });
  const run = (from: number, n: number, volts: number, step = 60) =>
    Array.from({ length: n }, (_, i) => s(from + i * step, volts));

  it('splits a series on every drive', () => {
    const series = [
      ...run(0, 40, 12.5),        // rest 1, 39 min
      ...run(3000, 5, 14.0),      // a drive
      ...run(4000, 40, 12.4),     // rest 2
    ];
    const rests = allRests(series);
    expect(rests).toHaveLength(2);
    expect(rests[0].startedAt).toBe(0);
    expect(rests[1].startedAt).toBe(4000);
  });

  it('drops a rest too short for any method to answer', () => {
    // ⚠️ A ROW WITH NO ANSWERABLE METHOD IS NOISE IN THE SCOREBOARD, and the
    // scoreboard's whole job is ranking methods against each other.
    expect(allRests([...run(0, 5, 12.5)])).toHaveLength(0);
  });

  it('keeps the real 137-minute rest', () => {
    const series = REST.map((p) => ({
      epoch_s: Math.round(p.t * 60), volts: p.volts, temp_c: p.tempC,
    }));
    const rests = allRests(series);
    expect(rests).toHaveLength(1);
    expect(rests[0].points[rests[0].points.length - 1].t).toBeGreaterThan(130);
  });

  it('scores nothing when no rest reached 12 hours', () => {
    const series = REST.map((p) => ({
      epoch_s: Math.round(p.t * 60), volts: p.volts, temp_c: p.tempC,
    }));
    const est = ocvEstimates(allRests(series)[0].points);
    expect(est.find((e) => e.id === 'measured-12h')!.volts).toBeNull();
  });
});
