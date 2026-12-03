/**
 * E46 P5 (spec A.8.10, A.9 row 54): one monitor found by the Add a monitor scan. Its name, the signal in words, and
 * [Connect]. The board's ID and the raw dBm are Developer Mode only: "-67 dBm" means nothing to the person holding
 * the phone, "Good signal" does.
 */
import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import type { DiscoveredDevice } from '../../device/transport';
import { isDeviceId } from '../../domain/transport';
import { Caption, Heading, MAX_FONT_SCALE } from '../components';
import { useLayout } from '../layout';
import { radius, space, useTheme } from '../theme';

/**
 * Strong at -60 dBm and above; Good from -60 down to -75; Weak below -75. null with no reading.
 * ⚠️ A REAL BLE RSSI IS ALWAYS NEGATIVE. CoreBluetooth reports 127 for "not available" and bleTransport passes it
 * through, and 0 is this repo's "unknown" elsewhere (domain/wifiUplink.ts); read as numbers both were "Strong signal",
 * an unknown looking like the best case. Zero and above is no reading.
 */
export const SIGNAL_STRONG_FROM_DBM = -60;
export const SIGNAL_GOOD_FROM_DBM = -75;

export function signalWords(rssi: number | null | undefined): string | null {
  if (rssi == null || !Number.isFinite(rssi) || rssi >= 0) return null;
  if (rssi >= SIGNAL_STRONG_FROM_DBM) return 'Strong signal';
  if (rssi >= SIGNAL_GOOD_FROM_DBM) return 'Good signal';
  return 'Weak signal: move closer';
}

/** The Developer Mode line: the simulated-board note, the real 12-hex ID (else the name), and the raw dBm. */
export function monitorExpertLine(d: DiscoveredDevice): string {
  return `${d.kind === 'sim' ? 'Simulated board (Developer Mode, Simulator only) · ' : ''}`
    + `${isDeviceId(d.deviceId) ? `ID ${d.deviceId}` : d.name}`
    + `${d.rssi != null ? ` · ${d.rssi} dBm` : ''}`;
}

/**
 * The whole card is the button (one VoiceOver element, "Connect to BBUD-96AE"), with [Connect] drawn as a button at
 * its trailing end; one control, so a tap anywhere on the card does the same single thing.
 */
export function MonitorCard({ device, expert, connecting, busy, onConnect }: {
  device: DiscoveredDevice;
  /** Developer Mode: show the ID and the raw dBm. */
  expert: boolean;
  /** This card's connect is running. */
  connecting: boolean;
  /** Another card's connect is running: this one is dimmed (the screen also ignores the tap). */
  busy: boolean;
  onConnect: () => void;
}) {
  const t = useTheme();
  const L = useLayout();
  const words = signalWords(device.rssi);
  return (
    <Pressable
      testID={`connect-monitor-${device.id}`}
      onPress={onConnect}
      accessibilityRole="button"
      accessibilityLabel={`Connect to ${device.name}${words ? `. ${words}` : ''}`}
      style={({ pressed }) => ({
        backgroundColor: t.surface, borderRadius: L.cardRadius, borderWidth: StyleSheet.hairlineWidth, borderColor: t.border,
        padding: L.cardPad, flexDirection: 'row', alignItems: 'center', gap: space.md, opacity: pressed ? 0.75 : 1,
      })}
    >
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Heading>{device.name}</Heading>
        {words ? <Caption testID={`connect-monitor-${device.id}-signal`}>{words}</Caption> : null}
        {expert ? <Caption testID={`connect-monitor-${device.id}-expert`}>{monitorExpertLine(device)}</Caption> : null}
      </View>
      {connecting ? <ActivityIndicator size="small" color={t.textDim} /> : (
        <View style={{
          minHeight: 44, minWidth: 88, paddingHorizontal: space.lg, borderRadius: radius.md, justifyContent: 'center',
          alignItems: 'center', backgroundColor: t.accent, opacity: busy ? 0.4 : 1,
        }}>
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: t.onAccent, fontSize: 16, lineHeight: 22, fontWeight: '600' }}>
            Connect
          </Text>
        </View>
      )}
    </Pressable>
  );
}
