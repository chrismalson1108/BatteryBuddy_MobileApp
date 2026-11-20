/**
 * B4.4 ALERTS: the alerts follow the qualified figures (SOH-10, PRE-3/PRE-4 bodies, TEM-5, TEM-2,
 * TEM-6(4), SOH-13, the alternator-low interval verdict, the SoC gate mapping), and amendments C1, C2,
 * C14 with decisions D51 and D52.
 *
 * ⚠️ EVERYTHING HERE IS SYNTHETIC (model-conditional, not evidence). The real-data replay against
 * batch-1 head is __tests__/alertReplay.backtest.test.ts.
 */
import { Chemistry, CFlag, TFlag, CHARGING_VOLTS, type CrankEvent, type Telemetry } from '../src/device/contract';
import {
  alertPassPlan, countCeilingPct, evaluateAlerts, kindsToKeepOpen, shouldClear, socLevel,
  LEGACY_ASSUMED_RATING_TEXT, NO_START_ENGINE_LOOK_S, SOC_POINT_CONFIDENCE, WIDTH_REASON,
  type AlertContext, type Candidate,
} from '../src/domain/alerts';
import { ALL_GRADE_CAPTION, SOH_CLEAR_ABOVE } from '../src/domain/sohEstimation';
import {
  chargeFigure, computeSoh, initialSocState, stepSoc, cdrTempFactor, expectedNewResistance,
  LEGACY_ASSUMED_RATED_CCA, type GradedCrank, type SocState, type SohResult,
} from '../src/domain/estimation';
import { ocvFromSoc } from '../src/domain/chemistry';
import { countWindowFromLog, phoneCountQualified, type BoardCountInput } from '../src/domain/socCharge';
import { qualify, TIER_CONFIDENCE, type Qualified } from '../src/domain/qualifier';
import { parkedDraw, type ParkedDraw } from '../src/domain/parasitic';
import { chargeAlertInputs, openParkOf, openTempSensorFault, parkedForAlert, PARK_READ_FRESH_S } from '../src/domain/alertInputs';
import { makeBattery } from '../test-support/synth/battery';
import { asFixture, makeScenario } from '../test-support/synth/scenario';
import { makeRng } from '../test-support/synth/noise';
import { LOG_GAP_S } from '../src/domain/restClock';
import { KNOWN_ANNOTATIONS, KNOWN_CONTINUATIONS, TEMP_FROZEN_733A_SEED, knownAnnotationRow, knownContinuationRow, type DqAnnotation } from '../src/domain/dataQuality';

const NOW = 1_800_000_000;
const ctx = (over: Partial<AlertContext> = {}): AlertContext => ({
  vehicleName: 'Car', telemetry: null, socState: null, soh: null, recentCranks: [], installedAt: null, lastSeenAt: null, now: NOW, ...over,
});
const kinds = (c: AlertContext) => evaluateAlerts(c).map((a) => a.kind);
const one = (c: AlertContext, kind: string) => evaluateAlerts(c).find((a) => a.kind === kind);
const telem = (over: Partial<Telemetry>): Telemetry => ({
  uptimeMs: 1, volts: 12.6, amps: -0.02, tempC: 20, soc: null, soh: null, netAh: 0, crankCount: 0, flags: TFlag.AT_REST, receivedAt: NOW, ...over,
});
const legacySoc = (over: Partial<SocState> = {}): SocState => ({
  soc: 0.8, confidence: 0.9, restedSeconds: 7200, secondsSinceAnchor: 0, driftAh: 0, anchored: true, ...over,
} as SocState);
/** A charge qualifier: value and band EDGES in percent, at a tier. */
const chargeQ = (value: number, lo: number, hi: number, tier: Qualified['tier']): Qualified => ({
  quantity: 'charge_pct', value, lo, hi, tier, caps: [], terms: [], reason: '', unlocks: [],
} as unknown as Qualified);
/** A health result in computeSoh's full shape (the SOH-8 fields present). */
const sohR = (over: Partial<SohResult>): SohResult => ({
  soh: 0.7, sohByArrhenius: null, confidence: 0.9, resistance: 0.006, estimatedCca: 420, basis: 'rated', band: 'watch',
  headlineSet: 'rested', caption: null, precisionLo: 0.68, precisionHi: 0.72, coverage: 0.9, asOfEpochS: NOW, segment: 'B',
  q: { quantity: 'health_pct', value: 70, lo: 60, hi: 80, tier: 'estimated', caps: [], terms: [], reason: '', unlocks: [] } as unknown as Qualified,
  subsets: {} as SohResult['subsets'], legacy: { soh: null, band: 'unknown', confidence: 0, n: 0 },
  factors: [], cranksSeen: 10, cranksUsable: 10, monthsRemaining: null, ...over,
});

/* ===================================================================== SoH */

