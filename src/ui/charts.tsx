import React, { useState } from 'react';
import { View, Text, Pressable, type GestureResponderEvent } from 'react-native';
import Svg, { Circle, Line, Path, Rect, Text as SvgText, Defs, LinearGradient, Stop } from 'react-native-svg';

import { space, type as T, useTheme } from './theme';
import type { WaveformPoint } from '../device/contract';

/* ------------------------------------------------------------------ *
 * Crank waveform
 * ------------------------------------------------------------------ */

/**
 * The engineering centrepiece: terminal voltage and starter current over the
 * few hundred milliseconds of a crank, on a shared time axis.
 *
 * Both traces are drawn because the pair is the measurement — the voltage dip
 * alone says nothing without the current that caused it. The annotated dip and
 * the inrush peak are the two points the internal-resistance figure is computed
 * from, so they are marked rather than left for the reader to find.
 */
export function CrankWaveformChart({
  points, width, height = 220, vMin, vRest, iPeak, floorV,
}: {
  points: WaveformPoint[]; width: number; height?: number;
  vMin?: number; vRest?: number; iPeak?: number; floorV?: number;
}) {
  const t = useTheme();
  const padL = 38, padR = 42, padT = 14, padB = 24;
  const w = Math.max(80, width - padL - padR);
  const h = height - padT - padB;

  if (points.length < 2) {
    return (
      <View style={{ paddingVertical: space.lg, alignItems: 'center' }}>
        <Text style={[T.caption, { color: t.textFaint }]}>No waveform stored for this event</Text>
      </View>
    );
  }

  const tMax = points[points.length - 1].tMs || 1;
  // Voltage axis: pad around the actual excursion so the dip fills the frame.
  const vs = points.map((p) => p.volts);
  const vLo = Math.min(...vs, floorV ?? 99) - 0.4;
  const vHi = Math.max(...vs) + 0.3;
  const as = points.map((p) => p.amps);
  const aLo = Math.min(...as) * 1.08;
  const aHi = Math.max(0, Math.max(...as));

  const x = (ms: number) => padL + (ms / tMax) * w;
  const yV = (v: number) => padT + h - ((v - vLo) / (vHi - vLo)) * h;
  const yA = (a: number) => padT + h - ((a - aLo) / ((aHi - aLo) || 1)) * h;

  const pathV = points.map((p, i) => `${i ? 'L' : 'M'} ${x(p.tMs).toFixed(1)} ${yV(p.volts).toFixed(1)}`).join(' ');
  const pathA = points.map((p, i) => `${i ? 'L' : 'M'} ${x(p.tMs).toFixed(1)} ${yA(p.amps).toFixed(1)}`).join(' ');
  const areaA = `${pathA} L ${x(tMax)} ${yA(0)} L ${padL} ${yA(0)} Z`;

  const dipIdx = vs.indexOf(Math.min(...vs));
  const peakIdx = as.indexOf(Math.min(...as));

  return (
    <View>
      <Svg width={width} height={height}>
        <Defs>
          <LinearGradient id="crankI" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={t.watch} stopOpacity="0" />
            <Stop offset="1" stopColor={t.watch} stopOpacity="0.22" />
          </LinearGradient>
        </Defs>

        {/* voltage gridlines */}
        {gridTicks(vLo, vHi, 4).map((v) => (
          <React.Fragment key={`v${v}`}>
            <Line x1={padL} y1={yV(v)} x2={padL + w} y2={yV(v)} stroke={t.chartGrid} strokeWidth={1} />
            <SvgText x={padL - 6} y={yV(v) + 4} fontSize="9" fill={t.textFaint} textAnchor="end">{v.toFixed(1)}</SvgText>
          </React.Fragment>
        ))}

        {/* the 9.6 V pass/fail line — the single most quoted number in battery testing */}
        {floorV != null && floorV > vLo && floorV < vHi ? (
          <>
            <Line x1={padL} y1={yV(floorV)} x2={padL + w} y2={yV(floorV)} stroke={t.bad} strokeWidth={1} strokeDasharray="4 3" opacity={0.8} />
            <SvgText x={padL + 3} y={yV(floorV) - 4} fontSize="9" fill={t.bad}>{floorV.toFixed(1)} V floor</SvgText>
          </>
        ) : null}

        {/* current, drawn behind voltage */}
        <Path d={areaA} fill="url(#crankI)" />
        <Path d={pathA} stroke={t.watch} strokeWidth={1.6} fill="none" strokeLinejoin="round" />

        {/* voltage */}
        <Path d={pathV} stroke={t.accent} strokeWidth={2.4} fill="none" strokeLinejoin="round" strokeLinecap="round" />

        {/* annotations */}
        <Circle cx={x(points[dipIdx].tMs)} cy={yV(points[dipIdx].volts)} r={4} fill={t.bad} stroke={t.surface} strokeWidth={1.5} />
        <Circle cx={x(points[peakIdx].tMs)} cy={yA(points[peakIdx].amps)} r={3.5} fill={t.watch} stroke={t.surface} strokeWidth={1.5} />

        {/* current axis labels, right side */}
        <SvgText x={padL + w + 6} y={yA(aLo) + 3} fontSize="9" fill={t.textFaint}>{Math.round(aLo)}A</SvgText>
        <SvgText x={padL + w + 6} y={yA(aHi) + 8} fontSize="9" fill={t.textFaint}>0A</SvgText>

        {/* time axis */}
        <SvgText x={padL} y={height - 6} fontSize="9" fill={t.textFaint}>0 ms</SvgText>
        <SvgText x={padL + w} y={height - 6} fontSize="9" fill={t.textFaint} textAnchor="end">{Math.round(tMax)} ms</SvgText>
      </Svg>

      <View style={{ flexDirection: 'row', gap: space.lg, marginTop: space.sm, flexWrap: 'wrap' }}>
        <Legend color={t.accent} label="Terminal voltage" />
        <Legend color={t.watch} label="Starter current" />
        <Legend color={t.bad} label="Lowest point" />
      </View>
    </View>
  );
}

