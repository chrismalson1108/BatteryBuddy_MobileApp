import React, { useState } from 'react';
import {
  ActivityIndicator, Pressable, StyleSheet, Text, View, type StyleProp, type TextLayoutEventData, type NativeSyntheticEvent,
  type ViewStyle,
} from 'react-native';
import Svg, { Path, Defs, LinearGradient, Stop } from 'react-native-svg';

import type { BatteryStatus } from '../domain/batteryStatus';
import { Glyph, GLYPH_FOR_TONE, type GlyphName } from './icons';
import { contentStyle, MEASURE, useLayout, type ContentKind } from './layout';
import { animateLayout } from './motion';
import { radius, space, textOn, tintOf, toneOf, toneText, type as T, useTheme, type Theme, type Tone } from './theme';

/**
 * ⚠️ DYNAMIC TYPE STAYS ON, CAPPED INSIDE EVERY SHARED TEXT COMPONENT (E46 spec A.4.1): 1.3 on figures and gauges, 2.0
 * everywhere else. React 19 ignores defaultProps on function components, so there is no global default: a raw <Text>
 * has no cap, which is why screens use these.
 */
export const MAX_FONT_SCALE = 2;
export const MAX_FONT_SCALE_FIGURE = 1.3;

/* --------------------------------- text --------------------------------- */

export function Title({ children, style }: { children: React.ReactNode; style?: any }) {
  const t = useTheme();
  return <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.title, { color: t.text }, style]}>{children}</Text>;
}
export function Heading({ children, style, numberOfLines }: { children: React.ReactNode; style?: any; numberOfLines?: number }) {
  const t = useTheme();
  return <Text maxFontSizeMultiplier={MAX_FONT_SCALE} numberOfLines={numberOfLines} style={[T.heading, { color: t.text }, style]}>{children}</Text>;
}
export function Body({ children, dim, style }: { children: React.ReactNode; dim?: boolean; style?: any }) {
  const t = useTheme();
  return <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.body, { color: dim ? t.textDim : t.text }, style]}>{children}</Text>;
}
/** T.caption in t.textFaint. ⚠️ NEVER ON A TINT (textFaint on badTint is 4.27:1): use textDim there (StatusLine, Notice). */
export function Caption({ children, style, testID, numberOfLines }: { children: React.ReactNode; style?: any; testID?: string; numberOfLines?: number }) {
  const t = useTheme();
  return <Text maxFontSizeMultiplier={MAX_FONT_SCALE} testID={testID} numberOfLines={numberOfLines} style={[T.caption, { color: t.textFaint }, style]}>{children}</Text>;
}

/* -------------------------------- layout -------------------------------- */

/**
 * A card: L.cardPad and L.cardRadius, a hairline border in both modes and, in light mode only, a light shadow
 * (t.cardShadow). ⚠️ NO TONE BACKGROUND: the vehicle hero stays `surface` in every tone, and the only tinted surfaces are
 * Notice and the StatusLine strip (spec A.7: a whole tinted hero failed contrast for every caption in it).
 */
export function Card({ children, style, onPress, testID }: { children: React.ReactNode; style?: StyleProp<ViewStyle>; onPress?: () => void; testID?: string }) {
  const t = useTheme();
  const L = useLayout();
  const shadow: ViewStyle | null = t.cardShadow
    ? { shadowColor: t.cardShadow, shadowOpacity: 1, shadowRadius: 3, shadowOffset: { width: 0, height: 1 } } : null;
  const body = (
    <View testID={testID} style={[{ backgroundColor: t.surface, borderRadius: L.cardRadius, borderWidth: StyleSheet.hairlineWidth, borderColor: t.border, padding: L.cardPad }, shadow, style]}>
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
    // ⚠️ THE TITLE SHRINKS AND WRAPS, AND KEEPS A GAP TO ITS ACTION. At the largest text size "BATTERY AND MONITOR" took
    // the whole row and "Edit" was laid against it, read as one phrase (E46 QA defect 7).
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md, marginBottom: space.sm, marginTop: space.lg }}>
      <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.label, { color: t.textDim, textTransform: 'uppercase', letterSpacing: 0.7, flexShrink: 1 }]}>{title}</Text>
      {action}
    </View>
  );
}

