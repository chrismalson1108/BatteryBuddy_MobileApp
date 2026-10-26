import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View, type ViewStyle, type StyleProp } from 'react-native';
import Svg, { Circle, Path, Defs, LinearGradient, Stop } from 'react-native-svg';

import { radius, space, type as T, useTheme, type Theme } from './theme';

/* --------------------------------- text --------------------------------- */

export function Title({ children, style }: { children: React.ReactNode; style?: any }) {
  const t = useTheme();
  return <Text style={[T.title, { color: t.text }, style]}>{children}</Text>;
}
export function Heading({ children, style }: { children: React.ReactNode; style?: any }) {
  const t = useTheme();
  return <Text style={[T.heading, { color: t.text }, style]}>{children}</Text>;
}
export function Body({ children, dim, style }: { children: React.ReactNode; dim?: boolean; style?: any }) {
  const t = useTheme();
  return <Text style={[T.body, { color: dim ? t.textDim : t.text }, style]}>{children}</Text>;
}
export function Caption({ children, style }: { children: React.ReactNode; style?: any }) {
  const t = useTheme();
  return <Text style={[T.caption, { color: t.textFaint }, style]}>{children}</Text>;
}

/* -------------------------------- layout -------------------------------- */

export function Card({ children, style, onPress }: { children: React.ReactNode; style?: StyleProp<ViewStyle>; onPress?: () => void }) {
  const t = useTheme();
  const body = (
    <View style={[{ backgroundColor: t.surface, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: t.border, padding: space.lg }, style]}>
      {children}
    </View>
  );
  if (!onPress) return body;
  return <Pressable onPress={onPress} style={({ pressed }) => ({ opacity: pressed ? 0.75 : 1 })}>{body}</Pressable>;
}

export function Row({ children, style, gap = space.md }: { children: React.ReactNode; style?: StyleProp<ViewStyle>; gap?: number }) {
  return <View style={[{ flexDirection: 'row', alignItems: 'center', gap }, style]}>{children}</View>;
}

export function SectionHeader({ title, action }: { title: string; action?: React.ReactNode }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: space.sm, marginTop: space.lg }}>
      <Text style={[T.label, { color: t.textDim, textTransform: 'uppercase', letterSpacing: 0.7 }]}>{title}</Text>
      {action}
    </View>
  );
}

/* -------------------------------- pieces -------------------------------- */

export function Pill({ label, color, filled = true }: { label: string; color: string; filled?: boolean }) {
  return (
    <View style={{
      paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.pill,
      backgroundColor: filled ? color + '22' : 'transparent',
      borderWidth: filled ? 0 : 1, borderColor: color,
    }}>
      <Text style={[T.caption, { color, fontWeight: '700' }]}>{label}</Text>
    </View>
  );
}

export function Stat({ label, value, unit, color, hint }: { label: string; value: string; unit?: string; color?: string; hint?: string }) {
  const t = useTheme();
  return (
    <View style={{ flex: 1, minWidth: 84 }}>
      <Text style={[T.caption, { color: t.textFaint, marginBottom: 2 }]}>{label}</Text>
      {/* ⚠️ THE NUMBER SHRINKS ITS GLYPHS RATHER THAN SPILLING INTO THE NEXT
          COLUMN. Three Stats on a 16e get 98pt columns with a 16pt gap, and a
          four-decimal current like "-100.2453 A" needs 121pt — it paints over
          the neighbouring Stat. Wrapping a tabular number is worse than
          scaling it, so this is the one place adjustsFontSizeToFit is right.
          maxFontSizeMultiplier bounds Dynamic Type here only: the theme is
          deliberately built for outdoor, older-driver use and must keep
          scaling everywhere else. */}
      <View style={{ flexDirection: 'row', alignItems: 'baseline' }}>
        <Text
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.7}
          maxFontSizeMultiplier={1.3}
          style={{ fontSize: 22, fontWeight: '700', color: color ?? t.text, fontVariant: ['tabular-nums'], flexShrink: 1 }}
        >{value}</Text>
        {unit ? <Text style={[T.caption, { color: t.textDim, marginLeft: 3, flexShrink: 0 }]}>{unit}</Text> : null}
      </View>
      {hint ? <Text style={[T.caption, { color: t.textFaint, marginTop: 1 }]}>{hint}</Text> : null}
    </View>
  );
}

