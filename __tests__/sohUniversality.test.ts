/**
 * B3.3 universality: the health gate, the normalisation and the intervals across CCA ratings, capacities,
 * chemistries and starter loads, on synthetic batteries and on the real cranks of both boards.
 *
 * Labels:
 *  - property tests over constructed cranks: SYNTHETIC (exact arithmetic, or the plan 4.5 noise model);
 *  - B2.3 scenarios (makeScenario): SYNTHETIC, MODEL-CONDITIONAL - the generator shares the CDR curve family
 *    and the crank noise model with the bands, so coverage there is not evidence of field accuracy (C13);
 *  - 733a / 7402: IN-SAMPLE REGRESSION PINS on the committed fixtures.
 * Universality rests on construction (SoH = R_ref / R25 with R_ref proportional to 1/CCA; Ah never enters;
 * the window is in days) - these tests check that the construction holds, not that a new battery is graded right.
 */
import { CFlag, Chemistry, type CrankEvent } from '../src/device/contract';
import {
  baselineFromCranks, cdrTempFactor, computeSoh, expectedNewResistance, measurementRefusal, restedAnchorBefore, restedVoltsBefore,
  sohFromResistance, sohSocGate, type GradedCrank,
} from '../src/domain/sohEstimation';
import { socFromOcv, ocvFromSoc } from '../src/domain/chemistry';
import { firmwareTimeline, captureRevFor } from '../src/domain/firmwareTimeline';
import { restedStart } from '../src/domain/restClass';
import { makeRng } from '../test-support/synth/noise';
import { makeBattery } from '../test-support/synth/battery';
import { makeScenario } from '../test-support/synth/scenario';
import { OCTOBER_NORTH_TEXAS } from '../test-support/synth/thermal';
import { loadFixture } from '../test-support/backtest/load';
import { crankAnchorsOf, crankVerdicts } from '../test-support/backtest/sohBacktest';

const T0 = 1_790_000_000;

describe('the module graph (sohReference.ts breaks the bands / provenance / sohEstimation load cycle)', () => {
  it.each([['sohEstimation'], ['bands'], ['provenance'], ['estimation'], ['wearTrend']])('loading %s first works and the derate entry is built', (first) => {
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      expect(() => require(`../src/domain/${first}`)).not.toThrow();
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const prov = require('../src/domain/provenance');
      expect(prov.PROVENANCE.derate.value).toEqual({ lo: 0.35, hi: 0.5, point: 0.42 });
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      expect(require('../src/domain/sohEstimation').CCA_DERATE).toBe(0.42);
    });
  });
});

/** n cranks of a battery with 25 °C resistance r25, at temperatures temps (cycled), with optional noise. */
function cranks(r25: number, n: number, opts: { temps?: number[]; noise?: () => number; vRest?: number; rested?: boolean } = {}): GradedCrank[] {
  const temps = opts.temps ?? [25];
  return Array.from({ length: n }, (_, i) => {
    const T = temps[i % temps.length];
    const r = r25 * cdrTempFactor(T) * (opts.noise ? 1 + opts.noise() : 1);
    const vRest = opts.vRest ?? 12.65;
    return {
      seq: n - i, uptimeMs: 0, epochS: T0 - i * 86400, vRest, vMin: vRest - 600 * r, iPeak: -600, iAtVmin: -600,
      durationMs: 900, rInt: r, ccaEst: 0, tempC: T, sampleCount: 4000, flags: CFlag.TEMP_VALID, bucketMs: 0.256,
      prePoints: 250, vMax: null, iMax: null, tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null,
      restClass: opts.rested === false ? 'restart' : 'rested', captureRev: 3,
    } as GradedCrank;
  });
}

