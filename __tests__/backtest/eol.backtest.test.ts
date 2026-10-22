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
import { headlineEntries, replaySohAtEachCrank } from '../../test-support/backtest/replay';
import { exported, need } from '../../test-support/backtest/adapters';
import {
  B22_ACCEPTANCE, appSegment, crankVerdicts, dayMeanWearSlope, mean, ols, type CrankVerdict,
} from '../../test-support/backtest/sohBacktest';
import {
  MONTHS_REMAINING_MIN_CRANKS, MONTHS_REMAINING_MIN_SPAN_DAYS, computeSoh, internalResistance, resistanceAt25C_Cdr,
} from '../../src/domain/estimation';
import { eolMethods } from '../../src/domain/methods';
import { Chemistry, type CrankEvent } from '../../src/device/contract';

const F733 = '441d644f733a_20260929_20261020';
/** B3.3 on this checkout (see soh.backtest.test.ts): SOH-5 refuses #71, and the wear trend replaces monthsRemaining. */
const B33 = headlineEntries() != null;
/** Segment B after the EARLY_FW_ERA boundary (drops #19): cranks, local days, %/yr, SE, t. [IN-SAMPLE REGRESSION PIN] */
const EOL_SEG_B_AFTER = [53, 14, 53.4, 34.7, 1.54];
/** The batch-2 admitted set (68): B3.3's admitted set plus #71 (cranks.backtest.test.ts admittedB22). */
const batch2Admitted = (vs: readonly CrankVerdict[]) => vs.filter((v) => !v.refusal || (B33 && v.seq === 71));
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
    // Not even every admitted crank in the fixture together reaches the span: 68 over 19 days (batch-2 set; B3.3
    // admits 67, the same 19 days).
    const adm = batch2Admitted(vs);
    const span = (adm[adm.length - 1].t - adm[0].t) / DAY;
    expect([adm.length, +span.toFixed(1)]).toEqual([68, 19.0]);
    expect(vs.filter((v) => !v.refusal).length).toBe(B33 ? 67 : 68);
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

  /*
   * SUPERSEDED BY B4.1 (C4, SOH-11). This B2.2 pin ("the screen still gates dr0 on the headline
   * projection's 10 cranks over 90 days, and passes no health history") pinned the vehicle screen's own
   * per-crank slope. B4.1 removes that slope (C4: the batch-4 owner removes the deprecated
   * MONTHS_REMAINING_* path) and the screen passes the wear trend instead, whose own gate is stricter:
   * B3.3's acceptance line "publish only nDays >= 20, span >= 90 d, slope > 0, t >= 2" (wearTrend.ts,
   * ratchet wear.minDays 20 / wear.minSpanDays 90, superseding the 10 cranks / 90 days). eolMethods
   * ignored dR0PerDay since B3.3, so the replay metrics above are unchanged either way. On a checkout
   * without B4.1 (baseline mode, main 5fb267f) the original assertions still run.
   */
  it('the screen gates end of life on a measured trend, never a per-crank slope, and passes no health history (B2.2 pin, superseded by B4.1 where present)', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'src', 'app', 'vehicle', '[id].tsx'), 'utf8');
    if (/wear: summary\.wear \?\? null/.test(src)) {
      // B4.1: no slope of its own, no months-remaining gate, the wear trend into eolMethods.
      expect(src).not.toMatch(/MONTHS_REMAINING_MIN_CRANKS|MONTHS_REMAINING_MIN_SPAN_DAYS/);
      expect(src).not.toMatch(/dR0PerDay/);
      expect(src).not.toMatch(/monthsRemaining/);
      expect(src).toMatch(/eolMethods\(\{[\s\S]{0,200}wear: summary\.wear \?\? null,/);
      expect(src).not.toMatch(/sohHistory:/);
      expect([exported<number>('src/domain/wearTrend', 'WEAR_MIN_DAYS'), exported<number>('src/domain/wearTrend', 'WEAR_MIN_SPAN_DAYS')]).toEqual([20, 90]);
    } else {
      expect(src).toMatch(/if \(gradeCranks\.length < MONTHS_REMAINING_MIN_CRANKS\) return null;/);
      expect(src).toMatch(/if \(pts\.length < MONTHS_REMAINING_MIN_CRANKS\) return null;/);
      expect(src).toMatch(/if \(!\(spanDays >= MONTHS_REMAINING_MIN_SPAN_DAYS\)\) return null;/);
      expect(src).toMatch(/sohHistory: \[\],/);
    }
    expect(src).toMatch(/DB\.listCranks\(deviceId, 40, /);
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

  it(B33 ? 'B3.3: the screen\'s gate still opens at 10 starts over 90 days; computeSoh\'s projection is gone and the wear trend opens instead' : '10 starts over 90 days opens both paths (the positive control)', () => {
    const cranks = synth(10, 10);
    const soh = computeSoh({ cranks, ratedCca: 600, chemistry: Chemistry.Flooded, now: cranks[0].epochS! + 60 });
    expect(screenR0PerDay(cranks)).not.toBeNull();
    if (!B33) {
      expect(soh.monthsRemaining).not.toBeNull();
      return;
    }
    // ⚠️ SUPERSEDES B2.2's "computeSoh.monthsRemaining opens" (C4: always null; SOH-11 replaces it). The positive
    // control moves to the wear trend: 25 rested day means over 120 days rising 0.2 %/day publish.
    expect(soh.monthsRemaining).toBeNull();
    type WT = typeof import('../../src/domain/wearTrend');
    const wearTrend = need<WT['wearTrend']>('src/domain/wearTrend', 'wearTrend', 'eol positive control')!;
    const daily = synth(25, 5).map((c) => ({ ...c, restClass: 'rested' as const, captureRev: 3 }));
    const w = wearTrend(daily, { ratedCca: 600, chemistry: Chemistry.Flooded, nowS: daily[0].epochS! + 60, tzOffsetS: 0 });
    expect([w.status, w.nDays, w.spanDays]).toEqual(['published', 25, 120]);
  });
});

describe('the day-mean wear slope the refusal protects people from (recorded, not quoted as wear)', () => {
  const fx = loadFixture(F733);
  // The batch-2 admitted set: these slopes are recorded descriptions of the data B2.2 measured.
  const adm = batch2Admitted(crankVerdicts(fx));

  it('plan set (admitted, after 0.29 incl. the ambiguity window): +51.8 ± 34.6 %/yr, t = 1.49, 14 local days, 58 cranks', () => {
    const w = dayMeanWearSlope(adm.filter((v) => v.rev !== 1))!;
    const m = metric('eol.dayMeanSlopePlan', {
      algorithm: 'eol', unit: '%/yr (ln CDR R25, day means)', value: w.slopePctPerYr, n: w.days, direction: 'none', inSample: true,
      baselineKey: 'eol.dayMeanSlopePlan', fixture: F733,
      note: `Plan B2.2 recorded +51.8 ± 34.6 %/yr (t = 1.49): ± ${w.sePctPerYr.toFixed(1)}, t = ${w.t.toFixed(2)}. Not significant; season, rest mix and capture changes, not wear (data review 6.4).`,
    });
    expect([w.n, w.days, +assertMetric(m).toFixed(1), +w.sePctPerYr.toFixed(1), +w.t.toFixed(2)]).toEqual([58, 14, 51.8, 34.6, 1.49]);
  });

  it('segment B only (C17), and after the EARLY_FW_ERA trend boundary (10-02 04:38:53Z, plan 4.2): still under t = 2', () => {
    // ⚠️ RELABELLED AND NARROWED (B3.3, B2.2 review): this was "C17-compliant: +60.1 ± 35.0 %/yr, t = 1.72 on 54
    // cranks / 14 days", but segment B begins at #19 (0.30.0, 10-02 03:46Z), inside the EARLY_FW_ERA annotation,
    // which is a trend boundary: fits split there. Segment B alone (spanning the boundary) is kept as a labelled
    // figure; the compliant fit drops the cranks before the boundary.
    const segB = adm.filter((v) => appSegment(v.rev) === 'B');
    const spanning = dayMeanWearSlope(segB)!;
    // ⚠️ ONE KEY, ONE QUANTITY (B3.3 review round 3). Round 1 kept the baselineKey 'eol.dayMeanSlopeSegmentB'
    // and changed what it measured (60.1 -> 53.4 %/yr), so the before/after table compared two quantities.
    // The original key keeps the original (spanning) definition; the compliant fit has its own key.
    const ms = metric('eol.dayMeanSlopeSegmentB', {
      algorithm: 'eol', unit: '%/yr (ln CDR R25, day means)', value: spanning.slopePctPerYr, n: spanning.days, direction: 'none', inSample: true,
      baselineKey: 'eol.dayMeanSlopeSegmentB', fixture: F733,
      note: `Segment B, spanning the EARLY_FW_ERA boundary (the B2.2 definition): ± ${spanning.sePctPerYr.toFixed(1)} %/yr, t = ${spanning.t.toFixed(2)}.`,
    });
    expect([spanning.n, spanning.days, +assertMetric(ms).toFixed(1), +spanning.sePctPerYr.toFixed(1), +spanning.t.toFixed(2)]).toEqual([54, 14, 60.1, 35.0, 1.72]);
    const EARLY_FW_ERA_END_S = Date.UTC(2026, 9, 2, 4, 38, 53) / 1000; // true clock = board clock there (no shift)
    const w = dayMeanWearSlope(segB.filter((v) => v.t >= EARLY_FW_ERA_END_S))!;
    const m = metric('eol.dayMeanSlopeSegmentBAfterBoundary', {
      algorithm: 'eol', unit: '%/yr (ln CDR R25, day means)', value: w.slopePctPerYr, n: w.days, direction: 'none', inSample: true,
      baselineKey: 'eol.dayMeanSlopeSegmentBAfterBoundary', fixture: F733,
      note: `Segment B after the EARLY_FW_ERA boundary: ± ${w.sePctPerYr.toFixed(1)} %/yr, t = ${w.t.toFixed(2)} (spanning it: +60.1 ± 35.0, t 1.72, eol.dayMeanSlopeSegmentB).`,
    });
    expect([w.n, w.days, +assertMetric(m).toFixed(1), +w.sePctPerYr.toFixed(1), +w.t.toFixed(2)]).toEqual(EOL_SEG_B_AFTER);
    expect(w.t).toBeLessThan(2);
  });

  it('per crank (data review 6.4): +30.5 ± 17.2 %/yr on the same 58 - under 2 sigma, and same-day cranks are not independent', () => {
    const set = adm.filter((v) => v.rev !== 1 && v.r25Cdr != null);
    const fit = ols(set.map((v) => v.t / DAY), set.map((v) => v.r25Cdr!))!;
    const mr = mean(set.map((v) => v.r25Cdr))!;
    expect([set.length, +(fit.b * 365 / mr * 100).toFixed(1), +(fit.se * 365 / mr * 100).toFixed(1)]).toEqual([58, 30.5, 17.2]);
  });
});
