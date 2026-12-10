/**
 * B4.1 UI-VEHICLE: what the vehicle screen and the fleet card say about each qualified figure
 * (src/domain/vehicleView.ts) and the health colour and label from the full interval (src/ui/theme.ts).
 *
 * Labels:
 *  - unit cases: SYNTHETIC inputs, exact expectations;
 *  - universality: SYNTHETIC, MODEL-CONDITIONAL - B2.3's makeBattery truths through computeSoh. The in-box
 *    stratum draws the derate from the same 0.35-0.50 box the derate term is built from, so its coverage
 *    holds by construction and is NOT evidence (C13); it only shows the construction holds across CCA,
 *    Ah and chemistry. The out-of-box stratum shows what happens outside it.
 */
import { CFlag, Chemistry, RawFlag, TFlag, type CrankEvent } from '../src/device/contract';
import { displayRange, qualify, type Cap, type Qualified, type Term } from '../src/domain/qualifier';
import {
  cdrTempFactor, computeSoh, type GradedCrank, type SohResult,
} from '../src/domain/sohEstimation';
import { ocvFromSoc, REST } from '../src/domain/chemistry';
import type { WearTrend } from '../src/domain/wearTrend';
import { encodeAnchorByte } from '../src/domain/rawState';
import {
  GAUGE_UNLOCKS_MAX, HEALTH_STALE_AFTER_S, ageAtMostText, boardAnchorText, ccaRangeShort, ccaRangeText, chargeDetail, crankTempVoid,
  gaugeView, headlineSubset, healthTempCaption, healthTermLines, isParkedQuietCurrent, liveCurrentText, ocvHorizonText, parkedCurrentText,
  historyCountAnchors, ratedBasisCaption, reanchorEpochs, restCard, restInputsFromS, restOcvExclusion, restsCalibratedPerRest, restVoltsCalibrated, rinJumpCard,
  staleHealthLine, tierReasonLine, topUnlocks, UNTIERED_PROVISIONAL_TEXT, untieredProvisionalLine, wearCard,
} from '../src/domain/vehicleView';
import { buildRests, latestBest, mainReading65 } from '../src/domain/restReadings';
import { socHistory, socHistoryHours, type SocAnchor } from '../src/domain/history';
import { restVoltageMethods } from '../src/domain/methodsRest';
import { CCA_DERATE, CCA_DERATE_PLAUSIBLE, SOH_REPLACE_BELOW, SOH_WATCH_BELOW } from '../src/domain/sohEstimation';
import { healthColor, healthLabel, lightTheme as t } from '../src/ui/theme';
import { makeBattery } from '../test-support/synth/battery';

const T0 = 1_790_000_000;
const D733 = '441d644f733a';

/** A health_pct Qualified with exactly [lo, hi] (fractions), value at the middle. */
function hq(lo: number, hi: number, tier: 'estimated' | 'rough' | 'withheld' = 'estimated'): Qualified {
  const v = (lo + hi) / 2;
  return { quantity: 'health_pct', value: tier === 'withheld' ? null : v * 100, lo: lo * 100, hi: hi * 100, tier, caps: [], terms: [], reason: '', unlocks: [] };
}

describe('theme: the health label and colour come from the full interval (SOH-8, TEM-6(2), D12)', () => {
  // ⚠️ RE-PINNED (OPEN_WORK.md E8, firmware 0.40.0): health is linear, 2 - R25/R_ref, and the lines are the
  // D3 ratio lines restated at the same resistance - replace R = 2 - 1/0.65 = 46.15 %, watch W = 75 %. The
  // replace line is not on any display grid, so "exactly at the line" cases sit one shown point either side.
  const R = SOH_REPLACE_BELOW, W = SOH_WATCH_BELOW;
  const L = (x: number) => 2 - 1 / x;   // a D3 ratio as linear health
  it('the plan\'s boundary cases (the D3 ratio intervals, restated)', () => {
    expect(healthLabel(hq(L(0.54), L(0.77)))).toBe('At replace line');
    expect(healthLabel(hq(L(0.61), L(0.86)))).toBe('Watch or replace - undetermined');
    expect(healthLabel(hq(L(0.81), L(0.95)))).toBe('Good');
  });

  it('every case of the rule, at the lines', () => {
    expect([R, W].map((x) => +x.toFixed(4))).toEqual([0.4615, 0.75]);
    expect(healthLabel(hq(0.75, 0.90))).toBe('Good');                       // lo >= watch
    expect(healthLabel(hq(0.60, 0.75))).toBe('At watch line');              // hi touches the watch line
    expect(healthLabel(hq(0.47, 0.74))).toBe('Watch');                      // lo shown 47, first point over 46.15
    expect(healthLabel(hq(0.40, 0.47))).toBe('At replace line');            // hi shown 47, over the replace line
    expect(healthLabel(hq(0.30, 0.46))).toBe('Replace');                    // hi shown 46, under 46.15
    // Judged on the range AS SHOWN (B4.1 review round 3): [30, 46.1] is shown "30–47%", which reaches the
    // replace line, so it is not 'Replace' beside it.
    expect(healthLabel(hq(0.30, 0.461))).toBe('At replace line');
    expect(healthLabel(hq(0.40, 0.75))).toBe('Watch or replace - undetermined');
    expect(healthLabel(hq(0.4, 0.9, 'withheld'))).toBe('Unknown');
    expect(healthLabel(null)).toBe('Unknown');
    expect(healthLabel({ tier: 'rough', value: 70, lo: null, hi: null })).toBe('Unknown');
  });

  it('B4.1 review round 3: the label is judged on the range as shown (outward-rounded), never on a narrower one', () => {
    // Rough [48, 73] is shown "45–75%" (5-point grid): it reaches under the replace line and touches the watch line.
    expect(displayRange(hq(0.48, 0.73, 'rough'))).toBe('45–75%');
    expect(healthLabel(hq(0.48, 0.73, 'rough'))).toBe('Watch or replace - undetermined');
    // Estimated [40, 46.05] is shown "40–47%": it reaches the replace line, so not 'Replace'.
    expect(displayRange(hq(0.40, 0.4605))).toBe('40–47%');
    expect(healthLabel(hq(0.40, 0.4605))).toBe('At replace line');
    // The colour follows the same shown edges: Rough [51, 90] is shown "50–90%", watch not bad; [49.5, 90] is "45–90%", bad.
    expect(healthColor(t, hq(0.51, 0.90, 'rough'))).toBe(t.watch);
    expect(healthColor(t, hq(0.495, 0.90, 'rough'))).toBe(t.bad);
    // Property: the label from the shown range is never more definite than the label from the raw band.
    const definite = new Set(['Good', 'Watch', 'Replace']);
    let seed = 11;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    for (let i = 0; i < 5000; i++) {
      const a = rnd() * 1.1, b = rnd() * 1.1;
      const lo = Math.min(a, b), hi = Math.max(a, b);
      for (const tier of ['estimated', 'rough'] as const) {
        const q = hq(lo, hi, tier);
        const shown = displayRange(q)!.match(/^(\d+)–(\d+)%$/)!;
        const label = healthLabel(q);
        if (label === 'Good') expect(+shown[1]).toBeGreaterThanOrEqual(W * 100);
        if (label === 'Replace') expect(+shown[2]).toBeLessThan(R * 100);
        if (label === 'Watch') { expect(+shown[1]).toBeGreaterThanOrEqual(R * 100); expect(+shown[2]).toBeLessThan(W * 100); }
        if (definite.has(label)) {
          // A definite label from the shown range is the same definite label from the raw band.
          if (label === 'Good') expect(lo).toBeGreaterThanOrEqual(W);
          if (label === 'Replace') expect(hi).toBeLessThan(R);
        }
      }
    }
  });

  it('colour: bad whenever the interval reaches under the replace line, watch under the watch line', () => {
    expect(healthColor(t, hq(0.45, 0.95))).toBe(t.bad);
    expect(healthColor(t, hq(0.47, 0.95))).toBe(t.watch);
    expect(healthColor(t, hq(0.74, 0.95))).toBe(t.watch);
    expect(healthColor(t, hq(0.75, 0.95))).toBe(t.good);
    expect(healthColor(t, null)).toBe(t.unknown);
    expect(healthColor(t, hq(0.3, 0.4, 'withheld'))).toBe(t.unknown);
  });

  it('property: no label claims a side of a line its interval spans (10,000 random intervals)', () => {
    let seed = 7;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    for (let i = 0; i < 10_000; i++) {
      const a = rnd() * 1.1, b = rnd() * 1.1;
      const lo = Math.min(a, b), hi = Math.max(a, b);
      const label = healthLabel(hq(lo, hi));
      if (label === 'Good') expect(lo).toBeGreaterThanOrEqual(W);
      if (label === 'Replace') expect(hi).toBeLessThan(R);
      if (label === 'Watch') { expect(lo).toBeGreaterThanOrEqual(R); expect(hi).toBeLessThan(W); }
      if (lo < R && hi >= R) expect(['At replace line', 'Watch or replace - undetermined']).toContain(label);
      // The shown edges are rounded outward, so a raw lo just over R may be shown under it (less definite).
      if (lo < W && hi >= W && lo >= R + 0.01) expect(label).toBe('At watch line');
    }
  });
});

