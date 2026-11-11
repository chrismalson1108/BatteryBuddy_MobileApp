/**
 * SoH, crank and end-of-life backtest helpers (plan B2.2, PRE-9 / SOH-0, amendments C35 and C17).
 *
 * ⚠️ THE APP'S FUNCTIONS DECIDE, THIS FILE ONLY COUNTS. Every admission verdict is
 * src/domain/sohEstimation.ts measurementRefusal; every resistance is internalResistance (the app's own
 * dV/|I| from the conversion that gave v_min) normalised with resistanceAt25C_Cdr / resistanceAt25C. The
 * R3 rested anchors are built the way fleetHealth.ts builds them: qualifiedRestedAnchors over the stored
 * ocv_readings, plus preCrankRestReading over buildRests of the 26 h of log before each crank that the stored
 * anchors leave below the SoC gate (lib/crankAnchors.ts preCrankLogAnchors). Only the bookkeeping that lives
 * behind the database is re-stated here. One difference, stated: the app pools the log anchors of the 40
 * newest cranks; this pools those of every crank, which is the same set wherever a crank is in that window.
 *
 * ⚠️ ONE CLOCK: THE TRUE CLOCK (rests.ts). Crank times are ctx.epochTrueS.
 *
 * ⚠️ NO RESISTANCE FIGURE FROM AN EXCLUDED WINDOW (plan B2.2 refusals, C35). resistanceExclusions() names
 * every reason a crank may not feed an R statistic. The set is DERIVED from plan 4.2 (exclusions.ts
 * FAULT_PURPOSES): every kind that excludes crank_r or temperature (GROUND_TEST - #79-84, the 10-18 ground
 * move, +1200 A, NO_START / CURRENT_CLIPPED, and the provisional window after it - RAIL, BOOT_BURST, BENCH,
 * INSTALL_CHANGE, INTERLEAVED, TEMP_STUCK_REPORTED, TEMP_ABSENT, and TEMP_FROZEN / TEMP_INVALID, which are
 * reported as TEMP_INVALID: on 733a the invalid temperature from 10-18 10:58:26Z true clock and the freeze
 * from 11:12:37Z, B1.6), plus CLOCK_UNRELIABLE, which the B2.2 refusals name, plus current that did not flow
 * out of the battery. timeExclusions() names the kinds that exclude 'time' (CLOCK_SHIFTED, INTERLEAVED,
 * BENCH, CLOCK_UNRELIABLE), which a statistic built on time since the engine ran also has to drop. The
 * scored statistics use only cranks with none, and are reported
 * per board, per capture revision and per temperature band before any pooling (C17). Where the plan's own
 * number was computed with some of those cranks in, it is reproduced as a labelled in-sample pin beside the
 * compliant figure, never instead of it.
 */
import { CFlag, type Chemistry, type CrankEvent } from '../../src/device/contract';
import {
  internalResistance, measurementRefusal, qualifiedRestedAnchors, resistanceAt25C, resistanceAt25C_Cdr,
  restedVoltsBefore, type GradedCrank, type MeasurementRefusal, type RestedAnchor,
} from '../../src/domain/estimation';
import { buildRests, preCrankRestReading } from '../../src/domain/restReadings';
import { mean, median } from './metrics';
import { BIT_KINDS, FAULT_PURPOSES, type DqPurpose } from './exclusions';
import { crankTime, headlineEntries, restHoursOf, sliceRows, startGapsEntry, viewAnnotations } from './replay';
import { harnessRows, storedOcvOf } from './rests';
import { DQ_BITS, type Fixture, type FixtureCrank } from './types';

export { mean, median };

/* ------------------------------------------------------------ C35: split and the flip bar */

/** C35: a rule is chosen on the cranks before this instant and scored on those after (2026-10-08T00:00Z). */
export const C35_SPLIT_S = Date.UTC(2026, 9, 8) / 1000;

