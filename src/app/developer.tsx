import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert, Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, Switch, Text, TextInput, View,
  type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useShallow } from 'zustand/react/shallow';
import { useRouter } from '../ui/nav';

import { useApp } from '../state/store';
import { Command, type DeviceConfig } from '../device/contract';
import { argCalItc, argCalSelf, argCalShunt, argCalTemp, argCalVolts } from '../device/codec';
import {
  appendLog, atBottom, attachConsole, clearLog, sendDraft, setDraft, useDevConsole, type LogEntry,
} from '../state/devConsole';
import { lastBenchBoard } from '../state/devMode';
import { firmwareAtLeast } from '../domain/resetReason';
import {
  AFFECTED, CAL_OVER_BLE_FIRMWARE, CAL_TEMP_FIRMWARE, CAL_TEMP_MAX_OFFSET_C, CAL_TEMP_RANGE_C, ZERO_BENCH_OVERRIDE_FIRMWARE,
  ZERO_NO_TEMP_FIRMWARE, consoleLine, diffConfig, floorFor, fmtField, noChangeHint, parseInput, type DevCommand,
} from '../domain/devCalibration';
import { Body, Button, Caption, Card, Heading, Row, Screen, SectionHeader } from '../ui/components';
import { RecoverStarts } from '../ui/RecoverStarts';
import { radius, space, type as T, useTheme } from '../ui/theme';
import { CONTENT_MAX, useLayout } from '../ui/layout';
import { DriveElsewhereNote } from '../ui/DriveElsewhereNote';
import { setDeveloperOpen } from '../state/linkKeeper';
import { recordCalibrationAfterCommand } from '../lib/calibrationSnapshot';
import { isCalibrationConsoleLine } from '../domain/calibrationLog';

/**
 * ⚠️ DEVELOPER MODE - BENCH ONLY. The serial console over BLE on ONE screen:
 * the calibration commands (`cal volts / shunt / self / itc / temp / reset`,
 * `zero`, firmware 0.36.0+), the live readout, and a terminal for any console
 * line. Reached only through the hidden unlock in Settings > About (seven taps
 * on the version), directly or through /connect?devMode=1.
 *
 * The column, top to bottom (Chris, 2026-10-29 - it was two screens):
 *   1. a FIXED status strip: live V / A / °C / SoC, the board, link and
 *      firmware, and Connect / Re-read. It never scrolls.
 *   2. the calibration controls in their OWN bounded ScrollView under a
 *      collapsible header. Its height is capped at a share of the column, so
 *      however many results pile up under the cards the terminal keeps its
 *      room; it hides itself while the terminal's input has the keyboard.
 *   3. the transcript, its own ScrollView (flex: 1). It follows new output
 *      while scrolled to the end and stops when the operator scrolls up to read
 *      ("Jump to latest" brings it back).
 *   4. the input row, OUTSIDE every ScrollView, inside the
 *      KeyboardAvoidingView: output can neither scroll it away nor write into
 *      it. The draft lives in state/devConsole.ts and only a keystroke or a
 *      successful send changes it.
 *
 * Every calibration command is fire-and-forget, so each one is followed by the
 * same poll-and-diff the diagnostics screen's zero uses: wait ~1.5 s, re-read
 * Config, and print what moved. "No change detected" is the honest answer when
 * nothing did - the board's refusal reasons go to the serial log only. Each
 * control shows its own last result; every command and result also goes into
 * the transcript below.
 */

/** How long the board gets to run a queued command before Config is re-read. */
const SETTLE_MS = 1500;

/** The calibration panel's share of the column's height: normally, and while one of its own fields is being typed in. */
const CAL_SHARE = 0.45;
const CAL_SHARE_EDITING = 0.7;

/** What the last press of one calibration control produced, shown under it (the full transcript is below). */
type LastResult = Pick<LogEntry, 'at' | 'detail' | 'tone'>;

const TONE_COLOR: Record<LogEntry['tone'], string> = {
  sent: '#E6EDF3', changed: '#3FB950', unchanged: '#F2A93B', error: '#F0554B',
  reply: '#8994A3', refused: '#F2A93B', truncated: '#F2A93B',
};

