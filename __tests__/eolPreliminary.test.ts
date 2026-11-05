/**
 * OPEN_WORK E19: where a battery stands against the replace line, and its resistance trend so far. Never a date.
 */
import { Chemistry } from '../src/device/contract';
import { eolAboutText, eolHeading, eolStrengthText, eolTrendText, preliminaryEol, resistanceTrendSoFar } from '../src/domain/eolPreliminary';
import type { GradedCrank } from '../src/domain/estimation';

const DAY = 86400;
const T0 = 1_790_000_000;
/** A start whose R25 comes out at rOhm at 25 C, with this much of the scatter a real one has. */
const start = (seq: number, day: number, rOhm: number, over: Partial<GradedCrank> = {}): GradedCrank => {
  const dV = rOhm * 850;
  return {
    seq, uptimeMs: 0, epochS: T0 + day * DAY, vRest: 12.6, vMin: 12.6 - dV, iPeak: -850, iAtVmin: -850, durationMs: 1100, rInt: rOhm, ccaEst: 400,
    tempC: 25, sampleCount: 4000, flags: 0, restClass: 'rested', captureRev: 4, ...over,
  } as unknown as GradedCrank;
};
const line = (over: Partial<Parameters<typeof preliminaryEol>[0]> = {}) => preliminaryEol({
  rNowOhm: 0.005434, rRef: null, ratedCca: 640, chemistry: Chemistry.Flooded, cranks: [], anchors: [], ...over,
})!;

describe('the replace line', () => {
  it('is 1 / 0.65 of what a new battery should read, with the rule of thumb\'s range around it', () => {
    const e = line();
    expect(e.rNewOhm * 1000).toBeCloseTo(3.544, 3);
    expect(e.rLineOhm * 1000).toBeCloseTo(5.452, 3);
    expect(e.rLineLoOhm! * 1000).toBeCloseTo(4.543, 3);
    expect(e.rLineHiOhm! * 1000).toBeCloseTo(6.490, 3);
    expect(e.lineCca).toBeCloseTo(416, 5);
    expect(e.impliedCca).toBeCloseTo(417.4, 1);
  });
  it('a measured baseline sets it, with no rule-of-thumb range', () => {
    const e = line({ rRef: 0.0035 });
    expect(e.rNewOhm).toBeCloseTo(0.0035, 8);
    expect(e.rLineOhm).toBeCloseTo(0.0035 / 0.65, 8);
    expect(e.rLineLoOhm).toBeNull();
    expect(e.rLineHiOhm).toBeNull();
    expect(eolAboutText(e)).toContain('own measured baseline');
  });
  it('is "at" within the measurement\'s 5 %, and past or below outside it', () => {
    expect(line({ rNowOhm: 0.00545 }).position).toBe('at');
    expect(line({ rNowOhm: 0.00545 * 1.04 }).position).toBe('at');
    expect(line({ rNowOhm: 0.00545 * 1.07 }).position).toBe('past');
    expect(line({ rNowOhm: 0.00545 * 0.96 }).position).toBe('at');
    expect(line({ rNowOhm: 0.004 }).position).toBe('below');
    expect(eolHeading(line({ rNowOhm: 0.00545 }))).toBe('At the replace line');
    expect(eolHeading(line({ rNowOhm: 0.006 }))).toBe('Past the replace line');
    expect(eolHeading(line({ rNowOhm: 0.004 }))).toBe('27 % below the replace line');
  });
  it('a headline whose precision straddles the line is at it, wherever its median falls', () => {
    expect(line({ rNowOhm: 0.0045 }).position).toBe('below');
    expect(line({ rNowOhm: 0.0045, band: 'threshold' }).position).toBe('at');
  });
  it('has no card without a resistance, or with nothing to compare it to', () => {
    expect(preliminaryEol({ rNowOhm: null, rRef: null, ratedCca: 640, chemistry: Chemistry.Flooded, cranks: [], anchors: [] })).toBeNull();
    expect(preliminaryEol({ rNowOhm: 0, rRef: null, ratedCca: 640, chemistry: Chemistry.Flooded, cranks: [], anchors: [] })).toBeNull();
    expect(preliminaryEol({ rNowOhm: 0.005, rRef: null, ratedCca: null, chemistry: Chemistry.Flooded, cranks: [], anchors: [] })).toBeNull();
  });
  it('says the numbers plainly, and leaves the CCA out with no rating', () => {
    expect(eolStrengthText(line())).toBe('Now 5.43 mΩ. Replace at 5.45 mΩ. It cranks like about 417 CCA. The line is 416 CCA, 65 % of its 640 rating.');
    expect(eolStrengthText(line({ ratedCca: null, rRef: 0.0035 }))).toMatch(/^Now 5\.43 mΩ\. Replace at 5\.38 mΩ\.$/);
    expect(eolAboutText(line())).toContain('only 65 % of its rated cranking amps, about 1.54 times');
    expect(eolAboutText(line())).toContain('anywhere from 4.54 to 6.49 mΩ');
  });
});