// ⚠️ E8 (firmware 0.40.0, OPEN_WORK.md E8): health is linear, 2 - R25/R_ref. The batteries below are the same
// physical batteries as before - h is still the RATIO R_new / R25 they are built from - and the truth on the
// published scale is its linear image lin(h) = clamp(2 - 1/h). Bands are unchanged (the lines are restated at
// the same resistance), so the allowed band per h is unchanged.
const lin = (h: number) => Math.max(0, Math.min(1, 2 - 1 / h));

describe('SOH-9 property: health = h exactly, whatever the CCA, the Ah or the chemistry (SYNTHETIC, exact)', () => {
  it('soh = h to 1e-9 over CCA 300-1000, Ah 35-100 and four chemistries; Ah changes nothing', () => {
    for (let cca = 300; cca <= 1000; cca += 50) {
      for (const h of [0.5, 0.64, 0.66, 0.8, 1.0]) {
        for (const chem of [Chemistry.Flooded, Chemistry.AGM, Chemistry.EFB, Chemistry.Gel]) {
          const r25 = expectedNewResistance(cca, chem) / h;
          // A resting voltage at 95 % on that chemistry's own curve, so every chemistry passes the gate.
          const cs = cranks(r25, 10, { temps: [21, 30, 45, 60], vRest: ocvFromSoc(0.95, chem, 25) });
          const socs = [35, 50, 100].map((ah) => computeSoh({ cranks: cs, ratedCca: cca, chemistry: chem, ratedAh: ah, deviceId: '441d644f733a' }));
          for (const s of socs) expect(Math.abs(s.soh - lin(h))).toBeLessThan(1e-9);
          expect(new Set(socs.map((s) => `${s.band}:${s.q!.tier}:${s.q!.lo}:${s.q!.hi}`)).size).toBe(1);
        }
      }
    }
  });

  it('no rating and no baseline: unknown, never a 600 CCA guess (D16)', () => {
    const s = computeSoh({ cranks: cranks(0.005, 10), ratedCca: null, chemistry: Chemistry.Flooded });
    expect([s.band, Number.isNaN(s.soh)]).toEqual(['unknown', true]);
  });

  it('a catalogue-midpoint rating (group 34, 600-800 CCA) widens the interval by 14.3 % of R_ref (x rho in health), each side', () => {
    // E8: on a commissioning baseline (no derate term). On the rated basis a 0.7-ratio battery (57 % linear)
    // is already withheld before the catalogue term, so there would be no interval to widen.
    const cs = cranks(expectedNewResistance(700) / 0.7, 10);
    const bl = expectedNewResistance(700);
    const label = computeSoh({ cranks: cs, ratedCca: 700, chemistry: Chemistry.Flooded, ratedCcaSource: 'label', baselineResistance: bl });
    const mid = computeSoh({ cranks: cs, ratedCca: 700, chemistry: Chemistry.Flooded, ratedCcaSource: 'catalog-midpoint', groupRange: { ccaMin: 600, ccaMax: 800 }, baselineResistance: bl });
    const term = mid.q!.terms.find((t) => t.id === 'catalog-rating')!;
    // E8: rho x 14.3 points of linear health, rho = 2 - soh (v x 14.3 % under the D3 ratio).
    expect(term.lo / ((2 - mid.soh) * 100)).toBeCloseTo(200 / 1400, 9);
    expect(+(term.lo / ((2 - mid.soh) * 100) * 100).toFixed(1)).toBe(14.3);
    expect(mid.q!.hi! - mid.q!.lo!).toBeGreaterThan(label.q!.hi! - label.q!.lo!);
    // Without the group's range the catalogue figure is withheld, not guessed.
    expect(computeSoh({ cranks: cs, ratedCca: 700, chemistry: Chemistry.Flooded, ratedCcaSource: 'catalog-midpoint' }).q!.tier).toBe('withheld');
  });
});

