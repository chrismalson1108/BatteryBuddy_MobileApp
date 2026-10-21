/**
 * End-of-life backtests on the real fixtures (plan B2.2, PRE-9 / SOH-0 pins; amendments C35, C17).
 *
 * What is pinned: the EOL refusal at every replay point on both boards - computeSoh.monthsRemaining and the
 * vehicle screen's "Resistance trend" (dr0) row - and the day-mean wear slope the refusal is protecting
 * people from, on the plan's set and on the C17-compliant segment.
 *
 * ⚠️ LABELS. Real-data numbers are IN-SAMPLE REGRESSION PINS: the slope is recorded, never quoted as wear.
 * The synthetic cases are labelled synthetic: they show the gate is not vacuous (it does open for a long
 * enough history), they are not field evidence.
 */
import * as fs from 'fs';
import * as path from 'path';
import { REPO_ROOT } from '../../test-support/backtest/adapters';
import { loadFixture } from '../../test-support/backtest/load';
import { assertMetric, metric } from '../../test-support/backtest/registry';
import { replaySohAtEachCrank } from '../../test-support/backtest/replay';
import {
  B22_ACCEPTANCE, appSegment, crankVerdicts, dayMeanWearSlope, mean, ols, type CrankVerdict,
} from '../../test-support/backtest/sohBacktest';
import {
  MONTHS_REMAINING_MIN_CRANKS, MONTHS_REMAINING_MIN_SPAN_DAYS, computeSoh, internalResistance, resistanceAt25C_Cdr,
} from '../../src/domain/estimation';
import { eolMethods } from '../../src/domain/methods';
import { Chemistry, type CrankEvent } from '../../src/device/contract';

const F733 = '441d644f733a_20260929_20261020';
const F7402 = '441d644f7402_20260925_20261002';
const DAY = 86400;
/** The vehicle screen lists this many cranks (DB.listCranks(deviceId, 40, ...)). */
const SCREEN_CRANKS = 40;

/**
 * The vehicle screen's r0PerDay (src/app/vehicle/[id].tsx), re-stated because it lives inside a component:
 * the source test below fails if the screen's gate lines change.
 */
function screenR0PerDay(gradeCranks: readonly CrankEvent[]): number | null {
  if (gradeCranks.length < MONTHS_REMAINING_MIN_CRANKS) return null;
  const pts = gradeCranks
    .map((c) => {
      const r = internalResistance(c);
      return r != null && c.tempC != null && c.epochS != null ? { d: c.epochS / 86400, r: resistanceAt25C_Cdr(r, c.tempC) } : null;
    })
    .filter((p): p is { d: number; r: number } => p != null);
  if (pts.length < MONTHS_REMAINING_MIN_CRANKS) return null;
  const spanDays = Math.max(...pts.map((p) => p.d)) - Math.min(...pts.map((p) => p.d));
  if (!(spanDays >= MONTHS_REMAINING_MIN_SPAN_DAYS)) return null;
  const fit = ols(pts.map((p) => p.d), pts.map((p) => p.r));
  return fit ? fit.b : null;
}

/** The screen's EOL rows at replay time tS: its 40 newest cranks, graded, into eolMethods. */
function screenEolAt(vs: readonly CrankVerdict[], tS: number, ratedCca: number) {
  const listed = vs.filter((v) => v.t <= tS).slice(-SCREEN_CRANKS).reverse();
  const graded = listed.filter((v) => !v.refusal);
  const last = graded[0] ?? null;
  return eolMethods({
    dR0PerDay: screenR0PerDay(graded.map((v) => v.app)),
    r0At25: last?.crank.rInt != null && last.app.tempC != null ? resistanceAt25C_Cdr(last.crank.rInt, last.app.tempC) : null,
    ratedCca, baselineResistance: null, sohHistory: [],
  });
}

