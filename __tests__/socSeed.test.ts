/**
 * The first number the app shows for state of charge.
 *
 * Luke, 2026-09-28: "Apparently I'm at 12.7v which should be near 100% soc but
 * it shows 50. The device should do a best guess so the user isn't confused."
 *
 * His board rests at 12.775-12.782 V, which is 100.0% on the flooded curve.
 */
import {
  initialSocState, socStateFromOcv, socQuality, stepSoc, adoptDeviceSoc,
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
    volts: 12.78, amps: 0, tempC: 25, dtSeconds: 10, chemistry: Chemistry.Flooded,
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

describe('the first rested reading SEEDS an unanchored estimate, it does not blend', () => {
  const step = (s: any, over: any = {}) => stepSoc(s, {
    volts: 12.78, amps: 0, tempC: 25, dtSeconds: 0.5, chemistry: Chemistry.Flooded,
    capacityAh: 50, engineRunning: false, charging: false, ...over,
  } as any);

  it('is already ~100% at the very sample it becomes visible', () => {
    // ⚠️ THE SURVIVING HALF OF LUKE'S 50 %. `anchored` flipped on the first
    // 30-minute-rested sample while the blend gain was ~0, so the gauge
    // un-hid showing the 0.5 placeholder as "Rough". Stepping at the real
    // telemetry rate (2 Hz) until the moment it anchors:
    let s = initialSocState();
    let n = 0;
    while (!s.anchored && n < 10_000) { s = step(s); n++; }
    expect(s.anchored).toBe(true);
    expect(s.soc * 100).toBeCloseTo(socFromOcv(12.78, Chemistry.Flooded, 25) * 100, 0);
    expect(s.soc).toBeGreaterThan(0.95);
    expect(socQuality(s).label).not.toBe('Rough');
  });

  it('not before the rest gate - an unrested voltage is still refused', () => {
    let s = initialSocState();
    for (let i = 0; i < 2 * 60 * 29; i++) s = step(s);   // 29 minutes
    expect(s.anchored).toBe(false);
  });

  it('an ANCHORED estimate still blends rather than snapping', () => {
    // Its coulomb history is real; one rested sample must not throw it away.
    let s = socStateFromOcv(12.3, Chemistry.Flooded, 25, 12 * 3600);
    s = { ...s, restedSeconds: 31 * 60 };
    const before = s.soc;
    s = step(s);
    expect(Math.abs(s.soc - before)).toBeLessThan(0.01);
  });
});

describe("adopting the board's own anchored SoC", () => {
  it('replaces the placeholder with the device figure, labelled Estimated', () => {
    const s = adoptDeviceSoc(initialSocState(), 0.97);
    expect(s.anchored).toBe(true);
    expect(s.soc).toBe(0.97);
    expect(socQuality(s).label).toBe('Estimated');
  });

  it('no device figure (SOC_VALID clear) leaves it honestly unmeasured', () => {
    expect(adoptDeviceSoc(initialSocState(), null).anchored).toBe(false);
    expect(adoptDeviceSoc(initialSocState(), Number.NaN).anchored).toBe(false);
    expect(adoptDeviceSoc(initialSocState(), 1.4).anchored).toBe(false);
  });

  it('never overwrites an estimate the app anchored itself', () => {
    const mine = socStateFromOcv(12.6, Chemistry.Flooded, 25, 12 * 3600);
    expect(adoptDeviceSoc(mine, 0.2)).toBe(mine);
  });
});
