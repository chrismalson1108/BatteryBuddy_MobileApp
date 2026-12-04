import React, { useMemo, useState } from 'react';
import { View, Text, Pressable, useWindowDimensions, type AccessibilityActionEvent, type GestureResponderEvent } from 'react-native';
import Svg, { Circle, Line, Path, Text as SvgText } from 'react-native-svg';

import type { ResistanceChartPoint } from '../domain/history';
import { CHART_TOUCH_PROMPT, accessibilitySteps, dayBoundaries, readoutHitSlop, stepFrom, useChartScrub } from './chartScrub';
import {
  MarkerLabelHalo, MarkerLines, axisText, chartFontScale, labelText, markerLayout, markersOnAxis, nearestByX, placeXLabels, readoutReserve,
  selectedWhen, type AxisText, type ChartMarker, type LabelText, type XLabel,
} from './charts';
import { stepDecimals } from './CrankStackedChart';
import { dateTicksFor } from './format';
import { useLayout } from './layout';
import { type as T, useTheme } from './theme';

/**
 * Internal resistance over time, the way the health figure sees it (plan B4.2,
 * SOH-14): one point per MEASUREMENT-GRADE start, CDR R25 in mΩ, each with a
 * whisker of ± (2 x 1.22 %) plus its cold-curve width, the line BROKEN where
 * the monitor's crank capture changed (a step there is the firmware, not the
 * battery - plan 4.3), and starts after 8 h or more of rest drawn filled.
 *
 * ⚠️ NO POINT FROM A START THE HEALTH GATE REFUSES: the series comes from
 * resistanceTrendPoints, which drops every refused crank, and history.ts
 * resistanceChartSeries, which only adds the whiskers and breaks.
 */
/**
 * B5.4 (Simulator check): the "mΩ" unit sat at y = 9 and the top tick's label at padT + 3.5 = 13.5, both 9 pt
 * text at the left edge, so the unit overprinted the top value ("mΩ5.88"). The plot now starts lower, so the
 * top tick's baseline is a full line (font size plus a gap) under the unit's.
 */
export const RESISTANCE_CHART_UNIT_Y = 9;
export const RESISTANCE_CHART_PAD_T = 22;

/**
 * The header row (the "mΩ" unit over the y labels) for text drawn at `fs` (E46 A.5: it grows with the font). With no
 * axisFont it is exactly the two constants above. With one, the unit's baseline sits one font size down and the plot
 * starts so that the top tick's baseline (padT + 0.35 x fs) is a full line (fs + 2) under the unit's: the B5.4
 * overprint ("mΩ5.88") cannot come back at any font size.
 */
export function resistanceHeader(legacy: boolean, fs: number): { unitY: number; padT: number } {
  if (legacy) return { unitY: RESISTANCE_CHART_UNIT_Y, padT: RESISTANCE_CHART_PAD_T };
  const unitY = Math.ceil(fs);
  return { unitY, padT: Math.ceil(unitY + fs + 2 - 0.35 * fs) };
}

/**
 * The y axis at a round step (E46 QA defect 17: the ticks were lo, mid and hi of the data - "3.93 / 4.87 / 5.81", which
 * look like readings and are not). The axis is widened to the step's multiples around the data, with at most `maxTicks`
 * ticks, so every label is a round number and every point and whisker stays inside it. Steps 1, 2, 2.5 or 5 x 10^k.
 */
export function resistanceAxis(lo: number, hi: number, maxTicks = 4): { lo: number; hi: number; ticks: number[]; decimals: number } {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { lo: 0, hi: 1, ticks: [0, 1], decimals: 0 };
  if (hi <= lo) { const c = lo; lo = c - 0.05; hi = c + 0.05; }
  const raw = (hi - lo) / Math.max(1, maxTicks - 1);
  let mag = 10 ** Math.floor(Math.log10(raw));
  for (;;) {
    for (const m of [1, 2, 2.5, 5]) {
      const step = m * mag;
      const a = Math.floor(lo / step + 1e-9);
      const b = Math.ceil(hi / step - 1e-9);
      if (b - a + 1 <= maxTicks) {
        const ticks: number[] = [];
        for (let k = a; k <= b; k++) ticks.push(Number((k * step).toFixed(6)));
        return { lo: ticks[0], hi: ticks[ticks.length - 1], ticks, decimals: stepDecimals(step) };
      }
    }
    mag *= 10;
  }
}

