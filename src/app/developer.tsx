import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Pressable, ScrollView, Switch, Text, TextInput, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';
import { useRouter } from '../ui/nav';

import { useApp } from '../state/store';
import { Command, type DeviceConfig } from '../device/contract';
import { argCalItc, argCalSelf, argCalShunt, argCalVolts } from '../device/codec';
import { argConsoleLine } from '../device/consoleOut';
import { firmwareAtLeast } from '../domain/resetReason';
import {
  AFFECTED, CAL_OVER_BLE_FIRMWARE, consoleLine, diffConfig, fmtField, noChangeHint, parseInput, type DevCommand,
} from '../domain/devCalibration';
import { Body, Button, Caption, Card, Heading, KeyValue, Row, Screen, SectionHeader, Title } from '../ui/components';
import { radius, space, type as T, useTheme } from '../ui/theme';

/**
 * ⚠️ DEVELOPER MODE - BENCH ONLY. The serial console's calibration commands
 * (`cal volts / shunt / self / itc / reset`, `zero`, `zero force`) over BLE,
 * firmware 0.36.0+, for bringing a board up on the bench with no vehicle set
 * up and no USB cable open. Reached only through the hidden unlock in
 * Settings > About (seven taps on the version).
 *
 * Every command is fire-and-forget, so each one is followed by the same
 * poll-and-diff the diagnostics screen's zero uses: wait ~1.5 s, re-read
 * Config, and print what moved. "No change detected" is the honest answer
 * when nothing did - the board's refusal reasons go to the serial log only.
 */

/** How long the board gets to run a queued command before Config is re-read. */
const SETTLE_MS = 1500;

/** How long a console line may wait for its LAST frame before the terminal gives up and unlocks. */
const CONSOLE_REPLY_TIMEOUT_MS = 15_000;

/**
 * One transcript entry. `text` is a console reply, shown VERBATIM (the board's
 * "[ millis] " stamps included); only CRLF becomes a newline for display.
 */
interface LogEntry {
  id: number; at: string; line: string; detail: string[]; text?: string;
  tone: 'sent' | 'changed' | 'unchanged' | 'error' | 'reply' | 'refused' | 'truncated';
}

const TONE_COLOR: Record<LogEntry['tone'], string> = {
  sent: '#E6EDF3', changed: '#3FB950', unchanged: '#F2A93B', error: '#F0554B',
  reply: '#8994A3', refused: '#F2A93B', truncated: '#F2A93B',
};

