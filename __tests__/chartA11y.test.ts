/**
 * E46 spec A.5 "Accessibility" / B.5 chartA11y: what VoiceOver reads for a chart is built only from what is plotted.
 *
 * ⚠️ NOTHING NUMERIC THAT IS NOT IN THE INPUT. Every number a summary speaks is a plotted value (rounded as the axis
 * prints it), a count of plotted marks, or part of a date of a plotted point; and a v1 start (no iAtVmin) has no current
 * figure at all - never iPeak, which crankFormula falls back to.
 */
import { crankSummary, trendSummary } from '../src/ui/chartA11y';
import { fmtWhen } from '../src/ui/format';

const DAY = 86400;
const T0 = 1793577600; // 2026-11-01 (a fixed instant; Jest runs under a fixed TZ)

/** The numbers a text speaks, after taking out the given date strings (their day numbers and years are dates, not figures). */
function numbersIn(text: string, dates: readonly string[]): string[] {
  let t = text;
  for (const d of [...dates].sort((a, b) => b.length - a.length)) t = t.split(d).join(' ');
  return [...t.matchAll(/-?\d+(?:\.\d+)?/g)].map((m) => m[0]);
}

describe('trendSummary', () => {
  const points = Array.from({ length: 31 }, (_, k) => ({ t: T0 + k * DAY, v: 62 + (k * 38) / 30 + (k % 3) * 0.3 }));
  const marks = [{ t: T0 + 5 * DAY, v: 81.2 }, { t: T0 + 20 * DAY, v: 79.6 }, { t: T0 + 29 * DAY, v: 80.4 }];
  const markers = [{ t: T0 + 15 * DAY, label: 'New battery' }];
  const zones = [{ label: 'Low below 50 %' }];

  it('reads like the spec: series, range, latest, the marks, the markers, zones and shading', () => {
    const s = trendSummary({
      title: 'State of charge', unit: '%', points, seriesName: 'Monitor\'s running estimate', marks, marksName: 'resting readings', markers, zones, shaded: true,
    });
    const span = points[30].t - points[0].t;
    const w = (t: number) => fmtWhen(t, 'axis', { spanS: span });
    expect(s).toBe([
      `State of charge, ${w(points[0].t)} to ${w(points[30].t)}.`,
      `Monitor's running estimate between 62 and ${Math.round(Math.max(...points.map((p) => p.v)))} percent, latest ${Math.round(points[30].v)} percent on ${w(points[30].t)}.`,
      `3 resting readings, latest 80 percent on ${w(marks[2].t)}.`,
      `New battery ${w(markers[0].t)}.`,
      'Zones: Low below 50 percent.',
      'Shaded where it may be off.',
    ].join(' '));
  });

  it('every number it speaks is a plotted value, a mark count or a zone\'s own number', () => {
    const cases = [
      { title: 'State of health', unit: '%' as const, points: [{ t: T0, v: 98.4 }, { t: T0 + 40 * DAY, v: 91.6 }], seriesName: 'State of health', zones: [{ label: 'Wearing below 75 %' }, { label: 'Replace below 46.2 %' }] },
      { title: 'Resting voltage', unit: 'V' as const, points: [{ t: T0, v: 12.634 }, { t: T0 + 2 * DAY, v: 12.401 }, { t: T0 + 3 * DAY, v: 12.555 }], seriesName: 'Resting voltage' },
      { title: 'Resistance', unit: 'mΩ' as const, points: [{ t: T0, v: 4.87 }, { t: T0 + 400 * DAY, v: 5.31 }], seriesName: 'Resistance at engine starts', marks, marksName: 'checks' },
      { title: 'Hours', unit: '%' as const, points: [{ t: T0, v: 40 }, { t: T0 + 3600 * 5, v: 44 }], seriesName: 'Estimate' },
    ];
    for (const c of cases) {
      const s = trendSummary(c);
      const all = [...c.points, ...(c.marks ?? [])];
      const span = Math.max(...all.map((p) => p.t)) - Math.min(...all.map((p) => p.t));
      const dates = all.map((p) => fmtWhen(p.t, 'axis', { spanS: span }));
      const allowed = new Set<string>();
      const fmt = (v: number) => (c.unit === '%' ? String(Math.round(v)) : c.unit === 'V' ? v.toFixed(2) : v.toFixed(1));
      for (const p of all) allowed.add(fmt(p.v));
      if (c.marks) allowed.add(String(c.marks.length));
      for (const z of c.zones ?? []) for (const m of z.label.matchAll(/\d+(?:\.\d+)?/g)) allowed.add(m[0]);
      for (const n of numbersIn(s, dates)) expect([c.title, n, allowed.has(n)]).toEqual([c.title, n, true]);
    }
  });

  it('every number is preceded by its series', () => {
    const s = trendSummary({ title: 'State of charge', unit: '%', points, seriesName: 'Monitor\'s running estimate', marks, marksName: 'resting readings' });
    const sentences = s.split('. ');
    expect(sentences.find((x) => /between/.test(x))).toMatch(/^Monitor's running estimate between/);
    expect(sentences.find((x) => /resting readings/.test(x))).toMatch(/^3 resting readings, latest/);
  });

  it('no points: it says so, with no number', () => {
    expect(trendSummary({ title: 'State of health', unit: '%', points: [], seriesName: 'State of health' }))
      .toBe('State of health: no reading firm enough to plot yet.');
    expect(trendSummary({ title: 'State of health', unit: '%', points: [{ t: NaN, v: 4 }, { t: T0, v: NaN }], seriesName: 'x' }))
      .toBe('State of health: no reading firm enough to plot yet.');
  });

  it('the latest point takes the preposition its axis label needs: "at 1 PM", "on Nov 3", "in Dec 2027"', () => {
    const hours = trendSummary({ title: 'Live voltage', unit: 'V', points: [{ t: T0, v: 12.6 }, { t: T0 + 5 * 3600, v: 12.4 }], seriesName: 'Voltage', marks: [{ t: T0 + 1800, v: 12.55 }, { t: T0 + 3600, v: 12.5 }], marksName: 'checks' });
    const h = (t: number) => fmtWhen(t, 'axis', { spanS: 5 * 3600 });
    expect(h(T0 + 5 * 3600)).toMatch(/^\d{1,2} (AM|PM)$/);
    expect(hours).toContain(`latest 12.40 volts at ${h(T0 + 5 * 3600)}.`);
    expect(hours).toContain(`2 checks, latest 12.50 volts at ${h(T0 + 3600)}.`);
    expect(hours).not.toMatch(/ on \d{1,2} (AM|PM)/);
    const days = trendSummary({ title: 'State of charge', unit: '%', points: [{ t: T0, v: 80 }, { t: T0 + 2 * DAY, v: 79 }], seriesName: 'Estimate' });
    expect(days).toContain(`latest 79 percent on ${fmtWhen(T0 + 2 * DAY, 'axis', { spanS: 2 * DAY })}.`);
    const years = trendSummary({ title: 'Resistance', unit: 'mΩ', points: [{ t: T0, v: 4.9 }, { t: T0 + 400 * DAY, v: 5.3 }], seriesName: 'Resistance' });
    expect(years).toContain(`latest 5.3 milliohms in ${fmtWhen(T0 + 400 * DAY, 'axis', { spanS: 400 * DAY })}.`);
  });

  it('a flat series reads "at", not "between 80 and 80"', () => {
    const s = trendSummary({ title: 'State of charge', unit: '%', points: [{ t: T0, v: 80.2 }, { t: T0 + DAY, v: 79.8 }], seriesName: 'Estimate' });
    expect(s).toContain('Estimate at 80 percent, latest 80 percent');
  });
});

describe('crankSummary', () => {
  const epochS = 1794504960;

  it('reads like the spec', () => {
    expect(crankSummary({ epochS, vRest: 12.43, vMin: 7.67, ampsAtMin: 871, sustained: 10.21, verdict: 'Normal' })).toBe(
      `Engine start ${fmtWhen(epochS, 'full')}. Voltage fell from 12.43 to 7.67 volts while 871 amps were drawn at that instant. `
      + 'While the starter turned the engine, it averaged 10.21 volts. Normal start.',
    );
  });

  it('a v1-shaped event (iAtVmin null, iPeak set) has no current figure at all', () => {
    const v1 = { epochS, vRest: 12.43, vMin: 7.67, iPeak: -905, iAtVmin: null as number | null };
    // The caller passes |iAtVmin| only: never iPeak.
    const s = crankSummary({ epochS: v1.epochS, vRest: v1.vRest, vMin: v1.vMin, ampsAtMin: v1.iAtVmin == null ? null : Math.abs(v1.iAtVmin), sustained: 10.21, verdict: 'Normal' });
    expect(s).not.toMatch(/amps|instant|905/);
    expect(s).toContain('Voltage fell from 12.43 to 7.67 volts.');
  });

  it('every number it speaks is in the input (or is the date); a null figure is left out, never guessed', () => {
    const inputs = [
      { epochS, vRest: 12.4321, vMin: 8.3112, ampsAtMin: -860.4, sustained: 11.5333, verdict: 'Weak' as const },
      { epochS: null, vRest: null, vMin: 8.31, ampsAtMin: null, sustained: null, verdict: null },
      { epochS, vRest: 12.6, vMin: null, ampsAtMin: 500, sustained: null, verdict: 'No start' as const },
    ];
    for (const o of inputs) {
      const s = crankSummary(o);
      const allowed = new Set<string>();
      for (const v of [o.vRest, o.vMin, o.sustained]) if (v != null) allowed.add(v.toFixed(2));
      if (o.ampsAtMin != null) allowed.add(Math.abs(o.ampsAtMin).toFixed(0));
      const dates = o.epochS != null ? [fmtWhen(o.epochS, 'full')] : [];
      for (const n of numbersIn(s, dates)) expect([s, n, allowed.has(n)]).toEqual([s, n, true]);
    }
    expect(crankSummary(inputs[1])).toBe('Engine start. Voltage fell to 8.31 volts.');
    // Amps with no lowest voltage: no "at that instant" with nothing to be the instant of.
    expect(crankSummary(inputs[2])).toBe(`Engine start ${fmtWhen(epochS, 'full')}. Voltage before the start was 12.60 volts. No start.`);
  });

  it('the verdict words, "No start" included; a partly recorded record or one that is not a start has no dip, current or average', () => {
    expect(crankSummary({ epochS: null, vRest: null, vMin: null, ampsAtMin: null, sustained: null, verdict: 'No start' })).toBe('Engine start. No start.');
    expect(crankSummary({ epochS: null, vRest: null, vMin: null, ampsAtMin: null, sustained: null, verdict: 'Weak' })).toBe('Engine start. Weak start.');
    for (const verdict of ['Partly recorded', 'Not a start'] as const) {
      const s = crankSummary({ epochS: null, vRest: 12.5, vMin: 11.38, ampsAtMin: 146, sustained: 12.16, verdict });
      expect(s).toBe(`Engine start. Voltage before the start was 12.50 volts. ${verdict}.`);
    }
  });
});