/** A small chevron: right when closed, down when open. */
export function Chevron({ open, color, size = 12 }: { open?: boolean; color?: string; size?: number }) {
  const t = useTheme();
  return (
    <Svg width={size} height={size} viewBox="0 0 12 12">
      <Path d={open ? 'M2 4 L6 8 L10 4' : 'M4 2 L8 6 L4 10'} stroke={color ?? t.textFaint} strokeWidth={1.8} fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

/**
 * One section of a long screen, as a single row: its title, the one line worth knowing, and a chevron.
 * The caller renders the body under it only while open, so nothing is computed until someone asks for it.
 */
export function SectionRow({ testID, title, summary, summaryColor, open, onToggle }: {
  testID: string; title: string; summary?: string | null; summaryColor?: string; open: boolean; onToggle: () => void;
}) {
  const t = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      accessibilityLabel={summary ? `${title}, ${summary}` : title}
      onPress={() => { animateLayout(); onToggle(); }}
      style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
    >
      <View style={{
        flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 56,
        paddingHorizontal: space.lg, paddingVertical: space.md,
        backgroundColor: t.surface, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: t.border,
      }}>
        <View style={{ flex: 1 }}>
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.heading, { color: t.text, fontSize: 16 }]}>{title}</Text>
          {/* ⚠️ NO numberOfLines: the summary wraps. Capped at 2 it cut "Rename, replace the battery or monitor, or
              archive" to "...or arch..." at the largest text size (QA pass 2), and a closed row's line is the one thing
              worth knowing about the section - sometimes its bad news (A.2.3). */}
          {summary ? <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.caption, { color: summaryColor ?? t.textDim, marginTop: 2 }]}>{summary}</Text> : null}
        </View>
        <Chevron open={open} />
      </View>
    </Pressable>
  );
}

/** The inline "Details" control: a chevron and a word, inside a card. */
export function DetailsToggle({ testID, title, open, onPress, color }: {
  testID?: string; title: string; open: boolean; onPress: () => void; color?: string;
}) {
  const t = useTheme();
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityState={{ expanded: open }} hitSlop={space.lg} onPress={onPress}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.label, { color: color ?? t.textDim }]}>{title}</Text>
        <Chevron open={open} color={color ?? t.textDim} size={10} />
      </View>
    </Pressable>
  );
}

/** Text a reader can ask for: a chart's explanation, a caveat. Closed until tapped. */
export function MoreText({ testID, title = 'About this chart', color, style, children }: {
  testID?: string; title?: string; color?: string; style?: StyleProp<ViewStyle>; children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <View style={style}>
      <DetailsToggle testID={testID} title={title} color={color} open={open} onPress={() => { animateLayout(); setOpen((o) => !o); }} />
      {open ? <View style={{ marginTop: space.xs, maxWidth: MEASURE }}>{children}</View> : null}
    </View>
  );
}

/* -------------------------------- pieces -------------------------------- */

/**
 * A short verdict word. `color` is the fill the existing helper chose (chargeColor, healthColor, t.watch ...): the label
 * is in that verdict's TEXT shade (textOn) on its tint, so the helper still decides and only the shade changes.
 * ⚠️ THE color PROP STAYS: screen tests read it (tripsLayout.screens, partlyRecorded.screens). `tone` is for callers
 * with a tone and no fill. Up to two lines: 999 radius on one line, 10 on two, so a wrapped label reads as a tag.
 */
export function Pill({ label, color, tone, filled = true, testID }: { label: string; color?: string; tone?: Tone; filled?: boolean; testID?: string }) {
  const t = useTheme();
  const [lines, setLines] = useState(1);
  const k: Tone = color != null ? toneOf(t, color) : tone ?? 'neutral';
  const fg = color != null ? textOn(t, color) : toneText(t, k);
  const onTextLayout = (e: NativeSyntheticEvent<TextLayoutEventData>) => {
    const n = e?.nativeEvent?.lines?.length ?? 1;
    setLines((cur) => (cur === n ? cur : n));
  };
  return (
    <View testID={testID} style={{
      paddingHorizontal: 10, paddingVertical: 4, borderRadius: lines > 1 ? 10 : radius.pill,
      backgroundColor: filled ? tintOf(t, k) : 'transparent',
      borderWidth: filled ? 0 : 1, borderColor: fg,
    }}>
      <Text maxFontSizeMultiplier={MAX_FONT_SCALE} numberOfLines={2} onTextLayout={onTextLayout} style={[T.label, { color: fg }]}>{label}</Text>
    </View>
  );
}

