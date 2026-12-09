/**
 * E54 (OPEN_WORK.md): Luke's pre-expo review, 2026-12-08.
 *
 * 1. "The soc plot is hard to read since the known rested points cover the estimated values. We should also remove half
 *    of the plot because 50% below is not even on our plot." - the charge axis starts at 50 % (lower only when the data
 *    goes lower), and a resting-reading ring is hollow and drawn UNDER the estimate line.
 * 2. "3 sentences summary max" - each history chart's About opens with at most three sentences on how it is derived; the
 *    full text is unchanged, one tap further.
 * 3. "Shouldn't this just be CA? Why is the range so large? Maybe include R0 normalized for R0 new" - the health figure's
 *    derivation (R25 against the new battery's, 2 − ratio), and the CCA range names its rating and why it is wide.
 *
 * SYNTHETIC inputs throughout.
 */
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import { socHistorySummary, sohHistorySummary, type SocHistory, type SohHistoryPoint } from '../src/domain/history';
import { CCA_RANGE_WHY, healthDerivationText, ratingWords } from '../src/domain/vehicleView';
import { TrendChart } from '../src/ui/charts';
import { socAxisFloor, socAxisTicks } from '../src/ui/vehicle/HistoryCard';
import { setWindow } from '../test-utils/window';

const T0 = Date.UTC(2026, 10, 1, 12) / 1000;
const H = 3600;
const DAY = 86_400;
/** Sentences: a full stop, question or exclamation mark followed by a space and a capital, or the end. */
const sentences = (s: string) => s.split(/(?<=[.!?])\s+(?=[A-Z])/).filter((x) => x.trim().length > 0);
const TIER_WORD = /\b(Confirmed|Good|Estimated|Rough)\b/;

describe('the charge axis floor (Luke 1)', () => {
  it('starts at 50 % while everything drawn is above it, so the empty lower half is gone', () => {
    expect(socAxisFloor([96, 100, 75, 81])).toBe(50);
    expect(socAxisFloor([55.1])).toBe(50);
    expect(socAxisTicks(50, true)).toEqual([50, 75, 100]);
    expect(socAxisTicks(50, false)).toEqual([50, 75, 100]);
  });

  it('goes lower, in steps of 10 with 5 points of room, when anything drawn (line, band edge or dot) is lower', () => {
    expect(socAxisFloor([80, 52])).toBe(40);
    expect(socAxisFloor([80, 32])).toBe(20);
    expect(socAxisFloor([80, 4])).toBe(0);
    expect(socAxisFloor([80, -3])).toBe(0);
    expect(socAxisTicks(20, false)).toEqual([20, 60, 100]);
  });

  it('with nothing finite to draw it is the full 0-100 axis, as before', () => {
    expect(socAxisFloor([])).toBe(0);
    expect(socAxisFloor([Number.NaN, Number.POSITIVE_INFINITY])).toBe(0);
    expect(socAxisTicks(0, true)).toEqual([0, 50, 100]);
    expect(socAxisTicks(0, false)).toEqual([0, 25, 50, 75, 100]);
  });
});

describe('a resting-reading ring is hollow and under the line (Luke 1)', () => {
  beforeEach(() => setWindow(390, 844));

  it('the line Path comes after every mark Circle, and a mark with no fill is see-through', () => {
    const data = Array.from({ length: 24 }, (_, i) => ({ t: T0 + i * H, v: 80 + (i % 5) }));
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <TrendChart data={data} marks={[{ t: T0 + 6 * H, v: 82, color: '#123456' }, { t: T0 + 12 * H, v: 83, color: '#123456', fill: '#123456' }]}
          width={320} height={200} color="#abcdef" unit="%" yMin={50} yMax={100} yTicks={[50, 75, 100]} />,
      );
    });
    // Walk the SVG in document order: every r=4 mark before the series line (the only stroke="#abcdef", fill="none" Path).
    const order: string[] = [];
    const walk = (n: TestRenderer.ReactTestInstance) => {
      const p = n.props ?? {};
      if (p.r === 4 && p.stroke === '#123456') order.push(`mark:${p.fill}`);
      if (p.d && p.stroke === '#abcdef' && p.fill === 'none') order.push('line');
      n.children.forEach((c) => { if (typeof c !== 'string') walk(c); });
    };
    walk(tree.root);
    // Composite and host nodes can both match: keep the first of each run.
    const seq = order.filter((x, i) => x !== order[i - 1]);
    expect(seq).toEqual(['mark:none', 'mark:#123456', 'line']);
    act(() => tree.unmount());
  });
});

