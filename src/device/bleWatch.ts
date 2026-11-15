/**
 * E43: the standing connection request, and every native connect, one per board.
 *
 * ⚠️ WHY THE APP NEVER RECONNECTED IN THE BACKGROUND (the Silverback Corolla,
 * 1c8f5733ce4a, drives #6-#14: no link event, no connect attempt). A connect
 * only ever happened when something RAN the app - opening it, or a geofence
 * Exit - and every one carried a 12 s timeout. CoreBluetooth offers the thing
 * that was missing: a connect request with no timeout stays pending while the
 * app is suspended, and when the board comes in range iOS completes it and
 * wakes the app (bluetooth-central). With a restore identifier on the central
 * manager the request also survives iOS terminating the app: iOS relaunches it
 * in the background and hands back the peripheral (willRestoreState). That is
 * what this module keeps: one such request per household car this phone has
 * connected to (the store decides which, and caps the set).
 *
 * ⚠️ ONE NATIVE CONNECT PER PERIPHERAL, OR NONE OF THEM COMPLETES. Verified in
 * MultiplatformBleAdapter 0.2.0 (BleModule.swift safeConnectToDevice): a new
 * connectToDevice for a peripheral SUBSCRIBES first - which calls
 * centralManager.connect - and only then replaces the previous request in
 * connectingPeripherals, whose disposal calls cancelPeripheralConnection on the
 * same CBPeripheral. So the old request rejects ("cancelled") AND the new one is
 * cancelled at the CoreBluetooth level a moment after it was issued: it waits
 * for a didConnect that never arrives - for ever without a timeout, or until its
 * 12 s timeout with one ("Operation timed out"). Every connect here therefore
 * JOINS a request already in flight for that peripheral instead of issuing a
 * second - the standing one, or a timed one from an attempt that was given up
 * on (the "tap Connect several times" case of 2026-10-29 had exactly this shape).
 *
 * ⚠️ A STANDING REQUEST IS NEVER CANCELLED BY THE ATTEMPTS THAT JOIN IT. A
 * foreground connect, the reconnect loop, the geofence hook: each waits on it
 * for its own 12 s and reports a timeout, but the request stays open. release()
 * is the only cancel the transport makes, and it leaves a standing request
 * alone unless the OS actually holds a link (which a request cannot be waiting
 * for). setStanding() without that peripheral is the one deliberate way to
 * drop it.
 *
 * ⚠️ iOS ONLY. On Android a connect with no timeout is a direct connect that
 * the stack fails after ~30 s (status 133), no process is relaunched for it,
 * and ble-plx ignores the restore identifier; Android keeps today's behaviour
 * exactly (a timed connect per attempt). setStanding is a no-op there.
 *
 * ⚠️ A FORCE-QUIT ENDS IT. iOS honours a user's swipe-away: it drops the
 * preserved state and will not relaunch the app for Bluetooth until the user
 * opens it again. Nothing an app does changes that, and nothing here tries.
 */

import { Platform } from 'react-native';
import type { BleManagerOptions, BleRestoredState, Device, Subscription } from 'react-native-ble-plx';
import { GATT } from './contract';

/** CoreBluetooth's restore identifier for the app's one central manager. Never change it: iOS keys preserved state by it. */
export const RESTORE_STATE_ID = 'batterybuddy.central';

/** How a link the app did not open itself came to exist. */
export type LinkOffer = 'watch' | 'restored';

/** The subset of BleManager this module uses - so a test can stand in for iOS. */
export interface WatchManager {
  connectToDevice(id: string, options?: { timeout?: number } | null): Promise<Device>;
  cancelDeviceConnection(id: string): Promise<unknown>;
  isDeviceConnected(id: string): Promise<boolean>;
  state(): Promise<string>;
  onStateChange(listener: (state: string) => void, emitCurrentState?: boolean): Subscription;
  onDeviceDisconnected(id: string, listener: (error: unknown, device: unknown) => void): Subscription;
  startDeviceScan?(uuids: string[] | null, options: { allowDuplicates?: boolean } | null,
    listener: (error: unknown, device: { id: string; name?: string | null; localName?: string | null } | null) => void): unknown;
  stopDeviceScan?(): unknown;
}

