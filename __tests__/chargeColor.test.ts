/** A 95 % charge reads green (Chris, 2026-11-04), on the alert's own lines so a card is never green under a low-charge alert. */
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