describe('EOL is withheld at 100 % of replay points (refusal pins)', () => {
  it('733a: computeSoh.monthsRemaining and the screen\'s dr0 / soh-regression rows are null at all 95 points', () => {
    const fx = loadFixture(F733);
    const vs = crankVerdicts(fx);
    const pts = replaySohAtEachCrank(fx);
    const withheld = pts.filter((p) => {
      const rows = screenEolAt(vs, p.tS, fx.header.battery.rated_cca);
      return p.soh.monthsRemaining == null && rows.every((r) => r.value == null);
    }).length;
    const frac = withheld / pts.length;
    const m = metric('eol.withheldFrac733a', {
      algorithm: 'eol', unit: 'fraction of replay points', value: frac, n: pts.length, direction: 'higher-is-better', inSample: true,
      role: 'refusal', held: frac >= B22_ACCEPTANCE.eolWithheldFrac, threshold: { op: '>=', value: B22_ACCEPTANCE.eolWithheldFrac },
      baselineKey: 'eol.withheldFrac733a', fixture: F733,
      note: 'Plan B2.2: EOL withheld (null) at 100 % of replay points. 19 days of admitted cranks against a 90-day / 10-crank gate.',
    });
    expect([pts.length, assertMetric(m), m.pass]).toEqual([95, 1, true]);
    // Not even every admitted crank in the fixture together reaches the span: 68 over 19 days.
    const adm = vs.filter((v) => !v.refusal);
    const span = (adm[adm.length - 1].t - adm[0].t) / DAY;
    expect([adm.length, +span.toFixed(1)]).toEqual([68, 19.0]);
    expect(screenR0PerDay(adm.map((v) => v.app))).toBeNull();
  });

  it('7402: null at all 10 points (too few graded cranks, and none at all admitted)', () => {
    const fx = loadFixture(F7402);
    const vs = crankVerdicts(fx);
    const pts = replaySohAtEachCrank(fx);
    const withheld = pts.filter((p) => p.soh.monthsRemaining == null
      && screenEolAt(vs, p.tS, fx.header.battery.rated_cca).every((r) => r.value == null)).length;
    const m = metric('eol.withheldFrac7402', {
      algorithm: 'eol', unit: 'fraction of replay points', value: withheld / pts.length, n: pts.length, direction: 'higher-is-better',
      inSample: true, role: 'refusal', held: withheld === pts.length, threshold: { op: '>=', value: B22_ACCEPTANCE.eolWithheldFrac },
      baselineKey: 'eol.withheldFrac7402', fixture: F7402,
    });
    expect([pts.length, assertMetric(m)]).toEqual([10, 1]);
  });

  it('the screen still gates dr0 on the headline projection\'s 10 cranks over 90 days, and passes no health history', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'src', 'app', 'vehicle', '[id].tsx'), 'utf8');
    expect(src).toMatch(/if \(gradeCranks\.length < MONTHS_REMAINING_MIN_CRANKS\) return null;/);
    expect(src).toMatch(/if \(pts\.length < MONTHS_REMAINING_MIN_CRANKS\) return null;/);
    expect(src).toMatch(/if \(!\(spanDays >= MONTHS_REMAINING_MIN_SPAN_DAYS\)\) return null;/);
    expect(src).toMatch(/DB\.listCranks\(deviceId, 40, /);
    expect(src).toMatch(/sohHistory: \[\],/);
    expect([MONTHS_REMAINING_MIN_CRANKS, MONTHS_REMAINING_MIN_SPAN_DAYS]).toEqual([10, 90]);
  });
});