/**
 * A label over a figure, its unit and a hint. `prefix` is a qualifier read before the figure, small, on its line:
 * the drive screen's "about 2.5 mi" (E37), so the word that qualifies the number is read with it, not after it.
 */
export function Stat({ label, value, unit, color, hint, prefix, size = 22 }: {
  label: string; value: string; unit?: string; color?: string; hint?: string; prefix?: string;
  /** The figure's size; the live tiles pass L.type.figure from medium up. */
  size?: number;
}) {
  const t = useTheme();
  // ⚠️ minWidth 72, not 84 (E46 B.3): three Stats need 3 x 72 + 2 x 12 = 240 <= 256, the inner width of a 320-pt window.
  // A row of them is laid out by the caller with flexWrap, so Dynamic Type wraps a Stat instead of clipping it.
  return (
    <View style={{ flex: 1, minWidth: 72 }}>
      <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.caption, { color: t.textFaint, marginBottom: 2 }]}>{label}</Text>
      {/* ⚠️ THE NUMBER SHRINKS ITS GLYPHS RATHER THAN SPILLING INTO THE NEXT
          COLUMN. Three Stats on a 16e get 98pt columns with a 16pt gap, and a
          four-decimal current like "-100.2453 A" needs 121pt — it paints over
          the neighbouring Stat. Wrapping a tabular number is worse than
          scaling it, so this is the one place adjustsFontSizeToFit is right.
          maxFontSizeMultiplier bounds Dynamic Type here only: the theme is
          deliberately built for outdoor, older-driver use and must keep
          scaling everywhere else. */}
      {/* ⚠️ THE ROW WRAPS, SO THE NUMBER IS NEVER SQUEEZED TO NOTHING. The prefix and the unit do not shrink; at the
          largest text size "about" and "mi" took the whole width and the number between them shrank to zero width:
          "Distance about mi" (E46 QA defect 3). Wrapping moves the unit (or the number) to the next line instead, and a
          number wider than the line alone still scales its glyphs, as below. */}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline' }}>
        {prefix ? <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.caption, { color: t.textDim, marginRight: 4, flexShrink: 0 }]}>{prefix}</Text> : null}
        <Text
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.7}
          maxFontSizeMultiplier={MAX_FONT_SCALE_FIGURE}
          style={{ fontSize: size, fontWeight: '700', color: color ?? t.text, fontVariant: ['tabular-nums'], flexShrink: 1 }}
        >{value}</Text>
        {unit ? <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.caption, { color: t.textDim, marginLeft: 3, flexShrink: 0 }]}>{unit}</Text> : null}
      </View>
      {hint ? <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.caption, { color: t.textFaint, marginTop: 1 }]}>{hint}</Text> : null}
    </View>
  );
}

export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost' | 'link';

/**
 * A button. primary: the green fill with t.onAccent (dark) words; danger: t.dangerFill / t.onDanger; secondary: surfaceAlt;
 * ghost: a hairline outline; link: no fill or border, t.link words at 600 (with a chevron when it navigates), never
 * the healthy green, so a link under a red status does not read as "fine". At least 44 pt tall, except size
 * 'compact' (36 pt with a 4-pt hitSlop). fullWidth (default) stretches as before; false sizes to the words, up to 360.
 */
