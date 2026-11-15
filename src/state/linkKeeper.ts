/**
 * E43: the app reconnects to the household's monitors by itself in the
 * background, so a drive is recorded whoever takes the phone and whichever
 * car - and lets go of a parked car, so the phone is not woken twice a second
 * all night. Chris, 2026-11-15: "Can we have the mobile app automatically
 * reconnect to the monitor by itself in the background? ... do whatever you
 * need to so that these trips are properly recorded", and "It doesn't matter
 * who takes the phone out with that vehicle".
 *
 * The store calls in at its connection moments (a link installed, a telemetry
 * frame, a sync finished, a drop, a disconnect, a user's connect) and this
 * module answers with a set of standing connection requests
 * (src/device/bleWatch.ts), a discovery scan, or nothing.
 *
 *   WHO     Every active vehicle's board this phone has a CoreBluetooth id for,
 *           newest-used first, capped at STANDING_CAP; the board of a route
 *           being recorded first of all (domain/backgroundLink). Boards with
 *           no id here (another household phone paired them) or past the cap
 *           are found by a scan for the BatteryBuddy service and their
 *           advertised name. Persisted ('ble.standing'), because a background
 *           relaunch may run no React at all ("no views are mounted",
 *           expo-task-manager) - no init(), no fleet - and must still know
 *           which peripherals to wait for.
 *   WHEN    Whenever no link is live, no user's choice is in force and the
 *           user has not disconnected on purpose; foreground too, because
 *           every attempt to the same board joins its request instead of
 *           replacing it. All are SUSPENDED while a link is live: the app has
 *           one transport and each board one central slot.
 *   USER    The user's explicit choice wins (Chris, 2026-11-15). A connect a
 *           screen asks for starts a user session: waiting background attempts
 *           give way at once, the request to that board is re-issued (never
 *           joined), queued automatic ones stand aside, nothing automatic
 *           replaces the user's link, and the requests to the other boards are
 *           suspended. It lasts while the app is in the foreground, and ends
 *           when the user disconnects or the app goes to the background.
 *   LET GO  A deliberate Disconnect sticks (vehicle/[id].tsx: "leave the board
 *           alone ... until the user asks again"), bounded so no trip is lost
 *           for good: that board is RELEASED - no automatic connect to it, no
 *           standing request, foreground or background - until the user
 *           connects to it again, this phone's geofence sees a departure from
 *           its parked spot, or RELEASE_MAX_MS pass; saved across relaunches.
 *           And while the app stays in front after a Disconnect nothing
 *           connects by itself at all (it must not jump to another car on
 *           screen); in the background the other cars are waited for again. A board that is not one
 *           of the account's cars (a bench board) stays linked through Live
 *           Diagnostics and Developer Mode, and with the phone locked while
 *           Developer Mode is open (a console capture); with Developer Mode not
 *           open it is let go YIELD_AFTER_MS into the background, and the cars'
 *           requests go back up.
 *   ADOPT   A link iOS completes or restores reaches the store as an offer; the
 *           transport proves it (a decoded frame) before using it.
 *   REST    The battery bound, only in the background: parked, no route
 *           recording - after PARKED_REST_AFTER_MS and the connection's sync and
 *           geofence attempt the link is let go; and PARKED_REST_CAP_MS of
 *           background link with no engine run and no route caps it whatever
 *           the flags do (a door opening reads as key-on). That car's request
 *           is NOT re-opened until something says the phone moved: a geofence
 *           crossing for it, or the app opening; the rest is saved, so a
 *           relaunch beside the parked car does not start over (REST_MAX_MS at
 *           most). The board re-advertises at once, so another phone can have
 *           it. In the foreground (Live Diagnostics) nothing is throttled.
 *
 * ⚠️ iOS ONLY. Android neither suspends the app the same way nor relaunches it
 * for Bluetooth; it keeps its behaviour from before E43 exactly.
 */

import { AppState as RNAppState, Platform } from 'react-native';
import type { DiscoveredDevice, Transport } from '../device/transport';
import {
  PARKED_REST_AFTER_MS, YIELD_AFTER_MS, activeBoard, boardForAdvert, chooseWatchTargets, flapping, parkedFrame,
  shouldRest, type WatchCandidate, type WatchTarget,
} from '../domain/backgroundLink';
import { TFlag } from '../device/contract';