function Legend({ color, label }: { color: string; label: string }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <View style={{ width: 12, height: 3, borderRadius: 2, backgroundColor: color }} />
      <Text style={[T.caption, { color: t.textDim }]}>{label}</Text>
    </View>
  );
}

/* ------------------------------------------------------------------ *
 * Trend chart
 * ------------------------------------------------------------------ */

export interface TrendPoint {
  t: number; v: number; lo?: number; hi?: number;
  /**
   * An inner, darker ribbon inside lo/hi (the health history's precision interval, inside its full one;
   * B4.2 hand-off). Drawn only where both edges are given; absent everywhere, nothing changes.
   */
  ilo?: number; ihi?: number;
  /** The line (and its ribbons) break before this point, whatever the gap (a capture-segment change). */
  breakBefore?: boolean;
  /** Whose point this is (the battery, E45 A3): said when the point is selected. */
  label?: string;
  /** The figure as a selection says it, with its range and tier (history.sohPointText etc.); else the bare value. */
  detail?: string;
}

/**
 * A vertical line where something changed on the vehicle - a new battery (E45 A3). Drawn dashed across the plot,
 * darker and heavier than a capture-change break (review N1), with its label in a band ABOVE the plot (review S5: a
 * label inside the plot hid the 92-100 % charge dots and the whisker tips), on the side with room; labels that would
 * overlap go on the next row of the band. Exported for the resistance chart.
 */
export interface ChartMarker { t: number; label: string }

/** One row of the label band above the plot. */
export const MARKER_ROW_H = 12;
/** About 5 px a character at 9 pt. */
const labelW = (s: string) => s.length * 5 + 4;

