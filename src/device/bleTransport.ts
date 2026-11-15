/**
 * BLE transport (react-native-ble-plx).
 *
 * Requires a development build — BLE native modules do not exist in Expo Go, and
 * the iOS Simulator has no Bluetooth radio at all. Use SimTransport there.
 */

import { BleManager, type Device, type Subscription } from 'react-native-ble-plx';
import { Platform } from 'react-native';

import {
  ADV_NAME_PREFIX,
  BulkOp,
  Command,
  GATT,
  PREFERRED_MTU,
  SIZE,
  type CrankEvent,
  type DeviceConfig,
  type DeviceInfo,
  type DeviceStatus,
  type LogSample,
  type Telemetry,
  type WaveformPoint,
  OtaState,
  type RawEstimatorState,
  type WifiLink,
  type WifiScan,
} from './contract';
import {
  base64ToBytes,
  bytesToBase64,
  decodeWifiLink,
  decodeWifiScan,
  decodeBulkFrame,
  decodeConfig,
  decodeCrankEvent,
  decodeDeviceInfo,
  decodeLogSamples,
  decodeStatus,
  decodeTelemetry,
  decodeWaveform,
  encodeBulkRequest,
  encodeCommand,
  encodeConfig,
  decodeOtaStatus,
  argOtaBegin,
  decodeRawState,
} from './codec';
import {
  StateEmitter,
  type ConnectionState,
  type DiscoveredDevice,
  type Scanner,
  type Transport,
  type TransportProgress,
  type WaveformAxis,
} from './transport';
import { sendFirmware, type OtaLink, type SendOptions } from '../domain/otaTransfer';
import { BulkAssembler, BulkRefusedError } from './bulkAssembler';
import { ConsoleAssembler, type ConsoleReplyFlags } from './consoleOut';
import * as watch from './bleWatch';

/** One BleManager for the whole app — constructing more than one is a common
 *  cause of phantom "device not found" errors.
 *
 * ⚠️ E43: CREATED WITH A RESTORE IDENTIFIER (iOS). CoreBluetooth then keeps the
 * app's connection requests and links when the system terminates the app, and
 * relaunches it in the background when one completes; restoreStateFunction
 * hands the peripherals to bleWatch, which offers them to the store. The
 * identifier is a runtime option of ble-plx's createClient - no native change.
 * Android ignores it (and gets no options at all, as before). */
let sharedManager: BleManager | null = null;
export function bleManager(): BleManager {
  if (!sharedManager) sharedManager = new BleManager(watch.managerOptions());
  return sharedManager;
}
watch.setManagerSource(() => bleManager(), () => sharedManager);
/**
 * The shared manager if this process has already made it, else null - WITHOUT making one. Creating it is what asks iOS
 * for Bluetooth, so a screen that only wants to SHOW the setting reads this (lib/permissions.ts, E41).
 */
export function bleManagerIfCreated(): BleManager | null { return sharedManager; }

const BULK_TIMEOUT_MS = 15_000;
/**
 * How long a HISTORY or CRANK-LIST request may wait for its first frame.
 *
 * ⚠️ THE BOARD IS SILENT WHILE IT COUNTS. For BulkOp.Samples the firmware
 * scans the whole log (up to 10,000 rows, 64 per read, one read per slice of a
 * loop pass) to size the transfer BEFORE it sends the Header - so the first
 * frame arrives only after the entire scan. On 0.29.x that was already close
 * to 15 s on a full log (Millennium Falcon timed out intermittently); on
 * 0.30.0, where every 64-row read is a file lookup, open and close in the
 * segmented log, Lukesmobile timed out on 3 of 3 attempts and uploaded no
 * history at all (2026-10-02). Once frames flow, the 15 s stall limit applies
 * as before, so a link that really stopped still fails fast.
 *
 * ⚠️ THE CRANK LIST COUNTS TOO, AND HAD ONLY 15 s (Luke-feedback audit #4).
 * BulkOp.ListCranks walks the crank summaries in flash (up to 512) to size the
 * listing before its Header, the same silent phase - and "Sync failed: Reading
 * crank events timed out" was the report. It gets the same allowance; the
 * between-frame stall limit is unchanged.
 */
const COUNTING_FIRST_FRAME_MS = 60_000;


/**
 * Bound a GATT operation in time, and tear the link down when it expires.
 *
 * ⚠️ ONLY connect() HAD A TIMEOUT, AND NOTHING ELSE DID. `connectToDevice(id,
 * {timeout: 12_000})` is the single deadline in the whole transport - verified
 * against the native adapter rather than assumed: MultiplatformBleAdapter's
 * BleModule.swift applies `.timeout(...)` to the connect observable and to
 * nothing else. discoverAllServicesAndCharacteristicsForDevice and
 * readCharacteristic build their observables with no timeout operator at all.
 * The only thing that ever settles them is a disconnection - and while the
 * ESP32's radio controller keeps the link up, which it does independently of
 * whether the application firmware is answering, no disconnection arrives and
 * the promise never resolves.
 *
 * That is exactly Luke's report: the board's blue LED on, BLE up, the app stuck
 * on "Connecting…" for ever, and a manual power cycle the only way out. The UI
 * has no separate state for it - vehicle/[id].tsx renders 'connecting',
 * 'discovering' and 'scanning' identically - so a hang in discovery is
 * indistinguishable from a slow connect.
 *
 * ⚠️ AND IT MUST CANCEL THE CONNECTION, NOT JUST REJECT. Rejecting alone leaves
 * the OS link open, so the next connect attempt races an already-connected
 * peripheral that the app has forgotten about. The throw is the visible half;
 * the teardown is the half that makes the retry work.
 */