/**
 * Acceptance bars for the batch-3 SoH PRs (plan B2.2), one object so B3.3 imports them rather than restating
 * them. Pinned in guardRatchet.lock.json (soh.accept.*): moving one in its looser direction fails the gate.
 *
 * The flip bar is HARMONISED (C35): B2.2 said "at most 1 per 30 days", B3.3 "at most 3". One rule now,
 * at least as strict as both wherever they disagree, and it binds over the WHOLE replay as well as after
 * the split (flipSplit().passes):
 *   - no closed 30-day window holds more than flipsPer30DaysMax band changes (a sliding window: two
 *     changes 30 days apart or less fail, whatever the span), and
 *   - never more than flipsTotalMax in all (flipBar caps the count: 1 on a span of 30 days or less).
 */
export const B22_ACCEPTANCE = {
  /** Every refusal pin (gate tallies, #79-84, Falcon, EOL withheld) holds on 100 % of its cases. */
  refusalHoldFrac: 1,
  /** Back-to-back repeatability (compliant pairs), median and worst |ΔR| / mean, percent. */
  repeatMedianPctMax: 1.5,
  repeatWorstPctMax: 4.0,
  /** CDR-normalised CV on the admitted set, percent (population sd, the plan's convention). */
  cdrCvAdmittedPctMax: 2.8,
  flipsPer30DaysMax: 1,
  flipsTotalMax: 3,
  /** The EOL refusal holds at this fraction of replay points. */
  eolWithheldFrac: 1,
  /**
   * No admitted crank may come from a window of these kinds. TEMP_FROZEN added by B3.3 (a tightening: it was
   * reported as TEMP_INVALID, and now names itself, so the bar holds whichever name a source uses).
   */
  excludedWindows: [
    'GROUND_TEST', 'RAIL', 'CLOCK_UNRELIABLE', 'BOOT_BURST', 'TEMP_INVALID',
    'TEMP_STUCK_REPORTED', 'TEMP_ABSENT', 'BENCH', 'INSTALL_CHANGE', 'INTERLEAVED', 'TEMP_FROZEN',
  ] as readonly string[],
} as const;

const FLIP_WINDOW_S = 30 * 86400;

/**
 * The most band changes a span of `spanS` seconds may hold under the harmonised bar (see B22_ACCEPTANCE):
 * with no two changes inside one closed 30-day window, at most ceil(span / 30 d) (at least 1), never more
 * than flipsTotalMax.
 */
export function flipBar(spanS: number): number {
  const per = B22_ACCEPTANCE.flipsPer30DaysMax * Math.max(1, Math.ceil(spanS / FLIP_WINDOW_S));
  return Math.min(B22_ACCEPTANCE.flipsTotalMax, per);
}

/** The most of `times` (seconds) inside any closed window of 30 days: a sliding window, not calendar blocks. */
export function maxFlipsIn30Days(times: readonly number[]): number {
  const t = [...times].sort((a, b) => a - b);
  let best = 0;
  let lo = 0;
  for (let hi = 0; hi < t.length; hi++) {
    while (t[hi] - t[lo] > FLIP_WINDOW_S) lo++;
    best = Math.max(best, hi - lo + 1);
  }
  return best;
}

export interface BandPoint { seq: number; tS: number; band: string }

export interface FlipSplit {
  /** Seqs of the updates whose band differs from the previous known update, all / before / after the split. */
  flips: number[];
  before: number[];
  after: number[];
  /** The times (true clock) of `flips`. */
  flipTimesS: number[];
  /** Known updates before / after the split. */
  nBefore: number;
  nAfter: number;
  /** First to last known update after the split, seconds (the scored span). */
  scoredSpanS: number;
  /** flipBar(scoredSpanS): the count the after-split flips may reach. */
  bar: number;
  /** First to last known update over the whole replay, and flipBar of it. */
  wholeSpanS: number;
  wholeBar: number;
  /** The most flips in any closed 30-day window, over the whole replay. */
  maxIn30Days: number;
  /**
   * The harmonised bar, all of: after-split flips <= bar; whole-replay flips <= wholeBar; and no 30-day
   * window anywhere in the replay (before the split included) holds more than flipsPer30DaysMax.
   */
  passes: boolean;
}

