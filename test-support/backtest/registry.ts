/**
 * Named metrics (plan B1.2). Every number a backtest pins goes through metric(id, spec): one id, one
 * definition, one label saying what kind of claim it is, written to the report when reporting is on.
 *
 * ⚠️ THE LABEL IS NOT OPTIONAL. Plan section 1: only evidence rows may be quoted as accuracy. A metric is
 * either
 *   - inSample: true  -> "regression pin (in-sample)": it guards against drift and claims nothing; or
 *   - inSample: false -> "evidence (loo | time-ordered | cross-board)", or "synthetic, model-conditional",
 *     or "qualitative check (cross-board, not evidence)" (B5.3: a check on another board whose own data cannot
 *     support an accuracy claim - the Falcon, whose clock is unreliable - is labelled as what it is).
 * An out-of-sample metric that does not say which kind it is is refused.
 *
 * ⚠️ n < 3 IS "insufficient", NEVER ASSERTED (plan B1.2 refusals). The value is still reported; assertable()
 * is false for it and assertMetric() throws on it.
 *
 * ⚠️ ids are unique and look like 'ocv.emaRms65m' (lower-case group, dot, then letters and digits, more
 * dots allowed). B1.5's provenance test looks for a data-fit entry's metric id as a quoted literal in
 * __tests__/backtest/, so ids are written as literals at the metric() call.
 */
import type { Ci } from './metrics';
import { INSUFFICIENT_N } from './metrics';
import { ABSENT_TEXT } from './adapters';
import { appendRecord } from './report';

export type MetricDirection = 'lower-is-better' | 'higher-is-better' | 'closer-to-zero' | 'none';
export type EvidenceKind = 'loo' | 'time-ordered' | 'cross-board' | 'synthetic' | 'qualitative';
export type MetricRole = 'accuracy' | 'refusal' | 'count' | 'derivation' | 'coverage';
export type ThresholdOp = '<=' | '<' | '>=' | '>' | '==';

export interface MetricSpec {
  /** 'ocv', 'soc', 'counter', 'soh', 'crank', 'parked', 'eol', 'harness', ... */
  algorithm: string;
  unit: string;
  value: number | null;
  ci?: Ci | null;
  n: number;
  /** A bar the value must meet (e.g. coverage >= 0.9). Pass/fail is reported, and only for 'ok' metrics. */
  threshold?: { op: ThresholdOp; value: number } | null;
  direction: MetricDirection;
  inSample: boolean;
  /** Required when inSample is false; forbidden when it is true. */
  evidence?: EvidenceKind;
  /** The key this metric is stored under in __tests__/backtest/baseline.json. */
  baselineKey: string;
  role?: MetricRole;
  /**
   * For a refusal pin: did the refusal hold? Required unless the metric is n/a (metricNA), where it must
   * not be true. record-baseline refuses to record over a failed one.
   */
  held?: boolean;
  fixture?: string;
  note?: string;
}

export type MetricState = 'ok' | 'insufficient' | 'n/a';

export interface RegisteredMetric extends MetricSpec {
  id: string;
  label: string;
  status: MetricState;
  /** Threshold result for an 'ok' metric with a threshold; null otherwise. */
  pass: boolean | null;
  /** Why the value is n/a (baseline mode: the entry point is absent on this checkout). */
  reason?: string;
}

export const METRIC_ID = /^[a-z]+(\.[A-Za-z0-9]+)+$/;

const registry = new Map<string, RegisteredMetric>();

export function labelOf(spec: Pick<MetricSpec, 'inSample' | 'evidence'>): string {
  if (spec.inSample) return 'regression pin (in-sample)';
  if (spec.evidence === 'synthetic') return 'synthetic, model-conditional';
  if (spec.evidence === 'qualitative') return 'qualitative check (cross-board, not evidence)';
  return `evidence (${spec.evidence})`;
}

function check(id: string, spec: MetricSpec, reason?: string): void {
  if (!METRIC_ID.test(id)) throw new Error(`metric id '${id}' does not match ${METRIC_ID}`);
  if (registry.has(id)) throw new Error(`metric id '${id}' is registered twice`);
  if (!spec.algorithm || !spec.unit || !spec.baselineKey) throw new Error(`metric ${id}: algorithm, unit and baselineKey are required`);
  if (!Number.isInteger(spec.n) || spec.n < 0) throw new Error(`metric ${id}: n must be a non-negative integer`);
  if (spec.inSample && spec.evidence) throw new Error(`metric ${id}: an in-sample pin cannot also claim evidence (${spec.evidence})`);
  if (!spec.inSample && !spec.evidence) throw new Error(`metric ${id}: an out-of-sample metric must say which evidence (loo, time-ordered, cross-board, synthetic, qualitative)`);
  if (spec.value != null && !Number.isFinite(spec.value)) throw new Error(`metric ${id}: value must be finite or null`);
  if (reason == null) {
    if (spec.role === 'refusal' && typeof spec.held !== 'boolean') throw new Error(`metric ${id}: a refusal pin must say whether it held`);
  } else if (spec.held === true) {
    // An absent entry point has neither held nor failed (C21): n/a, never a claim that it held.
    throw new Error(`metric ${id}: an n/a metric cannot claim a refusal held`);
  }
}

function compare(op: ThresholdOp, a: number, b: number): boolean {
  switch (op) {
    case '<=': return a <= b;
    case '<': return a < b;
    case '>=': return a >= b;
    case '>': return a > b;
    case '==': return a === b;
  }
}

function register(id: string, spec: MetricSpec, reason?: string): RegisteredMetric {
  check(id, spec, reason);
  const status: MetricState = reason != null ? 'n/a' : spec.value == null || spec.n < INSUFFICIENT_N ? 'insufficient' : 'ok';
  const pass = status === 'ok' && spec.threshold && spec.value != null ? compare(spec.threshold.op, spec.value, spec.threshold.value) : null;
  const m: RegisteredMetric = { ...spec, id, label: labelOf(spec), status, pass, ...(reason != null ? { reason } : {}) };
  registry.set(id, m);
  appendRecord('metric', { ...m });
  return m;
}

/** Register one named metric (see the header for the rules). Returns it with its label and status. */
export function metric(id: string, spec: MetricSpec): RegisteredMetric {
  return register(id, spec);
}

/**
 * A metric whose entry point does not exist on this checkout (baseline mode only, amendment C21):
 * recorded as n/a with the reason, never failed and never asserted.
 */
export function metricNA(id: string, spec: Omit<MetricSpec, 'value' | 'n'>, reason = ABSENT_TEXT): RegisteredMetric {
  return register(id, { ...spec, value: null, n: 0 }, reason);
}

/** May a test assert on this metric's value? False for insufficient and n/a. */
export function assertable(m: RegisteredMetric): boolean {
  return m.status === 'ok';
}

/** The value of an assertable metric; throws for insufficient or n/a, so a test cannot pin noise. */
export function assertMetric(m: RegisteredMetric): number {
  if (m.status !== 'ok' || m.value == null) throw new Error(`metric ${m.id} is ${m.status} (n = ${m.n}) and must not be asserted`);
  return m.value;
}

/** Every metric registered in this module instance (one jest test file), in registration order. */
export function registeredMetrics(): RegisteredMetric[] {
  return [...registry.values()];
}

/** For the registry's own tests. */
export function resetRegistry(): void {
  registry.clear();
}
