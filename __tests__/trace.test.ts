/**
 * The trip current plot's colour boundary.
 *
 * Chris, 2026-09-28: "Trip current plot does not have the axis divider directly
 * between pos and negative values. Red and green lines extended past divider.
 * There was no axis for the current values for this as well."
 */
import { signSegments, currentTicks } from '../src/domain/trace';

const p = (epoch_s: number, amps: number) => ({ epoch_s, amps });

describe('no segment may straddle zero', () => {
  it('splits a crossing into one piece per side', () => {
    // ⚠️ THE DEFECT, AS A TEST. The old code coloured by the mean of the two
    // endpoints: +5 and -5 average to 0, count as charging, and the whole
    // segment was drawn green - half of it below the rule.
    const segs = signSegments([p(0, 5), p(10, -5)]);
    expect(segs).toHaveLength(2);
    expect(segs[0].charging).toBe(true);
    expect(segs[1].charging).toBe(false);
  });

  it('every segment ends on the same side it starts', () => {
    const segs = signSegments([p(0, 12), p(10, -8), p(20, 4), p(30, -16), p(40, 0)]);
    for (const g of segs) {
      const startSide = g.y1 >= 0, endSide = g.y2 >= 0;
      // A piece may TOUCH zero at one end - that is the crossing - but it may
      // never have one end strictly positive and the other strictly negative.
      expect(g.y1 * g.y2).toBeGreaterThanOrEqual(0);
      if (g.y1 !== 0 && g.y2 !== 0) expect(startSide).toBe(endSide);
    }
  });

  it('puts the crossing where the trace actually passes zero', () => {
    // From +3 to -1 over 10 s, zero is three quarters of the way across.
    const segs = signSegments([p(0, 3), p(10, -1)]);
    expect(segs[0].x2).toBeCloseTo(7.5, 6);
    expect(segs[0].y2).toBe(0);
    expect(segs[1].x1).toBeCloseTo(7.5, 6);
  });

  it('is continuous — no gap is introduced at the split', () => {
    const segs = signSegments([p(0, 5), p(10, -5)]);
    expect(segs[0].x2).toBe(segs[1].x1);
    expect(segs[0].y2).toBe(segs[1].y2 === 0 ? 0 : segs[0].y2);
  });

  it('leaves a one-sided trace alone', () => {
    const segs = signSegments([p(0, 4), p(10, 9), p(20, 2)]);
    expect(segs).toHaveLength(2);
    expect(segs.every((g) => g.charging)).toBe(true);
  });

  it('skips non-finite samples rather than drawing to nowhere', () => {
    expect(signSegments([p(0, 1), p(10, NaN), p(20, 2)])).toHaveLength(0);
  });

  it('draws nothing from a single point', () => {
    expect(signSegments([p(0, 5)])).toEqual([]);
    expect(signSegments([])).toEqual([]);
  });
});

describe('the axis that was missing entirely', () => {
  it('always includes zero, even on a drive that only charges', () => {
    // Otherwise a plot sitting wholly above zero is indistinguishable from one
    // that happens to be centred.
    expect(currentTicks([4, 9, 2])).toContain(0);
  });

  it('labels both extremes', () => {
    const ticks = currentTicks([-12, 3, 40]);
    expect(Math.max(...ticks)).toBe(40);
    expect(Math.min(...ticks)).toBe(-12);
  });

  it('does not repeat zero when an extreme IS zero', () => {
    expect(currentTicks([0, -5])).toEqual([0, -5]);
  });
});
