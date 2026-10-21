import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView, View, Text, useWindowDimensions, Pressable, Alert } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { useShallow } from 'zustand/react/shallow';

import * as DB from '../../db';
import { useApp } from '../../state/store';
import { liveEngineWatch } from '../../state/liveEngine';
import { phoneCountQualified, stopForReading, withheldCharge, withLiveBoardSoc } from '../../domain/socCharge';
import { historyAnchors } from '../../lib/crankAnchors';
import { markFrozenAnchors, markFrozenTemps, tempInvalidAtFor, tempValidAt } from '../../lib/tempHealth';
import { CHARGING_VOLTS, CHEMISTRY_LABEL, Chemistry, TFlag } from '../../device/contract';
import { rinJumpFromFlags, tempStuckFromFlags } from '../../device/codec';
import type { CrankEvent, WaveformPoint } from '../../device/contract';
import { isWeakCrank } from '../../domain/crankQuality';
import { chargeFigure, computeSoh, displaySoh, internalResistance, notAStart, MONTHS_REMAINING_MIN_CRANKS, MONTHS_REMAINING_MIN_SPAN_DAYS, SOH_REPLACE_BELOW, SOH_WATCH_BELOW, MIN_CRANKS_FOR_A_BAND, type SohResult, isMeasurementGrade, measurementRefusal, measurementRefusalHint, impliedSocPct, resistanceAt25C, resistanceAt25C_Cdr, sohSensitivity, restedOcvForDisplay, restedVoltsBefore, qualifiedRestedAnchors, type RestedAnchor } from '../../domain/estimation';
import { ALTERNATOR_OK, CRANK_FLOOR_V, SETTLED_REST_S, isChemistry } from '../../domain/chemistry';
import { alternatorLowFloorV } from '../../domain/alerts';
import { assessParasitic, fmtMilliamps, liveDrainConcern, PARASITIC_NORMAL_A } from '../../domain/parasitic';
import { lastReportedRestart } from '../../domain/lastRestart';
import { staleSyncLine } from '../../domain/syncHealth';
import { currentCaveat } from '../../domain/currentCaveat';
import { MethodComparison } from '../../ui/MethodComparison';
import { socMethods, sohMethods, eolMethods, tempMethods, ocvMethods, restVoltageMethods } from '../../domain/methods';
import { currentRest, OCV_TARGET_MINUTES } from '../../domain/ocvFit';
import { buildRests, clock, hoursText, latestBest, latestSettledBest, mainReading65, settledFully, settlingLine, unsettledHint } from '../../domain/restReadings';
import { restEma } from '../../domain/ocvEma';
import { sohHistory, socHistory, socHistoryCaption, sohHistoryCaption } from '../../domain/history';
import { ArcGauge, Body, Button, Caption, Card, Divider, Heading, KeyValue, Pill, ProgressBar, Row, Screen, SectionHeader, Stat, Title } from '../../ui/components';
import { TrendChart, type TrendPoint } from '../../ui/charts';
import { healthColor, healthLabel, radius, space, type as T, useTheme } from '../../ui/theme';
import { checkForUpdate, type UpdateCheck } from '../../lib/firmwareUpdate';

