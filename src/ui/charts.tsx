import React, { useMemo, useState } from 'react';
import { View, Text, Pressable, PixelRatio, useWindowDimensions, type AccessibilityActionEvent, type GestureResponderEvent } from 'react-native';
import Svg, { Circle, Line, Path, Rect, Text as SvgText, Defs, LinearGradient, Stop } from 'react-native-svg';

import { CHART_TOUCH_PROMPT, accessibilitySteps, dayBoundaries, readoutHitSlop, stepFrom, useChartScrub } from './chartScrub';
import { CrankStackedChart } from './CrankStackedChart';
import { MAX_FONT_SCALE } from './components';
import { useLayout } from './layout';
import { space, type as T, useTheme } from './theme';
import {
  TrendPlot, axisText, chartFontScale, gridTicks, tickTextW, trendGeometry,
  type ChartMarker, type TrendBand, type TrendMark, type TrendPoint,
} from './TrendPlot';
import type { WaveformPoint } from '../device/contract';

// The drawing primitives live in TrendPlot.tsx (the plot layer); every name that was exported from here still is.
export {
  CHART_FONT_SCALE_MAX, LABEL_CHAR_EM, LEGACY_CHART_FONT, MARKER_ROW_H, MarkerLabelHalo, MarkerLines, TICK_CHAR_EM, TrendPlot, axisText,
  chartFontScale, labelText, markerLayout, markerRowFor, markersOnAxis, placeXLabels, tickTextW, trendGeometry, xGutterFor,
  yGutterFor, zonePlacement,
} from './TrendPlot';
export type { AxisText, ChartMarker, LabelText, LegacyAxis, TrendGeometry, TrendPoint, XLabel } from './TrendPlot';

