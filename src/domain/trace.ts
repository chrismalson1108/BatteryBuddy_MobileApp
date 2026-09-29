/**
 * Cutting a signed trace into runs that each sit on one side of zero.
 *
 * ⚠️ A SEGMENT THAT CROSSES ZERO CANNOT HAVE ONE COLOUR. The trip plot chose
 * per-segment by the mean of the two endpoints, so a step from +5 A to -5 A
 * averages to 0, counts as charging, and is drawn green for its whole length -
 * half of it below the zero rule. That is "red and green lines extended past
 * divider": not a scaling fault, a segment spanning both sides and only allowed
 * one colour.
 */

export interface TracePoint { epoch_s: number; amps: number }

export interface TraceSegment {
  /** Both ends, in DATA space. The view maps them to pixels. */
  x1: number; y1: number; x2: number; y2: number;
  /** Which side of zero this piece is on. */
  charging: boolean;
}

/**
 * Split a series into segments that never straddle zero.
 *
 * ⚠️ THE CROSSING IS INTERPOLATED, NOT SNAPPED TO A SAMPLE. Rounding the
 * crossing to the nearest logged point would move it by up to a whole sample
 * interval - ten seconds on the slow log - and leave a visible step at the
 * rule. The interpolated x is where the trace actually passes zero under the
 * same straight-line reading the plot already draws between samples.
 */
export function signSegments(points: TracePoint[]): TraceSegment[] {
  const out: TraceSegment[] = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    if (!Number.isFinite(a.amps) || !Number.isFinite(b.amps)) continue;
    if ((a.amps >= 0) === (b.amps >= 0)) {
      out.push({ x1: a.epoch_s, y1: a.amps, x2: b.epoch_s, y2: b.amps, charging: b.amps >= 0 });
      continue;
    }
    const f = Math.abs(a.amps) / (Math.abs(a.amps) + Math.abs(b.amps));
    const xc = a.epoch_s + (b.epoch_s - a.epoch_s) * f;
    out.push({ x1: a.epoch_s, y1: a.amps, x2: xc, y2: 0, charging: a.amps >= 0 });
    out.push({ x1: xc, y1: 0, x2: b.epoch_s, y2: b.amps, charging: b.amps >= 0 });
  }
  return out;
}

/**
 * The axis values to label: both extremes and zero, always including zero.
 *
 * ⚠️ ZERO IS ALWAYS IN RANGE EVEN WHEN NO SAMPLE IS NEGATIVE. A drive that only
 * ever charges still needs the rule drawn, or the reader cannot tell a plot
 * that sits entirely above zero from one that happens to be centred.
 */
export function currentTicks(amps: number[]): number[] {
  const finite = amps.filter(Number.isFinite);
  const lo = Math.min(0, ...finite);
  const hi = Math.max(0, ...finite);
  return Array.from(new Set([hi, 0, lo]));
}
