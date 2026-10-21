/**
 * How the harness reaches app entry points that do not exist on every checkout (plan B1.2, amendment C21).
 *
 * ⚠️ THE SAME HARNESS MUST RUN ON MAIN 5fb267f. The "before" column of the baseline (B2.5) is recorded by
 * copying test-support/, scripts/backtest/ and __tests__/backtest/ into a checkout of main and running
 * them there. Batch-1 entry points (bands.counterTerms, dataQuality.excludedAt, ocvFit.measured12h, ...)
 * do not exist there, and a static import of one would fail the whole file. So a backtest asks for them
 * here, by feature detection (`typeof mod[name] === 'function'`).
 *
 * ⚠️ ABSENT IS AN ANSWER ONLY IN BASELINE MODE. With BACKTEST_BASELINE_MODE=1 (set by
 * `run.mjs --baseline`) a missing entry point comes back null and the caller records the metric as
 * 'n/a (absent at this checkout)' (registry.metricNA). Without it, a missing entry point THROWS: on the
 * branch a renamed or deleted function must fail the gate, never silently stop being scored.
 * record-baseline.mjs accepts n/a only in a column whose name starts with "main_".
 */
import * as path from 'path';

/** The repository root of the checkout this file lives in. */
export const REPO_ROOT = path.resolve(__dirname, '..', '..');

/** The text a metric carries when its entry point is missing in baseline mode. */
export const ABSENT_TEXT = 'n/a (absent at this checkout)';

/** True when run.mjs was started with --baseline (C21). */
export function baselineMode(): boolean {
  return process.env.BACKTEST_BASELINE_MODE === '1';
}

const modCache = new Map<string, Record<string, unknown> | null>();

/**
 * The module at `rel` (repo-relative, no extension, e.g. 'src/domain/ocvFit'), or null when this
 * checkout has no such file. A module that exists but throws while loading is NOT absent: the error
 * propagates.
 */
export function tryModule(rel: string): Record<string, unknown> | null {
  if (modCache.has(rel)) return modCache.get(rel)!;
  const abs = path.join(REPO_ROOT, rel);
  let mod: Record<string, unknown> | null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    mod = require(abs) as Record<string, unknown>;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // Only "this file does not exist" counts as absent; anything else is a real failure.
    if (/Cannot find module/.test(msg) && msg.includes(abs)) mod = null;
    else throw e;
  }
  modCache.set(rel, mod);
  return mod;
}

/** A function export, or null when the module or the export is missing (no baseline-mode check). */
export function entry<F extends (...args: never[]) => unknown>(rel: string, name: string): F | null {
  const m = tryModule(rel);
  const f = m ? m[name] : undefined;
  return typeof f === 'function' ? (f as F) : null;
}

/** A non-function export (a constant), or undefined when missing. */
export function exported<T>(rel: string, name: string): T | undefined {
  const m = tryModule(rel);
  return m && name in m ? (m[name] as T) : undefined;
}

/**
 * The entry point a backtest needs. Missing: null in baseline mode, a thrown error otherwise (see the
 * header). `what` names the caller in the error.
 */
export function need<F extends (...args: never[]) => unknown>(rel: string, name: string, what = ''): F | null {
  const f = entry<F>(rel, name);
  if (f) return f;
  if (baselineMode()) return null;
  throw new Error(`backtest${what ? ` ${what}` : ''}: ${rel}.${name} is not a function on this checkout `
    + '(outside baseline mode a missing entry point fails the gate; see test-support/backtest/adapters.ts)');
}

/** As `need`, for a constant. */
export function needValue<T>(rel: string, name: string, what = ''): T | undefined {
  const v = exported<T>(rel, name);
  if (v !== undefined) return v;
  if (baselineMode()) return undefined;
  throw new Error(`backtest${what ? ` ${what}` : ''}: ${rel}.${name} is not exported on this checkout`);
}