/** A request issued to the native adapter, and who is waiting on it. */
interface Native {
  id: string;
  /** The standing request: no timeout, kept until the board comes in range. */
  standing: boolean;
  promise: Promise<Device>;
  joiners: number;
  issuedAtMs: number;
  /** bleWatch closed it on purpose: its rejection is not a reason to re-open it. */
  closed?: boolean;
}

const natives = new Map<string, Native>();
/**
 * Peripherals iOS restored at this launch. ⚠️ THE ADAPTER PUTS EVERY ONE IN
 * connectedPeripherals, PENDING ONES INCLUDED (BleModule.swift:178-179), so a
 * cancelDeviceConnection of one takes the CONNECTED branch (:466-482): it
 * cancels natively and leaves the JS request undisposed in
 * connectingPeripherals. The next connect for that peripheral issues its
 * CoreBluetooth connect and then replaces - disposes - that orphan, whose
 * disposal cancels the new request natively: bleWatch would believe a request
 * open that iOS does not have, and the car would never be reached (ship-gate
 * review R1). So a restored peripheral is never cancelled: it is closed by
 * REPLACEMENT (flush), which disposes whatever the adapter holds for it.
 */
const restoredIds = new Set<string>();
/** Replacements in flight: nothing is issued for that peripheral until one has finished. */
const flushing = new Map<string, Promise<void>>();
/** Peripherals whose next connect must re-issue the request rather than join it (a user's tap). */
const reissue = new Set<string>();
/** Links the OS holds that no transport opened: a completed standing request, or a restored peripheral. */
const offers = new Map<string, { origin: LinkOffer; atMs: number; sub: Subscription | null }>();
/** The peripherals the app wants a standing request to, in the store's order. */
let wanted: string[] = [];
const isWanted = (id: string) => wanted.includes(id);
let readyListener: ((id: string, origin: LinkOffer) => void) | null = null;
let source: (() => WatchManager | null) | null = null;
/** Per peripheral: standing requests that failed within FAST_FAIL_MS of being issued, in a row (an unknown peripheral). */
const fastFailures = new Map<string, number>();
const rearmTimers = new Map<string, ReturnType<typeof setTimeout>>();
let poweredSub: Subscription | null = null;
/** Attempts waiting on a standing request (and on which peripheral's), so their wait can be cut short (yieldWaits). */
const waiters = new Map<(e: Error) => void, string>();

/** A request that fails this soon was refused, not waited out. */
const FAST_FAIL_MS = 2_000;
/** After this many refusals in a row the request is not re-issued until something asks again (setStanding, PoweredOn). */
const FAST_FAIL_LIMIT = 3;
/** The message every timed-out wait carries: the adapter's own wording, so link_events reads the same either way. */
export const TIMED_OUT = 'Operation timed out';

export function standingSupported(): boolean { return Platform.OS === 'ios'; }

let existingSource: (() => WatchManager | null) | null = null;

/**
 * bleTransport owns the shared manager; it hands over a getter that creates
 * it and one that does not. ⚠️ CREATING IT IS WHAT ASKS iOS FOR BLUETOOTH
 * (bleTransport.ts, E41): a brand-new install, or an app signed out behind the
 * login screen, must never be the one to do it. Only a standing request - for
 * a board this phone has connected to, so Bluetooth was already allowed - may
 * create it; stopping things (a scan, a request) uses the other getter.
 */
export function setManagerSource(fn: (() => WatchManager | null) | null, existing?: (() => WatchManager | null) | null): void {
  source = fn;
  existingSource = existing ?? null;
}

function manager(): WatchManager | null {
  try { return source?.() ?? null; } catch { return null; }
}

/** The shared manager only if it already exists: never creates one (see setManagerSource). */
function existingManager(): WatchManager | null {
  try { return existingSource?.() ?? null; } catch { return null; }
}