describe('the history charts open with three sentences at most (Luke 2)', () => {
  const counted = Array.from({ length: 48 }, (_, i) => ({ t: T0 + i * H, v: 85, lo: 80, hi: 90 }));
  const base: SocHistory = {
    counted, rested: [{ t: T0 + 10 * H, v: 88, volts: 12.6, settled: true }, { t: T0 + 30 * H, v: 84, volts: 12.55, settled: false }],
    longestUnanchoredH: 20, offsetPtsPerDay: 8.3,
  };

  it('charge, never zeroed: the dots, the line and the drift, and no tier word (the figure is not claimed Confirmed)', () => {
    const s = socHistorySummary(base, false);
    expect(sentences(s).length).toBeLessThanOrEqual(3);
    expect(s).toContain('Dots are resting readings');
    expect(s).toContain("The line is the monitor's own count");
    expect(s).toContain('amp-hours in and out');
    // ⚠️ THE UNZEROED CAVEAT IS IN THE SUMMARY: the drift of an unzeroed count is what a reader must not miss.
    expect(s).toContain('The current sensor has never been zeroed, so its offset alone can move the line up to 8.3 points a day');
    expect(s).not.toMatch(TIER_WORD);
  });

  it('charge, a forced zero is said as forced; a trusted zero says what the shading is instead', () => {
    expect(socHistorySummary({ ...base, caveats: { zeroedNow: false, currentCaveat: null, driftCaveat: null, zeroForced: true } }, true))
      .toContain("The current sensor's zero was forced and is not trusted, so its offset alone can move the line up to 8.3 points a day");
    const zeroed = socHistorySummary({ ...base, caveats: { zeroedNow: true, currentCaveat: null, driftCaveat: null } }, true);
    expect(zeroed).not.toContain('zeroed');
    expect(zeroed).toContain('The shading is how far the count may be off');
    expect(sentences(zeroed).length).toBeLessThanOrEqual(3);
    // E54 review 4c: a zeroed board's drift caveat is the caption's always, so it outranks the shading sentence.
    // zeroDriftCaveat's shape: two sentences, the drift and then what it does to amps and amp-hours. Only the first is
    // the summary's (the re-review: a real one made the summary four sentences); Full details keeps both.
    const head = 'Zeroed at 20 °C; the current channel drifts about 12 mA per °C away from it until the temperature coefficient is set.';
    const drift = `${head} Amps and amp-hours are within ± 0.3 A at 35 °C.`;
    const withDrift = socHistorySummary({ ...base, caveats: { zeroedNow: true, currentCaveat: null, driftCaveat: drift } }, true);
    expect(withDrift).toContain(head);
    expect(withDrift).not.toContain('Amps and amp-hours are within');
    expect(withDrift).not.toContain('The shading is');
    expect(sentences(withDrift)).toHaveLength(3);
  });

  it('charge with no running count says so, in two sentences', () => {
    const s = socHistorySummary({ ...base, counted: [] }, false);
    expect(sentences(s)).toHaveLength(2);
    expect(s).toContain('no running count');
  });

  const pt = (t: number, over: Partial<SohHistoryPoint> = {}): SohHistoryPoint => ({ t, soh: 0.9, band: 'good', cranksUsed: 10, ...over });

  it('health: the formula first, then what R and R_new are; a short span says it cannot show wear', () => {
    const s = sohHistorySummary([pt(T0), pt(T0 + 3 * DAY)]);
    expect(sentences(s).length).toBeLessThanOrEqual(3);
    expect(sentences(s)[0]).toBe('Each point is health = 2 − R ÷ R_new, capped at 100 % (0 % at twice the new resistance).');
    expect(s).toContain('ΔV ÷ ΔI');
    expect(s).toContain('Too short a span to show wear yet');
  });

  it('health over a long span with a capture break names the break, not wear; none at all is empty', () => {
    const s = sohHistorySummary([pt(T0), pt(T0 + 40 * DAY, { breakBefore: true }), pt(T0 + 80 * DAY)]);
    expect(sentences(s)).toHaveLength(3);
    expect(s).toContain('not wear');
    expect(sohHistorySummary([])).toBe('');
  });
});

