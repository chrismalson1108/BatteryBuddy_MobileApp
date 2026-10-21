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
  ocvEstimates, aitken, powerLaw, stretched, singleExponential, at25C, looksLikeRelaxation,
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
    // RE-PINNED 2026-10-01 (X-11 item 2): this was `if (v != null) expect(...)`,
    // which cannot fail. Run first and pinned to what the code does: the
    // windows are 12.2860 / 12.2774 / 12.2677, the second step is LARGER than
    // the first (k = 1.13, accelerating) and the raw formula gives 12.352 V,
    // above every window. Refused before (above-max bound) and after (not a
    // relaxation). Mutation tried: returning `v` unguarded makes this fail.
    expect(v).toBeNull();
  });
});

describe('aitken() uses exactly the firmware\'s looksLikeRelaxation', () => {
  // ⚠️ THE APP REFUSED EVERY RISING RELAXATION, INCLUDING THE CDR'S OWN WORKED
  // EXAMPLE (W2-004). The bound `v > max(V0, V1, V2)` is direction-blind: a
  // battery recovering after a crank or a discharge relaxes UPWARD and its
  // asymptote is above V2 by construction, so the firmware published the CDR
  // slide's 12.3128 V and the app's row showed a dash. The port below mirrors
  // OcvWindows.h looksLikeRelaxation: monotonic, first step >= 4 mV, decay
  // ratio < kMaxDecayRatio (0.70, X-10), asymptote on the travel side of V2,
  // plus Estimate.h's 10.5-13.5 V band and the app's own |v - V2| <= 0.5 V.
  // The monotonicity and decay checks are NEW for falling rests here, which
  // is a tightening. Vectors from firmware test/ocvwindows_vectors.cpp.
  const windows = (v0: number, v1: number, v2: number): RestPoint[] => [
    ...[6, 10, 15, 20, 24].map((t) => ({ t, volts: v0, tempC: null })),
    ...[26, 30, 35, 40, 44].map((t) => ({ t, volts: v1, tempC: null })),
    ...[46, 50, 55, 60, 64].map((t) => ({ t, volts: v2, tempC: null })),
  ];

  it('accepts the CDR slide\'s own rising example, 12.262 / 12.298 / 12.3085 -> 12.3128', () => {
    expect(aitken(windows(12.262, 12.298, 12.3085), false)!).toBeCloseTo(12.3128, 3);
  });
  it('accepts a second rising rest, 12.20 / 12.21 / 12.213 -> 12.2143', () => {
    expect(aitken(windows(12.20, 12.21, 12.213), false)!).toBeCloseTo(12.2143, 3);
  });
  it('still accepts the falling case it always did, 12.3151 / 12.2712 / 12.2550 -> 12.2455', () => {
    expect(aitken(windows(12.3151, 12.2712, 12.2550), false)!).toBeCloseTo(12.2455, 3);
  });
  it('refuses the 2026-09-26 overnight case: 12.1797 / 12.1781 / 12.1755 is not a relaxation', () => {
    // The firmware published 12.1871 V from this - 43.6 mV above its own 12-h
    // truth. First step 1.6 mV (noise) and accelerating: refused.
    expect(aitken(windows(12.1797, 12.1781, 12.1755), false)).toBeNull();
  });
  it('refuses a first step under 4 mV (kMinFirstStepV)', () => {
    expect(aitken(windows(12.300, 12.297, 12.296), false)).toBeNull();
    expect(looksLikeRelaxation(12.300, 12.297, 12.296, 12.2955)).toBe(false);
    expect(looksLikeRelaxation(12.300, 12.296, 12.295, 12.2947)).toBe(true);
  });
  it('refuses a non-monotone triple', () => {
    expect(aitken(windows(12.30, 12.25, 12.27), false)).toBeNull();
    expect(looksLikeRelaxation(12.30, 12.25, 12.27, 12.26)).toBe(false);
  });
  it('refuses a decay ratio at or above 0.70, which puts the asymptote arbitrarily far', () => {
    // Steps -40 mV then -29 mV: k = 0.725, refused. -40 then -27: 0.675,
    // accepted. (Not pinned AT 0.70: in binary 0.029/0.040 is not exactly
    // 0.725 either, and a boundary vector tests the FPU, not the rule.)
    expect(looksLikeRelaxation(12.300, 12.260, 12.231, 12.16)).toBe(false);
    expect(aitken(windows(12.300, 12.260, 12.231), false)).toBeNull();
    expect(looksLikeRelaxation(12.300, 12.260, 12.233, 12.1769)).toBe(true);
  });
  it('refuses a fit on the wrong side of V2 for its direction', () => {
    expect(looksLikeRelaxation(12.20, 12.21, 12.213, 12.212)).toBe(false);   // rising, fit below V2
    expect(looksLikeRelaxation(12.30, 12.27, 12.255, 12.256)).toBe(false);   // falling, fit above V2
    expect(looksLikeRelaxation(12.20, 12.21, 12.213, 12.2143)).toBe(true);
  });
  it('keeps the app\'s own 0.5 V bound and the 10.5-13.5 V band', () => {
    expect(looksLikeRelaxation(NaN, 12.21, 12.213, 12.2143)).toBe(false);
    // A geometric sequence whose asymptote is a volt away: k = 0.69 from a
    // 400 mV first step travels 0.6 V past V2 - refused by the app's bound
    // although the firmware's checks alone would pass it.
    expect(aitken(windows(11.60, 12.00, 12.276), false)).toBeNull();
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
      return near.reduce((s, p) => s + at25C(p)!, 0) / near.length;
    })();
    const p = powerLaw(upTo(65))!;
    const pred = p.vInf + p.a * Math.pow(136.5, -p.shape);
    const cdr = aitken(upTo(65), true)!;
    expect(Math.abs(pred - truth25)).toBeLessThan(Math.abs(cdr - truth25));
  });
});

describe('the comparison the screen renders', () => {
  it('offers every method as the same quantity - the 12 hour value - with a truth row in each space', () => {
    expect(OCV_TARGET_MINUTES).toBe(720);
    const all = ocvEstimates(upTo(65));
    // B3.1 (OCV-3): two truth rows replace one, raw and 25 °C, so no method is scored across spaces.
    expect(all.map((e) => e.id)).toEqual([
      'cdr-aitken-raw', 'cdr-aitken-25c', 'power-25c',
      'stretched-25c', 'exp-25c', 'measured-12h', 'measured-12h-25c',
    ]);
    expect(all.map((e) => [e.id, e.space, e.role])).toEqual([
      ['cdr-aitken-raw', 'raw', 'method'], ['cdr-aitken-25c', '25c', 'method'], ['power-25c', '25c', 'method'],
      ['stretched-25c', '25c', 'method'], ['exp-25c', '25c', 'method'],
      ['measured-12h', 'raw', 'truth'], ['measured-12h-25c', '25c', 'truth'],
    ]);
  });

  it('the Falcon golden values are unchanged (the fixture has no null temperature)', () => {
    // B3.1 changed only rows whose temperature is null or invalid; every row here has one.
    expect(REST.every((p) => p.tempC != null)).toBe(true);
    expect(by('cdr-aitken-raw', upTo(65)).volts!).toBeCloseTo(12.276, 3);
    expect(by('power-25c', upTo(65)).fitRmsMv!).toBeLessThan(1.5);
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