describe('SOH-8 property: the band is right in >= 95 % of 1,000 seeds over CCA 300-1000 and h (SYNTHETIC, plan 4.5 noise)', () => {
  // 10 cranks, R = R_new / h x cdr(T) x (1 + N(0, 1.22 %)), T uniform in [21, 60]. "Right" = the band does not
  // contradict the truth: replace for h 0.5; replace or threshold at 0.64; threshold or watch at 0.66; watch at
  // 0.8 (the line itself: 'good' needs the whole interval over it); good at 1.0.
  const allowed: Record<string, string[]> = { '0.5': ['replace'], '0.64': ['replace', 'threshold'], '0.66': ['threshold', 'watch'], '0.8': ['watch', 'good'], '1': ['good'] };
  const result: Record<string, number> = {};
  for (const h of [0.5, 0.64, 0.66, 0.8, 1.0]) {
    it(`h = ${h}`, () => {
      let ok = 0;
      let covered = 0;
      for (let seed = 1; seed <= 1000; seed++) {
        const cca = 300 + 50 * (seed % 15);
        const rng = makeRng(seed * 7 + Math.round(h * 100));
        const temps = Array.from({ length: 10 }, () => 21 + rng.uniform(0, 39));
        const noise = () => rng.normal(0, 0.0122);
        const s = computeSoh({ cranks: cranks(expectedNewResistance(cca) / h, 10, { temps, noise }), ratedCca: cca, chemistry: Chemistry.Flooded });
        if (allowed[String(h)].includes(s.band)) ok++;
        if (s.precisionLo! <= lin(h) && lin(h) <= s.precisionHi!) covered++;
      }
      result[String(h)] = ok / 1000;
      expect(ok / 1000).toBeGreaterThanOrEqual(0.95);
      expect(covered / 1000).toBeGreaterThanOrEqual(0.9); // the rank interval's nominal 97.9 %, on one sample of 10
    });
  }

  it('the band is CCA-invariant: the same noise draws give the same band at every rating', () => {
    for (let seed = 1; seed <= 50; seed++) {
      const bands = new Set<string>();
      for (let cca = 300; cca <= 1000; cca += 50) {
        const rng = makeRng(seed);
        const temps = Array.from({ length: 10 }, () => 21 + rng.uniform(0, 39));
        const noise = () => rng.normal(0, 0.0122);
        bands.add(computeSoh({ cranks: cranks(expectedNewResistance(cca) / 0.7, 10, { temps, noise }), ratedCca: cca, chemistry: Chemistry.Flooded }).band);
      }
      expect(bands.size).toBe(1);
    }
  });
});

