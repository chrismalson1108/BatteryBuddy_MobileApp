import React, { useState } from 'react';
import { View, Text, Pressable, PixelRatio, useWindowDimensions, type GestureResponderEvent } from 'react-native';
import Svg, { Circle, Line, Path, Rect, Text as SvgText, Defs, LinearGradient, Stop } from 'react-native-svg';

import { dateTicksFor, fmtWhen } from './format';
import { useLayout } from './layout';
import { space, textOn, toneOf, type as T, useTheme, type Theme } from './theme';
import type { WaveformPoint } from '../device/contract';

/* ------------------------------------------------------------------ *
 * Chart text: gutters that follow the font (E46 spec A.5)
 * ------------------------------------------------------------------ */

/**
 * ⚠️ WITH NO axisFont / labelFont, EVERY CONSTANT IS TODAY'S LITERAL: 9-pt text, unscaled, and each chart's own
 * gutters (TrendChart padL 34 / padB 20, ResistanceChart 36 / 20, the crank chart 38 / 42 / 24, the rest curve
 * 46 / 22). So a chart nobody has migrated draws exactly as before. A chart that is given a font gets gutters
 * computed from the text it actually draws: a fixed 34-pt gutter would put a 12-pt "100 %" at x = -6.
 */
export const LEGACY_CHART_FONT = 9;
/** Chart text follows Dynamic Type up to this factor (A.4.1); past it the plot would be all gutter. */
export const CHART_FONT_SCALE_MAX = 1.3;

/**
 * min(fontScale, 1.3): the factor a chart font is drawn at. ⚠️ A CHART PASSES useWindowDimensions().fontScale, never
 * lets this read PixelRatio itself: the React Compiler memoises what a component derives on its reactive inputs only,
 * so a Dynamic Type change made while the app is open would otherwise never reach a compiled chart (the clock trap of
 * spec B.3a, with the font scale).
 */
export function chartFontScale(fontScale: number = PixelRatio.getFontScale()): number {
  return Math.min(Number.isFinite(fontScale) && fontScale > 0 ? fontScale : 1, CHART_FONT_SCALE_MAX);
}

/** Estimated advance of one tick character (digits, "%", "."): deliberately generous, so a label never clips. */
export const TICK_CHAR_EM = 0.62;
/** Estimated advance of one marker or zone label character (mixed-case words). */
export const LABEL_CHAR_EM = 0.56;
/** Left gutter for y labels whose longest is `maxTickChars` long (its unit included: "100 %" is 5). */
export const yGutterFor = (tickFs: number, maxTickChars: number) => Math.ceil(TICK_CHAR_EM * tickFs * maxTickChars) + 6;
/** Bottom gutter for one row of x labels. */
export const xGutterFor = (tickFs: number) => Math.ceil(1.4 * tickFs) + 6;
/** One row of the marker label band. */
export const markerRowFor = (labelFs: number) => Math.ceil(1.35 * labelFs) + 2;
/** Estimated drawn width of a tick label. */
export const tickTextW = (s: string, tickFs: number) => s.length * TICK_CHAR_EM * tickFs;

/** The axis text of one chart: its drawn size and the gutters that follow from it. */
export interface AxisText {
  /** False only when the chart was given an axisFont. */
  legacy: boolean;
  /** The drawn size, font x chartFontScale() (9 when legacy). */
  fs: number;
  /** As passed to the SVG Text (the legacy "9" string is kept, so an un-migrated chart's tree is unchanged). */
  fontSize: number | string;
  /** y tick label baseline, below its gridline. */
  tickDy: number;
  padL: number;
  padB: number;
  /** The x label baseline, from the bottom of the SVG. */
  xLabelInset: number;
  /** Ticks are textDim in the new design (5.9:1, and 5.1:1 over a zone); the legacy chart keeps textFaint. */
  color: (t: Theme) => string;
}

/** The legacy constants a chart had before E46, used when it is given no axisFont. */
export interface LegacyAxis { padL: number; padB: number; tickDy: number; xLabelInset: number }

/**
 * A chart's axis text. With no axisFont: `legacy`, unchanged. With one: padL = ceil(0.62 x fs x maxTickChars) + 6,
 * padB = ceil(1.4 x fs) + 6, the tick baseline 0.35 x fs below its line, and the x labels' baseline inside padB.
 */