const ENGINE_RUNNING = TFlag.ENGINE_RUNNING;

type Watch = typeof import('../device/bleWatch');

/** Who asked for a connect: the user (a screen), a route being recorded, or the app on its own. Highest first. */
export type ConnectOrigin = 'user' | 'drive' | 'auto';
export const ORIGIN_RANK: Record<ConnectOrigin, number> = { user: 3, drive: 2, auto: 1 };

/** Why the app let a link go: a parked car (the battery bound), a non-car board the user was done with, or a sign-out. */
export type ReleaseKind = 'parked' | 'yield' | 'signedOut';

/** What the store lends this module. Functions, so every read is fresh. */
export interface KeeperHost {
  state(): {
    transport: Transport | null;
    activeDeviceId: string | null;
    userDisconnected: boolean;
    connectionPhase: string;
    /** The fleet has been read this process (init's refresh, or the one after a connect). */
    fleetLoaded: boolean;
  };
  /** Every board the fleet knows, as target candidates (parkedEpochS is filled in here). */
  candidates(): Omit<WatchCandidate, 'parkedEpochS'>[];
  connectsPending(): number;
  connect(d: DiscoveredDevice, vehicleId: string | null, opts: { origin: ConnectOrigin; expect?: string }): Promise<void>;
  /** Let the live link go: record why and disconnect (never userDisconnected, never stopTracking). */
  release(deviceId: string | null, kind: ReleaseKind, detail: string): Promise<void>;
  tracking(): boolean;
  sessionDeviceId(): string | null;
  armedParkedEpochs(): Promise<Record<string, number>>;
  /** The tracker's diary (category 'trip'). */
  note(code: string, message: string, deviceId: string | null, opts?: { detail?: string; windowMs?: number }): void;
}

/** E42's diary windows: a lifecycle event at most every 2 min, a state that persists at most every 6 h. */
const DIARY_EVENT_MS = 2 * 60_000;
const DIARY_STATE_MS = 6 * 3600_000;

/** Storage key: { targets } - the boards to wait for, for a launch with no fleet. */
export const STANDING_KEY = 'ble.standing';
/** A gap between parked frames longer than this is not counted as parked time (the link was down). */
const PARKED_GAP_MS = 5_000;
/** One discovery connect per peripheral this often, at most. */
const DISCOVERY_RETRY_MS = 10 * 60_000;
/** A saved rest lasts at most this long: a car is never ignored for good when no geofence ever fires (no "Always"). */
const REST_MAX_MS = 24 * 3600_000;
/** A deliberate Disconnect lasts at most this long (or until the user reconnects, or a departure with that car). */
export const RELEASE_MAX_MS = 12 * 3600_000;

let host: KeeperHost | null = null;
let installed = false;
let targets: WatchTarget[] = [];
/** Signed out: wait for nothing until someone signs in (persisted - the next launch shows a login screen). */
let paused = false;
/** Boards whose parked link was let go, and when; no standing request to them until something says the phone moved. */
const rested = new Map<string, number>();
/** Parked time accumulated while linked with the app in the background (reset by a non-parked frame or the foreground). */
let parked: { deviceId: string; accMs: number; lastFrameMs: number } | null = null;
/** When parked links came up in the background, per board - the flap guard. */
const linkUps = new Map<string, number[]>();
let conn: {
  transport: Transport; deviceId: string; syncSettled: boolean; geofenceSettled: boolean;
  geofence: string | null; countedLinkUp: boolean;
  /** When this link last went into the background (the bench yield's clock); null in the foreground. */
  backgroundSinceMs: number | null;
  /**
   * The hard cap's clock: background time with no engine run and no route
   * recording. ⚠️ NOT RESET BY A NON-PARKED FRAME (review R3): key-on fires on
   * 2 A or a 0.2 V dip (firmware CarState.h:209-210), so a door opening every
   * 8 minutes reset the parked clock for two hours.
   */
  capSinceMs: number | null;
} | null = null;
/** The user's explicit choice of board, while it lasts (the foreground). */
let userSession: { peripheralId: string } | null = null;
/** Boards the user disconnected from (peripheral id), with that board's device id and when: see LET GO above. */
const released = new Map<string, { deviceId: string | null; atMs: number }>();
/** The user disconnected and the app is still in front: nothing connects by itself until it goes to the background. */
let foregroundHoldOn = false;
/** Developer Mode is on screen: its bench board is kept even with the phone locked (a console capture). */
let developerOpen = false;
let releasing = false;
/** bleWatch has been used this process (so a target set going empty still closes its requests). */
let watchUsed = false;
const discoveryTried = new Map<string, number>();
let reconcileRunning: Promise<void> | null = null;
let reconcileAgain = false;

