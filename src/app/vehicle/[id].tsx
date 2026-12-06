import React, { useCallback, useEffect, useMemo, useState, useRef } from 'react';
import { RefreshControl, ScrollView, View, Text, Pressable, Alert } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useNavigation } from 'expo-router';
import { useRouter } from '../../ui/nav';
import { useShallow } from 'zustand/react/shallow';

import * as DB from '../../db';
import { useApp } from '../../state/store';
import { liveEngineWatch } from '../../state/liveEngine';
import { loadRestInputs, restOcvRows } from '../../state/restInputs';
import { chargeFigureArgs, shownRests, socStateForBattery } from '../../domain/shownCharge';
import { phoneCountQualified, snapshotZeroed, snapshotZeroForced, voltsCalibratedAt, withheldCharge, withLiveBoardSoc } from '../../domain/socCharge';
import { historyAnchors } from '../../lib/crankAnchors';
import { markCrankContext, markFrozenAnchors, markFrozenTemps, markStartGaps, tempInvalidAtFor } from '../../lib/tempHealth';
import { CHARGING_VOLTS, Chemistry, TFlag } from '../../device/contract';
import { tempStuckFromFlags } from '../../device/codec';
import type { CrankEvent, WaveformPoint } from '../../device/contract';
import { exclusionIndex, type DqAnnotation } from '../../domain/dataQuality';
import { isWeakCrank } from '../../domain/crankQuality';
import { chargeFigure, displaySoh, headlineWindow, internalResistance, notAStart, partlyRecorded, PARTLY_RECORDED_TEXT, resistanceTrendPoints, MIN_CRANKS_FOR_A_BAND, isMeasurementGrade, measurementRefusal, measurementRefusalHint, impliedSocPct, restedAnchorBefore, qualifiedRestedAnchors, LEGACY_ASSUMED_RATED_CCA, type GradedCrank, type RestedAnchor } from '../../domain/estimation';
import { ALTERNATOR_OK, isChemistry, ocvSlopeHint } from '../../domain/chemistry';
import { AGM_ADVISORY, alternatorLowFloorV } from '../../domain/alerts';
import { parkedDraw, type ParkedDraw, type ParkTempRow } from '../../domain/parasitic';
import { currentOffsetBandA, type OffsetCal } from '../../domain/bands';
import { lastReportedRestart } from '../../domain/lastRestart';
import { lastUpdatedAt, liveReadingS, staleSyncLine } from '../../domain/syncHealth';
import { fleetCacheLine } from '../../state/fleetCache';
import { currentCaveat, fmtChargeAh, zeroDriftCaveat } from '../../domain/currentCaveat';
import { FROZEN_LOOK_S } from '../../domain/frozenTemp';
import { crankShown, crankTierHint, LOADED_START_MARK } from '../../domain/crankShown';
import { crankRRefusal } from '../../domain/crankRRefusal';
import { CAP_TEXT } from '../../domain/qualifier';
import { terminalTrend } from '../../domain/terminalTrend';
import { MethodComparison } from '../../ui/MethodComparison';
import { TIER_LABEL, tierColor } from '../../ui/QualifiedFigure';
import { socMethods, sohMethods, eolMethods, tempMethods, ocvMethods, restVoltageMethods } from '../../domain/methods';
import { currentRest, currentRestStop } from '../../domain/ocvFit';
import { OCV_ROUGH_FROM_S, observedSettling, qualifiedReading, settlingSampleOf, type ReadingSource } from '../../domain/ocvQuality';
import { projectionsForRests } from '../../domain/ocvProjection';
import { clock, hoursText, latestBest, latestSettledBest, LOG_GAP_S, mainReading65, settlingLine, unsettledHint } from '../../domain/restReadings';
import { ocvEma, restEma } from '../../domain/ocvEma';
import {
  batteryChartNote, batteryMarkers, batterySohInput, batterySpans, breakAtMarkers, clipSocHistory, inSpan, joinBoardPoints, joinSocHistory,
  rebootSpansFrom, resistanceAcrossBatteries, resistanceChartSeries, socAcrossBatteries, socAnchorsFrom, socHistoryForSpan,
  socHomeSpan, sohAcrossBatteries, sohHistory, socHistory, socHistoryHours, sohTempGaps,
  type BatteryCount, type BatterySpan, type ChartBattery, type SocAnchorRead, type SocHour,
} from '../../domain/history';
import { deviceTimeline, earlierBoardsMarked, isPooledFromEarlierBoard, POOLED_SEQ_STEP } from '../../state/fleetHealth';
import { offsetCalFrom } from '../../lib/tripParkData';
import type { TripCal } from '../../domain/tripBands';
import { findGroup } from '../../domain/batteryCatalog';
import {
  headlineCcaRangeText, chargeDetail, crankTempVoid, gaugeView, headlineSubset, healthAsOfText, healthTempCaption, healthTermLines,
  chargeClosedHint, movedBoardText, plainFigure, topUnlocks, wideFigureRange, closedParkSpan, CLOSED_PARK_LOG_TOLERANCE_S, coulombRows, tempInvalidCause, unlocksForTempCause, factorMark, historyCountAnchors, parkedAhNote, type ParkRead, restClockFromLog, liveCurrentText, ocvHorizonText, parkedCard, ratedBasisCaption, reanchorEpochs, restCard, restChargeExclusion, restOcvExclusion, restVoltsCalibrated, rinJumpCard,
  noHealthFigureLine, staleHealthLine, tierReasonLine, untieredProvisionalLine, wearCard,
  type ReanchorRead,
} from '../../domain/vehicleView';
import { eolAboutText, eolHeading, eolStrengthText, eolTrendText } from '../../domain/eolPreliminary';
import { Body, Button, Caption, Card, Columns, Divider, Heading, KeyValue, MoreText, SectionRow, Pill, ProgressBar, Row, Screen, SectionHeader, Stat } from '../../ui/components';
import { TrendChart, type TrendPoint } from '../../ui/charts';
import { chargeColor, chargeWords, healthColor, healthLabel, shownFraction, radius, space, textOn, toneText, type as T, useTheme } from '../../ui/theme';
import { contentStyle, MEASURE, useLayout, type Layout } from '../../ui/layout';
import { fmtAgo } from '../../ui/format';
import { useNowS } from '../../ui/clock';
import { batteryStatus } from '../../domain/batteryStatus';
import { chargeHintWords, healthDialWords, healthFigureShade, newBatteryDialWords, newBatteryOnRating, parkedWords, statusInputFor } from '../../ui/statusWords';
import { startVerdict } from '../../ui/startVerdict';
import { alertHeadline } from '../../ui/alertDisplay';
import { logError } from '../../lib/eventLog';
import { openAppSettings } from '../../lib/permissions';
import { fmtMilliamps } from '../../domain/parasitic';
import { HistoryCard, type HistoryState } from '../../ui/vehicle/HistoryCard';
import { VehicleHero } from '../../ui/vehicle/VehicleHero';
import { ConnectionRow } from '../../ui/vehicle/ConnectionRow';
import { RinRiseLine, WarningNotices } from '../../ui/vehicle/WarningNotices';
import { BatteryAndMonitor } from '../../ui/vehicle/BatteryAndMonitor';
import { LiveActions } from '../../ui/vehicle/LiveActions';
import { GettingStarted } from '../../ui/vehicle/GettingStarted';
import { LiveTrace } from '../../ui/vehicle/LiveTrace';
import { checkForUpdate, firmwareChannelFor, type UpdateCheck } from '../../lib/firmwareUpdate';
import { loadEarlierHistory, type EarlierHistory } from '../../lib/earlierBoardHistory';
import { loadPastBatteries, type BatteryHistoryRead } from '../../lib/pastBatteries';
import { ResistanceChart } from '../../ui/ResistanceChart';
import { ReplaceLineBar } from '../../ui/ReplaceLineBar';
import { fetchDeviceLive } from '../../lib/deviceUplink';
import { showWifiPromptCard, viaWifiView, type DeviceLiveSnapshot, type ViaWifiView } from '../../domain/wifiUplink';
import { dismissWifiPrompt, rememberBoardWifi, useBoardWifi, wifiPromptDismissed } from '../../state/boardWifi';
import { crankIdentityText } from '../../domain/crankKey';
import { RecoverStarts } from '../../ui/RecoverStarts';
import { useRenderOnResume } from '../../lib/clock';
import { SAMPLE_RETENTION_S } from '../../domain/syncWindows';

/** E46: the raw log every device keeps (rollupAndPrune), in days, for the voltage chart's caption. */
const RAW_LOG_DAYS = Math.round(SAMPLE_RETENTION_S / 86400);

/** How often the vehicle screen looks for a newer WiFi snapshot while focused and not on BLE. */
const DEVICE_LIVE_POLL_MS = 30_000;

/**
 * How many of the newest cranks the screen marks and judges (the history list holds every one): the
 * literal in load()'s DB.listCranks(deviceId, 40, ...), which eol.backtest's source pin reads as written.
 */
const CRANK_LIST_N = 40;

/** The history list's read cap ("every crank on this battery"); a list this long may not be every one. */
const HISTORY_CRANK_LIMIT = 100_000;

/**
 * Chris, 2026-10-22: hide the Arrhenius comparison rows ('r0-endpoint-arrhenius' in sohMethods,
 * 'temp-arrhenius' in tempMethods) for now - reverses the 2026-09-25 "show both" call now that the
 * measured case against Arrhenius (SOH-6, D14) is one-sided. The rows stay computed in methodsSoh.ts;
 * this is the only filter standing between them and the screen, so showing them again later is cheap.
 */
const HIDDEN_METHOD_IDS = new Set(['r0-endpoint-arrhenius', 'temp-arrhenius']);
const hideArrhenius = (methods: ReturnType<typeof sohMethods>) => methods.filter((m) => !HIDDEN_METHOD_IDS.has(m.id));

