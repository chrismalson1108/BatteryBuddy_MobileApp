import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Pressable, ScrollView, TextInput, View, type ViewStyle } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useNavigation } from 'expo-router';
import { useShallow } from 'zustand/react/shallow';

import {
  Command, UplinkResult, WifiLinkState, type DeviceInfo, type WifiLink, type WifiScanEntry,
} from '../device/contract';
import { argSetWifi } from '../device/codec';
import { useApp } from '../state/store';
import { rememberBoardWifi } from '../state/boardWifi';
import { mintUplinkToken } from '../lib/deviceUplink';
import {
  WIFI_POLL_MS, runWifiSetup, scanNetworks, simulatorToken, testWifiNow,
  type ScanOutcome, type WifiOutcome, type WifiProgress,
} from '../lib/wifiSetup';
import {
  agoText, authLabel, isSecured, needsEnterpriseLogin, signalText, signalWord, uplinkHoldText, uplinkResultText,
  wifiStateText,
} from '../domain/wifiUplink';
import { Body, Button, Caption, Card, Divider, Heading, KeyValue, Pill, Row, Screen, SectionHeader } from '../ui/components';
import { LockIcon } from '../ui/icons';
import { radius, space, useTheme } from '../ui/theme';
import { CONTENT_MAX, contentStyle, useLayout, type Layout } from '../ui/layout';

/**
 * WiFi setup for a board running the wifi16 build (firmware 0.35.0+).
 *
 * The board, not the phone, joins the WiFi: it posts one snapshot to the
 * cloud every 15 min while parked, and the vehicle screen shows the newest
 * one when the phone is not beside the car. This screen sets that up over
 * Bluetooth and says plainly what the board reports back.
 *
 * ⚠️ EVERYTHING HERE IS WHAT THE BOARD SAYS, ASKED OVER BLE. The scan is what
 * the BOARD hears from the engine bay - the phone's own WiFi list says
 * nothing about whether a network reaches under a bonnet - and "Connected"
 * means the board's own test posted to the cloud, not that a command was sent.
 *
 * ⚠️ THE PASSWORD IS NOT KEPT. It leaves this screen's state the moment
 * Connect hands it to the flow (lib/wifiSetup.ts), the argument buffer is
 * zeroed after the write, and nothing writes it to SQLite, app_events or a
 * log. The password field also asks the OS not to offer to save it.
 *
 * Every rule a non-engineer needs is on the screen: what WiFi costs the
 * battery, when it pauses, and that the password crosses Bluetooth in clear.
 */
/**
 * A guard screen (no monitor, wrong monitor) is a reading column: today's 24 pt padding at compact, the layout's pad
 * where that is wider, and a cap of 680 + 2 x that pad (spec D.1 item 5, A.8.12: padding from L).
 */
function guardStyle(L: Layout): ViewStyle {
  const gp = Math.max(space.xl, L.pad);
  return { width: '100%', maxWidth: CONTENT_MAX.reading + 2 * gp, alignSelf: 'center', padding: gp };
}