export function Button({
  label, onPress, variant = 'primary', disabled, loading, style, testID,
}: {
  label: string; onPress: () => void; variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
  disabled?: boolean; loading?: boolean; style?: StyleProp<ViewStyle>; testID?: string;
}) {
  const t = useTheme();
  const bg = variant === 'primary' ? t.accent : variant === 'danger' ? t.bad : variant === 'secondary' ? t.surfaceAlt : 'transparent';
  const fg = variant === 'primary' || variant === 'danger' ? '#fff' : t.text;
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      disabled={disabled || loading}
      style={({ pressed }) => [{
        backgroundColor: bg, borderRadius: radius.md, paddingVertical: 13, paddingHorizontal: space.lg,
        alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8,
        opacity: disabled ? 0.4 : pressed ? 0.8 : 1,
        borderWidth: variant === 'ghost' ? StyleSheet.hairlineWidth : 0, borderColor: t.border,
      }, style]}
    >
      {loading ? <ActivityIndicator size="small" color={fg} /> : null}
      <Text style={{ color: fg, fontSize: 15, fontWeight: '600' }}>{label}</Text>
    </Pressable>
  );
}

export function EmptyState({ title, body, action }: { title: string; body: string; action?: React.ReactNode }) {
  const t = useTheme();
  return (
    <View style={{ alignItems: 'center', paddingVertical: space.xxl, paddingHorizontal: space.lg, gap: space.sm }}>
      <Heading style={{ textAlign: 'center' }}>{title}</Heading>
      <Body dim style={{ textAlign: 'center', maxWidth: 300 }}>{body}</Body>
      {action ? <View style={{ marginTop: space.md }}>{action}</View> : null}
    </View>
  );
}

export function ProgressBar({ fraction, color }: { fraction: number; color?: string }) {
  const t = useTheme();
  return (
    <View style={{ height: 6, borderRadius: 3, backgroundColor: t.surfaceAlt, overflow: 'hidden' }}>
      <View style={{ width: `${Math.max(0, Math.min(1, fraction)) * 100}%`, height: '100%', backgroundColor: color ?? t.accent }} />
    </View>
  );
}

/* ------------------------------- gauges --------------------------------- */

/**
 * Arc gauge. Used for both charge and health, deliberately with different
 * shapes — a filled arc for charge (a level) and a graduated ring for health
 * (a grade) — because users conflate the two constantly and identical dials
 * would make that worse.
 *
 * `band` [lo, hi] (same 0..1 scale as value) draws the qualified range as a
 * 30 %-opacity arc under the value arc (B1.5), so the dial never shows a
 * point where the figure is a range. ⚠️ THE OPAQUE VALUE ARC COVERS THE BAND
 * FROM lo UP TO THE VALUE, which is exactly the low side the settling terms
 * widen, so both band edges are ALSO drawn as radial ticks AFTER the value
 * arc: each end of the range stays visible whatever the value (B1.5 review).
 */
