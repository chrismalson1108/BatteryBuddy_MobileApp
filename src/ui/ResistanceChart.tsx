import React, { useState } from 'react';
import { View, Text, Pressable, type GestureResponderEvent } from 'react-native';
import Svg, { Circle, Line, Path, Text as SvgText } from 'react-native-svg';

import type { ResistanceChartPoint } from '../domain/history';
import { MARKER_ROW_H, MarkerLines, markerLayout, markersOnAxis, nearestByX, selectedWhen, type ChartMarker } from './charts';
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

export function ResistanceChart({
  points, width, height = 180, color, markers,
}: {
  points: readonly ResistanceChartPoint[]; width: number; height?: number; color?: string;
  /** A new battery's start (E45 A3, history.batteryMarkers): a dashed line, and points can be tapped to name their battery. */
  markers?: readonly ChartMarker[];
}) {
  const t = useTheme();
  const [picked, setPicked] = useState<ResistanceChartPoint | null>(null);
  const stroke = color ?? t.chartLine;
  const padL = 36, padR = 8, padB = 20;
  const w = Math.max(60, width - padL - padR);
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
  if (pts.length < 2) {
    return <View style={{ height, alignItems: 'center', justifyContent: 'center' }}><Text style={[T.caption, { color: t.textFaint }]}>Not enough starts yet</Text></View>;
  }
  const t0 = Math.min(...pts.map((p) => p.t));
  const shownMarkers = markersOnAxis(markers, t0);
  const t1 = Math.max(...pts.map((p) => p.t), ...shownMarkers.map((m) => m.t));
  const span = t1 - t0 || 1;
  const x = (tt: number) => padL + ((tt - t0) / span) * w;
  // The markers' labels get a band of their own above the plot (review S5), under the unit.
  const layout = markerLayout(shownMarkers, x, padL, padL + w);
  const padT = RESISTANCE_CHART_PAD_T + layout.rows * MARKER_ROW_H;
  const h = height - padT - padB;
  const lo = Math.min(...pts.map((p) => p.v - p.whisker));
  const hi = Math.max(...pts.map((p) => p.v + p.whisker));
  const range = hi - lo || 1;
  const y = (v: number) => padT + h - ((v - lo) / range) * h;
  const line = pts.map((p, i) => `${i === 0 || p.breakBefore ? 'M' : 'L'} ${x(p.t).toFixed(1)} ${y(p.v).toFixed(1)}`).join(' ');
  // The dashed capture-change lines; a battery change has its own labelled marker instead.
  const breaks = pts.filter((p, i) => p.breakBefore && !(i > 0 && pts[i - 1].batteryId !== p.batteryId));
  const ticks = [lo, (lo + hi) / 2, hi];
  const day = (s: number) => { const d = new Date(s * 1000); return `${d.getMonth() + 1}/${d.getDate()}`; };
  const selectable = shownMarkers.length > 0 || pts.some((p) => p.batteryLabel != null);
  const onPress = (e: GestureResponderEvent) => {
    const px = e?.nativeEvent?.locationX;
    if (Number.isFinite(px)) setPicked(nearestByX(pts, px, x));
  };
  const svg = (
    <Svg width={width} height={height}>
      {ticks.map((v, i) => (
        <React.Fragment key={i}>
          <Line x1={padL} y1={y(v)} x2={padL + w} y2={y(v)} stroke={t.chartGrid} strokeWidth={1} />
          <SvgText x={padL - 5} y={y(v) + 3.5} fontSize="9" fill={t.textFaint} textAnchor="end">{v.toFixed(2)}</SvgText>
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
      <SvgText x={padL} y={height - 5} fontSize="9" fill={t.textFaint}>{day(t0)}</SvgText>
      <SvgText x={padL + w} y={height - 5} fontSize="9" fill={t.textFaint} textAnchor="end">{day(t1)}</SvgText>
      <SvgText x={2} y={RESISTANCE_CHART_UNIT_Y} fontSize="9" fill={t.textFaint}>mΩ</SvgText>
      <MarkerLines layout={layout} bandTop={RESISTANCE_CHART_PAD_T - 2} plotBottom={padT + h} color={t.text} />
      {picked ? <Line x1={x(picked.t)} y1={padT} x2={x(picked.t)} y2={padT + h} stroke={t.textFaint} strokeWidth={1} /> : null}
    </Svg>
  );
  if (!selectable) return svg;
  return (
    <View>
      <Pressable testID="resistance-chart-plot" onPress={onPress} accessibilityLabel="Tap a start to see whose it is">{svg}</Pressable>
      {/* ⚠️ WITH THE WHISKER THE CHART DRAWS (review S6): a bare "5.21 mΩ" reads more precise than the point is. Tapping
          the line clears the selection (review N7). */}
      <Text testID="resistance-chart-selected" onPress={picked ? () => setPicked(null) : undefined} style={[T.caption, { color: t.textDim, marginTop: 2 }]}>
        {picked
          ? `${selectedWhen(picked.t)} · ${picked.v.toFixed(2)} ± ${picked.whisker.toFixed(2)} mΩ at 25 °C${picked.rested ? ' (after 8 h or more of rest)' : ''}${picked.batteryLabel ? ` · ${picked.batteryLabel}` : ''} (tap here to clear)`
          : 'Tap the chart to see a start and which battery it belongs to.'}
      </Text>
    </View>
  );
}