/** The options the shared BleManager is created with: restoration on iOS, nothing on Android (unchanged). */
export function managerOptions(): BleManagerOptions {
  if (!standingSupported()) return {};
  return { restoreStateIdentifier: RESTORE_STATE_ID, restoreStateFunction: noteRestored };
}

/**
 * iOS relaunched the app with peripherals its central was connected to, or
 * connecting to, when the system terminated it (CBCentralManagerRestoredState-
 * PeripheralsKey holds both). Each becomes an offer; the transport adopts one
 * only once the OS says it is connected AND it delivers a reading.
 */
export function noteRestored(state: BleRestoredState | null): void {
  if (!state) return;                      // a first launch: nothing was preserved
  for (const d of state.connectedPeripherals ?? []) {
    if (!d?.id) continue;
    restoredIds.add(d.id);
  }
  // ⚠️ ONLY THE ONES iOS SAYS ARE CONNECTED ARE OFFERED (review R2). The list
  // holds pending requests too, in an order CoreBluetooth does not document;
  // offering an absent car first sent the store into a 12 s wait on it while
  // iOS's ~10 s background window ran out for the car that woke the app. A
  // pending one is the standing request's to complete.
  const m = manager();
  for (const d of state.connectedPeripherals ?? []) {
    if (!d?.id) continue;
    const id = d.id;
    void (m ? held(m, id) : Promise.resolve(false)).then((up) => { if (up) offer(id, 'restored'); });
  }
}

function offer(id: string, origin: LinkOffer): void {
  const prev = offers.get(id);
  prev?.sub?.remove();
  let sub: Subscription | null = null;
  const m = manager();
  if (m && typeof m.onDeviceDisconnected === 'function') {
    try {
      // An offered link that drops before anyone adopts it is no longer an offer; the standing request goes back up.
      sub = m.onDeviceDisconnected(id, () => {
        const cur = offers.get(id);
        if (!cur || cur.sub !== sub) return;
        sub?.remove();
        offers.delete(id);
        armSoon(id);
      });
    } catch { sub = null; }
  }
  offers.set(id, { origin, atMs: Date.now(), sub });
  emit(id, origin);
}

function emit(id: string, origin: LinkOffer): void {
  if (!readyListener) return;            // kept: onLinkReady drains it
  const l = readyListener;
  // Never inside the adapter's callback stack.
  Promise.resolve().then(() => l(id, origin)).catch(() => { /* the store reports its own failures */ });
}

/**
 * The store's handler for a link the OS opened without a transport asking: a
 * standing request that completed with nobody waiting, or a restored
 * peripheral. Offers made before the handler existed (restoration fires as the
 * manager is created) are handed over now.
 */
export function onLinkReady(fn: ((id: string, origin: LinkOffer) => void) | null): void {
  // Drained once, for a NEW handler: the store calls this on every reconcile, and re-emitting every standing
  // offer each time would hide which path is meant to deal with one (the install releases a second board's).
  const fresh = fn !== readyListener;
  readyListener = fn;
  if (fn && fresh) for (const [id, o] of offers) emit(id, o.origin);
}

/** The offer standing for this peripheral, if any. */
export function offerFor(id: string): LinkOffer | null { return offers.get(id)?.origin ?? null; }

/** The transport took the offered link over (or found it gone): it is no longer offered. */
export function takeOffer(id: string): LinkOffer | null {
  const o = offers.get(id);
  if (!o) return null;
  o.sub?.remove();
  offers.delete(id);
  return o.origin;
}

/** Every offered peripheral, for the store to release the ones it will not use. */
export function offeredIds(): string[] { return [...offers.keys()]; }

/** Is a standing request open (issued, not yet completed) for this peripheral? */
export function standingOpenFor(id: string): boolean { return natives.get(id)?.standing === true; }

/** The peripherals standing requests are wanted for, whether or not each is open right now. */
export function standingTargets(): string[] { return [...wanted]; }