/**
 * Band changes of a headline series ('unknown' points are skipped, as the harness counts them), split at
 * C35_SPLIT_S. A change is attributed to the side its own update falls on.
 */
export function flipSplit(points: readonly BandPoint[], splitS = C35_SPLIT_S): FlipSplit {
  const known = points.filter((p) => p.band !== 'unknown');
  const flips: number[] = [];
  const flipTimesS: number[] = [];
  const before: number[] = [];
  const after: number[] = [];
  for (let i = 1; i < known.length; i++) {
    if (known[i].band === known[i - 1].band) continue;
    flips.push(known[i].seq);
    flipTimesS.push(known[i].tS);
    (known[i].tS < splitS ? before : after).push(known[i].seq);
  }
  const post = known.filter((p) => p.tS >= splitS);
  const scoredSpanS = post.length ? post[post.length - 1].tS - post[0].tS : 0;
  const bar = flipBar(scoredSpanS);
  const wholeSpanS = known.length ? known[known.length - 1].tS - known[0].tS : 0;
  const wholeBar = flipBar(wholeSpanS);
  const maxIn30Days = maxFlipsIn30Days(flipTimesS);
  return {
    flips, before, after, flipTimesS, nBefore: known.length - post.length, nAfter: post.length, scoredSpanS, bar,
    wholeSpanS, wholeBar, maxIn30Days,
    passes: after.length <= bar && flips.length <= wholeBar && maxIn30Days <= B22_ACCEPTANCE.flipsPer30DaysMax,
  };
}

/* ------------------------------------------------------------ capture revisions (C17) */

/** Plan 4.3 with C17: the app-resistance segment of a capture revision. Revs 4 and 5 are each their own segment (C, D; E10). */
export const APP_R_SEGMENT_DEFAULT: Readonly<Record<number, 'A' | 'B' | 'C' | 'D'>> = { 1: 'A', 2: 'B', 3: 'B', 4: 'C', 5: 'D' };

/** The segment of a revision; null (an OTA ambiguity window) is never pooled with a known one. */
export function appSegment(rev: number | null): 'A' | 'B' | 'C' | 'D' | null {
  return rev == null ? null : APP_R_SEGMENT_DEFAULT[rev] ?? null;
}

/* ------------------------------------------------------------ exclusions */

export type RExclusion =
  | 'GROUND_TEST' | 'RAIL' | 'CLOCK_UNRELIABLE' | 'BOOT_BURST' | 'TEMP_INVALID' | 'TEMP_STUCK_REPORTED'
  | 'TEMP_ABSENT' | 'BENCH' | 'INSTALL_CHANGE' | 'INTERLEAVED' | 'NOT_A_DISCHARGE';

/** A crank's neighbourhood in the log for the row-bit test: the rows within this many seconds. */
export const EXCLUSION_NEAR_S = 120;

/** The plan 4.2 purposes a resistance statistic rests on: the crank R itself and its temperature. */
export const R_PURPOSES: readonly DqPurpose[] = ['crank_r', 'temperature'];

/** Plan 4.2 kinds that exclude an R statistic, as named in RExclusion (TEMP_FROZEN reads as TEMP_INVALID). */
const R_KIND_NAME = (k: string): RExclusion => (k === 'TEMP_FROZEN' ? 'TEMP_INVALID' : k as RExclusion);
export const R_FAULT_KINDS: readonly string[] = [
  ...BIT_KINDS.filter((k) => FAULT_PURPOSES[k].some((p) => R_PURPOSES.includes(p))),
  // Not a crank_r / temperature kind in 4.2, but a B2.2 refusal by name (7402's clock cannot place a crank).
  'CLOCK_UNRELIABLE',
];

/** Plan 4.2 kinds that exclude 'time': a statistic on time since the engine ran drops these as well. */
export const TIME_FAULT_KINDS: readonly string[] = BIT_KINDS.filter((k) => FAULT_PURPOSES[k].includes('time'));