describe('gaugeView: the number is its text, band, range and tier; withheld is "—" with the reason', () => {
  it('a figure', () => {
    const q = qualify('charge_pct', 72, [{ id: 'derate', label: 'x', kind: 'bound', lo: 10, hi: 6, resolved: true }]);
    const v = gaugeView(q);
    expect(v.label).toBe(q.tier === 'rough' ? '≈70%' : '≈72%');
    expect(v.band).toEqual([0.62, 0.78]);
    expect(v.range).toBe(q.tier === 'rough' ? '60–80%' : '62–78%');
    expect(v.unlocks).toEqual([]);
  });

  it('withheld: "—", the reason in the tier sentence, and at most three distinct unlocks', () => {
    const q: Qualified = {
      quantity: 'charge_pct', value: null, lo: null, hi: null, tier: 'withheld', caps: ['uncalibrated-volts'], terms: [],
      reason: 'the range is wider than the Rough bar',
      unlocks: ['Zero the current channel.', 'Check the voltage against a meter (`cal volts`, procedure P4).', 'Check the voltage against a meter (cal volts, procedure P4)', 'Wait.', 'Another.'],
    };
    const v = gaugeView(q);
    expect(v.label).toBe('—');
    expect(v.value01).toBeNull();
    expect(v.band).toBeNull();
    expect(v.tierSentence).toBe('No number: the range is wider than the Rough bar.');
    expect(v.unlocks).toEqual(['Zero the current channel.', 'Check the voltage against a meter (`cal volts`, procedure P4).', 'Wait.']);
    expect(topUnlocks(['a', 'b', 'c', 'd']).length).toBe(GAUGE_UNLOCKS_MAX);
  });

  it('E12 (Chris, 2026-11-04): a health_pct withheld only for width still shows a number and band', () => {
    const q: Qualified = {
      quantity: 'health_pct', value: null, lo: null, hi: null, tier: 'withheld', caps: [], terms: [],
      reason: 'the range is wider than the Rough bar', unlocks: ['More starts after 8 h or more of rest.'],
      wideRangeFigure: { value: 53.2, lo: 10, hi: 95 },
    };
    const v = gaugeView(q);
    // Same rounding as Rough: nearest 5.
    expect(v.label).toBe('≈55%');
    expect(v.value01).toBeCloseTo(0.532, 12);
    expect(v.band).toEqual([0.10, 0.95]);
    expect(v.range).toBe('10–95%');
    // The tier itself is unchanged: still withheld, still pilled "Withheld" - this is display only.
    expect(v.tier).toBe('withheld');
    expect(v.tierWord).toBe('Withheld');
    expect(v.tierSentence).toBe(
      "An estimate: what a new battery reads has not been measured. Treat it as Rough or worse.",
    );
    expect(v.reason).toBe('the range is wider than the Rough bar');
    expect(v.unlocks).toEqual(['More starts after 8 h or more of rest.']);
  });

  it('E12: charge_pct is untouched - qualify() never sets wideRangeFigure for it, so a width-withheld charge figure still shows "—"', () => {
    const terms: Term[] = [{ id: 'derate', label: 'x', kind: 'bound', lo: 40, hi: 40, resolved: true }];
    const q = qualify('charge_pct', 50, terms);
    expect(q.tier).toBe('withheld');
    expect(q.reason).toBe('the range is wider than the Rough bar');
    expect(q.wideRangeFigure).toBeUndefined();
    const v = gaugeView(q);
    expect(v.label).toBe('—');
    expect(v.value01).toBeNull();
    expect(v.band).toBeNull();
  });

  it('property: "Confirmed" is never shown with a cap or an unresolved term (2,000 random figures)', () => {
    let seed = 3;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const caps: Cap[] = ['uncalibrated-volts', 'rated-basis', 'rest-under-24h', 'single-observation'];
    for (let i = 0; i < 2000; i++) {
      const terms: Term[] = [{ id: 'derate', label: 'x', kind: 'bound', lo: rnd() * 4, hi: rnd() * 4, resolved: rnd() > 0.2 }];
      const cs = caps.filter(() => rnd() > 0.7);
      const v = gaugeView(qualify('health_pct', 50 + rnd() * 40, terms, cs));
      if (v.tierWord === 'Confirmed') { expect(cs).toEqual([]); expect(terms.every((x) => x.resolved)).toBe(true); }
    }
  });
});

describe('charge: the board count names its anchor kind and age (PRE-3)', () => {
  it('"counted since a 12-hour rested reading at most 31 h ago" - the age bound plus the time since the read, rounded up', () => {
    const nowS = T0 + 600;
    expect(boardAnchorText({ anchorKind: 'rested12h', anchorAgeMaxS: 30 * 3600, atS: T0 }, nowS)).toBe('counted since a 12-hour rested reading at most 31 h ago');
    expect(boardAnchorText({ anchorKind: 'rested65orRestored', anchorAgeMaxS: 3600, atS: T0 }, T0)).toBe('counted since the monitor\'s 65-minute reading or an anchor restored after a restart at most 60 min ago');
    expect(boardAnchorText({ anchorKind: 'rested12h', anchorAgeMaxS: null, atS: T0 }, nowS)).toBe('counted since a 12-hour rested reading; its age was not reported');
    expect(ageAtMostText(5401)).toBe('2 h');
  });

  it('only the board\'s count is prefixed; every other source keeps chargeFigure\'s detail', () => {
    const board = { anchorKind: 'rested12h' as const, anchorAgeMaxS: 3 * 3600, atS: T0 } as any;
    expect(chargeDetail({ source: 'board', detail: 'X.' }, board, T0)).toBe('Counted since a 12-hour rested reading at most 3 h ago. X.');
    expect(chargeDetail({ source: 'phone', detail: 'X.' }, board, T0)).toBe('X.');
    expect(chargeDetail({ detail: 'X.' }, null, T0)).toBe('X.');
  });
});

