import React from 'react';
import { Image, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { brand, useTheme } from './theme';

const MARK = require('../../assets/brand/mark.png');

/**
 * The Impulse Engineering wordmark, rebuilt as a single-colour lockup.
 *
 * The supplied artwork sets the waveform in brand green against near-black
 * text, which is two colours doing one job and forces the mark to fight the
 * text for attention. Here the whole lockup takes one colour — the mark is
 * tinted to match rather than being an inlaid accent — so it holds together at
 * small sizes, survives being placed on any background, and reads correctly in
 * dark mode where near-black text would disappear.
 *
 * The mark still stands in for the "m" in "Impulse", exactly as the original
 * does. Letter-spacing is tightened to match the grotesque in the artwork.
 */
export function Wordmark({
  size = 22,
  color,
  style,
  showEngineering = true,
}: {
  size?: number;
  color?: string;
  style?: StyleProp<ViewStyle>;
  showEngineering?: boolean;
}) {
  const t = useTheme();
  const tint = color ?? t.text;

  // Sized against the cap height rather than the x-height: the waveform is a
  // display glyph, and at x-height it reads as a stray caret between two
  // letters instead of as the mark.
  const markHeight = size * 0.74;
  const markWidth = markHeight * (600 / 430);

  const textStyle = {
    fontSize: size,
    fontWeight: '800' as const,
    color: tint,
    letterSpacing: -size * 0.035,
    includeFontPadding: false,
  };

  return (
    <View style={[{ flexDirection: 'row', alignItems: 'baseline' }, style]}>
      <Text style={textStyle}>I</Text>
      <Image
        source={MARK}
        style={{
          width: markWidth,
          height: markHeight,
          tintColor: tint,
          // Nudge onto the baseline so the waveform's feet line up with the
          // bottom of the surrounding letterforms.
          marginBottom: -size * 0.015,
          marginHorizontal: size * 0.008,
        }}
        resizeMode="contain"
      />
      <Text style={textStyle}>pulse{showEngineering ? ' Engineering' : ''}</Text>
    </View>
  );
}

/** The mark on its own, for tight spaces and loading states. */
export function Mark({ size = 28, color }: { size?: number; color?: string }) {
  const t = useTheme();
  return (
    <Image
      source={MARK}
      style={{ width: size * (600 / 430), height: size, tintColor: color ?? brand.green }}
      resizeMode="contain"
    />
  );
}
