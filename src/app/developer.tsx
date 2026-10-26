import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, ScrollView, Switch, Text, TextInput, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';
import { useRouter } from '../ui/nav';

import { useApp } from '../state/store';
import { Command, type DeviceConfig } from '../device/contract';
import { argCalItc, argCalSelf, argCalShunt, argCalTemp, argCalVolts } from '../device/codec';
import { appendLog, useDevConsole, type LogEntry } from '../state/devConsole';
import { firmwareAtLeast } from '../domain/resetReason';
import {
  AFFECTED, CAL_OVER_BLE_FIRMWARE, CAL_TEMP_FIRMWARE, CAL_TEMP_MAX_OFFSET_C, CAL_TEMP_RANGE_C, ZERO_BENCH_OVERRIDE_FIRMWARE,
  ZERO_NO_TEMP_FIRMWARE, consoleLine, diffConfig, floorFor, fmtField, noChangeHint, parseInput, type DevCommand,
} from '../domain/devCalibration';
import { Body, Button, Caption, Card, Heading, KeyValue, Row, Screen, SectionHeader, Title } from '../ui/components';
import { radius, space, type as T, useTheme } from '../ui/theme';

/**
 * ⚠️ DEVELOPER MODE - BENCH ONLY. The serial console's calibration commands
 * (`cal volts / shunt / self / itc / temp / reset`, `zero`) over BLE,
 * firmware 0.36.0+, for bringing a board up on the bench with no vehicle set
 * up and no USB cable open. Reached only through the hidden unlock in
 * Settings > About (seven taps on the version).
 *
 * Every command is fire-and-forget, so each one is followed by the same
 * poll-and-diff the diagnostics screen's zero uses: wait ~1.5 s, re-read
 * Config, and print what moved. "No change detected" is the honest answer
 * when nothing did - the board's refusal reasons go to the serial log only.
 * Each control shows its own last result; every command and result also goes
 * into the terminal's transcript (state/devConsole.ts, /developer-terminal),
 * which is a screen of its own so its input is never scrolled away.
 */

/** How long the board gets to run a queued command before Config is re-read. */
const SETTLE_MS = 1500;

/** What the last press of one calibration control produced, shown under it (the full transcript is in the terminal). */
type LastResult = Pick<LogEntry, 'at' | 'detail' | 'tone'>;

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
  const [last, setLast] = useState<Partial<Record<DevCommand, LastResult>>>({});
  const logCount = useDevConsole((s) => s.log.length);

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
    try { setFirmware((await transport.readInfo()).firmware); } catch { /* the banner says "unknown" */ }
  }, [transport, append]);

  useEffect(() => { if (connected) void refresh(); }, [connected, refresh]);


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
    const now = telemetry?.tempC;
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
      <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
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
          {/* ⚠️ NO CONFIG FIELD CARRIES THE OFFSET (contract.ts CalTemp): the Live card IS the confirmation. */}
          <Caption style={{ marginTop: space.sm }}>
            The board does not report the offset back - only that something was stored. Watch the Live card's °C above:
            once this takes, it reads the temperature you applied. Needs firmware {CAL_TEMP_FIRMWARE}+.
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

        <SectionHeader title="Reset" />
        <Card>
          <Button label="Reset all calibration" variant="danger" disabled={disabled}
            loading={busy === Command.CalReset} onPress={applyReset} />
          {lastLine(Command.CalReset)}
        </Card>

        <SectionHeader title="Terminal" />
        <Card>
          <Caption>
            Any serial-console command, with its output exactly as the serial console prints it - in a screen of its own,
            where the transcript scrolls above and the line you are typing stays put below it. The calibration results
            above are in its transcript too.
          </Caption>
          <Button label={logCount ? `Open terminal (${logCount} in transcript)` : 'Open terminal'} style={{ marginTop: space.sm }}
            onPress={() => router.push('/developer-terminal')} />
        </Card>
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