function ios(): boolean { return Platform.OS === 'ios'; }

/** iOS's own answer, read at the moment it matters (a background launch never sees a 'change'). */
export function appInBackground(): boolean {
  return (RNAppState as { currentState?: unknown }).currentState === 'background';
}

/** AsyncStorage, lazily: it throws on import where the native module is absent (tests, some tools). */
function storage(): { getItem(k: string): Promise<string | null>; setItem(k: string, v: string): Promise<void> } | null {
  try {
    const m = require('@react-native-async-storage/async-storage');
    return (m?.default ?? m) || null;
  } catch { return null; }
}

/** bleWatch, with bleTransport loaded first so it has the shared manager - or null where there is no BLE. */
function watch(): Watch | null {
  if (!ios()) return null;
  try {
    require('../device/bleTransport');
    return require('../device/bleWatch') as Watch;
  } catch { return null; }
}

/** Once, at store load - not in init(), which a background launch may never run. */
export function installLinkKeeper(h: KeeperHost): void {
  host = h;
  if (installed) return;
  installed = true;
  void loadStored().then(() => {
    const w = targets.length ? watch() : null;
    // The handler before anything that could create the manager: restoration fires as it is created.
    if (w) { watchUsed = true; w.onLinkReady(onOsLink); }
    reconcile();
  });
}

async function loadStored(): Promise<void> {
  const s = storage();
  if (!s) return;
  try {
    const raw = await s.getItem(STANDING_KEY);
    const v = raw ? JSON.parse(raw) as { targets?: unknown; paused?: unknown; rested?: unknown; released?: unknown } : null;
    if (v && Array.isArray(v.targets)) targets = v.targets.filter(validTarget);
    paused = v?.paused === true;
    const now = Date.now();
    if (v?.rested && typeof v.rested === 'object') {
      for (const [id, at] of Object.entries(v.rested as Record<string, unknown>)) {
        if (typeof at === 'number' && now - at < REST_MAX_MS && now >= at) rested.set(id, at);
      }
    }
    if (v?.released && typeof v.released === 'object') {
      for (const [pid, r] of Object.entries(v.released as Record<string, any>)) {
        if (r && typeof r.atMs === 'number' && now - r.atMs < RELEASE_MAX_MS && now >= r.atMs) {
          released.set(pid, { deviceId: typeof r.deviceId === 'string' ? r.deviceId : null, atMs: r.atMs });
        }
      }
    }
  } catch { /* unreadable: no targets until the fleet says */ }
}

function validTarget(t: any): t is WatchTarget {
  return t != null && typeof t.peripheralId === 'string' && typeof t.deviceId === 'string';
}

async function saveStored(): Promise<void> {
  const s = storage();
  if (!s) return;
  try {
    await s.setItem(STANDING_KEY, JSON.stringify({
      targets, paused, rested: Object.fromEntries(rested), released: Object.fromEntries(released),
    }));
  } catch { /* best effort */ }
}

/**
 * The app changed state (the store's one AppState listener, registered in
 * init()). Opening the app is "the user is here": nothing is rested any more,
 * and the parked clock starts over. Leaving it ends a user session.
 */
export function onAppState(s: string): void {
  if (s === 'active') {
    const had = rested.size > 0;
    rested.clear(); parked = null; linkUps.clear();
    if (had) void saveStored();
  }
  // The background: the user's choice and the foreground hold end; a released board stays released.
  if (s === 'background') { userSession = null; foregroundHoldOn = false; if (conn) conn.backgroundSinceMs = null; }
  reconcile();
}

/** Developer Mode mounted or unmounted (developer.tsx). Leaving it does NOT let its board go (Chris: fluent moves). */
export function setDeveloperOpen(open: boolean): void { developerOpen = open; }

