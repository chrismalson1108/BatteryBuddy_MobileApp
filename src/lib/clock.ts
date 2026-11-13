/**
 * The phone's clock, for text that says how long ago something was or which day it was (E36).
 *
 * ⚠️ A SCREEN THAT READS Date.now() WHILE IT RENDERS ONLY KNOWS THE TIME IT LAST RENDERED. An app left open
 * overnight, or resumed after a few hours, does not render again by itself - nothing it reads has changed - so
 * "Today 7:36 PM" stayed on a drive from yesterday, and "Updated 30m ago" stayed on a figure hours old (Chris,
 * 2026-11-11, JS build 75: the Trips tab named every drive from 11-10 "Today"). A memoized card makes it worse: its
 * props are the same objects, so even a screen that does render again skips it.
 *
 * Two hooks, for the two ways a label can be wrong:
 *   - useLocalDay: the local calendar day as state. It changes at local midnight, on a return to the foreground and
 *     on demand, and the screen passes it down as a prop, so a memoized card renders again when the day moves.
 *   - useRenderOnResume: for text computed from Date.now() in the screen's own body ("Updated 30m ago"); the screen
 *     renders again when the app comes back to the foreground, and reads the clock afresh.
 * Neither polls: a minute-by-minute tick would re-render the 2,000-line car screen sixty times an hour for a caption.
 */
import { useCallback, useEffect, useReducer, useState } from 'react';
import { AppState } from 'react-native';

const pad2 = (n: number) => (n < 10 ? `0${n}` : String(n));

/** The local calendar day of an instant as "YYYY-MM-DD" (not UTC: a 7:36 PM drive in Chicago is 01:36 UTC tomorrow). */
export function localDayKey(ms: number = Date.now()): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** The day before the one a "YYYY-MM-DD" key names. Built from the date's own parts, so a DST change cannot skip or repeat a day. */
export function previousDayKey(dayKey: string): string {
  const [y, m, d] = dayKey.split('-').map(Number);
  return localDayKey(new Date(y, m - 1, d - 1, 12).getTime());
}

/** Milliseconds from `nowMs` to the next local midnight (always positive, at most a day and an hour). */
export function msUntilLocalMidnight(nowMs: number = Date.now()): number {
  const d = new Date(nowMs);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime() - nowMs;
}

/** Calls `cb` each time the app returns to the foreground (pass a stable callback). */
export function useOnResume(cb: () => void): void {
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => { if (state === 'active') cb(); });
    return () => sub.remove();
  }, [cb]);
}

/** Margin after midnight, so a timer that fires a hair early still lands on the new day. */
const MIDNIGHT_MARGIN_MS = 500;

/**
 * Today's local date key, kept current: it moves at local midnight while the screen is mounted, when the app returns
 * to the foreground, and whenever `refresh` is called (a screen calls it on focus). Pass `today` to what prints a
 * relative day (trips.whenLabel) and to a memoized card as a prop. The key is a string, so an unchanged day is an
 * unchanged prop and costs the cards nothing.
 */
export function useLocalDay(): { today: string; refresh: () => void } {
  const [today, setToday] = useState(() => localDayKey());
  const refresh = useCallback(() => setToday(localDayKey()), []);
  useOnResume(refresh);
  // Re-armed after every fire, whether or not the day moved (a clock set back or a zone change leaves the key as it
  // was, and a timer keyed on the day alone would then never be set again); cleared on unmount. A timer set before the
  // phone slept may fire late or not at all - the foreground hook above covers that.
  const [fired, setFired] = useState(0);
  useEffect(() => {
    const id = setTimeout(() => { refresh(); setFired((n) => n + 1); }, msUntilLocalMidnight() + MIDNIGHT_MARGIN_MS);
    return () => clearTimeout(id);
  }, [today, fired, refresh]);
  return { today, refresh };
}

/** Renders the calling screen again when the app returns to the foreground, so Date.now() in its body is read afresh. */
export function useRenderOnResume(): void {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useOnResume(bump);
}