function issue(m: WatchManager, id: string, standing: boolean, timeoutMs?: number): Native {
  const promise = m.connectToDevice(id, standing ? undefined : { timeout: timeoutMs });
  const n: Native = { id, standing, promise, joiners: 0, issuedAtMs: Date.now() };
  natives.set(id, n);
  promise.then(
    () => {
      if (natives.get(id) === n) natives.delete(id);
      if (!n.standing) return;
      fastFailures.delete(id);
      // Somebody waiting on it (an attempt that joined) gets the Device directly. Otherwise iOS completed it while
      // nobody was asking - in the background, which is the point - and the store adopts it.
      if (n.joiners === 0) offer(id, 'watch');
    },
    (e: unknown) => {
      if (natives.get(id) === n) natives.delete(id);
      if (n.standing) onStandingRejected(n, e);
    },
  );
  return n;
}

async function join(n: Native, boundMs: number): Promise<Device> {
  n.joiners++;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let yieldTo: ((e: Error) => void) | null = null;
  try {
    // A timed request is bounded by the adapter (its own `timeout`); only a standing one needs a bound here - and
    // only a wait on a standing one can be cut short for a user's connect (yieldWaits).
    const dev = !n.standing ? await n.promise : await Promise.race([
      n.promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(TIMED_OUT)), boundMs);
        yieldTo = reject;
        waiters.set(reject, n.id);
      }),
    ]);
    // The attempt owns this link now: whatever offer stood for the peripheral (a request that completed a moment
    // before this one joined) is spent.
    takeOffer(n.id);
    return dev;
  } finally {
    if (timer) clearTimeout(timer);
    if (yieldTo) waiters.delete(yieldTo);
    n.joiners--;
    // A standing request nobody wants any more (the set changed while this attempt waited on it) is closed now.
    if (n.standing && n.joiners === 0 && !isWanted(n.id) && natives.get(n.id) === n) closeStanding(n);
  }
}

/**
 * Every attempt merely WAITING on a standing request (other than `except`'s)
 * gives up now, with `reason`, so what matters more runs next in the store's
 * queue instead of after their 12 s: a connection the user asked for, or a
 * board that has just come in range. The requests themselves stay open.
 */
export function yieldWaits(reason = 'Gave way to a connection the user asked for', except?: string): void {
  const err = new Error(reason);
  for (const [w, id] of [...waiters]) {
    if (id === except) continue;
    waiters.delete(w);
    w(err);
  }
}

/**
 * The transport's connect. Joins whatever request is in flight for this
 * peripheral; otherwise opens the standing request when this is the standing
 * target, else a timed request exactly as before E43. Rejects with
 * "Operation timed out" after `boundMs` when waiting on a standing request -
 * which stays open.
 */
export async function connect(m: WatchManager, id: string, boundMs: number): Promise<Device> {
  // Android: exactly as before E43 - one timed connect per attempt (its adapter's replace semantics differ).
  if (!standingSupported()) return m.connectToDevice(id, { timeout: boundMs });
  const f = flushing.get(id);
  if (f) await f;
  // ⚠️ A USER'S TAP NEVER JOINS A REQUEST bleWatch MERELY BELIEVES IS OPEN
  // (review R1). Nothing can see a CoreBluetooth request from here; one killed
  // natively behind bleWatch's back looks exactly like a car out of range. So
  // the user's connect replaces whatever the adapter holds for the peripheral
  // and issues a fresh request.
  const userAsked = reissue.delete(id);
  if (userAsked) {
    const old = natives.get(id);
    if (old?.standing || restoredIds.has(id)) {
      if (old) { old.closed = true; natives.delete(id); }
      await flush(m, id);
    }
  }
  // An automatic attempt does not start a 12 s wait on a board that is not here while the OS already holds an
  // offered link to another one: that board is here, and the store's next attempt adopts it. (yieldWaits covers
  // an attempt already waiting; this covers one that reaches its wait a moment after the offer.)
  if (!userAsked && natives.get(id)?.standing && [...offers.keys()].some((o) => o !== id)) {
    throw new Error('Gave way to a monitor that came in range');
  }
  let n = natives.get(id);
  if (!n && isWanted(id)) {
    const t = rearmTimers.get(id);
    if (t) { clearTimeout(t); rearmTimers.delete(id); }
    n = issue(m, id, true);
  }
  if (!n) n = issue(m, id, false, boundMs);
  return join(n, boundMs);
}

