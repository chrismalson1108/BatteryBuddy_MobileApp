/**
 * The My vehicles attention banner (E46 spec A.8.1, A.9 row 28): how many vehicles have an open warn or critical alert,
 * from attentionCounts over the store's open alerts (active vehicles, one row per vehicle and kind). Hidden at 0, so an
 * info alert alone shows nothing (it read "0 things to watch"). One button: "Review ›" opens Alerts.
 *
 * A calm row on the tone's tint, not a warning card: the glyph and the words carry it (octagon for "needs attention
 * now", triangle for "check soon"), and the words are the tone's TEXT shade, which passes 4.5:1 on its tint.
 */
import React from 'react';
import { Pressable, Text, View } from 'react-native';

import { Chevron, MAX_FONT_SCALE } from '../components';
import { Glyph } from '../icons';
import { radius, space, tintOf, toneText, type as T, useTheme } from '../theme';
import { attentionBannerWords } from './VehicleCard';

export function AttentionBanner({ counts, onPress }: {
  counts: { criticalVehicles: number; warnVehicles: number };
  onPress: () => void;
}) {
  const t = useTheme();
  const words = attentionBannerWords(counts);
  if (!words) return null;
  const tone = words.critical ? 'bad' : 'watch';
  const fg = toneText(t, tone);
  return (
    <Pressable testID="home-alert-banner" accessibilityRole="button" accessibilityLabel={`${words.text}. Review`}
      accessibilityHint="Opens Alerts" onPress={onPress}
      style={({ pressed }) => ({ opacity: pressed ? 0.75 : 1 })}>
      <View style={{
        flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 44,
        paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.md, backgroundColor: tintOf(t, tone),
      }}>
        <Glyph name={words.critical ? 'octagon' : 'triangle'} color={fg} testID="home-alert-banner-glyph" />
        <Text testID="home-alert-banner-text" maxFontSizeMultiplier={MAX_FONT_SCALE}
          style={[T.label, { color: fg, fontSize: 15, lineHeight: 20, flex: 1 }]}>{words.text}</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.label, { color: t.text, fontSize: 15, lineHeight: 20 }]}>Review</Text>
          <Chevron color={t.text} size={11} />
        </View>
      </View>
    </Pressable>
  );
}