// RE-PINNED by B5.3 (B4.8 review round 4, handed to B5.3): a body now prints the health exactly as the screen does,
// through qualifier.displayText on the result's own tier ('≈N%', on the 5 % grid when Rough), never a bare 1 %
// figure the screen does not show; the precision range keeps its outward-rounded edges. These hand-built results
// carry an Estimated qualifier, so they read '≈N%' to the whole percent.
describe('SOH-10: soh alert bodies follow the qualified figure; months never single', () => {
  test('replace band: "<v>: replace the battery", health with its precision range and the implied CCA', () => {
    const a = one(ctx({ soh: sohR({ soh: 0.55, band: 'replace', precisionLo: 0.53, precisionHi: 0.58, estimatedCca: 330 }) }), 'soh_replace')!;
    expect([a.severity, a.title, a.body]).toEqual(['critical', 'Car: replace the battery', 'Health ≈55% (range 53-58 %), cranking like a 330 CCA battery.']);
  });
  test('threshold band: "at the replace threshold", on the line within uncertainty, and the reference spread from the derate term', () => {
    const q = qualify('health_pct', 66, [{ id: 'derate', label: 'd', lo: 66 * (1 - 0.35 / 0.42), hi: 66 * (0.5 / 0.42 - 1), resolved: true } as never]);
    const a = one(ctx({ soh: sohR({ soh: 0.66, band: 'threshold', precisionLo: 0.64, precisionHi: 0.68, q }) }), 'soh_replace')!;
    expect(a.title).toBe('Car: battery is at the replace threshold');
    expect(a.body).toBe('Health ≈66% (range 64-68 %): on the replacement line within measurement uncertainty.');
    expect(a.body).not.toContain('rule-of-thumb');   // E21: no health range on screen, in an alert either
  });
  test('watch band: the range, and no months figure (monthsRemaining is always null now)', () => {
    const a = one(ctx({ soh: sohR({ soh: 0.72, band: 'watch', monthsRemaining: 14 }) }), 'soh_watch')!;
    expect(a.body).toBe('Health ≈72% (range 68-72 %). Still starting reliably, but plan a replacement.');
    expect(a.body).not.toMatch(/month/i);
  });
  // RE-PINNED by B5.3 review round 2 (wording only): the all-grade caption is ALL_GRADE_CAPTION.
  test('C2 all-grade caption carried into the body', () => {
    const a = one(ctx({ soh: sohR({ soh: 0.6, band: 'replace', headlineSet: 'all-grade', caption: ALL_GRADE_CAPTION, estimatedCca: null, precisionLo: 0.58, precisionHi: 0.63 }) }), 'soh_replace')!;
    expect(a.body).toBe('Health ≈60% (range 58-63 %), from measurement-grade starts, including starts not known to follow 8 h of rest.');
  });
  test('B5.3 review round 2: a Rough point is never printed outside its own range - the range widens to it, never narrows', () => {
    const roughQ = (v: number) => ({ quantity: 'health_pct', value: v, lo: v - 10, hi: v + 10, tier: 'rough', caps: ['few-starts'], terms: [], reason: '', unlocks: [] } as unknown as Qualified);
    // soh 0.674 on [0.662, 0.688]: the point rounds to 65 on the 5-point grid, below the outward edge 66.
    const a = one(ctx({ soh: sohR({ soh: 0.674, band: 'threshold', precisionLo: 0.662, precisionHi: 0.688, q: roughQ(67.4) }) }), 'soh_replace')!;
    expect(a.body).toMatch(/^Health ≈65% \(range 65-69 %\)/);
    // And above: soh 0.676 on [0.664, 0.674] rounds to 70, over the outward edge 68 (hi edge widens to 70).
    const b = one(ctx({ soh: sohR({ soh: 0.676, band: 'threshold', precisionLo: 0.664, precisionHi: 0.674, q: roughQ(67.6) }) }), 'soh_replace')!;
    expect(b.body).toMatch(/^Health ≈70% \(range 66-70 %\)/);
    // A point already inside its range leaves the outward edges exactly as before.
    const c = one(ctx({ soh: sohR({ soh: 0.66, band: 'threshold', precisionLo: 0.64, precisionHi: 0.68, q: roughQ(66) }) }), 'soh_replace')!;
    expect(c.body).toMatch(/^Health ≈65% \(range 64-68 %\)/);
  });
  test('E4 (1): a good rested headline beside a soh_watch from restarts says which starts each figure is over', () => {
    const a = one(ctx({ soh: sohR({ soh: 0.9, band: 'good', precisionLo: 0.88, precisionHi: 0.92, legacy: { soh: 0.70, band: 'watch', confidence: 0.9, n: 10 } }) }), 'soh_watch')!;
    // Round-2 review (D16): today's rule raises, but its body prints no number; the qualified overnight figure stays.
    // RE-PINNED by B5.5 (wording only, OPEN_WORK E4 build-59 item 3): "including restarts after a drive, which read
    // lower" claimed what the newest-10 set does not guarantee (its starts may simply be of unknown rest); now
    // "including starts not known to follow 8 h of rest, which can read lower". No raise rule or figure changed.
    // E8 (firmware 0.40.0): the watch line is printed on the linear scale, 75 % (the 0.80 ratio restated).
    expect(a.body).toBe('The newest measurement-grade starts, rested or not, put the battery\'s health below the watch line (75 %); no measured figure with a range is published for them. The overnight-start figure reads ≈90% (range 88-92 %), good; this warning is from the newest starts of any kind, including starts not known to follow 8 h of rest, which can read lower. Still starting reliably, but plan a replacement.');
    expect(a.body).not.toMatch(/70/);
  });
  test('round-2 review (D16): the legacy-only bodies say which side of the line, never the number', () => {
    // E8: legacy points restated on the linear scale (0.55 / 0.72 ratio -> 0.18 / 0.61); the lines print 46 / 75 %.
    const r = one(ctx({ soh: sohR({ soh: Number.NaN, band: 'unknown', q: null, precisionLo: null, precisionHi: null, legacy: { soh: 0.18, band: 'replace', confidence: 0.9, n: 10 } }) }), 'soh_replace')!;
    expect(r.body).toBe('The newest measurement-grade starts, rested or not, put the battery\'s health below the replace line (46 %); no measured figure with a range is published for them. Below the point where a cold morning is likely to leave you stranded.');
    const w = one(ctx({ soh: sohR({ soh: Number.NaN, band: 'unknown', q: null, precisionLo: null, precisionHi: null, legacy: { soh: 0.61, band: 'watch', confidence: 0.9, n: 10 } }) }), 'soh_watch')!;
    expect(w.body).toBe('The newest measurement-grade starts, rested or not, put the battery\'s health below the watch line (75 %); no measured figure with a range is published for them. Still starting reliably, but plan a replacement.');
    for (const b of [r.body, w.body]) expect(b).not.toMatch(/18|61|about/);
  });
  test('round-2 review: no alert from a WITHHELD health figure (the qualified rule needs q shown); legacy is untouched', () => {
    const withheld = { quantity: 'health_pct', value: null, lo: null, hi: null, tier: 'withheld', caps: ['no-rating'], terms: [], reason: 'no battery rating', unlocks: [] } as unknown as Qualified;
    // (a) q withheld, band watch / replace at high confidence, legacy with no figure: no soh alert at all.
    expect(kinds(ctx({ soh: sohR({ soh: 0.74, band: 'watch', confidence: 0.98, precisionLo: 0.73, precisionHi: 0.76, q: withheld }) }))).toEqual([]);
    expect(kinds(ctx({ soh: sohR({ soh: 0.62, band: 'replace', confidence: 0.98, precisionLo: 0.61, precisionHi: 0.63, estimatedCca: 371, q: withheld }) }))).toEqual([]);
    // q null (computeSoh had no figure) is no figure either.
    expect(kinds(ctx({ soh: sohR({ soh: 0.74, band: 'watch', q: null }) }))).toEqual([]);
    // (b) q withheld with a legacy figure: only the legacy body, with no precision range and no number.
    const b = evaluateAlerts(ctx({ soh: sohR({ soh: 0.62, band: 'replace', confidence: 0.98, precisionLo: 0.61, precisionHi: 0.63, estimatedCca: 371, q: withheld,
      legacy: { soh: 0.33, band: 'replace', confidence: 0.9, n: 10 } }) })).filter((a) => a.kind.startsWith('soh_'));   // E8: 0.6 ratio = 0.33 linear
    expect(b.map((a) => a.kind)).toEqual(['soh_replace']);
    expect(b[0].body).toMatch(/^The newest measurement-grade starts, rested or not, put the battery's health below the replace line \(46 %\)/);
    expect(b[0].body).not.toMatch(/range \d|Health \d|371|62 %|33 %/);
    // A good band with a withheld q never quotes its figure beside a legacy watch.
    const g = one(ctx({ soh: sohR({ soh: 0.9, band: 'good', precisionLo: 0.88, precisionHi: 0.92, q: withheld, legacy: { soh: 0.70, band: 'watch', confidence: 0.9, n: 10 } }) }), 'soh_watch')!;
    expect(g.body).not.toMatch(/overnight|90 %|88-92/);
  });
  test('round-2 review, reproduced through computeSoh: a commissioning baseline on an unrated battery (source none) withholds q; only legacy raises', () => {
    const rNew = expectedNewResistance(600, Chemistry.Flooded);
    const cr = (k: number): GradedCrank[] => Array.from({ length: 10 }, (_, i) => ({
      seq: i + 1, uptimeMs: 0, epochS: NOW - (10 - i) * 86400, vRest: 12.6, vMin: 12.6 - 250 * rNew * k, iPeak: -250, durationMs: 600,
      rInt: rNew * k, ccaEst: 0, tempC: 25, sampleCount: 0, bucketMs: null, prePoints: 0, vMax: null, iMax: null, iAtVmin: null,
      tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null, flags: CFlag.TEMP_VALID, restClass: 'rested', captureRev: 3,
    } as GradedCrank)).reverse();
    // E8: 1.33x is 67 % linear (watch), 1.6x 40 % (replace) - the same bands as the ratio; the lines print 75 / 46 %.
    for (const [k, kind, line] of [[1.33, 'soh_watch', 'watch line (75 %)'], [1.6, 'soh_replace', 'replace line (46 %)']] as const) {
      const s = computeSoh({ cranks: cr(k), legacyCranks: cr(k), ratedCca: null, ratedCcaSource: 'none', baselineResistance: rNew,
        chemistry: Chemistry.Flooded, now: NOW, legacyAssumedRatedCca: LEGACY_ASSUMED_RATED_CCA });
      expect([s.basis, s.q?.tier, s.q?.reason, s.confidence >= 0.4]).toEqual(['baseline', 'withheld', 'no battery rating', true]);
      expect(s.band).not.toBe('unknown');
      // The qualified rule refuses it; today's rule (legacy) raises the same kind, so D51 parity holds.
      const soh = evaluateAlerts(ctx({ soh: s })).filter((a) => a.kind.startsWith('soh_'));
      expect(soh.map((a) => a.kind)).toEqual([kind]);
      expect(soh[0].body).toContain(line);
      expect(soh[0].body).not.toMatch(/\(range \d|Health \d|cranking like/);
      // Without a legacy figure nothing is raised from the withheld figure.
      expect(kinds(ctx({ soh: { ...s, legacy: { soh: null, band: 'unknown', confidence: 0, n: 0 } } }))).toEqual([]);
    }
  });
  test('refusals: no soh alert from an unknown band or confidence under 0.4 (either rule)', () => {
    expect(kinds(ctx({ soh: sohR({ soh: 0.5, band: 'unknown' }) }))).toEqual([]);
    expect(kinds(ctx({ soh: sohR({ soh: 0.5, band: 'replace', confidence: 0.39 }) }))).toEqual([]);
    expect(kinds(ctx({ soh: sohR({ soh: Number.NaN, band: 'unknown', legacy: { soh: 0.5, band: 'replace', confidence: 0.39, n: 10 } }) }))).toEqual([]);
  });
});

// ⚠️ E8 (firmware 0.40.0): the clear line is the 0.85 ratio restated at the same resistance, SOH_CLEAR_ABOVE =
// 2 - 1/0.85 = 82.35 % linear. The synthetic edges below sit exactly on it (does not clear) or just over it.
describe('C2: an unknown or withheld health never clears an open soh alert; the precision interval must clear 85 %', () => {
  const clears = (s: SohResult) => shouldClear('soh_replace', ctx({ soh: s })) && shouldClear('soh_watch', ctx({ soh: s }));
  test('clears only on a known band, a qualifier shown, and precisionLo above 0.85', () => {
    expect(clears(sohR({ soh: 0.92, band: 'good', precisionLo: 0.86, precisionHi: 0.95 }))).toBe(true);
    expect(clears(sohR({ soh: 0.92, band: 'good', precisionLo: SOH_CLEAR_ABOVE, precisionHi: 0.95 }))).toBe(false);
    expect(clears(sohR({ soh: 0.92, band: 'good', precisionLo: 0.86, q: { ...sohR({}).q!, tier: 'withheld', value: null } as Qualified }))).toBe(false);
    expect(clears(sohR({ soh: 0.92, band: 'good', precisionLo: 0.86, q: null }))).toBe(false);
    expect(clears(sohR({ soh: 0.92, band: 'good', precisionLo: null }))).toBe(false);
    expect(clears(sohR({ soh: Number.NaN, band: 'unknown', precisionLo: null, q: null }))).toBe(false);
    // computeSoh's old 'insufficient data' shape (soh 1, band unknown) never clears.
    expect(clears(sohR({ soh: 1, band: 'unknown' }))).toBe(false);
  });
  test('never sooner than today: a legacy figure at or under 85 % holds it open even when the rested headline clears', () => {
    expect(clears(sohR({ soh: 0.92, band: 'good', precisionLo: 0.9, legacy: { soh: 0.82, band: 'watch', confidence: 0.9, n: 10 } }))).toBe(false);
    expect(clears(sohR({ soh: 0.92, band: 'good', precisionLo: 0.9, legacy: { soh: 0.9, band: 'good', confidence: 0.9, n: 10 } }))).toBe(true);
    // Round-2 review: batch-1 compared its point with 85 % whatever the confidence, so a legacy point at or
    // under 85 % holds the alert at a confidence under the 0.4 raise gate too; an unknown legacy band (n < 3) does not.
    expect(clears(sohR({ soh: 0.92, band: 'good', precisionLo: 0.9, legacy: { soh: 0.82, band: 'watch', confidence: 0.2, n: 4 } }))).toBe(false);
    expect(clears(sohR({ soh: 0.92, band: 'good', precisionLo: 0.9, legacy: { soh: SOH_CLEAR_ABOVE, band: 'good', confidence: 0.1, n: 3 } }))).toBe(false);
    expect(clears(sohR({ soh: 0.92, band: 'good', precisionLo: 0.9, legacy: { soh: 0.7, band: 'unknown', confidence: 0, n: 2 } }))).toBe(true);
  });
  test('C2 lifecycle: open soh_replace, then 60 days with no admitted crank, or with frozen cranks only: it stays open', () => {
    const rNew = expectedNewResistance(600, Chemistry.Flooded);
    const worn: GradedCrank[] = Array.from({ length: 10 }, (_, i) => ({
      seq: i + 1, uptimeMs: 0, epochS: NOW - (10 - i) * 86400, vRest: 12.6, vMin: 12.6 - 250 * rNew * 2, iPeak: -250, durationMs: 600,
      rInt: rNew * 2, ccaEst: 0, tempC: 25, sampleCount: 0, bucketMs: null, prePoints: 0, vMax: null, iMax: null, iAtVmin: null,
      tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null, flags: CFlag.TEMP_VALID, restClass: 'rested', captureRev: 3,
    } as GradedCrank)).reverse();
    const at = (cranks: GradedCrank[], now: number) => computeSoh({ cranks, legacyCranks: cranks, ratedCca: 600, chemistry: Chemistry.Flooded, now });
    const first = at(worn, NOW);
    expect(kinds(ctx({ soh: first }))).toContain('soh_replace');
    let open = ['soh_replace'];
    for (let d = 1; d <= 60; d++) {
      const later = NOW + d * 86400;
      // The headline window empties, so the qualified band goes unknown; frozen cranks are refused.
      const frozen = worn.map((c) => ({ ...c, epochS: (c.epochS ?? 0) + d * 86400, tempFrozen: true }));
      for (const s of [computeSoh({ cranks: [], legacyCranks: worn, ratedCca: 600, chemistry: Chemistry.Flooded, now: later }), at(frozen, later)]) {
        const c = ctx({ soh: s, now: later });
        const p = alertPassPlan(open, evaluateAlerts(c), c);
        const next = [...new Set([...p.raise.map((x) => x.kind), ...p.keepOpen])];
        expect(next).toContain('soh_replace');
        open = next;
      }
    }
  });
  test('C2 subset gap: a car that never rests 8 h (restarts only) at the replace line still raises soh_replace, as batch-1 did', () => {
    const rNew = expectedNewResistance(600, Chemistry.Flooded);
    const restarts: GradedCrank[] = Array.from({ length: 10 }, (_, i) => ({
      seq: i + 1, uptimeMs: 0, epochS: NOW - (10 - i) * 86400, vRest: 12.6, vMin: 12.6 - 250 * rNew * 2.2 * cdrTempFactor(25), iPeak: -250,
      durationMs: 600, rInt: rNew * 2.2 * cdrTempFactor(25), ccaEst: 0, tempC: 25, sampleCount: 0, bucketMs: null, prePoints: 0,
      vMax: null, iMax: null, iAtVmin: null, tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null, flags: CFlag.TEMP_VALID,
      restClass: 'restart', captureRev: 3,
    } as GradedCrank)).reverse();
    const s = computeSoh({ cranks: restarts, legacyCranks: restarts, ratedCca: 600, chemistry: Chemistry.Flooded, now: NOW });
    // Batch-1's rule is `legacy` (newest measurement-grade starts, any rest): it raises replace here.
    expect(s.legacy.band).toBe('replace');
    expect(one(ctx({ soh: s }), 'soh_replace')?.severity).toBe('critical');
  });
});

describe('SOH-10 lifecycle: one condition at two depths is never open twice', () => {
  const pass = (open: string[], c: AlertContext) => {
    const p = alertPassPlan(open, evaluateAlerts(c), c);
    return [...new Set([...p.raise.map((x) => x.kind), ...p.keepOpen])].sort();
  };
  test('watch then threshold: soh_replace raises and the open soh_watch resolves as superseded', () => {
    let open = pass([], ctx({ soh: sohR({ soh: 0.72, band: 'watch', precisionLo: 0.7, precisionHi: 0.74 }) }));
    expect(open).toEqual(['soh_watch']);
    open = pass(open, ctx({ soh: sohR({ soh: 0.66, band: 'threshold', precisionLo: 0.64, precisionHi: 0.68 }) }));
    expect(open).toEqual(['soh_replace']);
  });
  test('threshold then watch (point 66 %, interval 65.2-67 %): soh_replace stays open and no soh_watch is raised beside it', () => {
    let open = pass([], ctx({ soh: sohR({ soh: 0.66, band: 'threshold', precisionLo: 0.64, precisionHi: 0.68 }) }));
    expect(open).toEqual(['soh_replace']);
    const watch = ctx({ soh: sohR({ soh: 0.66, band: 'watch', precisionLo: 0.652, precisionHi: 0.67 }) });
    expect(kinds(watch)).toEqual(['soh_watch']);
    open = pass(open, watch);
    expect(open).toEqual(['soh_replace']);
    expect(kindsToKeepOpen(['soh_replace', 'soh_watch'], [], watch)).toEqual(['soh_replace']);
  });
});

describe('D16 against D51, PROVISIONAL (OPEN_WORK E4): an unrated battery keeps today\'s soh alert, graded at an assumed 600 CCA', () => {
  const rNew = expectedNewResistance(600, Chemistry.Flooded);
  const worn: GradedCrank[] = Array.from({ length: 10 }, (_, i) => ({
    seq: i + 1, uptimeMs: 0, epochS: NOW - (10 - i) * 86400, vRest: 12.6, vMin: 12.6 - 250 * rNew * 2, iPeak: -250, durationMs: 600,
    rInt: rNew * 2, ccaEst: 0, tempC: 25, sampleCount: 0, bucketMs: null, prePoints: 0, vMax: null, iMax: null, iAtVmin: null,
    tVminMs: null, tIpeakMs: null, tRecoverMs: null, tCatchMs: null, flags: CFlag.TEMP_VALID, restClass: 'rested', captureRev: 3,
  } as GradedCrank)).reverse();
  test('the headline stays ungraded (D16); the alert input is graded at 600 and the body says the rating is assumed and asks for it', () => {
    const s = computeSoh({ cranks: worn, legacyCranks: worn, ratedCca: null, chemistry: Chemistry.Flooded, now: NOW, legacyAssumedRatedCca: LEGACY_ASSUMED_RATED_CCA });
    expect(s.band).toBe('unknown');
    expect(s.q).toBeNull();
    expect([s.legacy.band, s.legacy.ratingAssumed]).toEqual(['replace', true]);
    const a = one(ctx({ soh: s }), 'soh_replace')!;
    expect(a.body).toContain(LEGACY_ASSUMED_RATING_TEXT);
    // D16: the grade against the assumed 600 CCA is never printed as a number (round-2 review).
    expect(a.body).not.toMatch(/Health about|\d+ % from/);
    expect(a.body).toMatch(/below the replace line \(46 %\)/);   // E8
    // A rated battery's legacy is never marked assumed, and without the assumed rating there is no figure.
    expect(computeSoh({ cranks: worn, legacyCranks: worn, ratedCca: 600, chemistry: Chemistry.Flooded, now: NOW, legacyAssumedRatedCca: 600 }).legacy.ratingAssumed).toBeUndefined();
    expect(computeSoh({ cranks: worn, legacyCranks: worn, ratedCca: null, chemistry: Chemistry.Flooded, now: NOW }).legacy.soh).toBeNull();
  });
  test('the same grade batch-1 code gave: legacy at the assumed 600 equals legacy at a rated 600', () => {
    const assumed = computeSoh({ cranks: worn, legacyCranks: worn, ratedCca: null, chemistry: Chemistry.Flooded, now: NOW, legacyAssumedRatedCca: 600 });
    const rated = computeSoh({ cranks: worn, legacyCranks: worn, ratedCca: 600, chemistry: Chemistry.Flooded, now: NOW });
    expect(assumed.legacy.soh).toBeCloseTo(rated.legacy.soh!, 12);
    expect(assumed.legacy.band).toBe(rated.legacy.band);
  });
});

/* ===================================================================== SoC */

describe('C1 / D51: four SoC rules, any one raises; the most severe wins', () => {
  test('today\'s rule on the legacy integrator is unchanged (confidence >= 0.5, rested > 1800 s)', () => {
    expect(kinds(ctx({ socState: legacySoc({ soc: 0.3 }) }))).toEqual(['soc_critical']);
    expect(kinds(ctx({ socState: legacySoc({ soc: 0.45 }) }))).toEqual(['soc_low']);
    expect(kinds(ctx({ socState: legacySoc({ soc: 0.3, confidence: 0.49 }) }))).toEqual([]);
    expect(kinds(ctx({ socState: legacySoc({ soc: 0.3, restedSeconds: 1800 }) }))).toEqual([]);
  });
  test('the band rule: the whole band under the line at ANY tier not withheld (Rough counts); q.lo / q.hi are edges', () => {
    expect(socLevel(ctx({ charge: chargeQ(30, 5, 40, 'rough') }))).toEqual({ level: 'low', by: ['band'] });
    expect(socLevel(ctx({ charge: chargeQ(20, 5, 34.9, 'rough') }))).toEqual({ level: 'critical', by: ['band'] });
    expect(socLevel(ctx({ charge: chargeQ(30, 5, 50, 'rough') })).level).toBeNull();             // touching the line: inconclusive
    expect(socLevel(ctx({ charge: { ...chargeQ(30, 5, 40, 'withheld'), value: null, lo: null, hi: null } as Qualified })).level).toBeNull();
  });
  test('the point rule only at Estimated or better (TIER_CONFIDENCE >= 0.5, today\'s number)', () => {
    expect(SOC_POINT_CONFIDENCE).toBe(0.5);
    expect(TIER_CONFIDENCE.estimated).toBe(0.5);
    expect(socLevel(ctx({ charge: chargeQ(45, 40, 52, 'estimated') }))).toEqual({ level: 'low', by: ['point'] });
    expect(socLevel(ctx({ charge: chargeQ(45, 30, 60, 'rough') })).level).toBeNull();
  });
  test('the body names the figure that raised it and quotes the displayed figure as the app shows it (displayText / displayRange)', () => {
    expect(one(ctx({ charge: chargeQ(30, 5, 40, 'rough') }), 'soc_low')!.body)
      .toBe('Charge is ≈30% (5–40%, Rough). A longer drive or a charger would bring it back up.');
    // Today's rule raises (D51) but its figure is published nowhere (B3.2): which side of the line, not the number.
    expect(one(ctx({ socState: legacySoc({ soc: 0.3 }), charge: chargeQ(45, 30, 60, 'rough') }), 'soc_critical')!.body)
      .toBe('The phone\'s running count puts the charge below 35 % (the count alone, not a measured figure); the charge figure reads ≈45% (30–60%, Rough). At this level a lead-acid battery starts sulfating, which permanently costs it capacity. Charge it now.');
    expect(one(ctx({ socState: legacySoc({ soc: 0.3 }) }), 'soc_critical')!.body).not.toMatch(/\b30\s?%/);
    expect(one(ctx({ chargeCeiling: { hiPct: 42 } }), 'soc_low')!.body)
      .toBe('The charge count is too uncertain to show a figure, but the whole of its range is below 50 %. A longer drive or a charger would bring it back up.');
  });
  test('review round 1: the printed range is never narrower than the band computed (Falcon 2026-09-26 12:00Z, real values)', () => {
    // q = 32.89 [3.643, 41.562] Rough. Rounded to nearest the body said "about 33 % (4-42 %, Rough)": its
    // lower edge 4 % sat inside the band. displayText / displayRange: ≈35%, edges outward on the 5 % Rough grid.
    const b = one(ctx({ charge: chargeQ(32.89, 3.643, 41.562, 'rough') }), 'soc_low')!.body;
    expect(b.startsWith('Charge is ≈35% (0–45%, Rough).')).toBe(true);
    // An Estimated figure: whole percent, edges floor / ceil.
    expect(one(ctx({ charge: chargeQ(30.4, 26.6, 34.2, 'estimated') }), 'soc_critical')!.body.startsWith('Charge is ≈30% (26–35%, Estimated).')).toBe(true);
    // Health: the precision interval's edges outward too (64.6-66.1 % prints 64-67 %, not 65-66 %).
    const h = one(ctx({ soh: sohR({ soh: 0.653, band: 'replace', precisionLo: 0.646, precisionHi: 0.661, estimatedCca: null }) }), 'soh_replace')!.body;
    expect(h).toBe('Health ≈65% (range 64-67 %).');
  });
  test('clear: today\'s 62 % on the legacy integrator AND no shown figure or count range at or under 62 % (never sooner)', () => {
    expect(shouldClear('soc_low', ctx({ socState: legacySoc({ soc: 0.7 }) }))).toBe(true);
    expect(shouldClear('soc_low', ctx({ socState: legacySoc({ soc: 0.7 }), charge: chargeQ(55, 40, 70, 'rough') }))).toBe(false);
    expect(shouldClear('soc_low', ctx({ socState: legacySoc({ soc: 0.7 }), chargeCeiling: { hiPct: 60 } }))).toBe(false);
    expect(shouldClear('soc_critical', ctx({ socState: legacySoc({ soc: 0.6 }), charge: chargeQ(80, 70, 90, 'rough') }))).toBe(false);
    expect(shouldClear('soc_low', ctx({ socState: null, charge: chargeQ(80, 70, 90, 'rough') }))).toBe(false);
  });
});

describe('the ceiling rule (B1.6 hand-off): a count withheld only for its width still bounds the charge from above', () => {
  const terms = (lo: number, hi: number) => [{ id: 'ocv-band', label: 'x', lo, hi, resolved: true } as never];
  test('countCeilingPct: value + combined upper half-width, only for the Rough-bar reason', () => {
    const wide = qualify('charge_pct', 20, terms(40, 12));
    expect([wide.tier, wide.reason]).toEqual(['withheld', WIDTH_REASON]);
    expect(countCeilingPct(20, wide)).toBeCloseTo(32, 9);
    // Withheld by a cap (a fault in its window, no rating): no bound at all.
    expect(countCeilingPct(20, qualify('charge_pct', 20, terms(40, 12), ['fault-in-window']))).toBeNull();
    expect(countCeilingPct(20, qualify('charge_pct', 20, terms(40, 12), ['no-rating']))).toBeNull();
    // Shown figures go through the band rule, not this.
    expect(countCeilingPct(20, qualify('charge_pct', 20, terms(5, 5)))).toBeNull();
    expect(countCeilingPct(null, wide)).toBeNull();
    // A qualifier withheld for any other reason ('no value', a value out of range) is no bound either,
    // even when a count value is at hand.
    expect(countCeilingPct(20, qualify('charge_pct', null, terms(40, 12)))).toBeNull();
    expect(countCeilingPct(20, qualify('charge_pct', 120, terms(40, 12)))).toBeNull();
  });

  /** What the last gate-failure history fed stepSoc (B5.3: proves it is not the frozen history's inputs). */
  const GATE_FAILURE_INPUTS = { temps: new Set<number>(), sinceGiven: [] as (number | null)[] };
  /** 13 h quiet at a measured 20 °C at `trueSoc` (both the legacy fields and the count anchor), then the sensor fault. */
  function freezeHistory(trueSoc: number, fault: 'null' | 'frozen' | 'gate-failure', zeroed: boolean, deviceId = '441d644f733a') {
    const chem = Chemistry.Flooded;
    const cap = 50;
    const v0 = ocvFromSoc(trueSoc, chem, 20);
    let s = initialSocState();
    let t = NOW;
    const step = (tempC: number, tempValid: boolean, amps: number, invalidSinceS?: number | null) => {
      t += 60;
      s = stepSoc(s, { volts: v0, amps, tempC, tempValid, dtSeconds: 60, chemistry: chem, capacityAh: cap, counterCapacityAh: cap, engineRunning: false, charging: false, nowS: t, ...(invalidSinceS !== undefined ? { invalidSinceS } : {}) });
    };
    /**
     * B5.3 (report draft 3, Appendix C.2 item 8): the gate-failure history used to feed the frozen one's inputs.
     * A temperature-gate failure is a WORKING sensor (a measured, moving temperature) whose judgement failed:
     * store.ts refreshTempGate catches a liveTempGate database error and closes the gate with valid false and
     * sinceS null, so every frame steps tempValid false with invalidSinceS null and its real tempC.
     */
    const gateFailureTempC = (k: number) => 20 + 0.25 * Math.sin(k / 30);
    if (fault === 'gate-failure') { GATE_FAILURE_INPUTS.temps.clear(); GATE_FAILURE_INPUTS.sinceGiven.length = 0; }
    for (let k = 0; k < 13 * 60; k++) step(20, true, -0.02);
    const cal = { deviceId, zeroed, zeroTempC: zeroed ? 20 : null, zeroedAtS: zeroed ? NOW - 100 * 86400 : null };
    const battery = { rated_ah: cap, rated_cca: 500, chemistry: chem };
    const hours: { h: number; ctx: AlertContext }[] = [];
    let k = 0;
    for (let h = 0; h <= 48; h++) {
      const readingTemp = fault === 'null' ? null : fault === 'gate-failure' ? gateFailureTempC(k) : 19.625;
      const reading = { epoch_s: t, volts: v0, amps: -0.03, temp_c: readingTemp };
      const inputs = chargeAlertInputs({ socState: s, lastSample: reading, tempValid: false, chargeInputs: { stop: { stopS: NOW - 3600, asOfS: t } as never, board: null, cal }, battery }, t);
      hours.push({ h, ctx: ctx({ now: t, socState: s, ...inputs }) });
      // null: no reading at all; frozen: a stuck value judged invalid; gate failure: a DB error closes the gate
      // (the gate's sinceS is null, the sensor still reads a moving temperature).
      for (let j = 0; j < 60; j++, k++) {
        if (fault === 'gate-failure') {
          GATE_FAILURE_INPUTS.temps.add(+gateFailureTempC(k).toFixed(3));
          GATE_FAILURE_INPUTS.sinceGiven.push(null);
          step(gateFailureTempC(k), false, -0.03, null);
        }
        else step(fault === 'null' ? Number.NaN : 19.625, false, -0.03);
      }
    }
    return hours;
  }

  const LAST_BAND_HOUR: Record<string, number> = { false: 18, true: 31 };
  // A board in the offset fit (733a's calibration): the offset band at an unmeasured temperature is
  // (37.5 + 1.2 x 35) uV / 100 uOhm = 795 mA unzeroed, 470 mA zeroed.
  for (const fault of ['null', 'frozen', 'gate-failure'] as const) {
    for (const zeroed of [false, true]) {
      test(`${fault}-temperature history, ${zeroed ? 'zeroed' : 'unzeroed'}, true SoC 20 %: a confidence-decayed state still RAISES, and the alert stays open`, () => {
        const hours = freezeHistory(0.2, fault, zeroed);
        const at12 = hours[12].ctx;
        if (fault === 'gate-failure') {
          // A distinct history, not the frozen one's inputs: the frames carried a moving, measured temperature
          // that the closed gate refused (not a stuck 19.625 °C), with no "unavailable since" from the gate.
          expect(GATE_FAILURE_INPUTS.temps.size).toBeGreaterThan(40);
          expect(GATE_FAILURE_INPUTS.temps.has(19.625)).toBe(false);
          expect(GATE_FAILURE_INPUTS.sinceGiven.every((x) => x === null)).toBe(true);
        }
        // The B1.6 hand-off's state: counting, confidence decayed under the 0.5 gate, the figure withheld.
        expect(at12.socState!.confidence).toBeLessThan(0.5);
        expect(at12.socState!.tempValid).toBe(false);
        // Today's rule is silent there (the confidence gate) ...
        expect(socLevel({ ...at12, charge: null, chargeCeiling: null }).level).toBeNull();
        // ... and REQUIRED: soc_low or soc_critical raises from the count's band - shown Rough (the band
        // rule) or withheld for width (the ceiling rule), whichever the band's width makes it.
        const lv = socLevel(at12);
        expect(lv.level).not.toBeNull();
        expect(lv.by.every((b) => b === 'band' || b === 'ceiling')).toBe(true);
        // How long the count's band alone keeps bounding it under 50 % (pinned, synthetic): the band widens
        // with the offset at an unmeasured temperature, so a fresh raise stops after this many hours.
        const bandOnly = hours.filter(({ ctx: c }) => socLevel({ ...c, socState: null }).level != null).map(({ h }) => h);
        expect(bandOnly[0]).toBe(0);
        expect(bandOnly.every((h, i) => h === i)).toBe(true);
        expect(bandOnly.at(-1)).toBe(LAST_BAND_HOUR[`${zeroed}`]);
        // The open alert is held for the whole 48 h (hysteresis: the legacy count stays under 62 %).
        let open: string[] = [];
        for (const { ctx: c } of hours) {
          const p = alertPassPlan(open, evaluateAlerts(c), c);
          open = [...new Set([...p.raise.map((x) => x.kind), ...p.keepOpen])];
          expect(open.some((k) => k === 'soc_low' || k === 'soc_critical')).toBe(true);
        }
      });
    }
  }

  test('review round 1: the ceiling only when the phone count is the source the card would show (not under a board count or a newer rest)', () => {
    const hours = freezeHistory(0.2, 'frozen', false);
    const hit = hours.find(({ ctx: c }) => c.chargeCeiling != null);
    expect(hit).toBeTruthy();
    const c = hit!.ctx;
    const t = c.now!;
    const battery = { rated_ah: 50, rated_cca: 500, chemistry: Chemistry.Flooded };
    const cal = { deviceId: '441d644f733a', zeroed: false, zeroTempC: null, zeroedAtS: null };
    const reading = { epoch_s: t, volts: ocvFromSoc(0.2, Chemistry.Flooded, 20), amps: -0.03, temp_c: 19.625 };
    const base = { socState: c.socState, lastSample: reading, tempValid: false, chargeInputs: { stop: { stopS: NOW - 3600, asOfS: t } as never, board: null, cal }, battery };
    expect(chargeAlertInputs(base, t).chargeCeiling).toEqual(c.chargeCeiling);
    // A rest NEWER than the count's anchor that converts outranks the count on the card (chargeFigure tier 2): no ceiling.
    const newerRest = { epochS: t - 1800, volts: 12.75, tempC: 20, restedS: 5 * 3600, drivenSince: false };
    const withRest = chargeAlertInputs({ ...base, lastRest: newerRest }, t);
    expect(withRest.chargeCeiling).toBeNull();
    // The same rest OLDER than the anchor does not outrank it: the ceiling stands.
    expect(chargeAlertInputs({ ...base, lastRest: { ...newerRest, epochS: t - 40 * 86400 } }, t).chargeCeiling).toEqual(c.chargeCeiling);
    // A newer rest that cannot be converted (temperature not a measurement) does not outrank it either.
    expect(chargeAlertInputs({ ...base, lastRest: { ...newerRest, tempC: null } }, t).chargeCeiling).toEqual(c.chargeCeiling);
    // B5.5 (review round 6): a newer, convertible rest that a data-quality window EXCLUDES does not outrank it either
    // (restOutranksCount's `excluded` guard, chargeFigureImpl's restConvertible): the card shows no figure from that
    // rest, so the count-ceiling soc_low rule must still see the count. Without the guard the ceiling is null here.
    const excludedRest = { ...newerRest, excluded: 'inside a data-quality window that excludes state of charge (ground test)' };
    const withExcluded = chargeAlertInputs({ ...base, lastRest: excludedRest }, t);
    expect(withExcluded.chargeCeiling).not.toBeNull();
    expect(withExcluded.chargeCeiling).toEqual(c.chargeCeiling);
    // The board's own count shown (tier 1, firmware 0.34.0+): the card shows it, so no ceiling from the phone count.
    const window = countWindowFromLog(Array.from({ length: 18 }, (_, i) => ({ epoch_s: t - 3 * 3600 + 600 * i, volts: 12.6, amps: -0.05, temp_c: 25 })), t - 3 * 3600, t);
    const board = { firmware: '0.34.0', soc: 0.85, atS: t - 60, anchored: true, anchorKind: 'rested12h', anchorAgeMaxS: 3 * 3600,
      lastOcvVolts: 12.6, lastOcvTempC: 25, capacityAh: 50, window } as BoardCountInput;
    const withBoard = chargeAlertInputs({ ...base, chargeInputs: { ...base.chargeInputs, board } }, t);
    expect(withBoard.charge?.tier).not.toBe('withheld');
    expect(withBoard.chargeCeiling).toBeNull();
  });
  test('round-2 review: a ceiling raise beside a shown lower-tier figure wholly above the line says the two disagree', () => {
    const dis = one(ctx({ socState: null, charge: chargeQ(80, 65, 95, 'rough'), chargeCeiling: { hiPct: 40 } }), 'soc_low')!;
    expect(dis.body).toMatch(/^The charge count is too uncertain to show a figure, but the whole of its range is below 50 %\. The charge figure shown, ≈80% \(\d+–\d+%, Rough\), comes from a voltage reading, not the count, and disagrees with it; this alert follows the count\. /);
    // A shown figure that does not sit wholly above the line keeps the plain wording (no contradiction to explain).
    const agree = one(ctx({ socState: null, charge: chargeQ(55, 40, 70, 'rough'), chargeCeiling: { hiPct: 40 } }), 'soc_low')!;
    expect(agree.body).toMatch(/^The charge count is too uncertain to show a figure, but the whole of its range is below 50 %; the charge figure reads ≈55% /);
  });
  test('the ceiling rule says only what the band shows: true SoC 40 % (top edge over 50 %) raises nothing new once decayed', () => {
    const hours = freezeHistory(0.4, 'frozen', false);
    expect(socLevel(hours[12].ctx).level).toBeNull();
  });

  test('a board outside the offset fit: the band (the C10 envelope) bounds the charge for only a few hours, so the OPEN alert carries it', () => {
    const hours = freezeHistory(0.2, 'null', false, 'not-in-the-fit');
    // Candidate-level, without today's rule: the count's band still puts the charge under 50 % at 4 h, not
    // by 8 h (the C10 envelope adds about 6 points an hour at an unmeasured temperature here).
    const bandOnly = (h: number) => socLevel({ ...hours[h].ctx, socState: null }).level;
    expect(bandOnly(4)).not.toBeNull();
    expect(bandOnly(8)).toBeNull();
    // From 9 h today's rule is gated off too (confidence 0.51 at 8 h, under 0.5 at 9 h): only the open alert remains.
    expect(hours[9].ctx.socState!.confidence).toBeLessThan(0.5);
    expect(socLevel(hours[9].ctx).level).toBeNull();
    // Lifecycle: raised before the freeze decayed anything, and held for all 48 h (the legacy count stays under 62 %).
    let open: string[] = [];
    for (const { ctx: c } of hours) {
      const p = alertPassPlan(open, evaluateAlerts(c), c);
      open = [...new Set([...p.raise.map((x) => x.kind), ...p.keepOpen])];
      expect(open.some((k) => k === 'soc_low' || k === 'soc_critical')).toBe(true);
    }
  });
});

describe('C1 acceptance 2: B2.3 synthetic batteries at 20-45 % true SoC - the raise rate is at least the batch-1-head rule\'s (PROXY before column)', () => {
  // The batch-1-head rule is evaluateAlerts on the legacy SocState alone (alerts.ts's legacy branch is that
  // code, unchanged); B4.4 is evaluateAlerts with the displayed figure and the count ceiling as well.
  // ⚠️ THE "BEFORE" COLUMN IS A PROXY (B5.3, report draft 3, Appendix C.2 item 9). It is today's legacy rule run
  // on THIS branch's SocState (B3.2's stepSoc, B1.6's temperature validity), not batch-1 code replayed in a
  // `git archive` through the B2.5 baseline archive mode. So 402 -> 439 of 459 compares the two rules on one
  // integrator; it is not a measured before/after of the release. The real-data before columns (batch-1 head and
  // main in archives) are alertReplay.backtest.test.ts's.
  test('across CCA 300-1000, Ah 35-100, flooded/AGM/EFB, unzeroed and zeroed', () => {
    const rows: { seed: number; scored: number; before: number; after: number }[] = [];
    for (let seed = 0; seed < 8; seed++) {
      const r = makeRng(4400 + seed);
      const ah = Math.round(r.uniform(35, 100));
      const cca = Math.round(r.uniform(Math.max(300, 3 * ah), Math.min(1000, 28 * ah)));
      const chem = [Chemistry.Flooded, Chemistry.AGM, Chemistry.EFB][seed % 3];
      const zeroed = seed % 2 === 1;
      const battery = makeBattery({ cca, ah, chem, seed: 4400 + seed });
      const sc = makeScenario({
        battery, vehicle: 'quiet', climate: { label: 'mild', minC: 12, ampC: 12, tzOffsetH: -5, dailyJitterC: 1 },
        days: 4, drivesPerDay: 1, skipDayP: 0.75, seed: 4400 + seed, initialSoc: r.uniform(0.22, 0.45),
        offset: zeroed ? { kind: 'zeroed', fit: '733a', zeroTempC: 25, itc: false } : { kind: 'unzeroed', fit: '733a' },
      });
      const fx = asFixture(sc.fixture);
      const truth = sc.truth.samples.soc;
      const cal = { deviceId: fx.header.device, shuntMicroOhm: 100, zeroed, zeroTempC: zeroed ? 25 : null };
      const bat = { rated_ah: ah, rated_cca: cca, chemistry: chem };
      let s: SocState = initialSocState();
      let next = Math.ceil(fx.samples[0].epoch_s / 3600) * 3600;
      const row = { seed, scored: 0, before: 0, after: 0 };
      for (let k = 0; k < fx.samples.length; k++) {
        const x = fx.samples[k];
        const dt = k > 0 ? x.epoch_s - fx.samples[k - 1].epoch_s : 0;
        const v = x.volts as number;
        s = stepSoc(s, {
          volts: v, amps: Number.isFinite(x.amps) ? (x.amps as number) : 0, tempC: x.temp_c ?? Number.NaN, tempValid: x.temp_c != null,
          dtSeconds: dt > 0 && dt <= LOG_GAP_S ? dt : 0, chemistry: chem, capacityAh: ah, counterCapacityAh: ah,
          engineRunning: v >= CHARGING_VOLTS, charging: v >= CHARGING_VOLTS, nowS: x.epoch_s, shuntMicroOhm: 100,
        });
        if (x.epoch_s < next || !sc.truth.samples.generated[k]) continue;
        next += 3600;
        if (!(truth[k] >= 0.2 && truth[k] <= 0.45)) continue;
        row.scored++;
        const reading = { epoch_s: x.epoch_s, volts: v, amps: x.amps, temp_c: x.temp_c };
        const inputs = chargeAlertInputs({ socState: s, lastSample: reading, tempValid: x.temp_c != null, chargeInputs: { stop: { stopS: null, asOfS: x.epoch_s } as never, board: null, cal }, battery: bat }, x.epoch_s);
        const raised = (c: AlertContext) => evaluateAlerts(c).some((a) => a.kind === 'soc_low' || a.kind === 'soc_critical');
        const before = raised(ctx({ now: x.epoch_s, socState: s }));
        const after = raised(ctx({ now: x.epoch_s, socState: s, ...inputs }));
        if (before) row.before++;
        if (after) row.after++;
        // Never rarer, hour by hour.
        if (before) expect(after).toBe(true);
      }
      rows.push(row);
    }
    const tot = rows.reduce((a, r) => ({ scored: a.scored + r.scored, before: a.before + r.before, after: a.after + r.after }), { scored: 0, before: 0, after: 0 });
    expect(tot.scored).toBeGreaterThan(50);
    expect(tot.after).toBeGreaterThanOrEqual(tot.before);
    // Pinned (synthetic, model-conditional, seeds 4400-4407): 402 (PROXY: today's legacy rule on this branch's
    // integrator, not batch-1 code) -> 439 of 459 low-SoC hours raise.
    expect(tot).toEqual({ scored: 459, before: 402, after: 439 });
    // eslint-disable-next-line no-console
    console.log(`B4.4 C1 synthetic low-SoC hours (true SoC 20-45 %; 'before' is a proxy: the legacy rule on this branch's integrator): ${JSON.stringify(tot)} per history ${JSON.stringify(rows)}`);
  });

  test('unit: a SocState seeded from a 6 h reading (legacy fields) raises on today\'s rule with the count unanchored', () => {
    // The HISTORY the B3.2 hand-off asks for (only 4-12 h rests, scored against batch-1 head) is
    // __tests__/socSeedReplay.test.ts; this only pins that the legacy OR reads the top-level fields.
    const s = legacySoc({ soc: 0.3, confidence: 0.6, restedSeconds: 6 * 3600, count: { anchored: false } as never });
    expect(kinds(ctx({ socState: s, charge: null }))).toEqual(['soc_critical']);
  });
  test('today\'s seed (ctx.legacySeed): read only while the SocState holds no anchor; no figure in the body; holds the clear', () => {
    const seed = legacySoc({ soc: 0.3, confidence: 1, restedSeconds: 5 * 3600 });
    const unanchored = legacySoc({ soc: 0.5, confidence: 0.2, restedSeconds: 0, anchored: false });
    expect(socLevel(ctx({ socState: unanchored, legacySeed: seed }))).toEqual({ level: 'critical', by: ['seed'] });
    expect(socLevel(ctx({ socState: null, legacySeed: seed }))).toEqual({ level: 'critical', by: ['seed'] });
    // An anchored integrator is what batch-1 ran on too: the seed is not read.
    expect(socLevel(ctx({ socState: legacySoc({ soc: 0.8 }), legacySeed: seed })).level).toBeNull();
    // Today's gate on the seed: confidence >= 0.5, rested > 30 min.
    expect(socLevel(ctx({ socState: unanchored, legacySeed: { ...seed, confidence: 0.4 } })).level).toBeNull();
    expect(socLevel(ctx({ socState: unanchored, legacySeed: { ...seed, restedSeconds: 1800 } })).level).toBeNull();
    const body = one(ctx({ socState: unanchored, legacySeed: seed }), 'soc_critical')!.body;
    expect(body.startsWith('The newest reading taken after 4 hours or more parked puts the charge below 35 % (a single reading, not a measured figure).')).toBe(true);
    expect(body).not.toMatch(/\b30\s?%/);
    // Clear: the seed at or under 62 % holds it open even when the legacy fields read above.
    expect(shouldClear('soc_low', ctx({ socState: legacySoc({ soc: 0.7, anchored: false }), legacySeed: { ...seed, soc: 0.6 } }))).toBe(false);
    expect(shouldClear('soc_low', ctx({ socState: legacySoc({ soc: 0.7, anchored: false }), legacySeed: { ...seed, soc: 0.7 } }))).toBe(true);
  });
});

/* ========================================================= parked draw */

describe('TEM-5 / D52 / C14: parasitic_drain from the parked band OR today\'s point rule; Math.abs is gone', () => {
  const zeroedAt30 = { deviceId: '441d644f733a', zeroed: true, zeroTempC: 30, shuntMicroOhm: 100 };
  /** A 10 h park of a working sensor (1 LSB steps around T), the accumulator at `drawA` out of the battery. */
  const parkAt = (drawA: number, T: number, net: boolean): ParkedDraw => {
    const fromS = NOW - 10 * 3600;
    const rows = Array.from({ length: 601 }, (_, i) => ({ epoch_s: fromS + i * 60, temp_c: T + [0, 0.0625, 0, -0.0625][i % 4], volts: 12.6 }));
    return parkedDraw({ parkRestAs: -drawA * 36000, parkRestSeconds: 36000, parkRestIsNet: net, cal: zeroedAt30, park: { fromS, toS: NOW }, parkTempRows: rows, annotations: [], ratedAh: 50 });
  };
  // E45: "settled" is the park's own quiet (parkQuietS), no longer the legacy socState.restedSeconds (kept at 3600 so
  // the grid is otherwise unchanged).
  const point = (amps: number, T: number) => ({ telemetry: telem({ amps, tempC: T }), zeroed: true, socState: legacySoc({ restedSeconds: 3600 }), parkQuietS: 3600 });
  /** Batch-1 head's rule, verbatim (alerts.ts @ 349b78c): zeroed, at rest, settled, not a sensor fault, |amps|. */
  const batch1 = (amps: number): 'critical' | 'warn' | null => {
    const drainA = Math.abs(amps);
    return drainA > 0.15 ? 'critical' : drainA > 0.085 ? 'warn' : null;
  };
  const sevOf = (c: AlertContext) => evaluateAlerts(c).find((a) => a.kind === 'parasitic_drain')?.severity ?? null;

  test('C14 grid (zeroed at 30 °C, 100 µΩ): every lowered severity is a charging current (the sign fix); one raise', () => {
    const lowered: string[] = [];
    const raised: string[] = [];
    const rank = (x: string | null) => (x === 'critical' ? 2 : x === 'warn' ? 1 : 0);
    for (let mA = -400; mA <= 400; mA += 5) {
      for (const T of [15, 20, 25, 30, 35, 40, 50]) {
        for (const net of [true, false]) {
          const a = mA / 1000;
          const after = sevOf(ctx({ ...point(-a, T), parked: parkAt(a, T, net) }));
          const before = batch1(-a);
          if (rank(after) < rank(before)) lowered.push(`${mA}@${T}${net ? 'n' : 'r'}`);
          if (rank(after) > rank(before)) raised.push(`${mA}@${T}${net ? 'n' : 'r'}:${before}->${after}`);
        }
      }
    }
    expect(lowered.length).toBe(882);
    expect(lowered.every((x) => Number(x.split('@')[0]) < 0)).toBe(true);
    expect(raised).toEqual(['150@30n:warn->critical']);
  });
  test('+0.08 A (charging) never raises it, from the instant or the accumulator; an unzeroed board never raises it', () => {
    expect(sevOf(ctx({ ...point(0.08, 25), parked: parkAt(-0.08, 25, true) }))).toBeNull();
    expect(sevOf(ctx({ ...point(0.3, 25) }))).toBeNull();
    const unz = { ...zeroedAt30, zeroed: false };
    const p = parkedDraw({ parkRestAs: -0.3 * 36000, parkRestSeconds: 36000, parkRestIsNet: true, cal: unz, park: { fromS: NOW - 36000, toS: NOW }, parkTempRows: [], annotations: [], ratedAh: 50 });
    expect(sevOf(ctx({ telemetry: telem({ amps: -0.3 }), zeroed: false, socState: legacySoc({ restedSeconds: 3600 }), parked: p }))).toBeNull();
  });
  test('band bodies: the averaged figure with its band when the band raised it', () => {
    const c = one(ctx({ parked: parkAt(0.2, 31, true) }), 'parasitic_drain')!;
    expect(c.severity).toBe('critical');
    expect(c.body).toMatch(/^200 mA ± 62 mA averaged over the park\. Normal is under 50 mA\./);
  });
  test('a sensor fault reading is not a drain (the point rule\'s !sensorFault is passed)', () => {
    expect(sevOf(ctx({ telemetry: telem({ amps: -40 }), zeroed: true, socState: legacySoc({ restedSeconds: 3600 }) }))).toBeNull();
  });
  test('round-2 review (M7): a sensor-fault frame beside a parked band \'high\' raises no parasitic_drain', () => {
    // The band alone raises critical; the same band beside a -50 A at-rest frame (a sensor fault) raises nothing.
    expect(sevOf(ctx({ parked: parkAt(0.2, 31, true) }))).toBe('critical');
    expect(sevOf(ctx({ telemetry: telem({ amps: -50 }), zeroed: true, socState: legacySoc({ restedSeconds: 3600 }), parked: parkAt(0.2, 31, true) }))).toBeNull();
  });
  test('an open parked band holds the alert open; the clear keeps |amps| (the strict direction)', () => {
    const hold = ctx({ telemetry: telem({ amps: -0.01 }), parked: parkAt(0.2, 31, true) });
    expect(shouldClear('parasitic_drain', hold)).toBe(false);
    expect(shouldClear('parasitic_drain', ctx({ telemetry: telem({ amps: -0.01 }) }))).toBe(true);
    expect(shouldClear('parasitic_drain', ctx({ telemetry: telem({ amps: 0.1 }) }))).toBe(false);
  });
  test('parkedForAlert: only a fresh OPEN park; rows from park.fromS - FROZEN_LOOK_S with volts', () => {
    const read = { read_at: NOW, park_seconds: 36000, park_rest_as: -0.2 * 36000, park_rest_seconds: 36000, park_open: 1, park_rest_net: 1 };
    expect(openParkOf(read, NOW + PARK_READ_FRESH_S)).toEqual({ fromS: NOW - 36000, toS: NOW });
    expect(openParkOf(read, NOW + PARK_READ_FRESH_S + 1)).toBeNull();
    expect(openParkOf({ ...read, park_open: 0 }, NOW)).toBeNull();
    // A sensor frozen for 30 h, flat across the whole park and the day before it: the frozen run is found
    // only because rows from park.fromS - 24 h are passed, so the park is judged at an invalid temperature.
    const rows = Array.from({ length: 34 * 60 }, (_, i) => ({ epoch_s: NOW - 34 * 3600 + i * 60, temp_c: 31, volts: 12.6 }));
    const p = parkedForAlert({ read, nowS: NOW, cal: zeroedAt30, calibratedAt: null, rows, annotations: [], ratedAh: 50 })!;
    expect(p.tempInvalidFraction).toBe(1);
    expect(p.kind).toBe('inconclusive');
  });
});

/* ===================================================== the other kinds */

describe('TEM-2: temp_sensor_fault while a temperature-sensor annotation is open', () => {
  const ann = (kind: DqAnnotation['kind'], from: number, to: number | null, device = 'dev'): DqAnnotation => ({
    id: `${device}:${kind}:${from}`, device_id: device, kind, from_s: from, to_s: to, source: 'detector', detector: 'x', detector_version: 1,
    params: null, note: null, retracted_at: null, created_at: 0, updated_at: 0,
  });
  test('raised (warn) on an open TEMP_FROZEN / TEMP_STUCK_REPORTED / TEMP_ABSENT; cleared when it closes', () => {
    for (const k of ['TEMP_FROZEN', 'TEMP_STUCK_REPORTED', 'TEMP_ABSENT'] as const) {
      const open = openTempSensorFault([ann(k, NOW - 3600, null)], 'dev');
      expect(open).toEqual({ kind: k, fromS: NOW - 3600 });
      const c = ctx({ tempSensorFault: open, hardware: 'V1' });
      expect(one(c, 'temp_sensor_fault')?.severity).toBe('warn');
      // Closed (or retracted, or another board's): no alert, and it is not a hysteresis kind, so the pass resolves it.
      expect(openTempSensorFault([ann(k, NOW - 3600, NOW - 60)], 'dev')).toBeNull();
      expect(openTempSensorFault([{ ...ann(k, NOW - 3600, null), retracted_at: NOW }], 'dev')).toBeNull();
      expect(openTempSensorFault([ann(k, NOW - 3600, null, 'other')], 'dev')).toBeNull();
      const closed = ctx({ tempSensorFault: null });
      expect(alertPassPlan(['temp_sensor_fault'], evaluateAlerts(closed), closed)).toEqual({ raise: [], keepOpen: [] });
    }
    expect(openTempSensorFault([ann('TEMP_INVALID', NOW - 3600, null)], 'dev')).toBeNull();
  });
  test('review round 1: dated from the start of the fault run - 733a\'s production seed rows say 2026-10-18 11:08 UTC, not 10-20 20:28', () => {
    // What a phone holds after seedKnownAnnotations: the CLOSED analysis TEMP_FROZEN seed plus the OPEN detector
    // continuation from the second after it (and the TEMP_INVALID lead-up, which is not chained).
    const rows = [
      ...KNOWN_ANNOTATIONS.map((a) => knownAnnotationRow(a, NOW)),
      ...KNOWN_CONTINUATIONS.map((c) => knownContinuationRow(c, NOW)),
    ];
    const open = openTempSensorFault(rows, '441d644f733a');
    expect(open).toEqual({ kind: 'TEMP_FROZEN', fromS: TEMP_FROZEN_733A_SEED.lo });
    expect(TEMP_FROZEN_733A_SEED.lo).toBe(1792321696);
    const body = one(ctx({ tempSensorFault: open, hardware: 'V1' }), 'temp_sensor_fault')!.body;
    expect(body).toBe('The monitor\'s temperature sensor has not produced a usable reading since 2026-10-18 11:08 UTC. Health and resting-charge figures that need temperature are paused.');
    // The other board's seed rows carry no sensor fault.
    expect(openTempSensorFault(rows, '441d644f7402')).toBeNull();
  });
  test('the run: overlapping or abutting fault rows chain (to_s inclusive); a gap, a retraction, another board or TEMP_INVALID do not', () => {
    const open = ann('TEMP_FROZEN', 1000, null);
    expect(openTempSensorFault([open, ann('TEMP_FROZEN', 500, 999)], 'dev')?.fromS).toBe(500);
    expect(openTempSensorFault([open, ann('TEMP_STUCK_REPORTED', 200, 499), ann('TEMP_FROZEN', 500, 999)], 'dev')?.fromS).toBe(200);
    expect(openTempSensorFault([open, ann('TEMP_FROZEN', 100, 2000)], 'dev')?.fromS).toBe(100);
    expect(openTempSensorFault([open, ann('TEMP_FROZEN', 500, 998)], 'dev')?.fromS).toBe(1000);
    expect(openTempSensorFault([open, { ...ann('TEMP_FROZEN', 500, 999), retracted_at: 5 }], 'dev')?.fromS).toBe(1000);
    expect(openTempSensorFault([open, ann('TEMP_FROZEN', 500, 999, 'other')], 'dev')?.fromS).toBe(1000);
    expect(openTempSensorFault([open, ann('TEMP_INVALID', 500, 999)], 'dev')?.fromS).toBe(1000);
    // Wording: TEMP_ABSENT only when the whole run is absent; a frozen stretch makes it "no usable reading".
    expect(openTempSensorFault([ann('TEMP_ABSENT', 1000, null), ann('TEMP_ABSENT', 500, 999)], 'dev')).toEqual({ kind: 'TEMP_ABSENT', fromS: 500 });
    expect(openTempSensorFault([ann('TEMP_ABSENT', 1000, null), ann('TEMP_FROZEN', 500, 999)], 'dev')).toEqual({ kind: 'TEMP_FROZEN', fromS: 500 });
    // A closed run with nothing open raises nothing.
    expect(openTempSensorFault([ann('TEMP_FROZEN', 500, 999)], 'dev')).toBeNull();
  });
  test('body: since when, what is paused; TEMP_ABSENT on a board not known to be V1 adds the V2.8 sentence', () => {
    const c = (kind: 'TEMP_ABSENT' | 'TEMP_FROZEN', hardware: string | null) => one(ctx({ tempSensorFault: { kind, fromS: 1792321957 }, hardware }), 'temp_sensor_fault')!.body;
    expect(c('TEMP_ABSENT', 'V1')).toBe('The monitor\'s temperature sensor has not produced a reading since 2026-10-18 11:12 UTC. Health and resting-charge figures that need temperature are paused.');
    expect(c('TEMP_ABSENT', 'V2')).toBe(`${c('TEMP_ABSENT', 'V1')} If this is a V2.8 board, its temperature sensor may not be fitted.`);
    expect(c('TEMP_ABSENT', null)).toContain('V2.8');
    expect(c('TEMP_FROZEN', 'V2')).not.toContain('V2.8');
    expect(c('TEMP_FROZEN', 'V1')).toContain('has not produced a usable reading since');
  });
});

describe('TEM-6(4), SOH-13 and D19 wording', () => {
  // E45: re-worded deliberately - the reading is the BOARD's own temperature (it self-heats +6..+7 °C over air, E44),
  // not "air temperature", and an engine bay is named only for a board known to be on a car (ctx.onCar).
  test('temperature_extreme: the board\'s own temperature; engine bay only on a car; trip 55, clear 48 unchanged', () => {
    const a = one(ctx({ vehicleName: 'Falcon', telemetry: telem({ tempC: 58.7 }), onCar: true }), 'temperature_extreme')!;
    expect([a.severity, a.title, a.body]).toEqual(['warn', 'Falcon: monitor board running hot',
      'The monitor\'s board reads 59 °C. This is the board\'s own temperature - it can run several degrees warmer than the air around it - not the battery\'s. In an engine bay, heat soak after a drive is normal. Sustained heat shortens battery life.']);
    for (const onCar of [false, null, undefined]) {
      const b = one(ctx({ vehicleName: 'Bat test', telemetry: telem({ tempC: 58.7 }), onCar }), 'temperature_extreme')!;
      expect([b.severity, b.title, b.body]).toEqual(['warn', 'Bat test: monitor board running hot',
        'The monitor\'s board reads 59 °C. This is the board\'s own temperature - it can run several degrees warmer than the air around it - not the battery\'s. Sustained heat shortens a battery\'s life.']);
      expect(b.body).not.toMatch(/engine bay|air temperature/i);
    }
    expect(kinds(ctx({ telemetry: telem({ tempC: 55 }) }))).not.toContain('temperature_extreme');
    expect(shouldClear('temperature_extreme', ctx({ telemetry: telem({ tempC: 48 }) }))).toBe(false);
    expect(shouldClear('temperature_extreme', ctx({ telemetry: telem({ tempC: 47.9 }) }))).toBe(true);
  });
  test('crank_weak: flags the start, not the battery\'s health', () => {
    const crank = {
      seq: 1, uptimeMs: 1, epochS: NOW - 60, vRest: 12.6, vMin: 8.4, iPeak: -500, durationMs: 900, rInt: 0.005, ccaEst: 500, tempC: 25,
      sampleCount: 4000, bucketMs: 0.256, vMax: 14.2, iMax: 40, iAtVmin: -500, tVminMs: 0, tIpeakMs: 0, tRecoverMs: 500, tCatchMs: 1000,
      prePoints: 900, flags: CFlag.TEMP_VALID,
    } as CrankEvent;
    const wave = Array.from({ length: 40 }, (_, i) => ({ tMs: 60 + i * 20, volts: 9.0, amps: -500 }));
    expect(one(ctx({ recentCranks: [crank], lastCrankWave: wave }), 'crank_weak')!.body)
      .toBe('Terminal voltage held 9.00 V while the starter turned, below the 9.6 V a battery should sustain on the standard load test. A start is a different load from that test, so this flags the start, not the battery\'s health.');
  });
  test('D19: a no-start followed by 13.6 V at +40 s stays CRITICAL and adds the evidence sentence', () => {
    const crank = {
      seq: 2, uptimeMs: 1, epochS: NOW - 100, vRest: 12.5, vMin: 7.5, iPeak: -300, durationMs: 1500, rInt: 0.006, ccaEst: 400, tempC: 25,
      sampleCount: 4000, bucketMs: 0.256, vMax: 12.6, iMax: 1, iAtVmin: -300, tVminMs: 0, tIpeakMs: 0, tRecoverMs: 500, tCatchMs: null,
      prePoints: 900, flags: CFlag.TEMP_VALID | CFlag.NO_START,
    } as CrankEvent;
    const rows = [{ epoch_s: NOW - 90, volts: 12.2 }, { epoch_s: NOW - 60, volts: 13.6 }, { epoch_s: NOW - 30, volts: 14.0 }];
    const a = one(ctx({ recentCranks: [crank], postCrankRows: rows }), 'no_start')!;
    expect(a.severity).toBe('critical');
    expect(a.body).toBe('The starter turned but the engine did not catch. Terminal voltage fell to 7.5 V. The board did not see charging current right after this start, but the voltage shows the engine running 40 s later; this vehicle may delay charging after a start.');
    // Outside the window, or never at 13.2 V: no sentence, still critical.
    expect(one(ctx({ recentCranks: [crank], postCrankRows: [{ epoch_s: NOW - 100 + NO_START_ENGINE_LOOK_S + 1, volts: 13.6 }] }), 'no_start')!.body)
      .toBe('The starter turned but the engine did not catch. Terminal voltage fell to 7.5 V.');
    expect(one(ctx({ recentCranks: [crank] }), 'no_start')!.severity).toBe('critical');
  });
});

describe('the store builds the charge inputs exactly as the home card does', () => {
  test('chargeAlertInputs\' q equals chargeFigure(...).q with the home card\'s arguments', () => {
    const s = legacySoc({ soc: 0.5, count: undefined });
    const lastSample = { epoch_s: NOW - 600, volts: 12.2, amps: -0.03, temp_c: 22 };
    const battery = { chemistry: Chemistry.Flooded, rated_ah: 50, rated_cca: 500 };
    const got = chargeAlertInputs({ socState: s, lastSample, tempValid: true, chargeInputs: null, battery, deviceId: 'd' }, NOW);
    const want = chargeFigure({
      socState: s, reading: { epochS: lastSample.epoch_s, volts: 12.2, amps: -0.03, tempC: 22, tempValid: true }, stopS: null, board: null,
      lastRest: null, chemistry: Chemistry.Flooded, nowS: NOW, battery, cal: { deviceId: 'd' },
    }).q;
    expect(got.charge).toEqual(want);
    expect(got.chargeCeiling).toBeNull();
  });
  test('the ceiling comes from the phone count\'s own qualifier', () => {
    const s = { ...legacySoc(), count: { anchored: true, soc: 0.2 } } as SocState;
    const q = phoneCountQualified(s, { battery: { rated_ah: 50 }, cal: { deviceId: 'd' }, chem: Chemistry.Flooded });
    const got = chargeAlertInputs({ socState: s, lastSample: null, chargeInputs: null, battery: { chemistry: Chemistry.Flooded, rated_ah: 50 }, deviceId: 'd' }, NOW);
    expect(got.chargeCeiling).toEqual(countCeilingPct(20, q) == null ? null : { hiPct: countCeilingPct(20, q) });
  });
});

/** Candidates are plain data the store persists as-is. */
const _typecheck: Candidate | undefined = undefined;
void _typecheck;