export default function WifiScreen() {
  const t = useTheme();
  // E46 (spec A.8.12): the reading width, with the padding from the layout (it was 12 here).
  const L = useLayout();
  const nav = useNavigation();
  const { deviceId } = useLocalSearchParams<{ deviceId?: string }>();
  const { transport, connection, activeDeviceId, pushToCloud } = useApp(useShallow((s) => ({
    transport: s.transport, connection: s.connection, activeDeviceId: s.activeDeviceId, pushToCloud: s.pushToCloud,
  })));
  const live = connection.phase === 'ready' && transport != null;
  // ⚠️ NEVER SET UP A BOARD OTHER THAN THE ONE ASKED ABOUT. Opened for one
  // board (the vehicle / Diagnostics pass its id) while the phone is connected
  // to another, every command here would go to the wrong one.
  const wrongBoard = !!deviceId && !!activeDeviceId && deviceId !== activeDeviceId;
  const boardId = wrongBoard ? null : activeDeviceId;

  const [info, setInfo] = useState<DeviceInfo | null>(null);
  const [link, setLink] = useState<WifiLink | null | undefined>(undefined);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [scan, setScan] = useState<ScanOutcome | null>(null);
  const [ssid, setSsid] = useState('');
  const [psk, setPsk] = useState('');
  const [picked, setPicked] = useState<WifiScanEntry | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState<null | 'connect' | 'test' | 'scan' | 'forget'>(null);
  const [progress, setProgress] = useState<WifiProgress | null>(null);
  const [outcome, setOutcome] = useState<WifiOutcome | null>(null);

  useEffect(() => { nav.setOptions({ title: 'WiFi' }); }, [nav]);

  useEffect(() => {
    if (!live || !transport) { setInfo(null); return; }
    let cancelled = false;
    transport.readInfo().then((i) => { if (!cancelled) setInfo(i); }).catch(() => {});
    return () => { cancelled = true; };
  }, [live, transport]);

  /* ---- GATT.WIFI, every 1.5 s while focused ------------------------------ *
   * Paused while a connect / test / scan runs: the flow reads the board itself
   * and reports each read through onProgress, and two pollers would only
   * double the Bluetooth traffic on a board whose connect-time resets are
   * still unexplained (firmware docs/RESET_INVESTIGATION_2026-10-01.md). */
  useFocusEffect(useCallback(() => {
    if (!live || !transport || wrongBoard || busy) return undefined;
    let cancelled = false;
    const pull = () => {
      transport.readWifiLink()
        .then((l) => {
          if (cancelled) return;
          setLink(l); setLinkError(null);
          if (activeDeviceId) rememberBoardWifi(activeDeviceId, l);
        })
        .catch((e: any) => { if (!cancelled) setLinkError(e?.message ?? String(e)); });
    };
    pull();
    const timer = setInterval(pull, WIFI_POLL_MS);
    return () => { cancelled = true; clearInterval(timer); };
  }, [live, transport, wrongBoard, busy, activeDeviceId]));

  const board = transport ? {
    sendCommand: (c: Command, a?: Uint8Array) => transport.sendCommand(c, a),
    readWifiLink: () => transport.readWifiLink(),
    readWifiScan: () => transport.readWifiScan(),
  } : null;

  // The flow's own reads keep the status card current while the screen's poll is paused.
  const onProgress = (p: WifiProgress) => { setProgress(p); if (p.link) setLink(p.link); };

  const onScan = async () => {
    if (!board) return;
    setBusy('scan'); setScan(null);
    try { setScan(await scanNetworks(board)); } finally { setBusy(null); }
  };

  const pick = (n: WifiScanEntry) => {
    setPicked(n); setSsid(n.ssid); setFormError(null); setOutcome(null);
    if (!isSecured(n.auth)) setPsk('');
  };

  const onConnect = async () => {
    if (!board || !boardId || !transport) return;
    // The board's own rules first, so a refusal keeps what was typed for fixing.
    try { argSetWifi(ssid, psk).fill(0); } catch (e: any) { setFormError(e?.message ?? String(e)); return; }
    const creds = { ssid, psk };
    // ⚠️ OUT OF STATE BEFORE ANYTHING IS SENT (see the header).
    setPsk('');
    setFormError(null); setOutcome(null); setBusy('connect');
    try {
      const res = await runWifiSetup(boardId, creds, {
        ...board,
        // A simulated board never reaches the cloud (simulatorToken says why).
        mintToken: transport.kind === 'sim' ? simulatorToken : mintUplinkToken,
        pushToCloud,
        onProgress,
      });
      setOutcome(res);
      if (res.kind !== 'refused' && res.link) setLink(res.link);
    } finally {
      setProgress(null); setBusy(null);
    }
  };

  const onTest = async () => {
    if (!board) return;
    setOutcome(null); setBusy('test');
    try {
      const res = await testWifiNow(board, onProgress);
      setOutcome(res);
      if (res.kind !== 'refused' && res.link) setLink(res.link);
    } finally {
      setProgress(null); setBusy(null);
    }
  };

  const onForget = () => {
    if (!board) return;
    Alert.alert(
      'Forget WiFi?',
      'The monitor erases the network name, the password and its cloud token, and switches its radio off. '
        + 'It stops posting snapshots until you set WiFi up again.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Forget', style: 'destructive',
          onPress: () => {
            setBusy('forget'); setOutcome(null);
            board.sendCommand(Command.ForgetWifi)
              .then(() => board.readWifiLink())
              .then((l) => { setLink(l); if (activeDeviceId) rememberBoardWifi(activeDeviceId, l); })
              .catch((e: any) => setLinkError(e?.message ?? String(e)))
              .finally(() => setBusy(null));
          },
        },
      ],
    );
  };

  /* ------------------------------ render ------------------------------ */

  if (!live) {
    return (
      <Screen>
        <View style={[guardStyle(L), { gap: space.md }]}>
          <Heading>Connect to the monitor first</Heading>
          <Body dim>
            WiFi is set up over Bluetooth, so the phone has to be beside the car and connected. Open the vehicle,
            wait for it to say Live, and come back here.
          </Body>
        </View>
      </Screen>
    );
  }
  if (wrongBoard) {
    return (
      <Screen>
        <View style={[guardStyle(L), { gap: space.md }]}>
          <Heading>A different monitor is connected</Heading>
          <Body dim>
            This page was opened for {deviceId}, but the phone is connected to {activeDeviceId}. Setting up WiFi now
            would change the wrong monitor. Connect to the right one and try again.
          </Body>
        </View>
      </Screen>
    );
  }

  const configured = !!link && link.ssidSet && link.tokenSet;
  const pskNeeded = picked ? isSecured(picked.auth) : true;

  return (
    <Screen>
      <ScrollView contentContainerStyle={[contentStyle(L, 'reading'), { paddingVertical: L.pad, gap: space.md }]} keyboardShouldPersistTaps="handled">
        {link === undefined && !linkError ? (
          <Card><Body dim>Asking the monitor about WiFi…</Body></Card>
        ) : linkError && !link ? (
          <Card>
            <Body style={{ color: t.watch }}>Could not read the monitor&apos;s WiFi state.</Body>
            <Caption>{linkError}</Caption>
            <Caption>
              If this keeps happening after reconnecting, the monitor may run newer firmware than this app
              understands - update the app.
            </Caption>
          </Card>
        ) : link === null ? (
          <NoWifiCard flashMb={info?.flashMb ?? null} />
        ) : link ? (
          <>
            {/* ---------------- what the board says now ---------------- */}
            <Card>
              <Row style={{ justifyContent: 'space-between', marginBottom: space.sm }}>
                <Heading>WiFi on this monitor</Heading>
                <Pill
                  label={link.result === UplinkResult.Ok && configured ? 'Working' : configured ? 'Set up' : 'Not set up'}
                  color={link.result === UplinkResult.Ok && configured ? t.good : configured ? t.watch : t.textDim}
                />
              </Row>
              <KeyValue k="Network" v={link.ssid || 'not set'} />
              <KeyValue k="Now" v={wifiStateText(link.state)} />
              {uplinkHoldText(link.hold) ? <Caption>{uplinkHoldText(link.hold)}</Caption> : null}
              <KeyValue k="Last attempt" v={link.lastAttemptAgeS == null ? 'none since the monitor started' : agoText(link.lastAttemptAgeS)} />
              {link.result !== UplinkResult.None ? (
                <Caption style={{ color: link.result === UplinkResult.Ok ? t.good : t.watch }}>{uplinkResultText(link.result, link.lastHttp)}</Caption>
              ) : null}
              <KeyValue k="Signal at last join" v={signalText(link.rssi)} />
              <KeyValue k="Last success" v={link.lastSuccessAgeS == null ? 'none since the monitor started' : agoText(link.lastSuccessAgeS)} />
              {configured ? (
                <KeyValue k="Next check-in"
                  v={link.nextAttemptInS == null ? 'none scheduled' : link.nextAttemptInS === 0 ? 'due now' : `in ${agoFree(link.nextAttemptInS)}`} />
              ) : null}
              {link.state === WifiLinkState.AuthRejected ? (
                <Caption style={{ color: t.bad }}>The cloud refused this monitor&apos;s token. Connect again below to give it a new one.</Caption>
              ) : null}
              <Caption style={{ marginTop: space.xs }}>
                Counts reset when the monitor restarts: {link.okCount} sent, {link.failCount} failed since then.
              </Caption>
            </Card>

            {/* ---------------- scan ---------------- */}
            {/* E46 copy row 60. */}
            <SectionHeader title="Networks the monitor can see" />
            <Card>
              <Caption>
                This is what the MONITOR hears from the engine bay, which is the real test of whether WiFi will work
                there - the phone&apos;s own WiFi list says nothing about reaching under the bonnet. Weak or missing here
                means it will not work from where the car is parked.
              </Caption>
              <Row style={{ marginTop: space.sm }}>
                <Button label={busy === 'scan' ? 'Scanning…' : 'Scan'} onPress={() => void onScan()}
                  loading={busy === 'scan'} disabled={busy != null} variant="secondary" />
              </Row>
              {scan ? <ScanList scan={scan} pickedSsid={picked?.ssid ?? null} onPick={pick} /> : null}
            </Card>

            {/* ---------------- connect ---------------- */}
            <SectionHeader title={configured ? 'Change network' : 'Set up'} />
            <Card>
              <Caption>Network name</Caption>
              <TextInput
                value={ssid}
                onChangeText={(v) => { setSsid(v); setPicked(null); setFormError(null); }}
                placeholder="Tap a network above, or type a hidden one"
                placeholderTextColor={t.textFaint}
                autoCapitalize="none"
                autoCorrect={false}
                editable={busy == null}
                style={{ backgroundColor: t.surfaceAlt, borderRadius: radius.md, padding: space.md, color: t.text, fontSize: 15, marginTop: 4 }}
              />
              {pskNeeded ? (
                <>
                  <Caption style={{ marginTop: space.sm }}>Password</Caption>
                  {/* ⚠️ secureTextEntry, and no autofill / save offer: the password must not end up anywhere. */}
                  <TextInput
                    value={psk}
                    onChangeText={(v) => { setPsk(v); setFormError(null); }}
                    placeholder="WiFi password (leave empty for an open network)"
                    placeholderTextColor={t.textFaint}
                    secureTextEntry
                    autoCapitalize="none"
                    autoCorrect={false}
                    autoComplete="off"
                    textContentType="none"
                    importantForAutofill="no"
                    editable={busy == null}
                    style={{ backgroundColor: t.surfaceAlt, borderRadius: radius.md, padding: space.md, color: t.text, fontSize: 15, marginTop: 4 }}
                  />
                </>
              ) : (
                <Caption style={{ marginTop: space.sm }}>{picked?.ssid} is an open network: no password.</Caption>
              )}
              {picked && needsEnterpriseLogin(picked.auth) ? (
                <Caption style={{ marginTop: space.sm, color: t.watch }}>
                  {picked.ssid} uses {authLabel(picked.auth)}, which needs a username as well as a password. The monitor
                  can only join networks with a single password.
                </Caption>
              ) : null}
              {formError ? <Caption style={{ marginTop: space.sm, color: t.bad }}>{formError}</Caption> : null}
              <Row style={{ marginTop: space.md }}>
                <Button label="Connect" onPress={() => void onConnect()} loading={busy === 'connect'}
                  disabled={busy != null || ssid.length === 0} />
              </Row>
              {progress ? <Caption style={{ marginTop: space.sm }}>{progress.message}</Caption> : null}
              {outcome ? <OutcomeText outcome={outcome} /> : null}
            </Card>

            {/* ---------------- test / forget ---------------- */}
            {link.ssidSet || link.tokenSet ? (
              <Card>
                <Row style={{ gap: space.sm, flexWrap: 'wrap' }}>
                  <Button label="Test again" variant="secondary" onPress={() => void onTest()}
                    loading={busy === 'test'} disabled={busy != null || !configured} />
                  <Button label="Forget WiFi" variant="danger" onPress={onForget}
                    loading={busy === 'forget'} disabled={busy != null} />
                </Row>
                <Caption style={{ marginTop: space.sm }}>
                  Test again asks the monitor to post one snapshot now, even with the phone connected.
                </Caption>
              </Card>
            ) : null}

            {/* ---------------- the honest notes ---------------- */}
            <SectionHeader title="Good to know" />
            <Card>
              <Caption>
                The monitor switches its WiFi on only to post a snapshot, then off again: every 15 minutes while
                parked (hourly when the battery is below 12.2 V), every minute with the engine running, and soon after
                the engine stops. It never uses WiFi while the battery is low and parked (below 11.8 V), and it pauses
                while a phone is connected, because then the phone does the syncing.
              </Caption>
              <Divider />
              <Caption>
                Snapshots are a voltage, current and temperature reading with the car&apos;s state. Cranks, waveforms
                and history still reach the cloud only through this phone.
              </Caption>
              <Divider />
              <Caption style={{ color: t.watch }}>
                The WiFi password travels to the monitor over Bluetooth without encryption - like every other command
                to this monitor, which has no Bluetooth security yet. Someone nearby with the right equipment could
                capture it during setup, so set it up somewhere private. The monitor never sends the password back.
              </Caption>
            </Card>
          </>
        ) : null}
      </ScrollView>
    </Screen>
  );
}

