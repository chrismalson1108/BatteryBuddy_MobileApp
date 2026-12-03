import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Platform, ScrollView, Text } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import { useShallow } from 'zustand/react/shallow';

import { useApp } from '../state/store';
import * as DB from '../db';
import type { DiscoveredDevice, Scanner } from '../device/transport';
import { shouldRetireReplaced } from '../domain/transport';
import { wifiSetupOffer } from '../domain/wifiUplink';
import { dismissWifiPrompt, rememberBoardWifi } from '../state/boardWifi';
import { devModeUnlocked, rememberBenchBoard } from '../state/devMode';
import { enablePermission } from '../lib/permissions';
import type { WifiLink } from '../device/contract';
import { Body, Button, Caption, Card, Disclosure, Notice, Screen, SectionHeader, Title } from '../ui/components';
import { space, type as T, useTheme } from '../ui/theme';
import { useSheetColumn } from '../ui/setup/sheet';
import { StepStrip } from '../ui/setup/StepStrip';
import { MonitorCard } from '../ui/setup/MonitorCard';

/**
 * Expo Go has no BLE native module, the iOS Simulator has no radio, and web has
 * neither. `Device.isDevice` is the one that catches the simulator — a dev
 * build running there passes every other check and then fails at the adapter.
 */
const BLE_AVAILABLE =
  Constants.appOwnership !== 'expo' && Platform.OS !== 'web' && Device.isDevice;