export function Button({
  label, onPress, variant = 'primary', disabled, loading, style, testID, size = 'regular', fullWidth = true, chevron,
  accessibilityLabel,
}: {
  label: string; onPress: () => void; variant?: ButtonVariant;
  disabled?: boolean; loading?: boolean; style?: StyleProp<ViewStyle>; testID?: string;
  size?: 'regular' | 'compact'; fullWidth?: boolean;
  /** A link that opens another screen ends in a chevron. */
  chevron?: boolean;
  accessibilityLabel?: string;
}) {
  const t = useTheme();
  const bg = variant === 'primary' ? t.accent : variant === 'danger' ? t.dangerFill : variant === 'secondary' ? t.surfaceAlt : 'transparent';
  const fg = variant === 'primary' ? t.onAccent : variant === 'danger' ? t.onDanger : variant === 'link' ? t.link : t.text;
  const compact = size === 'compact';
  const link = variant === 'link';
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      disabled={disabled || loading}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      hitSlop={compact ? 4 : undefined}
      style={({ pressed }) => [{
        backgroundColor: bg, borderRadius: radius.md,
        paddingVertical: compact ? 6 : link ? 8 : 13, paddingHorizontal: link ? 0 : compact ? space.md : space.lg,
        minHeight: compact ? 36 : 44,
        alignItems: 'center', justifyContent: link ? 'flex-start' : 'center', flexDirection: 'row', gap: link ? 6 : 8,
        opacity: disabled ? 0.4 : pressed ? 0.8 : 1,
        borderWidth: variant === 'ghost' ? StyleSheet.hairlineWidth : 0, borderColor: t.border,
      }, fullWidth ? null : { alignSelf: 'flex-start', maxWidth: 360 }, style]}
    >
      {loading ? <ActivityIndicator size="small" color={fg} /> : null}
      <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: fg, fontSize: 16, lineHeight: 22, fontWeight: '600' }}>{label}</Text>
      {link && chevron ? <Chevron color={fg} size={11} /> : null}
    </Pressable>
  );
}

export function EmptyState({ title, body, action }: { title: string; body: string; action?: React.ReactNode }) {
  const t = useTheme();
  return (
    <View style={{ alignItems: 'center', paddingVertical: space.xxl, paddingHorizontal: space.lg, gap: space.sm }}>
      <Heading style={{ textAlign: 'center' }}>{title}</Heading>
      <Body dim style={{ textAlign: 'center', maxWidth: 440 }}>{body}</Body>
      {action ? <View style={{ marginTop: space.md }}>{action}</View> : null}
    </View>
  );
}

export function ProgressBar({ fraction, color, height = 6 }: { fraction: number; color?: string; height?: number }) {
  const t = useTheme();
  return (
    <View style={{ height, borderRadius: height / 2, backgroundColor: t.surfaceAlt, overflow: 'hidden' }}>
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
  value, size = 148, stroke = 12, color, track, label, sublabel, caption, band, showBandEdges = true, testID, accessibilityLabel,
}: {
  value: number | null; size?: number; stroke?: number; color: string; track?: string;
  label: string; sublabel?: string; caption?: string; band?: [number, number];
  /** The radial ticks at each end of the band. Off where the range is a tap away rather than on the dial. */
  showBandEdges?: boolean;
  testID?: string;
  /** When given, the gauge is one accessible element read with this label. */
  accessibilityLabel?: string;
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

  // ⚠️ THE CAPTION GOES UNDER THE RING, NEVER INSIDE IT. It used to sit in the ring's fixed-size box with no width:
  // "Rough, as of 15 min ago" is wider than the hole, so it painted across the arc (Chris, 2026-11-04).
  return (
    <View testID={testID} accessible={accessibilityLabel != null ? true : undefined} accessibilityLabel={accessibilityLabel}
      style={{ width: size, alignItems: 'center' }}>
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <Svg width={size} height={size} style={{ position: 'absolute' }}>
        <Path d={arc(START, START + SWEEP)} stroke={track ?? t.surfaceAlt} strokeWidth={stroke} strokeLinecap="round" fill="none" />
        {bandFr && bandFr[1] - bandFr[0] > 0.001 ? (
          <Path testID="arc-band" d={arc(START + SWEEP * bandFr[0], START + SWEEP * bandFr[1])} stroke={color} strokeOpacity={0.3} strokeWidth={stroke} strokeLinecap="round" fill="none" />
        ) : null}
        {value != null && frac > 0.001 ? (
          <Path d={arc(START, START + SWEEP * frac)} stroke={color} strokeWidth={stroke} strokeLinecap="round" fill="none" />
        ) : null}
        {bandFr && showBandEdges ? (
          <>
            <Path testID="arc-band-edge" d={tick(bandFr[0])} stroke={t.text} strokeWidth={2} strokeLinecap="round" fill="none" />
            <Path testID="arc-band-edge" d={tick(bandFr[1])} stroke={t.text} strokeWidth={2} strokeLinecap="round" fill="none" />
          </>
        ) : null}
      </Svg>
      <View style={{ alignItems: 'center', width: gaugeLabelWidth(size, stroke) }}>
        <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6} maxFontSizeMultiplier={1.2}
          style={{ fontSize: Math.round(size * 0.24), fontWeight: '700', color: t.text, fontVariant: ['tabular-nums'] }}>{label}</Text>
        {sublabel ? <Text numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_SCALE_FIGURE} style={[T.label, { color, marginTop: -2 }]}>{sublabel}</Text> : null}
      </View>
    </View>
    {caption ? <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.caption, { color: t.textFaint, marginTop: 3, textAlign: 'center' }]}>{caption}</Text> : null}
    </View>
  );
}

