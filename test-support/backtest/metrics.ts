/**
 * The metric library of the backtest harness (plan B1.2). Every number the batch-2 suites pin, and every
 * number a later algorithm PR quotes against them, is computed here - once - so two suites can never
 * disagree about what "RMS" or "the 95 % interval" means.
 *
 * ⚠️ WHY THIS EXISTS. The study's critic found mislabelled headlines (6.1 that should have been 5.90,
 * "valid-T 5.9" that should have been 5.7): every validation number came from a script outside the
 * suite, and no two scripts were checked against each other. A named metric computed by this file, in the
 * gate, cannot silently drift.
 *
 * Conventions (all pinned in __tests__/backtest/harnessCore.test.ts on hand-computed arrays):
 * - Errors are prediction minus truth. Non-finite entries (null, NaN) are dropped before any statistic,
 *   and `n` always counts only what was used.
 * - Fewer than INSUFFICIENT_N values is "insufficient": the statistic is still computed for the report but
 *   registry.metric marks it, and an insufficient metric is never asserted.
 * - Intervals are percentile bootstrap intervals, 2,000 draws, seeded mulberry32 (prng.ts). For B draws
 *   at level 1 - alpha the interval is [sorted[floor(B·alpha/2)], sorted[ceil(B·(1 - alpha/2)) - 1]]:
 *   for B = 2000, alpha = 0.05 that is [sorted[50], sorted[1949]], 50 draws outside on each side.
 * - Same-day rests are correlated (ICC 0.51-0.63, data review 2026-10-20), so an interval that treats
 *   them as independent is too narrow. clusterBootstrap resamples whole days.
 */
import { DEFAULT_SEED, mulberry32, randIndex } from './prng';

/** Below this many values a metric is reported as insufficient and never asserted (plan B1.2 refusals). */
export const INSUFFICIENT_N = 3;
/** Bootstrap draws (plan B1.2). */
export const BOOTSTRAP_DRAWS = 2000;
/** Two-sided level of every interval. */
export const CI_LEVEL = 0.95;

export interface Ci { lo: number; hi: number }

/** The finite values of a list, in order. */
export function finite(xs: readonly (number | null | undefined)[]): number[] {
  const out: number[] = [];
  for (const x of xs) if (typeof x === 'number' && Number.isFinite(x)) out.push(x);
  return out;
}

export function mean(xs: readonly (number | null | undefined)[]): number | null {
  const f = finite(xs);
  return f.length ? f.reduce((s, x) => s + x, 0) / f.length : null;
}

/** The median; the mean of the two middle values for an even count. */
export function median(xs: readonly (number | null | undefined)[]): number | null {
  const f = finite(xs).sort((a, b) => a - b);
  if (!f.length) return null;
  const m = f.length >> 1;
  return f.length % 2 ? f[m] : (f[m - 1] + f[m]) / 2;
}

/** Root mean square of the errors. */
export function rms(errs: readonly (number | null | undefined)[]): number | null {
  const f = finite(errs);
  return f.length ? Math.sqrt(f.reduce((s, x) => s + x * x, 0) / f.length) : null;
}

/** Mean signed error. */
export function bias(errs: readonly (number | null | undefined)[]): number | null {
  return mean(errs);
}

/** Mean absolute error. */
export function mae(errs: readonly (number | null | undefined)[]): number | null {
  const f = finite(errs);
  return f.length ? f.reduce((s, x) => s + Math.abs(x), 0) / f.length : null;
}

/** The signed error of largest magnitude (the first of a tie). */
export function worst(errs: readonly (number | null | undefined)[]): number | null {
  let w: number | null = null;
  for (const x of finite(errs)) if (w == null || Math.abs(x) > Math.abs(w)) w = x;
  return w;
}

export type MetricStatus = 'ok' | 'insufficient';

export function statusOf(n: number): MetricStatus {
  return n < INSUFFICIENT_N ? 'insufficient' : 'ok';
}

export interface ErrorSummary {
  n: number;
  rms: number | null;
  bias: number | null;
  worst: number | null;
  status: MetricStatus;
}

/** rms, bias and worst together, with n and the insufficient flag. */
export function summarize(errs: readonly (number | null | undefined)[]): ErrorSummary {
  const f = finite(errs);
  return { n: f.length, rms: rms(f), bias: bias(f), worst: worst(f), status: statusOf(f.length) };
}

/**
 * The Wilson score lower bound of a proportion k/n at two-sided confidence `conf`.
 * wilsonLower(9, 10) = 0.596 (plan B1.2 acceptance). Null for n = 0.
 */