export default function ConnectScreen() {
  const t = useTheme();
  // E46 (spec A.3.1, A.8.10): the content column is capped at 560, measured from the sheet.
  const sheet = useSheetColumn();
  const router = useRouter();
  // `devMode` ('1'): opened from Developer Mode (Settings' hidden row, or
  // /developer itself). The pair lands on /developer instead of /commission,
  // and nothing else about pairing differs.
  const { vehicleId, replacing, devMode: devModeParam } = useLocalSearchParams<{ vehicleId?: string; replacing?: string; devMode?: string }>();
  const devMode = devModeParam === '1' && !vehicleId;
  // ⚠️ A SELECTOR, NOT A BARE useApp() (APP-09): the bare hook re-rendered this
  // screen on every store write, including 2 Hz telemetry it never shows.
  const { connectTo, refreshFleet } = useApp(useShallow((s) => ({ connectTo: s.connectTo, refreshFleet: s.refreshFleet })));

  const [found, setFound] = useState<DiscoveredDevice[]>([]);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  // The board's name and the raw error. The person reads a plain sentence; the raw text is Developer Mode's (A.9 row 54a).
  const [connectError, setConnectError] = useState<{ name: string; raw: string } | null>(null);
  const [connectingId, setConnectingId] = useState<string | null>(null);
  const scanners = useRef<Scanner[]>([]);
  // ⚠️ ONE SCAN TIMER. Each scan's 12 s stop used to be a bare setTimeout, so
  // "Scan again" was cut short by the PREVIOUS scan's timer - the board had
  // not been found yet and another tap was needed.
  const scanTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // ⚠️ ONE CONNECT AT A TIME (Chris, 2026-10-29). The rows stayed tappable
  // while a connect ran, and the store queues connects: every extra tap ran
  // ANOTHER full connect after the first, whose first step is to disconnect
  // the board that had just connected.
  const picking = useRef(false);
  // A scanner's start() can await the radio powering on; a screen gone by then must not be left scanning.
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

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

    // ⚠️ DEVELOPER MODE IN THE iOS SIMULATOR ONLY: with no radio, the
    // simulated boards are the only way to walk the Developer Mode screen.
    // Never on a phone (BLE_AVAILABLE is true there), never in normal pairing.
    if (devMode && !BLE_AVAILABLE) {
      const { SimScanner } = require('../device/simTransport') as typeof import('../device/simTransport');
      const sim = new SimScanner();
      scanners.current.push(sim);
      await sim.start(add);
      if (!alive.current) { stopScan(); return; }
    }

    if (BLE_AVAILABLE) {
      try {
        const { BleScanner } = require('../device/bleTransport') as typeof import('../device/bleTransport');
        const ble = new BleScanner();
        scanners.current.push(ble);
        await ble.start(add);
        if (!alive.current) { stopScan(); return; }
      } catch (e: any) {
        setScanError(e?.message ?? 'Bluetooth unavailable');
      }
    }

    if (scanTimer.current) clearTimeout(scanTimer.current);
    scanTimer.current = setTimeout(() => { scanTimer.current = null; stopScan(); setScanning(false); }, 12_000);
  }, [devMode]);

  const stopScan = () => {
    scanners.current.forEach((s) => { try { s.stop(); } catch {} });
    scanners.current = [];
  };
  useEffect(() => () => { if (scanTimer.current) clearTimeout(scanTimer.current); }, []);

  useEffect(() => {
    void startScan();
    return stopScan;
  }, [startScan]);

  const pick = async (d: DiscoveredDevice) => {
    if (picking.current) return;
    picking.current = true;
    setConnectingId(d.id);
    setConnectError(null);
    try {
      stopScan();
      await connectTo(d, vehicleId ?? null);
      // ⚠️ THE CONNECTED BOARD'S ID, NOT THE SCAN'S. Over BLE `d.deviceId` is
      // the 4-hex suffix of the advert name ('96AE'), never the 12-hex device
      // id. Comparing it with `replacing` was always unequal, so reconnecting
      // the SAME board through "Replace monitor" retired it, and commissioning
      // was handed '96AE' and wrote nothing to the board (appB:APP-ID). The
      // real id is DeviceInfo.deviceId, which connectTo stored.
      const connectedId = useApp.getState().activeDeviceId;

      // Developer Mode: a bench board with no vehicle. Straight to the
      // calibration screen; no retire, no commissioning, no WiFi offer.
      // ⚠️ dismissTo, NOT replace: opened from /developer, this pops back to
      // THAT screen; replace stacked a second /developer on every reconnect,
      // and leaving took one Back per connect (Chris, 2026-10-29). Opened from
      // Settings there is no /developer below, so it replaces this modal.
      if (devMode) {
        rememberBenchBoard(d);
        router.dismissTo('/developer');
        return;
      }

      // ⚠️ RETIRE THE OLD BOARD ONLY ONCE THE NEW ONE IS PAIRED, never before
      // opening this screen. Retiring up front leaves the vehicle with no live
      // monitor the moment somebody backs out of the scan, or the board they
      // came to fit turns out to be flat — and the screen they land back on is
      // the one that says the vehicle has no monitor, which reads as the swap
      // having destroyed the pairing.
      //
      // Guarded on the ids differing: picking the SAME board again is a
      // reconnect, not a replacement, and retiring it would take the live
      // device away from a vehicle that still has exactly one.
      if (vehicleId && replacing && shouldRetireReplaced(replacing, connectedId)) {
        try { await DB.retireDevice(replacing); }
        catch { /* the new board is paired; a stale row is cosmetic and fixable */ }
      }

      await refreshFleet();
      if (vehicleId && connectedId && replacing != null && connectedId !== replacing) {
        // "Replaced the monitor": a DIFFERENT board is now this vehicle's. It
        // never passes through commissioning (the vehicle and battery are
        // kept), so the optional WiFi step is offered here, on the same rule
        // (domain/wifiUplink.wifiSetupOffer): wifi16 boards only.
        let link: WifiLink | null | undefined;
        try {
          link = await useApp.getState().transport?.readWifiLink();
          if (link !== undefined) rememberBoardWifi(connectedId, link);
        } catch { link = undefined; }
        const offer = wifiSetupOffer({ path: 'new-monitor', link });
        if (offer.offer) {
          Alert.alert(
            offer.configured ? 'This monitor already reports over WiFi' : 'Report over WiFi too?',
            offer.configured
              ? `It is set up for ${offer.ssid || 'a network'}. Check it now, so its readings reach your account?`
              : "This monitor can report over WiFi when your phone isn't near the car - set it up now?",
            [
              {
                text: 'Not now',
                // Written before going back, so the vehicle screen's card reads it.
                onPress: () => { void dismissWifiPrompt(connectedId).catch(() => {}).then(() => router.back()); },
              },
              {
                text: 'Set up WiFi',
                // Back to the vehicle first, so leaving setup lands there.
                onPress: () => { router.back(); router.push({ pathname: '/wifi', params: { deviceId: connectedId } }); },
              },
            ],
          );
          return;
        }
      }
      if (vehicleId) router.back();
      else router.replace({ pathname: '/commission', params: { deviceId: connectedId ?? '' } });
    } catch (e: any) {
      setConnectError({ name: d.name, raw: e?.message ?? String(e) });
    } finally {
      picking.current = false;
      setConnectingId(null);
    }
  };

  // Developer Mode: opened from it, or unlocked this session. Only it sees board IDs and dBm, and the raw connect error
  // inline (everyone else has it under "Details").
  const expert = devMode || devModeUnlocked();
  const rawError = connectError ? (
    <Text testID="connect-error-raw" selectable maxFontSizeMultiplier={2} style={[T.mono, { color: t.textDim, marginTop: space.xs }]}>
      {connectError.raw}
    </Text>
  ) : null;

  return (
    <Screen>
      <ScrollView onLayout={sheet.onLayout}
        contentContainerStyle={[sheet.style, { paddingTop: space.lg, gap: space.md, paddingBottom: 60 }]}>
        {/* ⚠️ KEPT UNTIL P7 (spec A.9 row 55): the header already says "Add a monitor", and screens.smoke pins this. */}
        <Title>Nearby monitors</Title>
        {!devMode && !vehicleId ? <StepStrip steps={['Find the monitor', 'Set up the battery']} current={0} numbered testID="connect-steps" /> : null}
        {devMode ? (
          <Caption style={{ color: t.badText }}>
            ⚠️ Developer Mode: the board you pick opens in the bench calibration screen, not battery setup.
          </Caption>
        ) : null}
        <Body dim>Turn the ignition on once so the monitor wakes up, and stay near the car.</Body>

        {!BLE_AVAILABLE ? (
          <Notice tone="watch" title="Bluetooth is not available here" testID="connect-no-ble">
            {/* The Expo Go / Simulator explanation is for whoever is running a development build (A.8.10). */}
            {__DEV__
              ? `${Platform.OS === 'web'
                ? 'The web build cannot use Bluetooth. '
                : 'Expo Go and the iOS Simulator have no Bluetooth radio. '}Build and install the development client on an iPhone to talk to real hardware.`
              : undefined}
          </Notice>
        ) : null}

        {scanError ? (
          <Notice tone="watch" title="Can't search for monitors" testID="connect-scan-error"
            action={scanError === 'Bluetooth permission denied' ? (
              // E41: the refusal (bleTransport's 'Bluetooth permission denied') gets a way to Settings, through
              // enablePermission like every other permission control.
              <Button label="Open Settings" variant="secondary" fullWidth={false}
                onPress={() => { void enablePermission('bluetooth').catch(() => {}); }} />
            ) : undefined}>
            {`${scanError}. Check that Bluetooth is on and that BatteryBuddy has Bluetooth permission in Settings, then tap Scan again.`}
          </Notice>
        ) : null}

        {connectError ? (
          <Notice tone="watch" title="Couldn't connect" testID="connect-error">
            <Text maxFontSizeMultiplier={2} style={[T.subhead, { color: t.textDim }]}>
              Couldn't connect to {connectError.name}. Move closer and try again. If another phone or iPad is connected
              to it, close the app there.
            </Text>
            {/* ⚠️ THE REASON STAYS IN REACH FOR EVERYONE (decision 5: a refusal never leaves reach). Not every failure is
                range or another phone: a contract mismatch from readInfo, a SQLite failure or a mid-handshake drop
                is logged nowhere the person can see, and first setup has no vehicle screen to show lastError. So
                Developer Mode sees it inline, everyone else one tap away under "Details", as on the crash screen. */}
            {expert ? rawError : <Disclosure testID="connect-error-details-toggle" title="Details">{rawError}</Disclosure>}
          </Notice>
        ) : null}

        <SectionHeader
          title={scanning ? 'Scanning…' : `${found.length} found`}
          action={scanning ? <ActivityIndicator size="small" color={t.textDim} />
            : <Button label="Scan again" variant="secondary" fullWidth={false} testID="connect-scan-again" onPress={() => void startScan()} />}
        />

        {found.map((d) => (
          <MonitorCard key={d.id} device={d} expert={expert} connecting={connectingId === d.id}
            busy={connectingId != null && connectingId !== d.id} onConnect={() => void pick(d)} />
        ))}

        {!scanning && found.length === 0 ? (
          <Card testID="connect-nothing-found">
            <Body dim>
              No monitors found. Turn the ignition on once, stay within a few metres of the car, then scan again. A
              monitor connects to one phone or iPad at a time; if another device is connected to it, close the app
              there first.
            </Body>
          </Card>
        ) : null}

      </ScrollView>
    </Screen>
  );
}