export default function VehicleScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTheme();
  // E36: the clock is read in this body, so it is read again when the app comes back to the foreground (lib/clock).
  useRenderOnResume();
  const router = useRouter();
  const nav = useNavigation();
  // E46 (spec A.3, B.1): the layout from the window's measured width, never the device; replaces useWindowDimensions in place.
  const L = useLayout();
  // E46 (spec B.3a): the clock as state, so the screen renders again each minute and on resume ("Updated X ago", R13).
  const clockS = useNowS();
  // The Technical details group's inset: marginLeft + paddingLeft + its 2 px rule.
  const techInset = space.xs + space.md + 2;

  // ⚠️ A SELECTOR, NOT A BARE useApp() (APP-09). The bare hook subscribes to
  // the whole store, so every telemetry frame - twice a second while
  // connected - re-rendered this screen and re-ran every method comparison
  // and every crank filter below. useShallow re-renders only when one of the
  // fields actually used changes identity; `transport` was destructured and
  // never read, so it is gone.
  const {
    fleet, connection, telemetry, liveSoc, activeDeviceId, sync, syncProgress, autoSyncError,
    connectTo, disconnectByUser, reconnectIfIdle, reconnecting, reconnectAttempts, stopReconnecting,
    refreshFleet, archiveVehicle, fleetCachedAt, fleetRefreshError, lastError, alerts, alertsCheckedAt,
  } = useApp(useShallow((s) => ({
    fleet: s.fleet, connection: s.connection, telemetry: s.telemetry, liveSoc: s.liveSoc,
    activeDeviceId: s.activeDeviceId, sync: s.sync, syncProgress: s.syncProgress,
    autoSyncError: s.autoSyncError, connectTo: s.connectTo, disconnectByUser: s.disconnectByUser,
    reconnectIfIdle: s.reconnectIfIdle, reconnecting: s.reconnecting,
    reconnectAttempts: s.reconnectAttempts, stopReconnecting: s.stopReconnecting,
    refreshFleet: s.refreshFleet, archiveVehicle: s.archiveVehicle,
    fleetCachedAt: s.fleetCachedAt, fleetRefreshError: s.fleetRefreshError,
    // E46: the connection row's reason, and the status line's alerts (spec A.7, A.8.2).
    lastError: s.lastError, alerts: s.alerts, alertsCheckedAt: s.alertsCheckedAt,
  })));
  const summary = fleet.find((f) => f.vehicle.id === id);

  const [cranks, setCranks] = useState<GradedCrank[]>([]);
  // S1 (Chris, 2026-10-22): pull-to-refresh here too, as on the fleet tab - it reaches the cloud, then repaints.
  const [pulling, setPulling] = useState(false);
  const onPull = async () => {
    setPulling(true);
    try {
      await useApp.getState().pushToCloud?.();
      await refreshFleet();
    } finally { setPulling(false); }
  };
  const [cranksMarksFailed, setCranksMarksFailed] = useState(false);
  // The latest crank's waveform, so the card can give a real weak verdict
  // rather than the vMin test that was wrong 10 times out of 10.
  const [lastWave, setLastWave] = useState<WaveformPoint[] | null>(null);
  const [trend, setTrend] = useState<TrendPoint[]>([]);
  // B5.4 (D8): whether the trend's recent hours came from the raw log ('raw'), there were none ('none'), or the
  // raw log could not be read ('unread': the chart then ends where the rollups do, and says so).
  const [trendRecent, setTrendRecent] = useState<'raw' | 'none' | 'unread'>('none');
  // The two history charts (history.ts): every crank on this battery, and the
  // board's logged charge per hour over the same 30 days as the voltage trend.
  // B4.2 hand-off (integration round): every crank MARKED as fleetHealth marks the headline's (data quality,
  // pre-crank temperature, rest class, capture revision), so the health line ends on the headline.
  const [historyCranks, setHistoryCranks] = useState<GradedCrank[]>([]);
  const [hourlySoc, setHourlySoc] = useState<{ hour_s: number; soc: number }[]>([]);
  const [socRollups, setSocRollups] = useState<DB.RollupRow[]>([]);
  // Earlier monitors merged into this vehicle (OPEN_WORK E18, E20): each board's charge and voltage series, joined below.
  // pooledAnchorRows grades every board's starts; historyAnchorRows stays this board's, for the charge dots of its own count.
  const [pooledAnchorRows, setPooledAnchorRows] = useState<RestedAnchor[]>([]);
  const [earlierHistory, setEarlierHistory] = useState<EarlierHistory[]>([]);
  const [earlierHistoryFailed, setEarlierHistoryFailed] = useState(false);
  // OPEN_WORK E45 A3: the vehicle's batteries (a HISTORY, CLAUDE.md) and each earlier battery's own starts, anchors and
  // resting readings, so the charts span every battery, each graded on its own (history.ts "Across batteries").
  const [batteryRead, setBatteryRead] = useState<BatteryHistoryRead | null>(null);
  const [pastBatteriesFailed, setPastBatteriesFailed] = useState(false);
  // Where the charge and voltage charts begin: 30 days back, or the first earlier monitor's first start.
  const [chartSinceS, setChartSinceS] = useState<number | null>(null);
  // The count's band inputs (history.ts, B4.2 hand-off): the log summarised per hour with each row's temperature
  // verdict and 'charge' exclusion (null until read, or when the read failed: no band, the refusing side), the
  // board's calibration with when each part took effect, and the re-anchors with their readings.
  const [socHours, setSocHours] = useState<SocHour[] | null>(null);
  const [historyCal, setHistoryCal] = useState<TripCal | null>(null);
  const [historyTempInvalidAt, setHistoryTempInvalidAt] = useState<((epochS: number, tempC: number | null) => boolean) | null>(null);
  const [historyAnchorRows, setHistoryAnchorRows] = useState<RestedAnchor[]>([]);
  // B5.4: the history log's rest clock, so the count's 'ocv' check spans what the card and the export span.
  const [historyRestClock, setHistoryRestClock] = useState<((epochS: number) => number | null) | null>(null);
  const [ocv, setOcv] = useState<DB.OcvRow[]>([]);
  const [batteryStartS, setBatteryStartS] = useState<number | null>(null);
  const [rawState, setRawState] = useState<DB.EstimatorStateRow | null>(null);
  const [restSamples, setRestSamples] = useState<DB.SampleRow[]>([]);
  const [boardOcv, setBoardOcv] = useState<Awaited<ReturnType<typeof DB.listBoardOcv>>>([]);
  const [boardReads, setBoardReads] = useState<Awaited<ReturnType<typeof DB.listBoardOcvReads>>>([]);
  const [tempInvalidAt, setTempInvalidAt] = useState<((epochS: number, tempC: number | null) => boolean) | null>(null);
  // B4.1: the device's data-quality annotations (the parked-draw exclusions and the projection's boundaries),
  // its newest calibration snapshot (zero temperature, itc, calibratedAt), the log over the open park (from
  // its start less FROZEN_LOOK_S, with volts, so a freeze before a short park is still seen) and every
  // estimator read (the re-anchor marks).
  const [annotations, setAnnotations] = useState<DqAnnotation[]>([]);
  const [latestCal, setLatestCal] = useState<DB.DeviceCalibrationRow | null>(null);
  const [parkRows, setParkRows] = useState<ParkTempRow[] | null>(null);
  // B5.4 (D7): the newest read's park when it is closed and the reads place it (else null: unplaced).
  const [closedPark, setClosedPark] = useState<{ fromS: number; toS: number } | null>(null);
  const [estReads, setEstReads] = useState<(ReanchorRead & SocAnchorRead & { reboots: number | null })[]>([]);
  const [busy, setBusy] = useState(false);
  const [fwUpdate, setFwUpdate] = useState<UpdateCheck | null>(null);
  // Chris, 2026-11-04: the two gauges are the default view; their explanations and the workings are opt-in.
  const [gaugeDetailsOpen, setGaugeDetailsOpen] = useState(false);
  // E46 (spec A.6): stale-while-revalidate. 'loading' only until the first successful load() for this board and battery,
  // so a sync (which rebuilds the fleet and re-runs load) never flashes the charts to skeletons. Each run takes a number;
  // only the newest may set the history or its state. `okKey` is the board and battery of the last success.
  const [historyState, setHistoryState] = useState<HistoryState>('loading');
  const historyRun = useRef<{ n: number; okKey: string | null }>({ n: 0, okKey: null });
  const [howCalculatedOpen, setHowCalculatedOpen] = useState(false);
  // Every section starts closed (E13): this screen was seven screens of text. Nothing is lost, it is one tap away,
  // and a section's body is not rendered or computed until then.
  const [openSections, setOpenSections] = useState<ReadonlySet<string>>(() => new Set());
  const isOpen = (key: string) => openSections.has(key);
  const toggleSection = (key: string) => setOpenSections((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  // ⚠️ TWO QUESTIONS, TWO IDS. deviceId is whose records this screen READS, which for a vehicle whose board has moved on is
  // that board. Whether it is LIVE asks only about the board on this vehicle: connected to that board under another car, this
  // screen is still a record of the past.
  const movedBoard = summary?.movedBoard ?? null;
  const deviceId = summary?.device?.device_id ?? movedBoard?.deviceId ?? null;
  const isLive = !movedBoard && activeDeviceId === deviceId && connection.phase === 'ready';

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

  /* ---- the WiFi uplink (firmware 0.35.0 wifi16 builds) ------------------- *
   * What the board said on GATT.WIFI this session (null = a 4 MB build, no
   * WiFi; undefined = not asked yet), read once per connection while live. */
  // ⚠️ PRIMITIVES, COMPARED SHALLOWLY. The setup screen re-reads GATT.WIFI
  // every 1.5 s and Diagnostics every 5 s, each storing a fresh object; this
  // heavy screen (APP-09, build 59's freeze) re-renders only when what it uses
  // - asked or not, WiFi or not, variant, slot - actually changes.
  const boardWifi = useBoardWifi(useShallow((s) => {
    const r = deviceId ? s.byDevice[deviceId] : undefined;
    return {
      asked: r !== undefined,
      hasWifi: !!r?.link,
      configured: !!(r?.link?.ssidSet && r.link.tokenSet),
      variant: r?.link?.variant ?? null,
      appSlotBytes: r?.link?.appSlotBytes ?? null,
    };
  }));
  // The "WiFi reporting is available" card's per-device dismissal (null = not read yet: not shown).
  // Re-read on focus: "Not now" at the end of pairing a replacement monitor is
  // written while this screen sits underneath, and must hide the card on return.
  const [wifiPromptOff, setWifiPromptOff] = useState<boolean | null>(null);
  useFocusEffect(useCallback(() => {
    if (!deviceId) { setWifiPromptOff(null); return undefined; }
    let cancelled = false;
    wifiPromptDismissed(deviceId).then((d) => { if (!cancelled) setWifiPromptOff(d); });
    return () => { cancelled = true; };
  }, [deviceId]));
  useEffect(() => {
    if (!isLive || !deviceId) return;
    const tr = useApp.getState().transport;
    if (!tr) return;
    let cancelled = false;
    // A failed read leaves "not asked": nothing here is decided on it except
    // whether to show the setup button, and the setup screen asks again.
    tr.readWifiLink().then((l) => { if (!cancelled) rememberBoardWifi(deviceId, l); }).catch(() => {});
    return () => { cancelled = true; };
  }, [isLive, deviceId]);

  // ⚠️ THE NEWEST WiFi SNAPSHOT, ONLY WHEN THERE IS NO BLE LINK, AND NEVER AS
  // LIVE (domain/wifiUplink.ts viaWifiView). Fetched on focus and every 30 s
  // while focused; a missing device_live table (migration not pushed yet) is
  // simply no snapshot. Nothing here is written to SQLite.
  const [wifiSnap, setWifiSnap] = useState<DeviceLiveSnapshot | null>(null);
  const [wifiSnapError, setWifiSnapError] = useState<string | null>(null);
  useFocusEffect(useCallback(() => {
    if (isLive || !deviceId || movedBoard) return undefined;
    let cancelled = false;
    const pull = () => {
      fetchDeviceLive(deviceId)
        .then((s) => { if (!cancelled) { setWifiSnap(s); setWifiSnapError(null); } })
        // Keep what was shown; say only that it could not be refreshed (the card carries its own age).
        .catch((e: any) => { if (!cancelled) setWifiSnapError(e?.message ?? String(e)); });
    };
    pull();
    const timer = setInterval(pull, DEVICE_LIVE_POLL_MS);
    return () => { cancelled = true; clearInterval(timer); };
  }, [isLive, deviceId, movedBoard]));

  // Is there newer firmware than this board - on ITS channel? A wifi16 board
  // (GATT.WIFI variant 1, or the variant its last WiFi snapshot carried) is
  // offered stable-wifi16; everything else stable, exactly as before. This
  // only decides the "Update" pill; /firmware asks the board again.
  const wifiVariant = boardWifi.asked ? boardWifi.variant : wifiSnap?.variant ?? null;
  // Connected, the board is asked and its answer decides, so a 4 MB board is never offered the 16 MB image. Not
  // connected and never asked: every board in the field now is a 16 MB V2, and /firmware asks before it installs
  // anything. The 4 MB channel stopped at the last V1 release, so this named a version the board would never be offered.
  const fwChannel = boardWifi.asked || wifiSnap || isLive
    ? firmwareChannelFor({ wifiLink: wifiVariant != null ? { variant: wifiVariant } : null })
    : 'stable-wifi16';
  const fwSlotBytes = boardWifi.appSlotBytes;
  useEffect(() => {
    let cancelled = false;
    if (!deviceFirmware) { setFwUpdate(null); return; }
    checkForUpdate(deviceFirmware, fwChannel, { slotBytes: fwSlotBytes }).then((r) => { if (!cancelled) setFwUpdate(r); });
    return () => { cancelled = true; };
  }, [deviceFirmware, fwChannel, fwSlotBytes]);

  // ⚠️ A VEHICLE WHOSE BOARD HAS MOVED ON STOPS AT ITS LAST START. Everything below is keyed on the board, not the battery, so
  // unbounded this screen read the other car's rests, parks and log as this vehicle's. Starts strictly by battery: listCranks
  // also takes unassigned ones, which on a board that has moved on could be the other car's.
  const untilS = movedBoard?.lastCrankS ?? null;
  const earlierRef = useRef(summary?.earlierBoards);
  earlierRef.current = summary?.earlierBoards;
  const earlierKey = (summary?.earlierBoards ?? []).map((b) => `${b.deviceId}@${b.untilS}@${b.lastCrankS}`).join('|');
  const load = useCallback(async () => {
    // E46 (spec A.6): a run number for this load; only the newest run sets the history or its state.
    const run = ++historyRun.current.n;
    const stale = () => run !== historyRun.current.n;
    const key = `${deviceId ?? ''}|${summary?.battery?.id ?? ''}`;
    if (!deviceId) { historyRun.current.okKey = key; setHistoryState('ready'); return; }
    if (historyRun.current.okKey !== key) setHistoryState('loading');
    try {
    const batteryCranks = (limit: number) => (untilS != null && summary?.battery
      ? DB.listCranksForBattery(deviceId, summary.battery.id, limit)
      : DB.listCranks(deviceId, limit, summary?.battery?.id ?? null));
    const frozenMarked = await markFrozenTemps(deviceId, await batteryCranks(40));
    // B4.1: marked as fleetHealth marks them (data quality, pre-crank temperature, rest class), so the
    // refusals this screen names are the gate's own. A failed read marks nothing (strict either way).
    let rows: GradedCrank[] = frozenMarked;
    let marksFailed = false;
    try { rows = await markCrankContext(deviceId, frozenMarked); } catch { rows = frozenMarked; marksFailed = true; }
    // E34: the gap to the board's previous crank, from every crank of the board, so a loaded start's R shows here as it
    // does one tap away (crankShown.loaded). Only that mark: the rest class above stays as it was.
    rows = await markStartGaps(deviceId, rows);
    if (stale()) return;
    // B5.4 (D6): an unmarked crank has no dqKinds and would pass every window check; the card fails closed.
    setCranksMarksFailed(marksFailed);
    setCranks(rows);
    const wave = rows.length ? await DB.getWaveform(deviceId, rows[0].seq) : null;
    if (stale()) return;
    setLastWave(wave);
    const startS = summary?.battery ? await DB.attributionStart(summary.battery.id, summary.battery.vehicle_id) : null;
    if (stale()) return;
    setBatteryStartS(startS);
    const ocvRows = await restOcvRows(deviceId, untilS);
    // A park is reported by the read after the start that ends it, so a few minutes past the last start still belong here.
    const readUntilS = untilS == null ? null : untilS + 600;
    const est = readUntilS == null
      ? await DB.latestEstimatorState(deviceId)
      : (await DB.listEstimatorState(deviceId, 0, 100_000)).filter((r) => r.read_at <= readUntilS).sort((a, b) => b.read_at - a.read_at)[0] ?? null;
    const annRows = await DB.listAnnotations(deviceId).catch(() => [] as DqAnnotation[]);
    const calRow = await DB.latestDeviceCalibration(deviceId).catch(() => null);
    let readRowsEst: (ReanchorRead & SocAnchorRead & { reboots: number | null })[] = [];
    let parkReads: ParkRead[] = [];
    try {
      const estAll = (await DB.listEstimatorState(deviceId, 0, 100_000)).filter((r) => readUntilS == null || r.read_at <= readUntilS);
      parkReads = estAll.map((r) => ({ read_at: r.read_at, park_open: r.park_open, park_seconds: r.park_seconds, park_as: r.park_as }));
      readRowsEst = estAll.map((r) => ({
        read_at: r.read_at, last_ocv_epoch: r.last_ocv_epoch, anchor_byte: r.anchor_byte ?? null, flags: r.flags ?? null, firmware: r.firmware ?? null,
        last_ocv_volts: r.last_ocv_volts, last_ocv_temp_c: r.last_ocv_temp_c, last_ocv_rested_s: r.last_ocv_rested_s, reboots: r.reboots,
      }));
    } catch { readRowsEst = []; }
    // The park the newest read describes, on the log's clock, when it is still open (a closed read's park
    // cannot be placed from the read alone: parkedDraw then treats it as unplaced - the refusing side).
    const openPark = est && est.park_open === 1 && est.park_seconds != null && Number.isFinite(est.park_seconds) && est.park_seconds > 0
      ? { fromS: est.read_at - est.park_seconds, toS: est.read_at } : null;
    // B5.4 (D7): a closed park placed by the reads that saw it open (vehicleView.closedParkSpan), checked against
    // its own log rows; an unplaceable one stays unplaced (parkedDraw's refusing side).
    let closedSpan: { fromS: number; toS: number } | null = null;
    let parkLog: ParkTempRow[] | null = null;
    try {
      if (openPark) {
        parkLog = (await DB.listSamples(deviceId, openPark.fromS - FROZEN_LOOK_S, openPark.toS)).map((r) => ({ epoch_s: r.epoch_s, temp_c: r.temp_c, volts: r.volts }));
      } else if (est && est.park_open === 0 && est.park_seconds != null && Number.isFinite(est.park_seconds) && est.park_seconds > 0) {
        // The log over the longest the closed park can reach (it ended by the read), with FROZEN_LOOK_S before it.
        const span = await DB.listSamples(deviceId, est.read_at - est.park_seconds - FROZEN_LOOK_S - CLOSED_PARK_LOG_TOLERANCE_S, est.read_at + CLOSED_PARK_LOG_TOLERANCE_S);
        closedSpan = closedParkSpan(est, parkReads, span, CHARGING_VOLTS);
        const cs = closedSpan;
        parkLog = cs ? span.filter((r) => r.epoch_s >= cs.fromS - FROZEN_LOOK_S && r.epoch_s <= cs.toS)
          .map((r) => ({ epoch_s: r.epoch_s, temp_c: r.temp_c, volts: r.volts })) : null;
      }
    } catch { parkLog = null; closedSpan = null; }
    if (stale()) return;
    // ⚠️ THE ESTIMATOR READ AND EVERYTHING THAT JUDGES ITS PARK LAND IN ONE RENDER (B4.1 review round 3, the
    // B1.6 round 2 rule). setRawState used to run before the annotations, the calibration, the reads and the
    // park's log rows were fetched, so for a render or two parkedDraw judged the new park by the previous
    // (on first load, empty) annotations and calibration - a verdict could flash before 'Not judged'. One
    // synchronous block: React batches these into a single render.
    setRawState(est);
    setAnnotations(annRows);
    setLatestCal(calRow);
    setEstReads(readRowsEst);
    setParkRows(parkLog);
    setClosedPark(closedSpan);
    // ⚠️ THE LAST 24 HOURS, NOT THE LAST REST. currentRest walks BACK to the
    // most recent sample that was still charging, so it needs the drive before
    // the rest to find where the rest begins. Handing it only the quiet
    // samples would put t=0 wherever the query happened to start.
    const loadNowS = untilS ?? Math.floor(Date.now() / 1000);
    // ⚠️ B5.4 (D4) AND E35: THE DAY BEFORE THE NEWEST STORED SAMPLE, back to the drive before it, with the temperature
    // verdict on the readings this screen can quote - read by the one loader the fleet refresh also uses
    // (state/restInputs.ts), so My Vehicles and this screen build the same rest from the same rows.
    const { restRows, boardRows, readRows, invalidAt } = await loadRestInputs(deviceId, { nowS: loadNowS, untilS, ocvRows });
    if (stale()) return;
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
    const earlierBoards = (earlierRef.current ?? []).filter((b) => b.deviceId !== deviceId);
    const since = Math.min(loadNowS - 30 * 86400, ...earlierBoards.map((b) => b.firstCrankS - 86400));
    const rollups = (await DB.listRollups(deviceId, since)).filter((r) => untilS == null || r.hour_s <= untilS);
    // B5.4 (D8): the rollups alone until the raw log below is read (then the recent hours join them).
    let trendHours: TrendPoint[] = rollups.map((r) => ({ t: r.hour_s, v: r.v_avg, lo: r.v_min, hi: r.v_max }));
    let trendRaw = false;
    const hourly = (await DB.listHourlySoc(deviceId, since)).filter((r) => untilS == null || r.hour_s <= untilS);
    if (stale()) return;
    setChartSinceS(since);
    setSocRollups(rollups);
    setHourlySoc(hourly);
    // ⚠️ THE COUNT'S BAND NEEDS THE LOG ITSELF (history.socHistoryHours; B4.2 hand-off). Each row carries the
    // B1.6 verdict on its temperature (only a positive verdict is a measurement: an unreachable verdict refuses
    // every row) and whether a live annotation excludes it for 'charge'. Any failure leaves no summary, so no
    // hour is banded - never a band built on rows nobody judged.
    let histCal: TripCal | null = null;
    try { histCal = offsetCalFrom(await DB.listDeviceCalibration(deviceId), deviceId).cal; } catch { histCal = null; }
    let hoursSummary: SocHour[] | null = null;
    let histInvalid: (epochS: number, tempC: number | null) => boolean = () => true;
    let histClock: ((epochS: number) => number | null) | null = null;
    try {
      const histLog = await DB.listSamples(deviceId, since, loadNowS);
      histClock = restClockFromLog(histLog, CHARGING_VOLTS);
      // ⚠️ B5.4 (D8): THE RAW-LOG WINDOW TOO. Rollups exist only for hours older than the retention (rollupAndPrune,
      // SAMPLE_RETENTION_S, 30 d on every device since E46), so the chart stopped that far back; the newer whole hours are averaged here from the raw log with the
      // rollup's own row rules (terminalTrend.ts).
      const th = terminalTrend(rollups, histLog, { nowS: loadNowS, sinceS: since, annotations: annRows, deviceId });
      trendHours = th.map((h) => ({ t: h.t, v: h.v, lo: h.lo, hi: h.hi }));
      trendRaw = true;
      if (!stale()) setTrendRecent(th.some((h) => h.fromRaw) ? 'raw' : 'none');
      const judge = await tempInvalidAtFor(deviceId, histLog);
      histInvalid = (e, tc) => {
        if (tc == null || !Number.isFinite(tc)) return true;
        try { return judge(e, tc); } catch { return true; }
      };
      const chargeExcluded = exclusionIndex(annRows, deviceId, 'charge');   // excludedAt's answer, indexed once
      hoursSummary = socHistoryHours(histLog.map((r) => ({
        epoch_s: r.epoch_s, volts: r.volts, amps: r.amps, temp_c: r.temp_c,
        tempValid: !histInvalid(r.epoch_s, r.temp_c), excluded: chargeExcluded(r.epoch_s, r.epoch_s),
      })), rollups, { shuntMicroOhm: histCal?.shuntMicroOhm ?? null });
    } catch { hoursSummary = null; histInvalid = () => true; }
    if (stale()) return;
    if (!trendRaw) setTrendRecent('unread');
    setTrend(trendHours);
    // ⚠️ EVERY CRANK ON THIS BATTERY, AND ANCHORS FOR ALL OF THEM. A count
    // cap cut the oldest points - the near-new end wear is judged against -
    // and the store's anchors only cover its newest 40 cranks (historyAnchors).
    const all = await markFrozenTemps(deviceId, await batteryCranks(HISTORY_CRANK_LIMIT));
    // B4.2 hand-off: marked exactly as fleetHealth marks the headline's cranks - the firmware timeline (capture
    // revision, so the line breaks where the capture changed) and EVERY crank record of the device (the rest
    // verdict). A failed read marks nothing beyond the frozen-temperature mark (strict either way).
    let allMarked: GradedCrank[] = all;
    try {
      const timeline = await deviceTimeline(deviceId, Math.floor(Date.now() / 1000));
      const deviceCranks = (await DB.listCranks(deviceId, HISTORY_CRANK_LIMIT)).map((c) => ({ seq: c.seq, epochS: c.epochS }));
      allMarked = await markCrankContext(deviceId, all, { timeline, deviceCranks });
    } catch { allMarked = all; }
    // Readings taken at a stuck temperature are marked too: the charge dots
    // must not be corrected with it (the 10-19 12-hour row on 733a).
    const anchorRows = await markFrozenAnchors(deviceId, (await historyAnchors(deviceId, all,
      (summary?.battery?.chemistry ?? Chemistry.Flooded) as Chemistry, startS)).filter((a) => untilS == null || a.epochS <= untilS));
    if (stale()) return;
    // One synchronous block (the B1.6 round 2 rule): the band's inputs land together.
    setSocHours(hoursSummary);
    setHistoryCal(histCal);
    setHistoryTempInvalidAt(() => histInvalid);
    setHistoryRestClock(() => histClock);
    setHistoryAnchorRows(anchorRows);
    const past: EarlierHistory[] = [];
    let pastFailed = false;
    let pooledCranks: GradedCrank[] = allMarked;
    let pooledAnchors: RestedAnchor[] = anchorRows;
    if (earlierBoards.length) {
      try {
        const e = await earlierBoardsMarked(earlierBoards, Math.max(summary?.battery?.installed_at ?? 0, startS ?? 0));
        pooledCranks = [...allMarked, ...e.cranks].sort((a, b) => ((b.epochS ?? 0) - (a.epochS ?? 0)) || (b.seq - a.seq));
        pooledAnchors = [...anchorRows, ...e.anchors];
      } catch { pastFailed = true; }
    }
    if (stale()) return;
    setPooledAnchorRows(pooledAnchors);
    setHistoryCranks(pooledCranks);
    for (const b of earlierBoards) {
      try { past.push(await loadEarlierHistory(b, Math.floor(Date.now() / 1000))); } catch { pastFailed = true; }
    }
    if (stale()) return;
    setEarlierHistory(past);
    setEarlierHistoryFailed(pastFailed);
    // ⚠️ E45 A3: EVERY BATTERY OF THE VEHICLE, EACH WITH ITS OWN STARTS. The charts above stopped at the current battery's
    // start, so a swap took the old battery's whole record off them (Luke's Camry, 2026-11-16). lib/pastBatteries reads
    // each earlier battery on its own, cut to its span. Not for a vehicle whose board has moved on (its screen stops at
    // that board's last start), and nothing on a failed read: the charts then show the current battery alone and say so.
    let readB: BatteryHistoryRead | null = null;
    let pastBFailed = false;
    if (untilS == null && summary?.battery) {
      try {
        readB = await loadPastBatteries({
          vehicleId: summary.vehicle.id, deviceId, currentBatteryId: summary.battery.id, earlierBoards,
        });
      } catch { readB = null; pastBFailed = true; }
    }
    if (stale()) return;
    setBatteryRead(readB);
    setPastBatteriesFailed(pastBFailed);
    historyRun.current.okKey = key;
    setHistoryState('ready');
    } catch (e) {
      // ⚠️ E46 (spec A.6): A FAILED LOAD IS SAID, AND LOGGED. It used to be `void load()`, which swallowed it: the charts
      // said "not enough history yet" about a vehicle whose history could not be read. A failure after a success keeps
      // the charts (with an amber caption and Try again); only a load that never succeeded replaces them.
      if (stale()) return;
      setHistoryState(historyRun.current.okKey === key ? 'refreshFailed' : 'failed');
      logError(e, { category: 'app', severity: 'warning', code: 'vehicle.history_load_failed', message: "Couldn't load this vehicle's history", deviceId });
    }
  }, [deviceId, summary?.battery?.id, untilS, earlierKey]);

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
  // B4.1 (B3.1 hand-off): every Best carries its qualifier. ⚠️ THE CALIBRATION IS JUDGED AT EACH REST'S OWN
  // TIME (B4.1 review round 2). The board's readings (unbounded) and the stored ones (200 rows) reach back
  // days or weeks before this 24 h log, so one flag from the log's oldest row credited a calibration made
  // after them. Each rest is qualified as calibrated only when the calibration took effect before every input
  // of THAT rest (vehicleView.restsCalibratedPerRest; unknown = not). `restVoltsCal` (the log's oldest row)
  // is for the current rest's curve only, which lies inside the log.
  const restChem = summary?.battery?.chemistry ?? Chemistry.Flooded;
  const restCal = summary?.chargeInputs?.cal ?? null;
  // A reduce, not Math.min(...rows): a spread of the whole log runs into the engine's argument cap on a denser log.
  const oldestRowS = restSamples.length ? restSamples.reduce((m, r) => (r.epoch_s < m ? r.epoch_s : m), Infinity) : null;
  const restVoltsCal = voltsCalibratedAt(restCal, oldestRowS);
  const restCalOn = restCal?.voltsCalibrated === true;
  const restCalAtS = restCal?.voltsCalibratedAtS ?? null;
  // E35: the build the fleet refresh makes for My Vehicles too (domain/shownCharge.ts shownRests), on the rows the
  // one loader read (state/restInputs.ts). The calibrated build only exists once the board reports a voltage
  // calibration (none does today).
  const rests = useMemo(
    () => shownRests({
      log: restSamples, board: boardOcv, stored: ocv, reads: boardReads, tempInvalidAt: judgedInvalidAt,
      chemistry: restChem, cal: { voltsCalibrated: restCalOn, voltsCalibratedAtS: restCalAtS },
    }),
    [restSamples, boardOcv, ocv, boardReads, judgedInvalidAt, restChem, restCalOn, restCalAtS],
  );
  // This battery's own settling (it only raises the bound), for re-qualifying the shown reading with its domain.
  const ownSettling = useMemo(() => observedSettling(rests.flatMap((r) => {
    const x = r.hasLog ? settlingSampleOf(r) : null;
    return x ? [x] : [];
  })), [rests]);
  // OCV-2: the 6-hour projection for each rest in hand, prequential, never crossing a trend boundary. It
  // never headlines: it is a row of the two-ways panel only.
  const projections = useMemo(() => {
    try { return projectionsForRests(rests, { annotations, deviceId: summary?.device?.device_id ?? undefined }); } catch { return null; }
  }, [rests, annotations, summary?.device?.device_id]);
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
    if (!r) return null;
    const i = rests.indexOf(r);
    // Calibrated only when the calibration predates every input of THIS rest, which can be a board reading
    // days older than the log (B4.1 review round 2), never from the log's oldest row.
    return {
      r65: mainReading65(r), ema: restEma(r), proj: projections && i >= 0 ? projections[i] ?? null : null,
      voltsCalibrated: restVoltsCalibrated({ voltsCalibrated: restCalOn, voltsCalibratedAtS: restCalAtS }, r),
    };
  }, [settledRest, newestRest, rests, projections, restCalOn, restCalAtS]);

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
  // ⚠️ THE RATING AS STORED (D16, B3.3 hand-off). This was `?? 600`: an unrated battery's history was
  // graded against an invented 600 CCA while the headline above (fleetHealth) correctly gave no grade.
  const hbCca = hb?.rated_cca ?? null;
  const hbChem = (hb?.chemistry ?? Chemistry.Flooded) as Chemistry;
  const hbBaseline = hb?.baseline_resistance ?? null;
  const hbInstalled = hb?.installed_at ?? null;
  const hbAh = hb?.rated_ah ?? null;
  const hbCcaSource = hb?.rated_cca_source ?? null;
  const hbGroup = hb?.group_size ?? null;
  const hbStandard = hb?.rating_standard ?? null;
  // E45 (d): the learned new-battery reference the headline used (fleetHealth), so a history point is the headline's figure.
  const hbLearned = summary?.learnedReference ?? null;
  // ⚠️ THE SAME SohInput FIELDS AS fleetHealth's computeSoh (B4.2 hand-off): the rating's source, its group's
  // CCA range, the capacity, the device and the rating standard - and B4.4's legacyAssumedRatedCca (the alert
  // input only; it moves no point or band). Without them a history point would not be the headline's figure.
  // The battery's fields as one value, rebuilt only when one of them changes (E45 A3: the input every battery's line is built from).
  const hbChart = useMemo<ChartBattery | null>(() => (hbId ? {
    id: hbId, installed_at: hbInstalled, removed_at: null, chemistry: hbChem, rated_cca: hbCca, rated_ah: hbAh,
    rated_cca_source: hbCcaSource, group_size: hbGroup, rating_standard: hbStandard, baseline_resistance: hbBaseline,
  } : null), [hbId, hbInstalled, hbChem, hbCca, hbAh, hbCcaSource, hbGroup, hbStandard, hbBaseline]);
  // history.batterySohInput: the same fields fleetHealth's computeSoh is given (rating, its source and group range, capacity,
  // chemistry, baseline, install date, device, standard, legacyAssumedRatedCca), built in the one place every battery's is.
  const sohSeries = useMemo(() => {
    if (!hbChart) return [];
    return sohHistory(batterySohInput(hbChart, {
      cranks: historyCranks, restedOcv: pooledAnchorRows, deviceId, chemistry: hbChem, learnedReference: hbLearned,
    }));
  }, [hbChart, hbChem, historyCranks, pooledAnchorRows, deviceId, hbLearned]);
  // ⚠️ E45 A3: EVERY BATTERY, EACH ON ITS OWN (history.ts "Across batteries"). Only when every earlier battery's rows were
  // read: a battery missing from the read would otherwise be drawn as one with nothing to show.
  const spans = useMemo<BatterySpan[]>(() => batteryRead?.spans ?? [], [batteryRead]);
  const pastBatteries = useMemo(() => batteryRead?.past ?? [], [batteryRead]);
  const across = hbChart != null && spans.length > 1 && spans[spans.length - 1].batteryId === hbChart.id
    && spans.every((sp) => sp.batteryId === hbChart.id || pastBatteries.some((p) => p.battery.id === sp.batteryId));
  const pastOf = useCallback((id: string) => pastBatteries.find((p) => p.battery.id === id) ?? null, [pastBatteries]);
  const spanLabel = useCallback((id: string | undefined) => spans.find((sp) => sp.batteryId === id)?.label, [spans]);
  const markers = useMemo(() => (across ? batteryMarkers(spans) : []), [across, spans]);
  const sohAcross = useMemo(() => {
    if (!across || !hbChart) return null;
    return sohAcrossBatteries(spans.map((span) => {
      const p = span.batteryId === hbChart.id ? null : pastOf(span.batteryId);
      return {
        span,
        // ⚠️ E45 B1: EACH BATTERY ON THE REFERENCE IT HAD (A2's learned new-battery reference). The current battery on the
        // headline's own (summary.learnedReference, from fleetHealth); an earlier battery on the one it learned from its
        // own first starts after its own swap (lib/pastBatteries, fleetHealth's arguments), never re-graded on the rated
        // basis once a newer battery is fitted.
        input: p
          ? batterySohInput(p.battery, { cranks: p.cranks, restedOcv: p.anchors, deviceId, learnedReference: p.learned })
          : batterySohInput(hbChart, {
            cranks: historyCranks, restedOcv: pooledAnchorRows, deviceId, chemistry: hbChem, learnedReference: hbLearned,
          }),
      };
    }));
  }, [across, hbChart, spans, pastOf, deviceId, historyCranks, pooledAnchorRows, hbChem, hbLearned]);
  const sohShown = sohAcross?.points ?? sohSeries;
  // The stretches where starts were refused because the temperature was not a measurement (caption marks them).
  const sohGaps = useMemo(() => [
    ...sohTempGaps(historyCranks, hbChem, pooledAnchorRows),
    // E45 A3: each earlier battery's own stretches, on its own chemistry and anchors.
    ...(across ? pastBatteries.flatMap((p) => sohTempGaps(p.cranks, p.battery.chemistry, p.anchors)) : []),
  ].sort((a, b) => a.fromS - b.fromS), [historyCranks, hbChem, pooledAnchorRows, across, pastBatteries]);
  // ⚠️ ONE ZERO FLAG FOR EVERY CURRENT FIGURE ON THIS SCREEN (B4.1 review round 3): the charge inputs, then
  // the newest Config snapshot, then the devices row (which can lag it) - the order the live card and the
  // parked card use (offsetCal below). The history band took devices.zeroed alone, so a stale
  // devices.zeroed = 1 under an unzeroed Config dropped the whole band (socHistory draws none when zeroed).
  const zeroedFlag: boolean = summary?.chargeInputs?.cal?.zeroed
    ?? (latestCal?.zeroed != null ? snapshotZeroed(latestCal) : (summary?.device?.zeroed ?? summary?.movedBoard?.zeroed) === 1);   // a forced zero is not one (socCharge.snapshotZeroed, E38 review 119-1)
  // The band's clock: when the board's count was re-anchored (OCV-6 / SOC-6). Before 0.34.0 every
  // published reading re-anchors (main.cpp setSoc on an OCV-method change); from 0.34.0 the decoded anchor
  // byte decides, and a reading whose read carried OCV_UNANCHORED never counts (vehicleView.reanchorEpochs).
  const reanchorsS = useMemo(() => reanchorEpochs(boardOcv, estReads), [boardOcv, estReads]);
  // B4.2 hand-off: the re-anchors WITH the reading each was anchored on (socAnchorsFrom), so a band can start
  // from that reading's own band, held to reanchorEpochs' era rules and the 'ocv' exclusions as breaks
  // (vehicleView.historyCountAnchors). The temperature verdict is the history log's, fail-closed.
  const historyCalV = summary?.chargeInputs?.cal ?? null;
  const hbFirmware = summary?.device?.firmware ?? null;
  const countAnchors = useMemo(() => {
    const invalid = historyTempInvalidAt ?? (() => true);
    return historyCountAnchors(socAnchorsFrom({
      reads: estReads, readings: boardOcv, firmware: hbFirmware, tempInvalidAt: invalid,
      voltsCalibratedAt: (e) => voltsCalibratedAt(historyCalV, e),
    }), reanchorsS, { annotations, deviceId, restClockS: historyRestClock });
  }, [estReads, boardOcv, hbFirmware, historyTempInvalidAt, historyCalV, reanchorsS, annotations, deviceId, historyRestClock]);
  const rebootSpans = useMemo(() => rebootSpansFrom(estReads), [estReads]);
  const socSeries = useMemo(() => socHistory({
    raw: hourlySoc, rollups: socRollups, anchors: historyAnchorRows, chemistry: hbChem,
    // The window load() read: on a vehicle whose board has moved on, the 30 days before its last start.
    sinceS: chartSinceS ?? (untilS ?? Math.floor(Date.now() / 1000)) - 30 * 86400,
    countAnchors, ...(socHours ? { hours: socHours } : {}), rebootSpans,
    ratedAh: hbAh, ratedCca: hbCca, zeroed: zeroedFlag, cal: historyCal, deviceId,
    voltsCalibratedAt: (e) => voltsCalibratedAt(historyCalV, e), annotations,
  }), [untilS, hourlySoc, socRollups, historyAnchorRows, hbChem, countAnchors, socHours, rebootSpans, hbAh, hbCca, zeroedFlag, historyCal, chartSinceS, deviceId, historyCalV, annotations]);
  const frozenLeftOut = useMemo(() => historyCranks.filter((c) => c.tempFrozen).length
    + (across ? pastBatteries.reduce((n, p) => n + p.cranks.filter((c) => c.tempFrozen).length, 0) : 0), [historyCranks, across, pastBatteries]);
  // The charge and voltage lines are each board's own, joined; every start-based figure is already pooled in historyCranks.
  const socJoined = useMemo(() => (earlierHistory.length ? joinSocHistory(earlierHistory.map((h) => h.soc), socSeries) : socSeries), [earlierHistory, socSeries]);
  // ⚠️ E45 A3: THE BOARD'S COUNT, ONE BATTERY AT A TIME. The same socHistory per battery on the rows of its span
  // (history.socHistoryForSpan): that battery's rating and chemistry, its own resting readings as dots, and a band only
  // from a re-anchor inside its span - the count runs on through a swap from the OLD battery's anchor. An earlier
  // board's series goes to the span(s) it falls in, its caption counts to one of them.
  const socAcross = useMemo(() => {
    if (!across || !hbChart) return null;
    const base = {
      raw: hourlySoc, rollups: socRollups, sinceS: chartSinceS ?? Math.floor(Date.now() / 1000) - 30 * 86400,
      countAnchors, ...(socHours ? { hours: socHours } : {}), rebootSpans, zeroed: zeroedFlag, cal: historyCal, deviceId,
      voltsCalibratedAt: (e: number) => voltsCalibratedAt(historyCalV, e), annotations,
    };
    return socAcrossBatteries(spans.map((span) => {
      const p = span.batteryId === hbChart.id ? null : pastOf(span.batteryId);
      const b: ChartBattery = p?.battery ?? hbChart;
      const own = socHistoryForSpan({
        ...base, anchors: p ? p.dots : historyAnchorRows, chemistry: b.chemistry ?? Chemistry.Flooded, ratedAh: b.rated_ah ?? null, ratedCca: b.rated_cca ?? null,
      }, span);
      const earlier = earlierHistory.flatMap((h) => {
        const home = socHomeSpan(h.soc, spans) === span;
        const c = clipSocHistory(h.soc, span, home);
        return c.counted.length + c.rested.length > 0 || home ? [c] : [];
      });
      return { span, soc: earlier.length ? joinSocHistory(earlier, own) : own };
    }));
  }, [across, hbChart, spans, pastOf, hourlySoc, socRollups, chartSinceS, countAnchors, socHours, rebootSpans, zeroedFlag, historyCal,
    deviceId, historyCalV, annotations, historyAnchorRows, earlierHistory]);
  const socShown = socAcross ?? socJoined;
  const trendShown = useMemo(() => {
    const joined = earlierHistory.length ? joinBoardPoints([...earlierHistory.map((h) => h.terminal), trend]) : trend;
    // E45 A3: the terminal voltage is whatever battery was fitted, so the hourly line breaks at each new battery too.
    if (!markers.length) return joined;
    return breakAtMarkers(joined, markers).map((p) => {
      const sp = spans.find((x) => inSpan(p.t, x));
      return sp ? { ...p, label: sp.label } : p;
    });
  }, [earlierHistory, trend, markers, spans]);
  const resistanceChart = useMemo(() => {
    if (!across || !hbChart) {
      return { ...resistanceChartSeries(resistanceTrendPoints(historyCranks, { chemistry: hbChem, anchors: pooledAnchorRows })), counts: [] as BatteryCount[] };
    }
    // E45 A3: each battery's starts on its own chemistry and anchors, cut to its span and broken at each change.
    return resistanceAcrossBatteries(spans.map((span) => {
      const p = span.batteryId === hbChart.id ? null : pastOf(span.batteryId);
      return {
        span,
        points: p
          ? resistanceTrendPoints(p.cranks, { chemistry: (p.battery.chemistry ?? Chemistry.Flooded) as Chemistry, anchors: p.anchors.filter((a) => inSpan(a.epochS, span)) })
          : resistanceTrendPoints(historyCranks, { chemistry: hbChem, anchors: pooledAnchorRows.filter((a) => inSpan(a.epochS, span)) }),
      };
    }));
  }, [across, hbChart, spans, pastOf, historyCranks, hbChem, pooledAnchorRows]);
  const sohNote = sohAcross ? batteryChartNote(sohAcross.counts, 'health') : '';
  const socNote = socAcross ? batteryChartNote(socAcross.counts, 'charge') : '';
  const rNote = batteryChartNote(resistanceChart.counts, 'resistance');
  const pastNote = pastBatteriesFailed ? "This car's earlier batteries could not be read, so these charts show the current battery only." : '';
  // ⚠️ THE ONE PLACE THE CAR'S TWO MONITORS ARE STILL SAID: for the final report, where a reading came from is the claim.
  const earlierLastS = summary?.earlierBoards?.length ? Math.max(...summary.earlierBoards.map((b) => b.lastCrankS)) : null;
  const earlierNote = earlierLastS != null
    ? ` Readings up to ${new Date(earlierLastS * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' })} came from this car's earlier monitor.` : '';

  if (!summary) {
    // A.9 row 27: say what is probably true, and the way back.
    return (
      <Screen>
        <View style={[contentStyle(L, 'reading'), { paddingTop: space.xl, gap: space.md }]}>
          <Body dim>This vehicle isn&apos;t on this device. It may have been archived.</Body>
          <Button label="Back to My vehicles" variant="secondary" fullWidth={false} onPress={() => router.replace('/')} />
        </View>
      </Screen>
    );
  }

  const { vehicle, battery, soh, device } = summary;
  // E45 (b): a count anchored before the current battery was installed is never this screen's (the gauge, the methods
  // panel's phone row) - live or from the summary.
  const socState = socStateForBattery(isLive ? liveSoc : summary.socState, summary.chargeFromS ?? null);
  // ⚠️ displaySoh, NOT soh.soh. computeSoh returns `soh: NaN` alongside
  // `band: 'unknown'` for insufficient data, so the raw value is never shown.
  // B4.1 (SOH-8, TEM-6(2)): the headline is its Qualified figure, and the
  // colour and label come from its FULL interval (theme.ts), never its point.
  const hq = displaySoh(soh) != null ? soh?.q ?? null : null;
  const hv = gaugeView(hq);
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
  // E46 (spec B.3a): one clock for the whole render. useNowS() (clockS) re-renders the screen each minute and on resume;
  // the render reads the clock once, here, and every component below gets it as a prop and reads none itself.
  const nowS = Math.max(clockS, Math.floor(Date.now() / 1000));
  // The history card's clock moves once a minute, so a telemetry frame never breaks its memo.
  const nowMinS = Math.floor(nowS / 60) * 60;
  const newestRow = restSamples.length ? restSamples[restSamples.length - 1] : summary.lastSample;
  // ⚠️ E35: THE SAME FIGURE MY VEHICLES SHOWS, FROM THE SAME FUNCTION ON THE SAME SUMMARY (domain/shownCharge.ts
  // chargeFigureArgs). The card read its last rest from a different day of the log and said "no reading yet" beside
  // this screen's "100 %, last rest, 21 h ago" (Luke v2.2, 2026-11-11). The rested reading is the summary's: fleetCharge
  // builds it with this screen's own loader and rests (state/restInputs.ts loadShownLastRest) - the last settled rest,
  // else the stored fallback, WITH its temperature verdict (plan B1.6), restedS, drivenSince and its data-quality
  // exclusion (B5.5, NEW-1) - and every refresh of the fleet reloads this screen. chargeFigure and the methods panel
  // below both read this one object, so neither can convert a stuck temperature the other refuses (B1.6 review
  // round 2). Live, the frame, the board's live count and the engine watch are laid over it (only when it is this
  // vehicle's board, B3.2 review round 5); a vehicle whose board has moved on has no reading and no rest.
  const ci = summary.chargeInputs ?? null;
  const live = isLive ? {
    socState,
    reading: telemetry && telemetry.volts != null ? { epochS: nowS, volts: telemetry.volts, amps: telemetry.amps, tempC: telemetry.tempC } : null,
    board: withLiveBoardSoc(ci?.board, telemetry?.soc ?? null, nowS),
    engine: liveEngineWatch(deviceId),
  } : null;
  const chargeArgs = chargeFigureArgs(summary, nowS, live);
  const charge = chargeFigure(chargeArgs);
  const chargeReading = chargeArgs.reading ?? null;
  const chargeCal = chargeArgs.cal ?? null;
  const boardIn = chargeArgs.board ?? null;
  // Is the board's temperature a measurement right now? The live gate (fleet summary: TEMP_STUCK, an open
  // temperature annotation or frozen run) and the counter's own state (a frame with no temperature, the persisted
  // "since") - the gate chargeFigureArgs puts on the reading.
  const liveTempOk = summary?.tempValid !== false && socState?.tempValid !== false;
  const restedForDisplay = movedBoard ? null : chargeArgs.lastRest ?? null;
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
  const pv = prov?.q ? gaugeView(prov.q) : null;
  // B4.1 review: the health figure that is SHOWN - the headline's, else a provisional one with its own
  // Qualified - carries its tier pill and range on this screen as on the fleet card. Since B5.3 a
  // 'rested-few' provisional has one too (one start's resistance scatter, capped Rough by 'few-starts').
  // A provisional with no Qualified (a zero-width band is withheld) still SAYS it has no tier
  // (untieredProvisionalLine).
  const shownHv = hq ? hv : pv;
  const healthReason = shownHv ? tierReasonLine(shownHv, [prov?.reason, soh?.caption]) : null;
  // ⚠️ PR #118 REVIEW 118-2: WITH NO FIGURE ON THE DIAL, SAY WHY. "no health figure yet" alone said nothing once the
  // Corolla lost its provisional figure (both starts 'loaded-no-anchor'). The gate's verdict on each start the health
  // figure saw - its headline window (to the board's last start when it has moved on, as the store grades it), the
  // store's own anchors - and nothing when this screen's set is not the figure's (noHealthFigureLine checks the count).
  const noHealthLine = !hq && !prov && soh != null && soh.cranksSeen > 0 && soh.cranksUsable === 0
    ? noHealthFigureLine(headlineWindow(historyCranks.length ? historyCranks : cranks, untilS ?? nowS)
      .map((c) => measurementRefusal(c, chem, restedAnchorBefore(restedOcv, c.epochS))), soh.cranksSeen)
    : null;
  // The health number on the dial, and whether it is an early one: provisional, or a withheld qualifier shown anyway
  // as its wide range (gaugeView's wideRangeFigure). Its plain-English line says "(early estimate)" then.
  const healthShown01 = hq ? hv.value01 : prov ? (pv ? pv.value01 : prov.soh) : null;
  const healthEarly = !!prov || (hq != null && hv.tier === 'withheld');
  // E24: what the dial PRINTS, and the colour and words follow it (shownFraction): 46.3 % prints "45%".
  const healthShownText = plainFigure(hq ? hv.label : prov ? (pv ? pv.label : `${Math.round(prov.soh * 100)}%`) : '—');
  const healthPrinted01 = shownFraction(healthShownText, healthShown01);
  // B4.1 (PRE-3): the charge gauge shows the qualifier's own text, band and tier; '—' when withheld, and Details gives the reason and
  // what would unlock it when withheld. The board's count names its anchor kind and age.
  const cgv = gaugeView(charge.q);
  // B5.4: "Fix or replace the temperature sensor" only when the sensor is the cause; a data-quality window (the
  // Falcon's interleaved streams) gets its own remedy (vehicleView.unlocksForTempCause).
  const chargeTempCause = tempInvalidCause({
    stuck: stuckByBoard || stuckByLog, annotations, deviceId, atS: chargeReading?.epochS ?? null,
  });
  const chargeUnlocks = unlocksForTempCause(cgv.unlocks, chargeTempCause, CAP_TEXT['temperature-invalid'].remedy);
  // E40: an older rest is on the dial because the newer one gives no number; what would give the newer one a number.
  const newerRestUnlocks = unlocksForTempCause(topUnlocks(charge.newerRestUnlocks ?? []), chargeTempCause, CAP_TEXT['temperature-invalid'].remedy);
  const chargeDetailText = chargeDetail(charge, boardIn, nowS);
  // E35/E40: the line under the number, as My Vehicles prints it (a figure past the Rough bar with its range beside it).
  const chargeHint = chargeClosedHint(cgv, charge, !!movedBoard);
  const chargeShown01 = shownFraction(plainFigure(cgv.label), cgv.value01);
  const chargeWordsText = chargeWords(chargeShown01, !!wideFigureRange(cgv));
  // Why a shown charge figure has its tier (plan B4.1's q.reason, in Details since 2026-11-04), unless the detail says it.
  const chargeReason = tierReasonLine(cgv, [chargeDetailText, charge.label]);
  // B3.1 hand-off: the current rest's points judged by the same temperature verdict as the rests above,
  // and whether its engine stop was seen (the hint below counts from the log's first row when it was not).
  const restCurve = currentRest(restSamples, CHARGING_VOLTS, judgedInvalidAt);
  const restStop = currentRestStop(restSamples);
  const restedMin = restCurve.length ? restCurve[restCurve.length - 1].t : 0;
  // ⚠️ B5.5 (NEW-1): THE OCV PANEL'S REST UNDER THE SAME RULE AS THE RESTING CARD, AND 'ongoing' ONLY WHILE IT IS.
  // The panel printed the Falcon's CDR 12.272 V and measured-12 h 12.161 / 12.156 V from a rest inside the windows
  // the card withholds it for, "from 15.0 h of rest so far" for a rest whose log ended 23 days before. Its span is
  // the curve itself (t is minutes from restStop.startS); it is still in progress only while its last point is as
  // fresh as a current log (LOG_GAP_S, as terminalNow). Not ongoing only ever adds a refusal (ocvEstimates).
  const restCurveLastS = restStop && restCurve.length ? restStop.startS + restedMin * 60 : null;
  const restCurveOngoing = restCurveLastS != null && nowS - restCurveLastS <= LOG_GAP_S;
  const restCurveExcluded = restStop && restCurveLastS != null
    ? restOcvExclusion(annotations, deviceId, restCurveLastS, restCurveLastS - restStop.startS, null) : null;
  // OCV-1, 0-65 min: a rest that has not reached 65 minutes has no reading yet (buildRests gives none before
  // the CDR's windows end), so the card says what the terminal reads NOW - its 10-minute average - and that
  // it is settling, with no percentage. Only while the log is current (the newest row within LOG_GAP_S).
  const terminalNow = (() => {
    if (!restStop) return null;
    const rows = restStop.asc.slice(restStop.startIdx);
    const lastRow = rows[rows.length - 1];
    if (!lastRow || nowS - lastRow.epoch_s > LOG_GAP_S || nowS - restStop.startS >= OCV_ROUGH_FROM_S) return null;
    const segs = ocvEma(rows.map((r) => ({ epochS: r.epoch_s, volts: r.volts, amps: r.amps ?? 0 })));
    const seg = segs[segs.length - 1];
    const pt = seg?.points[seg.points.length - 1];
    if (!pt) return null;
    return restCard({
      kind: 'settling', volts: pt.volts, clockS: nowS - restStop.startS, ongoing: true,
      stopObserved: restStop.stopObserved, voltsQ: null, socQ: null,
    });
  })();
  // The board's calibration for every current figure (TEM-5): the snapshot fleetCharge built, with the zero
  // temperature, itc and shunt check from the newest Config snapshot. A zeroed board whose zero temperature
  // is not known is banded as unzeroed (bands.ts), and an unknown calibration as none at all.
  const offsetCal: OffsetCal = {
    ...(ci?.cal ?? {}),
    deviceId: deviceId,
    // The newest Config snapshot before the devices row, which can lag it (B4.1 review round 2): the same
    // order the live caveat uses, so the band, the caveat and the Ah precision agree.
    zeroed: zeroedFlag,
    // A forced zero is said as it was (bands.FORCED_ZERO_HEAD, E38 review 119-1): the fleet's calibration says so, else the newest snapshot.
    ...((ci?.cal ? ci.cal.zeroForced === true : snapshotZeroForced(latestCal)) ? { zeroForced: true } : {}),
    zeroTempC: latestCal?.zero_temp_c ?? ci?.cal?.zeroTempC ?? null,
    itcCountsPerC: latestCal?.itc_counts_per_c ?? null,
    shuntVerified: latestCal?.shunt_verified === 1,
    shuntMicroOhm: ci?.cal?.shuntMicroOhm ?? latestCal?.shunt_micro_ohm ?? null,
  };
  // When the current calibration was taken (Config calibratedAt), or the latest a zero can have taken
  // effect: a park that began before it is never judged (parkedDraw step 3b). The later of the two.
  const calibratedAtS = Math.max(
    latestCal?.calibrated_at != null && latestCal.calibrated_at > 0 ? latestCal.calibrated_at : 0,
    ci?.cal?.zeroedAtS != null && Number.isFinite(ci.cal.zeroedAtS) ? ci.cal.zeroedAtS : 0,
  ) || null;
  // The live temperature through the B1.6 gate (summary.tempValid: TEMP_STUCK, an open temperature
  // annotation, an open frozen run), never telemetry.tempC alone; not judged is not valid.
  const liveTempC = isLive && telemetry && summary.tempValid === true && socState?.tempValid !== false
    && telemetry.tempC != null && Number.isFinite(telemetry.tempC) ? telemetry.tempC : null;
  // TEM-5: the one parked-draw definition, on the board's park accumulator.
  const openPark = rawState && rawState.park_open === 1 && rawState.park_seconds != null && rawState.park_seconds > 0
    ? { fromS: rawState.read_at - rawState.park_seconds, toS: rawState.read_at } : null;
  // B5.4 (D7): a closed park with its span when the reads place it, so it is judged on its own time.
  const parkSpan = openPark ?? (rawState && rawState.park_open === 0 ? closedPark : null);
  const parked = parkedDraw({
    parkRestAs: rawState?.park_rest_as ?? null,
    parkRestSeconds: rawState?.park_rest_seconds ?? null,
    parkRestIsNet: rawState?.park_rest_net == null ? null : rawState.park_rest_net === 1,
    cal: offsetCal,
    park: parkSpan,
    parkTempRows: parkSpan ? parkRows : null,
    annotations,
    calibratedAt: calibratedAtS,
    ratedAh: battery?.rated_ah ?? null,
  });
  // SOH-3 Phase A: what the board's own jump check can and cannot say. The SAMPLES_LOST run is walked over
  // every crank on this battery (the history list, newest first), so the start it names is where the run
  // began, not the oldest of the newest 40 (B4.1 review round 4: 733a's run is 82 starts long, from #14).
  // Until the history list loads only the newest 40 are held, and the card says so instead of naming one.
  const rinJump = rinJumpCard({
    firmware: device?.firmware ?? null, rawFlags: rawState?.flags ?? null,
    liveFlags: isLive && telemetry ? telemetry.flags : null,
    // This board's starts only: the card names one by its seq, and it is about this board's firmware.
    cranks: historyCranks.length ? historyCranks.filter((c) => c.seq < POOLED_SEQ_STEP && !isPooledFromEarlierBoard(c)) : cranks,
    partial: historyCranks.length ? historyCranks.length >= HISTORY_CRANK_LIMIT : cranks.length >= CRANK_LIST_N,
  });
  // SOH-6 / SOH-8: the headline's own starts (their temperatures), its as-of date, and why it is stale.
  const hSub = headlineSubset(soh);
  // Looked up among every crank of this battery the screen holds (the history list), then the newest 40;
  // with any of the headline's starts missing there is no caption rather than one over part of the set.
  const crankBySeq = (sq: number) => historyCranks.find((c) => c.seq === sq) ?? cranks.find((c) => c.seq === sq) ?? null;
  const headlineTemps = hSub ? hSub.seqs.map((sq) => crankBySeq(sq)?.tempC ?? null) : [];
  const tempCaption = hSub && hSub.seqs.every((sq) => crankBySeq(sq) != null)
    ? healthTempCaption(headlineTemps, deviceId) : null;
  // The refusals are judged on the screen's newest CRANK_LIST_N cranks (marked with their data quality and
  // rest class, as the gate sees them). When those do not reach back to the headline's newest start, older
  // newer-than-headline starts exist that were not judged here, so every count is "at least" (B4.1 review).
  // Not on a vehicle whose board has moved on: it cannot have a new start, so this would warn for ever about nothing.
  const staleLine = !movedBoard && soh?.asOfEpochS != null
    ? staleHealthLine(soh.asOfEpochS, cranks
      .filter((c) => c.epochS != null && c.epochS > (soh.asOfEpochS as number))
      .map((c) => ({ refusal: measurementRefusal(c, chem, restedAnchorBefore(restedOcv, c.epochS)) })), nowS, {
      partial: cranks.length >= CRANK_LIST_N && (cranks[cranks.length - 1]?.epochS ?? 0) > soh.asOfEpochS,
    })
    : null;
  // SOH-11: the projected-life card from the wear trend.
  const wear = wearCard(summary.wear ?? null, soh?.band ?? null);
  // ⚠️ THE HEALTH EVIDENCE WARNINGS, WORKED OUT ONCE FOR THE TWO CLOSED ROWS THAT CARRY THEM: the Health evidence
  // row, and the Technical details group it sits in since Chris's 2026-11-05 redesign. At the threshold, no new
  // start, a factor marked for checking - each was on the default view until a row closed over it.
  const watchFactor = soh?.factors.find((f) => factorMark(f).tone === 'watch');
  const healthWarnings = [
    wear?.atLine ? wear.heading : null,
    staleLine,
    watchFactor?.label != null ? `${watchFactor.label}: check` : null,
  ].filter((w): w is string => !!w);
  const healthWarned = !!(wear?.atLine || staleLine || soh?.factors.some((f) => factorMark(f).tone === 'watch'));
  // Oldest-first so a decline reads left to right, and only settled readings -
  // a half-hour reading sits high and would look like a recovery.
  // ⚠️ MEASUREMENT-GRADE CRANKS ONLY. isMeasurementGrade exists because a crank
  // taken cold, or on a half-flat battery, measures those conditions rather
  // than the battery's health - feeding one into the comparison would put a
  // seasonal artefact next to a real number under a heading about accuracy.
  // R3: qualified anchors exclude early predictions and previous batteries, so
  // the gate can use the last TRUE rest before each crank rather than that
  // crank's own vRest (read with the key on, 140-200 mV low on a morning start).
  // C4 / SOH-5: the whole anchor (its clock and temperature verdict), as the gate itself takes it.
  const gradeCranks = cranks.filter((c) => isMeasurementGrade(c, chem, restedAnchorBefore(restedOcv, c.epochS)));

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
  // (The SoH panel takes the crank itself: sohMethods voids its normalised rows for a stuck or annotated
  // temperature - frozenTemp.ts, TEM-1 - so the screen no longer derives a temperature for it.)
  // B4.1 review: the temperature panel treats a crank whose temperature is stuck OR covered by a
  // temperature-purpose annotation as having none, as sohMethods does (methodsSoh.ts).
  const lastCrankTempVoid = crankTempVoid(lastMeasurableCrank);
  const comparisonRefusal = lastMeasurableCrank
    ? measurementRefusal(lastMeasurableCrank, chem, restedAnchorBefore(restedOcv, lastMeasurableCrank.epochS))
    : null;

  // C4 / SOH-11: the screen's own per-crank slope and its months-remaining gate are gone. The end-of-life
  // row and the projected-life card read the wear trend fleetHealth fitted (summary.wear), whose qualifier
  // decides whether any months are shown.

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
  const staleSync = staleSyncLine(summary?.syncHealth, nowS, summary?.lastSample?.epoch_s ?? null);
  // A board holding starts this phone has not downloaded offers the download: that stays in view, not behind a tap.
  const crankingOpen = isOpen('cranking') || (!lastCrank && isLive && (telemetry?.crankCount ?? 0) > 0);
  const cacheLine = fleetCacheLine({ fleetCachedAt, fleetRefreshError }, Date.now());
  const shownRest = settledRest ?? newestRest;
  // Not on a vehicle whose board has moved on: there is no "now" there, and the board has parked elsewhere since.
  const settlingNow = !movedBoard && newestRest && shownRest && newestRest.rest.id !== shownRest.rest.id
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
            // ⚠️ THE BOARD ON THIS VEHICLE, NEVER deviceId: on a vehicle whose board has moved on that is a board on another car,
            // and connect.tsx retires what it is handed. Nothing brings a retired board back.
            params: { vehicleId: vehicle.id, replacing: device?.device_id ?? '' },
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

  // ---------------- E46: what the hero, the rows and the live block show ----------------
  // ⚠️ THE STATUS FROM THE FIGURES THIS SCREEN PRINTS (spec A.7): the live charge when this device holds the link, so the
  // status is never softer than the dial beneath it. The same derivation as the fleet card (statusInputFor).
  const hLabel = healthLabel(hq);
  // ⚠️ A LIVE FRAME IS A READING. Samples are written only at a board sync, so on a car not synced for a day the stored
  // newest reading is old while the monitor streams: the status said "No recent readings · Last data 2 days ago" beside
  // a "Live" chip. While this device holds the link, the frame's receipt stamp is the newest reading, for the status and
  // for "Updated" alike (lastUpdatedAt reads only its epoch_s). ⚠️ ONLY A FRAME WITH A VOLTAGE: a board whose ADC does not
  // answer streams frames that measure nothing, and they must not make old data current. The rule is
  // syncHealth.liveReadingS, which My Vehicles uses too (E46 QA-D).
  const liveS = isLive ? liveReadingS(telemetry) : null;
  const freshSummary = liveS != null && Number.isFinite(liveS) && liveS > (summary.lastSample?.epoch_s ?? -Infinity)
    ? {
      ...summary,
      lastSample: {
        epoch_s: liveS, volts: telemetry!.volts!, amps: telemetry!.amps ?? Number.NaN, temp_c: liveTempC, soc: null,
      },
    }
    : summary;
  // The same "Updated" as the fleet card (lastUpdatedAt: the newest data here, from whichever phone took it), in the one
  // relative format (fmtAgo, spec B.4), so it reads the same number as "Why this status" below it.
  const updatedAtS = lastUpdatedAt(freshSummary, nowS);
  const updatedText = updatedAtS != null ? `Updated ${fmtAgo(updatedAtS, nowS)}` : null;
  const status = batteryStatus(statusInputFor(t, freshSummary, {
    nowS, alerts, alertsCheckedAtS: alertsCheckedAt != null ? Math.floor(alertsCheckedAt / 1000) : null,
    charge, rinRise: rinJump?.state === 'rise',
  }));
  const noteText = status.note ? alertHeadline(status.note, vehicle.name) : null;
  // A.9 row 12a: chargeClosedHint's no-number words at Glance; the domain string stays the status's input.
  const chargeHintText = chargeHintWords(chargeHint);
  const chargePrinted = plainFigure(cgv.label);
  const chargeA11y = ['State of charge', cgv.value01 == null ? 'no number yet' : chargePrinted.replace(/\s*%/g, ' percent'),
    chargeWordsText?.toLowerCase(), chargeHintText].filter(Boolean).join(', ');
  // ⚠️ ONE PLAIN LINE UNDER THE HEALTH DIAL, ONLY IN ITS CONDITIONS (spec A.8.2, A.9 rows 11-13): "No health reading yet"
  // only with no figure and no provisional, or a wide figure would print a number beside it.
  const healthPlain = prov ? 'Early estimate'
    : hq && hv.value01 == null ? 'No number yet'
      : !hq ? (soh?.cranksSeen ? 'No health reading yet' : 'Needs a few engine starts') : null;
  // A.9 row 14: the Glance form; noHealthFigureLine itself is in "How sure is this?", verbatim.
  const seenStarts = soh?.cranksSeen ?? 0;
  const healthWhy = noHealthLine ? `${seenStarts} engine start${seenStarts === 1 ? '' : 's'} so far; none could be measured yet` : null;
  // ⚠️ NEVER "Healthy" UNLESS THE LABEL IS Good (spec A.7): the words follow the interval, in the pill's own colour.
  // No estimate at all (no figure, no provisional): no words, as before - the plain line already says why.
  // A new battery graded on its rating says what its status line says: check the label, never "Wearing".
  const healthWords = hq || prov
    ? (newBatteryOnRating(summary, nowS) ? newBatteryDialWords : healthDialWords)(hLabel, healthPrinted01, healthEarly) : null;
  const healthA11y = ['State of health', healthShownText === '—' ? 'no number yet' : healthShownText.replace(/\s*%/g, ' percent'),
    healthWords?.toLowerCase()].filter(Boolean).join(', ');

  // The connection row (spec A.8.2): lastError is said in plain words; the row itself is never pressable.
  // ⚠️ THE MONITOR'S LABEL, NEVER ITS HARDWARE ID: a monitor nobody named has no label, and "Live from {12 hex digits}"
  // was the first line a visitor read. Without a label the row says "Live from the monitor"; the ID is under Technical
  // details > For testers > Monitor ID.
  const connInput = {
    isLive, phase: connection.phase, reconnecting, hasMonitor: !!device, lastError,
    monitorLabel: device?.label ?? null,
  };
  /** Resolves to whether the attempt failed (the connection row says "Couldn't connect" only about its own). */
  const onConnect = (): Promise<boolean> | void => {
    // ⚠️ RECONNECT, do not re-pair. This used to push straight to the scan screen, so a banner that names the paired
    // monitor sent you to a generic device list to find it again. The peripheral id is already stored, so use it.
    if (device?.peripheral_id) {
      return connectTo({
        id: device.peripheral_id,
        deviceId: device.device_id,
        name: device.label ?? device.device_id,
        rssi: null,
        kind: (device.transport as 'ble' | 'sim' | 'wifi') ?? 'ble',
      }, vehicle.id).then(() => false, () => true); // connectTo puts the reason in lastError; the connection row says it.
    }
    router.push({ pathname: '/connect', params: { vehicleId: vehicle.id } });
    return undefined;
  };
  const onConnectionAction = (a: 'stop' | 'open-settings' | 'try-again' | 'connect' | 'add-monitor'): Promise<boolean> | void => {
    if (a === 'connect' || a === 'try-again') return onConnect();
    if (a === 'stop') stopReconnecting();
    else if (a === 'open-settings') void openAppSettings();
    else router.push({ pathname: '/connect', params: { vehicleId: vehicle.id } });
    return undefined;
  };

  // Last start (spec A.8.2): the one verdict precedence (startVerdict), so a NO_START start is never "Normal". The figure
  // and its words stay exactly today's ("dipped to"); a partly recorded record's lowest voltage is not the start's dip.
  const lastVerdict = lastCrank ? startVerdict(lastCrank, lastWave) : null;
  const lastWhen = lastCrank?.epochS ? clock(lastCrank.epochS) : null;
  const lastNoDip = lastCrank ? notAStart(lastCrank) || partlyRecorded(lastCrank) : false;
  // ⚠️ A PARTLY RECORDED START THE ENGINE NEVER CAUGHT SAYS BOTH (startVerdict's alsoNoStart), in red: the engine-start
  // screen keeps a red "No start" beside "Partly recorded", and once its critical alert is acknowledged this row is the
  // only place on the default view that says the engine did not catch.
  const lastStartSummary = !lastCrank ? 'No starts recorded yet'
    : [lastVerdict?.word, lastVerdict?.alsoNoStart ? 'No start' : null, lastWhen,
      lastNoDip ? null : `dipped to ${lastCrank.vMin.toFixed(2)} V`].filter(Boolean).join(' · ');
  const lastStartColor = lastVerdict?.alsoNoStart ? t.badText
    : lastVerdict && lastVerdict.tone !== 'good' && lastVerdict.tone !== 'neutral' ? toneText(t, lastVerdict.tone) : undefined;

  // Parked current (spec A.8.2 table): the pill's words; the figure and its ± are inside the open card, unchanged.
  const parkedView = parkedCard(parked);
  const parkedSummaryText = parkedView.pill ? parkedWords(parkedView.pill.label as Parameters<typeof parkedWords>[0]) : 'Not judged';
  const parkedColor = parkedView.pill?.band === 'high' ? t.badText : parkedView.pill?.band === 'elevated' ? t.watchText : undefined;

  // ⚠️ TECHNICAL DETAILS STILL SAYS THE BAD NEWS WHEN CLOSED (spec A.8.2): the wear heading verbatim when the battery may
  // be at the line (it must not hide behind a generic word), else how many health-evidence items to review.
  const watchFactorCount = soh?.factors.filter((f) => factorMark(f).tone === 'watch').length ?? 0;
  const evidenceItems = (staleLine ? 1 : 0) + watchFactorCount;
  const technicalSummary = wear?.atLine ? wear.heading
    : evidenceItems > 0 ? `Health evidence: ${evidenceItems} item${evidenceItems === 1 ? '' : 's'} to review`
      : 'Resting voltage, health evidence, charts, method';
  // Technical details' charts: full width at expanded, less the group's inset (902 at 1032, 308 at 390).
  const techChartW = L.innerWidth('dashboard', 1, techInset);

  /* ---------------- "How sure is this?" (Explain): today's Details content, unchanged, in two groups ---------------- */
  // Prose is capped at MEASURE at every width (spec A.8.2, A.3.1): below heroRow a group would otherwise run 656-798 pt.
  const chargeGroup = (
    <View testID="vehicle-gauge-details-charge" style={{ flex: L.heroRow ? 1 : undefined, minWidth: 0, maxWidth: MEASURE }}>
      <Row style={{ justifyContent: 'space-between' }}>
        <Text style={[T.label, { color: t.text }]}>State of charge</Text>
        <Pill label={TIER_LABEL[cgv.tier]} color={tierColor(t, cgv.tier)} />
      </Row>
      {cgv.range ? <Caption style={{ marginTop: 2 }}>{`Range ${cgv.range}`}</Caption> : null}
      <Caption style={{ marginTop: 2 }}>{movedBoard ? movedBoardText(movedBoard) : charge.label}</Caption>
      {movedBoard ? null : <Caption style={{ marginTop: 2 }}>{chargeDetailText}</Caption>}
      {/* E40: an older rest is on the dial because the newer one gives no number; why, as on My Vehicles. */}
      {!movedBoard && charge.newerRest ? <Caption testID="gauge-charge-newer-rest" style={{ marginTop: 2 }}>{charge.newerRest}</Caption> : null}
      {!movedBoard && charge.newerRest && newerRestUnlocks.length ? (
        <Caption style={{ marginTop: 2, color: t.text }}>{`To improve: ${newerRestUnlocks.join(' ')}`}</Caption>
      ) : null}
      {movedBoard ? null : (
        <Caption style={{ marginTop: 2, color: cgv.tier === 'withheld' ? t.watchText : t.textFaint }}>
          {cgv.tierSentence}
        </Caption>
      )}
      {chargeReason ? <Caption style={{ marginTop: 2, color: t.textFaint }}>{chargeReason}</Caption> : null}
      {!movedBoard && cgv.tier === 'withheld' && chargeUnlocks.length ? (
        <Caption style={{ marginTop: 2, color: t.text }}>{`To improve: ${chargeUnlocks.join(' ')}`}</Caption>
      ) : null}
    </View>
  );
  const healthGroup = (
    <View testID="vehicle-gauge-details-health" style={{ flex: L.heroRow ? 1 : undefined, minWidth: 0, maxWidth: MEASURE }}>
      <Row style={{ justifyContent: 'space-between' }}>
        <Text style={[T.label, { color: t.text }]}>State of health</Text>
        {shownHv ? <Pill label={TIER_LABEL[shownHv.tier]} color={tierColor(t, shownHv.tier)} /> : null}
      </Row>
      {/* The exact label (the hero carries its plain words; E21: never a health range here). */}
      {hq && hLabel !== 'Unknown' ? <Caption testID="gauge-health-label" style={{ marginTop: 2, color: t.text }}>{hLabel}</Caption> : null}
      {prov ? <Caption style={{ marginTop: 2, color: t.text }}>Provisional</Caption> : null}
      <Caption style={{ marginTop: 2 }}>
        {prov ? prov.reason
          : hq ? [headlineCcaRangeText(soh), soh?.caption].filter(Boolean).join(' · ') || hv.tierSentence
            : soh?.cranksSeen ? 'No health reading yet' : 'Needs a few engine starts'}
      </Caption>
      {shownHv && shownHv.tier === 'withheld' ? (
        <Caption style={{ marginTop: 2, color: t.watchText }}>{shownHv.tierSentence}</Caption>
      ) : healthReason ? (
        <Caption style={{ marginTop: 2, color: t.textFaint }}>{healthReason}</Caption>
      ) : null}
      {/* A.9 row 15: moved here from under the dial, verbatim. */}
      {untieredProvisionalLine(prov) ? (
        <Caption style={{ marginTop: 2, color: t.watchText }}>{`Provisional, ${untieredProvisionalLine(prov)}.`}</Caption>
      ) : null}
      {/* A.9 row 14: the sentence itself, verbatim (the dial carries its Glance form). */}
      {noHealthLine ? <Caption testID="gauge-health-why-detail" style={{ marginTop: 2 }}>{noHealthLine}</Caption> : null}
    </View>
  );
  const gaugeDetails = (
    <View testID="vehicle-gauge-details" style={{ marginTop: space.sm, gap: space.md }}>
      <View style={L.heroRow ? { flexDirection: 'row', alignItems: 'flex-start', gap: L.gap } : { gap: space.md }}>
        {chargeGroup}
        {healthGroup}
      </View>
      {/* Why this status (spec A.7): the inputs that decided it, in plain words. */}
      <View testID="vehicle-status-why" style={{ maxWidth: MEASURE }}>
        <Text style={[T.label, { color: t.text }]}>Why this status</Text>
        {status.why.map((w, i) => <Caption key={i} style={{ marginTop: 2 }}>{w}</Caption>)}
        {reconnecting && !isLive && reconnectAttempts > 0 ? (
          <Caption style={{ marginTop: 2 }}>{`Looking for the monitor: attempt ${reconnectAttempts + 1}`}</Caption>
        ) : null}
      </View>
      {/* Charge vs health is the single most confused pair in this domain,
          so the distinction is stated here rather than assumed. */}
      <View style={{ padding: space.md, backgroundColor: t.surfaceAlt, borderRadius: radius.md, maxWidth: MEASURE }}>
        <Text style={[T.caption, { color: t.textDim }]}>
          <Text style={{ fontWeight: '700', color: t.textDim }}>State of charge</Text> is how full the battery is right now — it goes back up when you drive.{'  '}
          <Text style={{ fontWeight: '700', color: t.textDim }}>State of health</Text> is read from internal resistance: 100 % at a new battery&apos;s, 0 % at twice that — it only goes down.
        </Text>
      </View>

      {/* ⚠️ SOH-3 PHASE A: "NO SHARP RISE" ONLY WHEN THE CHECK RAN. A clear
          bit is not a clean result while the board's own health gate has
          admitted no start since it restarted (TFlag.SOH_VALID clear): on
          733a every start since #14 carries SAMPLES_LOST, which the board's
          gate refuses, so its jump check has not run at all. */}
      {rinJump && rinJump.state !== 'rise' ? (
        <View style={{ maxWidth: MEASURE }}>
          <Row style={{ justifyContent: 'space-between' }}>
            <Text style={[T.label, { color: t.text }]}>Resistance-jump check</Text>
            <Pill label={rinJump.state === 'none-reported' ? 'Checked' : 'Not evaluated'} color={rinJump.state === 'none-reported' ? t.good : t.unknown} />
          </Row>
          <Caption style={{ marginTop: space.xs }}>{rinJump.text}</Caption>
        </View>
      ) : null}
    </View>
  );

  /* ---------------- the live block (spec A.8.2): Right now / WiFi offer / Via WiFi ---------------- */
  const liveBlock = (
    <>
      {isLive && telemetry ? (
        <LiveCard telemetry={telemetry} zeroed={device?.zeroed} cal={offsetCal} tempC={liveTempC} ratedAh={battery?.rated_ah ?? null} chemistry={chemOk ? chem : null} L={L} />
      ) : null}
      {/* A board commissioned before it got the wifi16 firmware: offer setup once, dismissibly
          (domain/wifiUplink.showWifiPromptCard). Never for a 4 MB board, never once configured. */}
      {showWifiPromptCard({ bleLive: isLive, hasWifi: boardWifi.hasWifi, configured: boardWifi.configured, dismissed: wifiPromptOff }) ? (
        <Card>
          <Heading>WiFi reporting is available for this monitor</Heading>
          <Caption style={{ marginTop: space.xs }}>
            Set it up and the monitor posts a reading while your phone isn&apos;t near the car.
          </Caption>
          <Row style={{ marginTop: space.sm, gap: space.sm }}>
            <Button label="Set up" fullWidth={false} onPress={() => router.push({ pathname: '/wifi', params: { deviceId: deviceId ?? '' } })} />
            <Button label="Not now" variant="ghost" fullWidth={false} onPress={() => {
              setWifiPromptOff(true);
              if (deviceId) void dismissWifiPrompt(deviceId).catch(() => {});
            }} />
          </Row>
        </Card>
      ) : null}
      {/* The board's newest WiFi snapshot, only with no BLE link (viaWifiView). Never "Right now". */}
      <ViaWifiCard view={viaWifiView({ bleLive: isLive, snapshot: wifiSnap, nowMs: Date.now() })}
        refreshError={wifiSnapError} cal={offsetCal} tempStuck={stuckByBoard || stuckByLog} L={L} />
    </>
  );

  /* ---------------- the closed rows: Last start, Parked current, End of life ---------------- */
  const rowsLeft = (
    <View style={{ gap: L.gap }}>
      {/* ---------------- last crank ---------------- */}
      {/* ⚠️ A CLOSED ROW STILL SAYS THE BAD NEWS. Closing a section hides the explanation, never the verdict: the card's
          own "Not a start", "Partly recorded", "No start" and "Weak" are repeated here, first, in their colours. A partly
          recorded record's lowest voltage is not the start's dip (partlyRecorded), so it is not printed as one. */}
      <SectionRow testID="vehicle-cranking-toggle" title="Last start"
        summary={lastStartSummary}
        summaryColor={lastStartColor}
        open={crankingOpen} onToggle={() => toggleSection('cranking')} />
      {crankingOpen ? (
      <>
      {/* ⚠️ NOT `> 1`. With a single stored crank the only way into the history was absent, so a board holding
          one event looked like a board with no history at all. */}
      {cranks.length > 0 || summary?.earlierBoards?.length ? (
        <View style={{ alignSelf: 'flex-end' }}>
          {/* ⚠️ THE LIST IS CAPPED AT 40 BY THE QUERY, so this printed "See all 40" on a device with 200 stored -
              the one number on the row is the limit, not the count. */}
          <Button variant="link" chevron fullWidth={false}
            label={cranks.length >= 40 || summary?.earlierBoards?.length ? 'See all' : `See all ${cranks.length}`}
            onPress={() => router.push(`/history/${vehicle.id}`)} />
        </View>
      ) : null}
      {lastCrank ? (
        <CrankCard event={lastCrank} deviceId={deviceId!} wave={lastWave} marksFailed={cranksMarksFailed} onPress={() => router.push(`/crank/${deviceId}:${lastCrank.seq}?vehicle=${vehicle.id}`)} />
      ) : (
        <Card>
          <Body dim>
            No engine starts recorded yet. A start recorded by the monitor shows here once it reaches this device.
          </Body>
          {/* ⚠️ THE DEVICE'S OWN COUNT, SHOWN WHENEVER IT DISAGREES WITH US.
              "No crank events recorded" and "the board has one we failed to
              fetch" are completely different situations and looked identical
              — which is exactly the state Chris hit. */}
          {isLive && (telemetry?.crankCount ?? 0) > 0 ? (
            <>
              <Caption style={{ marginTop: space.sm, color: t.watchText }}>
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
      </>
      ) : null}

      {/* ---------------- what it draws while parked ---------------- *
       * ⚠️ READ FROM THE STORED ROW, NOT FROM A LIVE CONNECTION. The whole
       * point of this number is checking it while you are away from the car;
       * a card that only works with the monitor in range answers the
       * question at the one moment you do not need to ask it. */}
      <SectionRow testID="vehicle-parked-toggle" title="Parked current" summary={parkedSummaryText}
        summaryColor={parkedColor}
        open={isOpen('parked')} onToggle={() => toggleSection('parked')} />
      {isOpen('parked') ? <ParkedDrawCard parked={parked} raw={rawState} zeroed={offsetCal.zeroed} cal={offsetCal} /> : null}

      {/* E19: end of life to the best of the data, without a date the data cannot support. */}
      {summary.eol ? (
        <>
          <SectionRow testID="vehicle-eol-toggle" title="End of life"
            summary={`${eolHeading(summary.eol)} · Preliminary`}
            summaryColor={summary.eol.position === 'below' ? undefined : summary.eol.position === 'at' ? t.watchText : t.badText}
            open={isOpen('eol')} onToggle={() => toggleSection('eol')} />
          {isOpen('eol') ? (
            <Card>
              <Row style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                <Text style={[T.body, { color: t.text, fontWeight: '600', flexShrink: 1 }]}>{eolHeading(summary.eol)}</Text>
                <Pill label="Preliminary" color={t.watch} />
              </Row>
              <ReplaceLineBar eol={summary.eol} />
              <Caption>{eolStrengthText(summary.eol)}</Caption>
              <Caption style={{ marginTop: space.xs }}>{eolTrendText(summary.eol.trend, summary.wear?.status === 'published')}</Caption>
              <MoreText testID="vehicle-eol-about-toggle" title="What the replace line means" style={{ marginTop: space.sm }}>
                <Caption>{eolAboutText(summary.eol) + earlierNote}</Caption>
              </MoreText>
            </Card>
          ) : null}
        </>
      ) : summary.eolWithheld ? (
        <>
          {/* E45 (d): health on the learned basis has no end-of-life card yet; the row says why. */}
          <SectionRow testID="vehicle-eol-toggle" title="End of life" summary="Not enough history yet"
            open={isOpen('eol')} onToggle={() => toggleSection('eol')} />
          {isOpen('eol') ? <Card><Caption>{summary.eolWithheld}</Caption></Card> : null}
        </>
      ) : null}
    </View>
  );

  /* ---------------- Battery and monitor, then the actions while live ---------------- */
  const rowsRight = (
    <View style={{ gap: L.gap }}>
      <BatteryAndMonitor
        t={t}
        battery={battery ?? null}
        firmware={device?.firmware ?? null}
        updateVersion={fwUpdate?.state === 'available' ? fwUpdate.latest.version : null}
        isLive={isLive}
        nowS={nowS}
        onEdit={() => router.push({ pathname: '/commission', params: { vehicleId: vehicle.id } })}
        // ⚠️ AND IT MUST CARRY THE DEVICE: a bare push fell back to devices[0], the OLDEST board ever paired.
        onFirmware={() => router.push({ pathname: '/firmware', params: { deviceId: device?.device_id ?? '' } })}
        onDisconnect={() => { void disconnectByUser(); }}
        atColumnTop={L.twoColumn}
      />
      {isLive ? (
        <LiveActions busy={busy} onDownload={doSync} showWifi={boardWifi.hasWifi}
          onWifi={() => router.push({ pathname: '/wifi', params: { deviceId: deviceId ?? '' } })} />
      ) : null}
    </View>
  );

  /* ---------------- technical details ---------------- */
  const technical = (
    <>
        {/* ---------------- technical details ---------------- *
         * Chris, 2026-11-05: "allow for detail that is for us testers". Everything that was its own row here is still
         * here, each with its own toggle, one tap further in. ⚠️ A CLOSED ROW STILL SAYS THE BAD NEWS: the Health
         * evidence warnings ride on this group's summary in their colour, so closing the group hides none of them. */}
        <SectionRow testID="vehicle-technical-toggle" title="Technical details"
          summary={technicalSummary}
          summaryColor={wear?.atLine || evidenceItems > 0 ? t.watchText : undefined}
          open={isOpen('technical')} onToggle={() => toggleSection('technical')} />
        {isOpen('technical') ? (
          // Inset with a rule so the rows read as inside Technical details; its charts lose the same width (techInset).
          <View testID="vehicle-technical" style={{ gap: space.md, marginLeft: space.xs, paddingLeft: space.md, borderLeftWidth: 2, borderLeftColor: t.border }}>
            {/* ---------------- resting voltage ---------------- */}
            {/* ⚠️ OCV ANSWERS A QUESTION THE CRANK TEST CANNOT. Internal resistance
                catches plate degradation; resting voltage drifting down over months
                catches sulfation and self-discharge, which a healthy-looking crank
                hides completely. The app has always derived charge from OCV to correct
                its coulomb counter and then thrown the reading away. */}
            {/* ⚠️ THE READING THAT COUNTS, NOT THE NEWEST ROW (build 47). The board
                measures once at 65 minutes and the voltage keeps sliding for hours -
                20 to 115 mV on every real rest so far - so once the car has sat 4
                hours the latest reading off the battery replaces the prediction.
                Every reading, and how each was worked out, is one tap away. */}
            <SectionRow testID="vehicle-resting-toggle" title="Resting voltage"
              summary={shownRest ? `${shownRest.best.volts.toFixed(2)} V · ${shownRest.best.restedS != null ? `rested ${hoursText(shownRest.best.restedS)}` : 'still settling'} · ${clock(shownRest.best.atS)}` : 'No readings yet'}
              open={isOpen('resting')} onToggle={() => toggleSection('resting')} />
            {isOpen('resting') ? (
            <>
            <Pressable onPress={() => router.push(`/rests/${vehicle.id}`)} hitSlop={8} accessibilityRole="button" style={{ alignSelf: 'flex-end' }}>
              <Caption style={{ color: t.accent, fontWeight: '600' }}>See all</Caption>
            </Pressable>
            <Card onPress={shownRest && deviceId ? () => router.push({ pathname: '/rest/[id]', params: { vehicle: vehicle.id, id: `${deviceId}:${shownRest.rest.id}`, at: String(shownRest.best.atS) } }) : undefined}>
              {shownRest ? (
                <>
                  {(() => {
                    // OCV-1 (B4.1): what the headline is at this reading's time since the engine stopped, then its
                    // qualifier. The reading is re-qualified with its own domain (rating, chemistry, device, its
                    // temperature), so a battery outside what the bounds were derived on is capped as such.
                    const b = shownRest.best;
                    const src: ReadingSource = b.readingSource ?? (b.kind === 'prediction' ? 'board-65' : 'log');
                    const qr = qualifiedReading(b.volts, {
                      source: src, parkedS: b.parkedS ?? null, quietS: b.quietS ?? null, restedS: b.restedS,
                      tempValid: b.tempValid, tempC: b.tempC, voltsCalibrated: restVoltsCalibrated(ci?.cal ?? null, shownRest.rest),
                      chemistry: chemOk ? chem : null, isEma: src === 'log', own: ownSettling,
                      domain: {
                        tempC: b.tempValid ? b.tempC : null, cca: battery?.rated_cca ?? null, ah: battery?.rated_ah ?? null,
                        chem: chemOk ? chem : null, device: deviceId,
                      },
                    });
                    const rc = restCard({
                      kind: b.kind, volts: b.volts, clockS: qr.clockS, ongoing: shownRest.rest.ongoing,
                      stopObserved: shownRest.rest.engineOff, voltsQ: qr.voltsQ, socQ: qr.socQ,
                      // readingCaps' clock: the log's parkedS when there is one, else the board's own rested_s.
                      clockFrom: b.parkedS != null && Number.isFinite(b.parkedS) ? 'log' : 'board',
                    });
                    // ⚠️ DERIVED AT DISPLAY TIME FROM volts/temp_c, NEVER READ FROM A STORED soc (A08), and only
                    // through the guarded helpers: impliedSocPct is the isChemistry() boundary and the temperature
                    // verdict; the percentage itself is the qualified one (socQ, through socFromVoltsBand).
                    // B4.5 hand-off: no percentage for a reading whose rest lies under a window excluding 'ocv'
                    // (MULTISTREAM_WINDOW, CLOCK_UNRELIABLE, INTERLEAVED, BOOT_BURST, BENCH), as the export does.
                    // B5.5 (NEW-1): the one rule (restChargeExclusion: 'ocv', then 'charge'), the same the gauge, the SoC
                    // panel, the home card and the rest screens apply to this reading.
                    const ocvExcluded = restChargeExclusion(annotations, deviceId, b.atS, b.restedS, qr.clockS);
                    const guard = chemOk && rc.phase !== 'settling' && !ocvExcluded ? impliedSocPct(b.volts, chem, b.tempC, b.tempValid) : null;
                    const pctText = guard != null ? plainFigure(rc.pct.text) : '—';
                    // A board reading on a clock under 65 min (restCard names it, B4.1 review round 4) is withheld for
                    // its own reason, not "it reads high until it settles".
                    const pctHint = rc.phase === 'settling'
                      ? (b.kind === 'settling' ? 'not yet - it reads high until it settles' : `withheld - ${rc.pct.reason}`)
                      : !chemOk ? 'chemistry unknown'
                        // B5.5 (review round 6): an excluded rest at an unmeasured temperature names both causes, as the gauge does.
                        : ocvExcluded ? `withheld - ${ocvExcluded}${b.tempValid === false ? '; the temperature was not measured either' : ''}`
                        : guard == null ? (b.pctWithheld ?? 'temperature not measured')
                          : rc.pct.tier === 'withheld' ? `withheld - ${rc.pct.reason}`
                            : `${rc.pct.range ? `${rc.pct.range} · ` : ''}${TIER_LABEL[rc.pct.tier]}${rc.pct.reason ? ` - ${rc.pct.reason}` : ''}`;
                    return (
                      <>
                        <Row gap={space.lg}>
                          <Stat label="Latest" value={b.volts.toFixed(3)} unit="V" />
                          <Stat label="Implies" value={pctText} hint={pctHint} />
                          <Stat
                            label="Rested"
                            value={b.restedS != null ? hoursText(b.restedS).replace(' h', '') : '—'}
                            unit={b.restedS != null ? 'h' : undefined}
                            hint={rc.phase === 'settled' ? 'rested 12 h+'
                              : b.kind === 'direct' ? unsettledHint(b)
                              : b.kind === 'prediction' ? '65-min reading' : 'still settling'}
                          />
                        </Row>
                        <Caption style={{ marginTop: space.sm }}>{`${rc.headline}: ${rc.voltsLine}`}</Caption>
                      </>
                    );
                  })()}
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
              ) : terminalNow ? null : (
                <Body dim>
                  No resting readings yet. The monitor measures one on its own once the car has been parked for an hour,
                  and keeps reading the battery for as long as it sits; they arrive with the next sync.
                </Body>
              )}
              {terminalNow ? (
                <Caption style={{ marginTop: shownRest ? space.sm : 0 }}>
                  {`${terminalNow.headline}: ${terminalNow.voltsLine}. No percentage until it has rested: a battery reads high for hours after a drive.`}
                </Caption>
              ) : null}
            </Card>

            {/* ⚠️ BESIDE THE CARD, NOT IN IT. The card's headline is the reading
                that counts (restReadings.ts) and stays so; this sets the board's
                frozen 65-minute number next to the tracking average of the same
                rest, labelled, without picking one (ocvEma.ts). */}
            {restTwoWays && (restTwoWays.r65?.volts != null || restTwoWays.ema) ? (
              <MethodComparison
                plain
                title="Resting voltage, two ways"
                methods={restVoltageMethods(restTwoWays.r65, restTwoWays.ema, restTwoWays.proj, { voltsCalibrated: restTwoWays.voltsCalibrated, chem: chemOk ? chem : null })}
                hint={restTwoWays.ema
                  ? `Same rest as above. The tracking average is as of ${clock(restTwoWays.ema.atS)}; the 65-minute reading never changes after it is taken. Tap a row for how each is worked out.`
                  : 'Same rest as above. No tracking average: this phone holds no quiet logged readings for this rest.'}
              />
            ) : null}
            </>
            ) : null}

            <SectionRow testID="vehicle-health-toggle" title="Health evidence"
              // ⚠️ THE WARNINGS FIRST, THEN THE ONE LINE: at the threshold, no new start, a factor marked for checking. Each
              // was on the default view until this row closed over it.
              summary={healthWarnings.join(' · ') || (hq ? wear?.heading ?? '' : wear?.heading ?? 'No health figure yet')}
              summaryColor={healthWarned ? t.watchText : undefined}
              open={isOpen('health')} onToggle={() => toggleSection('health')} />
            {isOpen('health') ? (
            <>
            {/* E46 (spec A.8.2): the sentences the closed Technical details row now counts, first, in full. */}
            {staleLine ? <Caption testID="vehicle-health-stale" style={{ color: t.watchText }}>{staleLine}</Caption> : null}
            {watchFactor?.label != null ? <Caption style={{ color: t.watchText }}>{`${watchFactor.label}: check`}</Caption> : null}
            {/* ---------------- projected life (SOH-11) ---------------- */}
            {/* ⚠️ A RANGE OF A MEASURED TREND, OR WHY THERE IS NONE - NEVER A DATE.
                The old card printed "About N months of service left" from a
                per-crank line fitted across capture breaks (C4). The wear trend's
                months go through the same qualifier as the methods row. */}
            {wear ? (
              <Card>
                <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <Heading style={{ flex: 1 }}>{wear.heading}</Heading>
                  {wear.tier ? <Pill label={TIER_LABEL[wear.tier]} color={tierColor(t, wear.tier)} /> : null}
                </Row>
                <Caption style={{ marginTop: space.sm }}>{wear.caption}</Caption>
              </Card>
            ) : null}

            {/* ---------------- why this health number (PRE-4, SOH-6, SOH-8) ---------------- */}
            {soh && hq ? (
              <Card>
                <Row style={{ justifyContent: 'space-between' }}>
                  {/* A width-withheld figure does show a number (E12), so "no health figure" would contradict the dial. */}
                  <Heading>{hv.value01 == null ? 'Why there is no health figure' : `Why ${plainFigure(hv.label)}`}</Heading>
                  {/* ⚠️ THE TIER, NOT "N% confident" (B4.1). The confidence heuristic
                      is the alert path's (D51); what the figure can claim is its tier. */}
                  <Pill label={TIER_LABEL[hv.tier]} color={tierColor(t, hv.tier)} />
                </Row>
                <Caption style={{ marginTop: 2 }}>
                  {[wideFigureRange(hv) ? null : healthLabel(hq), soh.caption].filter(Boolean).join(' · ')}
                </Caption>
                {/* ⚠️ THE TERMS, NOT A SECOND POINT ESTIMATE. The range is the sum of
                    these, and each says what it is and how big. The Arrhenius curve
                    is a rejected comparison row (methods), not a range under the
                    headline (SOH-6, D14). */}
                <View style={{ marginTop: space.sm }}>
                  {healthTermLines(hq, hSub).map((line, i) => <Caption key={i}>{line}</Caption>)}
                </View>
                {tempCaption ? <Caption style={{ marginTop: space.xs }}>{tempCaption}</Caption> : null}
                {healthAsOfText(soh.asOfEpochS) ? <Caption style={{ marginTop: space.xs }}>{healthAsOfText(soh.asOfEpochS)}</Caption> : null}
                {staleLine ? <Caption style={{ marginTop: 2, color: t.watch }}>{staleLine}</Caption> : null}
                <View style={{ marginTop: space.sm }}>
                  {soh.factors.map((f, i) => (
                    <View key={i} style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 6 }}>
                      <View style={{ flex: 1 }}>
                        <Text style={[T.body, { color: t.text }]}>{f.label}</Text>
                        <Caption>{f.value}</Caption>
                      </View>
                      {/* ⚠️ B5.4 (D5): "ok" ONLY FOR A FACTOR THAT REPORTS NOTHING WRONG. A green "ok" sat beside
                          "dips to 7.65 V — below the 9.6 V floor": impact 0 means the dip is not counted twice in the
                          score, not that it passed (factorMark). */}
                      {(() => {
                        const m = factorMark(f);
                        return <Text style={[T.label, { color: m.tone === 'watch' ? t.watch : m.tone === 'good' ? t.good : t.textFaint }]}>{m.text}</Text>;
                      })()}
                    </View>
                  ))}
                </View>
                {soh.basis === 'rated' ? (
                  <>
                    <Divider />
                    {/* ⚠️ THE REFERENCE IS A TEXTBOOK CONSTANT, AND THE CAPTION SAYS SO
                        (W2-139). Its plausible spread is a term of the range above, when one is shown. */}
                    <Caption>{ratedBasisCaption(battery?.rated_cca, false)}</Caption>
                  </>
                ) : soh.basis === 'learned' && soh.learned ? (
                  <>
                    <Divider />
                    {/* E45 (d): the reference is this battery's own first starts, and the caption says so. */}
                    <Caption>{`Measured against this battery's own first ${soh.learned.n} starts after it was fitted (learned only over its first 60 days, and assuming it was new then), not a rested baseline - Estimated at best until 5 starts after 8 h of rest at 21 °C or warmer record one.`}</Caption>
                  </>
                ) : null}
              </Card>
            ) : null}
            </>
            ) : null}

            {/* The same caveat as the history card's, beside the two charts that also join the earlier monitor's history. */}
            {earlierHistoryFailed ? <Caption style={{ color: t.watch }}>The earlier monitor's history could not be read, so these charts show this monitor only.</Caption> : null}
            {resistanceChart.points.length >= 2 ? (
              <>
                <SectionRow testID="vehicle-resistance-history-toggle" title="Internal resistance over time" open={isOpen('resistanceHistory')} onToggle={() => toggleSection('resistanceHistory')} />
                {isOpen('resistanceHistory') ? (
                <Card>
                  <ResistanceChart points={resistanceChart.points} width={techChartW} height={L.chart.resistance} axisFont={L.chart.tickFont} labelFont={L.chart.labelFont} dateTicks="auto" color={t.chartSeries} markers={markers} />
                  <MoreText testID="vehicle-resistance-history-about-toggle" style={{ marginTop: space.sm }}>
                    <Caption>{'Each point is one start that passes the health checks, normalised to 25 °C. Filled points follow 8 h or more of rest. '
                      + `The line breaks where the monitor's crank capture changed.${earlierNote}${rNote ? ` ${rNote}` : ''}`}</Caption>
                  </MoreText>
                </Card>
                ) : null}
              </>
            ) : null}

            {/* ---------------- voltage trend ---------------- */}
            {trendShown.length > 2 ? (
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
                <SectionRow testID="vehicle-voltage-history-toggle" title="Terminal voltage, hourly average" open={isOpen('voltageHistory')} onToggle={() => toggleSection('voltageHistory')} />
                {isOpen('voltageHistory') ? (
                <Card>
                  <TrendChart
                    data={trendShown}
                    width={techChartW}
                    height={L.chart.trend}
                    axisFont={L.chart.tickFont} labelFont={L.chart.labelFont} dateTicks="auto"
                    color={t.chartSeries}
                    // Hourly points: a longer hole is hours nobody logged, not a straight line between its ends.
                    gapS={3 * 3600}
                    markers={markers}
                    // Fixed to the range that actually means something for a 12 V
                    // lead-acid battery. Auto-scaling to the data made a tenth of a
                    // volt of sensor noise fill the frame and pushed the
                    // discharged-battery thresholds off the chart entirely.
                    yMin={11.6}
                    yMax={CHARGING_VOLTS}
                    bands={[
                      { from: 11.6, to: 12.0, color: t.bad },
                      { from: 12.0, to: 12.4, color: t.watch },
                    ]}
                  />
                  {/* ⚠️ NOT BEHIND THE TOGGLE: this says the chart stops RAW_LOG_DAYS early, which the line itself cannot (D8). */}
                  {trendRecent === 'unread' ? (
                    <Caption style={{ marginTop: space.sm, color: t.watch }}>
                      The last {RAW_LOG_DAYS} days are not shown: only older hours are kept as hourly summaries, and the raw readings for the recent ones could not be read.
                    </Caption>
                  ) : null}
                  <MoreText testID="vehicle-voltage-history-about-toggle" style={{ marginTop: space.sm }}>
                  <Caption>
                    Shaded band is the average; the lighter fill spans the minimum and maximum in each hour.
                    Below 12.4 V at rest is a partly discharged battery; below 12.0 V it is deeply discharged.
                    {trendRecent === 'raw'
                      ? ` Hours from the last ${RAW_LOG_DAYS} days are averaged on this phone from the raw readings; older hours come from the stored hourly summaries.`
                      : ''}
                  </Caption>
                  </MoreText>
                </Card>
                ) : null}
              </>
            ) : null}

            {/* The evidence for the numbers at the top of the screen. Opt-in since 2026-11-04 (Chris), and inside
                Technical details since 2026-11-05. Nothing here is computed until it is opened. */}
            <SectionRow testID="vehicle-how-calculated-toggle" title="How this is calculated" summary="Every method, side by side" open={howCalculatedOpen}
              onToggle={() => setHowCalculatedOpen((o) => !o)} />
            {howCalculatedOpen ? (
            <>
            <MethodComparison
              plain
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
                // ⚠️ B5.4 (D1/D3): THE TRUE REASON WHEN NEITHER COUNT IS SHOWN. With no live frame and no phone count the
                // row said "Not anchored yet - the battery has not rested long enough" while 12 rested readings and the
                // board's logged count existed. coulombRows gives each count's real reason (the board's logged count
                // not the headline, or not bandable on this firmware; the phone's count with no 12-hour anchor) and
                // keeps both counts and B3.2's isLive gates: no value is shown that was not shown before.
                ...coulombRows({
                  boardPanelSoc, phoneCountRow, charge, boardIn,
                  boardLogged: newestRow?.soc != null && Number.isFinite(newestRow.soc),
                  restTempValid: restedForDisplay ? restedForDisplay.tempValid === true : null,
                  firmware: device?.firmware ?? null,
                }),
                restedOcvRestedS: restedForDisplay?.restedS ?? null,
                // E52: the settling-corrected row's clock, the same one the gauge's last-rest figure uses.
                restedOcvSinceEarliestStopS: restedForDisplay?.sinceEarliestStopS ?? null,
                // E52 (review round 3): why that row has no clock, so its caption gives the true reason.
                restedOcvNoClockWhy: restedForDisplay?.noClockWhy ?? null,
                // ⚠️ THE NEWEST SETTLED READING, NOT ocv[ocv.length - 1] - which on a
                // DESC list is the OLDEST row in the window (W1-070).
                restedOcv: restedForDisplay?.volts ?? null,
                restedOcvTempC: restedForDisplay?.tempC ?? null,
                // ⚠️ THE VERDICT TRAVELS WITH THE TEMPERATURE (B1.6 review round
                // 2): a stuck value is still a finite number, and this panel
                // printed "88.4 %" from one while the gauge withheld it.
                restedOcvTempValid: restedForDisplay?.tempValid === true,
                restedOcvAgeS: restedForDisplay?.ageS ?? null,
                // B5.5 (NEW-1): the resting card's exclusion, so this row cannot print what the card withholds.
                restedOcvExcluded: restedForDisplay?.excluded ?? null,
                // ⚠️ THIS VEHICLE'S BOARD ONLY (B3.2 review round 5 note, a leak older than B3.2): ungated, the
                // terminal row converted another connected board's voltage with this vehicle's temperature verdict.
                liveVolts: isLive ? telemetry?.volts ?? null : null,
                liveTempC: isLive ? telemetry?.tempC ?? null : null,
                liveTempValid: liveTempOk,
                chemistry: chem,
              })}
            />
            <MethodComparison
              plain
              title="State of health"
              methods={hideArrhenius(sohMethods({
                // SOH-14 / C4: the crank itself (marked: frozen, data quality), so every row reads the app's own
                // dV/|I| on the CDR curve and a refused temperature voids the normalised rows; the board's r_int
                // gets its own row. The deprecated normalised inputs are not passed.
                crank: lastMeasurableCrank,
                // B5.4 review round 1: with the marks unread its windows are unknown - no resistance row (fail closed).
                marksFailed: cranksMarksFailed,
                r0At25: null,
                ratedCca: battery?.rated_cca ?? null,
                // The board's cca_est is (v_rest - 7.2) / r_int: with no r_int it
                // packs 0, which is "not computed", not a 0-CCA battery.
                measuredCca: lastMeasurableCrank?.rInt != null && lastMeasurableCrank.ccaEst > 0 ? lastMeasurableCrank.ccaEst : null,
                baselineResistance: battery?.baseline_resistance ?? null,
                chemistry: chem,
                // SOH-7 / SOH-9: the headline's three labelled sets and the change since monitoring began.
                subsets: soh?.subsets ?? null,
                changeSinceStart: summary.changeSinceStart ?? null,
                // B5.4 (D2): the single-crank rows are qualified with the headline's own reference terms.
                ratedCcaSource: hbCcaSource as Parameters<typeof sohMethods>[0]['ratedCcaSource'],
                groupRange: (() => { const g = hbGroup ? findGroup(hbGroup) : null; return g ? { ccaMin: g.ccaMin, ccaMax: g.ccaMax } : null; })(),
                ratedAh: hbAh, deviceId,
              }))}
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
            {/* ⚠️ Chris, 2026-10-22: the Arrhenius row is hidden here too (methodsSoh.ts' temp-arrhenius, same
                HIDDEN_METHOD_IDS filter as the SoH panel above) - the one-sided case against it (SOH-6, D14)
                reverses the 2026-09-25 "show both" call. The CDR curve is what normalises the headline; this
                panel is now the raw figure and the lagged-temperature estimate shown beside it, never chosen
                over it. Only rendered when there is a real crank behind it - an empty comparison teaches nothing. */}
            {lastMeasurableCrank?.rInt != null ? (
              <MethodComparison
                plain
                title="Temperature normalisation"
                methods={hideArrhenius(tempMethods({
                  r0Raw: lastMeasurableCrank.rInt,
                  // A stuck sensor is no temperature (frozenTemp.ts), and neither is one under a temperature-purpose
                  // annotation (TEMP_INVALID, ...; sohMethods voids its rows the same way): no correction from it.
                  tempC: lastCrankTempVoid ? null : lastMeasurableCrank.tempC ?? null,
                  // B5.4 review round 1: the same R-refusal rule as the SoH panel above and the crank card (a ground
                  // test, an interleaved window, no start, rest uncertain, clipped, marks unread): no mΩ row then.
                  rRefused: crankRRefusal(lastMeasurableCrank, { marksFailed: cranksMarksFailed }),
                }))}
                hint={crankRRefusal(lastMeasurableCrank, { marksFailed: cranksMarksFailed })
                  ? `The newest crank's resistance is not a measurement (${crankRRefusal(lastMeasurableCrank, { marksFailed: cranksMarksFailed })}), so no curve is applied to it.`
                  : lastCrankTempVoid
                  ? "The monitor's temperature reading for this crank is not a measurement (stuck, or marked invalid), so the curve cannot correct it to 25 °C."
                  : `Measured at ${lastMeasurableCrank.tempC != null ? `${lastMeasurableCrank.tempC.toFixed(0)} °C` : 'an unrecorded temperature'}.`}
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
            {restCurve.length >= 20 && restCurveExcluded ? (
              <Card>
                <Caption>Open-circuit voltage</Caption>
                <Body dim style={{ marginTop: 2 }}>—</Body>
                <Caption style={{ marginTop: space.xs, color: t.watch }}>
                  {`Withheld: this rest is ${restCurveExcluded}, so no open-circuit voltage is estimated from it.`}
                </Caption>
              </Card>
            ) : restCurve.length >= 20 ? (
              <MethodComparison
                plain
                title="Open-circuit voltage"
                methods={ocvMethods(restCurve, { ongoing: restCurveOngoing, voltsCalibrated: restVoltsCal, chem: chemOk ? chem : null })}
                hint={`Each predicts the voltage 12 hours after ${ocvHorizonText(restStop?.stopObserved === true)} - at 25 °C, except the CDR row as specified and the raw measured row, which are raw terminal volts - from ${restedMin < 60 ? `${Math.round(restedMin)} min` : `${(restedMin / 60).toFixed(1)} h`} of rest${restCurveOngoing ? ' so far' : ', where its log ends'}. Compare each only with the measured row in its own space; ${ocvSlopeHint(chemOk ? chem : null)}. Tap a row for what each assumes.`}
              />
            ) : null}

            <MethodComparison
              plain
              title="End of life"
              methods={eolMethods({
                // SOH-11 / C4: the wear trend fleetHealth fitted; its qualifier decides whether months are shown.
                wear: summary.wear ?? null,
                ratedCca: battery?.rated_cca ?? null,
                baselineResistance: battery?.baseline_resistance ?? null,
              })}
            />
            </>
            ) : null}

            {/* ---------------- for testers (spec A.8.2) ---------------- *
             * Moved here from Battery and monitor and the live actions: a customer never needs them, a tester does. */}
            <View testID="vehicle-testers" style={{ gap: space.sm }}>
              <SectionHeader title="For testers" />
              {/* ⚠️ A MONITOR WITH NO SENSOR BOARD LOOKS IDENTICAL TO A BROKEN ONE. Running the ESP32 on USB without the
                  analog PCB is a normal thing to do while developing; voltage arriving as null IS the signal (the firmware
                  sends INT32_MIN with no ADC, and the codec maps exactly that to null). */}
              {isLive && telemetry && telemetry.volts == null ? (
                <Card>
                  <Body style={{ fontWeight: '600' }}>Monitor connected, no sensor board</Body>
                  <Caption style={{ marginTop: space.xs }}>
                    The ESP32 is answering but its measurement board is not attached, so there is nothing to read.
                    Nothing is being recorded and none of this vehicle&apos;s history is affected.
                  </Caption>
                </Card>
              ) : null}
              <Card>
                {device?.device_id ? <KeyValue k="Monitor ID" v={device.label ?? device.device_id} /> : null}
                {battery?.baseline_resistance ? (
                  <KeyValue k="Baseline resistance" v={`${(battery.baseline_resistance * 1000).toFixed(1)} mΩ`} />
                ) : null}
                {device?.device_id ? <RecoverStarts deviceId={device.device_id} /> : null}
                {!device?.device_id && !battery?.baseline_resistance ? <Caption>No monitor on this vehicle.</Caption> : null}
              </Card>
              {isLive ? <Button label="Live diagnostics" variant="secondary" onPress={() => router.push('/diagnostics')} /> : null}
            </View>
          </View>
        ) : null}
    </>
  );

  /* ---------------- manage this vehicle (last, E32) ---------------- */
  const manage = (
    <>
        <SectionRow testID="vehicle-manage-toggle" title="Manage this vehicle" summary="Rename, replace the battery or monitor, or archive"
          open={isOpen('manage')} onToggle={() => toggleSection('manage')} />
        {isOpen('manage') ? (
          <>
            <View style={{ gap: space.sm }}>
              {/* E49 (Chris, 2026-12-03: "change the name of a vehicle"), spec A.8.2 / C.7: Set up's vehicle step alone,
                  pre-filled, saved through DB.updateVehicle. The battery's own Edit (Battery and monitor) is unchanged. */}
              <Button
                testID="vehicle-edit-details"
                label="Edit vehicle details"
                variant="ghost"
                onPress={() => router.push({ pathname: '/commission', params: { vehicleId: vehicle.id, step: 'vehicle' } })}
              />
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
              {/* E46 A.2.4: "engine start" and "start graph", never the retired "crank event" / "waveform" (QA pass 2). */}
              <Body dim>
                Archiving takes this vehicle out of your fleet list. Its battery record, every engine start, start graph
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
          </>
        ) : null}
    </>
  );

  return (
    <Screen>
      <ScrollView
        contentContainerStyle={[contentStyle(L, 'dashboard'), { paddingTop: L.pad, paddingBottom: 60, gap: L.gap }]}
        refreshControl={<RefreshControl refreshing={pulling} onRefresh={() => { void onPull(); }} />}
      >

        {/* ---------------- a vehicle whose monitor moved on ---------------- */}
        {movedBoard ? (
          <Card testID="vehicle-moved-board">
            <Text style={[T.label, { color: t.text }]}>History only</Text>
            <Caption style={{ marginTop: 2 }}>{movedBoardText(movedBoard)}</Caption>
          </Card>
        ) : null}

        {/* ---------------- the status hero (spec A.7, A.8.2) ---------------- */}
        <VehicleHero
          L={L} t={t}
          status={status}
          updatedText={updatedText}
          // The sharp resistance rise: a calm line under the status, whatever rule decided it (WarningNotices.tsx).
          flag={rinJump?.state === 'rise' ? <RinRiseLine t={t} /> : null}
          note={noteText}
          onNote={() => router.push('/alerts')}
          connection={(
            <>
              <ConnectionRow key={vehicle.id} input={connInput} onAction={onConnectionAction} lastRestart={lastRestart} />
              {syncProgress ? (
                <View>
                  <Caption>{syncProgress.label}</Caption>
                  <View style={{ marginTop: space.sm }}><ProgressBar fraction={syncProgress.fraction} /></View>
                </View>
              ) : null}
              {/* ⚠️ A FAILED SYNC IS SAID HERE, NOT ONLY IN THE ZERO-CRANKS EMPTY STATE
                  (Luke-feedback audit #26). With older cranks on the phone and every
                  automatic sync failing, nothing on this screen used to differ from
                  a healthy one. */}
              {!syncProgress && staleSync ? (
                <Caption style={{ color: t.watchText }}>
                  {staleSync}{autoSyncError && activeDeviceId === deviceId ? ` (${autoSyncError})` : ''}
                </Caption>
              ) : null}
              {/* F1: the figures below are the fleet kept from the last launch until this launch's refresh lands,
                  and the screen says how old they are (or that the refresh failed). */}
              {cacheLine ? <Caption style={{ color: fleetRefreshError ? t.watchText : t.textDim }}>{cacheLine}</Caption> : null}
            </>
          )}
          charge={{
            // B4.1 (PRE-3): the qualifier's text and band; withheld is '—'. Its tier, range and reason are one tap away.
            value01: cgv.value01, band: cgv.band ?? undefined,
            // E24 (Chris, 2026-11-05): coloured by the number, a last rest too. Its age stays printed under it.
            color: chargeColor(t, chargeShown01), label: chargePrinted,
            words: chargeWordsText, hint: chargeHintText, a11y: chargeA11y,
          }}
          health={{
            value01: healthShown01,
            // E24 by the number, with the one narrowing (spec A.4.2): never green while the label is Unknown.
            color: healthFigureShade(t, healthPrinted01, hLabel), label: healthShownText,
            plain: healthPlain, why: healthWhy,
            words: healthWords, wordsColor: textOn(t, healthColor(t, hq)), a11y: healthA11y,
          }}
          detailsOpen={gaugeDetailsOpen}
          onToggleDetails={() => setGaugeDetailsOpen((o) => !o)}
          details={gaugeDetails}
        />

        {/* ---------------- warnings beside the health figure ---------------- */}
        <WarningNotices L={L} stuckByBoard={stuckByBoard} stuckByLog={stuckByLog} />

        {/* ---------------- what happens next: only while there is no data at all (R2) ---------------- */}
        {status.rule === 'R2' ? (
          <GettingStarted t={t} connected={isLive} chargeKnown={cgv.value01 != null} healthKnown={hLabel !== 'Unknown'} onConnect={onConnect} />
        ) : null}

        {/* ---------------- charge and health over time (history.ts) ------- *
         * ⚠️ RE-RUNS OF THE FIGURES ABOVE, NOT NEW ONES. The health line is computeSoh as it stood after each usable
         * crank, drawn only where it would have given a band; the charge line is the board's own count, with the
         * settled resting readings as separate dots - the check on a count that drifts with the unzeroed current
         * channel. ⚠️ HistoryCard is a React.memo fed only stable values: a telemetry frame renders nothing in it. */}
        <HistoryCard
          socShown={socShown} sohShown={sohShown} markers={markers} spanLabel={spanLabel}
          sohCounts={sohAcross?.counts ?? null}
          socNote={socNote} sohNote={sohNote} earlierNote={earlierNote}
          zeroedFlag={zeroedFlag} frozenLeftOut={frozenLeftOut} sohGaps={sohGaps}
          earlierHistoryFailed={earlierHistoryFailed} pastNote={pastNote}
          provisionalHealth={!!prov}
          windowStartS={chartSinceS}
          historyState={historyState} onRetry={load}
          t={t} L={L} nowMinS={nowMinS}
        />

        {/* ---------------- live readings: full width at every size ---------------- */}
        {liveBlock}

        {/* ---------------- the rows, then Battery and monitor (E32) ----------------
            At expanded: Last start, Parked current and End of life beside Battery and monitor and the actions; Technical
            details full width below them. Below 900 one column in today's order. Columns renders the same tree at every
            width, so nothing in the rows is remounted by a resize. */}
        <Columns gap={L.twoColumn ? L.gap : 0} splitTestID="vehicle-columns"
          left={rowsLeft}
          right={L.twoColumn ? rowsRight : null} />

        {technical}

        {L.twoColumn ? null : rowsRight}

        {manage}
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
 * The parked draw (TEM-5): parkedDraw, the one definition, on the board's park
 * accumulator, signed, against the offset band time-weighted over the park.
 *
 * ⚠️ A PILL ONLY FOR A REAL VERDICT. 'assessed' carries its band's colour;
 * 'inconclusive' and 'excluded' say so with no colour, because the band (on an
 * unzeroed channel, 0.4-0.8 A on 733a) is wider than the gap between a
 * healthy car and a faulty one. A negative draw reads as charging, never as a
 * drain. The figure always carries its band (± U).
 */
function ParkedDrawCard({
  parked, raw, zeroed, cal,
}: { parked: ParkedDraw; raw: DB.EstimatorStateRow | null; zeroed: boolean | null | undefined; cal: OffsetCal }) {
  const t = useTheme();
  const v = parkedCard(parked);
  const colour = v.pill?.band === 'high' ? t.bad : v.pill?.band === 'elevated' ? t.watch : v.pill?.band === 'normal' ? t.good : t.textFaint;
  // The amp-hours taken out carry the same offset band over the park's length (unknown temperature: the
  // band's invalid-temperature figure), and the precision the channel supports (fmtChargeAh).
  const bandA = parked.bandA ?? currentOffsetBandA(cal, null).a;
  return (
    <Card>
      <Row style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <Heading>{v.heading}</Heading>
        {v.pill ? <Pill label={v.pill.label} color={colour} /> : null}
      </Row>
      <Caption style={{ marginTop: space.sm }}>{v.detail}</Caption>
      {raw?.park_seconds != null && raw.park_seconds > 0 && raw.park_as != null ? (
        <>
          <Divider />
          <Row style={{ justifyContent: 'space-between' }}>
            <Stat label="Parked" value={fmtParked(raw.park_seconds)} />
            <Stat
              label="Taken out"
              value={`${fmtChargeAh(Math.abs(raw.park_as) / 3600, zeroed)} ± ${fmtChargeAh(bandA * raw.park_seconds / 3600, zeroed)}`}
              unit="Ah"
              // B5.4 (D7): under a verdict short of 'assessed' the amp-hours are not a judged draw, and say so.
              hint={parkedAhNote(parked.kind) ?? undefined}
            />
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

/**
 * A row of live tiles (spec A.8.2, B.3 Stat): it wraps rather than overflows, so three tiles fit a 320-pt window and
 * Dynamic Type wraps a tile instead of clipping it.
 */
function tileRow(L: Layout) {
  return { flexDirection: 'row' as const, flexWrap: 'wrap' as const, columnGap: L.width < 360 ? space.md : space.lg, rowGap: space.md };
}
/** The live tiles' figure: 22 on a phone (Stat's default), the figure size from medium up. */
function tileSize(L: Layout) {
  return L.sizeClass === 'compact' ? 22 : L.type.figure;
}

/**
 * The board's newest snapshot over WiFi, when there is no BLE link.
 *
 * ⚠️ NOT A LIVE READING, AND IT NEVER SAYS "Right now". Its qualifier is its
 * age, in the pill and in the heading, and an old one says what an old one
 * can mean. The current gets the same "instant reading, not a verdict" text
 * as LiveCard, with the offset band at an UNKNOWN temperature (the widest),
 * and the temperature is withheld whenever this screen already knows the
 * sensor is stuck - the snapshot cannot vouch for a sensor the log has caught.
 */
function ViaWifiCard({ view, refreshError, cal, tempStuck, L }: {
  view: ViaWifiView; refreshError: string | null; cal: OffsetCal; tempStuck: boolean; L: Layout;
}) {
  const t = useTheme();
  if (view.kind === 'hidden') return null;
  if (view.kind === 'unreadable') {
    return (
      <Card>
        <Row style={{ justifyContent: 'space-between', marginBottom: space.sm }}>
          <Heading>Via WiFi</Heading>
          <Pill label={view.ageText} color={t.textDim} />
        </Row>
        <Caption>The monitor posted a snapshot {view.ageText}, but this app could not read it: {view.reason}.</Caption>
      </Card>
    );
  }
  const { telemetry: s } = view;
  const amps = s.amps;
  const instant = liveCurrentText(amps, currentOffsetBandA(cal, null).a);
  const tempC = tempStuck ? null : s.tempC;
  return (
    <Card>
      <Row style={{ justifyContent: 'space-between', marginBottom: space.md }}>
        <View style={{ flex: 1 }}>
          <Heading>Via WiFi · {view.ageText}</Heading>
          <Caption>The monitor&apos;s last snapshot over WiFi, not a live reading · {view.stateLabel} · signal {view.signal}</Caption>
        </View>
        <Pill label={view.stale ? 'Old' : 'Via WiFi'} color={view.stale ? t.watch : t.textDim} />
      </Row>
      <View style={tileRow(L)}>
        <Stat label="Voltage" value={s.volts?.toFixed(2) ?? '—'} unit="V" size={tileSize(L)} />
        <Stat
          label="Current"
          value={amps == null ? '—' : Math.abs(amps) >= 1 ? amps.toFixed(1) : (amps * 1000).toFixed(0)}
          unit={amps != null && Math.abs(amps) < 1 ? 'mA' : 'A'}
          hint={amps == null ? 'no reading' : amps > 0 ? 'charging' : 'discharging'}
          size={tileSize(L)}
        />
        {/* A.9 row 26b: the board's own sensor, which runs warmer than the air (alerts.ts, E45). */}
        <Stat
          label="Monitor temp"
          value={tempC != null ? tempC.toFixed(1) : '—'}
          unit="°C"
          hint={tempStuck && s.tempC != null ? 'sensor stuck, not shown' : undefined}
          size={tileSize(L)}
        />
      </View>
      {instant ? <Caption style={{ marginTop: space.sm }}>{instant}</Caption> : null}
      {view.staleText ? <Caption style={{ marginTop: space.sm, color: t.watchText }}>{view.staleText}</Caption> : null}
      {refreshError ? (
        <Caption style={{ marginTop: space.sm }}>Could not check for a newer snapshot just now ({refreshError}).</Caption>
      ) : null}
    </Card>
  );
}

/**
 * ⚠️ THIS CARD NEVER ACCUSES THE CAR (W1-079, TEM-5). It coloured a parked
 * current amber and said "N mA is drawing with everything off"; then (W1-079)
 * only on a zeroed board. An instant reading is not a parked-draw verdict on
 * any board: the one verdict is the parked-draw card's (parkedDraw, over the
 * board's park accumulator). So the current is "instant reading, N mA ± U (not
 * a verdict)", with no colour, and the offset caveat for this board.
 *
 * ⚠️ THE TEMPERATURE COMES THROUGH THE B1.6 GATE (B3.4 hand-off). `tempC` is
 * null unless the live gate says the board temperature is a measurement; the
 * band and the alternator floor then take their unknown-temperature forms,
 * never a stuck sensor's value.
 */
function LiveCard({ telemetry, zeroed, cal, tempC, ratedAh, chemistry, L }: {
  telemetry: NonNullable<ReturnType<typeof useApp.getState>['telemetry']>;
  zeroed: number | null | undefined;
  cal: OffsetCal;
  tempC: number | null;
  ratedAh: number | null;
  /** E45: the battery's chemistry; an AGM gets a note that the healthy band shown is not an AGM's charging target. */
  chemistry?: Chemistry | null;
  L: Layout;
}) {
  const t = useTheme();
  const running = (telemetry.flags & TFlag.ENGINE_RUNNING) !== 0;
  const charging = (telemetry.flags & TFlag.CHARGING) !== 0;
  const cranking = (telemetry.flags & TFlag.CRANK_IN_PROGRESS) !== 0;
  const atRest = (telemetry.flags & TFlag.AT_REST) !== 0;

  // ⚠️ null IS NOT ZERO. The device sends no reading when nothing is answering
  // the ADC, and every comparison below is a threshold.
  const volts = telemetry.volts;
  const amps = telemetry.amps;
  const band = currentOffsetBandA(cal, tempC).a;
  const instant = liveCurrentText(amps, band);
  // B4.1 review: the newest calibration decides (the band's own source); the device row only when the
  // calibration does not say. A Config 'unzeroed' is never overridden by a stale devices.zeroed = 1.
  const zeroFlag = cal.zeroed != null ? (cal.zeroed ? 1 : 0) : zeroed;
  // ⚠️ E46 (spec A.8.2, A.9 row 26d): THE CURRENT IS NEVER SHOWN WITHOUT ITS UNCERTAINTY. While the channel is not
  // zeroed (or the zero was forced), one plain line says how far off it can be, with the same band liveCurrentText
  // prints; the verbatim caveats, which end in an instruction a driver cannot carry out, are one tap away.
  const unzeroed = amps != null ? currentCaveat(zeroFlag, { cal, tempC, ratedAh }) : null;
  const caveat = atRest && amps != null
    ? currentCaveat(zeroFlag, { cal, tempC, ratedAh }) ?? zeroDriftCaveat(cal, tempC)
    : null;
  const about = [unzeroed && unzeroed !== caveat ? unzeroed : null, caveat].filter((x): x is string => !!x);
  // R4 (field data 2026-10-06): the same temperature compensation the
  // alternator_low alert uses (domain/alerts.ts alternatorLowFloorV), on the
  // gated temperature: a stuck high reading must not lower the floor.
  const lowFloor = alternatorLowFloorV(tempC);
  const altBad = running && volts != null
    && (volts < lowFloor || volts > ALTERNATOR_OK.max);

  return (
    <Card testID="vehicle-live">
      <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: space.md }}>
        <Heading style={{ flex: 1 }}>Right now · live from the monitor</Heading>
        {/* A.9 row 26a: "Starting" (one word per concept), not "Cranking". */}
        <Pill
          label={cranking ? 'Starting' : running ? (charging ? 'Running · charging' : 'Running') : atRest ? 'Parked' : 'Idle'}
          color={cranking ? t.watch : running ? t.good : t.textDim}
        />
      </Row>
      <View style={tileRow(L)}>
        <Stat label="Voltage" value={volts?.toFixed(2) ?? '—'} unit="V" color={altBad ? t.watchText : undefined} size={tileSize(L)} />
        <Stat
          label="Current"
          value={amps == null ? '—' : Math.abs(amps) >= 1 ? amps.toFixed(1) : (amps * 1000).toFixed(0)}
          unit={amps != null && Math.abs(amps) < 1 ? 'mA' : 'A'}
          hint={amps == null ? 'no reading' : amps > 0 ? 'charging' : 'discharging'}
          size={tileSize(L)}
        />
        {/* A.9 row 26b: the board's own sensor, which runs 6-7 °C above the air (alerts.ts, E45). Through the B1.6 gate. */}
        <Stat
          label="Monitor temp"
          value={tempC != null ? tempC.toFixed(1) : '—'}
          unit="°C"
          hint={tempC == null && telemetry.tempC != null ? 'not a measurement right now' : undefined}
          size={tileSize(L)}
        />
      </View>
      {instant ? <Caption style={{ marginTop: space.sm }}>{instant}</Caption> : null}
      {unzeroed && band != null && Number.isFinite(band) ? (
        <Caption testID="vehicle-live-band" style={{ marginTop: space.xs }}>
          {`Current readings can be off by up to ± ${fmtMilliamps(band)} until the monitor's current sensor is zeroed.`}
        </Caption>
      ) : null}
      {/* E46 (spec A.8.2): the last 60 s of voltage, from medium up. LiveTrace owns its buffer (by the phone's receipt
          stamp, never a clock read), so this file gains no hook for it. Mounted at every width, so the buffer survives a
          resize (spec A.3.1); on a compact window it draws nothing. */}
      <LiveTrace t={t} receivedAt={telemetry.receivedAt} volts={telemetry.volts} width={L.innerWidth('dashboard')}
        height={L.sizeClass !== 'compact' ? L.chart.liveTrace : null} style={{ marginTop: space.md }} />
      {altBad ? (
        <Caption style={{ marginTop: space.sm, color: t.watchText }}>
          Charging voltage is outside the healthy {lowFloor.toFixed(2)}–{ALTERNATOR_OK.max} V band.
        </Caption>
      ) : null}
      {/* E45: the band above is any alternator's; an AGM is charged higher (the AGM advisory's AGM_ADVISORY.chargeV). */}
      {running && charging && chemistry === Chemistry.AGM && volts != null && volts < AGM_ADVISORY.chargeV ? (
        <Caption style={{ marginTop: space.sm }}>
          {`An AGM battery is normally charged at ${AGM_ADVISORY.chargeV.toFixed(1)} V or more when the monitor is ${AGM_ADVISORY.coolMaxC} °C or cooler; ${volts.toFixed(2)} V keeps it running but may not bring it to full.`}
        </Caption>
      ) : null}
      {about.length ? (
        <MoreText testID="vehicle-live-about-toggle" title="About this reading" style={{ marginTop: space.sm }}>
          {about.map((c, i) => <Caption key={i} style={i ? { marginTop: space.xs } : undefined}>{c}</Caption>)}
        </MoreText>
      ) : null}
    </Card>
  );
}

export function CrankCard({ event, deviceId, onPress, wave, marksFailed }: {
  event: CrankEvent & { tempFrozen?: boolean; dqKinds?: readonly string[] }; deviceId: string; onPress: () => void;
  wave?: WaveformPoint[] | null;
  /** The data-quality marks could not be read: no temperature, no R, the current not graded (fail closed). */
  marksFailed?: boolean;
}) {
  const t = useTheme();
  // ⚠️ B5.4 (D6): THE CRANK SCREEN'S RULES, NOT THE TEMPERATURE-STUCK FLAG ALONE. The card printed "39 °C"
  // inside the Falcon's interleaved window, a bare R and peak current, and an R for a ground-test start that
  // the crank screen one tap away withholds (crankShown.ts).
  const shown = crankShown(event, { marksFailed });
  // ⚠️ See the note in app/history/[id].tsx - vMin is not the test. null means
  // we hold no waveform for this crank and therefore have no verdict.
  const weak = isWeakCrank(event, wave);
  // ⚠️ E46 (spec A.8.2): THE ONE VERDICT PRECEDENCE (startVerdict). isWeakCrank never reads NO_START, so a start the
  // monitor saw fail whose voltage held up read a green "Normal" here while the engine-start screen said "No start".
  const verdict = startVerdict(event, wave);
  const verdictFill = (tone: 'good' | 'watch' | 'bad' | 'neutral') => (tone === 'bad' ? t.bad : tone === 'watch' ? t.watch : tone === 'good' ? t.good : t.unknown);
  return (
    <Card onPress={onPress}>
      <Row style={{ justifyContent: 'space-between', marginBottom: space.md }}>
        <View>
          <Heading>{event.epochS ? new Date(event.epochS * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : crankIdentityText(event)}</Heading>
          {/* A partly recorded record's length is how long the monitor recorded, not the start's (the crank
              screen's "Total recorded"). */}
          <Caption>{shown.tempText ? `${shown.tempText} · ` : ''}{event.durationMs}{shown.partlyRecorded ? ' ms recorded' : ' ms crank'}</Caption>
        </View>
        {verdict ? (
          <View style={{ alignItems: 'flex-end', gap: space.xs }}>
            <Pill label={verdict.word} color={verdictFill(verdict.tone)} />
            {verdict.alsoNoStart ? <Pill label="No start" color={t.bad} /> : null}
          </View>
        ) : null}
      </Row>
      <Row gap={space.lg}>
        {/* A partly recorded record's lowest voltage is not the start's dip (crankShown.partlyRecorded). */}
        <Stat label="Dipped to" value={shown.partlyRecorded ? '—' : event.vMin.toFixed(2)} unit="V"
          hint={shown.partlyRecorded ? 'partly recorded' : undefined} color={weak ? t.watch : undefined} />
        <Stat label="Peak draw" value={shown.currentExcluded ? '—' : Math.abs(event.iPeak).toFixed(0)} unit="A"
          hint={shown.currentNote || undefined} />
        {/* E34: a loaded start's R is graded like any other, with a small marker beside it (crankShown.loaded). */}
        <Stat label="Resistance" value={shown.rOhm != null ? (shown.rOhm * 1000).toFixed(1) : '—'} unit="mΩ"
          hint={shown.rQ ? [crankTierHint(shown.rQ), shown.loaded ? LOADED_START_MARK : null].filter(Boolean).join(' · ') || undefined
            : shown.rWhy ?? undefined} />
      </Row>
      {shown.partlyRecorded && !notAStart(event) ? <Caption style={{ marginTop: space.sm, color: t.watch }}>{PARTLY_RECORDED_TEXT}</Caption> : null}
    </Card>
  );
}
