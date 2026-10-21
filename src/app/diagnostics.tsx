import React, { useEffect, useState } from 'react';
import { ScrollView, View, Text, Pressable, useWindowDimensions, Alert } from 'react-native';
import { useShallow } from 'zustand/react/shallow';
import { useRouter } from 'expo-router';

import { useApp } from '../state/store';
import { SimTransport } from '../device/simTransport';
import { isImpossibleVoltage } from '../domain/impossibleReading';
import { SCENARIOS, type SimScenario } from '../device/simEngine';
import * as DB from '../db';
import {
  CAR_STATE_LABEL, CarState, Command, DEVICE_WAVEFORM_SLOTS, OcvMethod, TFlag, WifiState,
  type DeviceInfo, type DeviceStatus, type DeviceConfig, type RawEstimatorState,
} from '../device/contract';
import { ContractError } from '../device/codec';
import { firmwareAtLeast, resetReasonLabel } from '../domain/resetReason';
import { describeLastReset } from '../domain/crashReport';
import { storageVerdict } from '../domain/storageHealth';
import { currentCaveat, offsetSentence, zeroDriftCaveat } from '../domain/currentCaveat';
import { excludedAt, type DqAnnotation } from '../domain/dataQuality';
import { liveTempGate } from '../lib/tempHealth';
import { OCV_MAX_DECAY_RATIO } from '../domain/ocvFit';
import { Body, Button, Caption, Card, Divider, Heading, KeyValue, Pill, Row, Screen, SectionHeader, Sparkline, Stat, Title } from '../ui/components';
import { radius, space, type as T, useTheme } from '../ui/theme';

const OCV_METHOD_LABEL: Record<number, string> = {
  [OcvMethod.None]: 'not rested long enough',
  [OcvMethod.Extrapolated]: 'extrapolated from three windows',
  [OcvMethod.TrueRested]: 'true rested, 12 h+',
  // cross:X-10 (firmware 0.28): the windows were too flat to fit and not
  // accelerating, so the 45-65 min terminal voltage is published as-is. A
  // weaker claim than either of the two above, and labelled as one.
  [OcvMethod.SettledTerminal]: 'settled terminal voltage at 65 min (not a fit)',
};

/**
 * What a reset cause means for the person holding the phone, for the two
 * fault codes a 12 V engine-bay board actually produces.
 */
const RESET_CAPTION: Record<number, string> = {
  // ⚠️ NOT ONLY THE MAIN LOOP. The firmware subscribes loop() (enableLoopWDT)
  // AND the sampler task (Sampler.cpp esp_task_wdt_add) to the same 10 s
  // watchdog, and the reset code does not say which one stalled.
  6: 'The task watchdog fired: a watched task (the main loop, the sampler task, or the core-0 idle task) '
    + 'did not run for 10 s, so the board restarted itself. Firmware 0.29.0 and later say which one.',
  9: 'Brownout: the supply voltage dipped below what the ESP32 can run on - a deep crank sag or a poor '
    + 'connection at the terminal.',
};

/** Why there is no estimator state on screen, when there is none. */
type RawProblem = { kind: 'absent' } | { kind: 'decode'; message: string } | null;

/** ocvw::kW2EndMs — when the CDR's three windows close and a reading exists. */
const OCV_WINDOWS_S = 65 * 60;