async function withTimeout<T>(
  work: Promise<T>, ms: number, label: string, onExpire?: () => void,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          try { onExpire?.(); } catch { /* teardown is best-effort */ }
          reject(new Error(`${label} timed out after ${ms} ms`));
        }, ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Deadlines per operation.
 *
 * ⚠️ GENEROUS, BECAUSE A FALSE TIMEOUT IS ALSO A BUG. Service discovery on a
 * cold link genuinely takes seconds, and the board can be mid-flash-write when
 * a read arrives. These are set to bound a HANG, not to police latency.
 */
const T = { discover: 15_000, mtu: 6_000, read: 10_000, write: 10_000, overall: 35_000 } as const;

/**
 * The problem log, required lazily: eventLog imports the database, and this
 * module is loaded in environments (tests, Expo Go) where that is not wanted
 * until a failure actually needs recording.
 */
function problemLog(): typeof import('../lib/eventLog') {
  return require('../lib/eventLog') as typeof import('../lib/eventLog');
}

/** How long connectInner will wait for the adapter to report PoweredOn. */
const POWERED_ON_WAIT_MS = 5_000;

/**
 * Wait for the BLE adapter to reach PoweredOn, bounded.
 *
 * ⚠️ connectToDevice HAD NO VERSION OF THIS AT ALL (R1, field data 2026-10-06).
 * A BleManager constructed on a background relaunch - the geofence/location
 * task waking the app, not the user opening it - reports 'Unknown' for a
 * moment while CoreBluetooth/the Android stack finishes initializing.
 * connectInner called connectToDevice immediately into that window, got
 * "BluetoothLE is in unknown state", and autoConnectNearby swallowed it
 * ("the next foreground tries again") - so a drive that starts during a
 * background wake went entirely unlinked, 6 times since 10-03, once losing
 * the NEXT drive too (the geofence that would have armed never got set).
 * BleScanner.start already waits for PoweredOn, because a user-initiated scan
 * can simply wait for the user to turn Bluetooth on; this is bounded instead,
 * because autoConnectNearby already retries on the next foreground/geofence
 * event and connect() has its own 35 s overall deadline (T.overall) - waiting
 * out a radio that is genuinely off, not just initializing, would only burn
 * that budget. PoweredOff/Unsupported/Unauthorized fail immediately rather
 * than waiting the bound, since those are not the transient-at-launch case
 * this exists for.
 */
async function waitForPoweredOn(mgr: BleManager, boundMs = POWERED_ON_WAIT_MS): Promise<void> {
  const fails = (s: string) =>
    s === 'PoweredOff' ? new Error('Bluetooth is turned off')
      : s === 'Unauthorized' ? new Error('Bluetooth permission denied')
      : s === 'Unsupported' ? new Error('Bluetooth is not available on this device')
      : null;

  const state = await mgr.state();
  if (state === 'PoweredOn') return;
  const immediate = fails(state);
  if (immediate) throw immediate;

  await new Promise<void>((resolve, reject) => {
    let sub: Subscription | undefined;
    const timer = setTimeout(() => {
      sub?.remove();
      reject(new Error(`BluetoothLE is in ${state} state`));
    }, boundMs);
    sub = mgr.onStateChange((s) => {
      if (s === 'PoweredOn') {
        clearTimeout(timer); sub?.remove(); resolve();
        return;
      }
      const err = fails(s);
      if (err) { clearTimeout(timer); sub?.remove(); reject(err); }
    }, true);
  });
}

/** How long a connect waits for a cancel to land before going on regardless. */
const CANCEL_SETTLE_MS = 2_000;

/**
 * Wait for `work` to settle, at most `ms`; never throws. A cancel that rejects
 * (nothing was connected) or hangs must not turn into a second failure.
 */