/** Each shown marker's x, side and band row, and how many rows the band needs (0 with no marker on the plot). */
export function markerLayout(markers: readonly ChartMarker[], x: (t: number) => number, left: number, right: number): {
  placed: { m: ChartMarker; mx: number; toLeft: boolean; row: number }[]; rows: number;
} {
  const rows: { x0: number; x1: number }[][] = [];
  const placed = markers
    .map((m) => ({ m, mx: x(m.t) }))
    .filter((p) => p.mx >= left - 0.5 && p.mx <= right + 0.5)
    .sort((p, q) => p.mx - q.mx)
    .map((p) => {
      const toLeft = p.mx > (left + right) / 2;
      const ext = toLeft ? { x0: p.mx - 3 - labelW(p.m.label), x1: p.mx } : { x0: p.mx, x1: p.mx + 3 + labelW(p.m.label) };
      let row = rows.findIndex((r) => r.every((e) => ext.x1 + 4 < e.x0 || ext.x0 > e.x1 + 4));
      if (row < 0) { rows.push([]); row = rows.length - 1; }
      rows[row].push(ext);
      return { ...p, toLeft, row };
    });
  return { placed, rows: rows.length };
}

/**
 * The marker lines and their labels. `bandTop` is the top of the label band; the plot runs from
 * bandTop + rows x MARKER_ROW_H to plotBottom.
 */
export function MarkerLines({ layout, bandTop, plotBottom, color }: {
  layout: ReturnType<typeof markerLayout>; bandTop: number; plotBottom: number; color: string;
}) {
  return (
    <>
      {layout.placed.map(({ m, mx, toLeft, row }, i) => {
        const labelY = bandTop + row * MARKER_ROW_H + 9;
        return (
          <React.Fragment key={`bm${i}`}>
            <Line testID="chart-battery-marker" x1={mx} y1={labelY - 9} x2={mx} y2={plotBottom} stroke={color} strokeWidth={1.6} strokeDasharray="6 3" />
            <SvgText x={toLeft ? mx - 3 : mx + 3} y={labelY} fontSize="9" fontWeight="600" fill={color} textAnchor={toLeft ? 'end' : 'start'}>{m.label}</SvgText>
          </React.Fragment>
        );
      })}
    </>
  );
}

/** The markers that belong on an axis starting at t0: one before the first point is off the chart, one after it widens the axis to show it. */
export const markersOnAxis = (markers: readonly ChartMarker[] | undefined, t0: number): ChartMarker[] =>
  (markers ?? []).filter((m) => Number.isFinite(m.t) && m.t >= t0);

