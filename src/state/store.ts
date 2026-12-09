/**
 * Application state.
 *
 * The UI reads everything from the local database; the live connection only
 * *feeds* that database. So a vehicle screen renders identically whether the
 * device is in range or the car has been parked at an airport for a week — the
 * difference is the freshness stamp, not an empty screen.
 */

import { describeError, logError, logEvent, setEventContext } from '../lib/eventLog';
import { isDeliberateSkip, SKIP_NO_SESSION } from '../lib/cloudSkip';
import { storageVerdict } from '../domain/storageHealth';
/** A refused cloud push retries every 60 s; one problem-log row per 15 minutes says it. */
const CLOUD_LOG_WINDOW_MS = 15 * 60_000;
import { create } from 'zustand';

import { CFlag, Chemistry, Command, TFlag, type CrankEvent, type DeviceInfo, type RawEstimatorState, type Telemetry } from '../device/contract';
import { isChemistry, ocvSocMethod, REST, socFromOcvChecked, SETTLED_REST_S } from '../domain/chemistry';
import { argU32, ContractError, rinJumpFromFlags } from '../device/codec';
import { SYNC_FAILED_SCOPE, SYNC_OK_SCOPE, type SyncHealth } from '../domain/syncHealth';
import type { ConnectionState, DiscoveredDevice, Transport, TransportProgress } from '../device/transport';
import type { DeviceConfig } from '../device/contract';
// Aliased: this module already has its own AppState (the store's shape).
import { AppState as RNAppState } from 'react-native';
import * as Network from 'expo-network';
import { SimTransport, SimScanner } from '../device/simTransport';
import { isTransportFailure, syncToCloud, type SyncResult } from '../lib/sync';
import { supabase } from '../lib/supabase';
import type { SimScenario } from '../device/simEngine';
import * as DB from '../db';
import { PHONE_LIVE_SOC_METHOD, capacityFor, freshenLoadedSocState, freshestCount, initialSocState, noteUnobservedTime, pickSocSeed, seedSocFromLiveEstimator, seedSocFromOcv, shouldRecordLiveOcv, stepSoc, type ChangeSinceStart, type LearnedReference, type ProvisionalSoh, type RestedAnchor, type SocState, type SohResult } from '../domain/estimation';
import type { WearTrend } from '../domain/wearTrend';
import { batteryChargeFromS, socStateForBattery, type ShownRest } from '../domain/shownCharge';
import type { PreliminaryEol } from '../domain/eolPreliminary';
import { gapShowsActivity, type ChargeInputs } from '../domain/socCharge';
import { pointRuleZeroed } from '../domain/zeroState';
import { noteLiveEngine, resetLiveEngine } from './liveEngine';
import { engineOffHeardEvent } from '../lib/engineEvents';
import { excludedAt, type DqAnnotation } from '../domain/dataQuality';
import { clearGapUnverified, loadPersistedSocState, markGapUnverified, persistSocState, unverifiedGapFrom } from './socPersist';
import { vehicleHealth } from './fleetHealth';
import { commissioningBaseline } from './commissioningBaseline';
import { vehicleCharge } from './fleetCharge';
import { loadFleetCache, saveFleetCache } from './fleetCache';
import { sortFleet } from './fleetSort';
import { noteFleetRefreshed } from './refreshClock';
import { countSeedExclusion } from '../domain/vehicleView';
import { liveTempGate, markFrozenTemps, tempValidAt } from '../lib/tempHealth';
import { AGM_ADVISORY, NEW_BATTERY_DAYS, NO_START_ENGINE_LOOK_S, UNSTABLE_WINDOW_S, alertPassPlan, evaluateAlerts, sustainObservations, updateFirstSeen, updateAmpsTracker, trackerMeanA, type AlertContext, type AlertKind, type AmpsTracker } from '../domain/alerts';
import { agmChargingEvidence, boardOnCar, chargingHoursCached, isReplacementInstall, movingDuring, type ChargingHour, chargeAlertInputs, openTempSensorFault, parkRowWindow, parkRowsIncremental, parkedForAlert, pointRuleQuietS, type ParkRowCache } from '../domain/alertInputs';
import { attributedLocations } from '../lib/routeHolds';
import { armedParkedEpochs, endDrive, forgetDevice, noteBoardFrame, noteParkedLink, sessionDeviceId, setReconnectHook, startTracking, stopTracking, tracking, noteLinkLost, noteLinkUp } from '../lib/tripTracker';
import * as keeper from './linkKeeper';
import { APP_RESTED_PARKED, APP_YIELDED } from '../domain/problems';
import { REBOOT_LOOKBACK_S, connectOrder, reconnectDelayMs, sampleFetchSince, shouldGiveUp } from '../domain/link';
import { isRecentBoot, resetReasonFromWire, resetReasonName } from '../domain/resetReason';
import { lastResetSummary } from '../domain/crashReport';
import { statusExt, statusExtText } from '../domain/statusExt';
import { calibrationCommandEvent } from '../domain/calibrationLog';
import { isUnpopulatedRawState } from '../domain/rawState';
import { configWriteBack, newestBatteryRecord } from '../domain/configWriteBack';
import { DEVICE_WAVEFORM_RING, wantedWaveformKeys } from '../domain/waveformRetry';
import { recoveryMessage } from '../domain/recoverStarts';
import { BulkRefusedError } from '../device/bulkAssembler';
import { CrankListFailedError, isLinkLoss, listCranksRestartingOnStall } from './crankListFetch';
import { crankTableCompleteTo, markCrankListComplete, markCrankListIncomplete } from './crankListMark';

export interface VehicleSummary {
  vehicle: DB.VehicleRow;
  battery: DB.BatteryRow | null;
  device: DB.DeviceRow | null;
  /**
   * This vehicle's board is on another vehicle now (DB.movedBoardForVehicle). `device` stays null, so nothing connects
   * to it or raises alerts from it under this vehicle; the screens read its history from here. Absent otherwise.
   */
  movedBoard?: { deviceId: string; movedToName: string | null; lastCrankS: number; zeroed: number | null };
  /** E19: the preliminary end-of-life card. Absent with no headline resistance or no rating. */
  eol?: PreliminaryEol;
  /** Boards that recorded the vehicles merged into this one (DB.earlierBoardsForVehicle). Absent when there are none. */
  earlierBoards?: DB.EarlierBoard[];
  soh: SohResult | null;
  /**
   * A health figure to SHOW when `soh` has no band (domain provisionalSoh,
   * build 45). Never feeds alerts, the pill or the fleet order.
   */
  sohProvisional?: ProvisionalSoh | null;
  socState: SocState | null;
  lastSample: DB.SampleRow | null;
  /**
   * The reading that counts for the newest rest that has SETTLED
   * (restReadings.latestSettledBest: the latest one off the battery after 4 h
   * parked, else the board's 65-minute reading - never one still settling
   * after a drive), else the newest settled stored row - for the charge
   * fallback. excluded (B5.5): why a data-quality window excludes this rest
   * for 'ocv'/'charge' (vehicleView.restChargeExclusion).
   * ⚠️ E35: the vehicle screen's own last rest, from the same rows and functions (state/restInputs.ts
   * loadShownLastRest), and both screens' charge figure reads it (domain/shownCharge.ts chargeFigureArgs).
   */
  lastRest?: ShownRest | null;
  /** B4.4 (D51, alerts only): fleetCharge's legacySeed - today's seed, read while socState holds no anchor. */
  legacySeed?: SocState | null;
  /**
   * Is the board temperature a measurement at the newest logged row? (plan
   * B1.6; lib/tempHealth.ts liveTempGate: an open temperature annotation, the
   * board's stuck flag, an open frozen run.) False withholds the charge
   * figure's voltage tier. Absent means not judged.
   */
  tempValid?: boolean;
  /**
   * R3: every rested-voltage anchor the SOC gate may use for this vehicle's
   * recent cranks - qualified ocv_readings rows plus each refused crank's own
   * settled pre-crank reading from the log (preCrankLogAnchors). The vehicle
   * screen grades its crank list against these, so it agrees with `soh`.
   */
  crankAnchors?: RestedAnchor[];
  /** SOH-11 / SOH-9 (fleetHealth, B4.1): the wear trend and the change since monitoring began, for the vehicle screen. */
  wear?: WearTrend | null;
  changeSinceStart?: ChangeSinceStart | null;
  /** E45 (d): the battery's learned new-battery reference (fleetHealth), so the history grades against it too. */
  learnedReference?: LearnedReference | null;
  /** E45 (d): why the end-of-life card is withheld (fleetHealth EOL_WITHHELD_LEARNED), or absent. */
  eolWithheld?: string | null;
  /**
   * E45 (b): when the current battery's charge readings begin (shownCharge.batteryChargeFromS), for a replaced
   * battery; absent for a vehicle's first. fleetCharge already left older inputs out of this summary; the screens'
   * chargeFigureArgs leaves them out of the live frame too.
   */
  chargeFromS?: number | null;
  /**
   * E46: the current battery was fitted as a replacement (alertInputs.isReplacementInstall, the alert pass's own test),
   * within alerts.NEW_BATTERY_DAYS. Absent otherwise. With the health figure's basis it decides whether a low figure is
   * worded as wear or as a rating to check on the label (ui/statusWords newBatteryOnRating).
   */
  batteryReplaced?: true;
  /** When this board's last sync succeeded and last failed (domain/syncHealth.ts). */
  syncHealth?: SyncHealth | null;
  /**
   * chargeFigure's other inputs (B3.2, fleetCharge.ts chargeInputsFor): when the engine stopped (as the
   * log shows it; socCharge.stopForReading turns it into stopS for a reading), the board's count, the
   * board's calibration. Absent: the 65-minute bound, no board tier, an unzeroed calibration.
   */
  chargeInputs?: ChargeInputs | null;
  openAlerts: number;
  worstSeverity: 'info' | 'warn' | 'critical' | null;
}

interface AppState {
  ready: boolean;
  /**
   * Why init() could not bring the app up - the database would not open, a
   * migration failed, the fleet could not be read - or null. Rendered by the
   * fleet tab ahead of the empty state with a Retry that calls init() again.
   * ⚠️ ready IS STILL SET TO true BESIDE IT: a spinner that never ends and a
   * fleet with no cards were the two ways this used to look (W2-056).
   */
  startupError: string | null;
  /**
   * Which step of init() failed: 'open' (DB.db()) or 'load' (everything after
   * a good open - listener registration and refreshFleet; the demo purge
   * catches its own errors). null when nothing failed. The startup card names
   * the database only for 'open'.
   */
  startupPhase: 'open' | 'load' | null;
  fleet: VehicleSummary[];
  /**
   * F1 fast-start: ms epoch when the fleet ON SCREEN was computed, while it is the one kept from an earlier
   * launch (src/state/fleetCache.ts); null once this launch's own refreshFleet has replaced it. The home
   * and vehicle screens say "Updating… (as of HH:MM)" while it is set (fleetCacheLine), and runAlertPass
   * refreshes before it judges anything.
   */
  fleetCachedAt: number | null;
  /** Why the refresh behind a cached fleet failed, or null. Shown with the cached figures' time, never alone. */
  fleetRefreshError: string | null;
  alerts: DB.AlertRow[];

  /* connection */
  transport: Transport | null;
  connection: ConnectionState;
  telemetry: Telemetry | null;
  liveSoc: SocState | null;
  activeDeviceId: string | null;
  activeVehicleId: string | null;
  syncProgress: TransportProgress | null;
  lastError: string | null;
  /** Why the last background sync failed, or null. Never shown as a dialog. */
  autoSyncError: string | null;
  /** Why the last cloud mirror failed or was skipped, or null. */
  cloudError: string | null;
  /** When the cloud mirror last succeeded, ms epoch, or null. */
  cloudSyncedAt: number | null;
  /**
   * When the alert pass last finished, ms epoch, or null before the first pass of this launch (B5.4). The pass
   * runs only after a board sync and on live telemetry, so the Alerts tab's empty state says when it last ran
   * (or that it has not run) rather than asserting every battery is in range.
   */
  alertsCheckedAt: number | null;
  /**
   * What the last cloud push reported, or null before the first. The settings
   * screen's "Sync now" reads this instead of calling syncToCloud itself in
   * parallel with the poll (appA:APP-06 item 6): one mutex, one result.
   */
  lastPush: SyncResult | null;
  /** True when there is local data the cloud has not accepted yet. */
  cloudPending: boolean;
  /** A cloud push is running now (mirrors the module mutex, for the UI). */
  cloudPushing: boolean;
  /** Mirror local data to the cloud. Never throws. */
  pushToCloud(): Promise<void>;

  init(): Promise<void>;
  refreshFleet(): Promise<void>;
  /**
   * Connect to a board. `origin` says who asked (E43): 'user' - a screen, the
   * default - starts a user session that wins over everything automatic;
   * 'drive' and 'auto' are the app's own (a route recording, a reconnect).
   * `expect`: the device id the caller believes this peripheral is; any other
   * board is refused before anything is written.
   */
  connectTo(d: DiscoveredDevice, vehicleId: string | null, opts?: { origin?: keeper.ConnectOrigin; expect?: string }): Promise<void>;
  /** Reconnect to an already-paired monitor if one is in range. */
  autoConnectNearby(): Promise<void>;

  /**
   * Reconnect if nothing is connected and the user did not ask to be
   * disconnected.
   *
   * ⚠️ autoConnectNearby ALONE WAS NOT ENOUGH, which the firmware update made
   * obvious: it runs on launch and on foreground, and neither happens when the
   * board reboots mid-session. The monitor came back, the app did not, and the
   * only way out was a manual Reconnect on a screen the user had to find.
   */
  reconnectIfIdle(): Promise<void>;

  /** True only after the user tapped Disconnect. Cleared by any connect. */
  userDisconnected: boolean;
  /** Disconnect because the user asked. Suppresses auto-reconnect until they connect again. */
  disconnectByUser(): Promise<void>;

  /* ---- link supervision ------------------------------------------------ *
   * ⚠️ THE RADIO DROPPING IS THE NORMAL CASE, NOT THE EXCEPTION. The board is
   * under a bonnet and the phone is in a pocket on the other side of an engine
   * block; BLE will be lost on most drives. Until now nothing retried after an
   * unexpected drop - reconnect fired only on app foreground and on two
   * screens - so the app stayed disconnected until the user noticed, which on
   * 2026-09-27 was an hour of a drive nobody recorded. */

  /** True while a reconnect is scheduled or being attempted. */
  reconnecting: boolean;
  /** Consecutive failed attempts since the link dropped. Zero when connected. */
  reconnectAttempts: number;
  /** ms-epoch of the next scheduled attempt, or null when none is pending. */
  nextRetryAt: number | null;
  /** Stop the retry loop without forbidding a later manual connect. */
  stopReconnecting(): void;
  /** Try now, cancelling any pending backoff. Never throws. */
  retryNow(): Promise<void>;
  disconnect(): Promise<void>;
  /**
   * `waveformsMissed` is how many traces the board still holds that this pass
   * could not download; they are asked for again next time. Zero traces and
   * N traces we could not fetch used to render identically.
   */
  sync(): Promise<{ cranks: number; samples: number; waveforms: number; waveformsMissed: number }>;
  /** Sync only if the device has something the phone does not. Never throws. */
  syncIfNeeded(periodic?: boolean): Promise<void>;
  /**
   * "Recover missing starts from the monitor": re-list EVERY crank the
   * connected board holds, from seq 0, and store the ones this phone does not
   * have (same board seq AND start time - src/domain/crankKey.ts), with their
   * traces where the board still holds them. Never changes or deletes a row,
   * never moves the sync watermark, idempotent. Never throws: a refusal or a
   * failure comes back as `status: 'refused'` with the reason.
   */
  recoverMissingCranks(): Promise<CrankRecoveryResult>;
  sendCommand(cmd: Command, arg?: Uint8Array): Promise<void>;

  /* demo */
  /**
   * Archive a vehicle: hide it from the fleet and keep every measurement
   * taken through it. Re-pairing the same monitor later finds its history.
   */
  archiveVehicle(vehicleId: string): Promise<void>;
  simStartEngine(): void;
  simSetScenario(s: SimScenario): void;
  simAdvanceHours(h: number): void;
  simSetTimeScale(x: number): void;
}

let telemetryUnsub: (() => void) | null = null;
// One autosync at a time. Telemetry arrives every 500 ms, so without this a
// slow transfer would be re-entered several times before the first finished.
let autoSyncInFlight = false;
/** The last SetAckedSeq sent per board this session, so an unchanged watermark is not re-sent every 2 min. */
const ackedSent = new Map<string, number>();
let autoSyncTimer: ReturnType<typeof setInterval> | null = null;
let cloudPushInFlight = false;
let netPoll: ReturnType<typeof setInterval> | null = null;
void netPoll;
/** init() registers its AppState, realtime and network-poll listeners once; a Retry re-runs the rest. */
let listenersRegistered = false;
let connUnsub: (() => void) | null = null;

/* ---- reconnect backoff ------------------------------------------------- *
 * ⚠️ BOUNDED, AND IT STOPS CLIMBING RATHER THAN STOPPING. A car park is not a
 * permanent failure - the board is fine and the phone will be back beside it -
 * so the loop settles at one attempt a minute instead of giving up, which is
 * cheap on a radio that is already awake for the scan. What it must never do
 * is retry in a tight loop: each failed CoreBluetooth connect costs a 12 s
 * timeout, so an unbacked-off retry is a permanent radio wake.
 *
 * ⚠️ THE FIRST STEP IS SHORT ON PURPOSE. Most real drops are a momentary range
 * or interference event and the board is still right there; waiting 30 s for
 * the first retry turns a two-second gap into a half-minute hole in the drive.
 */
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectInFlight = false;
let reconnectStartedAt = 0;

function cancelReconnect() {
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  reconnectStartedAt = 0;
}

/**
 * Release a transport the radio has already dropped, WITHOUT tearing down the
 * session it belongs to.
 *
 * ⚠️ THE STALE TRANSPORT WAS THE WHOLE AUTO-CONNECT BUG. On an unexpected drop
 * the connection handler set `connection.phase` and nothing else, so
 * `state.transport` stayed non-null for ever - and autoConnectNearby's first
 * guard is `if (st.transport) return`. Every automatic attempt therefore
 * returned immediately while a MANUAL connect worked every time, because
 * connectTo calls disconnect() first and that is the only thing that ever
 * cleared it. That is exactly the "sometimes it wants to auto connect and
 * sometimes it doesn't" report, and it was not intermittent at all.
 *
 * ⚠️ IT DELIBERATELY KEEPS activeDeviceId AND activeVehicleId. Those are what
 * the retry reconnects TO and what a drive in progress is still being recorded
 * against; full disconnect() clears them, which is why it must not be used
 * here. It also calls stopTracking(), and a drive must outlive the radio.
 */
function releaseDroppedTransport() {
  telemetryUnsub?.(); telemetryUnsub = null;
  connUnsub?.(); connUnsub = null;
  if (autoSyncTimer) { clearInterval(autoSyncTimer); autoSyncTimer = null; }
  useApp.setState({ transport: null, telemetry: null });
}

/** Schedule the next attempt, or run one now if `immediate`. */
function scheduleReconnect(immediate = false) {
  // ⚠️ READ THE START BEFORE CANCELLING, because cancelReconnect() zeroes it.
  // Getting this backwards restarted the give-up clock on every scheduled
  // attempt, which is an unbounded loop wearing a bound's clothes.
  const prevStart = reconnectStartedAt;
  cancelReconnect();
  const st = useApp.getState();
  if (st.userDisconnected || st.transport) return;
  reconnectStartedAt = (prevStart !== 0 && !immediate) ? prevStart : Date.now();

  const attempts = st.reconnectAttempts;
  const delay = immediate ? 0 : reconnectDelayMs(attempts);
  useApp.setState({ reconnecting: true, nextRetryAt: Date.now() + delay });

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void (async () => {
      // ⚠️ ONE ATTEMPT AT A TIME. autoConnectNearby walks the fleet and each
      // miss costs a radio timeout, so a second overlapping pass would double
      // the wake time and can leave the transport in a state neither screen
      // expects. This flag covers the timer's own re-entry; autoConnectNearby
      // itself returns while a connect is pending (connectsPending), and
      // connectTo serialises whatever still gets through.
      if (reconnectInFlight) return;
      reconnectInFlight = true;
      try {
        const cur = useApp.getState();
        if (cur.userDisconnected || cur.transport) {
          useApp.setState({ reconnecting: false, nextRetryAt: null, reconnectAttempts: 0 });
          return;
        }
        useApp.setState({ nextRetryAt: null });
        await useApp.getState().autoConnectNearby();
      } catch { /* the schedule below is the retry; a throw here is not fatal */ }
      finally { reconnectInFlight = false; }

      const after = useApp.getState();
      if (after.transport) {
        useApp.setState({ reconnecting: false, nextRetryAt: null, reconnectAttempts: 0 });
      } else if (!after.userDisconnected && !shouldGiveUp(reconnectStartedAt, Date.now())) {
        useApp.setState({ reconnectAttempts: after.reconnectAttempts + 1 });
        scheduleReconnect();
      } else {
        useApp.setState({ reconnecting: false, nextRetryAt: null });
      }
    })();
  }, delay);
}
let socPersistCounter = 0;

/**
 * ⚠️ THE LIVE TEMPERATURE GATE (plan B1.6, D6). The telemetry handler runs
 * twice a second and cannot read the database per frame, so whether the board
 * temperature is a measurement right now is decided after each sync and on
 * connect (lib/tempHealth.ts liveTempGate: an open temperature annotation, the
 * board's TEMP_STUCK flag, an open frozen run in the log) and read here. A
 * null tempC on the frame is invalid whatever this says.
 */
let tempGate: { deviceId: string | null; valid: boolean; sinceS: number | null } = { deviceId: null, valid: true, sinceS: null };
/** RawFlag.TEMP_STUCK (firmware 0.33.0+) from the last RawState read, per device. */
const boardTempStuck = new Map<string, boolean>();

/**
 * Recompute the live gate for `deviceId`. Never throws.
 *
 * ⚠️ A FAILED JUDGEMENT IS NOT A VALID ONE (B3.2, from the B1.6 review). This
 * used to keep the previous verdict on a failure - which could belong to
 * another device, or be "valid" from before a freeze began - so a persistent
 * database error left the gate open for ever. Not judged = not valid: the
 * frame then counts with no OCV pull and no re-anchor until a refresh succeeds.
 */
async function refreshTempGate(deviceId: string): Promise<void> {
  try {
    const g = await liveTempGate(deviceId, { tempStuck: boardTempStuck.get(deviceId) === true });
    tempGate = { deviceId, valid: g.valid, sinceS: g.sinceS };
  } catch {
    tempGate = { deviceId, valid: false, sinceS: null };
  }
  await refreshChargeGate(deviceId);
}

/**
 * ⚠️ THE CHARGE GATE (B3.2): is the newest logged row inside a live annotation
 * whose plan 4.2 purposes include 'charge' (RAIL, BOOT_BURST, GROUND_TEST,
 * INSTALL_CHANGE, ...)? While it is, live frames step with chargeExcluded: the
 * phone's count adds no charge for them and is withheld as faulted until its
 * next 12-hour re-anchor. Judged with the temperature gate, after each sync. A
 * failed judgement excludes (not judged = not trusted). The legacy fields are
 * not affected (D51).
 */