export default function DeveloperScreen() {
  const t = useTheme();
  // E46 (spec A.8.12): the status strip and the calibration panel keep to the detail width, centred; their bars
  // still span the window. The terminal below them stays full width.
  const L = useLayout();
  const sidePad = Math.max(L.pad, Math.floor((L.width - CONTENT_MAX.detail) / 2));
  const router = useRouter();
  const insets = useSafeAreaInsets();
  // Telemetry is read by <LiveStrip> alone, so a 2 Hz tick re-renders the strip, not the transcript.
  const { transport, connection, activeDeviceId, sendCommand, connectTo } = useApp(useShallow((s) => ({
    transport: s.transport, connection: s.connection, activeDeviceId: s.activeDeviceId, sendCommand: s.sendCommand,
    connectTo: s.connectTo,
  })));
  const connected = transport != null && connection.phase === 'ready';
  // The transcript and the draft are read by <TerminalPane> alone, so a keystroke or a reply re-renders
  // the terminal, not the calibration panel. Here: only whether a console line is in flight, and whether
  // there is anything to clear.
  const consoleBusy = useDevConsole((s) => s.awaiting != null);
  const hasLog = useDevConsole((s) => s.log.length > 0);

  // Console replies into the transcript while this screen is up; released on unmount or a new transport.
  useEffect(() => (transport ? attachConsole(transport) : undefined), [transport]);
  // E43: while this screen is up its board is kept even with the phone locked (a console capture). Leaving it does
  // NOT let the board go: Live Diagnostics on the same board is one Back away (Chris: move between them fluently).
  useEffect(() => { setDeveloperOpen(true); return () => { setDeveloperOpen(false); }; }, []);

  const [cfg, setCfg] = useState<DeviceConfig | null>(null);
  const [firmware, setFirmware] = useState<string | null>(null);
  const [busy, setBusy] = useState<DevCommand | null>(null);
  const [last, setLast] = useState<Partial<Record<DevCommand, LastResult>>>({});

  const [volts, setVolts] = useState('');
  const [shunt, setShunt] = useState('');
  const [shuntRef, setShuntRef] = useState(false);
  const [self, setSelf] = useState('');
  const [selfBypass, setSelfBypass] = useState(false);
  const [itc, setItc] = useState('');
  const [temp, setTemp] = useState('');

  const append = useCallback((e: Omit<LogEntry, 'id' | 'at'>, cmd?: DevCommand) => {
    appendLog(e);
    if (cmd != null) setLast((m) => ({ ...m, [cmd]: { at: new Date().toLocaleTimeString([], { hour12: false }), detail: e.detail, tone: e.tone } }));
  }, []);

  const refresh = useCallback(async () => {
    if (!transport) return;
    try { setCfg(await transport.readConfig()); } catch (e: any) { append({ line: 'read config', detail: [e?.message ?? String(e)], tone: 'error' }); }
    try { setFirmware((await transport.readInfo()).firmware); } catch { setFirmware(null); /* the strip says "—" */ }
  }, [transport, append]);

  useEffect(() => { if (connected) void refresh(); }, [connected, refresh]);
  // ⚠️ A DIFFERENT BOARD IS A CLEAN SLATE. /connect returns to THIS screen
  // (dismissTo), so without this a switch from board A to board B kept A's
  // firmware (and its "too old" refusals), A's Config as the diff's fallback
  // `before`, and A's last results under each control.
  const boardSeen = useRef(activeDeviceId);
  useEffect(() => {
    if (activeDeviceId == null || activeDeviceId === boardSeen.current) return;
    boardSeen.current = activeDeviceId;
    setCfg(null); setFirmware(null); setLast({});
  }, [activeDeviceId]);

  // ---- reconnecting the bench board ----
  // ⚠️ ONE ATTEMPT PER TAP, AND NEVER A SECOND WHILE ONE RUNS (Chris,
  // 2026-10-29: he tapped Connect repeatedly before a connection held). The
  // store queues connects, so a tap during an attempt used to run another
  // full connect after it - starting with a disconnect of the board that had
  // just connected. The button is disabled while any connect is under way,
  // the ref covers the tap that lands before that render, and a failure
  // always ends in "not connected" plus the reason, never a spinner.
  const bench = lastBenchBoard();
  const linking = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const phaseBusy = connection.phase === 'connecting' || connection.phase === 'discovering';
  // A connection that holds ends the last failure's story, however it was made.
  useEffect(() => { if (connected) setLinkError(null); }, [connected]);
  const reconnect = async () => {
    if (!bench || linking.current || connected) return;
    linking.current = true;
    setLinkBusy(true);
    setLinkError(null);
    try {
      await connectTo(bench, null);
    } catch (e: any) {
      if (mounted.current) setLinkError(e?.message ?? String(e));
    } finally {
      linking.current = false;
      if (mounted.current) setLinkBusy(false);
    }
  };
  const pickBoard = () => { if (!linkBusy && !phaseBusy) router.push({ pathname: '/connect', params: { devMode: '1' } }); };

  /** Send one command, wait, re-read Config, and log the diff. The only path every button takes. */
  const run = async (cmd: DevCommand, arg: Uint8Array | undefined, line: string) => {
    if (!transport || busy != null || useDevConsole.getState().awaiting != null) return;
    setBusy(cmd);
    let before: DeviceConfig | null = cfg;
    try { before = await transport.readConfig(); } catch { /* fall back to the last read */ }
    append({ line: `> ${line}`, detail: [`sent 0x${cmd.toString(16).padStart(2, '0')}${arg ? ` [${hex(arg)}]` : ''}`], tone: 'sent' });
    try {
      await sendCommand(cmd, arg);
      await new Promise((r) => setTimeout(r, SETTLE_MS));
      const after = await transport.readConfig();
      setCfg(after);
      // E45 F2: recorded now, so the CALIBRATION_CHANGE point lands at this command, not the next connect.
      await recordCalibrationAfterCommand(transport, activeDeviceId, after);
      const d = diffConfig(cmd, before, after);
      if (d.unchanged) append({ line, detail: [noChangeHint(cmd, transport.kind === 'sim' ? null : firmware)], tone: 'unchanged' }, cmd);
      else append({ line, detail: d.changed, tone: 'changed' }, cmd);
    } catch (e: any) {
      append({ line, detail: [`failed: ${e?.message ?? String(e)}`], tone: 'error' }, cmd);
    } finally {
      setBusy(null);
    }
  };

  /** A typed number, or an alert and null. */
  const num = (s: string, what: string): number | null => {
    const n = parseInput(s);
    if (n == null) Alert.alert('Not a number', `Enter ${what} as a number.`);
    return n;
  };

  const applyVolts = () => {
    const v = num(volts, 'the applied voltage in volts'); if (v == null) return;
    void run(Command.CalVolts, argCalVolts(v), consoleLine(Command.CalVolts, v));
  };
  const applyShunt = () => {
    const v = num(shunt, 'the shunt resistance in ohms'); if (v == null) return;
    void run(Command.CalShunt, argCalShunt(v, shuntRef), consoleLine(Command.CalShunt, v, shuntRef));
  };
  const applySelf = () => {
    const v = num(self, 'the board current in milliamps'); if (v == null) return;
    void run(Command.CalSelf, argCalSelf(v, selfBypass), consoleLine(Command.CalSelf, v, selfBypass));
  };
  const applyItc = () => {
    const v = num(itc, 'the coefficient in counts per °C'); if (v == null) return;
    void run(Command.CalItc, argCalItc(v), consoleLine(Command.CalItc, v));
  };
  // ⚠️ NOTHING ON THE WIRE SHOWS THE OFFSET (contract.ts CalTemp), so a typo
  // would be stored silently: refuse what is outside the range a board can sit
  // at, and confirm against what the board reads now.
  const applyTemp = () => {
    const v = num(temp, 'the applied temperature in °C'); if (v == null) return;
    if (v < CAL_TEMP_RANGE_C.min || v > CAL_TEMP_RANGE_C.max) {
      Alert.alert('Out of range', `Enter the temperature at the board, ${CAL_TEMP_RANGE_C.min} to ${CAL_TEMP_RANGE_C.max} °C.`);
      return;
    }
    const now = useApp.getState().telemetry?.tempC;
    Alert.alert(
      `Set the board temperature to ${v} °C?`,
      (now != null ? `The board reads ${now.toFixed(1)} °C now. ` : 'The board is not reporting a temperature now. ')
      + `It will read the value you applied from now on. The board refuses an offset over ${CAL_TEMP_MAX_OFFSET_C} °C `
      + 'from its own reading (that means the sensor or the reference is wrong). The current zero is kept: the board '
      + 'moves its temperature stamp with the offset.',
      [{ text: 'Cancel', style: 'cancel' },
       { text: 'Apply', onPress: () => void run(Command.CalTemp, argCalTemp(v), consoleLine(Command.CalTemp, v)) }],
    );
  };
  const applyReset = () => Alert.alert(
    'Reset all calibration?',
    'Voltage gain, shunt value, self current, ITC, the board temperature offset and the current zero go back to '
    + 'defaults, saved on the board. '
    + 'The board is uncalibrated until you calibrate it again.',
    [{ text: 'Cancel', style: 'cancel' },
     { text: 'Reset', style: 'destructive', onPress: () => void run(Command.CalReset, undefined, consoleLine(Command.CalReset)) }],
  );
  const applyZero = () => Alert.alert(
    'Zero the current channel?',
    'Nothing may be flowing through the shunt: the vehicle cable off the busbar, or the shunt circuit open. '
    + 'The board refuses an offset large enough to be real current.',
    [{ text: 'Cancel', style: 'cancel' },
     { text: 'Zero', onPress: () => void run(Command.ZeroCurrent, undefined, consoleLine(Command.ZeroCurrent)) }],
  );
  /** A board KNOWN to predate this command's firmware floor: say so and send nothing. Unknown firmware is not refused. */
  const refusedAsTooOld = (cmd: DevCommand, what: string): boolean => {
    const floor = floorFor(cmd);
    if (isSim || floor == null || firmwareAtLeast(firmware, floor) !== false) return false;
    Alert.alert('Firmware too old', `This board runs ${firmware}; ${what} needs ${floor} or later. Nothing was sent.`);
    return true;
  };
  // The same zero with only the missing-temperature refusal waived (0x1a, firmware 0.37.0).
  // The offset band still applies, so the same no-current rule does too.
  const applyZeroNoTemp = () => refusedAsTooOld(Command.ZeroCurrentNoTemp, 'the no-temperature zero') || Alert.alert(
    'Zero without a board temperature?',
    'Nothing may be flowing through the shunt: the vehicle cable off the busbar, or the shunt circuit open. '
    + 'The board still refuses an offset large enough to be real current; only the temperature check is waived. '
    + 'With no usable board temperature the zero is stored unstamped and will not follow drift; with one it is '
    + 'stored exactly as the plain Zero.',
    [{ text: 'Cancel', style: 'cancel' },
     { text: 'Zero', onPress: () => void run(Command.ZeroCurrentNoTemp, undefined, consoleLine(Command.ZeroCurrentNoTemp)) }],
  );
  // ⚠️ `zero force` (the console's band override, up to the 2 A ceiling) IS
  // STILL CONSOLE-ONLY (Chris, 2026-10-25: an operator at a serial cable can
  // see the bench; a phone cannot) and 0x18 stays retired. The bench override
  // below is a SEPARATE, wider, BLE-reachable opcode (0x1b, firmware 0.38.0)
  // that Chris asked for knowingly on 2026-10-26 for ONE case: a bench board
  // with no shunt fitted, whose floating input reads near the rail. It is not
  // a revival of 0x18.
  const applyZeroBenchOverride = () => refusedAsTooOld(Command.ZeroCurrentBenchOverride, 'the bench override') || Alert.alert(
    'Store a zero with no check at all?',
    'This stores whatever the current channel reads right now as the zero, with no plausibility check at all - '
    + 'for a board with no shunt installed. It will be wrong once a shunt is fitted, and must be re-zeroed normally '
    + 'then. Do not use this on a board wired to a vehicle or a real shunt.',
    [{ text: 'Cancel', style: 'cancel' },
     { text: 'Store anyway', style: 'destructive',
       onPress: () => void run(Command.ZeroCurrentBenchOverride, undefined, consoleLine(Command.ZeroCurrentBenchOverride)) }],
  );

  // The simulator's version string is its own (0.6.0) and it does handle these, so it is never "too old".
  // ⚠️ THE BOARD RUNS QUEUED ZEROS ONCE, AS THE WIDEST (Ble.cpp): a plain zero
  // from another screen or central that lands in the same pass as a bench
  // override becomes one. `busy` covers this screen only.
  const isSim = transport?.kind === 'sim';
  const oldFirmware = !isSim && firmwareAtLeast(firmware, CAL_OVER_BLE_FIRMWARE) === false;
  // ⚠️ ONE COMMAND IN FLIGHT ON THIS SCREEN, CALIBRATION OR CONSOLE. A console
  // line run inside a calibration's settle window would be diffed and reported
  // as that button's result (and a typed `zero` can coalesce with a bench
  // override on the board), so each locks the other out.
  const disabled = !connected || busy != null || consoleBusy;

  // ---- the column: its height (shrinks under the keyboard) caps the calibration panel ----
  const root = useRef<View>(null);
  const [topOffset, setTopOffset] = useState(0);
  // KeyboardAvoidingView measures against the window; this screen starts below the navigation header.
  const onRootLayout = (_: LayoutChangeEvent) => {
    root.current?.measureInWindow((_x, y) => { if (Number.isFinite(y)) setTopOffset(y); });
  };
  const [colH, setColH] = useState(0);
  const [kbUp, setKbUp] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow', () => setKbUp(true));
    const hide = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', () => setKbUp(false));
    return () => { show.remove(); hide.remove(); };
  }, []);

  // ---- the calibration panel: collapsible, bounded, and out of the way while the terminal is typed in ----
  const [calOpen, setCalOpen] = useState(true);
  const [termFocused, setTermFocused] = useState(false);
  const [calEditing, setCalEditing] = useState(false);
  const calHiddenForTyping = termFocused && kbUp;
  const calShown = calOpen && !calHiddenForTyping;
  // A field unmounted with the panel sends no reliable blur.
  useEffect(() => { if (!calShown) setCalEditing(false); }, [calShown]);
  const calMax = colH > 0 ? Math.round(colH * (calEditing ? CAL_SHARE_EDITING : CAL_SHARE)) : 280;
  const onCalHeader = () => {
    if (calHiddenForTyping) { Keyboard.dismiss(); setCalOpen(true); return; }
    setCalOpen((o) => !o);
  };
  // A focused calibration field scrolls itself into view inside the (now shorter) panel.
  const calScroll = useRef<ScrollView>(null);
  const fields = useRef<Partial<Record<string, TextInput | null>>>({});
  const focusTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (focusTimer.current) clearTimeout(focusTimer.current); }, []);
  const revealField = (testID: string) => {
    setCalEditing(true);
    if (focusTimer.current) clearTimeout(focusTimer.current);
    // After the keyboard has resized the column.
    focusTimer.current = setTimeout(() => {
      focusTimer.current = null;
      const inner = (calScroll.current as any)?.getInnerViewRef?.();
      const f = fields.current[testID] as any;
      if (!inner || !f?.measureLayout) return;
      f.measureLayout(inner, (_x: number, y: number) => calScroll.current?.scrollTo({ y: Math.max(0, y - space.xl), animated: true }), () => {});
    }, 300);
  };


  const input = (testID: string, value: string, onChange: (s: string) => void, placeholder: string) => (
    <TextInput
      testID={testID}
      ref={(r) => { fields.current[testID] = r; }}
      value={value}
      onChangeText={onChange}
      onFocus={() => revealField(testID)}
      onBlur={() => setCalEditing(false)}
      placeholder={placeholder}
      placeholderTextColor={t.textFaint}
      keyboardType="numbers-and-punctuation"
      autoCapitalize="none"
      autoCorrect={false}
      returnKeyType="done"
      style={{ flex: 1, backgroundColor: t.surfaceAlt, borderRadius: radius.md, padding: space.md, color: t.text, fontSize: 15 }}
    />
  );
  const toggle = (testID: string, label: string, value: boolean, onChange: (b: boolean) => void) => (
    <Row style={{ justifyContent: 'space-between', marginTop: space.sm }}>
      <Caption style={{ flex: 1 }}>{label}</Caption>
      <Switch testID={testID} value={value} onValueChange={onChange} />
    </Row>
  );
  // The last result of one control, under it: the same lines the transcript got.
  const lastLine = (cmd: DevCommand) => {
    const r = last[cmd];
    if (!r) return null;
    const color = r.tone === 'changed' ? t.good : r.tone === 'error' ? t.bad : t.watch;
    return (
      <Caption style={{ marginTop: 4, color }}>
        Last ({r.at}): {r.detail.join(' · ')}
      </Caption>
    );
  };
  const current = (cmd: DevCommand) => cfg
    ? AFFECTED[cmd].filter((k) => k !== 'calibratedAt').map((k) => `${k} ${fmtField(k, cfg[k])}`).join(' · ')
    : '—';

  return (
    <Screen>
      <View ref={root} onLayout={onRootLayout} style={{ flex: 1 }}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          keyboardVerticalOffset={topOffset}>
          <View style={{ flex: 1 }} onLayout={(e) => setColH(e.nativeEvent.layout.height)}>

            {/* 1. Fixed status strip: live numbers, the board, and the way to connect one. Never scrolls. */}
            <View testID="dev-status" style={{ paddingHorizontal: sidePad, paddingVertical: space.sm, gap: 4,
              borderBottomWidth: 1, borderBottomColor: t.border, backgroundColor: t.surface }}>
              <LiveStrip connected={connected} />
              <Row style={{ justifyContent: 'space-between', gap: space.sm }}>
                <Caption style={{ flex: 1 }} >
                  <Text style={{ color: t.textDim }}>{activeDeviceId ?? 'no board'} · </Text>
                  <Text style={{ color: connected ? t.good : t.watch }}>{connection.phase}</Text>
                  <Text style={{ color: oldFirmware ? t.bad : t.textDim }}> · fw {firmware ?? '—'}</Text>
                </Caption>
                {!connected ? (
                  <Pressable testID="dev-connect" accessibilityRole="button" hitSlop={8} disabled={linkBusy || phaseBusy}
                    onPress={pickBoard}>
                    <Caption style={{ color: t.accent, fontWeight: '700', opacity: linkBusy || phaseBusy ? 0.4 : 1 }}>
                      {bench ? 'Pick a board' : 'Connect a board'}
                    </Caption>
                  </Pressable>
                ) : (
                  <Pressable testID="dev-reread" accessibilityRole="button" hitSlop={8} disabled={disabled}
                    onPress={() => void refresh()}>
                    <Caption style={{ color: t.accent, fontWeight: '700', opacity: disabled ? 0.4 : 1 }}>Re-read config</Caption>
                  </Pressable>
                )}
              </Row>
              {!connected && bench ? (
                <Button testID="dev-reconnect" label={linkBusy || phaseBusy ? 'Connecting…' : `Reconnect ${bench.name}`}
                  loading={linkBusy || phaseBusy} disabled={linkBusy || phaseBusy} onPress={() => void reconnect()}
                  style={{ paddingVertical: 8 }} />
              ) : null}
              {!connected && !linkBusy && (linkError ?? (connection.phase === 'error' ? connection.message : null)) ? (
                <Caption style={{ color: t.bad }}>
                  Could not connect: {linkError ?? (connection.phase === 'error' ? connection.message : '')}
                </Caption>
              ) : null}
              <DriveElsewhereNote />
              {oldFirmware ? (
                <Caption style={{ color: t.bad }}>
                  This firmware does not handle calibration over BLE; it will ignore these commands (only Zero works).
                </Caption>
              ) : null}
            </View>

            {/* 2. Calibration: a collapsible header over its own bounded scroll region. */}
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
              paddingHorizontal: sidePad, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: t.border }}>
              <Pressable testID="dev-cal-toggle" accessibilityRole="button" accessibilityState={{ expanded: calShown }}
                hitSlop={8} onPress={onCalHeader} style={{ flex: 1 }}>
                <Text style={[T.label, { color: t.text }]}>
                  {calShown ? '▾' : '▸'} Calibration{calHiddenForTyping && calOpen ? ' (hidden while typing)' : ''}
                  {busy != null ? ' · running…' : ''}
                </Text>
              </Pressable>
              {hasLog ? (
                <Pressable testID="term-clear" accessibilityRole="button" hitSlop={8} onPress={clearLog}>
                  <Caption>Clear terminal</Caption>
                </Pressable>
              ) : null}
            </View>
            {calShown ? (
              <ScrollView
                testID="dev-cal"
                ref={calScroll}
                style={{ flexGrow: 0, flexShrink: 1, maxHeight: calMax, borderBottomWidth: 1, borderBottomColor: t.border }}
                contentContainerStyle={{ paddingHorizontal: sidePad, paddingVertical: space.lg, gap: space.md }}
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode="on-drag"
              >
                <Caption style={{ color: t.bad }}>
                  ⚠️ Bench only - not for an installed car. The calibration buttons are fire-and-forget: the app re-reads
                  the board's configuration {SETTLE_MS / 1000} s later and shows what changed. Needs firmware
                  {' '}{CAL_OVER_BLE_FIRMWARE} or later.
                </Caption>

                <SectionHeader title="Voltage calibration" />
                <Card>
                  <Caption>Apply a KNOWN voltage, measured with a meter, then enter it. `cal volts &lt;V&gt;`</Caption>
                  <Row style={{ marginTop: space.sm }}>
                    {input('dev-volts', volts, setVolts, 'Applied volts, e.g. 12.600')}
                    <Button label="Apply" disabled={disabled} loading={busy === Command.CalVolts} onPress={applyVolts} />
                  </Row>
                  <Caption style={{ marginTop: space.sm }}>Now: {current(Command.CalVolts)}</Caption>
                  {lastLine(Command.CalVolts)}
                </Card>

                <SectionHeader title="Shunt calibration" />
                <Card>
                  <Caption>Shunt resistance in ohms. `cal shunt &lt;ohm&gt; [--ref]`</Caption>
                  <Row style={{ marginTop: space.sm }}>
                    {input('dev-shunt', shunt, setShunt, 'Ohms, e.g. 0.0001')}
                    <Button label="Apply" disabled={disabled} loading={busy === Command.CalShunt} onPress={applyShunt} />
                  </Row>
                  {toggle('dev-shunt-ref', 'Verified against a reference (known current or four-wire measurement)', shuntRef, setShuntRef)}
                  <Caption style={{ marginTop: space.sm }}>Now: {current(Command.CalShunt)}</Caption>
                  {lastLine(Command.CalShunt)}
                </Card>

                <SectionHeader title="Self-current" />
                <Card>
                  <Caption>The board's own supply current from a meter in the fused B+ feed, in mA (0 clears). `cal self &lt;mA&gt; [--bypass]`</Caption>
                  <Row style={{ marginTop: space.sm }}>
                    {input('dev-self', self, setSelf, 'Milliamps, e.g. 45.5')}
                    <Button label="Apply" disabled={disabled} loading={busy === Command.CalSelf} onPress={applySelf} />
                  </Row>
                  {toggle('dev-self-bypass', 'Bypass confirmed (the path test showed the reported current did not follow the meter)', selfBypass, setSelfBypass)}
                  <Caption style={{ marginTop: space.sm }}>Now: {current(Command.CalSelf)} (the value itself is not reported back)</Caption>
                  {lastLine(Command.CalSelf)}
                </Card>

                <SectionHeader title="Current temperature coefficient (ITC)" />
                <Card>
                  <Caption>Current-offset drift in counts/°C; may be negative, 0 = no correction. Measure it - a wrong sign doubles the error. `cal itc &lt;n&gt;`</Caption>
                  <Row style={{ marginTop: space.sm }}>
                    {input('dev-itc', itc, setItc, 'Counts/°C, e.g. -70')}
                    <Button label="Apply" disabled={disabled} loading={busy === Command.CalItc} onPress={applyItc} />
                  </Row>
                  <Caption style={{ marginTop: space.sm }}>Now: {current(Command.CalItc)}</Caption>
                  {lastLine(Command.CalItc)}
                </Card>

                <SectionHeader title="Board temperature calibration" />
                <Card>
                  <Caption>
                    Put a KNOWN temperature at the board itself - a reference thermometer against it, not the dashboard or cabin
                    ambient - then enter it. Corrects the board's temperature sensor by a fixed offset. `cal temp &lt;°C&gt;`
                  </Caption>
                  <Row style={{ marginTop: space.sm }}>
                    {input('dev-temp', temp, setTemp, 'Applied temp, e.g. 27.2')}
                    <Button label="Apply" testID="dev-temp-apply" disabled={disabled} loading={busy === Command.CalTemp} onPress={applyTemp} />
                  </Row>
                  <Caption style={{ marginTop: space.sm }}>Now: {current(Command.CalTemp) || 'only the calibration date is reported'}</Caption>
                  {lastLine(Command.CalTemp)}
                  {/* ⚠️ NO CONFIG FIELD CARRIES THE OFFSET (contract.ts CalTemp): the live strip IS the confirmation. */}
                  <Caption style={{ marginTop: space.sm }}>
                    The board does not report the offset back - only that something was stored. Watch the live °C at the
                    top of the screen: once this takes, it reads the temperature you applied. Needs firmware {CAL_TEMP_FIRMWARE}+.
                  </Caption>
                </Card>

                <SectionHeader title="Zero the current channel" />
                <Card>
                  <Caption>Now: {current(Command.ZeroCurrent)}</Caption>
                  <Button label="Zero" variant="secondary" style={{ marginTop: space.sm }} disabled={disabled}
                    loading={busy === Command.ZeroCurrent} onPress={applyZero} />
                  {lastLine(Command.ZeroCurrent)}
                  <Button label="Zero (no temperature needed)" variant="secondary" style={{ marginTop: space.sm }} disabled={disabled}
                    loading={busy === Command.ZeroCurrentNoTemp} onPress={applyZeroNoTemp} />
                  {lastLine(Command.ZeroCurrentNoTemp)}
                  <Caption style={{ marginTop: space.sm }}>
                    For a board with no temperature sensor answering; the offset band still applies. Needs firmware {ZERO_NO_TEMP_FIRMWARE}+.
                  </Caption>
                  <Button label="Bench override: zero with no shunt" variant="danger" style={{ marginTop: space.md }} disabled={disabled}
                    loading={busy === Command.ZeroCurrentBenchOverride} onPress={applyZeroBenchOverride} />
                  {lastLine(Command.ZeroCurrentBenchOverride)}
                  <Caption style={{ marginTop: 4, color: t.bad }}>
                    No shunt fitted only. Stores any reading, unchecked - the zero is bogus and must be redone with a normal Zero
                    once a real shunt is installed. A zero past ±32767 counts reads back clamped. Needs firmware {ZERO_BENCH_OVERRIDE_FIRMWARE}+.
                  </Caption>
                  <Caption style={{ marginTop: space.sm }}>
                    The console's `zero force` (the band override up to 2 A) is still serial-console only. The bench override
                    above is a different, app-exposed mechanism, not that one.
                  </Caption>
                </Card>

                <SectionHeader title="Crank history" />
                <Card>
                  <RecoverStarts deviceId={activeDeviceId} />
                </Card>

                <SectionHeader title="Reset" />
                <Card>
                  <Button label="Reset all calibration" variant="danger" disabled={disabled}
                    loading={busy === Command.CalReset} onPress={applyReset} />
                  {lastLine(Command.CalReset)}
                </Card>
                {isSim ? <Body dim>
                  Simulated board: calibration commands are echoed into its configuration and terminal lines get canned replies
                  (help, sim slow / shuffle / drop / truncate / silent, the denylist). Nothing here runs the board's real
                  calibration or Console.cpp.
                </Body> : null}
              </ScrollView>
            ) : null}

            {/* 3 and 4: the transcript and the input row. */}
            <TerminalPane connected={connected} calibrating={busy != null} kbUp={kbUp} bottomInset={insets.bottom}
              onFocusChange={setTermFocused} />
          </View>
        </KeyboardAvoidingView>
      </View>
    </Screen>
  );
}

