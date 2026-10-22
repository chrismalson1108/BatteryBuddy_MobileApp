/**
 * The WiFi uplink in words, and the one decision about showing its data.
 *
 * Pure: no React, no BLE, no cloud. The setup screen (app/wifi.tsx), the
 * vehicle screen's "Via WiFi" card and Diagnostics all read the board's
 * GATT.WIFI frame (contract.ts WifiLink) and the cloud's device_live row
 * (lib/deviceUplink.ts) through these, so a state is described the same way
 * everywhere and the honesty rules live in one place:
 *
 *   - A snapshot that arrived over WiFi is NEVER live. It is shown with its
 *     age, and only when there is no BLE link - a live BLE reading always wins.
 *   - Every result the board can report has a sentence a non-engineer can act
 *     on. An unknown value says it is unknown rather than borrowing a nearby one.
 */

import {
  TFlag, UplinkHold, UplinkResult, WIFI_AUTH_ENTERPRISE, WIFI_AUTH_LABEL, WifiLinkState,
  type Telemetry, type WifiLink,
} from '../device/contract';
import { fmtAge } from './diagnosticsView';

/* ------------------------------------------------------------------ *
 * Signal and security
 * ------------------------------------------------------------------ */

export type SignalWord = 'good' | 'fair' | 'weak' | 'too weak' | 'unknown';

/**
 * dBm to a word. The steps are the firmware's (WifiPolicy.h rssiWord: -60,
 * -70, -80), whose last band it calls "unusable"; "too weak" here says the
 * same thing to someone deciding where to park.
 */
export function signalWord(rssi: number | null | undefined): SignalWord {
  if (rssi == null || !Number.isFinite(rssi) || rssi === 0) return 'unknown';
  if (rssi >= -60) return 'good';
  if (rssi >= -70) return 'fair';
  if (rssi >= -80) return 'weak';
  return 'too weak';
}

/** "fair (-66 dBm)", or "unknown". */
export function signalText(rssi: number | null | undefined): string {
  const w = signalWord(rssi);
  return w === 'unknown' ? 'unknown' : `${w} (${rssi} dBm)`;
}

/** Does joining this network need a password? (wifi_auth_mode_t 0 is open.) */
export function isSecured(auth: number): boolean {
  return auth !== 0;
}

/** WPA2-Enterprise needs a username and certificates; SetWifi carries a password only. */
export function needsEnterpriseLogin(auth: number): boolean {
  return auth === WIFI_AUTH_ENTERPRISE;
}

export function authLabel(auth: number): string {
  return WIFI_AUTH_LABEL[auth] ?? `security type ${auth}`;
}

/* ------------------------------------------------------------------ *
 * The board's state, result and hold, as sentences
 * ------------------------------------------------------------------ */

/** "just now", "12 min ago", "3.4 h ago". */
export function agoText(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return 'at an unknown time';
  return seconds < 60 ? 'just now' : `${fmtAge(seconds)} ago`;
}

export function wifiStateText(state: WifiLinkState): string {
  switch (state) {
    case WifiLinkState.Unconfigured: return 'Not set up';
    case WifiLinkState.Idle: return 'Set up, radio off until the next check-in';
    case WifiLinkState.Scanning: return 'Looking for networks';
    case WifiLinkState.Connecting: return 'Joining the network';
    case WifiLinkState.Uploading: return 'Sending a snapshot to the cloud';
    case WifiLinkState.Held: return 'Waiting';
    case WifiLinkState.AuthRejected: return 'The cloud refused this monitor';
    default: return `Unknown state (${state})`;
  }
}

/** Why the board is holding an attempt it is due to make. */
export function uplinkHoldText(hold: UplinkHold): string | null {
  switch (hold) {
    case UplinkHold.None: return null;
    case UplinkHold.Ble: return 'A phone is connected, so the phone is the one syncing. WiFi waits until it leaves.';
    case UplinkHold.Ota: return 'A firmware update is in progress.';
    case UplinkHold.Crank: return 'The key is on or the engine is cranking; the radio stays off so the start is measured cleanly.';
    case UplinkHold.LowBattery: return 'The battery is low while parked, so the radio waits for the engine rather than drain it further.';
    case UplinkHold.LowMemory: return 'The monitor does not have enough free memory to open a secure connection right now.';
    case UplinkHold.Bulk: return 'The phone is downloading data from the monitor.';
    default: return `Held for an unknown reason (${hold}).`;
  }
}

/**
 * How the LAST attempt this boot ended, in a sentence. `lastHttp` is the
 * server's status, used only for HttpError.
 */