export default function VehicleScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTheme();
  const router = useRouter();
  const nav = useNavigation();
  const { width } = useWindowDimensions();

  // ⚠️ A SELECTOR, NOT A BARE useApp() (APP-09). The bare hook subscribes to
  // the whole store, so every telemetry frame - twice a second while
  // connected - re-rendered this screen and re-ran every method comparison
  // and every crank filter below. useShallow re-renders only when one of the
  // fields actually used changes identity; `transport` was destructured and
  // never read, so it is gone.
  const {
    fleet, connection, telemetry, liveSoc, activeDeviceId, sync, syncProgress, autoSyncError,
    connectTo, disconnectByUser, reconnectIfIdle, reconnecting, reconnectAttempts, stopReconnecting,
    refreshFleet, archiveVehicle,
  } = useApp(useShallow((s) => ({
    fleet: s.fleet, connection: s.connection, telemetry: s.telemetry, liveSoc: s.liveSoc,
    activeDeviceId: s.activeDeviceId, sync: s.sync, syncProgress: s.syncProgress,
    autoSyncError: s.autoSyncError, connectTo: s.connectTo, disconnectByUser: s.disconnectByUser,
    reconnectIfIdle: s.reconnectIfIdle, reconnecting: s.reconnecting,
    reconnectAttempts: s.reconnectAttempts, stopReconnecting: s.stopReconnecting,
    refreshFleet: s.refreshFleet, archiveVehicle: s.archiveVehicle,
  })));
  const summary = fleet.find((f) => f.vehicle.id === id);

  const [cranks, setCranks] = useState<CrankEvent[]>([]);
  // The latest crank's waveform, so the card can give a real weak verdict
  // rather than the vMin test that was wrong 10 times out of 10.
  const [lastWave, setLastWave] = useState<WaveformPoint[] | null>(null);
  const [trend, setTrend] = useState<TrendPoint[]>([]);
  // The two history charts (history.ts): every crank on this battery, and the
  // board's logged charge per hour over the same 30 days as the voltage trend.
  const [historyCranks, setHistoryCranks] = useState<CrankEvent[]>([]);
  const [hourlySoc, setHourlySoc] = useState<{ hour_s: number; soc: number }[]>([]);
  const [socRollups, setSocRollups] = useState<{ hour_s: number; soc_avg: number | null }[]>([]);
  const [historyAnchorRows, setHistoryAnchorRows] = useState<RestedAnchor[]>([]);
  const [ocv, setOcv] = useState<DB.OcvRow[]>([]);
  const [batteryStartS, setBatteryStartS] = useState<number | null>(null);
  const [rawState, setRawState] = useState<DB.EstimatorStateRow | null>(null);
  const [restSamples, setRestSamples] = useState<DB.SampleRow[]>([]);
  const [boardOcv, setBoardOcv] = useState<Awaited<ReturnType<typeof DB.listBoardOcv>>>([]);
  const [boardReads, setBoardReads] = useState<Awaited<ReturnType<typeof DB.listBoardOcvReads>>>([]);
  const [tempInvalidAt, setTempInvalidAt] = useState<((epochS: number, tempC: number | null) => boolean) | null>(null);
  const [busy, setBusy] = useState(false);
  const [fwUpdate, setFwUpdate] = useState<UpdateCheck | null>(null);

  const deviceId = summary?.device?.device_id ?? null;
  const isLive = activeDeviceId === deviceId && connection.phase === 'ready';

  useEffect(() => { nav.setOptions({ title: summary?.vehicle.name ?? 'Vehicle' }); }, [nav, summary?.vehicle.name]);

  // ⚠️ RECONNECT ON ARRIVAL, NOT ONLY ON LAUNCH. autoConnectNearby runs when
  // the app starts or comes to the foreground, and neither happens when the
  // board reboots mid-session — which is exactly what a firmware update does.
  // Coming back to the vehicle screen and finding it disconnected, with a
  // Reconnect button to hunt for, is the app making the user do its job.
  // reconnectIfIdle is a no-op when something is connected or when the user
  // disconnected on purpose.
  useFocusEffect(useCallback(() => { void reconnectIfIdle(); }, [reconnectIfIdle]));

  // Is there newer firmware than this board? Keyed on the version the device
  // row already carries, so it answers without a BLE connection - the same
  // reason the version itself is shown here rather than only in diagnostics.
  //
  // Cancelled on unmount: this awaits the network, and a resolve after the
  // screen is gone sets state on an unmounted component. Failures are not
  // surfaced from here (see the render), so this deliberately does not throw
  // or log - checkForUpdate returns 'unavailable' as a value and /firmware is
  // where that gets explained.
  const deviceFirmware = summary?.device?.firmware ?? null;
  useEffect(() => {
    let cancelled = false;
    if (!deviceFirmware) { setFwUpdate(null); return; }
    checkForUpdate(deviceFirmware).then((r) => { if (!cancelled) setFwUpdate(r); });
    return () => { cancelled = true; };
  }, [deviceFirmware]);

  const load = useCallback(async () => {
    if (!deviceId) return;
    const rows = await markFrozenTemps(deviceId, await DB.listCranks(deviceId, 40, summary?.battery?.id ?? null));
    setCranks(rows);
    setLastWave(rows.length ? await DB.getWaveform(deviceId, rows[0].seq) : null);
    const startS = summary?.battery ? await DB.attributionStart(summary.battery.id, summary.battery.vehicle_id) : null;
    setBatteryStartS(startS);
    const ocvRows = await DB.listOcv(deviceId, 0, 200);
    setRawState(await DB.latestEstimatorState(deviceId));
    // ⚠️ THE LAST 24 HOURS, NOT THE LAST REST. currentRest walks BACK to the
    // most recent sample that was still charging, so it needs the drive before
    // the rest to find where the rest begins. Handing it only the quiet
    // samples would put t=0 wherever the query happened to start.
    const loadNowS = Math.floor(Date.now() / 1000);
    const restRows = await DB.listSamples(deviceId, loadNowS - 86400);
    const boardRows = await DB.listBoardOcv(deviceId);
    const readRows = await DB.listBoardOcvReads(deviceId);
    // Plan B1.6: a resting reading at a temperature that was not measured keeps
    // its volts and loses its percentage - judged by the annotations AND the
    // log (a frozen run), so a phone whose detectors have not run still
    // refuses it (B1.6 review). The readings this screen can quote (the
    // settled and newest rests, the stored fallback) are each re-judged on the
    // log a day either side of them (tempValidAt), which reaches a board
    // reading older than the 24 h held here.
    const baseInvalid = await tempInvalidAtFor(deviceId, restRows).catch(() => null);
    const invalidAtS = new Set<number>();
    try {
      const built = buildRests({ log: restRows, board: boardRows, stored: ocvRows, reads: readRows, tempInvalidAt: baseInvalid ?? undefined });
      for (const b of [latestSettledBest(built)?.best, latestBest(built)?.best]) {
        if (b && b.tempValid && !(await tempValidAt(deviceId, b.atS, b.tempC)).valid) invalidAtS.add(b.atS);
      }
      const fb = restedOcvForDisplay(ocvRows, loadNowS);
      if (fb && !(await tempValidAt(deviceId, loadNowS - fb.ageS, fb.tempC)).valid) invalidAtS.add(loadNowS - fb.ageS);
    } catch { /* the annotation and log verdicts above still stand */ }
    const invalidAt = (epochS: number, tempC: number | null) => invalidAtS.has(epochS) || (baseInvalid?.(epochS, tempC) ?? false);
    // ⚠️ THE READINGS AND THEIR VERDICT LAND IN ONE RENDER (B1.6 review round
    // 2). setOcv used to run before the verdict was computed, so for the
    // renders in between a stored reading from a frozen sensor was judged by
    // the previous verdict - or by none - and could flash a percentage. One
    // synchronous block: React batches these into a single render.
    setOcv(ocvRows);
    setRestSamples(restRows);
    setBoardOcv(boardRows);
    setBoardReads(readRows);
    setTempInvalidAt(() => invalidAt);
    const since = Math.floor(Date.now() / 1000) - 30 * 86400;
    const rollups = await DB.listRollups(deviceId, since);
    setTrend(rollups.map((r) => ({ t: r.hour_s, v: r.v_avg, lo: r.v_min, hi: r.v_max })));
    setSocRollups(rollups);
    setHourlySoc(await DB.listHourlySoc(deviceId, since));
    // ⚠️ EVERY CRANK ON THIS BATTERY, AND ANCHORS FOR ALL OF THEM. A count
    // cap cut the oldest points - the near-new end wear is judged against -
    // and the store's anchors only cover its newest 40 cranks (historyAnchors).
    const all = await markFrozenTemps(deviceId, await DB.listCranks(deviceId, 100_000, summary?.battery?.id ?? null));
    // Readings taken at a stuck temperature are marked too: the charge dots
    // must not be corrected with it (the 10-19 12-hour row on 733a).
    setHistoryAnchorRows(await markFrozenAnchors(deviceId, await historyAnchors(deviceId, all,
      (summary?.battery?.chemistry ?? Chemistry.Flooded) as Chemistry, startS)));
    setHistoryCranks(all);
  }, [deviceId, summary?.battery?.id]);

  // ⚠️ RELOAD WHEN THE STORE CHANGES, NOT ONLY ON MOUNT. `load` only changes
  // identity when deviceId or the battery id does, so this ran once and the
  // local `cranks` state never saw anything a sync had just written - the
  // screen said "No crank events recorded yet" while the row was already in
  // SQLite. `fleet` is rebuilt by refreshFleet(), which every sync path calls,
  // so its identity is the signal that something landed.
  useEffect(() => { void load(); }, [load, fleet]);

  // ⚠️ MEMOISED, AND BEFORE THE EARLY RETURN. This screen re-renders on every
  // telemetry frame (twice a second while connected) and the rests are
  // rebuilt from a day of samples; they only change when a load lands.
  // Build 47: the reading that counts - the latest one off the battery once
  // it has sat 4 hours, else the board's 65-minute reading (restReadings.ts).
  // Not yet judged is not valid (B1.6 review round 2): until load has set the
  // verdict, every reading's temperature counts as unmeasured.
  const judgedInvalidAt = useMemo(() => tempInvalidAt ?? (() => true), [tempInvalidAt]);
  const rests = useMemo(
    () => buildRests({ log: restSamples, board: boardOcv, stored: ocv, reads: boardReads, tempInvalidAt: judgedInvalidAt }),
    [restSamples, boardOcv, ocv, boardReads, judgedInvalidAt],
  );
  const newestRest = useMemo(() => latestBest(rests), [rests]);
  // ⚠️ THE HEADLINE AND THE CHARGE FALLBACK QUOTE A SETTLED READING (R2). In
  // the hours after a drive the newest rest is still settling - surface
  // charge, 12.778 V "100%" on Lukesmobile 1.3 h after a hot drive - so the
  // card leads with the last rest that settled and says the newer one is
  // still settling, rather than printing surface charge as the charge.
  const settledRest = useMemo(() => latestSettledBest(rests), [rests]);
  // The shown rest's 65-minute reading beside its tracking average
  // (ocvEma.ts), for the two-way panel under the card. Memoised for the same
  // reason as the rests: it walks a day of samples.
  const restTwoWays = useMemo(() => {
    const r = (settledRest ?? newestRest)?.rest;
    return r ? { r65: mainReading65(r), ema: restEma(r) } : null;
  }, [settledRest, newestRest]);

  // All hooks must run even while the fleet is loading or being archived.
  // R3: the store's anchors when it has them - they add each refused crank's
  // own settled pre-crank reading from the log - so this list grades cranks
  // exactly as the health figure above it did.
  const storeAnchors = summary?.crankAnchors;
  const restedOcv = useMemo(
    () => storeAnchors ?? qualifiedRestedAnchors(ocv, batteryStartS),
    [storeAnchors, ocv, batteryStartS],
  );
  // ⚠️ THE SAME INPUTS AS THE HEADLINE (store.ts computeSoh): rated CCA, the
  // battery's own baseline, its chemistry and these anchors. A history built
  // on different inputs would end on a different number from the gauge above.
  // Keyed on the battery's fields, not its row: refreshFleet hands over a new
  // row object on every pass, and this is the screen's most expensive memo.
  const hb = summary?.battery ?? null;
  const hbId = hb?.id ?? null;
  const hbCca = hb?.rated_cca ?? 600;
  const hbChem = (hb?.chemistry ?? Chemistry.Flooded) as Chemistry;
  const hbBaseline = hb?.baseline_resistance ?? null;
  const hbInstalled = hb?.installed_at ?? null;
  const sohSeries = useMemo(() => (hbId ? sohHistory({
    cranks: historyCranks, ratedCca: hbCca, chemistry: hbChem,
    baselineResistance: hbBaseline, installedAt: hbInstalled, restedOcv: historyAnchorRows,
  }) : []), [hbId, hbCca, hbChem, hbBaseline, hbInstalled, historyCranks, historyAnchorRows]);
  const hbAh = hb?.rated_ah ?? null;
  const zeroedFlag = summary?.device?.zeroed ?? null;
  // Every resting reading the board published re-anchors its count
  // (firmware main.cpp setSoc on an OCV-method change): the band's clock.
  const reanchorsS = useMemo(() => boardOcv.map((b) => b.epoch_s).filter((e) => e > 0), [boardOcv]);
  const socSeries = useMemo(() => socHistory({
    raw: hourlySoc, rollups: socRollups, anchors: historyAnchorRows, chemistry: hbChem,
    sinceS: Math.floor(Date.now() / 1000) - 30 * 86400,
    reanchorsS, ratedAh: hbAh, zeroed: zeroedFlag,
  }), [hourlySoc, socRollups, historyAnchorRows, hbChem, reanchorsS, hbAh, zeroedFlag]);
  const frozenLeftOut = useMemo(() => historyCranks.filter((c) => c.tempFrozen).length, [historyCranks]);

  if (!summary) {
    return <Screen><View style={{ padding: space.xl }}><Body dim>Vehicle not found.</Body></View></Screen>;
  }

  const { vehicle, battery, soh, device } = summary;
  const socState = isLive ? liveSoc : summary.socState;
  // ⚠️ displaySoh, NOT soh.soh. computeSoh returns `soh: 1` alongside
  // `band: 'unknown'` for insufficient data - arithmetically a ratio identity,
  // and the reason displaySoh exists - so passing the raw value painted a
  // confident green gauge on a battery nothing is known about. index.tsx was
  // corrected for exactly this; this screen was not.
  const hc = healthColor(t, displaySoh(soh ?? undefined) ?? undefined);
  // The stuck-sensor card (frozenTemp.ts): the board's own flag (0.33.0+), or
  // the newest crank marked frozen AND the newest logged temperature still at
  // that value - so the card clears once a power-cycle brings the sensor back
  // (round-2 review), rather than resting on a cached verdict about one crank.
  const stuckByBoard = tempStuckFromFlags(rawState?.flags) === true;
  const newestTemp = [...restSamples].reverse().find((r) => r.temp_c != null)?.temp_c ?? null;
  const stuckByLog = !!cranks[0]?.tempFrozen && cranks[0].tempC != null && newestTemp != null
    && Math.abs(newestTemp - cranks[0].tempC) <= 0.02;
  const lastCrank = cranks[0];
  // ⚠️ `chem` IS A RAW DB BYTE AND MAY NOT BE A CHEMISTRY. chemistry.ts throws
  // RangeError for anything outside 0-3, on purpose, and every direct lookup
  // on this screen goes through a guard: impliedSocPct / measurementRefusal
  // below, and socMethods/computeSoh/sohMethods, which refuse on their own.
  // A missing battery row keeps the Flooded default the store already uses
  // for its computeSoh; a battery row whose byte is not a chemistry renders
  // 'chemistry unknown', never a Flooded number (W1-078).
  const chem = (battery?.chemistry ?? Chemistry.Flooded) as Chemistry;
  const chemOk = isChemistry(chem);
  // Build 45: the two gauges always carry a figure and say what it is - see
  // chargeFigure / provisionalSoh. Live telemetry when connected, else the
  // newest log row; the last SETTLED rest from the full OCV list.
  const nowS = Math.floor(Date.now() / 1000);
  const newestRow = restSamples.length ? restSamples[restSamples.length - 1] : summary.lastSample;
  // Is the board's temperature a measurement right now? The live gate (fleet
  // summary: TEMP_STUCK, an open temperature annotation or frozen run) and the
  // counter's own state (a frame with no temperature, the persisted "since").
  const liveTempOk = summary?.tempValid !== false && socState?.tempValid !== false;
  // The rested reading this screen quotes - the last settled rest, else the
  // stored fallback - WITH its temperature verdict (plan B1.6): chargeFigure
  // and the methods panel below both read this one object, so neither can
  // convert a stuck temperature the other refuses (B1.6 review round 2).
  // B3.2: restedS (its settling term) and drivenSince (an engine row is newer) travel with the reading.
  const drivenAfter = (atS: number) => restSamples.some((r) => r.epoch_s > atS && Number.isFinite(r.volts) && r.volts >= CHARGING_VOLTS);
  const restedForDisplay = settledRest
    ? { volts: settledRest.best.volts, tempC: settledRest.best.tempC, ageS: nowS - settledRest.best.atS, tempValid: settledRest.best.tempValid,
        restedS: settledRest.best.restedS ?? null, drivenSince: drivenAfter(settledRest.best.atS) }
    : (() => {
      const r = restedOcvForDisplay(ocv, nowS);
      if (!r) return null;
      const atS = nowS - r.ageS;
      return { ...r, tempValid: !judgedInvalidAt(atS, r.tempC), restedS: ocv.find((o) => o.epoch_s === atS)?.rested_s ?? null, drivenSince: drivenAfter(atS) };
    })();
  const chargeReading = isLive && telemetry && telemetry.volts != null
    ? { epochS: nowS, volts: telemetry.volts, amps: telemetry.amps, tempC: telemetry.tempC, tempValid: liveTempOk }
    : newestRow ? { epochS: newestRow.epoch_s, volts: newestRow.volts, amps: newestRow.amps, tempC: newestRow.temp_c, tempValid: liveTempOk } : null;
  // B3.2: the inputs fleetCharge built (chargeInputsFor) - the engine stop, the board's count, the calibration.
  // Live, the frames this phone watched cover the time since the log's end, and the board's live count
  // replaces the logged one when read with its anchor report.
  const ci = summary?.chargeInputs ?? null;
  const chargeCal = ci?.cal ?? (device ? { deviceId: device.device_id } : null);
  const boardIn = isLive ? withLiveBoardSoc(ci?.board, telemetry?.soc ?? null, nowS) : (ci?.board ?? null);
  const charge = chargeFigure({
    socState,
    reading: chargeReading,
    // Plan B1.6: a reading at a temperature that was not measured gives no percentage.
    lastRest: restedForDisplay,
    chemistry: chem,
    nowS,
    // B3.2: the count's capacity comes from the battery's rating; without it there is no phone count.
    battery,
    cal: chargeCal,
    stopS: chargeReading ? stopForReading(ci?.stop, chargeReading.epochS, isLive ? liveEngineWatch(deviceId) : null) : null,
    board: boardIn,
  });
  // The methods panel's two counts (B3.2 review round 4). The monitor's: its live frame (gated on its
  // anchor by the firmware since before 0.22), else - only when chargeFigure made it the headline - the
  // logged count it read. The phone's SOC-7 count: never the legacy fields (D51 keeps those for the alert
  // path), and no value before its gap has been checked (C5, review round 3), as the gauge.
  // ⚠️ THE LIVE FRAME ONLY WHEN IT IS THIS VEHICLE'S BOARD (B3.2 review round 5). `telemetry` is the
  // connected device's frame whichever vehicle this screen shows, and reconnectIfIdle does nothing while
  // another board is connected: ungated, vehicle B's panel printed board A's count, under B's own band
  // when B's logged count was the headline, with B's phone row captioned against it. Gated on isLive as
  // boardIn, chargeReading and the stop are.
  const boardPanelSoc: number | null = isLive && telemetry?.soc != null ? telemetry.soc
    : charge.source === 'board' && boardIn?.soc != null ? boardIn.soc : null;
  const phoneCountRow = chemOk && socState?.count?.anchored
    ? {
      pct: socState.count.gapUnverifiedFromS == null ? socState.count.soc * 100 : null,
      qualified: charge.source === 'phone' ? charge.q : phoneCountQualified(socState, { battery, cal: chargeCal, chem }),
    }
    : null;
  const prov = displaySoh(soh) == null ? summary.sohProvisional ?? null : null;
  const restCurve = currentRest(restSamples);
  const restedMin = restCurve.length ? restCurve[restCurve.length - 1].t : 0;
  // Oldest-first so a decline reads left to right, and only settled readings -
  // a half-hour reading sits high and would look like a recovery.
  // ⚠️ MEASUREMENT-GRADE CRANKS ONLY. isMeasurementGrade exists because a crank
  // taken cold, or on a half-flat battery, measures those conditions rather
  // than the battery's health - feeding one into the comparison would put a
  // seasonal artefact next to a real number under a heading about accuracy.
  // R3: qualified anchors exclude early predictions and previous batteries, so
  // the gate can use the last TRUE rest before each crank rather than that
  // crank's own vRest (read with the key on, 140-200 mV low on a morning start).
  const gradeCranks = cranks.filter((c) => isMeasurementGrade(c, chem, restedVoltsBefore(restedOcv, c.epochS)));
  const lastGradeCrank = gradeCranks.length ? gradeCranks[0] : null;

  /**
   * ⚠️ THE COMPARISON PANEL IS FED UNGATED, AND THAT IS DELIBERATE. It used to
   * read lastGradeCrank, so once the 70 % SOC gate landed a half-charged
   * battery produced NO resistance numbers anywhere on this screen - the
   * method comparison went to dashes and the temperature panel disappeared
   * entirely. That hides the measurement rather than declining to rule on it,
   * and looking at the measurement is the entire point of the panel.
   *
   * Withholding a VERDICT and withholding the DATA are different acts. The
   * headline gauge and computeSoh still honour the gate; this shows what was
   * measured and says plainly that it is below the bar.
   */
  // ⚠️ PREFER ONE THE BOARD ALSO MEASURED. A clipped crank has the app's own
  // dV/dI but no board r_int (R_INT_NOT_MEASURED, null), and every row below
  // reads c.rInt - so the newest such crank would blank the panel while an
  // older crank had both. Only when none has both does it fall back.
  const lastMeasurableCrank = cranks.find((c) => internalResistance(c) != null && c.rInt != null)
    ?? cranks.find((c) => internalResistance(c) != null) ?? null;
  // ⚠️ THE REASON, NOT A BOOLEAN. This was `!isMeasurementGrade(...)` plus a
  // charge figure looked up directly on the chemistry curve with `tempC ?? 25`,
  // and the hint explained every refusal as a part-discharged battery -
  // including a crank refused for having no temperature, whose figure came
  // from the 25 C substitution the gate refuses, and a chemistry-5 row, which
  // threw inside render.
  // measurementRefusal names the gate that failed and only computes a charge
  // figure when it reached that gate with the crank's own temperature.
  // The comparison panels' temperature: none when the sensor was stuck for
  // this crank (frozenTemp.ts) - the same rule as a crank with no temperature.
  const lmTempC = lastMeasurableCrank && !lastMeasurableCrank.tempFrozen ? lastMeasurableCrank.tempC : null;
  const comparisonRefusal = lastMeasurableCrank
    ? measurementRefusal(lastMeasurableCrank, chem, restedVoltsBefore(restedOcv, lastMeasurableCrank.epochS))
    : null;

  // Ohms per day, a least-squares slope over the qualifying cranks. Needs a
  // real span; a slope over two days is noise with a tiny denominator.
  const r0PerDay: number | null = (() => {
    // ⚠️ THE HEADLINE PROJECTION'S GATE, NOT 14 DAYS (data review 2026-10-20
    // 6.4, review of build 58 F11). Two cranks a fortnight apart published a
    // days-to-replace from a slope the measured scatter cannot resolve, while
    // projectMonthsRemaining waits for MONTHS_REMAINING_MIN_CRANKS over
    // MONTHS_REMAINING_MIN_SPAN_DAYS - checked on the SAME points the slope is
    // fitted on (gate review: a dropped null-epoch crank once passed the span).
    // Narrowing a gate never widens a claim.
    if (gradeCranks.length < MONTHS_REMAINING_MIN_CRANKS) return null;
    // ⚠️ THE CDR CURVE, NOT ARRHENIUS (B18). The headline and
    // projectMonthsRemaining normalise with resistanceAt25C_Cdr; a slope
    // taken on the other curve put an end-of-life date next to a health figure
    // computed on a different scale. gradeCranks all carry a temperature
    // (isMeasurementGrade refuses null), so no 25 C substitution is needed.
    // ⚠️ A LEAST-SQUARES SLOPE OVER EVERY GRADED CRANK, NOT NEWEST MINUS
    // OLDEST (round-2 review): two points let one crank's 5 % scatter set the
    // days-to-replace. The app's own dV/dI (internalResistance), as computeSoh
    // uses, on the CDR curve.
    const pts = gradeCranks
      .map((c) => {
        const r = internalResistance(c);
        return r != null && c.tempC != null && c.epochS != null ? { d: c.epochS / 86400, r: resistanceAt25C_Cdr(r, c.tempC) } : null;
      })
      .filter((p): p is { d: number; r: number } => p != null);
    if (pts.length < MONTHS_REMAINING_MIN_CRANKS) return null;
    const spanDays = Math.max(...pts.map((p) => p.d)) - Math.min(...pts.map((p) => p.d));
    if (!(spanDays >= MONTHS_REMAINING_MIN_SPAN_DAYS)) return null;
    const md = pts.reduce((s, p) => s + p.d, 0) / pts.length;
    const mr = pts.reduce((s, p) => s + p.r, 0) / pts.length;
    const den = pts.reduce((s, p) => s + (p.d - md) ** 2, 0);
    return den > 0 ? pts.reduce((s, p) => s + (p.d - md) * (p.r - mr), 0) / den : null;
  })();

  // ⚠️ WHAT THE BOARD LAST REPORTED, WHILE IT IS RECONNECTING (appB:APP-RESET
  // item 3). From the stored device row, so it needs no live link. It is the
  // cause of an EARLIER boot, not of this drop: lastReportedRestart says
  // "reported", says when that boot was, and names only a reported fault on
  // firmware known to send it (src/domain/lastRestart.ts).
  const lastRestart = reconnecting && device
    ? lastReportedRestart(device, Math.floor(Date.now() / 1000))?.text ?? null
    : null;

  // The card's headline: the last settled rest, else (nothing has settled in
  // the window) the newest one, labelled 'still settling' by its own hint.
  // A newer rest still settling is named under it, not hidden.
  const staleSync = staleSyncLine(summary?.syncHealth, nowS);
  const shownRest = settledRest ?? newestRest;
  const settlingNow = newestRest && shownRest && newestRest.rest.id !== shownRest.rest.id
    && newestRest.best.kind === 'settling' ? newestRest : null;

  // ⚠️ THE PROMPT USED TO COUNT WHAT WOULD BE LOST, BECAUSE THINGS WERE LOST.
  // It now counts what is KEPT. Archiving touches one column on the vehicle
  // row; every crank, waveform, reading and resting voltage is keyed by
  // device_id and is left exactly where it is. The count stays in the prompt
  // because "your 14 crank events are kept" is the reassurance that makes the
  // button safe to press - and because the crank events are still the only
  // data in this app that could never be collected again.
  /**
   * Swap the ESP32 for a different board, keeping this vehicle.
   *
   * ⚠️ IT SAYS WHAT RESETS, BECAUSE SOMETHING DOES. Crank events are keyed by
   * device_id — they are measurements made by a specific instrument — so the
   * replacement starts with no health history and the vehicle reads
   * "insufficient data" until it has cranked a few times. The old board's
   * measurements are NOT deleted and still export with this vehicle; they just
   * stop feeding the live health figure.
   *
   * Merging them was rejected. Two boards do not agree: anything before
   * firmware 0.14.0 reads 2.00 % high, which is 250 mV at 12.6 V and a quarter
   * of the state-of-charge range, so a single line drawn through both would
   * show a battery that changed when only the ruler did. The battery's
   * baseline_resistance is on the BATTERY, so SoH on the new board is still
   * measured against the same "when new" anchor — which is the part that would
   * actually have hurt to lose.
   */
  const confirmReplaceMonitor = () => {
    if (!vehicle) return;
    Alert.alert(
      'Replaced the monitor?',
      `Pair a different board to ${vehicle.name}.\n\n`
      + 'Kept: this vehicle, its battery, and the baseline the health figure is measured against.\n\n'
      + 'Reset: the health reading starts over, because crank measurements belong to the board that took them. '
      + 'The old board\u2019s readings are kept and still export with this vehicle.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Find a monitor',
          onPress: () => router.push({
            pathname: '/connect',
            params: { vehicleId: vehicle.id, replacing: deviceId ?? '' },
          }),
        },
      ],
    );
  };

  const confirmRemove = async () => {
    const impact = await DB.vehicleDeletionImpact(vehicle.id);
    const parts: string[] = [];
    if (impact.cranks) parts.push(`${impact.cranks} crank event${impact.cranks === 1 ? '' : 's'}`);
    if (impact.waveforms) parts.push(`${impact.waveforms} waveform${impact.waveforms === 1 ? '' : 's'}`);
    if (impact.samples) parts.push(`${impact.samples.toLocaleString()} readings`);
    Alert.alert(
      `Archive ${vehicle.name}?`,
      parts.length
        ? `It leaves your fleet list. ${parts.join(', ')} and the battery record are KEPT and can be restored — `
          + 'nothing is deleted.'
        : 'It leaves your fleet list and can be restored at any time. Nothing is deleted.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Archive',
          onPress: async () => {
            try {
              await archiveVehicle(vehicle.id);
              router.back();
            } catch (e: any) {
              Alert.alert('Could not archive', e?.message ?? String(e));
            }
          },
        },
      ],
    );
  };

  const doSync = async () => {
    setBusy(true);
    try {
      const r = await sync();
      await load();
      await refreshFleet();
      // The waveform count is worth saying out loud: it is the part that could
      // not have been recovered later, because the device ring holds twelve.
      // ⚠️ AND THE ONES IT COULD NOT GET (APP-11 item 4). "0 waveforms" and
      // "2 the board holds that this pass could not fetch" read identically;
      // the board keeps them and the next sync asks again.
      Alert.alert(
        'Sync complete',
        `${r.cranks} new crank event${r.cranks === 1 ? '' : 's'}, ${r.samples} new readings`
        + `${r.waveforms ? `, ${r.waveforms} waveform${r.waveforms === 1 ? '' : 's'} saved` : ''}.`
        + (r.waveformsMissed > 0
          ? `\n\n${r.waveformsMissed} trace${r.waveformsMissed === 1 ? '' : 's'} could not be downloaded; will retry.`
          : ''),
      );
    } catch (e: any) {
      Alert.alert('Sync failed', e?.message ?? String(e));
    } finally { setBusy(false); }
  };

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: space.lg, paddingBottom: 60, gap: space.md }}>

        {/* ---------------- connection banner ---------------- */}
        <ConnectionBanner
          isLive={isLive}
          phase={connection.phase}
          deviceLabel={device?.label ?? device?.device_id ?? null}
          onConnect={() => {
            // ⚠️ RECONNECT, do not re-pair. This used to push straight to the
            // scan screen, so a banner that names the paired monitor - "Tap to
            // connect to 96AE" - sent you to a generic device list to find it
            // again. There was no reconnect path at all: the only way back to a
            // monitor you had already set up was to walk the pairing flow every
            // time, which reads as the device having silently unpaired itself.
            // The peripheral id is already stored, so use it.
            if (device?.peripheral_id) {
              void connectTo({
                id: device.peripheral_id,
                deviceId: device.device_id,
                name: device.label ?? device.device_id,
                rssi: null,
                kind: (device.transport as 'ble' | 'sim' | 'wifi') ?? 'ble',
              }, vehicle.id).catch(() => {
                // connectTo already puts the reason in lastError and the banner
                // renders it; swallowing here only stops an unhandled rejection.
              });
            } else {
              router.push({ pathname: '/connect', params: { vehicleId: vehicle.id } });
            }
          }}
          onDisconnect={() => void disconnectByUser()}
          reconnecting={reconnecting}
          attempts={reconnectAttempts}
          onStopRetrying={stopReconnecting}
          lastRestart={lastRestart}
        />

        {syncProgress ? (
          <Card>
            <Caption>{syncProgress.label}</Caption>
            <View style={{ marginTop: space.sm }}><ProgressBar fraction={syncProgress.fraction} /></View>
          </Card>
        ) : null}

        {/* ⚠️ A FAILED SYNC IS SAID HERE, NOT ONLY IN THE ZERO-CRANKS EMPTY STATE
            (Luke-feedback audit #26). With older cranks on the phone and every
            automatic sync failing, nothing on this screen used to differ from
            a healthy one. */}
        {!syncProgress && staleSync ? (
          <Caption style={{ color: t.watch }}>
            {staleSync}{autoSyncError && activeDeviceId === deviceId ? ` (${autoSyncError})` : ''}
          </Caption>
        ) : null}

        {/* ---------------- the two gauges ---------------- */}
        <Card>
          <Row style={{ justifyContent: 'space-around', alignItems: 'flex-start' }}>
            <View style={{ alignItems: 'center' }}>
              <ArcGauge
                value={charge.pct != null ? charge.pct / 100 : null}
                color={charge.kind === 'measured' ? t.accent : t.unknown}
                label={charge.pct == null ? '—' : charge.kind === 'measured' ? `${charge.pct}%` : `≈${charge.pct}%`}
                sublabel="Charge"
                caption={charge.label}
                size={140}
              />
              <Caption style={{ textAlign: 'center', maxWidth: 150, marginTop: 2 }}>
                {charge.detail}
              </Caption>
            </View>

            <View style={{ alignItems: 'center' }}>
              <ArcGauge
                value={soh?.band === 'unknown' ? (prov ? prov.soh : null) : soh?.soh ?? null}
                color={prov ? t.unknown : hc}
                label={displaySoh(soh) != null ? `${Math.round((displaySoh(soh) as number) * 100)}%`
                  : prov ? `≈${Math.round(prov.soh * 100)}%` : '—'}
                sublabel="Health"
                caption={prov ? 'Provisional' : healthLabel(displaySoh(soh))}
                size={140}
              />
              <Caption style={{ textAlign: 'center', maxWidth: 150, marginTop: 2 }}>
                {prov ? prov.reason : soh?.estimatedCca ? `cranks like ${soh.estimatedCca} CCA` : 'needs crank data'}
              </Caption>
            </View>
          </Row>

          {/* Charge vs health is the single most confused pair in this domain,
              so the distinction is stated on the screen rather than assumed. */}
          <View style={{ marginTop: space.md, padding: space.md, backgroundColor: t.surfaceAlt, borderRadius: radius.md }}>
            <Caption>
              <Text style={{ fontWeight: '700', color: t.textDim }}>Charge</Text> is how full the battery is right now — it goes back up when you drive.{'  '}
              <Text style={{ fontWeight: '700', color: t.textDim }}>Health</Text> is how much of its original cranking ability is left — that only goes down.
            </Caption>
          </View>
        </Card>

        {/* ---------------- sharp internal-resistance rise ---------------- */}
        {/* Firmware 0.31.0+ (RawFlag.RIN_JUMP), the same verdict the rin_jump
            alert raises, shown beside the health figure it bears on. ⚠️ ONLY
            WITH A CRANK ON THIS BATTERY: 0.31.0 latches the bit until its next
            gated crank, so after a swap it is still the old battery's. 0.31.1
            clears it when the new battery's install date reaches the board. */}
        {cranks.length > 0 && rinJumpFromFlags(rawState?.flags) === true ? (
          <Card>
            <Row style={{ justifyContent: 'space-between' }}>
              <Heading>Sharp internal-resistance rise</Heading>
              <Pill label="Watch" color={t.watch} />
            </Row>
            <Caption style={{ marginTop: space.sm }}>
              The last qualifying start measured internal resistance more than 20% above this battery's own baseline,
              after correcting for temperature. A sudden rise is an early sign of a failing cell or a loose or corroded
              connection, often before the health figure moves. Check the terminals and clamps, and watch the next
              few starts; this clears by itself if the next qualifying start reads normally.
            </Caption>
          </Card>
        ) : null}

        {/* ⚠️ A STUCK TEMPERATURE SENSOR, SAID WHERE THE HEALTH FIGURE IS (data
            review 2026-10-20 5.1). Either the board says so (0.33.0+,
            RawFlag.TEMP_STUCK) or the app's own log check marked the newest
            crank (frozenTemp.ts) - which works on every firmware, and found
            733a's sensor at 19.625 C from 10-18 onward. */}
        {stuckByBoard || stuckByLog ? (
          <Card>
            <Row style={{ justifyContent: 'space-between' }}>
              <Heading>Temperature sensor stuck</Heading>
              <Pill label="Fault" color={t.bad} />
            </Row>
            <Caption style={{ marginTop: space.sm }}>
              {stuckByLog
                ? "The monitor's temperature reading has held one value for hours, through drives, so it is not measuring. "
                : 'The monitor reports its temperature sensor stuck and is withholding temperature. '}
              Starts taken while it is stuck are left out of the health figure, because they cannot be corrected to 25 °C.
              Disconnect the monitor from the battery for a few seconds to power-cycle the sensor; if it comes back
              stuck, the sensor needs looking at.
            </Caption>
          </Card>
        ) : null}

        {/* ---------------- live readings ---------------- */}
        {/* ⚠️ A MONITOR WITH NO SENSOR BOARD LOOKS IDENTICAL TO A BROKEN ONE.
            Running the ESP32 on USB without the analog PCB is a normal thing to
            do while developing, and the firmware already handles it correctly -
            AdcSense does not come online, the Sampler never starts, and
            Store.poll returns on a non-finite voltage, so nothing is logged and
            no reading is corrupted. But the app showed a connected monitor with
            dashes everywhere and no reason, which reads as a fault. Voltage
            arriving as null IS the signal: the firmware sends INT32_MIN when
            there is no ADC, and the codec maps exactly that to null. */}
        {isLive && telemetry && telemetry.volts == null ? (
          <Card>
            <Body style={{ fontWeight: '600' }}>Monitor connected, no sensor board</Body>
            <Caption style={{ marginTop: space.xs }}>
              The ESP32 is answering but its measurement board is not attached, so there is nothing to read.
              Nothing is being recorded and none of this vehicle&apos;s history is affected.
            </Caption>
          </Card>
        ) : null}
        {isLive && telemetry ? (
          <LiveCard telemetry={telemetry} zeroed={device?.zeroed} restedSeconds={liveSoc?.restedSeconds ?? 0} />
        ) : null}

        {/* ---------------- resting voltage ---------------- */}
        {/* ⚠️ OCV ANSWERS A QUESTION THE CRANK TEST CANNOT. Internal resistance
            catches plate degradation; resting voltage drifting down over months
            catches sulfation and self-discharge, which a healthy-looking crank
            hides completely. The app has always derived charge from OCV to correct
            its coulomb counter and then thrown the reading away. */}
        {/* ⚠️ PLACED ABOVE THE CHARTS, BELOW THE HEADLINE GAUGES. This is
            the evidence for the numbers at the top of the screen, so it
            belongs next to them - buried under the graphs it becomes a
            debug panel nobody opens, which defeats the point of building
            it to validate the algorithm. */}
        <SectionHeader title="How this is calculated" />
        <MethodComparison
          title="State of charge"
          methods={socMethods({
            // ⚠️ PROVENANCE, OR NOTHING (W1-069). telemetry.soc is already gated
            // on the board's anchor (main.cpp writes est.socPct only when
            // g_soc.anchored(), since before 0.22). The app-side fallback was
            // not: an unanchored placeholder printed as the primary "State of
            // charge" directly under a gauge correctly reading '—'.
            // ⚠️ THE PHONE'S ROW IS THE SOC-7 COUNT, NEVER THE LEGACY FIELDS (B3.2 review). Those keep the
            // 30-minute pull, any settled seed and the 60 Ah fallback for the alert path only (D51); the
            // count is what the gauge qualifies, and its row carries the same qualifier.
            // ⚠️ AND NOT ITS VALUE BEFORE ITS GAP HAS BEEN CHECKED (review round 3): the gauge withholds a connect
            // count until recheckCountGap has looked at the log of the gap (C5), so this row does too.
            // ⚠️ BOTH COUNTS, NEVER ONE INSTEAD OF THE OTHER (B3.2 review round 4; B3.2 Risk line, section 1
            // rule 2). The monitor's row is its live count (this vehicle's board only, review round 5), or -
            // otherwise - the logged count chargeFigure made the headline; the phone's SOC-7 count goes under it
            // as its own row with its own qualifier.
            coulombPct: boardPanelSoc != null ? boardPanelSoc * 100 : phoneCountRow ? phoneCountRow.pct : null,
            coulombSource: boardPanelSoc != null ? 'device' : phoneCountRow ? 'app' : null,
            coulombQualified: boardPanelSoc != null
              ? (charge.source === 'board' ? charge.q : withheldCharge(charge.boardRefused ?? 'the monitor\'s count has no band on this screen'))
              : phoneCountRow ? phoneCountRow.qualified : null,
            phoneCount: boardPanelSoc != null ? phoneCountRow : null,
            restedOcvRestedS: restedForDisplay?.restedS ?? null,
            // ⚠️ THE NEWEST SETTLED READING, NOT ocv[ocv.length - 1] - which on a
            // DESC list is the OLDEST row in the window (W1-070).
            restedOcv: restedForDisplay?.volts ?? null,
            restedOcvTempC: restedForDisplay?.tempC ?? null,
            // ⚠️ THE VERDICT TRAVELS WITH THE TEMPERATURE (B1.6 review round
            // 2): a stuck value is still a finite number, and this panel
            // printed "88.4 %" from one while the gauge withheld it.
            restedOcvTempValid: restedForDisplay?.tempValid === true,
            restedOcvAgeS: restedForDisplay?.ageS ?? null,
            // ⚠️ THIS VEHICLE'S BOARD ONLY (B3.2 review round 5 note, a leak older than B3.2): ungated, the
            // terminal row converted another connected board's voltage with this vehicle's temperature verdict.
            liveVolts: isLive ? telemetry?.volts ?? null : null,
            liveTempC: isLive ? telemetry?.tempC ?? null : null,
            liveTempValid: liveTempOk,
            chemistry: chem,
          })}
        />
        <MethodComparison
          title="State of health"
          methods={sohMethods({
            // ⚠️ NO TEMPERATURE, NO NORMALISED ROW. These read `tempC ?? 25`,
            // which is the substitution isMeasurementGrade now refuses; a
            // crank with no temperature gets null rows and the hint says so.
            r0At25: lastMeasurableCrank?.rInt != null && lmTempC != null
              ? resistanceAt25C(lastMeasurableCrank.rInt, lmTempC)
              : null,
            ratedCca: battery?.rated_cca ?? null,
            // The board's cca_est is (v_rest - 7.2) / r_int: with no r_int it
            // packs 0, which is "not computed", not a 0-CCA battery.
            measuredCca: lastMeasurableCrank?.rInt != null && lastMeasurableCrank.ccaEst > 0 ? lastMeasurableCrank.ccaEst : null,
            r0At25Cdr: lastMeasurableCrank?.rInt != null && lmTempC != null
              ? resistanceAt25C_Cdr(lastMeasurableCrank.rInt, lmTempC)
              : null,
            baselineResistance: battery?.baseline_resistance ?? null,
            r0Raw: lastMeasurableCrank?.rInt ?? null,
            tempC: lmTempC ?? null,
            chemistry: chem,
          })}
          hint={
            /* ⚠️ THESE ARE ONE CRANK, AND THE HEADLINE DELIBERATELY IS NOT.
               computeSoh takes a median of up to ten and refuses a band under
               MIN_CRANKS_FOR_A_BAND, because a single cold-soaked start should
               not condemn a battery and a single warm one should not exonerate
               it. This panel compares METHODS on the latest crank, so with too
               few cranks it printed a confident-looking percentage directly
               below a headline reading Unknown - the same battery answered two
               ways on one screen. Saying so is the fix; widening the gate to
               make them agree would be publishing the number the gate exists
               to withhold. */
            /* ⚠️ THE CAVEAT LEADS, because the numbers below are percentages
               and a percentage is read as a verdict whatever sits under it.
               Two different reasons the health figure above may be absent, and
               they are not interchangeable: too FEW qualifying cranks, or a
               crank that does not qualify - and WHY it does not qualify (flat,
               no temperature, a sampler flag, an unknown chemistry) is said
               per reason by measurementRefusalHint, not with one template. */
            comparisonRefusal
              ? measurementRefusalHint(comparisonRefusal)
              : gradeCranks.length < MIN_CRANKS_FOR_A_BAND
                ? `From the latest crank alone — ${gradeCranks.length} usable of ${MIN_CRANKS_FOR_A_BAND} needed before health is reported above. Shown to compare the methods, not as this battery's health. Tap a row to see what it measures and where it is weak.`
                : 'From the latest crank; the health figure above is a median of up to ten. Tap a row to see what it measures and where it is weak.'
          }
        />
        {/* ⚠️ THE TWO TEMPERATURE CURVES, SHOWN RATHER THAN CHOSEN. The app
            normalises with Arrhenius and the CDR specifies piecewise gains;
            they agree at 25 °C and diverge sharply away from it - about 15
            points of SOH at 38 °C, 44 at 60 °C. Before
            this, whichever one ran produced a single plausible number with
            nothing on screen saying a choice had been made. Only rendered
            when there is a real crank behind it - an empty comparison of two
            dashes teaches nothing. */}
        {lastMeasurableCrank?.rInt != null ? (
          <MethodComparison
            title="Temperature normalisation"
            methods={tempMethods({
              r0Raw: lastMeasurableCrank.rInt,
              // A stuck sensor is no temperature (frozenTemp.ts): no correction from it.
              tempC: lastMeasurableCrank.tempFrozen ? null : lastMeasurableCrank.tempC ?? null,
            })}
            hint={lastMeasurableCrank.tempFrozen
              ? "The monitor's temperature reading was stuck for this crank, so neither curve can correct it to 25 °C."
              : `Measured at ${lastMeasurableCrank.tempC != null ? `${lastMeasurableCrank.tempC.toFixed(0)} °C` : 'an unrecorded temperature'}. The further from 25 °C, the more the two curves disagree.`}
          />
        ) : null}
        {/* ---------------- how the OCV is arrived at ---------------- *
         * ⚠️ SIX METHODS, NO WINNER PICKED. Chris, 2026-09-27: "include many
         * different methods that we could read for the open circuit voltage,
         * since we're just now testing... we can then compare and contrast all
         * of the different algorithms to see which one is more accurate." The
         * CDR's own is marked primary because it is the one the rest of this
         * screen uses - not because it is the best, which it measurably is
         * not on the data so far. */}
        {restCurve.length >= 20 ? (
          <MethodComparison
            title="Open-circuit voltage"
            methods={ocvMethods(restCurve, { ongoing: true })}
            hint={`Each predicts the voltage 12 hours after the engine stopped - at 25 °C, except the CDR row as specified and the raw measured row, which are raw terminal volts - from ${restedMin < 60 ? `${Math.round(restedMin)} min` : `${(restedMin / 60).toFixed(1)} h`} of rest so far. Compare each only with the measured row in its own space; the flooded curve runs about 8 mV per 1% charge. Tap a row for what each assumes.`}
          />
        ) : null}

        <MethodComparison
          title="End of life"
          methods={eolMethods({
            dR0PerDay: r0PerDay,
            // B18: the same CDR curve as the headline and the slope above.
            r0At25: lastGradeCrank?.rInt != null && lastGradeCrank.tempC != null
              ? resistanceAt25C_Cdr(lastGradeCrank.rInt, lastGradeCrank.tempC)
              : null,
            ratedCca: battery?.rated_cca ?? null,
            baselineResistance: battery?.baseline_resistance ?? null,
            sohHistory: [],
          })}
        />

        {/* ---------------- what it draws while parked ---------------- *
         * ⚠️ READ FROM THE STORED ROW, NOT FROM A LIVE CONNECTION. The whole
         * point of this number is checking it while you are away from the car;
         * a card that only works with the monitor in range answers the
         * question at the one moment you do not need to ask it. */}
        <SectionHeader title="Parked current" />
        <ParkedDrawCard raw={rawState} zeroed={device?.zeroed} ratedAh={battery?.rated_ah ?? null} />

        {/* ⚠️ THE READING THAT COUNTS, NOT THE NEWEST ROW (build 47). The board
            measures once at 65 minutes and the voltage keeps sliding for hours -
            20 to 115 mV on every real rest so far - so once the car has sat 4
            hours the latest reading off the battery replaces the prediction.
            Every reading, and how each was worked out, is one tap away. */}
        <SectionHeader
          title="Resting voltage"
          action={(
            <Pressable onPress={() => router.push(`/rests/${vehicle.id}`)} hitSlop={8} accessibilityRole="button">
              <Caption style={{ color: t.accent, fontWeight: '600' }}>See all</Caption>
            </Pressable>
          )}
        />
        <Card onPress={shownRest && deviceId ? () => router.push({ pathname: '/rest/[id]', params: { id: `${deviceId}:${shownRest.rest.id}`, at: String(shownRest.best.atS) } }) : undefined}>
          {shownRest ? (
            <>
              <Row gap={space.lg}>
                <Stat label="Latest" value={shownRest.best.volts.toFixed(3)} unit="V" />
                {/* ⚠️ DERIVED AT DISPLAY TIME FROM volts/temp_c, NEVER READ FROM A
                    STORED soc (A08). impliedSocPct is the isChemistry() boundary:
                    an unknown chemistry byte renders '—', not a throw mid-render. */}
                {/* ⚠️ NO PERCENTAGE FOR A READING STILL SETTLING, as on the rests
                    list: an hour or two after a drive the terminal sits
                    100-200 mV high and the curve calls it 100 %. */}
                {(() => {
                  const settling = shownRest.best.kind === 'settling';
                  const implied = chemOk && !settling ? impliedSocPct(shownRest.best.volts, chem, shownRest.best.tempC, shownRest.best.tempValid) : null;
                  return (
                    <Stat
                      label="Implies"
                      value={implied != null ? implied.toString() : '—'}
                      unit={implied != null ? '%' : undefined}
                      hint={settling ? 'not yet - it reads high until it settles'
                        : implied == null ? (chemOk ? shownRest.best.pctWithheld ?? 'temperature not measured' : 'chemistry unknown')
                        : shownRest.best.kind === 'direct' && !settledFully(shownRest.best)
                          ? `charge from voltage (BCI curve) - ${unsettledHint(shownRest.best)}`
                          : 'charge, from voltage alone (BCI curve)'}
                    />
                  );
                })()}
                <Stat
                  label="Rested"
                  value={shownRest.best.restedS != null ? hoursText(shownRest.best.restedS).replace(' h', '') : '—'}
                  unit={shownRest.best.restedS != null ? 'h' : undefined}
                  hint={settledFully(shownRest.best) ? 'settled (12 h+)'
                    : shownRest.best.kind === 'direct' ? unsettledHint(shownRest.best)
                    : shownRest.best.kind === 'prediction' ? '65-min reading' : 'still settling'}
                />
              </Row>
              <Caption style={{ marginTop: space.sm }}>{shownRest.best.label} · {clock(shownRest.best.atS)}</Caption>
              {settlingNow ? (
                <Caption style={{ marginTop: 2 }}>
                  {settlingLine(settlingNow.rest, settlingNow.best, nowS)
                    + (settlingNow.rest.ongoing
                      ? ': a battery reads high for a few hours after a drive, so the last reading that counts stays here until this one has rested 4 hours.'
                      : '. The last reading that counts stays here.')}
                </Caption>
              ) : null}
              {shownRest.rest.check ? (
                <Caption style={{ marginTop: 2 }}>
                  {`The 65-minute reading was ${shownRest.rest.check.predicted.volts!.toFixed(3)} V; the battery read `
                    + `${Math.abs(shownRest.rest.check.deltaMv).toFixed(0)} mV ${shownRest.rest.check.deltaMv < 0 ? 'lower' : 'higher'} later.`}
                </Caption>
              ) : null}
              <Caption style={{ marginTop: space.sm, color: t.accent }}>Every reading in this rest, and how it was worked out ›</Caption>
            </>
          ) : (
            <Body dim>
              No resting readings yet. The monitor measures one on its own once the car has been parked for an hour,
              and keeps reading the battery for as long as it sits; they arrive with the next sync.
            </Body>
          )}
        </Card>

        {/* ⚠️ BESIDE THE CARD, NOT IN IT. The card's headline is the reading
            that counts (restReadings.ts) and stays so; this sets the board's
            frozen 65-minute number next to the tracking average of the same
            rest, labelled, without picking one (ocvEma.ts). */}
        {restTwoWays && (restTwoWays.r65?.volts != null || restTwoWays.ema) ? (
          <MethodComparison
            title="Resting voltage, two ways"
            methods={restVoltageMethods(restTwoWays.r65, restTwoWays.ema)}
            hint={restTwoWays.ema
              ? `Same rest as above. The tracking average is as of ${clock(restTwoWays.ema.atS)}; the 65-minute reading never changes after it is taken. Tap a row for how each is worked out.`
              : 'Same rest as above. No tracking average: this phone holds no quiet logged readings for this rest.'}
          />
        ) : null}

        {/* ---------------- projected life ---------------- */}
        {soh?.monthsRemaining != null ? (
          <Card>
            <Row style={{ justifyContent: 'space-between' }}>
              <Heading>
                {soh.monthsRemaining <= 0
                  ? 'At the replacement threshold now'
                  : `About ${soh.monthsRemaining} month${soh.monthsRemaining === 1 ? '' : 's'} of service left`}
              </Heading>
            </Row>
            <Caption style={{ marginTop: space.sm }}>
              Fitted from how this battery's internal resistance has actually moved over time, extrapolated to the point
              a starter battery is normally condemned ({Math.round(SOH_REPLACE_BELOW * 100)}% of its original cranking
              ability). It needs at least ten qualifying cranks spread over three months, and it is a projection of a
              trend — not a failure date.
            </Caption>
          </Card>
        ) : null}

        {/* ---------------- why this health number ---------------- */}
        {soh && soh.band !== 'unknown' ? (
          <Card>
            <Row style={{ justifyContent: 'space-between' }}>
              <Heading>Why {Math.round(soh.soh * 100)}%</Heading>
              <Pill label={`${Math.round(soh.confidence * 100)}% confident`} color={soh.confidence > 0.6 ? t.good : t.watch} />
            </Row>
            {/* ⚠️ A RANGE, NOT A SECOND POINT ESTIMATE (W2-137). The board reads
                engine-bay AIR, and the two sanctioned temperature curves fed
                that same air disagree by up to 19 points on the live board's
                own cranks. Printing the Arrhenius figure as a second number
                would read as disagreement; printing the spread says how much
                the curve choice is worth at these temperatures. */}
            {soh.sohByArrhenius != null && Math.abs(soh.sohByArrhenius - soh.soh) >= 0.005 ? (
              <Caption style={{ marginTop: 2 }}>
                {Math.round(Math.min(soh.soh, soh.sohByArrhenius) * 100)}–{Math.round(Math.max(soh.soh, soh.sohByArrhenius) * 100)}% depending on the temperature curve; the headline uses the CDR curve.
              </Caption>
            ) : null}
            <View style={{ marginTop: space.sm }}>
              {soh.factors.map((f, i) => (
                <View key={i} style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 6 }}>
                  <View style={{ flex: 1 }}>
                    <Text style={[T.body, { color: t.text }]}>{f.label}</Text>
                    <Caption>{f.value}</Caption>
                  </View>
                  {f.impact < -0.001 ? (
                    <Text style={[T.label, { color: t.watch }]}>{Math.round(f.impact * 100)}%</Text>
                  ) : (
                    <Text style={[T.label, { color: t.good }]}>ok</Text>
                  )}
                </View>
              ))}
            </View>
            {soh.basis === 'rated' ? (
              <>
                <Divider />
                {/* ⚠️ THE REFERENCE IS A TEXTBOOK CONSTANT, AND THE CAPTION SAYS SO
                    (W2-139). "Indicative" was already here; what was missing is
                    that the figure is linear in a 0.42 derate never calibrated
                    on this hardware, and where it would land at plausible values
                    of that constant. The headline, band and qualifier do not
                    change; the uncertainty is stated. */}
                <Caption>
                  Measured against what a NEW battery of the rated {battery?.rated_cca ?? '—'} CCA should read, using a
                  rule-of-thumb derate (0.42) never calibrated on this hardware — not against this battery's own baseline.
                  {soh.resistance != null && battery?.rated_cca ? (() => {
                    const b = sohSensitivity(soh.resistance, battery.rated_cca, chem);
                    return ` At plausible values of that constant it would read ${Math.round(b.lo * 100)}–${Math.round(b.hi * 100)}%.`;
                  })() : ''}
                  {' '}Treat it as indicative. Once a few more cranks are logged after a known-good start, the estimate tightens.
                </Caption>
              </>
            ) : null}
          </Card>
        ) : null}

        {/* ---------------- last crank ---------------- */}
        <SectionHeader
          title="Cranking"
          // ⚠️ NOT `> 1`. With a single stored crank the only way into the
          // history was absent, so a board holding one event looked like a
          // board with no history at all.
          action={cranks.length > 0 ? (
            <Pressable onPress={() => router.push(`/history/${vehicle.id}`)}>
              {/* ⚠️ THE LIST IS CAPPED AT 40 BY THE QUERY, so this printed
                  "See all 40" on a device with 200 stored - the one number on
                  the row is the limit, not the count. */}
              <Caption>{cranks.length >= 40 ? 'See all' : `See all ${cranks.length}`}</Caption>
            </Pressable>
          ) : null}
        />
        {lastCrank ? (
          <CrankCard event={lastCrank} deviceId={deviceId!} wave={lastWave} onPress={() => router.push(`/crank/${deviceId}:${lastCrank.seq}`)} />
        ) : (
          <Card>
            <Body dim>
              No crank events recorded yet. Start the engine with the monitor connected and the event will appear here.
            </Body>
            {/* ⚠️ THE DEVICE'S OWN COUNT, SHOWN WHENEVER IT DISAGREES WITH US.
                "No crank events recorded" and "the board has one we failed to
                fetch" are completely different situations and looked identical
                — which is exactly the state Chris hit. */}
            {isLive && (telemetry?.crankCount ?? 0) > 0 ? (
              <>
                <Caption style={{ marginTop: space.sm, color: t.watch }}>
                  The monitor reports {telemetry!.crankCount} recorded but none have been downloaded
                  {autoSyncError ? ` — the last attempt failed: ${autoSyncError}` : ' yet'}.
                </Caption>
                <View style={{ marginTop: space.md }}>
                  <Button
                    label={syncProgress ? (syncProgress.label ?? 'Downloading…') : 'Download from monitor'}
                    variant="secondary"
                    loading={!!syncProgress}
                    onPress={doSync}
                  />
                </View>
              </>
            ) : null}
          </Card>
        )}

        {/* ---------------- charge and health over time (history.ts) ------- *
         * ⚠️ RE-RUNS OF THE FIGURES ABOVE, NOT NEW ONES. The health line is
         * computeSoh as it stood after each usable crank, drawn only where it
         * would have given a band; the charge line is the board's own count,
         * with the settled resting readings as separate dots - the check on a
         * count that drifts with the unzeroed current channel. */}
        {socSeries.counted.length + socSeries.rested.length >= 2 ? (
          <>
            <SectionHeader title="State of charge over time" />
            <Card>
              <TrendChart
                data={socSeries.counted}
                width={width - space.lg * 2 - space.lg * 2}
                color={t.accent}
                unit="%"
                yMin={0}
                yMax={100}
                gapS={3 * 3600}
                marks={socSeries.rested.map((r) => ({ t: r.t, v: r.v, color: t.text, ...(r.settled ? { fill: t.text } : {}) }))}
              />
              <Row gap={space.md} style={{ marginTop: space.xs, flexWrap: 'wrap' }}>
                <Row gap={6} style={{ alignItems: 'center' }}>
                  <View style={{ width: 14, height: 3, borderRadius: 2, backgroundColor: t.accent }} />
                  <Caption>monitor's count (estimate)</Caption>
                </Row>
                <Row gap={6} style={{ alignItems: 'center' }}>
                  <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: t.text }} />
                  <Caption>resting 12 h+</Caption>
                </Row>
                <Row gap={6} style={{ alignItems: 'center' }}>
                  <View style={{ width: 9, height: 9, borderRadius: 5, borderWidth: 2, borderColor: t.text }} />
                  <Caption>resting 4-12 h (reads high)</Caption>
                </Row>
              </Row>
              <Caption style={{ marginTop: space.sm }}>
                {socHistoryCaption(socSeries, device?.zeroed)}
              </Caption>
            </Card>
          </>
        ) : null}
        {sohSeries.length >= 2 ? (
          <>
            <SectionHeader title="State of health over time" />
            <Card>
              <TrendChart
                data={sohSeries.map((p) => ({ t: p.t, v: p.soh * 100 }))}
                width={width - space.lg * 2 - space.lg * 2}
                color={hc}
                unit="%"
                yMin={0}
                yMax={Math.max(100, ...sohSeries.map((p) => p.soh * 100))}
                bands={[
                  { from: 0, to: SOH_REPLACE_BELOW * 100, color: t.bad },
                  { from: SOH_REPLACE_BELOW * 100, to: SOH_WATCH_BELOW * 100, color: t.watch },
                ]}
              />
              <Caption style={{ marginTop: space.sm }}>
                {sohHistoryCaption(sohSeries, { frozenLeftOut })}
              </Caption>
            </Card>
          </>
        ) : null}

        {/* ---------------- voltage trend ---------------- */}
        {trend.length > 2 ? (
          <>
            {/* ⚠️ THIS IS NOT THE RESTING VOLTAGE, AND CALLING IT THAT WAS
                WRONG TWICE OVER. It is the hourly AVERAGE of every logged
                sample - driving, charging and parked alike - so alternator
                hours sit in it at 14 V and pull the line up. The resting
                voltage has its own section above, built from OCV rows taken
                only after the battery has actually rested, and conflating the
                two makes a car that is driven daily look healthier than one
                that sits. The window was invented too: the query applies a
                30-day filter to the ROLLUPS, which is where that came from,
                but the heading said "resting voltage". */}
            <SectionHeader title="Terminal voltage, hourly average" />
            <Card>
              <TrendChart
                data={trend}
                width={width - space.lg * 2 - space.lg * 2}
                color={t.accent}
                // Fixed to the range that actually means something for a 12 V
                // lead-acid battery. Auto-scaling to the data made a tenth of a
                // volt of sensor noise fill the frame and pushed the
                // discharged-battery thresholds off the chart entirely.
                yMin={11.6}
                yMax={13.2}
                bands={[
                  { from: 11.6, to: 12.0, color: t.bad },
                  { from: 12.0, to: 12.4, color: t.watch },
                ]}
              />
              <Caption style={{ marginTop: space.sm }}>
                Shaded band is the average; the lighter fill spans the minimum and maximum in each hour.
                Below 12.4 V at rest is a partly discharged battery; below 12.0 V it is deeply discharged.
              </Caption>
            </Card>
          </>
        ) : null}

        {/* ---------------- battery ---------------- */}
        <SectionHeader
          title="Battery"
          action={
            <Pressable onPress={() => router.push({ pathname: '/commission', params: { vehicleId: vehicle.id } })}>
              <Caption>Edit</Caption>
            </Pressable>
          }
        />
        <Card>
          {battery ? (
            <>
              <KeyValue k="Type" v={CHEMISTRY_LABEL[(battery.chemistry ?? 0) as Chemistry]} />
              <KeyValue k="Rated cold cranking amps" v={battery.rated_cca ? `${battery.rated_cca} CCA` : '—'} />
              <KeyValue k="Capacity" v={battery.rated_ah ? `${battery.rated_ah} Ah` : '—'} />
              {battery.group_size ? <KeyValue k="Group size" v={battery.group_size} /> : null}
              {battery.brand ? <KeyValue k="Brand" v={battery.brand} /> : null}
              <KeyValue k="Installed" v={battery.installed_at ? new Date(battery.installed_at * 1000).toLocaleDateString() : '—'} />
              {/* ⚠️ THE FIRMWARE VERSION BELONGS HERE, NOT ONLY IN LIVE
                  DIAGNOSTICS. Diagnostics requires an active BLE connection,
                  so the one place it was shown is the one place you cannot
                  look when the car is not in front of you - and "which
                  firmware is on that board" is exactly the question asked
                  afterwards. It is stored on the device row at every sync and
                  is readable from anywhere. */}
              {/* ⚠️ ALWAYS TAPPABLE, NOT ONLY WHEN AN UPDATE IS WAITING. The
                  firmware screen was reachable exclusively through the
                  "Update available" pill below, so the moment you were up to
                  date there was no way back to it — no way to see what version
                  you are on, when it was published, or to re-check. A route
                  nothing navigates to is a feature that only exists when the
                  app feels like it.

                  ⚠️ AND IT MUST CARRY THE DEVICE. Both pushes here were bare,
                  so /firmware fell back to devices[0] - ordered created_at ASC,
                  i.e. the OLDEST board ever paired, whatever vehicle you came
                  from. Measured 2026-09-26: this row read v0.15.0 for
                  Millennium Falcon while the screen behind it read v0.14.0,
                  because it was describing the Toyota's monitor. That screen is
                  where Update is pressed, so it is not a cosmetic mismatch. */}
              {device?.firmware ? (
                <Pressable onPress={() => router.push({ pathname: '/firmware', params: { deviceId: device.device_id } })}
                  accessibilityRole="button"
                  accessibilityLabel={`Monitor firmware v${device.firmware}, tap to check for updates`}>
                  <KeyValue k="Monitor firmware" v={`v${device.firmware}  ›`} />
                </Pressable>
              ) : null}
              {/* Only 'available' says anything. up_to_date, no_releases and a
                  failed check are all deliberately SILENT here - this is a
                  battery screen, and a permanent "firmware OK" line is noise
                  that trains people to stop reading the section. The failure
                  state is not hidden, it is just not shouted from here: the
                  update screen reports it plainly when opened. */}
              {fwUpdate?.state === 'available' ? (
                <Pressable onPress={() => router.push({ pathname: '/firmware', params: { deviceId: device?.device_id ?? '' } })}>
                  <Row style={{ marginTop: space.sm, alignItems: 'center', gap: space.xs }}>
                    <Pill label="Update" color={t.accent} />
                    <Caption>v{fwUpdate.latest.version} is available</Caption>
                  </Row>
                </Pressable>
              ) : null}
              {battery.installed_at ? (
                <KeyValue k="Age" v={`${((Math.floor(Date.now() / 1000) - battery.installed_at) / (365.25 * 86400)).toFixed(1)} years`} />
              ) : null}
              {battery.baseline_resistance ? (
                <KeyValue k="Baseline resistance" v={`${(battery.baseline_resistance * 1000).toFixed(1)} mΩ`} />
              ) : null}
            </>
          ) : (
            <Body dim>No battery configured for this vehicle.</Body>
          )}
        </Card>

        {/* ---------------- actions ---------------- */}
        <View style={{ gap: space.sm, marginTop: space.lg }}>
          {isLive ? <Button label="Sync now" onPress={doSync} loading={busy} /> : null}
          {isLive ? <Button label="Live diagnostics" variant="secondary" onPress={() => router.push('/diagnostics')} /> : null}
          <Button
            label="Replaced the battery"
            variant="ghost"
            onPress={() => router.push({ pathname: '/commission', params: { vehicleId: vehicle.id, replace: '1' } })}
          />
          <Button
            label="Replaced the monitor"
            variant="ghost"
            onPress={confirmReplaceMonitor}
          />
        </View>

        {/* ---------------- danger zone ---------------- */}
        <SectionHeader title="Archive" />
        <Card>
          <Body dim>
            Archiving takes this vehicle out of your fleet list. Its battery record, every crank event, waveform
            and reading are kept and can be restored — nothing is deleted.
          </Body>
          <View style={{ marginTop: space.md }}>
            {/* ⚠️ NOT variant="danger". The red destructive style was honest when
                this deleted seven tables of measurements; it is now a reversible
                filing action, and dressing it as destruction teaches people to
                fear the one safe way to tidy their fleet. */}
            <Button label="Archive this vehicle" variant="secondary" onPress={confirmRemove} />
          </View>
        </Card>
      </ScrollView>
    </Screen>
  );
}