export function wilsonLower(k: number, n: number, conf = CI_LEVEL): number | null {
  if (!(n > 0) || k < 0 || k > n) return null;
  const z = normalQuantile(1 - (1 - conf) / 2);
  const p = k / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = p + z2 / (2 * n);
  const half = z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return Math.max(0, (centre - half) / denom);
}

/**
 * The standard normal quantile (Acklam's rational approximation, relative error < 1.2e-9), so the
 * Wilson bound needs no table. normalQuantile(0.975) = 1.959964.
 */
export function normalQuantile(p: number): number {
  if (!(p > 0 && p < 1)) throw new RangeError(`normalQuantile: p must be in (0, 1), got ${p}`);
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const lo = 0.02425;
  if (p < lo) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > 1 - lo) return -normalQuantile(1 - p);
  const q = p - 0.5;
  const r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

export interface Coverage { k: number; n: number; frac: number | null; wilsonLower: number | null }

/**
 * Band coverage: how many truths fall inside [lo, hi] (inclusive), with the Wilson lower bound
 * (D44 rule 4 reports both). Items with a non-finite bound or truth are not counted.
 */
export function coverage(items: readonly { lo: number | null; hi: number | null; truth: number | null }[]): Coverage {
  let k = 0;
  let n = 0;
  for (const it of items) {
    if (![it.lo, it.hi, it.truth].every((x) => typeof x === 'number' && Number.isFinite(x))) continue;
    n++;
    if (it.truth! >= it.lo! && it.truth! <= it.hi!) k++;
  }
  return { k, n, frac: n ? k / n : null, wilsonLower: wilsonLower(k, n) };
}

export interface BootstrapOpts { draws?: number; seed?: number; level?: number }

export interface BootstrapResult {
  point: number | null;
  ci: Ci | null;
  n: number;
  draws: number;
  seed: number;
}

/** The percentile interval of a sorted list of draws (the convention in the header). */
export function percentileCi(sortedDraws: readonly number[], level = CI_LEVEL): Ci | null {
  const B = sortedDraws.length;
  if (!B) return null;
  const alpha = 1 - level;
  const lo = sortedDraws[Math.max(0, Math.floor((B * alpha) / 2))];
  const hi = sortedDraws[Math.min(B - 1, Math.ceil(B * (1 - alpha / 2)) - 1)];
  return { lo, hi };
}

/**
 * Percentile bootstrap of `stat` over `xs`, resampling items with replacement. Byte-deterministic for a
 * given seed. Draws where `stat` is not finite are dropped (and so a degenerate statistic narrows nothing:
 * with no finite draw the interval is null). Fewer than INSUFFICIENT_N items gives no interval.
 */
export function bootstrap<T>(xs: readonly T[], stat: (sample: T[]) => number | null, opts: BootstrapOpts = {}): BootstrapResult {
  const draws = opts.draws ?? BOOTSTRAP_DRAWS;
  const seed = opts.seed ?? DEFAULT_SEED;
  const n = xs.length;
  const pt = n ? stat([...xs]) : null;
  const point = pt != null && Number.isFinite(pt) ? pt : null;
  if (n < INSUFFICIENT_N) return { point, ci: null, n, draws, seed };
  const rng = mulberry32(seed);
  const out: number[] = [];
  const buf: T[] = new Array(n);
  for (let b = 0; b < draws; b++) {
    for (let i = 0; i < n; i++) buf[i] = xs[randIndex(rng, n)];
    const v = stat(buf);
    if (v != null && Number.isFinite(v)) out.push(v);
  }
  out.sort((a, b) => a - b);
  return { point, ci: percentileCi(out, opts.level), n, draws, seed };
}

export type PairedStat = 'rms' | 'mae' | 'mean';

const STATS: Record<PairedStat, (xs: number[]) => number | null> = { rms, mae, mean };

export interface PairedResult {
  /** Pairs where both errors are finite. */
  n: number;
  a: number | null;
  b: number | null;
  /** stat(a) - stat(b): negative means a is better for 'rms' and 'mae'. */
  diff: number | null;
  ci: Ci | null;
  stat: PairedStat;
  draws: number;
  seed: number;
}

/**
 * The paired difference stat(a) - stat(b) of two error lists over the SAME items (index i of a and b is
 * one item), with a bootstrap interval that resamples items jointly. Only pairs where both errors are
 * finite are used. D44: an improvement must have an interval excluding 0.
 */