export function uplinkResultText(result: UplinkResult, lastHttp: number | null = null): string {
  switch (result) {
    case UplinkResult.None: return 'No attempt yet since the monitor last started.';
    case UplinkResult.Ok: return 'Connected and sent a snapshot to the cloud.';
    case UplinkResult.NoSsid: return "The monitor can't hear that network from where it is. Check the name, or move the network closer.";
    case UplinkResult.AuthFail: return 'Wrong password (or the router refused the monitor).';
    case UplinkResult.ConnectTimeout: return 'Found the network, but could not finish joining it in time (no address from the router).';
    case UplinkResult.DnsFail: return 'Joined the network, but it could not look up the cloud server. The network may have no internet, or need a sign-in page.';
    case UplinkResult.TlsFail: return 'Joined the network, but the secure connection to the cloud failed. A network that intercepts traffic, or too little free memory on the monitor, both look like this.';
    case UplinkResult.HttpError: return `The cloud answered with an error${lastHttp ? ` (HTTP ${lastHttp})` : ''}.`;
    case UplinkResult.Timeout: return 'Connected, but the cloud did not answer in time.';
    case UplinkResult.LowMemory: return 'Not attempted: the monitor did not have enough free memory to open a secure connection. This is a known limit being measured on the bench, not something you did.';
    case UplinkResult.TokenRejected: return "The cloud didn't recognise this monitor. Run setup again.";
    case UplinkResult.Aborted: return 'Stopped part-way because a phone connected, the engine was started, or an update began. It will try again.';
    default: return `Unknown result (${result}).`;
  }
}

/** The result in the board's own terms, for Diagnostics: name and number. */
export function uplinkResultName(result: UplinkResult): string {
  return `${UplinkResult[result] ?? 'Unknown'} (${result})`;
}

export function wifiStateName(state: WifiLinkState): string {
  return `${WifiLinkState[state] ?? 'Unknown'} (${state})`;
}

/** Is an attempt in flight or still owed? (The setup flow waits on this.) */
export function attemptInFlight(l: Pick<WifiLink, 'testPending' | 'state'>): boolean {
  return l.testPending || l.state === WifiLinkState.Connecting || l.state === WifiLinkState.Uploading;
}

/* ------------------------------------------------------------------ *
 * The "Via WiFi" card: what the cloud's newest snapshot may show
 * ------------------------------------------------------------------ */

/**
 * The newest snapshot the board posted, as lib/deviceUplink.fetchDeviceLive
 * reads it from public.device_live.
 *
 * ⚠️ receivedAtMs IS THE SERVER'S RECEIPT TIME AND telemetry.receivedAt IS
 * SET TO IT - never to the moment the phone fetched the row. A snapshot
 * stamped "now" on fetch would read as live.
 */
export interface DeviceLiveSnapshot {
  deviceId: string;
  receivedAtMs: number;
  /** Decoded from telemetry_b64; null when the frame was absent or would not decode. */
  telemetry: Telemetry | null;
  /** Why telemetry is null, when it is. */
  telemetryError: string | null;
  rssi: number | null;
  firmware: string | null;
  variant: number | null;
  consecutiveFails: number | null;
  /** The board's own clock was synced by a phone this boot (device_epoch_s is then meaningful). */
  timeSynced: boolean | null;
  freeHeap: number | null;
}

/**
 * Three missed parked check-ins. The board posts every 15 min while parked
 * (wifipol::kParkedIntervalS), every 60 s with the engine running - so a
 * snapshot older than this has stopped arriving on the normal schedule.
 * (Parked below 12.2 V the interval is an hour, and below 11.8 V it stops;
 * the stale text says so rather than guessing which.)
 */
export const VIA_WIFI_STALE_S = 45 * 60;

export type ViaWifiView =
  | { kind: 'hidden'; why: 'ble-live' | 'no-snapshot' }
  | { kind: 'unreadable'; ageS: number; ageText: string; reason: string }
  | {
      kind: 'snapshot';
      telemetry: Telemetry;
      ageS: number;
      ageText: string;
      stale: boolean;
      /** Set when stale: what an old snapshot can and cannot mean. */
      staleText: string | null;
      stateLabel: string;
      signal: string;
    };

/** The car's state as the board flagged it in the snapshot (LiveCard's words). */
export function snapshotStateLabel(flags: number): string {
  const running = (flags & TFlag.ENGINE_RUNNING) !== 0;
  const charging = (flags & TFlag.CHARGING) !== 0;
  if ((flags & TFlag.CRANK_IN_PROGRESS) !== 0) return 'Cranking';
  if (running) return charging ? 'Running · charging' : 'Running';
  if ((flags & TFlag.AT_REST) !== 0) return 'Parked';
  return 'Idle';
}

/**
 * Should the vehicle screen show the cloud's snapshot, and how?
 *
 * ⚠️ NEVER WHILE BLE IS LIVE, and never as live. With a BLE link the board
 * is streaming the same quantities twice a second, and the uplink is held
 * anyway (UplinkHold.Ble). Without one, the snapshot is the newest thing
 * known, and its age is its qualifier: "Via WiFi · 3 min ago".
 */