async function settleWithin(work: () => unknown, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.resolve().then(work).catch(() => { /* never connected */ }),
      new Promise<void>((r) => { timer = setTimeout(r, ms); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function osHoldsLink(mgr: BleManager, id: string): Promise<boolean> {
  try { return typeof mgr.isDeviceConnected === 'function' && (await mgr.isDeviceConnected(id)) === true; } catch { return false; }
}

/**
 * If the OS still holds a link to this peripheral, cancel it (bounded) before a
 * fresh connect. A cancel that has not landed by then is NOT connected over -
 * when it lands it would take the new link down with it - so the attempt fails
 * with a reason that says to try again.
 */
async function releaseStaleLink(mgr: BleManager, id: string): Promise<void> {
  if (!(await osHoldsLink(mgr, id))) return;
  await settleWithin(() => mgr.cancelDeviceConnection(id), CANCEL_SETTLE_MS);
  if (await osHoldsLink(mgr, id)) {
    throw new Error('The previous Bluetooth connection to this board is still closing - try again in a moment');
  }
}

/**
 * ⚠️ THE NEWEST ATTEMPT PER PERIPHERAL OWNS ITS LINK. connect()'s overall
 * deadline rejects but cannot stop connectInner, and the store builds a new
 * BleTransport per attempt - so a timed-out attempt that fails later used to
 * cancel by peripheral id the link a NEWER attempt had just made, and the
 * board dropped right after "ready". A superseded attempt now stops at its
 * next step and never cancels, emits or installs anything.
 */
const latestAttempt = new Map<string, number>();
let attemptSeq = 0;
class SupersededError extends Error {
  constructor() { super('superseded by a newer connect'); }
}

/** The connect step's own budget (it was `{timeout: 12_000}` on connectToDevice). */
const CONNECT_MS = 12_000;

/**
 * How long an ADOPTED link has to deliver its first reading (E43).
 *
 * ⚠️ "THE OS SAYS CONNECTED" IS NOT "THE BOARD IS TALKING". The ghost-link fix
 * (2026-10-29) exists because CoreBluetooth can hold a link the board has
 * already lost - a board mid-reset (the ~13 s resets) keeps looking connected
 * until the supervision timeout. A link this app is handed rather than opens -
 * a standing request iOS completed, a peripheral iOS restored at relaunch - is
 * adopted only once services are discovered, the telemetry notify is
 * subscribed AND a frame decodes. The board notifies at 2 Hz, so 5 s is ten
 * frames. A link that fails this is released exactly as the ghost-link fix
 * releases one, and the attempt connects afresh.
 */
export const ADOPT_PROOF_MS = 5_000;
class StaleLinkError extends Error {
  constructor(why: string) { super(`an existing connection to this board gave no readings (${why})`); }
}

/** Where a live link came from: this attempt's own connect, or one the OS already held (E43). */
export type LinkOrigin = 'fresh' | watch.LinkOffer;

export class BleTransport implements Transport {
  readonly kind = 'ble' as const;
  readonly id: string;

  /**
   * The device's contract version, cached from the last readInfo().
   *
   * ⚠️ listCranks PICKS THE RECORD LAYOUT FROM THIS. The crank record grew from
   * 44 to 64 bytes at v2, and decoding a v1 board's blob at 64 would read one
   * and a half records as one - producing numbers that are internally
   * consistent and completely wrong.
   */
  contractVersion: number | null = null;

  private device: Device | null = null;
  private emitter = new StateEmitter();
  private telemetryListeners = new Set<(t: Telemetry) => void>();
  private telemetrySub: Subscription | null = null;
  private consoleListeners = new Set<(text: string, flags: ConsoleReplyFlags) => void>();
  private consoleSub: Subscription | null = null;
  /** One per transport; reset on every (re)connect so a half reply never joins the next. */
  private consoleAsm = new ConsoleAssembler((text, flags) => {
    for (const l of this.consoleListeners) {
      try { l(text, flags); } catch (e) {
        problemLog().logError(e, { category: 'app', severity: 'error', code: 'console.listener_threw',
          message: 'A screen failed while showing a console reply' });
      }
    }
  });
  private bulkSub: Subscription | null = null;
  private disconnectSub: Subscription | null = null;
  private bulkBusy = false;
  /**
   * The xferId of the last transfer this app GAVE UP ON, so the next transfer
   * can recognise its tail. See bulkAssembler.ts for why "the first frame" is
   * not the new transfer's.
   */
  private abandonedXferId: number | null = null;
  /** The xferId of the last transfer that locked a Header - diagnostics only. */
  lastXferId: number | null = null;
  /** Does this board publish RAW_STATE? Cached per connection; null = not asked yet. */
  private hasRawState: boolean | null = null;
  /** Does this board publish WIFI (a wifi16 build)? Cached per connection; null = not asked yet. */
  private hasWifi: boolean | null = null;
  /** Where the live link came from (E43); 'fresh' until an adoption succeeds. */
  linkOrigin: LinkOrigin = 'fresh';
  /** Telemetry frames decoded on this connection - the adoption proof reads it. */
  private framesThisLink = 0;
  private onFrameForProof: (() => void) | null = null;
  /** Set while an adopted link is on trial: a drop then fails the trial quietly instead of reporting a disconnect. */
  private onDropDuringProof: (() => void) | null = null;

  constructor(peripheralId: string) {
    this.id = peripheralId;
  }

  get state(): ConnectionState { return this.emitter.value; }
  onConnectionChange(cb: (s: ConnectionState) => void) { return this.emitter.subscribe(cb); }

  async connect(): Promise<void> {
    // ⚠️ AN OVERALL DEADLINE ON TOP OF THE PER-STEP ONES. Each step is bounded
    // below, but connect + MTU + discovery + startTelemetry can each sit just
    // inside its own budget and still add up to a minute of "Connecting…".
    // The user's question is "is this going to work", and that is answered by
    // the total, not by any one step.
    const gen = ++attemptSeq;
    latestAttempt.set(this.id, gen);
    // E43: through watch.release, which leaves a standing request open (it has no link behind it to tear down).
    return withTimeout(this.connectInner(gen), T.overall, 'connect',
      () => { if (latestAttempt.get(this.id) !== gen) return; this.releaseQuietly(); });
  }

  /** watch.release, fire and forget: an onExpire cannot await. */
  private releaseQuietly(): void {
    try { watch.release(bleManager(), this.id).catch(() => { /* gone */ }); } catch { /* manager gone */ }
  }

  private async connectInner(gen: number): Promise<void> {
    const mgr = bleManager();
    const live = () => latestAttempt.get(this.id) === gen;
    const stillLive = () => { if (!live()) throw new SupersededError(); };
    try {
      this.emitter.set({ phase: 'connecting' });
      this.linkOrigin = 'fresh';
      await waitForPoweredOn(mgr);
      // E43: a link the OS already holds FOR this app - a standing request it
      // completed, a peripheral it restored - is taken over if it proves live.
      if (await this.adopt(mgr, gen)) {
        stillLive();
        this.emitter.set({ phase: 'ready' });
        return;
      }
      stillLive();
      // ⚠️ A LINK THE OS STILL HOLDS IS RELEASED FIRST (Chris, 2026-10-29: "tap
      // connect repeatedly before it holds"). A previous attempt that timed out,
      // or one whose cancel had not landed yet, can leave CoreBluetooth
      // connected to this peripheral with no transport owning it; the next
      // connectToDevice then fails or races that ghost, and only the attempt
      // AFTER the failure's own cancel holds. (E43: an OFFERED link took the
      // branch above and, if it failed its proof, was released the same way.)
      await releaseStaleLink(mgr, this.id);
      stillLive();
      // E43: joins a request already in flight for this peripheral - the
      // standing one, or a timed one an earlier attempt gave up on - rather
      // than issuing a second, which the adapter would cancel along with the
      // first (bleWatch.ts). A standing request outlives this attempt's 12 s.
      const dev = await watch.connect(mgr, this.id, CONNECT_MS);
      stillLive();
      await this.openLink(dev, live, stillLive);
      stillLive();
      this.emitter.set({ phase: 'ready' });
    } catch (e: any) {
      // ⚠️ RELEASE THE LINK FIRST, THEN SAY SO, as dropLink and every
      // withTimeout onExpire do (APP-01(e)). This only emitted and rethrew:
      // a failure after connectToDevice left the OS link up, the disconnect
      // listener attached and `device` set, so the store's drop handler -
      // which runs on this very phase - released a transport whose
      // peripheral was still connected, and the next attempt raced it.
      this.teardownSubscriptions();
      this.device = null;
      // Superseded: the link belongs to the newer attempt. Touch nothing.
      if (!live()) throw e;
      // It returns a promise that REJECTS when connectToDevice itself failed
      // (nothing to cancel); that is the expected case, not a fault.
      // Awaited (bounded), so a retry tapped the moment the error shows starts
      // on a released link instead of racing this cancel. E43: watch.release
      // leaves a standing request open - there is no link behind it.
      await settleWithin(() => watch.release(mgr, this.id), CANCEL_SETTLE_MS);
      this.emitter.set({ phase: 'error', message: e?.message ?? String(e), recoverable: true });
      throw e;
    }
  }

  /**
   * Discovery, the disconnect listener, telemetry and the console - the part
   * of a connect that is the same whether this attempt opened the link or
   * adopted one.
   */
  private async openLink(dev0: Device, live: () => boolean, stillLive: () => void): Promise<void> {
    let dev = dev0;
    this.emitter.set({ phase: 'discovering' });
    // The telemetry frame is 28 bytes, which does not fit the 23-byte default
    // MTU. iOS negotiates on its own; Android must be asked explicitly.
    if (Platform.OS === 'android') {
      try {
        dev = await withTimeout(dev.requestMTU(PREFERRED_MTU), T.mtu, 'requestMTU');
      } catch { /* falls back to negotiated - a slow or refused MTU is survivable */ }
    }
    dev = await withTimeout(
      dev.discoverAllServicesAndCharacteristics(), T.discover, 'service discovery',
      () => { if (!live()) return; this.releaseQuietly(); });
    stillLive();
    this.device = dev;

    this.hasRawState = null;
    // A reflash between connections can add or remove the WIFI
    // characteristic (the wifi16 build goes on over USB), so it is asked again.
    this.hasWifi = null;
    this.framesThisLink = 0;
    this.disconnectSub = dev.onDisconnected((err) => {
      this.teardownSubscriptions();
      // An adopted link on trial that drops is a stale link, not a disconnect to report: adopt() falls back to a
      // fresh connect, and a 'disconnected' here would fail the whole attempt in the store (droppedEarly).
      if (this.onDropDuringProof) { this.onDropDuringProof(); return; }
      // The message is a breadcrumb for link_events and for a human reading
      // it later; nothing branches on it. The stack's errorCode travels
      // beside it as `code` so the recorded reason says WHICH failure the
      // radio reported rather than a paraphrase (appA:APP-02 item 5).
      this.emitter.set(
        err
          ? {
              phase: 'error',
              message: `ble-error ${err.errorCode}${err.reason ? ' ' + err.reason : ''}: ${err.message}`,
              recoverable: true,
              code: err.errorCode,
            }
          : { phase: 'disconnected' }
      );
    });

    await this.startTelemetry();
    await this.startConsoleOut();
  }

  /**
   * Take over a link the OS already holds for this app (E43), or say there is
   * none to take. True only when the link is proven live; a stale one is
   * released - bounded, and confirmed gone - before returning false, so the
   * fresh connect that follows never races it.
   */
  private async adopt(mgr: BleManager, gen: number): Promise<boolean> {
    const live = () => latestAttempt.get(this.id) === gen;
    const stillLive = () => { if (!live()) throw new SupersededError(); };
    const origin = watch.offerFor(this.id);
    if (!origin) return false;
    if (!(await osHoldsLink(mgr, this.id))) {
      // Offered, but gone by now (it dropped, or it was only ever a pending connect): not a link to adopt.
      watch.takeOffer(this.id);
      return false;
    }
    stillLive();
    watch.takeOffer(this.id);
    let dev: Device | undefined;
    try { dev = (await mgr.devices([this.id]))[0]; } catch { dev = undefined; }
    stillLive();
    // ⚠️ THE WHOLE TRIAL, NOT ONLY ITS LAST STEP, TREATS A DROP AS "STALE".
    // A dead board's link usually dies during discovery (the supervision
    // timeout, or discovery's own deadline cancelling it); reported as a
    // disconnect, it would fail this whole attempt in the store
    // (droppedEarly) instead of falling back to a fresh connect.
    let over = false;
    let failTrial!: (e: Error) => void;
    const dropped = new Promise<never>((_, reject) => { failTrial = reject; });
    dropped.catch(() => { /* raced below */ });
    this.onDropDuringProof = () => failTrial(new StaleLinkError('it dropped'));
    const trialLive = () => { stillLive(); if (over) throw new StaleLinkError('the trial ended'); };
    try {
      if (!dev) throw new StaleLinkError('the OS did not return the peripheral');
      const d = dev;
      await Promise.race([
        (async () => {
          await this.openLink(d, () => live() && !over, trialLive);
          trialLive();
          await this.proveLive(ADOPT_PROOF_MS);
        })(),
        dropped,
      ]);
      stillLive();
      this.linkOrigin = origin;
      return true;
    } catch (e) {
      over = true;
      if (e instanceof SupersededError || !live()) throw e;
      // Released exactly as releaseStaleLink and the failure path release a link: listeners off, a bounded cancel,
      // and a link that has not gone by then is not connected over.
      this.onDropDuringProof = null;
      this.onFrameForProof = null;
      this.teardownSubscriptions();
      this.device = null;
      await settleWithin(() => mgr.cancelDeviceConnection(this.id), CANCEL_SETTLE_MS);
      try {
        problemLog().logEvent({ category: 'trip', severity: 'warning', code: 'trip.link_stale',
          message: 'A connection the phone already held to the monitor gave no readings, so the app reconnected afresh',
          detail: `origin=${origin} ${e instanceof Error ? e.message : String(e)}`, windowMs: 6 * 3600_000 });
      } catch { /* nowhere to write it */ }
      if (await osHoldsLink(mgr, this.id)) {
        throw new Error('The previous Bluetooth connection to this board is still closing - try again in a moment');
      }
      this.emitter.set({ phase: 'connecting' });
      return false;
    } finally {
      over = true;
      this.onDropDuringProof = null;
      this.onFrameForProof = null;
    }
  }

  /** Resolve on this link's first decoded telemetry frame; reject after `ms`. */
  private proveLive(ms: number): Promise<void> {
    if (this.framesThisLink > 0) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.onFrameForProof = null;
        reject(new StaleLinkError(`no reading within ${ms / 1000} s`));
      }, ms);
      this.onFrameForProof = () => { clearTimeout(timer); this.onFrameForProof = null; resolve(); };
    });
  }

  async disconnect(): Promise<void> {
    this.teardownSubscriptions();
    // E43: watch.release, so the link goes and a standing request (which has no link) does not.
    try { if (this.device) await watch.release(bleManager(), this.id); } catch { /* already gone */ }
    this.device = null;
    this.emitter.set({ phase: 'disconnected' });
  }

  private teardownSubscriptions() {
    this.telemetrySub?.remove(); this.telemetrySub = null;
    this.consoleSub?.remove(); this.consoleSub = null;
    this.consoleAsm.reset();
    this.bulkSub?.remove(); this.bulkSub = null;
    this.disconnectSub?.remove(); this.disconnectSub = null;
  }

  private requireDevice(): Device {
    if (!this.device) throw new Error('Not connected');
    return this.device;
  }

  /* ----------------------------- telemetry ---------------------------- */

  private async startTelemetry() {
    const dev = this.requireDevice();
    this.telemetrySub = dev.monitorCharacteristicForService(
      GATT.SERVICE, GATT.TELEMETRY,
      (err, ch) => {
        if (err || !ch?.value) return;
        let t: Telemetry;
        try {
          t = decodeTelemetry(base64ToBytes(ch.value));
        } catch (e) {
          // A malformed frame is not worth tearing the connection down for.
          // ⚠️ BUT IT IS RECORDED: dropped silently, a contract mismatch looked
          // exactly like a stale reading (register C4). The log rate-limits a
          // repeating code to one row a minute, so 2 Hz cannot flood it.
          problemLog().logError(e, { category: 'connection', severity: 'warning',
            code: 'telemetry.decode_failed', message: 'A live reading from the board could not be decoded' });
          return;
        }
        // A decoded frame is the proof an adopted link is live (E43).
        this.framesThisLink++;
        this.onFrameForProof?.();
        // ⚠️ A LISTENER THAT THROWS IS AN APP BUG, NOT A BAD FRAME, and the old
        // single try swallowed both as the same thing. Each listener is
        // isolated so one broken screen cannot stop the others updating.
        for (const l of this.telemetryListeners) {
          try { l(t); } catch (e) {
            problemLog().logError(e, { category: 'app', severity: 'error', code: 'telemetry.listener_threw',
              message: 'A screen failed while showing a live reading' });
          }
        }
      }
    );
  }

  subscribeTelemetry(onSample: (t: Telemetry) => void): () => void {
    this.telemetryListeners.add(onSample);
    return () => { this.telemetryListeners.delete(onSample); };
  }

  /* --------------------------- remote console --------------------------- */

  /**
   * CHR_CONSOLE_OUT (firmware 0.36.0): monitored like telemetry, frames fed to
   * the assembler, whole replies fanned out. ⚠️ ONLY IF THE BOARD PUBLISHES
   * IT: monitoring a characteristic an older board lacks errors, and that must
   * not cost the connection - so it is looked up first and skipped quietly.
   */
  private async startConsoleOut() {
    const dev = this.requireDevice();
    try {
      const chars = await dev.characteristicsForService(GATT.SERVICE);
      if (!chars.some((c) => c.uuid.toLowerCase() === GATT.CONSOLE_OUT.toLowerCase())) return;
    } catch { return; }
    this.consoleAsm.reset();
    this.consoleSub = dev.monitorCharacteristicForService(
      GATT.SERVICE, GATT.CONSOLE_OUT,
      (err, ch) => {
        if (err || !ch?.value) return;
        this.consoleAsm.push(base64ToBytes(ch.value));
      }
    );
  }

  subscribeConsoleOutput(onReply: (text: string, flags: ConsoleReplyFlags) => void): () => void {
    this.consoleListeners.add(onReply);
    return () => { this.consoleListeners.delete(onReply); };
  }

  /* ------------------------- simple characteristics -------------------- */

  private async readChar(uuid: string): Promise<Uint8Array> {
    const label = `read ${uuid}`;
    const ch = await withTimeout(
      this.requireDevice().readCharacteristicForService(GATT.SERVICE, uuid),
      T.read, label, () => this.dropLink(label));
    if (!ch.value) throw new Error(`Empty read from ${uuid}`);
    return base64ToBytes(ch.value);
  }

  private async writeChar(uuid: string, bytes: Uint8Array): Promise<void> {
    const label = `write ${uuid}`;
    await withTimeout(
      this.requireDevice().writeCharacteristicWithResponseForService(GATT.SERVICE, uuid, bytesToBase64(bytes)),
      T.write, label, () => this.dropLink(label));
  }

  /**
   * A write that is allowed to fail quietly: bounded in time, but a timeout
   * does NOT tear the link down, and it goes without response (CHR_BULK_CTRL
   * has WRITE_NR).
   *
   * ⚠️ FOR THE BULK ABORT ONLY. The Abort is sent when a transfer has already
   * been given up on; if that write itself hangs, dropping the link over it
   * would turn "one download failed" into "the connection died" - the
   * escalation W1-027 warned about. Best effort is the right amount of effort.
   */
  private async writeCharQuiet(uuid: string, bytes: Uint8Array): Promise<void> {
    await withTimeout(
      this.requireDevice().writeCharacteristicWithoutResponseForService(GATT.SERVICE, uuid, bytesToBase64(bytes)),
      T.write, `quiet write ${uuid}`);
  }

  /**
   * Force the OS link down after a hang.
   *
   * ⚠️ WITHOUT THIS THE RETRY FIGHTS A GHOST. cancelDeviceConnection is what
   * makes the next connect start from a clean peripheral rather than one
   * CoreBluetooth still believes is connected while this object has given up on
   * it. Emitting the error phase matters too: the store's drop handler is what
   * releases the stale transport and starts the backoff, and it only runs on a
   * phase change.
   */
  private dropLink(label: string) {
    try { bleManager().cancelDeviceConnection(this.id); } catch { /* already gone */ }
    this.teardownSubscriptions();
    this.device = null;
    // `app-timeout: <op>` names the operation that hung, so the link_events
    // row says what the phone was waiting on. For humans; nothing parses it.
    this.emitter.set({ phase: 'error', message: `app-timeout: ${label}`, recoverable: true });
  }

  async readInfo(): Promise<DeviceInfo> {
    const info = decodeDeviceInfo(await this.readChar(GATT.DEVICE_INFO));
    // Cached because listCranks needs it to pick the record layout, and the
    // bulk path has no DeviceInfo of its own.
    this.contractVersion = info.contractVersion;
    return info;
  }
  async readConfig(): Promise<DeviceConfig> { return decodeConfig(await this.readChar(GATT.CONFIG)); }
  async writeConfig(c: DeviceConfig): Promise<void> { await this.writeChar(GATT.CONFIG, encodeConfig(c)); }
  async readStatus(): Promise<DeviceStatus> { return decodeStatus(await this.readChar(GATT.STATUS)); }
  async sendCommand(cmd: Command, arg?: Uint8Array): Promise<void> {
    await this.writeChar(GATT.COMMAND, encodeCommand(cmd, arg));
  }

  /* ------------------------------ firmware ---------------------------- */

  /**
   * Does this board support over-the-air updates?
   *
   * ⚠️ ASKED BY DISCOVERY, NOT BY VERSION NUMBER. Firmware before 0.7.0 simply
   * does not publish OTA_DATA, and a board's own report of its version is the
   * thing we would be trying to change — gating on it means a board with a
   * mis-set version either refuses an update it could take or is offered one
   * it cannot. The characteristic either exists or it does not.
   */
  async supportsOta(): Promise<boolean> {
    try {
      const chars = await this.requireDevice().characteristicsForService(GATT.SERVICE);
      return chars.some((c) => c.uuid.toLowerCase() === GATT.OTA_DATA.toLowerCase());
    } catch {
      return false;
    }
  }

  /**
   * null ONLY when the board does not publish RAW_STATE (firmware before
   * 0.9.0). Everything else - a CRC failure, a length the app does not know,
   * a read timeout - PROPAGATES.
   *
   * ⚠️ THIS SWALLOWED EVERYTHING AND RETURNED null (W2-100). A newer board
   * emitting a frame this build cannot decode looked exactly like a board with
   * nothing to say, and the estimator series, the OCV provenance and the park
   * accumulators silently stopped being recorded - which is the failure mode
   * the whole RawState deploy-order note is about. "Absent" is answered by
   * discovery, the same way supportsOta does it; a decode error is the
   * caller's to record (store.ts keeps syncing and writes lastRawStateError).
   */
  async readRawState(): Promise<RawEstimatorState | null> {
    if (this.hasRawState == null) {
      try {
        const chars = await this.requireDevice().characteristicsForService(GATT.SERVICE);
        this.hasRawState = chars.some((c) => c.uuid.toLowerCase() === GATT.RAW_STATE.toLowerCase());
      } catch {
        // Discovery itself failed: do not guess "absent". Fall through to the
        // read, whose own error says what happened.
        this.hasRawState = null;
      }
    }
    if (this.hasRawState === false) return null;
    return decodeRawState(await this.readChar(GATT.RAW_STATE));
  }

  /**
   * null ONLY when the board does not publish GATT.WIFI - every 4 MB build.
   * Asked by discovery exactly as readRawState is, and for the same reason:
   * a decode error or a timeout must not look like "no WiFi on this board".
   *
   * Polled (the setup screen reads it every ~1.5 s while focused) rather than
   * subscribed: the board notifies it on change, but a poll needs no
   * subscription lifecycle across the screen's focus and the link's drops, and
   * 84 bytes a second and a half is nothing next to telemetry.
   */
  async readWifiLink(): Promise<WifiLink | null> {
    if (!(await this.wifiPublished())) return null;
    return decodeWifiLink(await this.readChar(GATT.WIFI));
  }

  /**
   * 184 bytes: one ATT read at iOS's MTU of 185. On a smaller negotiated MTU
   * both stacks fall back to a long read (Read Blob) on their own.
   */
  async readWifiScan(): Promise<WifiScan | null> {
    if (!(await this.wifiPublished())) return null;
    return decodeWifiScan(await this.readChar(GATT.WIFI_SCAN));
  }

  /** false only when discovery says GATT.WIFI is absent; unknown is treated as present, so the read reports why. */
  private async wifiPublished(): Promise<boolean> {
    if (this.hasWifi == null) {
      try {
        const chars = await this.requireDevice().characteristicsForService(GATT.SERVICE);
        this.hasWifi = chars.some((c) => c.uuid.toLowerCase() === GATT.WIFI.toLowerCase());
      } catch {
        // Discovery failed: do not guess "absent" - the read's own error says what happened.
        this.hasWifi = null;
      }
    }
    return this.hasWifi !== false;
  }

  async installFirmware(image: Uint8Array, publishedCrc32: number | null, opts: SendOptions = {}): Promise<void> {
    const link: OtaLink = {
      begin: async (total, crc) => {
        await this.sendCommand(Command.OtaBegin, argOtaBegin(total, crc));
      },
      writeChunk: async (offset, data) => {
        const b = new Uint8Array(4 + data.length);
        new DataView(b.buffer).setUint32(0, offset >>> 0, true);
        b.set(data, 4);
        await this.writeChar(GATT.OTA_DATA, b);
      },
      readStatus: async () => {
        // null (a short read) passes through: the driver treats it as "no
        // information" rather than as received = 0 (W1-061).
        const st = decodeOtaStatus(await this.readChar(GATT.OTA_STATUS));
        return st ? { state: st.state as OtaState, received: st.received, total: st.total } : null;
      },
      finish: async () => {
        // ⚠️ SUCCESS LOOKS EXACTLY LIKE A FAILURE HERE. The device verifies
        // the image, notifies, and REBOOTS — so the write we are waiting on is
        // very often never acknowledged, and the link drops. Treating that as
        // an error would report "update failed" for every successful update.
        //
        // So a throw is swallowed, and the caller confirms the outcome the
        // only way that means anything: reconnect and read the version back.
        // The device is safe either way — it only moves the boot pointer after
        // the length and CRC both verify.
        try {
          await this.sendCommand(Command.OtaFinish);
        } catch {
          /* expected: the board restarted into the new image */
        }
      },
      abort: async () => {
        try { await this.sendCommand(Command.OtaAbort); } catch { /* best effort */ }
      },
    };
    await sendFirmware(link, image, publishedCrc32, opts);
  }

  /* --------------------------- bulk transfer -------------------------- */

  /**
   * Pull a blob over the chunked BULK_DATA notify channel.
   *
   * ⚠️ THE APP DOES NOT THROTTLE THE DEVICE, AND IT NEVER DID. This used to
   * write BulkOp.Ack every eight chunks "so the device does not outrun the
   * phone" - and the firmware has discarded every Ack since 0.22
   * (`if (op == BULK_ACK) return;`, Ble.cpp:470). So the app paid a
   * with-response GATT write every 8 chunks for flow control that did not
   * exist, while believing it had some (W1-063). The device paces ITSELF:
   * kBulkBudgetMs per loop() pass and delay(12) after every notify. The
   * integrity net is the End-frame gap check below, which fails the transfer
   * with "missing chunk N" rather than quietly stitching around a hole.
   */
  private async bulkTransfer(
    op: BulkOp,
    args: number[],
    onProgress?: (p: TransportProgress) => void,
    label = 'Downloading',
    firstFrameMs = BULK_TIMEOUT_MS,
  ): Promise<Uint8Array> {
    if (this.bulkBusy) throw new Error('Another transfer is already running');
    this.bulkBusy = true;
    const dev = this.requireDevice();
    const asm = new BulkAssembler(label, this.abandonedXferId);

    try {
      return await new Promise<Uint8Array>((resolve, reject) => {
        let done = false;

        const finish = (fn: () => void) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          this.bulkSub?.remove();
          this.bulkSub = null;
          fn();
        };

        /**
         * The REJECTION path - timeout, stall, a frame that fails its CRC, a
         * gap, a failed request write. The board may still be streaming, so:
         * remember the xferId it was streaming under (so the next transfer
         * can recognise the tail) and tell it to stop, best effort.
         *
         * ⚠️ NOT on success, and NOT on a BulkRefusedError. After a success
         * the board has already ended the transfer, so an Abort would cancel
         * its NEXT one; after a refusal it never started one.
         */
        const fail = (e: Error) => finish(() => {
          this.abandonedXferId = asm.lockedXferId ?? null;
          const suffix = asm.staleFrames ? ` (${asm.staleFrames} stale frame${asm.staleFrames === 1 ? '' : 's'} ignored)` : '';
          this.writeCharQuiet(GATT.BULK_CTRL, encodeBulkRequest(BulkOp.Abort)).catch(() => { /* best effort */ });
          reject(suffix && !(e instanceof BulkRefusedError) ? new Error(e.message + suffix) : e);
        });

        let timer = setTimeout(() => fail(new Error(`${label} timed out`)), firstFrameMs);
        const bump = () => {
          clearTimeout(timer);
          timer = setTimeout(() => fail(new Error(`${label} stalled`)), BULK_TIMEOUT_MS);
        };

        this.bulkSub = dev.monitorCharacteristicForService(
          GATT.SERVICE, GATT.BULK_DATA,
          (err, ch) => {
            if (err) return fail(err);
            if (!ch?.value) return;
            bump();
            let frame;
            try { frame = decodeBulkFrame(base64ToBytes(ch.value)); }
            catch (e) { return fail(e as Error); }

            const r = asm.feed(frame);
            if (!r) return;                          // another transfer's frame
            if (asm.lockedXferId != null) this.lastXferId = asm.lockedXferId;
            if (r.error) {
              // The device said no: typed, and no Abort - it already stopped.
              if (r.error instanceof BulkRefusedError) return finish(() => reject(r.error));
              return fail(r.error);
            }
            if (r.progress != null) onProgress?.({ fraction: r.progress, label });
            if (r.done) return finish(() => resolve(r.done!));
          }
        );

        this.writeChar(GATT.BULK_CTRL, encodeBulkRequest(op, ...args))
          .catch((e) => fail(e));
      });
    } finally {
      this.bulkBusy = false;
    }
  }

  async listCranks(sinceSeq = 0, onProgress?: (p: TransportProgress) => void): Promise<CrankEvent[]> {
    const pull = () => this.bulkTransfer(BulkOp.ListCranks, [sinceSeq], onProgress, 'Reading crank events',
      COUNTING_FIRST_FRAME_MS);
    let blob: Uint8Array;
    try {
      blob = await pull();
    } catch (e) {
      // ⚠️ FRAME_ERROR 4 IS NOT ONLY THE LOG'S. Firmware 0.28+ sends it when a
      // crank lands between the listing's probe and send passes (Ble.cpp
      // metaRingStillAt) rather than emit a list that skips or splices one.
      // getSamples always retried it and this did not, so a start during a
      // sync failed that sync's whole crank fetch. Once, like getSamples: the
      // second request latches the ring as it now stands.
      if (!(e instanceof BulkRefusedError && e.retry === 'once')) throw e;
      try {
        blob = await pull();
      } catch (e2) {
        // The shared refusal text for code 4 names the LOG ring, which is
        // the samples transfer's; this one is the crank list.
        if (e2 instanceof BulkRefusedError && e2.code === 4) {
          e2.message = `${e2.label}: a crank was recorded while the device was listing them, twice in a row`;
        }
        throw e2;
      }
    }
    const out: CrankEvent[] = [];
    const size = (this.contractVersion ?? 1) >= 2 ? SIZE.CRANK_RECORD : SIZE.CRANK_RECORD_V1;
    for (let o = 0; o + size <= blob.length; o += size) {
      out.push(decodeCrankEvent(blob, o, size));
    }
    return out;
  }

  async getWaveform(seq: number, axis?: WaveformAxis, onProgress?: (p: TransportProgress) => void): Promise<WaveformPoint[]> {
    const blob = await this.bulkTransfer(BulkOp.CrankWaveform, [seq], onProgress, 'Downloading waveform');
    // ⚠️ THE AXIS BELONGS TO THE CRANK RECORD, NOT TO THIS BLOB. The waveform
    // transfer is bare samples with no timing in it, so this used to invent a
    // duration from the sample count ((n) * 1000/4000 = n * 0.25 ms) and the
    // caller then rescaled the whole trace to durationMs afterwards. Both steps
    // go away when the record says what the axis is.
    const n = blob.length / SIZE.WAVEFORM_SAMPLE;
    return decodeWaveform(blob, axis?.durationMs ?? n * 8, axis?.bucketMs, axis?.prePoints ?? 0);
  }

  async getSamples(sinceEpoch = 0, untilEpoch = 0xffffffff, onProgress?: (p: TransportProgress) => void): Promise<LogSample[]> {
    const pull = () => this.bulkTransfer(BulkOp.Samples, [sinceEpoch, untilEpoch], onProgress, 'Downloading history',
      COUNTING_FIRST_FRAME_MS);
    let blob: Uint8Array;
    try {
      blob = await pull();
    } catch (e) {
      // FRAME_ERROR 4: a log row was appended between the board's probe and
      // send passes, so it refused to emit a window that would have skipped a
      // row. The second request latches a fresh base - once, not forever.
      if (e instanceof BulkRefusedError && e.retry === 'once') blob = await pull();
      else throw e;
    }
    return decodeLogSamples(blob);
  }
}