export function axisText(axisFont: number | undefined, legacy: LegacyAxis, maxTickChars: number, scale: number = chartFontScale()): AxisText {
  if (axisFont == null || !Number.isFinite(axisFont) || axisFont <= 0) {
    return { legacy: true, fs: LEGACY_CHART_FONT, fontSize: String(LEGACY_CHART_FONT), ...legacy, color: (t) => t.textFaint };
  }
  const fs = Math.round(axisFont * scale * 10) / 10;
  const padB = xGutterFor(fs);
  return {
    legacy: false, fs, fontSize: fs,
    tickDy: 0.35 * fs,
    padL: yGutterFor(fs, Math.max(1, maxTickChars)),
    padB,
    // 4 pt under the plot, then the ascent; what is left of padB holds the descenders.
    xLabelInset: padB - 4 - 0.8 * fs,
    color: (t) => t.textDim,
  };
}

/** Marker and zone label text. */
export interface LabelText { legacy: boolean; fs: number; fontSize: number | string; rowH: number; labelDy: number; charW: number }

/** With no labelFont: 9-pt labels, 12-pt rows, the baseline 9 below the row top, 5 px a character (today). */
export function labelText(labelFont: number | undefined, scale: number = chartFontScale()): LabelText {
  if (labelFont == null || !Number.isFinite(labelFont) || labelFont <= 0) {
    return { legacy: true, fs: LEGACY_CHART_FONT, fontSize: String(LEGACY_CHART_FONT), rowH: MARKER_ROW_H, labelDy: 9, charW: 5 };
  }
  const fs = Math.round(labelFont * scale * 10) / 10;
  return { legacy: false, fs, fontSize: fs, rowH: markerRowFor(fs), labelDy: 0.95 * fs, charW: LABEL_CHAR_EM * fs };
}

export type XLabel = { x: number; label: string; anchor: 'start' | 'middle' | 'end'; left: number; right: number };

/**
 * x tick labels centred on their tick, except that one which would cross the left gutter or the right edge is
 * anchored at its tick instead (start / end), so no label runs into the y labels or off the chart.
 */
export function placeXLabels(ticks: readonly { x: number; label: string }[], tickFs: number, left: number, right: number): XLabel[] {
  return ticks.map(({ x, label }) => {
    const w = tickTextW(label, tickFs);
    let anchor: XLabel['anchor'] = 'middle';
    if (x - w / 2 < left) anchor = 'start';
    else if (x + w / 2 > right) anchor = 'end';
    const at = anchor === 'start' ? Math.max(x, left) : anchor === 'end' ? Math.min(x, right) : x;
    const l = anchor === 'start' ? at : anchor === 'end' ? at - w : at - w / 2;
    return { x: at, label, anchor, left: l, right: l + w };
  });
}

/** Today's selection prompt is gone (A.9 rows 29-30): one prompt for every chart that can be read by touch. */
export const CHART_TOUCH_PROMPT = 'Touch and drag to read the chart.';