const chargeExcludedNow = new Map<string, boolean>();
async function refreshChargeGate(deviceId: string): Promise<void> {
  try {
    const newest = (await DB.latestSample(deviceId, 0))?.epoch_s ?? null;
    const anns = await DB.listAnnotations(deviceId);
    chargeExcludedNow.set(deviceId, newest != null && excludedAt(anns, deviceId, newest, 'charge'));
  } catch {
    chargeExcludedNow.set(deviceId, true);
  }
}

/**
 * The board's calibration as the live counter needs it (shunt for the current
 * guard, volts calibrated for an anchor), from the Config read at connect.
 */
const liveCal = new Map<string, { shuntMicroOhm: number | null; voltsCalibrated: boolean }>();
/**
 * E45 (e): the install date each connected board last reported (or was sent) this session, so the device sync re-runs
 * the battery write-back only when the phone's current battery no longer matches it - one Config read, only then.
 */
const boardInstalledAt = new Map<string, number | null>();


/**
 * ⚠️ A CONNECT COUNT IS RE-JUDGED ON THE LOG OF ITS GAP (B3.2, C5). The count
 * a phone installs at connect - a persisted one, or a 12-hour seed - rests on
 * time the phone did not watch: from the save (or the reading) to now. The
 * log that covers that time arrives with this connection's first sync, so
 * the count is judged again then: a row at 13.2 V or above, |I| >= 0.5 A or a
 * crank in the gap (or a gap the log does not cover) drops the count, if the
 * live count still rests on that same anchor. The legacy fields are untouched.
 */
const countGapRecheck = new Map<string, { fromS: number; toS: number; anchorEpochS: number | null; anchorKind: string | null }>();

async function recheckCountGap(deviceId: string, get: () => AppState, set: (p: Partial<AppState>) => void): Promise<void> {
  const r = countGapRecheck.get(deviceId);
  if (!r) return;
  countGapRecheck.delete(deviceId);
  let used = true;
  try {
    const rows = await DB.listSamples(deviceId, r.fromS - 60, r.toS);
    const cranks = (await DB.listCranks(deviceId, 20)).map((c) => c.epochS);
    const g = gapShowsActivity(rows, cranks, r.fromS, r.toS);
    used = g.active || !g.covered;
  } catch { used = true; }
  if (get().activeDeviceId !== deviceId) return;
  const cur = get().liveSoc;
  const c = cur?.count;
  const same = !!cur && !!c?.anchored && c.anchorEpochS === r.anchorEpochS && c.anchorKind === r.anchorKind;
  if (used && same && cur && c) {
    const dropped: SocState = { ...cur, count: { ...c, anchored: false, soc: 0, gapUnverifiedFromS: null } };
    set({ liveSoc: dropped });
    await persistSocState(deviceId, dropped);
  } else if (same && cur && c && c.gapUnverifiedFromS != null) {
    // A clean check: the count may be shown from here.
    set({ liveSoc: { ...cur, count: { ...c, gapUnverifiedFromS: null } } });
  }
  // Checked (clear, refused, or the count it belonged to is gone): the persisted mark has done its job.
  await clearGapUnverified(deviceId);
}

/**
 * ⚠️ A SEED ONLY FROM A MEASURED TEMPERATURE (plan B1.6): the board's stuck
 * flag, a temperature annotation or a frozen run at the reading refuse it.
 * The live frame also records the board's flag for the live gate.
 */
async function liveSeedTemp(deviceId: string, raw: RawEstimatorState): Promise<{ tempValid: boolean }> {
  if (!isUnpopulatedRawState(raw)) boardTempStuck.set(deviceId, raw.tempStuck === true);
  const tv = await tempValidAt(deviceId, raw.lastOcvEpoch, raw.lastOcvTempC, { tempStuck: raw.tempStuck });
  return { tempValid: tv.valid };
}
async function rowSeedTemp(deviceId: string, row: { epoch_s: number; temp_c: number | null } | null): Promise<{ tempValid: boolean }> {
  return { tempValid: row ? (await tempValidAt(deviceId, row.epoch_s, row.temp_c)).valid : true };
}

/**
 * ⚠️ A CONNECT SEED IS JUDGED TWICE (B1.6 review). connectTo judges the
 * reading it seeds from on the phone's log AS IT IS AT CONNECT - and in the
 * normal flow (park overnight, connect in the morning) that log stops at last
 * night's drive, so a freeze that began during the rest is invisible to the
 * parked rule. So the seed's reading is remembered here and judged again by
 * sync() once that sync's samples have landed; if it is now refused and the
 * live state still rests on that seed (no re-anchor since), the state loses
 * its anchor - the gauge says "not measured" rather than a percentage at a
 * temperature nobody measured - and is saved at once, so the fleet refresh
 * that follows reads the corrected state. In memory: the next connect reads
 * the board again.
 */
const seedRecheck = new Map<string, { epochS: number; tempC: number | null; tempStuck: boolean }>();

/**
 * ⚠️ AND UNTIL THAT SYNC, THE LIVE GATE HAS NOT JUDGED ANYTHING (B1.6 review
 * round 2). The gate computed at connect reads the same pre-sync log, so it
 * says "valid" through a freeze it cannot see - and a seed carries the
 * board's rested_s (43,200 s for its 12-hour reading), so the FIRST quiet
 * frame after connect hard re-anchored at that frame's stuck temperature,
 * twice a second, while the sync was still fetching the night; recheckSeed
 * then read the fresh anchor as "re-anchored since, at a measured
 * temperature" and kept it. So from connect until the first sync of THIS
 * connection has landed its samples, re-judged the gate and re-judged the
 * seed, frames step with holdCorrection: counted, no OCV pull, no re-anchor,
 * no live OCV row. Keyed by the transport, so a sync left over from an
 * earlier connection cannot clear it. A sync that never completes leaves it
 * held - no anchor, the safe direction.
 */
const gateUnjudged = new Map<string, unknown>();

/** How far the live anchor may have drifted from the seed's epoch and still be that seed (stepSoc counts dt, not the wall clock). */
const SEED_RECHECK_SLACK_S = 300;

async function recheckSeed(deviceId: string, get: () => AppState, set: (p: Partial<AppState>) => void): Promise<void> {
  const r = seedRecheck.get(deviceId);
  if (!r) return;
  seedRecheck.delete(deviceId);
  let valid = true;
  try { valid = (await tempValidAt(deviceId, r.epochS, r.tempC, { tempStuck: r.tempStuck })).valid; } catch { return; }
  if (valid || get().activeDeviceId !== deviceId) return;
  const cur = get().liveSoc;
  if (!cur || !cur.anchored) return;
  const anchorS = Math.floor(Date.now() / 1000) - cur.secondsSinceAnchor;
  // Re-anchored since: frames are held until after this runs (gateUnjudged),
  // so within this connection that cannot happen; kept as a guard.
  if (Math.abs(anchorS - r.epochS) > SEED_RECHECK_SLACK_S) return;
  // The count seeded from the same reading goes with it (B3.2).
  const c = cur.count;
  const fromThisSeed = c?.anchored && c.anchorKind === 'seed12h' && c.anchorEpochS === r.epochS;
  const revoked: SocState = {
    ...cur, anchored: false, confidence: Math.min(cur.confidence, 0.2),
    ...(fromThisSeed && c ? { count: { ...c, anchored: false, soc: 0 } } : {}),
  };
  set({ liveSoc: revoked });
  await persistSocState(deviceId, revoked);
}

/**
 * ⚠️ THE COUNT'S OWN SEED IS JUDGED AGAIN, WHATEVER THE LEGACY PICK WAS (B3.2 review round 3). The count
 * rides with the freshest anchored count among the candidates (freshestCount), the legacy fields with
 * pickSocSeed - and pickSocSeed keeps the persisted legacy state whenever its connected-seconds age is no
 * larger than the seed's, which is any connect a few hours after the board's 12-hour reading. seedRecheck
 * was armed only when the LEGACY pick was the seed, so a count taken from that same seed was never judged
 * on the synced log: a freeze that began during the rest left it anchored at the stuck temperature and the
 * vehicle screen (then the home card, from the save) showed "measured 89 %, Rough". So the count's seed
 * reading is remembered apart from the legacy one, and recheckCountSeed revokes the count - only the count -
 * when the reading's temperature is now refused, or when the check itself fails (an unjudged anchor is not
 * shown). Also armed for a PERSISTED seed12h count whose unchecked gap reaches back to its own reading: the
 * connect that seeded it dropped before its first sync, so its temperature was never judged either.
 */
const countSeedRecheck = new Map<string, { epochS: number; tempC: number | null; tempStuck: boolean }>();

async function recheckCountSeed(deviceId: string, get: () => AppState, set: (p: Partial<AppState>) => void): Promise<void> {
  const r = countSeedRecheck.get(deviceId);
  if (!r) return;
  countSeedRecheck.delete(deviceId);
  let valid = false;
  try { valid = (await tempValidAt(deviceId, r.epochS, r.tempC, { tempStuck: r.tempStuck })).valid; } catch { valid = false; }
  // ⚠️ B5.5 (review round 6): and the seed's rest under no window excluding 'ocv' or 'charge' (countSeedExclusion,
  // fleetCharge's rule), judged on the annotations as they stand after the sync. Unreadable: the check fails closed.
  if (valid) {
    const live = get().liveSoc?.count;
    try { valid = countSeedExclusion(await DB.listAnnotations(deviceId), deviceId, live) == null; } catch { valid = false; }
  }
  if (valid || get().activeDeviceId !== deviceId) return;
  const cur = get().liveSoc;
  const c = cur?.count;
  if (!cur || !c?.anchored || c.anchorKind !== 'seed12h' || c.anchorEpochS !== r.epochS) return;
  const revoked: SocState = { ...cur, count: { ...c, anchored: false, soc: 0, gapUnverifiedFromS: null } };
  set({ liveSoc: revoked });
  await persistSocState(deviceId, revoked);
}

/**
 * ⚠️ "TEMPERATURE UNAVAILABLE" OUTLIVES THE LIVE STATE (B1.6 review). soc_state
 * has no column for it (B3.2 adds anchor_temp_valid), so saveSocState dropped
 * it, and the home card, the vehicle screen when not live and the alert
 * context - which all read the persisted state - showed the uncapped label.
 * It is kept per device in sync_state (a per-install key, like
 * 'problems:seen'): the epoch the counter's temperature stopped being a
 * measurement, 0 while it is one. Written when it changes, never per frame.
 */
export const SOC_TEMP_INVALID_SCOPE = 'soc:temp_invalid_since';
const tempInvalidWritten = new Map<string, number>();

function persistTempInvalid(deviceId: string, s: SocState): void {
  const v = s.tempValid === false ? (s.tempInvalidSinceS ?? Math.floor(Date.now() / 1000)) : 0;
  if (tempInvalidWritten.get(deviceId) === v) return;
  tempInvalidWritten.set(deviceId, v);
  void DB.setSyncWatermark(SOC_TEMP_INVALID_SCOPE, deviceId, v).catch(() => { tempInvalidWritten.delete(deviceId); });
}

/** The earliest finite epoch of the arguments, or null. */
function earliest(...xs: (number | null | undefined)[]): number | null {
  const f = xs.filter((x): x is number => x != null && Number.isFinite(x) && x > 0);
  return f.length ? Math.min(...f) : null;
}

/**
 * `s` with the persisted "temperature unavailable since", and the live gate's
 * verdict, laid over it: tempValid false and the earliest known start when
 * either says the temperature is not a measurement. Never throws.
 */
async function withTempValidity(deviceId: string, s: SocState | null, gate?: { valid: boolean; sinceS: number | null }): Promise<SocState | null> {
  if (!s) return s;
  let since = 0;
  try { since = await DB.syncWatermark(SOC_TEMP_INVALID_SCOPE, deviceId); } catch { since = 0; }
  const gateInvalid = gate != null && !gate.valid;
  if (!(since > 0) && !gateInvalid) return s;
  return {
    ...s, tempValid: false,
    tempInvalidSinceS: earliest(since > 0 ? since : null, gateInvalid ? gate!.sinceS : null,
      s.tempValid === false ? s.tempInvalidSinceS : null),
  };
}

/** Exported for tests: the gate the telemetry handler reads. */
export function liveTempGateState(): { deviceId: string | null; valid: boolean; sinceS: number | null } {
  return { ...tempGate };
}
/**
 * Per device, the crank seqs the board has answered "no crank with that seq"
 * (FRAME_ERROR code 1) this session: the ring has rotated them out, so they
 * are not re-requested and not counted as misses. In memory on purpose - a
 * refusal is a fact about the board NOW, and the next launch may find a
 * different ring.
 */
const refusedWaveforms = new Map<string, Set<number>>();

/**
 * Say what DB.placeCranks did that is not routine: starts stored under a
 * re-key because the board restarted its numbering, and starts that could not
 * be stored at all. ⚠️ NEVER SILENT: the second is the one way a listed crank
 * still does not reach the table, and it must be findable afterwards.
 */
function reportPlacement(deviceId: string, placed: DB.CrankPlacementResult, source: 'sync' | 'recovery'): void {
  const rekeyed = placed.inserted.filter((p) => p.rekeyed).length;
  if (rekeyed) {
    logEvent({
      category: 'sync', severity: 'info', code: 'sync.cranks_renumbered', deviceId,
      message: `${rekeyed} start${rekeyed === 1 ? '' : 's'} from a monitor that restarted its numbering stored under ${rekeyed === 1 ? 'its' : 'their'} own key (${source})`,
    });
  }
  if (placed.unplaceable.length) {
    const n = placed.unplaceable.length;
    logEvent({
      category: 'sync', severity: 'warning', code: 'sync.cranks_unplaceable', deviceId,
      message: `${n} start${n === 1 ? '' : 's'} not stored: ${placed.unplaceable[0].reason}`,
      detail: placed.unplaceable.map((u) => `board #${u.boardSeq} epoch ${u.epochS ?? 'unknown'}`).join('\n'),
    });
  }
}

/** What "Recover missing starts from the monitor" found. */
export type CrankRecoveryResult =
  | { status: 'refused'; message: string }
  | {
      status: 'done'; message: string;
      /** Starts stored that this phone did not have. */
      found: number;
      /** Of those, how many now have their full trace. */
      withTraces: number;
      /** Records the board listed above the phone's newest number: the next sync collects those (with traces). */
      newer: number;
      /** Different starts with no time to key them by: not stored, and said so. */
      unplaceable: number;
    };

let realtimeChannel: { unsubscribe: () => void } | null = null;
/** S1: the account's broadcast channel ("synced" cues between the phones), its debounce and its install id. */
const SYNCED_CHANNEL = 'synced';
const INSTALL_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
let syncedChannel: { send: (m: any) => Promise<any> } | null = null;
let syncedDebounce: ReturnType<typeof setTimeout> | null = null;
/** A "synced" cue arrived while this phone's own sync was running: pull once more when it ends. */
let pullAfterPush = false;
/** When this phone's own cloud sync last finished (ms): realtime cues just after it are its own echo. */
let lastOwnPushEndedAt = 0;
/** How long after its own sync a phone treats realtime cues as its own echo. */
export const ECHO_QUIET_MS = 5_000;
let realtimeDebounce: ReturnType<typeof setTimeout> | null = null;

/**
 * ⚠️ ONE FLEET REFRESH AT A TIME, AND A CALL NEVER GETS AN OLDER ONE (F1). The home tab's focus effect and
 * init() both refreshed at launch, side by side, so the first launch paid for two cold refreshes at once; and
 * two overlapping refreshes could land in either order, the one that read the database FIRST painting
 * last. Now a call made while a refresh runs waits for ONE more refresh that starts after the running one
 * ends (shared by every call made meanwhile), so whatever the caller wrote before calling is in the fleet
 * it awaits, and refreshes never overlap.
 */
let refreshRunning: Promise<void> | null = null;
let refreshQueued: Promise<void> | null = null;
/** Refreshes completed this launch: a cached fleet is shown only before the first. */
let refreshesCompleted = 0;

/** Open alert count and worst severity for one vehicle, from the alert rows. */
function alertSummaryFor(alerts: readonly DB.AlertRow[], vehicleId: string): Pick<VehicleSummary, 'openAlerts' | 'worstSeverity'> {
  const mine = alerts.filter((a) => a.vehicle_id === vehicleId);
  const worst = mine.reduce<'info' | 'warn' | 'critical' | null>((w, a) => {
    if (a.severity === 'critical') return 'critical';
    if (a.severity === 'warn' && w !== 'critical') return 'warn';
    return w ?? (a.severity as any);
  }, null);
  return { openAlerts: mine.length, worstSeverity: worst };
}