const R_ORDER: readonly RExclusion[] = [
  'GROUND_TEST', 'RAIL', 'CLOCK_UNRELIABLE', 'BOOT_BURST', 'TEMP_INVALID', 'TEMP_STUCK_REPORTED', 'TEMP_ABSENT',
  'BENCH', 'INSTALL_CHANGE', 'INTERLEAVED', 'NOT_A_DISCHARGE',
];

/**
 * The plan 4.2 kinds in force at a crank: the fixture's annotation intervals at its time, and the dq bits of
 * the samples within EXCLUSION_NEAR_S of it. Every sample is read, the INTERLEAVED and BENCH rows included,
 * which the harness's kept series (harnessRows) leaves out.
 */
export function faultKindsAt(fx: Fixture, c: FixtureCrank): Set<string> {
  const out = new Set<string>();
  const t = crankTime(c);
  if (t == null) return out;
  for (const a of fx.annotations) {
    // ⚠️ CLOCK_SHIFTED is stamped on the BOARD clock (types.ts FixtureAnnotation); the crank time is the true
    // clock. Compare on the board clock: t - offset_s (B3.3, B2.2 review).
    const off = a.kind === 'CLOCK_SHIFTED' && typeof a.params?.offset_s === 'number' ? a.params.offset_s : 0;
    const tt = t - off;
    if (a.from_s <= tt && (a.to_s == null || tt < a.to_s)) out.add(a.kind);
  }
  let dq = 0;
  for (const r of samplesNear(fx, t)) dq |= r.dq;
  for (const k of BIT_KINDS) if (dq & DQ_BITS[k]) out.add(k);
  return out;
}

const sampleCache = new WeakMap<Fixture, Fixture['samples']>();
function samplesNear(fx: Fixture, t: number): Fixture['samples'] {
  let s = sampleCache.get(fx);
  if (!s) { s = [...fx.samples].sort((a, b) => a.epoch_s - b.epoch_s); sampleCache.set(fx, s); }
  let lo = 0;
  let hi = s.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (s[m].epoch_s < t - EXCLUSION_NEAR_S) lo = m + 1; else hi = m; }
  const out: Fixture['samples'] = [];
  for (let i = lo; i < s.length && s[i].epoch_s <= t + EXCLUSION_NEAR_S; i++) out.push(s[i]);
  return out;
}

/**
 * Every reason a crank's resistance may not be scored (plan B2.2 refusals, plan 4.2), in a fixed order;
 * [] = none. Sources: the crank's ctx (groundTest, railFault, tempFrozen) and faultKindsAt.
 */
export function resistanceExclusions(fx: Fixture, c: FixtureCrank): RExclusion[] {
  const out = new Set<RExclusion>();
  if (c.ctx.groundTest) out.add('GROUND_TEST');
  if (c.ctx.railFault) out.add('RAIL');
  if (c.ctx.tempFrozen) out.add('TEMP_INVALID');
  for (const k of faultKindsAt(fx, c)) if (R_FAULT_KINDS.includes(k)) out.add(R_KIND_NAME(k));
  const i = c.iAtVmin ?? c.iPeak;
  if (!(i < 0)) out.add('NOT_A_DISCHARGE');
  return R_ORDER.filter((k) => out.has(k));
}

/** The plan 4.2 'time' kinds in force at a crank (TIME_FAULT_KINDS order); [] = its time base is sound. */
export function timeExclusions(fx: Fixture, c: FixtureCrank): string[] {
  const at = faultKindsAt(fx, c);
  return TIME_FAULT_KINDS.filter((k) => at.has(k));
}

/* ------------------------------------------------------------ verdicts */

