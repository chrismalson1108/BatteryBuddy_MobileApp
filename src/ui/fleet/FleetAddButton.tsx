/**
 * The "+" in the My vehicles header (E46 spec A.2.1, A.8.1): opens Add a monitor. 44 pt, labelled for VoiceOver.
 */
import React from 'react';
import { Pressable } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { useRouter } from '../nav';
import { space } from '../theme';

export function FleetAddButton({ color }: { color: string }) {
  const router = useRouter();
  return (
    <Pressable testID="fleet-add-monitor-header" accessibilityRole="button" accessibilityLabel="Add a monitor"
      onPress={() => router.push('/connect')} hitSlop={8}
      style={({ pressed }) => ({ width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginRight: space.sm, opacity: pressed ? 0.6 : 1 })}>
      <Svg width={22} height={22} viewBox="0 0 22 22">
        <Path d="M11 3 V19 M3 11 H19" stroke={color} strokeWidth={2.2} strokeLinecap="round" fill="none" />
      </Svg>
    </Pressable>
  );
}
