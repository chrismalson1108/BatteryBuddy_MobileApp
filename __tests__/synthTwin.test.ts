/**
 * The synthetic battery and vehicle generator (plan B2.3, PRE-10): its refusals, its determinism, the
 * separation of its hidden truths from what an estimator sees (plan 14.1 C13), its provenance pins against
 * the real 733a fixture, and the synthetic 733a twin's acceptance.
 *
 * LABELS. Every pin against the real fixture here is an IN-SAMPLE REGRESSION PIN: it guards the generator's
 * empirical tables and the twin metric code against drift. None is an accuracy figure. Every twin figure is
 * "synthetic, model-conditional": it says the generator reproduces 733a's statistics under its own models,
 * nothing about any real battery. The twin's relaxation shapes are FITTED on the same 13 rests the slide
 * is compared with, so that comparison checks the generator's plumbing, not its predictive power.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CFlag, CFLAG_CAPTURE_REV_MASK, CFLAG_CAPTURE_REV_SHIFT, Chemistry } from '../src/device/contract';
import { ocvFromSoc } from '../src/domain/chemistry';
import { parkedPeriods } from '../src/domain/restReadings';
import { cdrTempFactor } from '../src/domain/sohEstimation';
import { fixtureNames, keptSamples, loadFixture } from '../test-support/backtest/load';
import type { Fixture } from '../test-support/backtest/types';
import { DQ_BITS } from '../test-support/backtest/types';
import {
  capacityFactor, curveFactor, makeBattery, monthsToCondemn, ocvEqV, sohAt, CURVE_VARIANTS,
} from '../test-support/synth/battery';
import { FAULT_KINDS, type FaultSpec } from '../test-support/synth/faults';
import { CRANK_NOISE, drawOffset, logTemp, makeRng, mulberry32, OFFSET_FITS, subSeed } from '../test-support/synth/noise';
import { excessAt12V, fitRelaxation, relaxShapeV, RELAX_733A, RELAX_ANCHOR_S } from '../test-support/synth/relax';
import {
  asFixture, DEFAULT_START_S, makeScenario, makeTwin733a, SYNTH_LABEL, TWIN_733A, type Scenario,
} from '../test-support/synth/scenario';
import { OCTOBER_NORTH_TEXAS, type Climate } from '../test-support/synth/thermal';
import * as M from '../test-support/synth/twinMetrics';
import {
  ADC_CLIP_A, CRANK_MAX_REST_V, CRANK_MIN_AMPS, CRANK_VMIN_GATE_V, crankGate, profileOf, starterCurrentA, starterLoad, starterPeakA, STARTER_CLIP_A, STARTER_REF, VEHICLE_PROFILES, type VehicleProfileId,
} from '../test-support/synth/vehicle';

const ROOT = path.resolve(__dirname, '..');
const SYNTH_DIR = path.join(ROOT, 'test-support', 'synth');
const REAL = fixtureNames().find((n) => n.includes('441d644f733a'));
if (!REAL) throw new Error('the 733a fixture is not in MANIFEST.json');

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

const shortScenario = (seed: number, faults?: FaultSpec[]): Scenario => makeTwin733a(seed, { days: 3, faults });

/* ======================================================================== */

