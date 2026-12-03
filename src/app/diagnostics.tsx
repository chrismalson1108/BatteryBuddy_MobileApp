import React, { useEffect, useRef, useState } from 'react';
import { socStateForBattery } from '../domain/shownCharge';
import { ScrollView, View, Text, TextInput, Pressable, Alert, type ViewStyle } from 'react-native';
import { useShallow } from 'zustand/react/shallow';
import { useRouter } from '../ui/nav';

import { useApp } from '../state/store';
import { SimTransport } from '../device/simTransport';
import { isImpossibleVoltage } from '../domain/impossibleReading';
import { SCENARIOS, type SimScenario } from '../device/simEngine';
import * as DB from '../db';
import {
  CAR_STATE_LABEL, CarState, Chemistry, Command, DEVICE_WAVEFORM_SLOTS, OcvMethod, TFlag, WifiState,
  UplinkResult, type DeviceInfo, type DeviceStatus, type DeviceConfig, type RawEstimatorState, type WifiLink,
} from '../device/contract';
import { rememberBoardWifi } from '../state/boardWifi';
import { agoText, signalText, uplinkHoldText, uplinkResultName, uplinkResultText, wifiStateName } from '../domain/wifiUplink';
import { ContractError } from '../device/codec';
import { firmwareAtLeast, resetReasonLabel } from '../domain/resetReason';
import { restBehindReadingLabel } from '../domain/restReadings';
import { describeLastReset } from '../domain/crashReport';
import { storageVerdict } from '../domain/storageHealth';
import { currentCaveat, fmtChargeAh, offsetSentence, zeroDriftCaveat } from '../domain/currentCaveat';
import { DQ_POLICY, excludedAt, type DqAnnotation } from '../domain/dataQuality';
import { liveTempGate, type LiveTempGate } from '../lib/tempHealth';
import {
  appCountFigure, appCountView, boardOcvQualified, calibrationRows, endSetupChangeNow, fmtLocalDateTimeExact, invalidStretchSince,
  netChargeCaveatText, ocvTierText, ocvVoltsCalibratedAtReading, zeroCoversWindow, zeroInsideWindowSentence,
  parseLocalDateTime, replaceReferencePrompt, rinJumpLine, sameMomentReference, setupChangeAnnotation, setupChangeText,
  setupKindSpec, tempReferenceFromInput, zeroBoardRefusalText, zeroRefusal, SETUP_KINDS, SETUP_LIST_KINDS, TEMP_REF_METHODS, type CountLike, type DiagRow, type SetupKind,
} from '../domain/diagnosticsView';
// ⚠️ B3.5's import scan allows batteryTemp here and in four other files only:
// the lagged estimate is display-only and must never reach a headline.
import { checkAgainstReferences, LAG_TEMP_LABEL, PROBE_MAX_RMS_C, PROBE_MIN_EACH_CLASS, PROBE_MIN_PAIRS, type ReferenceCheck } from '../domain/batteryTemp';
import { OCV_MAX_DECAY_RATIO } from '../domain/ocvFit';
import { configZeroed, configZeroForced, phoneCountQualified, withheldCharge } from '../domain/socCharge';
import { isChemistry } from '../domain/chemistry';
import { heapFragmentation, trimLabel } from '../domain/statusExt';
import { recordCalibrationAfterCommand } from '../lib/calibrationSnapshot';
import { Body, Button, Caption, Card, Divider, Heading, KeyValue, Pill, Row, Screen, SectionHeader, SectionRow, Sparkline, Stat, Title } from '../ui/components';
import { radius, space, type as T, useTheme } from '../ui/theme';
import { CONTENT_MAX, contentStyle, useLayout, type Layout } from '../ui/layout';
import { MeasuredWidth } from '../ui/measure';
import { DriveElsewhereNote } from '../ui/DriveElsewhereNote';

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

/**
 * A guard screen (no monitor, wrong monitor) is a reading column: today's 24 pt padding at compact, the layout's pad
 * where that is wider, and a cap of 680 + 2 x that pad (spec D.1 item 5, A.8.12: padding from L).
 */
function guardStyle(L: Layout): ViewStyle {
  const gp = Math.max(space.xl, L.pad);
  return { width: '100%', maxWidth: CONTENT_MAX.reading + 2 * gp, alignSelf: 'center', padding: gp };
}

/** The Reboot confirmation (E46 spec A.8.12, copy row 58). */
export const REBOOT_CONFIRM_TITLE = 'Restart the monitor?';
export const REBOOT_CONFIRM_BODY = 'It drops the connection for about 15 seconds.';

/**
 * The setup form's line while "Still open" is picked. ⚠️ IT NAMES ONLY WHAT IS LEFT OUT: it said "everything from the
 * start on is left out", but an open GROUND_TEST or INSTALL_CHANGE (the only kinds the form can leave open) excludes
 * current, charge and crank resistance (DQ_POLICY), and resting voltage and temperature from that time are still used.
 * The same words as the closed Research tools row.
 */
export const STILL_OPEN_TEXT = 'Still open: current, charge and crank resistance from the start on are left out until you mark it ended.';

/**
 * Setup changes still open: not retracted, an interval with no end. Current, charge and crank resistance from their
 * start on are left out (DQ_POLICY's purposes for GROUND_TEST and INSTALL_CHANGE), so the closed Research tools row
 * says so.
 */
export function openSetupChanges(annotations: readonly DqAnnotation[] | null): number {
  return (annotations ?? []).filter((a) => SETUP_LIST_KINDS.includes(a.kind) && a.retracted_at == null && a.to_s == null
    && DQ_POLICY[a.kind]?.shape !== 'point').length;
}

/**
 * The research forms (setup changes, reference temperatures) under one closed row (E46 spec A.8.12). The testID
 * matches test-utils/vehicleDisclosures.ts IS_TOGGLE, so the screen tests open it and read the forms.
 */
function ResearchTools({ openSetupChanges: openN, children }: { openSetupChanges: number; children: React.ReactNode }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <>
      <SectionRow
        testID="diagnostics-research-toggle"
        title="Research tools"
        summary={openN > 0
          // Only GROUND_TEST and INSTALL_CHANGE can be open (a calibration step is a point), and DQ_POLICY gives both the
          // same purposes: current, charge, crank resistance (and the trend boundary). Resting voltage, temperature and
          // absolute voltage from that time are still used, so the row names only what is left out.
          ? `${openN} setup change${openN === 1 ? '' : 's'} still open: current, charge and crank resistance from `
            + `${openN === 1 ? 'its' : 'each one\'s'} start on are left out until ${openN === 1 ? 'it is' : 'they are'} marked ended`
          : 'Setup changes and reference temperatures'}
        // Coloured text is always a *Text token (spec A.4.2): light-mode watch is a fill, 2.49:1 on white.
        summaryColor={openN > 0 ? t.watchText : undefined}
        open={open}
        onToggle={() => setOpen((o) => !o)}
      />
      {open ? children : null}
    </>
  );
}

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

/**
 * The SPI flash row: what the module could hold AND what this firmware carries.
 * `wifiLink` undefined = GATT.WIFI not read yet; null = the board has none.
 */
export function flashRowText(flashMb: number, wifiLink: WifiLink | null | undefined, wifiError: string | null = null): string {
  const size = flashMb > 0 ? `${flashMb} MB` : 'not reported (firmware < 0.19.0)';
  if (wifiLink) return `${size} — WiFi build (wifi16), WiFi uplink present`;
  if (wifiError) return `${size} — could not read the WiFi characteristic (${wifiError})`;
  if (wifiLink === undefined) return flashMb > 0 ? `${size} — checking for WiFi…` : size;
  if (flashMb >= 8) return `${size} — room for WiFi, but this firmware has none (the wifi16 build goes on over USB once)`;
  return flashMb > 0 ? `${size} — too small for WiFi` : size;
}

