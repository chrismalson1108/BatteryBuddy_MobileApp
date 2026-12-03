/**
 * What VoiceOver reads for a chart (E46 spec A.5 "Accessibility", B.5). Pure; built ONLY from what is plotted.
 *
 * ⚠️ EVERY NUMBER IS PRECEDED BY ITS SERIES, AND NOTHING IS ADDED. A summary may drop precision (it rounds as the axis
 * does) but never states a figure the chart does not draw: a listener cannot see the shading, so "between 62 and 100"
 * is said of the series, and the shading is named rather than read out as a range.
 *
 * ⚠️ crankSummary's current is |iAtVmin| ONLY: the monitor's own current from the same conversion as the lowest
 * voltage. Never iPeak, which crankFormula falls back to when iAtVmin is null (crankShown.ts): on v1 firmware there is
 * no same-instant pair, and the summary then has no current at all.
 */
import { fmtWhen, HOURS_AXIS_BELOW_S, YEARS_AXIS_ABOVE_S } from './format';
import type { StartVerdict } from './startVerdict';

type Unit = '%' | 'V' | 'mΩ';

const UNIT_WORD: Readonly<Record<Unit, string>> = { '%': 'percent', V: 'volts', 'mΩ': 'milliohms' };
/** As the axis prints them: whole percent, two decimals for volts, one for milliohms. */
const fmtValue = (v: number, unit: Unit) => (unit === '%' ? String(Math.round(v)) : unit === 'V' ? v.toFixed(2) : v.toFixed(1));
const spoken = (v: number, unit: Unit) => `${fmtValue(v, unit)} ${UNIT_WORD[unit]}`;
/** "%" read as a word wherever it is printed in a label ("Low below 50 %" -> "Low below 50 percent"). */
const spokenLabel = (s: string) => s.replace(/\s*%/g, ' percent');

const finitePoints = (ps: readonly { t: number; v: number }[] | undefined) =>
  (ps ?? []).filter((p) => Number.isFinite(p.t) && Number.isFinite(p.v));

export function trendSummary(o: {
  title: string; unit: Unit;
  points: readonly { t: number; v: number }[]; seriesName: string;
  marks?: readonly { t: number; v: number }[]; marksName?: string;
  markers?: readonly { t: number; label: string }[];
  zones?: readonly { label: string }[];
  shaded?: boolean;
}): string {
  const pts = finitePoints(o.points);
  const marks = finitePoints(o.marks);
  if (!pts.length && !marks.length) return `${o.title}: no reading firm enough to plot yet.`;
  const all = [...pts, ...marks];
  const t0 = Math.min(...all.map((p) => p.t));
  const t1 = Math.max(...all.map((p) => p.t));
  const spanS = t1 - t0;
  const when = (t: number) => fmtWhen(t, 'axis', { spanS });
  // The preposition the axis label takes: "at 1 PM" (an hours axis), "in Nov 2025" (a years axis), else "on Dec 2".
  const prep = spanS < HOURS_AXIS_BELOW_S ? 'at' : spanS > YEARS_AXIS_ABOVE_S ? 'in' : 'on';
  const parts: string[] = [];
  parts.push(t0 === t1 ? `${o.title}, ${when(t0)}.` : `${o.title}, ${when(t0)} to ${when(t1)}.`);
  const latest = (ps: { t: number; v: number }[]) => ps.reduce((a, p) => (p.t >= a.t ? p : a), ps[0]);
  if (pts.length) {
    const lo = Math.min(...pts.map((p) => p.v));
    const hi = Math.max(...pts.map((p) => p.v));
    const last = latest(pts);
    const range = fmtValue(lo, o.unit) === fmtValue(hi, o.unit)
      ? `at ${spoken(lo, o.unit)}`
      : `between ${fmtValue(lo, o.unit)} and ${spoken(hi, o.unit)}`;
    parts.push(`${o.seriesName} ${range}, latest ${spoken(last.v, o.unit)} ${prep} ${when(last.t)}.`);
  }
  if (marks.length) {
    const last = latest(marks);
    const name = o.marksName ?? 'marked readings';
    parts.push(`${marks.length} ${name}, latest ${spoken(last.v, o.unit)} ${prep} ${when(last.t)}.`);
  }
  for (const m of o.markers ?? []) {
    if (Number.isFinite(m.t) && m.label) parts.push(`${m.label} ${when(m.t)}.`);
  }
  const zones = (o.zones ?? []).map((z) => z.label).filter(Boolean);
  if (zones.length) parts.push(`Zones: ${zones.map(spokenLabel).join('; ')}.`);
  if (o.shaded) parts.push('Shaded where it may be off.');
  return parts.join(' ');
}

const VERDICT_SENTENCE: Readonly<Record<StartVerdict, string>> = {
  'Not a start': 'Not a start.',
  'Partly recorded': 'Partly recorded.',
  'No start': 'No start.',
  Weak: 'Weak start.',
  Normal: 'Normal start.',
};

const finite = (x: number | null | undefined): x is number => x != null && Number.isFinite(x);

/**
 * "Engine start Thu, Nov 12 at 10:36 AM. Voltage fell from 12.43 to 7.67 volts while 871 amps were drawn at that
 * instant. While the starter turned the engine, it averaged 10.21 volts. Normal start."
 * Any null figure is left out, never guessed. ⚠️ A partly recorded record or one that is not a start has no dip,
 * current or sustained voltage OF THE START (sohEstimation PARTLY_RECORDED_TEXT, NOT_A_START_TEXT), so those are left
 * out of its summary even if passed.
 */
export function crankSummary(o: {
  epochS: number | null; vRest: number | null; vMin: number | null; ampsAtMin: number | null; // |iAtVmin| ONLY, never iPeak
  sustained: number | null; verdict: StartVerdict | null;
}): string {
  const parts: string[] = [finite(o.epochS) ? `Engine start ${fmtWhen(o.epochS, 'full')}.` : 'Engine start.'];
  const notTheStarts = o.verdict === 'Partly recorded' || o.verdict === 'Not a start';
  const vMin = notTheStarts ? null : o.vMin;
  const amps = notTheStarts || !finite(o.ampsAtMin) ? null : Math.abs(o.ampsAtMin);
  const sustained = notTheStarts ? null : o.sustained;
  if (finite(vMin)) {
    const fell = finite(o.vRest) ? `Voltage fell from ${o.vRest.toFixed(2)} to ${vMin.toFixed(2)} volts` : `Voltage fell to ${vMin.toFixed(2)} volts`;
    parts.push(amps != null ? `${fell} while ${amps.toFixed(0)} amps were drawn at that instant.` : `${fell}.`);
  } else if (finite(o.vRest)) {
    parts.push(`Voltage before the start was ${o.vRest.toFixed(2)} volts.`);
  }
  if (finite(sustained)) parts.push(`While the starter turned the engine, it averaged ${sustained.toFixed(2)} volts.`);
  if (o.verdict) parts.push(VERDICT_SENTENCE[o.verdict]);
  return parts.join(' ');
}
