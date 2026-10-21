/**
 * The two reasons syncToCloud skips on purpose, and how the store tells them
 * from a refusal (B5.4, D12).
 *
 * ⚠️ A DELIBERATE SKIP IS NOT AN ERROR. syncOnce returns `skipped` both when
 * this build has no cloud configured (or nobody is signed in) and when the
 * server refused part of the push. The store logged every `skipped` as
 * `cloud.push_partial`, severity error, "Part of the cloud sync was refused" -
 * so the cloud-off build wrote a false Error row on every launch (15 of them
 * in the Simulator check), burying the real ones. A real refusal still logs
 * as an error; these two log nothing.
 *
 * A module of its own, not an export of sync.ts: the tests that replace
 * src/lib/sync with a mock (storeHarness and the screen smoke tests) would
 * otherwise hand the store `undefined`.
 */
export const SKIP_NOT_CONFIGURED = 'Cloud sync is not configured';
export const SKIP_NO_SESSION = 'No cloud session';

/** Is this `skipped` a deliberate skip (no cloud in this build, or nobody signed in), not a refusal? */
export function isDeliberateSkip(skipped: string | null | undefined): boolean {
  return skipped === SKIP_NOT_CONFIGURED || skipped === SKIP_NO_SESSION;
}
