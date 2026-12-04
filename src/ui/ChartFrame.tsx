/**
 * The frame every chart sits in (E46 spec A.5, A.6, B.4): the title row, the plot's slot in its four states, the one
 * legend, and "About this chart". The plot, its readout and its gestures belong to the chart component.
 *
 * ⚠️ NO READOUT HERE. The touch readout is the chart's own `${testID}-selected` Text (readout="top"): a second copy in
 * the frame would be a second "latest" 300 pt from the gauge's figure.
 *
 * ⚠️ EMPTY AND FAILED FRAMES ARE SHORT: min(height, 120). Only `loading` keeps the full plot height, so nothing jumps
 * when the data arrives; a 920 x 280 grey block holding one sentence would be the second thing a visitor sees.
 */
import React, { useState } from 'react';
import { Text, View } from 'react-native';
import Svg, { Circle, Line, Rect } from 'react-native-svg';

import { Button, Caption, DetailsToggle, MAX_FONT_SCALE, Skeleton } from './components';
import { Glyph } from './icons';
import { MEASURE, useLayout } from './layout';
import { useContainerWidth } from './measure';
import { animateLayout } from './motion';
import { space, type as T, useTheme } from './theme';

export interface LegendItem { kind: 'line' | 'dot' | 'ring' | 'band' | 'dash'; color: string; label: string }

const SW = 18;
const SH = 12;

/** One swatch, drawn like the plot's own mark for it. */
function Swatch({ kind, color }: { kind: LegendItem['kind']; color: string }) {
  const t = useTheme();
  let mark: React.ReactNode;
  switch (kind) {
    case 'dot': mark = <Circle cx={SW / 2} cy={SH / 2} r={4} fill={color} />; break;
    case 'ring': mark = <Circle cx={SW / 2} cy={SH / 2} r={3.6} stroke={color} strokeWidth={1.6} fill="none" />; break;
    case 'band': mark = <Rect x={1} y={1} width={SW - 2} height={SH - 2} rx={2} fill={color} fillOpacity={Math.max(0.25, t.chartRibbon)} />; break;
    case 'dash': mark = <Line x1={1} y1={SH / 2} x2={SW - 1} y2={SH / 2} stroke={color} strokeWidth={1.6} strokeDasharray="4 3" />; break;
    default: mark = <Line x1={1} y1={SH / 2} x2={SW - 1} y2={SH / 2} stroke={color} strokeWidth={2} strokeLinecap="round" />;
  }
  return <Svg width={SW} height={SH}>{mark}</Svg>;
}

/**
 * The one legend: swatches drawn like the plot marks, words in textDim, wrapping. Hidden from VoiceOver: the chart's
 * own accessibilityLabel names its series (chartA11y.ts).
 */
export function ChartLegend({ items, testID }: { items: readonly LegendItem[]; testID?: string }) {
  const t = useTheme();
  if (!items.length) return null;
  return (
    <View testID={testID} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: space.lg, rowGap: space.xs }}>
      {items.map((it, i) => (
        <View key={`${it.kind}-${i}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '100%' }}>
          <Swatch kind={it.kind} color={it.color} />
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.caption, { color: t.textDim, flexShrink: 1 }]}>{it.label}</Text>
        </View>
      ))}
    </View>
  );
}

export type ChartState = 'loading' | 'ready' | 'empty' | 'failed';

/** The empty and failed frames are at most this tall (A.6). */
export const SHORT_FRAME_MAX = 120;

/**
 * Title row (title, ", unit", caption; from medium up the "About this chart" link at its trailing end), then the slot:
 * a Skeleton of `height` + loadingText while loading; an empty/failed frame of min(height, 120) with the hourglass/info
 * glyph (it grows past that only for large Dynamic Type, never clips), emptyText / failedText (capped at MEASURE) and [Try again] when onRetry; children(width) when ready. Then the
 * legend (ready only), then, on compact, the About link; `about` opens under the legend, capped at MEASURE.
 * The about toggle is `aboutTestID` (DetailsToggle's shape, so the screen tests' disclosure helper opens it).
 */
export function ChartFrame({
  testID, title, unit, caption, state, height, estimateWidth, loadingText, emptyText, failedText, onRetry, legend, about,
  aboutTestID, children,
}: {
  testID?: string; title: string; unit?: string; caption?: string;
  state: ChartState; height: number; estimateWidth: number;
  loadingText?: string; emptyText?: string; failedText?: string; onRetry?: () => void;
  legend?: readonly LegendItem[]; about?: React.ReactNode; aboutTestID?: string;
  children: (width: number) => React.ReactNode;
}) {
  const t = useTheme();
  const L = useLayout();
  const { width, onLayout } = useContainerWidth(estimateWidth);
  const [aboutOpen, setAboutOpen] = useState(false);
  const aboutInTitle = L.sizeClass !== 'compact';
  const aboutToggle = about != null ? (
    <DetailsToggle testID={aboutTestID} title="About this chart" color={t.link} open={aboutOpen}
      onPress={() => { animateLayout(); setAboutOpen((o) => !o); }} />
  ) : null;

  const short = Math.min(height, SHORT_FRAME_MAX);
  let slot: React.ReactNode;
  if (state === 'loading') {
    slot = (
      <View style={{ gap: space.xs }}>
        <Skeleton height={height} testID={testID ? `${testID}-skeleton` : undefined} />
        {loadingText ? <Caption>{loadingText}</Caption> : null}
      </View>
    );
  } else if (state === 'empty' || state === 'failed') {
    const failed = state === 'failed';
    const text = failed ? failedText : emptyText;
    slot = (
      <View testID={testID ? `${testID}-${state}` : undefined}
        style={{ minHeight: short, flexDirection: 'row', alignItems: 'flex-start', gap: space.sm, paddingVertical: space.sm }}>
        <View style={{ paddingTop: 2 }}><Glyph name={failed ? 'info' : 'hourglass'} color={t.textDim} /></View>
        <View style={{ flex: 1, minWidth: 0, maxWidth: MEASURE, gap: space.sm }}>
          {text ? <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.subhead, { color: t.textDim }]}>{text}</Text> : null}
          {onRetry ? <Button label="Try again" variant="secondary" size="compact" fullWidth={false} onPress={onRetry} /> : null}
        </View>
      </View>
    );
  } else {
    slot = children(width);
  }

  return (
    <View testID={testID} style={{ gap: space.sm }}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: space.md }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.heading, { color: t.text }]}>{unit ? `${title}, ${unit}` : title}</Text>
          {caption ? <Caption style={{ maxWidth: MEASURE }}>{caption}</Caption> : null}
        </View>
        {aboutInTitle && aboutToggle ? <View style={{ minHeight: 22, justifyContent: 'center' }}>{aboutToggle}</View> : null}
      </View>
      <View onLayout={onLayout}>{slot}</View>
      {state === 'ready' && legend?.length ? <ChartLegend items={legend} testID={testID ? `${testID}-legend` : undefined} /> : null}
      {!aboutInTitle && aboutToggle ? aboutToggle : null}
      {about != null && aboutOpen ? <View style={{ maxWidth: MEASURE, gap: space.xs }}>{about}</View> : null}
    </View>
  );
}