/* ------------------------------------------------------------------ */

/**
 * ⚠️ THE RETRY LOOP HAS TO BE VISIBLE AND IT HAS TO BE STOPPABLE. Chris's
 * report was that auto-connect "sometimes" works and a manual connect after it
 * fails works every time - so an invisible retry is worse than none: he taps
 * connect, the loop's own attempt is already in flight, and the tap appears to
 * do nothing. Showing the attempt and offering a way to call it off is what
 * makes the manual path usable, which is why Stop is a real control here and
 * not a debug affordance.
 *
 * ⚠️ STOP IS NOT DISCONNECT. disconnectByUser means "leave the board alone"
 * and suppresses reconnection until the user asks again; this only calls off
 * the automatic attempts. Wiring Stop to disconnectByUser would be the app
 * quietly deciding the user no longer wants their monitor.
 */
/**
 * The quiescent draw, and whether it is allowed to be called a fault.
 *
 * ⚠️ AN UNZEROED BOARD NEVER SHOWS A BAND. assessParasitic returns
 * 'uncalibrated' in that case and this renders the measurement without a
 * colour or a verdict, because the channel's worst-case offset is 200 mA -
 * the same figure that would otherwise be reported as "high". Colouring it
 * would be blaming the owner's car for our own calibration.
 */