/** "Nov 16, 2:05 PM" for a selected point. */
export const selectedWhen = (t: number): string =>
  new Date(t * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/**
 * The nearest of `pts` to a tap at `px` on the plot, by time. `preferred` (the resting-reading dots) wins over a
 * nearer `pts` point within `slackPx` (review N7: a dot sits on the count line at nearly the same x).
 */
export function nearestByX<P extends { t: number }>(
  pts: readonly P[], px: number, x: (t: number) => number, preferred: readonly P[] = [], slackPx = 8,
): P | null {
  const nearest = (xs: readonly P[]) => {
    let best: P | null = null;
    let d = Infinity;
    for (const p of xs) { const e = Math.abs(x(p.t) - px); if (e < d) { d = e; best = p; } }
    return { best, d };
  };
  const a = nearest(pts);
  const b = nearest(preferred);
  return b.best != null && b.d <= a.d + slackPx ? b.best : a.best;
}

/**
 * Time-series line with an optional min/max band. The band matters because the
 * long-range charts read from hourly rollups — showing only the average would
 * hide exactly the excursions (a deep dip, an overcharge spike) worth seeing.
 */
export function TrendChart({
  data, width, height = 160, color, unit = '', yMin, yMax, bands, marks, gapS, markers, testID, untilS,
}: {
  data: TrendPoint[]; width: number; height?: number; color?: string; unit?: string;
  yMin?: number; yMax?: number;
  bands?: { from: number; to: number; color: string; label?: string }[];
  /**
   * Separate readings drawn as dots on the same axes - never joined into the
   * line. A hollow ring (fill = the card) unless `fill` is given, so a dot
   * stays distinct from a line of the same hue.
   */
  marks?: { t: number; v: number; color: string; fill?: string; label?: string; detail?: string }[];
  /** Vertical markers (a new battery, E45 A3). Points and marks carrying a `label` can then be tapped to name it. */
  markers?: readonly ChartMarker[];
  testID?: string;
  /** Run the time axis at least to here (now, when the battery fitted now has nothing to show yet: review N2). */
  untilS?: number;
  /**
   * Break the line where consecutive points are further apart than this, in
   * seconds. A line drawn across hours with no data reads as data.
   */
  gapS?: number;
}) {
  const t = useTheme();
  const [picked, setPicked] = useState<{ t: number; v: number; label?: string; detail?: string } | null>(null);
  const stroke = color ?? t.chartLine;
  const padL = 34, padR = 8, padTop = 10, padB = 20;
  const w = Math.max(60, width - padL - padR);

  const inMarks = (marks ?? []).filter((m) => Number.isFinite(m.t) && Number.isFinite(m.v));
  // Marks alone are enough to draw: on a battery with settled readings and no
  // count, they are the half of the chart worth seeing.
  if (data.length + inMarks.length < 2) {
    return <View style={{ height, alignItems: 'center', justifyContent: 'center' }}><Text style={[T.caption, { color: t.textFaint }]}>Not enough history yet</Text></View>;
  }

  const allT = [...data.map((d) => d.t), ...inMarks.map((m) => m.t)];
  const t0 = Math.min(...allT);
  // A marker after the last point widens the axis: a new battery with nothing to show yet still shows where it began.
  const shownMarkers = markersOnAxis(markers, t0);
  const t1 = Math.max(...allT, ...shownMarkers.map((m) => m.t), ...(untilS != null && Number.isFinite(untilS) ? [untilS] : []));
  const span = t1 - t0 || 1;
  const x = (tt: number) => padL + ((tt - t0) / span) * w;
  // The markers' labels get a band of their own above the plot (review S5), as many rows as they need.
  const layout = markerLayout(shownMarkers, x, padL, padL + w);
  const padT = padTop + layout.rows * MARKER_ROW_H;
  const h = height - padT - padB;
  const values = [...data.flatMap((d) => [d.v, d.lo ?? d.v, d.hi ?? d.v, d.ilo ?? d.v, d.ihi ?? d.v]), ...inMarks.map((m) => m.v)];
  const lo = yMin ?? Math.min(...values);
  const hi = yMax ?? Math.max(...values);
  const range = hi - lo || 1;

  const y = (v: number) => padT + h - ((v - lo) / range) * h;

  const broken = (i: number) => i === 0 || data[i].breakBefore === true || (gapS != null && data[i].t - data[i - 1].t > gapS);
  const line = data.map((d, i) => `${broken(i) ? 'M' : 'L'} ${x(d.t).toFixed(1)} ${y(d.v).toFixed(1)}`).join(' ');
  // ⚠️ A SEGMENT OF ONE POINT IS A BARE moveto, AND THAT STROKES NOTHING. An
  // hour logged on its own between two gaps would vanish; it is drawn as a dot.
  const lone = data.filter((_, i) => broken(i) && (i === data.length - 1 || broken(i + 1)));
  const hasBand = data.some((d) => d.lo != null && d.hi != null);
  // ⚠️ ONE CLOSED SHAPE PER UNBROKEN SEGMENT, breaking where the line does:
  // a band across a hole in the data shades hours nothing was logged in.
  const segments: TrendPoint[][] = [];
  data.forEach((d, i) => { if (broken(i)) segments.push([]); segments[segments.length - 1].push(d); });
  const ribbon = (top: (d: TrendPoint) => number, bottom: (d: TrendPoint) => number) => segments.filter((seg) => seg.length > 1).map((seg) =>
    seg.map((d, i) => `${i ? 'L' : 'M'} ${x(d.t).toFixed(1)} ${y(top(d)).toFixed(1)}`).join(' ') +
    ' ' + [...seg].reverse().map((d) => `L ${x(d.t).toFixed(1)} ${y(bottom(d)).toFixed(1)}`).join(' ') + ' Z').join(' ');
  const band = hasBand ? ribbon((d) => d.hi ?? d.v, (d) => d.lo ?? d.v) : null;
  const inner = data.some((d) => d.ilo != null && d.ihi != null) ? ribbon((d) => d.ihi ?? d.v, (d) => d.ilo ?? d.v) : null;

  const selectable = shownMarkers.length > 0 || data.some((d) => d.label != null) || inMarks.some((m) => m.label != null);
  const fmtV = (v: number) => (unit === '%' ? `${Math.round(v)} %` : `${fmtTick(v, hi - lo)}${unit ? ` ${unit}` : ''}`);
  const onPress = (e: GestureResponderEvent) => {
    const px = e?.nativeEvent?.locationX;
    if (!Number.isFinite(px)) return;
    const p = nearestByX<{ t: number; v: number; label?: string; detail?: string }>(data, px, x, inMarks);
    setPicked(p ? { t: p.t, v: p.v, label: p.label, detail: p.detail } : null);
  };

  const svg = (
    <Svg width={width} height={height}>
      {bands?.map((b, i) => {
        const top = y(Math.min(b.to, hi)), bottom = y(Math.max(b.from, lo));
        if (bottom <= top) return null;
        return <Rect key={i} x={padL} y={top} width={w} height={bottom - top} fill={b.color} opacity={0.1} />;
      })}
      {gridTicks(lo, hi, unit === '%' ? 4 : 3).map((v) => (
        <React.Fragment key={v}>
          <Line x1={padL} y1={y(v)} x2={padL + w} y2={y(v)} stroke={t.chartGrid} strokeWidth={1} />
          <SvgText x={padL - 5} y={y(v) + 3.5} fontSize="9" fill={t.textFaint} textAnchor="end">{unit === '%' ? `${Math.round(v)}` : fmtTick(v, hi - lo)}</SvgText>
        </React.Fragment>
      ))}
      {band ? <Path d={band} fill={stroke} opacity={0.14} /> : null}
      {inner ? <Path d={inner} fill={stroke} opacity={0.22} /> : null}
      {data.length ? <Path d={line} stroke={stroke} strokeWidth={2} fill="none" strokeLinejoin="round" strokeLinecap="round" /> : null}
      {lone.map((d, i) => <Circle key={`l${i}`} cx={x(d.t)} cy={y(d.v)} r={1.8} fill={stroke} />)}
      {inMarks.map((m, i) => (
        <Circle key={`m${i}`} cx={x(m.t)} cy={y(m.v)} r={4} fill={m.fill ?? t.surface} stroke={m.color} strokeWidth={2} />
      ))}
      <MarkerLines layout={layout} bandTop={padTop - 2} plotBottom={padT + h} color={t.text} />
      {picked ? <Line x1={x(picked.t)} y1={padT} x2={x(picked.t)} y2={padT + h} stroke={t.textFaint} strokeWidth={1} /> : null}
      <SvgText x={padL} y={height - 5} fontSize="9" fill={t.textFaint}>{fmtDate(t0)}</SvgText>
      <SvgText x={padL + w} y={height - 5} fontSize="9" fill={t.textFaint} textAnchor="end">{fmtDate(t1)}</SvgText>
    </Svg>
  );
  if (!selectable) return svg;
  return (
    <View testID={testID}>
      <Pressable testID={testID ? `${testID}-plot` : 'trend-chart-plot'} onPress={onPress} accessibilityLabel="Tap a point to see whose it is">
        {svg}
      </Pressable>
      {/* Tapping the line clears the selection (review N7). */}
      <Text testID={testID ? `${testID}-selected` : 'trend-chart-selected'} onPress={picked ? () => setPicked(null) : undefined}
        style={[T.caption, { color: t.textDim, marginTop: 2 }]}>
        {picked ? `${selectedWhen(picked.t)} · ${picked.detail ?? fmtV(picked.v)}${picked.label ? ` · ${picked.label}` : ''} (tap here to clear)` : 'Tap the chart to see a point and which battery it belongs to.'}
      </Text>
    </View>
  );
}

/* ------------------------------------------------------------------ *
 * Rest curve
 * ------------------------------------------------------------------ */

/**
 * A battery settling after it was parked: the logged terminal voltage, with
 * the board's three averaging windows shaded and the readings drawn across it
 * (build 47).
 *
 * ⚠️ THE Y AXIS IS MILLIVOLTS WIDE ON PURPOSE. A rest moves 10-60 mV and the
 * difference between the board's prediction and the later reading is the
 * whole story, so the axis is fitted to the data (never to 0-15 V) and the
 * gridlines are labelled to three decimals.
 */
export function RestCurveChart({
  points, width, height = 200, xMax, xUnit, bands, lines, marks, ticks, rangeFromX = 0,
}: {
  /** x in the chart's unit (minutes or hours since the rest began). */
  points: { x: number; v: number }[];
  width: number;
  height?: number;
  xMax?: number;
  xUnit: 'min' | 'h';
  /** Shaded spans, each with an optional average drawn across it. */
  bands?: { x0: number; x1: number; v?: number | null; label: string }[];
  /** Horizontal reference lines (a prediction, a later reading). */
  lines?: { v: number; color: string; label: string; dashed?: boolean }[];
  marks?: { x: number; v: number; color: string }[];
  /** Events along the bottom edge (a load while parked). */
  ticks?: { x: number; color: string }[];
  /**
   * ⚠️ THE AXIS IS FITTED FROM HERE ON, AND EARLIER POINTS ARE CLAMPED TO IT.
   * The first minutes of a rest are the alternator letting go and the
   * accessories shutting down - 13.1 V and 12.38 V within two minutes on
   * Lukesmobile 10-02 - and fitting the axis to them flattened the hours of
   * settling the chart exists to show.
   */
  rangeFromX?: number;
}) {
  const t = useTheme();
  const padL = 46, padR = 10, padT = 12, padB = 22;
  const w = Math.max(80, width - padL - padR);
  const h = height - padT - padB;

  if (points.length < 2) {
    return (
      <View style={{ height: 80, alignItems: 'center', justifyContent: 'center' }}>
        <Text style={[T.caption, { color: t.textFaint }]}>No logged readings for this stretch on this phone</Text>
      </View>
    );
  }

  const x1 = xMax ?? points[points.length - 1].x;
  const span = x1 || 1;
  const vs = [
    ...points.filter((p) => p.x >= rangeFromX).map((p) => p.v),
    ...(lines ?? []).map((l) => l.v),
    ...(marks ?? []).map((m) => m.v),
    ...(bands ?? []).flatMap((b) => (b.v != null ? [b.v] : [])),
  ].filter(Number.isFinite);
  let lo = Math.min(...vs);
  let hi = Math.max(...vs);
  // At least 10 mV tall, so a flat curve is not drawn as a cliff of noise.
  if (hi - lo < 0.01) { const mid = (hi + lo) / 2; lo = mid - 0.005; hi = mid + 0.005; }
  const pad = (hi - lo) * 0.08;
  lo -= pad; hi += pad;

  const x = (xx: number) => padL + (Math.max(0, Math.min(xx, x1)) / span) * w;
  const y = (v: number) => padT + h - ((Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo)) * h;
  const inRange = points.filter((p) => p.x >= 0 && p.x <= x1);
  const path = inRange.map((p, i) => `${i ? 'L' : 'M'} ${x(p.x).toFixed(1)} ${y(p.v).toFixed(1)}`).join(' ');
  const fmtX = (xx: number) => (xUnit === 'min' ? `${Math.round(xx)} min` : `${xx < 10 ? xx.toFixed(1) : Math.round(xx)} h`);

  return (
    <View>
      <Svg width={width} height={height}>
        {gridTicks(lo, hi, 3).map((v) => (
          <React.Fragment key={`g${v}`}>
            <Line x1={padL} y1={y(v)} x2={padL + w} y2={y(v)} stroke={t.chartGrid} strokeWidth={1} />
            <SvgText x={padL - 5} y={y(v) + 3.5} fontSize="9" fill={t.textFaint} textAnchor="end">{v.toFixed(3)}</SvgText>
          </React.Fragment>
        ))}
        {bands?.map((b, i) => (
          <React.Fragment key={`b${i}`}>
            <Rect x={x(b.x0)} y={padT} width={Math.max(0, x(b.x1) - x(b.x0))} height={h} fill={t.unknown} opacity={i % 2 ? 0.07 : 0.13} />
            <SvgText x={(x(b.x0) + x(b.x1)) / 2} y={padT + 9} fontSize="9" fill={t.textDim} textAnchor="middle">{b.label}</SvgText>
            {b.v != null && Number.isFinite(b.v) ? (
              <Line x1={x(b.x0)} y1={y(b.v)} x2={x(b.x1)} y2={y(b.v)} stroke={t.textDim} strokeWidth={2} />
            ) : null}
          </React.Fragment>
        ))}
        {lines?.map((l, i) => (
          <React.Fragment key={`l${i}`}>
            <Line x1={padL} y1={y(l.v)} x2={padL + w} y2={y(l.v)} stroke={l.color} strokeWidth={1.4}
              strokeDasharray={l.dashed ? '5 3' : undefined} />
          </React.Fragment>
        ))}
        <Path d={path} stroke={t.accent} strokeWidth={2} fill="none" strokeLinejoin="round" strokeLinecap="round" />
        {marks?.map((m, i) => (
          <Circle key={`m${i}`} cx={x(m.x)} cy={y(m.v)} r={4} fill={m.color} stroke={t.surface} strokeWidth={1.5} />
        ))}
        {ticks?.map((k, i) => (
          <Line key={`k${i}`} x1={x(k.x)} y1={padT + h - 8} x2={x(k.x)} y2={padT + h} stroke={k.color} strokeWidth={2.5} />
        ))}
        <SvgText x={padL} y={height - 6} fontSize="9" fill={t.textFaint}>0</SvgText>
        <SvgText x={padL + w} y={height - 6} fontSize="9" fill={t.textFaint} textAnchor="end">{fmtX(x1)}</SvgText>
      </Svg>
      {lines?.length || ticks?.length ? (
        <View style={{ flexDirection: 'row', gap: space.lg, marginTop: space.sm, flexWrap: 'wrap' }}>
          <Legend color={t.accent} label="Terminal voltage" />
          {lines?.map((l, i) => <Legend key={i} color={l.color} label={l.label} />)}
          {ticks?.length ? <Legend color={ticks[0].color} label="Drew current" /> : null}
        </View>
      ) : null}
    </View>
  );
}

/* -------------------------------- utils -------------------------------- */

function gridTicks(lo: number, hi: number, n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i <= n; i++) out.push(lo + ((hi - lo) * i) / n);
  return out;
}

/**
 * ⚠️ THE DECIMALS FOLLOW THE RANGE, NOT ONLY THE MAGNITUDE. A rested-voltage
 * trend spans 12.55-12.80 V, and one decimal labelled two of its four
 * gridlines "12.6" (build 47, seen in the simulator).
 */
function fmtTick(v: number, range = Infinity): string {
  if (Math.abs(v) >= 100) return v.toFixed(0);
  if (Math.abs(v) >= 10) return v.toFixed(range < 2 ? 2 : 1);
  return v.toFixed(2);
}

function fmtDate(epochS: number): string {
  const d = new Date(epochS * 1000);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}
