/**
 * E46 spec A.3.3 and B.4: one date formatter, one relative-time format, and date ticks EQUALLY spaced in time.
 * ("Evenly chosen among candidates" gave gaps of 1, 1, 1, 2 weeks, which reads as a bug.)
 *
 * Run under a fixed zone, the one the monitors live in (Richardson, Texas), so local midnights, Mondays and the 1st
 * are the same on every machine, and the 62-day span crosses the Nov 1 DST change.
 *
 * ⚠️ THE ZONE IS SET BY test-utils/jestGlobalTz.ts (package.json jest.globalSetup), NOT HERE. A `process.env.TZ = ...`
 * in this file never reaches V8 (Jest gives each test file its own process.env), so it passed on a Central-time Mac and
 * failed on CI in UTC. The first test below proves the zone is really in force.
 */

import { dateTicksFor, fmtAgo, fmtWhen } from '../src/ui/format';

const local = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime() / 1000;
const dayIdx = (s: number) => { const d = new Date(s * 1000); return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000); };
const monthIdx = (s: number) => { const d = new Date(s * 1000); return d.getFullYear() * 12 + d.getMonth(); };
const diffs = (xs: number[]) => xs.slice(1).map((x, i) => x - xs[i]);
const allEqual = (xs: number[]) => xs.every((x) => x === xs[0]);

describe('the fixed zone is in force', () => {
  it('America/Chicago: CDT before Nov 1 2026, CST after', () => {
    expect(new Date(local(2026, 10, 15) * 1000).getTimezoneOffset()).toBe(300);
    expect(new Date(local(2026, 11, 15) * 1000).getTimezoneOffset()).toBe(360);
  });
});