/**
 * The width the gauge's number may take: the ring's hole less a clearance on each side, at the height of the number's
 * cap line, not at its centre. ⚠️ The box used to be the hole's full width at the centre less 8 pt (size - 2*stroke - 8),
 * so at the largest text size "100%" scaled to touch the ring (E46 QA defect 6): the hole is narrower at the top and
 * bottom of the glyphs. The figure shrinks to fit this box (adjustsFontSizeToFit), it never grows past it.
 */
export function gaugeLabelWidth(size: number, stroke: number): number {
  const hole = size / 2 - stroke;                           // the hole's radius
  const halfCap = 0.36 * Math.round(size * 0.24) * 1.2;     // half the cap height of the number at its 1.2 cap
  const clearance = Math.max(8, stroke * 0.75);              // white space between the glyphs and the ring
  const half = Math.sqrt(Math.max(0, hole * hole - halfCap * halfCap)) - clearance;
  return Math.max(0, Math.floor(2 * half));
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

/**
 * A label and its value on one row. `fixedKey`: the label keeps its full width and only the value wraps - for a
 * one-word label beside a value that can run long (the drive's Started card: "Start" against "the crank of Nov 10,
 * 3:50 PM, partly recorded - no dip measured" shrank by its share of the deficit and broke as "Star / t"). Leave
 * it off for a long label, which must share the deficit (below).
 */
export function KeyValue({ k, v, color, fixedKey }: { k: string; v: string; color?: string; fixedKey?: boolean }) {
  const t = useTheme();
  // ⚠️ A FIGURE AND ITS UNIT NEVER SPLIT: "640 A" broke as "640 / A" at the largest text size (E46 QA defect 7), because
  // the value shared the deficit with a long key. A short value that is one figure and a unit of up to 3 letters keeps
  // its width, and the key wraps instead. Any other value still shares the deficit (below).
  const wholeValue = isFigureWithUnit(v);
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 7 }}>
      {/* ⚠️ BOTH SIDES SHRINK, OR THE KEY COLLAPSES TO A SLIVER. Only the key
          had flexShrink, so Yoga took the ENTIRE deficit out of it: measured,
          "Trace resolution" against a 300pt value left the key 14pt wide and
          stacked to nine lines. Sharing the deficit gives 85pt / 230pt and two
          lines each. A short key that must not break at all opts out (fixedKey). */}
      <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.subhead, { color: t.textDim, flexShrink: fixedKey ? 0 : 1 }]}>{k}</Text>
      <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.subhead, { color: color ?? t.text, fontWeight: '600', fontVariant: ['tabular-nums'], marginLeft: space.md, flexShrink: wholeValue ? 0 : 1, textAlign: 'right' }]}>{v}</Text>
    </View>
  );
}

/** "640 A", "50 Ah", "12.61 V", "-420 mA": one figure and a unit of up to three letters, at most 10 characters. */
export function isFigureWithUnit(v: string): boolean {
  return v.length <= 10 && /^[-−+~≈±]?\d[\d.,]* [A-Za-zΩ°%]{1,3}$/.test(v);
}

export function Divider() {
  const t = useTheme();
  return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: t.border, marginVertical: space.sm }} />;
}