/** Seconds as something a person reads while standing next to a car. */
function fmtRest(s: number): string {
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

const FLAG_NAMES: [number, string][] = [
  [TFlag.ENGINE_RUNNING, 'ENGINE_RUNNING'],
  [TFlag.AT_REST, 'AT_REST'],
  [TFlag.CHARGING, 'CHARGING'],
  [TFlag.CRANK_IN_PROGRESS, 'CRANK'],
  [TFlag.SOC_VALID, 'SOC_VALID'],
  [TFlag.SOH_VALID, 'SOH_VALID'],
  [TFlag.TIME_SYNCED, 'TIME_SYNCED'],
  [TFlag.CONFIG_VALID, 'CONFIG_VALID'],
];

export default function DiagnosticsScreen() {
  const t = useTheme();
  const { width } = useWindowDimensions();
  // ⚠️ A SELECTOR, NOT A BARE useApp() (APP-09). The bare hook subscribes to
  // the whole store, so this screen re-rendered on every unrelated write as
  // well as on the 2 Hz telemetry it actually shows.
  const { transport, telemetry, liveSoc, connection, activeDeviceId, sendCommand,
          simStartEngine, simSetScenario, simAdvanceHours, simSetTimeScale } = useApp(useShallow((s) => ({
    transport: s.transport, telemetry: s.telemetry, liveSoc: s.liveSoc, connection: s.connection,
    activeDeviceId: s.activeDeviceId,
    sendCommand: s.sendCommand, simStartEngine: s.simStartEngine, simSetScenario: s.simSetScenario,
    simAdvanceHours: s.simAdvanceHours, simSetTimeScale: s.simSetTimeScale,
  })));

  const [info, setInfo] = useState<DeviceInfo | null>(null);
  const [status, setStatus] = useState<DeviceStatus | null>(null);
  const [cfg, setCfg] = useState<DeviceConfig | null>(null);
  const [raw, setRaw] = useState<RawEstimatorState | null>(null);
  const [rawProblem, setRawProblem] = useState<RawProblem>(null);
  // The stored row: the reset cause and zero flag the last sync saw, for when
  // the live read has not answered (or failed).
  const [deviceRow, setDeviceRow] = useState<DB.DeviceRow | null>(null);
  // The device's data-quality annotations, for whether the board temperature
  // is valid now (TEMP_FROZEN and friends). null = not loaded: not valid.
  const [annotations, setAnnotations] = useState<DqAnnotation[] | null>(null);
  // The B1.6 live gate on the stored log (lib/tempHealth liveTempGate): false
  // while the newest rows sit in a frozen run even with no annotation yet.
  // null = not judged yet: not valid.
  const [logTempValid, setLogTempValid] = useState<boolean | null>(null);
  const [scenario, setScenario] = useState<SimScenario | null>(null);
  const [timeScale, setTimeScale] = useState(1);

  // ⚠️ STATE, NOT REFS + force(). The ring buffers used to live in refs that
  // were read during render, with a force() bump after every frame - two
  // renders per telemetry frame, and a ref read during render is exactly what
  // makes React Compiler skip the heaviest screen in the app (W2-064). One
  // setState per frame carries both buffers through render normally.
  const [bufs, setBufs] = useState({ v: [] as number[], a: [] as number[] });

  const isSim = transport instanceof SimTransport;

  useEffect(() => {
    if (!transport) return;
    void transport.readInfo().then(setInfo).catch(() => {});
    void transport.readStatus().then(setStatus).catch(() => {});
    void transport.readConfig().then(setCfg).catch(() => {});
    // ⚠️ REFRESHED ON A TIMER, not once. This is the only screen that can say
    // whether the estimators are actually doing anything, and every field on it
    // moves: the rest timer counts up toward an OCV, the amp-seconds accumulate
    // while you drive, and `anchored` flips exactly once. Read once at mount
    // and it shows a frozen snapshot of the moment you opened the page.
    //
    // ⚠️ AN ABSENT CHARACTERISTIC AND A FRAME THAT WILL NOT DECODE ARE
    // DIFFERENT FAULTS, and both used to read "firmware before 0.9.0".
    // readRawState returns null only when the board does not publish it; a
    // ContractError is a contract mismatch that updating the app fixes. The
    // last state that decoded stays on screen either way (cross:X-04).
    //
    // STATUS rides the same timer: its reset cause and uptime are what says
    // whether the board is restarting under you (appA:APP-03 item 5).
    const pullRaw = () => {
      void transport.readRawState()
        .then((r) => {
          if (r) { setRaw(r); setRawProblem(null); } else setRawProblem({ kind: 'absent' });
        })
        .catch((e) => {
          if (e instanceof ContractError) setRawProblem({ kind: 'decode', message: e.message });
        });
      void transport.readStatus().then(setStatus).catch(() => {});
    };
    pullRaw();
    const rawTimer = setInterval(pullRaw, 5000);
    // Reflect the scenario the connected simulator is ACTUALLY running, rather
    // than defaulting the chip to 'healthy' and misreporting the device state.
    if (transport instanceof SimTransport) setScenario(transport.engine.profile.scenario);
    return () => clearInterval(rawTimer);
  }, [transport]);

  useEffect(() => {
    if (!activeDeviceId) { setDeviceRow(null); setAnnotations(null); setLogTempValid(null); return; }
    let cancelled = false;
    void DB.listDevices()
      .then((ds) => { if (!cancelled) setDeviceRow(ds.find((d) => d.device_id === activeDeviceId) ?? null); })
      .catch(() => {});
    void DB.listAnnotations(activeDeviceId)
      .then((a) => { if (!cancelled) setAnnotations(a); })
      .catch(() => { if (!cancelled) setAnnotations(null); });
    void liveTempGate(activeDeviceId)
      .then((g) => { if (!cancelled) setLogTempValid(g.valid); })
      .catch(() => { if (!cancelled) setLogTempValid(null); });
    return () => { cancelled = true; };
  }, [activeDeviceId, transport]);

  useEffect(() => {
    // A frame with no reading is not plotted - a 0 would draw a spike to the
    // floor and look like a real collapse.
    if (!telemetry || telemetry.volts == null || telemetry.amps == null) return;
    const { volts, amps } = telemetry;
    setBufs((b) => ({ v: [...b.v, volts].slice(-120), a: [...b.a, amps].slice(-120) }));
  }, [telemetry]);

  if (!transport) {
    return (
      <Screen>
        <View style={{ padding: space.xl }}>
          <Body dim>Not connected to a monitor. Connect from a vehicle screen to see live diagnostics.</Body>
        </View>
      </Screen>
    );
  }

  const sparkW = width - space.lg * 4;

  const firmware = info?.firmware ?? deviceRow?.firmware ?? null;
  // ⚠️ THE CURVE CHANGED ON THE BOARD IN 0.28 (cross:X-01). Before it, the
  // board turned rested voltage into charge with the CDR straight line while
  // the app used the BCI table, so a gap between the two was partly METHOD.
  // null = firmware not read yet: say nothing version-specific.
  const sameCurve = firmwareAtLeast(firmware, '0.28.0');
  // Live Config first; the stored flag when Config has not been read. Unknown
  // is treated as unzeroed, the direction that does not accuse the car.
  // B3.4: every offset figure is generated from bands.ts currentOffsetBandA at
  // the latest board temperature, scaled by the reported shunt.
  //
  // ⚠️ ONLY A TEMPERATURE THAT IS VALID NOW (B3.4 review). 733a's sensor has
  // been frozen at 19.625 °C since 10-18 under an open TEMP_FROZEN annotation;
  // passing that reading would say "at the current temperature (20 °C)" and
  // quote 440 mA where the honest unknown-temperature figure is 795 mA. So the
  // board's own TEMP_STUCK flag, or any live annotation excluding temperature
  // now, or annotations not loaded yet, all give the unknown-temperature band.
  // So does the B1.6 live gate on the log (an open frozen run with no
  // annotation yet, or not judged yet) - B1.6 x B3.4 integration.
  const offsetDeviceId = deviceRow?.device_id ?? activeDeviceId ?? null;
  const tempValidNow = raw?.tempStuck !== true && annotations != null && offsetDeviceId != null
    && logTempValid === true
    && !excludedAt(annotations, offsetDeviceId, Math.floor(Date.now() / 1000), 'temperature');
  const offsetCtx = {
    cal: { ...(cfg ?? {}), deviceId: offsetDeviceId },
    tempC: tempValidNow ? telemetry?.tempC ?? null : null,
    ratedAh: raw?.capacityAh ?? null,
  };
  const caveat = currentCaveat(cfg ? cfg.zeroed : deviceRow?.zeroed ?? null, offsetCtx);
  const zeroDrift = cfg?.zeroed ? zeroDriftCaveat(offsetCtx.cal, offsetCtx.tempC) : null;
  // The board's reset cause: the live STATUS when it has answered, else what
  // the last sync stored. resetReasonLabel refuses 0 and pre-0.26 codes.
  const resetCode = status?.lastErrorCode ?? deviceRow?.last_error_code ?? null;
  const reset = resetCode != null ? resetReasonLabel(resetCode, firmware) : null;
  // Decay ratio of the three windows, k = d2/d1, from bytes already on the wire.
  const ocvK = raw && raw.ocvV0 != null && raw.ocvV1 != null && raw.ocvV2 != null && raw.ocvV1 !== raw.ocvV0
    ? (raw.ocvV2 - raw.ocvV1) / (raw.ocvV1 - raw.ocvV0)
    : null;

  /**
   * Zero the current channel from the phone, instead of a serial cable in an
   * engine bay.
   *
   * ⚠️ IT WILL OFTEN REFUSE, AND THE REFUSAL IS THE WHOLE REASON THIS EXISTS.
   * Calib::setCurrentZero rejects an offset past the amplifier's worst case
   * (~1400 counts) because that is real current through the shunt, not offset -
   * and a board bolted in-line at a battery terminal has the car's entire
   * parasitic draw running through it continuously. On 2026-09-26 Chris typed
   * `zero` on the serial console, it refused for exactly this reason, and the
   * explanation went to a log nobody was watching. The board still reported
   * NEVER SET and nothing said why.
   *
   * ⚠️ COMMANDS ARE FIRE-AND-FORGET, so success cannot be reported back over
   * the wire. The only honest way to know is to RE-READ Config and look at
   * `zeroed`. Assuming the write worked is what made this silent the first
   * time.
   */
  const zeroCurrentChannel = () => {
    Alert.alert(
      'Zero the current channel?',
      'Nothing may be flowing through the shunt. With the monitor bolted to the battery '
      + 'terminal, disconnect the vehicle cable from its busbar first — the board stays '
      + 'powered from the other post.\n\n'
      + 'The device refuses any offset large enough to be real current, so if the load is '
      + 'still connected this will fail and say so.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Zero it',
          onPress: async () => {
            const before = cfg?.zeroed ?? false;
            try {
              await sendCommand(Command.ZeroCurrent);
              // The device samples 64 frames before storing; give it room.
              await new Promise((r) => setTimeout(r, 1500));
              const after = await transport?.readConfig();
              if (after) setCfg(after);
              if (after?.zeroed && !before) {
                Alert.alert('Zeroed',
                  `Stored${after.zeroTempC != null ? ` at ${after.zeroTempC} °C` : ''}. `
                  + 'Reconnect the vehicle cable — charge counting is now trustworthy.');
              } else if (after?.zeroed && before) {
                Alert.alert('Re-zeroed', 'The stored offset was replaced with a fresh measurement.');
              } else {
                Alert.alert('Refused',
                  'The device measured more current than an amplifier offset can account for, '
                  + 'so it kept the previous value rather than calibrating real current away. '
                  + 'Disconnect the vehicle cable from the busbar and try again.');
              }
            } catch (e: any) {
              Alert.alert('Could not zero', e?.message ?? String(e));
            }
          },
        },
      ],
    );
  };

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: 60 }}>

        {/* ---------------- raw live values ---------------- */}
        <Card>
          <Row style={{ justifyContent: 'space-between', marginBottom: space.md }}>
            <Heading>Live signal</Heading>
            <Pill label={connection.phase} color={connection.phase === 'ready' ? t.good : t.watch} />
          </Row>

          {telemetry ? (
            <>
              <Row gap={space.lg}>
                {/* ⚠️ "—", not 0.0000. With no ADC answering - a bench dev kit,
                    or a failed sensor - the device now says so explicitly, and
                    0.0000 V on a battery monitor reads as a dead battery. */}
                <Stat label="Voltage" value={telemetry.volts?.toFixed(4) ?? '—'} unit="V" />
                <Stat label="Current" value={telemetry.amps?.toFixed(4) ?? '—'} unit="A" />
                <Stat label="Temp" value={telemetry.tempC?.toFixed(2) ?? '—'} unit="°C" />
              </Row>
              <Divider />
              <Row gap={space.lg}>
                <Stat label="Net charge" value={telemetry.netAh.toFixed(3)} unit="Ah" />
                <Stat label="Device SoC" value={telemetry.soc != null ? (telemetry.soc * 100).toFixed(1) : '—'} unit="%" />
                <Stat label="App SoC" value={liveSoc ? (liveSoc.soc * 100).toFixed(1) : '—'} unit="%" />
              </Row>
              <Caption style={{ marginTop: 6 }}>
                {sameCurve === true
                  ? 'The board and the app now turn a rested voltage into charge with the same curve (the BCI '
                    + 'table, temperature-corrected), so a gap between Device SoC and App SoC that persists is '
                    + 'coulomb-counting drift, not a difference of method. The rest timer below says which to believe.'
                  : sameCurve === false
                    ? `This board runs firmware ${firmware}, which turns a rested voltage into charge with its older `
                      + 'CDR straight line while the app uses the BCI table - so part of any gap between Device SoC '
                      + 'and App SoC is the method, not drift. Firmware 0.28 puts both on one curve.'
                    : 'The device and the app estimate charge independently - the device from its own uninterrupted '
                      + 'coulomb count, the app by fusing that with rested open-circuit voltage. A gap that persists '
                      + 'means one of the two has drifted, and the rest timer below says which to believe.'}
                {raw?.ocvMethod === OcvMethod.SettledTerminal
                  ? ' The board\'s last anchor was a settled terminal voltage - the three windows were too flat to '
                    + 'fit - which is a weaker reading than an extrapolation or a 12-hour rest.'
                  : ''}
              </Caption>
              {caveat ? <Caption style={{ marginTop: 6, color: t.watch }}>{caveat}</Caption> : null}
              {/* ⚠️ THE BOARD'S OWN HEALTH FIGURE, LABELLED AS ITS MODEL. It is
                  rated-basis (the battery's CCA, not its own baseline, which
                  only the app knows), and before 0.28 it was the CDR linear
                  formula behind a gate that failed open - a reboot re-graded
                  the last stored crank whatever its temperature or charge
                  (cross:X-02, W2-003).
                  ⚠️ ONLY A VERSION KNOWN TO BE 0.28+ EARNS 'ratio model'.
                  sameCurve is null before readInfo and the device row answer,
                  for good if both fail, and for an unparseable version - and
                  any of those may be a 0.25.0 board. Unknown is treated like
                  pre-0.28: neutral label, comparison-only caveat. */}
              <KeyValue
                k={sameCurve === true
                  ? 'Device SOH (rated basis, ratio model)'
                  : sameCurve === false
                    ? 'Device SOH (rated basis, CDR formula)'
                    : 'Device SOH (rated basis, board formula unknown)'}
                v={telemetry.soh != null ? `${(telemetry.soh * 100).toFixed(1)} %` : 'not published'} />
              {sameCurve !== true && telemetry.soh != null ? (
                <Caption>
                  Shown for comparison only: {sameCurve === false
                    ? 'firmware before 0.28'
                    : 'this board\'s firmware version is not known, and firmware before 0.28'} grades a crank with
                  the CDR formula and can re-grade an old one after a reboot. The health on the vehicle screen is
                  the app&apos;s, from cranks it admitted.
                </Caption>
              ) : null}
              {/* ⚠️ AN IMPOSSIBLE READING SHOULD SAY SO, because this screen
                  otherwise renders it as a fact and a person spends an hour
                  suspecting the firmware. isImpossibleVoltage explains why an
                  exact 0 V (and never 0 A, and never a missing "—") is one. */}
              {isImpossibleVoltage(telemetry) ? (
                <>
                  <Divider />
                  <Caption style={{ color: t.bad }}>
                    Voltage reads exactly 0.0000 V while the monitor is powered from that same
                    rail — that is not a measurement it can make. The ADC is answering (a missing
                    sensor would show “—”, not a number), so the chip and SPI are fine and the
                    voltage sense path is open. Probe across R5, the 1 kΩ bottom divider resistor:
                    about 0.84 V means the divider works and AIN1 is damaged; 0 V means the path
                    from B+ through R4 is broken.
                  </Caption>
                </>
              ) : null}

              <Divider />
              <Row gap={space.lg}>
                <Stat label="Uptime" value={fmtUptime(telemetry.uptimeMs)} />
                {/* ⚠️ "Recorded", NOT "stored". crankCount is the device's LIFETIME counter -
            Sampler.h says so explicitly - and it keeps climbing past the ring
            capacity. Labelling it "stored" told the user there were 40 cranks to
            download when the board holds twelve. This screen is live state; the
            stored events are the vehicle's crank history. */}
        <Stat label="Cranks recorded" value={String(telemetry.crankCount)} hint="lifetime, not the number kept" />
                <Stat label="SoC confidence" value={liveSoc ? (liveSoc.confidence * 100).toFixed(0) : '—'} unit="%" />
              </Row>

              <View style={{ marginTop: space.md }}>
                <Caption>Terminal voltage (last {bufs.v.length} samples)</Caption>
                <Sparkline values={bufs.v} width={sparkW} height={44} color={t.accent} />
                <Caption style={{ marginTop: space.sm }}>Current</Caption>
                <Sparkline values={bufs.a} width={sparkW} height={44} color={t.watch} />
              </View>

              <Divider />
              {/* ⚠️ THE ESTIMATORS RAN FOR A WHOLE SESSION WITH NOBODY ABLE TO
                  SEE WHETHER THEY WERE WORKING. On 2026-09-25 a full drive was
                  recorded and every estimator row came back `anchored: false`
                  with a null OCV - coulomb counting was accumulating amp-seconds
                  against no reference at all, so the state of charge was a
                  placeholder, and the rest timer had been reset by 14 reboots so
                  no OCV was ever captured. None of that was visible anywhere;
                  it took a database query to find.
                  Everything below already arrived over BLE in RawEstimatorState
                  and the screen simply never rendered it. */}
              <SectionHeader title="Estimators" />
              {raw ? (
                <>
                  {/* cross:X-05: the board's classifier by name, so "running,
                      NOT charging" - a dead alternator - reads as itself. */}
                  <KeyValue
                    k="Car state (the board)"
                    v={raw.carState != null
                      ? CAR_STATE_LABEL[raw.carState as CarState] ?? `code ${raw.carState}`
                      : 'not reported (firmware before 0.28)'}
                    color={raw.carState === CarState.RunningNotCharging ? t.bad : undefined} />
                  <KeyValue
                    k="Coulomb counter"
                    v={raw.anchored ? 'anchored — charge is measured' : 'NOT anchored'} />
                  {!raw.anchored ? (
                    <Caption style={{ color: t.watch }}>
                      Amp-seconds are being counted, but against no reference — so the state of
                      charge is a starting guess, not a measurement. It anchors on the first
                      rested open-circuit reading.
                    </Caption>
                  ) : null}
                  <KeyValue k="Charge in, this trip"  v={`${(raw.tripChgAs / 3600).toFixed(3)} Ah`} />
                  <KeyValue k="Charge out, this trip" v={`${(Math.abs(raw.tripDsgAs) / 3600).toFixed(3)} Ah`} />
                  {caveat ? <Caption style={{ color: t.watch }}>{caveat}</Caption> : null}

                  <Divider />
                  {/* The rest timer is the thing you actually want to watch after
                      parking, and it was the one number with no home on any screen. */}
                  <KeyValue
                    k="Open-circuit voltage"
                    v={raw.lastOcvVolts != null
                      ? `${raw.lastOcvVolts.toFixed(3)} V · ${OCV_METHOD_LABEL[raw.ocvMethod] ?? raw.ocvMethod}`
                      : 'never captured'} />
                  {/* ⚠️ lastOcvRestedS IS THE REST BEHIND THE LAST READING, NOT A
                      LIVE COUNTDOWN, and using it as one was wrong: it is 0
                      until a reading lands, so it would have read "not resting
                      yet" for the entire 65 minutes somebody is standing there
                      waiting. It is only meaningful once there IS a reading.

                      The board runs its own rest timer (g_resting_since_ms) and
                      does NOT publish it, so the honest live number is the
                      app's own - which only advances while the phone is
                      connected. Both are shown, labelled as what they are. */}
                  {raw.lastOcvVolts != null ? (
                    <KeyValue k="Rest behind that reading" v={fmtRest(raw.lastOcvRestedS)} />
                  ) : null}
                  {/* The BOARD's clock when it publishes one (0.17.0+), because
                      that is the timer the 65-minute extrapolation actually runs
                      on. The phone's own is the fallback for older firmware and
                      is labelled as such - it only advances while connected. */}
                  {raw.restedS != null ? (
                    <>
                      <KeyValue
                        k="Resting (the board)"
                        v={raw.resting ? `${fmtRest(raw.restedS)} of 65m` : 'not resting'} />
                      {raw.resting && raw.lastOcvVolts == null ? (
                        <Caption>
                          {raw.restedS >= OCV_WINDOWS_S
                            ? 'Past 65 minutes — the reading should appear on the next refresh.'
                            : `${fmtRest(OCV_WINDOWS_S - raw.restedS)} to go before the three-window reading completes.`}
                        </Caption>
                      ) : null}
                    </>
                  ) : (
                    <KeyValue
                      k="Resting now (this phone)"
                      v={liveSoc ? fmtRest(Math.round(liveSoc.restedSeconds)) : '—'} />
                  )}
                  {raw.lastOcvVolts == null ? (
                    <Caption>
                      The board runs its own rest timer and captures the reading on its own,
                      phone or no phone — the CDR three-window extrapolation completes at
                      65 minutes of unbroken rest, and a true rested reading needs 12 hours.
                      The timer above is this phone's and only counts while connected, so treat
                      it as a rough guide to how far through the 65 minutes the board is.
                      ⚠️ Any reboot restarts the board's timer from zero — watch the count below.
                    </Caption>
                  ) : null}
                  {raw.ocvV0 != null || raw.ocvV1 != null || raw.ocvV2 != null ? (
                    <Caption>
                      Windows · V0 {raw.ocvV0?.toFixed(3) ?? '—'} · V1 {raw.ocvV1?.toFixed(3) ?? '—'}
                      {' '}· V2 {raw.ocvV2?.toFixed(3) ?? '—'}
                      {raw.ocvExtrapolated != null ? ` → ${raw.ocvExtrapolated.toFixed(3)} V` : ''}
                      {/* k = d2/d1, the decay ratio looksLikeRelaxation tests:
                          a relaxing battery has 0 < k < the cap. */}
                      {ocvK != null ? ` · k = d2/d1 = ${ocvK.toFixed(2)} (relaxation needs 0 to ${OCV_MAX_DECAY_RATIO.toFixed(2)})` : ''}
                    </Caption>
                  ) : null}

                  <Divider />
                  {/* A climbing reboot count is why an OCV never lands, so it is
                      shown next to the timer it resets rather than buried.
                      ⚠️ IT IS A LIFETIME COUNT, NOT A RATE, so it cannot say
                      the board is restarting NOW - the device_unstable alert
                      and the last reset cause below say that. */}
                  <KeyValue k="Lifetime restarts" v={String(raw.reboots)} />
                  {raw.reboots > 3 ? (
                    <Caption style={{ color: t.watch }}>
                      The board has restarted {raw.reboots} times in its life. Each restart resets the rest
                      timer, so if the count is climbing that is usually why no open-circuit reading has landed.
                    </Caption>
                  ) : null}

                  <Divider />
                  {/* Firmware 0.30.0+: the board's own flash. A full flash panicked a
                      board after every crank on 2026-10-01 and nothing here could
                      say so (storageHealth.ts). */}
                  {(() => {
                    const sv = storageVerdict(raw.storage);
                    if (!sv) return <KeyValue k="Board storage" v="not reported (firmware before 0.30.0)" />;
                    const color = sv.level === 'bad' ? t.bad : sv.level === 'low' ? t.watch : undefined;
                    return (
                      <>
                        <KeyValue k="Board storage" v={sv.title} color={color} />
                        {sv.lines.map((l) => <Caption key={l}>{l}</Caption>)}
                      </>
                    );
                  })()}

                  <Divider />
                  {/* Firmware 0.31.0+: RawState byte 2 bit 3, the board's own
                      "sharp Rin rise" latch. Clear on 0.28-0.30 too, so a clear
                      bit only means "no rise" once the firmware is known to send it. */}
                  {raw.rinJump === true ? (
                    <>
                      <KeyValue k="Internal resistance" v="Sharp rise at the last qualifying start" color={t.watch} />
                      <Caption>
                        The board measured R25 more than 20% above its own baseline (temperature-corrected). It
                        holds this until the next qualifying start. Check the terminals and clamps.
                      </Caption>
                    </>
                  ) : (
                    <KeyValue k="Internal resistance" v={firmwareAtLeast(firmware, '0.31.0') === true
                      ? 'No sharp rise reported' : 'jump check not reported (firmware before 0.31.0)'} />
                  )}
                </>
              ) : (
                <Caption>
                  {rawProblem?.kind === 'absent'
                    ? 'No estimator state: this firmware does not publish the characteristic (before 0.9.0).'
                    : rawProblem?.kind === 'decode'
                      ? `Could not decode the estimator state: ${rawProblem.message}. That is a contract mismatch, `
                        + 'not a missing feature - update the app before flashing newer firmware.'
                      : deviceRow?.last_raw_state_error
                        ? `The last sync could not decode the estimator state: ${deviceRow.last_raw_state_error}`
                        : 'Reading the estimator state…'}
                </Caption>
              )}
              {raw && rawProblem?.kind === 'decode' ? (
                <Caption style={{ color: t.watch }}>
                  Showing the last estimator state that decoded; the newest read failed: {rawProblem.message}
                </Caption>
              ) : null}

              {/* ⚠️ WHY THE BOARD LAST RESTARTED, which it has reported on
                  every STATUS read since 0.26.0 and nothing decoded. 0, or any
                  code from older firmware, reads "not reported" - never as a
                  healthy reset (appB:APP-RESET, appA:APP-02/03). */}
              <KeyValue
                k="Last reset"
                v={reset ? reset.label : 'not read yet'}
                color={reset?.fault ? t.bad : undefined} />
              {reset?.fault && resetCode != null && RESET_CAPTION[resetCode] ? (
                <Caption style={{ color: t.bad }}>{RESET_CAPTION[resetCode]}</Caption>
              ) : null}
              <KeyValue k="Up for" v={fmtUptime(status?.uptimeMs ?? telemetry.uptimeMs)} />

              <Divider />
              <Caption>Flags · 0x{telemetry.flags.toString(16).padStart(2, '0')}</Caption>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                {FLAG_NAMES.map(([bit, name]) => {
                  const on = (telemetry.flags & bit) !== 0;
                  return (
                    <View key={name} style={{
                      paddingHorizontal: 8, paddingVertical: 3, borderRadius: radius.sm,
                      backgroundColor: on ? t.good + '22' : t.surfaceAlt,
                    }}>
                      <Text style={[T.mono, { fontSize: 10, color: on ? t.good : t.textFaint }]}>{name}</Text>
                    </View>
                  );
                })}
              </View>
              <Caption style={{ marginTop: space.sm }}>
                Rest timer: {liveSoc ? fmtDuration(liveSoc.restedSeconds) : '—'} · since anchor:{' '}
                {liveSoc ? fmtDuration(liveSoc.secondsSinceAnchor) : '—'}
              </Caption>
            </>
          ) : (
            <Body dim>Waiting for the first telemetry frame…</Body>
          )}
        </Card>

        {/* ---------------- device ---------------- */}
        <SectionHeader title="Device" />
        <Card>
          {info ? (
            <>
              <KeyValue k="Device ID" v={info.deviceId} />
              <KeyValue k="Firmware" v={info.firmware} />
              <KeyValue k="Hardware" v={info.hardware} />
              {/* ⚠️ FLASH SIZE DECIDES WHETHER WiFi CAN EVER SHIP, and until
                  0.19.0 the only way to read it was a USB cable and esptool.
                  Measured against the 1.5 MiB (1,572,864 B) app slot of the
                  4 MB dual-OTA layout: 0.19.0 1,321,717 B (84.0%), with WiFi
                  1,718,637 B (109.3%), with WiFi + TLS 1,887,965 B (120.0%).
                  So a 4 MB module cannot carry it and an 8/16 MB one can -
                  and U3 is a socketed ESP32-DEVKITC-32D, so swapping the
                  module needs no PCB change. */}
              {info.flashMb > 0 ? (
                <KeyValue
                  k="SPI flash"
                  v={
                    info.flashMb >= 8
                      ? `${info.flashMb} MB — room for WiFi`
                      : `${info.flashMb} MB — too small for WiFi`
                  }
                />
              ) : (
                <KeyValue k="SPI flash" v="not reported (firmware < 0.19.0)" />
              )}
              <KeyValue k="Contract version" v={String(info.contractVersion)} />
              <KeyValue k="Sample rate" v={`${info.sampleRateHz} Hz`} />
              {/* ⚠️ "Crank buffer" WAS THE RAM SUMMARY RING (8), which read as
                  how many starts the board remembers. It keeps twelve
                  waveforms on flash, and that is the depth that decides
                  whether a trace can still be fetched (cross:APP-01, W2-092). */}
              <KeyValue k="RAM summary slots" v={`${info.crankCapacity}`} />
              <KeyValue k="Waveforms kept on flash" v={`${DEVICE_WAVEFORM_SLOTS}`} />
              {/* ⚠️ THE ONE PIECE OF STATE THAT DECIDES WHETHER THE NUMBERS
                  MEAN ANYTHING, and it was reported by the device and read by
                  nothing. The current amplifier's offset is +/-20 uV worst
                  case, which through a 100 uOhm shunt is +/-200 mA - larger
                  than the whole parasitic draw this board exists to measure.
                  Integrated by the coulomb counter that is about 8% of a 64 Ah
                  battery a day of pure drift, and the state of charge it
                  produces looks entirely reasonable the whole time. */}
              {cfg ? (
                <>
                  <KeyValue
                    k="Current zero"
                    v={cfg.zeroed
                      ? `set${cfg.zeroTempC != null ? ` at ${cfg.zeroTempC} °C` : ''}`
                      : 'NEVER SET'} />
                  <KeyValue k="Battery rating on board"
                    v={cfg.ratedCca ? `${cfg.ratedCca} CCA` : 'NOT SET'} />
                  {!cfg.zeroed ? (
                    <Caption style={{ color: t.bad }}>
                      The current channel has never been zeroed, so charge counting drifts: amps
                      {' '}{offsetSentence(false, offsetCtx)}. Use “Zero the current channel” below with
                      the vehicle cable off the busbar.
                    </Caption>
                  ) : zeroDrift ? (
                    <Caption style={{ color: t.watch }}>{zeroDrift}</Caption>
                  ) : null}
                  {!cfg.ratedCca ? (
                    <Caption style={{ color: t.bad }}>
                      The monitor does not know the battery rating, so it will not report charge
                      or health of its own. Reconnect — the app re-sends it automatically.
                    </Caption>
                  ) : null}
                </>
              ) : null}
            </>
          ) : <Body dim>Reading…</Body>}
          {status ? (
            <>
              <Divider />
              <KeyValue k="WiFi" v={WifiState[status.wifi] ?? String(status.wifi)} />
              {status.ssid ? <KeyValue k="Network" v={`${status.ssid}${status.rssi ? ` (${status.rssi} dBm)` : ''}`} /> : null}
              {status.ip ? <KeyValue k="Address" v={status.ip} /> : null}
              <KeyValue k="Free heap" v={`${(status.freeHeap / 1024).toFixed(0)} KB`} />
            </>
          ) : null}
        </Card>

        {/* ---------------- last reset ---------------- */}
        {/* ⚠️ THE BOARD'S OWN ACCOUNT OF ITS LAST DEATH, NOT A MEASUREMENT.
            Firmware 0.29 reports in DeviceInfo which watchdog-watched task
            starved and where loop(), the BLE stack and the sampler were when
            it fired - the evidence the ~11 s post-sync resets have lacked
            (firmware docs/RESET_INVESTIGATION_2026-10-01.md). No qualifier
            vocabulary here; a phase is where a task WAS. */}
        {info ? <LastResetCard info={info} /> : null}

        {/* ---------------- commands ---------------- */}
        <SectionHeader title="Commands" />
        <Card>
          <View style={{ gap: space.sm }}>
            <Button label="Force an open-circuit reading" variant="secondary" onPress={() => void sendCommand(Command.ForceOcv)} />
            <Button
              label={cfg?.zeroed ? 'Re-zero the current channel' : 'Zero the current channel'}
              variant="secondary"
              onPress={zeroCurrentChannel}
            />
            <Button
              label="Re-anchor charge counter to 100%"
              variant="secondary"
              onPress={() => {
                Alert.alert(
                  'Re-anchor the charge counter?',
                  'Only do this immediately after a full charge. It tells the device to treat the battery as 100% full right now, which resets accumulated counting drift.',
                  [
                    { text: 'Cancel', style: 'cancel' },
                    { text: 'Anchor at 100%', onPress: () => void sendCommand(Command.ZeroCoulomb, u16(1000)) },
                  ]
                );
              }}
            />
            <Button label="Reboot device" variant="ghost" onPress={() => void sendCommand(Command.Reboot)} />
          </View>
        </Card>

        {/* ---------------- simulator controls ---------------- */}
        {isSim ? (
          <>
            <SectionHeader title="Simulator" />
            <Card style={{ borderColor: t.accent + '55' }}>
              <Body dim style={{ marginBottom: space.md }}>
                This monitor is simulated. These controls drive the physical model directly — useful for showing a
                fault on demand instead of waiting for one.
              </Body>

              <Caption>Battery condition</Caption>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6, marginBottom: space.md }}>
                {(Object.keys(SCENARIOS) as SimScenario[]).map((s) => (
                  <Pressable
                    key={s}
                    onPress={() => { setScenario(s); simSetScenario(s); }}
                    style={{
                      paddingHorizontal: 10, paddingVertical: 6, borderRadius: radius.pill,
                      backgroundColor: scenario === s ? t.accent : t.surfaceAlt,
                    }}
                  >
                    <Text style={[T.caption, { color: scenario === s ? '#fff' : t.textDim, fontWeight: '600' }]}>
                      {s.replace(/-/g, ' ')}
                    </Text>
                  </Pressable>
                ))}
              </View>

              <Button label="Start the engine" onPress={simStartEngine} />

              <Row style={{ marginTop: space.md }} gap={space.sm}>
                <Button label="+1 h" variant="secondary" style={{ flex: 1 }} onPress={() => simAdvanceHours(1)} />
                <Button label="+8 h" variant="secondary" style={{ flex: 1 }} onPress={() => simAdvanceHours(8)} />
                <Button label="+3 d" variant="secondary" style={{ flex: 1 }} onPress={() => simAdvanceHours(72)} />
              </Row>

              <Caption style={{ marginTop: space.md }}>Time scale · {timeScale}× real time</Caption>
              <Row gap={space.sm} style={{ marginTop: 6 }}>
                {[1, 60, 600, 3600].map((x) => (
                  <Pressable
                    key={x}
                    onPress={() => { setTimeScale(x); simSetTimeScale(x); }}
                    style={{
                      flex: 1, alignItems: 'center', paddingVertical: 8, borderRadius: radius.sm,
                      backgroundColor: timeScale === x ? t.accent : t.surfaceAlt,
                    }}
                  >
                    <Text style={[T.caption, { color: timeScale === x ? '#fff' : t.textDim, fontWeight: '700' }]}>
                      {x === 1 ? 'real' : `${x}×`}
                    </Text>
                  </Pressable>
                ))}
              </Row>
              <Caption style={{ marginTop: space.sm }}>
                At 600× a full day of parasitic drain plays out in under three minutes, which is enough to watch the
                charge estimate fall and the low-battery alert fire.
              </Caption>
            </Card>
          </>
        ) : null}
      </ScrollView>
    </Screen>
  );
}

