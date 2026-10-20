/**
 * State of charge and state of health over time (src/domain/history.ts),
 * Chris 2026-10-20. Both are re-runs of figures the app already shows, so the
 * tests pin that: the health line ends on the headline, starts only where the
 * headline would have given a band, and the charge dots stay separate from
 * the board's count.
 */
import { computeSoh, MIN_CRANKS_FOR_A_BAND, displaySoh, internalResistance, isMeasurementGrade } from '../src/domain/estimation';
import { Chemistry, type CrankEvent } from '../src/device/contract';
import {
  socDriftAtRests, socHistory, socHistoryCaption, sohHistory, sohHistoryCaption,
} from '../src/domain/history';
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

  test('the caption says a 3-day span cannot show wear', () => {
    expect(sohHistoryCaption(series)).toMatch(/days? of cranks is too short for this line to show wear/);
    const long = [{ ...series[0] }, { ...series[0], t: series[0].t + 45 * 86400 }];
    expect(sohHistoryCaption(long)).toMatch(/45 days of cranks: a real slope needs about 90/);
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
      anchors: [{ epochS: base + 100, volts: 12.55 }, { epochS: base + 100, volts: 12.55 }, { epochS: base + 9000, volts: 12.4 }],
      chemistry: Chemistry.Flooded, sinceS: base - 86400,
    });
    expect(h.rested.map((r) => r.t)).toEqual([base + 100, base + 9000]);
    expect(h.rested[0].v).toBe(Math.round(socFromOcv(12.55, Chemistry.Flooded, 25) * 100));
    // An unknown chemistry has no curve: no dots, not Flooded ones.
    expect(socHistory({ raw: [], rollups: [], anchors: [{ epochS: base, volts: 12.5 }], chemistry: 9, sinceS: 0 }).rested).toEqual([]);
  });

  test('drift: the count against the rested reading in the same hour, and the caption says so', () => {
    const h = { counted: [{ t: base, v: 95 }, { t: base + H, v: 94 }], rested: [{ t: base + H + 600, v: 81, volts: 12.45 }] };
    expect(socDriftAtRests(h)).toEqual([{ t: base + H + 600, countedPct: 94, restedPct: 81, gapPts: 13 }]);
    const cap = socHistoryCaption(h, 0);
    expect(cap).toContain("the monitor's own coulomb count");
    expect(cap).toMatch(/the count read 94 % and the battery 81 %, 13 points apart/);
    expect(cap).toContain('never been zeroed');
    expect(socHistoryCaption(h, 1)).not.toContain('never been zeroed');
  });
});