export const useApp = create<AppState>((set, get) => ({
  ready: false,
  startupError: null,
  startupPhase: null,
  fleet: [],
  fleetCachedAt: null,
  fleetRefreshError: null,
  alerts: [],
  transport: null,
  userDisconnected: false,
  reconnecting: false,
  reconnectAttempts: 0,
  nextRetryAt: null,
  connection: { phase: 'disconnected' },
  telemetry: null,
  liveSoc: null,
  activeDeviceId: null,
  activeVehicleId: null,
  syncProgress: null,
  lastError: null,
  autoSyncError: null,
  cloudError: null,
  cloudSyncedAt: null,
  alertsCheckedAt: null,
  lastPush: null,
  cloudPending: false,
  cloudPushing: false,

  async init() {
    /* ⚠️ init() HAD NO FAILURE PATH. `await DB.db()` rejected on a phone whose
     * database would not open and the rejection went nowhere: ready stayed
     * false, the fleet tab rendered no cards, no spinner and no message, and
     * "Add a monitor" then failed deep in connectTo with whatever SQLite said.
     * The verifier widened it: refreshFleet makes ten awaited DB calls per
     * vehicle and a malformed row there left the app in the same state. So the
     * whole of init is one try; the failure is recorded, ready is set so the
     * screen renders it, and init is re-entrant from a Retry button - the
     * listeners below register once, whatever the attempt count (W2-056). */
    set({ startupError: null, startupPhase: null });
    let phase: 'open' | 'load' = 'open';
    try {
      await DB.db();
      phase = 'load';
      if (!listenersRegistered) {
        listenersRegistered = true;
        // (The geofence's reconnect hook is set at module load now - E43: a
        // background launch may never mount a view, so never run init().)
        // ⚠️ THE MIRROR HAS TO CATCH UP WITHOUT THE MONITOR PRESENT. Until now the
        // only things that triggered a cloud push were a device sync and a timer
        // that runs while BLE is connected - so a crank recorded in an underground
        // car park, with the phone offline, stayed on the phone until the next time
        // the user happened to be both in signal AND standing next to the car.
        // Foreground and network-recovery are the two moments that actually
        // correlate with having service.
        RNAppState.addEventListener('change', (st) => {
          // E43: the link keeper follows the app's state (the foreground clears a parked car's rest).
          keeper.onAppState(st);
          if (st === 'active') {
            void get().pushToCloud();
            // ⚠️ FOREGROUND IS THE RIGHT MOMENT AND THE ONLY FREE ONE. Opening the
            // app beside the car is exactly when a connection is wanted, and it
            // costs nothing when the board is out of range - the scan simply finds
            // nothing. Doing it on a timer instead would run the radio in a
            // building all day for a car on a driveway.
            void get().autoConnectNearby();
          }
        });
        // ⚠️ THE IDLE CASE MATTERS AS MUCH AS THE BACKLOG. This returned early
        // unless something was waiting to upload, so a phone with nothing to send
        // never PULLED either - and the pull is how a second phone learns that the
        // first one added a vehicle. Left open, it would sit showing a stale fleet
        // indefinitely while reporting itself perfectly synced.
        //
        // Two cadences: a minute while there is a backlog, five minutes otherwise.
        // Not one minute for both - an idle sync is a round trip that usually
        // changes nothing, and pushToCloud checks the network and holds a mutex, so
        // the cost of the quiet path is worth keeping small.
        // ⚠️ REALTIME IS A CUE TO RE-PULL, NOT THE PAYLOAD. The event carries the
        // changed row, but applying it directly would be a second write path into
        // SQLite with its own conflict rules, racing the one in pullEverything.
        // Any change just triggers the sync that already exists, so exactly one
        // place decides how remote and local reconcile.
        //
        // ⚠️ DEBOUNCED, BECAUSE A SYNC IS ITSELF A BURST OF CHANGES. Pushing 200
        // cranks emits 200 events and this phone hears its OWN writes back, so an
        // undebounced handler would answer its own upload with another sync, which
        // uploads again. Two seconds collapses a burst into one pull.
        const sb = supabase();
        if (sb) {
          // ⚠️ removeChannel, NOT unsubscribe, AND A RE-ENTRY GUARD. supabase-js
          // caches channels BY TOPIC, so sb.channel('fleet-changes') hands back the
          // SAME object every time - and once it has been subscribed, adding
          // another .on() throws "cannot add postgres_changes callbacks after
          // subscribe()". attach() runs twice on every launch (once from
          // getSession, once from the INITIAL_SESSION auth event), so this threw on
          // the second call and realtime silently never worked. unsubscribe() alone
          // does not evict it from the registry; removeChannel does.
          //
          // Neither tsc nor the test suite can see this - it is a runtime contract
          // of the client library. The simulator caught it.
          const CHANNEL = 'fleet-changes';
          let attaching = false;
          const attach = async (signedIn: boolean, ownerId: string | null = null) => {
            if (attaching) return;
            attaching = true;
            try {
              // ⚠️ ASK THE CLIENT, DO NOT TRUST OUR OWN HANDLE. A hot reload resets
              // this module's variables while the supabase client - created in a
              // different module and cached there - keeps the channel registered.
              // So realtimeChannel reads null, the removal is skipped, and
              // sb.channel() hands back the still-subscribed instance, which throws
              // on the next .on(). Removing by TOPIC is correct however we got
              // here, including paths that never set our variable at all.
              for (const existing of sb.getChannels()) {
                if (existing.topic === `realtime:${CHANNEL}` || existing.topic.startsWith(`realtime:${SYNCED_CHANNEL}:`)) await sb.removeChannel(existing);
              }
              realtimeChannel = null;
              syncedChannel = null;
              if (!signedIn) return;
              // S1 (Chris, 2026-10-22): the explicit cue. After a sync that uploaded rows, a phone says so on
              // its account's broadcast channel; the other phone pulls. Broadcast does not echo to the sender
              // (self: false), needs no migration, and carries no data - only "pull now".
              if (ownerId) {
                const bc = sb.channel(`${SYNCED_CHANNEL}:${ownerId}`, { config: { broadcast: { self: false } } });
                bc.on('broadcast' as any, { event: 'synced' }, (msg: any) => {
                  if (msg?.payload?.install === INSTALL_ID) return;
                  if (syncedDebounce) clearTimeout(syncedDebounce);
                  syncedDebounce = setTimeout(() => {
                    // A sync already running may have missed what the other phone just sent: one more after it.
                    if (cloudPushInFlight) pullAfterPush = true;
                    else void get().pushToCloud();
                  }, 1000);
                });
                bc.subscribe();
                syncedChannel = bc as any;
              }
              const ch = sb.channel(CHANNEL);
              for (const table of ['vehicles', 'batteries', 'crank_events', 'alerts']) {
                // No owner filter: RLS already scopes the stream to this account,
                // and a DELETE under the default replica identity carries only the
                // key, so an owner_id filter would silently drop deletions.
                ch.on('postgres_changes' as any, { event: '*', schema: 'public', table }, () => {
                  // ⚠️ NOT OUR OWN ECHO (S1, Chris 2026-10-22). This phone's own upserts come back here; a
                  // cue during our own sync, or within ECHO_QUIET_MS after it, is that echo, and answering
                  // it started another full sync that echoed again. The other phone's next sync, or the
                  // 60 s poll, still brings anything that landed in that window.
                  if (cloudPushInFlight || Date.now() - lastOwnPushEndedAt < ECHO_QUIET_MS) return;
                  if (realtimeDebounce) clearTimeout(realtimeDebounce);
                  realtimeDebounce = setTimeout(() => { void get().pushToCloud(); }, 2000);
                });
              }
              ch.subscribe();
              realtimeChannel = ch as any;
            } finally { attaching = false; }
          };
          void sb.auth.getSession().then(({ data }) => attach(!!data.session, data.session?.user?.id ?? null)).catch(() => {});
          sb.auth.onAuthStateChange((_e, session) => { void attach(!!session, session?.user?.id ?? null); });
        }

        netPoll = setInterval(async () => {
          const { cloudPending, cloudSyncedAt } = get();
          const stale = Date.now() - (cloudSyncedAt ?? 0) > 5 * 60_000;
          if (!cloudPending && !stale) return;
          try {
            const net = await Network.getNetworkStateAsync();
            if (net.isInternetReachable) void get().pushToCloud();
          } catch { /* nothing to do but wait for the next tick */ }
        }, 60_000);
      }
      // ⚠️ SYNTHETIC ROWS ARE REMOVED ON EVERY LAUNCH, NOT OFFERED FOR REMOVAL.
      // seedDemoFleet() wrote three fake vehicles that were indistinguishable
      // from real ones once in the fleet list and in an exported CSV, and the
      // only way out was "Delete all local data", which took the real
      // measurements with it. Nothing real is ever written with transport='sim',
      // so this cannot touch a genuine row - and the buttons that created them
      // are gone.
      try {
        const n = await DB.removeDemoData();
        if (n) console.log(`[init] removed ${n} simulated vehicle(s)`);
      } catch { /* a failed cleanup must never stop the app starting */ }
      // ⚠️ F1 FAST-START: THE LAST COMPUTED FLEET AT ONCE, THE REFRESH BEHIND IT. refreshFleet re-grades
      // every crank of every battery from SQLite, and nothing rendered until it finished ("it takes a few
      // seconds for the app information to appear", Chris 2026-10-22). The fleet this phone computed last
      // time is shown first, exactly as computed and marked as such (fleetCachedAt: the screens say "as
      // of"), and the refresh below replaces it. loadFleetCache refuses a cache from another build or format,
      // or one that no longer matches every vehicle, battery and board; the launch then waits as before. Not
      // once a refresh of this launch has landed (the home tab's focus refresh can win the race), and the
      // alert rows are read fresh, never cached.
      if (refreshesCompleted === 0 && get().fleetCachedAt == null) {
        const cached = await loadFleetCache();
        if (cached && refreshesCompleted === 0) {
          let alerts: DB.AlertRow[] | null = null;
          try { alerts = await DB.listAlerts(false); } catch { alerts = null; }
          if (alerts && refreshesCompleted === 0) {
            const fleet = sortFleet(cached.summaries.map((f) => ({ ...f, ...alertSummaryFor(alerts!, f.vehicle.id) })));
            set({ fleet, alerts, fleetCachedAt: cached.computedAtMs, fleetRefreshError: null, ready: true });
          }
        }
      }
      await get().refreshFleet();
      set({ ready: true });
      // E43: a process iOS started in the background and the user has now opened never saw an 'active' change:
      // the keeper hears it here (a parked car's rest ends when the user is at the app).
      if (RNAppState.currentState === 'active') keeper.onAppState('active');
      // ⚠️ A COLD LAUNCH NEVER FIRES AppState 'active', so the foreground handler
      // above does not cover the most common case of all: opening the app while
      // standing next to the car. Deliberately after ready, so the fleet renders
      // immediately rather than waiting on a radio scan.
      void get().autoConnectNearby();
      // S1 (Chris, 2026-10-22: "if Luke's app is updating then the battery buddy app [should] just update"):
      // the first pull at launch, not at the 60 s poll. pushToCloud checks the network, holds its mutex and
      // never throws; it repaints when the pull brought anything a screen reads.
      void get().pushToCloud();
    } catch (e: any) {
      // Not swallowed: the message is the whole point. db() has already
      // forgotten the failed open, so the Retry button's init() tries afresh.
      set({ startupError: e?.message ?? String(e), startupPhase: phase, ready: true });
    }
  },

  async archiveVehicle(vehicleId) {
    // Disconnect first: deleting the row out from under a live transport leaves
    // telemetry writing SoC state for a device that no longer exists.
    if (get().activeVehicleId === vehicleId) {
      await stopTracking().catch(() => {});
      await get().disconnect();
    }
    // And forget its route state - a session, its parked spot, its geofence -
    // whether or not it was the board connected (second review).
    try {
      const dev = await DB.getDeviceForVehicle(vehicleId);
      if (dev) await forgetDevice(dev.device_id);
    } catch { /* archiving must not fail over route state */ }
    // ⚠️ NO TOMBSTONE IS WRITTEN HERE, DESPITE THE NAME. The comment that
    // stood above this line said "tombstone before deleting"; nothing below
    // deletes, and DB.tombstoneVehicle has no caller (appB:APP-DEAD). The
    // archive flag IS the synced fact: archived_at travels with the vehicle
    // row, so a pull cannot resurrect the car as a live one.
    // ⚠️ ARCHIVE, NOT DELETE. deleteVehicleDeep removes seven tables of
    // measurements keyed to this monitor - every waveform, crank, sample,
    // rollup and OCV reading it ever took. Those are the evidence this project
    // exists to gather, and they are irreplaceable: the device ring holds
    // twelve cranks and overwrites the rest. Archiving hides the vehicle and
    // touches nothing else, so re-pairing the same monitor later finds its
    // whole history intact.
    await DB.archiveVehicle(vehicleId);
    await get().refreshFleet();
    void get().pushToCloud();
  },

  refreshFleet() {
    const start = (): Promise<void> => {
      const p = refreshFleetOnce()
        .then(() => { noteFleetRefreshed(); keeper.reconcile(); })
        .finally(() => { if (refreshRunning === p) refreshRunning = null; });
      refreshRunning = p;
      return p;
    };
    // The queue first: between the running refresh settling (its .finally has cleared refreshRunning) and
    // the queued chain's .then(start) running, there is a microtask gap; a call landing in it would start
    // its own refresh at once and overlap the queued one. The queued refresh still starts after this call.
    if (refreshQueued) return refreshQueued;
    if (!refreshRunning) return start();
    if (!refreshQueued) {
      refreshQueued = refreshRunning.catch(() => { /* this call's own refresh reports its own failure */ })
        .then(() => { refreshQueued = null; return start(); });
    }
    return refreshQueued;
  },

  /**
   * Reconnect to a monitor this phone has already been paired with, without
   * the user asking.
   *
   * ⚠️ THE PERIPHERAL ID IS SCOPED PER INSTALL, WHICH IS WHY THIS IS NOT JUST
   * "connect to the device_id". CoreBluetooth issues a different UUID for the
   * same hardware on every phone, and pullEverything deliberately does NOT
   * restore it for that reason - so a second phone has the device row and no
   * way to address the radio until it has scanned once itself. Auto-connect is
   * therefore only possible on a phone that has done the manual pairing, and
   * it silently does nothing on one that has not, rather than appearing broken.
   *
   * ⚠️ IT ALSO MUST NOT FIGHT THE USER. If anything is already connected or a
   * connection is in flight, this returns immediately - two connect attempts to
   * different peripherals leave the transport in a state neither screen expects.
   */
  async autoConnectNearby() {
    const st = get();
    // connectsPending, not only the phase: the phase is 'disconnected' during
    // the previous attempt's teardown and 'ready' before set({ transport }),
    // and both windows let a second automatic attempt in (W1-062).
    if (st.transport || st.connection.phase === 'connecting' || connectsPending > 0) return;
    // E43: signed out - the last account's boards are not connected to by themselves (sign-out paused the keeper);
    // and after a Disconnect, nothing connects by itself while the app stays in front.
    if (keeper.signedOutPause() || keeper.foregroundHold()) return;
    // ⚠️ NOT THE FLEET'S ORDER. See connectOrder: the fleet is vehicles by
    // created_at ascending, so the oldest car's board goes first - and a board
    // that is not there costs a ~12 s CoreBluetooth timeout before the next is
    // tried. On a four-board fleet that is most of a minute spent failing
    // before the board in the car you are standing next to is even attempted.
    const ordered = connectOrder(st.fleet.map((f) => ({
      deviceId: f.device?.device_id ?? '',
      peripheralId: f.device?.peripheral_id ?? null,
      transport: f.device?.transport ?? null,
      lastSeenAt: f.device?.last_seen_at ?? null,
      retiredAt: f.device?.replaced_at ?? null,
      vehicleDeleted: f.vehicle.deleted_at != null,
    })));
    const byId = new Map(st.fleet.map((f) => [f.device?.device_id ?? '', f.device]));
    // E43: a link the OS already holds for this phone, then the standing request's board, go first - each is the
    // board most likely to be right here, and a miss on any other costs a 12 s timeout before them.
    const preferred = keeper.preferredPeripherals();
    const rank = (pid: string | null) => { const i = pid ? preferred.indexOf(pid) : -1; return i < 0 ? preferred.length : i; };
    // While the user's choice is in force, only that board is ever reconnected automatically (E43).
    const only = keeper.userSessionPeripheral();
    const candidates = ordered
      .map((c) => byId.get(c.deviceId))
      .filter((d): d is DB.DeviceRow => !!d)
      .filter((d) => only == null || d.peripheral_id === only)
      .filter((d) => !d.peripheral_id || !keeper.isReleased(d.peripheral_id))
      .map((d, i) => ({ d, i }))
      .sort((a, b) => rank(a.d.peripheral_id) - rank(b.d.peripheral_id) || a.i - b.i)
      .map(({ d }) => d);
    if (!candidates.length) return;
    // A route recording outranks the app's other automatic connects.
    const origin: keeper.ConnectOrigin = tracking() ? 'drive' : 'auto';

    for (const d of candidates) {
      try {
        await get().connectTo(
          {
            id: d.peripheral_id!,
            deviceId: d.device_id,
            name: d.label ?? d.device_id,
            rssi: null,
            kind: 'ble',
          } as DiscoveredDevice,
          d.vehicle_id ?? null,
          { origin },
        );
        // ⚠️ STOP AT THE FIRST SUCCESS. A fleet of several monitors would
        // otherwise be walked end to end on every foreground, and each failed
        // attempt against an out-of-range board costs a CoreBluetooth timeout.
        if (get().transport) return;
      } catch { /* out of range, or off - the next foreground tries again */ }
    }
  },

  async reconnectIfIdle() {
    const st = get();
    // ⚠️ RESPECT A DELIBERATE DISCONNECT. Reconnecting over the top of one is
    // the app arguing with the user, and it is indistinguishable from a bug.
    if (st.userDisconnected) return;
    if (st.transport || st.connection.phase === 'connecting' || connectsPending > 0) return;
    await get().autoConnectNearby();
  },

  async disconnectByUser() {
    // ⚠️ SET THE FLAG BEFORE TEARING DOWN. disconnect() emits a phase change
    // through the transport, and the drop handler above reads userDisconnected
    // to decide whether this was a fault worth retrying. Setting it afterwards
    // races that callback and the app starts reconnecting to the board the
    // user just asked it to let go of.
    const letGo = get().transport?.id ?? null;
    const letGoDevice = get().activeDeviceId;
    set({ userDisconnected: true });
    cancelReconnect();
    set({ reconnecting: false, nextRetryAt: null, reconnectAttempts: 0 });
    // E43: the user's choice ends; THIS board is released (until they reconnect it, a departure with that car,
    // or 12 h), and nothing connects by itself while the app stays in front.
    keeper.onUserDisconnect(letGo, letGoDevice);
    // A deliberate disconnect ends the route too (it no longer lives in disconnect()) - the route of THAT board.
    // E43: letting go of a bench board while a car's drive records must not end the car's route.
    const rec = typeof sessionDeviceId === 'function' ? sessionDeviceId() : null;
    if (rec == null || rec === get().activeDeviceId) await stopTracking().catch(() => {});
    await get().disconnect();
  },

  /**
   * Stop retrying, but stay willing to connect when asked.
   *
   * ⚠️ NOT THE SAME AS disconnectByUser. That one says "leave the board
   * alone"; this says "stop the automatic attempts, I will do it myself" -
   * which is the control Chris asked for, because a manual connect after a
   * failed automatic one works every time and the loop was getting in the way
   * of making it.
   */
  stopReconnecting() {
    cancelReconnect();
    set({ reconnecting: false, nextRetryAt: null, reconnectAttempts: 0 });
  },

  async retryNow() {
    set({ userDisconnected: false, reconnectAttempts: 0 });
    // The user asked for the automatic attempts again: a Disconnect's hold and releases end (E43).
    keeper.endUserHold();
    scheduleReconnect(true);
  },

  async connectTo(d, vehicleId, opts) {
    // ⚠️ CLAIM THE FLAG SYNCHRONOUSLY, BEFORE THE CHAIN YIELDS. The guard in
    // autoConnectNearby read `transport || phase === 'connecting'`, and both
    // are false for the whole of the previous attempt's `await disconnect()`
    // and again between phase 'ready' and set({ transport }) - so foreground +
    // useFocusEffect, or the backoff timer + a tap, each built a BleTransport
    // for the same peripheral and the second's disconnect() detached the
    // first's listeners (W1-062). A pending COUNT rather than a boolean, so the
    // microtask between one attempt's finally and the next one's start cannot
    // read as "idle" either. `.catch` before `.then`: a rejected attempt must
    // never block the chain behind it.
    //
    // ⚠️ E43: ONE QUEUE, WITH PRECEDENCE: user > a route recording > the app
    // on its own. Every path - a screen, autoConnectNearby (launch, foreground,
    // the reconnect loop, the geofence hook), a standing request that completed,
    // the discovery scan - comes through here. A user's connect starts a user
    // session (linkKeeper): attempts merely waiting on a standing request give
    // way at once, and an automatic attempt whose turn comes stands aside if a
    // higher-precedence one is queued behind it, if the user chose another
    // board, or if a link is already live - nothing automatic ever replaces a
    // live link or the user's choice.
    const origin = opts?.origin ?? 'user';
    const st0 = get();
    // ⚠️ THE SAME BOARD, ALREADY LIVE: NO RECONNECT. Opening Live Diagnostics
    // or Developer Mode, or tapping the board that is connected, used to run a
    // full connect - whose first step disconnects the very link it wanted.
    if (st0.transport && st0.transport.id === d.id && st0.connection.phase === 'ready' && connectsPending === 0) {
      if (origin === 'user') keeper.beginUserSession(d.id);
      return Promise.resolve();
    }
    if (origin === 'user') keeper.beginUserSession(d.id);
    const ticket = { rank: keeper.ORIGIN_RANK[origin] };
    waitingConnects.add(ticket);
    connectsPending++;
    const run = connectChain
      .catch(() => {})
      .then(() => {
        waitingConnects.delete(ticket);
        if (origin !== 'user') {
          const why = standAside(d.id, ticket.rank);
          if (why) throw new Error(why);
        }
        return connectInner(d, vehicleId, opts?.expect);
      })
      .finally(() => { waitingConnects.delete(ticket); connectsPending--; keeper.reconcile(); });
    connectChain = run;
    return run;
  },

  // Fetches only when the device's counter is ahead of what the phone holds, so
  // it is cheap to call from anywhere and safe to call often. Never throws -
  // an autosync that surfaces an error dialog is worse than one that retries.
  async syncIfNeeded(periodic = false) {
    const { transport, activeDeviceId, syncProgress } = get();
    if (!transport || !activeDeviceId || syncProgress) return;
    if (autoSyncInFlight) return;
    // A periodic pass asks the device for anything past our highest seq. That
    // is a small transfer when there is nothing new - the device answers with
    // an empty list - so it is cheap enough to run unconditionally rather than
    // trusting a counter that has already been wrong once.
    void periodic;
    autoSyncInFlight = true;
    try {
      const r = await get().sync().finally(() => { keeper.onSyncSettled(transport); });
      // A pass that could not fetch a trace is not a clean pass: sync() has
      // written why, and clearing it here would hide the miss again.
      if (r.waveformsMissed === 0) set({ autoSyncError: null });
      // ⚠️ THE CLOUD PUSH RIDES ON THE DEVICE SYNC RATHER THAN ITS OWN TIMER.
      // It has nothing to send until a device sync has written something, and
      // a second independent schedule would either duplicate that work or run
      // when there is none. It is also deliberately not awaited into the
      // caller's result: a failed cloud push must not make a successful device
      // download look like a failure, because the measurement is already safe
      // on the phone at that point.
      void get().pushToCloud();
    } catch (e: any) {
      // ⚠️ RECORDED, NOT SWALLOWED. An autosync must not raise a dialog over
      // whatever the user is doing, but a bare `catch {}` means a board that
      // reports a stored crank and an app that shows none look identical to a
      // board with no cranks - there is nothing anywhere to explain the gap.
      // The vehicle screen renders this where the crank list would be.
      set({ autoSyncError: e?.message ?? String(e) });
    } finally {
      autoSyncInFlight = false;
    }
  },

  async recoverMissingCranks(): Promise<CrankRecoveryResult> {
    const { transport, activeDeviceId, activeVehicleId, connection, syncProgress } = get();
    if (!transport || !activeDeviceId || connection.phase !== 'ready') {
      return { status: 'refused', message: 'Connect to the monitor first: the starts are read from the monitor itself.' };
    }
    if (syncProgress || autoSyncInFlight) {
      return { status: 'refused', message: 'A sync is running. Try again when it finishes.' };
    }
    const deviceId = activeDeviceId;
    // Blocks the autosync (syncIfNeeded returns while syncProgress is set): two
    // bulk transfers cannot share the board.
    set({ syncProgress: { fraction: 0, label: 'Recovering starts' } });
    try {
      // ⚠️ THE WATERMARK IS READ, NEVER WRITTEN. Only records at or below it
      // are stored here, so MAX(seq) cannot move; anything above it is the
      // normal sync's (which also acks it and takes its trace).
      const held = await DB.maxCrankSeq(deviceId);
      let vehicleId = activeVehicleId;
      if (!vehicleId) vehicleId = (await DB.activeVehicleForDevice(deviceId))?.id ?? null;
      const battery = vehicleId ? await DB.currentBattery(vehicleId) : null;
      const startEpoch = battery ? await DB.attributionStart(battery.id, battery.vehicle_id) : null;

      // The ordinary list command from 0 - every firmware in the field answers it.
      const listed = await listCranksRestartingOnStall(
        (s, p) => transport.listCranks(s, p), 0, deviceId, (p) => set({ syncProgress: p }));
      const older = listed.filter((c) => c.seq <= held);
      const placed = await DB.placeCranks(deviceId, battery ? { id: battery.id, startEpoch } : null, older);
      reportPlacement(deviceId, placed, 'recovery');

      // Traces: only for what was just stored, only where the stored key is
      // the crank its board seq currently means (the board answers by number),
      // asked for by the BOARD's seq and saved under the phone's key.
      let withTraces = 0;
      const stored = new Map(placed.inserted.map((p) => [p.key, p]));
      const candidates = (await DB.waveformCandidates(deviceId, DEVICE_WAVEFORM_RING)).filter((c) => stored.has(c.key));
      for (let i = 0; i < candidates.length; i++) {
        const { key, boardSeq } = candidates[i];
        const c = stored.get(key)!.event;
        set({ syncProgress: { fraction: i / candidates.length, label: `Waveform ${i + 1} of ${candidates.length}` } });
        try {
          const w = await transport.getWaveform(boardSeq, { bucketMs: c.bucketMs, prePoints: c.prePoints, durationMs: c.durationMs });
          if (w?.length) { await DB.saveWaveform(deviceId, key, w); withTraces++; }
        } catch (e: any) {
          if (isLinkLoss(e)) break;   // the summaries are stored; the next sync retries the traces
          // A refusal (rotated out) or a flaky transfer: the summary stands.
        }
      }
      const counts = {
        found: placed.inserted.length, withTraces,
        newer: listed.length - older.length, unplaceable: placed.unplaceable.length,
      };
      const message = recoveryMessage(counts);
      logEvent({ category: 'sync', severity: 'info', code: 'sync.cranks_recovered', deviceId, message });
      if (counts.found) {
        await get().refreshFleet().catch(() => { /* the rows are stored; the next refresh shows them */ });
        void get().pushToCloud();
      }
      return { status: 'done', message, ...counts };
    } catch (e) {
      const d = describeError(e);
      logError(e, { category: 'sync', severity: 'warning', code: 'sync.cranks_recover_failed', deviceId,
        message: `Recovering starts from the monitor failed: ${d.message}` });
      return { status: 'refused', message: `Could not read the monitor's starts: ${d.message}` };
    } finally {
      set({ syncProgress: null });
    }
  },

  async disconnect() {
    // ⚠️ BUT THE TRACKER IS TOLD THE LINK IS GONE. The drop handler is
    // unsubscribed below, so a board SWITCH (connect to car B while car A's
    // engine session is linked) never sent noteLinkLost, and a linked session
    // waits for an engine signal that cannot come - recording until iOS killed
    // the app (second review). After a real drop the session is already
    // unlinked, so this is a no-op and the route survives the reconnect.
    { const was = get().activeDeviceId; if (was) noteLinkLost(was); }
    // ⚠️ NO stopTracking() HERE (build 46). connectInner calls disconnect() at
    // the start of EVERY connection attempt - including the automatic
    // reconnect two seconds after a mid-drive drop - so stopping the route
    // here ended every drive at its first radio blip, which is exactly the
    // "it disconnected" route of 2026-10-02 (found by review). The route now
    // ends on the drive's own terms (src/lib/tripTracker.ts); the deliberate
    // stops - disconnectByUser, archiveVehicle, sign-out - call it themselves.
    if (autoSyncTimer) { clearInterval(autoSyncTimer); autoSyncTimer = null; }
    telemetryUnsub?.(); telemetryUnsub = null;
    connUnsub?.(); connUnsub = null;
    const { transport, activeDeviceId, liveSoc } = get();
    if (activeDeviceId && liveSoc) await persistSocState(activeDeviceId, liveSoc);
    await transport?.disconnect();
    set({ transport: null, telemetry: null, connection: { phase: 'disconnected' }, activeDeviceId: null, activeVehicleId: null });
    // E43: no live link - the standing connection request goes up again (unless the user let go, or the car rests).
    keeper.onDisconnected();
  },

  async sync() {
    const { transport, activeDeviceId, activeVehicleId } = get();
    if (!transport || !activeDeviceId) throw new Error('Not connected');
    set({ syncProgress: { fraction: 0, label: 'Starting' } });
    // Set when the crank list failed and the pass carried on without it (C1);
    // out here so the catch can name it when a LATER step fails too.
    let crankListError: unknown = null;

    try {
      // ⚠️ FALL BACK TO THE DEVICE'S OWN PAIRING, BECAUSE activeVehicleId IS A
      // UI BREADCRUMB AND NOT THE TRUTH. It is set only by connectTo(d,
      // vehicleId) - and the demo path is exactly the one that passes null:
      // empty fleet, "Add a monitor", connect, commission. Commissioning
      // creates the vehicle and adopts the orphan cranks taken before it, so
      // the first sync looks fine; every sync AFTER it wrote battery_id NULL
      // again, for ever. refreshFleet then asks listCranks(deviceId, 30,
      // battery.id), gets nothing, and reports insufficient-data permanently
      // while the cranks sit in the table. maxCrankSeq counts them, so they are
      // never refetched either.
      //
      // The pairing in `devices` is the durable fact and survives a relaunch, a
      // reconnect and a commission; ask it whenever the breadcrumb is missing.
      let vehicleId = activeVehicleId;
      if (!vehicleId) {
        const owner = await DB.activeVehicleForDevice(activeDeviceId);
        if (owner) {
          vehicleId = owner.id;
          set({ activeVehicleId: owner.id });
        }
      }
      const battery = vehicleId ? await DB.currentBattery(vehicleId) : null;

      // ⚠️ AND RE-STAMP ANYTHING ALREADY ORPHANED - BUT ONLY FROM THE MOMENT
      // THIS BATTERY COULD HAVE BEEN FITTED. The rows written before this fix
      // carry NULL for ever otherwise - nothing else re-stamps them, and they
      // are the earliest cranks, which is what the health baseline wants.
      // startEpoch is attributionStart(): when the previous battery was
      // recorded removed, null for a vehicle's first battery. Without it the
      // old battery's last starts, downloaded after the swap, became the new
      // battery's permanent "when new" baseline (appB:APP-BATT, W1-075).
      const startEpoch = battery ? await DB.attributionStart(battery.id, battery.vehicle_id) : null;
      if (battery) {
        try { await DB.adoptOrphanCranks(activeDeviceId, battery.id, startEpoch); }
        catch { /* a failed back-fill must never fail the sync */ }
      }

      // ⚠️ A REBOOT RESETS THE DEVICE'S seq TO 1, AND THE PHONE THEN ASKS FOR
      // seq > N FOR EVER. bb_state_init() does memset + next_seq = 1 and only
      // S.cfg is persisted, while the device id is MAC-derived and stable - so
      // the namespace collides silently. An ESP32 on a bench is power-cycled
      // constantly, the 200-slot RAM ring rotates the evidence out, and nothing
      // anywhere reports that syncing has stopped working.
      //
      // crankCount is the device's own lifetime counter and is already decoded
      // on every telemetry frame. If it has gone BACKWARDS relative to what we
      // hold, the only explanation is a restarted counter, so ask from zero.
      // The durable fix is a boot counter in NVS keyed (device_id, boot_id,
      // seq) - docs/ARCHITECTURE.md:89 - which needs firmware; this needs none.
      //
      // ⚠️ "LET INSERT OR IGNORE ABSORB THE OVERLAP" DROPPED EVERY RENUMBERED
      // START (1c8f5733cfae, 2026-11-05..07: eleven). A restarted board's #1
      // is not the phone's #1. DB.placeCranks now tells them apart by start
      // time (src/domain/crankKey.ts) and stores a different start under its
      // own deterministic re-key; re-keys are negative, so they never raise
      // `held`, and the refetch from 0 ends once the counter passes `held`.
      //
      // ⚠️ AND A COUNTER THAT PASSED `held` BEFORE THE PHONE LOOKED IS CAUGHT
      // TOO. The backwards test only sees a board that is still BELOW the
      // phone's newest number; one that renumbered and recorded past it between
      // two syncs looked like ordinary progress, and its new #1..#held were
      // never asked for. So the list starts one BELOW `held`: the board's
      // record at `held` comes back, and if it is not the crank the phone holds
      // under that number (nor any re-key of it) the board has renumbered, and
      // the list is taken again from 0. One extra summary per pass.
      const held = await DB.maxCrankSeq(activeDeviceId);
      const deviceCount = get().telemetry?.crankCount;
      const rebooted = typeof deviceCount === 'number' && deviceCount < held;
      const since = rebooted ? 0 : Math.max(0, held - 1);
      if (rebooted) {
        console.log(`[sync] device counter ${deviceCount} < local ${held} — treating as a reboot, refetching from 0`);
      }
      // Set when the board's record at `held` is a different start (above).
      let renumberedPast = false;
      // ⚠️ A STALLED CRANK LIST NO LONGER COSTS THE WHOLE SYNC (C1, 2026-10-22).
      // A stall is re-listed once from seq 0 (crankListFetch.ts says why). If
      // the list still fails, the rest of the pass - estimator state, status,
      // samples, OCV, rollups, the retry of traces for cranks the phone already
      // holds - goes ahead with `cranks` empty, and what depends on the list is
      // skipped:
      //  - traces of the NEW cranks (no summary, so wantedWaveforms never asks);
      //  - recheckCountGap: "a crank in the gap" is one of its refusals, read
      //    from the phone's crank table, and a stall proves the board holds at
      //    least one crank the phone does not - most likely inside that gap.
      //    Judged now it would clear the gap-unverified mark and publish a count
      //    over a gap with a crank in it; skipped, the count stays withheld
      //    until a pass whose list landed judges it (C1 review, block);
      //  - the ack and SYNC_OK.
      // The pass then throws at its end, so sync.failed is logged once and every
      // caller still sees a failure. A dropped link fails here as before:
      // nothing after this could be read.
      // ⚠️ AND THE FLEET PATH IS TOLD, BEFORE ANY SAMPLE IS STORED (C1 review
      // round 2, block). fleetCharge judges the persisted count's gap, the
      // 12-hour seed's gap and the engine stop from the phone's crank table over
      // the log, on every refresh and relaunch, not only in this pass; with the
      // log stored and the crank missing it would read the gap as quiet and put
      // the count on the home card. markCrankListIncomplete (crankListMark.ts)
      // makes it refuse until a pass whose list lands has stored its cranks; if
      // the mark cannot be written the pass fails here, as before C1.
      // `cranks` is what the BOARD listed, under the board's own seqs.
      let cranks: CrankEvent[] = [];
      const listAskedS = Math.floor(Date.now() / 1000);
      try {
        const list = (s: number, p?: (p: TransportProgress) => void) => transport.listCranks(s, p);
        const progress = (p: TransportProgress) => set({ syncProgress: p });
        let listed = await listCranksRestartingOnStall(list, since, activeDeviceId, progress);
        // Every record at `held`: a ring that was renumbered without a format holds one per numbering.
        let unheldBoundary = false;
        for (const c of !rebooted && held > 0 ? listed.filter((x) => x.seq === held) : []) {
          if (await DB.heldCrankKey(activeDeviceId, c) == null) { unheldBoundary = true; break; }
        }
        if (unheldBoundary) {
          renumberedPast = true;
          console.log(`[sync] the board's #${held} is a different start from the phone's - it renumbered; re-listing from 0`);
          // ⚠️ ALL OR NOTHING: if this fails, nothing from the first list is
          // stored, so the next pass sees the same boundary and asks again.
          listed = await listCranksRestartingOnStall(list, 0, activeDeviceId, progress);
        }
        cranks = listed;
      } catch (e) {
        if (isLinkLoss(e)) throw e;
        try { await markCrankListIncomplete(activeDeviceId); } catch { throw e; }
        crankListError = e;
        console.log(`[sync] crank list failed (${(e as Error)?.message ?? e}) - syncing the rest without it`);
      }
      const placed = await DB.placeCranks(
        activeDeviceId, battery ? { id: battery.id, startEpoch } : null, cranks);
      const nCranks = placed.inserted.length;
      reportPlacement(activeDeviceId, placed, 'sync');
      // E45 (a): a stored crank whose battery_id contradicts the time it was taken goes to the battery fitted then
      // (db reattributeCranksByTime) - before the baseline below reads this battery's cranks.
      if (vehicleId) {
        try { await DB.reattributeCranksByTime(vehicleId); } catch { /* a failed correction must never fail the sync */ }
      }
      // Only once the listed cranks are STORED is the table complete again.
      if (!crankListError) await markCrankListComplete(activeDeviceId, listAskedS);
      // A board that restarted its numbering: its listed seqs, not the phone's, are what it has.
      const renumbered = rebooted || renumberedPast;

      // If this battery has no baseline yet and it was commissioned as new,
      // adopt the earliest measured resistance as the anchor for all future SoH.
      // ⚠️ AND THE BATTERY HAS TO ACTUALLY BE NEW. baselineFromCranks' contract
      // is "what this battery measured when it was new", and this adopted the
      // first cranks of ANY battery with no baseline - including one the user
      // told the app was installed four years ago. Its already-worn resistance
      // then becomes the reference every future reading is divided by, so a
      // dying battery reports 100% for the rest of its life and is never
      // condemned. Anything commissioned more than a few weeks ago keeps the
      // rated-CCA basis, which is less precise and honest about being so.
      const NEW_ENOUGH_S = 60 * 86400;
      const installedRecently = battery?.installed_at != null
        && (Math.floor(Date.now() / 1000) - battery.installed_at) < NEW_ENOUGH_S;
      // ⚠️ listCranksForBattery, NOT listCranks. The lenient read also returns
      // battery_id IS NULL rows so a crank is never hidden from the user;
      // that is exactly what let the previous battery's unattributed starts
      // anchor the new one. The baseline is built only from cranks positively
      // attributed to this battery and timed at or after its boundary, graded
      // against ITS chemistry (cross:APP-03) - a row with a chemistry the app
      // has no curve for gets no baseline rather than a Flooded one.
      if (battery && battery.baseline_resistance == null && nCranks > 0 && installedRecently
          && isChemistry(battery.chemistry)) {
        // B4.6 (the B3.3 / B3.2 hand-off): the cranks are marked the way
        // fleetHealth marks them (rest class, capture revision) - unmarked, no
        // baseline was ever written - and, because the baseline is written once
        // and never recomputed, only the cranks before the earliest undecided
        // one (log not yet on the phone, temperature not yet judged) enter it.
        // See src/state/commissioningBaseline.ts.
        const med = await commissioningBaseline(activeDeviceId, { id: battery.id, chemistry: battery.chemistry }, startEpoch);
        if (med != null) {
          await DB.updateBattery(battery.id, { baseline_resistance: med, baseline_source: 'first-cranks' });
        }
      }

      // ⚠️ PULL THE TRACES NOW, BECAUSE THE DEVICE RING HOLDS TWELVE. This sync
      // downloaded crank SUMMARIES and never the waveforms, which were fetched
      // only when somebody happened to open that crank. The flash ring is
      // kMaxCranksOnDisk = 12, so any trace not collected before twelve more
      // cranks occur is overwritten and gone - from the device, from the phone
      // and from the mirror, permanently. Everything else here can be
      // re-derived or re-read; this is the one artefact that cannot, and it was
      // being left on a rolling buffer to be destroyed.
      //
      // The cost is bounded by that same 12: a waveform is 8192 points x 4
      // bytes = 32 KB, so the entire device is 393 KB and a normal session is
      // one or two traces. Failures are per-waveform and never fail the sync.
      //
      // ⚠️ WANTED IS THE PHONE'S HISTORY, NOT THIS BATCH. It was
      // `cranks.filter(...)` over the summaries just downloaded, so a trace
      // whose transfer dropped was never asked for again: the summary was
      // stored, the next sync asked for seq > it, and twelve cranks later the
      // ring overwrote the trace for good (W2-059). wantedWaveforms takes the
      // newest twelve seqs the phone HOLDS minus the traces it has, so a miss
      // self-heals on the next sync while the board still has it. A refusal
      // with FRAME_ERROR code 1 means the ring has already rotated that seq
      // out - remembered per session, not retried, and not a failure. Every
      // other error is a miss, counted and reported, because "0 waveforms" and
      // "3 we could not fetch" must stop looking identical.
      let nWaves = 0;
      let waveformsMissed = 0;
      // ⚠️ RUNS EVEN WHEN THE CRANK LIST FAILED (C1 review). Retrying a missed
      // trace for a crank the phone ALREADY holds needs nothing from this pass's
      // list (recentCrankSeqs and getCrank read the phone), and it is the one
      // artefact that cannot be re-derived: the board's 12-slot ring overwrites
      // it while a multi-day stall goes on. With `cranks` empty no new crank's
      // trace is asked for; the next pass whose list lands collects those.
      //
      // ⚠️ THE REQUEST NAMES THE BOARD'S seq; THE TRACE IS SAVED UNDER THE
      // PHONE'S KEY. They differ for a re-keyed start (crankKey.ts), and the
      // board answers with whatever it now holds under that number, so only a
      // key that is the crank its board seq currently means is a candidate
      // (DB.waveformCandidates). With the list failed AND the counter below
      // the phone's, the board's numbers cannot be matched to the phone's
      // cranks at all this pass, so no trace is asked for: a wrong start's
      // trace under a summary is worse than one asked for next time.
      try {
        if (crankListError && rebooted) throw new Error('board numbering unverified this pass');
        const haveTraces = await DB.waveformSeqs(activeDeviceId);
        let refused = refusedWaveforms.get(activeDeviceId);
        if (!refused) { refused = new Set<number>(); refusedWaveforms.set(activeDeviceId, refused); }
        const wanted = wantedWaveformKeys(
          await DB.waveformCandidates(activeDeviceId, DEVICE_WAVEFORM_RING), haveTraces, refused);
        const inBatch = new Map([...placed.inserted, ...placed.held].map((p) => [p.key, p.event]));
        for (let i = 0; i < wanted.length; i++) {
          const { key, boardSeq } = wanted[i];
          set({ syncProgress: { fraction: i / wanted.length, label: `Waveform ${i + 1} of ${wanted.length}` } });
          try {
            // The axis comes from the crank record, which for a retried seq is
            // on the phone rather than in this batch.
            const c = inBatch.get(key) ?? await DB.getCrank(activeDeviceId, key);
            const w = await transport.getWaveform(boardSeq, c
              ? { bucketMs: c.bucketMs, prePoints: c.prePoints, durationMs: c.durationMs }
              : undefined);
            if (w?.length) { await DB.saveWaveform(activeDeviceId, key, w); nWaves++; }
          } catch (e: any) {
            const refusal = e instanceof BulkRefusedError || e?.name === 'BulkRefusedError';
            if (refusal && e.code === 1) refused.add(key);   // rotated out: not a failure
            else waveformsMissed++;                           // a flaky link - the summary stands
          }
        }
      } catch { /* never let trace collection fail a sync that already got the cranks */ }

      /* ---- the sample backlog, and the watermark that lost a drive ------- *
       * ⚠️ `newest epoch I hold + 1` SILENTLY SKIPS ANYTHING STAMPED EARLIER,
       * and a board whose clock moves backwards produces exactly that. The
       * ESP32 has no battery-backed RTC: after a reboot it runs on an RC
       * oscillator at +/-2-5 % until the phone re-syncs it, and Clock.h's own
       * header warns the log "quietly compresses". When the re-sync lands, the
       * board's clock steps - and every sample written after that step carries
       * an epoch BELOW this watermark, so the device filters them out, the
       * fetch returns nothing, and the sync reports success having collected a
       * drive's worth of nothing. There is no error anywhere in that path.
       *
       * Measured on 2026-09-27: a ~170 s hole in the log recorded as 3 s (95 mV
       * of relaxation and 2.69 C of cooling across it - a 2.7 C step in three
       * seconds is not physical), on the one drive that went missing.
       *
       * ⚠️ THE REBOOT COUNTER IS THE SIGNAL, AND IT IS ALREADY ON THE WIRE.
       * RawEstimatorState.reboots climbs on every power cycle, so a value above
       * anything this phone has recorded means the clock may have moved and the
       * watermark cannot be trusted. Refetching is cheap and safe to get wrong
       * in this direction: insertSamples is INSERT OR IGNORE keyed on
       * (device_id, epoch_s), so re-reading a sample the phone already holds
       * costs radio time and changes nothing. Skipping one loses it for ever.
       *
       * ⚠️ READ BEFORE THE FETCH, NOT AFTER. This block used to sit below, so
       * the reboot count arrived a full sample fetch too late to inform it.
       *
       * ⚠️ A ContractError IS RECORDED, NOT SWALLOWED. readRawState returns
       * null only for a board with no RAW_STATE characteristic (before 0.9.0);
       * a frame the app cannot decode - a board newer than the app - throws,
       * and used to be caught here as if it were that older board. It goes
       * into devices.last_raw_state_error so diagnostics can say "update the
       * app before flashing", and the sync carries on (cross:X-04 g). ONLY a
       * ContractError: a BLE timeout or an 'Empty read' is a radio fault, not
       * a frame the app cannot decode, and recording it would show as a
       * contract mismatch until the next good read. */
      let raw: Awaited<ReturnType<typeof transport.readRawState>> | null = null;
      try {
        raw = await transport.readRawState();
        await DB.setLastRawStateError(activeDeviceId, null).catch(() => {});
      } catch (e: any) {
        console.log(`[sync] RawState unreadable: ${e?.message ?? e}`);
        if (e instanceof ContractError) {
          await DB.setLastRawStateError(activeDeviceId, e.message).catch(() => {});
          // A frame the app cannot decode means the board is newer than the
          // app (or the wire drifted). The estimator fields are lost until it
          // is fixed, so it is recorded, not only shown on Diagnostics.
          logEvent({ category: 'sync', severity: 'error', code: 'sync.rawstate_unreadable',
            deviceId: activeDeviceId, message: 'The board\'s estimator data could not be read by this app version',
            detail: e.message });
        }
      }

      /* ---- is this frame a reading at all? -------------------------------- *
       * ⚠️ A CRC-CORRECT FRAME OF ZEROS WAS STORED ELEVEN TIMES IN TWENTY
       * MINUTES AS A MEASUREMENT (W1-084). A board that resets and is synced
       * before its estimator has run serves the default-constructed struct;
       * isUnpopulatedRawState refuses it and it is then null for every purpose
       * here - no row, no OCV seed, no reboot arithmetic. A 0.28 frame whose
       * byte-2 ESTIMATORS_RAN bit is clear has a real boot count from NVS but
       * initialiser gains and integrals (cross:X-04): the count informs the
       * lookback, the row is not recorded. A 0.22-0.27 frame has byte 2 == 0,
       * decodes estimatorsRan null, and IS recorded - Chris's 0.25.0 board
       * (lead amendment B02). */
      const populated = raw != null && !isUnpopulatedRawState(raw);
      const recordable = populated && raw!.estimatorsRan !== false;
      // RawFlag.TEMP_STUCK, for the live temperature gate (plan B1.6). Only a
      // populated frame says anything; true only when the board says so.
      if (populated) boardTempStuck.set(activeDeviceId, raw!.tempStuck === true);
      if (raw && !populated) {
        console.log('[sync] RawState is the board\'s initialiser (reboots 0, no accumulators) - not a reading, skipped');
      } else if (raw && !recordable) {
        console.log('[sync] RawState says the estimators have not run this boot - row not recorded');
      }

      // ⚠️ HEALTH IS REFRESHED PER SYNC, NOT ONCE PER CONNECT. Uptime going
      // backwards between two syncs is the one unambiguous reboot signal, and
      // free heap falling across a session is the leak signal; a single read
      // at connect can show neither. The firmware repacks STATUS on every
      // telemetry push, so this is one 40-byte characteristic read and never
      // fails the sync around it (appA:APP-02 item 6).
      try {
        const st = await transport.readStatus();
        await DB.setDeviceHealth(activeDeviceId, st.uptimeMs, st.freeHeap, st.lastErrorCode, statusExt(st));
      } catch { /* an older board, or a read that failed - the sync does not care */ }

      /* ---- which reboot has been dealt with --------------------------------- *
       * ⚠️ "SEEN" AND "HANDLED" ARE DIFFERENT FACTS, AND ONE COLUMN HELD BOTH.
       * maxRebootsSeen reads the estimator_state series, and the row used to be
       * written only AFTER the sample fetch - so a sync cut off mid-transfer
       * (most of them, in a reset storm) recorded nothing, the reboot stayed
       * unseen, and every new connection refetched the bounded six hours again
       * (W1-001). Writing the row at read time fixes that, but would then
       * disarm the lookback before its refetch had landed. So the row is
       * written when read, and a separate device-side mark,
       * sync_state 'device:reboots_handled', advances ONLY after a fetch
       * completes. Until it does, every attempt reaches back; once it has, the
       * next sync is incremental. A phone with no mark yet falls back to the
       * series maximum, which is today's behaviour. */
      const handled = await DB.syncWatermark('device:reboots_handled', activeDeviceId);
      const seenReboots = handled > 0 ? handled : await DB.maxRebootsSeen(activeDeviceId);
      // ⚠️ PIN THE BASELINE BEFORE THIS READ IS RECORDED. With no mark yet the
      // fallback is the series maximum - and from the next sync on that
      // maximum includes the row written just below, so a lookback whose fetch
      // was cut off would read as handled on the very next attempt. Writing
      // the fallback as the mark now makes "handled" explicit from this point;
      // it advances only after a fetch lands. A phone that has never recorded
      // a count (null) pins nothing: sampleFetchSince does not refetch for it,
      // which is today's behaviour, and the first completed fetch sets the mark.
      if (handled === 0 && seenReboots != null && seenReboots > 0) {
        await DB.setSyncWatermark('device:reboots_handled', activeDeviceId, seenReboots).catch(() => {});
      }

      // ⚠️ THE RAW ACCUMULATORS, RECORDED AS A SERIES, AT READ TIME. Everything
      // else stored here is a conclusion; these are the inputs it was computed
      // from, so a later version of the maths can be run over recorded
      // history. The row is a snapshot of what was READ, not a summary of the
      // fetch, so it is written before the fetch and survives one that is cut
      // off. Null on firmware before 0.9.0, and that must NOT fail the sync
      // around it — an older board is not broken, it just has nothing to say.
      try {
        if (raw && recordable) {
          await DB.recordEstimatorState(activeDeviceId, raw);
          // Firmware 0.30.0+ reports its own storage. A full flash panicked a
          // board after every crank on 2026-10-01 with nothing to show for it,
          // so a bad report goes to Problems & events - at most once per six
          // hours per board, because every sync re-reads the same state.
          const sv = storageVerdict(raw.storage);
          if (sv && sv.level !== 'ok' && sv.code) {
            logEvent({ category: 'board', severity: sv.level === 'bad' ? 'error' : 'warning', code: sv.code,
              deviceId: activeDeviceId, message: sv.title, detail: sv.lines.join('\n'), windowMs: 6 * 3_600_000 });
          }

          // ⚠️ THE PHONE ONLY SEES AN OCV WHILE IT IS CONNECTED, AND THAT IS
          // THE WRONG TIME. ocv_readings is written from the live telemetry
          // stream, so a car resting overnight with the phone indoors - which
          // is when the best rested readings happen - produces none at all.
          // The device takes its own reading at 65 minutes of quiet (and
          // again after 12 h) and holds the voltage, the temperature and how
          // long it had rested; bringing that across on the next sync is the
          // only way those readings ever reach the history.
          //
          // recordOcv bounds the rate against what is already stored, so
          // re-reading the same unchanged anchor on every sync writes once.
          //
          // ⚠️ A SettledTerminal ANCHOR (ocvMethod 3, firmware 0.28) IS NOT
          // "CONFIRMED", AND AS OF R2 (field data 2026-10-06) IT IS NOT EVEN
          // TRUSTED AS AN ANCHOR AT ALL. The board takes a reading at 65
          // minutes and again after 12 h of uninterrupted quiet; it publishes
          // that method only for the first (rested_s 3900), and on
          // Lukesmobile it reads 20-100 mV high EVERY TIME - it had not
          // finished relaxing, not merely a figure worth a lower confidence
          // label. Capping the
          // confidence (cross:X-10, this row's restConfidence(3900) is 0.17
          // -> floored to 0.35, 'Estimated') kept the label honest but the
          // NUMBER was still wrong. The row is still written (after the fetch, below), for
          // history and for restReadings.ts's log-based rebuild; both
          // seedSocFromOcv call sites in this file now additionally require
          // rested_s >= SETTLED_REST_S before trusting a row as an anchor, so
          // a bare method-3 row sits in ocv_readings without ever seeding the
          // charge estimate on its own. If the firmware ever publishes this
          // method at a longer rest, ocv_readings needs a method column
          // before that changes - say so rather than widen it.
          //
          // The board's resting reading is written to ocv_readings further
          // down, once this sync's samples have landed (B1.6 review).
        }
      } catch { /* never let the evidence-gathering lose the measurements */ }

      // ⚠️ ONE ROW WITH BOTH BOUNDS. This read ninety days of samples to take
      // the last epoch. latestSample keeps the `<= now` bound listSamples had:
      // a row the board stamped in the future after a clock jump must not
      // become the watermark, or every later fetch would silently return
      // nothing (W2-127, verifier).
      const last = await DB.latestSample(activeDeviceId, Math.floor(Date.now() / 1000) - 90 * 86400);
      const lastEpoch = last?.epoch_s ?? null;
      // An unpopulated frame has no reboot count to speak of: null, as for a
      // board that cannot report one, so it neither arms nor disarms the lookback.
      const deviceReboots = populated ? raw!.reboots : null;
      const sinceEpoch = sampleFetchSince({ lastEpoch, seenReboots, deviceReboots });
      if (lastEpoch != null && sinceEpoch <= lastEpoch - REBOOT_LOOKBACK_S) {
        console.log(`[sync] reboots ${deviceReboots} > handled ${seenReboots} - refetching the last ${REBOOT_LOOKBACK_S / 3600} h`);
      }
      const samples = await transport.getSamples(sinceEpoch, undefined, (p) => set({ syncProgress: p }));
      const nSamples = await DB.insertSamples(activeDeviceId, samples);
      // The new rows can open or close a frozen run: re-judge the live gate.
      await refreshTempGate(activeDeviceId);

      // ⚠️ THE BOARD'S RESTING READING, JUDGED ON THE LOG THAT ENDS IN IT
      // (B1.6 review). This was written BEFORE the fetch, so its temperature
      // was judged on the phone's pre-sync log - and in the normal flow (park
      // overnight, connect in the morning) that log stops at last night's
      // drive: a freeze that began during the rest was invisible to the parked
      // rule, the row was stored with a percentage at the stuck value, and a
      // stored soc is never recomputed (and is pushed to the cloud). Now it is
      // written here, after insertSamples, so the rest that ends in the
      // reading is in the log it is judged on. A sync cut off before this
      // point writes no row; its volts are already kept in estimator_state
      // above, and the next sync writes it (recordOcv's rate bound: once).
      //
      // ⚠️ NO TEMPERATURE, NO soc (plan B1.6, D6). This stored
      // socFromOcv(volts, chem, tempC ?? 25): a reading with no
      // temperature, or one taken at a stuck one (733a's 10-19 12-hour
      // reading at 19.625 C: "90.9 %"), was stored as a percentage
      // converted at a temperature nobody measured. The row is still
      // written - the volts are a measurement - with soc null.
      try {
        const anchorChem = battery?.chemistry ?? Chemistry.Flooded;
        if (raw && recordable && raw.lastOcvEpoch > 0 && raw.lastOcvVolts != null && isChemistry(anchorChem)) {
          const tv = await tempValidAt(activeDeviceId, raw.lastOcvEpoch, raw.lastOcvTempC, { tempStuck: raw.tempStuck });
          await DB.recordOcv(activeDeviceId, {
            epochS: raw.lastOcvEpoch,
            volts: raw.lastOcvVolts,
            tempC: raw.lastOcvTempC,
            soc: socFromOcvChecked(raw.lastOcvVolts, anchorChem, raw.lastOcvTempC, tv.valid),
            restedS: raw.lastOcvRestedS,
            // E45: the chemistry's own table label ('bci-v1' is the FLOODED table; an AGM row converted on the AGM
            // table said 'bci-v1' until E45). Rows already stored keep theirs: soc_method is provenance.
            socMethod: ocvSocMethod(anchorChem),
          });
        }
      } catch { /* never let the evidence-gathering lose the measurements */ }
      // The connect seed, judged again on the log that now ends in it.
      await recheckSeed(activeDeviceId, get, set);
      // The count's own seed reading, whatever the legacy pick was (review round 3).
      await recheckCountSeed(activeDeviceId, get, set);
      // And the connect count, on the log of the gap it rests on (C5).
      // ⚠️ NOT WHEN THE CRANK LIST FAILED (C1 review): the gap's cranks are
      // part of the evidence and have not landed. The in-memory entry and the
      // persisted gap-unverified mark stay armed, so the count stays withheld
      // and the first pass whose list lands does the check with them present.
      if (!crankListError) await recheckCountGap(activeDeviceId, get, set);
      // The gate has now judged a log that reaches the present: frames may correct again.
      if (gateUnjudged.get(activeDeviceId) === transport) gateUnjudged.delete(activeDeviceId);
      // ⚠️ ONLY NOW is the reboot handled: its refetch has landed. A throw
      // above leaves the mark where it was and the next attempt reaches back
      // again, which is the whole point of keeping it apart from the row.
      if (populated) {
        await DB.setSyncWatermark('device:reboots_handled', activeDeviceId, raw!.reboots).catch(() => {});
      }

      await DB.rollupAndPrune(activeDeviceId);

      // ⚠️ TELL THE BOARD WHAT THE PHONE NOW HOLDS - ONLY AFTER A COMPLETE PASS
      // (Luke-feedback audit #26). Implemented on the board since SetAckedSeq
      // was defined and never sent. The crank list and the history have both
      // landed by here; a pass that missed a trace has not received that crank
      // whole, so it acks nothing. On the board the value is DIAGNOSTICS ONLY
      // (Store.h: only durableSeq gates reclaiming a waveform) and moves
      // forward only, so a value too LOW is harmless and one too high would
      // stick - hence after a counter restart, only what this pass listed.
      // Best-effort: never fails a sync whose data is already safe.
      if (waveformsMissed === 0 && !crankListError) {
        const acked = renumbered
          ? cranks.reduce((m, c) => Math.max(m, c.seq), 0)
          : await DB.maxCrankSeq(activeDeviceId);
        if (acked > 0 && ackedSent.get(activeDeviceId) !== acked) {
          try {
            await transport.sendCommand(Command.SetAckedSeq, argU32(acked));
            ackedSent.set(activeDeviceId, acked);
          } catch { /* diagnostic watermark only; the next pass sends it again */ }
        }
      }

      await DB.upsertDevice({ device_id: activeDeviceId, transport: transport.kind, last_seen_at: Math.floor(Date.now() / 1000) });
      // The crank list and the history both landed: the data is as fresh as
      // the board's (syncHealth.ts). A missed trace is reported separately.
      // A failed crank list is not fresh: the catch below stamps SYNC_FAILED.
      if (!crankListError) {
        await DB.setSyncWatermark(SYNC_OK_SCOPE, activeDeviceId, Math.floor(Date.now() / 1000)).catch(() => {});
      }
      // ⚠️ E45 (e): A REPLACEMENT THIS PHONE LEARNED SINCE IT CONNECTED (the cloud pull) REACHES THE BOARD NOW. The
      // connect-time write-back ran before that pull, against the battery this phone knew then; until the next
      // connection the board kept the removed battery's install date (and firmware 0.31.1+ its Rin baseline). Only
      // when the current battery's date differs from the one the board last reported this session; the same guards
      // (writeBackBattery). Best effort: a failed write is tried on the next pass or connection.
      if (vehicleId && boardInstalledAt.has(activeDeviceId)) {
        try {
          const cur = await DB.currentBattery(vehicleId);
          if (cur?.installed_at != null && cur.installed_at !== boardInstalledAt.get(activeDeviceId)) {
            await writeBackBattery(transport, activeDeviceId, vehicleId);
          }
        } catch { /* retried on the next pass */ }
      }
      // ⚠️ BOTH refreshFleet CALLS ARE LOAD-BEARING. runAlertPass iterates
      // state.fleet, so the first refresh is what hands it this sync's cranks,
      // SoC and device row; the second repaints whatever alerts it raised or
      // resolved. Collapsing them to one (W2-061's suggestion) would judge the
      // alerts on the previous sync's fleet - refuted in appA:APP-08.
      await get().refreshFleet();
      await runAlertPass();
      await get().refreshFleet();

      // Recorded where the vehicle screen shows a background sync's trouble;
      // syncIfNeeded leaves it standing until a pass misses nothing.
      if (waveformsMissed > 0) {
        set({ autoSyncError: `${waveformsMissed} trace(s) could not be downloaded; will retry` });
      }
      if (waveformsMissed > 0) {
        logEvent({
          category: 'sync', severity: 'warning', code: 'sync.traces_missed', deviceId: activeDeviceId,
          message: `${waveformsMissed} crank trace(s) could not be downloaded from the board; the app will retry`,
        });
      }
      if (crankListError) {
        // What did land goes to the cloud now: syncIfNeeded pushes only after
        // a pass that returns, and this one is about to throw.
        void get().pushToCloud();
        throw new CrankListFailedError(crankListError);
      }
      return { cranks: nCranks, samples: nSamples, waveforms: nWaves, waveformsMissed };
    } catch (e: any) {
      // ⚠️ LOGGED HERE, NOT IN THE CALLERS, so a manual "Sync now" and the
      // 120 s autosync are recorded the same way, once. A dropped link mid-
      // transfer is expected in a car and is a warning; anything else is an
      // error worth reading.
      const msg = e?.message ?? String(e);
      // A later step failed after the crank list had already failed (C1): the
      // one sync.failed row names both, or the crank failure would appear
      // nowhere for this pass.
      const alsoCrank = crankListError != null && !(e instanceof CrankListFailedError)
        ? `The crank list had also failed: ${describeError(crankListError).message}` : null;
      logError(e, {
        category: 'sync', code: 'sync.failed', deviceId: activeDeviceId,
        severity: /not connected|disconnect|cancel|timed out|another transfer/i.test(msg) ? 'warning' : 'error',
        message: `Downloading from the board failed: ${msg}`,
        ...(alsoCrank ? { detail: alsoCrank } : {}),
      });
      // ⚠️ AND REMEMBERED, so the home card and the vehicle screen stop
      // presenting the last good sync's data as fresh (syncHealth.ts). The
      // refresh is what lets them see it; neither may turn this into a new throw.
      try {
        await DB.setSyncWatermark(SYNC_FAILED_SCOPE, activeDeviceId, Math.floor(Date.now() / 1000));
        await get().refreshFleet();
      } catch { /* the original error is the one to report */ }
      throw e;
    } finally {
      set({ syncProgress: null });
    }
  },

  async pushToCloud() {
    // ⚠️ CLAIM THE FLAG BEFORE THE FIRST await, OR IT SERIALIZES NOTHING. The
    // check was here and the assignment was after the network probe - so two
    // callers (foreground and the 60 s poll, or a device sync and the timer)
    // both passed the guard, both awaited, and both ran a full sync
    // concurrently. JavaScript is single-threaded but await is a yield point,
    // and a mutex set after one is not a mutex.
    if (cloudPushInFlight) return;
    cloudPushInFlight = true;
    set({ cloudPushing: true });
    // ⚠️ CHECK THE NETWORK FIRST, SO BEING OFFLINE IS NOT AN ERROR. Without
    // this a drive through a tunnel produces a stack of "sync failed" states
    // that are not failures - the phone did exactly the right thing by keeping
    // the reading locally - and the real failures get lost among them.
    try {
      const net = await Network.getNetworkStateAsync();
      if (!net.isInternetReachable) {
        set({ cloudError: null, cloudPending: true, cloudPushing: false });
        cloudPushInFlight = false;
        return;
      }
    } catch { /* if the check itself fails, try the sync and let it decide */ }
    try {
      const r = await syncToCloud();
      // ⚠️ REPAINT AFTER A PULL. A restore writes vehicles, batteries, cranks
      // and waveforms straight into SQLite and nothing told the UI - so a user
      // who had just signed in on a new phone watched a successful sync finish
      // and still saw an empty fleet, which is indistinguishable from their
      // data being gone. Only when something actually arrived, so an ordinary
      // push does not churn every screen.
      // S1: and when it brought the other phone's readings (samples, estimator rows), so its new data shows
      // up here while the app is open, not at the next tab change.
      // ⚠️ E35: AND WHEN IT CHANGED WHAT THE FIGURES ARE JUDGED BY (annotations, temperature references, calibration
      // snapshots: pulled.quality). The 17 INTERLEAVED rows retracted in the cloud on 2026-11-11 arrived in a pull
      // that brought nothing else, so the fleet summary kept withholding Luke's rest while the vehicle screen, which
      // reads them on open, showed it.
      if (r.pulled.vehicles || r.pulled.cranks || r.pulled.waveforms || r.pulled.ocv || r.pulled.readings || r.pulled.quality) {
        await get().refreshFleet();
      }
      // ⚠️ B5.4 (D12): the deliberate skip (no cloud in this build) is not a refusal and logs nothing. A lost
      // session in a configured build stops cloud sync, so it stays an Error row under its own code (review
      // round 2, cloudSkip.ts); a real refusal is cloud.push_partial as before.
      if (r.skipped === SKIP_NO_SESSION) {
        logEvent({ category: 'cloud', severity: 'error', code: 'cloud.no_session', windowMs: CLOUD_LOG_WINDOW_MS,
          message: 'Cloud sync stopped: no signed-in session', detail: r.skipped });
      } else if (r.skipped && !isDeliberateSkip(r.skipped)) {
        logEvent({ category: 'cloud', severity: 'error', code: 'cloud.push_partial', windowMs: CLOUD_LOG_WINDOW_MS,
          message: 'Part of the cloud sync was refused', detail: r.skipped });
      }
      // S1: tell the other phone there is something to pull - only when this sync uploaded rows.
      if (syncedChannel && Object.values(r.pushed).some((n) => typeof n === 'number' && n > 0)) {
        void syncedChannel.send({ type: 'broadcast', event: 'synced', payload: { install: INSTALL_ID } }).catch(() => {});
      }
      set({
        lastPush: r,
        cloudError: r.skipped ?? null,
        cloudSyncedAt: r.skipped ? get().cloudSyncedAt : Date.now(),
        // ⚠️ STILL PENDING IF ANYTHING WAS SKIPPED. Clearing this
        // unconditionally stopped the 60-second retry, which only runs while
        // cloudPending is true - so a partial sync (one vehicle rejected, a
        // chunk refused) reported itself finished and the backlog then sat
        // there until the app was next foregrounded.
        cloudPending: !!r.skipped,
      });
    } catch (e: any) {
      // Recorded, never raised. The data is on the phone; the mirror being
      // behind is a status line, not an interruption.
      // ⚠️ AND A DROPPED CONNECTION IS NOT AN ERROR AT ALL. The network probe
      // above already treats being offline that way; a request that STARTS and
      // is then cancelled mid-flight is the same event caught a moment later,
      // and it arrived here as a raw Swift stack trace on the settings screen.
      const msg = e?.message ?? String(e);
      if (!isTransportFailure(msg)) {
        logError(e, { category: 'cloud', severity: 'error', code: 'cloud.push_failed', windowMs: CLOUD_LOG_WINDOW_MS,
          message: `Cloud sync failed: ${msg}` });
      }
      set({
        cloudError: isTransportFailure(msg) ? null : msg,
        cloudPending: true,
      });
    } finally {
      cloudPushInFlight = false;
      lastOwnPushEndedAt = Date.now();
      set({ cloudPushing: false });
      if (pullAfterPush) {
        pullAfterPush = false;
        setTimeout(() => { void get().pushToCloud(); }, 1000);
      }
    }
  },

  async sendCommand(cmd, arg) {
    const { transport, activeDeviceId } = get();
    if (!transport) throw new Error('Not connected');
    // ⚠️ EVERY CALIBRATION COMMAND IS RECORDED, WITH ITS VALUE AND BOARD
    // (OPEN_WORK E45 F2). The one path every sender takes - Developer Mode's
    // controls and terminal, Diagnostics' zero - so none can skip it. A
    // simulated board's commands are demo, not a calibration, and stay out.
    const logCal = (error: string | null) => {
      if (transport.kind === 'sim') return;
      const ev = calibrationCommandEvent(cmd, arg, activeDeviceId, error);
      if (ev) logEvent(ev);
    };
    try {
      await transport.sendCommand(cmd, arg);
    } catch (e: any) {
      logCal(e?.message ?? String(e));
      throw e;
    }
    logCal(null);
  },


  simStartEngine() {
    const t = get().transport;
    if (t instanceof SimTransport) t.startEngine();
  },
  simSetScenario(s) {
    const t = get().transport;
    if (t instanceof SimTransport) t.setScenario(s);
  },
  simAdvanceHours(h) {
    const t = get().transport;
    if (t instanceof SimTransport) t.advanceHours(h);
  },
  simSetTimeScale(x) {
    const t = get().transport;
    if (t instanceof SimTransport) t.setTimeScale(x);
  },
}));