export default function DiagnosticsScreen() {
  const t = useTheme();
  const router = useRouter();
  // E46 (spec A.8.12): the reading width, and the sparklines measure their own card instead of reading the window.
  const L = useLayout();
  // ⚠️ A SELECTOR, NOT A BARE useApp() (APP-09). The bare hook subscribes to
  // the whole store, so this screen re-rendered on every unrelated write as
  // well as on the 2 Hz telemetry it actually shows.
  const { transport, telemetry, liveSoc, connection, activeDeviceId, countSummary, sendCommand, syncing,
          simStartEngine, simSetScenario, simAdvanceHours, simSetTimeScale } = useApp(useShallow((s) => ({
    transport: s.transport, telemetry: s.telemetry, liveSoc: s.liveSoc, connection: s.connection,
    activeDeviceId: s.activeDeviceId,
    // The fleet summary of the vehicle this board is on (its battery and the
    // board's calibration), for App SoC's qualifier (B3.2 x B4.3). Matched by
    // device, never by vehicle alone, so another board's battery is never used.
    countSummary: s.fleet.find((f) => s.activeDeviceId != null && f.device?.device_id === s.activeDeviceId) ?? null,
    // A boolean, not syncProgress itself: the screen re-judges the
    // temperature when a sync ENDS, and must not re-render on every progress tick.
    syncing: s.syncProgress != null,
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
  // null = not judged yet: not valid. sinceS dates the zero hold (TEM-7).
  const [gate, setGate] = useState<LiveTempGate | null>(null);
  const logTempValid = gate ? gate.valid : null;
  // GATT.WIFI (firmware 0.35.0 wifi16 builds): undefined = not read yet, null =
  // the board has no WiFi characteristic (a 4 MB build). wifiError is a read
  // that failed or would not decode - a different fact from "no WiFi".
  const [wifiLink, setWifiLink] = useState<WifiLink | null | undefined>(undefined);
  const [wifiError, setWifiError] = useState<string | null>(null);
  // Every annotation of the device INCLUDING retracted ones: the setup-change
  // list, and the id check (an id is taken for ever). null = not loaded.
  const [allAnnotations, setAllAnnotations] = useState<DqAnnotation[] | null>(null);
  // Battery-case reference readings (TEM-9) and the lagged estimate's check
  // against them (B3.5 checkAgainstReferences, display only).
  const [refs, setRefs] = useState<DB.TempReference[] | null>(null);
  const [refCheck, setRefCheck] = useState<ReferenceCheck | null>(null);
  // Bumped after this screen writes an annotation or a reference, to re-read them.
  const [reloadKey, setReloadKey] = useState(0);
  // The device the per-device state above was loaded for (B3.4 hand-off).
  const loadedFor = useRef<string | null>(null);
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
    // Another board's WiFi answer must not describe this one.
    setWifiLink(undefined); setWifiError(null);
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
      // GATT.WIFI rides the timer too: the heap before / lowest during the last
      // attempt are what the bench test (plan B3) reads off this screen.
      void transport.readWifiLink()
        .then((l) => {
          setWifiLink(l); setWifiError(null);
          const dev = useApp.getState().activeDeviceId;
          if (dev) rememberBoardWifi(dev, l);
        })
        .catch((e) => setWifiError(e?.message ?? String(e)));
    };
    pullRaw();
    const rawTimer = setInterval(pullRaw, 5000);
    // Reflect the scenario the connected simulator is ACTUALLY running, rather
    // than defaulting the chip to 'healthy' and misreporting the device state.
    if (transport instanceof SimTransport) setScenario(transport.engine.profile.scenario);
    return () => clearInterval(rawTimer);
  }, [transport]);

  // The board's own stuck flag, as a boolean so the 5 s RawState refresh does
  // not re-run the loader below unless the flag itself changes.
  const rawTempStuck = raw?.tempStuck === true;

  useEffect(() => {
    // ⚠️ RESET ON EVERY DEVICE CHANGE, NOT ONLY ON NONE (B3.4 hand-off). The
    // previous board's annotations and gate verdict must never judge the next
    // board's temperature while its own are loading: until they arrive, the
    // temperature is not judged, which is "not valid" everywhere below.
    if (loadedFor.current !== activeDeviceId) {
      loadedFor.current = activeDeviceId;
      setDeviceRow(null); setAnnotations(null); setAllAnnotations(null); setGate(null);
      setRefs(null); setRefCheck(null);
    }
    if (!activeDeviceId) return;
    // ⚠️ RE-JUDGED WHEN A SYNC ENDS (B3.4 hand-off): the sync is what brings
    // the rows and runs the detectors that open or close a frozen run. While
    // one runs, the last verdict stands.
    if (syncing) return;
    let cancelled = false;
    const dev = activeDeviceId;
    void DB.listDevices()
      .then((ds) => { if (!cancelled) setDeviceRow(ds.find((d) => d.device_id === dev) ?? null); })
      .catch(() => {});
    void DB.listAnnotations(dev, { includeRetracted: true })
      .then((a) => {
        if (cancelled) return;
        setAllAnnotations(a);
        setAnnotations(a.filter((x) => x.retracted_at == null));
      })
      .catch(() => { if (!cancelled) { setAnnotations(null); setAllAnnotations(null); } });
    void liveTempGate(dev, { tempStuck: rawTempStuck })
      .then((g) => { if (!cancelled) setGate(g); })
      .catch(() => { if (!cancelled) setGate(null); });
    void (async () => {
      try {
        const rs = await DB.listTempReferences(dev);
        if (cancelled) return;
        setRefs(rs);
        if (!rs.length) { setRefCheck(null); return; }
        // The rows the lagged estimate needs: from a day before the oldest
        // reading (the estimate wants 6 h of contiguous history) to just after
        // the newest. Raw rows older than the local retention simply refuse.
        const lo = Math.min(...rs.map((r) => r.epoch_s)) - 86400;
        const hi = Math.max(...rs.map((r) => r.epoch_s)) + 3600;
        const [rows, anns] = await Promise.all([DB.listSamples(dev, lo, hi), DB.listAnnotations(dev)]);
        if (cancelled) return;
        setRefCheck(checkAgainstReferences(
          rows.map((r) => ({ epoch_s: r.epoch_s, temp_c: r.temp_c, volts: r.volts })), rs, anns, { deviceId: dev }));
      } catch { if (!cancelled) { setRefs(null); setRefCheck(null); } }
    })();
    return () => { cancelled = true; };
  }, [activeDeviceId, transport, syncing, rawTempStuck, reloadKey]);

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
        <View style={guardStyle(L)}>
          <Body dim>Not connected to a monitor. Connect from a vehicle screen to see live diagnostics.</Body>
        </View>
      </Screen>
    );
  }

  const firmware = info?.firmware ?? deviceRow?.firmware ?? null;
  // ⚠️ THE CURVE CHANGED ON THE BOARD IN 0.28 (cross:X-01). Before it, the
  // board turned rested voltage into charge with the CDR straight line while
  // the app used the BCI table, so a gap between the two was partly METHOD.
  // null = firmware not read yet: say nothing version-specific.
  const sameCurve = firmwareAtLeast(firmware, '0.28.0');
  // ⚠️ AND THE HEALTH FORMULA CHANGED IN 0.40 (firmware PR #42, OPEN_WORK.md
  // E8): 0.28-0.39 publish the D3 ratio R_new / R25, 0.40+ the linear
  // 2 - R25 / R_new the app now uses. A 0.39 board reads higher than the app
  // for the same battery (Lukesmobile 70.3 % against 57.7 %).
  const sameSoh = firmwareAtLeast(firmware, '0.40.0');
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
  const nowS = Math.floor(Date.now() / 1000);
  const excludedNow = annotations != null && offsetDeviceId != null
    && excludedAt(annotations, offsetDeviceId, nowS, 'temperature');
  const tempValidNow = raw?.tempStuck !== true && annotations != null && offsetDeviceId != null
    && logTempValid === true && !excludedNow;
  // TEM-7: the zero refuses to start unless the temperature is positively a
  // measurement now (diagnosticsView.zeroRefusal). Same inputs as tempValidNow,
  // plus a live reading.
  const zeroBlock = zeroRefusal({
    tempC: telemetry?.tempC, tempStuck: raw?.tempStuck, annotationsLoaded: annotations != null && offsetDeviceId != null,
    excludedNow, gateValid: logTempValid,
  });
  // When the temperature stopped being a measurement, for the zero hold's age:
  // the gate's own start, else the start of the continuous invalid stretch of
  // temperature annotations that covers now, walked back through adjoining
  // closed rows (diagnosticsView.invalidStretchSince). With the board's stuck
  // flag set the gate has no start of its own, so the walk-back is what keeps
  // a split chain (733a's seed + open continuation) from dating the hold ~57 h
  // too young (B4.3 review round 2).
  const invalidSinceS = tempValidNow ? null
    : gate && !gate.valid && gate.sinceS != null ? gate.sinceS
      : annotations && offsetDeviceId ? invalidStretchSince(annotations, offsetDeviceId, nowS)
        : null;
  // The zero hold is decided by the BOARD's rule (stuck flag, or a live reading
  // that is NaN or outside -45..130 °C); the app's verdict only dates it.
  const tempJudged = annotations != null && offsetDeviceId != null && logTempValid != null;
  const calRows: DiagRow[] = cfg ? calibrationRows(cfg, {
    board: { telemetrySeen: telemetry != null, tempC: telemetry?.tempC, tempStuck: raw?.tempStuck },
    tempJudged, tempValidNow, invalidSinceS, nowS,
  }) : [];
  // SOC-8 / B3.2 hand-off: the SOC-7 count, "—" unless anchored. `count` is
  // B3.2's PhoneCount; read structurally so this compiles either side of it.
  // E45 (b): a count anchored before this vehicle's current battery was installed is not shown (shownCharge).
  const appCount = appCountView(socStateForBattery(liveSoc, countSummary?.chargeFromS ?? null) as ({ count?: CountLike | null } | null));
  // B3.2 x B4.3 integration: the anchored count is shown through B3.2's
  // phoneCountQualified - its tier, or "—" with the reason - with the same
  // inputs the vehicle screen's methods panel uses (the battery's rating, the
  // board's calibration from the fleet summary, the battery's chemistry).
  const countBattery = countSummary?.battery ?? null;
  const countChem = (countBattery?.chemistry ?? Chemistry.Flooded) as Chemistry;
  const countCal = countSummary?.chargeInputs?.cal ?? (offsetDeviceId ? { deviceId: offsetDeviceId } : null);
  // No fleet summary for this board (not loaded yet, or no vehicle has it):
  // withheld, and said as that rather than "no battery rating".
  const appCountQ = appCount.soc == null ? null
    : countSummary == null ? withheldCharge('no vehicle\'s battery is loaded for this board yet')
      : !isChemistry(countChem) ? withheldCharge('the battery chemistry is unknown')
        : phoneCountQualified(liveSoc, { battery: countBattery, cal: countCal, chem: countChem });
  const appFig = appCountFigure(appCount, appCountQ);
  // PRE-3: the board's last resting-voltage reading, with its tier. Its
  // temperature counts only if nothing marks it invalid at the reading's own
  // moment (and the live gate did not already fail before it).
  const ocvTempValid = raw != null && raw.lastOcvTempC != null && raw.lastOcvEpoch > 0
    && annotations != null && offsetDeviceId != null
    && !excludedAt(annotations, offsetDeviceId, raw.lastOcvEpoch, 'temperature')
    && !(gate && !gate.valid && (gate.sinceS == null || gate.sinceS <= raw.lastOcvEpoch));
  // Review round 3: the gain counts as calibrated only if the calibration is
  // known to predate the reading (B3.2's rule) - today's Config does not
  // calibrate a reading the firmware kept from before `cal volts`.
  const summaryCal = countSummary?.chargeInputs?.cal ?? null;
  const ocvVoltsCal = raw != null && ocvVoltsCalibratedAtReading(summaryCal, cfg, raw.lastOcvEpoch);
  const ocvTier = raw ? ocvTierText(boardOcvQualified(raw, cfg, ocvTempValid, ocvVoltsCal)) : null;
  // The live Config while connected; else the zero every surface decides (the fleet's calibration, zeroState: the
  // board's snapshots, OPEN_WORK E38), the devices row only when that is not known - NULL on a phone that never connected.
  // ⚠️ A FORCED ZERO IS NOT A ZERO, LIVE OR NOT (socCharge.configZeroed / snapshotZeroed, OPEN_WORK E38 review 119-1): while
  // connected the Config's own zeroForced bit decides (the same bit the red "Zero forced" row below reports); otherwise the
  // fleet's calibration, which already carries it.
  const zeroForcedNow = cfg ? configZeroForced(cfg) : summaryCal?.zeroForced === true;
  const zeroedNow = cfg ? configZeroed(cfg) : summaryCal?.zeroed ?? deviceRow?.zeroed ?? null;
  // Review round 3: netAh resets only at boot (or ZeroCoulomb), never on a
  // zero, so it is credited as zeroed only when the zero predates this boot.
  // The trip counters persist across reboots and the board does not report
  // when the trip began: an unknown window, so never credited.
  // ⚠️ uptimeMs is the board's 32-bit millis(), which wraps after 49.7 days of
  // continuous running; a wrapped uptime puts this boot later than it was.
  // Nothing on the wire says whether it wrapped (noted in OPEN_WORK E4).
  const bootS = telemetry != null && Number.isFinite(telemetry.uptimeMs) ? nowS - telemetry.uptimeMs / 1000 : null;
  const netZeroed = zeroCoversWindow({ zeroedNow, summaryCal, cfg, fromS: bootS });
  const tripZeroed = zeroCoversWindow({ zeroedNow, summaryCal, cfg, fromS: null });
  const offsetCtx = {
    // The Config's raw `zeroed` is true for a forced zero: the band and the caveat take the decided value, and `zeroForced`
    // makes the caveat say what happened (currentCaveat's forced sentence) rather than "never been zeroed".
    cal: { ...(cfg ?? {}), ...(cfg ? { zeroed: configZeroed(cfg) } : {}), zeroForced: zeroForcedNow, deviceId: offsetDeviceId },
    tempC: tempValidNow ? telemetry?.tempC ?? null : null,
    ratedAh: raw?.capacityAh ?? null,
  };
  const caveat = currentCaveat(zeroedNow, offsetCtx);
  const zeroDrift = configZeroed(cfg) ? zeroDriftCaveat(offsetCtx.cal, offsetCtx.tempC) : null;
  const netChargeCaveat = netChargeCaveatText(caveat, zeroDrift, zeroedNow, offsetCtx, netZeroed);
  const tripCaveat = caveat ?? (zeroedNow && !tripZeroed
    ? zeroInsideWindowSentence('the trip\'s charge in and out', 'the trip (the board does not report when it began)', offsetCtx)
    : null);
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
    // ⚠️ REFUSED BEFORE ANYTHING IS SENT while the board temperature is not a
    // measurement (plan B4.3, TEM-7): the zero stores T0, and a T0 nobody can
    // trust makes every later drift correction and offset band wrong while the
    // zeroed board's band is NARROWER. The board's ZeroGuard still applies after.
    if (zeroBlock) {
      Alert.alert('Zero refused', zeroBlock.message);
      return;
    }
    Alert.alert(
      'Zero the current channel?',
      'Nothing may be flowing through the shunt. With the monitor bolted to the battery '
      + 'terminal, disconnect the vehicle cable from its busbar first — the board stays '
      + 'powered from the other post.\n\n'
      + 'The device refuses any offset large enough to be real current, so if the load is '
      + 'still connected this will fail and say so. From firmware 0.34.0 it also refuses while its own '
      + 'temperature reading is not usable.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Zero it',
          onPress: async () => {
            const before = cfg?.zeroed ?? false;
            const prior = cfg;
            try {
              await sendCommand(Command.ZeroCurrent);
              // The device averages 64 frames (256 from firmware 0.34, about
              // 65 ms) before storing; give it room.
              await new Promise((r) => setTimeout(r, 1500));
              const after = await transport?.readConfig();
              if (after) setCfg(after);
              // E45 F2: the re-read is a calibration snapshot, recorded at the command (lib/calibrationSnapshot).
              await recordCalibrationAfterCommand(transport, activeDeviceId, after);
              // ⚠️ "STORED", NOT "TRUSTWORTHY". A stored zero has passed the
              // board's band, not the acceptance checks of procedure P3: the
              // cable-off mean and a clamp-meter comparison decide whether the
              // current channel can be believed.
              if (after?.zeroed && !before) {
                Alert.alert('Zeroed',
                  `Stored${after.zeroTempC != null ? ` at ${after.zeroTempC} °C` : ''}. `
                  + 'With the cable still off, the current should read within 10 mA of zero; then reconnect the '
                  + 'vehicle cable and compare a clamp meter (procedure P3). Record the cable-off window below as a '
                  + 'wiring change.');
              } else if (after?.zeroed && before && prior
                  && after.zeroCounts === prior.zeroCounts && after.zeroTempC === prior.zeroTempC
                  && after.calibratedAt === prior.calibratedAt) {
                // ⚠️ A REFUSAL ON A BOARD ALREADY ZEROED LOOKED LIKE SUCCESS:
                // `zeroed` stays true either way, so only a changed zero (counts,
                // temperature or stamp) says a new one was stored.
                // B5.4 (C.2 item 5): every cause the board has, each with its own remedy (zeroBoardRefusalText).
                Alert.alert('Not changed', zeroBoardRefusalText(firmware, 'unchanged'));
              } else if (after?.zeroed && before) {
                Alert.alert('Re-zeroed', 'The stored offset was replaced with a fresh measurement. Check it as in '
                  + 'procedure P3, and record the cable-off window below as a wiring change.');
              } else {
                Alert.alert('Refused', zeroBoardRefusalText(firmware, 'refused'));
              }
            } catch (e: any) {
              Alert.alert('Could not zero', e?.message ?? String(e));
            }
          },
        },
      ],
    );
  };

  /**
   * ⚠️ A REBOOT DROPS THE LINK, SO IT ASKS FIRST (E46 spec A.8.12, P7: nothing a visitor taps can break the demo).
   * The command is sent only from the destructive button; Cancel, or dismissing the dialog, sends nothing.
   */
  const confirmReboot = () => {
    Alert.alert(REBOOT_CONFIRM_TITLE, REBOOT_CONFIRM_BODY, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Restart', style: 'destructive', onPress: () => { void sendCommand(Command.Reboot); } },
    ]);
  };

  return (
    <Screen>
      <ScrollView contentContainerStyle={[contentStyle(L, 'reading'), { paddingTop: L.pad, gap: space.md, paddingBottom: 60 }]}>
        {/* E43: on another board while a car's route records - say why that car's numbers are not here. */}
        <DriveElsewhereNote />

        {/* ---------------- raw live values ---------------- */}
        <Card>
          <Row style={{ justifyContent: 'space-between', marginBottom: space.md }}>
            <Heading>Live signal</Heading>
            {/* E46 copy row 57: the link's state in a word a person says; the other phases keep their own name. */}
            <Pill label={connection.phase === 'ready' ? 'Connected' : connection.phase} color={connection.phase === 'ready' ? t.good : t.watch} />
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
              {/* E45 F2: the board's `cal temp` trim (firmware 0.47.0 Status byte 5). It is ADDED
                  before the board reports any temperature, so boards with different trims report on
                  different scales - 1c8f5733cfae carries about -7 °C. Not reported is said, never "none". */}
              <KeyValue k="Board temperature trim"
                v={trimLabel(status?.tempTrimC, { statusRead: status != null, simulated: transport?.kind === 'sim' })} />
              <Divider />
              <Row gap={space.lg}>
                {/* ⚠️ "SINCE BOOT", AND NO MORE DECIMALS THAN THE CHANNEL HAS
                    (plan B4.3, SOC-8). netAh is reset only by a reboot or
                    ZeroCoulomb (whose button is gone, D11), never by an anchor;
                    fmtChargeAh gives two decimals once zeroed and one before,
                    because an unzeroed offset of a few hundred mA makes the
                    second a noise digit. "Zeroed" here means the zero predates
                    this boot (zeroCoversWindow): a zero made mid-boot leaves
                    the unzeroed time before it in the figure (review round 3).
                    The offset caveat follows below. */}
                <Stat label="Net charge since boot" value={fmtChargeAh(telemetry.netAh, netZeroed)} unit="Ah" />
                {/* B5.3 (OPEN_WORK E4, from B4.1 / B4.3 / B5.1): the board's bare telemetry.soc has no qualifier
                    here, so it is LABELLED as the raw count (the caption says where the qualified figure is). */}
                <Stat label="Device SoC (raw count)" value={telemetry.soc != null ? (telemetry.soc * 100).toFixed(1) : '—'} unit="%" />
                {/* SOC-8 / B3.2: the SOC-7 phone count, "—" unless anchored, and through phoneCountQualified (its tier, or "—" with the reason). */}
                <Stat label="App SoC" value={appFig.value} unit="%" />
              </Row>
              <Caption style={{ marginTop: 6 }}>
                {/* plan B4.3 caption fix: the app runs its own counter while
                    connected; the board counts all the time. */}
                {'The app runs its own counter while connected; the board counts all the time. '}
                {'Device SoC is the board\'s raw count, shown without a tier or range; the charge figure on the vehicle screen is the qualified one. '}
                {sameCurve === true
                  ? 'Both turn a rested voltage into charge with the same curve (the BCI table, temperature-corrected), '
                    + 'so a gap between Device SoC and App SoC that persists is coulomb-counting drift or a different '
                    + 'anchor, not a difference of method.'
                  : sameCurve === false
                    ? `This board runs firmware ${firmware}, which turns a rested voltage into charge with its older `
                      + 'CDR straight line while the app uses the BCI table - so part of any gap between Device SoC '
                      + 'and App SoC is the method, not drift. Firmware 0.28 puts both on one curve.'
                    : 'A gap between the two that persists means one of them has drifted or anchored differently.'}
                {` ${appCount.detail}`}
                {appFig.tier ? ` ${appFig.tier}` : ''}
                {raw?.ocvMethod === OcvMethod.SettledTerminal
                  ? ' The board\'s last anchor was a settled terminal voltage - the three windows were too flat to '
                    + 'fit - which is a weaker reading than an extrapolation or a 12-hour rest.'
                  : ''}
              </Caption>
              {/* plan B4.3: net charge "with the offset caveat", beside the
                  figure on every board: the unzeroed sentence, else the zeroed
                  board's drift sentence, else (itc applied) the residual
                  offset band - bands.ts keeps a floor even then, and netAh
                  integrates it over the uptime (B4.3 review round 2). */}
              {netChargeCaveat ? <Caption style={{ marginTop: 6, color: t.watch }}>{netChargeCaveat}</Caption> : null}
              {/* ⚠️ THE BOARD'S OWN HEALTH FIGURE, LABELLED AS ITS MODEL. It is
                  rated-basis (the battery's CCA, not its own baseline, which
                  only the app knows), and before 0.28 it was the CDR linear
                  formula behind a gate that failed open - a reboot re-graded
                  the last stored crank whatever its temperature or charge
                  (cross:X-02, W2-003).
                  ⚠️ ONLY A VERSION KNOWN TO BE 0.40+ EARNS 'linear model', the
                  app's own formula; 0.28-0.39 is 'ratio model'. sameCurve /
                  sameSoh are null before readInfo and the device row answer,
                  for good if both fail, and for an unparseable version - and
                  any of those may be a 0.25.0 board. Unknown is treated like
                  pre-0.28: neutral label, comparison-only caveat.
                  A 0.40+ board that learned a new battery's own R_new
                  (rintrend::rNewOf) still divides by a different R_new than
                  the app's 2.268/CCA or commissioning baseline (E8). */}
              <KeyValue
                k={sameSoh === true
                  ? 'Device SOH (rated basis, linear model)'
                  : sameCurve === true
                    ? 'Device SOH (rated basis, ratio model)'
                    : sameCurve === false
                      ? 'Device SOH (rated basis, CDR formula)'
                      : 'Device SOH (rated basis, board formula unknown)'}
                v={telemetry.soh != null ? `${(telemetry.soh * 100).toFixed(1)} %` : 'not published'} />
              {sameSoh !== true && telemetry.soh != null ? (
                <Caption>
                  Shown for comparison only: {sameCurve === true
                    ? 'firmware 0.28-0.39 publishes health as the ratio R_new/R25, which reads higher than the app\'s linear 2 − R25/R_new for the same battery (firmware 0.40 adopts the linear form).'
                    : <>{sameCurve === false
                      ? 'firmware before 0.28'
                      : 'this board\'s firmware version is not known, and firmware before 0.28'} grades a crank with
                    the CDR formula and can re-grade an old one after a reboot.</>} The health on the vehicle screen is
                  the app&apos;s, from cranks it admitted.
                </Caption>
              ) : sameSoh === true && telemetry.soh != null ? (
                <Caption>
                  Same formula as the app. After a battery swap this firmware learns the new battery&apos;s own
                  resistance from its first 20 starts and grades against that; the app grades against the rating
                  (or its commissioning baseline), so the two can differ until that is ported.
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
                {/* B3.2 hand-off: what the phone count rests on, not the
                    legacy confidence (which keeps today's 30-minute pull for
                    the alerts, D51, and is not a tier). */}
                <Stat label="App count anchor" value={appCount.anchor} />
              </Row>

              <MeasuredWidth estimate={L.innerWidth('reading')} style={{ marginTop: space.md }}>
                {(sparkW) => (
                  <>
                    <Caption>Terminal voltage (last {bufs.v.length} samples)</Caption>
                    <Sparkline values={bufs.v} width={sparkW} height={L.chart.sparkline} color={t.accent} />
                    <Caption style={{ marginTop: space.sm }}>Current</Caption>
                    <Sparkline values={bufs.a} width={sparkW} height={L.chart.sparkline} color={t.watch} />
                  </>
                )}
              </MeasuredWidth>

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
                  <KeyValue k="Charge in, this trip"  v={`${fmtChargeAh(raw.tripChgAs / 3600, tripZeroed)} Ah`} />
                  <KeyValue k="Charge out, this trip" v={`${fmtChargeAh(Math.abs(raw.tripDsgAs) / 3600, tripZeroed)} Ah`} />
                  {tripCaveat ? <Caption style={{ color: t.watch }}>{tripCaveat}</Caption> : null}

                  <Divider />
                  {/* The rest timer is the thing you actually want to watch after
                      parking, and it was the one number with no home on any screen. */}
                  <KeyValue
                    k="Open-circuit voltage"
                    v={raw.lastOcvVolts != null
                      ? `${raw.lastOcvVolts.toFixed(3)} V · ${OCV_METHOD_LABEL[raw.ocvMethod] ?? raw.ocvMethod}`
                      : 'never captured'} />
                  {/* PRE-3: the reading's tier as a charge figure (B3.1
                      qualifiedReading): a 65-minute result is a prediction
                      (Rough at best), and nothing under 12 h beats Estimated. */}
                  {ocvTier ? <Caption>{ocvTier}</Caption> : null}
                  {/* ⚠️ lastOcvRestedS IS THE REST BEHIND THE LAST READING, NOT A
                      LIVE COUNTDOWN, and using it as one was wrong: it is 0
                      until a reading lands, so it would have read "not resting
                      yet" for the entire 65 minutes somebody is standing there
                      waiting. It is only meaningful once there IS a reading.

                      The board runs its own rest timer (g_resting_since_ms) and
                      does NOT publish it, so the honest live number is the
                      app's own - which only advances while the phone is
                      connected. Both are shown, labelled as what they are. */}
                  {/* E45: from firmware 0.47.0 a 12-hour reading's rested_s is QUIET time - short parked
                      wakes paused the board's clock and are left out - so it is labelled as that. */}
                  {raw.lastOcvVolts != null ? (() => {
                    const l = restBehindReadingLabel(raw.ocvMethod, firmware);
                    return <KeyValue k={l.k} v={`${fmtRest(raw.lastOcvRestedS)}${l.suffix}`} />;
                  })() : null}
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
                      v={appCount.quietS != null ? fmtRest(Math.round(appCount.quietS)) : '—'} />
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
                  {/* SOH-3 Phase A: a clear bit is "no rise" only once the
                      board has graded a start (TFlag.SOH_VALID); otherwise the
                      check was not evaluated (diagnosticsView.rinJumpLine). */}
                  {(() => {
                    const rj = rinJumpLine({ rinJump: raw.rinJump, firmware, telemetryFlags: telemetry.flags });
                    return raw.rinJump === true ? (
                      <>
                        <KeyValue k="Internal resistance" v={rj.value} color={t.watch} />
                        <Caption>
                          The board measured R25 more than 20% above its own baseline (temperature-corrected). It
                          holds this until the next qualifying start. Check the terminals and clamps.
                        </Caption>
                      </>
                    ) : (
                      <KeyValue k="Internal resistance" v={rj.value} />
                    );
                  })()}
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
              {/* B3.2 hand-off: the phone count's own clocks - quiet this
                  phone watched toward the 12-hour re-anchor, and time since
                  its anchor - not the legacy 30-minute rest timer. */}
              <Caption style={{ marginTop: space.sm }}>
                Phone count: quiet watched {appCount.quietS != null ? fmtDuration(appCount.quietS) : '—'} of 12h ·
                since anchor{' '}{appCount.sinceAnchorS != null ? fmtDuration(appCount.sinceAnchorS) : '—'}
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
              {/* ⚠️ ROOM FOR WiFi IS NOT WiFi. From 0.35.0 only the wifi16
                  build carries the radio code, and it says so by publishing
                  GATT.WIFI; a 16 MB module running the 4 MB build has none.
                  So the row says what the FIRMWARE carries, not only what the
                  module could hold. */}
              <KeyValue k="SPI flash" v={flashRowText(info.flashMb, wifiLink, wifiError)} />
              {wifiLink ? (
                <Pressable onPress={() => router.push({ pathname: '/wifi', params: { deviceId: info.deviceId } })}
                  accessibilityRole="button" accessibilityLabel="Open WiFi setup">
                  <KeyValue k="WiFi setup" v="open  ›" />
                </Pressable>
              ) : null}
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
                      ? `set${cfg.zeroTempC != null ? ` at ${cfg.zeroTempC} °C` : ''}${zeroForcedNow ? ' - FORCED, not trusted' : ''}`
                      : 'NEVER SET'} />
                  <KeyValue k="Battery rating on board"
                    v={cfg.ratedCca ? `${cfg.ratedCca} CCA` : 'NOT SET'} />
                  {!cfg.zeroed ? (
                    <Caption style={{ color: t.bad }}>
                      The current channel has never been zeroed, so charge counting drifts: amps
                      {' '}{offsetSentence(false, offsetCtx)}. Use “Zero the current channel” below with
                      the vehicle cable off the busbar.
                    </Caption>
                  ) : zeroForcedNow ? (
                    // Zeroed, with the force option: not "never been zeroed" (currentCaveat's forced sentence), and not credited.
                    <Caption style={{ color: t.bad }}>{currentCaveat(false, offsetCtx)}</Caption>
                  ) : zeroDrift ? (
                    <Caption style={{ color: t.watch }}>{zeroDrift}</Caption>
                  ) : null}
                  {!cfg.ratedCca ? (
                    <Caption style={{ color: t.bad }}>
                      The monitor does not know the battery rating, so it will not report charge
                      or health of its own. Reconnect — the app re-sends it automatically.
                    </Caption>
                  ) : null}
                  {/* TEM-7: the calibration provenance firmware 0.34 reports
                      (B3.6). Not reported is never shown as false. */}
                  <Divider />
                  <Caption>Calibration provenance</Caption>
                  {calRows.map((r) => (
                    <KeyValue key={r.k} k={r.k} v={r.v}
                      color={r.tone === 'bad' ? t.bad : r.tone === 'watch' ? t.watch : undefined} />
                  ))}
                </>
              ) : null}
            </>
          ) : <Body dim>Reading…</Body>}
          {status ? (
            <>
              <Divider />
              {/* ⚠️ STATUS'S WiFi BYTE IS 0 ON EVERY FIRMWARE, the wifi16 build
                  included (plan 3.4), so "Disabled" there says nothing about
                  the uplink. A board with GATT.WIFI is described by that. */}
              {wifiLink ? null : <KeyValue k="WiFi" v={WifiState[status.wifi] ?? String(status.wifi)} />}
              {!wifiLink && status.ssid ? <KeyValue k="Network" v={`${status.ssid}${status.rssi ? ` (${status.rssi} dBm)` : ''}`} /> : null}
              {!wifiLink && status.ip ? <KeyValue k="Address" v={status.ip} /> : null}
              <KeyValue k="Free heap" v={`${(status.freeHeap / 1024).toFixed(1)} KB`} />
              {/* E45 F2 (firmware 0.47.0 Status bytes 8-19): the largest block and the low-water
                  mark beside the free figure, so fragmentation and the in-boot decline are visible;
                  and the log rows held until this boot's first time sync. Absent = not reported. */}
              {status.largestFreeBlock != null ? (
                <KeyValue k="Largest free block (last parked sample)"
                  v={`${(status.largestFreeBlock / 1024).toFixed(1)} KB (fragmented ${(heapFragmentation(status.freeHeap, status.largestFreeBlock)! / 1024).toFixed(1)} KB)`} />
              ) : null}
              {status.minFreeHeap != null ? <KeyValue k="Lowest free heap this boot" v={`${(status.minFreeHeap / 1024).toFixed(1)} KB`} /> : null}
              {status.unsyncedBoots != null && status.unsyncedBoots > 0 ? (
                <KeyValue k="Boots before a time sync"
                  v={status.unsyncedBoots > 1
                    ? `${status.unsyncedBoots} since the last sync - the log rows of ${status.unsyncedBoots - 1} were lost`
                    : 'this boot only - its log rows were held for the time sync, none lost'}
                  color={status.unsyncedBoots > 1 ? t.watch : undefined} />
              ) : null}
              {status.preSyncRestamped != null ? (
                <KeyValue k="Rows before time sync"
                  v={status.preSyncHolding
                    ? 'held, waiting for the time sync'
                    : `${status.preSyncRestamped} re-timed from uptime${status.preSyncDropped ? `, ${status.preSyncDropped} thinned (not kept)` : ''}`}
                  color={status.preSyncDropped ? t.watch : undefined} />
              ) : null}
            </>
          ) : null}
          {wifiLink ? (
            <>
              <Divider />
              <Caption>WiFi uplink (GATT.WIFI)</Caption>
              <KeyValue k="State" v={wifiStateName(wifiLink.state)} />
              <KeyValue k="Network" v={wifiLink.ssid ? `${wifiLink.ssid} · signal ${signalText(wifiLink.rssi)}` : 'not set'} />
              <KeyValue k="Token" v={wifiLink.tokenSet ? 'set' : 'not set'} />
              <KeyValue k="Last result" v={uplinkResultName(wifiLink.result)} />
              {wifiLink.result !== UplinkResult.None ? <Caption>{uplinkResultText(wifiLink.result, wifiLink.lastHttp)}</Caption> : null}
              {uplinkHoldText(wifiLink.hold) ? <KeyValue k="Held" v={uplinkHoldText(wifiLink.hold)!} /> : null}
              <KeyValue k="Last attempt" v={wifiLink.lastAttemptAgeS == null ? 'none this boot' : agoText(wifiLink.lastAttemptAgeS)} />
              <KeyValue k="Last success" v={wifiLink.lastSuccessAgeS == null ? 'none this boot' : agoText(wifiLink.lastSuccessAgeS)} />
              <KeyValue k="This boot" v={`${wifiLink.okCount} ok · ${wifiLink.failCount} failed · ${wifiLink.consecutiveFails} in a row`} />
              <KeyValue k="Next attempt" v={wifiLink.nextAttemptInS == null ? 'none scheduled' : `in ${wifiLink.nextAttemptInS} s`} />
              {/* The bench numbers (plan B3): they replace the provisional 72 KB / 20 KB heap thresholds. */}
              <KeyValue k="Heap before last attempt" v={wifiLink.heapBefore == null ? 'no attempt this boot' : `${wifiLink.heapBefore} B`} />
              <KeyValue k="Lowest heap during it" v={wifiLink.heapMin == null ? 'no attempt this boot' : `${wifiLink.heapMin} B`} />
              <KeyValue k="Radio on for" v={`${(wifiLink.lastDurationDs / 10).toFixed(1)} s`} />
              {wifiLink.lastHttp != null ? <KeyValue k="Last HTTP status" v={String(wifiLink.lastHttp)} /> : null}
              {wifiLink.ip ? <KeyValue k="Address" v={wifiLink.ip} /> : null}
              <KeyValue k="App slot" v={`${wifiLink.appSlotBytes} B`} />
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
            {zeroBlock ? <Caption style={{ color: t.watch }}>{zeroBlock.message}</Caption> : null}
            {/* ⚠️ NO "RE-ANCHOR TO 100 %" (D11). The firmware stores the
                ZeroCoulomb permille and never applies it, so the button did
                nothing on the board - and a declared 100 % would be an
                operator-declared state of charge, an unguarded number. The
                counter anchors only on a measured rested voltage. */}
            {/* E46 (spec A.8.12, copy row 58): a reboot drops the link, so it asks first and sends nothing on Cancel. */}
            <Button label="Reboot device" variant="ghost" onPress={confirmReboot} />
          </View>
        </Card>

        {/* ---------------- research tools: setup changes and reference temperatures ---------------- */}
        {/* E46 (spec A.8.12): the two research forms sit under one closed row. A setup change still open is
            bad news for every figure after it, so the closed row says so. */}
        <ResearchTools openSetupChanges={openSetupChanges(allAnnotations)}>
          {/* ---------------- setup changes (TEM-1) ---------------- */}
          {/* E35: a setup change or a reference temperature changes what the charge figures are judged by, so the fleet
              is refreshed too: My Vehicles and the vehicle screen read the summary it rebuilds. */}
          <SetupChangesCard
            deviceId={offsetDeviceId}
            annotations={allAnnotations}
            onChanged={() => { setReloadKey((k) => k + 1); void useApp.getState().refreshFleet().catch(() => {}); }}
          />

          {/* ---------------- reference temperature (TEM-9) ---------------- */}
          <TempReferenceCard
            deviceId={offsetDeviceId}
            refs={refs}
            check={refCheck}
            onChanged={() => { setReloadKey((k) => k + 1); void useApp.getState().refreshFleet().catch(() => {}); }}
          />
        </ResearchTools>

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

/** A labelled text field (Diagnostics' entry cards). */
function Field({
  label, value, onChange, placeholder, keyboardType, testID,
}: {
  label: string; value: string; onChange: (v: string) => void; placeholder?: string;
  keyboardType?: 'default' | 'numbers-and-punctuation' | 'decimal-pad'; testID?: string;
}) {
  const t = useTheme();
  return (
    <View style={{ marginBottom: space.sm }}>
      <Caption>{label}</Caption>
      <TextInput
        testID={testID}
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={t.textFaint}
        keyboardType={keyboardType}
        autoCapitalize="none"
        style={{ backgroundColor: t.surfaceAlt, borderRadius: radius.md, padding: space.md, color: t.text, fontSize: 15, marginTop: 4 }}
      />
    </View>
  );
}

/** A row of choice chips. */
function Chips<K extends string>({ options, value, onPick }: {
  options: readonly { id: K; label: string }[]; value: K; onPick: (k: K) => void;
}) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6, marginBottom: space.sm }}>
      {options.map((o) => (
        <Pressable
          key={o.id}
          accessibilityRole="button"
          accessibilityLabel={o.label}
          onPress={() => onPick(o.id)}
          style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: value === o.id ? t.accent : t.surfaceAlt }}
        >
          <Text style={[T.caption, { color: value === o.id ? '#fff' : t.textDim, fontWeight: '600' }]}>{o.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

/**
 * "Record a setup change" (plan B4.3, TEM-1; section 8: record every
 * procedure here). Writes a data_annotations row with source 'owner'
 * (diagnosticsView.setupChangeAnnotation); an owner row can be retracted,
 * never deleted, and never rewrites a detector's or the data review's row.
 * The list also shows the detected calibration changes and the data review's
 * ground-test window, read-only.
 */
function SetupChangesCard({ deviceId, annotations, onChanged }: {
  deviceId: string | null; annotations: DqAnnotation[] | null; onChanged: () => void;
}) {
  const t = useTheme();
  const [kind, setKind] = useState<SetupKind>('INSTALL_CHANGE');
  // "now", not the time the screen was opened: a default stamped at mount
  // would date an entry made an hour later an hour early (B4.3 review).
  const [fromText, setFromText] = useState('now');
  const [toText, setToText] = useState('');
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const spec = setupKindSpec(kind);
  const listed = (annotations ?? [])
    .filter((a) => SETUP_LIST_KINDS.includes(a.kind))
    .sort((a, b) => b.from_s - a.from_s)
    .slice(0, 20);

  const record = async () => {
    const nowS = Math.floor(Date.now() / 1000);
    if (annotations == null) { setMsg({ text: 'Still reading this monitor\'s records; try again in a moment.', bad: true }); return; }
    const r = setupChangeAnnotation({
      deviceId, kind, fromS: parseLocalDateTime(fromText, nowS), toS: open ? null : parseLocalDateTime(toText, nowS),
      open, note, nowS, existing: annotations,
    });
    if ('error' in r) { setMsg({ text: r.error, bad: true }); return; }
    setSaving(true);
    try {
      const wrote = await DB.upsertAnnotation(r.ok);
      if (!wrote) { setMsg({ text: 'Not written: a record with that id already exists.', bad: true }); return; }
      setMsg({ text: `Recorded: ${setupChangeText(r.ok)}`, bad: false });
      setNote(''); setFromText('now'); setToText('');
      onChanged();
    } catch (e: any) {
      setMsg({ text: `Could not record it: ${e?.message ?? e}`, bad: true });
    } finally { setSaving(false); }
  };

  const retract = (a: DqAnnotation) => {
    Alert.alert(
      'Retract this setup change?',
      'It stops excluding anything and stays in the record. A retraction cannot be undone; record a new entry instead.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Retract', style: 'destructive', onPress: async () => {
          try { await DB.retractAnnotation(a.id); onChanged(); } catch (e: any) { setMsg({ text: `Could not retract it: ${e?.message ?? e}`, bad: true }); }
        } },
      ],
    );
  };

  const endNow = async (a: DqAnnotation) => {
    const next = endSetupChangeNow(a, annotations ?? [], Math.floor(Date.now() / 1000));
    if (!next) return;
    try { await DB.upsertAnnotation(next); onChanged(); } catch (e: any) { setMsg({ text: `Could not end it: ${e?.message ?? e}`, bad: true }); }
  };

  return (
    <>
      <SectionHeader title="Setup changes" />
      <Card>
        <Body dim style={{ marginBottom: space.sm }}>
          Record a change to how the monitor is wired or calibrated - a ground test, the vehicle cable off the
          busbar, a calibration step - so the figures that depend on it leave that time out and trends split there.
          Times are this phone&apos;s local time, not UTC; the list shows both.
        </Body>
        <Caption>What changed</Caption>
        <Chips options={SETUP_KINDS.map((k) => ({ id: k.kind, label: k.label }))} value={kind} onPick={(k) => { setKind(k); setMsg(null); }} />
        <Caption style={{ marginBottom: space.sm }}>{spec.help}</Caption>
        <Field label={spec.point ? 'When (YYYY-MM-DD HH:MM, or now)' : 'Start (YYYY-MM-DD HH:MM, or now)'}
          value={fromText} onChange={setFromText} placeholder="now, or YYYY-MM-DD HH:MM local" keyboardType="numbers-and-punctuation" testID="setup-from" />
        {!spec.point ? (
          <>
            <Chips
              options={[{ id: 'ended', label: 'It has ended' }, { id: 'open', label: 'Still open' }] as const}
              value={open ? 'open' : 'ended'} onPick={(k) => setOpen(k === 'open')} />
            {!open ? (
              <Field label="End (YYYY-MM-DD HH:MM, or now)" value={toText} onChange={setToText}
                placeholder="now, or YYYY-MM-DD HH:MM local" keyboardType="numbers-and-punctuation" testID="setup-to" />
            ) : (
              <Caption style={{ marginBottom: space.sm }}>
                {STILL_OPEN_TEXT}
              </Caption>
            )}
          </>
        ) : null}
        <Field label={kind === 'OTHER' ? 'Note (required: what changed)' : 'Note (optional)'} value={note} onChange={setNote}
          placeholder="Cable off the busbar for the zero" testID="setup-note" />
        <Button label="Record setup change" variant="secondary" onPress={() => void record()} loading={saving} />
        {msg ? <Caption style={{ marginTop: space.sm, color: msg.bad ? t.bad : t.good }}>{msg.text}</Caption> : null}

        <Divider />
        <Caption>On record</Caption>
        {annotations == null ? <Caption>Reading…</Caption> : listed.length === 0 ? (
          <Caption>No setup changes recorded for this monitor.</Caption>
        ) : listed.map((a) => (
          <View key={a.id} style={{ marginTop: space.sm }}>
            <Body dim={a.retracted_at != null}>{setupChangeText(a)}</Body>
            {a.source === 'owner' && a.retracted_at == null ? (
              <Row gap={space.sm} style={{ marginTop: 4 }}>
                {a.to_s == null && endSetupChangeNow(a, annotations, Math.floor(Date.now() / 1000)) ? (
                  <Button label="Mark ended now" variant="ghost" onPress={() => void endNow(a)} />
                ) : null}
                <Button label="Retract" variant="ghost" onPress={() => retract(a)} />
              </Row>
            ) : null}
          </View>
        ))}
      </Card>
    </>
  );
}

