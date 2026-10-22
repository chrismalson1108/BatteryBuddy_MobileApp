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
import type { CrankEvent } from '../src/device/contract';
import {
  isAdmissibleCrankRecord, MIN_CRANK_AMPS, MAX_CRANK_REST_V, MIN_CRANK_VMIN_V,
} from '../src/domain/crankAdmission';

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

/**
 * ⚠️ A RECORD THE CURRENT FIRMWARE WOULD REFUSE IS NOT EVIDENCE OF ANYTHING.
 * Three crank_events rows on 441d644f7402 have v_min 0.002 V, v_rest 12.07 V
 * and a 0.4 A "dip" - the ADC returning zeros - all flagged NO_START, and two
 * raised CRITICAL alerts: "failed to start ... Terminal voltage fell to 0.0 V".
 * Another, recorded while driving, read 12.5 V. Firmware since then refuses
 * all of them in finishCrank(); the app now refuses them with the same three
 * constants (src/domain/crankAdmission.ts) and suppresses rather than rewords.
 */
describe('no_start only from a record the firmware would admit as a crank', () => {
  const base = { ...LUKE, flags: 0x10 };
  const alertKinds = (c: any, wave: any = null) => evaluateAlerts({
    vehicleName: 'Millennium Falcon', telemetry: null, socState: null, soh: null,
    recentCranks: [c], lastCrankWave: wave, installedAt: null, lastSeenAt: null,
  } as any).map((a: any) => a.kind);

  it('an ADC zero-frame (vMin 0.002 V, 0.4 A) raises nothing', () => {
    // The production row: before this, a critical alert reading "0.0 V".
    const zero = { ...base, vRest: 12.07, vMin: 0.002, iPeak: -0.4, iAtVmin: -0.4 };
    expect(alertKinds(zero)).toEqual([]);
  });

  it('a 20 A load transient raises no no_start, even with NO_START set', () => {
    // A v1-shaped record with no iAtVmin falls back to iPeak, as the firmware
    // would have had it.
    const blip = { ...base, vMin: 12.5, iPeak: -20, iAtVmin: null };
    expect(alertKinds(blip)).not.toContain('no_start');
    // And with iAtVmin present it is THAT the gate reads, as Sampler.cpp does.
    const blip2 = { ...base, vMin: 12.5, iPeak: -600, iAtVmin: -20 };
    expect(alertKinds(blip2)).not.toContain('no_start');
  });

  it('a record taken with the alternator up raises no no_start', () => {
    // v_rest above 13.0 V is the alternator, so the engine was already running.
    const running = { ...base, vRest: 13.25, vMin: 12.5, iPeak: -300, iAtVmin: -300 };
    expect(alertKinds(running)).not.toContain('no_start');
  });

  it('a genuine failed start still raises the critical alert', () => {
    // A starter pulling hundreds of amps, the terminal sagging to 7-9 V, and
    // the engine never catching. Suppressing THIS would remove the feature.
    for (const c of [
      { ...base, vMin: 8.2, iPeak: -310, iAtVmin: -310 },
      { ...base, vRest: 12.4, vMin: 7.5, iPeak: -300, iAtVmin: -300 },
    ]) {
      const out = evaluateAlerts({
        vehicleName: 'Truck', telemetry: null, socState: null, soh: null,
        recentCranks: [c], installedAt: null, lastSeenAt: null,
      } as any);
      const ns = out.find((a) => a.kind === 'no_start');
      expect(ns).toBeDefined();
      expect(ns!.severity).toBe('critical');
    }
  });

  it('an inadmissible record cannot raise crank_weak either', () => {
    // No NO_START flag, a trace that sags below the floor - but the record is
    // an ADC zero-frame, so there is no crank to call weak.
    const zero = { ...LUKE, flags: 0, vRest: 12.07, vMin: 0.002, iPeak: -0.4, iAtVmin: -0.4 };
    expect(alertKinds(zero, realisticWave(8.9))).not.toContain('crank_weak');
    // The same trace on an admissible record still fires (control).
    expect(alertKinds({ ...LUKE, flags: 0 }, realisticWave(8.9))).toContain('crank_weak');
  });
});