/* ---- the user's choice ---------------------------------------------------- */

/** A screen asked for this board: the user's choice wins until it ends. */
export function beginUserSession(peripheralId: string): void {
  userSession = { peripheralId };
  foregroundHoldOn = false;
  // The user connects to it again: its release ends.
  if (released.delete(peripheralId)) void saveStored();
  const w = watch();
  // An automatic attempt waiting on a standing request would hold the queue for its 12 s: it gives way now. And
  // the user's own connect re-issues the request rather than joining one that may be dead natively.
  w?.yieldWaits();
  w?.reissueNext(peripheralId);
  reconcile();
}

/** Is an automatic connect to this peripheral blocked by the user's choice of another board? */
export function userSessionBlocks(peripheralId: string): boolean {
  return userSession != null && userSession.peripheralId !== peripheralId;
}

/** Did the user disconnect from this board (and has nothing ended that yet)? No automatic connect to it. */
export function isReleased(peripheralId: string, nowMs = Date.now()): boolean {
  const r = released.get(peripheralId);
  if (!r) return false;
  if (nowMs - r.atMs < RELEASE_MAX_MS && nowMs >= r.atMs) return true;
  released.delete(peripheralId);
  void saveStored();
  return false;
}

/** The user disconnected and the app is still in front: no automatic connect to any board. */
export function foregroundHold(): boolean { return foregroundHoldOn; }

/** The user asked for the automatic attempts again (Retry): the hold and the releases end. */
export function endUserHold(): void {
  foregroundHoldOn = false;
  if (released.size) { released.clear(); void saveStored(); }
  reconcile();
}

/** The board the user chose, while the session lasts. */
export function userSessionPeripheral(): string | null { return userSession?.peripheralId ?? null; }

/** Is this peripheral one of the account's cars (an active vehicle's board), as this phone knows them? */
export function isVehicleBoard(peripheralId: string): boolean {
  if (targets.some((t) => t.peripheralId === peripheralId)) return true;
  return !!host?.candidates().some((c) => c.peripheralId === peripheralId && c.vehicleId != null && activeBoard({ ...c, parkedEpochS: null }));
}

/**
 * The user disconnected (disconnectByUser). Their choice of board ends; the
 * board they let go of is released (see LET GO), and nothing connects by
 * itself while the app stays in front. In the background the other cars are
 * waited for again.
 */
export function onUserDisconnect(peripheralId: string | null, deviceId: string | null = null): void {
  userSession = null;
  if (peripheralId) { released.set(peripheralId, { deviceId, atMs: Date.now() }); void saveStored(); }
  foregroundHoldOn = !appInBackground();
  reconcile();
}

/* ---- reconciling ---------------------------------------------------------- */

/** Re-decide the targets, the standing requests and the scan. Coalesced: never two at once, the last call never lost. */
export function reconcile(): void {
  if (!host) return;
  if (reconcileRunning) { reconcileAgain = true; return; }
  reconcileRunning = reconcileNow()
    .catch(() => { /* a failed reconcile leaves the requests as they were */ })
    .finally(() => {
      reconcileRunning = null;
      if (reconcileAgain) { reconcileAgain = false; reconcile(); }
    });
}

/** Wait for the reconcile in progress (and any it queued). */
export async function settled(): Promise<void> {
  for (let i = 0; i < 10 && reconcileRunning; i++) await reconcileRunning;
}