describe('health: the CCA range, the terms, the temperature caption, the stale line (PRE-4, SOH-6)', () => {
  it('CCA range: 5.4 x d / R25 over d in 0.35-0.50, rounded outward to 5', () => {
    // 5.4 x 0.35 / 0.00535 = 353.3 -> 350; 5.4 x 0.50 / 0.00535 = 504.7 -> 505.
    expect(ccaRangeText(0.00535)).toBe('cranks like 350–505 CCA');
    expect(ccaRangeShort(0.00535)).toBe('350–505 CCA');
    expect(ccaRangeText(null)).toBeNull();
    expect(ccaRangeText(0)).toBeNull();
  });

  it('the term lines name every term of the figure, in points', () => {
    const q: Qualified = {
      quantity: 'health_pct', value: 64, lo: 53, hi: 77, tier: 'estimated', caps: ['rated-basis'], reason: '', unlocks: [],
      terms: [
        { id: 'soh-precision', label: 'Rank interval', kind: 'bound', lo: 1.06, hi: 2.08, resolved: true },
        { id: 'derate', label: 'derate', kind: 'bound', lo: 10.7, hi: 12.2, resolved: true },
        { id: 'temp-curve', label: 'curve', kind: 'bound', lo: 1.54, hi: 1.54, resolved: true },
        { id: 'restart-r-bias', label: 'Starts within 8 h of a drive read high', kind: 'bound', lo: 2.8, hi: 0, resolved: false },
      ],
    };
    expect(healthTermLines(q, { set: 'rested', n: 10 } as any)).toEqual([
      'spread of the newest 10 overnight starts: −1.1/+2.1 points',
      'CCA rule-of-thumb constant 0.35-0.50: −11/+12 points',
      'temperature curve: ±1.5 points',
      'Starts within 8 h of a drive read high: −2.8/+0 points',
    ]);
    expect(healthTermLines(null, null)).toEqual([]);
  });

  it('temperature caption: the checked range (SOH_BOX 21-67 °C), and every start outside it said', () => {
    expect(healthTempCaption([21, 30, 67], D733)).toBe('Temperature correction checked against this battery\'s starts at 21-67 °C');
    expect(healthTempCaption([18, 30, 12], D733)).toBe('2 of these starts were colder than 21 °C, outside the range the correction has been checked in; the range shown is widened for that');
    expect(healthTempCaption([70, 30], D733)).toMatch(/^1 of these starts was hotter than 67 °C, .* capped at Rough$/);
    expect(healthTempCaption([30], 'deadbeef0000')).toMatch(/the one battery it has been tested on \(not this one\)/);
    expect(healthTempCaption([], D733)).toBeNull();
  });

  it('stale line: only past 14 days; the count refused and the top reason; a newer admitted start is not hidden', () => {
    const asOf = T0;
    const now = T0 + HEALTH_STALE_AFTER_S + 1;
    expect(staleHealthLine(asOf, [], T0 + HEALTH_STALE_AFTER_S)).toBeNull();
    const line = staleHealthLine(asOf, [
      { refusal: { reason: 'temp-frozen' } }, { refusal: { reason: 'temp-frozen' } }, { refusal: { reason: 'no-start' } },
    ], now);
    expect(line).toMatch(/^No measurement-grade start since .+: 3 refused, mostly temperature sensor stuck\.$/);
    expect(staleHealthLine(asOf, [], now)).toMatch(/^No measurement-grade start since .+\.$/);
    const mixed = staleHealthLine(asOf, [{ refusal: null }, { refusal: { reason: 'below-soc-gate', socPct: 61 } }], now);
    // B4.1 review: "known to follow" - an admitted start whose rest was not determined may have followed 8 h.
    expect(mixed).toMatch(/^No start known to follow 8 h of rest since .+: 1 newer measurement-grade start was not used \(not after 8 h of rest, rest not determined, or a different firmware capture\); 1 refused, mostly battery under 70 % charge\.$/);
    expect(staleHealthLine(null, [], now)).toBeNull();
    // Partial: the screen's newest 40 cranks do not reach back to the headline, so every count is a lower bound.
    expect(staleHealthLine(asOf, [{ refusal: { reason: 'temp-frozen' } }], now, { partial: true }))
      .toMatch(/^No measurement-grade start since .+ among the newest starts held here: at least 1 refused, mostly temperature sensor stuck\.$/);
    expect(staleHealthLine(asOf, [{ refusal: null }, { refusal: { reason: 'temp-frozen' } }], now, { partial: true }))
      .toMatch(/: at least 1 newer measurement-grade start was not used .*; at least 1 refused, mostly /);
  });

  it('headlineSubset: the rested set, the all-grade set for a C2 figure, none otherwise', () => {
    const subsets = { rested: { set: 'rested' }, all: { set: 'all' }, restarts: { set: 'restarts' } } as any;
    expect(headlineSubset({ headlineSet: 'rested', subsets } as any)?.set).toBe('rested');
    expect(headlineSubset({ headlineSet: 'all-grade', subsets } as any)?.set).toBe('all');
    expect(headlineSubset({ headlineSet: null, subsets } as any)).toBeNull();
  });
});

describe('projected life: a range of a measured trend, or why there is none (SOH-11)', () => {
  const base: WearTrend = {
    status: 'published', reason: 'published', slopePctPerYr: 20, sePctPerYr: 5, t: 4, nDays: 30, spanDays: 120,
    usedCovariate: false, monthsLo: 14.2, monthsMid: 22.6, monthsHi: 41.3, atThresholdNow: false, rNowOhm: 0.006, segment: 'B', fromS: T0,
  };
  it('accepted: "Between A and B months (central C)", a projection, not a failure date', () => {
    const c = wearCard(base, 'watch')!;
    expect(c.heading).toBe('Between 14 and 42 months (central 23)');
    expect(c.caption).toMatch(/^A projection of the measured trend, not a failure date/);
    expect(c.tier).not.toBe('withheld');
  });
  it('lo at or under 0: no date', () => {
    expect(wearCard({ ...base, monthsLo: -1 }, 'threshold')!.heading).toBe('May already be at the replacement threshold - no date can be given yet');
    expect(wearCard({ ...base, atThresholdNow: true }, 'replace')!.heading).toBe('May already be at the replacement threshold - no date can be given yet');
    // atThresholdNow is shown only on a threshold/replace band (B3.3).
    expect(wearCard({ ...base, atThresholdNow: true }, 'good')!.heading).toBe('Between 14 and 42 months (central 23)');
  });
  it('an open range is withheld by the eol qualifier, never printed', () => {
    const c = wearCard({ ...base, monthsHi: Infinity }, 'watch')!;
    expect(c.heading).toBe('No service-life projection yet');
    expect(c.tier).toBe('withheld');
  });
  it('refused: the reason and the days left to 90 days of data', () => {
    const c = wearCard({ ...base, status: 'span', reason: 'Only 16 days of overnight starts; a trend needs 90.', spanDays: 16.2, monthsLo: null, monthsMid: null, monthsHi: null }, 'threshold')!;
    expect(c.caption).toBe('Only 16 days of overnight starts; a trend needs 90. 74 more days before 90 days of data.');
    expect(wearCard(null, null)).toBeNull();
  });
});

describe('SOH-3 Phase A: "No sharp rise" only when the board\'s own gate ran', () => {
  const cranks = (n: number, lostFrom: number): Pick<CrankEvent, 'seq' | 'flags'>[] =>
    Array.from({ length: n }, (_, i) => ({ seq: n - i, flags: n - i >= lostFrom ? CFlag.SAMPLES_LOST : 0 }));
  it('the latched bit is a rise on any firmware', () => {
    expect(rinJumpCard({ firmware: '0.31.0', rawFlags: RawFlag.ESTIMATORS_RAN | RawFlag.RIN_JUMP, liveFlags: null, cranks: cranks(3, 99) })!.state).toBe('rise');
  });
  it('SOH_VALID on the live frame: "No sharp rise reported"', () => {
    const c = rinJumpCard({ firmware: '0.31.0', rawFlags: 0x03, liveFlags: TFlag.SOH_VALID, cranks: cranks(3, 99) })!;
    expect(c.state).toBe('none-reported');
    expect(c.text).toMatch(/^No sharp rise reported/);
  });
  it('live, SOH_VALID clear: not evaluated, naming the SAMPLES_LOST run (733a: since #14)', () => {
    const c = rinJumpCard({ firmware: '0.33.0', rawFlags: 0x03, liveFlags: 0, cranks: cranks(95, 14) })!;
    expect(c.text).toBe('Not evaluated: the board\'s own health gate has not admitted a start since it restarted (every start since #14 carries SAMPLES_LOST).');
    expect(rinJumpCard({ firmware: '0.33.0', rawFlags: 0x03, liveFlags: 0, cranks: cranks(5, 99) })!.text)
      .toBe('Not evaluated: the board\'s own health gate has not admitted a start since it restarted.');
  });
  it('B4.1 review round 4: a run reaching the end of a PARTIAL list never names the oldest crank held as its start', () => {
    // 95 cranks, lost from #14: the newest 40 (#95..#56) are all lost. Partial: say so, name no start.
    const newest40 = cranks(95, 14).slice(0, 40);
    const c = rinJumpCard({ firmware: '0.33.0', rawFlags: 0x03, liveFlags: 0, cranks: newest40, partial: true })!;
    expect(c.state).toBe('not-evaluated');
    expect(c.text).toBe('Not evaluated: the board\'s own health gate has not admitted a start since it restarted (every one of the newest 40 starts held here carries SAMPLES_LOST).');
    expect(c.text).not.toContain('#56');
    // A run that ends INSIDE a partial list is dated where it ended: the start is held.
    expect(rinJumpCard({ firmware: '0.33.0', rawFlags: 0x03, liveFlags: 0, cranks: cranks(95, 70).slice(0, 40), partial: true })!.text)
      .toBe('Not evaluated: the board\'s own health gate has not admitted a start since it restarted (every start since #70 carries SAMPLES_LOST).');
    // A single crank held, all lost.
    expect(rinJumpCard({ firmware: '0.33.0', rawFlags: 0x03, liveFlags: 0, cranks: cranks(1, 1), partial: true })!.text)
      .toContain('(every one of the newest 1 start held here carries SAMPLES_LOST)');
    // The full list (not partial) names the start: #14.
    expect(rinJumpCard({ firmware: '0.33.0', rawFlags: 0x03, liveFlags: 0, cranks: cranks(95, 14), partial: false })!.text)
      .toContain('(every start since #14 carries SAMPLES_LOST)');
  });
  it('from 0.44.0 the flag is not named: the board admits those starts, and the check has only not run yet', () => {
    const c = rinJumpCard({ firmware: '0.44.0', rawFlags: 0x03, liveFlags: 0, cranks: cranks(95, 14), partial: false })!;
    expect(c.state).toBe('not-evaluated');
    expect(c.text).toBe('Not evaluated yet: the board checks at its next start.');
    expect(c.text).not.toContain('SAMPLES_LOST');
    // 0.43 still refuses them, so there the run is still the reason.
    expect(rinJumpCard({ firmware: '0.43.0', rawFlags: 0x03, liveFlags: 0, cranks: cranks(95, 14), partial: false })!.text)
      .toContain('(every start since #14 carries SAMPLES_LOST)');
  });
  it('not connected: not evaluated here; older firmware or no crank: no card', () => {
    // RE-PINNED by E58 (Chris, 2026-12-09: "remove that text jargon"): the sentence that said what the board's health
    // gate is and when it is read became one plain line. Same state ('not-evaluated'), same condition (not connected).
    const nc = rinJumpCard({ firmware: '0.31.0', rawFlags: 0x03, liveFlags: null, cranks: cranks(3, 99) })!;
    expect(nc).toEqual({ state: 'not-evaluated', text: 'A clear result is read only while the monitor is connected.' });
    expect(rinJumpCard({ firmware: '0.30.0', rawFlags: 0x03, liveFlags: 0, cranks: cranks(3, 99) })).toBeNull();
    expect(rinJumpCard({ firmware: '0.31.0', rawFlags: 0x03, liveFlags: 0, cranks: [] })).toBeNull();
  });
});

