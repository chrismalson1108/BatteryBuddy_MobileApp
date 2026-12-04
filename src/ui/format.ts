/**
 * One date formatter and one relative-time format for every screen (E46 spec A.2.4 P8, A.3.3, B.4).
 *
 * ⚠️ NOTHING HERE READS THE CLOCK. A function that needs "now" (fmtAgo, the year in fmtWhen 'day') takes it as an
 * argument, and the screen gets it from useNowS() (src/ui/clock.ts): a value the React Compiler memoises from
 * Date.now() never moves on a device (spec B.3a).
 */
import { chargeAgoText } from '../domain/socEstimation';

export type WhenStyle = 'axis' | 'day' | 'dayTime' | 'full';

const DAY_S = 86_400;
/** Under this span an axis is labelled by the hour ("7 PM"). */
export const HOURS_AXIS_BELOW_S = 2 * DAY_S;
/** Over this span an axis is labelled by month and year ("Nov 2025"). */
export const YEARS_AXIS_ABOVE_S = 300 * DAY_S;

/**
 * ICU puts a narrow no-break space (U+202F) before "AM"/"PM" in some runtimes and not in others (Node's ICU against
 * Hermes), so the same instant printed two ways. One plain space everywhere.
 */
const plain = (s: string) => s.replace(/[  ]/g, ' ');

const at = (epochS: number) => new Date(epochS * 1000);
const monthDay = (d: Date) => plain(d.toLocaleDateString([], { month: 'short', day: 'numeric' }));
const monthDayYear = (d: Date) => plain(d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }));
const monthYear = (d: Date) => plain(d.toLocaleDateString([], { month: 'short', year: 'numeric' }));
const hourOnly = (d: Date) => plain(d.toLocaleTimeString([], { hour: 'numeric' }));
const hourMinute = (d: Date) => plain(d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));

/**
 * 'axis' "Nov 3" (or "7 PM" when spanS < 172800, "Nov 2025" when spanS > 300 days); 'day' "Dec 2" (+ ", 2025" if not
 * this year); 'dayTime' "Dec 2, 12:06 PM"; 'full' "Thu, Nov 12 at 10:36 AM". Locale month names via toLocaleDateString.
 * 'day' needs opts.nowS to decide the year; it never reads the clock itself, and without nowS it always prints the
 * year (a date that might be last year is never shown as if it were this year's).
 */
export function fmtWhen(epochS: number, style: WhenStyle, opts?: { spanS?: number; nowS?: number }): string {
  if (!Number.isFinite(epochS)) return '';
  const d = at(epochS);
  switch (style) {
    case 'axis': {
      const span = opts?.spanS;
      if (span != null && span < HOURS_AXIS_BELOW_S) return hourOnly(d);
      if (span != null && span > YEARS_AXIS_ABOVE_S) return monthYear(d);
      return monthDay(d);
    }
    case 'day': {
      const nowS = opts?.nowS;
      const sameYear = nowS != null && Number.isFinite(nowS) && at(nowS).getFullYear() === d.getFullYear();
      return sameYear ? monthDay(d) : monthDayYear(d);
    }
    case 'dayTime':
      return `${monthDay(d)}, ${hourMinute(d)}`;
    case 'full':
      return `${plain(d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }))} at ${hourMinute(d)}`;
    default:
      return monthDay(d);
  }
}

/** Under this age a time reads "just now". */
const JUST_NOW_S = 90;

/**
 * One relative-time format everywhere ("Updated", "Last checked", R13): "just now" under 90 s, otherwise
 * chargeAgoText's form ("29 min ago", "15 h ago", "3 days ago"). Replaces the three formats in use.
 */
export function fmtAgo(epochS: number, nowS: number): string {
  if (!Number.isFinite(epochS) || !Number.isFinite(nowS)) return '';
  const age = nowS - epochS;
  return age < JUST_NOW_S ? 'just now' : chargeAgoText(age);
}

/* ------------------------------ date ticks ------------------------------ */

type Step =
  | { unit: 'hour'; n: 1 | 3 | 6 | 12 }
  | { unit: 'day'; n: 1 | 2 }
  | { unit: 'week'; n: 1 | 2 }
  | { unit: 'month'; n: 1 | 2 | 3 | 6 | 12 };

/** [1h, 3h, 6h, 12h, 1d, 2d, 7d, 14d, 1mo, 2mo, 3mo, 6mo, 1y], smallest first. */
const STEPS: readonly Step[] = [
  { unit: 'hour', n: 1 }, { unit: 'hour', n: 3 }, { unit: 'hour', n: 6 }, { unit: 'hour', n: 12 },
  { unit: 'day', n: 1 }, { unit: 'day', n: 2 },
  { unit: 'week', n: 1 }, { unit: 'week', n: 2 },
  { unit: 'month', n: 1 }, { unit: 'month', n: 2 }, { unit: 'month', n: 3 }, { unit: 'month', n: 6 }, { unit: 'month', n: 12 },
];

const MAX_TICKS = 9;
const MIN_TICKS = 2;