describe('dateTicksFor: equal steps, aligned, never the raw ends', () => {
  // Luke v2.2's charts: 10/1 to 12/2 (ipad-shots/02, critique-ipad M1).
  const t0 = local(2026, 10, 1);
  const t1 = local(2026, 12, 2, 9, 30);

  it("Luke's 62 days: Oct 1 / Nov 1 / Dec 1 at 286 pt (the phone)", () => {
    const ticks = dateTicksFor(t0, t1, 286, 90);
    expect(ticks.map((k) => k.label)).toEqual(['Oct 1', 'Nov 1', 'Dec 1']);
    expect(ticks.map((k) => k.t)).toEqual([local(2026, 10, 1), local(2026, 11, 1), local(2026, 12, 1)]);
  });
  it("Luke's 62 days: 5 two-week ticks on Mondays at 700 pt", () => {
    const ticks = dateTicksFor(t0, t1, 700, 90);
    expect(ticks.map((k) => k.label)).toEqual(['Oct 5', 'Oct 19', 'Nov 2', 'Nov 16', 'Nov 30']);
    expect(ticks.every((k) => new Date(k.t * 1000).getDay() === 1)).toBe(true);
    expect(diffs(ticks.map((k) => dayIdx(k.t)))).toEqual([14, 14, 14, 14]);
  });
  it("Luke's 62 days: 9 weekly ticks on Mondays at 870 pt", () => {
    const ticks = dateTicksFor(t0, t1, 870, 90);
    expect(ticks).toHaveLength(9);
    expect(ticks[0].label).toBe('Oct 5');
    expect(ticks[8].label).toBe('Nov 30');
    expect(ticks.every((k) => new Date(k.t * 1000).getDay() === 1 && new Date(k.t * 1000).getHours() === 0)).toBe(true);
    // Across the DST change the steps are 7 calendar days each (one of them 7 days and an hour long).
    expect(diffs(ticks.map((k) => dayIdx(k.t)))).toEqual([7, 7, 7, 7, 7, 7, 7, 7]);
  });

  it('2 hours: hourly ticks on the hour, the same number of seconds apart', () => {
    const a = local(2026, 11, 12, 13, 20);
    const ticks = dateTicksFor(a, a + 2 * 3600, 326, 90);
    expect(ticks.map((k) => k.label)).toEqual(['2 PM', '3 PM']);
    expect(allEqual(diffs(ticks.map((k) => k.t)))).toBe(true);
    expect(ticks[0].t).toBe(local(2026, 11, 12, 14));
  });
  it('2 hours across midnight: the midnight tick names its day', () => {
    const a = local(2026, 11, 12, 23, 10);
    expect(dateTicksFor(a, a + 2 * 3600, 326, 90).map((k) => k.label)).toEqual(['Nov 13', '1 AM']);
  });
  it('3 days: equal hour steps at 920 pt, two-day steps at 200 pt (n = 2)', () => {
    const a = local(2026, 11, 10, 8);
    const b = a + 3 * 86400;
    const wide = dateTicksFor(a, b, 920, 90);
    expect(wide.length).toBeLessThanOrEqual(9);
    expect(allEqual(diffs(wide.map((k) => k.t)))).toBe(true);
    const narrow = dateTicksFor(a, b, 200, 90);
    // Daily would be 3 ticks; 2 days on the absolute grid gives 2.
    expect(narrow.map((k) => k.label)).toEqual(['Nov 11', 'Nov 13']);
    expect(allEqual(diffs(narrow.map((k) => dayIdx(k.t))))).toBe(true);
  });
  it('20 days: at most n ticks, equally spaced in calendar days, at local midnight', () => {
    const a = local(2026, 11, 3, 15);
    const b = local(2026, 11, 23, 4);
    for (const w of [286, 326, 656, 920]) {
      const n = Math.max(2, Math.min(9, Math.floor(w / 90)));
      const ticks = dateTicksFor(a, b, w, 90);
      expect(ticks.length).toBeLessThanOrEqual(n);
      expect(ticks.length).toBeGreaterThanOrEqual(2);
      expect(allEqual(diffs(ticks.map((k) => dayIdx(k.t))))).toBe(true);
      expect(ticks.every((k) => new Date(k.t * 1000).getHours() === 0 && k.t >= a && k.t <= b)).toBe(true);
    }
  });
  it('45, 55 and 60 days off midnight on a phone: never a single date (the 1-month step alone gives one 1st)', () => {
    // At n = 3 the 2-week grid gives 4 ticks and the 1-month grid only one; every other 2-week tick is used instead.
    const starts = [local(2026, 10, 1, 6), local(2026, 10, 3), local(2026, 10, 2, 13, 45)];
    for (const a of starts) {
      for (const days of [45, 55, 60]) {
        for (const w of [277, 284, 287]) {
          const n = Math.max(2, Math.min(9, Math.floor(w / 90)));
          const b = a + days * 86400;
          const ticks = dateTicksFor(a, b, w, 90);
          expect(ticks.length).toBeGreaterThanOrEqual(2);
          expect(ticks.length).toBeLessThanOrEqual(n);
          expect(ticks.every((k) => k.t >= a && k.t <= b && new Date(k.t * 1000).getHours() === 0)).toBe(true);
          const byDay = diffs(ticks.map((k) => dayIdx(k.t)));
          const byMonth = diffs(ticks.map((k) => monthIdx(k.t)));
          const onFirsts = ticks.every((k) => new Date(k.t * 1000).getDate() === 1);
          expect(onFirsts ? allEqual(byMonth) : allEqual(byDay)).toBe(true);
        }
      }
    }
    // The reviewer's probe: Oct 1 06:00 + 55 days at 287 pt used to give ['Nov 1'] alone.
    expect(dateTicksFor(local(2026, 10, 1, 6), local(2026, 10, 1, 6) + 55 * 86400, 287, 90).map((k) => k.label))
      .toEqual(['Oct 5', 'Nov 2']);
  });
  it('Tue 00:00 to Sun 00:00 at 214 pt (n = 2): two ticks, not none', () => {
    // The 2-day grid gives 3 ticks (more than 2) and the 7-day grid has no Monday in the span.
    const a = local(2026, 11, 10);
    const b = local(2026, 11, 15);
    const ticks = dateTicksFor(a, b, 214, 90);
    expect(ticks).toHaveLength(2);
    expect(allEqual(diffs(ticks.map((k) => dayIdx(k.t))))).toBe(true);
    expect(ticks.every((k) => k.t >= a && k.t <= b && new Date(k.t * 1000).getHours() === 0)).toBe(true);
  });
  it('every span from 2 hours (the smallest step is an hour) to 400 days, at every width: 2..n ticks, equally spaced', () => {
    const a = local(2026, 10, 1, 7, 20);
    for (const hours of [2, 2.5, 5, 13, 30, 47, 49, 75, 100, 130, 200, 300, 500, 800, 1100, 1300, 1500, 2000, 3000, 5000, 9600]) {
      for (const w of [180, 214, 277, 286, 326, 450, 656, 920]) {
        const n = Math.max(2, Math.min(9, Math.floor(w / 90)));
        const ticks = dateTicksFor(a, a + hours * 3600, w, 90);
        expect([hours, w, ticks.length >= 2 && ticks.length <= n]).toEqual([hours, w, true]);
        const ts = ticks.map((k) => k.t);
        const evenly = allEqual(diffs(ts)) || allEqual(diffs(ts.map(dayIdx))) || allEqual(diffs(ts.map(monthIdx)));
        expect([hours, w, evenly]).toEqual([hours, w, true]);
      }
    }
  });
  it('400 days: month-and-year labels on the 1st, equal in months (two months counted from January)', () => {
    const a = local(2025, 10, 20);
    const b = a + 400 * 86400;
    for (const w of [286, 870, 1072]) {
      const ticks = dateTicksFor(a, b, w, 90);
      expect(ticks.length).toBeLessThanOrEqual(Math.max(2, Math.min(9, Math.floor(w / 90))));
      expect(ticks.every((k) => new Date(k.t * 1000).getDate() === 1)).toBe(true);
      expect(allEqual(diffs(ticks.map((k) => monthIdx(k.t))))).toBe(true);
      expect(ticks.every((k) => /^[A-Z][a-z]{2} 20\d\d$/.test(k.label))).toBe(true);
    }
    expect(dateTicksFor(a, b, 870, 90).map((k) => k.label)).toEqual(['Nov 2025', 'Jan 2026', 'Mar 2026', 'May 2026', 'Jul 2026', 'Sep 2026', 'Nov 2026']);
  });
  it('across a year boundary: the first tick of the new year carries the year', () => {
    const ticks = dateTicksFor(local(2025, 12, 10), local(2026, 1, 20), 700, 90);
    expect(ticks.map((k) => k.label)).toEqual(['Dec 15', 'Dec 22', 'Dec 29', 'Jan 5, 2026', 'Jan 12', 'Jan 19']);
    expect(diffs(ticks.map((k) => dayIdx(k.t)))).toEqual([7, 7, 7, 7, 7]);
  });
  it('the grid is absolute: a later start never moves a tick, it only drops the ones before it', () => {
    const a = dateTicksFor(t0, t1, 700, 90).map((k) => k.t);
    const b = dateTicksFor(t0 + 6 * 86400, t1, 700, 90).map((k) => k.t);
    expect(b.every((t) => a.includes(t))).toBe(true);
  });
  it('n is clamp(floor(plotW / minSpacing), 2, 9)', () => {
    expect(dateTicksFor(t0, t1, 10, 90).length).toBeLessThanOrEqual(2);
    expect(dateTicksFor(t0, t1, 5000, 90).length).toBeLessThanOrEqual(9);
    expect(dateTicksFor(t0, t1, 870, 0).length).toBe(9);
  });
  it('an empty, reversed or non-finite span has no ticks', () => {
    expect(dateTicksFor(t0, t0, 870, 90)).toEqual([]);
    expect(dateTicksFor(t1, t0, 870, 90)).toEqual([]);
    expect(dateTicksFor(Number.NaN, t1, 870, 90)).toEqual([]);
  });
});

