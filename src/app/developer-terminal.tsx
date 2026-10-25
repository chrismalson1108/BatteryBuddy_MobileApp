import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View,
  type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useShallow } from 'zustand/react/shallow';

import { useApp } from '../state/store';
import {
  atBottom, attachConsole, clearLog, sendDraft, setDraft, useDevConsole, type LogEntry,
} from '../state/devConsole';
import { CAL_OVER_BLE_FIRMWARE } from '../domain/devCalibration';
import { Button, Caption, Screen } from '../ui/components';
import { radius, space, type as T, useTheme } from '../ui/theme';

/**
 * ⚠️ DEVELOPER MODE TERMINAL - BENCH ONLY. The serial console over BLE, laid
 * out like a chat: the transcript scrolls on its own above, the line being
 * composed sits in a fixed row below it, and nothing that arrives can land in
 * that row.
 *
 * Why a screen of its own: on a serial monitor (pio device monitor, screen)
 * output streams into the same place the operator is typing and steps on the
 * keystrokes. Inside /developer's page scroll the input scrolled away as the
 * transcript grew, and nothing brought new output into view. Here:
 *   - the draft lives in state/devConsole.ts and only a keystroke or a
 *     successful send changes it;
 *   - the transcript is its own ScrollView (flex: 1) that follows new output
 *     while it is scrolled to the end, and stops following when the operator
 *     scrolls up to read (a "Jump to latest" pill brings it back);
 *   - the input row is outside that ScrollView, inside a KeyboardAvoidingView,
 *     so the keyboard pushes the whole column up instead of covering it, and a
 *     viewport that shrinks under the keyboard re-pins the transcript's end.
 */

const TONE_COLOR: Record<LogEntry['tone'], string> = {
  sent: '#E6EDF3', changed: '#3FB950', unchanged: '#F2A93B', error: '#F0554B',
  reply: '#8994A3', refused: '#F2A93B', truncated: '#F2A93B',
};

export default function DeveloperTerminalScreen() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { transport, connection, sendCommand, telemetry } = useApp(useShallow((s) => ({
    transport: s.transport, connection: s.connection, sendCommand: s.sendCommand, telemetry: s.telemetry,
  })));
  const connected = transport != null && connection.phase === 'ready';
  const { log, draft, draftError, awaiting } = useDevConsole(useShallow((s) => ({
    log: s.log, draft: s.draft, draftError: s.draftError, awaiting: s.awaiting,
  })));

  useEffect(() => (transport ? attachConsole(transport) : undefined), [transport]);

  // ---- follow the end of the transcript ----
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
  // The viewport shrank (keyboard up) or grew: keep the end pinned if it was.
  const onViewportLayout = () => { if (following.current) scroll.current?.scrollToEnd({ animated: false }); };

  // KeyboardAvoidingView measures against the window; this screen starts below
  // the navigation header, so it needs the header's height as its offset.
  const root = useRef<View>(null);
  const [topOffset, setTopOffset] = useState(0);
  const onRootLayout = (_: LayoutChangeEvent) => {
    root.current?.measureInWindow((_x, y) => { if (Number.isFinite(y)) setTopOffset(y); });
  };

  // The home-indicator inset only matters with the keyboard down; with it up the row sits on the keyboard.
  const [kbUp, setKbUp] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow', () => setKbUp(true));
    const hide = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', () => setKbUp(false));
    return () => { show.remove(); hide.remove(); };
  }, []);

  const send = () => { void sendDraft(sendCommand, CAL_OVER_BLE_FIRMWARE); };

  return (
    <Screen>
      <View ref={root} onLayout={onRootLayout} style={{ flex: 1 }}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          keyboardVerticalOffset={topOffset}>
          {/* Fixed one-line readout: live numbers stay OUT of the transcript and out of the input. */}
          <View testID="term-live" style={{ flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: space.lg,
            paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: t.border }}>
            <Text style={[T.mono, { color: t.textDim }]}>
              {telemetry
                ? `${telemetry.volts?.toFixed(3) ?? '—'} V  ${telemetry.amps?.toFixed(3) ?? '—'} A  ${telemetry.tempC?.toFixed(1) ?? '—'} °C`
                : connected ? 'waiting for telemetry…' : 'not connected'}
            </Text>
            {log.length ? <Pressable onPress={clearLog}><Caption>Clear</Caption></Pressable> : null}
          </View>

          <View style={{ flex: 1 }}>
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
                  Any serial-console command, run by the board; its output appears here exactly as the serial console
                  prints it. One line at a time. crash erase, zero force and the bulk exports are refused by the board.
                </Text>
              ) : log.map((e) => <Entry key={e.id} e={e} />)}
            </ScrollView>
            {behind ? (
              <Pressable testID="term-jump" onPress={() => toEnd(true)}
                style={{ position: 'absolute', alignSelf: 'center', bottom: space.md, backgroundColor: t.accent,
                  borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 6 }}>
                <Text style={[T.caption, { color: '#fff', fontWeight: '700' }]}>New output ↓ Jump to latest</Text>
              </Pressable>
            ) : null}
          </View>

          {/* The input row: outside the transcript's ScrollView, so it never scrolls away or gets written into. */}
          <View style={{ borderTopWidth: 1, borderTopColor: t.border, backgroundColor: t.surface,
            paddingHorizontal: space.md, paddingTop: space.sm, paddingBottom: kbUp ? space.sm : Math.max(space.sm, insets.bottom) }}>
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
                blurOnSubmit={false}
                placeholder="e.g. help, status, cal"
                placeholderTextColor={t.textFaint}
                autoCapitalize="none"
                autoCorrect={false}
                spellCheck={false}
                returnKeyType="send"
                style={[T.mono, { flex: 1, backgroundColor: t.surfaceAlt, borderRadius: radius.md, padding: space.md, color: t.text, fontSize: 15 }]}
              />
              <Button label="Send" disabled={!connected || awaiting != null} loading={awaiting != null} onPress={send} />
            </View>
          </View>
        </KeyboardAvoidingView>
      </View>
    </Screen>
  );
}

function Entry({ e }: { e: LogEntry }) {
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
}