export { CHART_TOUCH_PROMPT } from './chartScrub';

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
  layout = 'overlay', panelHeights, sameInstant, judged, noLineReason,
}: {
  points: WaveformPoint[]; width: number; height?: number;
  vMin?: number; vRest?: number; iPeak?: number; floorV?: number;
  /** Default 9 (today). The SVG text size, x min(fontScale, 1.3); the gutters follow it (A.5). */
  axisFont?: number;
  /** On the plot; with it the plot is accessible, role 'image'. */
  accessibilityLabel?: string;
  /** Default 'overlay' (today). 'stacked': two panels on one time axis, CrankStackedChart (A.5). */
  layout?: 'overlay' | 'stacked';
  /** The panels of 'stacked'. */
  panelHeights?: { voltage: number; current: number; gap: number };
  /**
   * The monitor's own same-conversion pair (A.5): event.vMin, |event.iAtVmin| and event.tVminMs. ⚠️ NEVER
   * crankFormula(event).atDipA, which falls back to the PEAK current when iAtVmin is null. Drawn by 'stacked' only.
   */
  sameInstant?: { volts: number; amps: number; tMs: number } | null;
  /** The window isWeakCrank judged and its mean (A.5). Drawn by 'stacked' only. */
  judged?: { fromMs: number; toMs: number; avgV: number } | null;
  /** The caption shown when sameInstant is null for a start that has a graph (A.5). Drawn by 'stacked' only. */
  noLineReason?: string | null;
}) {
  const t = useTheme();
  const { fontScale } = useWindowDimensions();

  // After this component's hooks, never before them (rules of hooks); the stacked chart has hooks of its own.
  if (layout === 'stacked') {
    return (
      <CrankStackedChart points={points} width={width} floorV={floorV} axisFont={axisFont} accessibilityLabel={accessibilityLabel}
        panelHeights={panelHeights} sameInstant={sameInstant} judged={judged} noLineReason={noLineReason} />
    );
  }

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
   * Zones. A band's `label` is drawn INSIDE its zone, at whichever end covers fewer plotted points and marks (on a
   * tie, the right), in the zone's text shade on a zone-coloured backing (A.5), and hidden when the zone is shorter
   * than 1.4 x the label font. No band carried a label before E46.
   */
  bands?: TrendBand[];
  /**
   * Separate readings drawn as dots on the same axes - never joined into the
   * line. A hollow ring (fill = the card) unless `fill` is given, so a dot
   * stays distinct from a line of the same hue.
   */
  marks?: TrendMark[];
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
  /**
   * Default 'bottom' (today): the selected-point text under the plot. 'top': above it, with its lines reserved; while a
   * finger is scrubbing the text keeps to those lines, and the full text shows on release (A.5).
   */
  readout?: 'bottom' | 'top';
  /** On the plot. Without `interactive` the plot is then accessible, role 'image'; with it, 'adjustable'. */
  accessibilityLabel?: string;
  /**
   * Default: today's rule (selectable by tap only when a point, a dot or a marker names a battery). true: always
   * selectable through the same `${testID}-plot` tap and `${testID}-selected` text, plus a horizontal scrub with
   * haptic ticks, and VoiceOver's adjustable role stepping by resting reading, marker and day (A.5, C.5).
   */
  interactive?: boolean;
}) {
  const t = useTheme();
  const L = useLayout();
  const { fontScale } = useWindowDimensions();
  const [picked, setPicked] = useState<{ t: number; v: number; label?: string; detail?: string } | null>(null);
  const stroke = color ?? t.chartLine;
  // ⚠️ THE PLOT'S INPUTS ONLY. The selection is not among them, so while a finger moves `geo` stays the same object
  // and TrendPlot (a React.memo) is not re-rendered: only the cursor and the readout are (E46 C.5 item 1).
  const geo = useMemo(() => trendGeometry({
    data, width, height, unit, yMin, yMax, bands, marks, gapS, markers, untilS, axisFont, labelFont, dateTicks,
    minTickSpacing, yTicks, xDomain, windowStartS, fontScale,
  }), [data, width, height, unit, yMin, yMax, bands, marks, gapS, markers, untilS, axisFont, labelFont, dateTicks,
    minTickSpacing, yTicks, xDomain, windowStartS, fontScale]);

  const pickAt = (px: number) => {
    if (!geo || !Number.isFinite(px)) return;
    const p = nearestByX<{ t: number; v: number; label?: string; detail?: string }>(data, px, geo.x, geo.inMarks);
    setPicked(p ? { t: p.t, v: p.v, label: p.label, detail: p.detail } : null);
  };
  const scrub = useChartScrub(geo != null && interactive === true, {
    pickAt,
    // Computed once per gesture, at its grant: never during render.
    stopXs: () => (geo ? [
      ...geo.inMarks.map((m) => geo.x(m.t)), ...geo.shownMarkers.map((m) => geo.x(m.t)), ...dayBoundaries(geo.t0, geo.t1).map(geo.x),
    ] : []),
  });

  if (!geo) {
    return <View style={{ height, alignItems: 'center', justifyContent: 'center' }}><Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.caption, { color: t.textFaint }]}>Not enough readings to draw yet</Text></View>;
  }

  const plot = <TrendPlot geo={geo} stroke={stroke} />;
  const selectable = interactive ?? (geo.shownMarkers.length > 0 || data.some((d) => d.label != null) || geo.inMarks.some((m) => m.label != null));
  if (!selectable) {
    return accessibilityLabel ? <View testID={testID} accessible accessibilityRole="image" accessibilityLabel={accessibilityLabel}>{plot}</View> : plot;
  }
  const onPress = (e: GestureResponderEvent) => pickAt(e?.nativeEvent?.locationX);
  // Idle: the touch prompt only on a chart that scrubs (A.5, A.9 row 29 "only when `interactive`"). A chart that is
  // selectable by today's rule but not interactive keeps 3f57e5b's tap line: it must never offer a drag it ignores.
  const said = picked
    ? `${selectedWhen(picked.t)} · ${picked.detail ?? geo.fmtV(picked.v)}${picked.label ? ` · ${picked.label}` : ''} (tap here to clear)`
    : interactive === true ? CHART_TOUCH_PROMPT : 'Tap the chart to see a point and which battery it belongs to.';
  const compact = L.sizeClass === 'compact';
  const clear = picked ? () => setPicked(null) : undefined;
  const selectedID = testID ? `${testID}-selected` : 'trend-chart-selected';
  // Tapping the line clears the selection (review N7). The Text keeps its own onPress; the Pressable around it only
  // widens the target to 44 pt while there is something to clear (A.5), on the side away from the plot.
  const readoutText = (
    <Pressable testID={`${selectedID}-hit`} accessible={false} disabled={!picked} onPress={clear}
      hitSlop={picked ? readoutHitSlop(readoutReserve(readout === 'top' && compact, fontScale), readout === 'top' ? 'below' : 'above') : undefined}>
      {/* ⚠️ CAPPED AT 2.0 LIKE EVERY SHARED TEXT (spec A.4.1), and readoutReserve already assumes it (min(fontScale, 2)).
          Uncapped, the idle "Touch the chart to read a point." grew past the chart titles at the largest text size and
          filled half the phone screen (E46 QA defect 5). */}
      <Text testID={selectedID} onPress={clear} maxFontSizeMultiplier={MAX_FONT_SCALE}
        numberOfLines={readout === 'top' && scrub.scrubbing ? (compact ? 2 : 1) : undefined}
        style={[T.caption, readout === 'top' ? { color: t.textDim, marginBottom: 2, minHeight: readoutReserve(compact, fontScale) } : { color: t.textDim, marginTop: 2 }]}>
        {said}
      </Text>
    </Pressable>
  );
  // VoiceOver: increment and decrement step by resting reading, marker and day; the value is the readout.
  const onAccessibilityAction = (e: AccessibilityActionEvent) => {
    const dir = e.nativeEvent.actionName === 'increment' ? 1 : e.nativeEvent.actionName === 'decrement' ? -1 : 0;
    if (!dir) return;
    const steps = accessibilitySteps<{ t: number; v: number; label?: string; detail?: string }>(
      [...data, ...geo.inMarks], geo.inMarks, geo.shownMarkers.map((m) => m.t));
    const next = stepFrom(steps, picked ? picked.t : null, dir);
    if (next) setPicked({ t: next.t, v: next.v, label: next.label, detail: next.detail });
  };
  const a11y = interactive === true
    ? {
      accessibilityLabel: accessibilityLabel ?? 'Tap a point to see whose it is', accessibilityRole: 'adjustable' as const,
      accessibilityHint: CHART_TOUCH_PROMPT, accessibilityValue: { text: said },
      accessibilityActions: [{ name: 'increment' }, { name: 'decrement' }], onAccessibilityAction,
    }
    : { accessibilityLabel: accessibilityLabel ?? 'Tap a point to see whose it is', accessibilityRole: accessibilityLabel ? 'image' as const : undefined };
  return (
    <View testID={testID} {...scrub.panHandlers}>
      {readout === 'top' ? readoutText : null}
      <Pressable testID={testID ? `${testID}-plot` : 'trend-chart-plot'} onPress={onPress} {...a11y}>
        {plot}
        {/* The cursor: a sibling layer over the plot, so moving it never re-renders the plot. */}
        {picked ? (
          <View pointerEvents="none" style={{ position: 'absolute', left: 0, top: 0 }}>
            <Svg width={width} height={height}>
              <Line x1={geo.x(picked.t)} y1={geo.padT} x2={geo.x(picked.t)} y2={geo.padT + geo.h} stroke={t.textFaint} strokeWidth={1} />
            </Svg>
          </View>
        ) : null}
      </Pressable>
      {readout === 'top' ? null : readoutText}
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