export default function DeveloperScreen() {
  const t = useTheme();
  const router = useRouter();
  // The live readout reads the store's telemetry slot, as diagnostics does - the board
  // pushes it at the stream rate as soon as a central connects; nothing new is subscribed.
  const { transport, connection, activeDeviceId, sendCommand, telemetry } = useApp(useShallow((s) => ({
    transport: s.transport, connection: s.connection, activeDeviceId: s.activeDeviceId, sendCommand: s.sendCommand,
    telemetry: s.telemetry,
  })));
  const connected = transport != null && connection.phase === 'ready';

  const [cfg, setCfg] = useState<DeviceConfig | null>(null);
  const [firmware, setFirmware] = useState<string | null>(null);
  const [busy, setBusy] = useState<DevCommand | null>(null);
  const [log, setLog] = useState<LogEntry[]>([]);
  const nextId = useRef(1);
  const scroll = useRef<ScrollView>(null);

  const [volts, setVolts] = useState('');
  const [shunt, setShunt] = useState('');
  const [shuntRef, setShuntRef] = useState(false);
  const [self, setSelf] = useState('');
  const [selfBypass, setSelfBypass] = useState(false);
  const [itc, setItc] = useState('');
  // The free-text terminal: one line in flight at a time (the board answers a
  // line sent before the last reply's LAST frame with "busy" and does not run it).
  const [termLine, setTermLine] = useState('');
  const [termError, setTermError] = useState<string | null>(null);
  const [awaiting, setAwaiting] = useState<string | null>(null);
  const awaitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const append = useCallback((e: Omit<LogEntry, 'id' | 'at'>) => {
    const at = new Date().toLocaleTimeString([], { hour12: false });
    setLog((l) => [...l, { ...e, id: nextId.current++, at }]);
  }, []);

  const refresh = useCallback(async () => {
    if (!transport) return;
    try { setCfg(await transport.readConfig()); } catch (e: any) { append({ line: 'read config', detail: [e?.message ?? String(e)], tone: 'error' }); }
    try { setFirmware((await transport.readInfo()).firmware); } catch { /* the banner says "unknown" */ }
  }, [transport, append]);

  useEffect(() => { if (connected) void refresh(); }, [connected, refresh]);

  // Whole console replies (CHR_CONSOLE_OUT, reassembled in the transport). Each
  // one ends the line in flight and unlocks Send.
  useEffect(() => {
    if (!transport) return;
    const off = transport.subscribeConsoleOutput((text, flags) => {
      if (awaitTimer.current) { clearTimeout(awaitTimer.current); awaitTimer.current = null; }
      setAwaiting(null);
      const notes: string[] = [];
      if (flags.refused) notes.push('REFUSED by the board - not run');
      if (flags.truncated) notes.push('TRUNCATED - output passed the board\'s 4 KB capture; use serial for the rest');
      if (flags.dropped > 0) notes.push(`${flags.dropped} frame${flags.dropped === 1 ? '' : 's'} missing - the reply has a gap`);
      append({
        line: '< reply', detail: notes, text: text.length ? text : '(no output)',
        tone: flags.refused ? 'refused' : flags.truncated || flags.dropped > 0 ? 'truncated' : 'reply',
      });
    });
    return () => { off(); if (awaitTimer.current) clearTimeout(awaitTimer.current); };
  }, [transport, append]);
  // A dropped link ends any wait: the reply is not coming.
  useEffect(() => { if (!connected) setAwaiting(null); }, [connected]);

  /** Send one command, wait, re-read Config, and log the diff. The only path every button takes. */
  const run = async (cmd: DevCommand, arg: Uint8Array | undefined, line: string) => {
    if (!transport || busy != null) return;
    setBusy(cmd);
    let before: DeviceConfig | null = cfg;
    try { before = await transport.readConfig(); } catch { /* fall back to the last read */ }
    append({ line: `> ${line}`, detail: [`sent 0x${cmd.toString(16).padStart(2, '0')}${arg ? ` [${hex(arg)}]` : ''}`], tone: 'sent' });
    try {
      await sendCommand(cmd, arg);
      await new Promise((r) => setTimeout(r, SETTLE_MS));
      const after = await transport.readConfig();
      setCfg(after);
      const d = diffConfig(cmd, before, after);
      if (d.unchanged) append({ line, detail: [noChangeHint(cmd, transport.kind === 'sim' ? null : firmware)], tone: 'unchanged' });
      else append({ line, detail: d.changed, tone: 'changed' });
    } catch (e: any) {
      append({ line, detail: [`failed: ${e?.message ?? String(e)}`], tone: 'error' });
    } finally {
      setBusy(null);
    }
  };

  /** Send the typed line as Command.ConsoleLine. Refused here, with the reason, if the board would refuse it. */
  const sendLine = async () => {
    if (!transport || awaiting != null) return;
    const line = termLine;
    let arg: Uint8Array;
    try { arg = argConsoleLine(line); } catch (e: any) { setTermError(e?.message ?? String(e)); return; }
    setTermError(null);
    setAwaiting(line);
    append({ line: `> ${line}`, detail: [], tone: 'sent' });
    awaitTimer.current = setTimeout(() => {
      awaitTimer.current = null;
      setAwaiting(null);
      append({ line: line, detail: [`No reply in ${CONSOLE_REPLY_TIMEOUT_MS / 1000} s. Firmware before ${CAL_OVER_BLE_FIRMWARE} has no remote console; otherwise the link may have dropped mid-reply.`], tone: 'error' });
    }, CONSOLE_REPLY_TIMEOUT_MS);
    try {
      await sendCommand(Command.ConsoleLine, arg);
      setTermLine('');
    } catch (e: any) {
      if (awaitTimer.current) { clearTimeout(awaitTimer.current); awaitTimer.current = null; }
      setAwaiting(null);
      append({ line: line, detail: [`failed: ${e?.message ?? String(e)}`], tone: 'error' });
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
  const applyReset = () => Alert.alert(
    'Reset all calibration?',
    'Voltage gain, shunt value, self current, ITC and the current zero go back to defaults, saved on the board. '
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
  // ⚠️ TWO CONFIRMATIONS, ON PURPOSE. Until firmware 0.36.0 `zero force` was
  // console-only (Console.cpp: "an operator at a serial cable can see the
  // bench; a phone in a car park cannot"). This is that rule reversed, for a
  // bench operator behind a hidden unlock - so it asks twice.
  const applyZeroForce = () => Alert.alert(
    'Zero FORCE - bypasses a safety check',
    'Stores an offset outside the normal safety band. Only use with the shunt circuit open and no current flowing. '
    + 'This bypasses a safety check that is normally enforced.',
    [{ text: 'Cancel', style: 'cancel' },
     { text: 'Continue', style: 'destructive', onPress: () => Alert.alert(
       'Are you sure?',
       'If any current is flowing, it is stored as the zero and every current, amp-hour and state-of-charge figure '
       + 'from this board is wrong by that much until it is zeroed again. The board records the zero as FORCED. '
       + 'Never on an installed car.',
       [{ text: 'Cancel', style: 'cancel' },
        { text: 'Force zero', style: 'destructive',
          onPress: () => void run(Command.ZeroCurrentForce, undefined, consoleLine(Command.ZeroCurrentForce)) }],
     ) }],
  );

  // The simulator's version string is its own (0.6.0) and it does handle these, so it is never "too old".
  const isSim = transport?.kind === 'sim';
  const oldFirmware = !isSim && firmwareAtLeast(firmware, CAL_OVER_BLE_FIRMWARE) === false;
  const disabled = !connected || busy != null;

  const input = (testID: string, value: string, onChange: (s: string) => void, placeholder: string) => (
    <TextInput
      testID={testID}
      value={value}
      onChangeText={onChange}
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
  const current = (cmd: DevCommand) => cfg
    ? AFFECTED[cmd].filter((k) => k !== 'calibratedAt').map((k) => `${k} ${fmtField(k, cfg[k])}`).join(' · ')
    : '—';

  return (
    <Screen>
      <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
        contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: 80 }}>
        <Card style={{ borderColor: t.bad, borderWidth: 2 }}>
          <Title>⚠️ Developer Mode</Title>
          <Heading style={{ color: t.bad, marginTop: 2 }}>Bench only - not for an installed car</Heading>
          <Caption style={{ marginTop: space.sm }}>
            The serial console over Bluetooth: quick calibration controls, and a terminal for any console command. The
            calibration buttons are fire-and-forget: the app re-reads the board's configuration {SETTLE_MS / 1000} s
            later and shows what changed. Needs firmware {CAL_OVER_BLE_FIRMWARE} or later.
          </Caption>
        </Card>

        <Card>
          <Row style={{ justifyContent: 'space-between' }}>
            <Heading>Live</Heading>
            <Caption>{telemetry ? `uptime ${fmtUptime(telemetry.uptimeMs)}` : connected ? 'waiting for telemetry…' : 'not connected'}</Caption>
          </Row>
          <Row style={{ justifyContent: 'space-between', marginTop: space.sm }}>
            <LiveFigure label="V" value={telemetry?.volts?.toFixed(3)} />
            <LiveFigure label="A" value={telemetry?.amps?.toFixed(3)} />
            <LiveFigure label="°C" value={telemetry?.tempC?.toFixed(1)} />
            <LiveFigure label="SoC" value={telemetry?.soc != null ? `${(telemetry.soc * 100).toFixed(0)}%` : undefined} />
          </Row>
          {/* ⚠️ THE CURRENT IS RAW BOARD OUTPUT. On a board never zeroed it carries the amplifier offset (±200 mA worst case). */}
          <Caption style={{ marginTop: space.sm }}>Raw board readings, about twice a second. Current is only as good as the zero.</Caption>
        </Card>

        <Card>
          <KeyValue k="Board" v={activeDeviceId ?? 'none'} />
          <KeyValue k="Link" v={connection.phase} color={connected ? t.good : t.watch} />
          <KeyValue k="Firmware" v={firmware ?? '—'} color={oldFirmware ? t.bad : undefined} />
          {oldFirmware ? (
            <Caption style={{ color: t.bad }}>
              This firmware does not handle calibration over BLE; it will ignore these commands (only Zero works).
            </Caption>
          ) : null}
          {!connected ? (
            <Button label="Connect a board" style={{ marginTop: space.sm }}
              onPress={() => router.push({ pathname: '/connect', params: { devMode: '1' } })} />
          ) : (
            <Button label="Re-read config" variant="secondary" style={{ marginTop: space.sm }} disabled={disabled}
              onPress={() => void refresh()} />
          )}
        </Card>

        <SectionHeader title="Voltage calibration" />
        <Card>
          <Caption>Apply a KNOWN voltage, measured with a meter, then enter it. `cal volts &lt;V&gt;`</Caption>
          <Row style={{ marginTop: space.sm }}>
            {input('dev-volts', volts, setVolts, 'Applied volts, e.g. 12.600')}
            <Button label="Apply" disabled={disabled} loading={busy === Command.CalVolts} onPress={applyVolts} />
          </Row>
          <Caption style={{ marginTop: space.sm }}>Now: {current(Command.CalVolts)}</Caption>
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
        </Card>

        <SectionHeader title="Current temperature coefficient (ITC)" />
        <Card>
          <Caption>Current-offset drift in counts/°C; may be negative, 0 = no correction. Measure it - a wrong sign doubles the error. `cal itc &lt;n&gt;`</Caption>
          <Row style={{ marginTop: space.sm }}>
            {input('dev-itc', itc, setItc, 'Counts/°C, e.g. -70')}
            <Button label="Apply" disabled={disabled} loading={busy === Command.CalItc} onPress={applyItc} />
          </Row>
          <Caption style={{ marginTop: space.sm }}>Now: {current(Command.CalItc)}</Caption>
        </Card>

        <SectionHeader title="Zero the current channel" />
        <Card>
          <Caption>Now: {current(Command.ZeroCurrent)}</Caption>
          <Button label="Zero" variant="secondary" style={{ marginTop: space.sm }} disabled={disabled}
            loading={busy === Command.ZeroCurrent} onPress={applyZero} />
          <Button label="Zero FORCE" variant="danger" style={{ marginTop: space.sm }} disabled={disabled}
            loading={busy === Command.ZeroCurrentForce} onPress={applyZeroForce} />
          <Caption style={{ marginTop: space.sm, color: t.bad }}>
            Zero FORCE stores an offset outside the normal band (2 A ceiling) and marks the zero FORCED. Shunt circuit open only.
          </Caption>
        </Card>

        <SectionHeader title="Reset" />
        <Card>
          <Button label="Reset all calibration" variant="danger" disabled={disabled}
            loading={busy === Command.CalReset} onPress={applyReset} />
        </Card>

        <SectionHeader title="Terminal" />
        <Card>
          <Caption>
            Any serial-console command, run by the board; its output appears below exactly as the serial console prints it.
            One line at a time. crash erase, zero force and the bulk exports are refused by the board.
          </Caption>
          <Row style={{ marginTop: space.sm }}>
            <TextInput
              testID="dev-term"
              value={termLine}
              onChangeText={(v) => { setTermLine(v); if (termError) setTermError(null); }}
              onSubmitEditing={() => void sendLine()}
              placeholder="e.g. help, status, cal"
              placeholderTextColor={t.textFaint}
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              returnKeyType="send"
              style={[T.mono, { flex: 1, backgroundColor: t.surfaceAlt, borderRadius: radius.md, padding: space.md, color: t.text, fontSize: 15 }]}
            />
            <Button label="Send" disabled={!connected || awaiting != null}
              loading={awaiting != null} onPress={() => void sendLine()} />
          </Row>
          {termError ? <Caption style={{ color: t.bad, marginTop: space.sm }}>{termError}</Caption> : null}
          {awaiting != null ? (
            <Caption style={{ marginTop: space.sm }}>Waiting for the reply to "{awaiting}" - Send unlocks when its last frame arrives.</Caption>
          ) : null}
        </Card>

        <SectionHeader title="Console" action={log.length ? <Pressable onPress={() => setLog([])}><Caption>Clear</Caption></Pressable> : undefined} />
        <View testID="dev-console" style={{ backgroundColor: '#0B0F14', borderRadius: radius.md, padding: space.md, minHeight: 120 }}>
          {log.length === 0 ? (
            <Text style={[T.mono, { color: '#8994A3' }]}>No commands sent yet.</Text>
          ) : log.map((e) => (
            <View key={e.id} style={{ marginBottom: space.sm }}>
              <Text style={[T.mono, { color: TONE_COLOR[e.tone] }]}>
                {e.at} {e.line}
              </Text>
              {e.detail.map((d, i) => (
                <Text key={i} style={[T.mono, { color: e.tone === 'refused' || e.tone === 'truncated' ? TONE_COLOR[e.tone] : '#C9D1D9', paddingLeft: space.md }]}>{d}</Text>
              ))}
              {e.text != null ? (
                <Text selectable style={[T.mono, { color: e.tone === 'refused' ? TONE_COLOR.refused : '#C9D1D9', fontSize: 11 }]}>
                  {e.text.replace(/\r\n/g, '\n')}
                </Text>
              ) : null}
            </View>
          ))}
        </View>
        {isSim ? <Body dim>
          Simulated board: calibration commands are echoed into its configuration and terminal lines get canned replies
          (help, sim slow / shuffle / drop / truncate / silent, the denylist). Nothing here runs the board's real
          calibration or Console.cpp.
        </Body> : null}
      </ScrollView>
    </Screen>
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

function fmtUptime(ms: number): string {
  const s = Math.floor(ms / 1000);
  return s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
