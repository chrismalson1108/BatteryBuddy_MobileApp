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
 * every reason a crank may not feed an R statistic: the GROUND_TEST window (#79-84 - the 10-18 ground move,
 * +1200 A, NO_START / CURRENT_CLIPPED - and the provisional window after it), RAIL, CLOCK_UNRELIABLE,
 * BOOT_BURST, a temperature that is not a measurement (733a's freeze from 10-18 10:54Z, B1.6), or current
 * that did not flow out of the battery. The scored statistics use only cranks with none, and are reported
 * per board, per capture revision and per temperature band before any pooling (C17). Where the plan's own
 * number was computed with some of those cranks in, it is reproduced as a labelled in-sample pin beside the
 * compliant figure, never instead of it.
 */
import { CFlag, type Chemistry, type CrankEvent } from '../../src/device/contract';
import {
  internalResistance, measurementRefusal, qualifiedRestedAnchors, resistanceAt25C, resistanceAt25C_Cdr,
  restedVoltsBefore, type MeasurementRefusal, type RestedAnchor,
} from '../../src/domain/estimation';
import { buildRests, preCrankRestReading } from '../../src/domain/restReadings';
import { mean, median } from './metrics';
import { crankTime, sliceRows } from './replay';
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
 * The flip bar is HARMONISED (C35): B2.2 said "at most 1 per 30 days", B3.3 "at most 3". One rule now:
 * at most flipsPer30DaysMax band changes per started 30 days of the scored span, and never more than
 * flipsTotalMax (flipBar). On a scored span of 30 days or less that is 1, the stricter of the two readings.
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
  /** No admitted crank may come from a window of these kinds. */
  excludedWindows: ['GROUND_TEST', 'RAIL', 'CLOCK_UNRELIABLE', 'BOOT_BURST', 'TEMP_INVALID'] as readonly string[],
} as const;

/** The harmonised flip bar for a scored span of `spanS` seconds (see B22_ACCEPTANCE). */
export function flipBar(spanS: number): number {
  const per = B22_ACCEPTANCE.flipsPer30DaysMax * Math.max(1, Math.ceil(spanS / (30 * 86400)));
  return Math.min(B22_ACCEPTANCE.flipsTotalMax, per);
}

export interface BandPoint { seq: number; tS: number; band: string }

export interface FlipSplit {
  /** Seqs of the updates whose band differs from the previous known update, all / before / after the split. */
  flips: number[];
  before: number[];
  after: number[];
  /** Known updates before / after the split. */
  nBefore: number;
  nAfter: number;
  /** First to last known update after the split, seconds (the scored span). */
  scoredSpanS: number;
  /** flipBar(scoredSpanS) and whether the after-split flips meet it. */
  bar: number;
  passes: boolean;
}

/**
 * Band changes of a headline series ('unknown' points are skipped, as the harness counts them), split at
 * C35_SPLIT_S. A change is attributed to the side its own update falls on.
 */
export function flipSplit(points: readonly BandPoint[], splitS = C35_SPLIT_S): FlipSplit {
  const known = points.filter((p) => p.band !== 'unknown');
  const flips: number[] = [];
  const before: number[] = [];
  const after: number[] = [];
  for (let i = 1; i < known.length; i++) {
    if (known[i].band === known[i - 1].band) continue;
    flips.push(known[i].seq);
    (known[i].tS < splitS ? before : after).push(known[i].seq);
  }
  const post = known.filter((p) => p.tS >= splitS);
  const scoredSpanS = post.length ? post[post.length - 1].tS - post[0].tS : 0;
  const bar = flipBar(scoredSpanS);
  return {
    flips, before, after, nBefore: known.length - post.length, nAfter: post.length, scoredSpanS, bar,
    passes: after.length <= bar,
  };
}

/* ------------------------------------------------------------ capture revisions (C17) */

/** Plan 4.3 with C17: the app-resistance segment of a capture revision. Rev 4 is its own segment C. */
export const APP_R_SEGMENT_DEFAULT: Readonly<Record<number, 'A' | 'B' | 'C'>> = { 1: 'A', 2: 'B', 3: 'B', 4: 'C' };

/** The segment of a revision; null (an OTA ambiguity window) is never pooled with a known one. */
export function appSegment(rev: number | null): 'A' | 'B' | 'C' | null {
  return rev == null ? null : APP_R_SEGMENT_DEFAULT[rev] ?? null;
}

/* ------------------------------------------------------------ exclusions */

export type RExclusion = 'GROUND_TEST' | 'RAIL' | 'CLOCK_UNRELIABLE' | 'BOOT_BURST' | 'TEMP_INVALID' | 'NOT_A_DISCHARGE';

/** A crank's neighbourhood in the log for the row-bit test: the rows within this many seconds. */
export const EXCLUSION_NEAR_S = 120;

const ANNOTATION_KIND: Partial<Record<string, RExclusion>> = {
  GROUND_TEST: 'GROUND_TEST', RAIL: 'RAIL', CLOCK_UNRELIABLE: 'CLOCK_UNRELIABLE', BOOT_BURST: 'BOOT_BURST',
  TEMP_FROZEN: 'TEMP_INVALID', TEMP_INVALID: 'TEMP_INVALID',
};

