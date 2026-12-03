/**
 * The 60-second voltage trace under the live tiles, from medium up (E46 spec A.8.2). Voltage only, by arrival time,
 * broken at a gap (liveTraceBuffer.ts). It draws what arrived, nothing else: no smoothing and no back-fill.
 *
 * ⚠️ IT OWNS ITS BUFFER. The 60-s buffer is this component's own state, fed by the frame's receipt stamp and voltage as
 * props, so vehicle/[id].tsx gains no hook for it (spec A.8.2 "Hooks in this file": three additions only). With no
 * `height` (a compact window) it draws nothing but keeps the buffer, so the trace survives a resize (spec A.3.1).
 *
 * ⚠️ THE SCALE IS PRINTED. The line autoscales to what it holds, so a parked 12.60/12.61 V stream draws a zigzag half
 * the trace high; the caption says the span it covers ("12.60–12.61 V"), or a 10 mV wobble reads as an unsteady battery.
 */
import React, { useEffect, useState } from 'react';
import { Text, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { MAX_FONT_SCALE } from '../components';
import { space, type as T, type Theme } from '../theme';
import { appendFrame, LIVE_TRACE_WINDOW_MS, traceLabel, traceSegments, type TraceFrame } from './liveTraceBuffer';

export function LiveTrace({ t, receivedAt, volts, width, height, style }: {
  t: Theme;
  /** Telemetry.receivedAt: the phone's receipt stamp of the newest frame (never a clock read here). */
  receivedAt: number;
  volts: number | null;
  width: number;
  /** The plot's height, or null where no trace is drawn. */
  height: number | null;
  style?: StyleProp<ViewStyle>;
}) {
  const [buf, setBuf] = useState<readonly TraceFrame[]>([]);
  useEffect(() => {
    setBuf((b) => appendFrame(b, { t: receivedAt, v: volts }));
  }, [receivedAt, volts]);
  if (height == null) return null;
  const segs = traceSegments(buf);
  const pts = segs.flat();
  const label = `${traceLabel(buf)} of voltage`;
  if (!pts.length || !(width > 0)) {
    return <View testID="vehicle-live-trace" style={[{ height }, style]} accessible accessibilityLabel={`Voltage trace, ${label}: nothing received yet`} />;
  }
  const newest = buf[buf.length - 1].t;
  const t0 = newest - LIVE_TRACE_WINDOW_MS;
  const vs = pts.map((p) => p.v);
  const min = Math.min(...vs);
  const max = Math.max(...vs);
  let lo = min;
  let hi = max;
  // A flat 12.61 V still reads as a line in the middle, not one pinned to an edge.
  if (hi - lo < 0.02) { lo -= 0.01; hi += 0.01; }
  const pad = 3;
  const x = (tt: number) => ((tt - t0) / LIVE_TRACE_WINDOW_MS) * width;
  const y = (v: number) => pad + (1 - (v - lo) / (hi - lo)) * (height - 2 * pad);
  const d = segs.map((s) => s.map((p, i) => `${i ? 'L' : 'M'} ${x(p.t).toFixed(1)} ${y(p.v).toFixed(1)}`).join(' ')).join(' ');
  // The span actually received (unpadded), so the height of the line has a scale on screen.
  const span = min.toFixed(2) === max.toFixed(2) ? `${min.toFixed(2)} V` : `${min.toFixed(2)}–${max.toFixed(2)} V`;
  return (
    <View testID="vehicle-live-trace" style={[{ gap: space.xs }, style]}>
      <View accessible accessibilityLabel={`Voltage trace, ${label}, between ${min.toFixed(2)} and ${max.toFixed(2)} volts`}>
        <Svg width={width} height={height}>
          <Path d={d} stroke={t.chartSeries} strokeWidth={1.8} fill="none" strokeLinejoin="round" strokeLinecap="round" />
        </Svg>
      </View>
      <Text testID="vehicle-live-trace-caption" maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.caption, { color: t.textDim }]}>
        {`${label} · ${span}`}
      </Text>
    </View>
  );
}
