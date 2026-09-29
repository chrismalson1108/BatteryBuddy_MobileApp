/**
 * Judging a crank on the sustained voltage, not the instant it dips lowest.
 *
 * ⚠️ THE NUMBERS HERE ARE FROM PRODUCTION, not invented. Across every
 * crank_events row that has a waveform: 10 fail on vMin, ZERO fail on the
 * sustained mean. crank_weak was 75 of the 80 alerts this app has ever raised.
 */
import { crankQuality, isWeakCrank, INRUSH_MS } from '../src/domain/crankQuality';
import { evaluateAlerts } from '../src/domain/alerts';
import { CRANK_FLOOR_V } from '../src/domain/chemistry';

/** Luke's crank seq 1: v_rest 12.694, v_min 8.458, i_peak -873.8 A, t_vmin -4 ms. */
const LUKE = {
  seq: 1, uptimeMs: 0, epochS: 1_790_643_119, vRest: 12.694, vMin: 8.458,
  iPeak: -873.8, durationMs: 1074, rInt: 0.00485, ccaEst: 1133, tempC: 46.5,
  sampleCount: 4196, flags: 6, bucketMs: 0.256, vMax: 14.2, iMax: 60.2,
  iAtVmin: -873.8, tVminMs: -4, tCatchMs: 900,
} as any;

/**
 * A real-shaped trace: a brief locked-rotor inrush that dives under the floor,
 * then a sustained crank well above it. ~3-5% of points below 9.6 V, which is
 * what the production waveforms actually show.
 */
function realisticWave(sustainedV: number) {
  const pts: { tMs: number; volts: number; amps: number }[] = [];
  for (let t = -10; t < 0; t += 0.256) pts.push({ tMs: t, volts: 12.69, amps: -2 });
  for (let t = 0; t < 16; t += 0.256) pts.push({ tMs: t, volts: 8.5, amps: -873 });  // inrush
  for (let t = 16; t < 900; t += 0.256) pts.push({ tMs: t, volts: sustainedV, amps: -180 });
  return pts;
}

describe("the instant it dips is not the verdict", () => {
  it("Luke's crank is NOT weak, though its vMin is far below the floor", () => {
    const wave = realisticWave(11.4);            // his measured sustained: 11.25-11.54
    expect(LUKE.vMin).toBeLessThan(CRANK_FLOOR_V);    // 8.458 < 9.6 - the old test
    expect(isWeakCrank(LUKE, wave)).toBe(false);      // the honest one
  });

  it('averages only after inrush, so the dive does not drag the mean down', () => {
    const q = crankQuality(LUKE, realisticWave(11.4));
    expect(q.sustained).toBeCloseTo(11.4, 1);
    expect(q.trough).toBeCloseTo(11.4, 1);
    expect(q.points).toBeGreaterThan(3000);
  });

  it('still catches a genuinely weak battery', () => {
    expect(isWeakCrank(LUKE, realisticWave(8.9))).toBe(true);
  });

  it('excludes the pre-trigger history and everything after catch', () => {
    const q = crankQuality(LUKE, realisticWave(11.4));
    // tVminMs is -4, so the window starts at -4 + INRUSH_MS = 46 ms, and
    // tCatchMs 900 ends it. Nothing before 0 or after 900 may be averaged.
    expect(INRUSH_MS).toBe(50);
    expect(q.points).toBeLessThan((900 - 46) / 0.256 + 5);
  });
});

describe('refusing to judge is a real answer', () => {
  it('returns null with no waveform rather than falling back to vMin', () => {
    // ⚠️ THE FALLBACK IS THE DEFECT. A crank whose trace has rotated out of the
    // 12-deep ring is one we have no verdict on.
    expect(isWeakCrank(LUKE, null)).toBeNull();
    expect(isWeakCrank(LUKE, [])).toBeNull();
  });

  it('returns null when the trace holds only inrush', () => {
    const inrushOnly = realisticWave(11.4).filter((p) => p.tMs < 20);
    expect(isWeakCrank(LUKE, inrushOnly)).toBeNull();
  });
});

describe('the alert that fired on every healthy start', () => {
  const ctx = (wave: any) => ({
    vehicleName: 'Lukesmobile', telemetry: null, socState: null, soh: null,
    recentCranks: [LUKE], lastCrankWave: wave, installedAt: null, lastSeenAt: null,
  }) as any;
  const kinds = (wave: any) => evaluateAlerts(ctx(wave)).map((a: any) => a.kind);

  it('no longer fires on Luke\'s healthy crank', () => {
    expect(kinds(realisticWave(11.4))).not.toContain('crank_weak');
  });

  it('is SILENT rather than wrong when there is no waveform', () => {
    // It used to fire here on vMin alone - and resolveMissingAlerts could never
    // withdraw it, because the evaluator produced it again on every pass. Luke's
    // warning was latched on permanently.
    expect(kinds(null)).not.toContain('crank_weak');
  });

  it('still fires on a battery that genuinely sags', () => {
    expect(kinds(realisticWave(8.9))).toContain('crank_weak');
  });

  it('never suppresses a no-start, which is judged on flags not voltage', () => {
    const noStart = { ...LUKE, flags: 0x10 };
    const out = evaluateAlerts({ ...ctx(null), recentCranks: [noStart] } as any);
    expect(out.map((a: any) => a.kind)).toContain('no_start');
  });
});

describe('a weak start on a partly charged battery is a charge question, not a health verdict', () => {
  // Luke, 2026-09-28: the 9.6 V dip alert "is not a health signal on its own
  // and should account for SoC". The threshold and measurement are unchanged;
  // only the claim the alert makes moves.
  const soc = (v: number, anchored = true) => ({
    soc: v, confidence: 0.9, restedSeconds: 0, secondsSinceAnchor: 0, driftAh: 0, anchored,
  });
  const weakWave = realisticWave(9.1);
  const alert = (s: any) => evaluateAlerts({
    vehicleName: 'Car', telemetry: null, socState: s, soh: null,
    recentCranks: [LUKE], lastCrankWave: weakWave, installedAt: null, lastSeenAt: null,
  } as any).find((a) => a.kind === 'crank_weak');

  it('below 70 % charge it still fires, and says to charge before reading it as wear', () => {
    const a = alert(soc(0.55))!;
    expect(a).toBeDefined();
    expect(a.title).toMatch(/low on charge/);
    expect(a.body).toMatch(/55% charge/);
  });

  it('on a charged battery it is the plain weak-start warning', () => {
    const a = alert(soc(0.95))!;
    expect(a.title).not.toMatch(/charge/);
    expect(a.body).toMatch(/healthy battery should sustain/);
  });

  it('an unanchored placeholder SoC never softens a real warning', () => {
    // The 0.5 placeholder is below 70 %; it must not be taken as a reading.
    expect(alert(soc(0.5, false))!.title).not.toMatch(/charge/);
    expect(alert(null)!.title).not.toMatch(/charge/);
  });
});