/**
 * The terminal: the transcript (its own ScrollView, following new output only
 * while it is at its end) and the input row below it, outside every scroll
 * region. It alone subscribes to the transcript and the draft.
 */
function TerminalPane({ connected, calibrating, kbUp, bottomInset, onFocusChange }: {
  connected: boolean; calibrating: boolean; kbUp: boolean; bottomInset: number; onFocusChange: (focused: boolean) => void;
}) {
  const t = useTheme();
  const sendCommand = useApp((s) => s.sendCommand);
  const { log, draft, draftError, awaiting } = useDevConsole(useShallow((s) => ({
    log: s.log, draft: s.draft, draftError: s.draftError, awaiting: s.awaiting,
  })));

  // ---- the transcript: follow its end ----
  const scroll = useRef<ScrollView>(null);
  const following = useRef(true);
  const [behind, setBehind] = useState(false);
  const toEnd = useCallback((animated: boolean) => {
    following.current = true;
    setBehind(false);
    scroll.current?.scrollToEnd({ animated });
  }, []);
  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const at = atBottom(e.nativeEvent);
    following.current = at;
    if (at) setBehind(false);
  };
  // New content: follow it if the operator is at the end; otherwise say there is more.
  const onContentSizeChange = () => {
    if (following.current) scroll.current?.scrollToEnd({ animated: true });
    else setBehind(true);
  };
  // The viewport shrank (keyboard up, panel opened) or grew: keep the end pinned if it was.
  const onViewportLayout = () => { if (following.current) scroll.current?.scrollToEnd({ animated: false }); };

  // Not while a calibration's poll-and-diff is running (see `disabled` in DeveloperScreen).
  // ⚠️ A `cal ...` / `zero ...` TYPED HERE IS A CALIBRATION TOO (OPEN_WORK E45 F2): store.sendCommand logs
  // it to app_events, and here the Config re-read after the same settle the controls use is recorded as a
  // calibration snapshot at the command, as the controls' run() does (lib/calibrationSnapshot).
  const send = () => {
    if (calibrating) return;
    void sendDraft(async (cmd, arg) => {
      await sendCommand(cmd, arg);
      const line = String.fromCharCode(...Array.from(arg));
      if (cmd === Command.ConsoleLine && isCalibrationConsoleLine(line)) {
        const { transport, activeDeviceId } = useApp.getState();
        setTimeout(() => {
          void (async () => {
            try { await recordCalibrationAfterCommand(transport, activeDeviceId, await transport?.readConfig()); }
            catch { /* provenance only: the line's own reply is in the transcript */ }
          })();
        }, SETTLE_MS);
      }
    }, CAL_OVER_BLE_FIRMWARE);
  };

  return (
    <>
      {/* 3. The transcript: its own scroll region, filling what is left. */}
      <View style={{ flex: 1, minHeight: 72 }}>
        <ScrollView
          testID="term-log"
          ref={scroll}
          style={{ flex: 1, backgroundColor: '#0B0F14' }}
          contentContainerStyle={{ padding: space.md, flexGrow: 1 }}
          onScroll={onScroll}
          scrollEventThrottle={64}
          onContentSizeChange={onContentSizeChange}
          onLayout={onViewportLayout}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive"
        >
          {log.length === 0 ? (
            <Text style={[T.mono, { color: '#8994A3' }]}>
              Terminal: any serial-console command, run by the board; its output appears here exactly as the serial
              console prints it, with the calibration results above. One line at a time. crash erase, zero force and
              the bulk exports are refused by the board.
            </Text>
          ) : log.map((e) => <Entry key={e.id} e={e} />)}
        </ScrollView>
        {behind ? (
          <Pressable testID="term-jump" accessibilityRole="button" onPress={() => toEnd(true)}
            style={{ position: 'absolute', alignSelf: 'center', bottom: space.md, backgroundColor: t.accent,
              borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 6 }}>
            <Text style={[T.caption, { color: '#fff', fontWeight: '700' }]}>New output ↓ Jump to latest</Text>
          </Pressable>
        ) : null}
      </View>

      {/* 4. The input row: outside every ScrollView, so it never scrolls away or gets written into. */}
      <View style={{ borderTopWidth: 1, borderTopColor: t.border, backgroundColor: t.surface,
        paddingHorizontal: space.md, paddingTop: space.sm, paddingBottom: kbUp ? space.sm : Math.max(space.sm, bottomInset) }}>
        {draftError ? <Caption style={{ color: t.bad, marginBottom: 4 }}>{draftError}</Caption> : null}
        {awaiting != null ? (
          <Caption style={{ marginBottom: 4 }}>Waiting for the reply to "{awaiting}" - Send unlocks when its last frame arrives.</Caption>
        ) : null}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
          <TextInput
            testID="dev-term"
            value={draft}
            onChangeText={setDraft}
            onSubmitEditing={send}
            onFocus={() => onFocusChange(true)}
            onBlur={() => onFocusChange(false)}
            blurOnSubmit={false}
            placeholder="e.g. help, status, cal"
            placeholderTextColor={t.textFaint}
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            returnKeyType="send"
            style={[T.mono, { flex: 1, backgroundColor: t.surfaceAlt, borderRadius: radius.md, padding: space.md, color: t.text, fontSize: 15 }]}
          />
          <Button label="Send" testID="dev-term-send" disabled={!connected || calibrating || awaiting != null} loading={awaiting != null} onPress={send} />
        </View>
      </View>
    </>
  );
}

