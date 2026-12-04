/**
 * E46 QA defect 3: at the largest text size the Drive summary read "Distance about mi" - the number was squeezed to
 * nothing between its prefix and unit, which keep their width (components.tsx Stat). ui/drive/summaryStats gives each
 * Stat in the wrapping row a basis wide enough for its figure row, so the row wraps first. Pinned here: the estimate
 * follows Stat's own caps, and on an iPhone 17 (402 pt, card inner width 338) the three Stats share one row at the
 * default size but not at the largest.
 */
import { MAX_FONT_SCALE, MAX_FONT_SCALE_FIGURE } from '../src/ui/components';
import { STAT_CAPTION_SCALE_MAX, STAT_FIGURE_SCALE_MAX, STAT_MIN_W, statFigureWidth } from '../src/ui/drive/summaryStats';

const INNER_402 = 402 - 2 * 16 - 2 * 16;   // compact page pad 16, card pad 16
const GAP = 16;                             // space.lg, the row's columnGap from 360 pt up
const row = (fs: number) => [
  statFigureWidth({ prefix: 'about', value: '16.2', unit: 'mi' }, fs),
  statFigureWidth({ value: '16', unit: 'min' }, fs),
  statFigureWidth({ value: '1' }, fs),
];

describe('ui/drive/summaryStats', () => {
  it('uses the same caps as Stat: captions to 2x, the figure to 1.3x', () => {
    expect(STAT_CAPTION_SCALE_MAX).toBe(MAX_FONT_SCALE);
    expect(STAT_FIGURE_SCALE_MAX).toBe(MAX_FONT_SCALE_FIGURE);
  });

  it('never below Stat\'s own 72-pt floor, and wider with a prefix and a unit', () => {
    expect(statFigureWidth({ value: '1' }, 1)).toBe(STAT_MIN_W);
    expect(statFigureWidth({ prefix: 'about', value: '16.2', unit: 'mi' }, 1)).toBeGreaterThan(statFigureWidth({ value: '16.2' }, 1));
    expect(statFigureWidth({ value: '1' }, Number.NaN)).toBe(STAT_MIN_W);
  });

  it('grows with the text size up to the caps, and not past them', () => {
    const d = (fs: number) => statFigureWidth({ prefix: 'about', value: '16.2', unit: 'mi' }, fs);
    expect(d(1.5)).toBeGreaterThan(d(1));
    expect(d(2)).toBeGreaterThan(d(1.5));
    expect(d(3.1)).toBe(d(2));
  });

  it('an iPhone 17 at the default size: the three Stats still share one row', () => {
    const w = row(1);
    expect(w.reduce((a, b) => a + b, 0) + 2 * GAP).toBeLessThanOrEqual(INNER_402);
  });

  it('an iPhone 17 at the largest size: they cannot share a row, and Distance gets room for "about", the number and "mi"', () => {
    const w = row(3.1);
    expect(w.reduce((a, b) => a + b, 0) + 2 * GAP).toBeGreaterThan(INNER_402);
    // The defect's row gave each Stat a third of the width: (338 - 2 x 16) / 3 = 102 pt.
    expect(w[0]).toBeGreaterThan(Math.floor((INNER_402 - 2 * GAP) / 3));
    // ...and never more than the card: a wrapped Stat fits on its own row.
    expect(w[0]).toBeLessThanOrEqual(INNER_402);
  });
});