export interface CrankVerdict {
  seq: number;
  /** True clock. */
  t: number;
  crank: FixtureCrank;
  /** The crank as the app's functions take it: true clock, tempFrozen from the fixture's verdict, B3.3's marks. */
  app: GradedCrank;
  /** measurementRefusal with the R3 anchor (null = admitted). B3.3: the whole anchor and the crank's marks. */
  refusal: MeasurementRefusal | null;
  /** The rested voltage the gate used instead of vRest (higher than vRest), or null. */
  anchorV: number | null;
  /** internalResistance, ohms, or null. */
  r: number | null;
  /** r normalised to 25 °C on the CDR curve / on Arrhenius; null without a valid temperature. */
  r25Cdr: number | null;
  r25Arr: number | null;
  /** Plan 4.3 capture revision (timeline; null inside an OTA ambiguity window). */
  rev: number | null;
  firmware: string | null;
  exclusions: RExclusion[];
  /** timeExclusions: the 'time' kinds in force at the crank. */
  timeExclusions: string[];
}

/**
 * Every crank's admission verdict, as fleetHealth.ts would reach it on arrival (see the header), oldest
 * first. `frozen: 'fixture'` (default) marks the cranks the fixture found frozen (733a #85-95, equal to the
 * app's own judgement since B1.6, which the SoH replay re-checks); 'none' marks nothing.
 */
export function crankVerdicts(fx: Fixture, opts: { frozen?: 'fixture' | 'none' } = {}): CrankVerdict[] {
  const chem = fx.header.battery.chemistry as Chemistry;
  const rows = harnessRows(fx);
  const he = headlineEntries();
  // B3.3 (fleetHealth): a stored reading the log shows frozen carries tempFrozen (markFrozenAnchors); the
  // fixture's verdict equals the app's on 733a (B1.6). Without B3.3 the anchor is a bare volts value.
  const frozenAt = new Set(fx.ocvReadings.filter((r) => r.temp_frozen).map((r) => r.epoch_true_s));
  const stored = qualifiedRestedAnchors(storedOcvOf(fx.ocvReadings))
    .map((a) => (he && frozenAt.has(a.epochS) ? { ...a, tempFrozen: true } : a));
  const anchorOf = (as: RestedAnchor[], t: number) => (he ? he.restedAnchorBefore(as, t) : restedVoltsBefore(as, t));
  const markFrozen = (opts.frozen ?? 'fixture') === 'fixture';
  const cranks = fx.cranks.filter((c) => crankTime(c) != null)
    .sort((a, b) => (crankTime(a)! - crankTime(b)!) || (a.seq - b.seq));
  // B3.3: the marks markCrankContext attaches, from what a phone on this build holds (the app's seeded
  // annotations, the log, the firmware timeline). None without B3.3 (baseline mode on main).
  const anns = he ? viewAnnotations(fx, Infinity) : [];
  const timeline = he ? he.firmwareTimeline(fx.header.device) : [];
  const hours = he ? restHoursOf(rows) : [];
  const timeFaults = he ? he.timeFaultsOf(anns, fx.header.device) : [];
  const deviceCranks = cranks.map((c) => ({ seq: c.seq, epochS: crankTime(c) }));
  // E34: the gap to the board's previous crank (markCrankContext's prevStartGapS), when this checkout has it.
  const gaps = he ? startGapsEntry() : null;
  const asApp = (c: FixtureCrank): GradedCrank => {
    const { ctx: _ctx, row: _row, batteryId: _b, ...ev } = c;
    const base: GradedCrank = { ...ev, epochS: crankTime(c), ...(markFrozen && c.ctx.tempFrozen ? { tempFrozen: true } : {}) };
    if (!he) return base;
    const t = base.epochS!;
    const pt = he.preCrankTemp(rows, t);
    return {
      ...(gaps ? gaps([base], deviceCranks)[0] : base),
      dqKinds: he.dqKindsAt(anns, fx.header.device, t), captureRev: he.captureRevFor(base, timeline).rev,
      preTempMedianC: pt.medianC, preTempRows: pt.n,
      restClass: he.restedStart(base, rows, { cranks: deviceCranks, hours, timeFaults }),
    };
  };
  const logAnchors: RestedAnchor[] = [];
  for (const c of cranks) {
    const ev = asApp(c);
    const t = ev.epochS!;
    // E34: a loaded start with no anchor reads the rest it ended as well (crankAnchors.ts).
    const why = measurementRefusal(ev, chem, anchorOf(stored, t))?.reason;
    if (why !== 'below-soc-gate' && why !== 'loaded-no-anchor') continue;
    const r = preCrankRestReading(buildRests({ log: sliceRows(rows, t - 26 * 3600, t - 1), board: [], stored: [], reads: [] }), t);
    if (r) {
      logAnchors.push(he
        ? { epochS: r.atS, volts: r.volts, tempValid: r.tempC != null, ...(r.tempC != null ? { tempC: r.tempC } : {}), ...(r.restedS != null ? { restedS: r.restedS, clockS: r.restedS } : {}) }
        : { epochS: r.atS, volts: r.volts, ...(r.tempC != null ? { tempC: r.tempC } : {}), ...(r.restedS != null ? { restedS: r.restedS } : {}) });
    }
  }
  const anchors = [...stored, ...logAnchors];
  anchorsCache.set(fx, anchors);
  return cranks.map((c) => {
    const app = asApp(c);
    const t = app.epochS!;
    const anchor = anchorOf(anchors, t);
    const before = anchor == null ? null : typeof anchor === 'number' ? anchor : anchor.volts;
    const r = internalResistance(app);
    const T = app.tempC;
    const ok = r != null && r > 0 && T != null && Number.isFinite(T) && !app.tempFrozen;
    return {
      seq: c.seq, t, crank: c, app,
      refusal: measurementRefusal(app, chem, anchor),
      anchorV: before != null && before > app.vRest ? before : null,
      r,
      r25Cdr: ok ? resistanceAt25C_Cdr(r!, T!) : null,
      r25Arr: ok ? resistanceAt25C(r!, T!) : null,
      rev: c.ctx.captureRev,
      firmware: c.ctx.firmware,
      exclusions: resistanceExclusions(fx, c),
      timeExclusions: timeExclusions(fx, c),
    };
  });
}

