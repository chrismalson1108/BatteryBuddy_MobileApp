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