async function held(m: WatchManager, id: string): Promise<boolean> {
  try { return (await m.isDeviceConnected(id)) === true; } catch { return false; }
}

/**
 * The transport's cancel: tear down a link, or a timed request, for this
 * peripheral. A standing request with no link behind it is left open - the
 * thing it waits for is the board coming back, and every drop, timeout and
 * failure path calls this.
 */
export async function release(m: WatchManager, id: string): Promise<void> {
  if (!standingSupported()) { await m.cancelDeviceConnection(id); return; }
  const n = natives.get(id);
  const up = await held(m, id);
  if (n?.standing && isWanted(id) && !up) return;
  takeOffer(id);
  // A restored peripheral with no link: replaced, never cancelled (the cancel would orphan its request).
  if (!up && restoredIds.has(id)) { await flush(m, id); return; }
  await m.cancelDeviceConnection(id);
}

/**
 * Close whatever the adapter holds for a peripheral that has no link, by
 * REPLACEMENT: a connect with a 1 ms timeout. Its subscription replaces - and
 * so disposes - the previous one, orphan included (DisposableMap.replace-
 * Disposable), whose disposal cancels the CoreBluetooth request; it then times
 * out at once, and its own error path (onPeripheralDisconnected) takes the
 * peripheral out of connectedPeripherals and its disposal out of
 * connectingPeripherals. Nothing is left: no request, no orphan, no restored
 * entry. A peripheral that IS connected completes it at once, untouched.
 */
function flush(m: WatchManager, id: string): Promise<void> {
  const prev = flushing.get(id);
  if (prev) return prev;
  let linked = false;
  const p = m.connectToDevice(id, { timeout: 1 })
    .then(() => { linked = true; }, () => undefined)
    .finally(() => {
      flushing.delete(id);
      restoredIds.delete(id);
      // ⚠️ THE 1 ms WINDOW (review T3). With no previous request to dispose,
      // a board right there can complete the replacement before it times
      // out: a link nobody asked for. Wanted, it is offered; not wanted, it is
      // let go (a connected link: the plain cancel is the right one now).
      if (!linked) return;
      if (isWanted(id)) { if (!offers.has(id) && !natives.has(id)) offer(id, 'watch'); }
      else m.cancelDeviceConnection(id).catch(() => { /* gone */ });
    });
  flushing.set(id, p);
  return p;
}

function closeStanding(n: Native): void {
  n.closed = true;
  if (natives.get(n.id) === n) natives.delete(n.id);
  const m = manager();
  if (!m) return;
  if (restoredIds.has(n.id)) { void flush(m, n.id); return; }
  m.cancelDeviceConnection(n.id).catch(() => { /* nothing was pending */ });
}

/** The user asked for this peripheral: its next connect re-issues the request instead of joining it. */
export function reissueNext(id: string): void {
  if (standingSupported()) reissue.add(id);
}

/**
 * The peripherals the app wants standing requests to (the store orders and
 * caps the list). Requests to peripherals no longer listed are cancelled;
 * listed ones not open are opened. Idempotent; the store calls it whenever the
 * answer may have changed. [] suspends them all (a live link, a user session).
 */
export function setStanding(ids: readonly string[]): void {
  if (!standingSupported()) return;
  const next = [...new Set(ids)];
  const dropped = wanted.filter((id) => !next.includes(id));
  wanted = next;
  for (const id of dropped) {
    fastFailures.delete(id);
    const t = rearmTimers.get(id);
    if (t) { clearTimeout(t); rearmTimers.delete(id); }
    const n = natives.get(id);
    if (n?.standing && n.joiners === 0) closeStanding(n);
  }
  for (const id of wanted) arm(id);
}

const arming = new Set<string>();