export function viaWifiView(input: { bleLive: boolean; snapshot: DeviceLiveSnapshot | null; nowMs: number }): ViaWifiView {
  const { bleLive, snapshot, nowMs } = input;
  if (bleLive) return { kind: 'hidden', why: 'ble-live' };
  if (!snapshot || !Number.isFinite(snapshot.receivedAtMs)) return { kind: 'hidden', why: 'no-snapshot' };
  // A server clock a little ahead of the phone's reads as "just now", never as negative.
  const ageS = Math.max(0, Math.floor((nowMs - snapshot.receivedAtMs) / 1000));
  const ageText = agoText(ageS);
  if (!snapshot.telemetry) {
    return { kind: 'unreadable', ageS, ageText, reason: snapshot.telemetryError ?? 'the snapshot carried no reading' };
  }
  const stale = ageS > VIA_WIFI_STALE_S;
  return {
    kind: 'snapshot',
    telemetry: snapshot.telemetry,
    ageS,
    ageText,
    stale,
    staleText: stale
      ? `Nothing newer for ${fmtAge(ageS)}. The monitor posts every 15 min while parked (hourly when the battery `
        + 'is below 12.2 V, not at all below 11.8 V), so it may be out of WiFi range, holding off on a low battery, '
        + 'or without power. These are its last known readings, not current ones.'
      : null,
    stateLabel: snapshotStateLabel(snapshot.telemetry.flags),
    signal: signalText(snapshot.rssi),
  };
}

/* ------------------------------------------------------------------ *
 * Offering WiFi setup at the moments a monitor is new to this vehicle
 * ------------------------------------------------------------------ */

/**
 * How the person reached the end of a pairing or commissioning flow.
 *   - new-vehicle:      commission.tsx creating a vehicle (connect -> commission)
 *   - first-battery:    commission.tsx giving an existing vehicle its first battery
 *   - new-monitor:      connect.tsx "Replaced the monitor" (a different board paired)
 *   - battery-edit:     commission.tsx editing an existing battery's details
 *   - battery-replaced: commission.tsx with replace=1 - a new BATTERY, same monitor
 */
export type WifiOfferPath = 'new-vehicle' | 'first-battery' | 'new-monitor' | 'battery-edit' | 'battery-replaced';

/** commission.tsx's path, from what it knows when it saves. */
export function commissionOfferPath(i: { existingVehicle: boolean; hadBattery: boolean; replacingBattery: boolean }): WifiOfferPath {
  if (i.replacingBattery) return 'battery-replaced';
  if (!i.existingVehicle) return 'new-vehicle';
  return i.hadBattery ? 'battery-edit' : 'first-battery';
}

export type WifiSetupOffer = { offer: false } | { offer: true; configured: boolean; ssid: string };

/**
 * Should the end of this flow offer WiFi setup (an optional, skippable step)?
 *
 * Only when a monitor has just become this vehicle's - a new vehicle, a first
 * battery, a replaced monitor - AND the connected board publishes GATT.WIFI
 * (the wifi16 build). Never for a battery swap or an edit (the monitor did not
 * change; the vehicle screen's prompt card covers a board that is still
 * unconfigured), never for a 4 MB build (`link` null) and never on a board
 * that was not asked (`undefined`: not connected, or the read failed) -
 * nothing is offered that the board has not said it can do.
 *
 * A board that already reports a network is still offered it ("check it"):
 * its token may have been minted under someone else's account on the bench.
 */
export function wifiSetupOffer(i: {
  path: WifiOfferPath;
  link: Pick<WifiLink, 'ssidSet' | 'tokenSet' | 'ssid'> | null | undefined;
}): WifiSetupOffer {
  if (i.path === 'battery-edit' || i.path === 'battery-replaced') return { offer: false };
  if (!i.link) return { offer: false };
  return { offer: true, configured: i.link.ssidSet && i.link.tokenSet, ssid: i.link.ssid };
}

/**
 * The vehicle screen's small "WiFi reporting is available" card: for a board
 * commissioned before it got the wifi16 firmware.
 *
 * Shown only while connected (the setup screen needs the link), only for a
 * board that publishes GATT.WIFI, only while it is unconfigured (no SSID or
 * no token), and only until dismissed for that device. `dismissed` null =
 * not read yet: not shown, so the card never flashes up and away.
 */
export function showWifiPromptCard(i: {
  bleLive: boolean;
  hasWifi: boolean;
  configured: boolean;
  dismissed: boolean | null;
}): boolean {
  return i.bleLive && i.hasWifi && !i.configured && i.dismissed === false;
}
