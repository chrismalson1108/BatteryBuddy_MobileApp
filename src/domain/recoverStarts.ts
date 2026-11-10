/**
 * The words of "Recover missing starts from the monitor" (store.recoverMissingCranks,
 * src/ui/RecoverStarts.tsx). Pure, so they are tested without a store.
 */

/** Why the action is unavailable, or null when it can run. */
export function recoverUnavailableReason(s: {
  deviceId: string | null | undefined; activeDeviceId: string | null; phase: string; syncing: boolean;
}): string | null {
  if (!s.deviceId) return 'No monitor is paired with this car.';
  if (s.activeDeviceId !== s.deviceId || s.phase !== 'ready') {
    return 'Connect to this car\'s monitor to recover starts: they are read from the monitor itself.';
  }
  if (s.syncing) return 'A sync is running. This is available again when it finishes.';
  return null;
}

/** The sentence a finished recovery shows. */
export function recoveryMessage(r: { found: number; withTraces: number; newer: number; unplaceable: number }): string {
  const parts: string[] = [];
  parts.push(r.found
    ? `Found ${r.found} start${r.found === 1 ? '' : 's'} this phone didn't have; ${r.withTraces} with full traces.`
    : 'Nothing missing.');
  if (r.unplaceable) parts.push(`${r.unplaceable} more could not be stored: the monitor recorded no time for ${r.unplaceable === 1 ? 'it' : 'them'}.`);
  if (r.newer) parts.push(`${r.newer} newer start${r.newer === 1 ? '' : 's'} will come in with the next sync.`);
  return parts.join(' ');
}