/* ---------------------------------------------------------------- */

/* ---- connect serialisation ------------------------------------------- *
 * connectTo queues connectInner behind whatever attempt is running. See the
 * note in connectTo; `connectsPending` is what autoConnectNearby and
 * reconnectIfIdle consult. */
let connectChain: Promise<void> = Promise.resolve();
let connectsPending = 0;
/** Attempts queued and not yet started, by precedence (E43). */
const waitingConnects = new Set<{ rank: number }>();

/**
 * Why an AUTOMATIC attempt should not run now that its turn has come, or null.
 * Never while signed out, never to a board the user disconnected from, nothing
 * at all while the app stays in front after a Disconnect, never over the
 * user's choice of another board, never over a live link, never ahead of a
 * higher-precedence attempt queued behind it.
 */
function standAside(peripheralId: string, rank: number): string | null {
  // Signed out (review T1): nothing connects by itself behind the login screen.
  if (keeper.signedOutPause()) return 'Signed out';
  // A deliberate Disconnect sticks (review T2): never back to THAT board by itself, and nothing at all while the
  // app stays in front - it must not jump to another car on screen.
  if (keeper.isReleased(peripheralId)) return 'The user disconnected from this board';
  if (keeper.foregroundHold()) return 'The user disconnected: nothing connects by itself while the app is open';
  if (keeper.userSessionBlocks(peripheralId)) return 'The connection the user chose is in use';
  if (useApp.getState().transport) return 'Already connected to a monitor';
  for (const w of waitingConnects) if (w.rank > rank) return 'A connection with higher priority is waiting';
  return null;
}