/* ------------------------------ scanning ----------------------------- */

export class BleScanner implements Scanner {
  readonly kind = 'ble' as const;
  private scanning = false;

  async start(onFound: (d: DiscoveredDevice) => void): Promise<void> {
    const mgr = bleManager();

    // Wait for the adapter to actually be on, rather than failing the scan.
    const state = await mgr.state();
    if (state !== 'PoweredOn') {
      await new Promise<void>((resolve, reject) => {
        const sub = mgr.onStateChange((s) => {
          if (s === 'PoweredOn') { sub.remove(); resolve(); }
          if (s === 'Unsupported' || s === 'Unauthorized') {
            sub.remove();
            reject(new Error(s === 'Unauthorized' ? 'Bluetooth permission denied' : 'Bluetooth is not available on this device'));
          }
        }, true);
      });
    }

    this.scanning = true;
    const seen = new Set<string>();
    // E43: this replaces the background discovery scan (one scan per manager); it resumes when this one stops.
    watch.noteForeignScan(true);
    mgr.startDeviceScan([GATT.SERVICE], { allowDuplicates: false }, (error, device) => {
      if (error || !device || !this.scanning) return;
      if (seen.has(device.id)) return;
      const name = device.localName ?? device.name ?? '';
      // Accept anything advertising our service; fall back to the name prefix
      // for peripherals iOS has cached without the service UUID.
      if (!name.startsWith(ADV_NAME_PREFIX) && !device.serviceUUIDs?.includes(GATT.SERVICE)) return;
      seen.add(device.id);
      onFound({
        id: device.id,
        deviceId: name.startsWith(ADV_NAME_PREFIX) ? name.slice(ADV_NAME_PREFIX.length) : null,
        name: name || 'BatteryBuddy',
        rssi: device.rssi ?? null,
        kind: 'ble',
      });
    });
  }

  stop() {
    this.scanning = false;
    try { bleManager().stopDeviceScan(); } catch { /* manager may be destroyed */ }
    watch.noteForeignScan(false);
  }
}