export function Screen({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  const t = useTheme();
  return <View style={[{ flex: 1, backgroundColor: t.bg }, style]}>{children}</View>;
}

/* ------------------------------------------------------- E46 layout pieces */

/** A centred content column inside a non-scrolling parent (contentStyle is for scroll containers; the same width rule). */
export function ContentColumn({ kind, children, style, testID }: {
  kind: ContentKind; children: React.ReactNode; style?: StyleProp<ViewStyle>; testID?: string;
}) {
  const L = useLayout();
  return <View testID={testID} style={[contentStyle(L, kind), style]}>{children}</View>;
}

/**
 * Two independent column stacks at L.twoColumn (or from medium up with when='medium'); otherwise one stack, left then
 * right. For heterogeneous sections only: lists of like items are row-major grids (GridRows, FlatList numColumns).
 *
 * ⚠️ ALWAYS THE SAME ELEMENT TREE: an outer View with exactly two child Views. Only styles (the direction and the
 * children's flex) and the outer testID change, so crossing a breakpoint never remounts what is inside: an open "About
 * this chart", a running recovery, the live 60-s buffer survive a resize across 900. `splitTestID` is the outer View's
 * testID only while side by side. VoiceOver reads the whole left column, then the right.
 */
export function Columns({ left, right, when = 'expanded', gap, testID, splitTestID }: {
  left: React.ReactNode; right: React.ReactNode; when?: 'medium' | 'expanded';
  gap?: number; testID?: string; splitTestID?: string;
}) {
  const L = useLayout();
  const side = when === 'medium' ? L.sizeClass !== 'compact' : L.twoColumn;
  const g = gap ?? L.gap;
  return (
    <View testID={side && splitTestID ? splitTestID : testID}
      style={side ? { flexDirection: 'row', alignItems: 'flex-start', gap: g } : { flexDirection: 'column', gap: g }}>
      <View style={side ? { flex: 1, minWidth: 0, gap: g } : { gap: g }}>{left}</View>
      <View style={side ? { flex: 1, minWidth: 0, gap: g } : { gap: g }}>{right}</View>
    </View>
  );
}

/**
 * A row-major grid for lists of like items that are not a FlatList (the Drives day groups): the children, in order,
 * chunked into rows of `columns` equal-width cells (the last row padded with empty cells, so its cards keep the same
 * width). One column renders a plain stack. VoiceOver order stays the children's order.
 */
export function GridRows({ columns, gap, children, rowTestID }: {
  columns: number; gap: number; children: React.ReactNode[]; rowTestID?: string;
}) {
  const items = React.Children.toArray(children);
  const n = Math.max(1, Math.floor(columns));
  if (n === 1) return <View style={{ gap }}>{items}</View>;
  const rows: React.ReactNode[][] = [];
  for (let i = 0; i < items.length; i += n) rows.push(items.slice(i, i + n));
  return (
    <View style={{ gap }}>
      {rows.map((row, r) => (
        <View key={`row-${r}`} testID={rowTestID} style={{ flexDirection: 'row', alignItems: 'stretch', gap }}>
          {Array.from({ length: n }, (_, c) => (
            <View key={c < row.length ? `cell-${(row[c] as { key?: React.Key }).key ?? c}` : `pad-${c}`} style={{ flex: 1, minWidth: 0 }}>
              {c < row.length ? row[c] : null}
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

/** A titled group: SectionHeader (uppercase label, optional action), then its children with L.gap between them. */
export function Section({ title, action, testID, children }: {
  title: string; action?: React.ReactNode; testID?: string; children: React.ReactNode;
}) {
  const L = useLayout();
  return (
    <View testID={testID}>
      <SectionHeader title={title} action={action} />
      <View style={{ gap: L.gap }}>{children}</View>
    </View>
  );
}

/** "Status: Battery looks healthy. Well charged. Updated 6 min ago." Each part ends as a sentence, so VoiceOver pauses. */
function statusSpoken(headline: string, detail: string | null | undefined, updated: string | null | undefined): string {
  const sentence = (x: string) => (/[.!?]$/.test(x) ? x : `${x}.`);
  return `Status: ${[headline, detail, updated].filter((x): x is string => !!x && !!x.trim()).map((x) => sentence(x.trim())).join(' ')}`;
}

/**
 * The status line (spec A.7). size 'card': a 17/600 headline and a caption detail (the fleet card); 'hero': the headline
 * at L.type.status (the vehicle hero). The headline is in the tone's TEXT shade; the glyph is status.glyph, explicit
 * (A.4.4: the octagon is a firm verdict, the triangle "check", whatever the tone).
 *
 * `tinted` (the hero, bad and watch only): an inset strip, tintOf(tone), radius 12, padding 12. ⚠️ ON THE TINT THE
 * DETAIL AND THE AGE ARE textDim, NEVER Caption/textFaint (4.27:1 on badTint, 3.92:1 on dark watchTint). A good or
 * neutral status is never tinted, whatever is passed: the strip says "look here", and green does not need to.
 * The detail is capped at MEASURE. One accessible element: "Status: {headline}. {detail}. {updated}."
 */
export function StatusLine({ status, size, tinted, updatedText, testID = 'status-line' }: {
  status: BatteryStatus; size: 'card' | 'hero'; tinted?: boolean; updatedText?: string | null; testID?: string;
}) {
  const t = useTheme();
  const L = useLayout();
  const strip = !!tinted && (status.tone === 'bad' || status.tone === 'watch');
  const fg = toneText(t, status.tone);
  const quiet = strip ? t.textDim : size === 'hero' ? t.textDim : t.textFaint;
  const hero = size === 'hero';
  const headStyle = hero
    ? { fontSize: L.type.status, lineHeight: Math.round(L.type.status * 1.25), fontWeight: '700' as const }
    : { fontSize: 17, lineHeight: 22, fontWeight: '600' as const };
  return (
    <View
      testID={testID}
      accessible
      accessibilityLabel={statusSpoken(status.headline, status.detail, updatedText)}
      style={[{ flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
        strip ? { backgroundColor: tintOf(t, status.tone), borderRadius: radius.md, padding: space.md } : null]}
    >
      <View style={{ paddingTop: hero ? Math.max(0, Math.round((headStyle.lineHeight - 20) / 2)) : 2 }}>
        <Glyph name={status.glyph} color={fg} size={hero ? 20 : 18} testID={`${testID}-glyph`} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text testID={`${testID}-headline`} maxFontSizeMultiplier={MAX_FONT_SCALE} style={[headStyle, { color: fg }]}>{status.headline}</Text>
        {status.detail ? (
          <Text testID={`${testID}-detail`} maxFontSizeMultiplier={MAX_FONT_SCALE}
            style={[hero ? T.body : T.caption, { color: quiet, marginTop: 2, maxWidth: MEASURE }]}>{status.detail}</Text>
        ) : null}
        {updatedText ? (
          <Text testID={`${testID}-updated`} maxFontSizeMultiplier={MAX_FONT_SCALE}
            style={[T.caption, { color: quiet, marginTop: 2 }]}>{updatedText}</Text>
        ) : null}
      </View>
    </View>
  );
}

/**
 * The inline disclosure: a 44-pt toggle ("How sure is this?", "About this chart", "Details") and its body, capped at
 * MEASURE. Controlled when `open` is given, else it owns its state from `defaultOpen`. The Pressable carries testID,
 * accessibilityRole="button" and accessibilityState={{ expanded }}: the shape test-utils/vehicleDisclosures.ts opens.
 * ⚠️ NAME ITS testID `<screen>-<thing>-toggle`, or no screen test ever opens it and a "never prints X" assertion behind
 * it passes on a collapsed screen.
 */
export function Disclosure({ testID, title, open, defaultOpen = false, onToggle, color, align = 'start', children }: {
  testID: string; title: string; open?: boolean; defaultOpen?: boolean; onToggle?: (open: boolean) => void;
  color?: string; align?: 'start' | 'center'; children: React.ReactNode;
}) {
  const t = useTheme();
  const [own, setOwn] = useState(defaultOpen);
  const isOpen = open ?? own;
  const fg = color ?? t.link;
  const toggle = () => {
    animateLayout();
    const next = !isOpen;
    if (open == null) setOwn(next);
    onToggle?.(next);
  };
  return (
    <View>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityState={{ expanded: isOpen }}
        onPress={toggle}
        style={({ pressed }) => ({
          minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6,
          alignSelf: align === 'center' ? 'center' : 'flex-start', opacity: pressed ? 0.7 : 1,
        })}
      >
        <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.label, { color: fg, fontSize: 15, lineHeight: 20 }]}>{title}</Text>
        <Chevron open={isOpen} color={fg} size={11} />
      </Pressable>
      {isOpen ? <View style={{ maxWidth: MEASURE, gap: space.xs }}>{children}</View> : null}
    </View>
  );
}

/**
 * A tone banner (replaces the hand-built banners and the string-concatenated tints): the glyph (explicit, else
 * GLYPH_FOR_TONE[tone]) and title in the tone's text shade on its tint, the body in textDim (never textFaint on a tint),
 * capped at MEASURE, then an optional action.
 */
export function Notice({ tone, title, glyph, children, action, testID }: {
  tone: Tone; title: string; glyph?: GlyphName; children?: React.ReactNode; action?: React.ReactNode; testID?: string;
}) {
  const t = useTheme();
  const fg = toneText(t, tone);
  return (
    <View testID={testID} style={{ backgroundColor: tintOf(t, tone), borderRadius: radius.md, padding: space.md, flexDirection: 'row', gap: space.sm }}>
      <View style={{ paddingTop: 1 }}><Glyph name={glyph ?? GLYPH_FOR_TONE[tone]} color={fg} /></View>
      <View style={{ flex: 1, minWidth: 0, gap: space.xs }}>
        <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.label, { color: fg, fontSize: 15, lineHeight: 20 }]}>{title}</Text>
        {children == null ? null : typeof children === 'string' || typeof children === 'number' ? (
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.subhead, { color: t.textDim, maxWidth: MEASURE }]}>{children}</Text>
        ) : <View style={{ maxWidth: MEASURE }}>{children}</View>}
        {action ? <View style={{ marginTop: space.xs }}>{action}</View> : null}
      </View>
    </View>
  );
}

/**
 * Single-choice chips: 44 pt effective height (36 drawn, a 4-pt hitSlop above and below). Selected = goodTint fill,
 * goodText label and a 1-pt goodText border. Each chip's testID is `${testID}-${value}`, role radio, state selected.
 */
export function ChoiceChips<V extends string | number>({ options, value, onChange, testID, accessibilityLabel, wrap = true }: {
  options: readonly { value: V; label: string }[]; value: V | null; onChange: (v: V) => void;
  testID?: string; accessibilityLabel: string; wrap?: boolean;
}) {
  const t = useTheme();
  return (
    <View testID={testID} accessibilityRole="radiogroup" accessibilityLabel={accessibilityLabel}
      style={{ flexDirection: 'row', flexWrap: wrap ? 'wrap' : 'nowrap', gap: space.sm }}>
      {options.map((o) => {
        const selected = o.value === value;
        return (
          <Pressable
            key={String(o.value)}
            testID={testID ? `${testID}-${o.value}` : undefined}
            accessibilityRole="radio"
            accessibilityState={{ selected }}
            accessibilityLabel={o.label}
            hitSlop={{ top: 4, bottom: 4 }}
            onPress={() => onChange(o.value)}
            style={({ pressed }) => ({
              minHeight: 36, paddingHorizontal: space.md, justifyContent: 'center', borderRadius: 10,
              backgroundColor: selected ? t.goodTint : t.surfaceAlt,
              borderWidth: 1, borderColor: selected ? t.goodText : t.border,
              opacity: pressed ? 0.75 : 1,
            })}
          >
            <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.label, { color: selected ? t.goodText : t.text, fontSize: 15, lineHeight: 20 }]}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** A static placeholder block (surfaceAlt, radius 8): no shimmer, no spinner. Hidden from VoiceOver. */
export function Skeleton({ height, width = '100%', testID }: { height: number; width?: number | `${number}%`; testID?: string }) {
  const t = useTheme();
  return (
    <View testID={testID} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={{ height, width, borderRadius: radius.sm, backgroundColor: t.surfaceAlt }} />
  );
}