describe('re-anchor marks (OCV-6 / SOC-6): only re-anchors that happened', () => {
  const readings = [{ epoch_s: T0 }, { epoch_s: T0 + 50_000 }];
  it('before 0.34.0 every published reading counts (today\'s rule), unless a read carried OCV_UNANCHORED', () => {
    const reads = [{ read_at: T0 + 100, last_ocv_epoch: T0, firmware: '0.33.0', flags: 0x03, anchor_byte: 1 },
      { read_at: T0 + 50_100, last_ocv_epoch: T0 + 50_000, firmware: null, flags: null, anchor_byte: null }];
    expect(reanchorEpochs(readings, reads)).toEqual([T0, T0 + 50_000]);
    expect(reanchorEpochs(readings, [{ ...reads[0], flags: 0x03 | RawFlag.OCV_UNANCHORED }, reads[1]])).toEqual([T0 + 50_000]);
  });
  it('0.34.0: the decoded anchor byte decides', () => {
    const byte = encodeAnchorByte(true, 'rested12h', 3600);
    const ok = { read_at: T0 + 600, last_ocv_epoch: T0, firmware: '0.34.0', flags: 0x01, anchor_byte: byte };
    expect(reanchorEpochs([{ epoch_s: T0 }], [ok])).toEqual([T0]);
    // OCV_UNANCHORED set: a 65-minute result while anchored did not re-anchor.
    expect(reanchorEpochs([{ epoch_s: T0 }], [{ ...ok, flags: 0x01 | RawFlag.OCV_UNANCHORED }])).toEqual([]);
    // Unanchored byte: none.
    expect(reanchorEpochs([{ epoch_s: T0 }], [{ ...ok, anchor_byte: 0 }])).toEqual([]);
    // Status bits unknown and the age not reported: cannot be placed, left out (the wider band).
    expect(reanchorEpochs([{ epoch_s: T0 }], [{ ...ok, flags: null, anchor_byte: encodeAnchorByte(true, 'rested12h', null) }])).toEqual([]);
    // Status bits unknown, the age bound reaches back only to this reading: it is the anchor.
    expect(reanchorEpochs([{ epoch_s: T0 }], [{ ...ok, flags: null }])).toEqual([T0]);
    // ... but not when another published reading also lies inside the window: T0 is not confirmed. (Re-pinned
    // in B4.1 review round 2: T0 - 1800 itself, read by nothing, may be the 0.34 board's own reading from
    // before the phone's first 0.34 read, so it no longer counts by the pre-0.34 rule either - the wider band.)
    const wide = { ...ok, flags: null, anchor_byte: encodeAnchorByte(true, 'rested12h', 2 * 3600) };
    expect(reanchorEpochs([{ epoch_s: T0 - 1800 }, { epoch_s: T0 }], [wide])).toEqual([]);
    // With a read showing older firmware held T0 - 1800, it counts by today's rule; T0 is still not confirmed.
    const old = { read_at: T0 - 1700, last_ocv_epoch: T0 - 1800, firmware: '0.33.0', flags: 0x01, anchor_byte: null };
    expect(reanchorEpochs([{ epoch_s: T0 - 1800 }, { epoch_s: T0 }], [old, wide])).toEqual([T0 - 1800]);
  });
  it('B4.1 review: a reading published after the board first reported 0.34.0+, never read with the byte, is left out (the wider band)', () => {
    const byte = encodeAnchorByte(true, 'rested12h', 3600);
    const first034 = { read_at: T0 + 600, last_ocv_epoch: T0, firmware: '0.34.0', flags: 0x01, anchor_byte: byte };
    // T0 - 86400: before the 0.34 era, read only by older firmware -> today's rule, a re-anchor.
    // T0 + 86400: after the era began, read by no anchor-byte read -> not confirmed, left out.
    const older = { read_at: T0 - 86000, last_ocv_epoch: T0 - 86400, firmware: '0.33.0', flags: 0x01, anchor_byte: null };
    const unread = { read_at: T0 + 90000, last_ocv_epoch: T0 + 86400, firmware: null, flags: null, anchor_byte: null };
    expect(reanchorEpochs([{ epoch_s: T0 - 86400 }, { epoch_s: T0 }, { epoch_s: T0 + 86400 }], [older, first034, unread]))
      .toEqual([T0 - 86400, T0]);
    // Control: with no 0.34 read at all, every unconfirmed reading counts, as before.
    expect(reanchorEpochs([{ epoch_s: T0 - 86400 }, { epoch_s: T0 + 86400 }], [older, unread])).toEqual([T0 - 86400, T0 + 86400]);
  });
});

describe('B4.1 x B4.2 integration: historyCountAnchors holds socAnchorsFrom to the re-anchor rules, as breaks', () => {
  // SYNTHETIC. socHistory bands each hour from the count's last re-anchor; an anchor kept with its reading starts
  // a band from that reading, a break (no reading) carries none until the next re-anchor.
  const H = 3600;
  const anc = (epochS: number, extra: Partial<SocAnchor> = {}): SocAnchor => ({
    epochS, kind: 'rested12h', volts: 12.62, tempC: 20, tempValid: true, parkedS: 13 * H, voltsCalibrated: false, source: 'reading', ...extra,
  });
  const ann = (kind: string, from_s: number, to_s: number | null, extra: Record<string, unknown> = {}) => ({
    id: `d:${kind}:${from_s}`, device_id: 'd', kind, from_s, to_s, source: 'owner', detector: null, detector_version: null,
    params: null, note: null, retracted_at: null, created_at: 0, updated_at: 0, ...extra,
  }) as any;
  it('both agree: the anchor is kept as it is', () => {
    const a = [anc(T0), anc(T0 + 86400)];
    expect(historyCountAnchors(a, [T0, T0 + 86400])).toEqual(a);
  });
  it('a reading reanchorEpochs does not count is kept as a break (no reading), never dropped', () => {
    const out = historyCountAnchors([anc(T0), anc(T0 + 86400)], [T0]);
    expect(out.map((x) => x.epochS)).toEqual([T0, T0 + 86400]);
    expect(out[0]).toEqual(anc(T0));
    expect(out[1]).toMatchObject({ epochS: T0 + 86400, volts: null, tempC: null, tempValid: null, source: 'byte' });
  });
  it('an ocv-excluding window over the rest behind the anchor breaks it; retracted, another device or another purpose does not', () => {
    const a = [anc(T0 + 86400)];
    const ok = [T0 + 86400];
    // Over the rest (13 h behind the reading), not over the reading's instant.
    expect(historyCountAnchors(a, ok, { annotations: [ann('MULTISTREAM_WINDOW', T0 + 80000, T0 + 81000)], deviceId: 'd' })[0].volts).toBeNull();
    expect(historyCountAnchors(a, ok, { annotations: [ann('CLOCK_UNRELIABLE', T0 + 86000, null)], deviceId: 'd' })[0].volts).toBeNull();
    // Controls.
    expect(historyCountAnchors(a, ok, { annotations: [ann('MULTISTREAM_WINDOW', T0 + 80000, T0 + 81000, { retracted_at: 1 })], deviceId: 'd' })[0].volts).toBe(12.62);
    expect(historyCountAnchors(a, ok, { annotations: [{ ...ann('MULTISTREAM_WINDOW', T0 + 80000, T0 + 81000), device_id: 'e' }], deviceId: 'd' })[0].volts).toBe(12.62);
    expect(historyCountAnchors(a, ok, { annotations: [ann('GROUND_TEST', T0 + 80000, T0 + 81000)], deviceId: 'd' })[0].volts).toBe(12.62);
    // Before the rest began: not over it.
    expect(historyCountAnchors(a, ok, { annotations: [ann('MULTISTREAM_WINDOW', T0, T0 + 1000)], deviceId: 'd' })[0].volts).toBe(12.62);
    // No device id: nothing can be matched, nothing is broken by a window (the era rule still applies).
    expect(historyCountAnchors(a, ok, { annotations: [ann('MULTISTREAM_WINDOW', T0 + 80000, T0 + 81000)] })[0].volts).toBe(12.62);
  });
  it('an anchor that already has no reading passes through untouched', () => {
    const p = anc(T0, { volts: null, tempC: null, tempValid: null, source: 'byte' });
    expect(historyCountAnchors([p], [])).toEqual([p]);
  });
  it('through socHistory a break only ever removes a band: the hours after it carry none, under "anchor-no-reading"', () => {
    const base = T0 - (T0 % H);
    const rows = [];
    for (let t = base; t <= base + 6 * H; t += 60) rows.push({ epoch_s: t, volts: 12.6, amps: -0.05, temp_c: 20, tempValid: true });
    const hours = socHistoryHours(rows);
    const raw = [1, 2, 3, 4, 5].map((k) => ({ hour_s: base + k * H, soc: 0.9 }));
    const run = (countAnchors: SocAnchor[]) => socHistory({
      raw, rollups: [], anchors: [], chemistry: Chemistry.Flooded, sinceS: 0, hours, countAnchors, ratedAh: 60, zeroed: 0, deviceId: 'd',
    });
    const kept = run(historyCountAnchors([anc(base + 60)], [base + 60]));
    const broken = run(historyCountAnchors([anc(base + 60)], []));
    expect(kept.counted.filter((p) => p.lo != null).length).toBeGreaterThan(0);
    expect(broken.counted.filter((p) => p.lo != null).length).toBe(0);
    expect(broken.anchorNoReading).toBe(raw.length);
    // Never narrower anywhere: every hour broken has no band where kept had one or none.
    for (const [i, p] of broken.counted.entries()) expect(p.lo == null || (kept.counted[i].lo != null && p.lo <= kept.counted[i].lo!)).toBe(true);
    // And the break does not count as a re-anchor this phone knows of: the caption's longest stretch is not shortened.
    expect(run(historyCountAnchors([anc(base + 60), anc(base + 3 * H)], [base + 60])).longestUnanchoredH)
      .toBe(run([anc(base + 60)]).longestUnanchoredH);
  });
});