/** The label on a dashed line where the monitor's crank capture changed (the line breaks there; About says why). */
export const CAPTURE_CHANGE_LABEL = 'Recording changed';

type Kept = ResistanceChartPoint & { breakBefore: boolean };

interface ResistanceGeometry {
  pts: Kept[]; width: number; height: number;
  ax: AxisText; lt: LabelText; head: { unitY: number; padT: number };
  ticks: number[]; tickLabel: (v: number) => string; padL: number; padT: number; w: number; h: number; t0: number; t1: number;
  x: (t: number) => number; y: (v: number) => number;
  shownMarkers: ChartMarker[]; layout: ReturnType<typeof markerLayout>; breaks: Kept[]; xLabels: XLabel[] | null;
  /** The battery markers' share of `layout` (drawn by MarkerLines), and the capture-change labels' (drawn faint). */
  batteryLayout: ReturnType<typeof markerLayout>; breakLabels: ReturnType<typeof markerLayout>['placed'];
}

/** The resistance chart's scales and layout, or null with fewer than two drawable starts. Pure; memoised by the chart. */
function resistanceGeometry(
  points: readonly ResistanceChartPoint[], width: number, height: number, markers: readonly ChartMarker[] | undefined,
  axisFont: number | undefined, labelFont: number | undefined, dateTicks: 'ends' | 'auto', minTickSpacing: number, fontScale: number,
): ResistanceGeometry | null {
  // ⚠️ A POINT WHOSE WHISKER IS NOT A FINITE NUMBER IS DROPPED, never drawn with none (B4.2 review round 2): no
  // whisker reads as the MOST precise point. (isMeasurementGrade refuses such a crank today; this keeps it so.)
  // The breaks are worked out again on the KEPT points (review round 3): a dropped point that opened a new capture
  // segment must not take its break with it, or the line would join across the firmware change.
  const pts = points
    .filter((p) => Number.isFinite(p.t) && Number.isFinite(p.v) && Number.isFinite(p.whisker) && p.whisker >= 0)
    // ...and across a battery change (E45 A3), on the kept points too.
    .map((p, i, kept) => ({
      ...p, breakBefore: i > 0 && (p.breakBefore || kept[i - 1].segment !== p.segment || kept[i - 1].batteryId !== p.batteryId),
    }));
  if (pts.length < 2) return null;
  const axis = resistanceAxis(Math.min(...pts.map((p) => p.v - p.whisker)), Math.max(...pts.map((p) => p.v + p.whisker)));
  const { lo, hi, ticks } = axis;
  const range = hi - lo || 1;
  const tickLabel = (v: number) => v.toFixed(axis.decimals);
  // Today's gutters with no axisFont; with one, the left gutter follows the longest tick label ("5.5").
  const ax = axisText(axisFont, { padL: 36, padB: 20, tickDy: 3.5, xLabelInset: 5 }, Math.max(...ticks.map((v) => tickLabel(v).length)), chartFontScale(fontScale));
  const lt = labelText(labelFont, chartFontScale(fontScale));
  const head = resistanceHeader(ax.legacy, ax.fs);
  const padL = ax.padL, padR = 8, padB = ax.padB;
  const w = Math.max(60, width - padL - padR);
  const t0 = Math.min(...pts.map((p) => p.t));
  const shownMarkers = markersOnAxis(markers, t0);
  const t1 = Math.max(...pts.map((p) => p.t), ...shownMarkers.map((m) => m.t));
  const span = t1 - t0 || 1;
  const x = (tt: number) => padL + ((tt - t0) / span) * w;
  // The dashed capture-change lines; a battery change has its own labelled marker instead.
  const breaks = pts.filter((p, i) => p.breakBefore && !(i > 0 && pts[i - 1].batteryId !== p.batteryId));
  // E46 QA defect 17: each capture change is labelled too, in the same band as the battery markers, so no dashed line
  // is unexplained. Breaks a few points apart (two in one evening) share one label.
  const breakMarks: ChartMarker[] = [];
  for (const p of breaks) {
    const last = breakMarks[breakMarks.length - 1];
    if (last && Math.abs(x(p.t) - x(last.t)) < 8) continue;
    breakMarks.push({ t: p.t, label: CAPTURE_CHANGE_LABEL });
  }
  // The markers' labels get a band of their own above the plot (review S5), under the unit.
  const layout = markerLayout([...shownMarkers, ...breakMarks], x, padL, padL + w, lt.charW);
  const isBreak = (m: ChartMarker) => breakMarks.includes(m);
  const batteryLayout = { placed: layout.placed.filter((q) => !isBreak(q.m)), rows: layout.rows };
  const breakLabels = layout.placed.filter((q) => isBreak(q.m));
  const padT = head.padT + layout.rows * lt.rowH;
  const h = height - padT - padB;
  const y = (v: number) => padT + h - ((v - lo) / range) * h;
  const xLabels = dateTicks === 'auto'
    ? placeXLabels(dateTicksFor(t0, t1, w, minTickSpacing).map((k) => ({ x: x(k.t), label: k.label })), ax.fs, padL, padL + w)
    : null;
  return { pts, width, height, ax, lt, head, ticks, tickLabel, padL, padT, w, h, t0, t1, x, y, shownMarkers, layout, breaks, xLabels, batteryLayout, breakLabels };
}