function ParkedDrawCard({
  raw, zeroed, ratedAh,
}: { raw: DB.EstimatorStateRow | null; zeroed: number | null | undefined; ratedAh: number | null }) {
  const t = useTheme();
  const v = assessParasitic({
    parkRestAs: raw?.park_rest_as ?? null,
    parkRestSeconds: raw?.park_rest_seconds ?? null,
    parkAs: raw?.park_as ?? null,
    parkSeconds: raw?.park_seconds ?? null,
    // ⚠️ UNKNOWN IS TREATED AS UNZEROED. A board we have never read Config
    // from must not be presented as calibrated; the safe direction is refusing
    // to judge.
    zeroed: zeroed === 1,
    ratedAh,
    // ⚠️ FROM THE ROW, OR THE CARD CAN NEVER BAND 'high' AND NEVER SAYS WHY.
    // Not passed, this was undefined = rectified for every board: a 0.28 net
    // integral read 'Elevated, upper bound', and the distinction the firmware
    // announces in RawState byte 2 was thrown away. null (pre-0.28, or a row
    // from before the column) stays null: rectified, never 'high' (W2-085).
    parkRestIsNet: raw?.park_rest_net == null ? null : raw.park_rest_net === 1,
  });

  const colour = v.kind === 'assessed'
    ? (v.band === 'high' ? t.bad : v.band === 'elevated' ? t.watch : t.good)
    : t.textFaint;

  return (
    <Card>
      <Row style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <Heading>
          {v.kind === 'assessed' || v.kind === 'uncalibrated' ? fmtMilliamps(v.drawAmps) : '—'}
        </Heading>
        {v.kind === 'assessed' ? (
          <Pill
            label={v.band === 'high' ? 'Too high' : v.band === 'elevated' ? 'Elevated' : 'Normal'}
            color={colour}
          />
        ) : v.kind === 'uncalibrated' ? (
          <Pill label="Not calibrated" color={t.watch} />
        ) : null}
      </Row>
      <Caption style={{ marginTop: space.sm }}>{v.detail}</Caption>
      {raw?.park_seconds != null && raw.park_seconds > 0 && raw.park_as != null ? (
        <>
          <Divider />
          <Row style={{ justifyContent: 'space-between' }}>
            <Stat label="Parked" value={fmtParked(raw.park_seconds)} />
            <Stat label="Taken out" value={(Math.abs(raw.park_as) / 3600).toFixed(2)} unit="Ah" />
          </Row>
        </>
      ) : null}
    </Card>
  );
}