/**
 * Open the standing request for `id` if it should be open and is not.
 * Asynchronous: it asks the radio first.
 *
 * ⚠️ ONLY WITH THE RADIO ON. RxBluetoothKit refuses a connect outside
 * PoweredOn at once (BluetoothError(state:) covers unknown, resetting, off,
 * unauthorized), and a manager created by a background relaunch starts in
 * Unknown - a request issued then is refused, not kept. So it waits for
 * PoweredOn and issues then.
 *
 * ⚠️ AND NOT OVER A LINK THE OS ALREADY HOLDS. A connect for a connected
 * peripheral completes at once, and the result would be offered as if the
 * board had just come in range - while an attempt is already adopting or
 * using that very link.
 */
function arm(id: string): void {
  if (!isWanted(id) || arming.has(id)) return;
  const f = flushing.get(id);
  if (f) { f.then(() => armSoon(id)); return; }   // a replacement first; then the request
  if (natives.get(id)?.standing) return;               // already open
  if (offers.has(id)) return;                          // the OS holds a link for it, waiting to be adopted
  if ((fastFailures.get(id) ?? 0) >= FAST_FAIL_LIMIT) return;
  const pending = natives.get(id);
  if (pending) {
    // A timed request from an attempt is in flight: never a second native connect for one peripheral.
    pending.promise.then(() => armSoon(id), () => armSoon(id));
    return;
  }
  const m = manager();
  if (!m) return;
  arming.add(id);
  void (async () => {
    try {
      const st = await m.state();
      if (st !== 'PoweredOn') { armWhenPoweredOn(m); return; }
      if (await held(m, id)) {
        // ⚠️ HELD BY THE OS AND OWNED BY NOBODY: OFFER IT (review T3). A
        // restored request that completes between noteRestored (which offers
        // only what is connected at that moment) and here would otherwise sit
        // connected with no transport - holding the board's only central slot
        // and recording nothing. An attempt using the link owns a native
        // request or an offer, and a replacement in flight owns it too.
        if (isWanted(id) && !offers.has(id) && !natives.has(id) && !flushing.has(id)) {
          offer(id, restoredIds.has(id) ? 'restored' : 'watch');
        }
        return;
      }
      if (!isWanted(id) || natives.has(id) || offers.has(id) || flushing.has(id)) return;
      issue(m, id, true);
    } catch { /* the manager refused outright; the next setStanding tries again */ } finally {
      arming.delete(id);
    }
  })();
}

function armSoon(id?: string): void {
  Promise.resolve().then(() => { for (const w of id ? [id] : wanted) arm(w); }).catch(() => { /* best effort */ });
}

function armWhenPoweredOn(m: WatchManager): void {
  poweredSub?.remove();
  poweredSub = m.onStateChange((st) => {
    if (st !== 'PoweredOn') return;
    poweredSub?.remove(); poweredSub = null;
    fastFailures.clear();
    armSoon();
  }, false);
}

function onStandingRejected(n: Native, e: unknown): void {
  if (n.closed || !isWanted(n.id)) return;
  // A cancellation is somebody else's cancel landing on the request, not the adapter refusing it: straight back up.
  const cancelled = (e as { errorCode?: number } | null)?.errorCode === 2 || /cancel/i.test(String((e as Error)?.message ?? ''));
  const fails = !cancelled && Date.now() - n.issuedAtMs < FAST_FAIL_MS ? (fastFailures.get(n.id) ?? 0) + 1 : 0;
  if (fails) fastFailures.set(n.id, fails); else fastFailures.delete(n.id);
  // One the adapter refuses at once (an unknown peripheral) is retried after a pause, and not after
  // FAST_FAIL_LIMIT in a row - until the radio comes back on, or the store asks again.
  if (fails === 0) { armSoon(n.id); return; }
  if (fails >= FAST_FAIL_LIMIT) {
    const m = manager();
    if (m) armWhenPoweredOn(m);
    return;
  }
  const prev = rearmTimers.get(n.id);
  if (prev) clearTimeout(prev);
  rearmTimers.set(n.id, setTimeout(() => { rearmTimers.delete(n.id); arm(n.id); }, FAST_FAIL_MS * fails));
}