describe('B4.1 review: a shown figure says why it has its tier (plan B4.1: TIER_TEXT and q.reason)', () => {
  const g = (tier: 'rough' | 'estimated' | 'withheld', reason: string) => ({ tier, tierWord: tier[0].toUpperCase() + tier.slice(1), reason });
  it('the reason, once', () => {
    expect(tierReasonLine(g('rough', 'single observation'))).toBe('Rough: single observation.');
    // Already in the detail beside it (the board and phone counts say "Capped: <reason>"): not repeated.
    expect(tierReasonLine(g('rough', 'single observation'), ['Capped: single observation.'])).toBeNull();
    expect(tierReasonLine(g('estimated', 'outside the range this method was checked on'), [null, undefined, 'other']))
      .toBe('Estimated: outside the range this method was checked on.');
  });
  it('none for a withheld figure (its reason is the tier sentence) or with nothing capping it', () => {
    expect(tierReasonLine(g('withheld', 'no battery rating'))).toBeNull();
    expect(tierReasonLine(g('estimated', ''))).toBeNull();
    expect(tierReasonLine(g('estimated', '   '))).toBeNull();
  });
});

describe('B4.5 hand-off: the resting card withholds under an ocv-excluding window over the rest', () => {
  const ann = (kind: string, from_s: number, to_s: number | null, extra: Record<string, unknown> = {}) => ({
    id: `d:${kind}:${from_s}`, device_id: 'd', kind, from_s, to_s, source: 'owner', detector: null, detector_version: null,
    params: null, note: null, retracted_at: null, created_at: 0, updated_at: 0, ...extra,
  }) as any;
  const at = 100_000;
  it('a window over the rest but not the instant withholds (the longer of rested_s and the clock)', () => {
    const a = [ann('MULTISTREAM_WINDOW', at - 5 * 3600, at - 4 * 3600)];
    // RE-PINNED (B5.4, Simulator check): the kind in plain words, never the raw name a user saw on the card.
    expect(restOcvExclusion(a, 'd', at, 6 * 3600, null)).toBe('inside a data-quality window that excludes resting voltage (two log streams from one board)');
    expect(restOcvExclusion(a, 'd', at, 3600, 6 * 3600)).not.toBeNull();
    // The rest behind the reading does not reach the window: nothing withheld.
    expect(restOcvExclusion(a, 'd', at, 3600, 2 * 3600)).toBeNull();
  });
  it('only kinds excluding ocv, only live, only this device', () => {
    expect(restOcvExclusion([ann('RAIL', at - 3600, null)], 'd', at, 7200, null)).toBeNull();
    expect(restOcvExclusion([ann('CLOCK_UNRELIABLE', at - 3600, null, { retracted_at: 5 })], 'd', at, 7200, null)).toBeNull();
    expect(restOcvExclusion([ann('CLOCK_UNRELIABLE', at - 3600, null, { device_id: 'other' })], 'd', at, 7200, null)).toBeNull();
    // RE-PINNED (B5.4): plain words (history.dqWindowWords), not the raw kind name.
    expect(restOcvExclusion([ann('CLOCK_UNRELIABLE', at - 3600, null)], 'd', at, 7200, null)).toContain('(clock unreliable)');
    expect(restOcvExclusion([ann('CLOCK_UNRELIABLE', at - 3600, null)], 'd', at, 7200, null)).not.toContain('CLOCK_UNRELIABLE');
    expect(restOcvExclusion([ann('CLOCK_UNRELIABLE', at - 3600, null)], null, at, 7200, null)).toBeNull();
  });
});

