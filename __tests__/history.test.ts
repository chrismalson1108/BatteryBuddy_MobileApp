/**
 * State of charge and state of health over time (src/domain/history.ts),
 * Chris 2026-10-20. Both are re-runs of figures the app already shows, so the
 * tests pin that: the health line ends on the headline, starts only where the
 * headline would have given a band, and the charge dots stay separate from
 * the board's count.
 */
import {
  computeSoh, HEADLINE_CRANK_WINDOW, MIN_CRANKS_FOR_A_BAND, displaySoh, impliedSocPct, internalResistance, isMeasurementGrade,
} from '../src/domain/estimation';
import { Chemistry, type CrankEvent } from '../src/device/contract';
import { socHistory, socHistoryCaption, sohHistory, sohHistoryCaption } from '../src/domain/history';
import { socFromOcv } from '../src/domain/chemistry';

const FX = require('./fixtures/cranks_2026-10-02.json').cranks as Array<{
  d: 'L' | 'F'; seq: number; e: number; vr: number; vm: number; ip: number; iv: number | null; t: number | null; f: number;
}>;
const toCrank = (c: (typeof FX)[number]): CrankEvent => ({
  seq: c.seq, epochS: c.e, uptimeMs: 0, vRest: c.vr, vMin: c.vm, iPeak: c.ip, durationMs: 1000, rInt: 0.006,
  ccaEst: 0, tempC: c.t, sampleCount: 4000, flags: c.f, bucketMs: 0.256, prePoints: 0, vMax: c.vr,
  iMax: 0, iAtVmin: c.iv ?? c.ip, tVminMs: 0, tIpeakMs: 0, tRecoverMs: 0, tCatchMs: 300,
} as unknown as CrankEvent);
const luke = FX.filter((c) => c.d === 'L').map(toCrank);
const input = { cranks: luke, ratedCca: 625, chemistry: Chemistry.Flooded, baselineResistance: null, installedAt: 1685638800 };

describe('sohHistory on Lukesmobile\'s real cranks (2026-09-29..10-02)', () => {
  const series = sohHistory(input);

  test('ends on the headline: the newest point is computeSoh over the same cranks', () => {
    const headline = computeSoh({ ...input, now: 1790917000 });
    const last = series[series.length - 1];
    expect(displaySoh(headline)).not.toBeNull();
    expect(last.soh).toBeCloseTo(headline.soh, 12);
    expect(last.sohArrhenius).toBeCloseTo(headline.sohByArrhenius!, 12);
    expect(last.band).toBe(headline.band);
  });

  test('one point per usable crank from the MIN_CRANKS_FOR_A_BAND-th on, oldest first', () => {
    const usable = luke.filter((c) => isMeasurementGrade(c, Chemistry.Flooded) && internalResistance(c) != null);
    expect(series).toHaveLength(usable.length - (MIN_CRANKS_FOR_A_BAND - 1));
    for (let i = 1; i < series.length; i++) expect(series[i].t).toBeGreaterThanOrEqual(series[i - 1].t);
    expect(series.every((p) => p.band !== 'unknown')).toBe(true);
    expect(series[0].cranksUsed).toBe(MIN_CRANKS_FOR_A_BAND);
    expect(Math.max(...series.map((p) => p.cranksUsed))).toBeLessThanOrEqual(10);
  });

  test('refused and undated cranks never make a point', () => {
    const noTime = { ...luke[0], seq: 999, epochS: null } as CrankEvent;
    const flat = { ...luke[0], seq: 998, epochS: luke[0].epochS! + 60, iPeak: -10, iAtVmin: -10 } as CrankEvent;
    expect(sohHistory({ ...input, cranks: [...luke, noTime, flat] })).toEqual(series);
  });

  test('under the band minimum there is no line at all', () => {
    const usable = luke.filter((c) => isMeasurementGrade(c, Chemistry.Flooded));
    expect(sohHistory({ ...input, cranks: usable.slice(0, MIN_CRANKS_FOR_A_BAND - 1) })).toEqual([]);
  });

  test('every point is computeSoh over the headline\'s window as it stood then - never a median it did not see', () => {
    // The real cranks, then the same set twice more 4 and 8 days later with
    // REST_UNCERTAIN on all but the newest: the newest HEADLINE_CRANK_WINDOW
    // hold one usable crank, so the headline today has no band.
    const DAY = 86400;
    const later = [4, 8].flatMap((d, k) => luke.map((c, i) => ({
      ...c, seq: c.seq + 100 * (k + 1), epochS: c.epochS! + d * DAY, flags: k === 1 && i === 0 ? c.flags : c.flags | 8,
    })));
    const all = [...luke, ...later];
    expect(all.length).toBeGreaterThan(HEADLINE_CRANK_WINDOW);
    const newest = [...all].sort((a, b) => b.epochS! - a.epochS! || b.seq - a.seq);
    const headline = computeSoh({ ...input, cranks: newest.slice(0, HEADLINE_CRANK_WINDOW) });
    expect(headline.band).toBe('unknown');
    const s = sohHistory({ ...input, cranks: all });
    // The one late usable crank makes no point: in its window the headline had no band.
    expect(s[s.length - 1].t).toBeLessThan(luke[0].epochS! + 8 * DAY - 3 * 3600);
    // And each point matches computeSoh over its own 30-crank window.
    const asc = [...all].sort((a, b) => a.epochS! - b.epochS! || a.seq - b.seq);
    for (const p of s) {
      const i = asc.findIndex((c) => c.epochS === p.t);
      const w = asc.slice(Math.max(0, i + 1 - HEADLINE_CRANK_WINDOW), i + 1).reverse();
      expect(p.soh).toBeCloseTo(computeSoh({ ...input, cranks: w }).soh, 12);
    }
  });

  test('the caption says a 3-day span cannot show wear', () => {
    expect(sohHistoryCaption(series)).toMatch(/days? of cranks is too short for this line to show wear/);
    const long = [{ ...series[0] }, { ...series[0], t: series[0].t + 45 * 86400 }];
    expect(sohHistoryCaption(long)).toMatch(/45 days of cranks: a real slope needs about 90/);
    const tiny = [{ ...series[0] }, { ...series[0], t: series[0].t + 3600 }];
    expect(sohHistoryCaption(tiny)).toMatch(/^.*Under a day of cranks is too short/);
    expect(sohHistoryCaption(tiny)).not.toContain('1 days');
    // No Arrhenius "spread" (data review 2026-10-20 4.4); the capture step and frozen starts are said.
    expect(sohHistoryCaption(series)).not.toMatch(/Arrhenius|spread/);
    expect(sohHistoryCaption(series)).toContain('Firmware 0.29 changed how starts are captured');
    expect(sohHistoryCaption(series, { frozenLeftOut: 9 })).toContain("9 starts are left out: the monitor's temperature reading was stuck");
    expect(sohHistoryCaption(series, { frozenLeftOut: 0 })).not.toContain('left out');
  });
});