/** The resistance plot, everything but the cursor: a React.memo whose props never include the selection (C.5 item 1). */
const ResistancePlot = React.memo(function ResistancePlot({ geo, stroke }: { geo: ResistanceGeometry; stroke: string }) {
  const t = useTheme();
  const { pts, width, height, ax, lt, head, ticks, tickLabel, padL, padT, w, h, t0, t1, x, y, breaks, xLabels, batteryLayout, breakLabels } = geo;
  const tickColor = ax.color(t);
  const line = pts.map((p, i) => `${i === 0 || p.breakBefore ? 'M' : 'L'} ${x(p.t).toFixed(1)} ${y(p.v).toFixed(1)}`).join(' ');
  const day = (s: number) => { const d = new Date(s * 1000); return `${d.getMonth() + 1}/${d.getDate()}`; };
  return (
    <Svg width={width} height={height}>
      {ticks.map((v, i) => (
        <React.Fragment key={i}>
          <Line x1={padL} y1={y(v)} x2={padL + w} y2={y(v)} stroke={t.chartGrid} strokeWidth={1} />
          <SvgText x={padL - 5} y={y(v) + ax.tickDy} fontSize={ax.fontSize} fill={tickColor} textAnchor="end">{tickLabel(v)}</SvgText>
        </React.Fragment>
      ))}
      {breaks.map((p, i) => (
        <Line key={`b${i}`} x1={x(p.t) - 2} y1={padT} x2={x(p.t) - 2} y2={padT + h} stroke={t.textFaint} strokeWidth={1} strokeDasharray="3 3" />
      ))}
      {pts.map((p, i) => (p.whisker > 0 ? (
        <Line key={`w${i}`} x1={x(p.t)} y1={y(p.v - p.whisker)} x2={x(p.t)} y2={y(p.v + p.whisker)} stroke={stroke} strokeWidth={1} opacity={0.45} />
      ) : null))}
      <Path d={line} stroke={stroke} strokeWidth={1.5} fill="none" strokeLinejoin="round" opacity={0.8} />
      {pts.map((p, i) => (
        <Circle key={`p${i}`} cx={x(p.t)} cy={y(p.v)} r={p.rested ? 3.5 : 2.5} fill={p.rested ? stroke : t.surface} stroke={stroke} strokeWidth={1.5} />
      ))}
      {xLabels ? xLabels.map((k) => (
        <SvgText key={`x${k.x}`} x={k.x} y={height - ax.xLabelInset} fontSize={ax.fontSize} fill={tickColor} textAnchor={k.anchor}>{k.label}</SvgText>
      )) : (
        <>
          <SvgText x={padL} y={height - ax.xLabelInset} fontSize={ax.fontSize} fill={tickColor}>{day(t0)}</SvgText>
          <SvgText x={padL + w} y={height - ax.xLabelInset} fontSize={ax.fontSize} fill={tickColor} textAnchor="end">{day(t1)}</SvgText>
        </>
      )}
      <SvgText x={2} y={head.unitY} fontSize={ax.fontSize} fill={tickColor}>mΩ</SvgText>
      {/* ⚠️ EVERY LINE BEFORE EVERY LABEL, each label on the card's colour (QA pass 2: the second "Recording changed"
          line ran through "battery" in "New battery · Nov 16, 2026"). Order: the capture-change dashes up to their
          labels; the battery markers (their lines, then their labels on halos); the capture-change labels on halos. */}
      {breakLabels.map(({ mx, row }, i) => (
        <Line key={`bll${i}`} x1={mx - 2} y1={head.padT - 2 + row * lt.rowH} x2={mx - 2} y2={padT} stroke={t.textFaint} strokeWidth={1} strokeDasharray="3 3" />
      ))}
      <MarkerLines layout={batteryLayout} bandTop={head.padT - 2} plotBottom={padT + h} color={t.text} text={lt} halo={t.surface} />
      {/* The capture-change labels, faint like their lines, each in its band row and joined to its line by a short dash. */}
      {breakLabels.map(({ mx, toLeft, row, m }, i) => {
        const rowTop = head.padT - 2 + row * lt.rowH;
        return (
          <React.Fragment key={`bl${i}`}>
            <MarkerLabelHalo mx={mx - 2} toLeft={toLeft} rowTop={rowTop} label={m.label} text={lt} halo={t.surface} />
            <SvgText testID="resistance-capture-label" x={toLeft ? mx - 5 : mx + 1} y={rowTop + lt.labelDy} fontSize={lt.fontSize} fill={t.textDim}
              textAnchor={toLeft ? 'end' : 'start'}>{m.label}</SvgText>
          </React.Fragment>
        );
      })}
    </Svg>
  );
});

