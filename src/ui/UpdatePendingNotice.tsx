/**
 * "An update is ready. Close and reopen BatteryBuddy to finish updating." (OPEN_WORK E46)
 *
 * Shown only while expo-updates reports a downloaded update waiting for the next launch (lib/versionInfo
 * useUpdatePending). It matters most on the login screen: a fresh install runs the code built into the binary for
 * its whole first session, and signing in then restores the account with that older code's rules.
 *
 * Mounted on the login screen and in Settings > About. NOT at the root layout: a banner above the navigator would
 * sit under the status bar or push every screen's header down, and that cannot be checked without a device here.
 * Exported for the UI track to place.
 */
import React from 'react';
import { View } from 'react-native';

import { useUpdatePending } from '../lib/versionInfo';
import { Body } from './components';
import { radius, space, useTheme } from './theme';

export const UPDATE_PENDING_TEXT = 'An update is ready. Close and reopen BatteryBuddy to finish updating.';

export function UpdatePendingNotice({ style }: { style?: object }) {
  const t = useTheme();
  const pending = useUpdatePending();
  if (!pending) return null;
  return (
    <View
      testID="update-pending-notice"
      accessibilityRole="alert"
      style={[{
        padding: space.md, borderRadius: radius.md, borderWidth: 1,
        borderColor: t.accent + '60', backgroundColor: t.accent + '18',
      }, style]}
    >
      <Body>{UPDATE_PENDING_TEXT}</Body>
    </View>
  );
}