export function pairedDiff(
  a: readonly (number | null | undefined)[], b: readonly (number | null | undefined)[],
  opts: BootstrapOpts & { stat?: PairedStat } = {},
): PairedResult {
  if (a.length !== b.length) throw new RangeError(`pairedDiff: ${a.length} errors against ${b.length}`);
  const stat = opts.stat ?? 'rms';
  const f = STATS[stat];
  const pairs: [number, number][] = [];
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)) pairs.push([x, y]);
  }
  const d = (ps: [number, number][]) => {
    const sa = f(ps.map((p) => p[0]));
    const sb = f(ps.map((p) => p[1]));
    return sa == null || sb == null ? null : sa - sb;
  };
  const boot = bootstrap(pairs, d, opts);
  return {
    n: pairs.length, a: f(pairs.map((p) => p[0])), b: f(pairs.map((p) => p[1])),
    diff: boot.point, ci: boot.ci, stat, draws: boot.draws, seed: boot.seed,
  };
}

/** A method fitted across items: fit on a training set, predict one held-out item. */
export interface Model<I, M> {
  fit(train: I[]): M | null;
  predict(model: M, item: I): number | null;
}

/**
 * Leave-one-out predictions: item i is predicted by the model fitted on every other item. Null where the
 * fit or the prediction refuses.
 */
export function loo<I, M>(items: readonly I[], model: Model<I, M>): (number | null)[] {
  return items.map((it, i) => {
    const m = model.fit(items.filter((_, j) => j !== i));
    return m == null ? null : model.predict(m, it);
  });
}

/**
 * Time-ordered (prequential) predictions: item k is predicted by the model fitted on items 0..k-1 only,
 * for k >= minTrain; earlier items are null. The items must already be in time order; with a `timeOf`
 * the order is checked and a violation throws.
 */
export function timeOrdered<I, M>(
  items: readonly I[], model: Model<I, M>, minTrain = 3, timeOf?: (item: I) => number,
): (number | null)[] {
  if (timeOf) {
    for (let i = 1; i < items.length; i++) {
      if (!(timeOf(items[i]) >= timeOf(items[i - 1]))) throw new RangeError(`timeOrdered: item ${i} is earlier than item ${i - 1}`);
    }
  }
  return items.map((it, k) => {
    if (k < minTrain) return null;
    const m = model.fit(items.slice(0, k));
    return m == null ? null : model.predict(m, it);
  });
}

export interface ClusterBootstrapResult extends BootstrapResult {
  /** Distinct clusters resampled. */
  clusters: number;
}

/**
 * Bootstrap that resamples whole clusters (by default: UTC days) with replacement, so correlated items
 * move together. With fewer than INSUFFICIENT_N clusters there is no interval.
 */
export function clusterBootstrap<T>(
  xs: readonly T[], by: (x: T) => string | number, stat: (sample: T[]) => number | null, opts: BootstrapOpts = {},
): ClusterBootstrapResult {
  const draws = opts.draws ?? BOOTSTRAP_DRAWS;
  const seed = opts.seed ?? DEFAULT_SEED;
  const keys: (string | number)[] = [];
  const groups = new Map<string | number, T[]>();
  for (const x of xs) {
    const k = by(x);
    if (!groups.has(k)) { groups.set(k, []); keys.push(k); }
    groups.get(k)!.push(x);
  }
  const pt = xs.length ? stat([...xs]) : null;
  const point = pt != null && Number.isFinite(pt) ? pt : null;
  const c = keys.length;
  if (c < INSUFFICIENT_N) return { point, ci: null, n: xs.length, draws, seed, clusters: c };
  const rng = mulberry32(seed);
  const out: number[] = [];
  for (let b = 0; b < draws; b++) {
    const sample: T[] = [];
    for (let i = 0; i < c; i++) sample.push(...groups.get(keys[randIndex(rng, c)])!);
    const v = stat(sample);
    if (v != null && Number.isFinite(v)) out.push(v);
  }
  out.sort((a, b) => a - b);
  return { point, ci: percentileCi(out, opts.level), n: xs.length, draws, seed, clusters: c };
}

/** The UTC calendar day of an epoch, the default cluster for clusterBootstrap. */
export function utcDay(epochS: number): string {
  return new Date(epochS * 1000).toISOString().slice(0, 10);
}

/** Pearson correlation; null with fewer than INSUFFICIENT_N finite pairs or zero variance. */
export function pearson(x: readonly (number | null)[], y: readonly (number | null)[]): number | null {
  const ps: [number, number][] = [];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const a = x[i];
    const b = y[i];
    if (typeof a === 'number' && Number.isFinite(a) && typeof b === 'number' && Number.isFinite(b)) ps.push([a, b]);
  }
  if (ps.length < INSUFFICIENT_N) return null;
  const mx = ps.reduce((s, p) => s + p[0], 0) / ps.length;
  const my = ps.reduce((s, p) => s + p[1], 0) / ps.length;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (const [a, b] of ps) { sxy += (a - mx) * (b - my); sxx += (a - mx) ** 2; syy += (b - my) ** 2; }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null;
}