/** One connection attempt. Only ever entered through connectTo's chain. */
async function connectInner(d: DiscoveredDevice, vehicleId: string | null, expect?: string): Promise<void> {
  const set = useApp.setState;
  const get = useApp.getState;
  cancelReconnect();
  await get().disconnect();
  set({ lastError: null, userDisconnected: false, reconnecting: false, nextRetryAt: null });

  let transport: Transport;
  if (d.kind === 'sim') {
    const seeded = SimScanner.FLEET.find((f) => f.deviceId === d.deviceId);
    transport = new SimTransport({
      deviceId: d.deviceId ?? undefined,
      scenario: seeded?.scenario ?? 'healthy',
      timeScale: 1,
      wifi16: seeded?.wifi16 === true,
    });
  } else {
    // Imported lazily: react-native-ble-plx has no implementation in Expo Go
    // or on web, and a top-level import would break those environments even
    // when the user never opens the BLE path.
    const { BleTransport } = require('../device/bleTransport') as typeof import('../device/bleTransport');
    transport = new BleTransport(d.id);
  }

  /* ---- this attempt's drop handler ----------------------------------- *
   * ⚠️ OWNED PER ATTEMPT, NOT PER STORE. The handler used to decide "already
   * handled" from `!get().transport`, which is ALSO true for the whole window
   * between connect() resolving and set({ transport }) - so a drop in that
   * window (the board resetting while upsertDevice ran) was swallowed, no
   * 'down' row was written, no reconnect was scheduled, and connectTo then
   * installed the dead transport, which blocked every automatic reconnect
   * until a force-quit (W2-055). `installed` names the window explicitly;
   * `droppedEarly` is how the attempt learns it lost the link mid-handshake.
   * `armed` skips StateEmitter's synchronous replay of the current phase on
   * subscribe ('disconnected' on a fresh transport), which is not an event. */
  let installed = false;
  let droppedEarly = false;
  let armed = false;
  const myUnsub = transport.onConnectionChange((s) => {
    set({ connection: s });
    if (s.phase === 'error') {
      set({ lastError: s.message });
      logEvent({ category: 'connection', severity: 'warning', code: 'connect.failed',
        deviceId: d.deviceId ?? null, message: `Could not connect to the board: ${s.message}` });
    }

    // ⚠️ A DROP IS AN EVENT, NOT JUST A PHASE. Setting `connection` was the
    // entire response to losing the board, which left a dead transport in
    // state (blocking every auto-reconnect) and no record that anything had
    // happened - so a drive simply stopped having data and the trip page
    // drew that as the car standing still.
    const dropped = s.phase === 'disconnected'
      || (s.phase === 'error' && s.recoverable);
    if (!dropped) return;
    if (!armed) return;                            // the subscribe replay
    const { activeDeviceId, userDisconnected } = get();
    if (userDisconnected) return;          // they asked; not a fault
    if (!installed) { droppedEarly = true; return; } // connectInner cleans up
    if (get().transport !== transport) return;      // already handled this drop

    if (activeDeviceId) {
      // ⚠️ NEVER NULL. 712 of 712 live rows had reason NULL because every real
      // drop arrives as 'disconnected' with no error from the stack, and NULL
      // is indistinguishable from "nobody wrote one". The text is for a human
      // reading a trip and nothing branches on it; the board's own account of
      // a reset goes on the next 'up' row, which is the only place it can be
      // read (W1-082, W1-026).
      void DB.recordLinkEvent(
        activeDeviceId, 'down',
        s.phase === 'error' ? s.message : 'link lost; BLE stack gave no error',
      ).catch(() => { /* a lost breadcrumb must not break reconnection */ });
    }
    // ⚠️ THE WATCHER IS DELIBERATELY LEFT RUNNING. stopTracking() lives in
    // disconnect(), and calling it here would end the route at the moment
    // the radio dropped - which is precisely the drive Chris lost. The
    // engine signal is gone, so tripTracker's own idle timeout is what
    // eventually stops it; see startTracking.
    releaseDroppedTransport();
    noteLinkLost(activeDeviceId ?? undefined);
    scheduleReconnect();
    // E43: and the standing request goes back up, which - unlike the backoff timer - survives the app being
    // suspended: iOS completes it when the board is back in range.
    keeper.onLinkDropped(activeDeviceId ?? null);
  });
  armed = true;
  connUnsub = myUnsub;

  /* ---- the handshake, as one unit --------------------------------------- *
   * ⚠️ ANYTHING THAT THROWS BETWEEN connect() AND set({ transport }) USED TO
   * ORPHAN A LIVE LINK. A ContractError on DEVICE_INFO from a mismatched
   * board, a SQLite failure in upsertDevice or loadSocState, an 'Empty read':
   * connectTo rethrew and the peripheral stayed connected with a live
   * telemetry monitor and no owner, so the next automatic attempt found the
   * radio busy (W1-058). The link is released on every exit of this block,
   * and a drop the handler saw mid-handshake is surfaced as the failure it
   * was rather than being carried into an installed-but-dead transport. */
  const dropCheck = () => {
    if (droppedEarly) throw new Error('The monitor disconnected while connecting');
  };
  let info: DeviceInfo;
  try {
    await transport.connect();
    dropCheck();

    info = await transport.readInfo();
    dropCheck();
    // E43: a board found by the discovery scan is taken for the one its advertised name matched - refused, before
    // anything is written, if it is any other (a name collision, a stranger's board).
    if (expect && info.deviceId !== expect) {
      // Not the board's id: it is someone else's, and this message goes to the synced event log.
      throw new Error(`This monitor is not the one it was taken for (${expect})`);
    }
    // Every problem logged from here on carries this board and its firmware.
    setEventContext({ deviceId: info.deviceId, firmware: info.firmware });
    await DB.upsertDevice({
      device_id: info.deviceId,
      vehicle_id: vehicleId,
      firmware: info.firmware,
      hardware: info.hardware,
      transport: d.kind,
      peripheral_id: d.id,
      last_seen_at: Math.floor(Date.now() / 1000),
    });
    dropCheck();

    const seedBattery = vehicleId ? await DB.currentBattery(vehicleId) : null;
    // ⚠️ E45 (b): NO SEED FROM BEFORE THE CURRENT BATTERY. The board republishes the removed battery's rest as its
    // lastOcv until it re-anchors (1c8f5733cfae: the 11-15 17:12Z 12.509 V rest, four days after the swap), and the
    // stored rows and the persisted count can be older still. A replaced battery's seeds start at
    // shownCharge.batteryChargeFromS; a vehicle's first battery has no boundary.
    const seedFromS = seedBattery && vehicleId
      ? batteryChargeFromS(seedBattery.installed_at, await DB.attributionStart(seedBattery.id, vehicleId).catch(() => null)) : null;
    const ownBatteryAt = (t: number | null | undefined) => seedFromS == null || (t != null && Number.isFinite(t) && t >= seedFromS);
    // The persisted count is freshened (B3.2, C5; countGapRecheck re-judges it).
    const persistedRow = await loadPersistedSocState(info.deviceId);
    const connectS = Math.floor(Date.now() / 1000);
    const persisted = freshenLoadedSocState(persistedRow.state, connectS, persistedRow.savedAtS);
    // "Temperature unavailable since" survives a reconnect (SOC_TEMP_INVALID_SCOPE).
    const persistedCapped = await withTempValidity(info.deviceId, persisted);
    dropCheck();
    const seedChem = (seedBattery?.chemistry ?? Chemistry.Flooded) as Chemistry;

    /* ---- a live seed from the board's own estimator, read right now ----- *
     * ⚠️ TRIED BEFORE THE LOCAL-DB FALLBACK, NOT INSTEAD OF persisted. The
     * board has been counting the whole time regardless of who was
     * connected, so its own live anchor is generally the freshest thing
     * available - fresher than waiting on a cloud-synced ocv_readings row
     * that may not exist on this phone yet. pickSocSeed below still keeps
     * `persisted` whenever it is already at least as fresh (this phone never
     * disconnected, or reconnected moments ago) - same "overwriting it would
     * throw away everything counted since" rule as the fallback below.
     *
     * ⚠️ A FAILED READ MUST NEVER FAIL THE CONNECT. Older firmware has no
     * RAW_STATE characteristic, a newer frame than this app decodes throws a
     * ContractError, and a BLE timeout is just a radio fault - sync() treats
     * all three the same way (not fatal), and this optimisation gets no more
     * license to break a connection than the periodic sync does. */
    let liveSeed: SocState | null = null;
    let liveRaw: RawEstimatorState | null = null;
    try {
      const raw = await transport.readRawState();
      if (raw) {
        liveSeed = ownBatteryAt(raw.lastOcvEpoch)
          ? seedSocFromLiveEstimator(raw, seedChem, Math.floor(Date.now() / 1000), await liveSeedTemp(info.deviceId, raw)) : null;
        liveRaw = raw;
      }
    } catch { /* an unreadable live frame just leaves the local/DB seed as the answer */ }
    dropCheck();

    /* ---- seed from a real measurement, not from 0.5 --------------------- *
     * ⚠️ THE NUMBER WAS ALREADY IN THE DATABASE AND THE GAUGE IGNORED IT.
     * Every sync stores the board's own rested OCV anchor through
     * DB.recordOcv, so ocv_readings holds a genuine device-measured state of
     * charge - while the headline rendered a hardcoded half. Luke installed on
     * a battery resting at 12.78 V, which is ~100 % on the flooded curve, and
     * was shown 50 %.
     *
     * ⚠️ ONLY WHEN NOTHING ELSE IS AVAILABLE. A saved state is the live
     * integrator and the live read above is the board's own truth; this is
     * the last resort for a phone with no persisted state AND an unreadable
     * or empty live frame (older firmware, a drop mid-read). */
    let fallbackSeed: SocState | null = null;
    let fallbackRow: DB.OcvRow | null = null;
    if (!persisted && !liveSeed) {
      try {
        // ⚠️ R2 (field data 2026-10-06): ocv[0] is the newest STORED row,
        // whatever its source, and the board's 65-minute "settled" reading
        // (rested_s ~3900) reads 20-100 mV high on this car - it has not
        // finished relaxing. A row the phone itself wrote only exists past
        // SETTLED_REST_S (shouldRecordLiveOcv), and the board's own 12 h
        // reading is rested_s ~43200, so filtering on rested_s here keeps
        // both of those and only refuses the too-early one. A few rows, not
        // one, because the newest row overall can be the too-early one while
        // an adequately-rested one from the same rest sits right behind it.
        const ocv = await DB.listOcv(info.deviceId, 0, 10);
        const settled = ocv.find((r) => (r.rested_s ?? 0) >= SETTLED_REST_S && ownBatteryAt(r.epoch_s)) ?? null;
        // ⚠️ THE SAME GUARDED SEED AS refreshFleet (W1-071). This site seeded
        // from a row of ANY age with secondsSinceAnchor reset to 0, so a fresh
        // phone could show a weeks-old voltage as "Confirmed - Measured at
        // rest" with the decay clock restarted. seedSocFromOcv refuses a row
        // past MAX_OCV_SEED_AGE_S and carries the real age.
        fallbackSeed = seedSocFromOcv(settled, seedChem, Math.floor(Date.now() / 1000), await rowSeedTemp(info.deviceId, settled));
        if (fallbackSeed && settled) fallbackRow = settled;
      } catch { /* an unreadable anchor just leaves the gauge honest at '—' */ }
    }
    dropCheck();
    const persistedOwn = socStateForBattery(persistedCapped, seedFromS);   // E45 (b): not a count from before this battery
    const picked = pickSocSeed(persistedOwn, liveSeed, fallbackSeed);
    // The count rides with the freshest anchored count among the candidates (B3.2).
    let count = freshestCount(persistedOwn, liveSeed, fallbackSeed);
    // ⚠️ B5.5 (review round 6): A COUNT SEEDED FROM A REST A DATA-QUALITY WINDOW EXCLUDES ANCHORS NOTHING
    // (countSeedExclusion, fleetCharge's rule), whichever candidate it came from; recheckCountSeed judges it again
    // after the first sync. Unreadable annotations here: none (as fleetCharge reads them); the recheck fails closed.
    if (count.anchored) {
      let seedAnns: Awaited<ReturnType<typeof DB.listAnnotations>> = [];
      try { seedAnns = await DB.listAnnotations(info.deviceId); } catch { seedAnns = []; }
      if (countSeedExclusion(seedAnns, info.deviceId, count)) count = { ...count, anchored: false, soc: 0, gapUnverifiedFromS: null };
    }
    tempInvalidWritten.delete(info.deviceId);
    seedRecheck.delete(info.deviceId);
    countSeedRecheck.delete(info.deviceId);
    countGapRecheck.delete(info.deviceId);
    const fromPersisted = !!persistedOwn?.count?.anchored && persistedOwn.count.anchorEpochS === count.anchorEpochS
      && persistedOwn.count.anchorKind === count.anchorKind;
    if (count.anchored) {
      // A persisted count's gap runs from its save - or from an older gap a dropped connect never got to
      // check (socPersist markGapUnverified); a seed's from its reading. The start is persisted until the
      // check after this connection's first sync clears it, so a drop before that sync cannot lose it.
      const fromS = fromPersisted ? unverifiedGapFrom(persistedRow) : count.anchorEpochS;
      if (fromS != null && Number.isFinite(fromS)) {
        countGapRecheck.set(info.deviceId, { fromS, toS: connectS, anchorEpochS: count.anchorEpochS, anchorKind: count.anchorKind });
        await markGapUnverified(info.deviceId, fromS, count.anchorEpochS);
        // ⚠️ AND NOT SHOWN UNTIL THAT CHECK HAS RUN (review round 2): liveSoc is the vehicle screen's
        // figure, so a count installed here would be published as measured over a gap nobody has looked
        // at - for the whole connection if the first sync keeps failing. recheckCountGap clears the mark.
        count = { ...count, gapUnverifiedFromS: fromS };
      } else {
        // A gap whose start is unknown cannot be checked (C5: refused).
        count = { ...count, anchored: false, soc: 0 };
      }
    }
    // The count's seed reading likewise, apart from the legacy pick (countSeedRecheck, review round 3).
    if (count.anchored && count.anchorKind === 'seed12h' && count.anchorEpochS != null) {
      const e = count.anchorEpochS;
      // The board's own reading of that epoch is judged afresh even when the count was persisted from it: the
      // log now reaches further past the reading, so a frozen run an earlier check was too early to see is seen.
      if (liveRaw && liveRaw.lastOcvEpoch === e) {
        countSeedRecheck.set(info.deviceId, { epochS: e, tempC: liveRaw.lastOcvTempC, tempStuck: liveRaw.tempStuck === true });
      } else if (fallbackRow && fallbackRow.epoch_s === e) {
        countSeedRecheck.set(info.deviceId, { epochS: e, tempC: fallbackRow.temp_c, tempStuck: false });
      } else if (fromPersisted) {
        // The persisted unchecked gap reaching back to the reading itself means the connect that seeded this
        // count never ran its first sync, so neither check ran (recheckCountGap clears the mark only after
        // recheckCountSeed has run in the same sync). The board's flag at that reading is not stored: the
        // log's annotations and frozen runs are what tempValidAt has left, so they are asked.
        const unv = persistedRow.unverifiedFromS;
        if (unv != null && Number.isFinite(unv) && unv > 0 && unv <= e) {
          countSeedRecheck.set(info.deviceId, { epochS: e, tempC: count.anchorTempC, tempStuck: false });
        }
      } else {
        // A seed12h count none of the above produced cannot be judged: not shown.
        count = { ...count, anchored: false, soc: 0, gapUnverifiedFromS: null };
      }
    }
    const seeded0 = picked ? { ...picked, count } : (count.anchored ? { ...initialSocState(), count } : null);
    // ⚠️ B4.6 (B1.6 review round 2, N3): "TEMPERATURE UNAVAILABLE SINCE" NEVER
    // MOVES LATER ON A RECONNECT. Only the persisted state carried it
    // (withTempValidity). When the board's fresher live seed - or no seed -
    // won instead, the first invalid frame restarted the clock at the frame
    // and persistTempInvalid wrote that later time over the stored one. The
    // stored start is laid over whatever seeds the live state; a measured
    // temperature still clears it exactly as before (stepSoc), so this only
    // ever keeps the earlier start of a fault that has not been seen to end.
    // With no soc_state row, persistedCapped is null (withTempValidity returns
    // null for a null state): the stored start is read over an empty state.
    const sinceState = persistedCapped ?? await withTempValidity(info.deviceId, initialSocState());
    dropCheck();
    const carriedSince = sinceState?.tempValid === false ? (sinceState.tempInvalidSinceS ?? null) : null;
    const seeded = carriedSince == null ? seeded0 : (() => {
      const base = seeded0 ?? initialSocState();
      return { ...base, tempValid: false, tempInvalidSinceS: earliest(carriedSince, base.tempValid === false ? base.tempInvalidSinceS : null) };
    })();
    // The seed's reading is judged again once this connect's sync has the log
    // that ends in it (seedRecheck).
    if (picked && picked === liveSeed && liveRaw) {
      seedRecheck.set(info.deviceId, { epochS: liveRaw.lastOcvEpoch, tempC: liveRaw.lastOcvTempC, tempStuck: liveRaw.tempStuck === true });
    } else if (picked && picked === fallbackSeed && fallbackRow) {
      seedRecheck.set(info.deviceId, { epochS: fallbackRow.epoch_s, tempC: fallbackRow.temp_c, tempStuck: false });
    }
    // No correction until this connection's first sync has judged the
    // temperature on the log that reaches the present (gateUnjudged).
    gateUnjudged.set(info.deviceId, transport);
    // Same synchronous block as the install: from here a drop belongs to the
    // handler, not to this attempt's catch.
    installed = true;
    // E45: when THIS connection came up (phone clock, as estimator_state.read_at), for the parasitic point rule's
    // park clock: only a read taken after it describes the park this phone is watching (alertInputs.pointRuleQuietS).
    linkUpAtS.set(info.deviceId, Math.floor(Date.now() / 1000));
    lastBusyAtS.delete(info.deviceId);
    set({
      transport,
      activeDeviceId: info.deviceId,
      activeVehicleId: vehicleId,
      liveSoc: seeded ?? initialSocState(),
    });
    // E43: a live link - the standing request is closed, the diary notes a background or restored link.
    keeper.onLinkInstalled(transport, info.deviceId);
  } catch (e: any) {
    myUnsub();
    if (connUnsub === myUnsub) connUnsub = null;
    await transport.disconnect().catch(() => { /* already gone */ });
    // ⚠️ THE HANDLER IS ALREADY DETACHED, SO THE TRANSPORT'S OWN 'disconnected'
    // NEVER ARRIVES. Without this the store sat at phase 'ready' with no
    // transport until the next attempt, and firmware.tsx / diagnostics.tsx
    // read `phase === 'ready'` as a live link. On the droppedEarly path the
    // handler set it before returning; setting it again is harmless.
    set({ connection: { phase: 'disconnected' }, lastError: e?.message ?? String(e) });
    throw e;
  }

  /* ---- after install, every await can lose the race with the handler ---- *
   * ⚠️ FROM HERE A DROP IS THE HANDLER'S, AND THIS ATTEMPT MUST STAND ASIDE.
   * releaseDroppedTransport() has already nulled state.transport, cleared the
   * timer and scheduled the reconnect; if this function then carried on it
   * would re-arm telemetryUnsub and a 120 s autosync timer against a released
   * transport, and scheduleReconnect's own `transport` check would see the
   * dead one and cancel the retry. `gone()` is the one question each step
   * asks before touching shared state. */
  const gone = () => get().transport !== transport;

  // Pair the phone's wall clock to the device uptime so undated crank events
  // captured while we were away can be placed on a timeline.
  // B4.6: the value sent is the value recorded below (not a later Date.now()).
  const sentS = Math.floor(Date.now() / 1000);
  try {
    await transport.sendCommand(Command.SetTime, u32(sentS));
  } catch (e) {
    if (gone()) return;   // the drop handler owns this failure
    throw e;
  }
  if (gone()) return;
  // ⚠️ B4.6: RECORD THE SYNC. Whatever clock the board ran on before this line
  // ends here, so the moment is the evidence lib/dq detectClock needs to place
  // a clock that ran wrong since a reboot (733a, 10-18: 261 s behind for 13.5 h,
  // found only by the gap the sync left in the log). Phone time; a 'settime'
  // row is kept out of every link-event reader and the cloud push (db
  // listSetTimes). Stamped with the value SENT (sentS), so a slow write cannot
  // move the breadcrumb past rows the board logged after the sync. Best-effort:
  // a lost breadcrumb must not fail the connect.
  void DB.recordLinkEvent(info.deviceId, 'settime', null, sentS)
    .catch(() => { /* detectClock falls back to the 'up' row of this connect */ });

  /* ---- make sure the board knows what battery it is on ------------------ *
   * ⚠️ THE RATING WAS ONLY EVER PUSHED AT COMMISSIONING, AND ONLY IF THE
   * BOARD HAPPENED TO BE CONNECTED AT THAT MOMENT. If that write did not
   * land - commissioned from the sofa, out of range, a failed write the user
   * dismissed - the device sits at rated_cca = 0 for ever, and BOTH of its
   * estimators go quiet: the SOH branch is gated on `ratedCca > 0` and the
   * coulomb tracker has no capacity to divide by. The symptom is not an
   * error; it is two blank readings that look like the battery is simply not
   * being measured yet.
   *
   * Re-asserting on every connect costs one read and, almost always, no
   * write. Doing it here rather than in commission.tsx is deliberate: this
   * is the only code path that runs every time the two are actually talking.
   */
  try {
    // ⚠️ READ CONFIG UNCONDITIONALLY, NOT ONLY WHEN A BATTERY IS
    // COMMISSIONED. `zeroed` is cached from here and the parked-draw
    // assessment refuses to judge without it; hanging that read off
    // `battery?.rated_cca` meant an uncommissioned board never reported its
    // calibration state at all.
    const cfg = await transport.readConfig();
    liveCal.set(info.deviceId, { shuntMicroOhm: cfg.shuntMicroOhm > 0 ? cfg.shuntMicroOhm : null, voltsCalibrated: cfg.voltsCalibrated === true });
    await DB.setDeviceZeroed(info.deviceId, cfg.zeroed);
    // ⚠️ EVERY CONFIG READ IS A CALIBRATION SNAPSHOT (fw:FW-08). devices.zeroed
    // caches the one bit the parked-draw verdict needs; device_calibration
    // keeps the whole frame - when the zero was taken, at what temperature,
    // the shunt and trims, and on 0.28 the ADC's reinit/CRC counters - so a
    // sample or a crank can be traced to the calibration it was taken under.
    // Its own try: a provenance row must never cost the CCA write-back below.
    // The `cal temp` trim rides on Status (firmware 0.47.0, byte 5 - no Config
    // byte was free), so it is read here, beside the Config it is recorded
    // with: each snapshot then names the temperature scale it was taken on.
    // A failed or older Status read records NULL ("not reported").
    // An async wrapper, so even a transport without readStatus cannot throw
    // past the CCA write-back below.
    const trim = await (async () => (await transport.readStatus()).tempTrimC ?? null)().catch(() => null);
    try { await DB.recordDeviceCalibration(info.deviceId, cfg, undefined, trim); }
    catch { /* the live zeroed bit above is what the verdicts read */ }
    await writeBackBattery(transport, info.deviceId, vehicleId, cfg);
  } catch { /* the board still works; its own estimates just stay quiet */ }

  let lastAt = Date.now();
  // Time the count did not step while connected (a frame gap over the 60 s cap, a skipped frame): carried
  // as unobserved time into the next step (noteUnobservedTime, B3.2 review).
  let unobservedS = 0;
  // The battery as last looked up this connection: a frame whose fleet lookup fails mid-refresh uses it,
  // and with none yet the count skips the frame (countSkip) rather than wiping a 12-hour anchor.
  let connBattery: DB.BatteryRow | null | undefined;
  resetLiveEngine(info.deviceId);
  let lastKnownCrankCount = await DB.maxCrankSeq(info.deviceId);
  await refreshTempGate(info.deviceId);
  if (gone()) return;
  telemetryUnsub = transport.subscribeTelemetry((t) => {
    const now = Date.now();
    const elapsedS = Math.max(0, (now - lastAt) / 1000);
    const dt = Math.min(60, (now - lastAt) / 1000);
    lastAt = now;
    if (elapsedS > 60) unobservedS += elapsedS - 60;
    // E47: a stop this phone heard and saw hold for 30 s is the board's engine off, written for every phone and for the
    // drive's end (lib/engineEvents.ts). Here, not in the route recorder: a phone without location access records no
    // route but hears the stop all the same.
    const heldStop = noteLiveEngine(info.deviceId, Math.floor(now / 1000), elapsedS, t.flags, t.volts, t.amps);
    if (heldStop) logEvent({ ...engineOffHeardEvent(heldStop), deviceId: info.deviceId });
    // E45 (review B1): a non-quiet frame on this link (|I| >= 0.5 A, the engine, charging, or no current reading)
    // ends the board park clock's say for the parasitic point rule until the next link (alertInputs.pointRuleQuietS).
    if (t.amps == null || !(Math.abs(t.amps) < REST.currentThresholdA) || (t.flags & (TFlag.ENGINE_RUNNING | TFlag.CHARGING)) !== 0) {
      lastBusyAtS.set(info.deviceId, Math.floor(now / 1000));
    }

    const entry = get().fleet.find((f) => f.device?.device_id === info.deviceId);
    if (entry) connBattery = entry.battery;
    const battery = entry ? entry.battery : connBattery;
    // The legacy fields read the lookup exactly as before (D51): undefined on a miss, so their 60 Ah fallback.
    const legacyBattery = entry?.battery;
    const prev0 = get().liveSoc ?? initialSocState(t.soc ?? 0.5);

    // The device's lifetime crank counter. When it moves past what we have
    // stored there is a new event to pull, and this is the only signal the
    // app gets - there is no notification for it in the contract.
    const pullIfCrankCountMoved = () => {
      // ⚠️ ANY CHANGE, NOT ONLY "MORE". A board that restarted its numbering
      // counts up from 1 again, below the phone's highest seq, and `>` never
      // fired for any of those starts; the 2-minute pass was all that caught
      // them. sync() itself decides what to ask for.
      if (t.crankCount !== lastKnownCrankCount) {
        lastKnownCrankCount = t.crankCount;
        void get().syncIfNeeded();
      }
    };
    // ⚠️ THE ROUTE FOLLOWS THE ENGINE, NOT THE APP. Recording whenever the
    // Trips page is open would capture a walk around a car park and miss the
    // motorway; this is the same fact the trip derivation uses later, so the
    // route and the trip agree about when the drive was. It stops on engine
    // off - a location watcher left running is the fastest way to flatten a
    // phone, and a battery monitor doing that would be hard to defend.
    // Build 46: engine OFF ends the drive through endDrive(), which also notes
    // where the car was left - the next drive's start, and its geofence
    // (src/lib/tripTracker.ts). stopTracking() is for a deliberate disconnect.
    //
    // ⚠️ AND A PARKED LINK MOVES THE CAR'S GEOFENCE (E42). The geofence that
    // starts a route with the app closed only moved when a RECORDED drive
    // ended, so one drive this phone missed left it guarding a spot the car
    // had gone from, and every later departure went unseen (the Silverback
    // Corolla, drives #6-#14). This link puts the phone within metres of the
    // board, and AT_REST is the board saying the car is parked - not key-on,
    // never cranking - so the tracker takes a fix and arms the geofence there.
    // It rate-limits itself; this only says "linked and parked, now".
    //
    // ⚠️ E43: THE SAME IN THE BACKGROUND. A link iOS completed with the app
    // suspended delivers these frames too, so the engine signal starts GPS
    // (background updates, with "Always") exactly as it does on screen. And
    // every frame is the keeper's clock for letting a parked link go.
    //
    // ⚠️ E43: A BOARD THAT IS NOT ONE OF THE CARS NEVER TOUCHES ANOTHER CAR'S
    // DRIVE. A user session on a bench board while a car's route records (the
    // user's choice wins the link; the drive keeps its GPS): a bench supply at
    // 14 V reads as "engine running", and startTracking would end the car's
    // route as "another board's engine started".
    const followTheEngine = () => {
      const rec = typeof sessionDeviceId === 'function' ? sessionDeviceId() : null;
      const benchOverDrive = rec != null && rec !== info.deviceId && !keeper.isVehicleBoard(transport.id);
      // E45: a frame that does not say parked means the phone is no longer beside a PARKED car.
      if (typeof noteBoardFrame === 'function') {
        noteBoardFrame(info.deviceId, !!(t.flags & TFlag.AT_REST) && !(t.flags & TFlag.ENGINE_RUNNING) && !(t.flags & TFlag.CRANK_IN_PROGRESS));
      }
      if (t.flags & TFlag.ENGINE_RUNNING) {
        if (!benchOverDrive) startTracking(info.deviceId).catch(() => { /* the tracker reports its own failures */ });
      } else if (tracking()) {
        endDrive(info.deviceId).catch(() => { /* the tracker reports its own failures */ });
      } else if ((t.flags & TFlag.AT_REST) && !(t.flags & TFlag.CRANK_IN_PROGRESS)) {
        // E43: every car this phone links to gets its geofence moved (E42), not only the ones it has driven.
        const car = keeper.isVehicleBoard(transport.id) && (t.crankCount > 0 || lastKnownCrankCount > 0);
        Promise.resolve(car ? noteParkedLink(info.deviceId, { car }) : noteParkedLink(info.deviceId))
          .then((out) => { if (out) keeper.onGeofenceOutcome(info.deviceId, out); })
          .catch(() => { /* the tracker reports its own failures */ });
      }
      keeper.onFrame(info.deviceId, t.flags);
    };

    // No reading, no step. Feeding 0 V into the OCV correction would drag
    // the estimate to empty every frame the ADC is absent.
    //
    // ⚠️ BUT CRANK SYNC AND THE ENGINE FOLLOWER ALWAYS RUN (plan B1.6). This
    // returned early on a null tempC too, before both: a stuck or missing
    // temperature sensor (firmware 0.33.0 sends NaN for a stuck one, so this
    // becomes the normal fault path) stopped crank sync and trip tracking and
    // froze the phone counter on its last value. A missing temperature now
    // only stops the OCV correction (tempValid below); volts or amps missing
    // still skip the step.
    if (t.volts == null || t.amps == null) {
      unobservedS += dt;
      set({ telemetry: t });
      pullIfCrankCountMoved();
      followTheEngine();
      return;
    }
    // Is the temperature a measurement right now? Null on the frame, the
    // board's TEMP_STUCK flag, or an open temperature annotation / frozen
    // run (the gate, refreshed after each sync).
    const gateHere = tempGate.deviceId === info.deviceId ? tempGate.valid : true;
    const tempValid = t.tempC != null && Number.isFinite(t.tempC)
      && boardTempStuck.get(info.deviceId) !== true && gateHere;
    // ...and has the gate judged a log that reaches the present yet? Not
    // between connect and this connection's first sync (gateUnjudged).
    const gateJudged = !gateUnjudged.has(info.deviceId);

    /* ---- one chemistry, resolved once, refused if unknown ----------------- *
     * ⚠️ THIS WAS THE ONE CHEMISTRY CAST LEFT UNGUARDED. The live-OCV row below
     * and the sync anchor refuse a chemistry outside 0-3; stepSoc did not, and
     * chargeAcceptance()/socFromOcv() throw RangeError for one - so a battery
     * row carrying an unknown chemistry (batteries.chemistry has no CHECK
     * locally; a future catalog or cloud pull can carry one) threw out of this
     * handler into the BLE monitor callback on every charging frame, and on
     * every quiet frame once REST.minSeconds accrued. `telemetry` was never
     * set and the crank-count trigger below was never reached. The frame is
     * kept, the engine is still followed, and the step is refused: the gauge
     * stays at the persisted value rather than being graded on a Flooded curve
     * nobody chose (app-estimation hand-off, W1-078). */
    const chem = battery?.chemistry ?? Chemistry.Flooded;
    if (!isChemistry(chem)) {
      unobservedS += dt;
      set({ telemetry: t });
      pullIfCrankCountMoved();
      followTheEngine();
      return;
    }
    const prev = unobservedS > 0 ? noteUnobservedTime(prev0, unobservedS) : prev0;
    unobservedS = 0;
    const next = stepSoc(prev, {
      volts: t.volts,
      amps: t.amps,
      // A NaN, never a fabricated temperature: stepSoc refuses a non-finite
      // tempC whatever tempValid says, and uses it only for the OCV pull.
      tempC: t.tempC ?? NaN,
      tempValid,
      // When the gate closed, if it knows: the label then names when the
      // sensor stopped, not this connection's first frame (B1.6 review).
      invalidSinceS: tempGate.deviceId === info.deviceId && !tempGate.valid ? tempGate.sinceS : null,
      holdCorrection: !gateJudged,
      nowS: Math.floor(now / 1000),
      dtSeconds: dt,
      chemistry: chem,
      // ⚠️ THE FIRMWARE'S OWN FALLBACK, SO THE TWO COUNTERS AGREE. The board
      // scales its coulomb counter to the commissioned Ah, else CCA/10
      // (Soc::setCapacity, cross:X-03); this used to divide by a flat 60 Ah
      // whenever Ah was blank, so the app's percent-per-amp-second differed
      // from the board's by the ratio of 60 to the real CCA/10. 60 remains
      // only when there is no rating at all.
      capacityAh: legacyBattery?.rated_ah ?? (legacyBattery?.rated_cca ? legacyBattery.rated_cca / 10 : 60),
      // ⚠️ THE COUNT THE SCREENS SHOW HAS NO 60 Ah (plan B3.2): with no rating
      // it does not run. The 60 above feeds only the legacy fields (D51).
      counterCapacityAh: capacityFor(battery)?.ah ?? null,
      countSkip: battery === undefined,
      chargeExcluded: chargeExcludedNow.get(info.deviceId) === true,
      shuntMicroOhm: liveCal.get(info.deviceId)?.shuntMicroOhm ?? null,
      voltsCalibrated: liveCal.get(info.deviceId)?.voltsCalibrated === true,
      // The device's own engine state. Dropping these made every alternator
      // sample look like a rested battery — see SocStepInput.
      engineRunning: !!(t.flags & TFlag.ENGINE_RUNNING),
      charging: !!(t.flags & TFlag.CHARGING),
    });
    set({ telemetry: t, liveSoc: next });
    persistTempInvalid(info.deviceId, next);
    pullIfCrankCountMoved();

    // Persist every ~30 samples rather than every sample — the estimate must
    // survive an app restart, but not at the cost of a write per 200 ms.
    if (++socPersistCounter % 30 === 0) void persistSocState(info.deviceId, next);

    // ⚠️ CAPTURE THE OCV WHILE THE BATTERY IS ACTUALLY RESTED, BECAUSE THAT
    // WINDOW IS NOT REPRODUCIBLE. socFromOcv() was already being computed
    // every frame to correct the coulomb counter and then discarded, so the
    // one direct read of state of charge this product has left no history at
    // all. Resistance catches plate degradation; OCV drift catches sulfation
    // and self-discharge, which is a different failure and invisible to the
    // crank test.
    //
    // ⚠️ FOUR HOURS OF QUIET, NOT THIRTY MINUTES (W2-084). At REST.minSeconds
    // the terminal is still relaxing - 40-60 mV above the settled value, 4-6
    // SOC points high - and a live row at that rest could block the board's
    // own guarded 3900 s anchor from superseding it. shouldRecordLiveOcv is
    // the one definition; stepSoc keeps using REST.minSeconds for its own
    // correction weight. recordOcv() bounds the rate against what is already
    // stored, not against a timer in memory, because a parked car rests for
    // days and this runs twice a second.
    followTheEngine();

    // `chem` passed isChemistry above, so socFromOcvChecked cannot throw here;
    // a row with no curve to compute from was already refused with the step.
    // ⚠️ AND NO ROW AT A TEMPERATURE THAT IS NOT A MEASUREMENT (plan B1.6):
    // shouldRecordLiveOcv refuses it, so the `tempC ?? 25` this used is gone.
    // ⚠️ TWELVE HOURS OF QUIET THIS PHONE WATCHED (plan B3.2, OCV-10): the
    // count's quietS, never the legacy restedSeconds (which carries a seed's
    // rest). The row says how it was made: 'phone-live-v2'.
    const quietS = next.count?.quietS ?? 0;
    if (shouldRecordLiveOcv(quietS, t.flags, tempValid && gateJudged)) {
      void DB.recordOcv(info.deviceId, {
        epochS: Math.floor(now / 1000),
        volts: t.volts,
        tempC: t.tempC,
        soc: socFromOcvChecked(t.volts, chem, t.tempC, tempValid && gateJudged),
        restedS: Math.round(quietS),
        // Which curve and rule produced `soc`. A stored soc is never
        // recomputed, so the row says how it was made.
        socMethod: PHONE_LIVE_SOC_METHOD,
      });
    }
  });

  /* ---- the 'up' row: the board's own account of why it is back ---------- *
   * ⚠️ THE RESET CAUSE WAS READ HERE AND THROWN INTO ONE OVERWRITTEN COLUMN.
   * STATUS byte 28 carries esp_reset_reason() from firmware 0.26.0; the app
   * stored it as devices.last_error_code, which the next connect replaced,
   * and wrote the 'up' row with no reason at all - so after ~355 resets the
   * database could not say whether one of them was a task watchdog (a
   * firmware fault) or a brownout (a supply fault). link_events is
   * append-only, so the cause and the uptime go on every 'up': a per-reboot
   * history instead of a last-value column (W1-059, W1-083).
   *
   * ⚠️ AND A FAILED READ WRITES NOTHING, NOT ZERO. The fallback used to call
   * setDeviceClock(id, now, 0): clock_uptime_ms = 0 is a claim that the board
   * had just booted, and resolveEpoch() would date every uptime-stamped crank
   * against it - wrong by the whole uptime. NULL makes resolveEpoch refuse,
   * which is the honest direction; the 'up' row records that the status was
   * unreadable, and why.
   *
   * Firmware 0.22-0.25 sends 0 at byte 28, which resetReasonFromWire maps to
   * null and the reason text reads 'not reported' - never 'code 0'. */
  let bootUptimeMs: number | null = null;
  if (gone()) return;
  try {
    const st = await transport.readStatus();
    if (gone()) return;   // the drop handler wrote 'down'; there is no 'up' to record
    bootUptimeMs = st.uptimeMs;
    const rr = resetReasonFromWire(st.lastErrorCode);
    try {
      await DB.setDeviceHealth(info.deviceId, st.uptimeMs, st.freeHeap, st.lastErrorCode, statusExt(st));
    } catch { /* the 'up' row below still carries the same facts */ }
    // ⚠️ AND THE CRASH REPORT RIDES ON THE SAME ROW. Firmware 0.29 says in
    // DeviceInfo, read a few lines up on this very connect, which task starved
    // and where each was when the board died (src/domain/crashReport.ts). It
    // is static for the boot, so this 'up' - the first after the reset - is
    // where it belongs; null from older firmware stores nothing.
    const crash = info.lastReset ? ` ${lastResetSummary(info.lastReset)}` : '';
    await DB.recordLinkEvent(
      info.deviceId, 'up',
      `boot=${resetReasonName(rr)} uptime=${(st.uptimeMs / 1000).toFixed(1)}s heap=${st.freeHeap}${statusExtText(st)}${crash}`,
      Math.floor(Date.now() / 1000),
      { resetReason: rr, uptimeMs: st.uptimeMs, lastReset: info.lastReset ?? null },
    ).catch(() => {});
  } catch (e: any) {
    // ⚠️ A READ THAT FAILED BECAUSE THE LINK DROPPED IS NOT AN 'up'. The
    // handler has already written 'down' and released the transport; recording
    // 'up ... status unreadable' after it is the one shape - an 'up' with no
    // later 'down' - the board-verification step says must not appear.
    if (gone()) return;
    await DB.recordLinkEvent(
      info.deviceId, 'up', `status unreadable: ${e?.message ?? String(e)}`,
      undefined, { lastReset: info.lastReset ?? null },
    ).catch(() => {});
  }
  // A drop during the two awaits above queued 'lost'; 'up' after it would
  // leave the session linked with no link (second review).
  if (gone()) return;
  noteLinkUp(info.deviceId);
  await get().refreshFleet();
  if (gone()) return;
  // ⚠️ A RECONNECT TO A BOARD THAT HAS JUST BOOTED IS WHEN THE "KEEPS
  // RESTARTING" ALERT CAN BE JUDGED. runAlertPass otherwise runs only at the
  // end of a completed sync(), and in a reset storm a sync rarely completes -
  // the one condition the alert exists for is the one that starved it
  // (appA:APP-03 item 4). Not awaited: the connect must not wait on it.
  if (isRecentBoot(bootUptimeMs)) {
    void runAlertPass().then(() => get().refreshFleet()).catch(() => {});
  }

  // ⚠️ AND A PERIODIC SAFETY NET, BECAUSE ONE SIGNAL IS NOT ENOUGH. The
  // telemetry trigger below depends on the device's crank counter being
  // truthful, and it was not: firmware before ca9ddd5 seeded that counter
  // below its ADC gate, so a board with a dead ADC reported 0 while holding
  // records on flash. The app compared 0 against its own 0, concluded there
  // was nothing to fetch, and the user had to press Sync now. Any single edge
  // can be missed - a dropped frame, a reconnect, a counter that lies - so a
  // slow unconditional re-check makes every one of those self-heal within a
  // couple of minutes instead of never.
  autoSyncTimer = setInterval(() => { void get().syncIfNeeded(true); }, 120000);

  // ⚠️ SYNC ON CONNECT, AND AGAIN WHENEVER THE DEVICE SAYS THERE IS SOMETHING
  // NEW. sync() had exactly one caller - a button on the vehicle screen - so
  // connecting downloaded nothing and a crank taken on the driveway stayed on
  // the board until somebody thought to press it. The device already tells us
  // in every telemetry frame: crankCount is its lifetime counter, so a value
  // above the highest seq we hold means there are records to fetch.
  if (gone()) return;
  void get().syncIfNeeded();
}