describe('OCV-1: the resting-voltage card by the time since the engine stopped', () => {
  const socQ = (tier: 'rough' | 'estimated' | 'withheld'): Qualified => tier === 'withheld'
    ? { quantity: 'charge_pct', value: null, lo: null, hi: null, tier, caps: [], terms: [], reason: 'the range is wider than the Rough bar', unlocks: [] }
    : { quantity: 'charge_pct', value: 85, lo: 63, hi: 93, tier, caps: [], terms: [], reason: tier === 'rough' ? 'single observation' : '', unlocks: [] };
  const voltsQ: Qualified = { quantity: 'rest_volts', value: 12.7, lo: 12.6, hi: 12.76, tier: 'estimated', caps: [], terms: [], reason: '', unlocks: [] };
  it('0-65 min: "Terminal now (10-min average) - settling", no percentage', () => {
    const c = restCard({ kind: 'settling', volts: 12.81, clockS: 1800, ongoing: true, stopObserved: true, voltsQ, socQ: socQ('rough') });
    expect(c.phase).toBe('settling');
    expect(c.headline).toBe('Terminal now (10-min average) - settling');
    expect(c.pct.text).toBe('—');
  });
  it('B4.1 review round 4: a board reading whose clock here is under 65 min is named as what it is, never "Terminal (10-min average)"', () => {
    // 7402: board 65-minute readings 1.4 and 19 min after the logged rest start (the board clock behind the log).
    const p = restCard({ kind: 'prediction', volts: 12.70, clockS: 19 * 60, ongoing: false, stopObserved: true, voltsQ, socQ: socQ('estimated') });
    expect(p.phase).toBe('settling');
    expect(p.headline).toBe('The board\'s 65-minute reading - the clock here shows under 65 min of rest');
    expect(p.headline).not.toContain('Terminal');
    expect(p.pct.text).toBe('—');
    expect(p.pct.tier).toBe('withheld');
    expect(p.pct.reason).toMatch(/cannot be placed/);
    // The volts suffix is Rough at best there (only ever lowered).
    expect(p.voltsLine).toBe('12.70 V, 0.3 h after engine stop (Rough)');
    const d = restCard({ kind: 'direct', volts: 12.66, clockS: 84, ongoing: false, stopObserved: true, voltsQ, socQ: socQ('estimated') });
    expect(d.headline).toBe('The board\'s resting reading - the clock here shows under 65 min of rest');
    expect(d.pct.text).toBe('—');
    // Control: a terminal 10-minute average in the same window keeps its headline and its own volts tier.
    const t = restCard({ kind: 'settling', volts: 12.81, clockS: 19 * 60, ongoing: false, stopObserved: true, voltsQ, socQ: socQ('rough') });
    expect(t.headline).toBe('Terminal (10-min average) - settling');
    expect(t.voltsLine).toBe('12.81 V, 0.3 h after engine stop (Estimated)');
  });
  it('65 min-4 h: Rough at best (an Estimated band is lowered, never raised)', () => {
    const c = restCard({ kind: 'prediction', volts: 12.74, clockS: 2 * 3600, ongoing: true, stopObserved: true, voltsQ, socQ: socQ('estimated') });
    expect(c.phase).toBe('early');
    expect(c.pct.tier).toBe('rough');
    expect(c.pct.text).toBe('≈85%');
    expect(c.headline).toMatch(/65-minute reading \(Rough at best\)/);
    // B4.1 review round 3: the volts suffix is capped too. voltsQ here is Estimated (terminal volts as read,
    // no settling term); the row is Rough at best, so the line must not print a better tier than the row.
    expect(c.voltsLine).toBe('12.74 V, 2.0 h after engine stop (Rough)');
    const d = restCard({ kind: 'settling', volts: 12.74, clockS: 2 * 3600, ongoing: true, stopObserved: true, voltsQ, socQ: socQ('estimated') });
    expect(d.headline).toBe('The 10-minute average (Rough at best)');
    expect(d.voltsLine).toBe('12.74 V, 2.0 h after engine stop (Rough)');
    // Never raised: a Rough voltsQ stays Rough, and a withheld voltsQ prints no tier.
    expect(restCard({ kind: 'prediction', volts: 12.74, clockS: 2 * 3600, ongoing: true, stopObserved: true,
      voltsQ: { ...voltsQ, tier: 'rough' }, socQ: socQ('estimated') }).voltsLine).toBe('12.74 V, 2.0 h after engine stop (Rough)');
    expect(restCard({ kind: 'prediction', volts: 12.74, clockS: 2 * 3600, ongoing: true, stopObserved: true,
      voltsQ: { ...voltsQ, tier: 'withheld', value: null }, socQ: socQ('estimated') }).voltsLine).toBe('12.74 V, 2.0 h after engine stop');
    // The mid and settled phases keep voltsQ's own tier (the cap is the 65 min-4 h row's only).
    expect(restCard({ kind: 'direct', volts: 12.62, clockS: 13 * 3600, ongoing: false, stopObserved: true, voltsQ, socQ: socQ('rough') }).voltsLine)
      .toBe('12.62 V, 13.0 h after engine stop (Estimated)');
  });
  it('4-12 h: volts with their tier and "N h after engine stop"; the percentage withheld while over the Rough bar', () => {
    const c = restCard({ kind: 'direct', volts: 12.7, clockS: 4.2 * 3600, ongoing: true, stopObserved: true, voltsQ, socQ: socQ('withheld') });
    expect(c.voltsLine).toBe('12.70 V, 4.2 h after engine stop (Estimated)');
    expect(c.pct.text).toBe('—');
    expect(c.pct.reason).toBe('the range is wider than the Rough bar');
    expect(restCard({ kind: 'direct', volts: 12.7, clockS: 4.2 * 3600, ongoing: true, stopObserved: false, voltsQ, socQ: socQ('withheld') }).voltsLine)
      .toBe('12.70 V, 4.2 h after the log on this phone began (Estimated)');
  });
  it('12 h or more: the percentage through socFromVoltsBand (socQ), with its range', () => {
    const c = restCard({ kind: 'direct', volts: 12.62, clockS: 13 * 3600, ongoing: false, stopObserved: true, voltsQ, socQ: socQ('rough') });
    expect(c.phase).toBe('settled');
    expect(c.pct).toEqual({ text: '≈85%', range: '60–95%', tier: 'rough', reason: 'single observation' });
  });
});