export function ArcGauge({
  value, size = 148, stroke = 12, color, track, label, sublabel, caption, band,
}: {
  value: number | null; size?: number; stroke?: number; color: string; track?: string;
  label: string; sublabel?: string; caption?: string; band?: [number, number];
}) {
  const t = useTheme();
  const r = (size - stroke) / 2;
  const cx = size / 2, cy = size / 2;
  const START = 135, SWEEP = 270;
  const frac = value == null ? 0 : Math.max(0, Math.min(1, value));
  const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
  const bandFr = band && Number.isFinite(band[0]) && Number.isFinite(band[1])
    ? [clamp01(Math.min(band[0], band[1])), clamp01(Math.max(band[0], band[1]))] as const : null;

  /** A radial tick across the stroke at fraction f of the sweep. */
  const tick = (f: number) => {
    const rad = ((START + SWEEP * f) * Math.PI) / 180;
    const r0 = r - stroke / 2 - 2, r1 = r + stroke / 2 + 2;
    return `M ${cx + r0 * Math.cos(rad)} ${cy + r0 * Math.sin(rad)} L ${cx + r1 * Math.cos(rad)} ${cy + r1 * Math.sin(rad)}`;
  };

  const arc = (from: number, to: number) => {
    const p = (deg: number) => {
      const rad = (deg * Math.PI) / 180;
      return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
    };
    const [x0, y0] = p(from), [x1, y1] = p(to);
    const large = to - from > 180 ? 1 : 0;
    return `M ${x0} ${y0} A ${r} ${r} 0 ${large} 1 ${x1} ${y1}`;
  };

  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <Svg width={size} height={size} style={{ position: 'absolute' }}>
        <Path d={arc(START, START + SWEEP)} stroke={track ?? t.surfaceAlt} strokeWidth={stroke} strokeLinecap="round" fill="none" />
        {bandFr && bandFr[1] - bandFr[0] > 0.001 ? (
          <Path testID="arc-band" d={arc(START + SWEEP * bandFr[0], START + SWEEP * bandFr[1])} stroke={color} strokeOpacity={0.3} strokeWidth={stroke} strokeLinecap="round" fill="none" />
        ) : null}
        {value != null && frac > 0.001 ? (
          <Path d={arc(START, START + SWEEP * frac)} stroke={color} strokeWidth={stroke} strokeLinecap="round" fill="none" />
        ) : null}
        {bandFr ? (
          <>
            <Path testID="arc-band-edge" d={tick(bandFr[0])} stroke={t.text} strokeWidth={2} strokeLinecap="round" fill="none" />
            <Path testID="arc-band-edge" d={tick(bandFr[1])} stroke={t.text} strokeWidth={2} strokeLinecap="round" fill="none" />
          </>
        ) : null}
      </Svg>
      <View style={{ alignItems: 'center' }}>
        <Text style={{ fontSize: 34, fontWeight: '700', color: t.text, fontVariant: ['tabular-nums'] }}>{label}</Text>
        {sublabel ? <Text style={[T.label, { color, marginTop: -2 }]}>{sublabel}</Text> : null}
        {caption ? <Text style={[T.caption, { color: t.textFaint, marginTop: 3, textAlign: 'center' }]}>{caption}</Text> : null}
      </View>
    </View>
  );
}

/** Compact inline health dot + label, for list rows. */
export function HealthDot({ color, size = 10 }: { color: string; size?: number }) {
  return <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color }} />;
}

/* ------------------------------ sparkline ------------------------------- */

export function Sparkline({
  values, width = 90, height = 28, color, fill = true,
}: { values: number[]; width?: number; height?: number; color: string; fill?: boolean }) {
  const t = useTheme();
  if (values.length < 2) return <View style={{ width, height }} />;
  const min = Math.min(...values), max = Math.max(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => [
    (i / (values.length - 1)) * width,
    height - ((v - min) / span) * (height - 2) - 1,
  ]);
  const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'} ${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
  const area = `${d} L ${width} ${height} L 0 ${height} Z`;
  const gid = `spark${Math.round(width)}${Math.round(height)}`;
  return (
    <Svg width={width} height={height}>
      {fill ? (
        <>
          <Defs>
            <LinearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={color} stopOpacity="0.28" />
              <Stop offset="1" stopColor={color} stopOpacity="0" />
            </LinearGradient>
          </Defs>
          <Path d={area} fill={`url(#${gid})`} />
        </>
      ) : null}
      <Path d={d} stroke={color} strokeWidth={1.8} fill="none" strokeLinejoin="round" strokeLinecap="round" />
    </Svg>
  );
}

/* -------------------------------- misc ---------------------------------- */

export function KeyValue({ k, v, color }: { k: string; v: string; color?: string }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 7 }}>
      {/* ⚠️ BOTH SIDES SHRINK, OR THE KEY COLLAPSES TO A SLIVER. Only the key
          had flexShrink, so Yoga took the ENTIRE deficit out of it: measured,
          "Trace resolution" against a 300pt value left the key 14pt wide and
          stacked to nine lines. Sharing the deficit gives 85pt / 230pt and two
          lines each. */}
      <Text style={[T.body, { color: t.textDim, flexShrink: 1 }]}>{k}</Text>
      <Text style={[T.body, { color: color ?? t.text, fontWeight: '600', fontVariant: ['tabular-nums'], marginLeft: space.md, flexShrink: 1, textAlign: 'right' }]}>{v}</Text>
    </View>
  );
}

export function Divider() {
  const t = useTheme();
  return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: t.border, marginVertical: space.sm }} />;
}

export function Screen({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  const t = useTheme();
  return <View style={[{ flex: 1, backgroundColor: t.bg }, style]}>{children}</View>;
}