describe('B2.3 synthetic batteries and vehicles, end to end (SYNTHETIC, MODEL-CONDITIONAL)', () => {
  // Six batteries across CCA 350-1000, Ah 40-100, three chemistries and the four starter loads, 21 days each,
  // marked as fleetHealth marks them (restedStart on the generated log, captureRev from the firmware the
  // generator stamps), graded by computeSoh. derateTrue = 0.42 and the CDR curve variant, so the app's rated
  // reference is the truth's; the soaked step at the low end of B2.3's range (0.012, its own note).
  const specs = [
    { cca: 350, ah: 40, chem: Chemistry.Flooded, vehicle: 'quiet', soh: 0.9 },
    { cca: 450, ah: 45, chem: Chemistry.AGM, vehicle: 'smart-alt', soh: 0.7 },
    { cca: 640, ah: 50, chem: Chemistry.Flooded, vehicle: 'camry', soh: 0.62 },
    { cca: 750, ah: 70, chem: Chemistry.EFB, vehicle: 'chatty', soh: 0.85 },
    { cca: 900, ah: 90, chem: Chemistry.Flooded, vehicle: 'quiet', soh: 0.55 },
    { cca: 1000, ah: 100, chem: Chemistry.AGM, vehicle: 'camry', soh: 0.75 },
  ] as const;
  const runs = specs.map((sp, i) => {
    const sc = makeScenario({
      battery: makeBattery({ cca: sp.cca, ah: sp.ah, chem: sp.chem, seed: 100 + i, derateTrue: 0.42, sohTrue: sp.soh, curveVariant: 'cdr' }),
      vehicle: sp.vehicle, climate: OCTOBER_NORTH_TEXAS, days: 21, drivesPerDay: 3, seed: 200 + i, crankNoise: { soakedStep: 0.012 },
    });
    const rows = sc.fixture.samples.map((s) => ({ epoch_s: s.epoch_s, volts: s.volts, amps: s.amps }));
    const fw = sc.fixture.header.firmware_timeline[0];
    const end = sc.fixture.samples[sc.fixture.samples.length - 1].epoch_s;
    const tl = firmwareTimeline(sc.fixture.header.device, [{ read_at: fw.from_s!, firmware: fw.version }, { read_at: end, firmware: fw.version }]);
    const all = sc.fixture.cranks.map((c) => ({ seq: c.seq, epochS: c.epochS }));
    const marked: GradedCrank[] = sc.fixture.cranks.map((c) => {
      const { ctx: _c, row: _r, batteryId: _b, ...ev } = c;
      return { ...ev, restClass: restedStart(c, rows, { cranks: all }), captureRev: captureRevFor(c, tl).rev };
    }).reverse();
    const soh = computeSoh({ cranks: marked, ratedCca: sp.cca, chemistry: sp.chem, ratedAh: sp.ah, deviceId: sc.fixture.header.device, now: end });
    return { sp, sc, soh };
  });

  // E8: the bar was 6 points of the ratio; the same resistance error is 6 / ratio^2 points of linear health
  // (d lin / d ratio = 1 / ratio^2), so the bar is restated at the same resistance, not loosened or tightened.
  it('every battery gets a rested headline whose error against the truth is under 6 ratio points (6 / ratio^2 linear), at any rating, capacity, chemistry or load', () => {
    for (const { sp, soh } of runs) {
      expect([sp.cca, soh.headlineSet]).toEqual([sp.cca, 'rested']);
      expect([sp.cca, Math.abs(soh.soh - lin(sp.soh)) < 0.06 / (sp.soh * sp.soh)]).toEqual([sp.cca, true]);
    }
  });

  // E8: on the rated basis the batteries under about 70 % linear (ratios 0.7, 0.62, 0.55 and 0.75) are now
  // WITHHELD - the range is wider than the Rough bar - so the interval is checked on the two that are published.
  it('the full interval (precision, derate, temperature curve) contains the truth on every published figure; the band never contradicts it', () => {
    expect(runs.map(({ soh }) => soh.q!.tier)).toEqual(['rough', 'withheld', 'withheld', 'rough', 'withheld', 'withheld']);
    for (const { sp, soh } of runs) {
      if (soh.q!.tier !== 'withheld') expect([sp.cca, soh.q!.lo! <= lin(sp.soh) * 100 && lin(sp.soh) * 100 <= soh.q!.hi!]).toEqual([sp.cca, true]);
      if (sp.soh < 0.65 * 0.94) expect([sp.cca, ['replace', 'threshold']]).toEqual([sp.cca, expect.arrayContaining([soh.band])]);
      if (sp.soh > 0.8 * 1.06) expect([sp.cca, ['good', 'watch']]).toEqual([sp.cca, expect.arrayContaining([soh.band])]);
    }
  });

  it('outside the validated box every synthetic figure is capped Rough (C11: CCA, Ah, chemistry and device as observed)', () => {
    // E8: Rough, or withheld where the linear range is past the Rough bar (never better).
    for (const { sp, soh } of runs) {
      expect([sp.cca, soh.q!.caps.includes('outside-validated-domain')]).toEqual([sp.cca, true]);
      expect(['rough', 'withheld']).toContain(soh.q!.tier);
    }
  });

  it('the headline uses rested starts only, and every one is a true 8 h rest', () => {
    for (const { sc, soh } of runs) {
      const truthH = new Map(sc.truth.cranks.map((t) => [t.seq, t.hSinceEngine]));
      expect(soh.subsets.rested.seqs.every((q) => truthH.get(q)! >= 8)).toBe(true);
    }
  });
});