/* ---- discovery: boards this phone has no CoreBluetooth id for ----------- *
 * ⚠️ A STANDING REQUEST NEEDS THE PERIPHERAL'S ID, AND iOS ISSUES IT PER PHONE.
 * A household phone that has never connected to a car's board cannot wait for
 * it - pullEverything deliberately does not restore another phone's id. So
 * while some account car is uncovered (no id here, or past STANDING_CAP), the
 * store keeps a scan for the BatteryBuddy service running. Filtered by
 * service, a scan runs in the background (bluetooth-central) and iOS preserves
 * it across termination like a request. ble-plx has one scan per manager, so
 * a screen's scan (BleScanner, /connect) replaces this one; BleScanner tells
 * this module, and it resumes when that scan stops. */
type Found = (d: { id: string; name: string | null }) => void;
let discoveryFn: Found | null = null;
let discoveryActive = false;
let foreignScan = false;
/**
 * A scan iOS preserved from an earlier process has been stopped in this one.
 * ⚠️ stopDeviceScan() ALONE CANNOT DO IT: the adapter's stopDeviceScan only
 * disposes THIS process's scan subscription (BleModule.swift: scanDisposable),
 * and only that disposal calls centralManager.stopScan() (RxBluetoothKit
 * scanForPeripherals, when PoweredOn). A preserved scan has no subscription
 * here. So it is stopped the one way the adapter offers: start a scan, stop it.
 */
let strayScanStopped = false;

/** Keep the discovery scan running with this handler, or stop it (null). iOS only. */
export function setDiscovery(fn: Found | null): void {
  if (!standingSupported()) return;
  discoveryFn = fn;
  // Never the one to create the manager: no manager, no scan of this process to start or stop. (One created
  // later - E41's ask, a standing request - gets the next call.)
  const m = existingManager();
  if (!m || typeof m.startDeviceScan !== 'function') return;
  if (!fn) {
    if (discoveryActive && !foreignScan) { try { m.stopDeviceScan?.(); } catch { /* gone */ } strayScanStopped = true; }
    discoveryActive = false;
    if (!strayScanStopped && !foreignScan) stopStrayScan(m);
    return;
  }
  if (discoveryActive || foreignScan) return;
  strayScanStopped = true;          // a scan of ours replaces whatever iOS preserved, and stopping ours stops it
  try {
    m.startDeviceScan([GATT.SERVICE], { allowDuplicates: false }, (err, d) => {
      if (err || !d?.id || !discoveryFn) return;
      try { discoveryFn({ id: d.id, name: d.localName ?? d.name ?? null }); } catch { /* the store's own failure */ }
    });
    discoveryActive = true;
  } catch { discoveryActive = false; }
}

/** Once per process, with the radio on and nobody scanning: stop a scan iOS may have preserved (see strayScanStopped). */
function stopStrayScan(m: WatchManager): void {
  void m.state().then((st) => {
    if (st !== 'PoweredOn' || strayScanStopped || discoveryActive || foreignScan || discoveryFn) return;
    strayScanStopped = true;
    try {
      m.startDeviceScan?.([GATT.SERVICE], { allowDuplicates: false }, () => { /* nothing is wanted from it */ });
      m.stopDeviceScan?.();
    } catch { /* the manager refused: nothing was scanning */ }
  }).catch(() => { /* no state: the next call tries again */ });
}

/** A screen's scan started (it replaced the discovery scan) or stopped (stopDeviceScan stopped both). */
export function noteForeignScan(active: boolean): void {
  foreignScan = active;
  discoveryActive = false;
  if (!active && discoveryFn) setDiscovery(discoveryFn);
}

/** Tests only: forget everything, as a new process would. */
export function _resetBleWatchForTests(): void {
  natives.clear();
  for (const o of offers.values()) o.sub?.remove();
  offers.clear();
  wanted = [];
  readyListener = null;
  source = null;
  fastFailures.clear();
  for (const t of rearmTimers.values()) clearTimeout(t);
  rearmTimers.clear();
  poweredSub?.remove();
  poweredSub = null;
  arming.clear();
  waiters.clear();
  restoredIds.clear();
  flushing.clear();
  reissue.clear();
  discoveryFn = null;
  discoveryActive = false;
  foreignScan = false;
  strayScanStopped = false;
}
