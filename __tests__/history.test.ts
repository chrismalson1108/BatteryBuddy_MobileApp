/**
 * State of charge and state of health over time (src/domain/history.ts),
 * Chris 2026-10-20, qualified by plan B4.2 (OCV-1 dots, SOC-6 band, SOH-14
 * charts). Both are re-runs of figures the app already shows, so the tests pin
 * that: the health line ends on the headline over the headline's own 45-day
 * window, starts only where the headline would have given a band and carries
 * its qualifier; the charge band is counterTerms since the last re-anchor and
 * breaks where it cannot be bounded; a dot is drawn by its tier.
 *
 * Real-data blocks (733a, 441d644f733a_20260929_20261020) are IN-SAMPLE
 * REGRESSION PINS: they guard against drift and are not accuracy evidence.
 */
import {
  computeSoh, HEADLINE_CRANK_WINDOW, MIN_CRANKS_FOR_A_BAND, displaySoh, headlineWindow, internalResistance, isMeasurementGrade,
  resistanceTrendPoints, type GradedCrank,
} from '../src/domain/estimation';
import { Chemistry, type CrankEvent } from '../src/device/contract';
import {
  ROLLUP_MIN_ROWS, SOC_DOT_FILLED_TIERS, crankCcaShown, crankDqExcludedBy, crankTempText, crankRExcludedBy, crankRExclusionText, dqWindowWords, dotFilled, unionTerms, rebootSpansFrom, resistanceChartSeries, socAnchorsFrom, socHistory, socHistoryCaption, socHistoryHours,
  sohHistory, sohHistoryCaption, sohTempGaps, type SocAnchor, type SocHistory, type SocHour,
} from '../src/domain/history';
import { chargeCalFromSnapshots } from '../src/domain/socCharge';
import { encodeAnchorByte } from '../src/domain/rawState';
import { CRANK_R_SIGMA } from '../src/domain/provenance';
import { combine } from '../src/domain/qualifier';
import { loadFixture } from '../test-support/backtest/load';
import { excludedFor } from '../test-support/backtest/exclusions';
import { boardOcvOf } from '../test-support/backtest/rests';
import { crankAnchorsOf, crankVerdicts } from '../test-support/backtest/sohBacktest';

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

/**
 * The in-sample pins below, in one place (computed on this branch on the 733a
 * fixture 441d644f733a_20260929_20261020; regression pins, not accuracy evidence).
 */
const PIN = {
  /** Health points (each a crank that entered the headline median with a band): #24-26 all-grade, then 11 rested. */
  sohPoints: 14,
  /** Rested starts (8 h or more) among the 67 chart points. */
  restedChartPoints: 14,
  /** [dots drawn (all Rough), readings withheld (wider than the Rough bar), readings at an unmeasured temperature]. */
  dots: [12, 2, 1] as number[],
  /**
   * [counted hours, banded hours (all Rough), why the rest carry no band].
   * RE-PINNED (B4.2 review): withheld 255 -> 252. The 3 hours after an anchor whose reading cannot be banded
   * were counted as "range too wide"; they are now `anchorUnknown` (PIN.anchorUnknown). No hour gained a band.
   */
  counted: [463, 85, { noAnchor: 0, fault: 22, reboot: 101, withheld: 252 }] as unknown[],
  /**
   * Hours after an anchor whose reading cannot be banded (split out of withheld above), by reason.
   * RE-PINNED (B4.2 review round 2): `anchorUnknown: 3` is split. All 3 follow readings this phone DOES hold
   * (2026-10-19T17:13:19Z 12.570 V, 2026-10-20T15:02:35Z 12.607 V) whose temperature was frozen (19.625 °C):
   * the temperature reason, not "not one this phone holds". Same 3 hours, no band either way.
   */
  anchorReasons: { noReading: 0, tempInvalid: 3, unbandable: 0 },
};