const anchorsCache = new WeakMap<Fixture, RestedAnchor[]>();
/** The rested anchors crankVerdicts graded with (stored + R3 log), for callers that grade the same way (SOH-14). */
export function crankAnchorsOf(fx: Fixture): RestedAnchor[] {
  if (!anchorsCache.has(fx)) crankVerdicts(fx);
  return anchorsCache.get(fx)!;
}

/** The cranks a resistance statistic may use: a measured app R and no exclusion. */
export function scorable(vs: readonly CrankVerdict[]): CrankVerdict[] {
  return vs.filter((v) => v.r != null && v.exclusions.length === 0);
}

/** Refusal reasons counted, plus 'admitted'. */
export function gateTally(vs: readonly CrankVerdict[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const v of vs) {
    const k = v.refusal ? v.refusal.reason : 'admitted';
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}

/* ------------------------------------------------------------ statistics */

/**
 * Coefficient of variation in percent. 'population' (sd over n, the plan's and the data review's convention)
 * by default; 'sample' divides by n - 1. Null under 2 values.
 */
export function cvPct(xs: readonly (number | null)[], kind: 'population' | 'sample' = 'population'): number | null {
  const v = xs.filter((x): x is number => x != null && Number.isFinite(x));
  if (v.length < 2) return null;
  const m = mean(v)!;
  const ss = v.reduce((s, x) => s + (x - m) ** 2, 0);
  return (Math.sqrt(ss / (kind === 'population' ? v.length : v.length - 1)) / m) * 100;
}

/** Temperature bands for reporting: below the validated 21 °C, then 21-35, 35-50, 50 and above. */
export const TEMP_BANDS = [
  { id: '<21', lo: -Infinity, hi: 21 }, { id: '21-35', lo: 21, hi: 35 }, { id: '35-50', lo: 35, hi: 50 }, { id: '>=50', lo: 50, hi: Infinity },
] as const;

export function tempBand(tempC: number | null | undefined): string {
  if (tempC == null || !Number.isFinite(tempC)) return 'none';
  return TEMP_BANDS.find((b) => tempC >= b.lo && tempC < b.hi)!.id;
}

export interface CrankPair { a: CrankVerdict; b: CrankVerdict; dPct: number }

/**
 * Back-to-back repeatability: consecutive cranks of one pairId group (each 20 min or less after the previous
 * one), dPct = |ΔR| / pair mean, raw app R, percent.
 * - 'compliant' (default): both scorable (no exclusion) and of the SAME known capture revision - a pair
 *   never crosses a capture boundary, and an ambiguity window (null revision) never pairs.
 * - 'plan': every pair with an app R, as the plan's 17-pair figure was computed (it includes the
 *   0.28/0.29 ambiguity group #15-18 and #93-94 inside the provisional GROUND_TEST window).
 */
export function backToBackPairs(vs: readonly CrankVerdict[], mode: 'compliant' | 'plan' = 'compliant'): CrankPair[] {
  const out: CrankPair[] = [];
  const ok = (v: CrankVerdict) => v.crank.ctx.pairId != null && v.r != null && (mode === 'plan' || v.exclusions.length === 0);
  for (let k = 1; k < vs.length; k++) {
    const a = vs[k - 1];
    const b = vs[k];
    if (!ok(a) || !ok(b) || a.crank.ctx.pairId !== b.crank.ctx.pairId) continue;
    if (mode === 'compliant' && (a.rev == null || b.rev == null || a.rev !== b.rev)) continue;
    out.push({ a, b, dPct: (Math.abs(a.r! - b.r!) / ((a.r! + b.r!) / 2)) * 100 });
  }
  return out;
}

/** Ordinary least squares y = a + b x, with the slope's standard error. Null under 3 points. */
export function ols(xs: readonly number[], ys: readonly number[]): { a: number; b: number; se: number; n: number } | null {
  const n = xs.length;
  if (n < 3 || ys.length !== n) return null;
  const mx = xs.reduce((s, x) => s + x, 0) / n;
  const my = ys.reduce((s, y) => s + y, 0) / n;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) { sxx += (xs[i] - mx) ** 2; sxy += (xs[i] - mx) * (ys[i] - my); }
  if (!(sxx > 0)) return null;
  const b = sxy / sxx;
  const a = my - b * mx;
  let sse = 0;
  for (let i = 0; i < n; i++) sse += (ys[i] - a - b * xs[i]) ** 2;
  return { a, b, se: Math.sqrt(sse / (n - 2) / sxx), n };
}

