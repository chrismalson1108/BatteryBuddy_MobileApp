/**
 * The one reason syncToCloud skips on purpose, and how the store tells it from
 * a failure (B5.4, D12; narrowed in review round 2).
 *
 * ⚠️ A DELIBERATE SKIP IS NOT AN ERROR. syncOnce returns `skipped` when this
 * build has no cloud configured, when there is no signed-in session, and when
 * the server refused part of the push. The store logged every `skipped` as
 * `cloud.push_partial`, severity error, "Part of the cloud sync was refused" -
 * so the cloud-off build wrote a false Error row on every launch (15 of them
 * in the Simulator check), burying the real ones. Only "not configured" is
 * deliberate, and only it logs nothing.
 *
 * ⚠️ "No cloud session" IS NOT DELIBERATE (review round 2). A cloud-off build
 * returns "not configured" before ensureSession runs (sync.ts), so no session
 * only happens in a configured build - and that build cannot be opened without
 * signing in (_layout.tsx; OPEN_WORK item 5: no anonymous session). There it
 * means a lost session or a failed offline refresh, which stops cloud sync:
 * field data R6 (sync.ts) has one at 10-04 10:59, after which an item reached
 * the cloud 5 h late, and the Error row was its only trace. The store logs it
 * as its own code, `cloud.no_session`, severity error.
 *
 * A module of its own, not an export of sync.ts: the tests that replace
 * src/lib/sync with a mock (storeHarness and the screen smoke tests) would
 * otherwise hand the store `undefined`.
 */
export const SKIP_NOT_CONFIGURED = 'Cloud sync is not configured';
export const SKIP_NO_SESSION = 'No cloud session';

/** Is this `skipped` a deliberate skip (no cloud in this build)? A missing session or a refusal is not. */
export function isDeliberateSkip(skipped: string | null | undefined): boolean {
  return skipped === SKIP_NOT_CONFIGURED;
}
