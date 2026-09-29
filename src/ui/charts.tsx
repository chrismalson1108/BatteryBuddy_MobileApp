import React from 'react';
import { View, Text } from 'react-native';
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

        {/* the 9.6 V pass/fail line — the single most quoted number in battery testing.
            ⚠️ LABELLED "SUSTAINED" BECAUSE THAT IS WHAT IT IS. Every healthy crank's
            locked-rotor inrush spikes below it for ~16 ms (crankQuality.ts); an
            unlabelled red "floor" under that spike reads as a failed battery. The
            verdict is taken on the voltage once the starter is turning. */}
        {floorV != null && floorV > vLo && floorV < vHi ? (
          <>
            <Line x1={padL} y1={yV(floorV)} x2={padL + w} y2={yV(floorV)} stroke={t.bad} strokeWidth={1} strokeDasharray="4 3" opacity={0.8} />
            <SvgText x={padL + 3} y={yV(floorV) - 4} fontSize="9" fill={t.bad}>{floorV.toFixed(1)} V sustained floor</SvgText>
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

export interface TrendPoint { t: number; v: number; lo?: number; hi?: number }

/**
 * Time-series line with an optional min/max band. The band matters because the
 * long-range charts read from hourly rollups — showing only the average would
 * hide exactly the excursions (a deep dip, an overcharge spike) worth seeing.
 */
export function TrendChart({
  data, width, height = 160, color, unit = '', yMin, yMax, bands,
}: {
  data: TrendPoint[]; width: number; height?: number; color?: string; unit?: string;
  yMin?: number; yMax?: number;
  bands?: { from: number; to: number; color: string; label?: string }[];
}) {
  const t = useTheme();
  const stroke = color ?? t.chartLine;
  const padL = 34, padR = 8, padT = 10, padB = 20;
  const w = Math.max(60, width - padL - padR);
  const h = height - padT - padB;

  if (data.length < 2) {
    return <View style={{ height, alignItems: 'center', justifyContent: 'center' }}><Text style={[T.caption, { color: t.textFaint }]}>Not enough history yet</Text></View>;
  }

  const t0 = data[0].t, t1 = data[data.length - 1].t;
  const span = t1 - t0 || 1;
  const values = data.flatMap((d) => [d.v, d.lo ?? d.v, d.hi ?? d.v]);
  const lo = yMin ?? Math.min(...values);
  const hi = yMax ?? Math.max(...values);
  const range = hi - lo || 1;

  const x = (tt: number) => padL + ((tt - t0) / span) * w;
  const y = (v: number) => padT + h - ((v - lo) / range) * h;

  const line = data.map((d, i) => `${i ? 'L' : 'M'} ${x(d.t).toFixed(1)} ${y(d.v).toFixed(1)}`).join(' ');
  const hasBand = data.some((d) => d.lo != null && d.hi != null);
  const band = hasBand
    ? data.map((d, i) => `${i ? 'L' : 'M'} ${x(d.t).toFixed(1)} ${y(d.hi ?? d.v).toFixed(1)}`).join(' ') +
      ' ' + [...data].reverse().map((d) => `L ${x(d.t).toFixed(1)} ${y(d.lo ?? d.v).toFixed(1)}`).join(' ') + ' Z'
    : null;

  return (
    <Svg width={width} height={height}>
      {bands?.map((b, i) => {
        const top = y(Math.min(b.to, hi)), bottom = y(Math.max(b.from, lo));
        if (bottom <= top) return null;
        return <Rect key={i} x={padL} y={top} width={w} height={bottom - top} fill={b.color} opacity={0.1} />;
      })}
      {gridTicks(lo, hi, 3).map((v) => (
        <React.Fragment key={v}>
          <Line x1={padL} y1={y(v)} x2={padL + w} y2={y(v)} stroke={t.chartGrid} strokeWidth={1} />
          <SvgText x={padL - 5} y={y(v) + 3.5} fontSize="9" fill={t.textFaint} textAnchor="end">{fmtTick(v)}</SvgText>
        </React.Fragment>
      ))}
      {band ? <Path d={band} fill={stroke} opacity={0.14} /> : null}
      <Path d={line} stroke={stroke} strokeWidth={2} fill="none" strokeLinejoin="round" strokeLinecap="round" />
      <SvgText x={padL} y={height - 5} fontSize="9" fill={t.textFaint}>{fmtDate(t0)}</SvgText>
      <SvgText x={padL + w} y={height - 5} fontSize="9" fill={t.textFaint} textAnchor="end">{fmtDate(t1)}</SvgText>
    </Svg>
  );
}

/* -------------------------------- utils -------------------------------- */

function gridTicks(lo: number, hi: number, n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i <= n; i++) out.push(lo + ((hi - lo) * i) / n);
  return out;
}

function fmtTick(v: number): string {
  if (Math.abs(v) >= 100) return v.toFixed(0);
  if (Math.abs(v) >= 10) return v.toFixed(1);
  return v.toFixed(2);
}

function fmtDate(epochS: number): string {
  const d = new Date(epochS * 1000);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}