/**
 * The car's local day, as the data review grouped "driving days": US Central daylight time (UTC-5), which
 * holds through the whole fixture (DST ends 2026-11-01). A day number, days since the epoch.
 */
export const LOCAL_DAY_OFFSET_S = -5 * 3600;
export function localDay(epochS: number): number {
  return Math.floor((epochS + LOCAL_DAY_OFFSET_S) / 86400);
}

export interface WearSlope { n: number; days: number; slopePctPerYr: number; sePctPerYr: number; t: number }

/**
 * The day-mean wear slope (data review 6.4, plan B2.2 "recorded"): the mean of ln(CDR R25) over each local
 * driving day, an OLS line on the day number, the slope times 365 as percent per year, with its standard
 * error. One point per day, so same-day correlation does not inflate the count. Null under 3 days.
 */
export function dayMeanWearSlope(vs: readonly CrankVerdict[]): WearSlope | null {
  const by = new Map<number, number[]>();
  for (const v of vs) {
    if (v.r25Cdr == null) continue;
    const d = localDay(v.t);
    by.set(d, [...(by.get(d) ?? []), Math.log(v.r25Cdr)]);
  }
  const days = [...by.keys()].sort((a, b) => a - b);
  const fit = ols(days, days.map((d) => mean(by.get(d)!)!));
  if (!fit) return null;
  return {
    n: vs.filter((v) => v.r25Cdr != null).length, days: days.length,
    slopePctPerYr: fit.b * 365 * 100, sePctPerYr: fit.se * 365 * 100, t: fit.b / fit.se,
  };
}

/** NO_START or CURRENT_CLIPPED: the board's own "not a measurement" bits. */
export const NOT_MEASUREMENT_FLAGS = CFlag.NO_START | CFlag.CURRENT_CLIPPED;
