/**
 * The first number the app shows for state of charge.
 *
 * Luke, 2026-09-28: "Apparently I'm at 12.7v which should be near 100% soc but
 * it shows 50. The device should do a best guess so the user isn't confused."
 *
 * His board rests at 12.775-12.782 V, which is 100.0% on the flooded curve.
 */
import {
  initialSocState, socStateFromOcv, socQuality, stepSoc,
} from '../src/domain/estimation';
import { socFromOcv } from '../src/domain/chemistry';
import { Chemistry } from '../src/device/contract';

describe('the 50% that was never measured', () => {
  it('is no longer presented as a reading', () => {
    // ⚠️ THE SEED STILL CARRIES 0.5 - it has to carry something - but it is
    // flagged unanchored, and every gauge renders '—' for that.
    const s = initialSocState();
    expect(s.anchored).toBe(false);
    expect(socQuality(s).label).toBe('not measured');
  });

  it("does not call an unmeasured estimate 'Rough'", () => {
    // 'Rough' is a hedge on a number. This state has no number to hedge, and
    // hedging was not enough of a warning: Luke read the 50 as a reading.
    expect(socQuality(initialSocState()).label).not.toBe('Rough');
  });

  it('the right answer was available from the first frame', () => {
    expect(socFromOcv(12.775, Chemistry.Flooded, 25) * 100).toBeCloseTo(100, 0);
  });
});

describe('seeding from a rested OCV the device actually measured', () => {
  it("gives Luke ~100%, not 50%", () => {
    const s = socStateFromOcv(12.775, Chemistry.Flooded, 25, 3600);
    expect(s.anchored).toBe(true);
    expect(Math.round(s.soc * 100)).toBeGreaterThanOrEqual(99);
  });

  it('a longer rest is trusted more than a short one', () => {
    const short = socStateFromOcv(12.5, Chemistry.Flooded, 25, 30 * 60);
    const long = socStateFromOcv(12.5, Chemistry.Flooded, 25, 12 * 3600);
    expect(long.confidence).toBeGreaterThanOrEqual(short.confidence);
    expect(short.confidence).toBeGreaterThanOrEqual(0.35);
  });

  it('is shown, unlike the placeholder', () => {
    expect(socQuality(socStateFromOcv(12.6, Chemistry.Flooded, 25, 12 * 3600)).label)
      .not.toBe('not measured');
  });
});

describe('anchoring is earned, never assumed', () => {
  const step = (s: any, over: any = {}) => stepSoc(s, {
    volts: 12.78, amps: 0, tempC: 25, tempValid: true, dtSeconds: 10, chemistry: Chemistry.Flooded,
    capacityAh: 50, engineRunning: false, charging: false, ...over,
  } as any);

  it('integrating current alone never anchors', () => {
    // ⚠️ THE POINT. Counting coulombs from an invented starting point produces a
    // confident number built on a guess - which is how a 50% seed ends up
    // rendered as a measurement.
    let s = initialSocState();
    for (let i = 0; i < 200; i++) s = step(s, { amps: -2, engineRunning: true });
    expect(s.anchored).toBe(false);
    expect(socQuality(s).label).toBe('not measured');
  });

  it('a genuine rest does anchor it', () => {
    let s = initialSocState();
    for (let i = 0; i < 600; i++) s = step(s);   // 100 minutes quiet at 12.78 V
    expect(s.anchored).toBe(true);
    expect(s.soc).toBeGreaterThan(0.8);          // pulled toward the real OCV
  });

  it('once anchored it stays anchored through a drive', () => {
    let s = socStateFromOcv(12.6, Chemistry.Flooded, 25, 12 * 3600);
    for (let i = 0; i < 100; i++) s = step(s, { amps: 14, engineRunning: true, charging: true });
    expect(s.anchored).toBe(true);
  });
});