/**
 * The live readout. It alone subscribes to telemetry (pushed at the stream
 * rate as soon as a central connects; nothing new is subscribed), so a tick
 * re-renders this strip and nothing else.
 */
function LiveStrip({ connected }: { connected: boolean }) {
  const t = useTheme();
  const telemetry = useApp((s) => s.telemetry);
  return (
    <View testID="dev-live">
      <Row style={{ justifyContent: 'space-between' }}>
        <LiveFigure label="V" value={telemetry?.volts?.toFixed(3)} />
        <LiveFigure label="A" value={telemetry?.amps?.toFixed(3)} />
        <LiveFigure label="°C" value={telemetry?.tempC?.toFixed(1)} />
        <LiveFigure label="SoC" value={telemetry?.soc != null ? `${(telemetry.soc * 100).toFixed(0)}%` : undefined} />
      </Row>
      {/* ⚠️ THE CURRENT IS RAW BOARD OUTPUT. On a board never zeroed it carries the amplifier offset (±200 mA worst case). */}
      <Caption style={{ color: t.textDim }}>
        {telemetry ? `Live, uptime ${fmtUptime(telemetry.uptimeMs)}` : connected ? 'Waiting for telemetry…' : 'Not connected'}
        {' · raw board readings; current is only as good as the zero'}
      </Caption>
    </View>
  );
}

