/**
 * The backtest's machine-readable output (plan B1.2): JSONL records appended to
 * $BACKTEST_REPORT_DIR/results.jsonl, and ONLY when that variable is set. A plain `npx jest` writes
 * nothing anywhere.
 *
 * scripts/backtest/run.mjs sets the variable, runs the backtest suites, puts the lines in one canonical
 * order (jest runs files in parallel, so the append order is not deterministic; the canonical order is)
 * and renders report.json and report.html with scripts/backtest/render-report.mjs.
 *
 * ⚠️ NOTHING HERE WRITES THE BASELINE. __tests__/backtest/baseline.json is written by
 * scripts/backtest/record-baseline.mjs, by hand, and never by jest or CI (reportRender.test.ts asserts
 * it with an fs spy and a source scan).
 *
 * Records are stable: keys sorted, no timestamps, non-finite numbers as null - so two runs on the same
 * code and fixtures give byte-identical lines (B2.1's determinism check).
 */
import * as fs from 'fs';
import * as path from 'path';

/** The results file name inside the report directory. */
export const RESULTS_FILE = 'results.jsonl';

/** The report directory, or null when reporting is off. */
export function reportDir(): string | null {
  const d = process.env.BACKTEST_REPORT_DIR;
  return d && d.trim() ? path.resolve(d) : null;
}

/** JSON with object keys sorted at every level and non-finite numbers as null. */
export function stableStringify(v: unknown): string {
  return JSON.stringify(sortKeys(v));
}

function sortKeys(v: unknown): unknown {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(o).sort()) if (o[k] !== undefined) out[k] = sortKeys(o[k]);
    return out;
  }
  return v;
}

export type RecordType = 'metric' | 'exclusions' | 'qualifier' | 'synthetic' | 'needs-new-data' | 'note';

/** Append one record when reporting is on. Returns whether it was written. */
export function appendRecord(type: RecordType, body: Record<string, unknown>): boolean {
  const dir = reportDir();
  if (!dir) return false;
  fs.mkdirSync(dir, { recursive: true });
  // One write per line; appends of a single line do not interleave on a local filesystem.
  fs.appendFileSync(path.join(dir, RESULTS_FILE), `${stableStringify({ type, ...body })}\n`);
  return true;
}

/** A qualifier outcome on the real data: how often a figure came out at each tier (or withheld). */
export interface QualifierOutcome {
  id: string;
  algorithm: string;
  figure: string;
  fixture: string;
  /** Count per outcome, e.g. { confirmed: 0, good: 0, estimated: 3, rough: 7, withheld: 4 }. */
  counts: Record<string, number>;
  note?: string;
}

export function recordQualifier(q: QualifierOutcome): boolean {
  return appendRecord('qualifier', { ...q });
}

/** A synthetic result: always labelled synthetic, model-conditional (plan B2.3 risk). */
export interface SyntheticResult {
  id: string;
  algorithm: string;
  scenario: string;
  value: number | null;
  unit: string;
  note?: string;
}

export function recordSynthetic(s: SyntheticResult): boolean {
  return appendRecord('synthetic', { ...s, label: 'synthetic, model-conditional' });
}

/** An item for the report's "What only new data can confirm" section (beyond plan section 9's list). */
export function recordNeedsNewData(item: { id: string; algorithm: string; text: string }): boolean {
  return appendRecord('needs-new-data', { ...item });
}

/** A free-text note attached to an algorithm's section. */
export function recordNote(note: { id: string; algorithm: string; text: string }): boolean {
  return appendRecord('note', { ...note });
}
