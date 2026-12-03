/**
 * The hero's connection row (E46 spec A.8.2): a chip, at most one named button, and a plain second line.
 *
 * ⚠️ THE ROW IS NOT A BUTTON, IN ANY STATE. The banner it replaces disconnected on a tap of "Live" (it was one big
 * Pressable), so anyone touching the status at the booth ended the live link. The chip is text
 * (accessibilityRole "text"); Disconnect lives in Battery and monitor and asks first.
 *
 * ⚠️ "LOOKING FOR THE MONITOR" IS GREY, NOT AMBER. The monitor takes one Bluetooth central at a time, so the device that
 * does not hold the link sees this all day, and it is not a fault.
 */
import React from 'react';
import { Animated, Text, View } from 'react-native';

import { Button, Caption, MAX_FONT_SCALE } from '../components';
import { usePulse } from '../motion';
import { space, type as T, useTheme } from '../theme';
import type { ConnectionAction, ConnectionWords } from './connectionWords';

export function ConnectionRow({ words, onAction, lastRestart, testID = 'vehicle-connection' }: {
  words: ConnectionWords;
  onAction: (action: Exclude<ConnectionAction, null>) => void;
  /** A reported fault reset cause, shown while looking for the monitor; null otherwise. */
  lastRestart: string | null;
  testID?: string;
}) {
  const t = useTheme();
  const live = words.kind === 'live';
  const pulse = usePulse(live);
  const fg = live ? t.goodText : t.unknownText;
  const bg = live ? t.goodTint : t.unknownTint;
  const action = words.action;
  return (
    <View testID={testID} style={{ gap: space.xs }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: space.sm }}>
        <View testID={`${testID}-chip`} accessible accessibilityRole="text" accessibilityLabel={words.chip}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: bg, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 }}>
          <Animated.View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: fg, opacity: live ? pulse : 1 }} />
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.label, { color: fg }]}>{words.chip}</Text>
        </View>
        {action && words.actionLabel ? (
          <Button testID={`${testID}-action`} label={words.actionLabel} variant={action === 'stop' ? 'ghost' : 'secondary'}
            fullWidth={false} onPress={() => onAction(action)}
            accessibilityLabel={action === 'stop' ? 'Stop looking for the monitor' : undefined} />
        ) : null}
      </View>
      {words.line ? <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={[T.caption, { color: t.textDim }]}>{words.line}</Text> : null}
      {lastRestart && words.kind === 'reconnecting' ? <Caption style={{ color: t.watchText }}>{lastRestart}</Caption> : null}
    </View>
  );
}