/**
 * "Reference battery-case temperature" (plan B4.3, TEM-9; procedure P8): a
 * hand-taken case reading, written to temp_references. The lagged board
 * temperature (B3.5) is scored against these readings here, display only:
 * meeting D50's bar changes nothing in the app (a decision and a code change
 * that cites it do).
 */
function TempReferenceCard({ deviceId, refs, check, onChanged }: {
  deviceId: string | null; refs: DB.TempReference[] | null; check: ReferenceCheck | null; onChanged: () => void;
}) {
  const t = useTheme();
  // ⚠️ "now" BY DEFAULT AND AFTER EVERY SAVE (B4.3 review, a block). The field
  // used to hold the card's mount time and was never reset, so with the screen
  // left open (procedure P8: a reading at each start and hour mark) the second
  // reading took the first one's moment - and insertTempReference REPLACES a
  // row at the same (device, epoch_s). One reading was lost and the other
  // carried a time an hour early, which is exactly the pairing D50 scores.
  const [whenText, setWhenText] = useState('now');
  const [caseText, setCaseText] = useState('');
  const [method, setMethod] = useState<string>(TEMP_REF_METHODS[0].id);
  const [note, setNote] = useState('');
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null);
  const [saving, setSaving] = useState(false);

  const write = async (row: DB.TempReference) => {
    setSaving(true);
    try {
      await DB.insertTempReference(row);
      setMsg({ text: `Saved ${row.case_c} °C at ${fmtLocalDateTimeExact(row.epoch_s)}.`, bad: false });
      setCaseText(''); setNote(''); setWhenText('now');
      onChanged();
    } catch (e: any) {
      setMsg({ text: `Could not save it: ${e?.message ?? e}`, bad: true });
    } finally { setSaving(false); }
  };

  const save = async () => {
    const nowS = Math.floor(Date.now() / 1000);
    const r = tempReferenceFromInput({ deviceId, atS: parseLocalDateTime(whenText, nowS), caseText, method, note, nowS });
    if ('error' in r) { setMsg({ text: r.error, bad: true }); return; }
    // ⚠️ ASK BEFORE REPLACING. The same (device, moment) replaces the stored
    // reading; read what is on record now (not this card's possibly stale
    // copy) and confirm a correction before overwriting a hand-taken reading.
    let onRecord: DB.TempReference[];
    try { onRecord = await DB.listTempReferences(r.ok.device_id); } catch (e: any) {
      setMsg({ text: `Could not check the readings on record: ${e?.message ?? e}`, bad: true }); return;
    }
    const prior = sameMomentReference(onRecord, r.ok);
    if (prior) {
      const p = replaceReferencePrompt(prior, r.ok);
      Alert.alert(p.title, p.message, [
        { text: 'Cancel', style: 'cancel', onPress: () => setMsg({ text: 'Not saved: the reading on record is unchanged.', bad: true }) },
        { text: 'Replace', style: 'destructive', onPress: () => { void write(r.ok); } },
      ]);
      return;
    }
    await write(r.ok);
  };

  const recent = (refs ?? []).slice(-5).reverse();
  const refusedN = check ? Object.values(check.refused).reduce((a, n) => a + (n ?? 0), 0) : 0;
  return (
    <>
      <SectionHeader title="Reference temperature" />
      <Card>
        <Body dim style={{ marginBottom: space.sm }}>
          A battery-case reading taken by hand (a probe taped to the middle of the case, or an IR reading), to check
          the lagged board-temperature estimate against: that estimate is not measured at the battery, and these
          readings are the only way to test it. Take one at each start and at hour marks, including hot restarts and
          cold starts (procedure P8).
        </Body>
        <Field label="When (YYYY-MM-DD HH:MM, or now)" value={whenText} onChange={setWhenText}
          placeholder="now" keyboardType="numbers-and-punctuation" testID="ref-when" />
        <Field label="Case temperature (°C)" value={caseText} onChange={setCaseText} placeholder="23.5"
          keyboardType="numbers-and-punctuation" testID="ref-case" />
        <Caption>How it was taken</Caption>
        <Chips options={TEMP_REF_METHODS} value={method} onPick={setMethod} />
        <Field label="Note (optional)" value={note} onChange={setNote} placeholder="hot restart, 20 min after stop" testID="ref-note" />
        <Button label="Save reference reading" variant="secondary" onPress={() => void save()} loading={saving} />
        {msg ? <Caption style={{ marginTop: space.sm, color: msg.bad ? t.bad : t.good }}>{msg.text}</Caption> : null}

        <Divider />
        <KeyValue k="Readings on record" v={refs == null ? 'reading…' : String(refs.length)} />
        {recent.map((r) => (
          <Caption key={r.epoch_s}>
            {fmtLocalDateTimeExact(r.epoch_s)} · {r.case_c} °C{r.method ? ` · ${r.method}` : ''}{r.note ? ` · ${r.note}` : ''}
          </Caption>
        ))}
        {check ? (
          <>
            <Caption style={{ marginTop: space.sm }}>
              {LAG_TEMP_LABEL}, against these readings: {check.pairs.length} paired
              {refusedN ? `, ${refusedN} with no estimate at that moment` : ''}
              {check.rmsC != null ? ` · RMS error ${check.rmsC.toFixed(1)} °C (bias ${check.biasC != null ? check.biasC.toFixed(1) : '—'} °C)` : ''}
              {check.boardRmsC != null ? ` · the board itself ${check.boardRmsC.toFixed(1)} °C` : ''}
              {` · ${check.hotRestarts} hot restarts, ${check.settled} settled.`}
            </Caption>
            <Caption>
              {check.meetsD50Bar
                ? `Meets the check (${PROBE_MIN_PAIRS}+ readings, RMS under ${PROBE_MAX_RMS_C} °C, ${PROBE_MIN_EACH_CLASS}+ of each kind). Display only: the estimate stays beside the board temperature until a recorded decision changes that.`
                : `Not yet enough to judge the estimate: it needs ${PROBE_MIN_PAIRS} readings or more with an RMS error under ${PROBE_MAX_RMS_C} °C, including ${PROBE_MIN_EACH_CLASS} hot restarts and ${PROBE_MIN_EACH_CLASS} settled readings. Display only.`}
            </Caption>
          </>
        ) : null}
      </Card>
    </>
  );
}