describe('the trend so far', () => {
  const noise = [0.4, -0.3, 0.1, -0.5, 0.2, 0.3, -0.2, 0.0, -0.4, 0.5, -0.1, 0.2, -0.3, 0.1, 0.4, -0.2];
  const days = (ratePerYr: number, step = 3, over: Partial<GradedCrank> = {}) => noise.map((n, i) => {
    const day = i * step;
    return start(i + 1, day, 0.0054 * Math.exp((ratePerYr * day) / 365) * (1 + n / 100), over);
  });
  it('finds a real rise, with a range that excludes zero', () => {
    const t = resistanceTrendSoFar(days(0.8), Chemistry.Flooded, [])!;
    expect(t.slopePctPerYr).toBeGreaterThan(50);
    expect(t.slopePctPerYr).toBeLessThan(110);
    expect(t.lo).toBeGreaterThan(0);
    expect(t.spanDays).toBe(45);
    expect(t.nStarts).toBe(16);
    expect(eolTrendText(t)).toContain('Over weeks that can be the season rather than wear.');
    expect(eolTrendText(t)).not.toMatch(/It is rising/);
  });
  it('a flat battery\'s range includes zero, and says so', () => {
    const t = resistanceTrendSoFar(days(0), Chemistry.Flooded, [])!;
    expect(t.lo).toBeLessThan(0);
    expect(t.hi).toBeGreaterThan(0);
    expect(eolTrendText(t)).toMatch(/^No clear change in resistance yet: somewhere between -\d+ and \+\d+ % a year, from 16 starts over 45 days\./);
  });
  it('a start nobody could classify is not counted as a restart', () => {
    // Rested starts read 3 % higher. Early ones lose their class on a phone that has pruned the log around them.
    const classed = noise.map((n, i) => {
      const rested = i % 2 === 0;
      return start(i + 1, i * 3, 0.0054 * (rested ? 1.03 : 1) * (1 + n / 200), { restClass: rested ? 'rested' : 'restart' } as any);
    });
    const pruned = classed.map((c, i) => (i < 8 ? { ...c, restClass: 'unknown' } : c)) as GradedCrank[];
    const full = resistanceTrendSoFar(classed, Chemistry.Flooded, [])!;
    const phone = resistanceTrendSoFar(pruned, Chemistry.Flooded, [])!;
    expect(full.lo).toBeLessThan(0);
    expect(full.hi).toBeGreaterThan(0);
    expect(phone.lo).toBeLessThan(0);
    expect(phone.hi).toBeGreaterThan(0);
  });
  it('a capture change is a step, not wear', () => {
    const stepped = noise.map((n, i) => {
      const day = i * 3;
      const later = i >= 8;
      return start(i + 1, day, 0.0054 * (later ? 1.05 : 1) * (1 + n / 100), { captureRev: later ? 4 : 2 } as any);
    });
    const t = resistanceTrendSoFar(stepped, Chemistry.Flooded, [])!;
    expect(t.lo).toBeLessThan(0);
    expect(t.hi).toBeGreaterThan(0);
  });
  it('a calibration change is a step too: flat resistance across one is no rise', () => {
    const boundaryDay = 24;
    const stepped = noise.map((n, i) => {
      const day = i * 3;
      return start(i + 1, day, 0.0054 * (day >= boundaryDay ? 1.06 : 1) * (1 + n / 100));
    });
    const blind = resistanceTrendSoFar(stepped, Chemistry.Flooded, [])!;
    expect(blind.lo).toBeGreaterThan(0);
    const split = resistanceTrendSoFar(stepped, Chemistry.Flooded, [], [T0 + boundaryDay * DAY - 1])!;
    expect(split.lo).toBeLessThan(0);
    expect(split.hi).toBeGreaterThan(0);
  });
  it('reads the same in every time zone', () => {
    const before = process.env.TZ;
    try {
      process.env.TZ = 'America/Chicago';
      const chicago = resistanceTrendSoFar(days(0.3), Chemistry.Flooded, []);
      process.env.TZ = 'Asia/Tokyo';
      const tokyo = resistanceTrendSoFar(days(0.3), Chemistry.Flooded, []);
      expect(tokyo).toEqual(chicago);
    } finally { process.env.TZ = before; }
  });
  it('same-day starts count once toward the days, but all toward the starts', () => {
    const twice = [...days(0), ...days(0).map((c) => ({ ...c, seq: c.seq + 100, epochS: c.epochS! + 600 }))];
    const t = resistanceTrendSoFar(twice as GradedCrank[], Chemistry.Flooded, [])!;
    expect(t.nStarts).toBe(32);
    const one = resistanceTrendSoFar(days(0), Chemistry.Flooded, [])!;
    expect(t.slopePctPerYr).toBeCloseTo(one.slopePctPerYr, 6);
  });
  it('refuses a start the gate refuses', () => {
    const refused = days(0).map((c, i) => (i < 4 ? { ...c, flags: 8 } : c));
    expect(resistanceTrendSoFar(refused as GradedCrank[], Chemistry.Flooded, [])!.nStarts).toBe(12);
  });
  it('gives no trend on too few days or too short a span', () => {
    expect(resistanceTrendSoFar(days(0).slice(0, 7), Chemistry.Flooded, [])).toBeNull();
    expect(resistanceTrendSoFar(days(0, 0.5), Chemistry.Flooded, [])).toBeNull();
    expect(eolTrendText(null)).toContain('Not enough starts for a trend yet.');
  });
  it('states the date\'s requirement unless a date is published, and never gives a date itself', () => {
    const t = resistanceTrendSoFar(days(0.8), Chemistry.Flooded, [])!;
    expect(eolTrendText(t)).toContain('A replacement date takes 20 days of overnight starts over 90 days.');
    expect(eolTrendText(t, true)).not.toContain('replacement date');
    expect(eolTrendText(t)).not.toMatch(/month/i);
    expect(eolHeading(line({ cranks: days(0.8) }))).not.toMatch(/month/i);
  });
});