/**
 * One fleet refresh (the store's refreshFleet serialises these): every active vehicle's health, charge,
 * anchors and inputs, recomputed from SQLite, then kept in fleet_cache (F1) with the time its reads began,
 * so the next launch can show it at once. A failure while a cached fleet is on screen is recorded beside
 * it (fleetRefreshError), so the old figures never look current, and is rethrown as before.
 */
async function refreshFleetOnce(): Promise<void> {
  const get = useApp.getState;
  // The figures are as of the moment their reads began, not when the last one finished.
  const startedMs = Date.now();
  const summaries: VehicleSummary[] = [];
  try {
    const vehicles = await DB.listVehicles();
    const alerts = await DB.listAlerts(false);

    for (const vehicle of vehicles) {
      const battery = await DB.currentBattery(vehicle.id);
      const device = await DB.getDeviceForVehicle(vehicle.id);
      const moved = device ? null : await DB.movedBoardForVehicle(vehicle.id).catch(() => null);
      const earlierBoards = await DB.earlierBoardsForVehicle(vehicle.id).catch(() => []);
      let soh: SohResult | null = null;
      let sohProvisional: ProvisionalSoh | null = null;
      let socState: SocState | null = null;
      let lastSample: DB.SampleRow | null = null;
      let lastRest: VehicleSummary['lastRest'] = null;
      let crankAnchors: RestedAnchor[] = [];
      let tempValid: boolean | undefined;
      let chargeInputs: ChargeInputs | null = null;
      let wear: WearTrend | null = null;
      let changeSinceStart: ChangeSinceStart | null = null;
      let eol: PreliminaryEol | null = null;
      let legacySeed: SocState | null = null;
      let learnedRef: LearnedReference | null = null;
      let eolWithheld: string | null = null;
      let chargeFromS: number | null = null;

      if (device) {
        // The health block, then the charge-and-seed block, in the order they
        // always ran (fleetHealth.ts, fleetCharge.ts; B0.2 SEAMS).
        const health = await vehicleHealth({ vehicle, battery, device });
        ({ soh, sohProvisional, crankAnchors, wear, eol, changeSinceStart } = health);
        learnedRef = health.learnedReference;
        eolWithheld = health.eolWithheld;
        let seed: SocState | null | undefined;
        // E45 (b): a replaced battery's charge starts at its install (shownCharge.batteryChargeFromS).
        chargeFromS = battery ? batteryChargeFromS(battery.installed_at, await DB.attributionStart(battery.id, vehicle.id).catch(() => null)) : null;
        ({ socState, lastRest, lastSample, chargeInputs, legacySeed: seed } = await vehicleCharge({ device, chem: health.chem, ocv: health.ocv, nowS: health.nowS, fromS: chargeFromS }));
        legacySeed = seed ?? null;
        let gate: { valid: boolean; sinceS: number | null } | undefined;
        try {
          gate = await liveTempGate(device.device_id, { tempStuck: boardTempStuck.get(device.device_id) === true });
          tempValid = gate.valid;
        } catch { tempValid = undefined; }
        // ⚠️ THE CAP TRAVELS WITH THE PERSISTED STATE (B1.6 review). The home
        // card, the vehicle screen when not live and the alert context read
        // this socState, and soc_state cannot carry tempValid: without this the
        // card said "80 %, Confirmed - Measured at rest" while the live label
        // said "Rough - temperature unavailable". Laid over from the live gate,
        // the persisted SOC_TEMP_INVALID_SCOPE, and this device's live state.
        const liveNow = get().activeDeviceId === device.device_id ? get().liveSoc : null;
        const liveInvalid = liveNow?.tempValid === false;
        const gateForCap = liveInvalid
          ? { valid: false, sinceS: earliest(liveNow!.tempInvalidSinceS, gate && !gate.valid ? gate.sinceS : null) }
          : gate;
        socState = await withTempValidity(device.device_id, socState, gateForCap);
      } else if (moved) {
        // Health as it stood when the board left: its window closes at this battery's last start, or a board gone for
        // 45 days would read as no figure at all. No charge: a car with no board on it has no current reading.
        const h = await vehicleHealth({ vehicle, battery, device: moved.device, atS: moved.lastCrankS });
        ({ soh, sohProvisional, crankAnchors, wear, changeSinceStart } = h);
        learnedRef = h.learnedReference;
      }

      // Read only for a battery that can be new: one query, and a failed one leaves the ordinary wording.
      let batteryReplaced = false;
      if (battery?.installed_at != null && startedMs / 1000 - battery.installed_at <= (NEW_BATTERY_DAYS + 1) * 86400) {
        try { batteryReplaced = isReplacementInstall(battery.installed_at, await DB.batteryHistory(vehicle.id), battery.id); } catch { batteryReplaced = false; }
      }

      let syncHealth: SyncHealth | null = null;
      if (device) {
        try {
          const okAt = await DB.syncWatermark(SYNC_OK_SCOPE, device.device_id);
          const failedAt = await DB.syncWatermark(SYNC_FAILED_SCOPE, device.device_id);
          syncHealth = { okAt: okAt || null, failedAt: failedAt || null };
        } catch { /* a caption, never worth failing the fleet over */ }
      }

      summaries.push({ ...(eol ? { eol } : {}), ...(earlierBoards.length ? { earlierBoards } : {}), ...(moved ? { movedBoard: { deviceId: moved.device.device_id, movedToName: moved.movedToName, lastCrankS: moved.lastCrankS, zeroed: moved.device.zeroed ?? null } } : {}), vehicle, battery, device, soh, sohProvisional, wear, changeSinceStart, ...(learnedRef ? { learnedReference: learnedRef } : {}), ...(eolWithheld ? { eolWithheld } : {}), ...(chargeFromS != null ? { chargeFromS } : {}), ...(batteryReplaced ? { batteryReplaced } : {}), socState, lastSample, lastRest, legacySeed, crankAnchors, syncHealth, chargeInputs, ...alertSummaryFor(alerts, vehicle.id), ...(tempValid === undefined ? {} : { tempValid }) });
    }

    sortFleet(summaries);
    refreshesCompleted++;
    useApp.setState({ fleet: summaries, alerts, fleetCachedAt: null, fleetRefreshError: null });
  } catch (e: any) {
    // Not while another refresh is queued behind this one: an update is in fact under way, and that refresh
    // records its own failure if it fails too (the line would otherwise say "Could not update" meanwhile).
    if (useApp.getState().fleetCachedAt != null && refreshQueued == null) useApp.setState({ fleetRefreshError: e?.message ?? String(e) });
    throw e;
  }
  // Never fails the refresh: a cache that could not be written is simply absent next launch.
  await saveFleetCache(summaries, startedMs);
}