async function reconcileNow(): Promise<void> {
  const h = host!;
  if (!ios()) return;
  if (h.state().fleetLoaded && !paused) await retarget(h);
  // Signed out - checked after the read, so a sign-out landing while it ran wins too: nothing waits, nothing scans.
  if (paused) { quiesce(); return; }
  // BLE is loaded only once there is something to wait for; after that it is told when there is not.
  const w = targets.length || watchUsed || uncovered(h).length ? watch() : null;
  if (!w) return;
  watchUsed = true;
  w.onLinkReady(onOsLink);
  const st = h.state();
  const idle = !st.transport && h.connectsPending() === 0 && st.connectionPhase !== 'connecting';
  // An offer left over from an attempt that ended without installing (or one made while another attempt ran).
  if (idle) {
    const first = foregroundHoldOn ? undefined : w.offeredIds().find((id) => !userSessionBlocks(id) && !isReleased(id));
    if (first) { onOsLink(first, w.offerFor(first) ?? 'watch'); return; }
  }
  const suspended = !!st.transport || foregroundHoldOn;
  let want: string[] = [];
  if (!suspended) {
    // The user's choice: only its own board's request stays open (if it is a car); the others are suspended.
    want = userSession
      ? targets.filter((t) => t.peripheralId === userSession!.peripheralId).map((t) => t.peripheralId)
      : targets.filter((t) => !rested.has(t.deviceId) && !isReleased(t.peripheralId)).map((t) => t.peripheralId);
  }
  w.setStanding(want);
  // ⚠️ DISCOVERY ONLY IN THE FOREGROUND. iOS preserves a scan across
  // termination and relaunches the app for any advertisement of the service -
  // and a scan cannot be told which boards to ignore (it filters by service
  // only), so every household board parked beside the phone, the ones already
  // covered by a standing request included, could relaunch it. A household car
  // this phone has never connected to is therefore learned the first time the
  // app is opened near it, not in the background.
  const scan = !suspended && !userSession && !appInBackground() && uncovered(h).length > 0;
  w.setDiscovery(scan ? onDiscovered : null);
  if (want.length && appInBackground()) {
    h.note('trip.link_waiting',
      `Waiting for the monitor${want.length === 1 ? '' : 's'} in the background: the phone connects by itself when it is next to ${want.length === 1 ? 'the car' : 'one of the cars'}`,
      null, { detail: `boards=${want.length}${scan ? ' scanning=yes' : ''}`, windowMs: DIARY_STATE_MS });
  }
}

async function retarget(h: KeeperHost): Promise<void> {
  const epochs = await h.armedParkedEpochs().catch(() => ({} as Record<string, number>));
  if (paused) return;                                  // signed out while this was reading: keep nothing
  const cands: WatchCandidate[] = h.candidates().map((c) => ({ ...c, parkedEpochS: epochs[c.deviceId] ?? null }));
  const next = chooseWatchTargets(cands, h.sessionDeviceId());
  const changed = JSON.stringify(next) !== JSON.stringify(targets);
  targets = next;
  if (changed) await saveStored();
}

/** Account cars this phone has no standing request for: no CoreBluetooth id here, or past the cap. Not rested ones. */
function uncovered(h: KeeperHost): Omit<WatchCandidate, 'parkedEpochS'>[] {
  if (!h.state().fleetLoaded) return [];
  return h.candidates().filter((c) => c.vehicleId != null && activeBoard({ ...c, parkedEpochS: null })
    && !rested.has(c.deviceId) && !targets.some((t) => t.deviceId === c.deviceId));
}

/** The board this peripheral id belongs to, from the fleet or, with none loaded, what was stored. */
function boardFor(peripheralId: string): WatchTarget | null {
  const fromFleet = host?.candidates().find((c) => c.peripheralId === peripheralId && activeBoard({ ...c, parkedEpochS: null }));
  if (fromFleet) return { peripheralId, deviceId: fromFleet.deviceId, vehicleId: fromFleet.vehicleId, name: fromFleet.name };
  return targets.find((t) => t.peripheralId === peripheralId) ?? null;
}

function releaseOffered(id: string): void {
  const w = watch();
  if (!w) return;
  w.takeOffer(id);
  try {
    const { bleManager } = require('../device/bleTransport') as typeof import('../device/bleTransport');
    bleManager().cancelDeviceConnection(id).catch(() => { /* gone */ });
  } catch { /* no manager */ }
}

const autoOrigin = (): ConnectOrigin => (host?.tracking() ? 'drive' : 'auto');

/**
 * The OS holds a link no transport opened: a standing request completed, or a
 * restored peripheral. Hand it to a connect attempt, which adopts it - unless
 * the user let go, the user chose another board, another link is live, or
 * nobody knows the board.
 */