/** "12 min" for a time in the future (agoText without the "ago"). */
function agoFree(seconds: number): string {
  return agoText(seconds).replace(/ ago$/, '');
}

function NoWifiCard({ flashMb }: { flashMb: number | null }) {
  return (
    <Card>
      <Heading>This monitor&apos;s firmware has no WiFi</Heading>
      <Body dim style={{ marginTop: space.sm }}>
        {flashMb == null || flashMb === 0
          ? 'The monitor did not say how much flash memory it has.'
          : `The monitor's module has ${flashMb} MB of flash memory.`}
        {' '}WiFi needs the 16 MB module and the separate WiFi firmware (the "wifi16" build). The standard firmware
        does not fit WiFi into a 4 MB module.
      </Body>
      <Caption style={{ marginTop: space.sm }}>
        {flashMb != null && flashMb >= 16
          ? 'This module is big enough: the WiFi firmware has to be flashed over USB once, and after that it updates over Bluetooth like any other.'
          : 'The module is socketed, so a 16 MB one drops in without changing the circuit board; the WiFi firmware then goes on over USB once.'}
      </Caption>
    </Card>
  );
}

function ScanList({ scan, pickedSsid, onPick }: {
  scan: ScanOutcome; pickedSsid: string | null; onPick: (n: WifiScanEntry) => void;
}) {
  const t = useTheme();
  if (scan.kind === 'refused' || scan.kind === 'failed' || (scan.kind === 'timeout' && !scan.scan)) {
    return <Caption style={{ marginTop: space.sm, color: t.watch }}>{scan.message}</Caption>;
  }
  const s = scan.scan!;
  return (
    <View style={{ marginTop: space.sm }}>
      {scan.kind === 'timeout' ? <Caption style={{ color: t.watch }}>{scan.message}</Caption> : null}
      {s.networks.length === 0 ? (
        <Caption>The monitor heard no networks from where it is.</Caption>
      ) : s.networks.map((n) => {
        const word = signalWord(n.rssi);
        const color = word === 'good' ? t.good : word === 'fair' ? t.text : t.watch;
        return (
          <Pressable key={n.ssid} onPress={() => onPick(n)} accessibilityRole="button"
            accessibilityLabel={`${n.ssid}, signal ${word}, ${isSecured(n.auth) ? 'needs a password' : 'open network'}`}
            style={{
              flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: 10,
              borderBottomWidth: 0.5, borderColor: t.border,
              backgroundColor: pickedSsid === n.ssid ? t.surfaceAlt : 'transparent',
            }}>
            <View style={{ width: 16 }}>{isSecured(n.auth) ? <LockIcon color={t.textDim} /> : null}</View>
            <View style={{ flex: 1 }}>
              <Body>{n.ssid}</Body>
              <Caption>{isSecured(n.auth) ? authLabel(n.auth) : 'open'}</Caption>
            </View>
            <Caption style={{ color }}>{`${word} (${n.rssi} dBm)`}</Caption>
          </Pressable>
        );
      })}
      {s.seen > s.networks.length ? (
        <Caption style={{ marginTop: space.xs }}>
          The monitor heard {s.seen - s.networks.length} more weaker network{s.seen - s.networks.length === 1 ? '' : 's'} that did not fit the list.
        </Caption>
      ) : null}
    </View>
  );
}

function OutcomeText({ outcome }: { outcome: WifiOutcome }) {
  const t = useTheme();
  const color = outcome.kind === 'ok' ? t.good : outcome.kind === 'timeout' ? t.watch : t.bad;
  return <Body style={{ marginTop: space.sm, color }}>{outcome.message}</Body>;
}