/* ---------------------------------------------------------------- */

function u32(v: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v >>> 0, true);
  return b;
}

/**
 * When each sustained condition was first observed, per vehicle, across
 * passes. In memory on purpose: "sustained for 60 s" is a fact about the
 * current unbroken run of readings, and a relaunch is a break.
 */
const alertFirstSeen = new Map<string, Partial<Record<AlertKind, number>>>();

/**
 * R4: mean amps while alternator_low's raw voltage condition has been
 * observed, per vehicle, across passes - same in-memory-only lifetime as
 * alertFirstSeen, and reset the same way (updateAmpsTracker resets whenever
 * the condition drops out, mirroring updateFirstSeen).
 */
const alertAltLowAmps = new Map<string, AmpsTracker>();

/**
 * E45: when each board's current connection came up, phone epoch seconds (set where connectTo installs the
 * transport). The parasitic point rule trusts the board's park clock only from a read taken after it.
 */
const linkUpAtS = new Map<string, number>();
/** E45 (review B1): when this phone last received a non-quiet frame from each board on its current link. */
const lastBusyAtS = new Map<string, number>();
/** E45 (review S2d): the AGM advisory's closed charging hours, per device (alertInputs.chargingHoursCached). */
const agmHourCache = new Map<string, { hours: Map<number, ChargingHour>; closedTo: number }>();