function fmtParked(seconds: number): string {
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  if (seconds < 86400) return `${(seconds / 3600).toFixed(1)} h`;
  return `${(seconds / 86400).toFixed(1)} d`;
}

function ConnectionBanner({
  isLive, phase, deviceLabel, onConnect, onDisconnect, reconnecting, attempts, onStopRetrying, lastRestart,
}: {
  isLive: boolean; phase: string; deviceLabel: string | null;
  onConnect: () => void; onDisconnect: () => void;
  reconnecting: boolean; attempts: number; onStopRetrying: () => void;
  /** A reported fault reset cause ('task watchdog'), shown while reconnecting; null otherwise. */
  lastRestart: string | null;
}) {
  const t = useTheme();
  const connecting = ['connecting', 'discovering', 'scanning'].includes(phase);
  const busy = connecting || reconnecting;
  const color = isLive ? t.good : busy ? t.watch : t.textFaint;

  const title = isLive ? 'Live'
    : connecting ? 'Connecting…'
    : reconnecting ? `Reconnecting…${attempts > 0 ? ` (attempt ${attempts + 1})` : ''}`
    : deviceLabel ? 'Not connected'
    : 'No monitor paired';

  const detail = isLive ? 'Streaming from the monitor'
    : reconnecting ? 'Lost the monitor — retrying automatically'
    : deviceLabel ? `Tap to connect to ${deviceLabel}`
    : 'Tap to pair a BatteryBuddy';

  return (
    <View style={{
      flexDirection: 'row', alignItems: 'center', gap: space.md,
      padding: space.md, borderRadius: radius.md,
      backgroundColor: color + '15', borderWidth: 1, borderColor: color + '35',
    }}>
      <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: color }} />
      <Pressable style={{ flex: 1 }} onPress={isLive ? onDisconnect : onConnect}>
        <Text style={[T.label, { color }]}>{title}</Text>
        <Caption>{detail}</Caption>
        {lastRestart && reconnecting && !isLive ? (
          <Caption style={{ color: t.watch }}>{lastRestart}</Caption>
        ) : null}
      </Pressable>
      {reconnecting && !isLive ? (
        <Pressable
          onPress={onStopRetrying}
          accessibilityRole="button"
          accessibilityLabel="Stop trying to reconnect"
          hitSlop={8}
          style={{ paddingHorizontal: space.md, paddingVertical: 6, borderRadius: radius.sm, borderWidth: 1, borderColor: color + '55' }}
        >
          <Text style={[T.label, { color }]}>Stop</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/**
 * ⚠️ THIS CARD STOPPED ACCUSING THE CAR (W1-079). It coloured a parked
 * current amber and said "N mA is drawing with everything off" on a board
 * whose current channel has never been zeroed - the same channel that
 * ParkedDrawCard, two cards down, correctly refused to judge because its
 * worst-case offset is 200 mA, more than the difference between a healthy
 * car and a faulty one. A drain concern now needs THREE things: a zeroed
 * channel, MIN_QUIESCENT_S of rest (modules stay awake for minutes after
 * key-off), and a reading above the concern line. Otherwise the reading is
 * shown with the one shared caveat and no warning colour.
 */
function LiveCard({ telemetry, zeroed, restedSeconds }: {
  telemetry: NonNullable<ReturnType<typeof useApp.getState>['telemetry']>;
  zeroed: number | null | undefined;
  restedSeconds: number;
}) {
  const t = useTheme();
  const running = (telemetry.flags & TFlag.ENGINE_RUNNING) !== 0;
  const charging = (telemetry.flags & TFlag.CHARGING) !== 0;
  const cranking = (telemetry.flags & TFlag.CRANK_IN_PROGRESS) !== 0;
  const atRest = (telemetry.flags & TFlag.AT_REST) !== 0;

  // ⚠️ null IS NOT ZERO. The device sends no reading when nothing is answering
  // the ADC, and every comparison below is a threshold - a 0 would raise a
  // parasitic-drain warning and an alternator fault on a board that is simply
  // not measuring.
  const volts = telemetry.volts;
  const amps = telemetry.amps;
  const mA = amps != null ? Math.abs(amps) * 1000 : null;
  // ONE gate and ONE threshold table, parasitic.ts's (W2-085(b)):
  // liveDrainConcern needs a zeroed channel, MIN_QUIESCENT_S of rest, AT_REST
  // and a DISCHARGE above PARASITIC_CONCERN_A. The zeroed test is repeated
  // here so the refusal is visible where the sentence is printed.
  const drainConcern = zeroed === 1 && liveDrainConcern({ amps, atRest, restedSeconds, zeroed: true });
  const caveat = atRest && amps != null ? currentCaveat(zeroed) : null;
  // R4 (field data 2026-10-06): the same temperature compensation the
  // alternator_low alert uses (domain/alerts.ts alternatorLowFloorV) - this
  // card has no sustain window or current check (it is a live, instant
  // readout, not a stored/notified alert), but showing the same amber
  // "outside healthy band" caveat the moment a hot-afternoon charge voltage
  // dips below an UNcompensated 13.6 V would be the same false alarm in a
  // second place.
  const lowFloor = alternatorLowFloorV(telemetry.tempC);
  const altBad = running && volts != null
    && (volts < lowFloor || volts > ALTERNATOR_OK.max);

  return (
    <Card>
      <Row style={{ justifyContent: 'space-between', marginBottom: space.md }}>
        <Heading>Right now</Heading>
        <Pill
          label={cranking ? 'Cranking' : running ? (charging ? 'Running · charging' : 'Running') : atRest ? 'Parked' : 'Idle'}
          color={cranking ? t.watch : running ? t.good : t.textDim}
        />
      </Row>
      <Row gap={space.lg}>
        <Stat label="Voltage" value={volts?.toFixed(2) ?? '—'} unit="V" color={altBad ? t.watch : undefined} />
        <Stat
          label="Current"
          value={amps == null ? '—' : Math.abs(amps) >= 1 ? amps.toFixed(1) : (amps * 1000).toFixed(0)}
          unit={amps != null && Math.abs(amps) < 1 ? 'mA' : 'A'}
          color={drainConcern ? t.watch : amps != null && amps > 0 ? t.good : undefined}
          hint={amps == null ? 'no reading' : amps > 0 ? 'charging' : 'discharging'}
        />
        <Stat label="Temperature" value={telemetry.tempC?.toFixed(1) ?? '—'} unit="°C" />
      </Row>
      {altBad ? (
        <Caption style={{ marginTop: space.sm, color: t.watch }}>
          Charging voltage is outside the healthy {lowFloor.toFixed(2)}–{ALTERNATOR_OK.max} V band.
        </Caption>
      ) : null}
      {drainConcern ? (
        <Caption style={{ marginTop: space.sm, color: t.watch }}>
          {mA!.toFixed(0)} mA is drawing with everything off — normal is under {Math.round(PARASITIC_NORMAL_A * 1000)} mA.
        </Caption>
      ) : caveat ? (
        <Caption style={{ marginTop: space.sm }}>{caveat}</Caption>
      ) : null}
    </Card>
  );
}

export function CrankCard({ event, deviceId, onPress, wave }: { event: CrankEvent; deviceId: string; onPress: () => void; wave?: WaveformPoint[] | null }) {
  const t = useTheme();
  const r = internalResistance(event);
  // ⚠️ See the note in app/history/[id].tsx - vMin is not the test. null means
  // we hold no waveform for this crank and therefore have no verdict.
  const weak = isWeakCrank(event, wave);
  return (
    <Card onPress={onPress}>
      <Row style={{ justifyContent: 'space-between', marginBottom: space.md }}>
        <View>
          <Heading>{event.epochS ? new Date(event.epochS * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : `Event #${event.seq}`}</Heading>
          <Caption>{event.tempFrozen ? 'temperature stuck · ' : event.tempC != null ? `${event.tempC.toFixed(0)} °C · ` : ''}{event.durationMs} ms crank</Caption>
        </View>
        {notAStart(event) ? <Pill label="Not a start" color={t.bad} />
          : weak == null ? null : <Pill label={weak ? 'Weak' : 'Normal'} color={weak ? t.watch : t.good} />}
      </Row>
      <Row gap={space.lg}>
        <Stat label="Dipped to" value={event.vMin.toFixed(2)} unit="V" color={weak ? t.watch : undefined} />
        <Stat label="Peak draw" value={Math.abs(event.iPeak).toFixed(0)} unit="A" />
        <Stat label="Resistance" value={r ? (r * 1000).toFixed(1) : '—'} unit="mΩ" />
      </Row>
    </Card>
  );
}
