/** A 95 % charge reads green (Chris, 2026-11-04). Red starts at the alert's own low-charge line. */
import { SOC_GOOD_FROM_PCT, SOC_LOW_PCT } from '../src/domain/alerts';
import { chargeColor, lightTheme as t } from '../src/ui/theme';

describe('chargeColor', () => {
  it.each([
    [0.95, t.good], [SOC_GOOD_FROM_PCT / 100, t.good],
    [(SOC_GOOD_FROM_PCT - 1) / 100, t.watch], [SOC_LOW_PCT / 100, t.watch],
    [(SOC_LOW_PCT - 1) / 100, t.bad], [0, t.bad],
  ])('%s', (v, c) => { expect(chargeColor(t, v)).toBe(c); });
  it('no figure is no colour, never a green or a red dash', () => {
    expect(chargeColor(t, null)).toBe(t.unknown);
    expect(chargeColor(t, undefined)).toBe(t.unknown);
    expect(chargeColor(t, NaN)).toBe(t.unknown);
  });
});

// E24 (Chris, 2026-11-05): the health FIGURE is coloured by its number on the replace and watch lines, however wide
// its range. healthColor, which judges the whole interval, is unchanged and still drives the verdict pill.
describe('healthFigureColor', () => {
  const { healthFigureColor, healthColor, lightTheme: t } = require('../src/ui/theme');
  const { SOH_REPLACE_BELOW, SOH_WATCH_BELOW } = require('../src/domain/sohEstimation');
  it('reads the lines, never literals', () => {
    expect(healthFigureColor(t, SOH_REPLACE_BELOW - 0.001)).toBe(t.bad);
    expect(healthFigureColor(t, SOH_REPLACE_BELOW)).toBe(t.watch);
    expect(healthFigureColor(t, SOH_WATCH_BELOW - 0.001)).toBe(t.watch);
    expect(healthFigureColor(t, SOH_WATCH_BELOW)).toBe(t.good);
  });
  it('no number, no colour', () => {
    expect(healthFigureColor(t, null)).toBe(t.unknown);
    expect(healthFigureColor(t, NaN)).toBe(t.unknown);
  });
  it("Luke's 45 % on a 2-76 % range: the number is red, the interval verdict stays grey", () => {
    expect(healthFigureColor(t, 0.45)).toBe(t.bad);
    expect(healthColor(t, { tier: 'withheld', value: 45, lo: 2, hi: 76 })).toBe(t.unknown);
  });
});

// Chris, 2026-11-05 ("easy to read for customers that know nothing about batteries"): one plain line under each
// gauge, on the SAME lines as the number's colour, so the words and the colour can never disagree.
describe('chargeWords and healthFigureWords: the colour lines, in words', () => {
  const { chargeWords, healthFigureWords, healthFigureColor } = require('../src/ui/theme');
  const { SOH_REPLACE_BELOW, SOH_WATCH_BELOW } = require('../src/domain/sohEstimation');
  it.each([
    [0.95, 'Well charged'], [SOC_GOOD_FROM_PCT / 100, 'Well charged'],
    [(SOC_GOOD_FROM_PCT - 1) / 100, 'Partly charged'], [SOC_LOW_PCT / 100, 'Partly charged'],
    [(SOC_LOW_PCT - 1) / 100, 'Low - drive or charge it soon'], [0, 'Low - drive or charge it soon'],
  ])('charge %s', (v, w) => { expect(chargeWords(v)).toBe(w); });
  it('the charge words follow chargeColor at every whole percent', () => {
    const word: Record<string, string> = { [t.good]: 'Well charged', [t.watch]: 'Partly charged', [t.bad]: 'Low - drive or charge it soon' };
    for (let pct = 0; pct <= 100; pct += 1) expect(chargeWords(pct / 100)).toBe(word[chargeColor(t, pct / 100)]);
  });
  it('health reads the lines, never literals', () => {
    expect(healthFigureWords(SOH_REPLACE_BELOW - 0.001, false)).toBe('Worn - plan to replace it');
    expect(healthFigureWords(SOH_REPLACE_BELOW, false)).toBe('Wearing - keep an eye on it');
    expect(healthFigureWords(SOH_WATCH_BELOW - 0.001, false)).toBe('Wearing - keep an eye on it');
    expect(healthFigureWords(SOH_WATCH_BELOW, false)).toBe('Healthy');
    for (let pct = 0; pct <= 100; pct += 1) {
      const c = healthFigureColor(t, pct / 100);
      expect(healthFigureWords(pct / 100, false)).toBe(c === t.bad ? 'Worn - plan to replace it' : c === t.watch ? 'Wearing - keep an eye on it' : 'Healthy');
    }
  });
  it('an early figure says so; no number, no line', () => {
    expect(healthFigureWords(0.9, true)).toBe('Healthy (early estimate)');
    expect(healthFigureWords(0.45, true)).toBe('Worn - plan to replace it (early estimate)');
    for (const v of [null, undefined, NaN]) {
      expect(chargeWords(v)).toBeNull();
      expect(healthFigureWords(v, false)).toBeNull();
      expect(healthFigureWords(v, true)).toBeNull();
    }
  });
});

// E24: the colour and the words follow the number the screen PRINTS. A Rough 46.3 % prints "45%" on the 5-point grid,
// and must not sit amber beside a printed 45 under the 46 % replace line.
describe('shownFraction', () => {
  const { shownFraction, healthFigureColor, lightTheme: t } = require('../src/ui/theme');
  it('reads the printed percent', () => {
    expect(shownFraction('45%', 0.463)).toBeCloseTo(0.45);
    expect(shownFraction('90 %', 0.912)).toBeCloseTo(0.9);
    expect(shownFraction('12.5%', null)).toBeCloseTo(0.125);
  });
  it('falls back to the value when nothing is printed as a percent', () => {
    expect(shownFraction('—', 0.5)).toBe(0.5);
    expect(shownFraction(null, null)).toBeNull();
    expect(shownFraction('', NaN)).toBeNull();
  });
  it('a printed 45 % is red even when the value under it is just above the replace line', () => {
    expect(healthFigureColor(t, shownFraction('45%', 0.463))).toBe(t.bad);
  });
});