describe('isAdmissibleCrankRecord mirrors Sampler.cpp finishCrank() at its edges', () => {
  // ⚠️ IF THESE FAIL BECAUSE THE FIRMWARE GATE MOVED, MOVE crankAdmission.ts
  // WITH IT - do not re-pin these to whatever the app happens to say.
  const ok = { ...LUKE };

  it('uses the firmware constants', () => {
    expect([MIN_CRANK_AMPS, MAX_CRANK_REST_V, MIN_CRANK_VMIN_V]).toEqual([50, 13, 4]);
  });

  it('vMin: 4.0 V is admitted, below it and NaN are not', () => {
    expect(isAdmissibleCrankRecord({ ...ok, vMin: 4.0 })).toBe(true);
    expect(isAdmissibleCrankRecord({ ...ok, vMin: 3.99 })).toBe(false);
    expect(isAdmissibleCrankRecord({ ...ok, vMin: NaN })).toBe(false);
  });

  it('vRest: 13.0 V is admitted, above it is not, and a non-finite rest is not tested', () => {
    expect(isAdmissibleCrankRecord({ ...ok, vRest: 13.0 })).toBe(true);
    expect(isAdmissibleCrankRecord({ ...ok, vRest: 13.01 })).toBe(false);
    expect(isAdmissibleCrankRecord({ ...ok, vRest: NaN })).toBe(true);
  });

  it('current: |iAtVmin| of 50 A is admitted, 49.9 A is not; iPeak only when iAtVmin is absent', () => {
    expect(isAdmissibleCrankRecord({ ...ok, iAtVmin: -50 })).toBe(true);
    expect(isAdmissibleCrankRecord({ ...ok, iAtVmin: -49.9 })).toBe(false);
    expect(isAdmissibleCrankRecord({ ...ok, iAtVmin: null, iPeak: -873.8 })).toBe(true);
    expect(isAdmissibleCrankRecord({ ...ok, iAtVmin: null, iPeak: -17 })).toBe(false);
    expect(isAdmissibleCrankRecord({ ...ok, iAtVmin: NaN })).toBe(false);
  });

  it("Luke's real crank is admitted", () => {
    expect(isAdmissibleCrankRecord(LUKE)).toBe(true);
  });

  it('SOH-1 (B3.3): the current must flow OUT of the battery - +50 A or the +1200 A rail is not a crank; PRE_SIGN_FIX is refused', () => {
    // Firmware 0.34.0 (B4.7) refuses the same records (CrankGate Reject::ChargeNotDraw, tested first); older
    // firmware tested |i| and stored them, so the app's check still matters for every pre-0.34 record.
    // #79-84 on 733a: +1200 A into the battery, voltage flat. PRE_SIGN_FIX stays the app's own strictness.
    expect(isAdmissibleCrankRecord({ ...ok, iAtVmin: 50 })).toBe(false);
    expect(isAdmissibleCrankRecord({ ...ok, iAtVmin: 1200 })).toBe(false);
    expect(isAdmissibleCrankRecord({ ...ok, iAtVmin: null, iPeak: 600 })).toBe(false);
    expect(isAdmissibleCrankRecord({ ...ok, flags: ok.flags | 0x20 })).toBe(false);
  });
});

describe('SOH-13 (B3.3): the 9.6 V floor is the BCI load-test floor, held flat (D18)', () => {
  it('is 9.6 V and the same at every crank temperature (the load test\'s cold table would loosen the alert)', () => {
    expect(CRANK_FLOOR_V).toBe(9.6);
    for (const tempC of [-15, 0, 10, 25, 45]) {
      expect([tempC, isWeakCrank({ ...LUKE, tempC }, realisticWave(9.5))]).toEqual([tempC, true]);
      expect([tempC, isWeakCrank({ ...LUKE, tempC }, realisticWave(9.7))]).toEqual([tempC, false]);
    }
  });
});

describe('SOH-1 on the real records (IN-SAMPLE REGRESSION PIN, B3.3)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { loadFixture } = require('../test-support/backtest/load');
  const admissible = (name: string) => (loadFixture(name).cranks as CrankEvent[])
    .filter((c) => isAdmissibleCrankRecord(c)).map((c) => c.seq);
  it('733a: every record but #79-84 is admissible - real starts lost: 0', () => {
    const all = Array.from({ length: 95 }, (_, i) => i + 1);
    expect(admissible('441d644f733a_20260929_20261020')).toEqual(all.filter((q) => q < 79 || q > 84));
  });
  it('7402: the Falcon\'s real starts #4, #9, #10 kept; #1-3 (ADC zeros) and #5-8 (load transients) still refused', () => {
    expect(admissible('441d644f7402_20260925_20261002')).toEqual([4, 9, 10]);
  });
});
