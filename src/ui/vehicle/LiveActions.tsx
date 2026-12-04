/**
 * The actions while this device holds the monitor's link (E46 spec A.8.2 "Actions while live", A.9 row 22).
 * "Download from monitor" is the Bluetooth pull ("Sync" means device <-> account, A.2.4). Live diagnostics has moved to
 * Technical details > For testers.
 */
import React from 'react';
import { View } from 'react-native';

import { Button } from '../components';
import { space } from '../theme';

export function LiveActions({ busy, onDownload, showWifi, onWifi }: {
  busy: boolean; onDownload: () => void; showWifi: boolean; onWifi: () => void;
}) {
  return (
    <View testID="vehicle-live-actions" style={{ gap: space.sm }}>
      <Button label="Download from monitor" onPress={onDownload} loading={busy} />
      {/* Only for a board that runs the wifi16 build (it publishes GATT.WIFI) - a 4 MB board has no radio code. */}
      {showWifi ? <Button label="WiFi setup" variant="secondary" onPress={onWifi} /> : null}
    </View>
  );
}
