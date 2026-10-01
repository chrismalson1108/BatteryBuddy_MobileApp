/**
 * Record every uncaught JavaScript exception in the problem log.
 *
 * ⚠️ NOTHING CAUGHT THEM BEFORE JS BUILD 40. React Native's default handler
 * shows a red box in development and kills the app in a release build, and
 * the reason went nowhere: the next launch could not say the last one had
 * crashed, let alone why. This wraps the existing handler - it records, then
 * hands over unchanged, so a crash still behaves exactly as it did.
 *
 * A FATAL error is written synchronously (insertAppEventSync) because the
 * process may be gone before an awaited write resolves. That needs the
 * database already open, which it is after the first screen loads; a crash
 * during start-up before that falls back to the async write and may be lost,
 * which is said rather than hidden.
 *
 * Unhandled promise rejections are NOT captured here: React Native routes
 * them through its own rejection tracker (a warning in development, nothing
 * in release). Every promise the app fires and forgets is expected to catch
 * its own failure; the ones that matter call logError.
 *
 * Render errors are caught separately, by the root ErrorBoundary in
 * src/app/_layout.tsx.
 */
import { logError } from './eventLog';

type Handler = (error: unknown, isFatal?: boolean) => void;

let installed = false;

export function installCrashCapture(): void {
  if (installed) return;
  const EU = (globalThis as any).ErrorUtils as
    | { getGlobalHandler: () => Handler; setGlobalHandler: (h: Handler) => void }
    | undefined;
  if (!EU || typeof EU.setGlobalHandler !== 'function') return;
  installed = true;
  const previous = EU.getGlobalHandler?.();
  EU.setGlobalHandler((error, isFatal) => {
    try {
      logError(error, {
        category: 'app', severity: 'error', code: isFatal ? 'js.fatal' : 'js.exception', fatal: !!isFatal,
        message: isFatal ? 'The app crashed' : 'The app hit an unexpected error and carried on',
      });
    } catch {
      /* the log must never make a crash worse */
    }
    previous?.(error, isFatal);
  });
}

/** Exported for tests only. */
export function resetCrashCaptureForTests(): void {
  installed = false;
}
