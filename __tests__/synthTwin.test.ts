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
import { CFlag, Chemistry } from '../src/device/contract';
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
import { profileOf, starterPeakA, VEHICLE_PROFILES } from '../test-support/synth/vehicle';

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
   * across line breaks), side-effect imports (`import '...'`), require(), dynamic import() and jest.mock().
   */
  const IMPORTS_TEST_SUPPORT = /(?:\bfrom\s*|\bimport\s*|\brequire\(\s*|\bimport\(\s*|\bjest\.(?:mock|requireActual|doMock)\(\s*)['"`][^'"`]*test-support/;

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
    ]) expect({ src, hit: IMPORTS_TEST_SUPPORT.test(src) }).toEqual({ src, hit: true });
    for (const src of [
      '// test-support/backtest/truth.ts imports these',
      ' * the harness in test-support/backtest reads this constant',
      "const label = 'see test-support for the harness';",
    ]) expect({ src, hit: IMPORTS_TEST_SUPPORT.test(src) }).toEqual({ src, hit: false });
    // The one real mention in src/ today is a comment, and it is not an import.
    const ocvFit = fs.readFileSync(path.join(ROOT, 'src', 'domain', 'ocvFit.ts'), 'utf8');
    expect(/test-support/.test(ocvFit)).toBe(true);
    expect(IMPORTS_TEST_SUPPORT.test(ocvFit)).toBe(false);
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
      'relax', 'soak', 'tBattC', 'ocvEqV', 'vTrueV', 'offsetA', 'rMeasOhm', 'rTrueOhm', 'condition', 'repeatability']) {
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

  it('no temperature outside -30..70 °C (climate and battery)', () => {
    const b = makeBattery(base);
    const run = (climate: Climate) => makeScenario({ battery: b, vehicle: 'quiet', climate, days: 1, drivesPerDay: 1, seed: 1 });
    expect(() => run({ ...OCTOBER_NORTH_TEXAS, minC: -35, front: null })).toThrow(/outside -30\.\.70/);
    expect(() => run({ ...OCTOBER_NORTH_TEXAS, minC: 65, ampC: 10, front: null })).toThrow(/outside -30\.\.70/);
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

  it('starter current: the Camry lands in its measured 795-902 A; the rail clips at 1,200 A', () => {
    const rng = makeRng(9);
    const camry = profileOf('camry');
    for (let k = 0; k < 500; k++) {
      const a = starterPeakA(camry, rng);
      expect(a).toBeGreaterThanOrEqual(794.7);
      expect(a).toBeLessThanOrEqual(901.9);
    }
    expect(starterPeakA({ ...camry, displacementL: 5.7 }, rng)).toBe(1200);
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
});

/* ======================================================================== */

describe('faults: every plan 4.2 kind has an injector, and none edits the truth', () => {
  const t0 = DEFAULT_START_S;
  const h = (x: number) => t0 + Math.round(x * 3600);
  const specs: FaultSpec[] = [
    { kind: 'TEMP_FROZEN', fromS: h(50) },
    { kind: 'TEMP_INVALID', atS: h(10) },
    { kind: 'RAIL', atS: h(11) },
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
    { kind: 'CAPTURE_CHANGE', atS: h(48), rev: 4 },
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
    const off = M.offsetSlope(fx.samples, rests);
    expect(off.n).toBe(272);
    expect(off.bMaPerC).toBeCloseTo(OFFSET_FITS['733a'].bMaPerC, 9);
    expect(off.aMa).toBeCloseTo(OFFSET_FITS['733a'].aMa, 9);
    expect(M.crankCv(cranks)).toEqual({ n: 78, cvPct: expect.closeTo(2.6085, 3) });  // pooled across revisions
    expect(M.backToBack(cranks)).toEqual({ n: 16, medianPct: expect.closeTo(1.0824, 3) });
    const w = M.wakesPerNight(fx.samples, rests);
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
    const use = rests.filter((r) => r.primary && M.horizonV(r, 12 * 3600) != null);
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

  it('the tail past 12 h implies a 12-36 h fall inside the long parks\' observed range', () => {
    const falls = RELAX_733A.map((f) => 1000 * (excessAt12V(f) * (1 - Math.exp(-3))) + 19);
    expect(Math.round(Math.min(...falls))).toBe(57);
    expect(Math.round(Math.max(...falls))).toBe(144);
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

  it('the back-to-back median is 1.1 ± 0.3 %', () => {
    const b2b = M.backToBack(cranks);
    expect(b2b.n).toBeGreaterThanOrEqual(40);
    expect(Math.abs(b2b.medianPct - 1.1)).toBeLessThanOrEqual(0.3);
  });

  it('the wake count per night matches 733a', () => {
    const w = M.wakesPerNight(samples, rests);
    const rw = M.wakesPerNight(real.samples, realRests);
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