describe('the health figure shows its derivation (Luke 3)', () => {
  const rated = { ratedCca: 625, source: 'label' as const };
  it('R25 against the new battery\'s, 2 − ratio on the decimals shown, then the dial\'s own figure', () => {
    expect(healthDerivationText({ resistance: 0.00472, reference: 0.00363, basis: 'rated' }, '70%', rated))
      .toBe('Resistance 4.72 mΩ at 25 °C = 1.30 × new (3.63 mΩ, rule of thumb for its 625 CCA rating): 2 − 1.30 = 0.70, so health 70%');
    expect(healthDerivationText({ resistance: 0.0055, reference: 0.005, basis: 'baseline' }, '90%', rated))
      .toBe('Resistance 5.50 mΩ at 25 °C = 1.10 × new (5.00 mΩ, its first rested starts): 2 − 1.10 = 0.90, so health 90%');
    expect(healthDerivationText({ resistance: 0.0055, reference: 0.005, basis: 'learned' }, '90%')).toContain('its first starts');
  });

  it('⚠️ E54 review 1: a Rough figure is printed as the dial rounds it (nearest 5), never as a 1 %-precise point beside it', () => {
    // 2 − 1.28 = 0.72: the dial prints a Rough 72 as "70%" (qualifier.displayText), so the line ends "so health 70%".
    const s = healthDerivationText({ resistance: 0.00464, reference: 0.003625, basis: 'rated' }, '70%', rated)!;
    expect(s).toMatch(/= 1\.28 × new .*: 2 − 1\.28 = 0\.72, so health 70%$/);
    expect(s).not.toMatch(/72 ?%/);
  });

  it('the arithmetic adds up as printed, even at a rounding tie', () => {
    for (let i = 0; i < 2000; i += 1) {
      const rho = 1 + i / 2000;
      const s = healthDerivationText({ resistance: rho * 0.004, reference: 0.004, basis: 'baseline' }, 'x')!;
      const m = /2 − (\d\.\d{2}) = (\d\.\d{2}),/.exec(s);
      if (!m) continue; // the clamps
      expect(Math.round((2 - Number(m[1])) * 100)).toBe(Math.round(Number(m[2]) * 100));
    }
  });

  it('the clamps are said as clamps, not as arithmetic that does not add up', () => {
    expect(healthDerivationText({ resistance: 0.0045, reference: 0.005, basis: 'baseline' }, '100%')).toMatch(/= 0\.90 × new .*: under 1, so health 100% \(capped\)$/);
    expect(healthDerivationText({ resistance: 0.011, reference: 0.005, basis: 'baseline' }, '0%')).toMatch(/= 2\.20 × new .*: 2 or more, so health 0%$/);
  });

  it('nothing without both resistances, a reference, or a figure the dial shows', () => {
    expect(healthDerivationText(null, '70%', rated)).toBeNull();
    expect(healthDerivationText({ resistance: null, reference: 0.005, basis: 'rated' }, '70%', rated)).toBeNull();
    expect(healthDerivationText({ resistance: 0.005, reference: null, basis: 'rated' }, '70%', rated)).toBeNull();
    expect(healthDerivationText({ resistance: 0.005, reference: 0.005, basis: 'insufficient-data' }, '70%', rated)).toBeNull();
    expect(healthDerivationText({ resistance: 0.005, reference: 0.005, basis: 'rated' }, '—', rated)).toBeNull();
  });

  it('⚠️ E54 review 3: a size-group midpoint or a listing\'s rating is not called the battery\'s rating', () => {
    expect(ratingWords(675, 'catalog-midpoint')).toEqual({ short: 'size-group typical 675 CCA', long: "675 CCA, its size group's typical rating" });
    expect(ratingWords(640, 'barcode-title')!.short).toBe('listed 640 CCA');
    expect(ratingWords(640, 'label')!.short).toBe('rated 640 CCA');
    expect(ratingWords(640, null)!.short).toBe('rated 640 CCA');
    expect(ratingWords(null, 'label')).toBeNull();
    expect(healthDerivationText({ resistance: 0.0047, reference: 0.0036, basis: 'rated' }, '70%', { ratedCca: 675, source: 'catalog-midpoint' }))
      .toContain("rule of thumb for 675 CCA, its size group's typical rating");
  });

  it('the CCA range says why it is wide - the rule of thumb and the scatter between starts', () => {
    expect(CCA_RANGE_WHY).toContain('rule of thumb (0.35-0.50)');
    expect(CCA_RANGE_WHY).toContain('scatter between starts');
  });
});