function LiveFigure({ label, value }: { label: string; value: string | undefined }) {
  const t = useTheme();
  return (
    <View style={{ alignItems: 'center', flex: 1 }}>
      <Text style={[T.heading, { color: t.text, fontVariant: ['tabular-nums'] }]}>{value ?? '—'}</Text>
      <Caption>{label}</Caption>
    </View>
  );
}

/** One transcript entry. Entries never change once appended, so a long transcript re-renders only the new ones. */
const Entry = memo(function Entry({ e }: { e: LogEntry }) {
  return (
    <View style={{ marginBottom: space.sm }}>
      <Text style={[T.mono, { color: TONE_COLOR[e.tone] }]}>{e.at} {e.line}</Text>
      {e.detail.map((d, i) => (
        <Text key={i} style={[T.mono, { color: e.tone === 'refused' || e.tone === 'truncated' ? TONE_COLOR[e.tone] : '#C9D1D9', paddingLeft: space.md }]}>{d}</Text>
      ))}
      {e.text != null ? (
        <Text selectable style={[T.mono, { color: e.tone === 'refused' ? TONE_COLOR.refused : '#C9D1D9', fontSize: 11 }]}>
          {e.text.replace(/\r\n/g, '\n')}
        </Text>
      ) : null}
    </View>
  );
});

function fmtUptime(ms: number): string {
  const s = Math.floor(ms / 1000);
  return s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