export function ResistanceChart({
  points, width, height = 180, color, markers,
  axisFont, labelFont, dateTicks = 'ends', minTickSpacing = 90, accessibilityLabel, readout = 'bottom', interactive,
}: {
  points: readonly ResistanceChartPoint[]; width: number; height?: number; color?: string;
  /** A new battery's start (E45 A3, history.batteryMarkers): a dashed line, and points can be tapped to name their battery. */
  markers?: readonly ChartMarker[];
  /** Default 9 (today). The SVG tick text size, x min(fontScale, 1.3); padL, padB, the header row and the baselines follow it (A.5). */
  axisFont?: number;
  /** Default 9 (today). Marker label size; markerLayout then uses 0.56 x labelFont px a character. */
  labelFont?: number;
  /** Default 'ends' (the first and last day, today). 'auto': equal-step ticks from dateTicksFor (A.3.3). */
  dateTicks?: 'ends' | 'auto';
  /** Default 90: the least room between two date ticks. */
  minTickSpacing?: number;
  /** On the plot. Without `interactive` the plot is then accessible, role 'image'; with it, 'adjustable'. */
  accessibilityLabel?: string;
  /**
   * Default 'bottom' (today): the selected-start text under the plot. 'top': above it, with its lines reserved; while a
   * finger is scrubbing the text keeps to those lines (A.5).
   */
  readout?: 'bottom' | 'top';
  /**
   * Default: today's rule (selectable by tap only when a start names a battery or a marker is drawn). true: always
   * selectable through the same resistance-chart-plot tap and resistance-chart-selected text, plus the horizontal scrub
   * and VoiceOver's adjustable role (stepping by rested start, marker and day), as TrendChart (A.5, C.5).
   */
  interactive?: boolean;
}) {
  const t = useTheme();
  const L = useLayout();
  const { fontScale } = useWindowDimensions();
  const [picked, setPicked] = useState<ResistanceChartPoint | null>(null);
  const stroke = color ?? t.chartLine;
  // The plot's inputs only, never the selection: TrendChart's isolation (C.5 item 1).
  const geo = useMemo(
    () => resistanceGeometry(points, width, height, markers, axisFont, labelFont, dateTicks, minTickSpacing, fontScale),
    [points, width, height, markers, axisFont, labelFont, dateTicks, minTickSpacing, fontScale],
  );
  const pickAt = (px: number) => {
    if (geo && Number.isFinite(px)) setPicked(nearestByX(geo.pts, px, geo.x));
  };
  const scrub = useChartScrub(geo != null && interactive === true, {
    pickAt,
    stopXs: () => (geo ? [
      ...geo.pts.filter((p) => p.rested).map((p) => geo.x(p.t)), ...geo.shownMarkers.map((m) => geo.x(m.t)), ...dayBoundaries(geo.t0, geo.t1).map(geo.x),
    ] : []),
  });
  if (!geo) {
    return <View style={{ height, alignItems: 'center', justifyContent: 'center' }}><Text style={[T.caption, { color: t.textFaint }]}>Not enough starts yet</Text></View>;
  }
  const plot = <ResistancePlot geo={geo} stroke={stroke} />;
  const selectable = interactive ?? (geo.shownMarkers.length > 0 || geo.pts.some((p) => p.batteryLabel != null));
  if (!selectable) {
    return accessibilityLabel ? <View accessible accessibilityRole="image" accessibilityLabel={accessibilityLabel}>{plot}</View> : plot;
  }
  const onPress = (e: GestureResponderEvent) => pickAt(e?.nativeEvent?.locationX);
  // ⚠️ WITH THE WHISKER THE CHART DRAWS (review S6): a bare "5.21 mΩ" reads more precise than the point is. Tapping
  // the line clears the selection (review N7).
  const said = picked
    ? `${selectedWhen(picked.t)} · ${picked.v.toFixed(2)} ± ${picked.whisker.toFixed(2)} mΩ at 25 °C${picked.rested ? ' (after 8 h or more of rest)' : ''}${picked.batteryLabel ? ` · ${picked.batteryLabel}` : ''} (tap here to clear)`
    // Idle: the touch prompt only on a chart that scrubs (A.5, A.9 row 30 "only when `interactive`"); otherwise 3f57e5b's tap line.
    : interactive === true ? CHART_TOUCH_PROMPT : 'Tap the chart to see a start and which battery it belongs to.';
  const compact = L.sizeClass === 'compact';
  const clear = picked ? () => setPicked(null) : undefined;
  // The Pressable only widens the clear target to 44 pt while there is something to clear (A.5), away from the plot.
  const readoutText = (
    <Pressable testID="resistance-chart-selected-hit" accessible={false} disabled={!picked} onPress={clear}
      hitSlop={picked ? readoutHitSlop(readoutReserve(readout === 'top' && compact, fontScale), readout === 'top' ? 'below' : 'above') : undefined}>
      <Text testID="resistance-chart-selected" onPress={clear}
        numberOfLines={readout === 'top' && scrub.scrubbing ? (compact ? 2 : 1) : undefined}
        style={[T.caption, readout === 'top' ? { color: t.textDim, marginBottom: 2, minHeight: readoutReserve(compact, fontScale) } : { color: t.textDim, marginTop: 2 }]}>
        {said}
      </Text>
    </Pressable>
  );
  const onAccessibilityAction = (e: AccessibilityActionEvent) => {
    const dir = e.nativeEvent.actionName === 'increment' ? 1 : e.nativeEvent.actionName === 'decrement' ? -1 : 0;
    if (!dir) return;
    const steps = accessibilitySteps(geo.pts, geo.pts.filter((p) => p.rested), geo.shownMarkers.map((m) => m.t));
    const next = stepFrom(steps, picked ? picked.t : null, dir);
    if (next) setPicked(next);
  };
  const a11y = interactive === true
    ? {
      accessibilityLabel: accessibilityLabel ?? 'Tap a start to see whose it is', accessibilityRole: 'adjustable' as const,
      accessibilityHint: CHART_TOUCH_PROMPT, accessibilityValue: { text: said },
      accessibilityActions: [{ name: 'increment' }, { name: 'decrement' }], onAccessibilityAction,
    }
    : { accessibilityLabel: accessibilityLabel ?? 'Tap a start to see whose it is', accessibilityRole: accessibilityLabel ? 'image' as const : undefined };
  return (
    <View {...scrub.panHandlers}>
      {readout === 'top' ? readoutText : null}
      <Pressable testID="resistance-chart-plot" onPress={onPress} {...a11y}>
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
