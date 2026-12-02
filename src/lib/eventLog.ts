/**
 * The app's own failure log: Settings -> Problems & events, and public.app_events.
 *
 * ⚠️ IT MUST NEVER BE THE THING THAT BREAKS. logEvent() is called from catch
 * blocks, from the BLE telemetry callback and from the global JS error
 * handler, so it returns void, never throws, never awaits on the caller's
 * path, and a failed write costs one console.warn - there is nowhere left to
 * log the failure of the log.
 *
 * ⚠️ AND IT MUST NOT FLOOD. Telemetry arrives at 2 Hz and a reset storm
 * reconnects every ~15 s, so a repeating failure would bury everything else
 * and grow the table without bound. One row per (code, device) per
 * RATE_WINDOW_MS; repeats inside the window are counted and the next row says
 * how many it stands for.
 *
 * ⚠️ js_build AND firmware ARE STAMPED HERE, NOT BY CALLERS. "Which build was
 * running" is the first question about any failure, and a caller that forgets
 * it produces a row nobody can place. The firmware is whatever the connected
 * board last reported (setEventContext, called by the store on connect).
 */
import * as DB from '../db';
import { JS_BUILD } from '../version';

export type EventCategory = DB.AppEventCategory;
export type EventSeverity = DB.AppEventSeverity;

export const RATE_WINDOW_MS = 60_000;
export const MAX_MESSAGE = 500;
export const MAX_DETAIL = 4000;

export interface EventInput {
  category: EventCategory;
  severity: EventSeverity;
  /** Stable, dotted, machine-readable: 'sync.failed', 'ota.reverted'. */
  code: string;
  /** One sentence a person can read. */
  message: string;
  detail?: string | null;
  deviceId?: string | null;
  /** Fatal JS exceptions: try a synchronous write before the process dies. */
  fatal?: boolean;
  /**
   * Override the rate window for a failure that RETRIES on its own schedule.
   * A refused cloud push is retried every 60 s while pending, so at the
   * default window it would write a row a minute for as long as the refusal
   * lasts - found in the simulator before the migration was applied.
   */
  windowMs?: number;
  /**
   * When the event happened, if before it was written (epoch ms). E47: a held engine stop is written once it has
   * held for 30 s and stamped when it began (lib/engineEvents.ts). The cloud push re-reads an hour back
   * (APP_EVENT_PUSH_OVERLAP_MS), so a row this little older than its write is still pushed.
   */
  atMs?: number;
}

let context: { deviceId: string | null; firmware: string | null } = { deviceId: null, firmware: null };

/** The board the app is talking to, so rows carry its firmware version. */
export function setEventContext(c: { deviceId: string | null; firmware: string | null }): void {
  context = { deviceId: c.deviceId ?? null, firmware: c.firmware ?? null };
}

const recent = new Map<string, { lastMs: number; suppressed: number }>();
let writes = 0;

/** Exported for tests: forget the rate limiter's memory. */
export function resetEventLogForTests(): void {
  recent.clear();
  writes = 0;
  context = { deviceId: null, firmware: null };
}

function clip(s: string, n: number): string {
  return s.length <= n ? s : `${s.slice(0, n - 1)}…`;
}

/** Turn anything thrown into a message and, when there is one, a stack. */
export function describeError(e: unknown): { message: string; stack: string | null } {
  if (e instanceof Error) return { message: e.message || e.name, stack: e.stack ?? null };
  if (typeof e === 'string') return { message: e, stack: null };
  try { return { message: JSON.stringify(e) ?? String(e), stack: null }; }
  catch { return { message: String(e), stack: null }; }
}

/**
 * Build the row, or null when the rate limiter swallows it. Pure apart from
 * the limiter's map, and exported so the tests can check it without a database.
 */
export function prepareEvent(input: EventInput, nowMs = Date.now()): DB.AppEventRow | null {
  const deviceId = input.deviceId ?? context.deviceId ?? null;
  const key = `${input.code}|${deviceId ?? ''}`;
  const seen = recent.get(key);
  if (seen && nowMs - seen.lastMs < (input.windowMs ?? RATE_WINDOW_MS) && !input.fatal) {
    seen.suppressed++;
    return null;
  }
  const repeats = seen?.suppressed ?? 0;
  recent.set(key, { lastMs: nowMs, suppressed: 0 });

  let detail = input.detail ?? null;
  if (repeats > 0) {
    const note = `Repeated ${repeats} more time${repeats === 1 ? '' : 's'} since the previous entry like it.`;
    detail = detail ? `${note}\n${detail}` : note;
  }
  return {
    id: DB.newId(),
    epoch_ms: input.atMs != null && Number.isFinite(input.atMs) ? Math.round(input.atMs) : nowMs,
    category: input.category,
    severity: input.severity,
    code: clip(input.code, 80),
    message: clip(input.message || input.code, MAX_MESSAGE),
    detail: detail == null ? null : clip(detail, MAX_DETAIL),
    device_id: deviceId,
    js_build: JS_BUILD,
    // ⚠️ ONLY THE CONNECTED BOARD'S FIRMWARE, ONLY ON ITS OWN ROWS. A row about
    // another board was stamped with whatever board was last connected - a
    // connect failure for the 0.14.0 Toyota board read "firmware 0.29.1".
    firmware: deviceId == null || deviceId === context.deviceId ? context.firmware : null,
  };
}

/** Record one event. Fire and forget: never throws, never needs awaiting. */
export function logEvent(input: EventInput): void {
  let row: DB.AppEventRow | null;
  try {
    row = prepareEvent(input);
  } catch (e) {
    console.warn('eventLog: could not build an event', e);
    return;
  }
  if (!row) return;

  if (input.fatal) {
    try {
      if (DB.insertAppEventSync(row)) return;
    } catch (e) {
      console.warn('eventLog: synchronous write failed', e);
    }
  }
  const r = row;
  void DB.insertAppEvent(r)
    .then(() => {
      if (++writes % 200 === 0) return DB.pruneAppEvents().then(() => undefined);
      return undefined;
    })
    .catch((e) => console.warn('eventLog: write failed', e));
}

/** logEvent for a caught error, with its message and stack filled in. */
export function logError(
  e: unknown,
  input: Omit<EventInput, 'message' | 'detail'> & { message?: string; detail?: string | null },
): void {
  const d = describeError(e);
  const parts = [input.detail, d.message !== input.message ? d.message : null, d.stack]
    .filter((x): x is string => !!x);
  logEvent({ ...input, message: input.message ?? d.message, detail: parts.length ? parts.join('\n') : null });
}