/**
 * Evaluate every vehicle against the alert rules and persist what fires.
 *
 * ⚠️ THE RULES HAD HYSTERESIS AND THE PASS THREW IT AWAY (W1-073). shouldClear
 * existed in alerts.ts and nothing called it: every open alert not among this
 * pass's candidates was resolved, so an alternator reading that crossed 13.6 V
 * five times raised five alerts. The pass now hands resolveMissingAlerts the
 * candidates PLUS kindsToKeepOpen - the open kinds whose clear point has not
 * been reached - and feeds the sustain clock (updateFirstSeen) so a condition
 * must hold for SUSTAIN seconds before it raises. recentBoots is what
 * device_unstable counts; zeroed is what lets parasitic_drain accuse the car
 * at all (never on an unzeroed board, which today is every board).
 */
export async function runAlertPass(): Promise<number> {
  // ⚠️ NEVER ON THE CACHED FLEET (F1). A fleet kept from an earlier launch is shown with its age; an alert
  // judged on it would be a stale verdict stated as a fresh one. Refresh first; if that fails, judge nothing.
  if (useApp.getState().fleetCachedAt != null) {
    try { await useApp.getState().refreshFleet(); } catch { return 0; }
    if (useApp.getState().fleetCachedAt != null) return 0;
  }
  const state = useApp.getState();
  const now = Math.floor(Date.now() / 1000);
  let raised = 0;
  for (const f of state.fleet) {
    if (!f.device) continue;
    const cranks = await markFrozenTemps(f.device.device_id, await DB.listCranks(f.device.device_id, 10, f.battery?.id ?? null));
    // ⚠️ THE NEWEST CRANK'S TRACE, BECAUSE THE WEAK-CRANK VERDICT NEEDS IT.
    // evaluateAlerts suppresses that alert entirely without one rather than
    // falling back to vMin - see isWeakCrank for why vMin was wrong on 10 of 10
    // production cranks. Only the newest is loaded: that is the only one the
    // alert judges, and reading twelve 32 KB traces on every pass would be a
    // real cost for no extra verdict.
    const lastCrankWave = cranks.length
      ? await DB.getWaveform(f.device.device_id, cranks[0].seq).catch(() => null)
      : null;
    const live = state.activeDeviceId === f.device.device_id ? state.telemetry : null;
    // Boots inside the trailing window, from the 'up' rows whose uptime said
    // the board had only just started (appA:APP-03). A failed count is "not
    // counted", which raises nothing, rather than a zero that would clear.
    const boots = await DB.countRecentBoots(f.device.device_id, now - UNSTABLE_WINDOW_S).catch(() => null);
    // Firmware 0.31.0+: the board's own "sharp Rin rise" latch, from the newest
    // stored RawState. ⚠️ ONLY WITH A CRANK ON THIS BATTERY. Firmware 0.31.0
    // holds the bit until its next gated crank, so right after a battery swap it
    // is still the OLD battery's verdict (0.31.1 clears it once the new install
    // date reaches the board); cranks is already filtered to this battery.
    const est = cranks.length ? await DB.latestEstimatorState(f.device.device_id).catch(() => null) : null;
    // B4.4 (C6: this block only): the qualified inputs, built by
    // domain/alertInputs exactly as the screens build them. Each fails closed
    // to "no input", which leaves the alert to today's rule (D51).
    // E45: this phone's own watched quiet (PhoneCount.quietS) on the connected board only; the board's park
    // clock is judged against when this connection came up.
    const liveCount = state.activeDeviceId === f.device.device_id ? state.liveSoc?.count ?? null : null;
    const { inputs: q, holdOpen } = await alertQualifiedInputs(f, now, cranks[0] ?? null, {
      phoneQuietS: liveCount ? liveCount.quietS : null,
      linkUpAtS: live ? linkUpAtS.get(f.device.device_id) ?? null : null,
      lastBusyAtS: live ? lastBusyAtS.get(f.device.device_id) ?? null : null,
      amps: live?.amps ?? null,
      cranksOnBattery: cranks.length,
    });
    const base: AlertContext = {
      vehicleName: f.vehicle.name,
      telemetry: live,
      lastCrankWave,
      socState: f.socState,
      soh: f.soh,
      recentCranks: cranks,
      installedAt: f.battery?.installed_at ?? null,
      lastSeenAt: f.device.last_seen_at,
      now,
      // null = never read Config from this board; the rule treats it as unzeroed. ⚠️ A FORCED ZERO IS NOT A ZERO for the
      // point rule either (zeroState.pointRuleZeroed, OPEN_WORK E38 review 119-1): the flag is the raw cfg.zeroed, 1 after a
      // forced zero, and one reading must not accuse the car from a zero the board says may hold real current.
      zeroed: pointRuleZeroed(f.device.zeroed, f.chargeInputs?.cal),
      firmware: f.device.firmware,
      recentBoots: boots ? { n6h: boots.n, lastResetReason: boots.lastResetReason } : null,
      rinJump: rinJumpFromFlags(est?.flags),
      ...q,
    };
    const observed = sustainObservations(base);
    const firstSeen = updateFirstSeen(alertFirstSeen.get(f.vehicle.id) ?? {}, observed, now);
    alertFirstSeen.set(f.vehicle.id, firstSeen);
    // R4: accumulate amps into the same-window tracker only while
    // alternator_low's raw voltage condition is actually observed, so it
    // covers exactly the span firstSeen['alternator_low'] does.
    const altLowAmps = updateAmpsTracker(
      alertAltLowAmps.get(f.vehicle.id), observed.includes('alternator_low'), base.telemetry?.amps,
    );
    alertAltLowAmps.set(f.vehicle.id, altLowAmps);
    // E45 (review S3): alternator_fault is critical only with the car seen moving while its condition held - fixes at
    // driving speed this phone recorded under this board since the condition was first seen. A failed read: not seen.
    // E48: only the fixes that are this car's (attributedLocations) - another car's route under the board is not this
    // car moving.
    let movingDuringFault: boolean | null = null;
    if (firstSeen.alternator_fault != null) {
      try {
        const att = await attributedLocations(f.device.device_id, firstSeen.alternator_fault, now);
        movingDuringFault = att.failed ? null : movingDuring(att.fixes, firstSeen.alternator_fault, now);
      } catch { movingDuringFault = null; }
    }
    const ctx: AlertContext = { ...base, firstSeen, altLowMeanAmps: trackerMeanA(altLowAmps), movingDuringFault };
    const candidates = evaluateAlerts(ctx);
    // SOH-10: a held deeper kind supersedes the shallower one (alertPassPlan).
    // ⚠️ AN UNREADABLE OPEN LIST RAISES, IT DOES NOT ABORT (review round 1).
    // Batch-1 raised its candidates before it read anything back; reading the
    // open kinds first must not make a failed read cost the raise. Without the
    // list nothing is superseded and nothing is resolved this pass (raiseAlert
    // still refuses a second alert of a kind already open).
    let open: string[] | null = null;
    try { open = await DB.listOpenAlertKinds(f.vehicle.id); } catch { open = null; }
    const plan = open ? alertPassPlan(open, candidates, ctx) : { raise: candidates, keepOpen: [] as AlertKind[] };
    for (const c of plan.raise) {
      const id = await DB.raiseAlert({
        vehicle_id: f.vehicle.id,
        device_id: f.device.device_id,
        kind: c.kind,
        severity: c.severity,
        title: c.title,
        body: c.body,
      });
      if (id) raised++;
    }

    // ⚠️ CLOSE WHAT NO LONGER FIRES, AND ONLY FOR A VEHICLE WE ACTUALLY
    // EVALUATED. This is what makes "Got it" permanent: the dedupe now ignores
    // acknowledgement, so the only way an alert ever comes back is if its
    // condition cleared first. It is also what makes a fixed problem disappear
    // by itself instead of waiting to be dismissed by hand.
    //
    // The `continue` above guards the dangerous case - a vehicle whose monitor
    // is absent produces no candidates, and resolving on that would clear every
    // warning a monitor had raised simply by being out of range.
    //
    // ⚠️ AND KEEP OPEN WHAT HAS NOT CLEARED. An open hysteresis kind is not
    // resolved merely because it is not a candidate this pass; it stays until
    // its own clear point (shouldClear) or until it no longer applies.
    if (!open) continue;
    await DB.resolveMissingAlerts(f.vehicle.id, [
      ...plan.raise.map((c) => c.kind),
      ...plan.keepOpen,
      // An input that could not be read holds its alert open: a missing reading never clears one.
      ...holdOpen.filter((k) => open!.includes(k)),
    ]);
  }
  // B5.4: when the pass last ran, for the Alerts tab's empty state ("No open alerts", and when it was checked).
  useApp.setState({ alertsCheckedAt: Date.now() });
  return raised;
}

/**
 * The open park's log rows per device, kept between alert passes (round-2 review): a connected multi-day
 * park re-read thousands of rows on every pass. parkRowsIncremental reuses them only when the row count
 * over the cached span is unchanged, so a pass always sees exactly what a full read would return.
 */
const parkRowCache = new Map<string, ParkRowCache>();

/**
 * The Config write that tells the board which battery it is on - rating, capacity and (firmware 0.31.1+) the install
 * date - or nothing when the board already agrees (configWriteBack). Moved out of connectInner so the device sync can
 * run it too (E45 (e)): a replacement recorded on another phone reaches this one by the cloud pull, and the board
 * then learns the new install date on this connection's next sync instead of the next connection. `cfg` is a Config
 * just read (connect), else it is read here. Returns true when it wrote.
 *
 * Is the board's date one this phone knows (this vehicle's batteries, or ones this monitor was on)? If not, and it
 * is later than ours, this phone is behind - see configWriteBack. A failed lookup falls back to "known": the
 * write-back as it was, rather than none at all. E45: and only the vehicle's newest battery record is written
 * (newestBatteryRecord); a failed history read writes nothing.
 */
async function writeBackBattery(
  transport: Transport, deviceId: string, vehicleId: string | null, cfgIn?: DeviceConfig,
): Promise<boolean> {
  const battery = vehicleId ? await DB.currentBattery(vehicleId) : null;
  if (!battery?.rated_cca) return false;
  const cfg = cfgIn ?? await transport.readConfig();
  const boardDateKnown = cfg.installedAt && vehicleId
    ? await DB.isKnownInstallDate(cfg.installedAt, vehicleId, deviceId).catch(() => true)
    : true;
  const newest = vehicleId
    ? await DB.batteryHistory(vehicleId).then((h) => newestBatteryRecord(battery, h), () => false)
    : false;
  const next = configWriteBack(cfg, battery, boardDateKnown, { newest });
  boardInstalledAt.set(deviceId, cfg.installedAt ?? null);
  if (!next) return false;
  await transport.writeConfig(next);
  boardInstalledAt.set(deviceId, next.installedAt ?? null);
  return true;
}

/**
 * The B4.4 alert inputs for one vehicle (amendment C6: part of the alert-context block):
 *  - charge / chargeCeiling: the home card's Charge figure qualifier, and a width-withheld count's top edge;
 *  - parked: parkedDraw over the newest RawState read's open park (TEM-5), with the log rows from
 *    park.fromS - FROZEN_LOOK_S carrying volts (frozenRuns' engine rule), the annotations and
 *    Config.calibratedAt;
 *  - tempSensorFault / hardware: the open temperature-sensor annotation (TEM-2);
 *  - postCrankRows: the log from the newest crank to NO_START_ENGINE_LOOK_S after it (D19), left out while
 *    the crank table is incomplete over that window (C1, crankListMark.ts);
 *  - offsetCal / tempValid: the alternator_low current band.
 * Every read fails closed to an absent input.
 */
async function alertQualifiedInputs(
  f: VehicleSummary, now: number, newest: CrankEvent | null,
  link: { phoneQuietS: number | null; linkUpAtS: number | null; lastBusyAtS: number | null; amps: number | null; cranksOnBattery: number },
): Promise<{ inputs: Partial<AlertContext>; holdOpen: AlertKind[] }> {
  const holdOpen: AlertKind[] = [];
  const device = f.device!;
  const id = device.device_id;
  const out: Partial<AlertContext> = {
    hardware: device.hardware ?? null,
    tempValid: f.tempValid === true,
    offsetCal: f.chargeInputs?.cal ?? { deviceId: id, zeroed: device.zeroed === 1 },
  };
  try { Object.assign(out, chargeAlertInputs({ ...f, deviceId: id }, now)); } catch { /* no charge input */ }
  out.legacySeed = f.legacySeed ?? null;
  let anns: DqAnnotation[] = [];
  // ⚠️ AN UNREADABLE ANNOTATION TABLE IS NOT A RECOVERED SENSOR (review round 1): temp_sensor_fault is not
  // a hysteresis kind, so a null here would resolve the open alert and the next good pass would raise a new
  // one. The caller holds it open instead.
  // The parked band needs the annotations too (a park inside a temperature fault is judged at an invalid
  // temperature): without them it is not computed, and an open parasitic_drain is held the same way.
  let annsRead = true;
  try { anns = await DB.listAnnotations(id); } catch { anns = []; annsRead = false; holdOpen.push('temp_sensor_fault', 'parasitic_drain'); }
  out.tempSensorFault = openTempSensorFault(anns, id);
  // E45: an engine start on this battery and no open BENCH: the only thing that lets temperature_extreme say
  // "engine bay". An unreadable annotation table says nothing (null), which takes the board-only wording.
  out.onCar = annsRead ? boardOnCar(link.cranksOnBattery, anns, id, now) : null;
  let read: Awaited<ReturnType<typeof DB.latestEstimatorState>> = null;
  try { read = await DB.latestEstimatorState(id); } catch { read = null; }
  // E45: the parasitic point rule's quiet - the board's park clock from THIS connection, or this phone's watched
  // quiet; never the legacy socState.restedSeconds (AlertContext.parkQuietS).
  out.parkQuietS = pointRuleQuietS({
    read, nowS: now, linkUpAtS: link.linkUpAtS, phoneQuietS: link.phoneQuietS, lastBusyAtS: link.lastBusyAtS, amps: link.amps,
  });
  if (annsRead) try {
    const win = parkRowWindow(read, now);
    if (read && win) {
      const prev = parkRowCache.get(id) ?? null;
      const cached = await parkRowsIncremental(prev, id, win.fromS, win.toS + 600, {
        list: async (a, b) => (await DB.listSamples(id, a, b)).map((r) => ({ epoch_s: r.epoch_s, temp_c: r.temp_c, volts: r.volts })),
        count: (a, b) => DB.countSamples(id, a, b),
      });
      parkRowCache.set(id, cached);
      const rows = cached.rows;
      const calRow = await DB.latestDeviceCalibration(id).catch(() => null);
      out.parked = parkedForAlert({
        read, nowS: now, cal: f.chargeInputs?.cal ?? { deviceId: id, zeroed: device.zeroed === 1 },
        calibratedAt: calRow?.calibrated_at ?? null, rows, annotations: anns, ratedAh: f.battery?.rated_ah ?? null,
      });
    }
  } catch { out.parked = null; }
  // E45: the AGM charging advisory's evidence, over the current battery's last AGM_ADVISORY.windowDays. Only for an
  // AGM. Review S2c: a failed read HOLDS an open advisory (a missing reading never clears one).
  out.chemistry = f.battery?.chemistry ?? null;
  out.ratedCca = f.battery?.rated_cca ?? null;
  if (f.battery?.chemistry === Chemistry.AGM) {
    try {
      const since = Math.max(now - AGM_ADVISORY.windowDays * 86400, f.battery.installed_at ?? 0);
      // Review S2d: closed hours are cached per device; only the last AGM_RESCAN_S are re-read each pass. Hours older
      // than the sample retention (SAMPLE_RETENTION_S, 30 days) come from the rollups (their temp_avg is the whole hour's).
      const [ocv, hours] = await Promise.all([
        DB.listOcv(id, since, 500),
        chargingHoursCached(agmHourCache, id, since, now, async (a, b) => {
          const [rolled, raw] = await Promise.all([DB.listRollups(id, a), DB.hourlyVoltMax(id, a, b)]);
          const byHour = new Map<number, { hour_s: number; v_max: number | null; temp_c: number | null }>();
          for (const r of rolled) if (r.hour_s <= b) byHour.set(r.hour_s, { hour_s: r.hour_s, v_max: r.v_max, temp_c: r.temp_avg });
          for (const r of raw) {
            const prev = byHour.get(r.hour_s);
            byHour.set(r.hour_s, { hour_s: r.hour_s, v_max: Math.max(prev?.v_max ?? -Infinity, r.v_max), temp_c: r.temp_c ?? prev?.temp_c ?? null });
          }
          return [...byHour.values()];
        }),
      ]);
      out.agmCharging = agmChargingEvidence({
        ocv, hours, nowS: now, installedAt: f.battery.installed_at ?? null, annotations: annsRead ? anns : undefined, deviceId: id,
      });
    } catch { out.agmCharging = null; holdOpen.push('agm_undercharge'); }
  }
  // E45 (review S1): a replacement - another battery of this vehicle removed within 7 days of this one's install.
  try {
    const all = f.battery ? await DB.batteryHistory(f.vehicle.id) : [];
    out.replacedRecently = f.battery ? isReplacementInstall(f.battery.installed_at, all, f.battery.id) : null;
  } catch { out.replacedRecently = null; }
  // ⚠️ NOT WHILE THE CRANK TABLE IS INCOMPLETE OVER THE WINDOW (C1 review round 3, note). A second start
  // inside it that only the board holds would put its run in this crank's rows, and the D19 sentence would
  // call it a delayed charge. Leaving the rows out drops only that sentence; no_start stays critical.
  let cranksCompleteTo: number | null = 1;
  try { cranksCompleteTo = await crankTableCompleteTo(id); } catch { cranksCompleteTo = 1; }
  if (newest && newest.epochS != null && (newest.flags & CFlag.NO_START) !== 0
    && (cranksCompleteTo == null || newest.epochS + NO_START_ENGINE_LOOK_S <= cranksCompleteTo)) {
    try {
      out.postCrankRows = (await DB.listSamples(id, newest.epochS, newest.epochS + NO_START_ENGINE_LOOK_S))
        .map((r) => ({ epoch_s: r.epoch_s, volts: r.volts }));
    } catch { out.postCrankRows = null; }
  }
  return { inputs: out, holdOpen };
}

/* ---- E43: the background link, wired at module load -------------------- *
 * ⚠️ NOT IN init(). init() runs from the root layout's effect, and a launch
 * iOS makes in the background - a geofence crossing, a location delivery, a
 * Bluetooth event - may mount no view at all ("no views are mounted",
 * expo-task-manager), so init() and everything it registers may never run in
 * the very process that needs them. This module is loaded with the tracker
 * (which defines the tasks those launches run), so what is wired here is there.
 *
 *   - the geofence's reconnect hook (it was set in init(): a geofence launch
 *     with no view had no hook, and so tried nothing);
 *   - the link keeper: the standing connection request to the car this phone
 *     drives, taken from storage when no fleet has been read, and the parked
 *     rest (src/state/linkKeeper.ts). */
setReconnectHook((deviceId?: string) => {
  keeper.wake(deviceId);
  void useApp.getState().reconnectIfIdle();
});

keeper.installLinkKeeper({
  state() {
    const st = useApp.getState();
    return {
      transport: st.transport,
      activeDeviceId: st.activeDeviceId,
      userDisconnected: st.userDisconnected,
      connectionPhase: st.connection.phase,
      fleetLoaded: st.ready || st.fleet.length > 0,
    };
  },
  candidates() {
    return useApp.getState().fleet
      .filter((f) => !!f.device)
      .map((f) => ({
        deviceId: f.device!.device_id,
        peripheralId: f.device!.peripheral_id ?? null,
        vehicleId: f.vehicle.id,
        name: f.vehicle.name ?? f.device!.label ?? null,
        transport: f.device!.transport ?? null,
        retiredAt: f.device!.replaced_at ?? null,
        vehicleDeleted: f.vehicle.deleted_at != null,
        lastSeenAtS: f.device!.last_seen_at ?? null,
      }));
  },
  connectsPending: () => connectsPending,
  connect: (d, vehicleId, opts) => useApp.getState().connectTo(d, vehicleId, opts),
  async release(deviceId, kind, detail) {
    // Signed out while an attempt ran: let it go, nothing to record about it.
    if (kind === 'signedOut') { await useApp.getState().disconnect(); return; }
    // ⚠️ A 'down' ROW, WITH ITS OWN REASON. A link this app let go is still a
    // span nobody watched, and the trip page's gap reading (pairLinkGaps)
    // must see it; Problems & events files it with the routine drops
    // (problems.ts routineDrops), because it is not a fault.
    if (deviceId) {
      void DB.recordLinkEvent(deviceId, 'down', kind === 'parked' ? APP_RESTED_PARKED : APP_YIELDED)
        .catch(() => { /* a breadcrumb */ });
    }
    logEvent(kind === 'parked'
      ? { category: 'trip', severity: 'info', code: 'trip.link_rested', deviceId,
          message: 'Disconnected from the parked car to save the phone\'s battery; the app reconnects when the phone leaves the parked spot or the app is opened',
          detail, windowMs: 2 * 60_000 }
      : { category: 'trip', severity: 'info', code: 'trip.link_yielded', deviceId,
          message: 'Disconnected from a board that is not one of the cars, to wait for the cars again',
          detail, windowMs: 2 * 60_000 });
    await useApp.getState().disconnect();
  },
  tracking: () => { try { return tracking(); } catch { return false; } },
  sessionDeviceId: () => (typeof sessionDeviceId === 'function' ? sessionDeviceId() : null),
  armedParkedEpochs: () => (typeof armedParkedEpochs === 'function' ? armedParkedEpochs() : Promise.resolve({})),
  note(code, message, deviceId, opts) {
    logEvent({ category: 'trip', severity: 'info', code, message, deviceId, detail: opts?.detail ?? null, windowMs: opts?.windowMs });
  },
});