/**
 * Every reason a crank's resistance may not be scored (plan B2.2 refusals), in a fixed order; [] = none.
 * Sources: the crank's ctx (groundTest, railFault, tempFrozen), the fixture's annotation intervals at the
 * crank's time, and the dq bits of the kept rows within EXCLUSION_NEAR_S of it.
 */
export function resistanceExclusions(fx: Fixture, c: FixtureCrank): RExclusion[] {
  const out = new Set<RExclusion>();
  const t = crankTime(c);
  if (c.ctx.groundTest) out.add('GROUND_TEST');
  if (c.ctx.railFault) out.add('RAIL');
  if (c.ctx.tempFrozen) out.add('TEMP_INVALID');
  if (t != null) {
    for (const a of fx.annotations) {
      const k = ANNOTATION_KIND[a.kind];
      if (!k || a.kind === 'CLOCK_SHIFTED') continue;
      if (a.from_s <= t && (a.to_s == null || t < a.to_s)) out.add(k);
    }
    let dq = 0;
    for (const r of sliceRows(harnessRows(fx), t - EXCLUSION_NEAR_S, t + EXCLUSION_NEAR_S)) dq |= r.dq;
    if (dq & DQ_BITS.GROUND_TEST) out.add('GROUND_TEST');
    if (dq & DQ_BITS.RAIL) out.add('RAIL');
    if (dq & DQ_BITS.CLOCK_UNRELIABLE) out.add('CLOCK_UNRELIABLE');
    if (dq & DQ_BITS.BOOT_BURST) out.add('BOOT_BURST');
    if (dq & (DQ_BITS.TEMP_FROZEN | DQ_BITS.TEMP_INVALID)) out.add('TEMP_INVALID');
  }
  const i = c.iAtVmin ?? c.iPeak;
  if (!(i < 0)) out.add('NOT_A_DISCHARGE');
  const order: RExclusion[] = ['GROUND_TEST', 'RAIL', 'CLOCK_UNRELIABLE', 'BOOT_BURST', 'TEMP_INVALID', 'NOT_A_DISCHARGE'];
  return order.filter((k) => out.has(k));
}

/* ------------------------------------------------------------ verdicts */

export interface CrankVerdict {
  seq: number;
  /** True clock. */
  t: number;
  crank: FixtureCrank;
  /** The crank as the app's functions take it: true clock, tempFrozen from the fixture's verdict. */
  app: CrankEvent;
  /** measurementRefusal with the R3 anchor (null = admitted). */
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
}

/**
 * Every crank's admission verdict, as fleetHealth.ts would reach it on arrival (see the header), oldest
 * first. `frozen: 'fixture'` (default) marks the cranks the fixture found frozen (733a #85-95, equal to the
 * app's own judgement since B1.6, which the SoH replay re-checks); 'none' marks nothing.
 */
export function crankVerdicts(fx: Fixture, opts: { frozen?: 'fixture' | 'none' } = {}): CrankVerdict[] {
  const chem = fx.header.battery.chemistry as Chemistry;
  const rows = harnessRows(fx);
  const stored = qualifiedRestedAnchors(storedOcvOf(fx.ocvReadings));
  const markFrozen = (opts.frozen ?? 'fixture') === 'fixture';
  const cranks = fx.cranks.filter((c) => crankTime(c) != null)
    .sort((a, b) => (crankTime(a)! - crankTime(b)!) || (a.seq - b.seq));
  const asApp = (c: FixtureCrank): CrankEvent => {
    const { ctx: _ctx, row: _row, batteryId: _b, ...ev } = c;
    return { ...ev, epochS: crankTime(c), ...(markFrozen && c.ctx.tempFrozen ? { tempFrozen: true } : {}) };
  };
  const logAnchors: RestedAnchor[] = [];
  for (const c of cranks) {
    const ev = asApp(c);
    const t = ev.epochS!;
    if (measurementRefusal(ev, chem, restedVoltsBefore(stored, t))?.reason !== 'below-soc-gate') continue;
    const r = preCrankRestReading(buildRests({ log: sliceRows(rows, t - 26 * 3600, t - 1), board: [], stored: [], reads: [] }), t);
    if (r) logAnchors.push({ epochS: r.atS, volts: r.volts, ...(r.tempC != null ? { tempC: r.tempC } : {}), ...(r.restedS != null ? { restedS: r.restedS } : {}) });
  }
  const anchors = [...stored, ...logAnchors];
  return cranks.map((c) => {
    const app = asApp(c);
    const t = app.epochS!;
    const before = restedVoltsBefore(anchors, t);
    const r = internalResistance(app);
    const T = app.tempC;
    const ok = r != null && r > 0 && T != null && Number.isFinite(T) && !app.tempFrozen;
    return {
      seq: c.seq, t, crank: c, app,
      refusal: measurementRefusal(app, chem, before),
      anchorV: before != null && before > app.vRest ? before : null,
      r,
      r25Cdr: ok ? resistanceAt25C_Cdr(r!, T!) : null,
      r25Arr: ok ? resistanceAt25C(r!, T!) : null,
      rev: c.ctx.captureRev,
      firmware: c.ctx.firmware,
      exclusions: resistanceExclusions(fx, c),
    };
  });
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