/** Whole local calendar days since 1970-01-01, from the date's own parts (a DST change cannot skip or repeat one). */
const dayIndex = (d: Date) => Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / (DAY_S * 1000));
/** 1969-12-29, the Monday of the week holding the Unix epoch, is day -3: weeks are counted from it. */
const EPOCH_MONDAY = -3;
const mod = (a: number, b: number) => ((a % b) + b) % b;
const secondsOf = (d: Date) => d.getTime() / 1000;

/**
 * Every multiple of `step` in [t0, t1] in local time, or null as soon as there are more than `max`: hours from local
 * midnight, days from 1970-01-01, weeks on Mondays counted from the epoch's week, months on the 1st counted from January.
 * The grid is absolute, so the same instant gets the same tick on every chart and at every width.
 */
function ticksAt(step: Step, t0: number, t1: number, max: number): number[] | null {
  const out: number[] = [];
  const push = (s: number) => {
    // A local hour that a DST change skips resolves to the next one; it is one tick, not two.
    if (s >= t0 && s <= t1 && out[out.length - 1] !== s) out.push(s);
    return out.length <= max;
  };
  const start = at(t0);
  if (step.unit === 'month') {
    const end = at(t1);
    const last = end.getFullYear() * 12 + end.getMonth();
    for (let mi = start.getFullYear() * 12 + start.getMonth(); mi <= last; mi += 1) {
      if (mod(mi, step.n) !== 0) continue;
      if (!push(secondsOf(new Date(Math.floor(mi / 12), mod(mi, 12), 1)))) return null;
    }
    return out;
  }
  // Day-based units walk local dates from t0's day; the walk stops once the date passes t1.
  for (let day = new Date(start.getFullYear(), start.getMonth(), start.getDate()); secondsOf(day) <= t1;
    day = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1)) {
    const di = dayIndex(day);
    if (step.unit === 'hour') {
      for (let h = 0; h < 24; h += step.n) {
        if (!push(secondsOf(new Date(day.getFullYear(), day.getMonth(), day.getDate(), h)))) return null;
      }
    } else if (step.unit === 'day') {
      if (mod(di, step.n) === 0 && !push(secondsOf(day))) return null;
    } else {
      const sinceMonday = di - EPOCH_MONDAY;
      if (mod(sinceMonday, 7) === 0 && mod(sinceMonday / 7, step.n) === 0 && !push(secondsOf(day))) return null;
    }
  }
  return out;
}

/**
 * Equal-step ticks (A.3.3): the smallest step from [1h,3h,6h,12h,1d,2d,7d,14d,1mo,2mo,3mo,6mo,1y] giving at most
 * n = clamp(floor(plotW / minSpacing), 2, 9) ticks in [t0, t1], at every multiple of the step, aligned to local midnight /
 * Monday / the 1st. Never pinned to the raw first/last sample. When that step gives fewer than 2 ticks, every
 * ceil(len / n)-th tick of the step before it (still equal steps, 2..n of them).
 *
 * Labels follow fmtWhen 'axis' for the span ("7 PM" under 48 h, "Nov 2025" over 300 days, else "Nov 3"), with two
 * additions so no two ticks read alike: an hour tick at local midnight names its day ("Dec 3"), and the first tick of a
 * new year carries the year ("Jan 5, 2026").
 */
export function dateTicksFor(t0: number, t1: number, plotW: number, minSpacing: number): { t: number; label: string }[] {
  if (!Number.isFinite(t0) || !Number.isFinite(t1) || !(t1 > t0)) return [];
  const spacing = Number.isFinite(minSpacing) && minSpacing > 0 ? minSpacing : 90;
  const width = Number.isFinite(plotW) ? plotW : 0;
  const n = Math.max(MIN_TICKS, Math.min(MAX_TICKS, Math.floor(width / spacing)));
  const spanS = t1 - t0;
  for (let k = 0; k < STEPS.length; k += 1) {
    let step = STEPS[k];
    let ts = ticksAt(step, t0, t1, n);
    if (ts == null) continue;
    if (ts.length < MIN_TICKS && k > 0) {
      // The first step that fits n can leave a single date (or none) on the axis: a 55-day span that starts after the
      // 1st holds one 1st of the month, while its 2-week grid gives 4 ticks at n = 3. Take the step before - which gave
      // more than n - and keep every ceil(len / n)-th of its ticks: still equal steps (every other 2-week tick is 4
      // weeks apart), never more than n, never fewer than 2 (len > n >= 2, so ceil(len / ceil(len / n)) is in [2, n]).
      const prev = STEPS[k - 1];
      const all = ticksAt(prev, t0, t1, Number.POSITIVE_INFINITY) ?? [];
      const stride = Math.ceil(all.length / n);
      step = prev;
      ts = all.filter((_, i) => i % stride === 0);
    }
    const picked = ts;
    return picked.map((t, i) => {
      const d = at(t);
      let label: string;
      if (step.unit === 'hour') {
        label = d.getHours() === 0 && d.getMinutes() === 0 ? monthDay(d) : hourOnly(d);
      } else if (spanS > YEARS_AXIS_ABOVE_S) {
        label = monthYear(d);
      } else {
        const newYear = i > 0 && at(picked[i - 1]).getFullYear() !== d.getFullYear();
        label = newYear ? monthDayYear(d) : monthDay(d);
      }
      return { t, label };
    });
  }
  return [];
}