describe('fmtWhen', () => {
  const s = local(2026, 11, 12, 10, 36);
  it("'axis' by span: \"Nov 12\", \"10 AM\" under 48 h, \"Nov 2026\" over 300 days", () => {
    expect(fmtWhen(s, 'axis')).toBe('Nov 12');
    expect(fmtWhen(s, 'axis', { spanS: 5 * 86400 })).toBe('Nov 12');
    expect(fmtWhen(s, 'axis', { spanS: 172_799 })).toBe('10 AM');
    expect(fmtWhen(s, 'axis', { spanS: 301 * 86400 })).toBe('Nov 2026');
  });
  it("'day' prints the year only when it is not this year's, and never guesses without nowS", () => {
    expect(fmtWhen(s, 'day', { nowS: local(2026, 12, 2) })).toBe('Nov 12');
    expect(fmtWhen(local(2025, 12, 2), 'day', { nowS: local(2026, 12, 2) })).toBe('Dec 2, 2025');
    expect(fmtWhen(s, 'day')).toBe('Nov 12, 2026');
  });
  it("'dayTime' and 'full', with one plain space before AM/PM", () => {
    expect(fmtWhen(local(2026, 12, 2, 12, 6), 'dayTime')).toBe('Dec 2, 12:06 PM');
    expect(fmtWhen(s, 'full')).toBe('Thu, Nov 12 at 10:36 AM');
    expect(fmtWhen(s, 'full')).not.toMatch(/[  ]/);
  });
  it('a non-finite time prints nothing', () => {
    expect(fmtWhen(Number.NaN, 'day')).toBe('');
  });
});

describe('fmtAgo', () => {
  const now = local(2026, 12, 2, 12);
  it('"just now" under 90 s, then the chargeAgoText form', () => {
    expect(fmtAgo(now, now)).toBe('just now');
    expect(fmtAgo(now - 89, now)).toBe('just now');
    expect(fmtAgo(now - 90, now)).toBe('2 min ago');
    expect(fmtAgo(now - 29 * 60, now)).toBe('29 min ago');
    expect(fmtAgo(now - 15 * 3600, now)).toBe('15 h ago');
    expect(fmtAgo(now - 3 * 86400, now)).toBe('3 days ago');
  });
  it('never reads the clock: the same inputs give the same words', () => {
    const spy = jest.spyOn(Date, 'now');
    fmtAgo(now - 600, now);
    fmtWhen(now, 'day', { nowS: now });
    dateTicksFor(now - 86400 * 62, now, 870, 90);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