describe('C13: the hidden truths never reach what an estimator sees', () => {
  /**
   * An import specifier, not any mention: a comment that NAMES test-support (src/domain/ocvFit.ts says which
   * harness file imports its constants) is not an import. Static imports and re-exports (`from '...'`, also
   * across line breaks), side-effect imports (`import '...'`), require(), dynamic import() and jest.mock(),
   * with or without whitespace before the parenthesis.
   */
  const IMPORTS_TEST_SUPPORT = /(?:\bfrom\s*|\bimport\s*|\brequire\s*\(\s*|\bimport\s*\(\s*|\bjest\.(?:mock|requireActual|doMock)\s*\(\s*)['"`][^'"`]*test-support/;

  it('nothing in src/ imports test-support', () => {
    const offenders = walk(path.join(ROOT, 'src')).filter((f) => IMPORTS_TEST_SUPPORT.test(fs.readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('the import scan catches every import form, and only imports', () => {
    for (const src of [
      "import { x } from '../../test-support/synth/battery';",
      'import type { T } from "../test-support/backtest/types";',
      "export * from '../test-support/synth/noise';",
      "import {\n  a,\n  b,\n} from\n  '../test-support/synth/scenario';",
      "import '../test-support/synth/faults';",
      "const m = require( '../test-support/synth/relax');",
      "const m = await import('../test-support/synth/vehicle');",
      "jest.mock('../test-support/synth/thermal');",
      'const m = require ("../test-support/x");',
      'const m = await import ("../test-support/x");',
      "jest.requireActual ('../test-support/synth/noise');",
    ]) expect({ src, hit: IMPORTS_TEST_SUPPORT.test(src) }).toEqual({ src, hit: true });
    for (const src of [
      '// test-support/backtest/truth.ts imports these',
      ' * the harness in test-support/backtest reads this constant',
      "const label = 'see test-support for the harness';",
    ]) expect({ src, hit: IMPORTS_TEST_SUPPORT.test(src) }).toEqual({ src, hit: false });
    // src/domain/ocvFit.ts (owned by B1.7/B3.1) names test-support in a comment today. If it still does, the
    // scan must not flag it; if that comment is reworded or removed, there is nothing to check here.
    const ocvFit = fs.readFileSync(path.join(ROOT, 'src', 'domain', 'ocvFit.ts'), 'utf8');
    if (/test-support/.test(ocvFit)) expect(IMPORTS_TEST_SUPPORT.test(ocvFit)).toBe(false);
  });

  it('the generator never writes a file (so never into __tests__/fixtures)', () => {
    const files = walk(SYNTH_DIR);
    expect(files.length).toBeGreaterThanOrEqual(8);
    for (const f of files) {
      const src = fs.readFileSync(f, 'utf8');
      expect({ f, hit: /\bwriteFile|appendFile|createWriteStream|mkdirSync|from 'fs'|require\('fs'\)|rmSync|unlink/.exec(src)?.[0] ?? null })
        .toEqual({ f, hit: null });
    }
  });

  const sc = shortScenario(7);
  const json = JSON.stringify(sc.fixture);

  it('the fixture carries none of the truth keys', () => {
    for (const key of ['r25TrueOhm', 'derateTrue', 'sohTrue', 'capFactorTrue', 'curveVariant', 'kTrueVPerC', 'rSocGain',
      'etaChargeTrue', 'rGrowthPerMonth', 'rNewTrueOhm', 'hoodCoupling', 'batteryTauS', 'interceptA', 'slopeAPerC',
      'relax', 'soak', 'tBattC', 'ocvEqV', 'vTrueV', 'offsetA', 'rMeasOhm', 'rTrueOhm', 'condition', 'repeatability',
      'rest8hBoard', 'offsetZero', 'thermalBounds', 'hoodCouplingCap', 'stratum', 'r_step', 'rStep', 'rLoadOhm',
      'unrecordedCranks', 'crankNoise', 'soakedStep', 'conditionSd', 'vRestV', 'vMinV']) {
      expect({ key, inFixture: json.includes(`"${key}"`) }).toEqual({ key, inFixture: false });
    }
  });

  it('the fixture carries none of the truth values', () => {
    const t = sc.truth;
    for (const v of [t.battery.r25TrueOhm, t.battery.rNewTrueOhm, t.offset.interceptA, t.offset.slopeAPerC, t.thermal.batteryTauS]) {
      expect(json.includes(String(v))).toBe(false);
    }
  });

  it('the battery header is the label and nothing else', () => {
    expect(Object.keys(sc.fixture.header.battery).sort()).toEqual(['chemistry', 'id', 'installed_at', 'rated_ah', 'rated_cca']);
    expect(sc.fixture.header.battery).toMatchObject({ chemistry: Chemistry.Flooded, rated_cca: 640, rated_ah: 50 });
  });

  it('is labelled synthetic, model-conditional, and its source is "synth", never a real pull', () => {
    expect(SYNTH_LABEL).toBe('synthetic, model-conditional');
    expect(sc.fixture.header.source).toBe('synth');
    expect(sc.fixture.synthetic.label).toBe(SYNTH_LABEL);
    expect(sc.truth.label).toBe(SYNTH_LABEL);
    expect(sc.fixture.header.units.synthetic).toContain(SYNTH_LABEL);
    expect(sc.fixture.header.device.startsWith('synth-')).toBe(true);
    // asFixture changes the static type only.
    const f: Fixture = asFixture(sc.fixture);
    expect(f).toBe(sc.fixture as unknown);
  });
});

/* ======================================================================== */

describe('determinism', () => {
  it('mulberry32 matches the reference stream', () => {
    const u = mulberry32(1);
    expect([u(), u(), u()]).toEqual([0.6270739405881613, 0.002735721180215478, 0.5274470399599522]);
    expect(mulberry32(0)()).toBe(0.26642920868471265);
  });

  it('sub-seeds are stable and distinct', () => {
    expect(subSeed(1, 'battery')).toBe(subSeed(1, 'battery'));
    expect(subSeed(1, 'battery')).not.toBe(subSeed(1, 'thermal'));
    expect(subSeed(1, 'battery')).not.toBe(subSeed(2, 'battery'));
    expect(() => makeRng(1.5)).toThrow(RangeError);
  });

  it('the same seed gives the same bytes; another seed does not', () => {
    const a = shortScenario(42);
    const b = shortScenario(42);
    const c = shortScenario(43);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a.fixture.header.sha256_rows).toBe(b.fixture.header.sha256_rows);
    expect(c.fixture.header.sha256_rows).not.toBe(a.fixture.header.sha256_rows);
  });
});

/* ======================================================================== */

describe('refusals (plan B2.3)', () => {
  const base = { cca: 640, ah: 50, chem: Chemistry.Flooded, seed: 1 };

  it('no CCA/Ah ratio outside 3-28', () => {
    expect(() => makeBattery({ ...base, cca: 140, ah: 50 })).toThrow(/ratio/);   // 2.8
    expect(() => makeBattery({ ...base, cca: 1450, ah: 50 })).toThrow(/ratio/);  // 29
    expect(() => makeBattery({ ...base, cca: 150, ah: 50 })).not.toThrow();      // 3
    expect(() => makeBattery({ ...base, cca: 1400, ah: 50 })).not.toThrow();     // 28
  });

  it('in-box truths stay in their boxes; the out-of-box stratum is explicit', () => {
    expect(() => makeBattery({ ...base, derateTrue: 0.30 })).toThrow(RangeError);
    expect(() => makeBattery({ ...base, kTrue: 5 })).toThrow(RangeError);
    expect(() => makeBattery({ ...base, chem: 7 as Chemistry })).toThrow(RangeError);
    const out = makeBattery({ ...base, stratum: 'out-of-box' });
    expect([0.30, 0.55]).toContain(out.truth.derateTrue);
    expect(out.truth.kTrueVPerC).toBeGreaterThanOrEqual(0.0043);
    expect(out.truth.kTrueVPerC).toBeLessThanOrEqual(0.006);
    expect(out.truth.stratum).toBe('out-of-box');
  });

  it("the 'out-of-box' label is enforced: in-box truths under it are refused", () => {
    const out = { ...base, stratum: 'out-of-box' as const };
    expect(() => makeBattery({ ...out, derateTrue: 0.42 })).toThrow(/not an out-of-box derate/);
    expect(() => makeBattery({ ...out, derateTrue: 0.35 })).toThrow(/not an out-of-box derate/);
    expect(() => makeBattery({ ...out, kTrue: 1.3 })).toThrow(RangeError);
    expect(() => makeBattery({ ...out, kTrue: 6.5 })).toThrow(RangeError);
    expect(makeBattery({ ...out, derateTrue: 0.55, kTrue: 4.3 }).truth).toMatchObject({ derateTrue: 0.55, kTrueVPerC: 0.0043 });
    expect(() => makeBattery({ ...base, stratum: 'sideways' as 'in-box' })).toThrow(/stratum/);
  });

  it('the scenario records its C13 stratum: out-of-box if ANY knob is', () => {
    const run = (o: Partial<Scenario['truth']['stratum']> & { battery?: 'in-box' | 'out-of-box' }) => makeScenario({
      battery: makeBattery({ ...base, stratum: o.battery ?? 'in-box' }), vehicle: 'quiet', climate: OCTOBER_NORTH_TEXAS,
      days: 1, drivesPerDay: 1, seed: 1, relaxTauScale: o.relaxTauScale,
      offset: { kind: 'unzeroed', fit: '733a', slopeScale: o.offsetSlopeScale },
    }).truth.stratum;
    expect(run({})).toEqual({ label: 'in-box', battery: 'in-box', offsetSlopeScale: 1, relaxTauScale: 1 });
    expect(run({ battery: 'out-of-box' }).label).toBe('out-of-box');
    expect(run({ offsetSlopeScale: 1.5 })).toEqual({ label: 'out-of-box', battery: 'in-box', offsetSlopeScale: 1.5, relaxTauScale: 1 });
    expect(run({ relaxTauScale: 2 })).toEqual({ label: 'out-of-box', battery: 'in-box', offsetSlopeScale: 1, relaxTauScale: 2 });
  });

  it('no temperature outside -30..70 °C (climate and battery)', () => {
    const b = makeBattery(base);
    const run = (climate: Climate) => makeScenario({ battery: b, vehicle: 'quiet', climate, days: 1, drivesPerDay: 1, seed: 1 });
    expect(() => run({ ...OCTOBER_NORTH_TEXAS, minC: -35, front: null })).toThrow(/outside -30\.\.70/);
    expect(() => run({ ...OCTOBER_NORTH_TEXAS, minC: 65, ampC: 10, front: null })).toThrow(/outside -30\.\.70/);
    // Inside the climate box but past 70 °C once the day-to-day level is added: refused before generating.
    expect(() => run({ ...OCTOBER_NORTH_TEXAS, minC: 58, ampC: 12, dailyJitterC: 0, front: { day: 0, dropC: -3 } }))
      .toThrow(/outside -30\.\.70 °C: refused before generating/);
  });

  it('temperature refusals come BEFORE generating, never mid-run, and the pre-flight bound holds', () => {
    // The plan's hottest grid point with the generator's own hottest defaults (the review's case: 12 of 20
    // seeds used to throw mid-generation at battery 70.0 °C or board 95.0 °C).
    const hot: Climate = { label: 'hot grid', minC: 30, ampC: 15, tzOffsetH: -5, dailyJitterC: 3, front: null };
    let admitted = 0, refused = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const b = makeBattery({ ...base, seed });
      let sc: Scenario | null = null;
      try {
        sc = makeScenario({ battery: b, vehicle: 'camry', climate: hot, days: 7, drivesPerDay: 8, seed, thermal: { batteryTauS: 2 * 3600 } });
      } catch (e) {
        // Any refusal must be the up-front one.
        expect(String(e)).toMatch(/refused before generating/);
        refused++;
        continue;
      }
      admitted++;
      const t = sc.truth;
      const gen = t.samples.generated.map((g, k) => (g ? k : -1)).filter((k) => k >= 0);
      const maxOf = (xs: number[]) => gen.reduce((m, k) => Math.max(m, xs[k]), -Infinity);
      expect(maxOf(t.samples.tBoardC)).toBeLessThanOrEqual(t.thermalBounds.boardMaxC);
      expect(maxOf(t.samples.tBattC)).toBeLessThanOrEqual(t.thermalBounds.batteryMaxC);
      expect(maxOf(t.samples.ambientC)).toBeLessThanOrEqual(t.thermalBounds.ambientMaxC);
      expect(t.thermalBounds.batteryMaxC).toBeLessThanOrEqual(70);
      expect(t.thermal.hoodCoupling).toBeLessThanOrEqual(t.thermal.hoodCouplingCap);
    }
    expect(admitted + refused).toBe(12);
    expect(admitted).toBeGreaterThan(0);
    // An explicit coupling the bound cannot admit is refused up front too.
    const b = makeBattery(base);
    expect(() => makeScenario({ battery: b, vehicle: 'camry', climate: hot, days: 7, drivesPerDay: 8, seed: 3, thermal: { batteryTauS: 7200, hoodCoupling: 1 } }))
      .toThrow(/refused before generating/);
  });

  it('the pre-flight bound is tight on an ordinary scenario (within 1 °C of the board maximum)', () => {
    const sc = makeTwin733a(2);
    const t = sc.truth;
    const maxBoard = t.samples.tBoardC.reduce((m, x) => (Number.isFinite(x) ? Math.max(m, x) : m), -Infinity);
    expect(maxBoard).toBeLessThanOrEqual(t.thermalBounds.boardMaxC);
    expect(t.thermalBounds.boardMaxC - maxBoard).toBeLessThan(1);
  });

  it('refuses bad scenario sizes', () => {
    const b = makeBattery(base);
    expect(() => makeScenario({ battery: b, vehicle: 'quiet', climate: OCTOBER_NORTH_TEXAS, days: 0, drivesPerDay: 1, seed: 1 })).toThrow(RangeError);
    expect(() => makeScenario({ battery: b, vehicle: 'quiet', climate: OCTOBER_NORTH_TEXAS, days: 63, drivesPerDay: 1, seed: 1 })).toThrow(RangeError);
    expect(() => makeScenario({ battery: b, vehicle: 'quiet', climate: OCTOBER_NORTH_TEXAS, days: 1, drivesPerDay: 13, seed: 1 })).toThrow(RangeError);
    expect(() => makeScenario({ battery: b, vehicle: 'quiet', climate: OCTOBER_NORTH_TEXAS, days: 1, drivesPerDay: 1, seed: 1, startEpochS: 1000 })).toThrow(RangeError);
  });
});

/* ======================================================================== */

describe('battery physics: the sources the generator cites', () => {
  it('R25_true = 2.268 × (derate / 0.42) / CCA / SoH', () => {
    const b = makeBattery({ cca: 600, ah: 60, chem: Chemistry.AGM, seed: 3, derateTrue: 0.35, sohTrue: 0.8 });
    expect(b.truth.r25TrueOhm).toBeCloseTo((2.268 * (0.35 / 0.42)) / 600 / 0.8, 12);
    expect(sohAt(b, 0)).toBeCloseTo(0.8, 12);
  });

  it("the 'cdr' variant is the CDR curve the app uses; the others scale only its 0-25 °C slope", () => {
    for (let T = -30; T <= 70; T += 2.5) expect(curveFactor('cdr', T)).toBeCloseTo(cdrTempFactor(T), 12);
    expect(curveFactor('cdr-0to25x0.5', 0)).toBeCloseTo(1.10, 12);
    expect(curveFactor('cdr-0to25x1.5', 0)).toBeCloseTo(1.30, 12);
    for (const v of CURVE_VARIANTS) {
      expect(curveFactor(v, 25)).toBeCloseTo(1, 12);
      expect(curveFactor(v, 40)).toBeCloseTo(cdrTempFactor(40), 12);
      expect(curveFactor(v, -20) - curveFactor(v, 0)).toBeCloseTo(0.35, 12);
    }
  });

  it('capacityFactor carries the firmware Soc.h knots', () => {
    expect([capacityFactor(-25), capacityFactor(-20), capacityFactor(0), capacityFactor(25), capacityFactor(40), capacityFactor(50)])
      .toEqual([0.60, 0.60, 0.80, 1.00, 1.02, 1.02]);
  });

  const fwCandidates = [process.env.BB_FIRMWARE_DIR, path.join(os.homedir(), 'Documents', 'Senior-Design-2336-BatteryBuddy'),
    path.join(os.homedir(), 'repos', 'battery-buddy', 'firmware')].filter((p): p is string => !!p);
  const socH = fwCandidates.map((d) => path.join(d, 'src', 'Soc.h')).find((p) => fs.existsSync(p));
  (socH ? it : it.skip)('capacityFactor equals the firmware source, where the firmware checkout exists', () => {
    const src = fs.readFileSync(socH as string, 'utf8');
    const body = src.slice(src.indexOf('inline float capacityFactor'), src.indexOf('inline float fullChargeAsFromAh'));
    const nums = [...body.matchAll(/(-?\d+\.\d+)f/g)].map((m) => Number(m[1]));
    // -20 0.60 | -20 0.60 -20 0.80 0.60 20 | 0 0.80 0 1.00 0.80 25 | 25 1.00 25 1.02 1.00 15 | 1.02
    expect(nums).toEqual([-20, 0.6, 0, 0.6, -20, 0.8, 0.6, 20, 25, 0.8, 0, 1, 0.8, 25, 40, 1, 25, 1.02, 1, 15, 1.02]);
  });

  it('OCV_eq is the app table at 25 °C plus the battery\'s own K', () => {
    for (const chem of [Chemistry.Flooded, Chemistry.AGM, Chemistry.EFB, Chemistry.Gel]) {
      const b0 = makeBattery({ cca: 600, ah: 60, chem, seed: 1, kTrue: 0 });
      const b4 = makeBattery({ cca: 600, ah: 60, chem, seed: 1, kTrue: 4 });
      for (const soc of [0, 0.1, 0.5, 0.83, 1]) {
        expect(ocvEqV(b0, soc, 25)).toBeCloseTo(ocvFromSoc(soc, chem, 25), 12);
        expect(ocvEqV(b4, soc, 5) - ocvEqV(b4, soc, 25)).toBeCloseTo(-0.08, 12);
      }
    }
  });

  it('months to the condemn line follow the ageing law', () => {
    const b = makeBattery({ cca: 600, ah: 60, chem: Chemistry.Flooded, seed: 1, sohTrue: 0.8, rGrowthPerMonth: 0.02 });
    expect(monthsToCondemn(b, 0.65)).toBeCloseTo(Math.log(0.8 / 0.65) / Math.log(1.02), 10);
    expect(monthsToCondemn(makeBattery({ cca: 600, ah: 60, chem: Chemistry.Flooded, seed: 1, sohTrue: 0.8 }), 0.65)).toBeNull();
  });
});

/* ======================================================================== */

describe('noise and vehicle sources', () => {
  it('the crank condition term is an ASSUMPTION tuned to the plan\'s pooled 2.6 % target (not a derivation)', () => {
    const p = 19 / 84;
    expect(CRANK_NOISE.conditionSd).toBeCloseTo(Math.sqrt(0.0236 ** 2 - p * (1 - p) * 0.048 ** 2), 12);
    expect(CRANK_NOISE.conditionSd).toBeCloseTo(0.0124, 4);
    expect(CRANK_NOISE.conditionSdProvenance).toMatch(/^ASSUMPTION: tuned/);
    // Repeatability, condition and the soaked mix together give the plan's sqrt(1.22² + 2.36²) = 2.66 %. On
    // 733a the 2.61 % this matches is POOLED ACROSS CAPTURE REVISIONS (the 0.29 step is in it); the soaked
    // mix stands in for that step here. The real within-revision CVs are pinned below (1.45/1.80/2.10 %).
    const total = Math.sqrt(CRANK_NOISE.repeatabilitySd ** 2 + CRANK_NOISE.conditionSd ** 2 + p * (1 - p) * CRANK_NOISE.soakedStep ** 2);
    expect(total).toBeCloseTo(Math.sqrt(0.0122 ** 2 + 0.0236 ** 2), 12);
  });

  it('offsets are drawn from the real fits, inside their slope intervals (C13)', () => {
    const rng = makeRng(5);
    for (let k = 0; k < 200; k++) {
      const fit = k % 2 ? '733a' : 'falcon';
      const o = drawOffset({ kind: 'unzeroed', fit }, rng);
      const f = OFFSET_FITS[fit];
      expect(o.slopeAPerC * 1000).toBeGreaterThanOrEqual(f.slopeCi[0]);
      expect(o.slopeAPerC * 1000).toBeLessThanOrEqual(f.slopeCi[1]);
      // The zero crossing is the fit's.
      expect(-o.interceptA / o.slopeAPerC).toBeCloseTo(-f.aMa / f.bMaPerC, 9);
    }
    const out = drawOffset({ kind: 'unzeroed', fit: '733a', slopeScale: 1.5 }, makeRng(6));
    expect(out.slopeAPerC * 1000).toBeGreaterThanOrEqual(1.5 * OFFSET_FITS['733a'].slopeCi[0]);
    const itc = drawOffset({ kind: 'zeroed', fit: '733a', zeroTempC: 25, itc: true }, makeRng(7));
    expect(itc.slopeAPerC * 1000).toBeLessThanOrEqual(0.2 * OFFSET_FITS['733a'].slopeCi[1] + 1e-9);
  });

  it('temperatures are logged the way the firmware rounds them', () => {
    expect(logTemp(19.625)).toBe(19.63);
    expect(logTemp(-5.125)).toBe(-5.13);
    expect(logTemp(40.3)).toBe(40.31);
  });

  it('starter current: the plan formula holds at the reference battery, where the Camry lands in its measured 795-902 A', () => {
    const rng = makeRng(9);
    const camry = profileOf('camry');
    for (let k = 0; k < 500; k++) {
      const a = starterPeakA(camry, rng);
      expect(a).toBeGreaterThanOrEqual(794.7);
      expect(a).toBeLessThanOrEqual(901.9);
    }
    expect(starterPeakA({ ...camry, displacementL: 5.7 }, rng)).toBe(1200);
    // The starter is a load calibrated to that formula: at the reference battery it draws exactly I_ref, and
    // v_min / I = R_load sits in 8.73-10.62 mOhm for the Camry.
    const r2 = makeRng(10);
    for (let k = 0; k < 500; k++) {
      const { iRefA, rLoadOhm } = starterLoad(camry, r2);
      expect(starterCurrentA(rLoadOhm, STARTER_REF.vRestV, STARTER_REF.rBattOhm)).toBeCloseTo(iRefA, 9);
      expect(rLoadOhm).toBeGreaterThanOrEqual(STARTER_REF.vRestV / 901.95 - STARTER_REF.rBattOhm);
      expect(rLoadOhm).toBeLessThanOrEqual(STARTER_REF.vRestV / 794.65 - STARTER_REF.rBattOhm);
    }
    // The I_ref cap keeps R_load positive for any displacement.
    expect(starterLoad({ ...camry, displacementL: 10 }, r2).rLoadOhm).toBeCloseTo(STARTER_REF.vRestV / 1200 - STARTER_REF.rBattOhm, 12);
    expect(() => starterCurrentA(0, 12.6, 0.005)).toThrow(RangeError);
  });

  it('the starter reference is 733a\'s, and its load band holds both real vehicles (IN-SAMPLE PIN; the Falcon a magnitude check)', () => {
    const real = loadFixture(REAL).cranks.filter((c) => (c.iAtVmin as number) < -50);
    expect(real.length).toBe(89);
    const medianOf = (xs: number[]) => { const q = [...xs].sort((a, b) => a - b); return q.length % 2 ? q[(q.length - 1) / 2] : (q[q.length / 2 - 1] + q[q.length / 2]) / 2; };
    expect(medianOf(real.map((c) => c.vRest))).toBeCloseTo(STARTER_REF.vRestV, 3);
    expect(medianOf(real.map((c) => (c.vRest - c.vMin) / -(c.iAtVmin as number)))).toBeCloseTo(STARTER_REF.rBattOhm, 6);
    // 733a's measured v_min / I (its starter circuit) lies inside the Camry's R_load band.
    const load = real.map((c) => c.vMin / -(c.iAtVmin as number));
    expect(Math.min(...load)).toBeGreaterThanOrEqual(STARTER_REF.vRestV / 901.95 - STARTER_REF.rBattOhm);
    expect(Math.max(...load)).toBeLessThanOrEqual(STARTER_REF.vRestV / 794.65 - STARTER_REF.rBattOhm);
    expect([Math.min(...load), Math.max(...load)].map((x) => Math.round(x * 1e5) / 1e5)).toEqual([0.00893, 0.01018]);
    // The Falcon (7402, dataset crank_events.json, 3 starts, displacement not recorded): 570-606 A at 9.3 mOhm,
    // v_min / I 10.85-11.60 mOhm, inside the hull of the profiles' bands (2.5 L 8.73-10.62, 2.0 L 12.24-14.60).
    const twoL = [STARTER_REF.vRestV / (2 * 340 * 1.061) - STARTER_REF.rBattOhm, STARTER_REF.vRestV / (2 * 340 * 0.935) - STARTER_REF.rBattOhm];
    expect(twoL.map((x) => Math.round(x * 1e5) / 1e5)).toEqual([0.01224, 0.0146]);
    for (const x of [0.01085, 0.0116]) { expect(x).toBeGreaterThan(STARTER_REF.vRestV / 901.95 - STARTER_REF.rBattOhm); expect(x).toBeLessThan(twoL[1]); }
  });

  it("the profiles: 'smart-alt' runs below the app's 13.2 V engine threshold, 'chatty' wakes every 2 h", () => {
    expect(VEHICLE_PROFILES['smart-alt'].altV[1]).toBeLessThan(13.2);
    const w = VEHICLE_PROFILES.chatty.wakes(makeRng(1));
    expect(w.slice(0, 3).map((x) => [x.startS, x.durS, x.peakA])).toEqual([[7200, 180, 1], [14400, 180, 1], [21600, 180, 1]]);
    expect(VEHICLE_PROFILES.quiet.wakes(makeRng(1))).toEqual([]);
  });
});

/* ======================================================================== */

describe('scenario output', () => {
  const sc = makeTwin733a(3);
  const fx = sc.fixture;

  it('is Fixture-shaped, time-ordered, with truth aligned row by row', () => {
    expect(fx.samples.length).toBeGreaterThan(50000);
    expect(sc.truth.samples.soc.length).toBe(fx.samples.length);
    for (let k = 1; k < fx.samples.length; k++) expect(fx.samples[k].epoch_s).toBeGreaterThan(fx.samples[k - 1].epoch_s);
    expect(fx.samples[0].epoch_s).toBeGreaterThanOrEqual(DEFAULT_START_S);
    expect(fx.header.period).toEqual({ from_s: DEFAULT_START_S, to_s: DEFAULT_START_S + 21 * 86400 });
    expect(fx.cranks.length).toBe(sc.truth.cranks.length);
    expect(sc.truth.samples.soc.every((s) => s >= 0 && s <= 1)).toBe(true);
  });

  it('cranks: v_min = v_rest − |I| × R, and the record carries the board temperature', () => {
    for (const [k, c] of fx.cranks.entries()) {
      const t = sc.truth.cranks[k];
      expect(t.clipped).toBe(false);   // the twin's ~770-920 A is well under the 1,200 A full scale
      expect(M.appR(c as unknown as M.MetricCrank)).toBeCloseTo(t.rMeasOhm, 6);
      expect(c.tempC).toBe(logTemp(t.tBoardC));
      expect(c.flags & CFlag.TEMP_VALID).toBe(CFlag.TEMP_VALID);
    }
  });

  it('the app\'s own parkedPeriods sees engine-bounded rests with the 10 s stop gap', () => {
    const periods = parkedPeriods(keptSamples(asFixture(fx)).map((s) => ({ epoch_s: s.epoch_s, volts: s.volts ?? NaN, amps: s.amps ?? NaN, temp_c: s.temp_c })));
    expect(periods.filter((p) => p.engineOff).length).toBeGreaterThan(60);
    const rests = M.restsOf(fx.samples);
    expect(rests.filter((r) => r.primary).every((r) => (r.stopGapS as number) <= 10)).toBe(true);
  });

  it('has a 12-hour truth on every rest of 12 h or more', () => {
    const long = sc.truth.rests.filter((r) => r.endS - r.stopS >= 12 * 3600 + 60 && r.stopS >= DEFAULT_START_S);
    expect(long.length).toBeGreaterThan(5);
    for (const r of long) expect(r.v12TrueV).not.toBeNull();
  });

  it("'smart-alt' drives are not engine rows in the log, so the log's soaked flag can be wrong where the truth is not", () => {
    const b = makeBattery({ cca: 640, ah: 50, chem: Chemistry.Flooded, seed: 4 });
    const s = makeScenario({ battery: b, vehicle: 'smart-alt', climate: OCTOBER_NORTH_TEXAS, days: 4, drivesPerDay: 4, seed: 4 });
    expect(s.fixture.samples.every((r) => (r.volts as number) < 13.2)).toBe(true);
    // Past the first 31 h, so the 30 h look-back is fully logged.
    const restarts = s.truth.cranks.filter((c) => c.hSinceEngine < 1 && c.epochTrueS >= DEFAULT_START_S + 31 * 3600);
    expect(restarts.length).toBeGreaterThan(0);
    for (const c of restarts) {
      const ctx = s.fixture.cranks.find((x) => x.seq === c.seq)!.ctx;
      expect(ctx.hSinceEngine).toBeNull();
      expect(ctx.soaked).toBe(true);
    }
  });

  it('maxParkH: a car that never rests 8 h (plan B4.4\'s replay vehicle), with every other draw unchanged', () => {
    const b = makeBattery({ cca: 640, ah: 50, chem: Chemistry.Flooded, seed: 6 });
    const opts = { battery: b, vehicle: 'camry' as const, climate: OCTOBER_NORTH_TEXAS, days: 6, drivesPerDay: 4, seed: 6, firmware: '0.34.0' };
    const free = makeScenario(opts);
    const busy = makeScenario({ ...opts, maxParkH: 7 });
    // Default schedules always leave an overnight park of 8.8 h or more.
    expect(free.truth.cranks.some((c) => c.hSinceEngine >= 8.8)).toBe(true);
    // Every park, the pre-roll one included, is 7 h or less; so no crank is rested 8 h, by truth or by the board.
    expect(busy.truth.cranks.length).toBeGreaterThan(free.truth.cranks.length);
    expect(busy.truth.cranks.every((c) => c.hSinceEngine <= 7)).toBe(true);
    expect(busy.fixture.cranks.every((c) => (c.flags & CFlag.REST_8H) === 0 && c.ctx.rested8h !== true)).toBe(true);
    const lastEnd = busy.truth.drives[busy.truth.drives.length - 1].endS;
    expect(DEFAULT_START_S + 6 * 86400 - lastEnd).toBeLessThanOrEqual(7 * 3600);
    // The original drives are all still there: the insertions come from their own stream.
    for (const d of free.truth.drives) expect(busy.truth.drives.some((x) => x.startS === d.startS && x.endS === d.endS)).toBe(true);
    expect(() => makeScenario({ ...opts, maxParkH: 6 })).toThrow(/maxParkH/);
  });

  it('crankNoise overrides the soaked step and the condition sigma per scenario (B4.8 runs 0.8-1.5 % as well)', () => {
    const b = makeBattery({ cca: 640, ah: 50, chem: Chemistry.Flooded, seed: 9 });
    const opts = { battery: b, vehicle: 'camry' as const, climate: OCTOBER_NORTH_TEXAS, days: 6, drivesPerDay: 4, seed: 9 };
    const def = makeScenario(opts);
    const low = makeScenario({ ...opts, crankNoise: { soakedStep: 0.012, conditionSd: 0.008 } });
    expect(def.truth.crankNoise).toEqual({ repeatabilitySd: CRANK_NOISE.repeatabilitySd, conditionSd: CRANK_NOISE.conditionSd, soakedStep: 0.048, overridden: false });
    expect(low.truth.crankNoise).toEqual({ repeatabilitySd: CRANK_NOISE.repeatabilitySd, conditionSd: 0.008, soakedStep: 0.012, overridden: true });
    for (const s of [def, low]) {
      expect(s.truth.cranks.some((c) => c.soaked)).toBe(true);
      for (const c of s.truth.cranks) {
        expect(c.rMeasOhm).toBeCloseTo(c.rTrueOhm * (1 + c.repeatability) * (1 + c.condition) * (c.soaked ? 1 + s.truth.crankNoise.soakedStep : 1), 12);
      }
    }
    expect(() => makeScenario({ ...opts, crankNoise: { soakedStep: 0.2 } })).toThrow(/soakedStep/);
    expect(() => makeScenario({ ...opts, crankNoise: { conditionSd: -0.01 } })).toThrow(/conditionSd/);
  });

  it("REST_8H on 0.34.0+ is C16's firmware rule (crank end or a row above 13.2 V), not the ideal flag", () => {
    const b = makeBattery({ cca: 640, ah: 50, chem: Chemistry.Flooded, seed: 4 });
    const s = makeScenario({ battery: b, vehicle: 'smart-alt', climate: OCTOBER_NORTH_TEXAS, days: 4, drivesPerDay: 4, seed: 4, firmware: '0.34.0' });
    const tr = s.truth.cranks;
    // A smart-alternator restart never sees ENGINE_RUNNING, but the previous crank's end still counts: no
    // warm restart is stamped rested.
    const restarts = tr.filter((c) => c.hSinceEngine < 8);
    expect(restarts.length).toBeGreaterThan(0);
    for (const c of restarts) expect(s.fixture.cranks.find((x) => x.seq === c.seq)!.flags & CFlag.REST_8H).toBe(0);
    // Each stamp is 8 h or more after the previous crank's end (or the board's boot for the first).
    tr.forEach((c, k) => {
      const f = s.fixture.cranks.find((x) => x.seq === c.seq)!;
      expect((f.flags & CFlag.REST_8H) !== 0).toBe(c.rest8hBoard);
      if (k > 0 && c.rest8hBoard) expect(c.epochTrueS - tr[k - 1].epochTrueS).toBeGreaterThanOrEqual(8 * 3600);
    });
    expect(tr.some((c) => c.rest8hBoard)).toBe(true);
    // On 'camry' the alternator is above 13.2 V, so the board's reference is the drive's end: the stamp
    // agrees with the true time since the engine ran wherever that is clear of the 8 h line by a minute.
    const cam = makeTwin733a(5, { days: 6 });
    const camFw = makeScenario({
      battery: makeBattery({ cca: 640, ah: 50, chem: Chemistry.Flooded, seed: 5 }), vehicle: 'camry', climate: OCTOBER_NORTH_TEXAS,
      days: 6, drivesPerDay: 4, seed: 5, firmware: '0.34.0',
    });
    expect(cam.fixture.cranks.every((c) => (c.flags & CFlag.REST_8H) === 0)).toBe(true);   // 0.31.2 stamps nothing
    for (const c of camFw.truth.cranks.filter((x) => Math.abs(x.hSinceEngine - 8) > 1 / 60 && x.epochTrueS > DEFAULT_START_S + 8 * 3600)) {
      expect({ seq: c.seq, rest8h: c.rest8hBoard }).toEqual({ seq: c.seq, rest8h: c.hSinceEngine >= 8 });
    }
  });
});

/* ======================================================================== */

describe('starter physics across the universality grid (plan section 1: CCA 300-1000, cold to hot)', () => {
  // Default draws (SoH U(0.55, 1), derate U(0.35, 0.50)), every profile, three climates from a -20 °C to a
  // 30 °C daily minimum. Before the starter became a load, a 300 CCA battery in the 2.5 L profile at -20 °C
  // logged v_min below 0 V on 37 of 101 cranks.
  const climates: Climate[] = [
    { label: 'cold grid', minC: -20, ampC: 8, tzOffsetH: -5, dailyJitterC: 2, front: null },
    OCTOBER_NORTH_TEXAS,
    { label: 'hot grid', minC: 30, ampC: 15, tzOffsetH: -5, dailyJitterC: 2, front: null },
  ];
  const profiles = Object.keys(VEHICLE_PROFILES) as VehicleProfileId[];
  const cells: { cca: number; climate: string; vehicle: VehicleProfileId; sc: Scenario | null }[] = [];
  let seed = 100;
  for (const cca of [300, 400, 500, 650, 800, 1000]) {
    for (const climate of climates) {
      for (const vehicle of profiles) {
        seed += 1;
        let sc: Scenario | null = null;
        try {
          sc = makeScenario({ battery: makeBattery({ cca, ah: 50, chem: Chemistry.Flooded, seed }), vehicle, climate, days: 3, drivesPerDay: 4, seed });
        } catch (e) {
          if (!/refused before generating/.test(String(e))) throw e;
        }
        cells.push({ cca, climate: climate.label, vehicle, sc });
      }
    }
  }
  const admitted = cells.filter((c) => c.sc != null) as { cca: number; climate: string; vehicle: VehicleProfileId; sc: Scenario }[];

  it('every emitted crank is physical and passes the firmware\'s CrankGate: v_min above 0 V and at or above 4.0 V, v_rest at or below 13.0 V', () => {
    expect(admitted.length).toBeGreaterThanOrEqual(60);
    let n = 0;
    for (const { sc } of admitted) {
      for (const c of sc.fixture.cranks) {
        n++;
        expect(c.vMin).toBeGreaterThan(0);
        expect(c.vMin).toBeGreaterThanOrEqual(CRANK_VMIN_GATE_V);
        expect(c.vRest).toBeLessThanOrEqual(CRANK_MAX_REST_V);
        expect(c.iAtVmin).not.toBeNull();
        expect(crankGate(c.iAtVmin as number, c.vRest, c.vMin)).toBeNull();
      }
      for (const u of sc.truth.unrecordedCranks) {
        expect(u.reason).not.toBeNull();
        expect(crankGate(-u.iA, u.vRestV, u.vMinV)).toBe(u.reason);
        if (u.reason === 'vmin-below-firmware-gate') expect(u.vMinV).toBeLessThan(CRANK_VMIN_GATE_V);
        if (u.reason === 'engine-running') expect(u.vRestV).toBeGreaterThan(CRANK_MAX_REST_V);
      }
    }
    expect(n).toBeGreaterThan(500);
  });

  it('the current falls as the battery\'s resistance rises, and each record is what the board would log', () => {
    for (const { sc } of admitted) {
      sc.fixture.cranks.forEach((c, k) => {
        const t = sc.truth.cranks[k];
        expect(t.seq).toBe(c.seq);
        // I = v_rest / (R + R_load): the physical current, whatever the board then logs of it.
        expect(t.iA).toBeCloseTo(c.vRest / (t.rMeasOhm + t.rLoadOhm), t.clipped ? 6 : 0);
        if (t.clipped) {
          expect(t.iA).toBeGreaterThanOrEqual(ADC_CLIP_A);
          expect([c.iAtVmin, c.iPeak]).toEqual([-1200, -1200]);
          expect(c.flags & CFlag.CURRENT_CLIPPED).toBe(CFlag.CURRENT_CLIPPED);
          // dV over a current pinned at 1,200 A overstates R (the true current is higher), which is why the app
          // refuses it. The bound is DERIVED (B4.8, B2.3 hand-off 1), not a hand-picked 0.999: r_int = R x I / 1200
          // with I >= ADC_CLIP_A, so r_int >= R x ADC_CLIP_A / 1200 = R x 0.998974 (in the 1,198.77-1,200 A band
          // the logged 1,200 A slightly exceeds the physical current), less half of r_int's stored 1 µΩ step.
          expect(ADC_CLIP_A / STARTER_CLIP_A).toBeCloseTo(0.998974, 6);
          expect(c.row.r_int as number).toBeGreaterThanOrEqual(t.rMeasOhm * (ADC_CLIP_A / STARTER_CLIP_A) - 0.5e-6);
        } else {
          expect(Math.abs(t.iA - c.vRest / (t.rMeasOhm + t.rLoadOhm))).toBeLessThanOrEqual(0.05 + 1e-9);
          expect(c.flags & CFlag.CURRENT_CLIPPED).toBe(0);
          expect(M.appR(c as unknown as M.MetricCrank)).toBeCloseTo(t.rMeasOhm, 6);
          // v_min / I is the starter circuit, as on both real boards.
          expect(c.vMin / t.iA).toBeCloseTo(t.rLoadOhm, 5);
        }
      });
    }
    // Weak, cold batteries draw less than the reference; strong, warm ones more.
    const meanI = (pred: (x: (typeof admitted)[number]) => boolean) => {
      const is = admitted.filter(pred).flatMap(({ sc }) => sc.truth.cranks.map((c) => c.iA));
      return is.reduce((a, b) => a + b, 0) / is.length;
    };
    const weakCold = meanI((x) => x.cca === 300 && x.climate === 'cold grid' && x.vehicle === 'camry');
    const strongMild = meanI((x) => x.cca === 1000 && x.climate !== 'cold grid' && x.vehicle === 'camry');
    expect(weakCold).toBeLessThan(795);
    expect(strongMild).toBeGreaterThan(weakCold * 1.2);
  });

  it('cranks the board cannot record are listed in the truth, with no seq used', () => {
    for (const { sc } of admitted) {
      expect(sc.fixture.cranks.map((c) => c.seq)).toEqual(sc.fixture.cranks.map((_, k) => k + 1));
      const all = sc.truth.cranks.length + sc.truth.unrecordedCranks.length;
      expect(all).toBeLessThanOrEqual(sc.truth.drives.length);
    }
    // The worst corner: a 300 CCA battery at the bottom of the SoH and top of the derate box, in the 2.5 L car
    // at -20 °C. Some of its starts pull the terminal under the firmware's 4.0 V gate: no record, no seq.
    const sc = makeScenario({
      battery: makeBattery({ cca: 300, ah: 50, chem: Chemistry.Flooded, seed: 3, sohTrue: 0.55, derateTrue: 0.5 }),
      vehicle: 'camry', climate: climates[0], days: 4, drivesPerDay: 4, seed: 3,
    });
    expect(sc.truth.unrecordedCranks.length).toBeGreaterThan(0);
    expect(sc.truth.cranks.length).toBeGreaterThan(0);
    for (const u of sc.truth.unrecordedCranks) {
      expect(u.reason).toBe('vmin-below-firmware-gate');
      expect(u.vMinV).toBeGreaterThan(0);
      expect(u.vMinV).toBeLessThan(CRANK_VMIN_GATE_V);
      expect(sc.fixture.cranks.some((c) => c.ctx.epochTrueS === u.epochTrueS)).toBe(false);
    }
    expect(sc.fixture.cranks.every((c) => c.vMin >= CRANK_VMIN_GATE_V)).toBe(true);
    expect(sc.fixture.cranks.map((c) => c.seq)).toEqual(sc.fixture.cranks.map((_, k) => k + 1));
  });

  it('a current past the ADC full scale is logged as the firmware logs it: 1,200 A and CURRENT_CLIPPED', () => {
    // A 5.7 L engine (I_ref capped at 1,200 A) on a strong battery: the physical current passes 1,200 A.
    const big = { ...VEHICLE_PROFILES.camry, displacementL: 5.7 };
    const sc = makeScenario({
      battery: makeBattery({ cca: 1000, ah: 70, chem: Chemistry.AGM, seed: 8, sohTrue: 1, derateTrue: 0.35 }),
      vehicle: big, climate: OCTOBER_NORTH_TEXAS, days: 2, drivesPerDay: 3, seed: 8,
    });
    const clipped = sc.fixture.cranks.filter((_, k) => sc.truth.cranks[k].clipped);
    expect(clipped.length).toBe(sc.fixture.cranks.length);
    expect(clipped.length).toBeGreaterThan(0);
    sc.fixture.cranks.forEach((c, k) => {
      const t = sc.truth.cranks[k];
      expect(t.iA).toBeGreaterThan(1200);
      expect([c.iAtVmin, c.row.i_at_vmin, c.iPeak]).toEqual([-1200, -1200, -1200]);
      expect(c.flags & CFlag.CURRENT_CLIPPED).toBe(CFlag.CURRENT_CLIPPED);
      // v_min is the battery's at the physical current; r_int is the board's dV / 1,200 A.
      expect(c.vMin).toBeCloseTo(c.vRest - t.iA * t.rMeasOhm, 5);
      expect(c.row.r_int as number).toBeCloseTo((c.vRest - c.vMin) / 1200, 6);
      // The true current is above 1,200 A, so dV / 1,200 A reads HIGH (sohEstimation's refusal: 'the resistance
      // reads high'), never low.
      expect(c.row.r_int as number).toBeGreaterThan(t.rMeasOhm);
    });
  });

  it('a crank whose v_rest is above 13.0 V is refused as the firmware refuses it (EngineRunning): no record, no seq', () => {
    // A hot restart on a full AGM battery: the surface charge left by the drive holds the terminal above 13.0 V,
    // which the firmware reads as the alternator still being up (CrankGate.h kMaxCrankRestV).
    const sc = makeScenario({
      battery: makeBattery({ cca: 800, ah: 70, chem: Chemistry.AGM, seed: 1, sohTrue: 1 }),
      vehicle: 'camry', climate: { label: 'hot grid', minC: 30, ampC: 15, tzOffsetH: -5, dailyJitterC: 2, front: null },
      days: 3, drivesPerDay: 12, seed: 1, initialSoc: 1, hopP: 1,
    });
    const running = sc.truth.unrecordedCranks.filter((u) => u.reason === 'engine-running');
    expect(running.length).toBeGreaterThan(0);
    for (const u of running) {
      expect(u.vRestV).toBeGreaterThan(CRANK_MAX_REST_V);
      expect(u.iA).toBeGreaterThanOrEqual(CRANK_MIN_AMPS);
      expect(sc.fixture.cranks.some((c) => c.ctx.epochTrueS === u.epochTrueS)).toBe(false);
    }
    expect(sc.fixture.cranks.length).toBeGreaterThan(0);
    expect(sc.fixture.cranks.every((c) => c.vRest <= CRANK_MAX_REST_V)).toBe(true);
    expect(sc.fixture.cranks.map((c) => c.seq)).toEqual(sc.fixture.cranks.map((_, k) => k + 1));
  });

  it('crankGate applies the firmware\'s three tests in the firmware\'s order, with its NaN handling', () => {
    expect(crankGate(-800, 12.6, 8.0)).toBeNull();
    expect(crankGate(-49.9, 13.5, 3.0)).toBe('no-starter');        // the first failing test is the reason
    expect(crankGate(Number.NaN, 12.6, 8.0)).toBe('no-starter');   // a non-finite draw fails closed
    expect(crankGate(-800, 13.01, 3.0)).toBe('engine-running');
    expect(crankGate(-800, 13.0, 8.0)).toBeNull();                 // strictly above 13.0 V
    expect(crankGate(-800, Number.NaN, 8.0)).toBeNull();           // a NaN rest is NOT refused
    expect(crankGate(-800, 12.6, 3.99)).toBe('vmin-below-firmware-gate');
    expect(crankGate(-800, 12.6, 4.0)).toBeNull();
    expect(crankGate(-800, 12.6, Number.NaN)).toBe('vmin-below-firmware-gate');
    // Firmware 0.34.0 (B4.7 SOH-1): current INTO the battery is not a start, tested first; an infinite draw
    // fails closed like a NaN one.
    expect(crankGate(1200, 12.65, 11.8)).toBe('charge-not-draw');      // 733a #79, the ground test's rail
    expect(crankGate(50, 13.5, 3.0)).toBe('charge-not-draw');         // first, whatever else fails
    expect(crankGate(49.9, 12.6, 8.0)).toBe('no-starter');
    expect(crankGate(-50, 12.6, 8.0)).toBeNull();
    expect(crankGate(Number.NEGATIVE_INFINITY, 12.6, 8.0)).toBe('no-starter');
    expect(crankGate(Number.POSITIVE_INFINITY, 12.6, 8.0)).toBe('no-starter');
  });
});

/* ======================================================================== */

describe('faults: every plan 4.2 kind has an injector, and none edits the truth', () => {
  const t0 = DEFAULT_START_S;
  const h = (x: number) => t0 + Math.round(x * 3600);
  const specs: FaultSpec[] = [
    { kind: 'TEMP_FROZEN', fromS: h(50) },
    { kind: 'TEMP_INVALID', atS: h(10) },
    { kind: 'RAIL', atS: h(11), cranksFromS: h(0), cranksToS: h(24) },
    { kind: 'CLOCK_SHIFTED', fromS: h(20), toS: h(30) },
    { kind: 'BOOT_BURST', atS: h(12) },
    { kind: 'INTERLEAVED', fromS: h(40), toS: h(41), clockOffsetS: 7200 },
    { kind: 'BENCH', fromS: h(70), toS: h(71) },
    { kind: 'MULTISTREAM_WINDOW', fromS: h(42), toS: h(43) },
    { kind: 'GROUND_TEST', fromS: h(0), toS: h(24) },
    { kind: 'INSTALL_CHANGE', fromS: h(60) },
    { kind: 'TEMP_STUCK_REPORTED', fromS: h(30), toS: h(31) },
    { kind: 'TEMP_ABSENT', fromS: h(32), toS: h(33) },
    { kind: 'EARLY_FW_ERA', toS: h(5) },
    { kind: 'CLOCK_UNRELIABLE', fromS: h(5), toS: h(6) },
    { kind: 'CALIBRATION_CHANGE', atS: h(36) },
    { kind: 'CAPTURE_CHANGE', atS: h(48), rev: 4, firmware: '0.34.0', rStep: 0.04 },
  ];
  const clean = shortScenario(11);
  const dirty = shortScenario(11, specs);

  it('covers every kind', () => {
    expect([...new Set(specs.map((s) => s.kind))].sort()).toEqual([...FAULT_KINDS].sort());
    for (const k of FAULT_KINDS) expect({ k, annotated: dirty.fixture.annotations.some((a) => a.kind === k) }).toEqual({ k, annotated: true });
  });

  it('sets each interval bit on rows', () => {
    for (const [kind, bit] of Object.entries(DQ_BITS)) {
      expect({ kind, rows: dirty.fixture.header.dq_counts[kind as keyof typeof DQ_BITS] > 0 }).toEqual({ kind, rows: true });
      expect(dirty.fixture.samples.some((s) => (s.dq & bit) !== 0)).toBe(true);
    }
  });

  it('frozen and absent temperatures are not measurements; frozen cranks say so', () => {
    const frozen = dirty.fixture.samples.filter((s) => s.dq & DQ_BITS.TEMP_FROZEN);
    expect(frozen.every((s) => s.temp_c === null && s.temp_raw === 19.63)).toBe(true);
    const fc = dirty.fixture.cranks.filter((c) => c.ctx.epochTrueS >= h(50));
    expect(fc.length).toBeGreaterThan(0);
    expect(fc.every((c) => c.ctx.tempFrozen && c.tempC === 19.63 && (c.flags & CFlag.TEMP_VALID) !== 0)).toBe(true);
  });

  it('the clock shift keeps the true clock and stamps the board clock 261 s behind', () => {
    const sh = dirty.fixture.samples.filter((s) => s.dq & DQ_BITS.CLOCK_SHIFTED);
    expect(sh.every((s) => s.board_epoch_s === s.epoch_s - 261)).toBe(true);
    const a = dirty.fixture.annotations.find((x) => x.kind === 'CLOCK_SHIFTED')!;
    expect(a).toMatchObject({ from_s: h(20) - 261, to_s: h(30) - 261, params: { offset_s: 261, board_clock: 1 } });
  });

  it('interleaved copies are dropped rows with no truth', () => {
    const copies = dirty.fixture.samples.map((s, k) => ({ s, k })).filter(({ s }) => s.dq & DQ_BITS.INTERLEAVED);
    expect(copies.length).toBeGreaterThan(0);
    expect(copies.every(({ k }) => dirty.truth.samples.generated[k] === false && Number.isNaN(dirty.truth.samples.soc[k]))).toBe(true);
    expect(keptSamples(asFixture(dirty.fixture)).some((s) => s.dq & DQ_BITS.INTERLEAVED)).toBe(false);
  });

  it('RAIL: cranks in the window carry the real rail signature and the crank metrics drop them', () => {
    const inWin = (c: { ctx: { epochTrueS: number } }) => c.ctx.epochTrueS >= h(0) && c.ctx.epochTrueS < h(24);
    const rail = dirty.fixture.cranks.filter(inWin);
    expect(rail.length).toBeGreaterThanOrEqual(2);
    for (const c of rail) {
      expect(c.ctx.railFault).toBe(true);
      expect([c.row.i_at_vmin, c.row.i_max, c.iAtVmin, c.iMax]).toEqual([1200, 1200, 1200, 1200]);
      expect(c.row.i_peak).toBeGreaterThanOrEqual(-0.461);
      expect(c.row.i_peak).toBeLessThanOrEqual(-0.397);
      expect(c.flags & CFlag.CURRENT_CLIPPED).toBe(CFlag.CURRENT_CLIPPED);
      expect(c.row.r_int).toBeCloseTo((c.row.v_rest - c.row.v_min) / 1200, 6);
      // The board's own endpoint estimate from the railed r_int (firmware Sampler.cpp). The real records,
      // with no starter behind them (0.85 V dips), logged 7,596-8,586; a real start's ~4.5 V dip gives ~1,400.
      expect(c.row.cca_est).toBe(Math.trunc((c.row.v_rest - 7.2) / (c.row.r_int as number)));
      // The voltage channel does not rail: the dip is the battery's, so dV / |I| looks like a plausible R.
      expect(M.appR(c as unknown as M.MetricCrank)).toBeGreaterThan(0.002);
      expect(dirty.fixture.annotations.some((a) => a.kind === 'RAIL' && a.params?.crank_seq === c.seq)).toBe(true);
    }
    expect(dirty.fixture.cranks.filter((c) => !inWin(c)).every((c) => !c.ctx.railFault)).toBe(true);
    // The metrics drop exactly the rail cranks; without the railFault exclusion they would count.
    const all = dirty.fixture.cranks as unknown as M.MetricCrank[];
    const unflagged = all.map((c) => ({ ...c, ctx: { ...c.ctx, railFault: false } }));
    expect(M.crankCv(all).n).toBe(M.crankCv(unflagged).n - rail.filter((c) => c.tempC != null && !c.ctx.tempFrozen && (c.flags & CFlag.TEMP_VALID) !== 0).length);
    const railPairs = (cs: readonly M.MetricCrank[]) => M.backToBack(cs).n;
    expect(railPairs(all)).toBeLessThanOrEqual(railPairs(unflagged));
    const railSeqs = new Set(rail.map((c) => c.seq));
    expect(dirty.truth.faults.find((f) => f.spec.kind === 'RAIL')!.cranks.every((q) => railSeqs.has(q))).toBe(true);
  });

  it('CAPTURE_CHANGE: rev 4 needs 0.34.0+ firmware; the timeline and ctx split, REST_8H is the board rule, rStep scales R', () => {
    const tl = dirty.fixture.header.firmware_timeline;
    expect(tl).toEqual([{ from_s: t0, to_s: h(48), version: '0.31.2' }, { from_s: h(48), to_s: null, version: '0.34.0' }]);
    const after = dirty.fixture.cranks.filter((c) => c.ctx.epochTrueS >= h(48));
    const before = dirty.fixture.cranks.filter((c) => c.ctx.epochTrueS < h(48));
    expect(after.length).toBeGreaterThan(0);
    // The calibration reads carry the firmware era too.
    for (const c of dirty.fixture.calibration) expect(c.firmware).toBe(c.read_at >= h(48) ? '0.34.0' : '0.31.2');
    // The OTA onto 0.34.0 is a reboot with no stored engine-off time (0.31.2 never wrote eng_ep): REST_8H stays
    // clear until the board has seen the engine after h(48) - a crank, or a logged row above 13.2 V.
    const rec = dirty.truth.faults.find((f) => f.spec.kind === 'CAPTURE_CHANGE')!;
    const engineSeen = (c: (typeof after)[number]) => after.some((x) => x.ctx.epochTrueS < c.ctx.epochTrueS)
      || dirty.fixture.samples.some((r) => r.epoch_s >= h(48) && r.epoch_s < c.ctx.epochTrueS && (r.volts as number) > 13.2);
    expect(engineSeen(after[0])).toBe(false);
    expect(after[0].flags & CFlag.REST_8H).toBe(0);
    // The first post-flash crank is a morning start the old firmware's evidence would have stamped rested.
    expect(dirty.truth.cranks.find((x) => x.seq === after[0].seq)!.rest8hBoard).toBe(true);
    expect(rec.rest8hClearedByReboot).toEqual([after[0].seq]);
    for (const c of after) {
      const t = dirty.truth.cranks.find((x) => x.seq === c.seq)!;
      const base = clean.fixture.cranks.find((x) => x.seq === c.seq)!;
      expect(c.ctx.firmware).toBe('0.34.0');
      expect(c.ctx.captureRev).toBe(4);
      expect((c.flags & CFLAG_CAPTURE_REV_MASK) >> CFLAG_CAPTURE_REV_SHIFT).toBe(4);
      expect((c.flags & CFlag.REST_8H) !== 0).toBe(t.rest8hBoard && engineSeen(c));
      expect(rec.rest8hClearedByReboot!.includes(c.seq)).toBe(t.rest8hBoard && !engineSeen(c));
      expect(c.row.v_rest - c.row.v_min).toBeCloseTo((base.row.v_rest - base.row.v_min) * 1.04, 5);
      expect(c.row.cca_est).toBe(Math.trunc((c.row.v_rest - 7.2) / (c.row.r_int as number)));
    }
    for (const c of before) {
      expect(c.ctx.firmware).toBe('0.31.2');
      expect(c.flags & (CFLAG_CAPTURE_REV_MASK | CFlag.REST_8H)).toBe(0);
    }
    // The annotation carries the revision only: the step size is truth (C13), never input.
    const ann = dirty.fixture.annotations.filter((a) => a.kind === 'CAPTURE_CHANGE');
    expect(ann.map((a) => a.params)).toEqual([{ rev: 4 }]);
    const dirtyJson = JSON.stringify(dirty.fixture);
    for (const key of ['r_step', 'rStep', 'rest8hClearedByReboot']) expect({ key, inFixture: dirtyJson.includes(`"${key}"`) }).toEqual({ key, inFixture: false });
    expect(dirty.truth.faults.find((f) => f.spec.kind === 'CAPTURE_CHANGE')!.spec).toMatchObject({ rStep: 0.04 });
    // An OTA between two 0.34+ versions keeps the stored engine-off time: nothing is cleared.
    const fw34 = makeScenario({
      battery: makeBattery({ cca: 640, ah: 50, chem: Chemistry.Flooded, seed: 11 }), vehicle: 'camry', climate: OCTOBER_NORTH_TEXAS,
      days: 3, drivesPerDay: 4, seed: 11, firmware: '0.34.0', faults: [{ kind: 'CAPTURE_CHANGE', atS: h(48), rev: 5, firmware: '0.35.0' }],
    });
    expect(fw34.truth.faults[0].rest8hClearedByReboot).toBeUndefined();
    for (const c of fw34.fixture.cranks.filter((x) => x.ctx.epochTrueS >= h(48))) {
      expect((c.flags & CFlag.REST_8H) !== 0).toBe(fw34.truth.cranks.find((x) => x.seq === c.seq)!.rest8hBoard);
    }
    // Refusals: a rev-4 stamp on pre-0.34 firmware, a rev that firmware cannot have, a pre-0.34 rev on 0.34.
    expect(() => shortScenario(11, [{ kind: 'CAPTURE_CHANGE', atS: h(48), rev: 4 }])).toThrow(/0\.34\.0\+/);
    expect(() => shortScenario(11, [{ kind: 'CAPTURE_CHANGE', atS: h(48), rev: 4, firmware: '0.31.2' }])).toThrow(/cannot come from firmware/);
    expect(() => shortScenario(11, [{ kind: 'CAPTURE_CHANGE', atS: h(48), rev: 3, firmware: '0.34.0' }])).toThrow(/cannot come from firmware/);
    expect(() => shortScenario(11, [{ kind: 'CAPTURE_CHANGE', atS: h(48), rev: 4, firmware: '0.34.0', rStep: 0.9 }])).toThrow(/rStep/);
    // rev < 4 without a firmware split: ctx.captureRev only, no flag bits (they do not exist before 0.34).
    const r2 = shortScenario(11, [{ kind: 'CAPTURE_CHANGE', atS: h(48), rev: 2 }]);
    for (const c of r2.fixture.cranks.filter((x) => x.ctx.epochTrueS >= h(48))) {
      expect(c.ctx.captureRev).toBe(2);
      expect(c.flags).toBe(clean.fixture.cranks.find((x) => x.seq === c.seq)!.flags);
    }
  });

  it('CALIBRATION_CHANGE is a zero simulated at atS: the reads and the logged current agree', () => {
    const z = dirty.truth.offsetZero!;
    expect(z).not.toBeNull();
    expect(z.atS).toBeGreaterThanOrEqual(h(36));
    expect(z.atS - h(36)).toBeLessThanOrEqual(60);
    expect(z.after).toMatchObject({ kind: 'zeroed', itc: false, slopeAPerC: dirty.truth.offset.slopeAPerC });
    for (const c of dirty.fixture.calibration) {
      if (c.read_at >= h(36)) expect(c).toMatchObject({ zeroed: true, zero_temp_c: logTemp(z.zeroTempC), zero_counts: 0 });
      else expect(c).toMatchObject({ zeroed: false, zero_temp_c: null });
    }
    // The true offset: about -0.19 A at 25 °C before (the 733a fit, unzeroed), slope × (T − T0) + residual after.
    const ts = dirty.fixture.samples.map((x) => x.epoch_s);
    const offs = dirty.truth.samples.offsetA;
    const tb = dirty.truth.samples.tBoardC;
    const k0 = ts.findIndex((x) => x >= z.atS);
    expect(Math.abs(offs[k0])).toBeLessThan(1e-9 + 0.0001);
    for (let k = k0; k < ts.length; k++) {
      if (!dirty.truth.samples.generated[k]) continue;
      expect(Math.abs(offs[k] - z.after.slopeAPerC * (tb[k] - z.zeroTempC))).toBeLessThan(5 * dirty.truth.offset.residSdA);
    }
    const a = dirty.fixture.annotations.find((x) => x.kind === 'CALIBRATION_CHANGE')!;
    expect(a.params).toEqual({ zero_temp_c: logTemp(z.zeroTempC), itc: 0 });
    expect(clean.truth.offsetZero).toBeNull();
    // Refusals: a zeroed scenario cannot be zeroed again; two zeros; a zero outside the period.
    expect(() => makeTwin733a(11, { days: 3, offset: { kind: 'zeroed', fit: '733a', zeroTempC: 25, itc: false }, faults: [{ kind: 'CALIBRATION_CHANGE', atS: h(36) }] }))
      .toThrow(/unzeroed/);
    expect(() => shortScenario(11, [{ kind: 'CALIBRATION_CHANGE', atS: h(30) }, { kind: 'CALIBRATION_CHANGE', atS: h(40) }])).toThrow(/at most one/);
    expect(() => shortScenario(11, [{ kind: 'CALIBRATION_CHANGE', atS: h(100) }])).toThrow(/outside the scenario period/);
    // With itc, 20 % of the slope is left.
    const itc = shortScenario(11, [{ kind: 'CALIBRATION_CHANGE', atS: h(36), itc: true }]);
    expect(itc.truth.offsetZero!.after.slopeAPerC).toBeCloseTo(0.2 * itc.truth.offset.slopeAPerC, 12);
  });

  it('the truth of every generated row is unchanged by the faults', () => {
    const gen = dirty.truth.samples.soc.filter((_, k) => dirty.truth.samples.generated[k]);
    expect(gen).toEqual(clean.truth.samples.soc);
    expect(dirty.truth.cranks).toEqual(clean.truth.cranks);
    expect(dirty.truth.faults.map((f) => f.spec.kind)).toEqual(specs.map((s) => s.kind));
  });
});

/* ======================================================================== */

describe('provenance pins on the real 733a fixture (IN-SAMPLE REGRESSION PINS, not accuracy)', () => {
  const fx = loadFixture(REAL);
  const rests = M.restsOf(fx.samples);
  const cranks = fx.cranks as unknown as M.MetricCrank[];

  it('the twin metric code reproduces the published real figures', () => {
    const sl = M.slideToV12(rests);
    expect(sl.n).toBe(13);
    expect(sl.byHorizon.map((x) => Math.round(x.medianMv * 10) / 10)).toEqual([173.5, 149.9, 109.0, 76.8, 49.4]);
    // Plan 4.5 takes 1.25 × these maxima for its settling knots (312, 281, 211, 142, 96 mV).
    expect(sl.byHorizon.map((x) => Math.round(x.maxMv * 10) / 10)).toEqual([250.2, 225.3, 169.5, 113.7, 76.6]);
    // The same slide against B1.2's C20 truth (the scoring truth): one rest fewer - 1792281988 has a -0.5 A
    // wake at 11.55 h (27 min before 12 h), inside C20's [T - 35, T + 5] min window, which the dataset's
    // ± 300 s horizon does not see.
    const c20 = M.slideToV12(rests, undefined, 'c20');
    expect(c20.n).toBe(12);
    expect(sl.restStarts.filter((x) => !c20.restStarts.includes(x))).toEqual([1792281988]);
    expect(c20.byHorizon.map((x) => Math.round(x.medianMv * 10) / 10)).toEqual([173.4, 150.4, 113.9, 80.4, 49.6]);
    const off = M.offsetSlope(fx.samples, rests);
    expect(off.n).toBe(272);
    expect(off.bMaPerC).toBeCloseTo(OFFSET_FITS['733a'].bMaPerC, 9);
    expect(off.aMa).toBeCloseTo(OFFSET_FITS['733a'].aMa, 9);
    expect(M.crankCv(cranks)).toEqual({ n: 78, cvPct: expect.closeTo(2.6085, 3) });  // pooled across revisions
    expect(M.backToBack(cranks)).toEqual({ n: 16, medianPct: expect.closeTo(1.0824, 3) });
    const w = M.wakesPerNight(rests);
    expect([w.n, w.median]).toEqual([13, 3]);
    expect(M.heatSoak(fx.samples, rests)).toEqual({ n: 24, medianRiseC: expect.closeTo(15.06, 6), medianPeakMin: expect.closeTo(19.04, 1) });
  });

  it('crank scatter WITHIN one capture revision is smaller than the pooled 2.61 % (the 0.29 step is in the pool)', () => {
    const byRev = M.crankCvByRevision(cranks);
    expect(byRev.groups.map((g) => [g.rev, g.n, Math.round(g.cvPct * 1000) / 1000, Math.round(g.medianMOhm * 1000) / 1000])).toEqual([
      [1, 13, 1.448, 5.163], [2, 42, 1.804, 5.401], [3, 18, 2.097, 5.439], [null, 5, 1.208, 5.397],
    ]);
    expect(byRev.n).toBe(78);
    expect(byRev.pooledWithinPct).toBeCloseTo(1.7916, 3);
    // The capture step the pooled CV contains: rev-1 to rev-2 median, +4.6 %.
    expect(100 * (byRev.groups[1].medianMOhm / byRev.groups[0].medianMOhm - 1)).toBeCloseTo(4.61, 1);
    // Soaked against warm restarts, CDR-normalised, within one revision: +1.53 % (rev 2) and +0.78 % (rev 3),
    // nowhere near the plan's raw-R, all-revision +4.8 % (noise.ts CRANK_NOISE header).
    const soak = M.soakedContrastByRevision(cranks);
    expect(soak.map((g) => [g.rev, g.nSoaked, g.nWarm, Math.round(g.medianContrastPct * 100) / 100])).toEqual([
      [1, 1, 10, 0.15], [2, 10, 32, 1.53], [3, 5, 13, 0.78],
    ]);
  });

  it('RELAX_733A is refitted from the fixture, rest by rest', () => {
    // The fits were selected with the dataset horizon (it picks the fit window, it is not scored against).
    const use = rests.filter((r) => r.primary && M.datasetHorizonV(r, 12 * 3600) != null);
    expect(use.map((r) => `441d644f733a-${r.startS}`)).toEqual(RELAX_733A.map((f) => f.restId));
    use.forEach((r, k) => {
      const f = fitRelaxation(M.relaxFitPoints(r));
      const t = RELAX_733A[k];
      expect(f).not.toBeNull();
      expect(Math.abs(f!.a1V - t.a1V)).toBeLessThanOrEqual(0.00006);
      expect(Math.abs(f!.a2V - t.a2V)).toBeLessThanOrEqual(0.00006);
      expect(Math.round(f!.tau1S)).toBe(t.tau1S);
      expect(Math.round(f!.tau2S)).toBe(t.tau2S);
      expect(Math.abs(f!.rmsMv - t.rmsMv)).toBeLessThanOrEqual(0.006);
      expect(f!.n).toBe(t.n);
      expect(t.rmsMv).toBeLessThan(8);
    });
  });

  it('the tail past 12 h implies a 12-36 h fall of 57-144 mV: it OVERLAPS the long parks\' 73-161 mV but does not cover it', () => {
    const falls = RELAX_733A.map((f) => 1000 * (excessAt12V(f) * (1 - Math.exp(-3))) + 19);
    expect(Math.round(Math.min(...falls))).toBe(57);
    expect(Math.round(Math.max(...falls))).toBe(144);
    // Below the worst observed park (161 mV): the in-box tail is milder than reality's worst (relax.ts, B4.8).
    expect(Math.max(...falls)).toBeLessThan(161);
    // Continuous at the anchor.
    for (const f of RELAX_733A) expect(relaxShapeV(f, RELAX_ANCHOR_S + 1e-6)).toBeCloseTo(relaxShapeV(f, RELAX_ANCHOR_S), 6);
  });
});

/* ======================================================================== */

describe(`the 733a twin (${SYNTH_LABEL})`, () => {
  /**
   * Six seeds of 21 days, pooled (each 30 days apart so no two overlap). One three-week twin has only ~15
   * nights of 12 h, so the median of a discrete set of 13 shapes jumps by up to 10 mV between seeds; the
   * pool is the generator's population statistic. The per-seed spread is in the build notes.
   */
  const SEEDS = [1, 2, 3, 4, 5, 6];
  const runs = SEEDS.map((s) => makeTwin733a(s, { startEpochS: DEFAULT_START_S + (s - 1) * 30 * 86400 }));
  const samples = runs.flatMap((r) => r.fixture.samples);
  const cranks = runs.flatMap((r) => r.fixture.cranks) as unknown as M.MetricCrank[];
  const rests = M.restsOf(samples);
  const real = loadFixture(REAL);
  const realRests = M.restsOf(real.samples);

  it('uses the plan B2.3 twin battery and car', () => {
    expect(TWIN_733A).toMatchObject({ cca: 640, ah: 50, days: 21, drivesPerDay: 4 });
    expect(runs[0].fixture.header.vehicle.make_model_year).toContain('Camry');
    expect(runs[0].truth.climate.label).toContain('October north Texas');
  });

  it('EMA(h) − V12 medians are within ± 20 % of 174/150/109/77/49 mV', () => {
    const sl = M.slideToV12(rests);
    expect(sl.n).toBeGreaterThanOrEqual(60);
    const target = [174, 150, 109, 77, 49];
    sl.byHorizon.forEach((x, k) => {
      expect({ h: x.hS, ratio: Math.abs(x.medianMv / target[k] - 1) <= 0.20 }).toEqual({ h: x.hS, ratio: true });
    });
  });

  it('cross-check against the C20 truth: the twin\'s slide is within ± 20 % of the real one through identical code', () => {
    const tw = M.slideToV12(rests, undefined, 'c20');
    const re = M.slideToV12(realRests, undefined, 'c20');
    expect(re.n).toBe(12);
    expect(tw.n).toBeGreaterThanOrEqual(60);
    tw.byHorizon.forEach((x, k) => {
      expect({ h: x.hS, ok: Math.abs(x.medianMv / re.byHorizon[k].medianMv - 1) <= 0.20 }).toEqual({ h: x.hS, ok: true });
    });
  });

  it('the offset slope is 11.0 ± 1 mA/°C', () => {
    const off = M.offsetSlope(samples, rests);
    expect(off.n).toBeGreaterThan(500);
    expect(Math.abs(off.bMaPerC - 11.0)).toBeLessThanOrEqual(1);
  });

  it('the crank CV is 2.6 ± 0.5 %', () => {
    const cv = M.crankCv(cranks);
    expect(cv.n).toBeGreaterThan(300);
    expect(Math.abs(cv.cvPct - 2.6)).toBeLessThanOrEqual(0.5);
  });

  it('the twin\'s crank scatter sits ABOVE real within-revision scatter (a known gap for B3.3/B4.8)', () => {
    // A twin has one capture revision, but its noise is tuned to 733a's pooled-across-revisions 2.61 %. This
    // pins the direction of the gap, so a consumer cannot read the twin CV as a within-segment figure.
    const twin = M.crankCvByRevision(cranks);
    expect(twin.groups.map((g) => g.rev)).toEqual([3]);
    const realWithin = M.crankCvByRevision(real.cranks as unknown as M.MetricCrank[]).pooledWithinPct;
    expect(twin.pooledWithinPct).toBeGreaterThan(realWithin * 1.15);
  });

  it('the twin\'s starts draw 733a\'s currents through the load model (calibrated in-sample on 733a: a plumbing check)', () => {
    const tw = runs.flatMap((r) => r.fixture.cranks);
    const re = real.cranks.filter((c) => (c.iAtVmin as number) < -50);
    const med = (xs: number[]) => { const q = [...xs].sort((a, b) => a - b); return q[Math.floor(q.length / 2)]; };
    expect(Math.abs(med(tw.map((c) => -(c.iAtVmin as number))) / med(re.map((c) => -(c.iAtVmin as number))) - 1)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(med(tw.map((c) => c.vMin)) - med(re.map((c) => c.vMin)))).toBeLessThanOrEqual(0.3);
    expect(tw.every((c) => c.vMin > 7 && c.vMin < 9 && (c.flags & CFlag.CURRENT_CLIPPED) === 0)).toBe(true);
  });

  it('the back-to-back median is 1.1 ± 0.3 %', () => {
    const b2b = M.backToBack(cranks);
    expect(b2b.n).toBeGreaterThanOrEqual(40);
    expect(Math.abs(b2b.medianPct - 1.1)).toBeLessThanOrEqual(0.3);
  });

  it('the wake count per night matches 733a', () => {
    const w = M.wakesPerNight(rests);
    const rw = M.wakesPerNight(realRests);
    expect(w.n).toBeGreaterThanOrEqual(60);
    expect(w.median).toBe(rw.median);
    expect(Math.abs(w.mean / rw.mean - 1)).toBeLessThanOrEqual(0.2);
    // The slots: 5.0, 7.0 and 9.5 h after the stop, plus the occasional +0.5 h.
    const slots = new Set(w.slotsH.map((x) => Math.round(x * 2) / 2));
    for (const s of [0.5, 5, 7, 9.5]) expect(slots.has(s)).toBe(true);
  });

  it('the heat-soak peak matches 733a: rise within ± 20 %, time to peak within 5 min', () => {
    const s = M.heatSoak(samples, rests);
    const r = M.heatSoak(real.samples, realRests);
    expect(s.n).toBeGreaterThanOrEqual(60);
    expect(Math.abs(s.medianRiseC / r.medianRiseC - 1)).toBeLessThanOrEqual(0.2);
    expect(Math.abs(s.medianPeakMin - r.medianPeakMin)).toBeLessThanOrEqual(5);
  });
});