describe('real cranks of both boards (IN-SAMPLE REGRESSION PINS)', () => {
  const fx = loadFixture('441d644f733a_20260929_20261020');
  const f2 = loadFixture('441d644f7402_20260925_20261002');
  const vs = crankVerdicts(fx);
  const v2 = crankVerdicts(f2);

  it('C3 on all 105 records: the gate\'s charge never exceeds the batch-1 gate\'s, and no crank is newly admitted', () => {
    let n = 0;
    for (const [fixture, verdicts] of [[fx, vs], [f2, v2]] as const) {
      const anchors = crankAnchorsOf(fixture);
      const chem = fixture.header.battery.chemistry as Chemistry;
      for (const v of verdicts) {
        if (v.app.tempC == null || !Number.isFinite(v.app.tempC)) continue;
        const old = socFromOcv(Math.max(restedVoltsBefore(anchors, v.t) ?? -Infinity, v.app.vRest), chem, v.app.tempC);
        const now = sohSocGate(v.app, chem, restedAnchorBefore(anchors, v.t)).soc!;
        expect([v.seq, now <= old + 1e-12]).toEqual([v.seq, true]);
        if (!v.refusal) expect([v.seq, old >= 0.70]).toEqual([v.seq, true]);
        n++;
      }
    }
    expect(n).toBe(104); // 105 records, one with no temperature
  });

  it('baselineFromCranks gives none for 733a: its earliest rested starts span segments A and B', () => {
    const marked = vs.map((v) => v.app);
    expect(baselineFromCranks(marked, Chemistry.Flooded, 5, 5, crankAnchorsOf(fx))).toBeNull();
    // The earliest admitted rested starts: #9 (rev 1) then #21, #23, #29, #35 (rev 2).
    const rested = vs.filter((v) => !v.refusal && v.app.restClass === 'rested').slice(0, 5);
    expect(rested.map((v) => [v.seq, v.app.captureRev])).toEqual([[9, 1], [21, 2], [23, 2], [29, 2], [35, 2]]);
  });

  it('cross-board: the Falcon is refused at every record (no band, no baseline, no provisional figure)', () => {
    expect(v2.filter((v) => !v.refusal)).toEqual([]);
    const input = { cranks: v2.map((v) => v.app).reverse(), ratedCca: 640, chemistry: Chemistry.Flooded, restedOcv: crankAnchorsOf(f2) };
    const s = computeSoh(input);
    expect([s.band, s.cranksUsable]).toEqual(['unknown', 0]);
    expect(baselineFromCranks(input.cranks, Chemistry.Flooded, 5, 5, input.restedOcv)).toBeNull();
  });

  it('733a\'s refusals are the plan\'s: no crank refused as too cold or implausible; #71 the one new below-gate refusal', () => {
    expect(vs.filter((v) => v.refusal?.reason === 'too-cold' || v.refusal?.reason === 'temp-implausible')).toEqual([]);
    const c71 = vs.find((v) => v.seq === 71)!;
    expect(c71.refusal).toEqual({ reason: 'below-soc-gate', socPct: 61 });
    // Its anchor: 12.454 V at 22.1 °C, 7.0 h into its rest; less settlingBoundV(7.0 h) = 124 mV.
    const a = restedAnchorBefore(crankAnchorsOf(fx), c71.t)!;
    expect([+a.volts.toFixed(3), +a.tempC!.toFixed(2), +(a.clockS! / 3600).toFixed(2)]).toEqual([12.454, 22.13, 7.03]);
    expect(measurementRefusal({ ...(c71.app as CrankEvent) }, Chemistry.Flooded, a)?.reason).toBe('below-soc-gate');
    expect(sohFromResistance(1, 1)).toBe(1);
  });
});