function u16(v: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, v, true);
  return b;
}

function fmtUptime(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

function fmtDuration(sec: number): string {
  if (sec < 60) return `${Math.floor(sec)}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m`;
  if (sec < 86400) return `${(sec / 3600).toFixed(1)}h`;
  return `${(sec / 86400).toFixed(1)}d`;
}

/** DeviceInfo bytes 16-29, in words (src/domain/crashReport.ts writes them). */
function LastResetCard({ info }: { info: DeviceInfo }) {
  const t = useTheme();
  const router = useRouter();
  const d = describeLastReset(info.lastReset);
  return (
    <>
      <SectionHeader title="Last reset" />
      <Card>
        {info.lastReset ? (
          <>
            <KeyValue k="Reason" v={d.title} />
            {d.lines.map((l) => <Body key={l}>{l}</Body>)}
            {d.instruction ? <Caption>{d.instruction}</Caption> : null}
          </>
        ) : (
          <>
            <Body dim>{d.title}.</Body>
            {d.lines.map((l) => <Caption key={l}>{l}</Caption>)}
          </>
        )}
        {d.fault ? <Caption style={{ color: t.bad }}>That reset was a fault, not a restart anyone asked for.</Caption> : null}
        <Button label="See every restart and problem" variant="ghost" style={{ marginTop: space.md }}
          onPress={() => router.push('/problems')} />
      </Card>
    </>
  );
}