describe('TEM-5: the live card never accuses; E52: no parked-draw card at all', () => {
  it('E52: the view model exports no parked-draw card (parkedCard, parkedAhNote)', () => {
    const vv = require('../src/domain/vehicleView') as Record<string, unknown>;
    expect(vv.parkedCard).toBeUndefined();
    expect(vv.parkedAhNote).toBeUndefined();
  });
  it('the live line: an instant reading with its band, signed in words, never a verdict', () => {
    expect(liveCurrentText(-0.097, 0.375)).toBe('instant reading, 97 mA ± 375 mA out of the battery (not a verdict)');
    expect(liveCurrentText(0.2, 0.05)).toBe('instant reading, 200 mA ± 50 mA into the battery (not a verdict)');
    expect(liveCurrentText(null, 0.1)).toBeNull();
  });
  it('E52: the parked (idle) draw is the board\'s engine-off flag AND a reading under REST.currentThresholdA, either sign', () => {
    expect(REST.currentThresholdA).toBe(0.5);
    for (const a of [0, -0.031, -0.097, 0.2, -0.499, 0.499]) expect([a, isParkedQuietCurrent(TFlag.AT_REST, a)]).toEqual([a, true]);
    // The threshold is strict, as everywhere REST.currentThresholdA is used; a load at or over it is shown.
    for (const a of [-0.5, 0.5, -0.8, 2.1, -35]) expect([a, isParkedQuietCurrent(TFlag.AT_REST, a)]).toEqual([a, false]);
    // AT_REST is "engine off" (firmware W2-080), and the other bits do not change it.
    expect(isParkedQuietCurrent(TFlag.AT_REST | TFlag.SOH_VALID | TFlag.TIME_SYNCED, -0.097)).toBe(true);
    // Not parked: running, charging, starting, or the key on with the engine off (no AT_REST): shown whatever its size.
    for (const f of [TFlag.ENGINE_RUNNING | TFlag.CHARGING, TFlag.ENGINE_RUNNING, TFlag.ENGINE_RUNNING | TFlag.CRANK_IN_PROGRESS, 0]) {
      expect([f, isParkedQuietCurrent(f, -0.097)]).toEqual([f, false]);
    }
    // No reading is not a parked draw: the card says "no reading".
    expect(isParkedQuietCurrent(TFlag.AT_REST, null)).toBe(false);
    expect(isParkedQuietCurrent(TFlag.AT_REST, NaN)).toBe(false);
  });
  it('E52: the words in place of a parked draw name the threshold from REST, and no figure', () => {
    expect(parkedCurrentText()).toBe(
      'Not shown while parked: the current sensor\'s zero offset is as large as a parked car\'s draw, so that draw cannot be '
      + 'measured. A load of 0.5 A or more, such as a light left on, is shown with its ±.');
    expect(parkedCurrentText()).not.toMatch(/\bmA\b/);
  });
  it('the OCV hint counts from the log\'s first row when the stop was not seen (B3.1 hand-off)', () => {
    expect(ocvHorizonText(true)).toBe('the engine stopped');
    expect(ocvHorizonText(false)).toMatch(/^the log on this phone began \(the engine stop was not seen/);
  });
});

/*
 * Universality (SYNTHETIC, MODEL-CONDITIONAL): B2.3's batteries over CCA 300-1000, Ah 35-100 and three
 * chemistries, through computeSoh with ten rested cranks at 21-60 °C. What is checked: the label never
 * contradicts the interval (exact, all strata); in-box, the interval holds the true health (construction:
 * the derate term is the box the truth is drawn from, so this is NOT evidence, C13) and so the label never
 * contradicts the truth; the CCA range holds the battery's true "cranks like" figure in-box and the
 * out-of-box batteries (derate 0.30 / 0.55) are reported, with every figure capped (a non-733a battery is
 * outside the validated box: Rough at best).
 */
describe('universality over B2.3 batteries (SYNTHETIC, model-conditional, not evidence)', () => {
  const specs: { cca: number; ah: number; chem: Chemistry }[] = [];
  for (const cca of [300, 450, 640, 750, 900, 1000]) {
    for (const ah of [35, 50, 75, 100]) {
      const r = cca / ah;
      if (r < 3 || r > 28) continue;
      for (const chem of [Chemistry.Flooded, Chemistry.AGM, Chemistry.EFB]) specs.push({ cca, ah, chem });
    }
  }
  function sohInput(b: ReturnType<typeof makeBattery>, deviceId: string) {
    const temps = [21, 30, 45, 60, 25];
    const vRest = ocvFromSoc(0.95, b.ratings.chem, 25);
    const cs: GradedCrank[] = Array.from({ length: 10 }, (_, i) => {
      const T = temps[i % temps.length];
      const r = b.truth.r25TrueOhm * cdrTempFactor(T);
      return {
        seq: 10 - i, uptimeMs: 0, epochS: T0 - i * 86400, vRest, vMin: vRest - 600 * r, iPeak: -600, iAtVmin: -600,
        durationMs: 900, rInt: r, ccaEst: 0, tempC: T, sampleCount: 4000, flags: CFlag.TEMP_VALID, bucketMs: 0.256,
        prePoints: 250, vMax: null, iMax: null, tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null,
        restClass: 'rested', captureRev: 3,
      } as GradedCrank;
    });
    return { cranks: cs, ratedCca: b.ratings.cca, chemistry: b.ratings.chem, ratedAh: b.ratings.ah, deviceId, now: T0 + 60 };
  }
  function sohOf(b: ReturnType<typeof makeBattery>, deviceId: string): SohResult {
    return computeSoh(sohInput(b, deviceId));
  }

  // ⚠️ E8 (firmware 0.40.0): the generator's sohTrue is still the RATIO R_new_true / R25 (the same physical
  // batteries as before); the truth on the published scale is its linear image, 2 - 1/sohTrue, clamped. On
  // the rated basis every battery under about 65 % linear (ratio 0.74) is now WITHHELD - the derate alone
  // spans ~25 points - so coverage and the label rule are judged on the figures that are published, and the
  // withheld count is pinned (Chris's decision, OPEN_WORK.md E8).
  const lin = (ratio: number) => Math.max(0, Math.min(1, 2 - 1 / ratio));
  it('in-box: the label never claims a side its interval spans, nor one the true health is not on', () => {
    let n = 0, answered = 0, covered = 0, contradicted = 0;
    specs.forEach((sp, i) => {
      for (const sohTrue of [0.5, 0.62, 0.66, 0.75, 0.82, 0.95]) {
        const b = makeBattery({ ...sp, seed: 4100 + i, sohTrue, curveVariant: 'cdr' });
        const s = sohOf(b, `synth${i}`);
        const q = s.q!;
        expect(q).not.toBeNull();
        n++;
        if (q.tier === 'withheld') { expect(healthLabel(q)).toBe('Unknown'); continue; }
        answered++;
        const lo = q.lo! / 100, hi = q.hi! / 100;
        // The true health is 2 - R25 / R_new_true (R_new under the battery's TRUE derate).
        const truth = lin(b.truth.sohTrue);
        if (truth >= lo - 1e-9 && truth <= hi + 1e-9) covered++;
        const label = healthLabel(q);
        if ((label === 'Good' && truth < SOH_WATCH_BELOW) || (label === 'Replace' && truth >= SOH_REPLACE_BELOW)
          || (label === 'Watch' && (truth < SOH_REPLACE_BELOW || truth >= SOH_WATCH_BELOW))) contradicted++;
        // A battery outside the validated box (any non-733a device) is never better than Rough.
        expect(['rough', 'withheld']).toContain(q.tier);
        // The CCA range holds the true "cranks like" figure (5.4 x d_true / R25) in-box.
        const r = ccaRangeText(s.resistance)!.match(/(\d+)–(\d+)/)!;
        const trueLike = (5.4 * b.truth.derateTrue) / s.resistance!;
        expect(trueLike).toBeGreaterThanOrEqual(+r[1] - 1e-9);
        expect(trueLike).toBeLessThanOrEqual(+r[2] + 1e-9);
      }
    });
    // Construction, not evidence: the derate term spans the box the truth is drawn from.
    expect(covered).toBe(answered);
    expect(contradicted).toBe(0);
    expect(n).toBeGreaterThan(100);
    expect([n, answered]).toEqual([414, 169]);   // E8: 245 of 414 rated-basis figures withheld (edge-width terms, termRho)
    if (process.env.B41_REPORT) console.log(`B41 in-box: ${covered}/${answered} answered covered (${n} figures), ${contradicted} contradicted`);
  });

  it('out-of-box (derate 0.30 / 0.55): coverage is reported, not assumed; every figure stays Rough or withheld', () => {
    let n = 0, covered = 0;
    specs.forEach((sp, i) => {
      for (const derateTrue of [0.30, 0.55]) {
        const b = makeBattery({ ...sp, seed: 5100 + i, stratum: 'out-of-box', derateTrue, sohTrue: 0.7, curveVariant: 'cdr' });
        const s = sohOf(b, `synth${i}`);
        const q = s.q!;
        n++;
        if (lin(b.truth.sohTrue) >= q.lo! / 100 - 1e-9 && lin(b.truth.sohTrue) <= q.hi! / 100 + 1e-9) covered++;   // E8
        expect(['rough', 'withheld']).toContain(q.tier);
      }
    });
    // Recorded, not a bar: outside the box the interval cannot be expected to hold the truth.
    expect(covered).toBeLessThan(n);
    if (process.env.B41_REPORT) console.log(`B41 out-of-box: ${covered}/${n} covered`);
  });

  // ⚠️ RE-PINNED (OPEN_WORK.md E8, firmware 0.40.0). On the rated basis no battery reaches Estimated any more,
  // on 733a or off it: the derate (0.35-0.50) alone spans more than the 15-point Estimated bar of linear
  // health, so 733a's own battery at ratio 0.64 (linear 44 %) is withheld and at ratio 0.80 is Rough. The box
  // still decides the tier on a commissioning baseline (no derate term), which is where this is now shown.
  it('the same battery on the validated device (733a) reaches a better tier with the same label: the box decides the tier, not the label', () => {
    const rated = makeBattery({ cca: 640, ah: 50, chem: Chemistry.Flooded, seed: 1, derateTrue: 0.42, sohTrue: 0.64, curveVariant: 'cdr' });
    expect(sohOf(rated, D733).q!.tier).toBe('withheld');
    expect(sohOf(makeBattery({ cca: 640, ah: 50, chem: Chemistry.Flooded, seed: 1, derateTrue: 0.42, sohTrue: 0.80, curveVariant: 'cdr' }), D733).q!.tier).toBe('rough');
    const b = makeBattery({ cca: 640, ah: 50, chem: Chemistry.Flooded, seed: 1, derateTrue: 0.42, sohTrue: 0.74, curveVariant: 'cdr' });
    const own = (deviceId: string) => computeSoh({ ...sohInput(b, deviceId), baselineResistance: b.truth.rNewTrueOhm }).q!;
    const a = own(D733);
    expect(a.tier).toBe('good');
    expect(healthLabel(a)).toBe('Watch');
    // Off the validated box the same battery is Rough, shown on the 5-point grid ("60–70%"), with the same label.
    const x = own('synthX');
    expect(x.tier).toBe('rough');
    expect(displayRange(x)).toBe('60–70%');
    expect(healthLabel(x)).toBe('Watch');
  });
});

describe('B4.1 review: the temperature panel voids an annotated temperature, as sohMethods does', () => {
  it('stuck or under a temperature-purpose annotation: no temperature; a current-only annotation does not void it', () => {
    expect(crankTempVoid({ tempFrozen: true })).toBe(true);
    expect(crankTempVoid({ dqKinds: ['TEMP_FROZEN'] })).toBe(true);
    expect(crankTempVoid({ dqKinds: ['BOOT_BURST'] })).toBe(true);
    expect(crankTempVoid({ dqKinds: ['RAIL'] })).toBe(false);        // current, charge, crank_r only
    expect(crankTempVoid({ dqKinds: ['NOT_A_KIND'] })).toBe(false);
    expect(crankTempVoid({})).toBe(false);
    expect(crankTempVoid(null)).toBe(false);
  });
});

describe('B4.1 review round 2: a voltage calibration is judged at each rest\'s own time (SYNTHETIC)', () => {
  const DAY = 86400;
  const NOW = T0 + 30 * DAY;
  // A settled board 65-minute reading (method 3) that began `ageDays` ago, with no log behind it.
  const board = (ageDays: number, volts: number) => ({
    epoch_s: NOW - ageDays * DAY + 65 * 60, method: 3, volts, temp_c: 25, rested_s: 65 * 60,
    v0: volts + 0.02, v1: volts + 0.01, v2: volts, extrapolated: null,
  });
  const cal = (agoDays: number) => ({ voltsCalibrated: true, voltsCalibratedAtS: NOW - agoDays * DAY });
  const build = (b: ReturnType<typeof board>[], on: boolean) => buildRests({
    log: [], board: b as any, stored: [], tempInvalidAt: () => false,
    quality: { chemistry: Chemistry.Flooded, voltsCalibrated: on },
  });

  it('a rest\'s inputs begin at its earliest time: the 65-minute reading\'s start, not the time it was taken', () => {
    const [r] = build([board(10, 12.58)], false);
    expect(r.best!.atS).toBe(NOW - 10 * DAY + 65 * 60);
    expect(restInputsFromS(r)).toBe(NOW - 10 * DAY);
    // A calibration between the rest's start and the reading (the OCV-1 card used to judge by best.atS).
    expect(restVoltsCalibrated({ voltsCalibrated: true, voltsCalibratedAtS: NOW - 10 * DAY + 60 }, r)).toBe(false);
    expect(restVoltsCalibrated({ voltsCalibrated: true, voltsCalibratedAtS: NOW - 10 * DAY }, r)).toBe(true);
    // Unknown time, no calibration, or no rest: never credited.
    expect(restVoltsCalibrated({ voltsCalibrated: true, voltsCalibratedAtS: null }, r)).toBe(false);
    expect(restVoltsCalibrated({ voltsCalibrated: false, voltsCalibratedAtS: NOW - 20 * DAY }, r)).toBe(false);
    expect(restVoltsCalibrated(cal(20), null)).toBe(false);
    expect(restInputsFromS({ ...r, startS: Number.NaN })).toBeNull();
  });

  it('the reviewer\'s case: calibrated 5 days ago, a settled board reading 10 days ago keeps uncalibrated-volts and the wider range', () => {
    const bs = [board(10, 12.58)];
    const rests = restsCalibratedPerRest(build(bs, false), build(bs, true), cal(5));
    const r = latestBest(rests)!.rest;
    expect(r.best!.quality!.voltsQ.caps).toContain('uncalibrated-volts');
    const credited = restVoltsCalibrated(cal(5), r);
    expect(credited).toBe(false);
    const row = (on: boolean) => restVoltageMethods(mainReading65(r), null, undefined, { voltsCalibrated: on, chem: Chemistry.Flooded })
      .find((m) => m.id === 'rest-65min')!.qualified!;
    const shown = row(credited);
    expect(shown.caps).toContain('uncalibrated-volts');
    // The wider range is the one shown: never narrower than the calibrated one.
    const narrow = row(true);
    expect(shown.lo!).toBeLessThanOrEqual(narrow.lo!);
    expect(shown.hi!).toBeGreaterThanOrEqual(narrow.hi!);
    expect(shown.hi! - shown.lo!).toBeGreaterThan(narrow.hi! - narrow.lo!);
  });

  it('per rest: a reading after the calibration is credited, one before it is not', () => {
    const bs = [board(10, 12.58), board(2, 12.62)];
    const rests = restsCalibratedPerRest(build(bs, false), build(bs, true), cal(5));
    const byAge = [...rests].sort((a, b) => a.startS - b.startS);
    expect(byAge.map((r) => r.best!.quality!.voltsQ.caps.includes('uncalibrated-volts'))).toEqual([true, false]);
    // No calibrated build (no calibration reported) or a pair that does not line up: the uncalibrated build.
    const un = build(bs, false);
    expect(restsCalibratedPerRest(un, null, cal(20))).toBe(un);
    expect(restsCalibratedPerRest(un, build([board(2, 12.62)], true), cal(20))).toBe(un);
  });
});

describe('B4.1 review round 2: captions that restate constants read them', () => {
  it('the rated-basis caption names CCA_DERATE and CCA_DERATE_PLAUSIBLE, and "the range above" only when one is shown', () => {
    const spread = `${CCA_DERATE_PLAUSIBLE.lo.toFixed(2)}-${CCA_DERATE_PLAUSIBLE.hi.toFixed(2)}`;
    const shown = ratedBasisCaption(640, true);
    expect(shown).toContain(`rated 640 CCA`);
    expect(shown).toContain(`(${CCA_DERATE.toFixed(2)})`);
    expect(shown).toContain(`The range above includes that constant's plausible ${spread}.`);
    const withheld = ratedBasisCaption(null, false);
    expect(withheld).toContain('rated — CCA');
    expect(withheld).not.toContain('range above');
    expect(withheld).toContain(`That constant's plausible spread is ${spread}.`);
  });

  it('a provisional health with no Qualified says it has no tier; one with a Qualified, or none, says nothing', () => {
    expect(untieredProvisionalLine({ q: null })).toBe(UNTIERED_PROVISIONAL_TEXT);
    expect(untieredProvisionalLine({})).toBe(UNTIERED_PROVISIONAL_TEXT);
    expect(untieredProvisionalLine({ q: hq(0.5, 0.7, 'rough') })).toBeNull();
    expect(untieredProvisionalLine(null)).toBeNull();
  });
});

describe('B4.1 review round 2: a reboot cannot carry a reading without its OCV_UNANCHORED bit (C9)', () => {
  const byte = encodeAnchorByte(true, 'rested12h', 3600);
  it('0.34.0 does not restore lastOcv*: a read after a reboot (epoch 0, bit clear) confirms no reading', () => {
    const afterReboot = { read_at: T0 + 7200, last_ocv_epoch: 0, firmware: '0.34.0', flags: 0x01, anchor_byte: byte };
    // The reading predates the phone's first 0.34 read, but nothing shows older firmware held it: left out.
    expect(reanchorEpochs([{ epoch_s: T0 }], [afterReboot])).toEqual([]);
    // An older-firmware read after it places it in the old era (today's rule); one before it does not.
    const oldAfter = { read_at: T0 + 600, last_ocv_epoch: 0, firmware: '0.33.0', flags: 0x01, anchor_byte: null };
    expect(reanchorEpochs([{ epoch_s: T0 }], [oldAfter, afterReboot])).toEqual([T0]);
    const oldBefore = { ...oldAfter, read_at: T0 - 600 };
    expect(reanchorEpochs([{ epoch_s: T0 }], [oldBefore, afterReboot])).toEqual([]);
    // Unknown firmware is not older firmware.
    expect(reanchorEpochs([{ epoch_s: T0 }], [{ ...oldAfter, firmware: null }, afterReboot])).toEqual([]);
  });
  it('B5.2 restores lastOcv* with the bit set (C9): the reading is left out even if a read before the reboot showed it clear', () => {
    const before = { read_at: T0 + 600, last_ocv_epoch: T0, firmware: '0.34.0', flags: 0x01, anchor_byte: byte };
    const restored = { read_at: T0 + 7200, last_ocv_epoch: T0, firmware: '0.34.0', flags: 0x01 | RawFlag.OCV_UNANCHORED, anchor_byte: byte };
    expect(reanchorEpochs([{ epoch_s: T0 }], [before])).toEqual([T0]);
    expect(reanchorEpochs([{ epoch_s: T0 }], [before, restored])).toEqual([]);
  });
});

describe('B4.1 review round 3: the estimator read and what judges its park land in one render', () => {
  // RE-PINNED by E52: the park rows (setParkRows) and the closed park went with the parked-draw card; the read still lands
  // with the annotations, the calibration and the reads, in one synchronous block.
  it('[source-text] vehicle/[id].tsx sets rawState with the annotations, calibration and reads, no await between', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    const src: string = fs.readFileSync(require.resolve('../src/app/vehicle/[id].tsx'), 'utf8');
    expect(src.match(/setRawState\(/g)).toHaveLength(1);
    const from = src.indexOf('setRawState(est);');
    const to = src.indexOf('setEstReads(readRowsEst);') + 'setEstReads(readRowsEst);'.length;
    expect(src).not.toContain('setParkRows(');
    expect(from).toBeGreaterThan(0);
    expect(to).toBeGreaterThan(from);
    const block = src.slice(from, to);
    // One synchronous block (React batches it): nothing awaited between the read and its judges.
    expect(block).not.toMatch(/\bawait\b/);
    for (const set of ['setAnnotations(annRows)', 'setLatestCal(calRow)', 'setEstReads(readRowsEst)']) expect(block).toContain(set);
    // Every fetch that feeds them comes before the read is set.
    for (const fetch of ['DB.listAnnotations(', 'DB.latestDeviceCalibration(', 'DB.listEstimatorState(']) {
      const at = src.indexOf(fetch);
      expect(at).toBeGreaterThan(0);
      expect(at).toBeLessThan(from);
    }
  });
});

describe('the closed view', () => {
  const { chargeEmptyHint, wideFigureRange } = require('../src/domain/vehicleView');
  it('chargeEmptyHint says what is true of each empty charge', () => {
    expect(chargeEmptyHint('not measured')).toBe('no reading yet');
    expect(chargeEmptyHint('no battery connected')).toBe('no battery connected');
    expect(chargeEmptyHint('temperature not measured')).toBe('withheld');
    expect(chargeEmptyHint('estimate, reads high · 1.3h after engine off')).toBe('withheld');
    expect(chargeEmptyHint(null)).toBe('withheld');
  });
  it('wideFigureRange gives the range only of a number that failed the Rough bar (E12; printed behind the tap since E59)', () => {
    expect(wideFigureRange({ tier: 'withheld', value01: 0.5, range: '15–80%' })).toBe('15–80%');
    expect(wideFigureRange({ tier: 'rough', value01: 0.5, range: '40–60%' })).toBeNull();
    expect(wideFigureRange({ tier: 'withheld', value01: null, range: null })).toBeNull();
    expect(wideFigureRange(null)).toBeNull();
  });
});
