import { useMemo } from 'react';
import { useRouter as useExpoRouter } from 'expo-router';

/**
 * ⚠️ ONE PUSH PER TAP, NOT ONE PER QUEUED TAP (Chris, 2026-10-22). While the JS thread was busy (a fleet
 * refresh on the phone takes seconds), taps on a list row queued up natively; when the thread came free,
 * every queued onPress ran within a few milliseconds and pushed the same screen four times, so it took four
 * Backs to leave. A second push of the same screen within PUSH_GUARD_MS of the last is dropped: nobody
 * opens one screen twice 0.8 s apart on purpose, and queued taps always land closer together than that.
 */
export const PUSH_GUARD_MS = 800;
let last: { href: string; at: number } | null = null;

/** A clock no test fakes and no wall-clock change moves. */
const monoNow = (): number => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());

/**
 * true when a push of `href` may go ahead now (and records it); false for the same href again inside
 * PUSH_GUARD_MS. Only the SAME screen is held back: queued taps on one row all name one href.
 */
export function pushAllowed(href: string, nowMs: number = monoNow()): boolean {
  if (last && last.href === href && nowMs >= last.at && nowMs - last.at < PUSH_GUARD_MS) return false;
  last = { href, at: nowMs };
  return true;
}

/** For tests: forget the last push. */
export function resetPushGuard(): void { last = null; }

/** expo-router's useRouter with push() guarded by pushAllowed. Every other method is the router's own. */
export function useRouter(): ReturnType<typeof useExpoRouter> {
  const router = useExpoRouter();
  return useMemo(() => ({
    ...router,
    push: ((...args: Parameters<typeof router.push>) => { if (pushAllowed(JSON.stringify(args[0]))) router.push(...args); }) as typeof router.push,
  }), [router]);
}
