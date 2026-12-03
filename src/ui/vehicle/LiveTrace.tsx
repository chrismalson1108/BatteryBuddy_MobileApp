/**
 * The 60-second voltage trace under the live tiles, from medium up (E46 spec A.8.2). Voltage only, by arrival time,
 * broken at a gap (liveTrace.ts). It draws what arrived, nothing else: no smoothing and no back-fill.
 */
import React from 'react';
import { Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { MAX_FONT_SCALE } from '../components';
import { space, type as T, type Theme } from '../theme';
import { LIVE_TRACE_WINDOW_MS, traceLabel, traceSegments, type TraceFrame } from './liveTraceBuffer';

export function LiveTrace({ t, buf, width, height }: { t: Theme; buf: readonly TraceFrame[]; width: number; height: number }) {
  const segs = traceSegments(buf);
  const pts = segs.flat();
  const label = `${traceLabel(buf)} of voltage`;
  if (!pts.length || !(width > 0)) {
    return <View testID="vehicle-live-trace" style={{ height }} accessible accessibilityLabel={`Voltage trace, ${label}: nothing received yet`} />;
  }
  const newest = buf[buf.length - 1].t;
  const t0 = newest - LIVE_TRACE_WINDOW_MS;
  const vs = pts.map((p) => p.v);
  let lo = Math.min(...vs);
  let hi = Math.max(...vs);
  // A flat 12.61 V still reads as a line in the middle, not one pinned to an edge.
  if (hi - lo < 0.02) { lo -= 0.01; hi += 0.01; }
  const pad = 3;
  const x = (tt: number) => ((tt - t0) / LIVE_TRACE_WINDOW_MS) * width;
  const y = (v: number) => pad + (1 - (v - lo) / (hi - lo)) * (height - 2 * pad);
  const d = segs.map((s) => s.map((p, i) => `${i ? 'L' : 'M'} ${x(p.t).toFixed(1)} ${y(p.v).toFixed(1)}`).join(' ')).join(' ');
  return (
    <View testID="vehicle-live-trace" style={{ gap: space.xs }}>
      <View accessible accessibilityLabel={`Voltage trace, ${label}, between ${lo.toFixed(2)} and ${hi.toFixed(2)} volts`}>
        <Svg width={width} height={height}>
          <Path d={d} stroke={t.chartSeries} strokeWidth={1.8} fill="none" strokeLinejoin="round" strokeLinecap="round" />
        </Svg>
      </View>
      <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.caption, { color: t.textDim }]}>{label}</Text>
    </View>
  );
}