describe('the gate is not vacuous (synthetic, model-conditional)', () => {
  // A 600 CCA battery whose resistance climbs 0.2 % a day, at 25 °C, one start every `everyDays` days.
  const synth = (n: number, everyDays: number): CrankEvent[] => Array.from({ length: n }, (_, i) => {
    const r = 0.0050 * (1 + 0.002 * i * everyDays);
    const iAt = -800;
    return {
      seq: i + 1, uptimeMs: 0, epochS: 1_790_000_000 + i * everyDays * DAY, vRest: 12.65, vMin: 12.65 + iAt * r,
      iPeak: iAt, iAtVmin: iAt, durationMs: 900, rInt: r, ccaEst: 0, tempC: 25, sampleCount: 4000, flags: 4,
      bucketMs: 0.256, prePoints: 250, vMax: null, iMax: null, tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null,
    } as CrankEvent;
  }).reverse();

  it('40 starts over 39 days (a once-a-day commuter): withheld by both paths', () => {
    const cranks = synth(40, 1);
    const soh = computeSoh({ cranks, ratedCca: 600, chemistry: Chemistry.Flooded, now: cranks[0].epochS! + 60 });
    expect(soh.monthsRemaining).toBeNull();
    expect(screenR0PerDay(cranks)).toBeNull();
    metric('eol.synthCommuterWithheld', {
      algorithm: 'eol', unit: 'withheld (1 = yes)', value: 1, n: 40, direction: 'none', inSample: false, evidence: 'synthetic',
      role: 'refusal', held: true, baselineKey: 'eol.synthCommuterWithheld',
      note: 'Data review 6.4: the old 14-day dr0 gate opened for any car under ~2.9 starts a day.',
    });
  });

  it('10 starts over 90 days opens both paths (the positive control)', () => {
    const cranks = synth(10, 10);
    const soh = computeSoh({ cranks, ratedCca: 600, chemistry: Chemistry.Flooded, now: cranks[0].epochS! + 60 });
    expect(soh.monthsRemaining).not.toBeNull();
    expect(screenR0PerDay(cranks)).not.toBeNull();
  });
});

describe('the day-mean wear slope the refusal protects people from (recorded, not quoted as wear)', () => {
  const fx = loadFixture(F733);
  const adm = crankVerdicts(fx).filter((v) => !v.refusal);

  it('plan set (admitted, after 0.29 incl. the ambiguity window): +51.8 ± 34.6 %/yr, t = 1.49, 14 local days, 58 cranks', () => {
    const w = dayMeanWearSlope(adm.filter((v) => v.rev !== 1))!;
    const m = metric('eol.dayMeanSlopePlan', {
      algorithm: 'eol', unit: '%/yr (ln CDR R25, day means)', value: w.slopePctPerYr, n: w.days, direction: 'none', inSample: true,
      baselineKey: 'eol.dayMeanSlopePlan', fixture: F733,
      note: `Plan B2.2 recorded +51.8 ± 34.6 %/yr (t = 1.49): ± ${w.sePctPerYr.toFixed(1)}, t = ${w.t.toFixed(2)}. Not significant; season, rest mix and capture changes, not wear (data review 6.4).`,
    });
    expect([w.n, w.days, +assertMetric(m).toFixed(1), +w.sePctPerYr.toFixed(1), +w.t.toFixed(2)]).toEqual([58, 14, 51.8, 34.6, 1.49]);
  });

  it('C17-compliant (segment B only, the 4 ambiguity-window cranks out): +60.1 ± 35.0 %/yr, t = 1.72 - still under 2', () => {
    const w = dayMeanWearSlope(adm.filter((v) => appSegment(v.rev) === 'B'))!;
    const m = metric('eol.dayMeanSlopeSegmentB', {
      algorithm: 'eol', unit: '%/yr (ln CDR R25, day means)', value: w.slopePctPerYr, n: w.days, direction: 'none', inSample: true,
      baselineKey: 'eol.dayMeanSlopeSegmentB', fixture: F733, note: `± ${w.sePctPerYr.toFixed(1)} %/yr, t = ${w.t.toFixed(2)}.`,
    });
    expect([w.n, w.days, +assertMetric(m).toFixed(1), +w.sePctPerYr.toFixed(1), +w.t.toFixed(2)]).toEqual([54, 14, 60.1, 35.0, 1.72]);
    expect(w.t).toBeLessThan(2);
  });

  it('per crank (data review 6.4): +30.5 ± 17.2 %/yr on the same 58 - under 2 sigma, and same-day cranks are not independent', () => {
    const set = adm.filter((v) => v.rev !== 1 && v.r25Cdr != null);
    const fit = ols(set.map((v) => v.t / DAY), set.map((v) => v.r25Cdr!))!;
    const mr = mean(set.map((v) => v.r25Cdr))!;
    expect([set.length, +(fit.b * 365 / mr * 100).toFixed(1), +(fit.se * 365 / mr * 100).toFixed(1)]).toEqual([58, 30.5, 17.2]);
  });
});