function onOsLink(id: string, _origin: string): void {
  const h = host;
  if (!h) return;
  const st = h.state();
  if (st.transport) {
    if (st.transport.id !== id) releaseOffered(id);       // one link at a time
    return;
  }
  if (paused || foregroundHoldOn || isReleased(id) || userSessionBlocks(id)) { releaseOffered(id); return; }
  // An attempt is running: if it is for this board it joins or adopts; if not, the install releases this one, and
  // a failed attempt's reconcile picks the offer up again. One merely WAITING on another board's request (a car
  // that is not here) gives way now: this board is here.
  if (h.connectsPending() > 0 || st.connectionPhase === 'connecting') {
    watch()?.yieldWaits('Gave way to a monitor that came in range', id);
    return;
  }
  const b = boardFor(id);
  if (!b) { releaseOffered(id); return; }
  h.connect({ id, deviceId: b.deviceId, name: b.name ?? 'BatteryBuddy', rssi: null, kind: 'ble' }, b.vehicleId, { origin: autoOrigin() })
    .catch(() => { /* connect.failed is logged by the store; the drop/failure path reconciles */ })
    .finally(() => reconcile());
}

/**
 * The discovery scan heard a BatteryBuddy board. Connect only to one of the
 * account's cars this phone has no request for: one it knows by id (past the
 * cap), or one whose advertised name matches exactly one board it has no id
 * for. The connect names the board it expects, and the store refuses any other
 * before writing a thing - so a stranger's board, or a name collision, never
 * becomes a device row.
 */
function onDiscovered(d: { id: string; name: string | null }): void {
  const h = host;
  if (!h || !ios()) return;
  const st = h.state();
  if (paused || foregroundHoldOn || st.transport || userSession || h.connectsPending() > 0 || appInBackground()) return;
  if (targets.some((t) => t.peripheralId === d.id)) return;           // its standing request will complete
  const now = Date.now();
  if (now - (discoveryTried.get(d.id) ?? -Infinity) < DISCOVERY_RETRY_MS) return;
  const cands = h.candidates().map((c) => ({ ...c, parkedEpochS: null }));
  const known = cands.find((c) => c.peripheralId === d.id && c.vehicleId != null && activeBoard(c));
  const b = known ?? boardForAdvert(d.name, cands.filter((c) => c.vehicleId != null));
  if (!b || rested.has(b.deviceId) || isReleased(d.id)) return;
  discoveryTried.set(d.id, now);
  h.connect({ id: d.id, deviceId: b.deviceId, name: d.name ?? b.name ?? 'BatteryBuddy', rssi: null, kind: 'ble' },
    b.vehicleId, { origin: autoOrigin(), expect: b.deviceId })
    .catch(() => { /* the store logs it */ })
    .finally(() => reconcile());
}

/** Peripherals autoConnectNearby should try first: the user's choice, links the OS already holds, then the targets. */
export function preferredPeripherals(): string[] {
  const out: string[] = [];
  if (userSession) out.push(userSession.peripheralId);
  const w = ios() && watchUsed ? watch() : null;
  if (w) for (const id of w.offeredIds()) if (!out.includes(id)) out.push(id);
  for (const t of targets) if (!out.includes(t.peripheralId)) out.push(t.peripheralId);
  return out;
}

/* ---- the store's moments ------------------------------------------------- */

/** A link is installed (transport live, board identified). */
export function onLinkInstalled(transport: Transport, deviceId: string): void {
  if (!host) return;
  conn = {
    transport, deviceId, syncSettled: false, geofenceSettled: false, geofence: null, countedLinkUp: false,
    backgroundSinceMs: null, capSinceMs: null,
  };
  // Signed out while this attempt ran (review T1): nothing stays linked behind the login screen.
  if (paused) { void host.release(deviceId, 'signedOut', 'signed out while connecting'); return; }
  if (!ios()) return;
  // Whether or not this process has used bleWatch yet: an offer can exist from restoration alone.
  const w = watch();
  w?.takeOffer(transport.id);               // this transport owns its link now
  // One link at a time: a second board's offered link (two cars in range) is let go.
  if (w) for (const id of w.offeredIds()) if (id !== transport.id) releaseOffered(id);
  const origin = (transport as { linkOrigin?: string }).linkOrigin ?? 'fresh';
  const bg = appInBackground();
  if (origin === 'restored') {
    host.note('trip.link_restored',
      'iOS relaunched the app for the monitor, and the app took over the connection iOS had kept',
      deviceId, { detail: `app=${bg ? 'background' : 'foreground'}`, windowMs: DIARY_EVENT_MS });
  } else if (bg) {
    host.note('trip.link_background',
      origin === 'watch'
        ? 'Connected to the monitor in the background: a standing connection request completed when it came in range'
        : 'Connected to the monitor with the app in the background',
      deviceId, { detail: `origin=${origin}`, windowMs: DIARY_EVENT_MS });
  }
  reconcile();
}