describe('socHistory', () => {
  const H = 3600;
  const base = 1790000000 - (1790000000 % H);

  test('raw hours win over rollups; out-of-window and impossible values are dropped', () => {
    const h = socHistory({
      raw: [{ hour_s: base + H, soc: 0.9 }, { hour_s: base + 2 * H, soc: 0.88 }],
      rollups: [
        { hour_s: base - 40 * 86400, soc_avg: 0.5 },   // before sinceS
        { hour_s: base, soc_avg: 0.92 },
        { hour_s: base + H, soc_avg: 0.1 },            // raw has this hour
        { hour_s: base + 3 * H, soc_avg: 1.7 },        // not a fraction
        { hour_s: base + 4 * H, soc_avg: null },
      ],
      anchors: [],
      chemistry: Chemistry.Flooded,
      sinceS: base - 30 * 86400,
    });
    expect(h.counted).toEqual([{ t: base, v: 92 }, { t: base + H, v: 90 }, { t: base + 2 * H, v: 88 }]);
  });

  test('rested readings become separate dots on the chemistry curve, once each', () => {
    const h = socHistory({
      raw: [], rollups: [],
      // tempC given (plan B1.6): a reading with no temperature is no longer
      // drawn at an assumed 25 C - see the next test.
      anchors: [{ epochS: base + 100, volts: 12.55, tempC: 25 }, { epochS: base + 100, volts: 12.55, tempC: 25 }, { epochS: base + 9000, volts: 12.4, tempC: 25 }],
      chemistry: Chemistry.Flooded, sinceS: base - 86400,
    });
    expect(h.rested.map((r) => r.t)).toEqual([base + 100, base + 9000]);
    expect(h.rested[0].v).toBe(Math.round(socFromOcv(12.55, Chemistry.Flooded, 25) * 100));
    // No rested length known: not claimed as a 12-hour reading.
    expect(h.rested.every((r) => !r.settled)).toBe(true);
    const tiers = socHistory({ raw: [], rollups: [], chemistry: Chemistry.Flooded, sinceS: 0,
      anchors: [{ epochS: base, volts: 12.5, tempC: 25, restedS: 5 * 3600 }, { epochS: base + 86400, volts: 12.5, tempC: 25, restedS: 12 * 3600 }] });
    expect(tiers.rested.map((r) => r.settled)).toEqual([false, true]);
    // A reading keeps its own temperature: a cold one is not read as 25 C.
    const cold = socHistory({ raw: [], rollups: [], anchors: [{ epochS: base, volts: 12.5, tempC: 2 }], chemistry: Chemistry.Flooded, sinceS: 0 });
    expect(cold.rested[0].v).toBe(impliedSocPct(12.5, Chemistry.Flooded, 2, true));
    // An unknown chemistry has no curve: no dots, not Flooded ones.
    expect(socHistory({ raw: [], rollups: [], anchors: [{ epochS: base, volts: 12.5, tempC: 25 }], chemistry: 9, sinceS: 0 }).rested).toEqual([]);
  });

  test('plan B1.6: a reading whose temperature was not measured gets no dot, and the caption counts it', () => {
    const h = socHistory({
      raw: [], rollups: [], chemistry: Chemistry.Flooded, sinceS: 0,
      anchors: [
        { epochS: base, volts: 12.5, tempC: 25, restedS: 12 * 3600 },
        { epochS: base + 86400, volts: 12.57, tempC: 19.625, restedS: 12 * 3600, tempFrozen: true },
        { epochS: base + 2 * 86400, volts: 12.5, restedS: 12 * 3600 },
        { epochS: base + 3 * 86400, volts: 12.5, tempC: NaN, restedS: 12 * 3600 },
      ],
    });
    expect(h.rested.map((r) => r.t)).toEqual([base]);
    expect(h.rested.some((r) => r.frozen)).toBe(false);
    expect(h.notPlotted).toBe(3);
    expect(socHistoryCaption(h, 1)).toContain('3 resting readings not plotted: their temperature was not measured.');
    const one = socHistory({ raw: [], rollups: [], chemistry: Chemistry.Flooded, sinceS: 0,
      anchors: [{ epochS: base, volts: 12.57, tempC: 19.625, tempFrozen: true }] });
    expect(one.rested).toEqual([]);
    expect(socHistoryCaption(one, 1)).toContain('1 resting reading not plotted: its temperature was not measured');
    // No 25 C figure anywhere: the caption no longer says it converts at 25 C.
    expect(socHistoryCaption(one, 1)).not.toMatch(/25 °C/);
    // An unknown chemistry is not a temperature problem.
    expect(socHistory({ raw: [], rollups: [], anchors: [{ epochS: base, volts: 12.5 }], chemistry: 9, sinceS: 0 }).notPlotted).toBeUndefined();
  });

  test('the count carries a band that widens with the time since the board last re-anchored it', () => {
    const raw = Array.from({ length: 30 }, (_, i) => ({ hour_s: base + i * H, soc: 0.9 }));
    const h = socHistory({ raw, rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0,
      reanchorsS: [base + 10 * H + 900], ratedAh: 50, zeroed: 0 });
    // 200 mA worst-case offset on 50 Ah = 0.4 points per hour since the re-anchor.
    const at = (i: number) => h.counted[i];
    expect(at(11).hi! - at(11).v).toBeCloseTo(0.4 * (11.5 - 10.25), 1);
    expect(at(29).hi! - at(29).v).toBeCloseTo(0.4 * (29.5 - 10.25), 1);
    // Before the first re-anchor the phone knows of, the age counts from the window's start (a lower bound).
    expect(at(5).hi! - at(5).v).toBeCloseTo(0.4 * 5.5, 1);
    expect(h.longestUnanchoredH).toBe(20);
    // Zeroed, or no rated capacity: no band is invented.
    expect(socHistory({ raw, rollups: [], anchors: [], chemistry: 0, sinceS: 0, reanchorsS: [], ratedAh: 50, zeroed: 1 }).counted[5].hi).toBeUndefined();
    expect(socHistory({ raw, rollups: [], anchors: [], chemistry: 0, sinceS: 0, reanchorsS: [], ratedAh: null, zeroed: 0 }).counted[5].hi).toBeUndefined();
  });

  test('caption: an estimate between re-anchors, no "drift" figure, two tiers of dots, trust the dots whatever the channel', () => {
    const h = {
      counted: [{ t: base, v: 95, lo: 94, hi: 96 }, { t: base + H, v: 94, lo: 93, hi: 95 }],
      rested: [{ t: base + H + 600, v: 81, volts: 12.45, settled: true }, { t: base + 2 * H, v: 86, volts: 12.5, settled: false }],
      longestUnanchoredH: 92,
    };
    const cap = socHistoryCaption(h, 0);
    expect(cap).toContain("the monitor's own coulomb count");
    expect(cap).toContain('an estimate');
    expect(cap).toContain('the longest stretch without one here was 92 h');
    expect(cap).toContain('the real error can be larger');
    expect(cap).not.toMatch(/this board's measured offset/i);
    // With the band shown, no conflicting "up to 200 mA" caveat.
    expect(cap).not.toContain('can be out by up to');
    expect(cap).toContain('Filled dots: 1 resting reading 12 h or more');
    expect(cap).toContain('Hollow dots: 1 at 4-12 h, which still read high');
    expect(cap).not.toMatch(/at every rest|steps at each rest|points apart/);
    expect(cap).toContain('trust the dots');
    const zeroed = socHistoryCaption(h, 1);
    expect(zeroed).toContain('trust the dots');
    expect(zeroed).not.toContain('never been zeroed');
    // Dots alone: no count, so no current-channel caveat about a count.
    const dotsOnly = socHistoryCaption({ counted: [], rested: h.rested, longestUnanchoredH: null }, 0);
    expect(dotsOnly).toContain('logged no charge count');
    expect(dotsOnly).not.toContain('never been zeroed');
  });
});
