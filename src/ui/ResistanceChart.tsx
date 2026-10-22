import React from 'react';
import { View, Text } from 'react-native';
import Svg, { Circle, Line, Path, Text as SvgText } from 'react-native-svg';

import type { ResistanceChartPoint } from '../domain/history';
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
  points, width, height = 180, color,
}: {
  points: readonly ResistanceChartPoint[]; width: number; height?: number; color?: string;
}) {
  const t = useTheme();
  const stroke = color ?? t.chartLine;
  const padL = 36, padR = 8, padT = RESISTANCE_CHART_PAD_T, padB = 20;
  const w = Math.max(60, width - padL - padR);
  const h = height - padT - padB;
  // ⚠️ A POINT WHOSE WHISKER IS NOT A FINITE NUMBER IS DROPPED, never drawn with none (B4.2 review round 2): no
  // whisker reads as the MOST precise point. (isMeasurementGrade refuses such a crank today; this keeps it so.)
  // The breaks are worked out again on the KEPT points (review round 3): a dropped point that opened a new capture
  // segment must not take its break with it, or the line would join across the firmware change.
  const pts = points
    .filter((p) => Number.isFinite(p.t) && Number.isFinite(p.v) && Number.isFinite(p.whisker) && p.whisker >= 0)
    .map((p, i, kept) => ({ ...p, breakBefore: i > 0 && (p.breakBefore || kept[i - 1].segment !== p.segment) }));
  if (pts.length < 2) {
    return <View style={{ height, alignItems: 'center', justifyContent: 'center' }}><Text style={[T.caption, { color: t.textFaint }]}>Not enough starts yet</Text></View>;
  }
  const t0 = Math.min(...pts.map((p) => p.t));
  const t1 = Math.max(...pts.map((p) => p.t));
  const span = t1 - t0 || 1;
  const lo = Math.min(...pts.map((p) => p.v - p.whisker));
  const hi = Math.max(...pts.map((p) => p.v + p.whisker));
  const range = hi - lo || 1;
  const x = (tt: number) => padL + ((tt - t0) / span) * w;
  const y = (v: number) => padT + h - ((v - lo) / range) * h;
  const line = pts.map((p, i) => `${i === 0 || p.breakBefore ? 'M' : 'L'} ${x(p.t).toFixed(1)} ${y(p.v).toFixed(1)}`).join(' ');
  const breaks = pts.filter((p) => p.breakBefore);
  const ticks = [lo, (lo + hi) / 2, hi];
  const day = (s: number) => { const d = new Date(s * 1000); return `${d.getMonth() + 1}/${d.getDate()}`; };
  return (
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
    </Svg>
  );
}