/** This connection's sync finished, whatever its outcome. */
export function onSyncSettled(transport: Transport | null): void {
  if (conn && transport && conn.transport === transport) conn.syncSettled = true;
}

/** The tracker answered this connection's geofence attempt (E42 noteParkedLink). */
export function onGeofenceOutcome(deviceId: string, outcome: string): void {
  if (!conn || conn.deviceId !== deviceId || outcome === 'busy') return;
  conn.geofenceSettled = true;
  conn.geofence = outcome;
}

/**
 * Every telemetry frame of the live link. Cheap until a release is due; one
 * runs at most once per connection.
 *
 * ⚠️ THE FRAMES ARE THE CLOCK. A suspended app's timers do not fire; the 2 Hz
 * notifications are what wake it, so background time is counted on them.
 */
export function onFrame(deviceId: string, flags: number, nowMs = Date.now()): void {
  if (!host || !ios() || !conn || conn.deviceId !== deviceId || releasing) return;
  const bg = appInBackground();
  if (!bg) { conn.backgroundSinceMs = null; conn.capSinceMs = null; parked = null; return; }
  if (conn.backgroundSinceMs == null) conn.backgroundSinceMs = nowMs;
  // Not one of the account's cars (a bench board): kept while Developer Mode is open (a console capture with the
  // phone locked); otherwise the user is done with it once the app has been in the background a minute.
  if (!isVehicleBoard(conn.transport.id)) {
    if (!developerOpen && !userSession && targets.length && nowMs - conn.backgroundSinceMs >= YIELD_AFTER_MS) {
      void releaseNow('yield', 'the app went to the background: back to waiting for the cars', deviceId);
    }
    return;
  }
  const tracking = host.tracking();
  // The cap's clock runs from the last engine run or recorded route, never from a mere non-parked frame.
  if ((flags & ENGINE_RUNNING) !== 0 || tracking || conn.capSinceMs == null) conn.capSinceMs = nowMs;
  if (parkedFrame(flags)) {
    if (!parked || parked.deviceId !== deviceId) parked = { deviceId, accMs: 0, lastFrameMs: nowMs };
    parked.accMs += Math.min(PARKED_GAP_MS, Math.max(0, nowMs - parked.lastFrameMs));
    parked.lastFrameMs = nowMs;
    if (!conn.countedLinkUp) {
      conn.countedLinkUp = true;
      const ups = [...(linkUps.get(deviceId) ?? []).filter((t) => nowMs - t < 3600_000), nowMs];
      linkUps.set(deviceId, ups);
      if (flapping(ups, nowMs)) { void releaseNow('parked', 'it kept reconnecting while parked', deviceId); return; }
    }
  } else {
    parked = null;
  }
  if (shouldRest({
    background: true, parkedForMs: parked?.accMs ?? 0, linkedForMs: nowMs - conn.capSinceMs, tracking,
    syncSettled: conn.syncSettled, geofenceSettled: conn.geofenceSettled,
  })) {
    const why = parked && parked.accMs >= PARKED_REST_AFTER_MS
      ? `parked ${Math.round(parked.accMs / 60_000)} min`
      : `${Math.round((nowMs - conn.capSinceMs) / 60_000)} min in the background with no engine run`;
    void releaseNow('parked', why, deviceId);
  }
}

async function releaseNow(kind: ReleaseKind, why: string, deviceId: string | null): Promise<void> {
  if (!host || releasing) return;
  releasing = true;
  const c = conn;
  if (kind === 'parked' && deviceId) { rested.set(deviceId, Date.now()); void saveStored(); }
  const detail = c && kind === 'parked'
    ? [why, `sync=${c.syncSettled ? 'done' : 'not finished'}`, `geofence=${c.geofence ?? 'no answer'}`].join(' ')
    : why;
  try {
    await host.release(deviceId, kind, detail);
  } catch { /* the drop path reconciles */ } finally {
    releasing = false;
    if (conn === c) conn = null;
    reconcile();
  }
}

