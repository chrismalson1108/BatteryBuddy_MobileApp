import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, View, Text } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import Constants from 'expo-constants';
import * as Device from 'expo-device';

import { useApp } from '../state/store';
import type { DiscoveredDevice, Scanner } from '../device/transport';
import { Body, Button, Caption, Card, Divider, Heading, Pill, Row, Screen, SectionHeader, Title } from '../ui/components';
import { radius, space, type as T, useTheme } from '../ui/theme';

/**
 * Expo Go has no BLE native module, the iOS Simulator has no radio, and web has
 * neither. `Device.isDevice` is the one that catches the simulator — a dev
 * build running there passes every other check and then fails at the adapter.
 */
const BLE_AVAILABLE =
  Constants.appOwnership !== 'expo' && Platform.OS !== 'web' && Device.isDevice;

export default function ConnectScreen() {
  const t = useTheme();
  const router = useRouter();
  const { vehicleId } = useLocalSearchParams<{ vehicleId?: string }>();
  const { connectTo, refreshFleet } = useApp();

  const [found, setFound] = useState<DiscoveredDevice[]>([]);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [connectingId, setConnectingId] = useState<string | null>(null);
  const scanners = useRef<Scanner[]>([]);

  const startScan = useCallback(async () => {
    setScanError(null);
    setFound([]);
    setScanning(true);
    stopScan();

    const add = (d: DiscoveredDevice) =>
      setFound((prev) => (prev.some((p) => p.id === d.id) ? prev : [...prev, d]));

    // ⚠️ SIMULATED MONITORS ARE NO LONGER OFFERED. They appeared in this scan
    // alongside real hardware, so pairing one created a vehicle indistinguishable
    // from a real one in the fleet list, the CSV export and every count - and the
    // only way back out was a "Remove demo vehicles" button in Settings.
    //
    // SimTransport and SimEngine are NOT deleted: they are how the OTA transfer,
    // the estimators and the alert rules are tested without hardware, and
    // __tests__/otaEndToEnd.test.ts drives a full firmware install through them.
    // What is removed is the path that puts one in a real user's fleet.

    if (BLE_AVAILABLE) {
      try {
        const { BleScanner } = require('../device/bleTransport') as typeof import('../device/bleTransport');
        const ble = new BleScanner();
        scanners.current.push(ble);
        await ble.start(add);
      } catch (e: any) {
        setScanError(e?.message ?? 'Bluetooth unavailable');
      }
    }

    setTimeout(() => { stopScan(); setScanning(false); }, 12_000);
  }, []);

  const stopScan = () => {
    scanners.current.forEach((s) => { try { s.stop(); } catch {} });
    scanners.current = [];
  };

  useEffect(() => {
    void startScan();
    return stopScan;
  }, [startScan]);

  const pick = async (d: DiscoveredDevice) => {
    setConnectingId(d.id);
    setConnectError(null);
    try {
      stopScan();
      await connectTo(d, vehicleId ?? null);
      await refreshFleet();
      if (vehicleId) router.back();
      else router.replace({ pathname: '/commission', params: { deviceId: d.deviceId ?? '' } });
    } catch (e: any) {
      setConnectError(e?.message ?? String(e));
    } finally {
      setConnectingId(null);
    }
  };

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: 60 }}>
        <Title>Nearby monitors</Title>
        <Body dim>
          Make sure the vehicle's ignition has been on at least once so the monitor is awake and advertising.
        </Body>

        {!BLE_AVAILABLE ? (
          <Card style={{ borderColor: t.watch + '55' }}>
            <Heading>Bluetooth is not available here</Heading>
            <Caption style={{ marginTop: 4 }}>
              {Platform.OS === 'web'
                ? 'The web build cannot use Bluetooth. '
                : 'Expo Go and the iOS Simulator have no Bluetooth radio. '}
              Build a development client to talk to real hardware. The simulated monitors below work everywhere and
              behave the same as the real thing.
            </Caption>
          </Card>
        ) : null}

        {scanError ? (
          <Card style={{ borderColor: t.watch + '55' }}>
            <Heading>Can't search for hardware</Heading>
            <Caption style={{ marginTop: 4 }}>
              {scanError}. The simulated monitors below still work.
            </Caption>
          </Card>
        ) : null}

        {connectError ? (
          <Card style={{ borderColor: t.bad + '55' }}>
            <Heading>Could not connect</Heading>
            <Caption style={{ marginTop: 4, color: t.bad }}>{connectError}</Caption>
          </Card>
        ) : null}

        <SectionHeader
          title={scanning ? 'Scanning…' : `${found.length} found`}
          action={scanning ? <ActivityIndicator size="small" /> : <Pressable onPress={() => void startScan()}><Caption>Scan again</Caption></Pressable>}
        />

        {found.map((d) => (
          <Card key={d.id} onPress={() => void pick(d)}>
            <Row style={{ justifyContent: 'space-between' }}>
              <View style={{ flex: 1 }}>
                <Row gap={space.sm}>
                  <Heading>{d.name}</Heading>
                  {d.kind === 'sim' ? <Pill label="Simulated" color={t.accent} /> : null}
                </Row>
                <Caption>
                  {d.deviceId ? `ID ${d.deviceId}` : d.id}
                  {d.rssi != null ? ` · ${d.rssi} dBm` : ''}
                </Caption>
              </View>
              {connectingId === d.id ? <ActivityIndicator size="small" /> : <Caption>Connect ›</Caption>}
            </Row>
          </Card>
        ))}

        {!scanning && found.length === 0 ? (
          <Card>
            <Body dim>Nothing found. Check that the monitor has power and is within a few metres.</Body>
          </Card>
        ) : null}

      </ScrollView>
    </Screen>
  );
}