describe('sohHistory on Lukesmobile\'s real cranks (2026-09-29..10-02)', () => {
  const series = sohHistory(input);

  test('ends on the headline: the newest point is computeSoh over the same cranks, with its qualifier and both intervals', () => {
    const headline = computeSoh({ ...input, now: 1790917000 });
    const last = series[series.length - 1];
    expect(displaySoh(headline)).not.toBeNull();
    expect(last.soh).toBeCloseTo(headline.soh, 12);
    expect(last.band).toBe(headline.band);
    expect(last.q?.tier).toBe(headline.q?.tier);
    expect(last.precisionLo).toBeCloseTo(headline.precisionLo!, 12);
    expect(last.precisionHi).toBeCloseTo(headline.precisionHi!, 12);
    // ⚠️ RE-PINNED (OPEN_WORK.md E8, firmware 0.40.0): Lukesmobile reads 57 % linear (70 % as the D3 ratio) and
    // its rated-basis range - the derate alone spans ~28 points - is wider than the Rough bar, so the headline
    // and its history point are withheld: no full interval to compare. The precision interval still matches.
    expect(headline.q!.tier).toBe('withheld');
    expect([last.lo, last.hi]).toEqual([null, null]);
    expect(last.precisionLo!).toBeLessThanOrEqual(last.soh + 1e-12);
    expect(last.precisionHi!).toBeGreaterThanOrEqual(last.soh - 1e-12);
  });

  test('one point per usable crank from the MIN_CRANKS_FOR_A_BAND-th on, oldest first', () => {
    const usable = luke.filter((c) => isMeasurementGrade(c, Chemistry.Flooded) && internalResistance(c) != null);
    expect(series).toHaveLength(usable.length - (MIN_CRANKS_FOR_A_BAND - 1));
    for (let i = 1; i < series.length; i++) expect(series[i].t).toBeGreaterThanOrEqual(series[i - 1].t);
    expect(series.every((p) => p.band !== 'unknown')).toBe(true);
    expect(series[0].cranksUsed).toBe(MIN_CRANKS_FOR_A_BAND);
    expect(Math.max(...series.map((p) => p.cranksUsed))).toBeLessThanOrEqual(10);
    // Unmarked cranks are one segment ('*'): no break.
    expect(series.every((p) => p.segment === '*' && !p.breakBefore)).toBe(true);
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

  // SUPERSEDES the 30-record window test (plan B4.2 SOH-14: "It uses headlineWindow, so history and the
  // headline cannot disagree"). The headline has used the 45-day window since B3.3 (SOH-8).
  test('every point is computeSoh over headlineWindow as it stood then - never a median the headline did not see', () => {
    const DAY = 86400;
    // The real cranks, then the same set again 50 and 100 days later with REST_UNCERTAIN on all but the
    // newest: by then the old cranks have left the 45-day window, so the late usable crank has no band.
    const later = [50, 100].flatMap((d, k) => luke.map((c, i) => ({
      ...c, seq: c.seq + 100 * (k + 1), epochS: c.epochS! + d * DAY, flags: k === 1 && i === 0 ? c.flags : c.flags | 8,
    })));
    const all = [...luke, ...later];
    const s = sohHistory({ ...input, cranks: all });
    const asc = [...all].sort((a, b) => a.epochS! - b.epochS! || a.seq - b.seq);
    expect(s.length).toBeGreaterThan(0);
    for (const p of s) {
      const i = asc.findIndex((c) => c.epochS === p.t);
      const upTo = asc.slice(0, i + 1);
      const w = headlineWindow(upTo, p.t);
      const want = computeSoh({ ...input, cranks: w, legacyCranks: upTo.slice(Math.max(0, upTo.length - HEADLINE_CRANK_WINDOW)).reverse(), now: p.t });
      expect(p.soh).toBeCloseTo(want.soh, 12);
      expect(w.every((c) => c.epochS! > p.t - 45 * DAY)).toBe(true);
    }
    expect(s.every((p) => p.t < luke[0].epochS! + 50 * DAY)).toBe(true);
  });

  test('the caption says a 3-day span cannot show wear, and names the ribbons, the capture change and the gaps', () => {
    expect(sohHistoryCaption(series)).toMatch(/days? of cranks is too short for this line to show wear/);
    const long = [{ ...series[0] }, { ...series[0], t: series[0].t + 45 * 86400 }];
    expect(sohHistoryCaption(long)).toMatch(/45 days of cranks: a wear trend needs at least 90 days of overnight starts/);
    const tiny = [{ ...series[0] }, { ...series[0], t: series[0].t + 3600 }];
    expect(sohHistoryCaption(tiny)).toMatch(/Under a day of cranks is too short/);
    expect(sohHistoryCaption(tiny)).not.toContain('1 days');
    expect(sohHistoryCaption(series)).not.toMatch(/Arrhenius|spread/);
    expect(sohHistoryCaption(series)).toContain('Firmware 0.29 changed how starts are captured');
    expect(sohHistoryCaption(series)).toContain("The ribbon is each median's own precision");
    expect(sohHistoryCaption(series)).not.toContain('lighter');   // E21: the ribbon that drew the health range is gone
    expect(sohHistoryCaption(series, { frozenLeftOut: 9 })).toContain("9 starts are left out: the monitor's temperature reading was stuck");
    expect(sohHistoryCaption(series, { frozenLeftOut: 0 })).not.toContain('left out');
    const broken = series.map((p, i) => ({ ...p, breakBefore: i === 1 }));
    expect(sohHistoryCaption(broken)).toContain("The line breaks once where the monitor's crank capture changed");
    const t0 = series[0].t;
    expect(sohHistoryCaption(series, { gaps: [{ fromS: t0, toS: t0 + 2 * 86400, n: 4 }] })).toMatch(/Marked gap: .* \(4 starts\) - the temperature was not a measurement/);
  });
});

/* ------------------------------------------------------------------ *
 * 733a, real data (IN-SAMPLE REGRESSION PINS)
 * ------------------------------------------------------------------ */

const F733 = '441d644f733a_20260929_20261020';
const fx = loadFixture(F733);
const chem = fx.header.battery.chemistry as Chemistry;
const vs = crankVerdicts(fx);
const marked: GradedCrank[] = vs.map((v) => v.app);
const anchors733 = crankAnchorsOf(fx);
const admitted = vs.filter((v) => !v.refusal);
const sohIn = {
  cranks: marked, ratedCca: fx.header.battery.rated_cca, chemistry: chem, baselineResistance: null,
  restedOcv: anchors733, ratedAh: fx.header.battery.rated_ah, deviceId: fx.header.device,
};

describe('733a: the health history and the resistance chart (SOH-14; in-sample regression pins)', () => {
  const series = sohHistory(sohIn);

  test('history and headline agree on the same window: the newest point is fleetHealth\'s headline an hour later', () => {
    const last = series[series.length - 1];
    // fleetHealth: marked newest first, headlineWindow at now, legacy = the newest 30 records.
    const newestFirst = [...marked].sort((a, b) => (b.epochS! - a.epochS!) || (b.seq - a.seq));
    const nowS = last.t + 3600;
    const head = computeSoh({ ...sohIn, cranks: headlineWindow(newestFirst, nowS), legacyCranks: newestFirst.slice(0, HEADLINE_CRANK_WINDOW), now: nowS });
    expect(last.soh).toBeCloseTo(head.soh, 12);
    expect(last.band).toBe(head.band);
    expect([last.precisionLo, last.precisionHi]).toEqual([head.precisionLo, head.precisionHi]);
    expect(last.q?.tier).toBe(head.q?.tier);
    // B3.3's replay final: 64.06 % [63.01-66.14] as the D3 ratio, threshold (rated basis).
    // ⚠️ RE-PINNED (OPEN_WORK.md E8, firmware 0.40.0): the same median is 2 - 1/0.6406 = 43.9 % linear, the band
    // (same resistance lines) is still 'threshold', and the figure - Rough under the ratio (B4.8, D1) - is now
    // WITHHELD: its rated-basis range (derate -31/+25 points) is wider than the 30-point Rough bar.
    expect(last.soh * 100).toBeCloseTo(43.91, 1);
    expect(last.band).toBe('threshold');
    expect(last.q?.tier).toBe('withheld');
  });

  test('every point is a band the headline gave, from a crank it admitted; the line breaks at capture segments', () => {
    const admittedT = new Set(admitted.map((v) => v.t));
    expect(series.length).toBeGreaterThan(0);
    for (const p of series) {
      expect(admittedT.has(p.t)).toBe(true);
      expect(p.band).not.toBe('unknown');
      expect(p.segment).not.toBe('null');
    }
    // Every banded point is in segment B (revs 2-3): segment A (rev 1, #1-13) never held 3 rested starts, and
    // the ambiguity window #14-18 ('null') never bands (B3.3). So the health line has no break on 733a.
    expect([...new Set(series.map((p) => p.segment))]).toEqual(['B']);
    expect(series.filter((p) => p.breakBefore).length).toBe(0);
    expect(series.length).toBe(PIN.sohPoints);
    // The first three are the C2 'all-grade' headline (from restarts after a drive, #24-26), then rested.
    expect(series.slice(0, 3).every((p) => p.headlineSet === 'all-grade')).toBe(true);
    expect(series.slice(3).every((p) => p.headlineSet === 'rested')).toBe(true);
    // ⚠️ RE-PINNED in the B4.8 merge (B4.8 review round 4), the SAFE direction only: every point was Estimated
    // under RSS; under plan D1's linear health band 11 of the 14 cross the 15-point Rough line and 3 stay
    // Estimated. No point is above Estimated, and every band is no narrower than the RSS band of the same terms.
    // ⚠️ RE-PINNED AGAIN (OPEN_WORK.md E8, firmware 0.40.0), the safe direction: on the linear scale every one
    // of the 14 points is WITHHELD (the rated-basis derate alone is ~25-31 points of linear health). The bands
    // (same resistance lines) are unchanged; only the published figure is refused.
    expect(series.every((p) => p.q?.tier === 'estimated' || p.q?.tier === 'rough' || p.q?.tier === 'withheld')).toBe(true);
    expect(series.map((p) => p.q?.tier).filter((t) => t !== 'withheld')).toEqual([]);
    for (const p of series.filter((x) => x.q?.tier !== 'withheld')) {
      const rss = combine(p.q!.terms, false);
      expect(p.q!.lo!).toBeLessThanOrEqual(Math.max(0, p.q!.value! - rss.lo) + 1e-9);
      expect(p.q!.hi!).toBeGreaterThanOrEqual(Math.min(100, p.q!.value! + rss.hi) - 1e-9);
    }
  });

  test('the temperature gaps: #79-95 is one marked run of 17 starts (the interleaved windows #79-84, then the freeze #85-95), #4 one', () => {
    const gaps = sohTempGaps(marked, chem, anchors733);
    const at = (seq: number) => vs.find((v) => v.seq === seq)!.t;
    expect(gaps).toEqual([{ fromS: at(4), toS: at(4), n: 1 }, { fromS: at(79), toS: at(95), n: 17 }]);
  });

  test('resistanceTrendPoints count equals the admitted set (67), and the chart series keeps every point with its whisker', () => {
    const pts = resistanceTrendPoints(marked, { chemistry: chem, anchors: anchors733 });
    expect(pts.length).toBe(admitted.length);
    expect(pts.length).toBe(67);
    expect(pts.map((p) => p.t)).toEqual(admitted.map((v) => v.t));
    const chart = resistanceChartSeries(pts);
    expect(chart.points.length).toBe(67);
    for (const p of chart.points) expect(p.whisker).toBeCloseTo(p.v * 2 * CRANK_R_SIGMA.repeat + p.u, 12);
    // Segment A (rev 1), the ambiguity window #14-18 ('null', never pooled), segment B: the line breaks twice.
    expect(chart.segments).toEqual(['A', 'null', 'B']);
    const at = (seq: number) => vs.find((v) => v.seq === seq)!.t;
    expect(chart.points.filter((p) => p.breakBefore).map((p) => p.t)).toEqual([at(14), at(19)]);
    expect(chart.points.filter((p) => p.rested).length).toBe(PIN.restedChartPoints);
  });
});

/* ------------------------------------------------------------------ *
 * socHistory
 * ------------------------------------------------------------------ */

describe('socHistory', () => {
  const H = 3600;
  const base = 1790000000 - (1790000000 % H);

  /** A quiet hour at 25 °C drawing 50 mA. */
  const quietHour = (h: number, over: Partial<SocHour> = {}): SocHour => ({
    hour_s: h, bins: { 25: 3600 }, invalidS: 0, chargeAh: 0, dischargeAh: 0.05, fault: false, source: 'raw', ...over,
  });
  const a12 = (epochS: number, over: Partial<SocAnchor> = {}): SocAnchor => ({
    epochS, kind: 'rested12h', volts: 12.62, tempC: 25, tempValid: true, parkedS: 13 * H, voltsCalibrated: true, source: 'reading', ...over,
  });

  test('raw hours win over rollups; out-of-window and impossible values are dropped; rollup hours are marked', () => {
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
    expect(h.counted).toEqual([{ t: base, v: 92, rollup: true }, { t: base + H, v: 90 }, { t: base + 2 * H, v: 88 }]);
  });

  // SUPERSEDES "filled at 12 h, hollow at 4-12 h" (plan B4.2 OCV-1): a dot is drawn by its qualified tier.
  test('OCV-1: a dot is drawn by its tier - filled only at Good or better, hollow at Estimated or Rough, none when withheld', () => {
    const anchors = [
      { epochS: base, volts: 12.6, tempC: 25, restedS: 26 * H, clockS: 26 * H, source: 'board-12h' as const },
      { epochS: base, volts: 12.6, tempC: 25, restedS: 26 * H, clockS: 26 * H, source: 'board-12h' as const },
      { epochS: base + 2 * 86400, volts: 12.55, tempC: 25, restedS: 12.5 * H, clockS: 12.5 * H, source: 'board-12h' as const },
      // 5 h: the settling bound alone is wider than the Rough bar - withheld, no dot.
      { epochS: base + 3 * 86400, volts: 12.65, tempC: 25, restedS: 5 * H, clockS: 5 * H, source: 'log' as const },
    ];
    const calibrated = socHistory({ raw: [], rollups: [], anchors, chemistry: Chemistry.Flooded, sinceS: 0, voltsCalibratedAt: () => true });
    expect(calibrated.rested.map((r) => r.t)).toEqual([base, base + 2 * 86400]);
    for (const r of calibrated.rested) expect(r.settled).toBe(r.tier === 'good' || r.tier === 'confirmed');
    expect(calibrated.rested.every((r) => r.tier !== 'confirmed')).toBe(true);
    expect(calibrated.withheld).toBe(1);
    for (const r of calibrated.rested) expect(r.lo! <= r.v + 0.5 && r.v - 0.5 <= r.hi!).toBe(true);
    // Uncalibrated never draws more dots, and never a better tier.
    const uncal = socHistory({ raw: [], rollups: [], anchors, chemistry: Chemistry.Flooded, sinceS: 0 });
    expect(uncal.rested.length).toBeLessThanOrEqual(calibrated.rested.length);
    expect(uncal.rested.some((r) => r.tier === 'confirmed')).toBe(false);
    // The fill rule itself, for the tiers today's data never reaches (the unresolved beyond-12 h term holds every
    // reading at Rough): only Good and Confirmed are filled.
    expect(SOC_DOT_FILLED_TIERS).toEqual(['confirmed', 'good']);
    expect(['confirmed', 'good', 'estimated', 'rough'].map((t) => dotFilled(t as any))).toEqual([true, true, false, false]);
    // An unknown chemistry has no curve: no dots, and nothing counted as a temperature problem.
    const unk = socHistory({ raw: [], rollups: [], anchors, chemistry: 9, sinceS: 0 });
    expect(unk.rested).toEqual([]);
    expect(unk.notPlotted).toBeUndefined();
  });

  test('plan B1.6: a reading whose temperature was not measured gets no dot, and the caption counts it', () => {
    const h = socHistory({
      raw: [], rollups: [], chemistry: Chemistry.Flooded, sinceS: 0, voltsCalibratedAt: () => true,
      anchors: [
        { epochS: base, volts: 12.6, tempC: 25, restedS: 26 * H, clockS: 26 * H },
        { epochS: base + 86400, volts: 12.57, tempC: 19.625, restedS: 26 * H, tempFrozen: true },
        { epochS: base + 2 * 86400, volts: 12.5, restedS: 26 * H },
        { epochS: base + 3 * 86400, volts: 12.5, tempC: NaN, restedS: 26 * H },
        { epochS: base + 4 * 86400, volts: 12.5, tempC: 25, tempValid: false, restedS: 26 * H },
      ],
    });
    expect(h.rested.map((r) => r.t)).toEqual([base]);
    expect(h.notPlotted).toBe(4);
    expect(socHistoryCaption(h, 1)).toContain('4 resting readings not plotted: their temperature was not measured.');
    const one = socHistory({ raw: [], rollups: [], chemistry: Chemistry.Flooded, sinceS: 0,
      anchors: [{ epochS: base, volts: 12.57, tempC: 19.625, tempFrozen: true }] });
    expect(one.rested).toEqual([]);
    expect(socHistoryCaption(one, 1)).toContain('1 resting reading not plotted: its temperature was not measured');
    expect(socHistoryCaption(one, 1)).not.toMatch(/25 °C/);
  });

  test('an annotation excluding the reading for "ocv" leaves no dot (DQ policy)', () => {
    const anchors = [{ epochS: base, volts: 12.6, tempC: 25, restedS: 26 * H, clockS: 26 * H }];
    const anns = [{ id: 'x', device_id: 'dev', kind: 'BOOT_BURST' as const, from_s: base - 10, to_s: base + 10, source: 'detector' as const,
      detector: null, detector_version: null, params: null, note: null, retracted_at: null, created_at: 0, updated_at: 0 }];
    const h = socHistory({ raw: [], rollups: [], anchors, chemistry: Chemistry.Flooded, sinceS: 0, deviceId: 'dev', annotations: anns as any });
    expect(h.rested).toEqual([]);
    // RE-PINNED (B4.2 review): an 'ocv'-purpose exclusion is not a temperature verdict, so it is counted on its
    // own (excludedOcv) and the caption names it - it used to be counted as "temperature was not measured".
    expect(h.notPlotted).toBeUndefined();
    expect(h.excludedOcv).toBe(1);
    const cap = socHistoryCaption(h, 1);
    expect(cap).toContain('1 resting reading not plotted: it falls in a window the data-quality checks exclude for resting voltage');
    expect(cap).not.toContain('temperature was not measured');
  });

  test('SOC-6: the band is counterTerms since the last re-anchor - it widens with the hours counted, and breaks before the first', () => {
    const raw = Array.from({ length: 30 }, (_, i) => ({ hour_s: base + i * H, soc: 0.9 }));
    const hours = raw.map((r) => quietHour(r.hour_s));
    const h = socHistory({ raw, rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0, hours,
      countAnchors: [a12(base + 10 * H + 900)], ratedAh: 50, zeroed: 0, deviceId: '441d644f733a' });
    // SUPERSEDES "before the first re-anchor the age counts from the window's start": that was a lower bound on
    // the count's age, so a band narrower than the truth. No anchor known: no band.
    for (let i = 0; i <= 10; i++) expect(h.counted[i].lo).toBeUndefined();
    expect(h.breaks!.noAnchor).toBe(11);
    const w = (i: number) => h.counted[i].hi! - h.counted[i].lo!;
    expect(h.counted[11].lo).toBeDefined();
    for (let i = 12; i < 30; i++) expect(w(i)).toBeGreaterThanOrEqual(w(i - 1) - 1e-9);
    // The unzeroed offset at 25 °C on 733a: 375 mA (B3.4), 18 points a day of 50 Ah - 18 h add > 10 points of width.
    expect(w(29) - w(11)).toBeGreaterThan(10);
    expect(h.longestUnanchoredH).toBe(20);
    expect(h.bandQ?.terms.some((t) => t.id === 'offset-csa-max')).toBe(true);
    // RE-PINNED (B4.2 review round 2): the figure is now at the WIDER edge of the newest 1 °C bin, as the caveat is
    // (26 °C for the 25 °C bin), not at its floor (25 °C: 375 mA, 18.0 points a day). A tightening: it grew.
    const { currentOffsetBandA: band } = require('../src/domain/bands');
    const at26 = band({ deviceId: '441d644f733a', zeroed: false }, 26).a;
    expect(at26).toBeGreaterThan(band({ deviceId: '441d644f733a', zeroed: false }, 25).a);
    expect(h.offsetPtsPerDay!).toBeCloseTo((at26 * 24 / 50) * 100, 9);
    // No rated capacity: no band is invented.
    const none = socHistory({ raw, rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0, hours,
      countAnchors: [a12(base + 10 * H + 900)], ratedAh: null, zeroed: 0 });
    expect(none.counted.every((p) => p.lo == null)).toBe(true);
    // Without the log's hours nothing can be banded (the refusing direction).
    const noHours = socHistory({ raw, rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0,
      countAnchors: [a12(base + 10 * H + 900)], ratedAh: 50, zeroed: 0 });
    expect(noHours.counted.every((p) => p.lo == null)).toBe(true);
    // The deprecated epoch-only re-anchors carry no reading: nothing is banded from them.
    const epochOnly = socHistory({ raw, rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0, hours,
      reanchorsS: [base + 10 * H + 900], ratedAh: 50, zeroed: 0 });
    expect(epochOnly.counted.every((p) => p.lo == null)).toBe(true);
    expect(epochOnly.longestUnanchoredH).toBe(20);
  });

  test('a zeroed channel narrows the offset term; a 65-minute anchor is withheld; a re-anchor resets the band', () => {
    const raw = Array.from({ length: 12 }, (_, i) => ({ hour_s: base + i * H, soc: 0.85 }));
    const hours = raw.map((r) => quietHour(r.hour_s));
    const anc = [a12(base)];
    const unz = socHistory({ raw, rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0, hours, countAnchors: anc, ratedAh: 50, zeroed: 0, deviceId: '441d644f733a' });
    const zer = socHistory({ raw, rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0, hours, countAnchors: anc, ratedAh: 50,
      cal: { deviceId: '441d644f733a', zeroed: true, zeroTempC: 25, zeroedAtS: base - H } });
    const wu = unz.counted[11].hi! - unz.counted[11].lo!;
    const wz = zer.counted[11].hi! - zer.counted[11].lo!;
    expect(wz).toBeLessThan(wu);
    // A zero made AFTER the anchor does not zero the window (calForWindow): banded as unzeroed.
    const late = socHistory({ raw, rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0, hours, countAnchors: anc, ratedAh: 50,
      cal: { deviceId: '441d644f733a', zeroed: true, zeroTempC: 25, zeroedAtS: base + 5 * H } });
    expect(late.counted[11].hi! - late.counted[11].lo!).toBeCloseTo(wu, 6);
    // The board's 65-minute anchor: the unknown-stop settling bound - wider than the Rough bar, so no band.
    const r65 = socHistory({ raw, rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0, hours,
      countAnchors: [a12(base, { kind: 'rested65orRestored', parkedS: 3900 })], ratedAh: 50, zeroed: 0 });
    expect(r65.counted.every((p) => p.lo == null)).toBe(true);
    expect(r65.breaks!.withheld).toBe(12);
    // A second anchor: the band after it is narrower than just before it.
    const two = socHistory({ raw, rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0, hours,
      countAnchors: [a12(base), a12(base + 6 * H)], ratedAh: 50, zeroed: 0, deviceId: '441d644f733a' });
    const w2 = (i: number) => two.counted[i].hi! - two.counted[i].lo!;
    expect(w2(6)).toBeLessThan(w2(5));
    // An anchor whose reading's temperature was not measured cannot be banded: nothing counted from it is.
    const cold = socHistory({ raw, rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0, hours,
      countAnchors: [a12(base, { tempValid: false })], ratedAh: 50, zeroed: 0 });
    expect(cold.counted.every((p) => p.lo == null)).toBe(true);
  });

  test('the band breaks at a fault or a restart and stays broken until the next re-anchor', () => {
    const raw = Array.from({ length: 24 }, (_, i) => ({ hour_s: base + i * H, soc: 0.8 }));
    const hours = raw.map((r, i) => quietHour(r.hour_s, i === 6 ? { fault: true } : {}));
    const h = socHistory({ raw, rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0, hours,
      countAnchors: [a12(base), a12(base + 15 * H + 60)], ratedAh: 50, zeroed: 0, deviceId: '441d644f733a' });
    const banded = h.counted.map((p) => p.lo != null);
    expect(banded.slice(0, 6).every(Boolean)).toBe(true);
    // Hour 15 holds the re-anchor: its average straddles it, so it takes the earlier (broken) window.
    expect(banded.slice(6, 16).some(Boolean)).toBe(false);
    expect(banded.slice(16).every(Boolean)).toBe(true);
    expect(h.breaks!.fault).toBe(10);
    // A missing hour is a fault too (nobody can bound what it counted).
    const holed = socHistory({ raw, rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0,
      hours: hours.filter((_, i) => i !== 3).map((x) => ({ ...x, fault: false })),
      countAnchors: [a12(base)], ratedAh: 50, zeroed: 0 });
    expect(holed.counted.slice(3).some((p) => p.lo != null)).toBe(false);
    // A restart between two reads breaks it the same way.
    const rb = socHistory({ raw, rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0, hours: hours.map((x) => ({ ...x, fault: false })),
      countAnchors: [a12(base), a12(base + 15 * H + 60)], ratedAh: 50, zeroed: 0, deviceId: '441d644f733a',
      rebootSpans: rebootSpansFrom([{ read_at: base + 4 * H, reboots: 3 }, { read_at: base + 5 * H, reboots: 4 }, { read_at: base + 20 * H, reboots: 4 }]) });
    expect(rb.counted.slice(0, 4).every((p) => p.lo != null)).toBe(true);
    expect(rb.counted.slice(4, 16).some((p) => p.lo != null)).toBe(false);
    expect(rb.breaks!.reboot).toBe(12);
    expect(socHistoryCaption(rb, 0)).toContain('12 hours after a monitor restart');
  });

  test('socHistoryHours: bins at measured temperatures, holes and refused rows are faults, rollups are bounded', () => {
    // Each measured row carries its verdict (B4.2 review round 2: only tempValid true is a measurement).
    const rows = [
      { epoch_s: base, volts: 12.6, amps: -0.05, temp_c: 25.4, tempValid: true },
      { epoch_s: base + 600, volts: 12.6, amps: -0.05, temp_c: 26.1, tempValid: false },
      { epoch_s: base + 1200, volts: 12.6, amps: 2, temp_c: 26.1, tempValid: true },
      // the next row is 50 min later: a hole
      { epoch_s: base + 4200, volts: 12.6, amps: -0.05, temp_c: 26, tempValid: true },
      { epoch_s: base + 2 * H + 100, volts: 12.6, amps: -0.05, temp_c: 26, excluded: true, tempValid: true },
      { epoch_s: base + 2 * H + 160, volts: 12.6, amps: -0.05, temp_c: 26, tempValid: true },
    ];
    const hs = socHistoryHours(rows, [
      // A parked hour (v_max under CHARGING_VOLTS): the 60 s cadence the ROLLUP_MIN_ROWS count assumes.
      { hour_s: base + 5 * H, a_min: -0.2, a_max: 3, a_avg: 0.1, n: 60, v_max: 12.7 },
      { hour_s: base + 6 * H, a_min: -0.2, a_max: 0.1, a_avg: 0, n: ROLLUP_MIN_ROWS - 1 },
      { hour_s: base, a_min: 9, a_max: 9, a_avg: 9, n: 60 },   // raw covers this hour: ignored
    ]);
    const h0 = hs.find((x) => x.hour_s === base)!;
    expect(h0.bins[25]).toBe(600);
    expect(h0.invalidS).toBeGreaterThanOrEqual(600);
    expect(h0.chargeAh).toBeCloseTo((2 * 1200) / 3600, 9);   // held at most LOG_GAP_S (20 min)
    expect(h0.fault).toBe(true);                              // the hole begins in hour 0
    const h2 = hs.find((x) => x.hour_s === base + 2 * H)!;
    expect(h2.fault).toBe(true);                              // the excluded row
    const r5 = hs.find((x) => x.hour_s === base + 5 * H)!;
    expect([r5.source, r5.invalidS, r5.chargeAh, r5.dischargeAh, r5.fault]).toEqual(['rollup', 3600, 3, 0.2, false]);
    // Its net is only bounded: max(|a_max|, |a_min|) x 1 h, either sign.
    expect(r5.netBoundAh).toBe(3);
    expect(hs.find((x) => x.hour_s === base + 6 * H)!.fault).toBe(true);
    // A row with no verdict is time at an unmeasured temperature, never a measured one (it used to fail open).
    const unjudged = socHistoryHours([
      { epoch_s: base, volts: 12.6, amps: -0.05, temp_c: 25.4 },
      { epoch_s: base + 600, volts: 12.6, amps: -0.05, temp_c: 25.4 },
    ])[0];
    expect([unjudged.bins, unjudged.invalidS]).toEqual([{}, 600]);
  });

  test('a rollup hour at the driving cadence, or with no v_max, is a fault whatever its n (B4.2 review)', () => {
    const at = (v_max: number | null | undefined) => socHistoryHours([], [{ hour_s: base, a_min: -0.2, a_max: 15, a_avg: 8, n: 300, v_max }])[0];
    expect(at(14.1).fault).toBe(true);   // 10 s rows: 300 of them can sit beside a hole longer than LOG_GAP_S
    expect(at(13.2).fault).toBe(true);   // at CHARGING_VOLTS
    expect(at(null).fault).toBe(true);   // unknown counts as charging
    expect(at(undefined).fault).toBe(true);
    expect(at(12.9).fault).toBe(false);  // control: parked, enough rows
  });

  test('a rollup hour\'s net has no sign: the capacity term covers both signs of its bound (B4.2 review)', () => {
    const anchorsAt = [{ epochS: base, kind: 'rested12h' as const, volts: 12.6, tempC: 25, tempValid: true, parkedS: 13 * H, source: 'reading' as const }];
    const hourRaw = (h: number, amps: number): SocHour => ({ hour_s: base + h * H, bins: { 25: 3600 }, invalidS: 0, chargeAh: Math.max(0, amps), dischargeAh: Math.max(0, -amps), fault: false, source: 'raw' });
    // Hour 1 parked; hour 2 a rollup with a_max +5 A, a_min -5 A: its "net" (charge - discharge) is 0, but |net| can be 5 Ah.
    const roll: SocHour = { hour_s: base + 2 * H, bins: {}, invalidS: 3600, chargeAh: 5, dischargeAh: 5, fault: false, source: 'rollup', netBoundAh: 5 };
    const asRaw: SocHour = { ...roll, source: 'raw', netBoundAh: undefined };
    const run = (h2: SocHour) => socHistory({
      raw: [0, 1, 2].map((i) => ({ hour_s: base + i * H, soc: 0.8 })), rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0,
      countAnchors: anchorsAt, hours: [hourRaw(0, -0.05), hourRaw(1, -0.05), h2], ratedAh: 60, cal: { deviceId: '441d644f733a', shuntMicroOhm: 100 },
    }).bandQ!;
    const capOf = (q: any) => q.terms.find((t: any) => t.id === 'capacity');
    const withRollup = capOf(run(roll));
    const signedZero = capOf(run(asRaw));
    // Read as a signed net of ~0 the capacity term is ~0; as a bound it is the 5 Ah term on BOTH sides.
    expect(Math.max(signedZero.lo, signedZero.hi)).toBeLessThan(0.5);
    expect(withRollup.lo).toBeGreaterThan(Math.max(signedZero.lo, signedZero.hi));
    expect(withRollup.hi).toBeGreaterThan(Math.max(signedZero.lo, signedZero.hi));
    // Near-symmetric: each side carries the larger-term reading of a ~5 Ah net (the raw hours' -0.1 Ah shifts it slightly).
    expect(Math.min(withRollup.lo, withRollup.hi)).toBeGreaterThan(0.9 * Math.max(withRollup.lo, withRollup.hi));
  });

  test('an epoch marked unanchored does not reset the band (OCV_UNANCHORED, firmware 0.34)', () => {
    const fw = '0.34.0';
    const OCV_UNANCHORED = 1 << 5;
    const readings = [
      { epoch_s: base, method: 2, volts: 12.62, temp_c: 25, rested_s: 13 * H },
      { epoch_s: base + 8 * H, method: 1, volts: 12.7, temp_c: 25, rested_s: 3900 },
    ];
    // An older board (no anchor byte): the published reading at +8 h is taken as a re-anchor.
    expect(socAnchorsFrom({ readings, firmware: '0.33.0' }).map((x) => x.epochS)).toEqual([base, base + 8 * H]);
    // 0.34: a read after +8 h says that reading did NOT anchor the count; the anchor is up to 10 h old.
    const reads = [{
      read_at: base + 9 * H, firmware: fw, flags: OCV_UNANCHORED,
      anchor_byte: encodeAnchorByte(true, 'rested12h', 10 * H),
      last_ocv_epoch: base + 8 * H, last_ocv_volts: 12.7, last_ocv_temp_c: 25, last_ocv_rested_s: 3900,
    }];
    const a = socAnchorsFrom({ readings, reads, firmware: fw });
    expect(a.some((x) => x.epochS === base + 8 * H)).toBe(false);
    // The byte places the anchor at the OLDEST it can be (read_at - age), with no reading of its own.
    const byte = a.find((x) => x.source === 'byte')!;
    expect(byte.epochS).toBeLessThanOrEqual(base + 9 * H - 10 * H);
    expect(byte.volts).toBeNull();
    // A reading BEFORE the byte era (the read's anchor is at most 1 h old) that the read says did not anchor:
    // only the OCV_UNANCHORED bit keeps the inference from taking it.
    const late = [{ ...reads[0], read_at: base + 9.5 * H, anchor_byte: encodeAnchorByte(true, 'rested65orRestored', H) }];
    const a2 = socAnchorsFrom({ readings, reads: late, firmware: fw });
    expect(a2.some((x) => x.epochS === base + 8 * H)).toBe(false);
    expect(a2.some((x) => x.epochS === base)).toBe(true);
    // A null flags column is unknown, never "anchored": the +8 h reading is not dropped on its say-so.
    const unknown = socAnchorsFrom({ readings, reads: [{ ...reads[0], flags: null }], firmware: fw });
    expect(unknown.some((x) => x.epochS === base + 8 * H && x.source === 'byte')).toBe(false);
    // The band: with the 12-hour reading as the anchor, it does not reset at +8 h.
    const raw = Array.from({ length: 12 }, (_, i) => ({ hour_s: base + i * H, soc: 0.85 }));
    const hours = raw.map((r) => quietHour(r.hour_s));
    const kept = [a12(base), ...a.filter((x) => x.epochS > base)];
    const h = socHistory({ raw, rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0, hours,
      countAnchors: kept, ratedAh: 50, zeroed: 0, deviceId: '441d644f733a' });
    const w = (i: number) => h.counted[i].hi! - h.counted[i].lo!;
    expect(w(9)).toBeGreaterThanOrEqual(w(7));
    // Control: had the +8 h reading anchored (the old inference), the band after it would rest on a 65-minute anchor (withheld).
    const reset = socHistory({ raw, rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0, hours,
      countAnchors: socAnchorsFrom({ readings, firmware: '0.33.0' }).map((x) => ({ ...x, tempValid: true })), ratedAh: 50, zeroed: 0, deviceId: '441d644f733a' });
    expect(reset.counted[9].lo).toBeUndefined();
  });

  test('caption: built from the terms, says hourly averages, names the breaks and the unzeroed channel, no fixed offset figure', () => {
    const raw = Array.from({ length: 30 }, (_, i) => ({ hour_s: base + i * H, soc: 0.9 }));
    const hours = raw.map((r) => quietHour(r.hour_s));
    const h = socHistory({ raw, rollups: [{ hour_s: base - H, soc_avg: 0.9 }], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0, hours,
      countAnchors: [a12(base + 2 * H)], ratedAh: 50, zeroed: 0, deviceId: '441d644f733a' });
    const cap = socHistoryCaption(h, 0);
    expect(cap).toContain("The line is the monitor's own coulomb count, each point an hourly average");
    expect(cap).toContain('an hour that holds a re-anchor averages both sides of the jump');
    expect(cap).toContain('Older points are the hourly averages kept once the raw readings are pruned.');
    expect(cap).toMatch(/The shaded band is the count's range since its last re-anchor this phone knows of \((Estimated|Rough) at the newest banded hour\), widest from: /);
    expect(cap).toContain('never been zeroed');
    expect(cap).toMatch(/grows by up to \d+\.\d points a day/);
    expect(cap).toContain('No band where it cannot be bounded: 3 hours before the first re-anchor this phone knows of');
    expect(cap).not.toMatch(/200\s*mA|few percent/);
    expect(cap).not.toMatch(/this board's measured offset/i);
    expect(cap).not.toContain('can be out by up to');
    const dotsOnly = socHistoryCaption({ counted: [], rested: [{ t: base, v: 80, volts: 12.5, settled: false, tier: 'rough' }], longestUnanchoredH: null }, 0);
    expect(dotsOnly).toContain('logged no charge count');
    expect(dotsOnly).toContain('Hollow dots: 1 rated Estimated or Rough');
    expect(dotsOnly).not.toContain('never been zeroed');
    const bare = socHistoryCaption({ counted: [{ t: base, v: 90 }], rested: [], longestUnanchoredH: null }, 0);
    expect(bare).toContain('never been zeroed');
    expect(socHistoryCaption({ counted: [{ t: base, v: 90 }], rested: [], longestUnanchoredH: null }, 1)).not.toContain('never been zeroed');
  });

  test('caption caveat: from THIS board\'s band at its newest measured temperature; a zeroed board keeps the drift caveat (B3.4 acceptance, B4.2 review)', () => {
    const raw = Array.from({ length: 6 }, (_, i) => ({ hour_s: base + i * H, soc: 0.9 }));
    const hours = raw.map((r) => quietHour(r.hour_s, { bins: { 31: 3600 } }));
    // Unzeroed, no band drawn (no re-anchor known): the unzeroed sentence at 31-32 °C, with this battery's points a day.
    const un = socHistory({ raw, rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0, hours, ratedAh: 50,
      zeroed: 0, cal: { deviceId: '441d644f733a', shuntMicroOhm: 100, zeroed: false }, deviceId: '441d644f733a' });
    const capUn = socHistoryCaption(un, 0);
    expect(capUn).toMatch(/never been zeroed, so amps and amp-hours can be out by up to \d+ mA either way at the current temperature \(3[12] °C\) \(about [\d.]+ points a day of this battery\)/);
    expect(capUn).not.toContain('at an unknown board temperature');
    // The figure is the band's at 32 °C (the wider edge of the 31 °C bin) on this board, not the unknown board's.
    const { currentOffsetBandA } = require('../src/domain/bands');
    const mA = Math.round(currentOffsetBandA({ deviceId: '441d644f733a', shuntMicroOhm: 100, zeroed: false }, 32).a * 1000);
    expect(capUn).toContain(`${mA} mA`);
    // A 50 µΩ shunt doubles it (universality).
    const un50 = socHistory({ raw, rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0, hours, ratedAh: 50,
      zeroed: 0, cal: { deviceId: '441d644f733a', shuntMicroOhm: 50, zeroed: false }, deviceId: '441d644f733a' });
    expect(socHistoryCaption(un50, 0)).toContain(`${2 * mA} mA`);
    // Zeroed at 25 °C (before the window): the drift caveat, whether or not a band is drawn.
    const zcal = { deviceId: '441d644f733a', shuntMicroOhm: 100, zeroed: true, zeroTempC: 25, zeroedAtS: base - 86400 };
    const z = socHistory({ raw, rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0, hours, ratedAh: 50, zeroed: 1, cal: zcal, deviceId: '441d644f733a' });
    const capZ = socHistoryCaption(z, 1);
    expect(capZ).toContain('Zeroed at 25 °C; the current channel drifts about');
    expect(capZ).not.toContain('never been zeroed');
    const zBand = socHistory({ raw, rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0, hours, ratedAh: 50, zeroed: 1, cal: zcal,
      deviceId: '441d644f733a', countAnchors: [a12(base)] });
    expect(zBand.counted.some((p) => p.lo != null)).toBe(true);
    expect(socHistoryCaption(zBand, 1)).toContain('Zeroed at 25 °C; the current channel drifts about');
    // The devices row says unzeroed while the snapshot says zeroed: unzeroed (zeroed only when both say so).
    const disagree = socHistory({ raw, rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0, hours, ratedAh: 50, zeroed: 0, cal: zcal, deviceId: '441d644f733a' });
    expect(disagree.caveats!.zeroedNow).toBe(false);
    expect(socHistoryCaption(disagree, 0)).toContain('never been zeroed');
  });

  test('no log summary passed is not a fault: its own reason, out of the fault sentence (B4.2 review)', () => {
    const raw = Array.from({ length: 6 }, (_, i) => ({ hour_s: base + i * H, soc: 0.9 }));
    const h = socHistory({ raw, rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0, ratedAh: 50, zeroed: 0,
      deviceId: '441d644f733a', countAnchors: [a12(base)] });
    expect(h.breaks!.fault).toBe(0);
    expect(h.unsummarized).toBe(6);
    expect(h.counted.every((p) => p.lo == null)).toBe(true);
    const cap = socHistoryCaption(h, 0);
    expect(cap).toContain('6 hours carry no band because the log summary the band is built from was not read here.');
    expect(cap).not.toContain('after a fault');
    // Control: with summaries passed, a missing hour IS a gap in the log.
    const gap = socHistory({ raw, rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0, ratedAh: 50, zeroed: 0,
      deviceId: '441d644f733a', countAnchors: [a12(base)], hours: raw.filter((_, i) => i !== 2).map((r) => quietHour(r.hour_s)) });
    expect(gap.breaks!.fault).toBeGreaterThan(0);
    expect(gap.unsummarized).toBeUndefined();
  });

  test('byte anchors with no reading: one per anchor, not one per read, and not a re-anchor for the longest stretch (B4.2 review)', () => {
    const fw = '0.34.0';
    const OCV_UNANCHORED = 1 << 5;
    // Three reads an hour apart naming the same unplaced anchor (age code moving 5 h -> 6 h -> 7 h).
    const reads = [5, 6, 7].map((k) => ({
      read_at: base + 10 * H + (k - 5) * H, firmware: fw, flags: OCV_UNANCHORED,
      anchor_byte: encodeAnchorByte(true, 'rested65orRestored', k * H - 1800),
      last_ocv_epoch: base + 9 * H, last_ocv_volts: 12.7, last_ocv_temp_c: 25, last_ocv_rested_s: 3900,
    }));
    const a = socAnchorsFrom({ reads, firmware: fw });
    const pseudo = a.filter((x) => x.source === 'byte' && x.volts == null);
    expect(pseudo.length).toBe(1);
    // At the OLDEST edge any of them names (the widest band).
    expect(pseudo[0].epochS).toBe(Math.min(...reads.map((r, i) => r.read_at - (5 + i) * H)));
    // Not merged across an anchor whose reading is known: two wide (4 h) windows that overlap, a known anchor between their edges.
    const wide = (readAt: number, age: number) => ({ read_at: readAt, firmware: fw, flags: OCV_UNANCHORED,
      anchor_byte: encodeAnchorByte(true, 'rested65orRestored', age), last_ocv_epoch: base + 3 * H, last_ocv_volts: 12.7, last_ocv_temp_c: 25, last_ocv_rested_s: 3900 });
    const pA = wide(base + 50 * H, 40 * H);   // [7 h, 11 h]
    const pB = wide(base + 52 * H, 42 * H);   // [9 h, 13 h]
    const known = { read_at: base + 8 * H, firmware: fw, flags: 0, anchor_byte: encodeAnchorByte(true, 'rested12h', H),
      last_ocv_epoch: base + 7.5 * H, last_ocv_volts: 12.6, last_ocv_temp_c: 25, last_ocv_rested_s: 13 * H };
    expect(socAnchorsFrom({ reads: [pA, pB], firmware: fw }).filter((x) => x.volts == null).length).toBe(1);
    const split = socAnchorsFrom({ reads: [known, pA, pB], firmware: fw });
    expect(split.filter((x) => x.volts == null).map((x) => x.epochS)).toEqual([base + 7 * H, base + 9 * H]);
    expect(split.some((x) => x.epochS === base + 7.5 * H && x.volts === 12.6)).toBe(true);
    // Hours after a volts-null anchor: 'anchorUnknown', not 'range too wide'; the stretch is not shortened by it.
    const raw = Array.from({ length: 30 }, (_, i) => ({ hour_s: base + i * H, soc: 0.9 }));
    const hours = raw.map((r) => quietHour(r.hour_s));
    const h = socHistory({ raw, rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0, hours, ratedAh: 50, zeroed: 0,
      deviceId: '441d644f733a', countAnchors: [a12(base), ...a] });
    expect(h.anchorNoReading).toBeGreaterThan(0);
    expect(h.breaks!.withheld).toBe(0);
    expect(h.longestUnanchoredH).toBe(30);
    expect(socHistoryCaption(h, 0)).toContain('the reading the count was last anchored on is not one this phone holds');
  });

  describe('an hour that holds a re-anchor is banded only when every anchor in it gives a band (B4.2 review round 2)', () => {
    const raw = Array.from({ length: 12 }, (_, i) => ({ hour_s: base + i * H, soc: 0.85 }));
    const hours = raw.map((r) => quietHour(r.hour_s));
    const run = (countAnchors: SocAnchor[], over: Record<string, unknown> = {}) => socHistory({
      raw, rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0, hours, countAnchors, ratedAh: 50, zeroed: 0,
      cal: { deviceId: '441d644f733a', shuntMicroOhm: 100, zeroed: false }, deviceId: '441d644f733a', ...over,
    });
    const inner = base + 6 * H + 900;

    test("the reviewer's repro: a 65-minute re-anchor 6 h 15 min after a 12 h anchor - hour 6 gets no band", () => {
      const h = run([a12(base), a12(inner, { kind: 'rested65orRestored', parkedS: 3900 })]);
      // Before the fix hour 6 was drawn Rough [63.8, 91.6] from the 12 h anchor alone, though 45 of its 60 minutes
      // average a count re-anchored on a reading whose band is wider than the Rough bar.
      expect(h.counted[5].lo).toBeDefined();
      expect(h.counted[6].lo).toBeUndefined();
      expect(h.counted.slice(6).every((p) => p.lo == null)).toBe(true);
      expect(h.breaks!.withheld).toBe(6);
    });

    test('two bandable anchors: the hour is banded with the union, never narrower than the earlier anchor alone', () => {
      const both = run([a12(base), a12(inner, { volts: 12.45 })]);
      const only = run([a12(base)]);
      const w = (x: SocHistory, i: number) => x.counted[i].hi! - x.counted[i].lo!;
      expect(both.counted[6].lo).toBeDefined();
      expect(w(both, 6)).toBeGreaterThanOrEqual(w(only, 6) - 1e-9);
      // The union holds the inner anchor's own band too: the hour after (that anchor's count alone) is not wider
      // on its anchor term than the straddling hour.
      expect(both.counted[7].lo).toBeDefined();
    });

    test('a re-anchor inside the hour on a reading this phone does not hold: that reason, from that hour on', () => {
      const h = run([a12(base), a12(inner, { volts: null, source: 'byte' })]);
      expect(h.counted[6].lo).toBeUndefined();
      expect(h.anchorNoReading).toBe(6);
      expect(h.breaks!.withheld).toBe(0);
      expect(socHistoryCaption(h, 0)).toContain('6 hours carry no band because the reading the count was last anchored on is not one this phone holds');
    });

    test('a frozen (or unjudged) anchor temperature is its own reason, with a singular verb for one hour', () => {
      const one = socHistory({
        raw: raw.slice(0, 7), rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0, hours, ratedAh: 50, zeroed: 0,
        deviceId: '441d644f733a', countAnchors: [a12(base), a12(inner, { tempValid: false, tempC: 19.625 })],
      });
      expect(one.counted[6].lo).toBeUndefined();
      expect(one.anchorTempInvalid).toBe(1);
      expect(one.anchorNoReading).toBeUndefined();
      const cap = socHistoryCaption(one, 0);
      expect(cap).toContain('1 hour carries no band because the temperature of the reading the count was last anchored on was not a measurement');
      expect(cap).not.toContain('is not one this phone holds');
      // Not judged (null) is not measured either: anchorBand alone would have banded it.
      const unjudged = run([a12(base, { tempValid: null })]);
      expect(unjudged.counted.every((p) => p.lo == null)).toBe(true);
      expect(unjudged.anchorTempInvalid).toBe(12);
    });

    test('no battery rating or no known chemistry: its own reason, not "range too wide"', () => {
      const h = run([a12(base)], { ratedAh: null, ratedCca: null });
      expect(h.counted.every((p) => p.lo == null)).toBe(true);
      expect([h.noRating, h.breaks!.withheld]).toEqual([12, 0]);
      expect(socHistoryCaption(h, 0)).toContain("12 hours carry no band because the battery has no rating or no known chemistry, so the count's range cannot be put in points.");
      expect(socHistoryCaption(h, 0)).not.toContain('too wide to draw');
      expect(run([a12(base)], { chemistry: 'nonsense' }).noRating).toBe(12);
    });
  });

  describe("each window is banded under the calibration it was counted under (tripCalAt's rule; B4.2 review round 2)", () => {
    const raw = Array.from({ length: 6 }, (_, i) => ({ hour_s: base + i * H, soc: 0.85 }));
    const hot = raw.map((r) => quietHour(r.hour_s, { bins: { 40: 3600 } }));
    const dev = '441d644f733a';
    const zeroedCal = { deviceId: dev, shuntMicroOhm: 100, zeroed: true, zeroTempC: 25, zeroedAtS: base - 86400 };
    const width = (cal: Record<string, unknown> | undefined, over: Record<string, unknown> = {}) => {
      const h = socHistory({ raw, rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0, hours: hot, ratedAh: 50,
        zeroed: 1, ...(cal ? { cal } : {}), deviceId: dev, countAnchors: [a12(base)], ...over });
      return { w: h.counted[5].hi! - h.counted[5].lo!, q: h.bandQ!, h };
    };

    test('a zero of unknown age (the zeroed-only form) never narrows a past window; the caveat still says zeroed now', () => {
      const zeroedOnly = width(undefined);
      const unzeroed = width(undefined, { zeroed: 0 });
      expect(zeroedOnly.w).toBeCloseTo(unzeroed.w, 9);
      expect(zeroedOnly.q.terms.some((t) => t.id === 'offset-csa-max')).toBe(true);
      expect(zeroedOnly.h.caveats!.zeroedNow).toBe(true);
      // Control: a zero known to predate the window narrows it.
      expect(width(zeroedCal).w).toBeLessThan(unzeroed.w);
      // The devices row disagrees: unzeroed.
      expect(width(zeroedCal, { zeroed: 0 }).w).toBeCloseTo(unzeroed.w, 9);
    });

    test('the itc and the shunt check apply only from when each took effect (unknown = not applied)', () => {
      const noItc = width(zeroedCal).w;
      const itcBefore = width({ ...zeroedCal, itcCountsPerC: 3, itcAtS: base - 3600 }).w;
      const itcAfter = width({ ...zeroedCal, itcCountsPerC: 3, itcAtS: base + 86400 }).w;
      const itcUnknown = width({ ...zeroedCal, itcCountsPerC: 3, itcAtS: null }).w;
      expect(itcBefore).toBeLessThan(noItc);
      expect([itcAfter, itcUnknown].map((x) => x.toFixed(9))).toEqual([noItc.toFixed(9), noItc.toFixed(9)]);
      const verifiedAfter = width({ ...zeroedCal, shuntVerified: true, shuntVerifiedAtS: base + 86400 });
      expect(verifiedAfter.q.caps).toContain('unverified-shunt');
      expect(width({ ...zeroedCal, shuntVerified: true, shuntVerifiedAtS: base - 3600 }).q.caps).not.toContain('unverified-shunt');
    });

    test('the self-current flag likewise: set after the window, or at an unknown time, is not applied', () => {
      const label = (x: ReturnType<typeof width>) => x.q.terms.find((t) => t.id === 'self-current')!.label;
      expect(label(width({ ...zeroedCal, selfCurrentSet: true, selfCurrentAtS: base - 3600 }))).toContain('(measured)');
      expect(label(width({ ...zeroedCal, selfCurrentSet: true, selfCurrentAtS: base + 86400 }))).toContain('not measured');
      expect(label(width({ ...zeroedCal, selfCurrentSet: true, selfCurrentAtS: null }))).toContain('not measured');
      // B5.3 review round 2: an ABSENT effect time is unknown too (socCharge.selfSubtractedFrom's rule); it was applied.
      expect(label(width({ ...zeroedCal, selfCurrentSet: true }))).toContain('not measured');
    });
  });
});

describe('733a: the charge history (SOC-6, OCV-1; in-sample regression pins)', () => {
  const H = 3600;
  const dev = fx.header.device;
  const samples = fx.samples.filter((s) => s.volts != null && s.epoch_s > 0);
  const rows = samples.map((s) => ({
    epoch_s: s.epoch_s, volts: s.volts, amps: s.amps, temp_c: s.temp_c,
    tempValid: !excludedFor(s.dq, 'temperature'), excluded: excludedFor(s.dq, 'charge'),
  }));
  const hours = socHistoryHours(rows);
  const bySoc = new Map<number, { n: number; sum: number }>();
  for (const s of samples) {
    if (s.soc == null || !Number.isFinite(s.soc)) continue;
    const h = Math.floor(s.epoch_s / H) * H;
    const b = bySoc.get(h) ?? { n: 0, sum: 0 };
    b.n += 1; b.sum += s.soc; bySoc.set(h, b);
  }
  const raw = [...bySoc.entries()].map(([hour_s, b]) => ({ hour_s, soc: b.sum / b.n })).sort((a, b) => a.hour_s - b.hour_s);
  const frozenOcv = new Set(fx.estimator.filter((r) => r.last_ocv_temp_frozen).map((r) => r.last_ocv_epoch_true_s ?? r.last_ocv_epoch));
  const countAnchors = socAnchorsFrom({
    readings: boardOcvOf(fx.estimator), reads: fx.estimator, firmware: null,
    tempInvalidAt: (e) => frozenOcv.has(e),
  });
  const cal = chargeCalFromSnapshots(fx.calibration.map((c) => ({ ...c })), dev);
  const args = {
    raw, rollups: [], anchors: anchors733.map((x) => ({ ...x })), chemistry: chem, sinceS: 0, hours, countAnchors,
    rebootSpans: rebootSpansFrom(fx.estimator), ratedAh: fx.header.battery.rated_ah, ratedCca: fx.header.battery.rated_cca,
    cal, deviceId: dev, voltsCalibratedAt: () => false,
  };
  const h = socHistory(args);

  test('no filled dot on 733a (nothing reaches Good: uncalibrated voltage, unresolved beyond-12 h term)', () => {
    expect(h.rested.some((r) => r.settled)).toBe(false);
    expect(h.rested.every((r) => r.tier === 'estimated' || r.tier === 'rough')).toBe(true);
    expect([h.rested.length, h.withheld ?? 0, h.notPlotted ?? 0]).toEqual(PIN.dots);
  });

  test('the band breaks at the 10-18 rail interval and stays broken until the next re-anchor', () => {
    // The first row on 10-18 the policy excludes for 'charge' because of RAIL (the +1200 A ground-test cranks).
    const railRow = samples.find((s) => (s.dq & 4) !== 0 && s.epoch_s > 1792200000);
    expect(railRow).toBeDefined();
    const railH = Math.floor(railRow!.epoch_s / H) * H;
    const nextAnchor = countAnchors.find((x) => x.epochS > railRow!.epoch_s)?.epochS ?? Infinity;
    const after = h.counted.filter((p) => p.t >= railH && p.t < Math.floor(nextAnchor / H) * H + H);
    expect(after.length).toBeGreaterThan(0);
    expect(after.every((p) => p.lo == null)).toBe(true);
    // It breaks because of the rail row itself (a fault in its hour), not only the restart that night.
    expect(hours.find((x) => x.hour_s === railH)!.fault).toBe(true);
    const noReboots = socHistory({ ...args, rebootSpans: [] });
    expect(noReboots.counted.filter((p) => p.t >= railH && p.t < Math.floor(nextAnchor / H) * H + H).every((p) => p.lo == null)).toBe(true);
    expect(h.counted.length).toBe(raw.length);
    const bandedN = h.counted.filter((p) => p.lo != null).length;
    expect([h.counted.length, bandedN, h.breaks]).toEqual(PIN.counted);
    expect({ noReading: h.anchorNoReading ?? 0, tempInvalid: h.anchorTempInvalid ?? 0, unbandable: h.anchorUnbandable ?? 0 }).toEqual(PIN.anchorReasons);
    // The anchors behind them: held readings (volts known) with a frozen temperature.
    const tempHours = h.counted.filter((p) => p.lo == null).map((p) => p.t);
    const behind = new Set(tempHours.map((t) => countAnchors.filter((x) => x.epochS <= t).pop()).filter((x) => x && x.tempValid === false && x.volts != null));
    expect([...behind].map((x) => [new Date(x!.epochS * 1000).toISOString().slice(0, 19), Math.round(x!.volts! * 1000) / 1000]))
      .toEqual(expect.arrayContaining([['2026-10-19T17:13:19', 12.57], ['2026-10-20T15:02:35', 12.607]]));
    const cap = socHistoryCaption(h, 0);
    expect(cap).toContain('3 hours carry no band because the temperature of the reading the count was last anchored on was not a measurement');
    expect(cap).not.toContain('is not one this phone holds');
  });
});

/* ------------------------------------------------------------------ *
 * Universality: B2.3's synthetic batteries (SYNTHETIC, MODEL-CONDITIONAL) and the second real board
 * ------------------------------------------------------------------ */

describe('across ratings, capacities, chemistries and loads (B2.3 synthetic batteries; model-conditional)', () => {
  // The same six batteries sohUniversality grades: CCA 350-1000, Ah 40-100, flooded / AGM / EFB, four starter loads.
  const specs = [
    { cca: 350, ah: 40, chem: Chemistry.Flooded, vehicle: 'quiet', soh: 0.9 },
    { cca: 450, ah: 45, chem: Chemistry.AGM, vehicle: 'smart-alt', soh: 0.7 },
    { cca: 640, ah: 50, chem: Chemistry.Flooded, vehicle: 'camry', soh: 0.62 },
    { cca: 750, ah: 70, chem: Chemistry.EFB, vehicle: 'chatty', soh: 0.85 },
    { cca: 900, ah: 90, chem: Chemistry.Flooded, vehicle: 'quiet', soh: 0.55 },
    { cca: 1000, ah: 100, chem: Chemistry.AGM, vehicle: 'camry', soh: 0.75 },
  ] as const;
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { makeBattery } = require('../test-support/synth/battery');
  const { makeScenario } = require('../test-support/synth/scenario');
  const { OCTOBER_NORTH_TEXAS } = require('../test-support/synth/thermal');
  const { firmwareTimeline, captureRevFor } = require('../src/domain/firmwareTimeline');
  const { restedStart } = require('../src/domain/restClass');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const runs = specs.map((sp, i) => {
    const sc = makeScenario({
      battery: makeBattery({ cca: sp.cca, ah: sp.ah, chem: sp.chem, seed: 100 + i, derateTrue: 0.42, sohTrue: sp.soh, curveVariant: 'cdr' }),
      vehicle: sp.vehicle, climate: OCTOBER_NORTH_TEXAS, days: 21, drivesPerDay: 3, seed: 200 + i, crankNoise: { soakedStep: 0.012 },
    });
    const rows = sc.fixture.samples.map((s: { epoch_s: number; volts: number; amps: number }) => ({ epoch_s: s.epoch_s, volts: s.volts, amps: s.amps }));
    const fw = sc.fixture.header.firmware_timeline[0];
    const end = sc.fixture.samples[sc.fixture.samples.length - 1].epoch_s;
    const tl = firmwareTimeline(sc.fixture.header.device, [{ read_at: fw.from_s!, firmware: fw.version }, { read_at: end, firmware: fw.version }]);
    const all = sc.fixture.cranks.map((c: CrankEvent) => ({ seq: c.seq, epochS: c.epochS }));
    const cranks: GradedCrank[] = sc.fixture.cranks.map((c: any) => {
      const { ctx: _c, row: _r, batteryId: _b, ...ev } = c;
      return { ...ev, restClass: restedStart(c, rows, { cranks: all }), captureRev: captureRevFor(c, tl).rev };
    });
    const input = { cranks, ratedCca: sp.cca, chemistry: sp.chem, ratedAh: sp.ah, deviceId: sc.fixture.header.device };
    return { sp, end, cranks, input, series: sohHistory(input) };
  });

  test('on every battery the newest health point IS the headline over the same 45-day window (history and headline agree)', () => {
    for (const { sp, cranks, input, series } of runs) {
      expect([sp.cca, series.length > 0]).toEqual([sp.cca, true]);
      const last = series[series.length - 1];
      const newestFirst = [...cranks].sort((a, b) => (b.epochS! - a.epochS!) || (b.seq - a.seq));
      const nowS = last.t + 3600;
      const head = computeSoh({ ...input, cranks: headlineWindow(newestFirst, nowS), legacyCranks: newestFirst.slice(0, HEADLINE_CRANK_WINDOW), now: nowS });
      expect([sp.cca, last.soh]).toEqual([sp.cca, head.soh]);
      expect([sp.cca, last.q?.tier]).toEqual([sp.cca, head.q?.tier]);
      // Every point's interval holds its own point, and the full interval is never narrower than the precision one.
      for (const p of series) {
        expect(p.precisionLo! <= p.soh + 1e-12 && p.soh <= p.precisionHi! + 1e-12).toBe(true);
        if (p.lo != null) expect(p.lo).toBeLessThanOrEqual(p.precisionLo! + 1e-12);
      }
    }
  });

  test('the resistance chart plots exactly the measurement-grade starts on every battery, each with its whisker', () => {
    for (const { sp, cranks } of runs) {
      const pts = resistanceTrendPoints(cranks, { chemistry: sp.chem });
      const graded = cranks.filter((c) => isMeasurementGrade(c, sp.chem) && c.epochS != null);
      expect([sp.cca, pts.length]).toEqual([sp.cca, graded.length]);
      for (const p of resistanceChartSeries(pts).points) expect(p.whisker).toBeGreaterThan(0);
    }
  });

  test('the charge band is in points of THIS battery: the same offset over the same hours is 100/35 as wide on 35 Ah as on 100 Ah', () => {
    const H = 3600;
    const base = 1790000000 - (1790000000 % H);
    const raw = Array.from({ length: 13 }, (_, i) => ({ hour_s: base + i * H, soc: 0.85 }));
    const hours: SocHour[] = raw.map((r) => ({ hour_s: r.hour_s, bins: { 25: 3600 }, invalidS: 0, chargeAh: 0, dischargeAh: 0, fault: false, source: 'raw' }));
    const anc: SocAnchor = { epochS: base, kind: 'rested12h', volts: 12.62, tempC: 25, tempValid: true, parkedS: 13 * H, voltsCalibrated: true, source: 'reading' };
    const offsetPts = (ah: number) => {
      const h = socHistory({ raw, rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0, hours, countAnchors: [anc], ratedAh: ah, zeroed: 0, deviceId: '441d644f733a' });
      return h.bandQ!.terms.filter((t) => t.group === 'offset').reduce((s, t) => s + t.hi, 0);
    };
    expect(offsetPts(35) / offsetPts(100)).toBeCloseTo(100 / 35, 9);
    // And CCA/10 when no Ah is given: capped capacity-from-cca (Rough at best).
    const fromCca = socHistory({ raw, rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0, hours, countAnchors: [anc], ratedAh: null, ratedCca: 500, zeroed: 0, deviceId: '441d644f733a' });
    expect(fromCca.bandQ == null || fromCca.bandQ.caps.includes('capacity-from-cca')).toBe(true);
  });
});

describe('the second real board, 7402 (cross-board refusal check; in-sample)', () => {
  const f2 = loadFixture('441d644f7402_20260925_20261002');
  const chem2 = f2.header.battery.chemistry as Chemistry;
  const vs2 = crankVerdicts(f2);
  const marked2 = vs2.map((v) => v.app);

  test('no health point and no chart point: every record is refused (interleaved streams, no-start)', () => {
    expect(vs2.every((v) => v.refusal != null)).toBe(true);
    expect(sohHistory({ cranks: marked2, ratedCca: f2.header.battery.rated_cca, chemistry: chem2, restedOcv: crankAnchorsOf(f2) })).toEqual([]);
    expect(resistanceTrendPoints(marked2, { chemistry: chem2, anchors: crankAnchorsOf(f2) })).toEqual([]);
  });

  test('no charge band on its car period: CLOCK_UNRELIABLE excludes every row for charge', () => {
    const samples = f2.samples.filter((s) => s.volts != null && s.epoch_s > 0);
    const hours = socHistoryHours(samples.map((s) => ({
      epoch_s: s.epoch_s, volts: s.volts, amps: s.amps, temp_c: s.temp_c,
      tempValid: !excludedFor(s.dq, 'temperature'), excluded: excludedFor(s.dq, 'charge'),
    })));
    const carRows = samples.filter((s) => excludedFor(s.dq, 'charge'));
    expect(carRows.length).toBeGreaterThan(0);
    const carHours = new Set(carRows.map((s) => Math.floor(s.epoch_s / 3600) * 3600));
    expect(hours.filter((h) => carHours.has(h.hour_s)).every((h) => h.fault)).toBe(true);
  });
});

describe('crankCcaShown: the crank screen\'s implied-CCA range (PRE-4; B4.2 review round 3; synthetic)', () => {
  const { crankRTerms, cdrCurveUncertainty, impliedCcaRange } = require('../src/domain/bands');
  const { qualify } = require('../src/domain/qualifier');
  const { resistanceAt25C_Cdr } = require('../src/domain/estimation');
  const rOhm = 0.0062;
  const rQ = (() => { const b = crankRTerms(rOhm * 1000); return qualify('r_mohm', rOhm * 1000, b.terms, b.caps); })();
  const at = (tempC: number) => crankCcaShown({ rOhm, r25Ohm: resistanceAt25C_Cdr(rOhm, tempC), tempC, rQ });

  it('at 21 °C or warmer: R\'s range and the derate only, at R\'s tier', () => {
    expect(rQ.tier).toBe('estimated');
    const r25 = resistanceAt25C_Cdr(rOhm, 25);
    const s = at(25)!;
    expect(cdrCurveUncertainty(25)).toBe(0);
    expect(s.lo).toBeCloseTo(impliedCcaRange(r25 * (rQ.hi / (rOhm * 1000))).lo, 9);
    expect(s.hi).toBeCloseTo(impliedCcaRange(r25 * (rQ.lo / (rOhm * 1000))).hi, 9);
    expect(s.tier).toBe('estimated');
    expect(s.coldCapped).toBe(false);
  });

  it.each([10, 0, -20])('at %d °C: the range also carries the cold-curve width u, R25 x (1 ± u), and is capped Rough', (tempC) => {
    const r25 = resistanceAt25C_Cdr(rOhm, tempC);
    const u = cdrCurveUncertainty(tempC);
    expect(u).toBeGreaterThan(0);
    const m = rOhm * 1000;
    const without = { lo: impliedCcaRange(r25 * (rQ.hi / m)).lo, hi: impliedCcaRange(r25 * (rQ.lo / m)).hi };
    const s = at(tempC)!;
    // Wider on both sides than R's range alone, by exactly the whisker's ± r25·u.
    expect(s.lo).toBeCloseTo(without.lo / (1 + u), 9);
    expect(s.hi).toBeCloseTo(without.hi / (1 - u), 9);
    expect(s.lo).toBeLessThan(without.lo);
    expect(s.hi).toBeGreaterThan(without.hi);
    // Never narrower than the history whisker's R25 interval [r25(1-u), r25(1+u)] at R's own edges.
    expect(s.hi).toBeGreaterThanOrEqual(impliedCcaRange(r25 * (1 - u) * (rQ.lo / m)).hi - 1e-9);
    expect(s.tier).toBe('rough');
    expect(s.coldCapped).toBe(true);
  });

  it('refuses (null) when R is withheld or unqualified, or the temperature is missing or non-finite', () => {
    const r25 = resistanceAt25C_Cdr(rOhm, 25);
    const withheld = { ...rQ, tier: 'withheld', value: null, lo: null, hi: null };
    expect(crankCcaShown({ rOhm, r25Ohm: r25, tempC: 25, rQ: withheld })).toBeNull();
    expect(crankCcaShown({ rOhm, r25Ohm: r25, tempC: 25, rQ: null })).toBeNull();
    expect(crankCcaShown({ rOhm, r25Ohm: r25, tempC: null, rQ })).toBeNull();
    expect(crankCcaShown({ rOhm, r25Ohm: r25, tempC: NaN, rQ })).toBeNull();
    expect(crankCcaShown({ rOhm, r25Ohm: null, tempC: 25, rQ })).toBeNull();
  });
});

describe('unionTerms: a straddling hour\'s two sides (B4.2 review round 3; synthetic)', () => {
  const term = (id: string, lo: number, hi: number, resolved: boolean): any => ({ id, label: id, kind: 'sigma', lo, hi, resolved });
  it('each term at its widest, and resolved only when both sides resolved it', () => {
    const u = unionTerms([term('a', 1, 2, true), term('b', 3, 1, true)], [term('a', 2, 1, false), term('c', 1, 1, false)]);
    expect(u).toEqual([term('a', 2, 2, false), term('b', 3, 1, true), term('c', 1, 1, false)]);
    // Either order: an unresolved side keeps the union unresolved.
    expect(unionTerms([term('a', 2, 1, false)], [term('a', 1, 2, true)])).toEqual([term('a', 2, 2, false)]);
    expect(unionTerms([term('a', 2, 1, true)], [term('a', 1, 2, true)])).toEqual([term('a', 2, 2, true)]);
  });
});

/* ------------------------------------------------------------------ *
 * A crank inside a window that excludes its resistance (D20, D40; B4.2 review round 4)
 * ------------------------------------------------------------------ */

describe('crankRExcludedBy / crankRExclusionText (the crank screen and the history list, D20)', () => {
  it('synthetic: every kind whose policy excludes crank_r, and none other', () => {
    expect(crankRExcludedBy(['GROUND_TEST'])).toEqual(['GROUND_TEST']);
    expect(crankRExcludedBy(['TEMP_FROZEN', 'GROUND_TEST'])).toEqual(['GROUND_TEST']);
    expect(crankRExcludedBy(['RAIL', 'BOOT_BURST', 'INSTALL_CHANGE', 'BENCH']).sort()).toEqual(['BENCH', 'BOOT_BURST', 'INSTALL_CHANGE', 'RAIL']);
    // Temperature-only and time-only kinds leave the resistance alone; an unknown kind is ignored, not trusted.
    expect(crankRExcludedBy(['TEMP_FROZEN', 'TEMP_INVALID', 'CLOCK_SHIFTED', 'INTERLEAVED', 'NOT_A_KIND'])).toEqual([]);
    expect(crankRExcludedBy(undefined)).toEqual([]);
    expect(crankRExclusionText(['TEMP_FROZEN'])).toBeNull();
    expect(crankRExclusionText(['TEMP_FROZEN', 'GROUND_TEST'])).toBe(
      'Not comparable: this start falls in a window excluded for crank resistance (ground test) - its current and voltage reference come from a different measurement setup. No resistance is taken from it, and the health figure leaves it out.');
    expect(crankRExclusionText(['RAIL'])).toContain('(current channel at its rail) - its current reading there is not a measurement.');
    expect(crankDqExcludedBy(['BOOT_BURST', 'GROUND_TEST'], 'temperature')).toEqual(['BOOT_BURST']);
    expect(dqWindowWords(['GROUND_TEST', 'CLOCK_UNRELIABLE'])).toBe('ground test, clock unreliable');
  });

  it('733a real data (IN-SAMPLE REGRESSION PIN): exactly #79-94 lose their R, every one to the provisional ground test', () => {
    // #85-94 are real starts inside GROUND_TEST [10-18 02:50Z, 10-20 05:00Z) and, from #85, the TEMP_FROZEN run;
    // #79-84 are the not-a-start records in the 10-18 boot burst (and rails), also inside the ground test.
    const out = marked.filter((c) => crankRExcludedBy(c.dqKinds).length > 0);
    expect(out.map((c) => c.seq)).toEqual([79, 80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 93, 94]);
    for (const c of out) expect(crankRExcludedBy(c.dqKinds)).toContain('GROUND_TEST');
    const s85 = marked.find((c) => c.seq === 85)!;
    expect(s85.dqKinds).toContain('TEMP_FROZEN');
    expect(crankRExclusionText(s85.dqKinds)).toContain('(ground test)');
  });
});

describe('crankTempText (the trip screen\'s start rows; review round 5 note)', () => {
  const ann = (kind: string, from_s: number, to_s: number, device_id = 'D1') => ({ id: `${device_id}:${kind}:${from_s}`, device_id, kind, from_s, to_s,
    source: 'owner', detector: null, detector_version: null, params: null, note: null, retracted_at: null, created_at: 0, updated_at: 0 }) as any;
  test('a reading only when it is a measurement; never the raw value while the marks are unknown', () => {
    const c = { epochS: 1000, tempC: 19.625 };
    expect(crankTempText(null, [], 'D1')).toBe('—');                                       // marks not read: no temperature
    expect(crankTempText({ ...c, tempFrozen: true }, [], 'D1')).toBe('stuck');             // 733a #85 on
    expect(crankTempText(c, [ann('BOOT_BURST', 900, 1100)], 'D1')).toBe('—');              // a window excluding temperature
    expect(crankTempText(c, [ann('INTERLEAVED', 900, 1100)], 'D1')).toBe('—');
    expect(crankTempText(c, [ann('GROUND_TEST', 900, 1100)], 'D1')).toBe('20 °C');         // the ground test excludes current, not temperature
    expect(crankTempText(c, [ann('BOOT_BURST', 900, 1100, 'D2')], 'D1')).toBe('20 °C');    // another board's window
    expect(crankTempText({ epochS: 1000, tempC: null }, [], 'D1')).toBe('—');
    expect(crankTempText({ epochS: null, tempC: 25 }, [], 'D1')).toBe('—');               // undated: its windows are unknown
  });
});