/** The live link dropped (the store's drop handler). */
export function onLinkDropped(deviceId: string | null): void {
  conn = null;
  if (ios() && deviceId && appInBackground() && flapping(linkUps.get(deviceId) ?? [], Date.now())) rested.set(deviceId, Date.now());
  reconcile();
}

/** A disconnect (deliberate, a board switch, a sign-out): the requests follow the store's state. */
export function onDisconnected(): void {
  conn = null;
  reconcile();
}

/**
 * The phone left a car's parked spot (tripTracker's reconnect hook: a
 * geofence departure). It has moved: that car is not rested or released any
 * more, and its request goes up - the route recording for a departure wants
 * its board's engine signal.
 */
export function wake(deviceId?: string): void {
  let had = deviceId ? rested.has(deviceId) : rested.size > 0;
  if (deviceId) { rested.delete(deviceId); linkUps.delete(deviceId); } else { rested.clear(); linkUps.clear(); }
  // A departure with that car (this phone's geofence Exit from its parked spot) ends the user's release of it.
  for (const [pid, r] of [...released]) {
    if (!deviceId || r.deviceId === deviceId) { released.delete(pid); had = true; }
  }
  parked = null;
  if (had) void saveStored();
  reconcile();
}

/** The board of a route being recorded, when it is NOT the linked one - for the screens' one-line note. */
export function recordingElsewhere(activeDeviceId: string | null): string | null {
  const rec = host?.sessionDeviceId() ?? null;
  return rec && activeDeviceId && rec !== activeDeviceId ? rec : null;
}

/**
 * Sign-out: forget which cars to wait for. The account's cars must not be
 * reconnected to in the background by the next launch - which, signed out,
 * shows a login screen but would still run this module (forgetRoutes does the
 * same for the geofences).
 */
export async function forgetLinkTarget(): Promise<void> {
  paused = true;
  targets = [];
  rested.clear();
  parked = null;
  linkUps.clear();
  userSession = null;
  released.clear();
  foregroundHoldOn = false;
  // Before anything awaits: an attempt waiting on a request gives up, no request stays open, no offer is kept.
  quiesce();
  await saveStored();
}

/** Signed out: nothing connects by itself (autoConnectNearby asks). */
export function signedOutPause(): boolean { return paused; }

/**
 * Signed out: no request, no scan, no attempt waiting - and every link the OS
 * offers is let go, now and as it is offered (the handler is registered for
 * that), so nothing stays linked behind the login screen.
 */
function quiesce(): void {
  // ⚠️ NOT THE ONE TO ASK FOR BLUETOOTH (E41: never on a brand-new install, never behind the login screen). With
  // no manager in this process and none of BLE used, there is no request, scan, attempt or offer to stop.
  if (!watchUsed && !managerExists()) return;
  const w = ios() ? watch() : null;
  if (!w) return;
  w.onLinkReady(onOsLink);
  w.yieldWaits('Signed out');
  w.setStanding([]);
  w.setDiscovery(null);
  for (const id of w.offeredIds()) releaseOffered(id);
}

/** Does the shared BleManager exist in this process (without creating it)? */
function managerExists(): boolean {
  try {
    const t = require('../device/bleTransport') as { bleManagerIfCreated?: () => unknown };
    return typeof t.bleManagerIfCreated === 'function' && t.bleManagerIfCreated() != null;
  } catch { return false; }
}

/** Someone signed in (the root layout's auth listener): the account's cars are waited for again. */
export function resumeLinkTargets(): void {
  if (!paused) return;
  paused = false;
  released.clear();
  void saveStored().then(() => reconcile());
}

/** Tests only. */
export function _resetLinkKeeperForTests(): void {
  host = null; installed = false; targets = []; paused = false; rested.clear(); parked = null; linkUps.clear();
  conn = null; userSession = null; released.clear(); foregroundHoldOn = false; developerOpen = false; releasing = false;
  watchUsed = false;
  discoveryTried.clear();
  reconcileRunning = null; reconcileAgain = false;
}
/** Tests only: what the keeper believes. */
export function _keeperStateForTests() {
  return {
    targets: [...targets], rested: [...rested.keys()], parked: parked ? { ...parked } : null,
    userSession: userSession ? { ...userSession } : null,
  };
}