/** The readout row's reserved height above a chart (readout="top"): 2 lines compact, 1 from medium, x fontScale (max 2). */
export function readoutReserve(compact: boolean, fontScale: number = PixelRatio.getFontScale()): number {
  const lh = (T.caption.lineHeight as number | undefined) ?? 18;
  return (compact ? 2 : 1) * lh * Math.min(Number.isFinite(fontScale) && fontScale > 0 ? fontScale : 1, 2);
}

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
  points, width, height = 220, vMin, vRest, iPeak, floorV, axisFont, accessibilityLabel,
}: {
  points: WaveformPoint[]; width: number; height?: number;
  vMin?: number; vRest?: number; iPeak?: number; floorV?: number;
  /** Default 9 (today). The SVG text size, x min(fontScale, 1.3); the gutters follow it (A.5). */
  axisFont?: number;
  /** On the plot; with it the plot is accessible, role 'image'. */
  accessibilityLabel?: string;
  /** Default 'overlay' (today). 'stacked' (two panels on one time axis) is built by package P3; until then it draws overlay. */
  layout?: 'overlay' | 'stacked';
  /** The panels of 'stacked'. */
  panelHeights?: { voltage: number; current: number; gap: number };
  /**
   * The monitor's own same-conversion pair (A.5): event.vMin, |event.iAtVmin| and event.tVminMs. ⚠️ NEVER
   * crankFormula(event).atDipA, which falls back to the PEAK current when iAtVmin is null. Drawn by P3's 'stacked'.
   */
  sameInstant?: { volts: number; amps: number; tMs: number } | null;
  /** The window isWeakCrank judged and its mean (A.5). Drawn by P3. */
  judged?: { fromMs: number; toMs: number; avgV: number } | null;
  /** The caption shown when sameInstant is null for a start that has a graph (A.5). Drawn by P3. */
  noLineReason?: string | null;
}) {
  const t = useTheme();
  const { fontScale } = useWindowDimensions();

  if (points.length < 2) {
    return (
      <View style={{ paddingVertical: space.lg, alignItems: 'center' }}>
        <Text style={[T.caption, { color: t.textFaint }]}>No start graph saved for this start</Text>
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
  const vTicks = gridTicks(vLo, vHi, 4);
  const vLabel = (v: number) => v.toFixed(1);
  // As drawn below (the JSX there keeps today's two text runs, "-871" and "A").
  const aLabels = [`${Math.round(aLo)}A`, '0A'];
  // The legacy gutters are today's; with an axisFont the left one follows the voltage labels, the right one the
  // current labels ("-871A"), and the bottom one the font.
  const ax = axisText(axisFont, { padL: 38, padB: 24, tickDy: 4, xLabelInset: 6 }, Math.max(...vTicks.map((v) => vLabel(v).length)), chartFontScale(fontScale));
  const padL = ax.padL, padT = 14, padB = ax.padB;
  const padR = ax.legacy ? 42 : Math.ceil(Math.max(...aLabels.map((l) => tickTextW(l, ax.fs)))) + 8;
  const w = Math.max(80, width - padL - padR);
  const h = height - padT - padB;
  const tickColor = ax.color(t);

  const x = (ms: number) => padL + (ms / tMax) * w;
  const yV = (v: number) => padT + h - ((v - vLo) / (vHi - vLo)) * h;
  const yA = (a: number) => padT + h - ((a - aLo) / ((aHi - aLo) || 1)) * h;

  const pathV = points.map((p, i) => `${i ? 'L' : 'M'} ${x(p.tMs).toFixed(1)} ${yV(p.volts).toFixed(1)}`).join(' ');
  const pathA = points.map((p, i) => `${i ? 'L' : 'M'} ${x(p.tMs).toFixed(1)} ${yA(p.amps).toFixed(1)}`).join(' ');
  const areaA = `${pathA} L ${x(tMax)} ${yA(0)} L ${padL} ${yA(0)} Z`;

  const dipIdx = vs.indexOf(Math.min(...vs));
  const peakIdx = as.indexOf(Math.min(...as));

  const svg = (
      <Svg width={width} height={height}>
        <Defs>
          <LinearGradient id="crankI" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={t.watch} stopOpacity="0" />
            <Stop offset="1" stopColor={t.watch} stopOpacity="0.22" />
          </LinearGradient>
        </Defs>

        {/* voltage gridlines */}
        {vTicks.map((v) => (
          <React.Fragment key={`v${v}`}>
            <Line x1={padL} y1={yV(v)} x2={padL + w} y2={yV(v)} stroke={t.chartGrid} strokeWidth={1} />
            <SvgText x={padL - 6} y={yV(v) + ax.tickDy} fontSize={ax.fontSize} fill={tickColor} textAnchor="end">{vLabel(v)}</SvgText>
          </React.Fragment>
        ))}

        {/* the 9.6 V pass/fail line — the single most quoted number in battery testing */}
        {floorV != null && floorV > vLo && floorV < vHi ? (
          <>
            <Line x1={padL} y1={yV(floorV)} x2={padL + w} y2={yV(floorV)} stroke={t.bad} strokeWidth={1} strokeDasharray="4 3" opacity={0.8} />
            <SvgText x={padL + 3} y={yV(floorV) - 4} fontSize={ax.fontSize} fill={ax.legacy ? t.bad : t.badText}>{floorV.toFixed(1)} V minimum</SvgText>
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
        <SvgText x={padL + w + 6} y={yA(aLo) + (ax.legacy ? 3 : ax.tickDy)} fontSize={ax.fontSize} fill={tickColor}>{Math.round(aLo)}A</SvgText>
        <SvgText x={padL + w + 6} y={yA(aHi) + (ax.legacy ? 8 : ax.fs)} fontSize={ax.fontSize} fill={tickColor}>0A</SvgText>

        {/* time axis */}
        <SvgText x={padL} y={height - ax.xLabelInset} fontSize={ax.fontSize} fill={tickColor}>0 ms</SvgText>
        <SvgText x={padL + w} y={height - ax.xLabelInset} fontSize={ax.fontSize} fill={tickColor} textAnchor="end">{Math.round(tMax)} ms</SvgText>
      </Svg>
  );

  return (
    <View>
      {accessibilityLabel ? <View accessible accessibilityRole="image" accessibilityLabel={accessibilityLabel}>{svg}</View> : svg}

      <View style={{ flexDirection: 'row', gap: space.lg, marginTop: space.sm, flexWrap: 'wrap' }}>
        <Legend color={t.accent} label="Battery voltage" />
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

/** One row of the label band above the plot, at the legacy 9-pt label (markerRowFor(fs) with a labelFont). */
export const MARKER_ROW_H = 12;
/** A label's width at `charW` px a character: about 5 at 9 pt (today), 0.56 x labelFont with one (A.4.1). */
const labelW = (s: string, charW = 5) => s.length * charW + 4;

/** Each shown marker's x, side and band row, and how many rows the band needs (0 with no marker on the plot). */
export function markerLayout(markers: readonly ChartMarker[], x: (t: number) => number, left: number, right: number, charW = 5): {
  placed: { m: ChartMarker; mx: number; toLeft: boolean; row: number }[]; rows: number;
} {
  const rows: { x0: number; x1: number }[][] = [];
  const placed = markers
    .map((m) => ({ m, mx: x(m.t) }))
    .filter((p) => p.mx >= left - 0.5 && p.mx <= right + 0.5)
    .sort((p, q) => p.mx - q.mx)
    .map((p) => {
      const toLeft = p.mx > (left + right) / 2;
      const ext = toLeft ? { x0: p.mx - 3 - labelW(p.m.label, charW), x1: p.mx } : { x0: p.mx, x1: p.mx + 3 + labelW(p.m.label, charW) };
      let row = rows.findIndex((r) => r.every((e) => ext.x1 + 4 < e.x0 || ext.x0 > e.x1 + 4));
      if (row < 0) { rows.push([]); row = rows.length - 1; }
      rows[row].push(ext);
      return { ...p, toLeft, row };
    });
  return { placed, rows: rows.length };
}

/**
 * The marker lines and their labels. `bandTop` is the top of the label band; the plot runs from
 * bandTop + rows x rowH to plotBottom. `text` (labelText(labelFont)) defaults to today's 9-pt label on 12-pt rows.
 */
export function MarkerLines({ layout, bandTop, plotBottom, color, text }: {
  layout: ReturnType<typeof markerLayout>; bandTop: number; plotBottom: number; color: string; text?: LabelText;
}) {
  const rowH = text?.rowH ?? MARKER_ROW_H;
  const dy = text?.labelDy ?? 9;
  const fontSize = text?.fontSize ?? '9';
  return (
    <>
      {layout.placed.map(({ m, mx, toLeft, row }, i) => {
        const labelY = bandTop + row * rowH + dy;
        return (
          <React.Fragment key={`bm${i}`}>
            <Line testID="chart-battery-marker" x1={mx} y1={labelY - dy} x2={mx} y2={plotBottom} stroke={color} strokeWidth={1.6} strokeDasharray="6 3" />
            <SvgText x={toLeft ? mx - 3 : mx + 3} y={labelY} fontSize={fontSize} fontWeight="600" fill={color} textAnchor={toLeft ? 'end' : 'start'}>{m.label}</SvgText>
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
  axisFont, labelFont, dateTicks = 'ends', minTickSpacing = 90, yTicks, xDomain, windowStartS, readout = 'bottom',
  accessibilityLabel, interactive,
}: {
  data: TrendPoint[]; width: number; height?: number; color?: string; unit?: string;
  yMin?: number; yMax?: number;
  /**
   * Zones. A band's `label` is drawn INSIDE its zone, at the right end, in the zone's text shade on a zone-coloured
   * backing (A.5), and hidden when the zone is shorter than 1.4 x the label font. No band carried a label before E46.
   */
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
  /** Default 9 (today). The SVG tick text size, x min(fontScale, 1.3); padL, padB and the baselines follow it (A.5). */
  axisFont?: number;
  /** Default 9 (today). Marker and zone label size; markerLayout then uses 0.56 x labelFont px a character. */
  labelFont?: number;
  /** Default 'ends' (the first and last day, today). 'auto': equal-step ticks from dateTicksFor (A.3.3). */
  dateTicks?: 'ends' | 'auto';
  /** Default 90: the least room between two date ticks. */
  minTickSpacing?: number;
  /** Default today's evenly divided gridlines. Values outside the y range are not drawn. */
  yTicks?: readonly number[];
  /** A shared time axis (the charge and health charts line up). Widened, never narrowed, by data, marks, markers, untilS. */
  xDomain?: readonly [number, number];
  /**
   * Where this chart's own data window starts, when the shared axis starts earlier: the part before it is shaded and
   * labelled, so an empty stretch never reads as "no data" (A.3.3).
   */
  windowStartS?: number;
  /** Default 'bottom' (today): the selected-point text under the plot. 'top': above it, with its lines reserved. */
  readout?: 'bottom' | 'top';
  /** On the plot; with it the plot is accessible, role 'image'. */
  accessibilityLabel?: string;
  /**
   * Default: today's rule (selectable only when a point, a dot or a marker names a battery). true: always selectable,
   * through the same `${testID}-plot` tap and `${testID}-selected` text. The scrub is package P3's.
   */
  interactive?: boolean;
}) {
  const t = useTheme();
  const L = useLayout();
  const { fontScale } = useWindowDimensions();
  const [picked, setPicked] = useState<{ t: number; v: number; label?: string; detail?: string } | null>(null);
  const stroke = color ?? t.chartLine;

  const inMarks = (marks ?? []).filter((m) => Number.isFinite(m.t) && Number.isFinite(m.v));
  // Marks alone are enough to draw: on a battery with settled readings and no
  // count, they are the half of the chart worth seeing.
  if (data.length + inMarks.length < 2) {
    return <View style={{ height, alignItems: 'center', justifyContent: 'center' }}><Text style={[T.caption, { color: t.textFaint }]}>Not enough readings to draw yet</Text></View>;
  }

  const values = [...data.flatMap((d) => [d.v, d.lo ?? d.v, d.hi ?? d.v, d.ilo ?? d.v, d.ihi ?? d.v]), ...inMarks.map((m) => m.v)];
  const lo = yMin ?? Math.min(...values);
  const hi = yMax ?? Math.max(...values);
  const range = hi - lo || 1;
  const gridVals = yTicks
    ? yTicks.filter((v) => Number.isFinite(v) && v >= Math.min(lo, hi) - 1e-9 && v <= Math.max(lo, hi) + 1e-9)
    : gridTicks(lo, hi, unit === '%' ? 4 : 3);
  const legacyTick = (v: number) => (unit === '%' ? `${Math.round(v)}` : fmtTick(v, hi - lo));
  const scale = chartFontScale(fontScale);
  const ax0 = axisText(axisFont, { padL: 34, padB: 20, tickDy: 3.5, xLabelInset: 5 }, 0, scale);
  // With an axisFont the unit is printed once, on the top tick ("100 %"), and the gutter is sized to the longest label.
  const topTick = gridVals.length ? Math.max(...gridVals) : null;
  const tickLabel = (v: number) => {
    if (ax0.legacy || !unit || v !== topTick) return legacyTick(v);
    return unit === '%' ? `${Math.round(v)} %` : `${fmtTick(v, hi - lo)} ${unit}`;
  };
  const ax = ax0.legacy ? ax0 : axisText(axisFont, { padL: 34, padB: 20, tickDy: 3.5, xLabelInset: 5 }, Math.max(1, ...gridVals.map((v) => tickLabel(v).length)), scale);
  const lt = labelText(labelFont, scale);
  const tickColor = ax.color(t);
  const padL = ax.padL, padR = 8, padTop = 10, padB = ax.padB;
  const w = Math.max(60, width - padL - padR);

  const allT = [...data.map((d) => d.t), ...inMarks.map((m) => m.t)];
  const dom = xDomain && Number.isFinite(xDomain[0]) && Number.isFinite(xDomain[1]) ? xDomain : null;
  const t0 = Math.min(...allT, ...(dom ? [dom[0]] : []));
  // A marker after the last point widens the axis: a new battery with nothing to show yet still shows where it began.
  const shownMarkers = markersOnAxis(markers, t0);
  const t1 = Math.max(...allT, ...shownMarkers.map((m) => m.t), ...(untilS != null && Number.isFinite(untilS) ? [untilS] : []), ...(dom ? [dom[1]] : []));
  const span = t1 - t0 || 1;
  const x = (tt: number) => padL + ((tt - t0) / span) * w;
  // The markers' labels get a band of their own above the plot (review S5), as many rows as they need.
  const layout = markerLayout(shownMarkers, x, padL, padL + w, lt.charW);
  const padT = padTop + layout.rows * lt.rowH;
  const h = height - padT - padB;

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

  // The part of a shared axis before this chart's own window: shaded, and said in words.
  const winEnd = windowStartS != null && Number.isFinite(windowStartS) && windowStartS > t0 ? Math.min(windowStartS, t1) : null;
  // ⚠️ THE WORDS STAY INSIDE THE SHADED STRETCH. On a backing that ran past it, a 40-day axis hid ~150 pt of the charge
  // line, and the label that exists so an empty stretch never reads as "no data" made real data read as none. The long
  // form if it fits, else "From Oct 1", else no words (the shading stays; the caller's caption states the window).
  const winRoom = winEnd != null ? x(winEnd) - padL : 0;
  const winDay = winEnd != null ? fmtWhen(windowStartS as number, 'day', { nowS: t1 }) : '';
  const winText = winEnd == null ? null
    : [`State of charge shown from ${winDay}`, `From ${winDay}`].find((s) => labelW(s, lt.charW) + 4 <= winRoom) ?? null;
  const zones = (bands ?? []).map((b) => ({ b, top: y(Math.min(b.to, hi)), bottom: y(Math.max(b.from, lo)) }));
  const xLabels = dateTicks === 'auto'
    ? placeXLabels(dateTicksFor(t0, t1, w, minTickSpacing).map((k) => ({ x: x(k.t), label: k.label })), ax.fs, padL, padL + w)
    : null;

  const selectable = interactive ?? (shownMarkers.length > 0 || data.some((d) => d.label != null) || inMarks.some((m) => m.label != null));
  const fmtV = (v: number) => (unit === '%' ? `${Math.round(v)} %` : `${fmtTick(v, hi - lo)}${unit ? ` ${unit}` : ''}`);
  const onPress = (e: GestureResponderEvent) => {
    const px = e?.nativeEvent?.locationX;
    if (!Number.isFinite(px)) return;
    const p = nearestByX<{ t: number; v: number; label?: string; detail?: string }>(data, px, x, inMarks);
    setPicked(p ? { t: p.t, v: p.v, label: p.label, detail: p.detail } : null);
  };

  const svg = (
    <Svg width={width} height={height}>
      {winEnd != null ? <Rect x={padL} y={padT} width={Math.max(0, x(winEnd) - padL)} height={Math.max(0, h)} fill={t.surfaceAlt} /> : null}
      {zones.map(({ b, top, bottom }, i) => {
        if (bottom <= top) return null;
        return <Rect key={i} x={padL} y={top} width={w} height={bottom - top} fill={b.color} opacity={0.1} />;
      })}
      {gridVals.map((v) => (
        <React.Fragment key={v}>
          <Line x1={padL} y1={y(v)} x2={padL + w} y2={y(v)} stroke={t.chartGrid} strokeWidth={1} />
          <SvgText x={padL - 5} y={y(v) + ax.tickDy} fontSize={ax.fontSize} fill={tickColor} textAnchor="end">{tickLabel(v)}</SvgText>
        </React.Fragment>
      ))}
      {/* Under the data, over the grid: a gridline never cuts the words, and nothing plotted is ever hidden by them. */}
      {winText != null ? (
        <>
          <Rect x={padL + 2} y={padT + 2} width={Math.min(labelW(winText, lt.charW), winRoom - 2)} height={Math.ceil(lt.fs) + 4} fill={t.surfaceAlt} />
          <SvgText x={padL + 4} y={padT + 2 + 2 + 0.8 * lt.fs} fontSize={lt.fontSize} fill={t.textDim}>{winText}</SvgText>
        </>
      ) : null}
      {band ? <Path d={band} fill={stroke} opacity={0.14} /> : null}
      {inner ? <Path d={inner} fill={stroke} opacity={0.22} /> : null}
      {data.length ? <Path d={line} stroke={stroke} strokeWidth={2} fill="none" strokeLinejoin="round" strokeLinecap="round" /> : null}
      {lone.map((d, i) => <Circle key={`l${i}`} cx={x(d.t)} cy={y(d.v)} r={1.8} fill={stroke} />)}
      {inMarks.map((m, i) => (
        <Circle key={`m${i}`} cx={x(m.t)} cy={y(m.v)} r={4} fill={m.fill ?? t.surface} stroke={m.color} strokeWidth={2} />
      ))}
      {zones.map(({ b, top, bottom }, i) => (b.label
        ? <ZoneLabel key={`z${i}`} label={b.label} color={b.color} top={top} bottom={bottom} right={padL + w} text={lt} t={t} />
        : null))}
      <MarkerLines layout={layout} bandTop={padTop - 2} plotBottom={padT + h} color={t.text} text={lt} />
      {picked ? <Line x1={x(picked.t)} y1={padT} x2={x(picked.t)} y2={padT + h} stroke={t.textFaint} strokeWidth={1} /> : null}
      {xLabels ? xLabels.map((k) => (
        <SvgText key={`x${k.x}`} x={k.x} y={height - ax.xLabelInset} fontSize={ax.fontSize} fill={tickColor} textAnchor={k.anchor}>{k.label}</SvgText>
      )) : (
        <>
          <SvgText x={padL} y={height - ax.xLabelInset} fontSize={ax.fontSize} fill={tickColor}>{fmtDate(t0)}</SvgText>
          <SvgText x={padL + w} y={height - ax.xLabelInset} fontSize={ax.fontSize} fill={tickColor} textAnchor="end">{fmtDate(t1)}</SvgText>
        </>
      )}
    </Svg>
  );
  if (!selectable) {
    return accessibilityLabel ? <View testID={testID} accessible accessibilityRole="image" accessibilityLabel={accessibilityLabel}>{svg}</View> : svg;
  }
  // Tapping the line clears the selection (review N7).
  const readoutText = (
    <Text testID={testID ? `${testID}-selected` : 'trend-chart-selected'} onPress={picked ? () => setPicked(null) : undefined}
      style={[T.caption, readout === 'top' ? { color: t.textDim, marginBottom: 2, minHeight: readoutReserve(L.sizeClass === 'compact', fontScale) } : { color: t.textDim, marginTop: 2 }]}>
      {picked ? `${selectedWhen(picked.t)} · ${picked.detail ?? fmtV(picked.v)}${picked.label ? ` · ${picked.label}` : ''} (tap here to clear)` : CHART_TOUCH_PROMPT}
    </Text>
  );
  return (
    <View testID={testID}>
      {readout === 'top' ? readoutText : null}
      <Pressable testID={testID ? `${testID}-plot` : 'trend-chart-plot'} onPress={onPress}
        accessibilityLabel={accessibilityLabel ?? 'Tap a point to see whose it is'} accessibilityRole={accessibilityLabel ? 'image' : undefined}>
        {svg}
      </Pressable>
      {readout === 'top' ? null : readoutText}
    </View>
  );
}

/**
 * A zone's label, inside the zone at its right end, on a backing in the zone's own colour so a gridline or the line
 * under it never cuts through the words. The text is the zone's text shade (watchText on chartBandWatch 5.0:1,
 * badText on chartBandBad 5.6:1). Hidden when the zone is shorter than 1.4 x the label font. P3 moves it to whichever
 * end covers fewer plotted points (A.5).
 */
function ZoneLabel({ label, color, top, bottom, right, text, t }: {
  label: string; color: string; top: number; bottom: number; right: number; text: LabelText; t: Theme;
}) {
  if (bottom - top < 1.4 * text.fs) return null;
  const tone = toneOf(t, color);
  const backing = tone === 'watch' ? t.chartBandWatch : tone === 'bad' ? t.chartBandBad : tone === 'good' ? t.goodTint : t.unknownTint;
  const boxW = labelW(label, text.charW);
  const boxH = Math.min(Math.ceil(text.fs) + 4, bottom - top - 1);
  return (
    <>
      <Rect x={right - 2 - boxW} y={top + 1} width={boxW} height={boxH} fill={backing} />
      <SvgText x={right - 4} y={top + 1 + 2 + 0.8 * text.fs} fontSize={text.fontSize} fontWeight="600" fill={textOn(t, color)} textAnchor="end">{label}</SvgText>
    </>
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
  points, width, height = 200, xMax, xUnit, bands, lines, marks, ticks, rangeFromX = 0, axisFont, accessibilityLabel,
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
  /** Default 9 (today). The SVG text size, x min(fontScale, 1.3); padL (ticks like "12.634"), padB and the baselines follow it (A.5). */
  axisFont?: number;
  /** On the plot; with it the plot is accessible, role 'image'. */
  accessibilityLabel?: string;
}) {
  const t = useTheme();
  const { fontScale } = useWindowDimensions();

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
  const gridVals = gridTicks(lo, hi, 3);
  const ax = axisText(axisFont, { padL: 46, padB: 22, tickDy: 3.5, xLabelInset: 6 }, Math.max(...gridVals.map((v) => v.toFixed(3).length)), chartFontScale(fontScale));
  const tickColor = ax.color(t);
  const padL = ax.padL, padR = 10, padT = 12, padB = ax.padB;
  const w = Math.max(80, width - padL - padR);
  const h = height - padT - padB;
  // The averaging windows' names sit just inside the top of the plot: 9 below it today, one ascent with a font.
  const bandLabelDy = ax.legacy ? 9 : Math.ceil(0.8 * ax.fs) + 2;

  const x = (xx: number) => padL + (Math.max(0, Math.min(xx, x1)) / span) * w;
  const y = (v: number) => padT + h - ((Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo)) * h;
  const inRange = points.filter((p) => p.x >= 0 && p.x <= x1);
  const path = inRange.map((p, i) => `${i ? 'L' : 'M'} ${x(p.x).toFixed(1)} ${y(p.v).toFixed(1)}`).join(' ');
  const fmtX = (xx: number) => (xUnit === 'min' ? `${Math.round(xx)} min` : `${xx < 10 ? xx.toFixed(1) : Math.round(xx)} h`);

  const svg = (
      <Svg width={width} height={height}>
        {gridVals.map((v) => (
          <React.Fragment key={`g${v}`}>
            <Line x1={padL} y1={y(v)} x2={padL + w} y2={y(v)} stroke={t.chartGrid} strokeWidth={1} />
            <SvgText x={padL - 5} y={y(v) + ax.tickDy} fontSize={ax.fontSize} fill={tickColor} textAnchor="end">{v.toFixed(3)}</SvgText>
          </React.Fragment>
        ))}
        {bands?.map((b, i) => (
          <React.Fragment key={`b${i}`}>
            <Rect x={x(b.x0)} y={padT} width={Math.max(0, x(b.x1) - x(b.x0))} height={h} fill={t.unknown} opacity={i % 2 ? 0.07 : 0.13} />
            <SvgText x={(x(b.x0) + x(b.x1)) / 2} y={padT + bandLabelDy} fontSize={ax.fontSize} fill={t.textDim} textAnchor="middle">{b.label}</SvgText>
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
        <SvgText x={padL} y={height - ax.xLabelInset} fontSize={ax.fontSize} fill={tickColor}>0</SvgText>
        <SvgText x={padL + w} y={height - ax.xLabelInset} fontSize={ax.fontSize} fill={tickColor} textAnchor="end">{fmtX(x1)}</SvgText>
      </Svg>
  );

  return (
    <View>
      {accessibilityLabel ? <View accessible accessibilityRole="image" accessibilityLabel={accessibilityLabel}>{svg}</View> : svg}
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
